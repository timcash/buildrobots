import { defineConfig } from "@playwright/test";

// Strategy benchmark for /components/: `npm run bench:components`. See test/bench/README.md.
const port = Number(process.env.BENCH_PORT || 5457);
export default defineConfig({
  testDir: ".",
  testMatch: "*.bench.ts",
  timeout: 15 * 60 * 1000,
  workers: 1,
  reporter: "line",
  use: {
    baseURL: `http://127.0.0.1:${port}`,
    channel: process.env.PLAYWRIGHT_CHANNEL || "chrome",
  },
  webServer: {
    command: `npx vite --host 127.0.0.1 --port ${port} --strictPort`,
    cwd: "../..",
    port,
    reuseExistingServer: false,
    timeout: 60000,
  },
});
