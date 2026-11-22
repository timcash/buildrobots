import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { slides } from "../src/components-data.ts";

test("the general encoder refreshes other components without replacing any native portrait or dedicated H-frame files and metadata", () => {
  const root = mkdtempSync(join(tmpdir(), "hframe-encoder-"));
  try {
    for (const dir of ["scripts", "src/data", "public/media", "masters"]) mkdirSync(join(root, dir), { recursive: true });
    copyFileSync(new URL("../scripts/encode-components.mjs", import.meta.url), join(root, "scripts/encode-components.mjs"));
    const metadata = JSON.parse(readFileSync(new URL("../src/data/component-media.json", import.meta.url), "utf8"));
    writeFileSync(join(root, "src/data/component-media.json"), JSON.stringify(metadata));
    const preserved: Record<string, Buffer> = Object.fromEntries([
      "h-frame-loop.mp4", "h-frame-poster.jpg", "component-h-frame-small.mp4",
      "component-h-frame-small.jpg", "component-h-frame-large.mp4", "component-h-frame-large.jpg",
      ...slides.flatMap(({ id }) => [metadata[id].renditions.portrait.video, metadata[id].renditions.portrait.poster].map(path => path.replace("media/", ""))),
    ].map(name => [name, Buffer.from(`preserve existing ${name}`)]));
    for (const [name, bytes] of Object.entries(preserved)) writeFileSync(join(root, "public/media", name), bytes);
    const master = join(root, "fixture.mp4");
    execFileSync(process.env.FFMPEG || "ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "color=c=blue:s=96x54:r=24",
      "-t", "0.25", "-an", "-c:v", "libx264", "-pix_fmt", "yuv420p", master]);
    for (const { id } of slides.filter(slide => slide.id !== "h-frame")) {
      mkdirSync(join(root, "masters", id));
      copyFileSync(master, join(root, "masters", id, `${id}-loop.mp4`));
    }
    // No H-frame input master exists: falling back to the old encoder must fail.
    execFileSync(process.execPath, [join(root, "scripts/encode-components.mjs"), `--masters=${join(root, "masters")}`]);
    const result = JSON.parse(readFileSync(join(root, "src/data/component-media.json"), "utf8"));
    assert.deepEqual(result["h-frame"], metadata["h-frame"]);
    for (const { id } of slides) assert.deepEqual(result[id].renditions.portrait, metadata[id].renditions.portrait, `${id} lost its native portrait`);
    for (const [name, bytes] of Object.entries(preserved)) assert.deepEqual(readFileSync(join(root, "public/media", name)), bytes);
    assert.equal(result.servomotor.master.width, 96, "other components were actually re-encoded");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
