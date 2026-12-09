// A local stand-in for the Azure Communication Services Email REST API, for demos and offline tries.
// It speaks the same protocol as ACS (POST /emails:send, then polling the operation), checks the
// HMAC signature the provider's Azure SDK puts on every request, and shows what arrived in an inbox
// page at https://localhost:8443/inbox. It never sends real email.
//
//   npm run acs:stand-in
//
// Then start Strapi with the two lines it prints (connection string and NODE_EXTRA_CA_CERTS).

import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:https';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import selfsigned from 'selfsigned';

const PORT = Number(process.env.ACS_STAND_IN_PORT ?? 8443);
const ORIGIN = `https://localhost:${PORT}`;
const OUT = join(dirname(fileURLToPath(import.meta.url)), '.out');
const ACCESS_KEY = process.env.ACS_STAND_IN_KEY ?? randomBytes(32).toString('base64');

const generated = await selfsigned.generate([{ name: 'commonName', value: 'localhost' }], {
  keySize: 2048,
  notAfterDate: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
  algorithm: 'sha256',
  extensions: [
    { name: 'basicConstraints', cA: true },
    { name: 'subjectAltName', altNames: [{ type: 2, value: 'localhost' }, { type: 7, ip: '127.0.0.1' }] },
  ],
});
mkdirSync(OUT, { recursive: true });
const caFile = join(OUT, 'stand-in-cert.pem');
writeFileSync(caFile, generated.cert);

/** @type {Array<Record<string, any>>} */
const inbox = [];
const operations = new Map();

/** The ACS scheme: HMAC-SHA256 over "VERB\npath?query\ndate;host;content-hash". */
const verifySignature = (req, body) => {
  const auth = String(req.headers.authorization ?? '');
  const match = /^HMAC-SHA256 SignedHeaders=([^&]+)&Signature=(.+)$/.exec(auth);
  if (!match) return false;
  const contentHash = createHash('sha256').update(body).digest('base64');
  if (contentHash !== req.headers['x-ms-content-sha256']) return false;
  const values = match[1].split(';').map((name) => (name === 'host' ? req.headers.host : req.headers[name]));
  const toSign = `${req.method}\n${req.url}\n${values.join(';')}`;
  const expected = createHmac('sha256', Buffer.from(ACCESS_KEY, 'base64')).update(toSign).digest();
  const given = Buffer.from(match[2], 'base64');
  return given.length === expected.length && timingSafeEqual(given, expected);
};

const json = (res, status, payload, headers = {}) => {
  res.writeHead(status, { 'Content-Type': 'application/json', ...headers });
  res.end(JSON.stringify(payload));
};

const readBody = (req) =>
  new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });

const server = createServer({ key: generated.private, cert: generated.cert }, async (req, res) => {
  const url = new URL(req.url, ORIGIN);
  const body = await readBody(req);

  if (req.method === 'POST' && url.pathname === '/emails:send') {
    if (!verifySignature(req, body)) {
      return json(res, 401, { error: { code: 'Denied', message: 'Denied by the stand-in: invalid HMAC signature.' } });
    }
    const message = JSON.parse(body.toString('utf8'));
    const id = String(req.headers['operation-id'] ?? randomBytes(16).toString('hex'));
    operations.set(id, 'Running');
    inbox.unshift({
      id,
      receivedAt: new Date().toISOString(),
      signed: true,
      from: message.senderAddress,
      to: (message.recipients?.to ?? []).map((r) => r.address),
      cc: (message.recipients?.cc ?? []).map((r) => r.address),
      replyTo: (message.replyTo ?? []).map((r) => r.address),
      subject: message.content?.subject ?? '',
      text: message.content?.plainText ?? '',
      html: message.content?.html ?? '',
      attachments: (message.attachments ?? []).map((a) => ({ name: a.name, contentType: a.contentType })),
      trackingOff: message.userEngagementTrackingDisabled === true,
    });
    return json(
      res,
      202,
      { id, status: 'Running' },
      { 'Operation-Location': `${ORIGIN}/emails/operations/${id}?api-version=2025-09-01`, 'Retry-After': '1' }
    );
  }

  const operation = /^\/emails\/operations\/([^/]+)$/.exec(url.pathname);
  if (req.method === 'GET' && operation) {
    // Same order as ACS: credentials first, then the id. This is what verify() relies on.
    if (!verifySignature(req, body)) {
      return json(res, 401, { error: { code: 'Denied', message: 'Denied by the stand-in: invalid HMAC signature.' } });
    }
    if (!/^[0-9a-f-]{36}$/i.test(operation[1])) {
      return json(res, 400, { error: { code: 'InvalidOperationId', message: 'The given operation ID is not a valid GUID.' } });
    }
    if (!operations.has(operation[1])) return json(res, 404, { error: { code: 'NotFound', message: 'Unknown operation' } });
    operations.set(operation[1], 'Succeeded');
    return json(res, 200, { id: operation[1], status: 'Succeeded' });
  }

  if (req.method === 'GET' && url.pathname === '/inbox.json') return json(res, 200, inbox);
  if (req.method === 'GET' && (url.pathname === '/inbox' || url.pathname === '/')) {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    return res.end(INBOX_PAGE);
  }
  json(res, 404, { error: { code: 'NotFound', message: 'Not part of the stand-in' } });
});

server.listen(PORT, () => {
  console.log(`ACS stand-in listening on ${ORIGIN}  (inbox: ${ORIGIN}/inbox)\n`);
  console.log('Start Strapi with:');
  console.log(`  ACS_CONNECTION_STRING=endpoint=${ORIGIN}/;accesskey=${ACCESS_KEY}`);
  console.log(`  NODE_EXTRA_CA_CERTS=${caFile}`);
});

const INBOX_PAGE = /* html */ `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>Inbox · ACS stand-in</title>
<style>
  :root { --line:#e6e6ef; --muted:#6b6b80; --accent:#4945ff; }
  * { box-sizing:border-box; }
  body { margin:0; font:14px/1.45 -apple-system, "Segoe UI", Roboto, Helvetica, Arial, sans-serif; color:#212134; background:#f6f6f9; }
  header { display:flex; align-items:center; gap:10px; padding:14px 22px; background:#fff; border-bottom:1px solid var(--line); }
  header b { font-size:16px; }
  header span { color:var(--muted); font-size:13px; }
  .dot { width:10px; height:10px; border-radius:50%; background:#0c75af; box-shadow:0 0 0 3px #e3f0f7; }
  main { display:grid; grid-template-columns:360px 1fr; height:calc(100vh - 53px); }
  ul { list-style:none; margin:0; padding:0; overflow:auto; background:#fff; border-right:1px solid var(--line); }
  li { padding:14px 18px; border-bottom:1px solid var(--line); cursor:pointer; }
  li.active { background:#f0f0ff; box-shadow:inset 3px 0 0 var(--accent); }
  li.fresh { animation:fresh 1.6s ease-out; }
  @keyframes fresh { from { background:#e9e9ff; } to { background:transparent; } }
  li .from { font-weight:600; }
  li .subject { margin-top:2px; }
  li .time { float:right; color:var(--muted); font-size:12px; }
  .empty { padding:40px 18px; color:var(--muted); text-align:center; }
  section { overflow:auto; padding:26px 32px; }
  h2 { margin:0 0 14px; font-size:20px; font-weight:600; }
  dl { display:grid; grid-template-columns:90px 1fr; gap:4px 12px; margin:0 0 16px; font-size:13px; }
  dt { color:var(--muted); }
  dd { margin:0; }
  .badges { display:flex; gap:8px; margin:0 0 18px; flex-wrap:wrap; }
  .badge { font-size:12px; padding:3px 9px; border-radius:4px; background:#eafbe7; color:#2f6846; border:1px solid #c6f0c2; }
  .body { background:#fff; border:1px solid var(--line); border-radius:6px; padding:18px; white-space:pre-wrap; }
  iframe { width:100%; min-height:420px; border:1px solid var(--line); border-radius:6px; background:#fff; }
</style>
</head>
<body>
<header><div class="dot"></div><b>Inbox</b><span>Azure Communication Services · local stand-in</span></header>
<main>
  <ul id="list"><li class="empty">Waiting for email…</li></ul>
  <section id="view"></section>
</main>
<script>
  let messages = [];
  let selected = null;
  const seen = new Set();
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[c]));
  const time = (iso) => new Date(iso).toLocaleTimeString([], { hour:'2-digit', minute:'2-digit', second:'2-digit' });

  function show(id) {
    selected = id;
    const m = messages.find((x) => x.id === id);
    document.querySelectorAll('li[data-id]').forEach((li) => li.classList.toggle('active', li.dataset.id === id));
    if (!m) return;
    const view = document.getElementById('view');
    view.innerHTML =
      '<h2>' + esc(m.subject) + '</h2>' +
      '<dl><dt>From</dt><dd>' + esc(m.from) + '</dd><dt>To</dt><dd>' + esc(m.to.join(', ')) + '</dd>' +
      (m.replyTo.length ? '<dt>Reply-To</dt><dd>' + esc(m.replyTo.join(', ')) + '</dd>' : '') +
      '<dt>Received</dt><dd>' + esc(time(m.receivedAt)) + '</dd></dl>' +
      '<div class="badges"><span class="badge">✓ HMAC signature verified</span>' +
      (m.trackingOff ? '<span class="badge">✓ Open and click tracking off</span>' : '') +
      (m.attachments.length ? '<span class="badge">' + m.attachments.length + ' attachment(s)</span>' : '') + '</div>' +
      (m.html ? '<iframe sandbox="" id="frame"></iframe>' : '<div class="body">' + esc(m.text) + '</div>');
    if (m.html) document.getElementById('frame').srcdoc = m.html;
  }

  async function refresh() {
    let latest;
    try {
      latest = await (await fetch('/inbox.json')).json();
    } catch { return; }
    // Re-render only when something arrived, so the list does not flicker or lose clicks.
    if (!latest.length || latest.length === messages.length) return;
    messages = latest;
    const list = document.getElementById('list');
    list.innerHTML = messages.map((m) =>
      '<li data-id="' + esc(m.id) + '" class="' + (seen.has(m.id) ? '' : 'fresh') + '">' +
      '<span class="time">' + esc(time(m.receivedAt)) + '</span>' +
      '<div class="from">' + esc(m.from) + '</div><div class="subject">' + esc(m.subject) + '</div></li>').join('');
    messages.forEach((m) => seen.add(m.id));
    list.querySelectorAll('li[data-id]').forEach((li) => li.addEventListener('click', () => show(li.dataset.id)));
    if (selected) document.querySelector('li[data-id="' + selected + '"]')?.classList.add('active');
  }
  refresh();
  setInterval(refresh, 1000);
</script>
</body>
</html>`;
