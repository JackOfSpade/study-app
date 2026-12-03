import { expect, test, type Page } from "@playwright/test";
import {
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

/** Tell the tutor about every topic of the current tier through the dialog,
 * then close it. */
async function writeNotes(page: Page, words: string) {
  await page.locator("#study-rate-topics").click();
  const dialog = page.locator("#rate-topics");
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText(
    "Notes are only for planning and never count as evidence.",
  );
  const count = await dialog.locator("textarea.know-text").count();
  expect(count).toBeGreaterThan(0);
  for (let i = 0; i < count; i++) {
    // Each saved note replaces its textarea, so the first one is always next.
    await dialog.locator("textarea.know-text").first().fill(words);
    await dialog.getByRole("button", { name: "Save" }).first().click();
  }
  await expect(dialog.locator(".know-summary")).toHaveCount(count);
  await expect(dialog.locator(".know-summary").first()).toHaveText(
    "You know the basics and want to learn the rest.",
  );
  await page.locator("#rate-topics-close").click();
  await expect(dialog).toBeHidden();
}

test("a topic the tutor read as new is taught first: reveals, raise hand, check, finish, then the question; the record is untouched", async ({
  page,
}) => {
  test.setTimeout(120_000);
  const study = await mockClaudeStudy(page);
  await page.goto("/");
  await waitForStudyApp(page);
  await writeNotes(page, "I have heard of it but I am not sure what it is.");
  expect(study.intakeCalls().length).toBeGreaterThan(0);
  const before = await savedRecord(page);

  await page.locator("#study-next").click();
  const card = page.locator("#study-learn-first");
  await expect(card).toBeVisible();
  await expect(card).toContainText(
    /is worth a class first\. Take the class first, then answer its question\./,
  );
  await expect(page.locator("#terminal")).toBeHidden();
  expect(study.generateCalls()).toHaveLength(0);

  await page.locator("#study-learn-first-class").click();
  await expect(page.locator("#study-classroom-slot")).toBeVisible();
  await expect(card).toBeHidden();
  await expect(page.locator(".classroom-slide-title")).toHaveText(
    "Why queues matter",
  );
  await expect(page.locator(".classroom-notice")).toHaveText(
    "Voice off: captions only",
  );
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
  await page
    .locator("#classroom-question")
    .fill("Why does the oldest go first?");
  await page.locator(".classroom-composer .classroom-send").click();
  await expect(page.locator(".classroom-history")).toContainText(
    "Good question: the line moves one person at a time.",
  );
  expect(study.classroomTurnCalls()[0].payload.kind).toBe("question");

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
  await page.locator("#study-next").click();
  await expect(page.locator("#terminal")).toBeVisible();
  await expect(page.locator("#study-learn-first")).toBeHidden();
  await expect(page.locator("#study-classroom-slot")).toBeHidden();
  expect(study.generateCalls()).toHaveLength(1);
  expect(study.classroomCalls()).toHaveLength(0);
});

/** Opens the first topic of the skill map and returns its panel. */
async function openFirstTopic(page: Page) {
  const toggle = page.locator(".study-topic-toggle").first();
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  const panel = page.locator(".study-map-topic").first();
  await expect(panel.locator("textarea.know-text")).toBeVisible();
  return panel;
}

const PROFILE = {
  summary: "You know the basics and want to learn the rest.",
  level: 1,
  knows: ["the basics"],
  gaps: ["the details"],
  misconceptions: [],
  focus: "Start with the details.",
};

test("the tutor's follow-up question is answered in order and then the summary stands alone", async ({
  page,
}) => {
  const study = await mockClaudeStudy(page);
  await page.goto("/");
  await waitForStudyApp(page);
  const panel = await openFirstTopic(page);

  await panel
    .getByLabel(
      "Tell the tutor what you already know about this topic, and what you don't",
    )
    .fill("My idea of this is vague.");
  await panel.getByRole("button", { name: "Save", exact: true }).click();

  const question = panel.locator(".know-question");
  await expect(question).toHaveText("Which part feels least clear?");
  const answer = panel.getByLabel("Your answer");
  await expect(answer).toBeVisible();
  expect(study.intakeCalls()).toHaveLength(1);

  await answer.fill("The sorting part.");
  await panel.getByRole("button", { name: "Answer", exact: true }).click();

  await expect(panel.locator(".know-summary")).toHaveText(PROFILE.summary);
  await expect(panel.locator(".know-question")).toHaveCount(0);
  await expect(panel.getByLabel("Your answer")).toHaveCount(0);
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
  const panel = await openFirstTopic(page);
  await panel
    .getByLabel(
      "Tell the tutor what you already know about this topic, and what you don't",
    )
    .fill("I know some of it.");
  await panel.getByRole("button", { name: "Save", exact: true }).click();
  await expect(panel.locator(".know-summary")).toHaveText(PROFILE.summary);
  expect(study.intakeCalls()).toHaveLength(1);
  expect(study.intakeCalls()[0].payload.classResult).toBeUndefined();

  await panel.locator("[data-class-topic]").click();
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

test("a half-typed note and its focus survive a map update", async ({
  page,
}) => {
  const study = await mockClaudeStudy(page);
  await page.goto("/");
  await waitForStudyApp(page);
  const panel = await openFirstTopic(page);
  const box = panel.locator("textarea.know-text");
  await box.fill("I know arrays but not");
  await expect(box).toBeFocused();
  const before = await box.elementHandle();

  // A real map update: the record changes and the map redraws.
  await page.evaluate(() => {
    const d = (window as any).__studyApp;
    const o = d.roadmap.tracks.PY.objectives.find(
      (o: any) => d.record.study.learner.cells[o.id].states[0] !== "P",
    );
    d.record.study.learner.cells[o.id].states[0] = "P";
  });
  // The old box is gone from the page: the text below is a fresh element.
  await expect
    .poll(() => before!.evaluate((node) => node.isConnected))
    .toBe(false);

  const again = page
    .locator(".study-map-topic")
    .first()
    .locator("textarea.know-text");
  await expect(again).toHaveValue("I know arrays but not");
  await expect(again).toBeFocused();
  expect(study.intakeCalls()).toHaveLength(0);
});
