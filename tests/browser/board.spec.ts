import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";
import {
  flushStudySave,
  mockClaudeStudy,
  openStudyQuestion,
  studyState,
  waitForStudyApp,
} from "./study-harness";

const help = { nudges: [], hints: [], gives: [], offers: [] };

const flowBoard = {
  summary: "drew the flow",
  ops: [
    {
      op: "sequence",
      id: "flow",
      parties: [
        { id: "a", label: "Browser" },
        { id: "b", label: "Shop" },
      ],
      messages: [{ from: "a", to: "b", label: "GET /confirm" }],
    },
  ],
};

const say = async (page: Page, text: string) => {
  await page.locator("#chat-input").fill(text);
  await page.locator("#chat-input").press("Enter");
};

/** Open the drawing editor and drag out one rectangle on its canvas. */
async function drawRectangle(page: Page) {
  await page.locator("#draw-toggle").click();
  const tool = page.locator('#board-draw button[aria-label*="Rectangle"]');
  await expect(tool).toBeVisible();
  await tool.click();
  const canvas = page.locator("svg.board-editor-canvas");
  await expect(canvas).toBeVisible();
  const box = await canvas.boundingBox();
  if (!box) throw new Error("The drawing canvas has no box");
  const at = (fx: number, fy: number) => ({
    x: box.x + box.width * fx,
    y: box.y + box.height * fy,
  });
  const from = at(0.2, 0.2),
    to = at(0.6, 0.55);
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(from.x + 10, from.y + 10, { steps: 4 });
  await page.mouse.move(to.x, to.y, { steps: 10 });
  await page.mouse.up();
}

/** The human messages that carry a drawing. */
const drawnMessages = async (page: Page, id: string) =>
  (await studyState(page, id)).tutor.filter(
    (m: any) => m.kind === "human" && m.drawing !== undefined,
  );

test("the board panel is hidden until a tutor reply draws on the board", async ({
  page,
}) => {
  const relay = await mockClaudeStudy(page);
  await openStudyQuestion(page);
  const panel = page.locator("#board-panel");
  await expect(panel).toBeHidden();

  relay.reply(() => ({
    help,
    text: "Here is the flow.",
    complete: false,
    board: flowBoard,
  }));
  await say(page, "Show me the flow");
  await expect(panel).toBeVisible();
  await expect(panel.locator("svg")).toContainText("Browser");
  await expect(page.locator("#messages")).toContainText("Board: drew the flow");
});

test("clicking a board element writes its reference into the message", async ({
  page,
}) => {
  const relay = await mockClaudeStudy(page);
  await openStudyQuestion(page);
  relay.reply(() => ({
    help,
    text: "Here is the flow.",
    complete: false,
    board: flowBoard,
  }));
  await say(page, "Show me the flow");
  const panel = page.locator("#board-panel");
  await expect(panel).toBeVisible();

  await panel
    .locator("g[data-board-index]")
    .filter({ hasText: "Browser" })
    .first()
    .click();
  await expect(page.locator("#chat-input")).toHaveValue(
    '[board:flow.party-a "Browser"] ',
  );
  await expect(page.locator("#chat-input")).toBeFocused();
});

test("a drawn rectangle is sent with the message and reaches the tutor", async ({
  page,
}) => {
  const relay = await mockClaudeStudy(page);
  const id = await openStudyQuestion(page);
  relay.reply(() => ({ help, text: "I see your box.", complete: false }));
  await drawRectangle(page);
  await expect(page.locator("#drawing-chip")).toBeVisible();

  await say(page, "This is my box");
  await expect(page.locator("#messages")).toContainText("I see your box.");

  const drawn = await drawnMessages(page, id);
  expect(drawn).toHaveLength(1);
  expect(drawn[0].text).toContain("This is my box");
  expect(drawn[0].drawing.elements).toHaveLength(1);
  expect(drawn[0].drawing.elements[0]).toMatchObject({
    type: "rect",
    author: "learner",
  });

  const payload = relay.tutorCalls().at(-1).payload;
  expect(typeof payload.board.version).toBe("number");
  expect(Array.isArray(payload.board.elements)).toBe(true);
  const sent = payload.messages.filter(
    (m: any) => m.kind === "human" && m.drawing,
  );
  expect(sent).toHaveLength(1);
  expect(sent[0].drawing).toEqual(drawn[0].drawing);
  // The draft is gone once the message is recorded.
  await expect(page.locator("#drawing-chip")).toBeHidden();
});

test("a drawing alone can be sent with an empty message", async ({ page }) => {
  const relay = await mockClaudeStudy(page);
  const id = await openStudyQuestion(page);
  relay.reply(() => ({
    help,
    text: "Thanks for the sketch.",
    complete: false,
  }));
  await drawRectangle(page);
  await expect(page.locator("#chat-input")).toHaveValue("");

  await page.locator("#chat-send").click();
  await expect(page.locator("#messages")).toContainText(
    "Thanks for the sketch.",
  );

  const drawn = await drawnMessages(page, id);
  expect(drawn).toHaveLength(1);
  expect(drawn[0].text).toBe("");
  expect(drawn[0].drawing.elements).toHaveLength(1);
  expect(drawn[0].drawing.elements[0]).toMatchObject({
    type: "rect",
    author: "learner",
  });
  expect(relay.tutorCalls()).toHaveLength(1);
});

test("a part that asks for a drawing shows the drawing cue", async ({
  page,
}) => {
  const relay = await mockClaudeStudy(page);
  relay.question({ drawingParts: [1] });
  await openStudyQuestion(page);
  await expect(page.locator("#drawing-cue")).toBeVisible();
});

test("a stepped board change is revealed one step at a time", async ({
  page,
}) => {
  const relay = await mockClaudeStudy(page);
  await openStudyQuestion(page);
  relay.reply(() => ({
    help,
    text: "Two boxes, one after the other.",
    complete: false,
    board: {
      summary: "two boxes",
      ops: [
        {
          op: "add",
          elements: [
            {
              id: "first",
              type: "rect",
              x: 40,
              y: 40,
              w: 200,
              h: 80,
              label: "First box",
              step: 1,
            },
            {
              id: "second",
              type: "rect",
              x: 40,
              y: 200,
              w: 200,
              h: 80,
              label: "Second box",
              step: 2,
            },
          ],
        },
      ],
    },
  }));
  await say(page, "Walk me through it");

  const panel = page.locator("#board-panel");
  await expect(panel).toBeVisible();
  await expect(panel).toContainText("Step 1 of 2");
  await panel.getByRole("button", { name: "Next step" }).click();
  await expect(panel).toContainText("Step 2 of 2");
  await expect(
    panel.locator("svg text").filter({ hasText: "Second box" }),
  ).toBeVisible();
});

test("an unsent drawing survives a reload and is sent from the chip", async ({
  page,
}) => {
  const relay = await mockClaudeStudy(page);
  const id = await openStudyQuestion(page);
  relay.reply(() => ({ help, text: "Got the saved sketch.", complete: false }));
  await drawRectangle(page);
  await expect(page.locator("#drawing-chip")).toBeVisible();
  await flushStudySave(page);

  await page.reload();
  await waitForStudyApp(page);
  const terminal = page.locator("#terminal");
  await terminal
    .waitFor({ state: "visible", timeout: 5000 })
    .catch(() => page.locator("#study-next").click());
  await expect(terminal).toBeVisible();
  await expect(page.locator("#drawing-chip")).toBeVisible();
  expect(relay.tutorCalls()).toHaveLength(0);

  await page.locator("#chat-send").click();
  await expect(page.locator("#messages")).toContainText(
    "Got the saved sketch.",
  );
  const drawn = await drawnMessages(page, id);
  expect(drawn).toHaveLength(1);
  expect(drawn[0].drawing.elements).toHaveLength(1);
  expect(drawn[0].drawing.elements[0]).toMatchObject({
    type: "rect",
    author: "learner",
  });
  expect(
    relay
      .tutorCalls()
      .at(-1)
      .payload.messages.some((m: any) => m.kind === "human" && m.drawing),
  ).toBe(true);
});

test("a sent drawing reaches the tutor as one PNG attachment matching its reference", async ({
  page,
}) => {
  const relay = await mockClaudeStudy(page);
  const id = await openStudyQuestion(page);
  relay.reply(() => ({ help, text: "I see your box.", complete: false }));
  await drawRectangle(page);
  await expect(page.locator("#drawing-chip")).toBeVisible();

  await say(page, "This is my box");
  await expect(page.locator("#messages")).toContainText("I see your box.");

  const drawn = await drawnMessages(page, id);
  expect(drawn).toHaveLength(1);
  const image = drawn[0].drawingImage;
  expect(image.sha256).toMatch(/^[0-9a-f]{64}$/);
  expect(image.mediaType).toBe("image/png");

  const call = relay.tutorCalls().at(-1);
  expect(call.attachments).toHaveLength(1);
  expect(call.attachments[0].sha256).toBe(image.sha256);
  expect(call.attachments[0].mediaType).toBe("image/png");
  expect(call.attachments[0].data.startsWith("iVBORw0KGgo")).toBe(true);
  // The payload only references the picture.
  const sent = call.payload.messages.filter(
    (m: any) => m.kind === "human" && m.drawing,
  );
  expect(sent[0].drawingImage.sha256).toBe(image.sha256);
  expect(JSON.stringify(call.payload)).not.toContain("iVBORw0KGgo");
});

test("the saved record holds no picture data", async ({ page }) => {
  const relay = await mockClaudeStudy(page);
  const id = await openStudyQuestion(page);
  relay.reply(() => ({ help, text: "I see your box.", complete: false }));
  await drawRectangle(page);
  await say(page, "This is my box");
  await expect(page.locator("#messages")).toContainText("I see your box.");
  await flushStudySave(page);

  const drawn = await drawnMessages(page, id);
  expect(drawn[0].drawingImage.sha256).toMatch(/^[0-9a-f]{64}$/);
  expect(relay.tutorCalls().at(-1).attachments).toHaveLength(1);
  expect(JSON.stringify(await studyState(page, id))).not.toContain(
    "iVBORw0KGgo",
  );
});

test("a text-only message sends no attachments field", async ({ page }) => {
  const relay = await mockClaudeStudy(page);
  const id = await openStudyQuestion(page);
  relay.reply(() => ({ help, text: "Noted.", complete: false }));
  await say(page, "Just words");
  await expect(page.locator("#messages")).toContainText("Noted.");

  const call = relay.tutorCalls().at(-1);
  expect("attachments" in call).toBe(false);
  const human = (await studyState(page, id)).tutor.filter(
    (m: any) => m.kind === "human",
  );
  expect(human.every((m: any) => m.drawingImage === undefined)).toBe(true);
});

/** Every picture key in the browser's drawing store, sorted. */
const storedPictures = (page: Page) =>
  page.evaluate(
    () =>
      new Promise<string[]>((resolve) => {
        const open = indexedDB.open("study-drawings", 1);
        open.onsuccess = () => {
          const keys = open.result
            .transaction("images", "readonly")
            .objectStore("images")
            .getAllKeys();
          keys.onsuccess = () => {
            open.result.close();
            resolve((keys.result as string[]).sort());
          };
        };
      }),
  );

test("a picture no question needs is pruned, and an open question's picture is kept", async ({
  page,
}) => {
  const relay = await mockClaudeStudy(page);
  const id = await openStudyQuestion(page);
  relay.reply(() => ({ help, text: "I see your box.", complete: false }));
  await drawRectangle(page);
  await say(page, "This is my box");
  await expect(page.locator("#messages")).toContainText("I see your box.");
  await flushStudySave(page);
  const kept = (await drawnMessages(page, id))[0].drawingImage.sha256;
  const stale = "f".repeat(64);

  // Age every stored picture past the grace period, and add one that no
  // message references.
  await page.evaluate(
    (orphan) =>
      new Promise<void>((resolve) => {
        const open = indexedDB.open("study-drawings", 1);
        open.onsuccess = () => {
          const tx = open.result.transaction("images", "readwrite");
          const store = tx.objectStore("images");
          const all = store.getAll();
          all.onsuccess = () => {
            for (const value of all.result) store.put({ ...value, savedAt: 1 });
            store.put({
              sha256: orphan,
              mediaType: "image/png",
              width: 1,
              height: 1,
              bytes: new Uint8Array([137, 80, 78, 71]),
              savedAt: 1,
            });
          };
          tx.oncomplete = () => {
            open.result.close();
            resolve();
          };
        };
      }),
    stale,
  );
  expect(await storedPictures(page)).toEqual([kept, stale].sort());

  await page.reload();
  await waitForStudyApp(page);
  await expect
    .poll(() => storedPictures(page), { timeout: 15_000 })
    .toEqual([kept]);
});

test("the assessment receives the picture of a drawn answer beside its packet", async ({
  page,
}) => {
  const relay = await mockClaudeStudy(page);
  const assessed: any[] = [];
  await page.route("**/api/bridge", async (route) => {
    const body = route.request().postDataJSON();
    if (body?.operation !== "assess") return route.fallback();
    assessed.push(body);
    await route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({ visitOutcome: "unresolved", findings: [] }),
    });
  });
  const id = await openStudyQuestion(page);
  relay.reply(() => ({ help, text: "I see your box.", complete: false }));
  await drawRectangle(page);
  await say(page, "This is my box");
  await expect(page.locator("#messages")).toContainText("I see your box.");
  const image = (await drawnMessages(page, id))[0].drawingImage;

  relay.reply((body) => ({
    help,
    text: "Recorded as a study target.",
    complete: true,
    outcome: "gap",
    knowledge: {
      facets: body.payload.probe.facets.map((f: any) => ({
        id: f.id,
        status: "gap",
      })),
      signal: { fluency: "declared-gap" },
    },
    topicAssessments: (body.payload.topicAssessmentContext?.topicIds ?? []).map(
      (topicId: string) => ({ topicId, text: "Conceded." }),
    ),
  }));
  await say(page, "No idea about the rest.");
  await expect.poll(() => assessed.length, { timeout: 15_000 }).toBe(1);
  const call = assessed[0];
  expect(call.attachments).toHaveLength(1);
  expect(call.attachments[0].sha256).toBe(image.sha256);
  expect(call.attachments[0].data.startsWith("iVBORw0KGgo")).toBe(true);
  expect(JSON.stringify(call.payload)).not.toContain("iVBORw0KGgo");
  expect(
    call.payload.packet.tutor.some(
      (m: any) => m.drawingImage?.sha256 === image.sha256,
    ),
  ).toBe(true);
});
