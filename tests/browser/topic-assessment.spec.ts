import { expect, test } from "@playwright/test";
import { mockClaudeStudy } from "./study-harness";

test("the study home opens with Continue curriculum focused and makes no bridge call", async ({
  page,
}) => {
  const relay = await mockClaudeStudy(page);
  await page.goto("/");
  await expect(page.locator("#study-workspace")).toBeVisible();
  await expect(page.locator("#study-next")).toBeFocused();
  expect(relay.calls).toHaveLength(0);
});
