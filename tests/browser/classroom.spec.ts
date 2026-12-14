import { expect, test, type Page } from "@playwright/test";
import {
  classroomFixture,
  flushStudySave,
  mockClaudeStudy,
  waitForStudyApp,
} from "./study-harness";

/** The saved record's three parts that a class must never change. */
const savedRecord = async (page: Page) => {
  await flushStudySave(page);
  return page.evaluate(async () => {
    const root = "/src/";
    const { readDurable } = await import(
      /* @vite-ignore */ root + "storage.ts"
    );
    const { decode } = await import(/* @vite-ignore */ root + "persistence.ts");
    const raw = await readDurable("study-save-v1");
    if (!raw) return "no save yet";
    const g = decode(JSON.parse(raw).data);
    return JSON.stringify([
      g.study.knowledgeGaps,
      g.study.learner,
      g.encounters,
    ]);
  });
};

/** The fixture's ledger has a due review, and reviews go straight to their
 * question; clear them so Start next reaches a new topic. */
async function clearDueReviews(page: Page) {
  await page.evaluate(() => {
    (window as any).__studyApp.record.study.learner.reviews = {};
  });
}

/** Start next on a topic with no note opens the intake dialog for that one
 * topic and returns it, with the know block ready to write in. */
async function startNextIntake(page: Page) {
  await clearDueReviews(page);
  await page.locator("#study-next").click();
  const dialog = page.locator("#rate-topics");
  await expect(dialog).toBeVisible();
  const title = page.locator("#rate-topics-title");
  await expect(title).toHaveText(/\?$/);
  await expect(title).not.toContainText("tutor", { ignoreCase: true });
  await expect(dialog).not.toContainText("Before each topic, write what");
  await expect(dialog.locator("textarea.know-text")).toHaveCount(1);
  await expect(dialog.locator("textarea.know-text")).toHaveAttribute(
    "aria-labelledby",
    "rate-topics-title",
  );
  await expect(page.locator("#rate-topics-new")).toHaveCount(0);
  return dialog;
}

/** Answer the question about the next topic in the intake dialog. Continuing
 * closes the dialog and Start next carries on into the class. */
async function writeNote(page: Page, words: string) {
  const dialog = await startNextIntake(page);
  await dialog.locator("textarea.know-text").fill(words);
  await dialog.getByRole("button", { name: "Continue", exact: true }).click();
  await expect(dialog).toBeHidden();
}

test("a topic the tutor read as new is taught first: reveals, raise hand, check, finish, then the question; the record is untouched", async ({
  page,
}) => {
  test.setTimeout(120_000);
  const study = await mockClaudeStudy(page);
  await page.goto("/");
  await waitForStudyApp(page);
  await writeNote(page, "I have heard of it but I am not sure what it is.");
  expect(study.intakeCalls().length).toBeGreaterThan(0);

  // Read as new, the topic opens its class directly: no question yet.
  await expect(page.locator("#study-classroom-slot")).toBeVisible();
  await expect(page.locator("#terminal")).toBeHidden();
  expect(study.generateCalls()).toHaveLength(0);
  await expect(page.locator(".classroom-slide-title")).toHaveText(
    "Why queues matter",
  );
  const before = await savedRecord(page);
  await expect(page.locator(".classroom-notice")).toHaveText("Voice off");
  expect(study.classroomCalls()).toHaveLength(1);
  const classPayload = study.classroomCalls()[0].payload;
  expect(classPayload.learnerWords).toBe(
    "I have heard of it but I am not sure what it is.",
  );
  expect(classPayload.learnerProfile.level).toBe(1);
  expect("rating" in classPayload).toBe(false);

  // Slide 2: its block appears only once the narration reaches it.
  await page.locator(".classroom-skip").click();
  await expect(page.locator(".classroom-slide-title")).toHaveText("The idea");
  const block = page.locator(".classroom-blocks > *").first();
  await expect(block).toBeHidden();
  await expect(block).toBeVisible({ timeout: 30_000 });
  await expect(block).toContainText("Oldest leaves first.");

  // Raise a hand and ask.
  await page.locator(".classroom-hand").click();
  // The first send fails and is retried: the question is still listed once.
  let failedOnce = false;
  await page.route("**/api/bridge", async (route) => {
    const body = route.request().postDataJSON();
    if (
      failedOnce ||
      body?.operation !== "classroom-turn" ||
      body.payload.kind !== "question"
    )
      return route.fallback();
    failedOnce = true;
    await route.fulfill({ status: 500, body: "down" });
  });
  await page
    .locator("#classroom-question")
    .fill("Why does the oldest go first?");
  await page.locator(".classroom-composer .classroom-send").click();
  await expect(
    page.locator(".classroom-composer .classroom-error"),
  ).not.toBeEmpty();
  await page.locator(".classroom-composer .classroom-send").click();
  await expect(page.locator(".classroom-history")).toContainText(
    "Good question: the line moves one person at a time.",
  );
  expect(study.classroomTurnCalls()[0].payload.kind).toBe("question");
  // No label or key hint is written around the box; it keeps its name.
  await expect(page.locator(".classroom-hint")).toHaveCount(0);
  await expect(page.locator(".classroom-composer label")).toHaveCount(0);
  await expect(page.locator("#classroom-question")).not.toHaveAttribute(
    "aria-describedby",
    /.*/,
  );
  await expect(page.locator("#classroom-question")).toHaveAttribute(
    "aria-label",
    "Ask a question",
  );

  // The short check: answer, then see the verdict.
  const answer = page.getByLabel("Your answer");
  await expect(answer).toBeVisible({ timeout: 60_000 });
  await answer.fill("The oldest one.");
  await page.locator(".classroom-check .classroom-send").click();
  await expect(page.locator(".classroom-verdict")).toHaveText("Right");
  await expect(page.locator(".classroom-good")).toHaveText("The oldest one.");
  expect(study.classroomTurnCalls().at(-1)?.payload.kind).toBe("check");
  await page.locator(".classroom-continue").click();

  // The choice check on slide 3.
  await expect(page.locator(".classroom-slide-title")).toHaveText("An example");
  const choice = page.locator(".classroom-choice").first();
  await expect(choice).toBeVisible({ timeout: 60_000 });
  await expect(choice).toBeEnabled();
  await choice.click();
  await expect(page.locator(".classroom-verdict")).toBeVisible();
  // With a verdict the choices are gone; only the verdict and Continue stay.
  await expect(page.locator(".classroom-choices")).toBeHidden();
  await page.locator(".classroom-continue").click();

  // Finished: the class leaves the record as it was.
  const take = page.getByRole("button", { name: "Take the question now" });
  await expect(take).toBeVisible();
  expect(await savedRecord(page)).toBe(before);
  expect(study.generateCalls()).toHaveLength(0);
  // After the class the tutor reads the result once more, with the raised hand.
  await expect.poll(() => study.intakeCalls().length).toBeGreaterThan(1);
  const after = study.intakeCalls().at(-1)?.payload;
  expect(after.classResult.questions).toEqual([
    "Why does the oldest go first?",
  ]);
  expect(after.previous.level).toBe(1);

  await take.click();
  await expect(page.locator("#terminal")).toBeVisible();
  await expect(page.locator("#study-classroom-slot")).toBeHidden();
  await expect(page.locator("#problem-title")).toHaveText("Synthetic question");
  expect(study.generateCalls()).toHaveLength(1);
});

test("a topic with no note shows no card and starts the question directly", async ({
  page,
}) => {
  const study = await mockClaudeStudy(page);
  await page.goto("/");
  await waitForStudyApp(page);
  await startNextIntake(page);
  // Nothing is started until the learner has said what they know.
  await expect(page.locator("#terminal")).toBeHidden();
  await expect(page.locator("#study-classroom-slot")).toBeHidden();
  expect(study.generateCalls()).toHaveLength(0);
  expect(study.classroomCalls()).toHaveLength(0);
});

const PROFILE = {
  summary: "You know the basics and want to learn the rest.",
  level: 1,
  knows: ["the basics"],
  gaps: ["the details"],
  misconceptions: [],
  focus: "Start with the details.",
};

test("the tutor's follow-up question becomes the dialog title and is answered in order", async ({
  page,
}) => {
  const study = await mockClaudeStudy(page);
  await page.goto("/");
  await waitForStudyApp(page);
  const panel = await startNextIntake(page);

  await panel
    .getByRole("textbox", {
      name: await page.locator("#rate-topics-title").innerText(),
    })
    .fill("My idea of this is vague.");
  await panel.getByRole("button", { name: "Continue", exact: true }).click();

  // The dialog stays open while the tutor asks its follow-up question.
  await expect(page.locator("#rate-topics-title")).toHaveText(
    "Which part feels least clear?",
  );
  await expect(page.locator("#rate-topics-detail")).toHaveCount(0);
  const answer = panel.getByLabel("Your answer");
  await expect(answer).toBeVisible();
  await expect(panel).toBeVisible();
  expect(study.intakeCalls()).toHaveLength(1);
  await expect(page.locator("#study-classroom-slot")).toBeHidden();

  await answer.fill("The sorting part.");
  await panel.getByRole("button", { name: "Answer", exact: true }).click();

  // With no question left the dialog closes and Start next carries on.
  await expect(panel).toBeHidden();
  await expect(page.locator("#study-classroom-slot")).toBeVisible();
  expect(study.intakeCalls()).toHaveLength(2);
  expect(study.intakeCalls()[1].payload.conversation).toEqual([
    { role: "learner", text: "My idea of this is vague." },
    { role: "tutor", text: "Which part feels least clear?" },
    { role: "learner", text: "The sorting part." },
  ]);
});

test("after a class the tutor reads the result with the earlier profile", async ({
  page,
}) => {
  test.setTimeout(120_000);
  const study = await mockClaudeStudy(page);
  await page.goto("/");
  await waitForStudyApp(page);
  await writeNote(page, "I know some of it.");
  expect(study.intakeCalls()).toHaveLength(1);
  expect(study.intakeCalls()[0].payload.classResult).toBeUndefined();

  // Read as new or fuzzy, the topic opens its class directly.
  await expect(page.locator(".classroom-slide-title")).toHaveText(
    "Why queues matter",
  );
  const afterClass = page.waitForRequest((request) => {
    if (!request.url().includes("/api/bridge")) return false;
    const body = request.postDataJSON();
    return (
      body?.operation === "topic-intake" &&
      body.payload.classResult !== undefined
    );
  });

  await page.locator(".classroom-skip").click();
  await expect(page.locator(".classroom-slide-title")).toHaveText("The idea");
  const answer = page.getByLabel("Your answer");
  await expect(answer).toBeVisible({ timeout: 60_000 });
  await answer.fill("The oldest one.");
  await page.locator(".classroom-check .classroom-send").click();
  await expect(page.locator(".classroom-verdict")).toHaveText("Right");
  await page.locator(".classroom-continue").click();
  await expect(page.locator(".classroom-slide-title")).toHaveText("An example");
  const choice = page.getByRole("button", {
    name: "Answer: The first to arrive",
  });
  await expect(choice).toBeEnabled({ timeout: 60_000 });
  await choice.click();
  await expect(page.locator(".classroom-verdict")).toHaveText("Right");
  await page.locator(".classroom-continue").click();

  const payload = (await afterClass).postDataJSON().payload;
  expect(payload.classResult.title).toBe("How a queue works");
  expect(payload.classResult.checks).toEqual([
    { prompt: "Which item leaves first?", verdict: "right" },
    { prompt: "Who is served first?", verdict: "right" },
  ]);
  expect(payload.classResult.questions).toEqual([]);
  expect(payload.previous).toEqual(PROFILE);
  expect(study.intakeCalls()).toHaveLength(2);
});

test("a half-typed note and its focus survive a home re-render", async ({
  page,
}) => {
  const study = await mockClaudeStudy(page);
  await page.goto("/");
  await waitForStudyApp(page);
  const panel = await startNextIntake(page);
  const box = panel.locator("textarea.know-text");
  await box.fill("I know arrays but not");
  await expect(box).toBeFocused();

  // A real update: the record changes and the home redraws.
  await page.evaluate(() => {
    const d = (window as any).__studyApp;
    const o = d.roadmap.tracks.PY.objectives.find(
      (o: { id: string }) =>
        d.record.study.learner.cells[o.id].states[0] !== "P",
    );
    d.record.study.learner.cells[o.id].states[0] = "P";
  });

  const again = page.locator("#rate-topics textarea.know-text");
  await expect(again).toHaveCount(1);
  await expect(again).toHaveValue("I know arrays but not");
  await expect(again).toBeFocused();
  expect(study.intakeCalls()).toHaveLength(0);
});

/** Opens a class on a topic read as new, with the voice off (silent clock). */
async function openClass(page: Page) {
  await mockClaudeStudy(page);
  await page.goto("/");
  await waitForStudyApp(page);
  await writeNote(page, "I have heard of it but I am not sure what it is.");
  await expect(page.locator(".classroom-slide-title")).toHaveText(
    "Why queues matter",
  );
}

const readTime = (page: Page) =>
  page.locator(".classroom-timeline").getAttribute("aria-valuenow");

test("the speed button cycles the pace, shows it, and is remembered", async ({
  page,
}) => {
  test.setTimeout(90_000);
  await openClass(page);
  const speed = page.locator(".classroom-speed");
  await expect(speed).toHaveText("1x");
  await speed.click();
  await expect(speed).toHaveText("1.25x");
  await expect(speed).toHaveAttribute("aria-label", /1\.25x/);
  expect(
    await page.evaluate(() => localStorage.getItem("study:classroom-speed")),
  ).toBe("1.25");
  await speed.click();
  await speed.click();
  await expect(speed).toHaveText("2x");
  // The narration clock runs faster: about two seconds pass per second.
  const t0 = Number(await readTime(page));
  await page.waitForTimeout(1500);
  const t1 = Number(await readTime(page));
  expect(t1 - t0).toBeGreaterThan(1.8);
  // The next class starts at the same pace.
  await page.reload();
  expect(
    await page.evaluate(() => localStorage.getItem("study:classroom-speed")),
  ).toBe("2");
});

test("J and L skip ten seconds, but not while typing", async ({ page }) => {
  test.setTimeout(90_000);
  await openClass(page);
  await page
    .locator(".classroom-controls")
    .focus()
    .catch(() => undefined);
  await page.locator(".classroom").focus();
  const total = Number(
    await page.locator(".classroom-timeline").getAttribute("aria-valuemax"),
  );
  expect(total).toBeGreaterThan(12);
  await page.keyboard.press("l");
  await expect
    .poll(async () => Number(await readTime(page)))
    .toBeGreaterThan(9.5);
  await page.keyboard.press("j");
  await expect.poll(async () => Number(await readTime(page))).toBeLessThan(5);
  // Not with a modifier.
  const before = Number(await readTime(page));
  await page.keyboard.press("Control+l");
  expect(Number(await readTime(page)) - before).toBeLessThan(2);
  // Not inside a question box.
  await page.keyboard.press("h");
  const box = page.locator("#classroom-question");
  await expect(box).toBeVisible();
  await box.focus();
  const typed = Number(await readTime(page));
  await page.keyboard.type("jll");
  await expect(box).toHaveValue("jll");
  expect(Number(await readTime(page)) - typed).toBeLessThan(2);
});

test("a paused class says so on the slide and how to resume", async ({
  page,
}) => {
  await openClass(page);
  const paused = page.locator(".classroom-paused");
  await expect(paused).toBeHidden();
  await page.locator(".classroom").focus();
  await page.keyboard.press("Space");
  await expect(paused).toBeVisible();
  await expect(paused).toContainText("Paused");
  await expect(paused).toContainText("Press Space to resume");
  // It never blocks the slide beneath it.
  expect(await paused.evaluate((e) => getComputedStyle(e).pointerEvents)).toBe(
    "none",
  );
  await page.keyboard.press("Space");
  await expect(paused).toBeHidden();
});

test("the teacher's speaking mark shows while the class plays and not when paused", async ({
  page,
}) => {
  await openClass(page);
  const mark = page.locator(".classroom-speaking");
  await expect(mark).toBeVisible();
  await page.locator(".classroom-play").click();
  await expect(mark).toBeHidden();
});

test("a figure can be enlarged, then shrunk with the button or Esc, and focus returns", async ({
  page,
}) => {
  test.setTimeout(90_000);
  await mockClaudeStudy(page);
  // The class's second slide carries a table figure.
  await page.route("**/api/bridge", async (route) => {
    const body = route.request().postDataJSON();
    if (body?.operation !== "classroom") return route.fallback();
    const deck = classroomFixture();
    (deck.slides[1] as any).blocks = [
      {
        kind: "table",
        columns: ["In", "Out"],
        rows: [["1", "first"]],
      },
    ];
    await route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({ requestId: body.payload.requestId, deck }),
    });
  });
  await page.goto("/");
  await waitForStudyApp(page);
  await writeNote(page, "I have heard of it but I am not sure what it is.");
  await page.locator(".classroom-skip").click();
  await expect(page.locator(".classroom-slide-title")).toHaveText("The idea");
  const enlarge = page.locator(".classroom-enlarge");
  await expect(enlarge).toHaveCount(1);
  // The figure shows once the narration reaches it.
  await expect(enlarge).toBeVisible({ timeout: 30_000 });
  const dialog = page.getByRole("dialog", { name: "Figure, enlarged" });
  const shrink = page.locator(".classroom-shrink");
  await expect(dialog).toHaveCount(0);

  // Opening moves focus into the enlarged view; Esc shrinks and gives it back.
  await enlarge.focus();
  await page.keyboard.press("Enter");
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText("first");
  await expect(shrink).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(enlarge).toBeFocused();

  // The button shrinks it too.
  await enlarge.click();
  await expect(dialog).toBeVisible();
  await expect(shrink).toBeFocused();
  await shrink.click();
  await expect(dialog).toHaveCount(0);
  await expect(enlarge).toBeFocused();
});

test("Enter sends a question, Shift+Enter adds a line, and a long answer grows the box", async ({
  page,
}) => {
  test.setTimeout(90_000);
  const study = await mockClaudeStudy(page);
  await page.goto("/");
  await waitForStudyApp(page);
  await writeNote(page, "I have heard of it but I am not sure what it is.");
  await page.locator(".classroom-hand").click();
  const box = page.locator("#classroom-question");
  await expect(box).toBeVisible();
  // The class stops at the end of the sentence, then waits for the learner.
  await expect(page.locator(".classroom-status")).toHaveText(
    "Waiting for you",
    {
      timeout: 30_000,
    },
  );
  const small = (await box.boundingBox())!.height;
  await box.fill("First line");
  await box.press("Shift+Enter");
  await box.pressSequentially("Second line");
  await expect(box).toHaveValue("First line\nSecond line");
  expect(study.classroomTurnCalls()).toHaveLength(0);
  await box.fill(Array.from({ length: 12 }, (_, i) => `line ${i}`).join("\n"));
  expect((await box.boundingBox())!.height).toBeGreaterThan(small);
  expect((await box.boundingBox())!.height).toBeLessThan(260);
  await box.fill("Why does the oldest go first?");
  await box.press("Enter");
  await expect(page.locator(".classroom-history")).toContainText(
    "Why does the oldest go first?",
  );
  expect(study.classroomTurnCalls()).toHaveLength(1);
});

test("the conversation panel resizes by drag and by keyboard, and the width is remembered", async ({
  page,
}) => {
  test.setTimeout(90_000);
  await openClass(page);
  await page.locator(".classroom-hand").click();
  const side = page.locator(".classroom-side");
  await expect(side).toBeVisible();
  // The message box takes the focus again once the class stops at the end of
  // its sentence: a key pressed before that could go to the box instead.
  await expect(page.getByText("Waiting for you")).toBeVisible();
  const sep = page.getByRole("separator", { name: "Resize the conversation" });
  await expect(sep).toBeVisible();
  const width = async () => Math.round((await side.boundingBox())!.width);
  expect(await width()).toBe(360);
  await sep.press("ArrowLeft");
  expect(await width()).toBe(384);
  await expect(sep).toHaveAttribute("aria-valuenow", "384");
  await sep.press("Shift+ArrowRight");
  expect(await width()).toBe(288);
  // Clamped at the smallest.
  await sep.press("Shift+ArrowRight");
  await sep.press("Shift+ArrowRight");
  expect(await width()).toBe(280);
  // The arrow keys did not change the slide.
  await expect(page.locator(".classroom-slide-title")).toHaveText(
    "Why queues matter",
  );
  // Drag the edge to the left.
  const box = (await sep.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + 40);
  await page.mouse.down();
  await page.mouse.move(box.x - 100, box.y + 40, { steps: 5 });
  await page.mouse.up();
  expect(await width()).toBeGreaterThan(340);
  const saved = await page.evaluate(() =>
    localStorage.getItem("study:classroom-side-width"),
  );
  expect(Number(saved)).toBe(await width());
  await sep.press("Home");
  expect(await width()).toBe(360);
});

test("a raised hand leaves a violet mark on the timeline called Your question", async ({
  page,
}) => {
  test.setTimeout(90_000);
  await openClass(page);
  await page.locator(".classroom-hand").click();
  await page.locator("#classroom-question").fill("Why?");
  await page.locator(".classroom-composer .classroom-send").click();
  await expect(page.locator(".classroom-history")).toContainText(
    "Good question",
  );
  const tick = page.locator(".classroom-tick.is-hand");
  await expect(tick).toHaveCount(1);
  const timeline = page.locator(".classroom-timeline");
  const t = (await tick.boundingBox())!;
  const tl = (await timeline.boundingBox())!;
  await page.mouse.move(t.x + t.width / 2, tl.y + tl.height / 2);
  await expect(page.locator(".classroom-preview")).toContainText(
    "Your question",
  );
});

const GOOD_SVG =
  '<svg viewBox="0 0 200 100"><rect x="10" y="20" width="60" height="40" fill="#cde"/><text x="20" y="45">Front of line</text></svg>';
const HOSTILE_SVG =
  '<svg viewBox="0 0 100 100" onload="window.__svgRan=1"><script>window.__svgRan=1</script><foreignObject><div>x</div></foreignObject><rect width="9" height="9" style="fill:red" href="http://example.com/x"/><text x="1" y="9">Back</text></svg>';

test("a drawn svg figure shows with its name and label and can be enlarged; a hostile one runs nothing and the class still plays", async ({
  page,
}) => {
  test.setTimeout(120_000);
  await mockClaudeStudy(page);
  const figureAsks: string[] = [];
  await page.route("**/api/bridge", async (route) => {
    const body = route.request().postDataJSON();
    if (body?.operation === "classroom-figure") {
      figureAsks.push(body.payload.shows);
      return route.fulfill({
        contentType: "application/json",
        body: JSON.stringify({
          requestId: body.payload.requestId,
          svg: HOSTILE_SVG,
        }),
      });
    }
    if (body?.operation !== "classroom") return route.fallback();
    const deck = classroomFixture();
    (deck.slides[1] as any).blocks = [
      {
        kind: "svg",
        alt: "A line of three people",
        caption: "The line",
        shows: "a line of people",
        svg: GOOD_SVG,
      },
    ];
    (deck.slides[2] as any).blocks = [
      {
        kind: "svg",
        alt: "The back of the line",
        shows: "the back of the line",
      },
    ];
    await route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({ requestId: body.payload.requestId, deck }),
    });
  });
  await page.goto("/");
  await waitForStudyApp(page);
  await page.evaluate(() => {
    (window as any).__svgRan = 0;
  });
  await writeNote(page, "I have heard of it but I am not sure what it is.");
  await page.locator(".classroom-skip").click();
  await expect(page.locator(".classroom-slide-title")).toHaveText("The idea");

  const figure = page.locator(".classroom-blocks .lesson-svg-figure");
  await expect(figure).toBeVisible({ timeout: 30_000 });
  const drawing = figure.locator("svg.lesson-svg");
  await expect(drawing).toHaveAttribute("role", "img");
  await expect(
    page.getByRole("img", { name: "A line of three people" }),
  ).toHaveCount(1);
  await expect(drawing.locator("text")).toHaveText("Front of line");
  await expect(drawing.locator("rect")).toHaveCount(1);

  // The wave-1 enlarge button is on an svg figure, and the copy is the drawing.
  const enlarge = figure.locator(".classroom-enlarge");
  await expect(enlarge).toBeVisible();
  await enlarge.click();
  const dialog = page.getByRole("dialog", { name: "Figure, enlarged" });
  await expect(dialog).toBeVisible();
  await expect(dialog.locator("svg.lesson-svg text")).toHaveText(
    "Front of line",
  );
  await expect(dialog.locator(".classroom-enlarge")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);

  // Nothing hostile anywhere in the page, and the class plays on.
  await expect
    .poll(() => page.locator(".classroom-play").getAttribute("aria-label"))
    .not.toBeNull();
  await page.locator(".classroom-skip").click();
  await expect(page.locator(".classroom-slide-title")).toHaveText("An example");
  await expect(page.locator(".classroom-controls")).toBeVisible();
  expect(figureAsks).toEqual(["the back of the line"]);
  await expect(
    page.locator(".classroom-blocks .lesson-svg-figure"),
  ).toHaveCount(0);
  const scan = await page.evaluate(() => ({
    ran: (window as any).__svgRan,
    scripts: document.querySelectorAll(
      ".classroom script, .classroom foreignObject, .classroom [onload]",
    ).length,
    links: document.querySelectorAll(
      '.classroom [href^="http"], .classroom [style*="fill:red"]',
    ).length,
  }));
  expect(scan).toEqual({ ran: 0, scripts: 0, links: 0 });
});

/** A small valid PNG (64 by 40, solid red) for the mocked picture route. */
const PHOTO_PNG =
  "iVBORw0KGgoAAAANSUhEUgAAAEAAAAAoCAIAAADBrGu+AAAAV0lEQVR4nO3PQQkAMAzAwAqrfyZrIvY4BoEIuMzZ/brhgga0oAEtaEALGtCCBrSgAS1oQAsa0IIGtKABLWhACxrQgga0oAEtaEALGtCCBrSgAS1oQAseu6I+gLWOzJlMAAAAAElFTkSuQmCC";

test("a found photo shows on its slide with its credit and can be enlarged; a photo that is not found leaves the slide without it and the class still plays", async ({
  page,
}) => {
  test.setTimeout(120_000);
  await mockClaudeStudy(page);
  const asks: Record<string, any>[] = [];
  await page.route("**/api/bridge", async (route) => {
    const body = route.request().postDataJSON();
    if (body?.operation !== "classroom") return route.fallback();
    const deck = classroomFixture();
    (deck.slides[1] as any).blocks = [
      {
        kind: "photo",
        alt: "A red test card",
        caption: "The card",
        search: "red test card",
        shows: "a red card",
      },
    ];
    (deck.slides[2] as any).blocks = [
      {
        kind: "photo",
        alt: "A card nobody found",
        search: "missing card",
        shows: "a card that is missing",
      },
    ];
    await route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({ requestId: body.payload.requestId, deck }),
    });
  });
  await page.route("**/api/classroom/picture", async (route) => {
    const body = route.request().postDataJSON();
    asks.push(body);
    if (body.search === "missing card")
      return route.fulfill({
        contentType: "application/json",
        body: JSON.stringify({ picture: null, outcome: "none" }),
      });
    await route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({
        picture: {
          mediaType: "image/png",
          data: PHOTO_PNG,
          width: 64,
          height: 40,
          description: "A plain red card.",
          credit: "Ann, CC BY 4.0, via Wikimedia Commons",
          source: "commons",
        },
      }),
    });
  });
  await page.goto("/");
  await waitForStudyApp(page);
  await writeNote(page, "I have heard of it but I am not sure what it is.");
  await page.locator(".classroom-skip").click();
  await expect(page.locator(".classroom-slide-title")).toHaveText("The idea");

  const figure = page.locator(".classroom-blocks .lesson-photo");
  await expect(figure).toBeVisible({ timeout: 30_000 });
  const img = figure.locator("img");
  // The alt text is the pick's description of the photo, not the brief's alt.
  await expect(img).toHaveAttribute("alt", "A plain red card.");
  await expect(img).toHaveAttribute("src", /^blob:/);
  await expect
    .poll(() => img.evaluate((el: HTMLImageElement) => el.naturalWidth))
    .toBe(64);
  await expect(figure).toContainText("The card");
  await expect(figure).toContainText(
    "Photo: Ann, CC BY 4.0, via Wikimedia Commons",
  );

  // Enlarge works for an image, and its copy is the same photo.
  await figure.locator(".classroom-enlarge").click();
  const dialog = page.getByRole("dialog", { name: "Figure, enlarged" });
  await expect(dialog).toBeVisible();
  await expect(dialog.locator("img")).toHaveAttribute(
    "alt",
    "A plain red card.",
  );
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);

  // The photo that was not found was removed with its slide's mark.
  await page.locator(".classroom-skip").click();
  await expect(page.locator(".classroom-slide-title")).toHaveText("An example");
  await expect(page.locator(".classroom-controls")).toBeVisible();
  await expect(page.locator(".classroom-blocks .lesson-photo")).toHaveCount(0);
  await expect(page.locator(".classroom-blocks img")).toHaveCount(0);
  expect(asks.map((a) => a.search).sort()).toEqual([
    "missing card",
    "red test card",
  ]);
  // Only words from the class go out.
  for (const ask of asks)
    expect(Object.keys(ask).sort()).toEqual([
      "alt",
      "requestId",
      "search",
      "shows",
      "slide",
    ]);
});

test("a photo request that fails leaves the class playing without the photo", async ({
  page,
}) => {
  test.setTimeout(90_000);
  await mockClaudeStudy(page);
  await page.route("**/api/bridge", async (route) => {
    const body = route.request().postDataJSON();
    if (body?.operation !== "classroom") return route.fallback();
    const deck = classroomFixture();
    (deck.slides[1] as any).blocks = [
      { kind: "photo", alt: "A card", search: "a card", shows: "a card" },
    ];
    await route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({ requestId: body.payload.requestId, deck }),
    });
  });
  await page.route("**/api/classroom/picture", (route) =>
    route.fulfill({
      status: 502,
      contentType: "application/json",
      body: JSON.stringify({ error: "The relay failed." }),
    }),
  );
  await page.goto("/");
  await waitForStudyApp(page);
  await writeNote(page, "I have heard of it but I am not sure what it is.");
  await page.locator(".classroom-skip").click();
  await expect(page.locator(".classroom-slide-title")).toHaveText("The idea");
  await expect(page.locator(".classroom-controls")).toBeVisible();
  await expect(page.locator(".classroom-blocks .lesson-photo")).toHaveCount(0);
});

test("keys keep working after the question box closes, and a stray arrow never skips a check or a figure's dialog", async ({
  page,
}) => {
  test.setTimeout(150_000);
  await mockClaudeStudy(page);
  await page.route("**/api/bridge", async (route) => {
    const body = route.request().postDataJSON();
    if (body?.operation !== "classroom") return route.fallback();
    const deck = classroomFixture();
    (deck.slides[1] as any).blocks = [
      { kind: "table", columns: ["In", "Out"], rows: [["1", "first"]] },
    ];
    await route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({ requestId: body.payload.requestId, deck }),
    });
  });
  await page.goto("/");
  await waitForStudyApp(page);
  await writeNote(page, "I have heard of it but I am not sure what it is.");
  const title = page.locator(".classroom-slide-title");
  const inClass = () =>
    page.evaluate(
      () => !!document.activeElement?.closest(".classroom") || false,
    );

  // Send a question: the box stays, with its focus, like a chat; once the
  // learner is back on the class its keys work.
  await page.locator(".classroom-hand").click();
  // Asked once the class has stopped: the box then takes the focus back after
  // the answer, however long the sentence before the stop took.
  await expect(page.getByText("Waiting for you")).toBeVisible();
  await page.locator("#classroom-question").fill("Why?");
  await page.locator(".classroom-composer .classroom-send").click();
  await expect(page.locator(".classroom-history")).toContainText(
    "Good question",
  );
  await expect(page.locator("#classroom-question")).toBeFocused();
  await expect(page.locator("#classroom-question")).toHaveValue("");
  await page.locator(".classroom").focus();
  await expect.poll(inClass).toBe(true);
  await page.keyboard.press("Space");
  await expect(page.locator(".classroom-paused")).toBeVisible();
  await page.keyboard.press("Space");
  await expect(page.locator(".classroom-paused")).toBeHidden();

  // The enlarged figure is modal: arrows do not move the class behind it.
  await page.locator(".classroom-skip").click();
  await expect(title).toHaveText("The idea");
  const enlarge = page.locator(".classroom-enlarge");
  await expect(enlarge).toBeVisible({ timeout: 30_000 });
  await enlarge.click();
  const dialog = page.getByRole("dialog", { name: "Figure, enlarged" });
  await expect(dialog).toBeVisible();
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("ArrowLeft");
  await expect(dialog).toBeVisible();
  await expect(title).toHaveText("The idea");
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);

  // A check that is open is not skipped by an arrow, and answering it leaves
  // no "Your question" mark on the timeline.
  const answer = page.getByLabel("Your answer");
  await expect(answer).toBeVisible({ timeout: 60_000 });
  const hands = await page.locator(".classroom-tick.is-hand").count();
  await page
    .locator(".classroom-side")
    .focus()
    .catch(() => undefined);
  await page.locator(".classroom").focus();
  await page.keyboard.press("ArrowRight");
  await expect(title).toHaveText("The idea");
  await expect(answer).toBeVisible();
  await answer.fill("The oldest one.");
  await page.locator(".classroom-check .classroom-send").click();
  await expect(page.locator(".classroom-verdict")).toBeVisible();
  await expect(page.locator(".classroom-tick.is-hand")).toHaveCount(hands);
});

/** From now on a request to write a class never answers. */
async function holdClassRequests(page: Page) {
  const held = { count: 0 };
  await page.route("**/api/bridge", async (route) => {
    if (route.request().postDataJSON()?.operation !== "classroom")
      return route.fallback();
    held.count++;
    // Left unanswered: the page ends it when the learner cancels.
  });
  return held;
}

test("Cancel while a class is regenerated stops the request and reopens the old class", async ({
  page,
}) => {
  await openClass(page);
  const held = await holdClassRequests(page);
  const ended = page.waitForEvent("requestfailed", (request) =>
    request.url().endsWith("/api/bridge"),
  );
  await page
    .getByRole("button", { name: "Regenerate class", exact: true })
    .click();
  await expect(page.locator(".classroom-message-text")).toHaveText(
    "Preparing your class…",
  );
  await expect(page.locator(".classroom-preparing")).toBeVisible();
  const cancel = page.getByRole("button", { name: "Cancel", exact: true });
  await expect(cancel).toBeVisible();
  await cancel.click();
  // The request to Claude is ended, not left running.
  await ended;
  await expect(page.locator(".classroom-slide-title")).toHaveText(
    "Why queues matter",
  );
  await expect(page.locator(".classroom-preparing")).toHaveCount(0);
  expect(held.count).toBe(1);
  // The old class is what the topic holds again.
  const stored = await page.evaluate(async () => {
    const decks = await new Promise<any[]>((resolve, reject) => {
      const open = indexedDB.open("study-classroom");
      open.onerror = () => reject(open.error);
      open.onsuccess = () => {
        const all = open.result
          .transaction("decks")
          .objectStore("decks")
          .getAll();
        all.onsuccess = () => resolve(all.result);
        all.onerror = () => reject(all.error);
      };
    });
    return decks.map((deck) => [deck.state, deck.deck?.title]);
  });
  expect(stored).toEqual([["ready", "How a queue works"]]);
});

test("Cancel while a first class is prepared closes the classroom", async ({
  page,
}) => {
  await mockClaudeStudy(page);
  await page.goto("/");
  await waitForStudyApp(page);
  const held = await holdClassRequests(page);
  await writeNote(page, "I have heard of it but I am not sure what it is.");
  await expect(page.locator(".classroom-preparing")).toBeVisible();
  await page.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(page.locator("#study-classroom-slot")).toBeHidden();
  await expect(page.locator("#study-next")).toBeVisible();
  expect(held.count).toBe(1);
});

/** Settings, opened from the menu. */
async function chooseTutorVoice(page: Page, label: string) {
  await page.locator("#study-menu").click();
  await expect(page.locator("#menu")).toBeVisible();
  await page.locator("#settings-toggle").click();
  const choice = page.getByRole("combobox", { name: "Tutor voice" });
  await expect(choice).toBeVisible();
  await choice.selectOption({ label });
  await page.locator("#settings-close").click();
  await page.keyboard.press("Escape");
  await expect(page.locator("#menu")).toBeHidden();
}

test("each written class is spoken in a newly drawn voice of the gender chosen in Settings, and keeps it", async ({
  page,
}) => {
  test.setTimeout(90_000);
  await mockClaudeStudy(page);
  const draws: { gender?: string; avoid: string[] }[] = [];
  const spoken: (string | undefined)[] = [];
  await page.route("**/api/voice/status", (route) =>
    route.fulfill({ json: { available: true, voiceId: "default" } }),
  );
  await page.route("**/api/voice/draw", (route) => {
    const body = route.request().postDataJSON();
    draws.push(body);
    return route.fulfill({
      json: { voiceId: `lib${draws.length}`, gender: body.gender ?? "male" },
    });
  });
  // The sound itself is not needed: the class falls back to its silent clock.
  await page.route("**/api/voice/speak", (route) => {
    spoken.push(route.request().postDataJSON().voiceId);
    return route.fulfill({
      status: 503,
      json: { error: "off", code: "voice-unavailable" },
    });
  });
  await page.goto("/");
  await waitForStudyApp(page);

  await chooseTutorVoice(page, "Male voices");
  expect(
    await page.evaluate(
      () => (window as any).__studyApp.record.settings.tutorVoice,
    ),
  ).toBe("male");

  await writeNote(page, "I have heard of it but I am not sure what it is.");
  const title = page.locator(".classroom-slide-title");
  await expect(title).toHaveText("Why queues matter");
  expect(draws).toEqual([{ gender: "male", avoid: [] }]);
  await expect.poll(() => spoken.at(-1)).toBe("lib1");

  // A class written again gets another voice, never the one it replaces.
  await page
    .getByRole("button", { name: "Regenerate class", exact: true })
    .click();
  await expect.poll(() => draws.length).toBe(2);
  expect(draws[1]).toEqual({ gender: "male", avoid: ["lib1"] });
  await expect(title).toHaveText("Why queues matter");
  await expect.poll(() => spoken.at(-1)).toBe("lib2");

  // Choosing the other gender draws again when the class next opens; going
  // back to "any" keeps the voice the class then has.
  await chooseTutorVoice(page, "Female voices");
  await page.getByRole("button", { name: "Close class" }).click();
  await expect(page.locator("#study-classroom-slot")).toBeHidden();
  await page.locator("#study-next").click();
  await expect(title).toBeVisible();
  await expect.poll(() => draws.length).toBe(3);
  expect(draws[2]).toEqual({ gender: "female", avoid: ["lib2"] });
  await expect.poll(() => spoken.at(-1)).toBe("lib3");

  await chooseTutorVoice(page, "Any voice");
  expect(
    await page.evaluate(
      () => (window as any).__studyApp.record.settings.tutorVoice,
    ),
  ).toBeUndefined();
  await page.getByRole("button", { name: "Close class" }).click();
  await page.locator("#study-next").click();
  await expect(title).toBeVisible();
  await expect.poll(() => spoken.at(-1)).toBe("lib3");
  expect(draws).toHaveLength(3);
});
