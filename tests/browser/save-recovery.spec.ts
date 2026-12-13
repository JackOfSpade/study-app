import { expect, test, type Page } from "@playwright/test";
import { readFile } from "node:fs/promises";
import { openAgentMenu } from "./helpers/agent-menu";
import {
  flushStudySave,
  mockClaudeStudy,
  openStudyQuestion,
  waitForStudyApp,
} from "./study-harness";

async function rawDurableSave(page: Page) {
  return page.evaluate(async () => {
    const root = "/src/";
    const { readDurable } = await import(
      /* @vite-ignore */ root + "storage.ts"
    );
    return readDurable("study-save-v1");
  });
}

test("a failed full-record import reports a clear unsaved warning", async ({
  page,
}) => {
  await mockClaudeStudy(page);
  await page.goto("/");
  await waitForStudyApp(page);
  await page.evaluate(() => (window as any).__studyApp.openAgentMenu());
  await page.locator("#settings-toggle").click();
  const { candidate, originalSeq } = await page.evaluate(async () => {
    const root = "/src/",
      { decode, encode, flushSaves } = await import(root + "persistence.ts");
    await flushSaves();
    const current = (window as any).__studyApp.record,
      copy = decode(encode(current));
    copy.seq = current.seq + 321;
    return { candidate: encode(copy), originalSeq: current.seq };
  });
  await page.evaluate(() => {
    const originalSetItem = Storage.prototype.setItem,
      originalTransaction = IDBDatabase.prototype.transaction;
    Storage.prototype.setItem = function (key, value) {
      if (key === "study-save-v1" || key === "study-save-journal")
        throw new DOMException(
          "Synthetic local save denial",
          "QuotaExceededError",
        );
      return originalSetItem.call(this, key, value);
    };
    IDBDatabase.prototype.transaction = function (
      this: IDBDatabase,
      ...args: Parameters<IDBDatabase["transaction"]>
    ) {
      if (args[1] === "readwrite")
        throw new DOMException(
          "Synthetic durable save denial",
          "SecurityError",
        );
      return originalTransaction.apply(this, args);
    } as typeof IDBDatabase.prototype.transaction;
  });
  await page.locator("#import").setInputFiles({
    name: "synthetic-unsaved-import.json",
    mimeType: "application/json",
    buffer: Buffer.from(candidate),
  });
  await expect(page.locator("#import-status")).toContainText(
    "Import opened in this tab but could not be saved",
  );
  // Cleared, so choosing the same file again once storage works imports it.
  await expect(page.locator("#import")).toHaveValue("");
  // Neither localStorage copy took the import. The older full copy, which
  // IndexedDB already holds, was cleared to make room for a journal.
  expect(
    await page.evaluate(() => ({
      seq: (window as any).__studyApp.record.seq,
      local: localStorage.getItem("study-save-v1"),
      journal: localStorage.getItem("study-save-journal"),
    })),
  ).toEqual({ seq: originalSeq + 321, local: null, journal: null });
  await page.reload();
  await waitForStudyApp(page);
  expect(await page.evaluate(() => (window as any).__studyApp.record.seq)).toBe(
    originalSeq,
  );
});

test("hiding the study tab synchronously checkpoints incomplete local work", async ({
  page,
}) => {
  await mockClaudeStudy(page);
  const id = await openStudyQuestion(page);
  await flushStudySave(page);
  const checkpoint = await page.evaluate(async (id) => {
    const root = "/src/";
    const { decode } = await import(/* @vite-ignore */ root + "persistence.ts");
    const g = (window as any).__studyApp.record;
    g.encounters[id].chatDraft = "Synthetic unfinished local reasoning";
    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      get: () => "hidden",
    });
    document.dispatchEvent(new Event("visibilitychange"));
    const raw = JSON.parse(localStorage.getItem("study-save-v1")!);
    return decode(raw.data).encounters[id].chatDraft;
  }, id);
  expect(checkpoint).toBe("Synthetic unfinished local reasoning");
  await page.reload();
  await waitForStudyApp(page);
  await expect(page.locator("#study-workspace")).toBeVisible();
  expect(
    await page.evaluate(
      (id) => (window as any).__studyApp.record.encounters[id].chatDraft,
      id,
    ),
  ).toBe("Synthetic unfinished local reasoning");
});

test("an unreadable checkpoint stays protected through lifecycle saves until a valid backup is restored", async ({
  page,
}) => {
  await mockClaudeStudy(page);
  await page.addInitScript(() => {
    if (!sessionStorage.getItem("synthetic-corrupt-save-seeded")) {
      localStorage.setItem("study-save-v1", "synthetic damaged checkpoint");
      sessionStorage.setItem("synthetic-corrupt-save-seeded", "1");
    }
  });
  await page.goto("/");
  await waitForStudyApp(page);
  await expect(page.locator("#save-recovery-status")).toContainText(
    "Existing checkpoints have been protected",
  );
  await expect(page.locator("#study-workspace")).toBeHidden();
  expect(await rawDurableSave(page)).toBeNull();
  await page.evaluate(() => {
    window.dispatchEvent(new Event("blur"));
    window.dispatchEvent(new Event("pagehide"));
    document.dispatchEvent(new Event("visibilitychange"));
  });
  expect(await page.evaluate(() => localStorage.getItem("study-save-v1"))).toBe(
    "synthetic damaged checkpoint",
  );
  expect(await rawDurableSave(page)).toBeNull();

  const downloading = page.waitForEvent("download");
  await page.locator("#save-recovery-export").click();
  const downloaded = await downloading;
  expect(downloaded.suggestedFilename()).toBe(
    "learning-workspace-recovery.json",
  );
  const recoveredBytes = JSON.parse(
    await readFile((await downloaded.path())!, "utf8"),
  );
  expect(recoveredBytes.local).toBe("synthetic damaged checkpoint");
  await page.locator("#save-recovery-import").setInputFiles({
    name: "invalid.json",
    mimeType: "application/json",
    buffer: Buffer.from("{}"),
  });
  await expect(page.locator("#save-recovery-status")).toContainText(
    "Import rejected",
  );
  await page.evaluate(() => window.dispatchEvent(new Event("blur")));
  expect(await page.evaluate(() => localStorage.getItem("study-save-v1"))).toBe(
    "synthetic damaged checkpoint",
  );
  expect(await rawDurableSave(page)).toBeNull();

  const backup = await page.evaluate(async () => {
    const root = "/src/";
    const { encode } = await import(/* @vite-ignore */ root + "persistence.ts");
    const helpers = "/tests/helpers/record.ts";
    const { createRecord } = await import(/* @vite-ignore */ helpers);
    const g = createRecord((window as any).__studyApp.roadmap);
    g.encounters["question-0"].chatDraft =
      "Synthetic unfinished answer restored from backup";
    return encode(g);
  });
  await page.locator("#save-recovery-import").setInputFiles({
    name: "backup.json",
    mimeType: "application/json",
    buffer: Buffer.from(backup),
  });
  await expect(page.locator("#save-recovery")).toBeHidden();
  await expect(page.locator("#study-workspace")).toBeVisible();
  await page.reload();
  await waitForStudyApp(page);
  await expect(page.locator("#study-workspace")).toBeVisible();
  expect(
    await page.evaluate(
      () =>
        (window as any).__studyApp.record.encounters["question-0"].chatDraft,
    ),
  ).toBe("Synthetic unfinished answer restored from backup");
});

test("a damaged copy beside a valid one is offered for download before a save replaces it", async ({
  page,
}) => {
  await mockClaudeStudy(page);
  await page.goto("/");
  await waitForStudyApp(page);
  const noticeHidden = () =>
    page.evaluate(
      () => document.querySelector<HTMLElement>("#study-load-notice")!.hidden,
    );
  expect(await noticeHidden()).toBe(true);
  // A full save writes both copies; the durable one stays valid below.
  await page.evaluate(() => window.dispatchEvent(new Event("blur")));
  await flushStudySave(page);
  expect(await rawDurableSave(page)).not.toBeNull();
  await page.addInitScript(() => {
    if (!sessionStorage.getItem("synthetic-damaged-copy-seeded")) {
      localStorage.setItem("study-save-v1", "synthetic damaged local copy");
      sessionStorage.setItem("synthetic-damaged-copy-seeded", "1");
    }
  });
  await page.reload();
  await waitForStudyApp(page);
  expect(await noticeHidden()).toBe(false);
  // Saving goes on as usual and replaces the damaged bytes in storage...
  await page.evaluate(() => window.dispatchEvent(new Event("blur")));
  await flushStudySave(page);
  expect(
    await page.evaluate(() => localStorage.getItem("study-save-v1")),
  ).not.toBe("synthetic damaged local copy");
  // ...but the page still holds them for the learner to keep.
  const downloading = page.waitForEvent("download");
  await page.locator("#study-load-notice-save").dispatchEvent("click");
  const kept = JSON.parse(
    await readFile((await (await downloading).path())!, "utf8"),
  );
  expect(kept.store).toBe("local");
  expect(kept.raw).toBe("synthetic damaged local copy");
  await page.locator("#study-load-notice-dismiss").dispatchEvent("click");
  expect(await noticeHidden()).toBe(true);
});

test("durable saves retain a large draft beyond localStorage capacity", async ({
  page,
}) => {
  await mockClaudeStudy(page);
  await page.goto("/");
  await waitForStudyApp(page);
  const size = 8_000_000;
  await page.evaluate(async (size) => {
    const { question } = await import(
      /* @vite-ignore */ "/tests/helpers/" + "record.ts"
    );
    const g = (window as any).__studyApp.record,
      e = (g.encounters["question-0"] = question(g, "question-0"));
    // A controlled large-history fixture exercises the actual IndexedDB save path.
    e.workspace = "x".repeat(size);
  }, size);
  await openAgentMenu(page);
  await page
    .getByRole("button", { name: "Save progress", exact: true })
    .click();
  await expect(page.locator("#menu-save-status")).toContainText(
    "Progress saved locally",
    { timeout: 15000 },
  );
  await page.reload();
  await waitForStudyApp(page);
  expect(
    await page.evaluate(
      () =>
        (window as any).__studyApp.record.encounters["question-0"].workspace
          .length,
    ),
  ).toBe(size);
});

test("past the localStorage quota, an edit made as the page closes is recovered", async ({
  page,
}) => {
  await mockClaudeStudy(page);
  const id = await openStudyQuestion(page);
  await page.evaluate(async (id) => {
    const g = (window as any).__studyApp.record;
    g.encounters[id].workspace = Array.from(
      { length: 400_000 },
      (_, i) => `line ${i} of synthetic history`,
    ).join("\n");
    const root = "/src/";
    const { save } = await import(/* @vite-ignore */ root + "persistence.ts");
    await save(g);
  }, id);
  const closed = await page.evaluate(async (id) => {
    // The IndexedDB write of the closing save never happens.
    const original = IDBDatabase.prototype.transaction;
    IDBDatabase.prototype.transaction = function (
      this: IDBDatabase,
      ...args: Parameters<IDBDatabase["transaction"]>
    ) {
      if (args[1] === "readwrite")
        throw new DOMException("Synthetic close", "AbortError");
      return original.apply(this, args);
    } as typeof IDBDatabase.prototype.transaction;
    (window as any).__studyApp.record.encounters[id].chatDraft =
      "Synthetic reasoning typed as the page closed";
    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      get: () => "hidden",
    });
    const from = performance.now();
    document.dispatchEvent(new Event("visibilitychange"));
    return {
      ms: Math.round(performance.now() - from),
      full: localStorage.getItem("study-save-v1"),
      journal: localStorage.getItem("study-save-journal")?.length,
    };
  }, id);
  test.info().annotations.push({
    type: "closing save",
    description: `${closed.ms} ms, journal of ${closed.journal} characters`,
  });
  expect(closed.full).toBeNull();
  expect(closed.journal).toBeLessThan(100_000);
  await page.reload();
  await waitForStudyApp(page);
  expect(
    await page.evaluate(
      (id) => (window as any).__studyApp.record.encounters[id].chatDraft,
      id,
    ),
  ).toBe("Synthetic reasoning typed as the page closed");
});

test("a save under the earlier storage names loads and then moves to the new names", async ({
  page,
}) => {
  const legacyDatabase = () =>
    page.evaluate(async () =>
      (await indexedDB.databases()).some(
        (d) => d.name === "dead-air-durable-state",
      ),
    );
  await mockClaudeStudy(page);
  await page.goto("/");
  await waitForStudyApp(page);
  await flushStudySave(page);
  // Reading the earlier names must never create the earlier database.
  expect(await legacyDatabase()).toBe(false);
  const seeded = await page.evaluate(async () => {
    const root = "/src/";
    const { encode } = await import(/* @vite-ignore */ root + "persistence.ts");
    const helpers = "/tests/helpers/record.ts";
    const { createRecord } = await import(/* @vite-ignore */ helpers);
    const g = createRecord((window as any).__studyApp.roadmap);
    g.encounters["question-0"].chatDraft =
      "Synthetic draft saved by the earlier build";
    // Newer than anything this tab wrote, as from a tab on the earlier build.
    const serial = Date.now() * 1000 + 1e9,
      raw = JSON.stringify({ format: 2, serial, data: encode(g) });
    await new Promise<void>((resolve, reject) => {
      const open = indexedDB.open("dead-air-durable-state", 1);
      open.onupgradeneeded = () => open.result.createObjectStore("saves");
      open.onerror = () => reject(open.error);
      open.onsuccess = () => {
        const db = open.result,
          tx = db.transaction("saves", "readwrite");
        tx.objectStore("saves").put(raw, "dead-air-save-v1");
        tx.oncomplete = () => {
          db.close();
          resolve();
        };
        tx.onerror = () => reject(tx.error);
      };
    });
    localStorage.setItem("dead-air-save-v1", raw);
    return serial;
  });
  await page.reload();
  await waitForStudyApp(page);
  expect(
    await page.evaluate(
      () =>
        (window as any).__studyApp.record.encounters["question-0"].chatDraft,
    ),
  ).toBe("Synthetic draft saved by the earlier build");
  await page.evaluate(() => window.dispatchEvent(new Event("blur")));
  await flushStudySave(page);
  await expect.poll(legacyDatabase).toBe(false);
  expect(
    await page.evaluate(() => localStorage.getItem("dead-air-save-v1")),
  ).toBeNull();
  expect(JSON.parse((await rawDurableSave(page))!).serial).toBeGreaterThan(
    seeded,
  );
  await page.reload();
  await waitForStudyApp(page);
  expect(
    await page.evaluate(
      () =>
        (window as any).__studyApp.record.encounters["question-0"].chatDraft,
    ),
  ).toBe("Synthetic draft saved by the earlier build");
});

test("an import that reopens the same question does not announce its saved replies as new", async ({
  page,
}) => {
  await mockClaudeStudy(page);
  const id = await openStudyQuestion(page);
  await flushStudySave(page);
  // The same record with tutor replies on the open question, as a backup that
  // reuses its question id (older saves did).
  const backup = await page.evaluate(async (id) => {
    const root = "/src/";
    const { decode, encode } = await import(
      /* @vite-ignore */ root + "persistence.ts"
    );
    const copy = decode(encode((window as any).__studyApp.record));
    const e = copy.encounters[id];
    let seq = Math.max(0, ...e.tutor.map((m: { seq: number }) => m.seq));
    for (let i = 0; i < 3; i++)
      e.tutor.push({
        id: `synthetic-reply-${i}`,
        author: "Terminal AI",
        kind: "tutor",
        text: `Synthetic saved tutor reply ${i}.`,
        seq: ++seq,
        worldTime: e.tutor.at(-1)?.worldTime ?? 0,
      });
    copy.seq += 1;
    return encode(copy);
  }, id);
  await openAgentMenu(page);
  await page.locator("#settings-toggle").click();
  await page.locator("#import").setInputFiles({
    name: "synthetic-same-question.json",
    mimeType: "application/json",
    buffer: Buffer.from(backup),
  });
  await expect(page.locator("#messages")).toContainText(
    "Synthetic saved tutor reply 2",
  );
  // The terminal closed for the import, so reopening it is an opening: the
  // conversation is read from a saved record, not a reply that just arrived.
  await page.evaluate(
    () => new Promise((done) => requestAnimationFrame(() => done(undefined))),
  );
  await expect(page.locator("#tutor-announce")).not.toHaveText(
    "Tutor replied.",
  );
});

test("a reopened long conversation opens at its latest message", async ({
  page,
}) => {
  await mockClaudeStudy(page);
  const id = await openStudyQuestion(page);
  await flushStudySave(page);
  const backup = await page.evaluate(async (id) => {
    const root = "/src/";
    const { decode, encode } = await import(
      /* @vite-ignore */ root + "persistence.ts"
    );
    const copy = decode(encode((window as any).__studyApp.record));
    const e = copy.encounters[id];
    let seq = Math.max(0, ...e.tutor.map((m: { seq: number }) => m.seq));
    for (let i = 0; i < 30; i++)
      e.tutor.push({
        id: `long-reply-${i}`,
        author: "Terminal AI",
        kind: "tutor",
        text: `Long saved tutor reply ${i}. ${"Detail. ".repeat(40)}`,
        seq: ++seq,
        worldTime: e.tutor.at(-1)?.worldTime ?? 0,
      });
    copy.seq += 1;
    return encode(copy);
  }, id);
  await openAgentMenu(page);
  await page.locator("#settings-toggle").click();
  await page.locator("#import").setInputFiles({
    name: "synthetic-long-conversation.json",
    mimeType: "application/json",
    buffer: Buffer.from(backup),
  });
  await expect(page.locator("#messages")).toContainText(
    "Long saved tutor reply 29",
  );
  await expect
    .poll(() =>
      page
        .locator("#messages")
        .evaluate((box) => box.scrollHeight - box.scrollTop - box.clientHeight),
    )
    .toBeLessThan(40);
});
