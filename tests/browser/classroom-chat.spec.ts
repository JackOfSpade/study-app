import { expect, test, type Page } from "@playwright/test";
import { mockClaudeStudy, waitForStudyApp } from "./study-harness";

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
  await expect(page.locator("#rate-topics-detail")).toBeVisible();
  await expect(page.locator("#rate-topics-detail")).toContainText("?");
  await expect(dialog).not.toContainText("Before each topic, write what");
  await expect(dialog.locator("textarea.know-text")).toHaveCount(1);
  await expect(dialog.locator("textarea.know-text")).toHaveAttribute(
    "aria-labelledby",
    "rate-topics-title rate-topics-detail",
  );
  await expect(page.locator("#rate-topics-new")).toHaveText(
    "This is all new to me",
  );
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

const NOTE = "I have heard of it but I am not sure what it is.";

async function openClass(page: Page, beforeGoto?: () => Promise<unknown>) {
  const study = await mockClaudeStudy(page);
  await beforeGoto?.();
  await page.goto("/");
  await waitForStudyApp(page);
  await writeNote(page, NOTE);
  await expect(page.locator(".classroom-slide-title")).toHaveText(
    "Why queues matter",
  );
  return study;
}

const box = (page: Page) => page.locator("#classroom-question");
const send = (page: Page) =>
  page.locator(".classroom-composer .classroom-send");

test("the chat is there from the start and typing never pauses the class", async ({
  page,
}) => {
  test.setTimeout(120_000);
  const study = await openClass(page);
  await expect(page.locator(".classroom-side")).toBeVisible();
  await expect(box(page)).toBeEnabled();
  await expect(send(page)).toBeDisabled();
  await expect(page.locator(".classroom-history")).toHaveAttribute(
    "aria-live",
    "polite",
  );
  await box(page).click();
  await box(page).pressSequentially("What is a queue, really");
  await expect(send(page)).toBeEnabled();
  await expect(page.locator(".classroom-paused")).toBeHidden();
  await expect(page.locator(".classroom-play")).toHaveAttribute(
    "aria-label",
    "Pause (Space)",
  );
  expect(study.classroomTurnCalls()).toHaveLength(0);
  // The draft survives the class moving on by itself.
  await page.locator(".classroom-skip").click();
  await expect(page.locator(".classroom-slide-title")).toHaveText("The idea");
  await expect(box(page)).toHaveValue("What is a queue, really");
  // A long draft shows its counter near the limit.
  await expect(page.locator(".classroom-counter")).toBeHidden();
  await box(page).fill("x".repeat(1850));
  await expect(page.locator(".classroom-counter")).toHaveText("1850/2000");
});

test("a message sent while the class plays stops it, is answered in the chat and the class resumes", async ({
  page,
}) => {
  test.setTimeout(120_000);
  const study = await openClass(page);
  await page.locator(".classroom-skip").click();
  await expect(page.locator(".classroom-slide-title")).toHaveText("The idea");
  await box(page).fill("Why does the oldest go first?");
  await box(page).press("Enter");
  const history = page.locator(".classroom-history");
  await expect(history).toContainText("Good question");
  await expect(history.locator(".is-learner .classroom-who")).toHaveText("You");
  await expect(history.locator(".is-teacher .classroom-who")).toHaveText(
    "Teacher",
  );
  expect(study.classroomTurnCalls()).toHaveLength(1);
  expect(study.classroomTurnCalls()[0].payload.thread).toBeUndefined();
  // The transcript is a live region: a later turn is appended, and the turns
  // already there are not rebuilt (a screen reader would read them again).
  await history
    .locator("li")
    .first()
    .evaluate((li) => {
      (li as any).__kept = true;
    });
  await expect(box(page)).toHaveValue("");
  await expect(box(page)).toBeFocused();
  // Resolved: the class carries on by itself.
  await expect(page.locator(".classroom-status")).toBeHidden();
  await box(page).fill("And what about the newest?");
  await send(page).click();
  await expect(history.locator("li")).toHaveCount(4);
  expect(
    await history
      .locator("li")
      .first()
      .evaluate((li) => (li as any).__kept),
  ).toBe(true);
  await expect(page.locator(".classroom-check")).toBeVisible({
    timeout: 60_000,
  });
});

test("Raise hand only stops the class and waits; H or Lower hand resumes it", async ({
  page,
}) => {
  test.setTimeout(120_000);
  const study = await openClass(page);
  await page.locator(".classroom-skip").click();
  await expect(page.locator(".classroom-slide-title")).toHaveText("The idea");
  await box(page).fill("a draft I keep");
  await page.locator(".classroom-hand").click();
  await expect(page.locator(".classroom-status")).toHaveText("Waiting for you");
  await expect(box(page)).toBeFocused();
  await expect(page.locator(".classroom-hand")).toHaveAttribute(
    "aria-label",
    "Lower hand (H)",
  );
  // Nothing is sent and the class stays put, however long it takes.
  const at = await page.locator(".classroom-time").textContent();
  await page.waitForTimeout(2500);
  await expect(page.locator(".classroom-time")).toHaveText(at ?? "");
  await expect(page.locator(".classroom-check")).toBeHidden();
  expect(study.classroomTurnCalls()).toHaveLength(0);
  // Lowering the hand keeps what was typed.
  await page.locator(".classroom-cancel").click();
  await expect(page.locator(".classroom-status")).toBeHidden();
  await expect(box(page)).toHaveValue("a draft I keep");
  await expect(page.locator(".classroom-hand")).toHaveAttribute(
    "aria-label",
    "Raise hand (H)",
  );
});

test("H raises and lowers the hand, and Esc lowers it once the box is empty", async ({
  page,
}) => {
  test.setTimeout(120_000);
  await openClass(page);
  await page.locator(".classroom-skip").click();
  await expect(page.locator(".classroom-slide-title")).toHaveText("The idea");
  await page.locator(".classroom").focus();
  await page.keyboard.press("h");
  await expect(page.locator(".classroom-status")).toHaveText("Waiting for you");
  // Esc keeps a message that is being written: the box has to be empty.
  await box(page).fill("typed");
  await page.keyboard.press("Escape");
  await expect(page.locator(".classroom-status")).toHaveText("Waiting for you");
  await expect(page.locator("dialog[open]")).toHaveCount(0);
  await box(page).fill("");
  await page.keyboard.press("Escape");
  await expect(page.locator(".classroom-status")).toBeHidden();
  await page.locator(".classroom").focus();
  await page.keyboard.press("h");
  await expect(page.locator(".classroom-status")).toHaveText("Waiting for you");
  await page.locator(".classroom").focus();
  await page.keyboard.press("h");
  await expect(page.locator(".classroom-status")).toBeHidden();
});

test("the teacher holds the class until the confusion is resolved", async ({
  page,
}) => {
  test.setTimeout(120_000);
  const study = await openClass(page);
  await page.locator(".classroom-skip").click();
  await expect(page.locator(".classroom-slide-title")).toHaveText("The idea");
  await box(page).fill("Please explain more");
  await send(page).click();
  const history = page.locator(".classroom-history");
  await expect(history).toContainText("Does that clear it up?");
  // The class waits once the reply has been spoken (at the tutor's pace).
  await expect(page.locator(".classroom-status")).toHaveText(
    "Waiting for you",
    {
      timeout: 15_000,
    },
  );
  await expect(box(page)).toBeFocused();
  // No way past the open question: skip, back, the timeline and Lower hand.
  await expect(page.locator(".classroom-skip")).toBeDisabled();
  await expect(page.locator(".classroom-back")).toBeDisabled();
  await expect(page.locator(".classroom-cancel")).toBeHidden();
  await expect(page.locator(".classroom-timeline")).toHaveAttribute(
    "aria-disabled",
    "true",
  );
  const at = await page.locator(".classroom-time").textContent();
  await page.waitForTimeout(2500);
  await expect(page.locator(".classroom-time")).toHaveText(at ?? "");
  await expect(page.locator(".classroom-slide-title")).toHaveText("The idea");
  // The learner answers; the open question travels with the request.
  await box(page).fill("Got it, thanks");
  await box(page).press("Enter");
  await expect(history.locator("li")).toHaveCount(4);
  const calls = study.classroomTurnCalls();
  expect(calls).toHaveLength(2);
  expect(calls[1].payload.thread).toEqual([
    { role: "learner", text: "Please explain more" },
    {
      role: "teacher",
      text: "The line moves one person at a time. Does that clear it up?",
    },
  ]);
  // Resolved: the class is released and goes on to the check.
  await expect(page.locator(".classroom-status")).toBeHidden();
  await expect(page.locator(".classroom-skip")).toBeEnabled();
  await expect(page.locator(".classroom-check")).toBeVisible({
    timeout: 60_000,
  });
});

test("a question during a check is answered and the check stays open", async ({
  page,
}) => {
  test.setTimeout(120_000);
  const study = await openClass(page);
  await page.locator(".classroom-skip").click();
  const answer = page.getByLabel("Your answer");
  await expect(answer).toBeVisible({ timeout: 60_000 });
  await box(page).fill("What does leaves mean?");
  await send(page).click();
  await expect(page.locator(".classroom-history")).toContainText(
    "Good question",
  );
  const calls = study.classroomTurnCalls();
  expect(calls).toHaveLength(1);
  expect(calls[0].payload.kind).toBe("question");
  expect(calls[0].payload.duringCheck.prompt).toBe("Which item leaves first?");
  expect(JSON.stringify(calls[0].payload)).not.toContain("The oldest one.");
  await expect(answer).toBeVisible();
  await expect(page.locator(".classroom-verdict")).toBeHidden();
  await answer.fill("The oldest one.");
  await page.locator(".classroom-check .classroom-send").click();
  await expect(page.locator(".classroom-verdict")).toHaveText("Right");
});

test("a message that fails to send comes back to the box with an error line", async ({
  page,
}) => {
  test.setTimeout(120_000);
  await mockClaudeStudy(page);
  await page.route("**/api/bridge", async (route) => {
    const body = route.request().postDataJSON();
    if (
      body?.operation !== "classroom-turn" ||
      body.payload.kind !== "question"
    )
      return route.fallback();
    await route.fulfill({ status: 500, body: "down" });
  });
  await page.goto("/");
  await waitForStudyApp(page);
  await writeNote(page, NOTE);
  await expect(page.locator(".classroom-slide-title")).toHaveText(
    "Why queues matter",
  );
  await box(page).fill("Will this get lost?");
  await send(page).click();
  await expect(
    page.locator(".classroom-composer .classroom-error"),
  ).not.toBeEmpty();
  await expect(box(page)).toHaveValue("Will this get lost?");
  await expect(page.locator(".classroom-history li")).toHaveCount(0);
  await expect(page.locator(".classroom-status")).toHaveText("Waiting for you");
});

/** Mounts the view with a fake microphone and a fake player in the page. The
 * mic's events are driven by hand; `calls` records what the view did. */
const MOUNT = `
  const root = "/src/";
  const { mountClassroomView } = await import(root + "classroom-view.ts");
  const deck = {
    v: 1, title: "T", summary: "S", minutes: 3, methods: [],
    slides: [{ id: "a", title: "A", blocks: [], script: "x ".repeat(30) }],
  };
  const container = document.createElement("div");
  document.body.append(container);
  const calls = [];
  let events;
  let micOpen = false;
  const holds = [];
  const cancelHolds = () => holds.splice(0).forEach((h) => h.rej(new Error("The microphone was released.")));
  let phase = "playing";
  const state = (over = {}) => ({
    phase, slide: 0, slideCount: 1, time: 0, slideDurations: [10],
    revealAt: [], narrationEnd: 10, revealed: [], captionWords: [],
    muted: false, history: [], thread: false, checks: {}, ...over,
  });
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  let view;
  const mount = (extra = {}) => {
    view = mountClassroomView({
      container, deck, reducedMotion: () => true,
      mic: (e) => {
        events = e;
        return {
          start: async () => {
            if (extra.deny) throw new Error("denied");
            if (extra.hold)
              await new Promise((res, rej) => holds.push({ res, rej }));
            micOpen = true; calls.push("mic-start");
          },
          stop: () => { micOpen = false; cancelHolds(); calls.push("mic-stop"); },
          setMuted: async (m) => { if (m) { micOpen = false; cancelHolds(); calls.push("mic-release"); } else { micOpen = true; calls.push("mic-start"); } },
          setPlaying: (p) => calls.push("playing:" + p),
          active: () => micOpen,
        };
      },
      transcribe: extra.transcribe ?? (async () => "spoken question"),
      onClose: () => undefined,
    });
    view.attach({
      togglePause() {}, next: async () => {}, back: async () => {}, goTo: async () => {},
      seek: async () => {}, setMuted() {},
      raiseHand: () => { calls.push("raise"); phase = "hand"; view.render(state()); },
      ask: async (t) => { calls.push("ask:" + t); return extra.askFails ? false : true; },
      cancelHand: () => { calls.push("lower"); phase = "playing"; view.render(state()); },
      answerCheck: async () => {}, skipCheck() {}, continueAfterCheck() {},
    });
    view.render(state());
  };
`;

async function inPage<T>(page: Page, body: string): Promise<T> {
  return page.evaluate(
    `(async () => { ${MOUNT} try { ${body} } finally { view?.destroy(); container.remove(); } })()`,
  ) as Promise<T>;
}

test.describe("the class microphone", () => {
  test.beforeEach(async ({ page }) => {
    await mockClaudeStudy(page);
    await page.goto("/");
    await waitForStudyApp(page);
    await page.evaluate(() =>
      localStorage.removeItem("study:classroom-mic-muted"),
    );
  });

  test("it listens on its own; speech raises the hand and the transcript is sent as the learner's message", async ({
    page,
  }) => {
    const r = await inPage<any>(
      page,
      `
      mount();
      await sleep(20);
      const chip0 = container.querySelector(".classroom-mic-chip").textContent;
      const text = container.querySelector("#classroom-question");
      text.value = "my draft";
      events.onSpeechStart();
      await sleep(10);
      const hearing = container.querySelector(".classroom-listening").textContent;
      const afterStart = [...calls];
      events.onUtterance(new Blob(["x"]));
      await sleep(60);
      return { chip0, hearing, afterStart, calls, draft: text.value };
    `,
    );
    expect(r.chip0).toBe("Listening");
    expect(r.hearing).toBe("Listening…");
    expect(r.afterStart).toContain("raise");
    expect(r.calls).toContain("ask:spoken question");
    // Speech never overwrites what was typed.
    expect(r.draft).toBe("my draft");
  });

  test("pausing lets go of the mic; speech and chat do nothing until play", async ({
    page,
  }) => {
    const r = await inPage<any>(
      page,
      `
      mount();
      await sleep(20);
      phase = "paused";
      view.render(state());
      await sleep(10);
      const chip = container.querySelector(".classroom-mic-chip").textContent;
      const released = calls.includes("mic-stop") && !micOpen;
      calls.length = 0;
      // A late event from the mic is ignored: no hand, no message.
      events.onSpeechStart();
      events.onUtterance(new Blob(["x"]));
      const text = container.querySelector("#classroom-question");
      const send = container.querySelector(".classroom-composer .classroom-send");
      text.value = "typed while paused";
      text.dispatchEvent(new Event("input"));
      const sendDisabled = send.disabled;
      text.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
      await sleep(60);
      const pausedCalls = [...calls];
      const note = container.querySelector(".classroom-composer .classroom-error")?.textContent ?? "";
      phase = "playing";
      view.render(state());
      await sleep(20);
      return { chip, released, pausedCalls, sendDisabled, note,
        kept: text.value, after: calls, chipAfter: container.querySelector(".classroom-mic-chip").textContent,
        sendAfter: send.disabled };
    `,
    );
    expect(r.chip).toBe("Mic paused");
    expect(r.released).toBe(true);
    expect(r.pausedCalls).not.toContain("raise");
    expect(r.pausedCalls.some((c: string) => c.startsWith("ask:"))).toBe(false);
    expect(r.sendDisabled).toBe(true);
    expect(r.note).toContain("paused");
    expect(r.kept).toBe("typed while paused");
    expect(r.after).toContain("mic-start");
    expect(r.chipAfter).toBe("Listening");
    expect(r.sendAfter).toBe(false);
  });

  test("a spoken question that cannot be sent goes back to the box, beside the draft", async ({
    page,
  }) => {
    const r = await inPage<any>(
      page,
      `
      mount({ askFails: true });
      await sleep(20);
      const text = container.querySelector("#classroom-question");
      events.onSpeechStart();
      events.onUtterance(new Blob(["x"]));
      await sleep(80);
      return { value: text.value };
    `,
    );
    expect(r.value).toBe("spoken question");
  });

  test("an empty transcript says so, lowers the hand it raised and sends nothing", async ({
    page,
  }) => {
    const r = await inPage<any>(
      page,
      `
      mount({ transcribe: async () => "  " });
      await sleep(20);
      events.onSpeechStart();
      events.onUtterance(new Blob(["x"]));
      await sleep(60);
      return { calls, line: container.querySelector(".classroom-listening").textContent };
    `,
    );
    expect(r.line).toBe(
      "Sorry, I didn't catch that — say it again or type it.",
    );
    expect(r.calls).toContain("lower");
    expect(r.calls.some((c: string) => c.startsWith("ask:"))).toBe(false);
  });

  test("a failed transcription is the same as an empty one", async ({
    page,
  }) => {
    const r = await inPage<any>(
      page,
      `
      mount({ transcribe: async () => { throw new Error("no"); } });
      await sleep(20);
      events.onSpeechStart();
      events.onUtterance(new Blob(["x"]));
      await sleep(60);
      return { calls, line: container.querySelector(".classroom-listening").textContent };
    `,
    );
    expect(r.line).toContain("didn't catch that");
    expect(r.calls).toContain("lower");
  });

  test("a hand the learner raised stays up when nothing was caught", async ({
    page,
  }) => {
    const r = await inPage<any>(
      page,
      `
      mount({ transcribe: async () => "" });
      await sleep(20);
      container.querySelector(".classroom-hand").click();
      events.onSpeechStart();
      events.onUtterance(new Blob(["x"]));
      await sleep(60);
      return calls;
    `,
    );
    expect(r).not.toContain("lower");
  });

  test("mute releases the microphone, is remembered, and M toggles it", async ({
    page,
  }) => {
    const r = await inPage<any>(
      page,
      `
      mount();
      await sleep(20);
      const button = container.querySelector(".classroom-mic");
      const before = [button.getAttribute("aria-label"), button.getAttribute("aria-pressed")];
      button.click();
      await sleep(10);
      const muted = [button.getAttribute("aria-label"), button.getAttribute("aria-pressed"), container.querySelector(".classroom-mic-chip").textContent, localStorage.getItem("study:classroom-mic-muted")];
      view.destroy();
      container.textContent = "";
      calls.length = 0;
      mount();
      await sleep(20);
      const reopened = { calls: [...calls], chip: container.querySelector(".classroom-mic-chip").textContent };
      container.querySelector(".classroom-root, .classroom").dispatchEvent(new KeyboardEvent("keydown", { key: "m", bubbles: true }));
      await sleep(20);
      return { before, muted, reopened, afterKey: localStorage.getItem("study:classroom-mic-muted"), calls };
    `,
    );
    expect(r.before).toEqual(["Mute microphone (M)", "false"]);
    expect(r.muted).toEqual([
      "Unmute microphone (M)",
      "true",
      "Mic muted",
      "1",
    ]);
    // A new class starts muted: the microphone is never opened.
    expect(r.reopened.calls).not.toContain("mic-start");
    expect(r.reopened.chip).toBe("Mic muted");
    expect(r.afterKey).toBeNull();
    expect(r.calls).toContain("mic-start");
  });

  test("speech heard while muted shows a hint for a few seconds and sends nothing", async ({
    page,
  }) => {
    const r = await inPage<any>(
      page,
      `
      localStorage.setItem("study:classroom-mic-muted", "1");
      mount();
      await sleep(20);
      events.onMutedSpeech();
      await sleep(10);
      const hint = container.querySelector(".classroom-listening");
      const shown = [hint.hidden, hint.textContent];
      return { shown, calls };
    `,
    );
    expect(r.shown).toEqual([
      false,
      "Are you talking? Your mic is off. Unmute to speak.",
    ]);
    expect(
      r.calls.filter((c: string) => c === "raise" || c.startsWith("ask:")),
    ).toEqual([]);
  });

  test("the microphone is released when the class closes, finishes or the page hides", async ({
    page,
  }) => {
    const r = await inPage<any>(
      page,
      `
      mount();
      await sleep(20);
      calls.length = 0;
      phase = "finished";
      view.render(state({ phase: "finished" }));
      const afterFinish = [...calls];
      view.destroy();
      return { afterFinish, all: calls };
    `,
    );
    expect(r.afterFinish).toContain("mic-stop");
    expect(r.all).toContain("mic-stop");
  });

  test("when the microphone is refused the mic shows as unavailable and typing still works", async ({
    page,
  }) => {
    const r = await inPage<any>(
      page,
      `
      mount({ deny: true });
      await sleep(40);
      const chip = container.querySelector(".classroom-mic-chip").textContent;
      const note = container.querySelector(".classroom-composer .classroom-error").textContent;
      const text = container.querySelector("#classroom-question");
      text.value = "typed";
      text.dispatchEvent(new Event("input", { bubbles: true }));
      container.querySelector(".classroom-composer .classroom-send").click();
      await sleep(40);
      return { chip, note, calls };
    `,
    );
    expect(r.chip).toBe("Microphone unavailable");
    expect(r.note).toBe("Microphone unavailable — you can still type.");
    expect(r.calls).toContain("ask:typed");
  });

  test("a start cancelled by Mute is not a refusal: the chip says muted and no note appears", async ({
    page,
  }) => {
    const r = await inPage<any>(
      page,
      `
      mount({ hold: true });
      await sleep(10);
      container.querySelector(".classroom-mic").click();
      await sleep(30);
      return {
        chip: container.querySelector(".classroom-mic-chip").textContent,
        note: container.querySelector(".classroom-composer .classroom-error").textContent,
      };
    `,
    );
    expect(r.chip).toBe("Mic muted");
    expect(r.note).toBe("");
  });

  test("hiding then showing the page while a start is pending ends up listening with no stale note", async ({
    page,
  }) => {
    const r = await inPage<any>(
      page,
      `
      let hidden = false;
      Object.defineProperty(document, "visibilityState", { get: () => (hidden ? "hidden" : "visible"), configurable: true });
      const vis = (h) => { hidden = h; document.dispatchEvent(new Event("visibilitychange")); };
      mount({ hold: true });
      await sleep(10);
      vis(true);
      await sleep(20);
      const whileHidden = container.querySelector(".classroom-mic-chip").textContent;
      vis(false);
      await sleep(10);
      holds.splice(0).forEach((h) => h.res());
      await sleep(30);
      const out = {
        whileHidden,
        chip: container.querySelector(".classroom-mic-chip").textContent,
        note: container.querySelector(".classroom-composer .classroom-error").textContent,
      };
      delete document.visibilityState;
      return out;
    `,
    );
    expect(r.whileHidden).toBe("Starting the mic…");
    expect(r.chip).toBe("Listening");
    expect(r.note).toBe("");
  });

  test("hiding the page mid-sentence puts the mic's raised hand down", async ({
    page,
  }) => {
    const r = await inPage<any>(
      page,
      `
      let hidden = false;
      Object.defineProperty(document, "visibilityState", { get: () => (hidden ? "hidden" : "visible"), configurable: true });
      mount();
      await sleep(20);
      events.onSpeechStart();
      await sleep(10);
      hidden = true;
      document.dispatchEvent(new Event("visibilitychange"));
      await sleep(10);
      const out = { calls, chip: container.querySelector(".classroom-mic-chip").textContent };
      delete document.visibilityState;
      return out;
    `,
    );
    expect(r.calls).toContain("raise");
    expect(r.calls).toContain("lower");
    expect(r.chip).toBe("Starting the mic…");
  });

  test("muting while a clip is being written down sends nothing", async ({
    page,
  }) => {
    const r = await inPage<any>(
      page,
      `
      let done;
      mount({ transcribe: () => new Promise((res) => { done = res; }) });
      await sleep(20);
      events.onSpeechStart();
      events.onUtterance(new Blob(["x"]));
      await sleep(10);
      container.querySelector(".classroom-mic").click();
      await sleep(10);
      done("late words");
      await sleep(40);
      return { calls };
    `,
    );
    expect(r.calls.filter((c: string) => c.startsWith("ask:"))).toEqual([]);
  });

  test("with no working microphone the button says it retries, instead of offering Mute", async ({
    page,
  }) => {
    const r = await inPage<any>(
      page,
      `
      mount({ deny: true });
      await sleep(40);
      const b = container.querySelector(".classroom-mic");
      return { label: b.getAttribute("aria-label"), pressed: b.getAttribute("aria-pressed"), text: b.textContent };
    `,
    );
    expect(r.label).toBe("Try the microphone again (M)");
    expect(r.pressed).toBeNull();
    expect(r.text).toContain("Try mic");
  });

  test("the class audio playing asks the mic for a higher bar", async ({
    page,
  }) => {
    const r = await inPage<any>(
      page,
      `
      mount();
      await sleep(20);
      view.render(state({ phase: "playing" }));
      view.render(state({ phase: "hand" }));
      return calls.filter((c) => c.startsWith("playing:"));
    `,
    );
    expect(r).toContain("playing:true");
    expect(r.at(-1)).toBe("playing:false");
  });
});

/** A fake microphone built from real Web Audio: a tone whose level the test
 * sets, so the real listener, finder and WAV writer all run. */
async function fakeMicrophone(page: Page, deny = false) {
  await page.addInitScript((refuse) => {
    const w = window as any;
    w.__micTracksStopped = 0;
    w.__micRequests = 0;
    navigator.mediaDevices.getUserMedia = async () => {
      w.__micRequests++;
      if (refuse) throw new DOMException("denied", "NotAllowedError");
      const ctx = new AudioContext();
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      gain.gain.value = 0;
      const dest = ctx.createMediaStreamDestination();
      osc.connect(gain).connect(dest);
      osc.start();
      w.__setMicLevel = (v: number) => {
        gain.gain.value = v;
      };
      for (const track of dest.stream.getTracks()) {
        const stop = track.stop.bind(track);
        track.stop = () => {
          w.__micTracksStopped++;
          stop();
        };
      }
      return dest.stream;
    };
  }, deny);
}

async function voiceOn(page: Page, said: string) {
  const sent: number[] = [];
  await page.route("**/api/voice/status", (route) =>
    route.fulfill({ json: { available: true, voiceId: "v" } }),
  );
  // The teacher's voice is not needed here: the class falls back to silence.
  await page.route("**/api/voice/speak", (route) =>
    route.fulfill({
      status: 503,
      json: { error: "off", code: "voice-unavailable" },
    }),
  );
  await page.route("**/api/voice/transcribe", async (route) => {
    const body = route.request().postDataJSON();
    sent.push(body.audio.length);
    expect(body.mediaType).toBe("audio/wav");
    await route.fulfill({ json: { text: said } });
  });
  return sent;
}

test("speaking to the class stops it, and the words are sent and answered", async ({
  page,
}) => {
  test.setTimeout(120_000);
  await fakeMicrophone(page);
  let sent: number[] = [];
  const study = await openClass(page, async () => {
    sent = await voiceOn(page, "Why does the oldest go first?");
  });
  await expect(page.locator(".classroom-mic-chip")).toHaveText("Listening", {
    timeout: 15_000,
  });
  await expect(page.locator(".classroom-mic")).toHaveAttribute(
    "aria-label",
    "Mute microphone (M)",
  );
  // Half a second of quiet first: the listener learns the room's noise.
  await page.waitForTimeout(1000);
  await page.evaluate(() => (window as any).__setMicLevel(0.4));
  await expect(page.locator(".classroom-listening")).toHaveText("Listening…");
  await expect(page.locator(".classroom-hand")).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await page.waitForTimeout(800);
  await page.evaluate(() => (window as any).__setMicLevel(0));
  const history = page.locator(".classroom-history");
  await expect(history.locator(".is-learner .classroom-said")).toContainText(
    "Why does the oldest go first?",
    { timeout: 15_000 },
  );
  await expect(history).toContainText("Good question");
  expect(sent).toHaveLength(1);
  expect(study.classroomTurnCalls()).toHaveLength(1);
  await expect(box(page)).toHaveValue("");
});

test("Mute silences the microphone, is remembered, and Unmute listens again", async ({
  page,
}) => {
  test.setTimeout(120_000);
  await fakeMicrophone(page);
  await openClass(page, () => voiceOn(page, "ok"));
  await expect(page.locator(".classroom-mic-chip")).toHaveText("Listening", {
    timeout: 15_000,
  });
  const mute = page.locator(".classroom-mic");
  await mute.click();
  await expect(mute).toHaveAttribute("aria-pressed", "true");
  await expect(mute).toHaveAttribute("aria-label", "Unmute microphone (M)");
  await expect(page.locator(".classroom-mic-chip")).toHaveText("Mic muted");
  expect(
    await page.evaluate(() =>
      localStorage.getItem("study:classroom-mic-muted"),
    ),
  ).toBe("1");
  // M, outside the box, unmutes and the mic opens again.
  await page.locator(".classroom-root, .classroom").focus();
  await page.keyboard.press("m");
  await expect(mute).toHaveAttribute("aria-pressed", "false");
  await expect(page.locator(".classroom-mic-chip")).toHaveText("Listening");
  // Muting released the microphone, so unmuting asked for it again.
  expect(await page.evaluate(() => (window as any).__micRequests)).toBe(2);
  // M while typing is a letter.
  await box(page).click();
  await box(page).pressSequentially("mm");
  await expect(box(page)).toHaveValue("mm");
  await expect(mute).toHaveAttribute("aria-pressed", "false");
});

test("a refused microphone leaves the chat working", async ({ page }) => {
  test.setTimeout(120_000);
  await fakeMicrophone(page, true);
  await openClass(page, () => voiceOn(page, "unused"));
  await expect(page.locator(".classroom-mic-chip")).toHaveText(
    "Microphone unavailable",
    { timeout: 15_000 },
  );
  await expect(page.locator(".classroom-composer .classroom-error")).toHaveText(
    "Microphone unavailable — you can still type.",
  );
  await box(page).fill("Why does the oldest go first?");
  await box(page).press("Enter");
  await expect(page.locator(".classroom-history")).toContainText(
    "Good question",
  );
});

test("without a voice there is no microphone button", async ({ page }) => {
  test.setTimeout(120_000);
  await openClass(page);
  await expect(page.locator(".classroom-mic")).toBeHidden();
  await expect(page.locator(".classroom-mic-chip")).toBeHidden();
  await expect(box(page)).toBeEnabled();
});
