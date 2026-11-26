import { test, expect, type Page } from "@playwright/test";

test.describe.configure({ mode: "serial" });

function attachErrorCollectors(page: Page) {
  const consoleErrors: string[] = [];
  const pageErrors: string[] = [];
  const isBenignFavicon = (url: string) => /\/favicon\.ico(?:$|\?)/i.test(url);
  page.on("console", (m) => {
    if (m.type() === "error") {
      const locUrl = m.location()?.url || "";
      if (isBenignFavicon(locUrl) && /404/.test(m.text())) return;
      consoleErrors.push(locUrl ? `${m.text()} (${locUrl})` : m.text());
    }
  });
  page.on("pageerror", (e) => pageErrors.push(e.message));
  return { consoleErrors, pageErrors };
}

test("admin database editor queries groups & pages, toggles permissions, and persists to D1", async ({ browser }) => {
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    extraHTTPHeaders: {
      "Cf-Access-Authenticated-User-Email": "timcash@gmail.com",
    },
  });
  const page = await context.newPage();
  const { consoleErrors, pageErrors } = attachErrorCollectors(page);

  await page.goto("/admin/", { waitUntil: "networkidle" });
  await expect(page.locator(".admin-title")).toContainText("Access & Permissions DB");

  // 1. Seeded groups exist and Permissions DB table renders all 10 gated pages
  await expect(page.locator('.db-table thead th button[data-filter-page-col="render"]')).toBeVisible();
  await expect(page.locator('.db-table thead th button[data-filter-page-col="video"]')).toBeVisible();
  await expect(page.locator('.db-table thead th button[data-filter-page-col="supply-chain"]')).toBeVisible();

  // 2. Create a custom group "QA Supply" with only supply-chain enabled
  await page.fill("#group-name", "QA Supply");
  await page.fill("#group-id", "qa-supply");
  await page.fill("#group-desc", "Playwright test group");
  await page.locator('#group-form input[name="group_page"][value="supply-chain"]').check();
  await page.click("#group-submit-btn");
  await expect(page.locator('tr[data-group-row="qa-supply"]')).toBeVisible();
  await expect(page.locator('tr[data-group-row="qa-supply"] button[data-page="supply-chain"]')).toHaveText("ON");
  await expect(page.locator('tr[data-group-row="qa-supply"] button[data-page="video"]')).toHaveText("OFF");

  // 3. Invite a fresh test user directly into qa-supply (send_email unchecked)
  const testEmail = `qa-perm-${Date.now()}@example.com`;
  await page.fill("#invite-emails", testEmail);
  await page.locator('#invite-groups-grid input[value="qa-supply"]').check();
  await page.locator("#invite-send-email").uncheck();
  await page.click("#invite-submit-btn");
  await expect(page.locator("#invite-feedback")).toContainText("Added 1 user");

  // 4. Switch to Permissions DB, query by group = qa-supply, verify supply-chain ON and video OFF
  await page.click('[data-admin-tab="permissions"]');
  await page.selectOption("#filter-group", "qa-supply");
  const userRow = page.locator(`tr[data-perm-row="${testEmail}"]`);
  await expect(userRow).toBeVisible();
  await expect(userRow.locator('button[data-page="supply-chain"]')).toHaveText("ON");
  await expect(userRow.locator('button[data-page="video"]')).toHaveText("OFF");
  await expect(userRow.locator('button[data-page="render"]')).toHaveText("OFF");

  // 5. 1-click toggle video ON for test user -> becomes ON* override and persists across reload
  await userRow.locator('button[data-page="video"]').click();
  await expect(userRow.locator('button[data-page="video"]')).toHaveText("ON*");

  // 6. Query by page = video + access = allowed -> test user appears; query page = render + access = denied -> test user appears
  await page.selectOption("#filter-page", "video");
  await page.selectOption("#filter-access", "allowed");
  await expect(userRow).toBeVisible();

  await page.selectOption("#filter-page", "render");
  await page.selectOption("#filter-access", "denied");
  await expect(userRow).toBeVisible();

  // 7. Toggle render ON at the group level -> test user inherits render = ON automatically
  await page.click("#admin-clear-query");
  await page.click('[data-admin-tab="groups"]');
  await page.locator('tr[data-group-row="qa-supply"] button[data-page="render"]').click();
  await expect(page.locator('tr[data-group-row="qa-supply"] button[data-page="render"]')).toHaveText("ON");

  // Reload and verify D1 persistence
  await page.reload({ waitUntil: "networkidle" });
  await page.selectOption("#filter-group", "qa-supply");
  await expect(page.locator(`tr[data-perm-row="${testEmail}"] button[data-page="render"]`)).toHaveText("ON");
  await expect(page.locator(`tr[data-perm-row="${testEmail}"] button[data-page="video"]`)).toHaveText("ON*");

  // 8. Pages directory shows counts and jumps to filtered query
  await page.click("#admin-clear-query");
  await page.click('[data-admin-tab="pages"]');
  await expect(page.locator('tr[data-page-row="supply-chain"]')).toBeVisible();
  await page.locator('tr[data-page-row="supply-chain"] button[data-query-access="allowed"]').click();
  await expect(page.locator('[data-admin-tab="permissions"]')).toHaveClass(/active/);
  await expect(page.locator("#filter-page")).toHaveValue("supply-chain");

  // Clean up test group
  await page.click("#admin-clear-query");
  await page.click('[data-admin-tab="groups"]');
  await page.locator('tr[data-group-row="qa-supply"] button[data-delete-group="qa-supply"]').click();
  await expect(page.locator('tr[data-group-row="qa-supply"]')).toHaveCount(0);

  expect(consoleErrors).toEqual([]);
  expect(pageErrors).toEqual([]);
  await context.close();
});
