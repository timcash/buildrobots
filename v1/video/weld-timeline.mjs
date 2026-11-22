// Render five named stretches of the existing Build Robots weld simulation.
// Like Deploy Robotic's compositor, the website is the video source.
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { existsSync, readFileSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';
import { build, preview } from 'vite';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const programPath = join(root, 'src/models/data/weld-program.json');
const sourceBytes = readFileSync(programPath);
const program = JSON.parse(sourceBytes);
const wanted = JSON.parse(readFileSync(join(root, 'video/shots.json')));

function option(name, fallback) {
  const index = process.argv.indexOf(name);
  return index < 0 ? fallback : process.argv[index + 1];
}

const fps = Number(option('--fps', '12'));
const width = Number(option('--width', '960'));
const height = Number(option('--height', '540'));
const secondsPerShot = Number(option('--seconds-per-shot', '1.5'));
const output = resolve(root, option('--output', 'video/out/weld-timelines.mp4'));
if (!output.toLowerCase().endsWith('.mp4')) throw new Error('--output must end in .mp4');
if (!Number.isInteger(fps) || fps < 1 || fps > 60 ||
    !Number.isInteger(width) || width < 320 || width % 2 ||
    !Number.isInteger(height) || height < 180 || height % 2 ||
    !Number.isFinite(secondsPerShot) || secondsPerShot <= 0 || secondsPerShot > 30) {
  throw new Error('expected --fps 1..60, even --width/--height, and --seconds-per-shot 0..30');
}

function shotsFromProgram() {
  if (program.columns?.[0] !== 'timeS' || program.columns?.[1] !== 'weldOn' || program.columns?.[2] !== 'segment') {
    throw new Error('unexpected weld-program column layout');
  }
  return wanted.map(({ id, title }) => {
    const segmentIndex = program.segments.indexOf(id);
    const rows = program.rows.filter((row) => row[2] === segmentIndex);
    const weldOnRows = rows.filter((row) => row[1] === 1).length;
    if (segmentIndex < 0 || rows.length < 2 || weldOnRows === 0) {
      throw new Error(`missing active weld segment ${id}`);
    }
    return { id, title, sourceStartS: rows[0][0], sourceEndS: rows.at(-1)[0], rows: rows.length, weldOnRows };
  });
}

function pixiPath() {
  if (process.env.PIXI) return process.env.PIXI;
  const local = process.platform === 'win32'
    ? join(process.env.LOCALAPPDATA || '', 'pixi', 'bin', 'pixi.exe')
    : join(process.env.HOME || '', '.pixi', 'bin', 'pixi');
  return existsSync(local) ? local : 'pixi';
}

function buildCad(outputDir) {
  const result = spawnSync(pixiPath(), [
    'run', '--frozen', '--manifest-path', join(root, 'video/cad/pixi.toml'),
    '-x', 'python', join(root, 'video/cad/weld_coupon.py'),
    '--output', outputDir, '--width', String(width), '--height', String(height),
  ], { cwd: root, stdio: 'inherit' });
  if (result.error) throw new Error(`Pixi CAD build failed: ${result.error.message}`);
  if (result.status !== 0) throw new Error(`Pixi CAD build exited ${result.status}`);
  return JSON.parse(readFileSync(join(outputDir, 'weld-cad-manifest.json')));
}

function cargoPath() {
  if (process.env.CARGO) return process.env.CARGO;
  const local = join(homedir(), '.cargo', 'bin', process.platform === 'win32' ? 'cargo.exe' : 'cargo');
  return existsSync(local) ? local : 'cargo';
}

function buildSolidcv(outputDir, cad) {
  const repo = resolve(root, '../..');
  const home = process.env.ROSIE_HOME || join(homedir(), '.rosie');
  const result = spawnSync(cargoPath(), [
    'run', '--locked', '--manifest-path', join(repo, 'solidcv-cad/v1/example/Cargo.toml'),
    '--bin', 'weld_plate', '--', outputDir,
  ], {
    cwd: repo, stdio: 'inherit',
    env: { ...process.env, CARGO_TARGET_DIR: join(home, 'solidcv-cad/v1/target') },
  });
  if (result.error) throw new Error(`SolidCV CAD build failed: ${result.error.message}`);
  if (result.status !== 0) throw new Error(`SolidCV CAD build exited ${result.status}`);
  const metrics = JSON.parse(readFileSync(join(outputDir, 'solidcv-reconstruction/metrics.json')));
  if (metrics.sourceProgramSha256 !== cad.sourceSha256 || metrics.weldContributionVoxels < 1) {
    throw new Error('SolidCV reconstruction did not consume the recorded weld program');
  }
  return metrics;
}

function ffmpegPath() {
  if (process.env.FFMPEG) return process.env.FFMPEG;
  const home = process.env.ROSIE_HOME || join(process.env.HOME || process.env.USERPROFILE || '', '.rosie');
  const managed = join(home, 'bin', process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg');
  return existsSync(managed) ? managed : 'ffmpeg';
}

async function render() {
  const shots = shotsFromProgram();
  await mkdir(dirname(output), { recursive: true });
  const cad = buildCad(dirname(output));
  if (cad.sourceSha256 !== createHash('sha256').update(sourceBytes).digest('hex')) {
    throw new Error('CAD drawing and video use different weld-program source data');
  }
  const solidcv = buildSolidcv(dirname(output), cad);
  await build({ root, configFile: join(root, 'vite.config.ts'), logLevel: 'warn' });
  const server = await preview({ root, configFile: join(root, 'vite.config.ts'), preview: { host: '127.0.0.1', port: 0 }, logLevel: 'warn' });
  const origin = `http://127.0.0.1:${server.httpServer.address().port}`;
  const browser = await chromium.launch({
    channel: process.env.PLAYWRIGHT_CHANNEL || 'chrome',
    args: ['--use-angle=swiftshader', '--enable-webgl'],
  });
  const framesPerShot = Math.max(2, Math.round(secondsPerShot * fps));
  const timeline = [];
  const pageErrors = [];
  let encoder;
  try {
    const page = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: 1, reducedMotion: 'reduce' });
    page.on('pageerror', (error) => pageErrors.push(error.message));
    await page.goto(`${origin}/?video=1#navigate`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => {
      const scene = document.getElementById('scene');
      return scene?.dataset.models === 'ready' && scene.dataset.focus === 'controls';
    }, null, { timeout: 120000 });
    await page.evaluate(() => document.fonts.ready);

    const proc = spawn(ffmpegPath(), [
      '-hide_banner', '-loglevel', 'error', '-y',
      '-f', 'image2pipe', '-framerate', String(fps), '-c:v', 'mjpeg', '-i', 'pipe:0',
      '-an', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20',
      '-pix_fmt', 'yuv420p', '-movflags', '+faststart', output,
    ], { stdio: ['pipe', 'inherit', 'inherit'] });
    encoder = proc;
    const done = new Promise((resolveDone, rejectDone) => {
      proc.on('error', rejectDone);
      proc.on('close', (code) => code === 0 ? resolveDone() : rejectDone(new Error(`ffmpeg exited ${code}`)));
    });
    let videoFrame = 0;
    const cadFrames = Math.max(2, Math.round(1.5 * fps));
    const card = readFileSync(join(dirname(output), 'weld-cad-card.jpg'));
    for (let index = 0; index < cadFrames; index++) {
      if (!proc.stdin.write(card)) await once(proc.stdin, 'drain');
      videoFrame++;
    }
    await writeFile(output.replace(/\.mp4$/i, '-poster.jpg'), card);
    timeline.push({ id: 'cad_coupon', title: 'CAD weld paths', kind: 'cad', videoStartS: 0, videoDurationS: cadFrames / fps, frames: cadFrames });
    for (const shot of shots) {
      const startFrame = videoFrame;
      for (let index = 0; index < framesPerShot; index++) {
        const sourceTimeS = shot.sourceStartS + (shot.sourceEndS - shot.sourceStartS) * index / (framesPerShot - 1);
        await page.evaluate(({ timeS, title, startS, endS }) => {
          window.__buildrobotsWeldVideo.seek(timeS);
          document.getElementById('title').textContent = title;
          document.getElementById('subtitle').textContent = `Recorded weld simulation · ${startS.toFixed(1)}–${endS.toFixed(1)} s source time`;
        }, { timeS: sourceTimeS, title: shot.title, startS: shot.sourceStartS, endS: shot.sourceEndS });
        await page.waitForFunction((timeS) => document.getElementById('scene')?.dataset.weldVideoTimeS === String(timeS), sourceTimeS);
        const image = await page.screenshot({ type: 'jpeg', quality: 86 });
        if (startFrame === cadFrames && index === 0) await writeFile(output.replace(/\.mp4$/i, '-cell-poster.jpg'), image);
        if (!proc.stdin.write(image)) await once(proc.stdin, 'drain');
        videoFrame++;
      }
      timeline.push({ ...shot, kind: 'cell', videoStartS: startFrame / fps, videoDurationS: framesPerShot / fps, frames: framesPerShot });
      console.log(`${shot.title}: ${framesPerShot} frames (${shot.sourceStartS.toFixed(2)}–${shot.sourceEndS.toFixed(2)} s in source program)`);
    }
    proc.stdin.end();
    await done;
    if (pageErrors.length) throw new Error(`browser errors: ${pageErrors.join('; ')}`);
    const manifest = {
      schema: 'buildrobots.weld-timeline-video.v1',
      source: 'buildrobots/v1/src/models/data/weld-program.json',
      sourceSha256: createHash('sha256').update(sourceBytes).digest('hex'),
      originalProgramSource: program.source,
      cad: { step: join(dirname(output), 'weld-timeline-coupon.step'), glb: join(dirname(output), 'weld-timeline-coupon.glb'), drawing: join(dirname(output), 'weld-cad-card.png'), parts: cad.parts },
      solidcv: { input: join(dirname(output), 'solidcv-input/manifest.json'), step: join(dirname(output), 'solidcv-reconstruction/weld-plate.step'), iges: join(dirname(output), 'solidcv-reconstruction/weld-plate.igs'), glb: join(dirname(output), 'solidcv-reconstruction/weld-plate.glb'), cae: join(dirname(output), 'solidcv-reconstruction/cae-handoff.json'), metrics: solidcv },
      output,
      width, height, fps,
      durationS: videoFrame / fps,
      shots: timeline,
      note: 'CadQuery coupon, SolidCV CAD reconstruction, and rendered cell derive from the same simulated weld program; no robot was controlled. SolidCV output is a coarse qualitative 8x8 XY voxel reconstruction, not the dimensioned reference CAD.',
    };
    await writeFile(output.replace(/\.mp4$/i, '-timeline.json'), JSON.stringify(manifest, null, 2) + '\n');
    const timestamps = timeline.map((shot) => `${String(Math.floor(shot.videoStartS / 60)).padStart(2, '0')}:${String(Math.floor(shot.videoStartS % 60)).padStart(2, '0')} ${shot.title}`).join('\n');
    await writeFile(output.replace(/\.mp4$/i, '-youtube-description.txt'), `Five weld techniques from the Build Robots recorded simulation. No physical equipment was controlled.\n\n${timestamps}\n`);
    console.log(`Video: ${output}\nTimeline: ${output.replace(/\.mp4$/i, '-timeline.json')}`);
  } finally {
    if (encoder && !encoder.killed && encoder.exitCode === null) encoder.kill();
    await browser.close();
    await new Promise((resolveClose) => server.httpServer.close(resolveClose));
  }
}

await render();
