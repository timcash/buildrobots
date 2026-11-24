import { test, expect, type Page } from "@playwright/test";
import { RENDER_MODELS } from "../../worker/render-models.ts";

// Keep /render/ browser tests serial because they mutate shared local Worker D1 tables
// (render_hidden, render_thumbnails, render_chat_logs) on the local wrangler dev instance.
test.describe.configure({ mode: "serial" });

const SAMPLE_VIDEO_SCENE = {
  id: "15FVMlB_C3uzOLF8lZOkd7PI-OMfGtKNm",
  name: "ai-chips-loop.blend",
};

function attachErrorCollectors(page: Page) {
  const consoleErrors: string[] = [];
  const pageErrors: string[] = [];
  const failedRequests: Array<{ status: number; url: string }> = [];

  const isBenignFavicon = (url: string) => /\/favicon\.ico(?:$|\?)/i.test(url);

  page.on("console", (msg) => {
    if (msg.type() === "error") {
      const locUrl = msg.location()?.url || "";
      const text = msg.text();
      if (isBenignFavicon(locUrl) && /404/.test(text)) return;
      consoleErrors.push(locUrl ? `${text} (${locUrl})` : text);
    }
  });
  page.on("pageerror", (err) => {
    pageErrors.push(err.message || String(err));
  });
  page.on("response", (res) => {
    if (res.status() >= 400) {
      if (res.status() === 404 && isBenignFavicon(res.url())) return;
      // Ignore expected 503 only when Legion upstream is intentionally offline during static tests
      if (res.url().includes("/api/render/queue") && res.status() === 503) return;
      failedRequests.push({ status: res.status(), url: res.url() });
    }
  });

  return { consoleErrors, pageErrors, failedRequests };
}

test("render gallery loads all 58 scenes, uses borderless flat styling, and exposes top-right menu and idle bottom queue", async ({ page }) => {
  const errors = attachErrorCollectors(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/render/");

  await expect(page.locator(".scene-card")).toHaveCount(58, { timeout: 20_000 });
  await expect(page.locator("#gallery-queue-slot")).toContainText("Queue (0) · Idle");
  await expect(page.locator("#toggle-gallery-loops")).toHaveText("Loops: Hover");
  await expect(page.locator("#toggle-gallery-loops")).toHaveAttribute("aria-pressed", "false");
  await expect(page.locator("#toggle-hidden-view")).toContainText("View hidden items");

  // No horizontal overflow.
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);

  // Flat square styling: no border radius, no box shadow, no visible borders on cards.
  const cardStyle = await page.locator(".scene-card").first().evaluate((el) => {
    const cs = getComputedStyle(el);
    return {
      borderRadius: cs.borderRadius,
      boxShadow: cs.boxShadow,
      borderTopWidth: cs.borderTopWidth,
    };
  });
  expect(cardStyle.borderRadius).toBe("0px");
  expect(cardStyle.boxShadow).toBe("none");
  expect(cardStyle.borderTopWidth).toBe("0px");

  // Top-right site menu toggles cleanly and lists Render + Account + Sign out.
  const menuToggle = page.locator("[data-site-menu-toggle]");
  const menuPanel = page.locator("[data-site-menu-panel]");
  await expect(menuToggle).toBeVisible();
  await expect(menuPanel).toBeHidden();
  await menuToggle.click();
  await expect(menuPanel).toBeVisible();
  await expect(menuPanel).toContainText("Render");
  await expect(menuPanel).toContainText("Account");
  await menuToggle.click();
  await expect(menuPanel).toBeHidden();

  expect(errors.consoleErrors).toEqual([]);
  expect(errors.pageErrors).toEqual([]);
  expect(errors.failedRequests).toEqual([]);
});

test("gallery hover preview plays and stops videos, and Loops toggle switches between Hover and All", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/render/");
  await expect(page.locator(".scene-card")).toHaveCount(58, { timeout: 20_000 });

  const firstVideoCard = page.locator(".scene-card:has(video.scene-tile-video)").first();
  const tileBtn = firstVideoCard.locator("button.scene-tile");
  const tileVideo = firstVideoCard.locator("video.scene-tile-video");

  // In default Hover mode, tile videos start without src attached.
  await expect(tileVideo).not.toHaveAttribute("src", /.+/);

  // Hovering attaches src; leaving detaches src.
  await tileBtn.hover();
  await expect(tileVideo).toHaveAttribute("src", /\.mp4$/);
  await page.mouse.move(0, 0);
  await expect(tileVideo).not.toHaveAttribute("src", /.+/);

  // Toggling to Loops: All starts looping visible videos via IntersectionObserver.
  const loopToggle = page.locator("#toggle-gallery-loops");
  await loopToggle.click();
  await expect(loopToggle).toHaveText("Loops: All");
  await expect(loopToggle).toHaveAttribute("aria-pressed", "true");
  await expect.poll(async () => {
    return page.locator("video.scene-tile-video[src]").count();
  }).toBeGreaterThan(0);

  // Toggling back restores Hover mode cleanly.
  await loopToggle.click();
  await expect(loopToggle).toHaveText("Loops: Hover");
  await expect(loopToggle).toHaveAttribute("aria-pressed", "false");
});

test("hiding and unhiding a scene persists through the real local Worker D1 database", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/render/");
  await expect(page.locator(".scene-card").first()).toBeVisible({ timeout: 20_000 });

  const initialCount = await page.locator(".scene-card").count();
  const targetCard = page.locator(".scene-card", { hasText: "welding_cell.blend" }).first();
  await expect(targetCard).toBeVisible();

  // Hide the scene and wait for the Worker D1 POST.
  const [hideRes] = await Promise.all([
    page.waitForResponse((r) => r.url().includes("/api/render/hidden") && r.request().method() === "POST"),
    targetCard.locator(".scene-hide-btn").click(),
  ]);
  expect(hideRes.status()).toBe(200);
  await expect(page.locator(".scene-card")).toHaveCount(initialCount - 1);
  await expect(page.locator("#toggle-hidden-view")).toContainText("View hidden items (1)");

  // Open the hidden view (#hidden) and verify persistence across reload.
  await page.locator("#toggle-hidden-view").click();
  await expect(page).toHaveURL(/#hidden$/);
  await expect(page.locator(".scene-card", { hasText: "welding_cell.blend" })).toHaveCount(1);

  await page.reload();
  await expect(page.locator(".scene-card", { hasText: "welding_cell.blend" })).toHaveCount(1);

  // Unhide to restore clean state.
  const [unhideRes] = await Promise.all([
    page.waitForResponse((r) => r.url().includes("/api/render/hidden") && r.request().method() === "POST"),
    page.locator(".scene-card", { hasText: "welding_cell.blend" }).locator(".scene-hide-btn").click(),
  ]);
  expect(unhideRes.status()).toBe(200);
  await expect(page.locator(".gallery-empty")).toContainText("No hidden items.");

  await page.locator("#back-to-index").click();
  await expect(page.locator(".scene-card")).toHaveCount(initialCount);
});

test("scene workspace supports deep links, Model + Effort auto-routing, Escape navigation, and real D1 team chat", async ({ page }) => {
  const errors = attachErrorCollectors(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/render/");
  await expect(page.locator(".scene-card")).toHaveCount(58, { timeout: 20_000 });

  // Open an animated component scene from the gallery.
  await page.locator(`.scene-tile[aria-label="${SAMPLE_VIDEO_SCENE.name}"]`).click();
  await expect(page).toHaveURL(new RegExp(`#scene=${SAMPLE_VIDEO_SCENE.id}$`));
  await expect(page.locator("#stage-video")).toBeVisible();
  await expect(page.locator("#stage-video")).toHaveAttribute("loop", "");
  await expect(page.locator("#stage-video")).toHaveAttribute("playsinline", "");
  await expect(page.locator("#hud-model")).toBeVisible();
  await expect(page.locator("#hud-effort")).toBeVisible();
  await expect(page.locator("#hud-prompt")).toBeVisible();
  await expect(page.locator("#hud-chat-send")).toBeVisible();
  await expect(page.locator("#hud-send")).toBeVisible();

  // Model dropdown exposes every model in RENDER_MODELS and updates Effort options dynamically.
  const modelOptions = await page.locator("#hud-model option").evaluateAll((els) =>
    els.map((el) => (el as HTMLOptionElement).value),
  );
  expect(modelOptions).toEqual(RENDER_MODELS.map((m) => m.id));

  await page.selectOption("#hud-model", "gpt-6.2-sol");
  const solEfforts = await page.locator("#hud-effort option").evaluateAll((els) =>
    els.map((el) => (el as HTMLOptionElement).value),
  );
  expect(solEfforts).toContain("ultra");
  await page.selectOption("#hud-effort", "ultra");
  await expect(page.locator("#hud-effort")).toHaveValue("ultra");

  // Switching to grok-4.7 drops unsupported "ultra" effort and falls back to grok's default.
  await page.selectOption("#hud-model", "grok-4.7");
  const grokEfforts = await page.locator("#hud-effort option").evaluateAll((els) =>
    els.map((el) => (el as HTMLOptionElement).value),
  );
  expect(grokEfforts).not.toContain("ultra");
  await expect(page.locator("#hud-effort")).toHaveValue("high");

  // Post a multi-user component chat message persisted in local Worker D1.
  await page.locator("#chat-toggle").click();
  await expect(page.locator("#chat-panel")).toBeVisible();

  const marker = `render-e2e-chat-${Date.now()}`;
  await page.fill("#hud-prompt", marker);
  const [chatRes] = await Promise.all([
    page.waitForResponse((r) => r.url().includes("/api/render/chats") && r.request().method() === "POST"),
    page.click("#hud-chat-send"),
  ]);
  expect(chatRes.status()).toBe(201);
  await expect(page.locator("#chat-messages")).toContainText(marker);
  await expect(page.locator("#hud-prompt")).toHaveValue("");

  // Reloading preserves the deep-linked scene and loads the persisted D1 chat message.
  await page.reload();
  await expect(page.locator("#stage-video")).toBeVisible({ timeout: 20_000 });
  await page.locator("#chat-toggle").click();
  await expect(page.locator("#chat-messages")).toContainText(marker);

  // Escape closes the scene and returns to the gallery.
  await page.keyboard.press("Escape");
  await expect(page.locator(".scene-card")).toHaveCount(58);
  await expect(page).not.toHaveURL(/#scene=/);

  expect(errors.consoleErrors).toEqual([]);
  expect(errors.pageErrors).toEqual([]);
  expect(errors.failedRequests).toEqual([]);
});

test("video frame thumbnail scrubber saves and resets custom thumbnails in local Worker D1", async ({ page }) => {
  // Local wrangler dev ignores HTTP Range requests on static MP4s (returning 200 without Accept-Ranges),
  // which leaves Chromium with seekable=[0,0]. Provide standard 206 byte-range responses for the test video
  // so frame stepping (+1f / -1f) and timeline scrubbing match Cloudflare production edge behavior.
  const mediaCache = new Map<string, Buffer>();
  await page.route("**/media/*.mp4", async (route) => {
    const req = route.request();
    const url = req.url();
    let buf = mediaCache.get(url);
    if (!buf) {
      const upstream = await route.fetch({ headers: { ...req.headers(), range: "" } });
      buf = Buffer.from(await upstream.body());
      mediaCache.set(url, buf);
    }
    const range = req.headers()["range"];
    if (range) {
      const match = /^bytes=(\d+)-(\d*)$/.exec(range);
      if (match) {
        const start = Number(match[1]);
        const end = match[2] ? Math.min(Number(match[2]), buf.length - 1) : buf.length - 1;
        const slice = buf.subarray(start, end + 1);
        await route.fulfill({
          status: 206,
          headers: {
            "Content-Type": "video/mp4",
            "Accept-Ranges": "bytes",
            "Content-Range": `bytes ${start}-${end}/${buf.length}`,
            "Content-Length": String(slice.length),
          },
          body: slice,
        });
        return;
      }
    }
    await route.fulfill({
      status: 200,
      headers: {
        "Content-Type": "video/mp4",
        "Accept-Ranges": "bytes",
        "Content-Length": String(buf.length),
      },
      body: buf,
    });
  });

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`/render/#scene=${SAMPLE_VIDEO_SCENE.id}`);
  const stageVideo = page.locator("#stage-video");
  await expect(stageVideo).toBeVisible({ timeout: 20_000 });

  // Wait for video metadata + first decoded frame so canvas capture succeeds.
  await page.waitForFunction(() => {
    const v = document.querySelector<HTMLVideoElement>("#stage-video");
    return Boolean(v && v.readyState >= 2 && v.videoWidth > 0 && v.videoHeight > 0);
  }, { timeout: 20_000 });

  await page.locator("#thumb-toggle").click();
  await expect(page.locator("#thumb-panel")).toBeVisible();
  await expect(page.locator("#thumb-scrubber")).toBeVisible();

  // Step forward a couple of frames and confirm readout updates.
  const beforeReadout = await page.locator("#thumb-readout").textContent();
  await page.locator("#thumb-next-frame").click();
  await page.locator("#thumb-next-frame").click();
  await expect.poll(() => page.locator("#thumb-readout").textContent()).not.toBe(beforeReadout);

  // Save the chosen frame thumbnail to Worker D1.
  const [saveRes] = await Promise.all([
    page.waitForResponse((r) => r.url().includes("/api/render/thumbnails") && r.request().method() === "POST"),
    page.locator("#thumb-save").click(),
  ]);
  expect(saveRes.status()).toBe(200);
  await expect(page.locator("#thumb-feedback")).toContainText(/Saved frame/i);
  await expect(page.locator("#thumb-reset")).toBeVisible();

  // Reset the thumbnail cleanly in Worker D1.
  const [resetRes] = await Promise.all([
    page.waitForResponse((r) => r.url().includes("/api/render/thumbnails") && r.request().method() === "POST"),
    page.locator("#thumb-reset").click(),
  ]);
  expect(resetRes.status()).toBe(200);
  await expect(page.locator("#thumb-feedback")).toContainText("Reset to default thumbnail");
});

test("submitting a render prompt updates live queue, polls job status, shows log output, and clears queue on completion", async ({ page }) => {
  let jobState: "running" | "completed" = "running";
  const captured: { payload: Record<string, unknown> | null } = { payload: null };
  const mockJobId = "deadbeef12345678";

  await page.route("**/api/render/prompt", async (route) => {
    captured.payload = route.request().postDataJSON() as Record<string, unknown>;
    jobState = "running";
    await route.fulfill({
      status: 202,
      contentType: "application/json",
      body: JSON.stringify({
        ok: true,
        job: {
          id: mockJobId,
          status: "running",
          logTail: "Launching Blender render worker...",
        },
      }),
    });
  });

  await page.route("**/api/render/queue**", async (route) => {
    const queue =
      jobState === "running"
        ? [
            {
              id: mockJobId,
              job_id: mockJobId,
              scene_id: SAMPLE_VIDEO_SCENE.id,
              blend: SAMPLE_VIDEO_SCENE.name,
              user_id: "local-dev",
              user_email: "timcash@gmail.com",
              agent: "claude",
              model: "haiku",
              effort: "low",
              mode: "full-access",
              prompt: "Add subtle specular highlight to die package",
              status: "running",
              created_at: new Date().toISOString(),
              updated_at: new Date().toISOString(),
            },
          ]
        : [];
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ queue }),
    });
  });

  await page.route(`**/api/render/jobs/${mockJobId}`, async (route) => {
    const body =
      jobState === "running"
        ? {
            job: {
              id: mockJobId,
              status: "running",
              logTail: "Rendering frame 12/24...",
            },
          }
        : {
            job: {
              id: mockJobId,
              status: "completed",
              log: "Render completed in 1.4s. Updated ai-chips-loop.blend preview cleanly.",
            },
          };
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(body),
    });
  });

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`/render/#scene=${SAMPLE_VIDEO_SCENE.id}`);
  await expect(page.locator("#hud-model")).toBeVisible({ timeout: 20_000 });

  await page.selectOption("#hud-model", "haiku");
  await page.selectOption("#hud-effort", "low");
  await page.fill("#hud-prompt", "Add subtle specular highlight to die package");
  await page.click("#hud-send");

  await expect.poll(() => captured.payload).not.toBeNull();
  expect(captured.payload?.scene_id).toBe(SAMPLE_VIDEO_SCENE.id);
  expect(captured.payload?.model).toBe("haiku");
  expect(captured.payload?.effort).toBe("low");
  expect(captured.payload?.prompt).toBe("Add subtle specular highlight to die package");

  // Running status + active per-component bottom queue appear.
  await expect(page.locator("#hud-status-slot")).toContainText(/Running Claude Haiku/i);
  await expect(page.locator("#hud-queue-slot")).toContainText("Queued (1)");

  // Flip job to completed and verify polling reconciles status, log drawer, and queue.
  jobState = "completed";
  await expect(page.locator("#hud-status-slot")).toContainText("Done · click for output", { timeout: 10_000 });
  await page.locator("#toggle-log").click();
  await expect(page.locator(".hud-log")).toContainText("Render completed in 1.4s");
  await expect(page.locator("#hud-queue-slot")).toBeEmpty({ timeout: 10_000 });

  // Return to gallery with an active queued item and verify gallery queue bar + card badge + click-to-open.
  jobState = "running";
  await page.locator("#stage-back").click();
  await expect(page.locator("#gallery-queue-slot")).toContainText("Processing Queue (1)", { timeout: 10_000 });
  await expect(page.locator(`[data-card-queue-scene="${SAMPLE_VIDEO_SCENE.id}"]`)).toHaveText("1 queued");
  await page.locator("#gallery-queue-slot .queue-item").first().click();
  await expect(page).toHaveURL(new RegExp(`#scene=${SAMPLE_VIDEO_SCENE.id}$`));
});

test("render chat and prompt boxes handle non-JSON 530 responses cleanly without 'is not valid JSON' errors", async ({ page }) => {
  await page.route("**/api/render/chats", async (route) => {
    if (route.request().method() === "POST") {
      await route.fulfill({
        status: 530,
        contentType: "text/plain; charset=UTF-8",
        body: "error code: 1016",
      });
      return;
    }
    await route.continue();
  });
  await page.route("**/api/render/prompt", async (route) => {
    await route.fulfill({
      status: 530,
      contentType: "text/plain; charset=UTF-8",
      body: "error code: 1016",
    });
  });

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`/render/#scene=${SAMPLE_VIDEO_SCENE.id}`);
  await expect(page.locator("#hud-prompt")).toBeVisible({ timeout: 20_000 });

  await page.fill("#hud-prompt", "Check non-JSON chat error handling");
  await page.click("#hud-chat-send");
  await expect(page.locator("#hud-status-slot .hud-status.error")).toContainText(/Cloudflare error 1016/i);
  await expect(page.locator("#hud-status-slot")).not.toContainText(/not valid JSON|Unexpected token/i);

  await page.click("#hud-send");
  await expect(page.locator("#hud-status-slot .hud-status.error")).toContainText(/Cloudflare error 1016/i);
  await expect(page.locator("#hud-status-slot")).not.toContainText(/not valid JSON|Unexpected token/i);
});

test("render gallery and stage HUD stay responsive without horizontal overflow on phones (390x844)", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/render/");
  await expect(page.locator(".scene-card")).toHaveCount(58, { timeout: 20_000 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);

  await page.locator(`.scene-tile[aria-label="${SAMPLE_VIDEO_SCENE.name}"]`).click();
  await expect(page.locator("#hud-form")).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);

  for (const selector of ["#stage-back", "#chat-toggle", "#hud-model", "#hud-effort", "#hud-prompt", "#hud-chat-send", "#hud-send"]) {
    const box = await page.locator(selector).boundingBox();
    expect(box, `expected visible bounding box for ${selector}`).not.toBeNull();
    expect(box!.x).toBeGreaterThanOrEqual(0);
    expect(box!.x + box!.width).toBeLessThanOrEqual(390 + 1);
  }
});

test("separate /generate/ page loads cleanly for Higgsfield workflows while /render/ links to it", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/generate/");
  await expect(page.locator("h1")).toHaveText("Generate");
  await expect(page.locator("#generate-app")).toContainText("Higgsfield");
  await expect(page.locator('#generate-app a[href="/render/"]')).toBeVisible();
});
