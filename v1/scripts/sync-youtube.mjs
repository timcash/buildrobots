#!/usr/bin/env node
// Idempotently upload Build Robots render videos to the AMR YouTube channel via `./rosie.sh youtube v1 publish`
// and write youtube_id / youtube_url into public/render/blender-index.json for matching .blend scenes.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const v1Root = path.resolve(scriptDir, "..");
const repoRoot = path.resolve(v1Root, "..");
const rosieBin =
  process.env.ROSIE_BIN ||
  [path.resolve(repoRoot, "../gradient-cli/bin/rosie"), "rosie"].find((p) => p === "rosie" || existsSync(p));
const indexPath = path.join(v1Root, "public/render/blender-index.json");

const VIDEOS = [
  { media: "/media/mission-components-4x.mp4", title: "Build Robots — Component Showcase (4x)" },
  { media: "/media/h-frame-loop.mp4", title: "Build Robots — H-Frame Welding Cell Loop" },
  { media: "/media/war-machine-welding.mp4", title: "Build Robots — War Machine Welding Cell" },
  { media: "/media/component-servomotor-large.mp4", title: "Build Robots — Servomotor" },
  { media: "/media/component-reducer-large.mp4", title: "Build Robots — Strain-Wave Reducer" },
  { media: "/media/component-ethercat-servo-drive-large.mp4", title: "Build Robots — EtherCAT Servo Drive" },
  { media: "/media/component-industrial-camera-large.mp4", title: "Build Robots — Industrial Camera" },
  { media: "/media/component-industrial-fiber-laser-large.mp4", title: "Build Robots — Industrial Fiber Laser" },
  { media: "/media/component-ai-chips-large.mp4", title: "Build Robots — AI Chips" },
  { media: "/media/component-batteries-large.mp4", title: "Build Robots — Battery Pack" },
  { media: "/media/component-rosie-large.mp4", title: "Build Robots — Industrial Arm" },
  { media: "/media/component-rosie-tasks-large.mp4", title: "Build Robots — Industrial Arms at Work" },
  { media: "/media/component-h-frame-large.mp4", title: "Build Robots — H-Frame Welding Cell" },
];

const index = JSON.parse(readFileSync(indexPath, "utf8"));
const uploadedByMedia = new Map();

// Preserve any existing youtube_id mappings first.
for (const entry of index.files) {
  if (entry.video_url && entry.youtube_id) {
    uploadedByMedia.set(entry.video_url, { id: entry.youtube_id, url: entry.youtube_url });
  }
}

let quotaHit = false;
for (const item of VIDEOS) {
  if (uploadedByMedia.has(item.media)) {
    console.log(`[skip] ${item.media} -> ${uploadedByMedia.get(item.media).url}`);
    continue;
  }
  const filePath = path.join(v1Root, "public", item.media.replace(/^\//, ""));
  console.log(`[upload] ${item.title} (${item.media})...`);
  try {
    const out = execFileSync(
      rosieBin,
      [
        "youtube",
        "v1",
        "publish",
        "--file",
        filePath,
        "--title",
        item.title,
        "--description",
        "Automated render from Advanced Metal Research (buildrobots.us).",
        "--privacy",
        "unlisted",
      ],
      { cwd: repoRoot, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
    );
    const match = out.match(/https:\/\/youtu\.be\/([A-Za-z0-9_-]{11})/) || out.match(/video_id[=:\s]+([A-Za-z0-9_-]{11})/i);
    if (match) {
      const id = match[1];
      const url = `https://youtu.be/${id}`;
      uploadedByMedia.set(item.media, { id, url });
      console.log(`  -> ${url}`);
    } else {
      console.log(`  output: ${out.trim()}`);
    }
  } catch (err) {
    const msg = `${err.stdout || ""}\n${err.stderr || ""}\n${err.message || ""}`.trim();
    console.error(`  failed: ${msg.slice(0, 400)}`);
    if (/quotaExceeded|uploadLimitExceeded|403/i.test(msg)) {
      quotaHit = true;
      break;
    }
  }
}

let linked = 0;
for (const entry of index.files) {
  const media = entry.video_url || "";
  const landscapeKey = media.replace(/-portrait\.mp4$/, "-large.mp4");
  const hit = uploadedByMedia.get(media) || uploadedByMedia.get(landscapeKey);
  if (hit) {
    entry.youtube_id = hit.id;
    entry.youtube_url = hit.url;
    linked++;
  }
}

writeFileSync(indexPath, JSON.stringify(index, null, 2) + "\n");
console.log(`Done: ${uploadedByMedia.size}/${VIDEOS.length} master videos on YouTube; ${linked} scenes linked in blender-index.json.${quotaHit ? " (YouTube daily API quota reached — re-run tomorrow to upload remaining videos idempotently.)" : ""}`);
