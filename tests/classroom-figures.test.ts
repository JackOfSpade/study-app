import assert from "node:assert/strict";
import test from "node:test";
import {
  PHOTO_BUDGET_MS,
  FIGURE_BUDGET_MS,
  figureCount,
  figurePayload,
  makeFigures,
  newPictureId,
  pendingFigures,
  pendingPhotos,
  photoOf,
  pictureIdsOf,
} from "../src/classroom-figures";
import type {
  FigureEvent,
  FigureJob,
  PhotoBytes,
  PhotoJob,
  PhotoReply,
} from "../src/classroom-figures";
import {
  CLASSROOM_FIGURE_POLICY,
  CLASSROOM_POLICY,
} from "../scripts/lib/classroom-policy.mjs";
import {
  CLASSROOM_LIMITS,
  PHOTO_BLOCK_TEXT_MAX,
  slidePlainText,
} from "../scripts/lib/classroom-schema.mjs";
import { lessonText } from "../scripts/lib/lesson-schema.mjs";
import type { ClassroomDeck } from "../scripts/lib/classroom-schema.mjs";

const GOOD =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 500"><rect x="10" y="10" width="100" height="50" fill="#dde"/><text x="20" y="40" font-size="16">Queue</text></svg>';
const BAD =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 500"><script>alert(1)</script></svg>';

/** A slide: a label block, a figure block, a label block, marks 0, 1, 2. */
const slide = (id: string, figure: Record<string, unknown>) => ({
  id,
  title: `Slide ${id}`,
  blocks: [
    { kind: "prose", text: "First label" },
    figure,
    { kind: "prose", text: "Last label" },
  ],
  script:
    "Start here. [[show 0]] The first label. [[show 1]] Now the figure. [[show 2]] And the last.",
});
const pending = (shows: string) => ({
  kind: "svg",
  alt: `Alt ${shows}`,
  shows,
});
const deckOf = (...figures: Record<string, unknown>[]) =>
  ({
    v: 1,
    title: "T",
    summary: "S",
    minutes: 5,
    slides: figures.map((f, i) => slide(`s${i}`, f)),
  }) as unknown as ClassroomDeck;
const svgOf = (deck: ClassroomDeck, s: number) =>
  deck.slides[s].blocks.find((b) => b.kind === "svg") as
    { svg?: string } | undefined;

/** A clock whose timer fires only when the test says so. */
function fakeClock() {
  let handler: (() => void) | undefined;
  let cleared = false;
  return {
    setTimeout: (fn: () => void) => {
      handler = fn;
      return 1;
    },
    clearTimeout: () => {
      cleared = true;
    },
    fire: () => handler?.(),
    get cleared() {
      return cleared;
    },
  };
}
const reply = (job: FigureJob, svg: string) => ({
  requestId: job.requestId,
  svg,
  description: "d",
});
const tick = () => new Promise((resolve) => setImmediate(resolve));

test("each figure is drawn, filled into a new deck and reported", async () => {
  const deck = deckOf(pending("a"), pending("b"));
  const events: FigureEvent[] = [];
  const made = await makeFigures({
    deck,
    request: async (job) => reply(job, GOOD),
    onEvent: (e) => events.push(e),
  });
  assert.equal(svgOf(made, 0)?.svg, GOOD);
  assert.equal(svgOf(made, 1)?.svg, GOOD);
  assert.equal(
    svgOf(deck, 0)?.svg,
    undefined,
    "the deck passed in is unchanged",
  );
  assert.notEqual(made, deck);
  assert.deepEqual(events.map((e) => [e.slide, e.outcome]).sort(), [
    [0, "drawn"],
    [1, "drawn"],
  ]);
  assert.ok(events.every((e) => e.ms >= 0));
});

test("figures are requested in parallel, at most `max`, and the rest are dropped", async () => {
  const deck = deckOf(pending("a"), pending("b"), pending("c"));
  assert.equal(pendingFigures(deck).length, 3);
  assert.equal(figureCount(deck), 3);
  assert.equal(figureCount(deck, 2), 2);
  const releases: (() => void)[] = [];
  let inFlight = 0;
  let peak = 0;
  const seen: string[] = [];
  const events: FigureEvent[] = [];
  const running = makeFigures({
    deck,
    max: 2,
    onEvent: (e) => events.push(e),
    request: (job) => {
      seen.push(job.shows);
      peak = Math.max(peak, ++inFlight);
      return new Promise((resolve) =>
        releases.push(() => {
          inFlight--;
          resolve(reply(job, GOOD));
        }),
      );
    },
  });
  await tick();
  assert.deepEqual(seen, ["a", "b"], "both started before either finished");
  assert.equal(peak, 2);
  releases.forEach((release) => release());
  const made = await running;
  assert.equal(svgOf(made, 0)?.svg, GOOD);
  assert.equal(svgOf(made, 1)?.svg, GOOD);
  assert.equal(svgOf(made, 2), undefined, "the third figure is removed");
  assert.equal(made.slides[2].blocks.length, 2);
  assert.ok(events.some((e) => e.slide === 2 && e.outcome === "none"));
});

test("a figure that runs past the budget is dropped, and a late one is never added", async () => {
  const deck = deckOf(pending("fast"), pending("slow"));
  const clock = fakeClock();
  const events: FigureEvent[] = [];
  let finishSlow: () => void = () => undefined;
  let signalSeen: AbortSignal | undefined;
  const running = makeFigures({
    deck,
    clock,
    budgetMs: 1000,
    onEvent: (e) => events.push(e),
    request: (job, signal) => {
      if (job.shows === "fast") return Promise.resolve(reply(job, GOOD));
      signalSeen = signal;
      return new Promise((resolve) => {
        finishSlow = () => resolve(reply(job, GOOD));
      });
    },
  });
  await tick();
  clock.fire();
  const made = await running;
  assert.equal(svgOf(made, 0)?.svg, GOOD);
  assert.equal(svgOf(made, 1), undefined, "the slow figure is removed");
  assert.deepEqual(events.map((e) => [e.slide, e.outcome]).sort(), [
    [0, "drawn"],
    [1, "late"],
  ]);
  assert.equal(signalSeen?.aborted, true, "the shared abort stops the rest");
  const before = events.length;
  finishSlow();
  await tick();
  assert.equal(events.length, before, "a late reply reports nothing more");
  assert.equal(svgOf(made, 1), undefined);
});

test("the timer is cleared when every figure finishes in time", async () => {
  const clock = fakeClock();
  await makeFigures({
    deck: deckOf(pending("a")),
    clock,
    request: async (job) => reply(job, GOOD),
  });
  assert.equal(clock.cleared, true);
});

test("an unsafe, empty, failed or mismatched figure is removed, each with its outcome", async () => {
  const deck = deckOf(
    pending("unsafe"),
    pending("empty"),
    pending("boom"),
    pending("wrong id"),
    pending("not a string"),
  );
  const events: FigureEvent[] = [];
  const made = await makeFigures({
    deck,
    max: 6,
    onEvent: (e) => events.push(e),
    request: async (job) => {
      if (job.shows === "unsafe") return reply(job, BAD);
      if (job.shows === "empty") return reply(job, "  ");
      if (job.shows === "boom") throw new Error("relay down");
      if (job.shows === "wrong id")
        return { requestId: "other", svg: GOOD, description: "" };
      return { requestId: job.requestId, svg: 5 };
    },
  });
  made.slides.forEach((s) => {
    assert.equal(
      s.blocks.some((b) => b.kind === "svg"),
      false,
    );
  });
  assert.deepEqual(events.map((e) => [e.slide, e.outcome]).sort(), [
    [0, "unsafe"],
    [1, "none"],
    [2, "failed"],
    [3, "failed"],
    [4, "failed"],
  ]);
});

test("dropping a figure removes its mark and renumbers the later ones", async () => {
  const deck = deckOf(pending("a"));
  const made = await makeFigures({
    deck,
    request: async (job) => reply(job, ""),
  });
  const s = made.slides[0];
  assert.equal(s.blocks.length, 2);
  assert.ok(!s.script.includes("[[show 2]]"));
  assert.ok(s.script.includes("[[show 0]]"));
  assert.ok(s.script.includes("[[show 1]]"));
  assert.match(s.script, /Now the figure\. \[\[show 1\]\] And the last/);
  assert.equal((s.blocks[1] as { text: string }).text, "Last label");
  // The words of the dropped figure's part are still spoken.
  assert.match(s.script, /Now the figure/);
});

test("a deck whose figures are already drawn is returned as it is, with no request", async () => {
  const deck = deckOf({ ...pending("a"), svg: GOOD });
  let asked = 0;
  const made = await makeFigures({
    deck,
    request: async (job) => {
      asked++;
      return reply(job, GOOD);
    },
  });
  assert.equal(asked, 0);
  assert.equal(made, deck);
  assert.equal(figureCount(deck), 0);
  const none = await makeFigures({
    deck: { ...deck, slides: [] },
    request: async () => {
      throw new Error("never");
    },
  });
  assert.equal(none.slides.length, 0);
});

test("only the figures still pending are drawn", async () => {
  const deck = deckOf({ ...pending("done"), svg: GOOD }, pending("todo"));
  const seen: string[] = [];
  const made = await makeFigures({
    deck,
    request: async (job) => {
      seen.push(job.shows);
      return reply(job, GOOD);
    },
  });
  assert.deepEqual(seen, ["todo"]);
  assert.equal(svgOf(made, 0)?.svg, GOOD);
  assert.equal(svgOf(made, 1)?.svg, GOOD);
});

test("aborting the pass drops what is unfinished and still resolves", async () => {
  const deck = deckOf(pending("a"), pending("b"));
  const controller = new AbortController();
  const events: FigureEvent[] = [];
  let inner: AbortSignal | undefined;
  const running = makeFigures({
    deck,
    signal: controller.signal,
    onEvent: (e) => events.push(e),
    // Never answers and ignores its signal: the abort alone must end the pass.
    request: (_job, signal) => {
      inner = signal;
      return new Promise(() => undefined);
    },
  });
  await tick();
  controller.abort();
  const made = await running;
  assert.equal(inner?.aborted, true);
  assert.equal(pendingFigures(made).length, 0);
  assert.equal(svgOf(made, 0), undefined);
  assert.deepEqual(
    events.map((e) => e.outcome),
    ["failed", "failed"],
  );

  const already = new AbortController();
  already.abort();
  let asked = 0;
  const ended = await makeFigures({
    deck,
    signal: already.signal,
    request: async (job) => {
      asked++;
      return reply(job, GOOD);
    },
  });
  assert.equal(svgOf(ended, 0), undefined);
  assert.equal(svgOf(ended, 1), undefined);
  assert.equal(asked, 0, "nothing is asked once the pass is aborted");
});

test("it never throws: a throwing request, report or timer leaves a usable deck", async () => {
  const deck = deckOf(pending("a"), pending("b"));
  const made = await makeFigures({
    deck,
    onEvent: () => {
      throw new Error("log failed");
    },
    request: (job) => {
      if (job.shows === "a") throw new Error("sync failure");
      return Promise.resolve(reply(job, GOOD));
    },
  });
  assert.equal(svgOf(made, 0), undefined);
  assert.equal(svgOf(made, 1)?.svg, GOOD);
  const broken = await makeFigures({
    deck,
    request: async (job) => reply(job, GOOD),
    clock: {
      setTimeout: () => {
        throw new Error("no timers");
      },
      clearTimeout: () => undefined,
    },
  });
  assert.equal(pendingFigures(broken).length, 0);
  assert.equal(svgOf(broken, 0), undefined);
  assert.equal(broken.slides[0].blocks.length, 2);
});

test("the request carries the slide, the other blocks, the brief, the alt and the policy", async () => {
  const deck = deckOf(pending("the brief"));
  let job: FigureJob | undefined;
  await makeFigures({
    deck,
    request: async (j) => {
      job = j;
      return reply(j, GOOD);
    },
  });
  assert.ok(job);
  assert.equal(job.slideIndex, 0);
  assert.equal(job.blockIndex, 1);
  assert.equal(job.shows, "the brief");
  assert.equal(job.alt, "Alt the brief");
  assert.equal(job.slide.title, "Slide s0");
  assert.equal(job.slide.figure, 1);
  assert.match(job.slide.script, /\[\[show 1\]\]/, "the marks are kept");
  assert.deepEqual(
    job.slide.blocks.map((b) => b.index),
    [0, 2],
    "the figure itself is not among the other blocks",
  );
  assert.match(job.slide.blocks[0].text, /First label/);
  const payload = figurePayload(job);
  assert.deepEqual(Object.keys(payload).sort(), [
    "alt",
    "figurePolicy",
    "requestId",
    "shows",
    "slide",
  ]);
  assert.equal(payload.figurePolicy, CLASSROOM_FIGURE_POLICY);
  assert.equal(payload.requestId, job.requestId);
});

test("the class prompt teaches when to draw, which kind, and how to keep a figure honest", () => {
  for (const phrase of [
    "never as decoration",
    "no figure still shows an earlier state",
    "A board is for structure",
    "An svg block is for anything the board's boxes, arrows and sequence cannot draw",
    "a chart or plot, a map, a physical or biological picture, geometry, a timeline",
    "precise drawing brief",
    "word for word from this slide's script or blocks",
    "match the slide's script and blocks exactly",
    "use a callout rather than a text element",
    "break mark",
    "Never show the answer to a check",
  ])
    assert.ok(CLASSROOM_POLICY.includes(phrase), phrase);
});

test("the drawing prompt ports the honest-figure rules and names no sample subject", () => {
  for (const phrase of [
    "must match the script and the other blocks exactly",
    "Check each one before you answer",
    "white background, dark text, two or three muted colours",
    "14 px or larger",
    "a clear gap around every text",
    "never across it",
    "dimension line with a tick at each end",
    "a line with a break mark and a label, not as a scaled line",
    "about 800 wide and at most 500 tall",
    "draw what the script describes at that moment",
    "return an empty svg",
  ])
    assert.ok(CLASSROOM_FIGURE_POLICY.includes(phrase), phrase);
  for (const subject of ["aircraft", "vehicle", "airport", "photo of"])
    assert.ok(!CLASSROOM_FIGURE_POLICY.includes(subject), subject);
});

test("a drawn figure that would push the deck past the byte limit is dropped, so the saved class still validates", async () => {
  const big = `<svg viewBox="0 0 800 500">${'<rect x="1" y="1" width="2" height="2"/>'.repeat(300)}</svg>`;
  assert.ok(big.length < 16000);
  const filler = "w".repeat(3000);
  const base = deckOf(
    pending("a"),
    pending("b"),
    pending("c"),
    pending("d"),
    pending("e"),
  );
  // Stretch the deck to just under the limit with narration.
  const room = CLASSROOM_LIMITS.bytes - JSON.stringify(base).length;
  base.slides[0].script += ` ${filler.slice(0, Math.max(0, room - big.length - 200))}`;
  const events: FigureEvent[] = [];
  const made = await makeFigures({
    deck: base,
    request: async (job) => reply(job, big),
    onEvent: (e) => events.push(e),
  });
  assert.ok(
    new TextEncoder().encode(JSON.stringify(made)).length <=
      CLASSROOM_LIMITS.bytes,
    "the deck stays within the limit",
  );
  const kept = events.filter((e) => e.outcome === "drawn").length;
  assert.ok(kept >= 1 && kept < 5, `some drawn, some dropped (${kept})`);
  assert.ok(events.some((e) => e.outcome === "none"));
});

test("each request gets the pass's abort signal", async () => {
  const signals: AbortSignal[] = [];
  await makeFigures({
    deck: deckOf(pending("a")),
    request: async (job, signal) => {
      signals.push(signal);
      return reply(job, GOOD);
    },
  });
  assert.equal(signals.length, 1);
  assert.ok(signals[0] instanceof AbortSignal);
});

// ---------------------------------------------------------------------------
// Photos
// ---------------------------------------------------------------------------

const PNG_B64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";
const photoBlock = (search: string, over: Record<string, unknown> = {}) => ({
  kind: "photo",
  alt: `Alt ${search}`,
  search,
  shows: `Shows ${search}`,
  ...over,
});
const photoReply = (over: Partial<PhotoReply> = {}): PhotoReply => ({
  mediaType: "image/png",
  data: PNG_B64,
  width: 1,
  height: 1,
  description: "A rack of servers.",
  credit: "Ann, CC BY 4.0, via Wikimedia Commons",
  ...over,
});
const photoOfDeck = (deck: ClassroomDeck, s: number) =>
  deck.slides[s].blocks.find((b) => b.kind === "photo") as
    | { picture?: { id: string; description: string; credit?: string } }
    | undefined;
const noSvg = async (): Promise<unknown> => {
  throw new Error("no svg expected");
};

test("a photo is found, stored under a fresh id and filled into a new deck", async () => {
  const deck = deckOf(photoBlock("server rack"), pending("a"));
  assert.equal(pendingPhotos(deck).length, 1);
  assert.equal(figureCount(deck), 2);
  const stored = new Map<string, PhotoBytes>();
  const jobs: PhotoJob[] = [];
  const events: FigureEvent[] = [];
  const made = await makeFigures({
    deck,
    request: async (job) => reply(job, GOOD),
    requestPhoto: async (job) => (jobs.push(job), photoReply()),
    storePicture: async (id, photo) => void stored.set(id, photo),
    onEvent: (e) => events.push(e),
  });
  const picture = photoOfDeck(made, 0)?.picture;
  assert.match(picture?.id ?? "", /^pic-[a-f0-9]{32}$/);
  assert.equal(picture?.description, "A rack of servers.");
  assert.equal(picture?.credit, "Ann, CC BY 4.0, via Wikimedia Commons");
  assert.equal(stored.size, 1);
  const bytes = stored.get(picture!.id)!;
  assert.equal(bytes.mediaType, "image/png");
  assert.deepEqual([...bytes.bytes.slice(1, 4)], [80, 78, 71]);
  assert.equal(photoOfDeck(deck, 0)?.picture, undefined, "deck unchanged");
  assert.deepEqual(pictureIdsOf(made), [picture!.id]);
  assert.equal(jobs[0].search, "server rack");
  assert.equal(jobs[0].shows, "Shows server rack");
  assert.deepEqual(
    jobs[0].slide.blocks.map((b) => b.text),
    ["First label", "Last label"],
  );
  assert.ok(events.some((e) => e.kind === "photo" && e.outcome === "drawn"));
  assert.ok(events.some((e) => e.kind === undefined && e.outcome === "drawn"));
  assert.ok(JSON.stringify(made).length < 100_000);
});

test("a photo that comes back empty, fails, is unusable or cannot be stored is removed with its mark", async () => {
  const deck = deckOf(
    photoBlock("none"),
    photoBlock("boom"),
    photoBlock("bad"),
  );
  const events: FigureEvent[] = [];
  const made = await makeFigures({
    deck,
    maxPhotos: 3,
    request: noSvg,
    requestPhoto: async (job) => {
      if (job.search === "none") return null;
      if (job.search === "boom") throw new Error("down");
      return photoReply({ mediaType: "image/gif" });
    },
    storePicture: async () => undefined,
    onEvent: (e) => events.push(e),
  });
  for (const s of [0, 1, 2]) {
    assert.equal(photoOfDeck(made, s), undefined);
    assert.equal(made.slides[s].blocks.length, 2);
  }
  assert.deepEqual(events.map((e) => e.outcome).sort(), [
    "failed",
    "failed",
    "none",
  ]);
  const storeFails = await makeFigures({
    deck: deckOf(photoBlock("x")),
    request: noSvg,
    requestPhoto: async () => photoReply(),
    storePicture: async () => {
      throw new Error("quota");
    },
  });
  assert.equal(photoOfDeck(storeFails, 0), undefined);
  assert.equal(storeFails.slides[0].blocks.length, 2);
});

test("at most PHOTO_MAX photos are found; the rest are removed", async () => {
  const deck = deckOf(photoBlock("a"), photoBlock("b"), photoBlock("c"));
  const asked: string[] = [];
  const made = await makeFigures({
    deck,
    request: noSvg,
    requestPhoto: async (job) => (asked.push(job.search), photoReply()),
    storePicture: async () => undefined,
  });
  assert.deepEqual(asked.sort(), ["a", "b"]);
  assert.ok(photoOfDeck(made, 0)?.picture);
  assert.ok(photoOfDeck(made, 1)?.picture);
  assert.equal(photoOfDeck(made, 2), undefined);
  assert.equal(figureCount(deck), 2);
});

test("photos are removed when the pass has no way to find them", async () => {
  const made = await makeFigures({
    deck: deckOf(photoBlock("a"), pending("b")),
    request: async (job) => reply(job, GOOD),
  });
  assert.equal(photoOfDeck(made, 0), undefined);
  assert.equal(svgOf(made, 1)?.svg, GOOD);
});

test("a photo past the budget is dropped and a late one is never stored twice", async () => {
  const clock = fakeClock();
  const events: FigureEvent[] = [];
  let finish: () => void = () => undefined;
  let aborted: AbortSignal | undefined;
  const running = makeFigures({
    deck: deckOf(photoBlock("slow")),
    clock,
    request: noSvg,
    requestPhoto: (_job, signal) => {
      aborted = signal;
      return new Promise((resolve) => {
        finish = () => resolve(photoReply());
      });
    },
    storePicture: async () => undefined,
    onEvent: (e) => events.push(e),
  });
  await tick();
  clock.fire();
  const made = await running;
  assert.equal(photoOfDeck(made, 0), undefined);
  assert.equal(aborted?.aborted, true);
  assert.deepEqual(
    events.map((e) => [e.kind, e.outcome]),
    [["photo", "late"]],
  );
  finish();
  await tick();
  assert.equal(events.length, 1);
});

test("the budget is longer when photos are asked for, and an explicit one wins", async () => {
  assert.ok(PHOTO_BUDGET_MS > FIGURE_BUDGET_MS);
  const seen: number[] = [];
  const clock = {
    setTimeout: (_fn: () => void, ms: number) => (seen.push(ms), 1),
    clearTimeout: () => undefined,
  };
  const photoDeps = {
    requestPhoto: async () => photoReply(),
    storePicture: async () => undefined,
  };
  await makeFigures({
    deck: deckOf(photoBlock("a")),
    clock,
    request: noSvg,
    ...photoDeps,
  });
  await makeFigures({
    deck: deckOf(pending("a")),
    clock,
    request: async (job) => reply(job, GOOD),
    ...photoDeps,
  });
  await makeFigures({
    deck: deckOf(photoBlock("a")),
    clock,
    budgetMs: 5,
    request: noSvg,
    ...photoDeps,
  });
  assert.deepEqual(seen, [PHOTO_BUDGET_MS, FIGURE_BUDGET_MS, 5]);
});

test("an aborted pass drops its photos and a deck with a picture is left alone", async () => {
  const stop = new AbortController();
  const running = makeFigures({
    deck: deckOf(photoBlock("a")),
    signal: stop.signal,
    request: noSvg,
    requestPhoto: (_job, signal) =>
      new Promise((_resolve, reject) =>
        signal.addEventListener("abort", () => reject(new Error("stopped"))),
      ),
    storePicture: async () => undefined,
  });
  await tick();
  stop.abort();
  assert.equal(photoOfDeck(await running, 0), undefined);
  const done = deckOf(
    photoBlock("a", {
      picture: {
        id: newPictureId(),
        mediaType: "image/png",
        width: 1,
        height: 1,
        description: "d",
      },
    }),
  );
  assert.equal(pendingPhotos(done).length, 0);
  assert.equal(
    await makeFigures({ deck: done, request: noSvg }),
    done,
    "nothing pending returns the same deck",
  );
});

test("photoOf checks the type, size, base64, dimensions and words", () => {
  assert.ok(photoOf(photoReply()));
  assert.equal(
    photoOf(photoReply({ credit: undefined }))?.picture.credit,
    undefined,
  );
  for (const bad of [
    null,
    "x",
    photoReply({ mediaType: "image/svg+xml" }),
    photoReply({ data: "" }),
    photoReply({ data: "not base64!!" }),
    photoReply({ data: "abc" }),
    photoReply({ width: 0 }),
    photoReply({ height: 10_001 }),
    photoReply({ width: 1.5 }),
    photoReply({ description: "  " }),
    photoReply({ description: "x".repeat(401) }),
    photoReply({ credit: "x".repeat(241) }),
    photoReply({ data: "A".repeat(7 * 1024 * 1024) }),
  ])
    assert.equal(photoOf(bad), null, JSON.stringify(bad)?.slice(0, 80));
});

test("newPictureId makes distinct ids in the contract's form", () => {
  const a = newPictureId();
  assert.match(a, /^pic-[a-f0-9]{32}$/);
  assert.notEqual(a, newPictureId());
});

test("a photo's text is cleaned by the deck's own rules or the photo is refused", () => {
  for (const description of [
    "bad\u0085control",
    "bad\u202eoverride",
    "lone \ud83d surrogate",
    "lone \ude00 surrogate",
    "bad\u0000nul",
  ])
    assert.equal(photoOf(photoReply({ description })), null, description);
  for (const credit of ["cut \ud83d", "bidi \u2067 x", "ctl \u007f"])
    assert.equal(photoOf(photoReply({ credit })), null, credit);
  // Whitespace is collapsed exactly as the schema does, and a whole emoji is fine.
  const got = photoOf(
    photoReply({ description: "  A\n  rack \ud83d\ude00  ", credit: "  " }),
  );
  assert.equal(got?.picture.description, "A rack \ud83d\ude00");
  assert.equal(got?.picture.credit, undefined);
});

test("a deck with a made photo always validates, even when the reply had odd characters", async () => {
  const deck = deckOf(photoBlock("rack"));
  const made = await makeFigures({
    deck,
    request: noSvg,
    requestPhoto: async () => photoReply({ description: "x\u0085y" }),
    storePicture: async () => undefined,
  });
  assert.equal(photoOfDeck(made, 0), undefined, "refused, so removed");
  const ok = await makeFigures({
    deck,
    request: noSvg,
    requestPhoto: async () => photoReply({ description: "  Two   words " }),
    storePicture: async () => undefined,
  });
  const picture = photoOfDeck(ok, 0)?.picture;
  assert.equal(picture?.description, "Two words");
  assert.doesNotThrow(() => {
    lessonText(picture?.description, "d", 1, 400);
    lessonText(picture?.credit, "c", 1, 240);
  });
});

test("a block's text past the route's limit is clipped, not sent whole", async () => {
  const code = `${"x = 1\n".repeat(480)}`;
  const deck = deckOf(photoBlock("rack"));
  deck.slides[0].blocks[0] = {
    kind: "code",
    language: "python",
    code: code.slice(0, 2900),
  } as never;
  const jobs: PhotoJob[] = [];
  await makeFigures({
    deck,
    request: noSvg,
    requestPhoto: async (job) => (jobs.push(job), null),
    storePicture: async () => undefined,
  });
  const text = jobs[0].slide.blocks[0].text;
  assert.ok(
    slidePlainText({ ...deck.slides[0], blocks: [deck.slides[0].blocks[0]] })
      .shown.length > PHOTO_BLOCK_TEXT_MAX,
    "the unclipped shown text is over the limit",
  );
  assert.ok(text.length <= PHOTO_BLOCK_TEXT_MAX);
  assert.ok(text.endsWith("…"));
});

test("the byte room charges a photo's exact serialized size", async () => {
  const deck = deckOf(photoBlock("a"), photoBlock("b"));
  // Two photos in two slides; leave room for exactly one.
  const stored: string[] = [];
  const probe = await makeFigures({
    deck,
    request: noSvg,
    requestPhoto: async () => photoReply(),
    storePicture: async (id) => void stored.push(id),
  });
  const grown =
    new TextEncoder().encode(JSON.stringify(probe)).length -
    new TextEncoder().encode(JSON.stringify(deck)).length;
  const dropped = [photoBlock("a"), photoBlock("b")];
  assert.equal(dropped.length, 2);
  // The probe added two photos; one photo costs half of the growth, mark removal aside.
  assert.ok(grown > 0);
  const base = deckOf(photoBlock("a"), photoBlock("b"));
  const used = new TextEncoder().encode(JSON.stringify(base)).length;
  const onePhoto = grown / 2;
  // Leave 10 bytes less room than one photo really adds: neither may be kept.
  base.slides[0].script += ` ${"w".repeat(Math.max(0, CLASSROOM_LIMITS.bytes - used - Math.ceil(onePhoto) + 10))}`;
  const discarded: string[] = [];
  const made = await makeFigures({
    deck: base,
    request: noSvg,
    requestPhoto: async () => photoReply(),
    storePicture: async () => undefined,
    discardPicture: (id) => void discarded.push(id),
  });
  assert.ok(
    new TextEncoder().encode(JSON.stringify(made)).length <=
      CLASSROOM_LIMITS.bytes,
  );
  assert.equal(pictureIdsOf(made).length, 0);
  assert.equal(
    discarded.length,
    2,
    "the stored photos that did not fit are let go",
  );
});

test("a photo stored too late, or that fits no room, is discarded", async () => {
  const stop = new AbortController();
  let finishStore: () => void = () => undefined;
  const discarded: string[] = [];
  const running = makeFigures({
    deck: deckOf(photoBlock("a")),
    signal: stop.signal,
    request: noSvg,
    requestPhoto: async () => photoReply(),
    storePicture: () =>
      new Promise<void>((resolve) => {
        finishStore = resolve;
      }),
    discardPicture: (id) => void discarded.push(id),
  });
  await tick();
  stop.abort();
  const made = await running;
  assert.equal(photoOfDeck(made, 0), undefined);
  assert.deepEqual(discarded, []);
  finishStore();
  await tick();
  assert.equal(
    discarded.length,
    1,
    "the row written after the pass is removed",
  );
  assert.match(discarded[0], /^pic-[a-f0-9]{32}$/);
});

test("a photo whose write failed is let go in case a row was left", async () => {
  const discarded: string[] = [];
  const made = await makeFigures({
    deck: deckOf(photoBlock("a")),
    request: noSvg,
    requestPhoto: async () => photoReply(),
    storePicture: async () => {
      throw new Error("quota");
    },
    discardPicture: (id) => void discarded.push(id),
  });
  assert.equal(photoOfDeck(made, 0), undefined);
  assert.equal(discarded.length, 1);
});

test("the teacher is not told about a photo that is not on screen", () => {
  const id = newPictureId();
  const entry = {
    id: "s",
    title: "T",
    blocks: [
      {
        kind: "photo",
        alt: "A rack",
        search: "rack",
        shows: "a rack",
        picture: {
          id,
          mediaType: "image/png",
          width: 1,
          height: 1,
          description: "Servers in a rack.",
        },
      },
      { kind: "prose", text: "Label" },
    ],
    script: "Hello. [[show 0]] See. [[show 1]] Label.",
  } as never;
  assert.match(
    slidePlainText(entry).shown,
    /Photo: A rack\. Servers in a rack\./,
  );
  assert.match(slidePlainText(entry, (x) => x === id).shown, /Photo: A rack/);
  const hidden = slidePlainText(entry, () => false).shown;
  assert.doesNotMatch(hidden, /Photo/);
  assert.doesNotMatch(hidden, /Servers in a rack/);
  assert.match(hidden, /Label/);
});
