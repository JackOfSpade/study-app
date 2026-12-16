import { expect, test } from "@playwright/test";
import { mockClaudeStudy, waitForStudyApp } from "./study-harness";

// The pinned roadmap has no TypeScript part, so the browser fixtures show the
// home before the path starts: the Add card and a plain Start next. The path
// views (counter, review, curriculum) are covered by tests/learning-home.test.ts.
test("before TypeScript is adopted the home offers the track and still starts questions", async ({
  page,
}) => {
  await mockClaudeStudy(page);
  await page.goto("/");
  await waitForStudyApp(page);
  const home = page.locator("#study-progress .learning-home");
  await expect(home).toBeVisible();
  await expect(home.locator(".study-add-track")).toBeVisible();
  await expect(home.locator("#study-next")).toHaveText("Continue curriculum");
  await expect(home.locator("[data-home-view]")).toHaveCount(0);
  await expect(page.locator(".study-skill-map")).toHaveCount(0);
  await expect(page.locator("#study-rate-topics")).toHaveCount(0);
});

test("the study terminal takes the wide workspace while the map keeps its reading measure", async ({
  page,
}) => {
  await mockClaudeStudy(page);
  await page.goto("/");
  await waitForStudyApp(page);
  await page.setViewportSize({ width: 2000, height: 1100 });
  await page.evaluate(() => {
    (window as any).__studyApp.record.study.profile = "live";
  });
  // The map gives way to the open question, so it is measured first.
  const map = await page.locator(".learning-home").boundingBox();
  await page.locator("#study-next").click();
  const terminal = page.locator("#study-terminal-slot #terminal");
  await expect(terminal).toBeVisible();
  await expect(page.locator("#study-terminal-slot #problem")).not.toBeEmpty();
  const [mapPane, input] = await Promise.all([
    terminal.boundingBox(),
    page.locator("#chat-input").boundingBox(),
  ]);
  expect(map).not.toBeNull();
  expect(mapPane).not.toBeNull();
  expect(input).not.toBeNull();
  // The question is never boxed into a short scrolling pane, and an empty
  // conversation leaves no hole between the heading and the composer.
  const layout = await page.evaluate(() => {
    const problem = document.querySelector<HTMLElement>("#problem")!;
    const panel = document
      .querySelector(".conversation-panel")!
      .getBoundingClientRect();
    const composer = document
      .querySelector("#chat-form")!
      .getBoundingClientRect();
    return {
      maxHeight: getComputedStyle(problem).maxHeight,
      clipped: problem.scrollHeight > problem.clientHeight,
      // Reserved room for messages that do not exist yet.
      emptyMessages:
        document.querySelector<HTMLElement>("#messages")!.offsetHeight,
      slack: panel.bottom - composer.bottom,
    };
  });
  expect(layout.maxHeight).toBe("none");
  expect(layout.clipped).toBe(false);
  expect(layout.emptyMessages).toBe(0);
  expect(layout.slack).toBeLessThan(2);
  // Nothing scrolls the document: a long question scrolls its own half and
  // leaves the answer column where it is.
  const panes = await page.evaluate(() => {
    const doc = document.documentElement;
    const answer = document.querySelector<HTMLElement>(
      "#study-terminal-slot .answer-panel",
    )!;
    const composer = document.querySelector("#chat-form")!;
    const filler = document.createElement("div");
    filler.style.height = "4000px";
    document.querySelector("#problem")!.append(filler);
    const before = composer.getBoundingClientRect().top;
    answer.scrollTop = 600;
    window.scrollTo(0, 500);
    const result = {
      pageScrolls: doc.scrollHeight > doc.clientHeight,
      pageOffset: window.scrollY,
      questionOffset: answer.scrollTop,
      composerMoved: composer.getBoundingClientRect().top - before,
      terminalBottom: document
        .querySelector("#study-terminal-slot #terminal")!
        .getBoundingClientRect().bottom,
      viewport: innerHeight,
    };
    filler.remove();
    return result;
  });
  expect(panes.pageScrolls).toBe(false);
  expect(panes.pageOffset).toBe(0);
  expect(panes.questionOffset).toBe(600);
  expect(panes.composerMoved).toBe(0);
  expect(panes.terminalBottom).toBeLessThanOrEqual(panes.viewport);
  // A long conversation scrolls its messages; the composer stays on screen.
  const chat = await page.evaluate(() => {
    const messages = document.querySelector<HTMLElement>("#messages")!;
    const filler = document.createElement("div");
    filler.style.height = "4000px";
    messages.append(filler);
    const doc = document.documentElement;
    const result = {
      pageScrolls: doc.scrollHeight > doc.clientHeight,
      messagesScroll: messages.scrollHeight > messages.clientHeight,
      composerBottom: document
        .querySelector("#chat-form")!
        .getBoundingClientRect().bottom,
      viewport: innerHeight,
    };
    filler.remove();
    return result;
  });
  expect(chat.pageScrolls).toBe(false);
  expect(chat.messagesScroll).toBe(true);
  expect(chat.composerBottom).toBeLessThanOrEqual(chat.viewport);
  // The map keeps a readable measure; the question terminal no longer inherits
  // it, so the conversation and its composer get the rest of the page.
  expect(mapPane!.width).toBeGreaterThan(map!.width + 200);
  expect(input!.width).toBeGreaterThan(500);
  expect(
    await page.evaluate(
      () =>
        document.documentElement.scrollWidth >
        document.documentElement.clientWidth,
    ),
  ).toBe(false);
});
