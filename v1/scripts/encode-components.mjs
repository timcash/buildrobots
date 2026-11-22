// Encode web renditions and posters for /components/ from the Blender MP4 masters.
// Masters stay outside the site (default: .render/components-source/renders, a copy of
// timcash/buildrobots renders/); only the derivatives below are written under public/media.
//
//   node scripts/encode-components.mjs [--masters=dir] [--ffmpeg=path] [--ffprobe=path]
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync, statSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";

const root = fileURLToPath(new URL("..", import.meta.url));
const option = (name, fallback) => process.argv.find((arg) => arg.startsWith(`--${name}=`))?.slice(name.length + 3) || fallback;
const masters = resolve(option("masters", resolve(root, ".render/components-source/renders")));
const ffmpeg = option("ffmpeg", process.env.FFMPEG || "ffmpeg");
const ffprobe = option("ffprobe", process.env.FFPROBE || "ffprobe");
// Same order as src/components-data.ts.
const ids = ["servomotor", "reducer", "ethercat-servo-drive", "industrial-camera", "industrial-fiber-laser", "ai-chips", "batteries", "rosie", "rosie-tasks", "h-frame"];
// Phones get the small rendition; wider media frames get the large one.
const renditions = [
  { name: "small", width: 720, crf: 27 },
  { name: "large", width: 1280, crf: 24 },
];

const sha256 = (file) => createHash("sha256").update(readFileSync(file)).digest("hex");
const probe = (file) => {
  const data = JSON.parse(execFileSync(ffprobe, ["-v", "error", "-select_streams", "v:0", "-show_entries", "stream=codec_name,profile,width,height,r_frame_rate,pix_fmt:format=duration,size,bit_rate", "-of", "json", file], { encoding: "utf8" }));
  const stream = data.streams[0];
  return {
    codec: stream.codec_name, profile: stream.profile, pixelFormat: stream.pix_fmt, width: stream.width, height: stream.height,
    fps: stream.r_frame_rate, duration: Number(data.format.duration), bytes: Number(data.format.size), bitRate: Number(data.format.bit_rate),
  };
};

const metadataFile = resolve(root, "src/data/component-media.json");
const previous = JSON.parse(readFileSync(metadataFile, "utf8"));
const media = {};
for (const id of ids) {
  // H-frame owns its seam-validated encoder and canonical master. Preserve its
  // files and manifest entry when refreshing the original component renders.
  if (id === "h-frame") {
    if (!previous[id]) throw new Error("H-frame metadata is missing; run encode_validate_loop.py first");
    media[id] = previous[id];
    console.log("h-frame: preserved dedicated encoder output");
    continue;
  }
  const master = resolve(masters, id, `${id}-loop.mp4`);
  const entry = { master: { path: `renders/${id}/${id}-loop.mp4`, sha256: sha256(master), ...probe(master) }, // Native portrait edits have their own encoder and stay independent of a landscape refresh.
    renditions: { ...previous[id]?.renditions } };
  for (const { name, width, crf } of renditions) {
    const video = `media/component-${id}-${name}.mp4`;
    const poster = `media/component-${id}-${name}.jpg`;
    const scale = `scale='min(${width},iw)':-2:flags=lanczos`;
    // Silent H.264 High, yuv420p, 2-second GOP, moov atom first so playback starts while downloading.
    execFileSync(ffmpeg, ["-v", "error", "-y", "-i", master, "-map", "0:v:0", "-an", "-sn", "-dn", "-map_metadata", "-1", "-vf", scale,
      "-c:v", "libx264", "-preset", "slow", "-crf", String(crf), "-profile:v", "high", "-level:v", "4.0", "-pix_fmt", "yuv420p",
      "-g", "48", "-keyint_min", "48", "-sc_threshold", "0", "-movflags", "+faststart", resolve(root, "public", video)]);
    // The poster is the first frame, so the still and the start of the loop match.
    execFileSync(ffmpeg, ["-v", "error", "-y", "-i", master, "-vf", scale, "-frames:v", "1", "-q:v", "4", resolve(root, "public", poster)]);
    const info = probe(resolve(root, "public", video));
    entry.renditions[name] = {
      video, poster, width: info.width, height: info.height, codec: info.codec, profile: info.profile, fps: info.fps,
      duration: info.duration, bytes: info.bytes, posterBytes: statSync(resolve(root, "public", poster)).size,
      sha256: sha256(resolve(root, "public", video)),
    };
  }
  media[id] = entry;
  console.log(id, Object.values(entry.renditions).map((r) => `${r.width}x${r.height} ${(r.bytes / 1e6).toFixed(2)} MB`).join(", "));
}
writeFileSync(metadataFile, `${JSON.stringify(media, null, 2)}\n`);
