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
  await expect(page.locator("#rate-topics-title")).toContainText(
    "Tell the tutor what you know about ",
  );
  await expect(dialog).toContainText(
    "Notes are only for planning and never count as evidence.",
  );
  await expect(dialog.locator("textarea.know-text")).toHaveCount(1);
  await expect(page.locator("#rate-topics-new")).toHaveText(
    "Or say you're new to it",
  );
  return dialog;
}

/** Tell the tutor about the next topic in the intake dialog. Saving the note
 * closes the dialog and Start next carries on into the class. */
async function writeNote(page: Page, words: string) {
  const dialog = await startNextIntake(page);
  await dialog.locator("textarea.know-text").fill(words);
  await dialog.getByRole("button", { name: "Save", exact: true }).click();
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

test("the tutor's follow-up question is answered in order and then the summary stands alone", async ({
  page,
}) => {
  const study = await mockClaudeStudy(page);
  await page.goto("/");
  await waitForStudyApp(page);
  const panel = await startNextIntake(page);

  await panel
    .getByLabel(
      "Tell the tutor what you already know about this topic, and what you don't",
    )
    .fill("My idea of this is vague.");
  await panel.getByRole("button", { name: "Save", exact: true }).click();

  // The dialog stays open while the tutor asks its follow-up question.
  const question = panel.locator(".know-question");
  await expect(question).toHaveText("Which part feels least clear?");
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
