import { readFileSync } from "node:fs";
import { expect, test, type Page, type Route } from "@playwright/test";
import { PROGRESS_TEXT, planFixture } from "../class-plan-fixture";
import { mockClaudeStudy, waitForStudyApp } from "./study-harness";

// Drawing on the slides, in a real browser, with the relay fully mocked (the
// same stand-in as live-class.spec.ts, cut down to what a class with two
// exhibits and no figures needs). The tutor's scripted reply circles a line of
// code, draws an arrow between two table cells, highlights quoted words and
// underlines a line with a few words written beside it: the drawing layer
// must hold four marks whose ink is where their targets are, keep them there
// when the window changes size, and draw the same marks again when the class
// is watched as a recording. The tutor also sketches on the scratch board,
// twice: each change is drawn in by hand, stroke by stroke, and so is the
// recording of it.

interface Tag {
  name: string;
  attrs: Record<string, string>;
  at: number;
  body?: string;
}
type Line = { say: { text: string; tags: Tag[] } };

const say = (
  text: string,
  before: [string, Record<string, string>?][] = [],
  after: [string, Record<string, string>?][] = [],
): Line => ({
  say: {
    text,
    tags: [
      ...before.map(([name, attrs]) => ({ name, attrs: attrs ?? {}, at: 0 })),
      ...after.map(([name, attrs]) => ({
        name,
        attrs: attrs ?? {},
        at: text.length,
      })),
    ],
  },
});

const SHOWN = "Here is the code and its costs.";
const CIRCLED = "This line adds at the back.";
const POINTED = "This cost goes with that one.";
const LIT = "And this call takes from the front.";
const WROTE = "The first line starts with an empty queue.";
/** What the underline writes beside its line, by hand. */
const WORDS = "starts empty";
const SKETCHED = "Here is a sketch of that queue on the board.";
const MISSED = "Nothing is drawn for this.";
const ADDED = "And here is where the next one would go in the line.";

/** A change to the scratch board, said with the start of a sentence. */
const board = (text: string, elements: unknown[]): Line => ({
  say: {
    text,
    tags: [
      {
        name: "board",
        attrs: {},
        at: 0,
        body: JSON.stringify({ ops: [{ op: "add", elements }] }),
      },
    ],
  },
});
/** The first change: a box with a label and a line of text (elements 0, 1);
 * the second adds one more box (element 2). */
const FIRST_SKETCH = [
  { id: "front", type: "rect", x: 100, y: 100, w: 240, h: 120, label: "front" },
  { id: "note", type: "text", x: 420, y: 170, text: "3 then 7" },
];
const SECOND_SKETCH = [
  { id: "back", type: "rect", x: 100, y: 320, w: 240, h: 120, label: "back" },
];
/** Long enough on the silent clock that the marks can be looked at while a
 * recording is still playing. */
const FAREWELL =
  "That is everything for today, and you followed every single step of it, one after another, so well done and see you next time.";

function reply(note: string): Line[] {
  if (note.includes("Learner (typed)"))
    return [board(ADDED, SECOND_SKETCH), say(FAREWELL, [], [["end-class"]])];
  return [
    say(SHOWN, [
      ["show", { id: "x1" }],
      ["show", { id: "x2" }],
    ]),
    say(CIRCLED, [["mark", { kind: "circle", on: "x1.L2" }]]),
    say(POINTED, [["mark", { kind: "arrow", from: "x2.r1c1", to: "x2.r2c2" }]]),
    say(LIT, [["mark", { kind: "highlight", quote: "q.popleft()", in: "x1" }]]),
    say(WROTE, [["mark", { kind: "underline", on: "x1.L1", text: WORDS }]]),
    board(SKETCHED, FIRST_SKETCH),
    // Words that are not on the exhibit: dropped, never guessed at.
    say(
      MISSED,
      [["mark", { kind: "underline", quote: "q.popright()", in: "x1" }]],
      [["wait", { s: "120" }]],
    ),
  ];
}

const json = (route: Route, body: unknown) =>
  route.fulfill({
    contentType: "application/json",
    body: JSON.stringify(body),
  });

async function mockLiveClass(page: Page) {
  const study = await mockClaudeStudy(page);
  study.setCapabilities([
    "generate",
    "tutor",
    "assess",
    "lesson",
    "lesson-chat",
    "classroom",
    "classroom-turn",
    "topic-intake",
    "class-plan",
  ]);
  const live = {
    opens: [] as any[],
    openerOpens: [] as any[],
    notes: [] as string[],
  };

  await page.route("**/api/bridge", async (route) => {
    const body = route.request().postDataJSON();
    if (body?.operation !== "class-plan") return route.fallback();
    const answer = { requestId: body.payload.requestId, plan: planFixture() };
    return route
      .fulfill(
        body.stream
          ? {
              contentType: "application/x-ndjson",
              body: [{ text: PROGRESS_TEXT }, { answer }]
                .map((l) => `${JSON.stringify(l)}\n`)
                .join(""),
            }
          : { contentType: "application/json", body: JSON.stringify(answer) },
      )
      .catch(() => {});
  });

  await page.route("**/api/live/*", async (route) => {
    const path = new URL(route.request().url()).pathname;
    const body = route.request().postDataJSON();
    if (path.endsWith("/open")) {
      // The opener's own session is told apart: it is not the tutor's.
      if (body.role === "opener") {
        live.openerOpens.push(body);
        return json(route, {
          sessionId: `o${live.openerOpens.length}`,
          ms: 5,
        });
      }
      live.opens.push(body);
      return json(route, { sessionId: `s${live.opens.length}`, ms: 5 });
    }
    if (path.endsWith("/restart"))
      return json(route, { sessionId: body.sessionId, ms: 5 });
    if (path.endsWith("/turn")) {
      // An opener turn gets no words, so no opener is ever spoken here.
      if (String(body.sessionId).startsWith("o"))
        return route.fulfill({
          contentType: "application/x-ndjson",
          body: `${JSON.stringify({ done: { ms: 5, firstSayMs: null, aborted: false, usage: null, costUsd: null } })}\n`,
        });
      live.notes.push(body.note);
      const done = {
        done: {
          ms: 20,
          firstSayMs: 5,
          aborted: false,
          usage: null,
          costUsd: null,
        },
      };
      return route.fulfill({
        contentType: "application/x-ndjson",
        body: [...reply(body.note), done]
          .map((l) => `${JSON.stringify(l)}\n`)
          .join(""),
      });
    }
    if (path.endsWith("/abort")) return json(route, { aborted: false });
    if (path.endsWith("/close")) return json(route, { closed: true });
    if (path.endsWith("/beat")) return json(route, {});
    return json(route, { error: "No such live route", code: "LIVE_BAD" });
  });
  return live;
}

async function startClass(page: Page) {
  await page.evaluate(() => {
    (window as any).__studyApp.record.study.learner.reviews = {};
  });
  await page.locator("#study-next").click();
  const dialog = page.locator("#rate-topics");
  await expect(dialog).toBeVisible();
  await dialog
    .locator("textarea.know-text")
    .fill("I have heard of it but I am not sure what it is.");
  await dialog.getByRole("button", { name: "Continue", exact: true }).click();
  await expect(dialog).toBeHidden();
  await expect(page.locator("#study-classroom-slot")).toBeVisible();
}

const marks = (page: Page) => page.locator(".live-marks .live-mark");

interface Seen {
  kinds: string[];
  verdicts: string[];
  /** Whether every stroke of every mark has ink. */
  inked: boolean;
  /** The ink of each mark, as path data. */
  ink: string[][];
  /** Where each mark's ink is, and where what it points at is (viewport px). */
  circle: { ink: number[]; target: number[] };
  arrow: { ink: number[]; from: number[]; to: number[] };
  highlight: { ink: number[]; target: number[] };
  underline: { ink: number[]; target: number[] };
  /** The layer the marks are drawn on, and the stage content it covers. */
  layer: number[];
  content: number[];
}

/** Reads the drawing layer and the targets from the page as they are now. */
const look = (page: Page) =>
  page.evaluate((): Seen => {
    const box = (el: Element | null) => {
      const r = el!.getBoundingClientRect();
      return [r.left, r.top, r.right, r.bottom];
    };
    /** The box round the ink of one mark: its paths, not its label. */
    const inkOf = (kind: string) => {
      const paths = [
        ...document.querySelectorAll(
          `.live-mark[data-kind="${kind}"] .live-mark-ink`,
        ),
      ].map(box);
      return [
        Math.min(...paths.map((p) => p[0])),
        Math.min(...paths.map((p) => p[1])),
        Math.max(...paths.map((p) => p[2])),
        Math.max(...paths.map((p) => p[3])),
      ];
    };
    const x1 = document.querySelector('.live-exhibit[data-exhibit="x1"]')!;
    const x2 = document.querySelector('.live-exhibit[data-exhibit="x2"]')!;
    const lineText = (n: number) =>
      x1.querySelector(`[data-line="${n}"] .lesson-line-text`) ??
      x1.querySelector(`[data-line="${n}"]`);
    /** Where the words of a line are (the span itself may run on to the
     * panel's edge). The quoted words are exactly the third line's text. */
    const words = (n: number) => {
      const range = document.createRange();
      range.selectNodeContents(lineText(n)!);
      const r = range.getBoundingClientRect();
      return [r.left, r.top, r.right, r.bottom];
    };
    const groups = [...document.querySelectorAll(".live-marks .live-mark")];
    return {
      kinds: groups.map((g) => g.getAttribute("data-kind") ?? ""),
      verdicts: groups.map((g) => g.getAttribute("data-verdict") ?? ""),
      inked: groups.every((g) =>
        [...g.querySelectorAll(".live-mark-ink")].every(
          (p) => (p.getAttribute("d") ?? "").length > 20,
        ),
      ),
      ink: groups.map((g) =>
        [...g.querySelectorAll(".live-mark-ink")].map(
          (p) => p.getAttribute("d") ?? "",
        ),
      ),
      circle: { ink: inkOf("circle"), target: words(2) },
      arrow: {
        ink: inkOf("arrow"),
        from: box(x2.querySelector('td[data-row="1"][data-col="1"]')),
        to: box(x2.querySelector('td[data-row="2"][data-col="2"]')),
      },
      highlight: {
        ink: inkOf("highlight"),
        target: words(3),
      },
      underline: { ink: inkOf("underline"), target: words(1) },
      layer: box(document.querySelector(".live-marks")),
      content: box(document.querySelector(".live-stage-content")),
    };
  });

/** Lets a mark be a hand's breadth off: a wobble is not a miss. */
const SLACK = 3;
const covers = (outer: number[], inner: number[], slack = SLACK) =>
  outer[0] <= inner[0] + slack &&
  outer[1] <= inner[1] + slack &&
  outer[2] >= inner[2] - slack &&
  outer[3] >= inner[3] - slack;
const grown = (r: number[], by: number) => [
  r[0] - by,
  r[1] - by,
  r[2] + by,
  r[3] + by,
];
const touches = (a: number[], b: number[]) =>
  a[0] <= b[2] && a[2] >= b[0] && a[1] <= b[3] && a[3] >= b[1];

/** The four marks are where the things they point at are. */
function expectOnTarget(seen: Seen) {
  expect(seen.kinds).toEqual(["circle", "arrow", "highlight", "underline"]);
  expect(seen.verdicts).toEqual([
    "on_target",
    "on_target",
    "on_target",
    "on_target",
  ]);
  expect(seen.inked).toBe(true);
  // The loop goes round the whole line of code, and is not the whole panel.
  expect(covers(seen.circle.ink, seen.circle.target)).toBe(true);
  expect(seen.circle.ink[3] - seen.circle.ink[1]).toBeLessThan(
    3 * (seen.circle.target[3] - seen.circle.target[1]) + 30,
  );
  // The arrow runs from one cell to the other: its ink comes up to both
  // (it stops at a cell's words, not at its middle), starts on the first
  // cell's row and ends on the second's.
  const reach = grown(seen.arrow.ink, 24);
  expect(touches(reach, seen.arrow.from)).toBe(true);
  expect(touches(reach, seen.arrow.to)).toBe(true);
  expect(seen.arrow.ink[2] - seen.arrow.ink[0]).toBeGreaterThan(
    (seen.arrow.to[0] - seen.arrow.from[0]) * 0.5,
  );
  expect(seen.arrow.ink[3]).toBeGreaterThan(seen.arrow.to[1]);
  // The highlight lies over the quoted words.
  expect(covers(seen.highlight.ink, seen.highlight.target, 6)).toBe(true);
  expect(seen.highlight.ink[3] - seen.highlight.ink[1]).toBeLessThan(
    2.5 * (seen.highlight.target[3] - seen.highlight.target[1]),
  );
  // The underline (with its words) is at the first line: it overlaps the
  // line's words across, and is no further down than a line or two below.
  expect(touches(grown(seen.underline.ink, 4), seen.underline.target)).toBe(
    true,
  );
  // The layer covers the stage's content and nothing is drawn outside it.
  expect(covers(seen.layer, seen.content, 1)).toBe(true);
  for (const ink of [seen.circle.ink, seen.arrow.ink, seen.highlight.ink])
    expect(covers(grown(seen.layer, 2), ink, 0)).toBe(true);
}

/** Waits until every mark has finished being drawn (its ink stops changing). */
async function settled(page: Page) {
  let last = "";
  await expect
    .poll(
      async () => {
        const now = JSON.stringify((await look(page)).ink);
        const same = now === last;
        last = now;
        return same;
      },
      { intervals: [400], timeout: 15_000 },
    )
    .toBe(true);
  return look(page);
}

/** One moment of the ink in the page: how much of the underline's words and
 * of each element of the scratch board is drawn (the summed length of their
 * path data; a stroke not begun yet has none). */
interface InkSample {
  t: number;
  words: number;
  /** Per board element index; absent while the board is not on the stage. */
  board?: Record<string, number>;
}

/** Starts writing down, every 40 ms, how much ink there is. Read with
 * `samples`, emptied with `restartSamples`. */
const startSampling = (page: Page) =>
  page.evaluate(() => {
    const w = window as any;
    w.__ink = [];
    const len = (nodes: Iterable<Element>) =>
      [...nodes].reduce((n, p) => n + (p.getAttribute("d") ?? "").length, 0);
    w.__inkTimer = setInterval(() => {
      const scratch = document.querySelector(
        '.live-exhibit[data-exhibit="scratch"]',
      );
      let board: Record<string, number> | undefined;
      if (scratch) {
        board = {};
        for (const group of scratch.querySelectorAll("[data-board-index]")) {
          const k = group.getAttribute("data-board-index")!;
          board[k] =
            (board[k] ?? 0) + len(group.querySelectorAll("path.board-ink"));
        }
      }
      w.__ink.push({
        t: performance.now(),
        words: len(
          document.querySelectorAll(
            '.live-mark[data-kind="underline"] .live-mark-words path',
          ),
        ),
        ...(board ? { board } : {}),
      });
    }, 40);
  });
const samples = (page: Page): Promise<InkSample[]> =>
  page.evaluate(() => (window as any).__ink);
const restartSamples = (page: Page) =>
  page.evaluate(() => {
    (window as any).__ink = [];
  });

/** The values a series took on its way up to `last`, strictly between
 * nothing and done, without repeats: ink drawn in over time has several,
 * ink put up all at once has none. */
const partway = (series: number[], last: number) =>
  [...new Set(series.filter((v) => v > 0 && v < last))].sort((a, z) => a - z);

/** The path data of each element of the scratch board, by element index. */
const boardInk = (page: Page) =>
  page.evaluate(() => {
    const scratch = document.querySelector(
      '.live-exhibit[data-exhibit="scratch"]',
    );
    const out: Record<string, string[]> = {};
    for (const group of scratch?.querySelectorAll("[data-board-index]") ?? []) {
      const k = group.getAttribute("data-board-index")!;
      out[k] = [
        ...(out[k] ?? []),
        ...[...group.querySelectorAll("path.board-ink")].map(
          (p) => p.getAttribute("d") ?? "",
        ),
      ];
    }
    return out;
  });

/** Waits until the scratch board's ink stops changing, and returns it. */
async function boardSettled(page: Page, count: number) {
  let last = "";
  await expect
    .poll(
      async () => {
        const ink = await boardInk(page);
        const now = JSON.stringify(ink);
        const same =
          now === last &&
          Object.keys(ink).length === count &&
          Object.values(ink).every((paths) => paths.every((d) => d.length));
        last = now;
        return same;
      },
      { intervals: [400], timeout: 20_000 },
    )
    .toBe(true);
  return boardInk(page);
}

/** The scratch board was drawn in: each of `elements` went through several
 * partly drawn states before it was done, and was not all there at once. */
function expectDrawnIn(
  series: InkSample[],
  done: Record<string, string[]>,
  elements: string[],
) {
  for (const k of elements) {
    const last = done[k].join("").length;
    const values = series.flatMap((s) =>
      s.board && k in s.board ? [s.board[k]] : [],
    );
    expect(values.length, `element ${k} was on the stage`).toBeGreaterThan(0);
    expect(
      partway(values, last).length,
      `element ${k} was drawn in, not put up whole`,
    ).toBeGreaterThanOrEqual(2);
  }
}

test("the tutor's marks land on what they point at, survive a resize and are drawn again in the recording", async ({
  page,
}) => {
  test.setTimeout(150_000);
  // Motion is what is being tested: the ink is drawn in, not shown whole.
  await page.emulateMedia({ reducedMotion: "no-preference" });
  const live = await mockLiveClass(page);
  await page.goto("/");
  await waitForStudyApp(page);
  await startSampling(page);
  await startClass(page);

  // The tutor was briefed to draw. Its first words follow the line that asked
  // the learner to wait while the class was prepared.
  await expect(page.locator(".classroom-history")).toContainText(SHOWN, {
    timeout: 30_000,
  });
  expect(live.opens[0].instructions).toContain("\nDRAWING\n");

  // Each mark appears when its sentence is said: none before, four after.
  await expect(marks(page)).toHaveCount(4, { timeout: 30_000 });
  await expect(page.locator(".classroom-history")).toContainText(MISSED, {
    timeout: 15_000,
  });
  await expect(marks(page)).toHaveCount(4);
  const first = await settled(page);
  expectOnTarget(first);
  // The layer is not in the way of the page, and is not read out as content.
  const layer = page.locator(".live-marks");
  await expect(layer).toHaveAttribute("aria-hidden", "true");
  expect(await layer.evaluate((el) => getComputedStyle(el).pointerEvents)).toBe(
    "none",
  );

  // The underline's words are handwritten: strokes of the hand in one group,
  // no typed text for plain ASCII words.
  const underline = page.locator('.live-mark[data-kind="underline"]');
  const written = underline.locator("g.live-mark-words path.is-writing");
  expect(await written.count()).toBeGreaterThan(WORDS.replace(/ /g, "").length);
  await expect(underline.locator("text")).toHaveCount(0);
  await expect(page.locator(".live-marks text")).toHaveCount(0);
  // ... and they were written over time: the ink of the words grew through
  // several lengths before it was done.
  const wordsDone = await written.evaluateAll((paths) =>
    paths.reduce((n, p) => n + (p.getAttribute("d") ?? "").length, 0),
  );
  expect(
    partway(
      (await samples(page)).map((s) => s.words),
      wordsDone,
    ).length,
  ).toBeGreaterThanOrEqual(3);

  // The scratch board: the first change (a labelled box and a line of text)
  // was drawn in, element by element, not put up at once.
  const scratch = page.locator('.live-exhibit[data-exhibit="scratch"]');
  await expect(scratch).toBeVisible();
  const sketched = await boardSettled(page, 2);
  expectDrawnIn(await samples(page), sketched, ["0", "1"]);
  // Its words are written by hand too.
  expect(
    await scratch.locator("g.board-ink-words path.is-writing").count(),
  ).toBeGreaterThan(0);

  // A narrower window moves everything: the marks are measured again and
  // are the same four marks, each still on its target.
  await page.setViewportSize({ width: 1000, height: 800 });
  await expect
    .poll(async () => {
      const seen = await look(page);
      return (
        JSON.stringify(seen.ink) !== JSON.stringify(first.ink) &&
        covers(seen.circle.ink, seen.circle.target)
      );
    })
    .toBe(true);
  const narrow = await settled(page);
  expect(narrow.ink.map((m) => m.length)).toEqual(
    first.ink.map((m) => m.length),
  );
  expectOnTarget(narrow);
  // Back at the first size the ink is the first ink again, stroke for stroke.
  await page.setViewportSize({ width: 1440, height: 1000 });
  await expect
    .poll(async () => JSON.stringify((await look(page)).ink))
    .toBe(JSON.stringify(first.ink));
  // The board's ink is the board's own: the window does not change it.
  expect(await boardInk(page)).toEqual(sketched);

  // The mark that pointed at nothing was dropped and the tutor told once.
  await restartSamples(page);
  await page.locator("#live-message").fill("Thanks.");
  await page.locator("#live-message").press("Enter");
  await expect.poll(() => live.notes.length).toBe(2);
  const problems = live.notes[1]
    .split("\n")
    .filter((line) => line.startsWith("[problem with your last reply"));
  expect(problems).toHaveLength(1);
  expect(problems[0]).toContain('the words "q.popright()" are not on x1');
  expect(live.notes[1]).toContain("[marks on screen: 4]");

  // The second change adds one box: it is drawn in, and what the first
  // change drew stays as it was the whole time.
  await expect(page.locator(".classroom-history")).toContainText(FAREWELL, {
    timeout: 30_000,
  });
  const added = await boardSettled(page, 3);
  expect(added["0"]).toEqual(sketched["0"]);
  expect(added["1"]).toEqual(sketched["1"]);
  const sinceSecond = (await samples(page)).filter(
    (s) => s.board && "2" in s.board,
  );
  expectDrawnIn(sinceSecond, added, ["2"]);
  for (const s of sinceSecond) {
    expect(s.board!["0"]).toBe(sketched["0"].join("").length);
    expect(s.board!["1"]).toBe(sketched["1"].join("").length);
  }

  const screen = page.locator(".live-screen");
  await expect(
    screen.getByRole("heading", { name: "Class finished" }),
  ).toBeVisible({ timeout: 30_000 });
  await expect(marks(page)).toHaveCount(0);

  // The recording: the same four marks are drawn again as their sentences
  // are said, by the same hand, so the ink is the ink of the class itself;
  // and the board is drawn in again, change by change.
  await restartSamples(page);
  await screen.getByRole("button", { name: "Watch it again" }).click();
  await expect(page.locator(".classroom-progress")).toHaveText("Recording");
  await expect(marks(page)).toHaveCount(0);
  await expect(marks(page)).toHaveCount(4, { timeout: 30_000 });
  const again = await settled(page);
  expectOnTarget(again);
  expect(again.ink).toEqual(first.ink);
  const replayed = await boardSettled(page, 2);
  expect(replayed).toEqual(sketched);
  expectDrawnIn(await samples(page), replayed, ["0", "1"]);
  expect(live.notes).toHaveLength(2);
  expect(live.opens).toHaveLength(1);
});

/** How near a drawn mark's words are to what they name (with the mark's own
 * ink round it), and how near its
 * leader (if any) ends to it: in layer pixels. Runs in the page. */
interface Nearness {
  gap: number;
  leaderEnd: number | null;
}
const NEARNESS = `(drawing) => {
  const t = drawing.target;
  const l = drawing.label;
  const off = (p, r) => Math.hypot(
    Math.max(0, r.x - p.x, p.x - (r.x + r.w)),
    Math.max(0, r.y - p.y, p.y - (r.y + r.h)),
  );
  // Measured as the code limits it: to the target with the mark's own ink
  // round it (a loop or box reaches past its target).
  let x0 = t.x, y0 = t.y, x1 = t.x + t.w, y1 = t.y + t.h;
  for (const stroke of drawing.plan.strokes.slice(0, l.strokes[0]))
    for (const p of stroke.points) {
      x0 = Math.min(x0, p.x); y0 = Math.min(y0, p.y);
      x1 = Math.max(x1, p.x); y1 = Math.max(y1, p.y);
    }
  const gap = Math.hypot(
    Math.max(0, x0 - (l.x + l.w), l.x - x1),
    Math.max(0, y0 - (l.y + l.h), l.y - y1),
  );
  const leader = drawing.plan.strokes[l.strokes[1]];
  const end = leader ? leader.points[leader.points.length - 1] : undefined;
  if (!end) return { gap, leaderEnd: null };
  // To the target, or to the mark's own ink (drawn before its words).
  let leaderEnd = off(end, t);
  for (const stroke of drawing.plan.strokes.slice(0, l.strokes[0]))
    for (const p of stroke.points)
      leaderEnd = Math.min(leaderEnd, Math.hypot(p.x - end.x, p.y - end.y));
  return { gap, leaderEnd };
}`;
/** GUESS kept in step with LABEL_REACH (src/live-marks.ts): words go no
 * further than this from what they name. */
const REACH = 120;
/** The ink is measured here by its points, in the code by its painted
 * bounds (half a pen wider): pixels. */
const INK_EDGE = 3;
/** A leader ends on its target or on the mark's own ink (an underline's
 * stroke, a loop), just short of it: pixels. */
const LEADER_REACHES = 4;
const expectNear = (near: Nearness[]) => {
  for (const one of near) {
    expect(one.gap, JSON.stringify(one)).toBeLessThanOrEqual(REACH + INK_EDGE);
    if (one.leaderEnd !== null)
      expect(one.leaderEnd, JSON.stringify(one)).toBeLessThanOrEqual(
        LEADER_REACHES,
      );
  }
};

test("a label on a word in a paragraph is written in empty space, not over the next line", async ({
  page,
}) => {
  await page.goto("/");
  const seen = await page.evaluate(async (source: string) => {
    const nearness = new Function(`return ${source}`)() as (
      drawing: unknown,
    ) => Nearness;
    const root = "/src/";
    const { createLiveOverlay } = await import(root + "live-overlay.ts");
    const { measureQuote } = await import(root + "live-parts.ts");
    // A stage of its own: a paragraph of several full lines and the layer
    // over it, as the classroom puts them (siblings in one parent).
    const stage = document.createElement("div");
    stage.style.cssText =
      "position:fixed;left:0;top:0;width:640px;padding:24px;z-index:99999;background:#fff;color:#000;font:16px/1.5 sans-serif";
    const content = document.createElement("p");
    content.style.margin = "0";
    content.textContent =
      "A queue keeps its items in the order they came. New items join at the back and leave from the front, so the first one in is the first one out. Python's deque does both ends in constant time, which a plain list cannot do at the front. That is why a breadth-first search uses one, and why the code imports it at the very top of the file before anything else.";
    const layer = document.createElement("div");
    layer.style.cssText = "position:absolute;inset:0;pointer-events:none";
    stage.append(content, layer);
    document.body.appendChild(stage);
    const overlay = createLiveOverlay({
      layer,
      measure: (target: { quote?: string }) => {
        const o = layer.getBoundingClientRect();
        return measureQuote(
          {
            root: content,
            block: { kind: "prose" },
            origin: { left: o.left, top: o.top },
          },
          target.quote ?? "",
        );
      },
      reducedMotion: () => true,
    });
    overlay.setHand("voice-one");
    const marks = [
      { kind: "label", quote: "constant time", text: "O(1) at each end" },
      { kind: "underline", quote: "breadth-first", text: "BFS" },
      { kind: "circle", quote: "deque", text: "from collections" },
    ];
    marks.forEach((m, at) =>
      overlay.draw({
        key: `p${at}`,
        kind: m.kind,
        color: "accent",
        targets: [{ exhibit: "s", quote: m.quote }],
        text: m.text,
      }),
    );
    // Every line of the paragraph, as the page lays it out.
    const range = document.createRange();
    range.selectNodeContents(content);
    const lines = [...range.getClientRects()].map((r) => [
      r.left,
      r.top,
      r.right,
      r.bottom,
    ]);
    const words = [...layer.querySelectorAll(".live-mark-words")].map((g) => {
      const r = g.getBoundingClientRect();
      return [r.left, r.top, r.right, r.bottom];
    });
    const area = stage.getBoundingClientRect();
    stage.remove();
    return {
      drawn: overlay.marks().length,
      lines,
      words,
      stage: [area.left, area.top, area.right, area.bottom],
      near: overlay
        .marks()
        .map((m: { drawing: unknown }) => nearness(m.drawing)),
    };
  }, NEARNESS);
  expect(seen.drawn).toBe(3);
  expect(seen.lines.length).toBeGreaterThanOrEqual(4);
  expect(seen.words).toHaveLength(3);
  // The handwriting (its ink, less a pixel for the halo) touches no line of
  // the paragraph, and stays on the stage.
  const inside = (r: number[]) => [r[0] + 1, r[1] + 1, r[2] - 1, r[3] - 1];
  for (const words of seen.words) {
    for (const line of seen.lines)
      expect(
        touches(inside(words), line),
        JSON.stringify({ words, line }),
      ).toBe(false);
    expect(covers(seen.stage, words, 1)).toBe(true);
  }
  // Near what they name, and any leader reaches it.
  expectNear(seen.near);
});

test("words are written over the print only when no empty room anywhere can be joined to what they name", async ({
  page,
}) => {
  await page.goto("/");
  const seen = await page.evaluate(async () => {
    const root = "/src/";
    const { createLiveOverlay } = await import(root + "live-overlay.ts");
    const { measureQuote } = await import(root + "live-parts.ts");
    const results = [];
    // The paragraph narrower than its stage, at several widths: at some the
    // only empty room a line can reach without crossing printed letters is
    // off the paragraph (beyond a short last line, below it, at its side).
    // Each width twice: the three marks together, and the circled word's
    // alone (a loop round one word reaches over the letters of the lines
    // above and below, which a line to its note must still get past).
    for (const [width, alone] of [440, 460, 480, 520, 560, 640, 700].flatMap(
      (width) => [
        [width, false],
        [width, true],
      ],
    ) as [number, boolean][]) {
      const stage = document.createElement("div");
      stage.style.cssText =
        "position:fixed;left:0;top:0;width:760px;padding:20px;z-index:99999;background:#fff;color:#000;font:16px/1.5 sans-serif";
      const content = document.createElement("p");
      content.style.cssText = `margin:0;padding:4px;width:${width}px`;
      content.textContent =
        "A queue keeps its items in the order they came. New items join at the back and leave from the front, so the first one in is the first one out. Python's deque does both ends in constant time, which a plain list cannot do at the front. That is why a breadth-first search uses one, and why the code imports it at the very top of the file before anything else.";
      const layer = document.createElement("div");
      layer.style.cssText = "position:absolute;inset:0;pointer-events:none";
      stage.append(content, layer);
      document.body.appendChild(stage);
      const overlay = createLiveOverlay({
        layer,
        measure: (target: { quote?: string }) => {
          const o = layer.getBoundingClientRect();
          return measureQuote(
            {
              root: content,
              block: { kind: "prose" },
              origin: { left: o.left, top: o.top },
            },
            target.quote ?? "",
          );
        },
        reducedMotion: () => true,
      });
      overlay.setHand("voice-one");
      const marks = [
        { kind: "label", quote: "constant time", text: "O(1) at each end" },
        { kind: "underline", quote: "breadth-first", text: "BFS" },
        { kind: "circle", quote: "deque", text: "from collections" },
      ];
      marks.forEach((m, at) => {
        if (alone && m.kind !== "circle") return;
        overlay.draw({
          key: `p${at}`,
          kind: m.kind,
          color: "accent",
          targets: [{ exhibit: "s", quote: m.quote }],
          text: m.text,
        });
      });
      // Every printed letter's box, in layer pixels, without its empty top
      // and foot.
      const o = layer.getBoundingClientRect();
      const glyphs: number[][] = [];
      const node = content.firstChild as Text;
      const range = document.createRange();
      for (let at = 0; at < node.length; at += 1) {
        if (/\s/.test(node.data[at])) continue;
        range.setStart(node, at);
        range.setEnd(node, at + 1);
        for (const r of range.getClientRects())
          glyphs.push([
            r.left - o.left,
            r.top - o.top + 3,
            r.right - o.left,
            r.bottom - o.top - 3,
          ]);
      }
      for (const mark of overlay.marks()) {
        const drawing = mark.drawing;
        const label = drawing.label;
        if (!label) continue;
        const box = [label.x, label.y, label.x + label.w, label.y + label.h];
        const t = drawing.target;
        const own = [t.x - 2, t.y - 2, t.x + t.w + 2, t.y + t.h + 2];
        // The leader, but where it arrives on its target or the mark's ink.
        const ink = drawing.plan.strokes
          .slice(0, label.strokes[0])
          .flatMap((s: { points: { x: number; y: number }[] }) => s.points);
        const near = (x: number, y: number) =>
          (x >= own[0] && x <= own[2] && y >= own[1] && y <= own[3]) ||
          ink.some(
            (p: { x: number; y: number }) => Math.hypot(p.x - x, p.y - y) < 4,
          );
        const leader = drawing.plan.strokes
          .slice(label.strokes[1])
          .flatMap((s: { points: { x: number; y: number }[] }) => s.points)
          .filter((p: { x: number; y: number }) => !near(p.x, p.y));
        // How far the leader runs flat (flatter than about 35 degrees)
        // within underlining distance (two `LEADER_HUG`s and the pen) of a
        // printed line's letters, beside them: there it reads as underlining
        // (or overlining) those words.
        const lines: number[][] = [];
        for (const g of glyphs) {
          const line = lines.find((l) => Math.abs(l[1] - g[1]) < 4);
          if (line) {
            line[0] = Math.min(line[0], g[0]);
            line[2] = Math.max(line[2], g[2]);
            line[3] = Math.max(line[3], g[3]);
          } else lines.push([...g]);
        }
        let underlines = 0;
        for (const stroke of drawing.plan.strokes.slice(label.strokes[1])) {
          const reach = 8 + stroke.width;
          for (const line of lines) {
            let run = 0;
            for (let at = 1; at < stroke.points.length; at += 1) {
              const a = stroke.points[at - 1];
              const b = stroke.points[at];
              const x = (a.x + b.x) / 2;
              const y = (a.y + b.y) / 2;
              const beside =
                Math.abs(b.y - a.y) < Math.abs(b.x - a.x) * 0.7 &&
                x > line[0] &&
                x < line[2] &&
                y > line[1] - reach &&
                y < line[3] + reach;
              run = beside ? run + Math.hypot(b.x - a.x, b.y - a.y) : 0;
              underlines = Math.max(underlines, run);
            }
          }
        }
        // The other marks: what they name, their ink (with leaders) and
        // their words' boxes.
        type Ink = { width: number; points: { x: number; y: number }[] };
        const others: {
          target: { x: number; y: number; w: number; h: number };
          label?: { x: number; y: number; w: number; h: number };
          ink: Ink[];
        }[] = overlay
          .marks()
          .filter((other: { key: string }) => other.key !== mark.key)
          .map(
            (other: {
              drawing: {
                target: { x: number; y: number; w: number; h: number };
                label?: {
                  x: number;
                  y: number;
                  w: number;
                  h: number;
                  strokes: [number, number];
                };
                plan: {
                  strokes: {
                    width: number;
                    points: { x: number; y: number }[];
                  }[];
                };
              };
            }) => {
              const [from, to] = other.drawing.label?.strokes ?? [0, 0];
              return {
                target: other.drawing.target,
                label: other.drawing.label,
                ink: other.drawing.plan.strokes.filter(
                  (_: unknown, at: number) => at < from || at >= to,
                ),
              };
            },
          );
        const meets = (
          a: number[],
          r: { x: number; y: number; w: number; h: number },
        ) => a[0] < r.x + r.w && a[2] > r.x && a[1] < r.y + r.h && a[3] > r.y;
        // Words on another mark: over what it names, or over its ink.
        const onOther = others.some(
          (other) =>
            meets(box, other.target) ||
            other.ink.some((stroke) =>
              stroke.points.some((p) =>
                meets([box[0], box[1], box[2], box[3]], {
                  x: p.x - stroke.width / 2,
                  y: p.y - stroke.width / 2,
                  w: stroke.width,
                  h: stroke.width,
                }),
              ),
            ),
        );
        // How near (ink edge to ink edge) the leader comes to another
        // mark's ink.
        let touch = Infinity;
        for (const stroke of drawing.plan.strokes.slice(label.strokes[1]))
          for (const other of others)
            for (const ink of other.ink)
              for (const a of stroke.points)
                for (const b of ink.points)
                  touch = Math.min(
                    touch,
                    Math.hypot(a.x - b.x, a.y - b.y) -
                      (stroke.width + ink.width) / 2,
                  );
        // How far its words are, at their side, from another label sharing
        // their line.
        let apart = Infinity;
        for (const other of others) {
          const l = other.label;
          if (!l) continue;
          const shared = Math.min(box[3], l.y + l.h) - Math.max(box[1], l.y);
          if (shared < Math.min(label.h, l.h) / 2) continue;
          apart = Math.min(apart, Math.max(l.x - box[2], box[0] - (l.x + l.w)));
        }
        // How far its words' box is from what they name.
        const abut = Math.hypot(
          Math.max(0, t.x - box[2], box[0] - (t.x + t.w)),
          Math.max(0, t.y - box[3], box[1] - (t.y + t.h)),
        );
        // How much of its width stands over (or under) what it names, and
        // whether it is level with it instead.
        const shared = Math.min(box[2], t.x + t.w) - Math.max(box[0], t.x);
        const level =
          Math.abs((box[1] + box[3]) / 2 - (t.y + t.h / 2)) <= t.h / 4;
        // How far (pixels, up and down) its words lie on the letters of a
        // printed line other than the one they name.
        const tMiddle = t.y + t.h / 2;
        let neighbour = 0;
        for (const line of lines) {
          if (tMiddle > line[1] - 3 && tMiddle < line[3] + 3) continue;
          if (box[0] >= line[2] || box[2] <= line[0]) continue;
          neighbour = Math.max(
            neighbour,
            Math.min(box[3], line[3]) - Math.max(box[1], line[1]),
          );
        }
        results.push({
          width,
          alone,
          key: mark.key,
          underlines,
          neighbour,
          onOther,
          touch,
          apart,
          abut,
          shared,
          level,
          need: Math.min(label.w, t.w) / 2,
          box,
          over: glyphs.filter(
            (g) =>
              g[0] < box[2] - 1 &&
              g[2] > box[0] + 1 &&
              g[1] < box[3] - 1 &&
              g[3] > box[1] + 1,
          ).length,
          struck: leader.filter((p: { x: number; y: number }) =>
            glyphs.some(
              (g) =>
                p.x > g[0] + 0.5 &&
                p.x < g[2] - 0.5 &&
                p.y > g[1] &&
                p.y < g[3],
            ),
          ).length,
        });
      }
      stage.remove();
    }
    return results;
  });
  expect(seen).toHaveLength(28);
  for (const one of seen) {
    // No line joining words to what they name runs over a printed letter,
    // nor along under (or over) a line of print, where it would read as
    // underlining words the tutor never meant to mark: at most a word
    // space's worth as it turns out of a column of spaces.
    expect(one.struck, JSON.stringify(one)).toBe(0);
    expect(one.underlines, JSON.stringify(one)).toBeLessThanOrEqual(10);
  }
  // The stage has empty room below, above and beside the paragraph at
  // every width, and a line can always reach it: through word spaces,
  // stepping across in the room between two lines where the spaces of the
  // lines do not stand in one column, or round a short line's end. So words
  // are never written over the print here.
  const over = seen.filter((one) => one.over > 0);
  expect(over, JSON.stringify(over)).toHaveLength(0);
  for (const one of seen) {
    // Words over the print never lie on the letters of a line beside the
    // one they name (they would read as a note on that line).
    if (one.over > 0)
      expect(one.neighbour, JSON.stringify(one)).toBeLessThanOrEqual(3);
    // Words over the print sit right beside what they name.
    if (one.over > 0)
      expect(one.abut, JSON.stringify(one)).toBeLessThanOrEqual(9);
    // And over or under the words it names, not shifted off over their
    // neighbours on the next line (where it reads as a note on those), or
    // level with their line.
    if (one.over > 0 && !one.level)
      expect(one.shared, JSON.stringify(one)).toBeGreaterThanOrEqual(
        one.need - 0.5,
      );
    // No words over what another mark names or over its ink, and no
    // leader touching another mark's ink (it would read as joined to it).
    expect(one.onOther, JSON.stringify(one)).toBe(false);
    expect(one.touch, JSON.stringify(one)).toBeGreaterThan(2);
    // Two notes on one line keep about three handwritten word spaces
    // apart: closer, they read as one phrase.
    expect(one.apart, JSON.stringify(one)).toBeGreaterThanOrEqual(20);
  }
});

test("on a long block of code a label stays by its line, or goes to empty room a line between the code reaches", async ({
  page,
}) => {
  await page.goto("/");
  const seen = await page.evaluate(async (source: string) => {
    const nearness = new Function(`return ${source}`)() as (
      drawing: unknown,
    ) => Nearness;
    const root = "/src/";
    const { createLiveOverlay } = await import(root + "live-overlay.ts");
    const { measureQuote } = await import(root + "live-parts.ts");
    // Sixty dense lines of code; the only empty space is at the right and
    // far below, well away from line 30.
    const stage = document.createElement("div");
    stage.style.cssText =
      "position:absolute;left:0;top:0;width:900px;padding:24px;z-index:99999;background:#fff;color:#000";
    const content = document.createElement("pre");
    content.style.cssText = "margin:0;font:14px/1.3 monospace";
    content.textContent = Array.from(
      { length: 60 },
      (_, at) =>
        `    total_${at} = compute(values[${at}], factor=${at}) + offset`,
    ).join("\n");
    const layer = document.createElement("div");
    layer.style.cssText = "position:absolute;inset:0;pointer-events:none";
    stage.append(content, layer);
    document.body.appendChild(stage);
    const overlay = createLiveOverlay({
      layer,
      measure: (target: { quote?: string }) => {
        const o = layer.getBoundingClientRect();
        return measureQuote(
          {
            root: content,
            block: { kind: "code" },
            origin: { left: o.left, top: o.top },
          },
          target.quote ?? "",
        );
      },
      reducedMotion: () => true,
    });
    overlay.setHand("voice-one");
    const marks = [
      { kind: "circle", quote: "factor=30)", text: "thirty" },
      { kind: "underline", quote: "values[45]", text: "the 46th" },
      { kind: "label", quote: "total_12", text: "a running sum" },
    ];
    marks.forEach((m, at) =>
      overlay.draw({
        key: `c${at}`,
        kind: m.kind,
        color: "accent",
        targets: [{ exhibit: "s", quote: m.quote }],
        text: m.text,
      }),
    );
    const drawn = overlay.marks().length;
    // Each line of code's printed box, in layer pixels.
    const o = layer.getBoundingClientRect();
    const range = document.createRange();
    range.selectNodeContents(content);
    const lines = [...range.getClientRects()].map((r) => [
      r.left - o.left,
      r.top - o.top,
      r.right - o.left,
      r.bottom - o.top,
    ]);
    const near = overlay.marks().map(
      (m: {
        drawing: {
          label: {
            x: number;
            y: number;
            w: number;
            h: number;
            strokes: [number, number];
          };
          target: { x: number; y: number; w: number; h: number };
          plan: { strokes: { points: { x: number; y: number }[] }[] };
        };
      }) => {
        const l = m.drawing.label;
        const t = m.drawing.target;
        // The line of code the target is on, and whether the words sit
        // level with it past its end, joined by a level line from just
        // past its last letter.
        // (its rects on that line taken together: the browser may give
        // its leading spaces one of their own).
        const on = lines.filter(
          (r) => r[1] <= t.y + t.h / 2 && r[3] >= t.y + t.h / 2,
        );
        const line = on.length
          ? [
              Math.min(...on.map((r) => r[0])),
              Math.min(...on.map((r) => r[1])),
              Math.max(...on.map((r) => r[2])),
              Math.max(...on.map((r) => r[3])),
            ]
          : undefined;
        const leader = m.drawing.plan.strokes[l.strokes[1]];
        const lineEnd =
          !!line &&
          !!leader &&
          l.y + l.h / 2 >= line[1] &&
          l.y + l.h / 2 <= line[3] &&
          l.x >= line[2] &&
          leader.points.every(
            (p) => p.x >= line[2] && p.y >= line[1] && p.y <= line[3],
          ) &&
          Math.min(...leader.points.map((p) => p.x)) <= line[2] + 12;
        return {
          ...nearness(m.drawing),
          lineEnd,
          over: lines.some(
            (r) =>
              r[0] < l.x + l.w - 1 &&
              r[2] > l.x + 1 &&
              r[1] < l.y + l.h - 1 &&
              r[3] > l.y + 1,
          ),
        };
      },
    );
    stage.remove();
    return { drawn, near };
  }, NEARNESS);
  expect(seen.drawn).toBe(3);
  // Words by what they name (over the code if need be), or, further off,
  // clear of the code: level with the target's own line past its end,
  // joined by a short level line from that line's end (a note on a line of
  // code), or in empty room a line between the code reaches, joined to
  // what they name.
  expectNear(seen.near.filter((one: Nearness) => one.gap <= REACH + INK_EDGE));
  for (const one of seen.near.filter(
    (one: Nearness & { over: boolean }) => one.gap > REACH + INK_EDGE,
  )) {
    expect(one.over, JSON.stringify(one)).toBe(false);
    expect(one.leaderEnd, JSON.stringify(one)).not.toBeNull();
    if (!one.lineEnd)
      expect(one.leaderEnd!, JSON.stringify(one)).toBeLessThanOrEqual(
        LEADER_REACHES,
      );
  }
  // None of them goes far down the block with a long line across it: each
  // is level with its own line.
  for (const one of seen.near.filter(
    (one: Nearness & { over: boolean }) => one.gap > REACH + INK_EDGE,
  ))
    expect(one.lineEnd, JSON.stringify(one)).toBe(true);
});

test("a leader never strikes through printed letters: it crosses a line only at a word space", async ({
  page,
}) => {
  await page.goto("/");
  const seen = await page.evaluate(async () => {
    const root = "/src/";
    const { createLiveOverlay } = await import(root + "live-overlay.ts");
    const { measureQuote } = await import(root + "live-parts.ts");
    const filler =
      "queue items join back leave front first deque both ends constant time plain list cannot search breadth uses imports top file ".repeat(
        3,
      );
    // Dense prose, words alone far along the target's own line, and
    // monospaced words whose spaces line up in columns.
    const grid = Array.from(
      { length: 5 },
      () =>
        "aaaa bbbb cccc dddd eeee ffff gggg hhhh iiii jjjj kkkk llll mmmm nnnn oooo pppp qqqq rrrr ssss tttt uuuu vvvv",
    ).join(" ");
    const pages = [
      {
        html: `<p>${filler}and zzmark sits near lots of words</p><p>${filler}</p>`,
        kinds: ["label", "underline"],
      },
      {
        html: `<p>${filler}zzmark sits near</p><p>${filler}</p>`,
        kinds: ["label"],
      },
      {
        html: `<p style="font-family:monospace;width:600px">${grid.replace("mmmm", "zzmark")}</p><p style="font-family:monospace;width:600px">${grid}</p>`,
        kinds: ["label", "underline"],
        columns: true,
      },
    ];
    const results = [];
    for (const one of pages)
      for (const kind of one.kinds) {
        const stage = document.createElement("div");
        stage.style.cssText =
          "position:fixed;left:0;top:0;width:760px;padding:20px;z-index:99999;background:#fff;color:#000;font:16px/1.5 sans-serif";
        const content = document.createElement("div");
        content.innerHTML = one.html;
        for (const p of content.querySelectorAll("p"))
          (p as HTMLElement).style.margin = "0";
        const layer = document.createElement("div");
        layer.style.cssText = "position:absolute;inset:0;pointer-events:none";
        stage.append(content, layer);
        document.body.appendChild(stage);
        const overlay = createLiveOverlay({
          layer,
          measure: (target: { quote?: string }) => {
            const o = layer.getBoundingClientRect();
            return measureQuote(
              {
                root: content,
                block: { kind: "prose" },
                origin: { left: o.left, top: o.top },
              },
              target.quote ?? "",
            );
          },
          reducedMotion: () => true,
        });
        overlay.setHand("voice-one");
        overlay.draw({
          key: "z",
          kind,
          color: "accent",
          targets: [{ exhibit: "s", quote: "zzmark" }],
          text: "an important note",
        });
        const o = layer.getBoundingClientRect();
        // Every printed letter's box, in layer pixels, but the target's own.
        const glyphs: number[][] = [];
        const range = document.createRange();
        const walker = document.createTreeWalker(content, NodeFilter.SHOW_TEXT);
        while (walker.nextNode()) {
          const node = walker.currentNode as Text;
          const value = node.nodeValue ?? "";
          const skipFrom = value.indexOf("zzmark");
          for (let at = 0; at < value.length; at += 1) {
            if (/\s/.test(value[at])) continue;
            if (skipFrom >= 0 && at >= skipFrom && at < skipFrom + 6) continue;
            range.setStart(node, at);
            range.setEnd(node, at + 1);
            for (const r of range.getClientRects())
              glyphs.push([
                r.left - o.left,
                r.top - o.top,
                r.right - o.left,
                r.bottom - o.top,
              ]);
          }
        }
        const drawing = overlay.marks()[0]?.drawing;
        const label = drawing?.label;
        const leader = label
          ? drawing.plan.strokes.slice(label.strokes[1])
          : [];
        const points = leader.flatMap(
          (s: { points: { x: number; y: number }[] }) =>
            s.points.map((p) => [p.x, p.y]),
        );
        const target = drawing?.target;
        results.push({
          kind,
          columns: one.columns === true,
          drawn: Boolean(label),
          label: label ? [label.x, label.y, label.w, label.h] : null,
          target: target ? [target.x, target.y, target.w, target.h] : null,
          points,
          struck: points.filter(([x, y]: number[]) =>
            glyphs.some(
              (g) =>
                x > g[0] + 0.5 &&
                x < g[2] - 0.5 &&
                y > g[1] + 1 &&
                y < g[3] - 1,
            ),
          ).length,
        });
        stage.remove();
      }
    return results;
  });
  for (const one of seen) {
    expect(one.drawn, JSON.stringify(one)).toBe(true);
    // No point of any leader lies on a printed letter.
    expect(one.struck, JSON.stringify(one)).toBe(0);
    // Words alone are never left further along their target's line with
    // words between and nothing joining them.
    if (one.kind === "label" && !one.points.length) {
      const [lx, ly, lw, lh] = one.label!;
      const [tx, ty, tw, th] = one.target!;
      const sameLine = ly < ty + th && ly + lh > ty;
      if (sameLine)
        expect(
          Math.max(lx - (tx + tw), tx - (lx + lw)),
          JSON.stringify(one),
        ).toBeLessThanOrEqual(20);
    }
  }
  // Where spaces line up, the leader is drawn, down a column of them.
  const columns = seen.filter((one) => one.columns);
  expect(columns.some((one) => one.points.length > 0)).toBe(true);
});

test("labels on neighbouring lines of a dense code block never cover the code, and a far leader keeps to empty room", async ({
  page,
}) => {
  await page.goto("/");
  const seen = await page.evaluate(async () => {
    const root = "/src/";
    const { createLiveOverlay } = await import(root + "live-overlay.ts");
    const { measureQuote } = await import(root + "live-parts.ts");
    // Sixty dense lines of code; with the stage 420 wide the code reaches
    // its right edge, so the only room is above, below and in the indent.
    const scenes = [
      {
        name: "two notes on one line",
        width: 900,
        marks: [
          ["total_12", "a running sum"],
          ["compute(values[12]", "call"],
        ],
      },
      {
        name: "code as wide as the stage",
        width: 420,
        marks: [["total_12", "a running sum"]],
      },
      {
        name: "four notes on neighbouring lines",
        width: 900,
        marks: [
          ["total_12", "a running sum"],
          ["total_13", "next"],
          ["total_14", "and another"],
          ["compute(values[12]", "call"],
        ],
      },
    ];
    const results = [];
    for (const scene of scenes) {
      const stage = document.createElement("div");
      stage.style.cssText = `position:absolute;left:0;top:0;width:${scene.width}px;padding:24px;z-index:99999;background:#fff;color:#000`;
      const content = document.createElement("pre");
      content.style.cssText = "margin:0;font:14px/1.3 monospace";
      content.textContent = Array.from(
        { length: 60 },
        (_, at) =>
          `    total_${at} = compute(values[${at}], factor=${at}) + offset`,
      ).join("\n");
      const layer = document.createElement("div");
      layer.style.cssText = "position:absolute;inset:0;pointer-events:none";
      stage.append(content, layer);
      document.body.appendChild(stage);
      const overlay = createLiveOverlay({
        layer,
        measure: (target: { quote?: string }) => {
          const o = layer.getBoundingClientRect();
          return measureQuote(
            {
              root: content,
              block: { kind: "code" },
              origin: { left: o.left, top: o.top },
            },
            target.quote ?? "",
          );
        },
        reducedMotion: () => true,
      });
      overlay.setHand("voice-one");
      // How long placing each note takes: it blocks the page.
      const took: number[] = [];
      scene.marks.forEach(([quote, text], at) => {
        const began = performance.now();
        overlay.draw({
          key: `c${at}`,
          kind: "label",
          color: "accent",
          targets: [{ exhibit: "s", quote }],
          text,
        });
        took.push(performance.now() - began);
      });
      // Every printed character's box, in layer pixels.
      const o = layer.getBoundingClientRect();
      const node = content.firstChild as Text;
      const value = node.nodeValue ?? "";
      const glyphs: number[][] = [];
      const range = document.createRange();
      for (let at = 0; at < value.length; at += 1) {
        if (/\s/.test(value[at])) continue;
        range.setStart(node, at);
        range.setEnd(node, at + 1);
        const r = range.getBoundingClientRect();
        glyphs.push([
          r.left - o.left,
          r.top - o.top + 2,
          r.right - o.left,
          r.bottom - o.top - 2,
        ]);
      }
      const top = glyphs[0][1];
      const pitch = 14 * 1.3;
      for (const [at, m] of overlay.marks().entries()) {
        const label = m.drawing.label!;
        const points: { x: number; y: number }[] = m.drawing.plan.strokes
          .slice(label.strokes[1])
          .flatMap((s: { points: { x: number; y: number }[] }) => s.points);
        const t = m.drawing.target;
        // Where the leader arrives: its point nearest what the words name,
        // and how far it runs level there.
        const arrives = points.length
          ? points.reduce((a, b) =>
              Math.hypot(
                Math.max(t.x - b.x, 0, b.x - t.x - t.w),
                Math.max(t.y - b.y, 0, b.y - t.y - t.h),
              ) <
              Math.hypot(
                Math.max(t.x - a.x, 0, a.x - t.x - t.w),
                Math.max(t.y - a.y, 0, a.y - t.y - t.h),
              )
                ? b
                : a,
            )
          : undefined;
        const levelThere = arrives
          ? Math.max(
              ...points
                .filter((p) => Math.abs(p.y - arrives.y) < 3)
                .map((p) => Math.abs(p.x - arrives.x)),
            )
          : 0;
        results.push({
          scene: scene.name,
          text: label.text,
          ms: Math.round(took[at]),
          middle: label.y + label.h / 2,
          band: [t.y, t.y + t.h],
          arrives: arrives ? [arrives.x, arrives.y] : null,
          levelThere,
          label: [label.x, label.y, label.w, label.h].map(Math.round),
          covered: glyphs.filter(
            (g) =>
              g[0] < label.x + label.w &&
              g[2] > label.x &&
              g[1] < label.y + label.h &&
              g[3] > label.y,
          ).length,
          // Leader points on a letter (not of what the words name).
          struck: points.filter((p: { x: number; y: number }) =>
            glyphs.some(
              (g) =>
                p.x > g[0] &&
                p.x < g[2] &&
                p.y > g[1] &&
                p.y < g[3] &&
                !(
                  p.x >= t.x - 1 &&
                  p.x <= t.x + t.w + 1 &&
                  p.y >= t.y - 1 &&
                  p.y <= t.y + t.h + 1
                ),
            ),
          ).length,
          // How many lines of code the leader spans up or down.
          lines: points.length
            ? (Math.max(...points.map((p: { y: number }) => p.y)) -
                Math.min(...points.map((p: { y: number }) => p.y))) /
              pitch
            : 0,
          line: Math.round((t.y + t.h / 2 - top) / pitch - 0.5),
        });
      }
      stage.remove();
    }
    return results;
  });
  expect(seen.length).toBe(7);
  for (const one of seen) {
    // No words written over the code while there is room off it a plain
    // leader reaches. Code as wide as the stage leaves room only above the
    // block, and a line down its side reads as a bracket round all its
    // lines: there the note is written over the print, level with its own
    // line, as a teacher would.
    if (one.scene === "code as wide as the stage" && one.covered)
      expect(
        one.middle >= one.band[0] && one.middle <= one.band[1] && !one.lines,
        JSON.stringify(one),
      ).toBe(true);
    else expect(one.covered, JSON.stringify(one)).toBe(0);
    // No leader on a printed letter.
    expect(one.struck, JSON.stringify(one)).toBe(0);
    // Never a line down most of the block: the nearer side, or a short
    // way round the other notes.
    expect(one.lines, JSON.stringify(one)).toBeLessThanOrEqual(one.line + 1);
  }
  // On the line with a note at its end already, the second note is still
  // a short way off its line.
  for (const one of seen.filter((one) => one.text === "call"))
    expect(one.lines, JSON.stringify(one)).toBeLessThanOrEqual(2);
  // A note is written level with the line it names, or its leader plainly
  // arrives on that line: never a note level with the line above with a
  // tick that stops short of its own.
  for (const one of seen) {
    const level = one.middle >= one.band[0] && one.middle <= one.band[1];
    const arrives =
      !!one.arrives &&
      one.arrives[1] >= one.band[0] &&
      one.arrives[1] <= one.band[1] &&
      one.lines >= 1;
    expect(level || arrives, JSON.stringify(one)).toBe(true);
  }
  // A leader that runs down past more than a few lines ends in a plain
  // level hook into the line it names, so it points at that line rather
  // than bracketing the lines it runs beside.
  for (const one of seen.filter((one) => one.lines > 4))
    expect(one.levelThere, JSON.stringify(one)).toBeGreaterThanOrEqual(15);
  // Placing a note never holds the page up noticeably: the search stops at
  // 30 ms (PLACE_DEADLINE_MS); the bound, reading the page included, leaves
  // room for a slower machine such as CI's.
  for (const one of seen) expect(one.ms, JSON.stringify(one)).toBeLessThan(100);
});

test("on a tall page of prose and pictures, two notes are each placed quickly, off the print", async ({
  page,
}) => {
  await page.goto("/");
  const seen = await page.evaluate(async () => {
    const root = "/src/";
    const { createLiveOverlay } = await import(root + "live-overlay.ts");
    const { measureQuote } = await import(root + "live-parts.ts");
    // A tall page: paragraphs of prose with pictures between them, the kind
    // of page where few places are free of the print and a note's search
    // for one took up to a quarter of a second.
    const stage = document.createElement("div");
    stage.style.cssText =
      "position:absolute;left:0;top:0;width:620px;padding:24px;z-index:99999;background:#fff;color:#000;font:16px/1.5 sans-serif;text-align:justify";
    const words =
      "a queue keeps its items in the order they came and new ones join at the back while old ones leave from the front so the first in is the first out".split(
        " ",
      );
    const sentence = (seed: number, count: number) =>
      Array.from(
        { length: count },
        (_, at) => words[(seed * 7 + at * 3) % words.length],
      ).join(" ");
    const body = document.createElement("div");
    for (let at = 0; at < 9; at += 1) {
      const p = document.createElement("p");
      p.style.margin = "0 0 10px";
      const extra =
        at === 4
          ? " then popleft takes the oldest"
          : at === 7
            ? " and enqueue adds one"
            : "";
      p.textContent = `${sentence(at, 38 + (at % 3) * 9)}${extra} ${sentence(at + 3, 20)}.`;
      body.append(p);
      if (at % 3 === 1) {
        const picture = document.createElement("canvas");
        picture.width = 520 + (at % 2) * 40;
        picture.height = 110;
        picture.style.cssText = `display:block;margin:0 0 10px ${at * 4}px`;
        body.append(picture);
      }
    }
    const layer = document.createElement("div");
    layer.style.cssText = "position:absolute;inset:0;pointer-events:none";
    stage.append(body, layer);
    document.body.appendChild(stage);
    const overlay = createLiveOverlay({
      layer,
      measure: (target: { quote?: string }) => {
        const o = layer.getBoundingClientRect();
        return measureQuote(
          {
            root: body,
            block: { kind: "prose" },
            origin: { left: o.left, top: o.top },
          },
          target.quote ?? "",
        );
      },
      reducedMotion: () => true,
    });
    overlay.setHand("voice-one");
    const notes = [
      { kind: "circle", quote: "enqueue", text: "call" },
      { kind: "label", quote: "popleft", text: "next" },
    ];
    const took: number[] = [];
    notes.forEach((note, at) => {
      const began = performance.now();
      overlay.draw({
        key: `t${at}`,
        kind: note.kind,
        color: "accent",
        targets: [{ exhibit: "s", quote: note.quote }],
        text: note.text,
      });
      took.push(performance.now() - began);
    });
    // Every printed character's box, in layer pixels.
    const o = layer.getBoundingClientRect();
    const glyphs: number[][] = [];
    const range = document.createRange();
    for (const p of body.querySelectorAll("p")) {
      const node = p.firstChild as Text;
      const value = node.nodeValue ?? "";
      for (let at = 0; at < value.length; at += 1) {
        if (/\s/.test(value[at])) continue;
        range.setStart(node, at);
        range.setEnd(node, at + 1);
        const r = range.getBoundingClientRect();
        glyphs.push([
          r.left - o.left,
          r.top - o.top + 3,
          r.right - o.left,
          r.bottom - o.top - 3,
        ]);
      }
    }
    const pictures = [...body.querySelectorAll("canvas")].map((c) => {
      const r = c.getBoundingClientRect();
      return [
        r.left - o.left,
        r.top - o.top,
        r.right - o.left,
        r.bottom - o.top,
      ];
    });
    const results = overlay.marks().map(
      (
        m: {
          drawing: {
            label?: {
              x: number;
              y: number;
              w: number;
              h: number;
              strokes: number[];
              text: string;
            };
            plan: { strokes: { points: { x: number; y: number }[] }[] };
            target: { x: number; y: number; w: number; h: number };
          };
        },
        at: number,
      ) => {
        const label = m.drawing.label!;
        const t = m.drawing.target;
        const leader = m.drawing.plan.strokes
          .slice(label.strokes[1])
          .flatMap((s) => s.points);
        const over = (g: number[]) =>
          g[0] < label.x + label.w &&
          g[2] > label.x &&
          g[1] < label.y + label.h &&
          g[3] > label.y;
        return {
          text: label.text,
          ms: Math.round(took[at]),
          height: Math.round(o.height),
          covered: glyphs.filter(over).length + pictures.filter(over).length,
          struck: leader.filter(
            (p) =>
              glyphs.some(
                (g) => p.x > g[0] && p.x < g[2] && p.y > g[1] && p.y < g[3],
              ) &&
              !(
                p.x >= t.x - 6 &&
                p.x <= t.x + t.w + 6 &&
                p.y >= t.y - 6 &&
                p.y <= t.y + t.h + 6
              ),
          ).length,
        };
      },
    );
    stage.remove();
    return results;
  });
  expect(seen).toHaveLength(2);
  for (const one of seen) {
    // A tall page, and placing each note does not hold it up noticeably.
    expect(one.height, JSON.stringify(one)).toBeGreaterThan(900);
    expect(one.ms, JSON.stringify(one)).toBeLessThan(100);
    // Written off the print, and joined to what they name without a line
    // through any letters.
    expect(one.covered, JSON.stringify(one)).toBe(0);
    expect(one.struck, JSON.stringify(one)).toBe(0);
  }
});

test("on the slowest made-up pages, tall with pictures and a note already placed, each of two notes is placed quickly", async ({
  page,
}) => {
  await page.goto("/");
  // Made-up pages (tests/fixtures/live-marks-slow-scenes.json, from random
  // pages, not anyone's lesson): on each, finding a place took 100 to 450 ms
  // before the search was given a deadline.
  const scenes = JSON.parse(
    readFileSync("tests/fixtures/live-marks-slow-scenes.json", "utf8"),
  );
  const seen = await page.evaluate(async (scenes) => {
    const root = "/src/";
    const { buildMark, otherMark } = await import(root + "live-marks.ts");
    const { createHand } = await import(root + "hand/hand.ts");
    type R = { x: number; y: number; w: number; h: number };
    const results = [];
    for (const scene of scenes) {
      const hand = createHand(scene.hand);
      // Its own note, then a second on a line of text halfway down the page.
      let began = performance.now();
      const first = buildMark(scene.mark, scene.measured, hand, scene.options);
      const firstMs = performance.now() - began;
      const lines = (scene.options.content as (R & { gaps?: R[] })[]).filter(
        (rect) => rect.gaps?.length,
      );
      const middle = scene.options.bounds.h / 2;
      const line = lines.reduce((a, b) =>
        Math.abs(b.y - middle) < Math.abs(a.y - middle) ? b : a,
      );
      const word = { ...line, w: line.gaps![0].x - line.x };
      const options = {
        ...scene.options,
        obstacles: [
          ...scene.options.obstacles,
          ...(first?.label ? [first.label] : []),
        ],
        others: [...scene.options.others, ...(first ? [otherMark(first)] : [])],
      };
      began = performance.now();
      const second = buildMark(
        {
          key: "second",
          kind: "label",
          color: "accent",
          targets: [{ exhibit: "s", quote: "q" }],
          text: "and this",
        },
        { targets: [{ box: word, lines: [word] }] },
        hand,
        options,
      );
      const secondMs = performance.now() - began;
      results.push({
        scene: scene.name,
        ms: [Math.round(firstMs), Math.round(secondMs)],
        placed: [!!first?.label, !!second?.label],
      });
    }
    return results;
  }, scenes);
  expect(seen).toHaveLength(scenes.length);
  for (const one of seen) {
    expect(one.placed, JSON.stringify(one)).toEqual([true, true]);
    for (const ms of one.ms) expect(ms, JSON.stringify(one)).toBeLessThan(100);
  }
});
