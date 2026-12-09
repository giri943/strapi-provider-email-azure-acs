import { createServer, type Server } from 'node:https';
import type { AddressInfo } from 'node:net';
import selfsigned from 'selfsigned';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { EmailError, init } from '../src';

const KEY = 'c2VjcmV0LWtleS10aGF0LW11c3Qtbm90LWxlYWsxMjM0NTY3ODkw';
const settings = { defaultFrom: 'DoNotReply@example.com' };

let server: Server;
let endpoint: string;
let nextStatus = 400;
const seen: Array<{ method?: string; url?: string; authorization?: string }> = [];

beforeAll(async () => {
  // The test server's certificate is self-signed.
  process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0';
  const pems = await selfsigned.generate([{ name: 'commonName', value: 'localhost' }], { keySize: 2048 });
  server = createServer({ key: pems.private, cert: pems.cert }, (req, res) => {
    seen.push({ method: req.method, url: req.url, authorization: req.headers.authorization });
    res.writeHead(nextStatus, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: { code: 'NotFound', message: 'Operation not found' } }));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  endpoint = `https://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
  delete process.env.NODE_TLS_REJECT_UNAUTHORIZED;
});

const provider = () => init({ connectionString: `endpoint=${endpoint}/;accesskey=${KEY}` }, settings);

describe('verify', () => {
  it.each([400, 404, 200])('treats %i after a signed GET as connected', async (status) => {
    nextStatus = status;
    seen.length = 0;
    await expect(provider().verify()).resolves.toBeUndefined();
    expect(seen).toHaveLength(1);
    expect(seen[0].method).toBe('GET');
    expect(seen[0].url).toMatch(/^\/emails\/operations\/connection-check\?api-version=/);
    expect(seen[0].authorization).toMatch(/^HMAC-SHA256 SignedHeaders=x-ms-date;host;x-ms-content-sha256&Signature=/);
  });

  it.each([401, 403])('reports refused credentials on %i without the key', async (status) => {
    nextStatus = status;
    const error = (await provider().verify().catch((e) => e)) as EmailError;
    expect(error).toBeInstanceOf(EmailError);
    expect(error.code).toBe('CONNECTION_FAILED');
    expect(error.details.statusCode).toBe(status);
    expect(error.message).toMatch(/refused the credentials/);
    expect(error.message).not.toContain(KEY);
  });

  it.each([
    [503, /HTTP 503/],
    [504, /HTTP 504/],
    [429, /rate limiting/],
    [302, /HTTP 302/],
  ])('reports HTTP %i as a failure', async (status, message) => {
    nextStatus = status;
    const error = (await provider().verify().catch((e) => e)) as EmailError;
    expect(error.code).toBe('CONNECTION_FAILED');
    expect(error.message).toMatch(message);
  });

  it('reports an unreachable endpoint', async () => {
    const p = init({ connectionString: `endpoint=https://127.0.0.1:1/;accesskey=${KEY}` }, settings);
    const error = (await p.verify().catch((e) => e)) as EmailError;
    expect(error.code).toBe('CONNECTION_FAILED');
    expect(error.message).toMatch(/Could not reach ACS/);
  });
});

describe('getCapabilities', () => {
  it('describes the ACS host, TLS and auth type for the Settings page', () => {
    expect(provider().getCapabilities()).toEqual({
      transport: { host: '127.0.0.1', port: Number(new URL(endpoint).port), secure: true },
      auth: { type: 'Access key (connection string)' },
      features: ['requireTLS'],
    });
    const mi = init({ auth: { type: 'managedIdentity', endpoint: 'https://acs.example.com' } }, settings);
    expect(mi.getCapabilities()).toMatchObject({ transport: { host: 'acs.example.com', port: 443 }, auth: { type: 'Managed identity' } });
  }, 30_000);
});
