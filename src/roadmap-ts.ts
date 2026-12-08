import type { Objective, Roadmap } from "./model";
import type { LearnerLedger } from "./learning-model";
import { parseSequentialTrack } from "./roadmap-document";

const SHA_K = Uint32Array.from({ length: 64 }, (_, i) => {
  let n = 2;
  for (let c = 0; c <= i; n++) {
    let prime = true;
    for (let d = 2; d * d <= n; d++) if (n % d === 0) prime = false;
    if (prime) c++;
  }
  const p = n - 1,
    cube = Math.cbrt(p);
  return Math.floor((cube - Math.floor(cube)) * 2 ** 32);
});
/** Synchronous SHA-256 hex digest of a string (UTF-8), so composeRoadmap can
 * stay pure and synchronous. Matches digest.ts sha256. */
export function sha256Sync(text: string) {
  const data = new TextEncoder().encode(text),
    padded = new Uint8Array(((data.length + 9 + 63) >> 6) << 6),
    view = new DataView(padded.buffer);
  padded.set(data);
  padded[data.length] = 0x80;
  view.setUint32(padded.length - 8, Math.floor((data.length * 8) / 2 ** 32));
  view.setUint32(padded.length - 4, (data.length * 8) >>> 0);
  const h = Uint32Array.from([2, 3, 5, 7, 11, 13, 17, 19], (p) =>
      Math.floor((Math.sqrt(p) % 1) * 2 ** 32),
    ),
    w = new Uint32Array(64),
    rotr = (x: number, n: number) => (x >>> n) | (x << (32 - n));
  for (let o = 0; o < padded.length; o += 64) {
    for (let i = 0; i < 16; i++) w[i] = view.getUint32(o + i * 4);
    for (let i = 16; i < 64; i++) {
      const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3),
        s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }
    let [a, b, c, d, e, f, g, hh] = h;
    for (let i = 0; i < 64; i++) {
      const t1 =
          (hh +
            (rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25)) +
            ((e & f) ^ (~e & g)) +
            SHA_K[i] +
            w[i]) >>>
          0,
        t2 =
          ((rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22)) +
            ((a & b) ^ (a & c) ^ (b & c))) >>>
          0;
      hh = g;
      g = f;
      f = e;
      e = (d + t1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (t1 + t2) >>> 0;
    }
    [a, b, c, d, e, f, g, hh].forEach((v, i) => (h[i] = (h[i] + v) >>> 0));
  }
  return Array.from(h, (n) => n.toString(16).padStart(8, "0")).join("");
}

const marker = (kind: "BEGIN" | "END", block: string) =>
  `<!-- ${kind} ${block} -->`;
/** The text of one block of a TS part: after the LF ending the BEGIN marker,
 * up to the END marker (the same rule the curriculum digest uses). */
export function tsPartBlock(part: string, block: string) {
  const begin = marker("BEGIN", block) + "\n",
    a = part.indexOf(begin),
    b = part.indexOf(marker("END", block));
  if (
    a < 0 ||
    b <= a ||
    part.split(begin).length !== 2 ||
    part.split(marker("END", block)).length !== 2
  )
    throw Error(`The adopted TS part needs exactly one ${block} block`);
  return part.slice(a + begin.length, b);
}

/** The SHA-256 of a TS part's curriculum block (its ts_curriculum_sha256). */
export const tsPartDigest = (part: string) =>
  sha256Sync(tsPartBlock(part, "TS_CURRICULUM"));

/** The TS part of a merged document, from its `# Part TS` heading through the
 * END TS_CURRICULUM marker. */
export function tsPartOf(document: string) {
  const from = document.indexOf("\n# Part TS") + 1,
    stop = marker("END", "TS_CURRICULUM"),
    to = document.indexOf(stop);
  if (from <= 0 || to < from)
    throw Error("The document has no TS part to adopt");
  return document.slice(from, to + stop.length);
}

/**
 * The live roadmap: the pinned source plus the TS track the learner adopted.
 * Without the extension the source itself is returned. The source's
 * sourceHash, raw text and every other field are never changed.
 */
export function composeRoadmap(
  source: Roadmap,
  ledger?: LearnerLedger,
): Roadmap {
  const ext = ledger?.extensions?.TS;
  if (!ext) return source;
  if (
    typeof ext.part !== "string" ||
    typeof ext.digest !== "string" ||
    tsPartDigest(ext.part) !== ext.digest
  )
    throw Error("Adopted TS extension failed its digest check");
  const ts = parseSequentialTrack(
    "TS",
    tsPartBlock(ext.part, "TS_PROGRESS"),
    tsPartBlock(ext.part, "TS_CURRICULUM"),
  );
  return { ...source, tracks: { ...source.tracks, TS: ts } };
}

/**
 * The TypeScript track's cross-track data: the PE dependency map parsed from
 * the TS curriculum ("## 3. Dependency map for PE") and progress helpers read
 * from the learner ledger.
 */
export interface PeDependency {
  /** TS topic ids this PE objective needs. */
  topics: string[];
  /** The lowest PE depth that is gated (1, or 2 for "at D2 and above"). */
  fromDepth: 1 | 2;
  /** Gated only when the task supplies frontend code: never blocks, only
   * changes the code a task asks for. */
  frontendOnly: boolean;
}

const HEADING = "## 3. Dependency map for PE";
const objectiveTopic = (id: string) => id.split(":")[1].split(".")[0];

/** PE objective ids a scope item names: one objective, a topic, or a range. */
function scopeObjectives(item: string, pe: Objective[]): string[] {
  const text = item.replace(/\s*\(all objectives\)\s*/, "").trim();
  const range =
    /^(PE:[A-Z]\d+(?:\.\d+)?)\s*[–-]\s*(PE:[A-Z]\d+(?:\.\d+)?)$/.exec(text);
  if (range) {
    const from = pe.findIndex((o) => o.id === range[1]),
      to = pe.findIndex((o) => o.id === range[2]);
    if (from < 0 || to < from)
      throw Error(`Dependency map range ${text} names unknown objectives`);
    return pe.slice(from, to + 1).map((o) => o.id);
  }
  const ids = pe
    .filter((o) =>
      /^PE:[A-Z]\d+$/.test(text) ? o.id.startsWith(`${text}.`) : o.id === text,
    )
    .map((o) => o.id);
  if (!ids.length)
    throw Error(`Dependency map names unknown PE objective ${text}`);
  return ids;
}

/** The dependency map of a TS curriculum, keyed by PE objective id. */
export function parseDependencyMap(
  curriculum: string,
  pe: Objective[],
): Record<string, PeDependency> {
  const start = curriculum.indexOf(HEADING);
  if (start < 0) return {};
  const section = curriculum.slice(start).split(/^## 4\./m)[0];
  const map: Record<string, PeDependency> = {};
  for (const line of section.split("\n")) {
    if (!line.startsWith("| PE:")) continue;
    const cells = line
      .split("|")
      .slice(1, -1)
      .map((c) => c.trim());
    const [scope, needed, note = ""] = cells;
    const fromDepth = /\bat D2 and above\b/.test(scope) ? 2 : 1;
    const topics = needed.split(",").map((t) => t.trim());
    if (!topics.length || topics.some((t) => !/^T\d{2}$/.test(t)))
      throw Error(`Dependency map row names invalid TS topics: ${needed}`);
    const frontendOnly = /Only when the task supplies frontend code/.test(note);
    const items = scope
      .replace(/\s+at D2 and above\b/, "")
      .split(",")
      .map((s) => s.trim());
    for (const item of items)
      for (const id of scopeObjectives(item, pe))
        map[id] = { topics, fromDepth: fromDepth as 1 | 2, frontendOnly };
  }
  return map;
}

const cache = new WeakMap<object, Record<string, PeDependency>>();
/** The PE dependency map of a roadmap; empty when it has no TS track. */
export function peDependencies(r: Roadmap): Record<string, PeDependency> {
  const ts = r.tracks.TS;
  if (!ts) return {};
  let map = cache.get(ts);
  if (!map) {
    map = parseDependencyMap(ts.curriculum, r.tracks.PE.objectives);
    cache.set(ts, map);
  }
  return map;
}

/**
 * The scheduler's PE-waits-for-TS rule: the TS topics a PE objective with
 * dependency `dep` still waits for at `depth`. D1 needs the TS topic at D1,
 * D2 and above need it taught (D1 and D2). Frontend-only rows and depths
 * below `fromDepth` never wait. `reached` says whether a topic is proven at a
 * depth, so the map and the scheduler can read different state shapes.
 */
export function peMissingTsTopics(
  dep: PeDependency | undefined,
  depth: number,
  reached: (topic: string, depth: number) => boolean,
): string[] {
  if (!dep || dep.frontendOnly || depth < dep.fromDepth) return [];
  return dep.topics.filter((t) =>
    depth === 1 ? !reached(t, 1) : !(reached(t, 1) && reached(t, 2)),
  );
}

/** Ledger cell ids of the TS track, in ledger order. */
const tsIds = (l: Pick<LearnerLedger, "cells">) =>
  Object.keys(l.cells).filter((id) => id.startsWith("TS:"));

/** Whether TS objective `id` is independently proven at `depth`. */
const proven = (l: Pick<LearnerLedger, "cells">, id: string, depth: number) =>
  l.cells[id]?.states[depth - 1] === "P";

/** A depth is required when its cell is not "—". */
const required = (l: Pick<LearnerLedger, "cells">, id: string, depth: number) =>
  (l.cells[id]?.states[depth - 1] ?? "—") !== "—";

/** Every required TS cell of a topic at `depth` is P (a topic with none is done). */
export function tsTopicAt(
  l: Pick<LearnerLedger, "cells">,
  topic: string,
  depth: number,
) {
  return tsIds(l)
    .filter((id) => objectiveTopic(id) === topic)
    .every((id) => !required(l, id, depth) || proven(l, id, depth));
}
/** A TS topic is taught once every objective is P at D1 and at D2. */
export const tsTopicTaught = (l: Pick<LearnerLedger, "cells">, topic: string) =>
  tsTopicAt(l, topic, 1) && tsTopicAt(l, topic, 2);

export type TsPhase = "teaching" | "d3" | "complete";
/** The TS phase for the ratio: teaching until every D1 and D2 is P, then D3
 * until every required cell is P, then complete. */
export function tsPhase(l: Pick<LearnerLedger, "cells">): TsPhase {
  const ids = tsIds(l);
  const open = (depth: number) =>
    ids.some((id) => required(l, id, depth) && !proven(l, id, depth));
  if (open(1) || open(2)) return "teaching";
  return open(3) || open(4) ? "d3" : "complete";
}

/** When a TS topic became taught: the latest independent D2 evidence of its
 * objectives (ISO time), or undefined while it is not taught or unrecorded. */
export function tsTaughtAt(
  l: Pick<LearnerLedger, "cells" | "evidence" | "reviews">,
  topic: string,
): string | undefined {
  if (!tsTopicTaught(l, topic)) return undefined;
  const ids = tsIds(l).filter((id) => objectiveTopic(id) === topic);
  const times = ids.flatMap((id) => {
    if (!required(l, id, 2)) return [];
    const fromEvidence = l.evidence
      .filter(
        (e) =>
          e.objectiveId === id && e.depth === 2 && e.outcome === "independent",
      )
      .map((e) => e.observedAt ?? e.at);
    if (fromEvidence.length) return [fromEvidence.sort().at(-1)!];
    // Without evidence, the D2 review's last independent time stands for it;
    // the D1 review is only a fallback, since it dates earlier work.
    const when = [`${id}/D2`, `${id}/D1`]
      .map(
        (k) =>
          l.reviews[k]?.lastIndependentAt ?? l.reviews[k]?.lastIndependentDate,
      )
      .find(Boolean);
    return when ? [when] : [];
  });
  return times.sort().at(-1);
}

/** TS topics in ledger (curriculum) order. */
export const tsTopics = (l: Pick<LearnerLedger, "cells">) => [
  ...new Set(tsIds(l).map(objectiveTopic)),
];
