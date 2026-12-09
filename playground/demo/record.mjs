// Records the README demo in two stages:
//   1. capture (this file): drives the playground admin and the ACS stand-in in headless Chrome,
//      saving raw 2x frames with timestamps, plus a timeline of where and when things happen.
//   2. compose (compose.mjs): edits that footage into the final video with titles, camera moves,
//      captions and transitions.
// Everything runs locally; no real email is sent.
//
//   npm run build         (once, builds the admin panel)
//   npm run demo:record   (capture + compose: writes ../assets/video/demo.mp4 and demo.webp)
//   npm run demo:compose  (compose again from the last capture, after editing compose.html)
//
// Needs Chrome or Edge; set CHROME_PATH if it is not in the usual place.

import { spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';
import { compose, findChrome } from './compose.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = join(ROOT, 'demo', '.out');
const FRAMES = join(OUT, 'frames');
const PORT = process.env.DEMO_PORT ?? '1338';
const STRAPI = `http://localhost:${PORT}`;
const INBOX = 'https://localhost:8443/inbox';
const ADMIN = { firstname: 'Demo', lastname: 'Admin', email: 'demo@example.com', password: 'Demo-Password-2026' };
const RECIPIENT = 'jane@example.com';
const VIEWPORT = { width: 1280, height: 800, deviceScaleFactor: 2 };

const children = [];
// npx runs Strapi in a grandchild process, so stop whole process trees.
const cleanup = () => {
  children.splice(0).forEach((child) => {
    if (process.platform === 'win32') spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
    else {
      try {
        process.kill(-child.pid, 'SIGTERM');
      } catch {
        child.kill('SIGTERM');
      }
    }
  });
};
process.on('exit', cleanup);
process.on('SIGINT', () => process.exit(130));

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const startStandIn = () =>
  new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['demo/acs-stand-in.mjs'], {
      cwd: ROOT,
      env: { ...process.env, ACS_STAND_IN_KEY: randomBytes(32).toString('base64') },
    });
    children.push(child);
    let output = '';
    child.stdout.on('data', (chunk) => {
      output += chunk;
      const cs = /ACS_CONNECTION_STRING=(\S+)/.exec(output);
      const ca = /NODE_EXTRA_CA_CERTS=(.+)/.exec(output);
      if (cs && ca) resolve({ connectionString: cs[1], caFile: ca[1].trim() });
    });
    child.stderr.on('data', (chunk) => process.stderr.write(chunk));
    child.on('exit', (code) => reject(new Error(`stand-in exited with ${code}`)));
  });

const startStrapi = async ({ connectionString, caFile }) => {
  if (!existsSync(join(ROOT, 'dist', 'build'))) {
    const build = spawnSync('npx', ['strapi', 'build'], { cwd: ROOT, stdio: 'inherit', shell: true });
    if (build.status !== 0) throw new Error('strapi build failed');
  }
  const child = spawn('npx', ['strapi', 'start'], {
    // Its own process group on POSIX, so cleanup reaches the Strapi process too.
    detached: process.platform !== 'win32',
    cwd: ROOT,
    shell: true,
    env: {
      ...process.env,
      ACS_CONNECTION_STRING: connectionString,
      EMAIL_FROM: 'DoNotReply@example.com',
      NODE_EXTRA_CA_CERTS: caFile,
      PORT,
      STRAPI_TELEMETRY_DISABLED: 'true',
    },
  });
  children.push(child);
  child.stderr.on('data', (chunk) => process.stderr.write(chunk));
  for (let i = 0; i < 120; i += 1) {
    try {
      if ((await fetch(`${STRAPI}/_health`)).status === 204) return;
    } catch {
      // not up yet
    }
    await wait(1000);
  }
  throw new Error('Strapi did not start');
};

const ensureAdmin = async () => {
  const init = await (await fetch(`${STRAPI}/admin/init`)).json();
  if (init.data?.hasAdmin) return;
  const res = await fetch(`${STRAPI}/admin/register-admin`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(ADMIN),
  });
  if (!res.ok) throw new Error(`register-admin failed: ${res.status} ${await res.text()}`);
};

// A visible cursor and click ripple; headless Chrome draws neither.
const CURSOR = `(() => {
  const install = () => {
    if (document.getElementById('__demo_cursor')) return;
    const cursor = document.createElement('div');
    cursor.id = '__demo_cursor';
    cursor.style.cssText = 'position:fixed;left:0;top:0;z-index:2147483647;pointer-events:none;transform:translate(-60px,-60px);filter:drop-shadow(0 2px 3px rgba(0,0,0,.28));';
    cursor.innerHTML = '<svg width="20" height="24" viewBox="0 0 22 26"><path d="M1 1 L1 20 L6 15.5 L9.5 24 L13 22.5 L9.5 14 L16 14 Z" fill="#111" stroke="#fff" stroke-width="1.6" stroke-linejoin="round"/></svg>';
    document.documentElement.appendChild(cursor);
    document.addEventListener('mousemove', (e) => { cursor.style.transform = 'translate(' + e.clientX + 'px,' + e.clientY + 'px)'; }, true);
    document.addEventListener('mousedown', (e) => {
      const ring = document.createElement('div');
      ring.style.cssText = 'position:fixed;z-index:2147483646;pointer-events:none;width:30px;height:30px;border-radius:50%;background:rgba(73,69,255,.18);border:2px solid #4945ff;left:' + (e.clientX - 15) + 'px;top:' + (e.clientY - 15) + 'px;transition:transform .5s ease-out,opacity .5s ease-out;';
      document.documentElement.appendChild(ring);
      requestAnimationFrame(() => { ring.style.transform = 'scale(2)'; ring.style.opacity = '0'; });
      setTimeout(() => ring.remove(), 550);
    }, true);
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', install); else install();
})();`;

/** Saves screencast frames with the browser's timestamps, and named moments (with element boxes) on the same clock. */
const createCapture = async (page) => {
  const cdp = await page.createCDPSession();
  const clips = [];
  let clip = null;
  cdp.on('Page.screencastFrame', ({ data, metadata, sessionId }) => {
    if (clip) {
      const file = `${clip.name}-${String(clip.frames.length).padStart(5, '0')}.jpg`;
      writeFileSync(join(FRAMES, file), Buffer.from(data, 'base64'));
      clip.frames.push({ t: metadata.timestamp ?? Date.now() / 1000, file });
    }
    cdp.send('Page.screencastFrameAck', { sessionId }).catch(() => undefined);
  });
  const rectOf = async (handle) => {
    const box = handle && (await handle.boundingBox());
    return box && { x: box.x, y: box.y, width: box.width, height: box.height };
  };
  return {
    clips,
    async start(name, url) {
      clip = { name, url, frames: [], marks: {} };
      clips.push(clip);
      await cdp.send('Page.startScreencast', {
        format: 'jpeg',
        quality: 95,
        maxWidth: VIEWPORT.width * VIEWPORT.deviceScaleFactor,
        maxHeight: VIEWPORT.height * VIEWPORT.deviceScaleFactor,
        everyNthFrame: 1,
      });
      // Nudge a repaint so the clip has a first frame even if nothing moves yet.
      await page.evaluate(() => document.body.style.setProperty('outline', '0px solid transparent'));
      await wait(150);
    },
    async stop() {
      await cdp.send('Page.stopScreencast');
      clip = null;
    },
    async mark(name, ...handles) {
      const rects = [];
      for (const handle of handles) rects.push(await rectOf(handle));
      clip.marks[name] = { t: Date.now() / 1000, rects: rects.filter(Boolean) };
    },
  };
};

const capture = async () => {
  const browser = await puppeteer.launch({
    executablePath: findChrome(),
    headless: true,
    acceptInsecureCerts: true,
    defaultViewport: VIEWPORT,
    // Without the flag the screencast stays at 1x even with a 2x viewport; zoomed footage then looks soft.
    args: [`--window-size=${VIEWPORT.width},${VIEWPORT.height}`, `--force-device-scale-factor=${VIEWPORT.deviceScaleFactor}`, '--hide-scrollbars'],
  });
  const page = await browser.newPage();
  await page.evaluateOnNewDocument(CURSOR);
  // Light theme throughout, to match the inbox.
  await page.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: 'light' }]);
  await page.evaluateOnNewDocument(() => localStorage.setItem('STRAPI_THEME', 'light'));

  let pointer = { x: 900, y: 560 };
  const moveTo = async (x, y, steps = 34) => {
    await page.mouse.move(x, y, { steps });
    pointer = { x, y };
  };
  const centre = async (handle) => {
    const box = await handle.boundingBox();
    return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  };
  const clickOn = async (handle) => {
    const { x, y } = await centre(handle);
    await moveTo(x, y);
    await wait(280);
    await page.mouse.click(x, y);
  };

  // Sign in before recording.
  await page.goto(`${STRAPI}/admin/auth/login`, { waitUntil: 'networkidle2' });
  await page.locator('input[name="email"]').fill(ADMIN.email);
  await page.locator('input[name="password"]').fill(ADMIN.password);
  await Promise.all([page.waitForNavigation({ waitUntil: 'networkidle2' }), page.locator('button[type="submit"]').click()]);

  const cap = await createCapture(page);

  // Clip 1: Settings > Email
  await page.goto(`${STRAPI}/admin/settings/email`, { waitUntil: 'networkidle2' });
  await page.waitForSelector('input[name="test-address"]');
  await page.mouse.move(pointer.x, pointer.y);
  await cap.start('admin', `localhost:${PORT}/admin/settings/email`);
  await wait(900);
  const provider = await page.waitForSelector('::-p-text(strapi-provider-email-azure-acs)');
  const verify = await page.$('::-p-text(Test connection)');
  if (!verify) throw new Error('No Test connection button: the demo needs Strapi 5.5x or later.');
  await cap.mark('ready');
  await cap.mark('provider', provider, verify);
  const p = await centre(provider);
  await moveTo(p.x + 30, p.y + 4);
  await wait(800);
  await cap.mark('verify-click', verify);
  await clickOn(verify);
  const connected = await page.waitForSelector('::-p-text(Connected)', { timeout: 15000 });
  await cap.mark('connected', connected);
  await wait(2300);

  const input = await page.$('input[name="test-address"]');
  await page.evaluate((el) => el.scrollIntoView({ behavior: 'smooth', block: 'center' }), input);
  await wait(1000);
  const section = await page.$('::-p-text(Test email delivery)');
  const submit = await page.$('button[type="submit"]');
  await cap.mark('test-section', section, input, submit);
  await clickOn(input);
  await cap.mark('type');
  await page.keyboard.type(RECIPIENT, { delay: 70 });
  await wait(450);
  await cap.mark('send-click', submit);
  await clickOn(submit);
  const toast = await page.waitForSelector('::-p-text(Email test succeeded)', { timeout: 20000 });
  await cap.mark('toast', toast, input, submit);
  await wait(2600);
  await cap.mark('end');
  await cap.stop();

  // Clip 2: the inbox
  await page.goto(INBOX, { waitUntil: 'networkidle2' });
  await page.mouse.move(pointer.x, pointer.y);
  const first = await page.waitForSelector('li[data-id]');
  await cap.start('inbox', 'localhost:8443/inbox');
  await wait(600);
  await cap.mark('ready');
  await cap.mark('open-click', first);
  await clickOn(first);
  await page.waitForSelector('.badges');
  await wait(300);
  await cap.mark('opened', await page.$('section h2'), await page.$('section dl'), await page.$('.badges'));
  const badge = await page.$('.badge');
  const b = await centre(badge);
  await moveTo(b.x + 70, b.y + 34, 26);
  await wait(3400);
  await cap.mark('end');
  await cap.stop();

  await browser.close();
  return { viewport: VIEWPORT, clips: cap.clips };
};

const run = async () => {
  rmSync(FRAMES, { recursive: true, force: true });
  mkdirSync(FRAMES, { recursive: true });

  console.log('Starting the ACS stand-in and Strapi…');
  const standIn = await startStandIn();
  await startStrapi(standIn);
  await ensureAdmin();

  console.log('Capturing…');
  const timeline = await capture();
  writeFileSync(join(OUT, 'timeline.json'), JSON.stringify(timeline, null, 2));
  cleanup();
  timeline.clips.forEach((c) => console.log(`  ${c.name}: ${c.frames.length} frames`));

  await compose();
};

run()
  .then(() => process.exit(0))
  .catch((error) => {
    console.error(error);
    process.exit(1);
  });
