import {
  BufferTarget,
  EncodedPacket,
  EncodedVideoPacketSource,
  Mp4OutputFormat,
  Output,
} from "mediabunny";

/**
 * Browser-Native WebCodecs + mediabunny H.264 MP4 Encoder with Content-Addressed
 * Per-Clip Packet Caching (ported from timcash/assembler/web/src/assembler/video.ts).
 *
 * Unchanged clips skip 3D rendering & WebCodecs encoding completely and mux directly
 * into a fast-start H.264 MP4 in milliseconds.
 */

export interface AssemblerClipSpec {
  readonly id: string;
  readonly sceneId: string;
  readonly title: string;
  readonly durationSec: number;
  readonly versionHash: string;
}

export interface AssemblerReelSpec {
  readonly name: string;
  readonly filename: string;
  readonly width: number;
  readonly height: number;
  readonly fps: number;
  readonly clips: readonly AssemblerClipSpec[];
}

export interface ClipEncodeStatus {
  readonly id: string;
  readonly sceneId: string;
  readonly status: "cached" | "encoded";
  readonly frameCount: number;
  readonly fingerprint: string;
}

export interface ReelEncodeResult {
  readonly bytes: Uint8Array;
  readonly blob: Blob;
  readonly filename: string;
  readonly frameCount: number;
  readonly durationSec: number;
  readonly width: number;
  readonly height: number;
  readonly fps: number;
  readonly encodeTimeMs: number;
  readonly cachedClips: number;
  readonly encodedClips: number;
  readonly clipStatuses: readonly ClipEncodeStatus[];
}

interface StoredPacket {
  readonly data: Uint8Array;
  readonly type: "key" | "delta";
  readonly relTimeSec: number;
  readonly durationSec: number;
}

interface CachedEncodedClip {
  readonly clipId: string;
  readonly fingerprint: string;
  readonly width: number;
  readonly height: number;
  readonly fps: number;
  readonly frameCount: number;
  readonly durationSec: number;
  readonly decoderConfig: VideoDecoderConfig;
  readonly packets: readonly StoredPacket[];
}

const AVC_CODEC = "avc1.4d002a";
const IDB_NAME = "buildrobots-assembler-clip-cache";
const IDB_STORE = "clips";
const memoryCache = new Map<string, CachedEncodedClip>();
let idbPromise: Promise<IDBDatabase | null> | null = null;

function openCacheDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === "undefined") return Promise.resolve(null);
  if (idbPromise) return idbPromise;
  idbPromise = new Promise((resolve) => {
    try {
      const req = indexedDB.open(IDB_NAME, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(IDB_STORE)) {
          db.createObjectStore(IDB_STORE, { keyPath: "clipId" });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
  return idbPromise;
}

async function getCachedClip(clipId: string, fingerprint: string): Promise<CachedEncodedClip | null> {
  const mem = memoryCache.get(clipId);
  if (mem && mem.fingerprint === fingerprint) return mem;
  const db = await openCacheDb();
  if (!db) return null;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(IDB_STORE, "readonly");
      const req = tx.objectStore(IDB_STORE).get(clipId);
      req.onsuccess = () => {
        const entry = req.result as CachedEncodedClip | undefined;
        if (entry && entry.fingerprint === fingerprint && entry.packets?.length > 0) {
          memoryCache.set(clipId, entry);
          resolve(entry);
        } else {
          resolve(null);
        }
      };
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

async function putCachedClip(entry: CachedEncodedClip): Promise<void> {
  memoryCache.set(entry.clipId, entry);
  const db = await openCacheDb();
  if (!db) return;
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(IDB_STORE, "readwrite");
      tx.objectStore(IDB_STORE).put(entry);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}

function cloneDecoderConfig(cfg: VideoDecoderConfig): VideoDecoderConfig {
  const out: VideoDecoderConfig = { ...cfg };
  if (cfg.description instanceof ArrayBuffer) {
    out.description = cfg.description.slice(0);
  } else if (ArrayBuffer.isView(cfg.description)) {
    out.description = new Uint8Array(
      cfg.description.buffer.slice(cfg.description.byteOffset, cfg.description.byteOffset + cfg.description.byteLength),
    );
  }
  return out;
}

function clipFingerprint(clip: AssemblerClipSpec, width: number, height: number, fps: number): string {
  return `${clip.id}|${clip.sceneId}|${clip.durationSec}|${width}x${height}@${fps}|${clip.versionHash}`;
}

export function isWebCodecsSupported(): boolean {
  return typeof VideoEncoder !== "undefined" && typeof VideoFrame !== "undefined";
}

async function encodeSingleClip(params: {
  clip: AssemblerClipSpec;
  width: number;
  height: number;
  fps: number;
  fingerprint: string;
  renderFrame: (sceneId: string, tNorm: number) => HTMLCanvasElement;
}): Promise<CachedEncodedClip> {
  const { clip, width, height, fps, fingerprint, renderFrame } = params;
  const frameCount = Math.max(1, Math.round(clip.durationSec * fps));
  const frameUs = Math.round(1_000_000 / fps);
  const packets: StoredPacket[] = [];
  let decoderConfig: VideoDecoderConfig | null = null;
  let encodeErr: Error | null = null;

  const encoder = new VideoEncoder({
    output: (chunk, meta) => {
      if (meta?.decoderConfig && !decoderConfig) {
        decoderConfig = cloneDecoderConfig(meta.decoderConfig);
      }
      const data = new Uint8Array(chunk.byteLength);
      chunk.copyTo(data);
      packets.push({
        data,
        type: chunk.type === "key" ? "key" : "delta",
        relTimeSec: chunk.timestamp / 1_000_000,
        durationSec: (chunk.duration ?? frameUs) / 1_000_000,
      });
    },
    error: (err) => {
      encodeErr = err instanceof Error ? err : new Error(String(err));
    },
  });

  encoder.configure({
    codec: AVC_CODEC,
    width,
    height,
    bitrate: 3_600_000,
    framerate: fps,
    latencyMode: "realtime",
    hardwareAcceleration: "no-preference",
    avc: { format: "avc" },
  });

  try {
    for (let i = 0; i < frameCount; i++) {
      if (encodeErr) throw encodeErr;
      while (encoder.encodeQueueSize > 8) {
        await new Promise((r) => setTimeout(r, 2));
        if (encodeErr) throw encodeErr;
      }
      const tNorm = frameCount > 1 ? i / frameCount : 0;
      const canvas = renderFrame(clip.sceneId, tNorm);
      const vf = new VideoFrame(canvas, { timestamp: i * frameUs, duration: frameUs });
      encoder.encode(vf, { keyFrame: i === 0 || i % fps === 0 });
      vf.close();
    }
    await encoder.flush();
    if (encodeErr) throw encodeErr;
  } finally {
    if (encoder.state !== "closed") encoder.close();
  }

  if (!decoderConfig || packets.length === 0) {
    throw new Error(`WebCodecs produced no packets for clip '${clip.id}'`);
  }

  return {
    clipId: clip.id,
    fingerprint,
    width,
    height,
    fps,
    frameCount,
    durationSec: frameCount / fps,
    decoderConfig,
    packets,
  };
}

export interface SerializedPacket {
  readonly b64: string;
  readonly type: "key" | "delta";
  readonly relTimeSec: number;
  readonly durationSec: number;
}

export interface SerializedCachedClip {
  readonly clipId: string;
  readonly sceneId: string;
  readonly fingerprint: string;
  readonly width: number;
  readonly height: number;
  readonly fps: number;
  readonly frameCount: number;
  readonly durationSec: number;
  readonly codec: string;
  readonly descriptionB64: string;
  readonly packets: readonly SerializedPacket[];
}

function bytesToB64(bytes: Uint8Array): string {
  let bin = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    bin += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(bin);
}

function b64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export async function encodeClipToSerializable(options: {
  clip: AssemblerClipSpec;
  width: number;
  height: number;
  fps: number;
  fingerprint: string;
  renderFrame: (sceneId: string, tNorm: number) => HTMLCanvasElement;
}): Promise<SerializedCachedClip> {
  const encoded = await encodeSingleClip(options);
  let descBytes = new Uint8Array(0);
  const desc = encoded.decoderConfig.description;
  if (desc instanceof ArrayBuffer) {
    descBytes = new Uint8Array(desc.slice(0));
  } else if (ArrayBuffer.isView(desc)) {
    descBytes = new Uint8Array(desc.byteLength);
    descBytes.set(new Uint8Array(desc.buffer, desc.byteOffset, desc.byteLength));
  }
  return {
    clipId: encoded.clipId,
    sceneId: options.clip.sceneId,
    fingerprint: encoded.fingerprint,
    width: encoded.width,
    height: encoded.height,
    fps: encoded.fps,
    frameCount: encoded.frameCount,
    durationSec: encoded.durationSec,
    codec: encoded.decoderConfig.codec,
    descriptionB64: bytesToB64(descBytes),
    packets: encoded.packets.map((p) => ({
      b64: bytesToB64(p.data),
      type: p.type,
      relTimeSec: p.relTimeSec,
      durationSec: p.durationSec,
    })),
  };
}

export async function muxSerializedClipsToMp4(
  clips: readonly SerializedCachedClip[],
  fps: number,
): Promise<{ bytes: Uint8Array; frameCount: number; durationSec: number }> {
  const target = new BufferTarget();
  const output = new Output({
    format: new Mp4OutputFormat({ fastStart: "in-memory" }),
    target,
  });
  const videoSource = new EncodedVideoPacketSource("avc");
  output.addVideoTrack(videoSource, { frameRate: fps });
  await output.start();

  let offsetSec = 0;
  let totalFrames = 0;
  for (let cIdx = 0; cIdx < clips.length; cIdx++) {
    const entry = clips[cIdx];
    const decoderConfig: VideoDecoderConfig = {
      codec: entry.codec,
      codedWidth: entry.width,
      codedHeight: entry.height,
      description: b64ToBytes(entry.descriptionB64),
    };
    for (let pIdx = 0; pIdx < entry.packets.length; pIdx++) {
      const pkt = entry.packets[pIdx];
      const meta = cIdx === 0 && pIdx === 0 ? { decoderConfig } : undefined;
      await videoSource.add(
        new EncodedPacket(b64ToBytes(pkt.b64), pkt.type, offsetSec + pkt.relTimeSec, pkt.durationSec),
        meta,
      );
    }
    offsetSec += entry.durationSec;
    totalFrames += entry.frameCount;
  }

  videoSource.close();
  await output.finalize();
  return {
    bytes: new Uint8Array(target.buffer ?? new ArrayBuffer(0)),
    frameCount: totalFrames,
    durationSec: offsetSec,
  };
}

export async function encodeAssemblerReelMp4(options: {
  reel: AssemblerReelSpec;
  renderFrame: (sceneId: string, tNorm: number) => HTMLCanvasElement;
  useCache?: boolean;
}): Promise<ReelEncodeResult> {
  const t0 = performance.now();
  const { reel, renderFrame, useCache = true } = options;
  if (!isWebCodecsSupported()) {
    throw new Error("WebCodecs VideoEncoder is not available in this browser");
  }

  const resolved: CachedEncodedClip[] = [];
  const statuses: ClipEncodeStatus[] = [];
  let cachedClips = 0;
  let encodedClips = 0;

  for (const clip of reel.clips) {
    const fp = clipFingerprint(clip, reel.width, reel.height, reel.fps);
    const hit = useCache ? await getCachedClip(clip.id, fp) : null;
    if (hit) {
      resolved.push(hit);
      statuses.push({ id: clip.id, sceneId: clip.sceneId, status: "cached", frameCount: hit.frameCount, fingerprint: fp });
      cachedClips++;
    } else {
      const encoded = await encodeSingleClip({
        clip,
        width: reel.width,
        height: reel.height,
        fps: reel.fps,
        fingerprint: fp,
        renderFrame,
      });
      if (useCache) await putCachedClip(encoded);
      resolved.push(encoded);
      statuses.push({ id: clip.id, sceneId: clip.sceneId, status: "encoded", frameCount: encoded.frameCount, fingerprint: fp });
      encodedClips++;
    }
  }

  const target = new BufferTarget();
  const output = new Output({
    format: new Mp4OutputFormat({ fastStart: "in-memory" }),
    target,
  });
  const videoSource = new EncodedVideoPacketSource("avc");
  output.addVideoTrack(videoSource, { frameRate: reel.fps });
  await output.start();

  let offsetSec = 0;
  let totalFrames = 0;
  for (let cIdx = 0; cIdx < resolved.length; cIdx++) {
    const entry = resolved[cIdx];
    for (let pIdx = 0; pIdx < entry.packets.length; pIdx++) {
      const pkt = entry.packets[pIdx];
      const meta = cIdx === 0 && pIdx === 0 ? { decoderConfig: entry.decoderConfig } : undefined;
      await videoSource.add(
        new EncodedPacket(pkt.data, pkt.type, offsetSec + pkt.relTimeSec, pkt.durationSec),
        meta,
      );
    }
    offsetSec += entry.durationSec;
    totalFrames += entry.frameCount;
  }

  videoSource.close();
  await output.finalize();

  const bytes = new Uint8Array(target.buffer ?? new ArrayBuffer(0));
  return {
    bytes,
    blob: new Blob([bytes], { type: "video/mp4" }),
    filename: reel.filename,
    frameCount: totalFrames,
    durationSec: offsetSec,
    width: reel.width,
    height: reel.height,
    fps: reel.fps,
    encodeTimeMs: Math.round(performance.now() - t0),
    cachedClips,
    encodedClips,
    clipStatuses: statuses,
  };
}
