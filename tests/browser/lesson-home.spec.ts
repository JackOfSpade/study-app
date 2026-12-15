import { expect, test, type Page, type Route } from "@playwright/test";
import { DRAWN_SVG, planFixture, svgBrief } from "../class-plan-fixture";
import { mockClaudeStudy, waitForStudyApp } from "./study-harness";

// The study home's "Learn something new" form and its one-off lessons, with
// the relay fully mocked. No Claude, no voice.

const json = (route: Route, body: unknown) =>
  route.fulfill({
    contentType: "application/json",
    body: JSON.stringify(body),
  });

const CAPS = [
  "generate",
  "tutor",
  "assess",
  "lesson",
  "lesson-chat",
  "classroom",
  "classroom-turn",
  "topic-intake",
  "class-plan",
];

async function mockHome(page: Page, withPlan = true) {
  const study = await mockClaudeStudy(page);
  if (withPlan) study.setCapabilities(CAPS);
  const live = {
    study,
    planCalls: [] as any[],
    opens: [] as any[],
    notes: [] as string[],
  };
  await page.route("**/api/bridge", async (route) => {
    const body = route.request().postDataJSON();
    if (body?.operation === "class-plan") {
      live.planCalls.push(body);
      const plan = planFixture();
      plan.exhibits.push({ id: "x3", title: "The line", block: svgBrief() });
      plan.points[0].exhibits.push("x3");
      const answer = { requestId: body.payload.requestId, plan };
      return route
        .fulfill(
          body.stream
            ? {
                contentType: "application/x-ndjson",
                body: `${JSON.stringify({ answer })}\n`,
              }
            : { contentType: "application/json", body: JSON.stringify(answer) },
        )
        .catch(() => {});
    }
    if (body?.operation === "classroom-figure")
      return json(route, {
        requestId: body.payload.requestId,
        svg: DRAWN_SVG,
      }).catch(() => {});
    return route.fallback();
  });
  await page.route("**/api/live/*", async (route) => {
    const path = new URL(route.request().url()).pathname;
    const body = route.request().postDataJSON();
    if (path.endsWith("/open")) {
      if (body.role === "opener")
        return json(route, { sessionId: "o1", ms: 5 });
      live.opens.push(body);
      return json(route, { sessionId: `s${live.opens.length}`, ms: 5 });
    }
    if (path.endsWith("/restart"))
      return json(route, { sessionId: body.sessionId, ms: 5 });
    if (path.endsWith("/turn")) {
      const done = {
        done: {
          ms: 20,
          firstSayMs: 5,
          aborted: false,
          usage: null,
          costUsd: null,
        },
      };
      const lines = String(body.sessionId).startsWith("o")
        ? []
        : [
            {
              say: {
                text: "Welcome to your lesson.",
                tags: [{ name: "covered", attrs: { id: "p1" }, at: 23 }],
              },
            },
            {
              say: {
                text: "Take a moment to look at this first part.",
                tags: [{ name: "wait", attrs: { s: "120" }, at: 41 }],
              },
            },
          ];
      if (!String(body.sessionId).startsWith("o")) live.notes.push(body.note);
      return route.fulfill({
        contentType: "application/x-ndjson",
        body: [...lines, done].map((l) => `${JSON.stringify(l)}\n`).join(""),
      });
    }
    if (path.endsWith("/abort")) return json(route, { aborted: false });
    if (path.endsWith("/close")) return json(route, { closed: true });
    if (path.endsWith("/beat")) return json(route, {});
    return json(route, { error: "No such live route", code: "LIVE_BAD" });
  });
  return live;
}

const request = (page: Page) => page.locator("#lesson-request");
const known = (page: Page) => page.locator("#lesson-known");
const start = (page: Page) => page.locator("#lesson-start");
const status = (page: Page) => page.locator("#quick-lesson-status");
const cards = (page: Page) => page.locator("li.lesson-card");

async function openHome(page: Page) {
  await page.goto("/");
  await waitForStudyApp(page);
  await expect(
    page.getByRole("heading", { name: "Learn something new" }),
  ).toBeVisible();
}

async function startOneOff(page: Page) {
  await request(page).fill("How do spring water companies work?");
  await known(page).fill("Only that it comes from springs.");
  await start(page).click();
  await expect(page.locator("#study-classroom-slot")).toBeVisible();
}

/** Starts a one-off lesson and leaves it once the tutor has covered a part. */
async function pauseOneOff(
  page: Page,
  live: Awaited<ReturnType<typeof mockHome>>,
) {
  await startOneOff(page);
  await expect.poll(() => live.opens.length).toBe(1);
  await expect(page.locator(".classroom-progress")).toHaveText(
    "1 of 3 points",
    { timeout: 30_000 },
  );
  await page.getByRole("button", { name: "Close class" }).click();
  await expect(page.locator("#study-classroom-slot")).toBeHidden();
}

test("the form enables Start lesson only with both fields filled, and Nothing yet fills the second", async ({
  page,
}) => {
  await mockHome(page);
  await openHome(page);
  await expect(start(page)).toBeDisabled();
  await request(page).fill("How do spring water companies work?");
  await expect(start(page)).toBeDisabled();
  await known(page).fill("   ");
  await expect(start(page)).toBeDisabled();
  await known(page).fill("A bit");
  await expect(start(page)).toBeEnabled();
  await known(page).fill("");
  await expect(start(page)).toBeDisabled();
  await page.getByRole("button", { name: "Nothing yet", exact: true }).click();
  await expect(known(page)).toHaveValue("Nothing yet");
  await expect(start(page)).toBeEnabled();
});

test("a one-off lesson is planned with quick and an OO topic, and touches no intake, ledger or route", async ({
  page,
}) => {
  const live = await mockHome(page);
  await openHome(page);
  const before = await page.evaluate(() =>
    JSON.stringify((window as any).__studyApp.record.study.learner ?? null),
  );
  await request(page).fill("How do spring water companies work?");
  await page.getByRole("button", { name: "Nothing yet", exact: true }).click();
  await start(page).click();
  await expect(page.locator("#study-classroom-slot")).toBeVisible();
  await expect.poll(() => live.planCalls.length).toBe(1);
  const payload = live.planCalls[0].payload;
  expect(payload.quick).toEqual({
    request: "How do spring water companies work?",
    known: "Nothing yet",
  });
  expect(payload.topic.track).toBe("OO");
  expect(payload.topic.objectives).toEqual([]);
  expect(payload.curriculum).toBe("");
  expect(payload.pathTopics).toBeUndefined();
  // The class opens with the tutor session.
  await expect.poll(() => live.opens.length).toBe(1);
  expect(live.opens[0].role).toBe("tutor");
  await expect(page.locator(".classroom-progress")).toHaveText(
    "1 of 3 points",
    { timeout: 30_000 },
  );
  expect(live.study.intakeCalls()).toHaveLength(0);
  expect(live.study.planCalls()).toHaveLength(0);
  await expect(page.getByText("your question", { exact: false })).toHaveCount(
    0,
  );
  const after = await page.evaluate(() =>
    JSON.stringify((window as any).__studyApp.record.study.learner ?? null),
  );
  expect(after).toBe(before);
});

test("leaving a one-off lesson puts it on the home with Continue, which reopens it", async ({
  page,
}) => {
  const live = await mockHome(page);
  await openHome(page);
  await pauseOneOff(page, live);
  await expect(
    page.getByRole("heading", { name: "Pick up where you left off" }),
  ).toBeVisible();
  await expect(cards(page)).toHaveCount(1);
  await expect(cards(page).locator(".lesson-chip")).toHaveText("One-off");
  const open = cards(page).getByRole("button", {
    name: "Continue",
    exact: true,
  });
  await expect(open).toBeVisible();
  await open.click();
  await expect(page.locator("#study-classroom-slot")).toBeVisible();
  await expect(page.locator(".classroom-title").first()).toHaveText(
    "How a queue works",
  );
  expect(live.study.intakeCalls()).toHaveLength(0);
});

test("a one-off card discards in two steps; Keep leaves it", async ({
  page,
}) => {
  const live = await mockHome(page);
  await openHome(page);
  await pauseOneOff(page, live);
  const card = cards(page).first();
  await card.getByRole("button", { name: "Discard", exact: true }).click();
  await expect(card.getByText("Discard this lesson?")).toBeVisible();
  await card.getByRole("button", { name: "Keep", exact: true }).click();
  await expect(cards(page)).toHaveCount(1);
  await expect(card.getByText("Discard this lesson?")).toHaveCount(0);
  await card.getByRole("button", { name: "Discard", exact: true }).click();
  await card.getByRole("button", { name: "Yes, discard" }).click();
  await expect(cards(page)).toHaveCount(0);
  await expect(page.getByText("Pick up where you left off")).toHaveCount(0);
});

test("a paused curriculum class shows a Curriculum chip and no Discard", async ({
  page,
}) => {
  const live = await mockHome(page);
  await page.goto("/");
  await waitForStudyApp(page);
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
  await expect(page.locator("#study-classroom-slot")).toBeVisible();
  await expect.poll(() => live.opens.length).toBe(1);
  await expect(page.locator(".classroom-progress")).toHaveText(
    "1 of 3 points",
    { timeout: 30_000 },
  );
  await page.getByRole("button", { name: "Close class" }).click();
  await expect(cards(page)).toHaveCount(1);
  await expect(cards(page).locator(".lesson-chip")).toContainText("Curriculum");
  await expect(cards(page).locator(".lesson-chip")).not.toContainText(
    "One-off",
  );
  await expect(
    cards(page).getByRole("button", { name: "Discard" }),
  ).toHaveCount(0);
});

test("a refusal shows its reason in the status line and starts nothing", async ({
  page,
}) => {
  for (const mode of ["offline", "no-class-plan"] as const) {
    const live = await mockHome(page, mode === "offline" ? true : false);
    if (mode === "offline") live.study.setAvailable(false);
    await openHome(page);
    await request(page).fill("How do spring water companies work?");
    await known(page).fill("Nothing yet");
    await start(page).click();
    await expect(status(page)).toContainText(/Claude is not connected/);
    await expect(page.locator("#study-classroom-slot")).toBeHidden();
    expect(live.planCalls).toHaveLength(0);
    expect(live.opens).toHaveLength(0);
    await page.unrouteAll({ behavior: "ignoreErrors" });
  }
});

test("what is typed in the form survives a home re-render", async ({
  page,
}) => {
  const live = await mockHome(page);
  await openHome(page);
  await pauseOneOff(page, live);
  await request(page).click();
  await request(page).pressSequentially("Why is the sea salty");
  // A re-render without moving focus: the card's Discard is pressed by script.
  await page.evaluate(() =>
    (document.querySelector("[data-lesson-discard]") as HTMLElement).click(),
  );
  await expect(page.getByText("Discard this lesson?").first()).toBeVisible();
  await expect(request(page)).toHaveValue("Why is the sea salty");
  await request(page).click();
  await page.keyboard.type("?");
  await expect(request(page)).toHaveValue("Why is the sea salty?");
});
