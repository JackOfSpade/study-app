import { expect, test, type Page, type Route } from "@playwright/test";
import { DRAWN_SVG, PROGRESS_TEXT, planFixture } from "../class-plan-fixture";
import { mockClaudeStudy, waitForStudyApp } from "./study-harness";

// A slide made during a live class, with the relay fully mocked: the lesson
// plan, the slide's writer (class-exhibit), its figure and every tutor turn
// are scripted here, and the voice is off, so each sentence runs on the
// class's silent clock. No Claude, no ElevenLabs. Screenshots go to
// STUDY_SLIDES_SHOTS when it is set, for checking the card and the slide by
// eye.

interface Tag {
  name: string;
  attrs: Record<string, string>;
  at: number;
  body?: string;
}
type Line = { say: { text: string; tags: Tag[] } };

const say = (text: string, before: Tag[] = [], after: Tag[] = []): Line => ({
  say: {
    text,
    tags: [
      ...before.map((tag) => ({ ...tag, at: 0 })),
      ...after.map((tag) => ({ ...tag, at: text.length })),
    ],
  },
});
const tag = (
  name: string,
  attrs: Record<string, string> = {},
  body?: string,
): Tag => ({ name, attrs, at: 0, ...(body !== undefined ? { body } : {}) });

const WELCOME = "Welcome to your class on queues.";
const ASK = "Let me make a slide for that; it takes about a minute.";
const MEANWHILE =
  "While it is being made, think about which item leaves first.";
const HERE = "Here it is: each row is one call.";
const WORDS = "Then let me put it in words instead.";
const SECOND = "And here is the second one.";
const STILL = "It is still coming; let us wait a little longer.";
const SHOTS = process.env.STUDY_SLIDES_SHOTS;

const WRITER_TEXT =
  "Reading your question\nChoosing a trace of three calls\nWriting the slide";

/** The slide the writer sends: a figure brief, drawn by the figure pass. */
const writtenSlide = {
  title: "Enqueue 3, enqueue 7, dequeue",
  block: {
    kind: "svg",
    alt: "A queue drawn as a row of boxes.",
    shows: "A row of three boxes; the left one is labelled front.",
  },
  facts: ["Dequeue removes the item at the front: 3 leaves first."],
};

const json = (route: Route, body: unknown) =>
  route.fulfill({
    contentType: "application/json",
    body: JSON.stringify(body),
  });

/** The second slide of the back-to-back class. */
const secondSlide = {
  ...writtenSlide,
  title: "Enqueue 3, then dequeue twice",
};

/** How the tutor's turns go: one slide; two asked back to back; or one
 * slide whose writer the test streams by hand (`slow`). */
type Script = "one" | "two" | "slow";

async function mockClass(
  page: Page,
  slideWorks: boolean,
  script: Script = "one",
) {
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
    "class-exhibit",
  ]);
  const live = {
    opens: [] as any[],
    notes: [] as string[],
    exhibitCalls: [] as any[],
    figureCalls: [] as any[],
    holdFigure: false,
    release: () => {},
    /** Holds the second slide's writer until released. */
    holdSecond: script === "two",
    releaseSecond: () => {},
  };
  const heldSecond: (() => void)[] = [];
  live.releaseSecond = () => {
    live.holdSecond = false;
    for (const go of heldSecond.splice(0)) go();
  };
  const held: (() => void)[] = [];
  live.release = () => {
    live.holdFigure = false;
    for (const go of held.splice(0)) go();
  };
  await page.route("**/api/bridge", async (route) => {
    const body = route.request().postDataJSON();
    const stream = (lines: string[], answer: unknown) =>
      route.fulfill({
        contentType: "application/x-ndjson",
        body: [
          ...lines.map((_, at) => ({
            text: lines.slice(0, at + 1).join("\n"),
          })),
          { answer },
        ]
          .map((l) => `${JSON.stringify(l)}\n`)
          .join(""),
      });
    if (body?.operation === "class-plan")
      return stream(PROGRESS_TEXT.split("\n"), {
        requestId: body.payload.requestId,
        plan: planFixture(),
      });
    if (body?.operation === "class-exhibit") {
      live.exhibitCalls.push(body);
      const second = body.payload.id === "y2";
      if (second && live.holdSecond)
        await new Promise<void>((resolve) => heldSecond.push(resolve));
      if (!slideWorks)
        return route.fulfill({
          status: 422,
          contentType: "application/json",
          body: JSON.stringify({
            error: "The reply failed validation.",
            code: "BRIDGE_INVALID",
          }),
        });
      return stream(WRITER_TEXT.split("\n"), {
        requestId: body.payload.requestId,
        text: WRITER_TEXT,
        exhibit: second ? secondSlide : writtenSlide,
      }).catch(() => {});
    }
    if (body?.operation === "classroom-figure") {
      live.figureCalls.push(body);
      if (live.holdFigure)
        await new Promise<void>((resolve) => held.push(resolve));
      return json(route, {
        requestId: body.payload.requestId,
        svg: DRAWN_SVG,
      }).catch(() => {});
    }
    return route.fallback();
  });

  const reply = (note: string): Line[] => {
    if (script === "two") {
      if (note.includes("[slide y2 is ready"))
        return [
          say(SECOND, [tag("show", { id: "y2" })], [tag("wait", { s: "120" })]),
        ];
      if (note.includes("[slide y1 is ready"))
        return [
          say(HERE, [tag("show", { id: "y1" })], [tag("wait", { for: "y2" })]),
        ];
      if (note.includes("[carry on]") && live.notes.length === 1)
        return [
          say(WELCOME, [tag("show", { id: "x1" })]),
          say(ASK, [
            tag(
              "slide",
              { id: "y1", because: "unsure which item leaves first" },
              "a figure of a queue after enqueue 3, enqueue 7 and one dequeue, front marked",
            ),
            tag(
              "slide",
              { id: "y2", because: "unsure what a second dequeue does" },
              "the same queue after a second dequeue, front marked",
            ),
          ]),
          say(MEANWHILE, [], [tag("wait", { for: "y1" })]),
        ];
    }
    // The tutor's wait ran out while the slide is still being made: it
    // waits again, as the brief allows.
    if (script === "slow" && note.includes("[slide y1 is being made"))
      return [say(STILL, [], [tag("wait", { for: "y1" })])];
    if (note.includes("[slide y1 is ready"))
      return [
        say(HERE, [tag("show", { id: "y1" })], [tag("wait", { s: "120" })]),
      ];
    if (note.includes("[slide y1 could not be made"))
      return [say(WORDS, [], [tag("wait", { s: "120" })])];
    if (note.includes("[carry on]") && live.notes.length === 1)
      return [
        say(WELCOME, [tag("show", { id: "x1" })]),
        say(ASK, [
          tag(
            "slide",
            { id: "y1", because: "unsure which item leaves first" },
            "a figure of a queue after enqueue 3, enqueue 7 and one dequeue, front marked",
          ),
        ]),
        say(MEANWHILE, [], [tag("wait", { for: "y1" })]),
      ];
    return [say("Go on.", [], [tag("wait", { s: "120" })])];
  };

  await page.route("**/api/live/*", async (route) => {
    const path = new URL(route.request().url()).pathname;
    const body = route.request().postDataJSON();
    if (path.endsWith("/open")) {
      if (body.role === "opener")
        return json(route, { sessionId: "o1", ms: 5 });
      live.opens.push(body);
      return json(route, { sessionId: `s${live.opens.length}`, ms: 5 });
    }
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
      if (String(body.sessionId).startsWith("o"))
        return route.fulfill({
          contentType: "application/x-ndjson",
          body: `${JSON.stringify(done)}\n`,
        });
      live.notes.push(body.note);
      return route.fulfill({
        contentType: "application/x-ndjson",
        body: [...reply(body.note), done]
          .map((l) => `${JSON.stringify(l)}\n`)
          .join(""),
      });
    }
    if (path.endsWith("/close")) return json(route, { closed: true });
    if (path.endsWith("/abort")) return json(route, { aborted: false });
    return json(route, {});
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
}

/** The stored class: its made slides and the slide steps of its log. */
const stored = (page: Page) =>
  page.evaluate(
    () =>
      new Promise<{ made: string[]; steps: string[] }>((resolve, reject) => {
        const open = indexedDB.open("study-classroom");
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const db = open.result;
          const all = db
            .transaction("sessions", "readonly")
            .objectStore("sessions")
            .getAll();
          all.onsuccess = () => {
            db.close();
            const row = all.result[0] ?? {};
            resolve({
              made: (row.made ?? []).map((m: any) => m.id),
              steps: (row.log ?? []).flatMap((e: any) =>
                e.slide ? [`${e.slide.id}:${e.slide.state}`] : [],
              ),
            });
          };
        };
      }),
  );

const shot = async (page: Page, name: string) => {
  if (SHOTS)
    await page
      .locator(".live-stage")
      .screenshot({ path: `${SHOTS}/${name}.png` });
};

const slide = (page: Page) => page.locator('.live-exhibit[data-exhibit="y1"]');

test("the tutor has a slide made: the learner watches it being made, then it turns into the slide and can be put away", async ({
  page,
}) => {
  test.setTimeout(120_000);
  const live = await mockClass(page, true);
  live.holdFigure = true;
  await page.goto("/");
  await waitForStudyApp(page);
  await startClass(page);

  // The tutor's brief offers slides, and the card appears when the voice
  // reaches the ask, with the writer's lines and a clock.
  await expect(slide(page)).toBeVisible({ timeout: 30_000 });
  expect(live.opens[0].instructions).toContain("\nSLIDES\n");
  await expect(slide(page).locator(".live-exhibit-title")).toHaveText(
    "Making a new slide for you",
  );
  const steps = slide(page).locator(".generation-steps li");
  await expect(steps.filter({ hasText: "Drawing the figure" })).toHaveCount(1);
  await expect(steps.filter({ hasText: "Reading your question" })).toHaveClass(
    "done",
  );
  await expect(slide(page).locator(".generation-elapsed")).toContainText(
    "Elapsed 0:",
  );
  await expect(
    slide(page).getByRole("button", { name: "Stop making it" }),
  ).toBeVisible();
  expect(live.exhibitCalls).toHaveLength(1);
  const asked = live.exhibitCalls[0].payload;
  expect(asked.id).toBe("y1");
  expect(asked.ask.because).toBe("unsure which item leaves first");
  expect(asked.point.id).toBe("p1");
  expect(asked.checksAhead.length).toBe(2);
  await shot(page, "1-card-making");
  // Nothing on the card names the machinery or the id.
  const words = (await slide(page).innerText()).toLowerCase();
  for (const jargon of ["exhibit", "generat", "y1", "model"])
    expect(words).not.toContain(jargon);

  // The figure is drawn: the tutor is told and puts it up; the card turns
  // into the slide in the same place.
  const before = await slide(page).elementHandle();
  live.release();
  await expect(slide(page).locator("svg")).toBeVisible({ timeout: 30_000 });
  await expect(slide(page).locator(".live-exhibit-title")).toHaveText(
    writtenSlide.title,
  );
  expect(await before!.evaluate((el: Element) => el.isConnected)).toBe(true);
  await expect(slide(page).locator(".live-slide-new")).toHaveText("New");
  await expect(page.locator(".classroom-sr")).toHaveText(
    `New slide: ${writtenSlide.title}`,
  );
  const ready = live.notes.find((n) => n.includes("[slide y1 is ready"));
  expect(ready).not.toContain("slides left");
  await shot(page, "2-slide-up");
  await expect.poll(async () => (await stored(page)).made).toEqual(["y1"]);

  // The learner puts it away.
  await slide(page).getByRole("button", { name: "Put away" }).click();
  await expect(slide(page)).toHaveCount(0);
  await expect
    .poll(async () => (await stored(page)).steps)
    .toEqual(["y1:making", "y1:ready", "y1:gone"]);
  await shot(page, "3-put-away");
});

test("a slide that could not be made says so and the tutor carries on in words", async ({
  page,
}) => {
  test.setTimeout(120_000);
  const live = await mockClass(page, false);
  await page.goto("/");
  await waitForStudyApp(page);
  await startClass(page);
  await expect(slide(page).locator(".live-slide-failed")).toHaveText(
    "Your tutor couldn't make that slide. Carry on with the explanation.",
    { timeout: 30_000 },
  );
  await shot(page, "4-card-failed");
  await expect(page.locator(".classroom-history")).toContainText(WORDS, {
    timeout: 20_000,
  });
  expect(
    live.notes.some((n) =>
      /\[slide y1 could not be made \(no good slide could be made for that ask\)/.test(
        n,
      ),
    ),
  ).toBe(true);
  await expect(slide(page)).toHaveCount(0, { timeout: 10_000 });
});

const slideOf = (page: Page, id: string) =>
  page.locator(`.live-exhibit[data-exhibit="${id}"]`);

test("two slides asked back to back are made one after the other, and both appear", async ({
  page,
}) => {
  test.setTimeout(120_000);
  const live = await mockClass(page, true, "two");
  live.holdFigure = true;
  await page.goto("/");
  await waitForStudyApp(page);
  await startClass(page);

  // Both cards are up at once: the first being made, the second waiting its
  // turn, with its own clock and Stop. Only one writer has been asked.
  await expect(slideOf(page, "y1")).toBeVisible({ timeout: 30_000 });
  await expect(slideOf(page, "y2")).toBeVisible();
  await expect(slideOf(page, "y1").locator(".live-exhibit-title")).toHaveText(
    "Making a new slide for you",
  );
  await expect(slideOf(page, "y2").locator(".live-exhibit-title")).toHaveText(
    "Another new slide is on its way",
  );
  await expect(slideOf(page, "y2")).toContainText(
    "It will be made as soon as the slide before it is done.",
  );
  await expect(
    slideOf(page, "y2").locator(".generation-elapsed"),
  ).toContainText("Elapsed 0:");
  await expect(
    slideOf(page, "y2").getByRole("button", { name: "Stop making it" }),
  ).toBeVisible();
  // The waiting card has no bar (a still one would read as a part done);
  // the slide being made has its moving one.
  await expect(slideOf(page, "y2").locator(".generation-bar")).toHaveCount(0);
  await expect(slideOf(page, "y1").locator(".generation-bar")).toHaveCount(1);
  expect(live.exhibitCalls).toHaveLength(1);
  await shot(page, "5-two-cards");
  const words = (await page.locator(".live-stage").innerText()).toLowerCase();
  for (const jargon of ["exhibit", "generat", "y1", "y2", "model"])
    expect(words).not.toContain(jargon);

  // The first is drawn and put up; only then is the second written, and it
  // is written knowing the first.
  live.release();
  await expect(slideOf(page, "y1").locator("svg")).toBeVisible({
    timeout: 30_000,
  });
  await expect.poll(() => live.exhibitCalls.length).toBe(2);
  expect(
    live.exhibitCalls[1].payload.onScreen.map((x: { id: string }) => x.id),
  ).toContain("y1");
  await expect(slideOf(page, "y2").locator(".live-exhibit-title")).toHaveText(
    "Making a new slide for you",
  );

  // The second is made and put up in its turn.
  live.releaseSecond();
  await expect(slideOf(page, "y2").locator("svg")).toBeVisible({
    timeout: 30_000,
  });
  await expect(slideOf(page, "y2").locator(".live-exhibit-title")).toHaveText(
    secondSlide.title,
  );
  await shot(page, "6-second-up");
  await expect
    .poll(async () => (await stored(page)).made)
    .toEqual(["y1", "y2"]);
  const steps = (await stored(page)).steps;
  expect(steps.slice(0, 2)).toEqual(["y1:making", "y2:making"]);
  expect(steps).toContain("y1:ready");
  expect(steps).toContain("y2:ready");
  // The tutor was told y1 was ready while y2 was being made.
  const told = live.notes.find((n) => n.includes("[slide y1 is ready"));
  expect(told).toMatch(/\[slide y2 is being made: /);
});

test("a slide that takes more than three minutes keeps showing its progress and is put up when it is done", async ({
  page,
}) => {
  test.setTimeout(180_000);
  // The writer is streamed by hand, a line at a time, from the page itself,
  // so its progress can be spread over minutes of a controlled clock.
  await page.addInitScript(() => {
    const real = window.fetch.bind(window);
    const w = window as any;
    w.__slideWriter = { calls: 0 };
    window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : String(input);
      if (url.endsWith("/api/bridge") && typeof init?.body === "string") {
        const body = JSON.parse(init.body);
        if (body.operation === "class-exhibit") {
          w.__slideWriter.calls++;
          w.__slideWriter.requestId = body.payload.requestId;
          let controller!: ReadableStreamDefaultController<Uint8Array>;
          const stream = new ReadableStream<Uint8Array>({
            start: (c) => {
              controller = c;
            },
          });
          const encode = (line: unknown) =>
            new TextEncoder().encode(`${JSON.stringify(line)}\n`);
          w.__slideWriter.write = (text: string) =>
            controller.enqueue(encode({ text }));
          w.__slideWriter.finish = (answer: unknown) => {
            controller.enqueue(encode({ answer }));
            controller.close();
          };
          init.signal?.addEventListener("abort", () => {
            w.__slideWriter.aborted = true;
            try {
              controller.error(new DOMException("aborted", "AbortError"));
            } catch {
              // closed already
            }
          });
          return new Response(stream, {
            headers: { "Content-Type": "application/x-ndjson" },
          });
        }
      }
      return real(input, init);
    };
  });
  await page.clock.install();
  await mockClass(page, true, "slow");
  await page.goto("/");
  await waitForStudyApp(page);
  await startClass(page);
  await expect(slide(page)).toBeVisible({ timeout: 30_000 });
  await expect
    .poll(() => page.evaluate(() => (window as any).__slideWriter.calls))
    .toBe(1);
  const write = (text: string) =>
    page.evaluate((t) => (window as any).__slideWriter.write(t), text);
  const lines = [
    "Reading your question",
    "Choosing a trace of three calls",
    "Working out each value",
    "Checking every step",
  ];
  // A new line about once a minute, for four minutes: far past the old
  // three-minute limit, and never silent for long.
  for (let i = 0; i < lines.length; i++) {
    await write(lines.slice(0, i + 1).join("\n"));
    await expect(slide(page).locator(".generation-steps li").last()).toHaveText(
      lines[i],
    );
    await page.clock.fastForward(60_000);
  }
  // Then three minutes with no new line (the writer is on the slide itself
  // after its text): only the relay's keep-alive, the same text every 15 s.
  // Longer than the page's stall guard, and never given up.
  for (let i = 0; i < 12; i++) {
    await write(lines.join("\n"));
    await page.clock.fastForward(15_000);
  }
  await expect(slide(page).locator(".generation-steps li")).toHaveCount(
    lines.length,
  );
  await expect(slide(page).locator(".live-exhibit-title")).toHaveText(
    "Making a new slide for you",
  );
  await expect(slide(page).locator(".generation-elapsed")).toContainText(
    "Elapsed 7:",
  );
  await expect(slide(page).locator(".live-slide-failed")).toHaveCount(0);
  expect(
    await page.evaluate(() => (window as any).__slideWriter.aborted ?? false),
  ).toBe(false);
  await shot(page, "7-slow-still-making");

  // Done: drawn and put up like any other.
  await page.evaluate(({ title, block, facts }) => {
    const w = (window as any).__slideWriter;
    w.finish({
      requestId: w.requestId,
      text: "Reading your question",
      exhibit: { title, block, facts },
    });
  }, writtenSlide);
  await expect(slide(page).locator("svg")).toBeVisible({ timeout: 30_000 });
  await expect(slide(page).locator(".live-exhibit-title")).toHaveText(
    writtenSlide.title,
  );
  await expect.poll(async () => (await stored(page)).made).toEqual(["y1"]);
  expect((await stored(page)).steps).not.toContain("y1:failed");
});
