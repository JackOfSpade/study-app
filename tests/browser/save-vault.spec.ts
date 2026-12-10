import { expect, test, type Page } from "@playwright/test";
import {
  mockClaudeStudy,
  openStudyQuestion,
  waitForStudyApp,
} from "./study-harness";

/** The bridge's vault (scripts/save-vault.mjs), in memory, shared between
 * browser contexts the way the disk is shared between browsers. */
function memoryVault() {
  const stored = new Map<string, { serial: number; data: string }>();
  const puts: string[] = [];
  async function serve(page: Page) {
    await page.route("**/api/vault/*", async (route) => {
      const request = route.request(),
        name = new URL(request.url()).pathname.split("/").pop()!;
      const json = (body: unknown, status = 200) =>
        route.fulfill({
          status,
          contentType: "application/json",
          body: JSON.stringify(body),
        });
      if (request.method() === "GET") {
        const entry = stored.get(name);
        return entry ? json(entry) : json({ error: "No save on disk" }, 404);
      }
      const body = request.postDataJSON();
      const current = stored.get(name);
      puts.push(name);
      if (!body.force && current && current.serial > (body.base ?? -1))
        return json({ serial: current.serial }, 409);
      stored.set(name, { serial: body.serial, data: body.data });
      return json({ serial: body.serial });
    });
  }
  return { stored, puts, serve };
}

const lessonCount = (page: Page) =>
  page.evaluate(
    () =>
      new Promise<number>((resolve, reject) => {
        const open = indexedDB.open("study-lessons");
        open.onsuccess = () => {
          const db = open.result;
          const count = db
            .transaction("lessons", "readonly")
            .objectStore("lessons")
            .count();
          count.onsuccess = () => {
            db.close();
            resolve(count.result);
          };
          count.onerror = () => reject(count.error);
        };
        open.onerror = () => reject(open.error);
      }),
  );

test("a cleared browser gets its record and databases back from disk", async ({
  browser,
}) => {
  const vault = memoryVault();

  // The browser the learner studied in: a question asked, a change to the
  // record and a lesson in its own database all reach the disk.
  const first = await browser.newContext();
  const page = await first.newPage();
  await mockClaudeStudy(page);
  await vault.serve(page);
  const question = await openStudyQuestion(page);
  const id = await page.evaluate(async () => {
    const app = (window as any).__studyApp;
    app.record.settings.displayScale = 1.25;
    const root = "/src/";
    const { save, flushSaves, vaultSettled } = await import(
      /* @vite-ignore */ root + "persistence.ts"
    );
    await save(app.record);
    await flushSaves();
    await vaultSettled();
    await new Promise<void>((resolve, reject) => {
      const open = indexedDB.open("study-lessons");
      open.onsuccess = () => {
        const tx = open.result.transaction("lessons", "readwrite");
        tx.objectStore("lessons").put(
          {
            synthetic: true,
            picture: new Blob(["png"], { type: "image/png" }),
          },
          "synthetic-lesson",
        );
        tx.oncomplete = () => {
          open.result.close();
          resolve();
        };
        tx.onerror = () => reject(tx.error);
      };
    });
    const { backUpDatabases } = await import(
      /* @vite-ignore */ root + "database-vault.ts"
    );
    const { httpVault } = await import(
      /* @vite-ignore */ root + "save-vault.ts"
    );
    const backup = backUpDatabases(httpVault());
    await backup.run();
    backup.stop();
    return app.record.id as string;
  });
  expect(vault.stored.get("record")).toBeTruthy();
  expect(vault.stored.get("db-study-lessons")).toBeTruthy();
  await first.close();

  // A brand-new browser profile: nothing stored at all.
  const second = await browser.newContext();
  const fresh = await second.newPage();
  await mockClaudeStudy(fresh);
  await vault.serve(fresh);
  await fresh.goto("/");
  await waitForStudyApp(fresh);
  const restored = await fresh.evaluate((encounter) => {
    const g = (window as any).__studyApp.record;
    return {
      id: g.id,
      scale: g.settings.displayScale,
      question: !!g.encounters[encounter],
    };
  }, question);
  expect(restored).toEqual({ id, scale: 1.25, question: true });
  expect(await lessonCount(fresh)).toBe(1);
  const picture = await fresh.evaluate(
    () =>
      new Promise<string>((resolve) => {
        const open = indexedDB.open("study-lessons");
        open.onsuccess = () => {
          const get = open.result
            .transaction("lessons", "readonly")
            .objectStore("lessons")
            .get("synthetic-lesson");
          get.onsuccess = async () => {
            open.result.close();
            const blob = get.result.picture as Blob;
            resolve(`${blob.type}:${await blob.text()}`);
          };
        };
      }),
  );
  expect(picture).toBe("image/png:png");
  await second.close();
});
