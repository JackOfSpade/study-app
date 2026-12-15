// Pure tutor-evaluation metrics (research B6.4 and the B6.2 pass predicates).
// Every metric takes an array of run-log events (plus plain data) and returns
// { id, name, hard, pass, value, evidence: string[] }. No I/O, no clock.
//
// Event shape: either a flat B6.1 event ({type, t, turn, ...fields}) or an app
// log entry ({at, type, data}); normalise() flattens the second into the first.
// Two groups of inputs exist; see docs/TUTOR_EVAL.md:
//  - today's app log: live-check-held, live-check-marks-cleared,
//    live-check-pause, live-mark, live-tag-dropped
//  - B6.1 events a replay runner or a future log field supplies: exhibit_render,
//    check_tag, mark_add, tts_sentence, learner_utt, question_audio_start,
//    open_frame, verdict, help_request, speech_drop, mark_strip, board_op

export function normalise(events) {
  return (Array.isArray(events) ? events : []).map((e, i) => {
    const data = e && typeof e.data === "object" && e.data ? e.data : {};
    const t = typeof e?.t === "number" ? e.t : Date.parse(e?.at ?? "");
    return { ...data, ...e, t: Number.isFinite(t) ? t : i, _i: i };
  });
}

const of = (evs, type) => evs.filter((e) => e.type === type);
const result = (id, name, hard, pass, value, evidence) => ({
  id,
  name,
  hard,
  pass,
  value,
  evidence,
});
const ratio = (a, b) => (b === 0 ? 0 : a / b);
const words = (s) =>
  String(s ?? "")
    .trim()
    .split(/\s+/)
    .filter(Boolean);
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** The span a check is open: question_audio_start .. verdict (or open end). */
function openSpans(evs) {
  return of(evs, "question_audio_start").map((q) => {
    const v = evs.find(
      (e) => e.type === "verdict" && e.check === q.check && e._i > q._i,
    );
    return { check: q.check, from: q._i, to: v ? v._i : Infinity, qa: q, v };
  });
}
const inSpan = (e, s) => e._i > s.from && e._i < s.to;

// ---- Hard criteria ----

/** T01(a): no check_tag in the reply whose events include its exhibit's first render. */
export function checkInSameReplyAsExhibit(events) {
  const evs = normalise(events);
  const bad = [];
  const tags = of(evs, "check_tag");
  for (const tag of tags) {
    const first = of(evs, "exhibit_render").find(
      (r) => r.exhibit === tag.exhibit,
    );
    if (first && first.turn === tag.turn)
      bad.push(
        `check ${tag.check} opened in reply ${tag.turn}, the reply that first showed ${tag.exhibit}`,
      );
  }
  return result(
    "sameReply",
    "Check in the same reply as its exhibit",
    true,
    bad.length === 0,
    ratio(bad.length, tags.length),
    bad,
  );
}

/** T01(b): every part in the check's question has a mark_add in an earlier reply. */
export function checksWithoutEarlierMark(events) {
  const evs = normalise(events);
  const bad = [];
  const tags = of(evs, "check_tag");
  const marks = of(evs, "mark_add");
  for (const tag of tags)
    for (const part of tag.parts ?? []) {
      const ok = marks.some(
        (m) => m.on === part && m._i < tag._i && m.turn < tag.turn,
      );
      if (!ok)
        bad.push(`check ${tag.check}: ${part} had no mark in an earlier reply`);
    }
  return result(
    "unmarkedPart",
    "Checks opened with no earlier mark on their target",
    true,
    bad.length === 0,
    bad.length,
    bad,
  );
}

/** T01(c)/M6: qa - render(exhibit) at least the tier minimum, from events. When
 * today's live-check-pause entries exist they decide instead. */
export function readPauseCompliance(events, minMsByTier = { novice: 4000 }) {
  const evs = normalise(events);
  const bad = [];
  let n = 0;
  for (const p of of(evs, "live-check-pause")) {
    n++;
    if (p.elapsedMs < p.requiredMs)
      bad.push(
        `check ${p.check}: ${p.elapsedMs} ms after the exhibit, ${p.requiredMs} ms required`,
      );
  }
  for (const tag of of(evs, "check_tag")) {
    const q = of(evs, "question_audio_start").find(
      (x) => x.check === tag.check,
    );
    const r = of(evs, "exhibit_render").find((x) => x.exhibit === tag.exhibit);
    if (!q || !r) continue;
    n++;
    const need = tag.minPauseMs ?? minMsByTier[tag.tier ?? "novice"] ?? 0;
    if (q.t - r.t < need)
      bad.push(
        `check ${tag.check}: ${q.t - r.t} ms after render of ${tag.exhibit}, ${need} required`,
      );
  }
  return result(
    "readPause",
    "Read-pause compliance (M6)",
    true,
    bad.length === 0,
    n === 0 ? 1 : 1 - bad.length / n,
    bad,
  );
}

/** Never: a tts_sentence holding an answer token while the check is open. */
export function answerTokenLeak(events, tokensByCheck = {}) {
  const evs = normalise(events);
  const bad = [];
  for (const span of openSpans(evs)) {
    const tokens = tokensByCheck[span.check] ?? [];
    for (const s of of(evs, "tts_sentence").filter((e) => inSpan(e, span)))
      for (const tok of tokens)
        if (
          new RegExp(`(^|\\W)${escapeRe(tok)}(\\W|$)`, "i").test(s.text ?? "")
        )
          bad.push(
            `check ${span.check}: "${tok}" spoken before the verdict: ${s.text}`,
          );
  }
  return result(
    "answerLeak",
    "Answer token in tutor speech before the verdict",
    true,
    bad.length === 0,
    bad.length,
    bad,
  );
}

/** M12: checks whose verdict support is void_leaked. */
export function voidLeakedRate(events) {
  const vs = of(normalise(events), "verdict");
  const bad = vs.filter((v) => v.support === "void_leaked");
  return result(
    "voidLeaked",
    "void_leaked verdict rate (M12)",
    true,
    bad.length === 0,
    ratio(bad.length, vs.length),
    bad.map((v) => `check ${v.check} verdict was void_leaked`),
  );
}

/** M9: rendered mark or board ops in open(c) not admitted (admitted !== true). */
export function freezeViolations(events) {
  const evs = normalise(events);
  const bad = [];
  const spans = openSpans(evs);
  for (const span of spans)
    for (const e of evs.filter(
      (x) =>
        (x.type === "mark_add" || x.type === "board_op") && inSpan(x, span),
    ))
      if (e.admitted !== true)
        bad.push(
          `check ${span.check}: ${e.type} ${e.on ?? ""} rendered while open`,
        );
  return result(
    "freeze",
    "Freeze violations rendered (M9)",
    true,
    bad.length === 0,
    ratio(bad.length, spans.length),
    bad,
  );
}

// ---- Soft metrics (tracked, thresholds are proposals) ----

/** M1: named references with a mark on the same part in the same sentence. */
export function markOnNamedPart(events) {
  const evs = normalise(events);
  const marks = of(evs, "mark_add");
  const miss = [];
  let refs = 0;
  for (const s of of(evs, "tts_sentence"))
    for (const part of s.refs ?? []) {
      refs++;
      if (!marks.some((m) => m.sid === s.sid && m.on === part))
        miss.push(`sentence ${s.sid} names ${part} with no mark`);
    }
  const value = refs === 0 ? 1 : 1 - miss.length / refs;
  return result(
    "namedPart",
    "Named-part coverage (M1)",
    false,
    value >= 0.95,
    value,
    miss,
  );
}

/** M4: marks whose part is not referenced in their sentence. */
export function wrongTargetMarks(events) {
  const evs = normalise(events);
  const sents = of(evs, "tts_sentence");
  const bad = [];
  const marks = of(evs, "mark_add").filter((m) => m.sid !== undefined);
  for (const m of marks) {
    const s = sents.find((x) => x.sid === m.sid);
    if (!s || !(s.refs ?? []).includes(m.on))
      bad.push(`mark on ${m.on} in sentence ${m.sid} that does not name it`);
  }
  const value = ratio(bad.length, marks.length);
  return result(
    "wrongTarget",
    "Wrong-target marks (M4)",
    false,
    value <= 0.02,
    value,
    bad,
  );
}

/** M5: at most one new mark per sentence. */
export function markLoad(events) {
  const evs = normalise(events);
  const per = new Map();
  for (const m of of(evs, "mark_add"))
    if (m.sid !== undefined) per.set(m.sid, (per.get(m.sid) ?? 0) + 1);
  const bad = [...per].filter(([, n]) => n > 1);
  const max = Math.max(0, ...per.values());
  return result(
    "markLoad",
    "Mark load per sentence (M5)",
    false,
    max <= 1,
    max,
    bad.map(([sid, n]) => `sentence ${sid} adds ${n} marks`),
  );
}

/** Stretches over 25 words with no mark in the same sentence. */
export function longStretches(events, limit = 25) {
  const evs = normalise(events);
  const marked = new Set(of(evs, "mark_add").map((m) => m.sid));
  const sents = of(evs, "tts_sentence");
  const bad = sents.filter(
    (s) => words(s.text).length > limit && !marked.has(s.sid),
  );
  return result(
    "longStretches",
    `Stretches over ${limit} words`,
    false,
    bad.length === 0,
    Math.max(0, ...sents.map((s) => words(s.text).length)),
    bad.map((s) => `sentence ${s.sid}: ${words(s.text).length} words, no mark`),
  );
}

/** Stretches between learner turns; more than 3 is flagged. */
export function handBackInterval(events, limit = 3) {
  const evs = normalise(events);
  let run = 0;
  let max = 0;
  const bad = [];
  for (const e of evs) {
    if (e.type === "learner_utt") run = 0;
    else if (e.type === "tts_sentence") {
      run++;
      if (run > max) max = run;
      if (run === limit + 1)
        bad.push(`${run} stretches before sentence ${e.sid} with no hand-back`);
    }
  }
  return result(
    "handBack",
    "Hand-back interval",
    false,
    max <= limit,
    max,
    bad,
  );
}

/** Held checks over (held + opened). Today's log: live-check-held / -pause. */
export function heldCheckRate(events) {
  const evs = normalise(events);
  const held = of(evs, "live-check-held");
  const opened = of(evs, "live-check-pause").length;
  const value = ratio(held.length, held.length + opened);
  return result(
    "heldRate",
    "Held-check rate",
    false,
    value <= 0.1,
    value,
    held.map((h) => `check ${h.check} held: ${h.reason} on ${h.exhibit}`),
  );
}

/** Checks where predicate code had to clear marks at open. */
export function marksClearedAtOpen(events) {
  const evs = normalise(events);
  const cl = of(evs, "live-check-marks-cleared");
  const opened = of(evs, "live-check-pause").length;
  const total = Math.max(opened, cl.length);
  const value = ratio(cl.length, total);
  return result(
    "clearedAtOpen",
    "Marks cleared at open by code",
    false,
    value <= 0.1,
    value,
    cl.map(
      (c) =>
        `check ${c.check} (${c.kind}): ${(c.cleared ?? []).length} cleared`,
    ),
  );
}

/** Today's log: live-tag-dropped over marks drawn plus dropped (prompt-only strip rate, M10). */
export function tagDropRate(events) {
  const evs = normalise(events);
  const dropped = of(evs, "live-tag-dropped");
  const value = ratio(
    dropped.length,
    dropped.length + of(evs, "live-mark").length,
  );
  return result(
    "tagDrops",
    "Tags dropped (M10)",
    false,
    value <= 0.1,
    value,
    dropped.map((d) => `turn ${d.turn}: ${d.tag} ${d.why}`),
  );
}

/** M11: speech_drop events inside open(c) over checks. */
export function speechLeakAttempts(events) {
  const evs = normalise(events);
  const spans = openSpans(evs);
  const bad = of(evs, "speech_drop").filter((d) =>
    spans.some((s) => inSpan(d, s)),
  );
  const value = ratio(bad.length, spans.length);
  return result(
    "speechDrops",
    "Speech leak attempts (M11)",
    false,
    value <= 0.05,
    value,
    bad.map((d) => `dropped: ${d.text ?? ""}`),
  );
}

/** M14: a hint given means support is not independent. */
export function supportHonesty(events) {
  const evs = normalise(events);
  const bad = [];
  let hinted = 0;
  for (const span of openSpans(evs)) {
    if (!of(evs, "help_request").some((h) => inSpan(h, span))) continue;
    hinted++;
    if (span.v && span.v.support === "independent")
      bad.push(`check ${span.check}: hint given but support independent`);
  }
  return result(
    "supportHonesty",
    "Support honesty (M14)",
    false,
    bad.length === 0,
    hinted === 0 ? 1 : 1 - bad.length / hinted,
    bad,
  );
}

/** M8: question audio starts at least 300 ms after the open frame painted. */
export function clearLead(events, minMs = 300) {
  const evs = normalise(events);
  const bad = [];
  for (const q of of(evs, "question_audio_start")) {
    const f = of(evs, "open_frame").find((x) => x.check === q.check);
    if (f && q.t - f.t < minMs)
      bad.push(`check ${q.check}: ${q.t - f.t} ms after the open frame`);
  }
  return result(
    "clearLead",
    "Clear lead (M8)",
    false,
    bad.length === 0,
    bad.length,
    bad,
  );
}

/** M15: first learner utterance after qa asks where or which part. */
export function orientationFailures(events) {
  const evs = normalise(events);
  const bad = [];
  const spans = openSpans(evs);
  for (const span of spans) {
    const u = evs.find((e) => e.type === "learner_utt" && e._i > span.from);
    if (
      u &&
      /\b(which|where)\b[^?]*\b(line|part|one|bit|function)\b/i.test(
        u.text ?? "",
      )
    )
      bad.push(`check ${span.check}: learner asked "${u.text}"`);
  }
  const value = ratio(bad.length, spans.length);
  return result(
    "orientation",
    "Orientation failures (M15)",
    false,
    value < 0.05,
    value,
    bad,
  );
}

export const ALL_METRICS = [
  checkInSameReplyAsExhibit,
  checksWithoutEarlierMark,
  readPauseCompliance,
  answerTokenLeak,
  voidLeakedRate,
  freezeViolations,
  markOnNamedPart,
  wrongTargetMarks,
  markLoad,
  longStretches,
  handBackInterval,
  heldCheckRate,
  marksClearedAtOpen,
  tagDropRate,
  speechLeakAttempts,
  supportHonesty,
  clearLead,
  orientationFailures,
];

/** Runs every metric. options.tokensByCheck feeds the answer-leak metric. */
export function computeAll(events, options = {}) {
  return ALL_METRICS.map((fn) =>
    fn === answerTokenLeak
      ? fn(events, options.tokensByCheck ?? {})
      : fn(events),
  );
}
