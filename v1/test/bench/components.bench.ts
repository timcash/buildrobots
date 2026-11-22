// Repeatable /components/ scrolling benchmark comparing three media strategies on the same assets.
// Run: npm run bench:components  (BENCH_CONDITION=mobile|desktop, BENCH_REPS=n, BENCH_STRATEGIES=eager,near,active)
// A shorter run without environment variables: npm run bench:components --bench_reps=1 (npm passes it as npm_config_bench_reps).
import { test, type Browser, type CDPSession } from "@playwright/test";
import { mkdirSync, writeFileSync } from "node:fs";

const CONDITIONS = {
  mobile: {
    label: "Mobile viewport/device emulation in desktop Chrome, not physical hardware: 390x844 CSS px, DPR 3, isMobile, 4x CPU throttling, 9 Mbit/s down / 1.5 Mbit/s up / 60 ms latency",
    // Synthesized touch gestures did not scroll the page under Playwright's mobile emulation,
    // so the same CDP gesture is sent as a wheel scroll. Touch scrolling is not measured.
    scrolling: "synthetic wheel gestures (CDP Input.synthesizeScrollGesture, mouse source); not physical touch",
    context: { viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true },
    cpu: 4,
    network: { offline: false, latency: 60, downloadThroughput: (9e6 / 8), uploadThroughput: (1.5e6 / 8) },
    gesture: "mouse",
    reps: 3,
  },
  desktop: {
    label: "Desktop Chrome: 1440x900, DPR 1, no CPU or network throttling (loopback)",
    scrolling: "synthetic wheel gestures (CDP Input.synthesizeScrollGesture, mouse source)",
    context: { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1, isMobile: false, hasTouch: false },
    cpu: 1,
    network: null,
    gesture: "mouse",
    reps: 2,
  },
} as const;
// Raw per-run results are kept with the aggregates; screenshots go to the ignored .render/ folder.
// Neither is inside test-results/, which every Playwright run clears. The in-flow page writes to its
// own folder; results/*.json and results/raw/ measured the superseded fixed-stage page.
const RESULTS = process.env.BENCH_RESULTS || "test/bench/results/in-flow";
const RAW = `${RESULTS}/raw`;
const EVIDENCE = ".render/bench";
type Condition = keyof typeof CONDITIONS;
// Every slide on the page, in order; the reading phase stops on each of them.
const SLIDES = ["servomotor", "reducer", "ethercat-servo-drive", "industrial-camera", "industrial-fiber-laser", "ai-chips", "batteries", "rosie", "rosie-tasks", "h-frame"];
const MIDDLE = Math.floor(SLIDES.length / 2);
const LAST = SLIDES.length - 1;
const strategies = (process.env.BENCH_STRATEGIES || process.env.npm_config_bench_strategies || "eager,near,active").split(",");
for (const strategy of strategies) if (!["eager", "near", "active"].includes(strategy)) throw new Error(`Unknown strategy ${strategy}`);
const conditions = (process.env.BENCH_CONDITION || "mobile,desktop").split(",") as Condition[];

// Repetitions per strategy: the condition's default (3 mobile, 2 desktop) unless overridden with a whole number from 1 to 10.
function repetitions(fallback: number) {
  const value = process.env.BENCH_REPS || process.env.npm_config_bench_reps;
  if (value === undefined || value === "") return fallback;
  const reps = Number(value);
  if (!Number.isInteger(reps) || reps < 1 || reps > 10) throw new Error(`Repetitions must be a whole number from 1 to 10, not ${value}`);
  return reps;
}
const percentile = (values: number[], p: number) => {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))];
};
const round = (value: number | null, digits = 1) => (value === null ? null : Number(value.toFixed(digits)));
const median = (values: (number | null)[]) => percentile(values.filter((value): value is number => value !== null), 50);

// In-page probes: rAF frame times, long tasks and media samples, tagged by phase.
function instrument() {
  const bench = { phase: "load", frames: [] as [number, string][], longTasks: [] as [number, number, string][], max: {} as Record<string, { loaded: number; playing: number; offscreenPlaying: number; offscreenSamples: number }> };
  (window as unknown as { __bench: typeof bench }).__bench = bench;
  const frame = (time: number) => {
    bench.frames.push([time, bench.phase]);
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
  new PerformanceObserver((list) => list.getEntries().forEach((entry) => bench.longTasks.push([entry.startTime, entry.duration, bench.phase]))).observe({ type: "longtask", buffered: true });
  setInterval(() => {
    const videos = [...document.querySelectorAll("video")];
    const playing = videos.filter((video) => !video.paused);
    // "Offscreen" is measured on the video's own rectangle: playing with none of its picture in the viewport.
    const offscreen = playing.filter((video) => {
      const box = video.getBoundingClientRect();
      return box.bottom <= 0 || box.top >= innerHeight || box.height === 0;
    });
    const max = (bench.max[bench.phase] ??= { loaded: 0, playing: 0, offscreenPlaying: 0, offscreenSamples: 0 });
    max.loaded = Math.max(max.loaded, videos.filter((video) => video.getAttribute("src")).length);
    max.playing = Math.max(max.playing, playing.length);
    max.offscreenPlaying = Math.max(max.offscreenPlaying, offscreen.length);
    // 100 ms samples during which at least one offscreen video was still playing.
    if (offscreen.length) max.offscreenSamples++;
  }, 100);
}

function watchNetwork(cdp: CDPSession) {
  const requests = new Map<string, { url: string; bytes: number; finished: number }>();
  cdp.on("Network.requestWillBeSent", (event) => requests.set(event.requestId, { url: event.request.url, bytes: 0, finished: 0 }));
  cdp.on("Network.dataReceived", (event) => {
    const request = requests.get(event.requestId);
    if (request) request.bytes += event.encodedDataLength;
  });
  cdp.on("Network.loadingFinished", (event) => {
    const request = requests.get(event.requestId);
    if (request) request.finished = event.encodedDataLength;
  });
  return () => {
    const all = [...requests.values()].map((request) => ({ url: new URL(request.url).pathname, bytes: Math.max(request.bytes, request.finished) }));
    const media = all.filter((request) => request.url.endsWith(".mp4"));
    const perVideo: Record<string, number> = {};
    for (const request of media) perVideo[request.url] = (perVideo[request.url] ?? 0) + 1;
    return {
      bytes: all.reduce((sum, request) => sum + request.bytes, 0),
      mediaBytes: media.reduce((sum, request) => sum + request.bytes, 0),
      mediaRequests: media.length,
      distinctVideos: Object.keys(perVideo).length,
      perVideo,
    };
  };
}

// Chrome's Media domain (the data behind chrome://media-internals): player and decoder lifecycle.
function watchPlayers(cdp: CDPSession) {
  const seen = new Set<string>();
  const alive = new Set<string>();
  const decoders = new Set<string>();
  let destroyed = 0, maxAlive = 0;
  const see = (id: string) => {
    if (seen.has(id)) return;
    seen.add(id);
    alive.add(id);
    maxAlive = Math.max(maxAlive, alive.size);
  };
  cdp.on("event", ({ method, params }) => {
    if (!method.startsWith("Media.")) return;
    const event = params as any;
    if (method === "Media.playersCreated") for (const player of event.players) see(typeof player === "string" ? player : player.playerId);
    if (event.playerId) see(event.playerId);
    if (method === "Media.playerEventsAdded" && event.events.some((item: { value: string }) => /kWebMediaPlayerDestroyed/.test(item.value)) && alive.delete(event.playerId)) destroyed++;
    if (method === "Media.playerPropertiesChanged")
      for (const property of event.properties) if (property.name === "kVideoDecoderName") decoders.add(property.value);
  });
  return () => ({ created: seen.size, destroyed, maxAlive, decoders: [...decoders] });
}

async function run(browser: Browser, condition: Condition, strategy: string, rep: number) {
  const setup = CONDITIONS[condition];
  // A fresh context per run: cold HTTP cache, no service worker.
  const context = await browser.newContext({ ...setup.context, reducedMotion: "no-preference" });
  const page = await context.newPage();
  const cdp = await context.newCDPSession(page);
  await cdp.send("Network.enable");
  await cdp.send("Performance.enable");
  const playerTelemetry = await cdp.send("Media.enable" as never).then(() => watchPlayers(cdp), () => null);
  const network = watchNetwork(cdp);
  if (setup.cpu > 1) await cdp.send("Emulation.setCPUThrottlingRate", { rate: setup.cpu });
  if (setup.network) await cdp.send("Network.emulateNetworkConditions", setup.network);
  await page.addInitScript(instrument);
  // The real homepage, with its entry module swapped for the strategy under test.
  await page.route("**/src/home.ts*", (route) => route.fulfill({ contentType: "text/javascript", body: 'import "/test/bench/bench.ts";' }));
  await page.goto(`/?strategy=${strategy}`);
  await page.waitForLoadState("load");
  await page.waitForTimeout(2500);
  const initial = { ...network(), maxima: await page.evaluate(() => (window as any).__bench.max.load) };

  const { width, height } = setup.context.viewport;
  // The sequence must cover exactly the component sections on the page.
  const onPage = await page.$$eval(".screen-render", (sections) => sections.map((section) => section.id));
  if (onPage.join() !== SLIDES.join()) throw new Error(`Benchmark slides ${SLIDES.join()} differ from the page: ${onPage.join()}`);
  const tops = await page.evaluate((ids) => ids.map((id) => Math.round(document.getElementById(id)!.getBoundingClientRect().top + scrollY)), SLIDES);
  const pitch = tops[1] - tops[0];
  const phase = (name: string) => page.evaluate((name) => ((window as any).__bench.phase = name), name);
  const jump = (y: number) => page.evaluate((y) => scrollTo({ top: y, behavior: "instant" }), y);
  const gesture = async (distance: number, speed: number) => {
    const before = await page.evaluate(() => scrollY);
    await cdp.send("Input.synthesizeScrollGesture", { x: width / 2, y: height * 0.6, yDistance: -distance, speed, gestureSourceType: setup.gesture, preventFling: true });
    const moved = (await page.evaluate(() => scrollY)) - before;
    // A gesture that does not scroll would silently measure an idle page.
    const possible = distance < 0 ? Math.min(-distance, before) : distance;
    if (Math.abs(moved) < possible * 0.5) throw new Error(`Scroll gesture of ${distance}px moved ${moved}px`);
  };

  // Phase "read": scroll from the hero through the index into each component section at reading pace,
  // dwelling 1.2 s on each. Sections differ in height, so each step scrolls to the next section's top.
  // Each stop is validated on the actual video rectangle: the section's own render is at least half in
  // view and the most in view of all, its currentTime advances, and no other video is playing then.
  type Arrival = { id: string; mediaInView: boolean; mostInView: boolean; onlyPlaying: boolean; readyOnArrival: boolean; msToMotion: number | null };
  const arrivals: Arrival[] = [];
  await phase("read");
  for (const [index, id] of SLIDES.entries()) {
    await gesture(tops[index] - (await page.evaluate(() => scrollY)), 1200);
    const arrival = await page.evaluate((id) => new Promise<Omit<Arrival, "id">>((resolve) => {
      const coverage = (element: Element) => {
        const box = element.getBoundingClientRect();
        const shown = Math.min(box.bottom, innerHeight) - Math.max(box.top, 0);
        return box.height > 0 && shown > 0 ? Math.min(1, shown / Math.min(box.height, innerHeight)) : 0;
      };
      const figure = document.querySelector<HTMLElement>(`#${id} [data-slide-media]`)!;
      const video = figure.querySelector("video")!;
      const others = [...document.querySelectorAll("video")].filter((other) => other !== video);
      const own = coverage(video);
      const mediaInView = own >= 0.5;
      const mostInView = others.every((other) => coverage(other) <= own + 0.02);
      const readyOnArrival = figure.dataset.ready === "true";
      const start = performance.now(), startTime = video.currentTime;
      const check = () => {
        if (!video.paused && video.currentTime !== startTime) {
          // Eager plays everything by design; the policies under test must play only this clip.
          const onlyPlaying = others.every((other) => other.paused);
          resolve({ mediaInView, mostInView, onlyPlaying, readyOnArrival, msToMotion: performance.now() - start });
        } else if (performance.now() - start > 4000) resolve({ mediaInView, mostInView, onlyPlaying: false, readyOnArrival, msToMotion: null });
        else requestAnimationFrame(check);
      };
      check();
    }), id);
    arrivals.push({ id, ...arrival });
    if (rep === 0 && ["servomotor", "batteries"].includes(id)) await page.screenshot({ path: `${EVIDENCE}/${condition}-${strategy}-${id}.png` });
    await page.waitForTimeout(Math.max(0, 1200 - (arrival.msToMotion ?? 1200)));
  }
  // Phase "revisit": eight fast two-section swings around the middle of the page.
  await jump(tops[MIDDLE]);
  await page.waitForTimeout(500);
  await phase("revisit");
  for (let swing = 0; swing < 8; swing++) {
    await gesture(tops[MIDDLE - 2] - tops[MIDDLE], 4000);
    await page.waitForTimeout(100);
    await gesture(tops[MIDDLE] - tops[MIDDLE - 2], 4000);
    await page.waitForTimeout(100);
  }
  // Phase "fling": fast to the hero at the top and back down to the last component.
  await phase("fling");
  await gesture(-(await page.evaluate(() => scrollY)), 6000);
  await gesture(tops[LAST], 6000);
  await page.waitForTimeout(1500);
  await phase("end");
  // Hidden tab: every clip should stop; on return at most the visible one plays.
  const setHidden = (hidden: boolean) =>
    page.evaluate((hidden) => {
      Object.defineProperty(document, "hidden", { configurable: true, get: () => hidden });
      Object.defineProperty(document, "visibilityState", { configurable: true, get: () => (hidden ? "hidden" : "visible") });
      document.dispatchEvent(new Event("visibilitychange"));
    }, hidden);
  const playingNow = () => page.evaluate(() => [...document.querySelectorAll("video")].filter((video) => !video.paused).length);
  await setHidden(true);
  await page.waitForTimeout(300);
  const playingWhileHidden = await playingNow();
  await setHidden(false);
  await page.waitForTimeout(600);
  const hiddenTab = { playingWhileHidden, playingAfterReturn: await playingNow() };

  const data = await page.evaluate(() => (window as any).__bench);
  const metrics = Object.fromEntries((await cdp.send("Performance.getMetrics")).metrics.map((metric) => [metric.name, metric.value]));
  const frameStats = (name: string) => {
    const times = data.frames.filter(([, phase]: [number, string]) => phase === name).map(([time]: [number]) => time);
    const deltas = times.slice(1).map((time: number, index: number) => time - times[index]);
    const missed = deltas.filter((delta: number) => delta > 20).length;
    return {
      frames: deltas.length,
      p50: round(percentile(deltas, 50)), p95: round(percentile(deltas, 95)), p99: round(percentile(deltas, 99)), max: round(percentile(deltas, 100)),
      over20ms: missed,
      droppedEstimate: deltas.reduce((sum: number, delta: number) => sum + Math.max(0, Math.round(delta / (1000 / 60)) - 1), 0),
    };
  };
  const longTasks = (name: string) => {
    const tasks = data.longTasks.filter(([, , phase]: [number, number, string]) => phase === name);
    return { count: tasks.length, totalMs: Math.round(tasks.reduce((sum: number, [, duration]: [number, number]) => sum + duration, 0)) };
  };
  const players = playerTelemetry?.() ?? null;
  // A run only counts if every reading stop had its own video rectangle at least half (and most) in view
  // and that video's currentTime advancing; for near and active, it must also be the only clip playing.
  const problems = arrivals.flatMap((arrival) => [
    ...(!arrival.mediaInView ? [`${arrival.id} video less than half in view`] : []),
    ...(!arrival.mostInView ? [`${arrival.id} video not the one most in view`] : []),
    ...(arrival.msToMotion === null ? [`${arrival.id} never played`] : []),
    ...(strategy !== "eager" && arrival.msToMotion !== null && !arrival.onlyPlaying ? [`${arrival.id} played alongside another clip`] : []),
  ]);
  const result = {
    condition, strategy, rep, pitch,
    valid: problems.length === 0,
    problems,
    initial: { bytes: initial.bytes, mediaBytes: initial.mediaBytes, mediaRequests: initial.mediaRequests, loadedVideos: initial.maxima?.loaded ?? 0, playingVideos: initial.maxima?.playing ?? 0 },
    total: network(),
    maxima: data.max,
    frames: { read: frameStats("read"), revisit: frameStats("revisit"), fling: frameStats("fling") },
    longTasks: { load: longTasks("load"), read: longTasks("read"), revisit: longTasks("revisit"), fling: longTasks("fling") },
    arrivals,
    hiddenTab,
    // Player counts come from Chrome's Media domain; when it reports nothing for a page that played
    // video, the telemetry is unavailable rather than zero.
    players: players && players.created > 0 ? players : { unavailable: true },
    heapMB: round(metrics.JSHeapUsedSize / 1e6, 2),
    domNodes: metrics.Nodes,
  };
  await context.close();
  return result;
}

for (const condition of conditions) {
  test(`homepage media strategies: ${condition}`, async ({ browser }) => {
    mkdirSync(EVIDENCE, { recursive: true });
    mkdirSync(RAW, { recursive: true });
    const setup = CONDITIONS[condition];
    const reps = repetitions(setup.reps);
    const runs: Awaited<ReturnType<typeof run>>[] = [];
    // Interleave strategies so drift in machine load affects each equally.
    for (let rep = 0; rep < reps; rep++)
      for (const strategy of strategies) {
        const result = await run(browser, condition, strategy, rep);
        writeFileSync(`${RAW}/${condition}-${strategy}-${rep}.json`, `${JSON.stringify(result, null, 2)}\n`);
        runs.push(result);
        console.log(condition, strategy, rep, result.valid ? "valid" : `EXCLUDED: ${result.problems.join("; ")}`, `media ${(result.total.mediaBytes / 1e6).toFixed(2)} MB`, `revisit p95 ${result.frames.revisit.p95} ms`);
      }
    const players = (result: (typeof runs)[number]) => ("created" in result.players ? result.players : null);
    const summary = strategies.map((strategy) => {
      const all = runs.filter((result) => result.strategy === strategy);
      // Failed runs stay in the raw files but never contribute performance numbers.
      const mine = all.filter((result) => result.valid);
      const pick = (get: (result: (typeof runs)[number]) => number | null) => median(mine.map(get));
      const motion = mine.flatMap((result) => result.arrivals.map((arrival) => arrival.msToMotion!));
      const telemetry = mine.every((result) => players(result));
      return {
        strategy,
        validRuns: mine.length,
        excludedRuns: all.filter((result) => !result.valid).map((result) => ({ rep: result.rep, problems: result.problems })),
        initialMediaKB: round(pick((result) => result.initial.mediaBytes / 1024), 0),
        initialLoadedVideos: pick((result) => result.initial.loadedVideos),
        initialPlayingVideos: pick((result) => result.initial.playingVideos),
        totalMediaMB: round(pick((result) => result.total.mediaBytes / 1e6), 2),
        mediaRequests: pick((result) => result.total.mediaRequests),
        maxLoadedVideos: pick((result) => Math.max(...Object.values(result.maxima).map((max: any) => max.loaded))),
        maxPlayingVideos: pick((result) => Math.max(...Object.values(result.maxima).map((max: any) => max.playing))),
        maxOffscreenPlaying: pick((result) => Math.max(...Object.values(result.maxima).map((max: any) => max.offscreenPlaying))),
        offscreenPlayingMs: pick((result) => 100 * Object.values(result.maxima).reduce((sum: number, max: any) => sum + max.offscreenSamples, 0)),
        playersCreated: telemetry ? pick((result) => players(result)!.created) : "unavailable",
        playersDestroyed: telemetry ? pick((result) => players(result)!.destroyed) : "unavailable",
        maxAlivePlayers: telemetry ? pick((result) => players(result)!.maxAlive) : "unavailable",
        decoders: telemetry ? [...new Set(mine.flatMap((result) => players(result)!.decoders))] : "unavailable",
        readP95ms: pick((result) => result.frames.read.p95),
        readOver20ms: pick((result) => result.frames.read.over20ms),
        revisitP95ms: pick((result) => result.frames.revisit.p95),
        revisitP99ms: pick((result) => result.frames.revisit.p99),
        revisitOver20ms: pick((result) => result.frames.revisit.over20ms),
        revisitDroppedEstimate: pick((result) => result.frames.revisit.droppedEstimate),
        flingP95ms: pick((result) => result.frames.fling.p95),
        longTasks: pick((result) => Object.values(result.longTasks).reduce((sum, item) => sum + item.count, 0)),
        longTaskMs: pick((result) => Object.values(result.longTasks).reduce((sum, item) => sum + item.totalMs, 0)),
        readyOnArrival: `${mine.flatMap((result) => result.arrivals).filter((arrival) => arrival.readyOnArrival).length}/${mine.flatMap((result) => result.arrivals).length}`,
        medianMsToMotion: mine.length ? round(median(motion), 0) : null,
        maxMsToMotion: mine.length ? round(Math.max(...motion), 0) : null,
        jsHeapMB: pick((result) => result.heapMB),
        maxPlayingWhileHidden: pick((result) => result.hiddenTab.playingWhileHidden),
      };
    });
    const output = {
      condition, label: setup.label, scrolling: setup.scrolling, slides: SLIDES,
      browser: `${browser.browserType().name()} ${browser.version()}`, date: new Date().toISOString(),
      page: "in-flow sections (each render in its own section; no fixed stage)",
      cache: "cold (new browser context per run)", reps, raw: `${RAW}/${condition}-<strategy>-<rep>.json`, summary,
    };
    writeFileSync(`${RESULTS}/${condition}.json`, `${JSON.stringify(output, null, 2)}\n`);
    console.table(summary);
  });
}
