import { expect, test, type Page } from "@playwright/test";
import {
  flushStudySave,
  mockClaudeStudy,
  waitForStudyApp,
} from "./study-harness";

const savedSeq = (page: Page) =>
  page.evaluate(async () => {
    const root = "/src/";
    const { decode } = await import(/* @vite-ignore */ root + "persistence.ts");
    const { readDurable } = await import(
      /* @vite-ignore */ root + "storage.ts"
    );
    return decode(JSON.parse(await readDurable("study-save-v1")).data).seq;
  });
/** What a tab's own lifecycle saves do when the learner leaves it. */
const leave = (page: Page) =>
  page.evaluate(() => {
    window.dispatchEvent(new Event("blur"));
  });

test("switching between two tabs locks neither; the older tab is told at once, and a backup imported there is saved", async ({
  context,
}) => {
  const a = await context.newPage(),
    b = await context.newPage();
  for (const page of [a, b]) {
    await mockClaudeStudy(page);
    await page.goto("/");
    await waitForStudyApp(page);
    await flushStudySave(page);
  }
  // Tab A is left and returned to with nothing changed: tab B, holding the
  // only new work, still saves.
  await leave(a);
  await flushStudySave(a);
  const seq = await b.evaluate(() => {
    const g = (window as any).__studyApp.record;
    g.seq += 7;
    window.dispatchEvent(new Event("blur"));
    return g.seq as number;
  });
  await flushStudySave(b);
  expect(await savedSeq(b)).toBe(seq);
  await expect(b.locator("#study-save-status")).not.toContainText(
    "another tab",
  );
  // Tab A now holds the older record and says so before any more work.
  await expect(a.locator("#study-save-status")).toContainText(
    "saved more recently in another tab",
  );
  await expect(a.locator("#study-save-status")).not.toContainText(
    "Retry saving",
  );
  await leave(a);
  await flushStudySave(a).catch(() => {});
  expect(await savedSeq(a)).toBe(seq);
  // A backup imported in the older tab is a deliberate replacement.
  const backup = await a.evaluate(async () => {
    const root = "/src/";
    const { decode, encode } = await import(
      /* @vite-ignore */ root + "persistence.ts"
    );
    const copy = decode(encode((window as any).__studyApp.record));
    copy.seq += 321;
    return { text: encode(copy) as string, seq: copy.seq as number };
  });
  await a.locator("#import").setInputFiles({
    name: "synthetic-backup.json",
    mimeType: "application/json",
    buffer: Buffer.from(backup.text),
  });
  await expect
    .poll(() => a.evaluate(() => (window as any).__studyApp.record.seq))
    .toBe(backup.seq);
  await flushStudySave(a);
  await expect(a.locator("#import-status")).not.toContainText(
    "could not be saved",
  );
  expect(await savedSeq(a)).toBe(backup.seq);
});
