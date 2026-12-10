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
  readCurrentDurable,
  readLegacyDurable,
  retireLegacyDurable,
  writeDurable,
} from "./storage";
import { briefError, studyEvent } from "./study-events";
import type { VaultTransport } from "./save-vault";
const KEY = "study-save-v1";
/**
 * The save's key before the rename, in localStorage and in the earlier
 * database (`LEGACY_DB` in storage.ts). Both copies are still read, so a save
 * from before the update, or from a tab still running the earlier build, is
 * never shadowed by an older one. A legacy copy is removed only after a copy
 * at least as new is safely written under the new names (see AGENTS.md).
 */
const LEGACY_KEY = "dead-air-save-v1";
/** Saves written by earlier builds hold more fields than `StudyRecord` declares
 * (legacy simulation state). They are neither read nor validated and are
 * written back unchanged. */
export function encode(g: StudyRecord) {
  return sealEnvelope(JSON.stringify(g));
}
export function decode(text: string): StudyRecord {
  const payload = openEnvelope(text);
  if (payload === undefined) throw Error("Save integrity check failed");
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
}
/** The serial of the newest save this tab's record descends from, as far as
 * the vault may know it: sent with each write so the vault can refuse a tab
 * whose record is older than the one on disk. */
let vaultBase = 0;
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
  if (!vault || vaultConflict || !toDisk) return;
  vaultPending = { payload, serial: pushed, force };
  vaultRunning ??= drainVault().finally(() => (vaultRunning = undefined));
}
async function drainVault() {
  while (vaultPending && vault && !vaultConflict) {
    const next = vaultPending;
    vaultPending = undefined;
    try {
      const result = await vault.put(VAULT_RECORD, {
        serial: next.serial,
        data: next.payload,
        base: vaultBase,
        ...(next.force ? { force: true } : {}),
      });
      if (result === "conflict") {
        vaultConflict = true;
        studyEvent("save-vault-conflict", { serial: next.serial });
        return;
      }
      vaultBase = next.serial;
      if (vaultFailing) studyEvent("save-vault-restored", {});
      vaultFailing = false;
    } catch (error) {
      // A write that reached the disk although its answer was lost must not
      // read as another browser's newer save on the next one.
      vaultBase = Math.max(vaultBase, next.serial);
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
  checkpoint: boolean;
  serial: number;
  replace: boolean;
  toDisk: boolean;
}>(
  async ({
    payload,
    checkpoint,
    serial: checkpointSerial,
    replace,
    toDisk,
  }) => {
    try {
      await writeDurable(KEY, payload);
    } catch (error) {
      // The localStorage copy already holds it; the disk copy follows.
      if (checkpoint)
        return pushVault(payload, checkpointSerial, replace, toDisk);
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
      retireLegacyLocal(checkpointSerial);
      pushVault(payload, checkpointSerial, replace, toDisk);
      return;
    }
    // The strict transaction completed: this checkpoint is on disk under the new
    // name, so older legacy copies are redundant. Removing the localStorage one
    // also frees quota for the next synchronous mirror.
    durableSerial = Math.max(durableSerial ?? 0, checkpointSerial);
    retireLegacyLocal(checkpointSerial);
    retireLegacyStore(checkpointSerial);
    pushVault(payload, checkpointSerial, replace, toDisk);
  },
);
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
  return {
    serial: stored.serial,
    record: decode(stored.data),
    data: stored.data,
  };
}
/** Whether the last full save reached the localStorage fallback copy. */
let mirrorCurrent = true;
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
  const data = encode(g);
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
  const payload = JSON.stringify({
    format: 2,
    serial: (serial = Math.max(serial + 1, Date.now() * 1000)),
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
  // crash recovery). The localStorage copy exists only while the save fits:
  // past the quota every attempt below is refused, and once the legacy copy
  // is retired the IndexedDB copy is the only one.
  if (!options.background) {
    try {
      localStorage.setItem(KEY, payload);
      checkpoint = true;
      retireLegacyLocal(serial);
    } catch (error) {
      // IndexedDB still takes this save, so nothing is shown to the learner;
      // the fallback copy, though, now stays at an older checkpoint, or is
      // absent if this save never fitted. Reported once per page load, so
      // the size breakdown costs one extra pass then and none otherwise.
      if (mirrorCurrent)
        studyEvent("save-fallback-copy-failed", {
          chars: payload.length,
          error: briefError(error),
          sizes: saveSizeBreakdown(g),
        });
    }
    if (checkpoint && !mirrorCurrent)
      studyEvent("save-fallback-copy-restored", { chars: payload.length });
    mirrorCurrent = checkpoint;
  }
  const written = checkpoints.enqueue({
    payload,
    checkpoint,
    serial,
    replace: !!options.replace,
    toDisk: !untouched(g),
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
  const [durable, local, legacyDurable, legacyLocal, onDisk] =
    await Promise.all([
      attempt(() => readCurrentDurable(KEY)),
      attempt(() => localStorage.getItem(KEY)),
      attempt(() => readLegacyDurable(LEGACY_KEY)),
      attempt(() => localStorage.getItem(LEGACY_KEY)),
      attempt(async () =>
        disk ? ((await disk.get(VAULT_RECORD))?.data ?? null) : null,
      ),
    ]);
  return {
    durable: durable.raw,
    local: local.raw,
    legacyDurable: legacyDurable.raw,
    legacyLocal: legacyLocal.raw,
    vault: onDisk.raw,
    durableError: durable.error,
    localError: local.error,
    legacyDurableError: legacyDurable.error,
    legacyLocalError: legacyLocal.error,
    vaultError: disk ? onDisk.error : undefined,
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
    },
    null,
    2,
  );
}
/** A stored copy that failed validation while the other copy loaded. */
interface RejectedCopy {
  store: "durable" | "local" | "legacy-durable" | "legacy-local" | "vault";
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
export async function load() {
  // Until this load settles the tab holds no record that could be older than
  // the stored one. A failed load leaves it so: nothing is saved from the
  // placeholder record, and an imported backup then replaces what is stored.
  baseline = undefined;
  lastData = undefined;
  durableSerial = undefined;
  vaultConflict = false;
  vaultPending = undefined;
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
  if (copies.durableError || copies.localError) throw unreadable;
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
  const valid: {
    serial: number;
    record: StudyRecord;
    data: string;
    store: string;
    raw: string;
  }[] = [];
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
  // A refused copy has no readable serial, so it may be the newer one. Keep
  // its bytes: the next save overwrites it in storage.
  rejected = valid.length
    ? refused.length > 1
      ? { ...refused[0], others: refused.slice(1) }
      : refused[0]
    : undefined;
  if (!valid.length) {
    if (stored.some(([, raw]) => raw !== null))
      throw Error(
        "Saved checkpoints failed integrity checks. Export a recovery backup before starting over.",
      );
    markSerial((baseline = 0));
    vaultBase = 0;
    return null;
  }
  // Newest first, except that an untouched record never wins over real work.
  valid.sort(
    (a, b) =>
      Number(untouched(a.record)) - Number(untouched(b.record)) ||
      b.serial - a.serial,
  );
  serial = valid[0].serial;
  // Every copy seen here is one this tab knowingly supersedes on disk.
  vaultBase = Math.max(...valid.map((copy) => copy.serial));
  if (valid[0].store === "vault") {
    studyEvent("save-loaded-from-disk", {
      serial,
      browser: valid.some((copy) => copy.store !== "vault"),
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
      void vault
        .put(VAULT_RECORD, {
          serial: displaced.serial,
          data: displaced.raw,
          base: 0,
        })
        .catch(() => {});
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
