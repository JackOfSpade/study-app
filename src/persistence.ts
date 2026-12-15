import { displayScale } from "./display-scale";
import { createCheckpointQueue } from "./checkpoint-queue";
import { openEnvelope, sealEnvelope } from "./hash";
import { reconcileKnowledgeGaps } from "./knowledge-probe";
import { allEncounters, type StudyRecord } from "./model";
import { isRecord } from "./records";
import { RESTARTED_ASSESSMENT, RESTARTED_TUTOR } from "./resume-work";
import {
  closeDirectStudy,
  recoverDirectStudy,
  releaseSettledRequests,
} from "./run-learning";
import {
  type JournalBase,
  readJournal,
  rebuild,
  type SaveJournal,
  writeJournal,
} from "./save-journal";
import {
  readCurrentDurable,
  readLegacyDurable,
  retireLegacyDurable,
  writeDurable,
} from "./storage";
import { briefError, studyEvent } from "./study-events";
import { DamagedVaultCopy, type VaultTransport } from "./save-vault";
const KEY = "study-save-v1";
/**
 * The save's key before the rename, in localStorage and in the earlier
 * database (`LEGACY_DB` in storage.ts). Both copies are still read, so a save
 * from before the update, or from a tab still running the earlier build, is
 * never shadowed by an older one. A legacy copy is removed only after a copy
 * at least as new is safely written under the new names (see AGENTS.md).
 */
const LEGACY_KEY = "dead-air-save-v1";
/** Where a save too large for the localStorage copy under `KEY` leaves what
 * differs from IndexedDB, synchronously (src/save-journal.ts). */
const JOURNAL_KEY = "study-save-journal";
/** IndexedDB entry holding the last few journals that could not be applied. */
const KEPT_JOURNALS_KEY = "study-unapplied-journals";
/** Saves written by earlier builds hold more fields than `StudyRecord` declares
 * (legacy simulation state). They are neither read nor validated and are
 * written back unchanged. */
export function encode(g: StudyRecord) {
  return sealEnvelope(JSON.stringify(g));
}
function payloadOf(text: string) {
  const payload = openEnvelope(text);
  if (payload === undefined) throw Error("Save integrity check failed");
  return payload;
}
function parseRecord(payload: string): StudyRecord {
  const g = JSON.parse(payload) as StudyRecord;
  if (
    !g ||
    g.schema !== 1 ||
    !g.study ||
    !g.settings ||
    typeof g.encounters !== "object" ||
    !g.encounters
  )
    throw Error("Unsupported save");
  return g;
}
export function decode(text: string): StudyRecord {
  return parseRecord(payloadOf(text));
}
let serial = 0;
/**
 * The serial of the newest save any tab of this browser has started, kept in
 * its own few bytes of localStorage, outside the save and its envelope. A tab
 * left open while another one saved holds an older record; saving it would
 * replace the newer one in both stores, so `save()` refuses while this marker
 * is ahead of what this tab last loaded or wrote. Being separate and tiny it
 * still works once the save itself no longer fits localStorage.
 */
export const SAVE_SERIAL_KEY = "study-save-serial";
/** The newest serial this tab has loaded or written. Unset until a load
 * settles or a save runs, and while unset nothing is refused. */
let baseline: number | undefined;
/**
 * The encoded record this tab last loaded from, or handed to, storage, and
 * whether a full save (not only a background one) has been tried with it. A
 * save of exactly that record again writes nothing and leaves the marker
 * alone: the page saves on every blur, hide and load, changed or not, and a
 * marker moved by those would lock out the other tab, the one holding the
 * real new work. Unset whenever storage may not hold it.
 */
let lastData: string | undefined,
  lastFull = false;
/** The newest serial known to be in IndexedDB under the current name: only a
 * record that is safely there lets the earlier build's database go. */
let durableSerial: number | undefined;
/** The record JSON IndexedDB is known to hold, and the one being written to
 * it: what a journal may be written against. */
let committed: JournalBase | undefined, inflight: JournalBase | undefined;
/** The newest save handed to `journal()`, written again when IndexedDB
 * commits an older one. */
let newestJournalled: JournalBase | undefined;
/** What the full copy under `KEY` holds, as far as this tab knows. */
let mirrored: JournalBase | "damaged" | undefined;
/** Set while the stored journal is, or may be, the only copy of some work:
 * it is then neither replaced nor removed. */
let journalHeld = false;
/** The serial of a journal that could not be applied: saves outrank it. */
let journalFloor = 0;
/** Zero whenever the marker is absent, unreadable or not a serial: a storage
 * fault must never stop a save. */
function markedSerial() {
  try {
    const marked = Number(localStorage.getItem(SAVE_SERIAL_KEY));
    return Number.isSafeInteger(marked) && marked > 0 ? marked : 0;
  } catch {
    return 0;
  }
}
function markSerial(value: number) {
  try {
    localStorage.setItem(SAVE_SERIAL_KEY, String(value));
  } catch {}
}
/** Whether another tab has saved since this one last loaded or saved, so this
 * tab's record is the older one and its next save will be refused. */
export function savedElsewhere() {
  return baseline !== undefined && markedSerial() > baseline;
}
export const SAVED_ELSEWHERE =
  "This record was saved more recently in another tab. Reload this tab to continue from the newer record; saving from here would replace it.";
/** The disk copy (src/save-vault.ts) refused this tab's save because another
 * browser or address saved a newer record there. */
export const SAVED_IN_ANOTHER_BROWSER =
  "This record was saved more recently in another browser or window. Reload to continue from the newer record; saving from here would replace it.";
/** The vault's name for the record. */
const VAULT_RECORD = "record";
let vault: VaultTransport | undefined;
/** Turn the disk copy on (main.ts) or off (tests). */
export function useSaveVault(transport: VaultTransport | undefined) {
  vault = transport;
  vaultConflict = false;
  vaultFailing = false;
  vaultPending = undefined;
  sync = undefined;
  asOnDisk = undefined;
}
/**
 * What this browser knows of the disk copy, so a later load can tell its own
 * saves from another browser's. Kept in IndexedDB under its own key, never in
 * the save or its envelope: a full localStorage could not take it.
 */
const SYNC_KEY = "study-vault-sync";
interface VaultSync {
  /** A disk save no newer than this is one this browser's record descends
   * from or supersedes. */
  seen: number;
  /** Newer serials sent to the disk, which may have accepted them. */
  sent: number[];
  /** A deliberate replacement not yet known to be on disk. */
  replaced?: number;
}
let sync: VaultSync | undefined;
let noting: Promise<void> = Promise.resolve();
const isSerial = (value: unknown): value is number =>
  Number.isSafeInteger(value) && (value as number) >= 0;
async function readSync(): Promise<VaultSync | undefined> {
  try {
    const value: unknown = JSON.parse(
      (await readCurrentDurable(SYNC_KEY)) ?? "null",
    );
    if (!isRecord(value) || !isSerial(value.seen)) return undefined;
    return {
      seen: value.seen,
      sent: Array.isArray(value.sent) ? value.sent.filter(isSerial) : [],
      ...(isSerial(value.replaced) ? { replaced: value.replaced } : {}),
    };
  } catch {
    return undefined;
  }
}
/** Add to what any tab of this browser has noted. Best effort: it never fails
 * or blocks a save. */
function noteSync(change: {
  seen?: number;
  sending?: number;
  replaced?: number;
  /** A write the disk accepted. */
  landed?: number;
}) {
  return (noting = noting.then(async () => {
    const kept = (await readSync()) ?? sync;
    const seen = Math.max(
      kept?.seen ?? 0,
      change.seen ?? 0,
      change.landed ?? 0,
    );
    const replaced = change.replaced ?? kept?.replaced;
    sync = {
      seen,
      sent: [...new Set([...(kept?.sent ?? []), change.sending ?? 0])]
        .filter((sent) => sent > seen)
        .slice(-500),
      ...(replaced !== undefined && !(replaced <= (change.landed ?? -1))
        ? { replaced }
        : {}),
    };
    try {
      await writeDurable(SYNC_KEY, JSON.stringify(sync));
    } catch (error) {
      studyEvent("save-vault-note-failed", { error: briefError(error) });
    }
  }));
}
/** Where a browser record goes when it could not be filed in the disk history
 * before the disk copy took its place. */
const DISPLACED_KEY = "study-displaced-save";
/** The serial of the newest save this tab's record descends from, as far as
 * the vault may know it: sent with each write so the vault can refuse a tab
 * whose record is older than the one on disk. */
let vaultBase = 0;
/** The disk copy this tab's record was loaded from, while no save has differed
 * from it. Saving that record again is not newer work: it keeps the disk
 * copy's serial and is not written back, so only opening the app in another
 * browser never outranks what the first one does next. */
let asOnDisk: { data: string; serial: number } | undefined;
/** The vault holds a newer record than this tab: no further saves. */
let vaultConflict = false;
/** Set while writes to the vault fail, so each outage is reported once. */
let vaultFailing = false;
let vaultPending:
  { payload: string; serial: number; force: boolean } | undefined;
let vaultRunning: Promise<void> | undefined;
/** Copy a stored save to disk. Newest wins: a save waiting behind a running
 * write replaces any older one still waiting. Never fails a save. */
function pushVault(
  payload: string,
  pushed: number,
  force = false,
  toDisk = true,
) {
  if (!vault || !toDisk) return;
  // An imported backup replaces the disk copy even after a refusal.
  if (force) vaultConflict = false;
  if (vaultConflict) return;
  // A later save waiting in an import's place descends from it.
  vaultPending = {
    payload,
    serial: pushed,
    force: force || !!vaultPending?.force,
  };
  vaultRunning ??= drainVault().finally(() => (vaultRunning = undefined));
}
async function drainVault() {
  while (vaultPending && vault && !vaultConflict) {
    const next = vaultPending;
    vaultPending = undefined;
    const write = (base: number, force = next.force) =>
      vault!.put(VAULT_RECORD, {
        serial: next.serial,
        data: next.payload,
        base,
        ...(force ? { force: true } : {}),
      });
    try {
      // While writes fail, ask first: what cannot reach the disk is not noted
      // as sent, so a long outage never crowds out the write that did land.
      if (vaultFailing)
        try {
          await vault.get(VAULT_RECORD);
        } catch (error) {
          if (!(error instanceof DamagedVaultCopy)) throw error;
        }
      // Noted before sending: the page may close before the answer arrives.
      await noteSync({ seen: vaultBase, sending: next.serial });
      let result = await write(vaultBase);
      if (result === "conflict") {
        // The newer copy may be this browser's own, whose answer was lost.
        // Or an imported backup has yet to reach the disk: it replaces
        // whatever was saved there before it was imported.
        const stored = await vault.get(VAULT_RECORD);
        if (stored && stored.serial < next.serial) {
          if (sync?.sent.includes(stored.serial))
            result = await write(stored.serial);
          else if (stored.serial < (sync?.replaced ?? 0))
            result = await write(stored.serial, true);
        }
      }
      if (result === "conflict") {
        vaultConflict = true;
        studyEvent("save-vault-conflict", { serial: next.serial });
        return;
      }
      vaultBase = next.serial;
      await noteSync({ landed: next.serial });
      if (vaultFailing) studyEvent("save-vault-restored", {});
      vaultFailing = false;
    } catch (error) {
      if (!vaultFailing)
        studyEvent("save-vault-failed", { error: briefError(error) });
      vaultFailing = true;
    }
  }
}
/**
 * A record nobody has studied in yet: no question, archive, visit or
 * assessment. Opening the app in a new browser makes one and saves it, so it
 * is never sent to disk, and never wins over a copy that holds real work,
 * however new it is (it would otherwise replace that work everywhere).
 */
export function untouched(g: StudyRecord) {
  return (
    g.seq === 0 &&
    !Object.keys(g.encounters).length &&
    !g.study.archives?.length &&
    !g.study.visits?.length &&
    !g.study.assessments?.length
  );
}
/** Settles once the disk copy has caught up with every save made so far. */
export async function vaultSettled() {
  while (vaultRunning) await vaultRunning;
}
/** What the learner is told when a save fails. Saving again cannot help a
 * tab whose record is the older one, so that case says only what will. */
export function saveFailureNotice(error: unknown) {
  if (String(error).includes(SAVED_IN_ANOTHER_BROWSER))
    return `Save failed: ${SAVED_IN_ANOTHER_BROWSER}`;
  return String(error).includes(SAVED_ELSEWHERE)
    ? `Save failed: ${SAVED_ELSEWHERE}`
    : `Save failed: ${String(error)}. Your result is still in this tab. Retry saving before leaving.`;
}
const checkpoints = createCheckpointQueue<{
  payload: string;
  /** The record JSON inside `payload`. */
  inner: string;
  checkpoint: boolean;
  serial: number;
  replace: boolean;
  toDisk: boolean;
  /** The disk copy's serial, when this save only brings that copy into the
   * browser. */
  adopted?: number;
}>(
  async ({
    payload,
    inner,
    checkpoint,
    serial: checkpointSerial,
    replace,
    toDisk,
    adopted,
  }) => {
    const toVault = async () => {
      // The browser holds the disk's record now. Not written back, it would
      // otherwise never be noted, and later work on it would look diverged.
      if (adopted !== undefined) await noteSync({ seen: adopted });
      // Kept before the save settles: an import may reload the page at once.
      if (replace && vault && toDisk)
        await noteSync({ replaced: checkpointSerial });
      pushVault(payload, checkpointSerial, replace, toDisk);
    };
    // Known to journals made while the write runs: it may still commit.
    inflight = { serial: checkpointSerial, inner };
    try {
      await writeDurable(KEY, payload);
    } catch (error) {
      inflight = undefined;
      // The localStorage copy already holds it; the disk copy follows.
      if (checkpoint) return toVault();
      // A newer checkpoint may have reached local storage while this
      // older durable transaction was pending. Never roll that fallback back.
      let local: string | null = null;
      try {
        local = localStorage.getItem(KEY);
      } catch {}
      if (local)
        try {
          if (unpack(local).serial >= checkpointSerial) return;
        } catch {}
      try {
        localStorage.setItem(KEY, payload);
      } catch {
        throw error;
      }
      mirrored = { serial: checkpointSerial, inner };
      retireLegacyLocal(checkpointSerial);
      return toVault();
    }
    // The strict transaction completed: this checkpoint is on disk under the new
    // name, so older legacy copies are redundant. Removing the localStorage one
    // also frees quota for the next synchronous mirror.
    committed = { serial: checkpointSerial, inner };
    inflight = undefined;
    durableSerial = Math.max(durableSerial ?? 0, checkpointSerial);
    retireJournal(checkpointSerial);
    rejournalNewest(checkpointSerial);
    retireLegacyLocal(checkpointSerial);
    retireLegacyStore(checkpointSerial);
    await toVault();
  },
);
/** A commit can leave the stored journal without its base (it was written
 * against the save that just committed over it, or only against the older
 * one): write the newest journalled save again against the new base. */
function rejournalNewest(written: number) {
  const latest = newestJournalled;
  if (!latest || latest.serial <= written || journalHeld) return;
  try {
    const text = localStorage.getItem(JOURNAL_KEY);
    // Another tab's newer journal stays.
    if (text !== null && (readJournal(text)?.serial ?? 0) > latest.serial)
      return;
  } catch {
    return;
  }
  writeJournalNow(latest.serial, latest.inner);
}
/** Remove a journal that IndexedDB, holding `written`, has caught up with. A
 * damaged one is here only after `load()` kept its bytes. */
function retireJournal(written: number) {
  if (journalHeld) return;
  try {
    const text = localStorage.getItem(JOURNAL_KEY);
    if (text === null) return;
    // Another tab's newer one stays.
    if ((readJournal(text)?.serial ?? 0) > written) return;
    localStorage.removeItem(JOURNAL_KEY);
  } catch {}
}
/** A full copy that stopped fitting stays behind and takes the room a journal
 * needs. It goes once IndexedDB holds a save at least as new, or, when
 * damaged, once its bytes were offered to the learner. */
function dropStaleMirror(written: number) {
  try {
    if (
      mirrored === "damaged"
        ? !legacyDiscardable(localStorage.getItem(KEY), written)
        : !mirrored || mirrored.serial > written
    )
      return;
    localStorage.removeItem(KEY);
    mirrored = undefined;
  } catch {}
}
/** Keep this save, which the full copy could not take, as what differs from
 * IndexedDB. Without a save known to be there, none is written. */
function journal(saved: number, inner: string) {
  if (!newestJournalled || saved > newestJournalled.serial)
    newestJournalled = { serial: saved, inner };
  return writeJournalNow(saved, inner);
}
/** Write the journal of save `saved` against what IndexedDB holds. */
function writeJournalNow(saved: number, inner: string) {
  if (journalHeld || !committed) return false;
  dropStaleMirror(committed.serial);
  const bases = [committed];
  if (inflight) bases.push(inflight);
  // A full copy newer than IndexedDB (a write under way or failing) stays,
  // and loading reads it, so it serves as a base too.
  if (typeof mirrored === "object" && mirrored.serial > committed.serial)
    bases.push(mirrored);
  try {
    return writeJournal(localStorage, JOURNAL_KEY, saved, inner, bases);
  } catch {
    return false;
  }
}
/** Put an unapplied journal's bytes where the next save cannot replace them. */
async function keepJournal(text: string) {
  try {
    let kept: unknown;
    const stored = await readCurrentDurable(KEPT_JOURNALS_KEY);
    try {
      kept = JSON.parse(stored ?? "[]");
    } catch {
      kept = [stored];
    }
    const list = Array.isArray(kept) ? kept : [];
    if (!list.includes(text))
      await writeDurable(
        KEPT_JOURNALS_KEY,
        JSON.stringify([...list, text].slice(-3)),
      );
    return true;
  } catch {
    return false;
  }
}
/** Whether a legacy copy may go now that `written` is safely stored. A valid
 * copy may go when it is not newer. A damaged one has no readable serial, so
 * it goes only once `load()` offered its bytes to the learner, exactly as a
 * damaged copy under the new name is replaced by the next save. */
function legacyDiscardable(raw: unknown, written: number) {
  if (typeof raw !== "string") return false;
  try {
    return unpack(raw).serial <= written;
  } catch {
    return (
      rejected?.raw === raw ||
      !!rejected?.others?.some((copy) => copy.raw === raw)
    );
  }
}
function retireLegacyLocal(written: number) {
  try {
    const raw = localStorage.getItem(LEGACY_KEY);
    if (raw === null || !legacyDiscardable(raw, written)) return;
    localStorage.removeItem(LEGACY_KEY);
    studyEvent("save-legacy-copy-removed", { store: "legacy-local" });
  } catch (error) {
    studyEvent("save-legacy-cleanup-failed", {
      store: "legacy-local",
      error: briefError(error),
    });
  }
}
let legacyStoreGone = false,
  legacyRetiring: Promise<void> | undefined;
/** Best effort and never awaited by a save: a delete blocked by another tab
 * stays pending in the browser, and a failure is retried by a later save. */
function retireLegacyStore(written: number) {
  if (legacyStoreGone || legacyRetiring) return;
  const retiring = retireLegacyDurable(
    LEGACY_KEY,
    (raw) => legacyDiscardable(raw, written),
    () =>
      studyEvent("save-legacy-cleanup-blocked", { store: "legacy-durable" }),
  ).then(
    (result) => {
      if (result !== "kept") legacyStoreGone = true;
      if (result === "deleted")
        studyEvent("save-legacy-copy-removed", { store: "legacy-durable" });
    },
    (error) =>
      studyEvent("save-legacy-cleanup-failed", {
        store: "legacy-durable",
        error: briefError(error),
      }),
  );
  legacyRetiring = retiring;
  void retiring.finally(() => {
    if (legacyRetiring === retiring) legacyRetiring = undefined;
  });
}
/** Settles once a running legacy cleanup finishes (for tests). */
export function legacyCleanupSettled() {
  return legacyRetiring ?? Promise.resolve();
}
interface StoredSave {
  format: 2;
  serial: number;
  data: string;
}
function unpack(raw: string) {
  const parsed: unknown = JSON.parse(raw);
  const stored =
    isRecord(parsed) && parsed.format === 2
      ? (parsed as unknown as StoredSave)
      : { format: 2, serial: 0, data: raw };
  if (
    !Number.isSafeInteger(stored.serial) ||
    stored.serial < 0 ||
    typeof stored.data !== "string"
  )
    throw Error("Invalid saved checkpoint");
  const inner = payloadOf(stored.data);
  return {
    serial: stored.serial,
    record: parseRecord(inner),
    data: stored.data,
    inner,
  };
}
/** Whether the last full save reached localStorage, whole or as a journal. */
let fallbackCurrent = true;
const jsonChars = (value: unknown) => JSON.stringify(value)?.length ?? 0;
/** The big parts of a saved question, measured apart in the breakdown below. */
const MEASURED_QUESTION_FIELDS = [
  "tutor",
  "history",
  "tutorRequests",
  "problem",
  "submissions",
] as const;
/**
 * Where a save's size sits, for the diagnostic sent when it no longer fits
 * the fallback copy: the raw JSON length of each top-level key, of each study
 * key, and of the big parts of current and archived questions. Field names
 * and numbers only, never content. The stored save escapes its text three
 * times over, so these lengths are smaller than the event's `chars` and do
 * not sum to it.
 */
export function saveSizeBreakdown(g: StudyRecord): Record<string, number> {
  const sizes: Record<string, number> = {};
  try {
    for (const [key, value] of Object.entries(g))
      sizes[`record.${key}`] = jsonChars(value);
    for (const [key, value] of Object.entries(g.study))
      sizes[`study.${key}`] = jsonChars(value);
    for (const [group, list] of [
      ["encounters", Object.values(g.encounters)],
      ["archives", g.study.archives ?? []],
    ] as const) {
      sizes[`${group}.count`] = list.length;
      for (const field of MEASURED_QUESTION_FIELDS)
        sizes[`${group}.${field}`] = list.reduce(
          (sum, e) => sum + jsonChars(e[field]),
          0,
        );
    }
  } catch {
    // A partial breakdown still goes out; measuring must never fail a save.
  }
  return sizes;
}
/** A background checkpoint skips the synchronous localStorage mirror: copying a
 * megabyte there on every autosave hitches the page. IndexedDB still receives
 * it, and the queue above falls back to localStorage if that write fails. */
export function save(
  g: StudyRecord,
  options: {
    background?: boolean;
    /** A deliberate replacement of whatever is stored (an imported backup):
     * written even when another tab saved more recently. */
    replace?: boolean;
  } = {},
) {
  if (!options.replace && vaultConflict)
    return Promise.reject(Error(SAVED_IN_ANOTHER_BROWSER));
  if (!options.replace && savedElsewhere())
    return Promise.reject(Error(SAVED_ELSEWHERE));
  const inner = JSON.stringify(g),
    data = sealEnvelope(inner);
  // Nothing changed since this tab's last load or save: nothing to write, and
  // no claim to hold newer work than another tab. An earlier write of the
  // same record still under way settles this call too.
  if (
    !options.replace &&
    data === lastData &&
    (options.background || lastFull)
  ) {
    // The earlier build's copies are still retired from here: a cleanup that
    // failed is retried by a later save, changed or not.
    if (durableSerial !== undefined) retireLegacyStore(durableSerial);
    return checkpoints.flush();
  }
  const unchanged = !options.replace && data === asOnDisk?.data;
  if (!unchanged) asOnDisk = undefined;
  // A record set aside at load may outrank the disk copy's serial; this one
  // must then outrank it too.
  if (!unchanged || serial !== asOnDisk!.serial)
    serial = Math.max(serial + 1, Date.now() * 1000, journalFloor + 1);
  const payload = JSON.stringify({
    format: 2,
    serial,
    data,
  } satisfies StoredSave);
  lastFull = !options.background;
  lastData = data;
  // Marked before either copy is written, and on background saves too, so a
  // tab holding an older record sees this one however it is stored.
  markSerial((baseline = serial));
  let checkpoint = false;
  // Capture the whole snapshot before yielding to IndexedDB, including large
  // drafts/archives, for as long as the save fits the browser's actual
  // storage quota (a fixed size cutoff silently left those edits without
  // crash recovery). Past the quota every full write below is refused, and a
  // journal of what IndexedDB does not hold yet takes its place. A journal is
  // no checkpoint: it rebuilds only on top of the IndexedDB copy.
  if (!options.background) {
    let refusal: unknown;
    try {
      localStorage.setItem(KEY, payload);
      checkpoint = true;
      mirrored = { serial, inner };
      retireLegacyLocal(serial);
    } catch (error) {
      refusal = error;
    }
    const kept = checkpoint || journal(serial, inner);
    // Neither could be written: IndexedDB still takes this save, so nothing is
    // shown to the learner, but a page closed before it does loses the edit.
    // Reported once per page load, so the size breakdown costs one extra pass
    // then and none otherwise.
    if (!kept && fallbackCurrent)
      studyEvent("save-fallback-copy-failed", {
        chars: payload.length,
        error: briefError(refusal),
        committed: !!committed,
        journalHeld,
        sizes: saveSizeBreakdown(g),
      });
    if (kept && !fallbackCurrent)
      studyEvent("save-fallback-copy-restored", { chars: payload.length });
    fallbackCurrent = kept;
  }
  const written = checkpoints.enqueue({
    payload,
    inner,
    checkpoint,
    serial,
    replace: !!options.replace,
    toDisk: !unchanged && !untouched(g),
    ...(unchanged ? { adopted: asOnDisk!.serial } : {}),
  });
  // A write that failed left storage without this record: save it again.
  written.catch(() => {
    if (lastData === data) lastData = undefined;
  });
  return written;
}
async function attempt(read: () => string | null | Promise<string | null>) {
  try {
    return { raw: await read() };
  } catch (error) {
    return { raw: null, error: String(error) };
  }
}
async function storedCopies() {
  // Independent reads: the legacy database opens alongside the current one.
  const disk = vault;
  const [durable, local, legacyDurable, legacyLocal, onDisk, journalled] =
    await Promise.all([
      attempt(() => readCurrentDurable(KEY)),
      attempt(() => localStorage.getItem(KEY)),
      attempt(() => readLegacyDurable(LEGACY_KEY)),
      attempt(() => localStorage.getItem(LEGACY_KEY)),
      attempt(async () =>
        disk ? ((await disk.get(VAULT_RECORD))?.data ?? null) : null,
      ),
      attempt(() => localStorage.getItem(JOURNAL_KEY)),
    ]);
  return {
    durable: durable.raw,
    local: local.raw,
    legacyDurable: legacyDurable.raw,
    legacyLocal: legacyLocal.raw,
    vault: onDisk.raw,
    journal: journalled.raw,
    durableError: durable.error,
    localError: local.error,
    legacyDurableError: legacyDurable.error,
    legacyLocalError: legacyLocal.error,
    vaultError: disk ? onDisk.error : undefined,
    journalError: journalled.error,
  };
}
/** Preserve the original stored bytes, including a damaged or unreadable copy.
 * Nothing in the app reads a recovery file back (a backup is imported as a
 * plain encoded record), so the format name changed with the storage names
 * and needs no reader for the earlier "dead-air-recovery-v1" name. */
export async function exportRecoveryBackup() {
  return JSON.stringify(
    {
      format: "study-recovery-v1",
      key: KEY,
      legacyKey: LEGACY_KEY,
      ...(await storedCopies()),
      unappliedJournals: (
        await attempt(() => readCurrentDurable(KEPT_JOURNALS_KEY))
      ).raw,
    },
    null,
    2,
  );
}
/** A stored copy that failed validation while the other copy loaded. */
interface RejectedCopy {
  store:
    | "durable"
    | "local"
    | "legacy-durable"
    | "legacy-local"
    | "vault"
    | "journal";
  /** The stored bytes exactly as they were read. */
  raw: string;
  reason: string;
  /** Further refused copies when more than one store held damaged bytes;
   * they ride along in the same download. */
  others?: Omit<RejectedCopy, "others">[];
}
let rejected: RejectedCopy | undefined;
/** The copy the last `load()` refused although it returned the other one.
 * It may have been the newer checkpoint, and the next save replaces it. */
export function rejectedCopy() {
  return rejected;
}
/** A stored copy that passed validation. */
interface LoadedCopy {
  serial: number;
  record: StudyRecord;
  data: string;
  inner: string;
  store: string;
  raw: string;
}
/** The record a journal rebuilds on one of the stored copies older than it: a
 * full copy like the others, which the disk and its history can take. */
function journalCopy(
  found: SaveJournal | undefined,
  bases: LoadedCopy[],
): { copy?: LoadedCopy; reason: string } {
  if (!found) return { reason: "Error: Save integrity check failed" };
  let reason = "Error: No stored copy it was written against";
  for (const base of bases) {
    const inner = found.serial > base.serial && rebuild(found, base);
    if (!inner) continue;
    try {
      const record = parseRecord(inner),
        data = sealEnvelope(inner),
        { serial } = found;
      studyEvent("save-journal-recovered", { base: base.store });
      return {
        copy: {
          serial,
          record,
          data,
          inner,
          store: "journal",
          raw: JSON.stringify({
            format: 2,
            serial,
            data,
          } satisfies StoredSave),
        },
        reason,
      };
    } catch (error) {
      reason = String(error);
    }
  }
  return { reason };
}
export async function load() {
  // Until this load settles the tab holds no record that could be older than
  // the stored one. A failed load leaves it so: nothing is saved from the
  // placeholder record, and an imported backup then replaces what is stored.
  baseline = undefined;
  lastData = undefined;
  durableSerial = undefined;
  vaultConflict = false;
  vaultPending = undefined;
  asOnDisk = undefined;
  committed = undefined;
  inflight = undefined;
  newestJournalled = undefined;
  mirrored = undefined;
  journalFloor = 0;
  // Until this load has looked at the journal, it may hold the only copy.
  journalHeld = true;
  await noting;
  const known = vault ? await readSync() : undefined;
  sync = known;
  const copies = await storedCopies();
  // The disk copy is a help, never a gate: unreachable, the browser's own
  // copies load as before and saves keep trying to reach it.
  if (copies.vaultError)
    studyEvent("save-vault-unreadable", {
      error: briefError(copies.vaultError),
    });
  // A fresh look at storage: the first save checks for the legacy database again.
  legacyStoreGone = false;
  const unreadable = Error(
    "Saved checkpoints could not be read. Reload to retry storage access, or export a recovery backup before importing a backup.",
  );
  // An unreadable store may hold a newer checkpoint than the readable copy.
  // Starting from that older copy would overwrite unseen learning on save.
  if (copies.durableError || copies.localError || copies.journalError)
    throw unreadable;
  // An unreadable legacy copy only blocks loading while the same store has no
  // copy under the new name; once it has, the legacy one predates it.
  for (const [store, error, replacement] of [
    ["legacy-durable", copies.legacyDurableError, copies.durable],
    ["legacy-local", copies.legacyLocalError, copies.local],
  ] as const)
    if (error) {
      if (replacement === null) throw unreadable;
      studyEvent("save-legacy-read-failed", {
        store,
        error: briefError(error),
      });
    }
  const valid: LoadedCopy[] = [];
  const refused: RejectedCopy[] = [];
  const stored = [
    ["durable", copies.durable],
    ["local", copies.local],
    ["legacy-durable", copies.legacyDurable],
    ["legacy-local", copies.legacyLocal],
    ["vault", copies.vault],
  ] as const;
  for (const [store, raw] of stored)
    if (raw !== null)
      try {
        valid.push({ ...unpack(raw), store, raw });
      } catch (error) {
        refused.push({ store, raw, reason: String(error) });
      }
  // An unapplied journal is kept before anything can write over it.
  const durable = valid.find((copy) => copy.store === "durable");
  if (copies.journal === null) journalHeld = false;
  else {
    const found = readJournal(copies.journal);
    if (found && durable && durable.serial >= found.serial) {
      // Stale: IndexedDB has caught up with it.
      journalHeld = false;
      retireJournal(durable.serial);
    } else {
      const { copy, reason } = journalCopy(found, valid);
      if (copy) {
        valid.push(copy);
        journalHeld = false;
      } else {
        // It may hold work nothing else does, so it is also offered to the
        // learner like any refused copy.
        journalFloor = found?.serial ?? 0;
        journalHeld = !(await keepJournal(copies.journal));
        refused.push({ store: "journal", raw: copies.journal, reason });
        studyEvent("save-journal-unapplied", {
          error: briefError(reason),
          kept: !journalHeld,
        });
      }
    }
  }
  // Journals are written only against what IndexedDB itself holds.
  committed = durable && { serial: durable.serial, inner: durable.inner };
  const full = valid.find((copy) => copy.store === "local");
  mirrored = full
    ? { serial: full.serial, inner: full.inner }
    : copies.local !== null
      ? "damaged"
      : undefined;
  // A refused copy has no readable serial, so it may be the newer one. Keep
  // its bytes: the next save overwrites it in storage.
  rejected = valid.length
    ? refused.length > 1
      ? { ...refused[0], others: refused.slice(1) }
      : refused[0]
    : undefined;
  if (!valid.length) {
    if (copies.journal !== null || stored.some(([, raw]) => raw !== null))
      throw Error(
        "Saved checkpoints failed integrity checks. Export a recovery backup before starting over.",
      );
    markSerial((baseline = 0));
    vaultBase = 0;
    return null;
  }
  const onDisk = valid.find((copy) => copy.store === "vault");
  // Another browser saved to disk after this one last did, and this browser
  // has since saved a record that does not hold that work: newer by its
  // serial, but never to replace the disk copy.
  const diverged =
    !!onDisk &&
    !!known &&
    !untouched(onDisk.record) &&
    onDisk.serial > known.seen &&
    !known.sent.includes(onDisk.serial) &&
    !(known.replaced !== undefined && known.replaced > onDisk.serial) &&
    !valid.some((copy) => copy !== onDisk && copy.serial === onDisk.serial);
  // Newest first, except that an untouched record never wins over real work,
  // and a diverged browser copy never wins over the disk's.
  valid.sort(
    (a, b) =>
      Number(untouched(a.record)) - Number(untouched(b.record)) ||
      (diverged
        ? Number(b.store === "vault") - Number(a.store === "vault")
        : 0) ||
      b.serial - a.serial,
  );
  const newest = Math.max(...valid.map((copy) => copy.serial));
  // New saves must outrank every copy here, the set-aside ones included.
  serial = diverged ? newest : valid[0].serial;
  if (onDisk && onDisk.data === valid[0].data)
    asOnDisk = { data: onDisk.data, serial: onDisk.serial };
  // Every copy seen here is one this tab knowingly supersedes on disk, unless
  // the record loaded is the disk copy's own: it follows that copy, not a
  // later serial the same record was given in this browser. An unreadable disk may hold another browser's work, so then only what this
  // browser is known to descend from is claimed.
  // A journal is no committed browser copy: it does not raise the claim.
  const committedNewest = Math.max(
    ...valid.filter((copy) => copy.store !== "journal").map((c) => c.serial),
  );
  vaultBase =
    onDisk && (diverged || asOnDisk)
      ? onDisk.serial
      : copies.vaultError && known
        ? known.seen
        : committedNewest;
  // Noted only once a browser copy holds the disk's record: until then a
  // reload must still find the two diverged.
  if (
    onDisk &&
    onDisk.data === valid[0].data &&
    valid.some(
      (copy) =>
        copy !== onDisk &&
        copy.store !== "journal" &&
        copy.data === onDisk.data,
    )
  )
    await noteSync({ seen: onDisk.serial });
  if (valid[0].store === "vault") {
    studyEvent("save-loaded-from-disk", {
      serial,
      browser: valid.some((copy) => copy.store !== "vault"),
      ...(diverged ? { diverged: true } : {}),
    });
    // The disk copy replaces this browser's own, which the first save
    // overwrites: keep a different browser record in the disk history first.
    // The vault files a write older than its own as a conflict copy, without
    // touching the current one.
    const displaced = valid.find(
      (copy) =>
        copy.store !== "vault" &&
        copy.data !== valid[0].data &&
        !untouched(copy.record),
    );
    if (displaced && vault)
      try {
        await vault.put(VAULT_RECORD, {
          serial: displaced.serial,
          data: displaced.raw,
          base: 0,
        });
      } catch (error) {
        studyEvent("save-vault-displaced-not-filed", {
          error: briefError(error),
        });
        // Filed nowhere: a journal holding it is then not to be written over.
        await writeDurable(DISPLACED_KEY, displaced.raw).catch(() => {
          journalHeld = true;
        });
      }
  }
  // A disk copy that is missing or older than the record loaded is brought up
  // to date at once: an unchanged record is not saved again, so nothing else
  // would write it there.
  else if (
    !copies.vaultError &&
    !untouched(valid[0].record) &&
    !valid.some((copy) => copy.store === "vault" && copy.data === valid[0].data)
  )
    pushVault(valid[0].raw, serial);
  // This tab now holds the newest readable record. The marker is set to it
  // rather than compared with it: a marker left ahead of every readable copy
  // (a save that never reached storage) would otherwise refuse saves for good.
  markSerial((baseline = serial));
  // Storage already holds this record when every copy found is the newest
  // one under the current names. Anything else (a stale, refused or legacy
  // copy, or no IndexedDB copy) is put right by the first save, which
  // therefore still writes.
  if (
    !refused.length &&
    valid.some((copy) => copy.store === "durable") &&
    valid.every(
      (copy) =>
        (copy.store === "durable" ||
          copy.store === "local" ||
          copy.store === "vault") &&
        copy.data === valid[0].data,
    )
  ) {
    lastData = valid[0].data;
    lastFull = true;
    durableSerial = serial;
  }
  return valid[0].record;
}
export function flushSaves() {
  return checkpoints.flush();
}
function interruptPending(
  jobs: { state?: string; status?: string; error?: string }[] | undefined,
  message: string,
  field: "state" | "status" = "state",
) {
  for (const job of jobs ?? []) {
    if (job[field] === "pending") {
      job[field] = "interrupted";
      job.error = message;
    }
  }
}
export function recover(g: StudyRecord) {
  g.settings.displayScale = displayScale(g.settings.displayScale);
  interruptPending(
    g.study.roadmapReconciliations,
    "Roadmap review interrupted; explicit retry retains its exact snapshot.",
  );
  interruptPending(
    g.study.environmentReviews,
    "Review interrupted; retry the captured packet explicitly.",
  );
  g.study.profile ??= "development";
  if (g.study.profile === "live" && !g.study.learner)
    throw Error(
      "Live save is missing its learner ledger; refusing to reset learning state.",
    );
  if (g.study.pending && !g.study.pending.encounter.includes("/"))
    g.study.pending.encounter = `${g.id}/${g.study.pending.encounter}`;
  for (const e of Object.values(g.encounters)) e.runId ??= g.id;
  const archived = new Set(g.study.archives);
  for (const e of new Set(allEncounters(g))) {
    e.chatOpen = false;
    // resume-work.ts resends a request carrying exactly this note.
    interruptPending(e.tutorRequests, RESTARTED_TUTOR);
    // Older saves could carry an earlier session's open question into a fresh start.
    // Preserve its artifacts while removing the obsolete completion obligation.
    if (archived.has(e)) closeDirectStudy(e);
    recoverDirectStudy(e);
    delete e.generation;
    for (const s of e.submissions)
      if (s.status === "pending") {
        s.status = "error";
        s.feedback = s.completionRequest
          ? "Application restarted during evaluation. Retry the exact saved evaluation; its captured revision is retained."
          : "Application restarted during evaluation. Captured revision retained; resubmit to retry.";
        if (e.state !== "consumed") e.state = "in-progress";
      }
    interruptPending(
      e.executions,
      "Application restarted during execution. Captured code retained; run again to retry.",
      "status",
    );
  }
  for (const e of Object.values(g.encounters)) releaseSettledRequests(e);
  for (const e of g.study.archives) releaseSettledRequests(e, true);
  for (const a of g.study.assessments)
    if (a.status === "pending") {
      a.status = "review-required";
      a.provenance = RESTARTED_ASSESSMENT;
    }
  reconcileKnowledgeGaps(g);
  return g;
}
