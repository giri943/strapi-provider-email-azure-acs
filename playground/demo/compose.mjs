// Edits the captured footage (demo/.out) into the README video. compose.html lays out each frame
// (titles, browser window, camera moves, captions, transitions) as a pure function of time; this
// file steps through time at 30 fps, screenshots every frame and pipes it into ffmpeg.
//
//   npm run demo:compose   (after npm run demo:record has captured once)

import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import ffmpegPath from 'ffmpeg-static';
import puppeteer from 'puppeteer-core';
import sharp from 'sharp';

const DEMO = dirname(fileURLToPath(import.meta.url));
const OUT = join(DEMO, '.out');
const ASSETS = join(DEMO, '..', '..', 'assets', 'video');
const FPS = 30;
const SIZE = { width: 1920, height: 1080 };

export const findChrome = () => {
  const path =
    process.env.CHROME_PATH ??
    [
      'C:/Program Files/Google/Chrome/Application/chrome.exe',
      'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
      '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      '/usr/bin/google-chrome',
      '/usr/bin/chromium',
    ].find((candidate) => existsSync(candidate));
  if (!path) throw new Error('Chrome or Edge not found; set CHROME_PATH.');
  return path;
};

const ffmpeg = (args, stdin = 'ignore') => {
  const child = spawn(ffmpegPath, ['-y', '-loglevel', 'error', ...args], { stdio: [stdin, 'inherit', 'inherit'] });
  const done = new Promise((ok, fail) =>
    child.on('exit', (code) => (code === 0 ? ok() : fail(new Error(`ffmpeg exited with ${code}`))))
  );
  return { child, done };
};

export const compose = async () => {
  const timelineFile = join(OUT, 'timeline.json');
  if (!existsSync(timelineFile)) throw new Error('No capture yet: run npm run demo:record first.');
  const timeline = JSON.parse(readFileSync(timelineFile, 'utf8'));
  const frameBase = `${pathToFileURL(join(OUT, 'frames')).href}/`;
  timeline.clips.forEach((clip) => clip.frames.forEach((frame) => (frame.url = frameBase + frame.file)));
  mkdirSync(ASSETS, { recursive: true });

  const browser = await puppeteer.launch({
    executablePath: findChrome(),
    headless: true,
    defaultViewport: { ...SIZE, deviceScaleFactor: 1 },
    args: ['--allow-file-access-from-files', '--force-color-profile=srgb', '--hide-scrollbars'],
  });
  const page = await browser.newPage();
  page.on('pageerror', (error) => console.error('compose.html:', error.message));
  await page.goto(pathToFileURL(join(DEMO, 'compose.html')).href, { waitUntil: 'load' });
  const duration = await page.evaluate((data) => window.__setup(data), timeline);
  const total = Math.round(duration * FPS);

  const mp4 = join(ASSETS, 'demo.mp4');
  const webp = join(ASSETS, 'demo.webp');
  const encoder = ffmpeg(
    [
      '-f', 'image2pipe', '-framerate', String(FPS), '-c:v', 'png', '-i', '-',
      '-vf', 'format=yuv420p',
      '-c:v', 'libx264', '-preset', 'slow', '-crf', '17',
      '-movflags', '+faststart', '-an', mp4,
    ],
    'pipe'
  );

  console.log(`Composing ${duration.toFixed(1)}s (${total} frames)…`);
  for (let n = 0; n < total; n += 1) {
    await page.evaluate((t) => window.__render(t), n / FPS);
    // PNG: lossless, so the only compression is the final encode.
    const shot = await page.screenshot({ type: 'png', optimizeForSpeed: true });
    if (!encoder.child.stdin.write(shot)) await new Promise((ok) => encoder.child.stdin.once('drain', ok));
    if (n % FPS === 0) process.stdout.write(`\r  ${Math.round((n / total) * 100)}%`);
  }
  encoder.child.stdin.end();
  await encoder.done;
  await browser.close();
  process.stdout.write('\r  100%\n');

  // The README preview, an animated WebP that loops without a click. Each frame is stored lossless
  // or lossy, whichever is smaller: ffmpeg's all-lossy encoder smears UI text and flat areas.
  const PREVIEW_FPS = 12;
  const previewFrames = join(OUT, 'preview');
  rmSync(previewFrames, { recursive: true, force: true });
  mkdirSync(previewFrames, { recursive: true });
  await ffmpeg(['-i', mp4, '-vf', `fps=${PREVIEW_FPS},scale=1280:-1:flags=lanczos`, join(previewFrames, '%04d.png')]).done;
  const files = readdirSync(previewFrames).sort().map((file) => join(previewFrames, file));
  await sharp(files, { join: { animated: true }, limitInputPixels: false })
    .webp({ quality: 90, mixed: true, effort: 4, loop: 0, delay: files.map(() => Math.round(1000 / PREVIEW_FPS)) })
    .toFile(webp);
  rmSync(previewFrames, { recursive: true, force: true });

  const kb = (file) => `${Math.round(statSync(file).size / 1024)} KB`;
  console.log(`Wrote ${mp4} (${kb(mp4)}) and ${webp} (${kb(webp)})`);
};

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  compose()
    .then(() => process.exit(0))
    .catch((error) => {
      console.error(error);
      process.exit(1);
    });
}
