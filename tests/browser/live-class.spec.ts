import { expect, test, type Page, type Route } from "@playwright/test";
import { LIVE_PREPARING_LINES } from "../../src/live-waiting";
import {
  DRAWN_SVG,
  PROGRESS_TEXT,
  planFixture,
  svgBrief,
} from "../class-plan-fixture";
import { mockClaudeStudy, waitForStudyApp } from "./study-harness";

// The live class with the relay fully mocked: the lesson plan, the figure
// pass and every tutor turn are scripted here, and the voice is off, so each
// sentence runs on the class's silent clock. No Claude, no ElevenLabs.

interface Tag {
  name: string;
  attrs: Record<string, string>;
  at: number;
}
type Line =
  { say: { text: string; tags: Tag[] } } | { tag: Tag } | { unknown: string };

/** One sentence of a reply. A tag given as `before` rides at the start of
 * the sentence (show, check); one given as `after` rides at its end
 * (covered, verdict, wait, continue, end-class), as the relay delivers them. */
const say = (
  text: string,
  tags: {
    before?: [string, Record<string, string>?][];
    after?: [string, Record<string, string>?][];
  } = {},
): Line => ({
  say: {
    text,
    tags: [
      ...(tags.before ?? []).map(([name, attrs]) => ({
        name,
        attrs: attrs ?? {},
        at: 0,
      })),
      ...(tags.after ?? []).map(([name, attrs]) => ({
        name,
        attrs: attrs ?? {},
        at: text.length,
      })),
    ],
  },
});

const WELCOME = "Welcome to your class on queues.";
const LOOK = "Look at this code first.";
/** Long enough on the silent clock (about eleven seconds) to be cut into. */
const LONG =
  "A queue hands things back in the same order they were added, one after another, every single time, however many items there are in it.";
const ANSWERED = "Good question, the front is where items leave.";
const ASKED = "What does popleft cost on a deque?";
const JUDGED = "Yes, constant time.";
const FAREWELL =
  "That is everything for today, so well done and see you next time.";
const RESUMED = "We were looking at the code.";

/** The tutor's scripted replies, chosen by what the note says. */
function reply(note: string): Line[] {
  if (note.includes("Learner (answer to check c2)"))
    return [
      say(JUDGED, {
        after: [
          ["verdict", { check: "c2", value: "right" }],
          ["covered", { id: "p2" }],
          ["covered", { id: "p3" }],
        ],
      }),
      say(FAREWELL, { after: [["end-class"]] }),
    ];
  if (note.includes("Learner (typed)"))
    return [
      say(ANSWERED),
      say(ASKED, {
        before: [["check", { id: "c2" }]],
        after: [["wait", { s: "120" }]],
      }),
    ];
  return [
    say(WELCOME),
    say(LOOK, {
      before: [["show", { id: "x1" }]],
      after: [["covered", { id: "p1" }]],
    }),
    say(LONG, { after: [["wait", { s: "120" }]] }),
  ];
}

const json = (route: Route, body: unknown) =>
  route.fulfill({
    contentType: "application/json",
    body: JSON.stringify(body),
  });

/** The harness's relay, plus a lesson plan, one figure and the live routes. */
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
    study,
    planCalls: [] as any[],
    figureCalls: [] as any[],
    opens: [] as any[],
    openerOpens: [] as any[],
    restarts: [] as { sessionId: string; spoken: string }[],
    notes: [] as string[],
    closes: 0,
    /** Held requests are answered when `release` is called. */
    holdPlan: false,
    holdFigure: false,
    reply,
    release: () => {},
  };
  const held: (() => void)[] = [];
  live.release = () => {
    live.holdPlan = live.holdFigure = false;
    for (const go of held.splice(0)) go();
  };
  const hold = () => new Promise<void>((resolve) => held.push(resolve));

  await page.route("**/api/bridge", async (route) => {
    const body = route.request().postDataJSON();
    if (body?.operation === "class-plan") {
      live.planCalls.push(body);
      if (live.holdPlan) await hold();
      const plan = planFixture();
      plan.exhibits.push({ id: "x3", title: "The line", block: svgBrief() });
      plan.points[0].exhibits.push("x3");
      const answer = { requestId: body.payload.requestId, plan };
      const lines = PROGRESS_TEXT.split("\n");
      // Streamed as the relay does: the progress text so far, then the answer.
      const stream = [
        ...lines.map((_, at) => ({ text: lines.slice(0, at + 1).join("\n") })),
        { answer },
      ];
      return route
        .fulfill(
          body.stream
            ? {
                contentType: "application/x-ndjson",
                body: stream.map((l) => `${JSON.stringify(l)}\n`).join(""),
              }
            : { contentType: "application/json", body: JSON.stringify(answer) },
        )
        .catch(() => {
          // The page stopped waiting (Cancel): there is nobody to answer.
        });
    }
    if (body?.operation === "classroom-figure") {
      live.figureCalls.push(body);
      if (live.holdFigure) await hold();
      return json(route, {
        requestId: body.payload.requestId,
        svg: DRAWN_SVG,
      }).catch(() => {});
    }
    return route.fallback();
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
    if (path.endsWith("/restart")) {
      live.restarts.push(body);
      return json(route, { sessionId: body.sessionId, ms: 5 });
    }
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
        body: [...live.reply(body.note), done]
          .map((l) => `${JSON.stringify(l)}\n`)
          .join(""),
      });
    }
    if (path.endsWith("/abort")) return json(route, { aborted: false });
    if (path.endsWith("/close")) {
      live.closes++;
      return json(route, { closed: true });
    }
    if (path.endsWith("/beat")) return json(route, {});
    return json(route, { error: "No such live route", code: "LIVE_BAD" });
  });
  return live;
}

/** There is no loading screen (and never a subtitle): the class screen, where
 * the tutor's waiting line (the voice is off here, so it cannot be heard) is a
 * message in the conversation, and Cancel. */
async function expectWaiting(page: Page) {
  await expect(page.locator(".live-caption")).toHaveCount(0);
  await expect(page.locator(".live-captions-toggle")).toHaveCount(0);
  const said = page.locator(".classroom-history .classroom-said");
  await expect(said).toHaveCount(1);
  expect(LIVE_PREPARING_LINES).toContain(await said.textContent());
  await expect(
    page.getByRole("button", { name: "Cancel", exact: true }),
  ).toBeVisible();
  await expect(page.locator(".live-screen")).toBeHidden();
  await expect(page.locator(".classroom-side")).toBeVisible();
  await expect(page.locator(".classroom-play")).toBeHidden();
  await expect(page.locator(".classroom-time")).toBeHidden();
  for (const gone of [".generation-steps", ".generation-bar"])
    await expect(page.locator(`#study-classroom-slot ${gone}`)).toHaveCount(0);
  await expect(page.locator("#study-classroom-slot")).not.toContainText(
    /Preparing|Elapsed/,
  );
}

/** One click on Start next, then the topic's note: the class starts itself,
 * with nothing to review or approve in between. */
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

/** The live classes stored in the browser: their state and how much was said. */
const storedClasses = (page: Page) =>
  page.evaluate(
    () =>
      new Promise<{ state: string; log: number }[]>((resolve, reject) => {
        const open = indexedDB.open("study-classroom");
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const db = open.result;
          const all = db
            .transaction("sessions", "readonly")
            .objectStore("sessions")
            .getAll();
          all.onerror = () => reject(all.error);
          all.onsuccess = () => {
            db.close();
            resolve(
              all.result.map((row: any) => ({
                state: row.state,
                log: row.log.length,
              })),
            );
          };
        };
      }),
  );

const transcript = (page: Page) => page.locator(".classroom-history");
const exhibit = (page: Page, id: string) =>
  page.locator(`.live-exhibit[data-exhibit="${id}"]`);

test("a live class from one click: prepared, taught, interrupted, checked, finished, counted as done and replayed", async ({
  page,
}) => {
  test.setTimeout(180_000);
  const live = await mockLiveClass(page);
  live.holdFigure = true;
  await page.goto("/");
  await waitForStudyApp(page);
  await startClass(page);

  // Preparing: the tutor asks the learner to wait, and nothing more.
  const screen = page.locator(".live-screen");
  await expectWaiting(page);
  if (process.env.STUDY_LIVE_SHOTS)
    await page.screenshot({
      path: `${process.env.STUDY_LIVE_SHOTS}/waiting.png`,
    });
  expect(live.planCalls).toHaveLength(1);
  expect(live.study.classroomCalls()).toHaveLength(0);
  const asked = live.planCalls[0].payload;
  expect(asked.learnerWords).toBe(
    "I have heard of it but I am not sure what it is.",
  );
  expect(asked.learnerProfile.level).toBe(1);
  expect(live.opens).toHaveLength(0);
  await expect.poll(() => live.figureCalls.length).toBe(1);
  live.release();

  // The tutor's first sentences: words in the conversation, with the voice
  // off, and no subtitle anywhere.
  await expect(page.locator(".classroom-notice")).toContainText("Voice off");
  await expect(transcript(page)).toContainText(WELCOME, { timeout: 30_000 });
  await expect(page.locator(".live-caption")).toHaveCount(0);
  for (const line of LIVE_PREPARING_LINES)
    await expect(transcript(page)).not.toContainText(line);
  expect(live.opens).toHaveLength(1);
  expect(live.opens[0].role).toBe("tutor");
  expect(live.opens[0].instructions).toContain("How a queue works");
  expect(live.notes).toHaveLength(1);
  expect(live.notes[0]).toContain("[carry on]");
  expect(live.notes[0]).toContain("you asked the learner to wait");
  await expect(page.locator(".classroom-title").first()).toHaveText(
    "How a queue works",
  );

  // The exhibit goes up when the sentence carrying its tag is spoken.
  await expect(exhibit(page, "x1")).toHaveCount(0);
  await expect(exhibit(page, "x1")).toBeVisible({ timeout: 20_000 });
  await expect(exhibit(page, "x1")).toContainText("q.append(3)");
  await expect(exhibit(page, "x2")).toHaveCount(0);
  await expect(page.locator(".classroom-progress")).toHaveText(
    "1 of 3 points",
    { timeout: 20_000 },
  );

  // Typing while the tutor is mid-sentence stops it and gets a new reply.
  await expect(transcript(page)).toContainText(LONG.slice(0, 20), {
    timeout: 20_000,
  });
  await page.locator("#live-message").fill("Which end do items leave from?");
  await page.locator("#live-message").press("Enter");
  await expect(transcript(page)).toContainText(ANSWERED, { timeout: 20_000 });
  await expect(transcript(page).locator(".is-learner")).toHaveText(
    /Which end do items leave from\?/,
  );
  await expect(transcript(page).locator(".is-cut")).toHaveCount(1);
  expect(live.notes).toHaveLength(2);
  expect(live.notes[1]).toContain(
    "Learner (typed): 'Which end do items leave from?'",
  );
  // The note says exactly what was heard of the reply and what was not.
  expect(live.notes[1]).toMatch(
    /\[You were interrupted after saying: 'Welcome to your class on queues\. Look at this code first\. A[^']*'\. Not heard: '[^']*items there are in it\.'\]/,
  );
  await expect(page.locator("#live-message")).toHaveValue("");

  // The choice check opens with the sentence that asks it.
  const choice = page.getByRole("button", { name: "Answer: Constant time" });
  await expect(choice).toBeVisible({ timeout: 20_000 });
  await expect(choice).toBeEnabled();
  await expect(page.locator(".classroom-check-prompt")).toHaveText(ASKED);
  await choice.click();
  await expect(page.locator(".classroom-verdict")).toHaveText("Right", {
    timeout: 20_000,
  });
  expect(live.notes).toHaveLength(3);
  expect(live.notes[2]).toContain("Learner (answer to check c2): option 'a'");

  // The class ends after the farewell is spoken.
  await expect(
    screen.getByRole("heading", { name: "Class finished" }),
  ).toBeVisible({ timeout: 30_000 });
  await expect(screen.locator(".classroom-message-text")).toContainText(
    "You covered 3 of 3 points",
  );
  await expect
    .poll(async () => (await storedClasses(page))[0]?.state)
    .toBe("finished");
  // What the class found goes to the topic's profile, as a scripted class's.
  await expect
    .poll(
      () =>
        live.study.intakeCalls().filter((c) => c.payload.classResult).length,
    )
    .toBe(1);
  const result = live.study.intakeCalls().find((c) => c.payload.classResult)
    .payload.classResult;
  expect(result.title).toBe("How a queue works");
  expect(result.questions).toEqual(["Which end do items leave from?"]);
  // The learner interrupted before hearing a complete tutor prompt; don't
  // send the unheard remainder as context to the profile update.
  expect(result.dialogue ?? []).toEqual([]);

  // The recording shows the same exhibit and never reaches the tutor.
  const turnsBefore = live.notes.length;
  await screen.getByRole("button", { name: "Watch it again" }).click();
  await expect(page.locator(".classroom-progress")).toHaveText("Recording");
  await expect(transcript(page)).toContainText(WELCOME);
  await expect(exhibit(page, "x1")).toBeVisible({ timeout: 20_000 });
  await expect(exhibit(page, "x1")).toContainText("q.append(3)");
  await expect(page.locator("#live-message")).toBeHidden();
  expect(live.notes).toHaveLength(turnsBefore);
  expect(live.opens).toHaveLength(1);

  // Start next counts the class as taken: the topic's question, no new class.
  await page.getByRole("button", { name: "Close class" }).click();
  await expect(page.locator("#study-classroom-slot")).toBeHidden();
  await page.locator("#study-next").click();
  await expect(page.locator("#terminal")).toBeVisible();
  await expect(page.locator("#problem-title")).toHaveText("Synthetic question");
  await expect(page.locator("#study-classroom-slot")).toBeHidden();
  expect(live.planCalls).toHaveLength(1);
  expect(live.study.classroomCalls()).toHaveLength(0);
  expect(await storedClasses(page)).toHaveLength(1);
});

test("Cancel while a live class is being prepared leaves no class behind", async ({
  page,
}) => {
  test.setTimeout(60_000);
  const live = await mockLiveClass(page);
  live.holdPlan = true;
  await page.goto("/");
  await waitForStudyApp(page);
  await startClass(page);

  await expectWaiting(page);
  await expect.poll(() => live.planCalls.length).toBe(1);
  await page.getByRole("button", { name: "Cancel", exact: true }).click();

  await expect(page.locator("#study-classroom-slot")).toBeHidden();
  await expect(page.locator("#study-next")).toBeVisible();
  await expect.poll(() => storedClasses(page)).toEqual([]);
  expect(live.opens).toHaveLength(0);
  live.release();

  // Nothing was kept: starting again writes a class from the beginning.
  await page.locator("#study-next").click();
  await expect(transcript(page)).toContainText(WELCOME, { timeout: 30_000 });
  expect(live.planCalls).toHaveLength(2);
  expect(live.opens).toHaveLength(1);
});

test("a reload in the middle of a live class picks it up where it was", async ({
  page,
}) => {
  test.setTimeout(120_000);
  const live = await mockLiveClass(page);
  await page.goto("/");
  await waitForStudyApp(page);
  await startClass(page);
  await expect(exhibit(page, "x1")).toBeVisible({ timeout: 30_000 });
  // What has been said is stored as the class goes.
  await expect
    .poll(async () => (await storedClasses(page))[0]?.log ?? 0, {
      timeout: 20_000,
    })
    .toBeGreaterThanOrEqual(2);

  live.reply = () => [say(RESUMED, { after: [["wait", { s: "120" }]] })];
  await page.reload();
  await waitForStudyApp(page);
  await expect(page.locator("#study-classroom-slot")).toBeHidden();
  await page.evaluate(() => {
    (window as any).__studyApp.record.study.learner.reviews = {};
  });
  await page.locator("#study-next").click();

  // The same class: no new plan, what was said is back, and the tutor is
  // told what was heard before it carries on.
  await expect(transcript(page)).toContainText(WELCOME, { timeout: 20_000 });
  await expect(transcript(page)).toContainText(RESUMED, { timeout: 20_000 });
  await expect(exhibit(page, "x1")).toBeVisible();
  await expect(page.locator(".classroom-progress")).toHaveText("1 of 3 points");
  expect(live.planCalls).toHaveLength(1);
  expect(live.opens).toHaveLength(2);
  // Resume is one handshake: the second tutor open carried what was said,
  // and no restart call was made.
  expect(live.restarts).toHaveLength(0);
  expect(live.opens[1].spoken).toBeTruthy();
  expect(live.opens[1].spoken).toContain(`Tutor: '${WELCOME}'`);
  expect(live.notes.at(-1)).toContain("[carry on]");
  expect(live.notes.at(-1)).toContain("[on screen: x1]");
  expect(await storedClasses(page)).toHaveLength(1);
});
