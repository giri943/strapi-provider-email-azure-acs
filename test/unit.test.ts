import { beforeEach, describe, expect, it, vi } from 'vitest';
import { CONNECTION_STRING, ENDPOINT, FAKE_KEY, FakeEmailClient, lastMessage, reset, state } from './helpers';

vi.mock('@azure/communication-email', () => ({ EmailClient: FakeEmailClient }));

import { isValidAddress, parseAddresses } from '../src/address';
import { resolveOptions, resolveSettings } from '../src/config';
import { ConfigError, EmailError, redact } from '../src/errors';
import { init } from '../src';
import type { SendOptions } from '../src';

const settings = { defaultFrom: 'DoNotReply@example.com' };
const provider = (options: Record<string, unknown> = {}, extraSettings: Record<string, unknown> = {}) =>
  init({ connectionString: CONNECTION_STRING, ...options } as any, { ...settings, ...extraSettings } as any);
const basic: SendOptions = { to: 'user@example.org', subject: 'Hello', text: 'Hi' };

const sendError = async (promise: Promise<unknown>): Promise<EmailError> => {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(EmailError);
    return error as EmailError;
  }
  throw new Error('expected send() to fail');
};

beforeEach(() => reset());

describe('config', () => {
  it('applies safe defaults', () => {
    expect(resolveOptions({ connectionString: CONNECTION_STRING })).toMatchObject({
      disableUserEngagementTracking: true,
      waitUntilDone: true,
      sendTimeoutMs: 60_000,
      maxRetries: 3,
      maxRecipients: 50,
      maxMessageBytes: 10 * 1024 * 1024,
    });
  });

  it('adds a missing "endpoint=" to a portal-copied connection string', () => {
    const o = resolveOptions({ connectionString: `${ENDPOINT}/;accesskey=${FAKE_KEY}` });
    expect(o.auth).toEqual({ type: 'connectionString', connectionString: CONNECTION_STRING });
  });

  it('accepts env-style strings for booleans and numbers', () => {
    const o = resolveOptions({
      connectionString: CONNECTION_STRING,
      waitUntilDone: 'false' as any,
      sendTimeoutMs: '5000' as any,
    });
    expect(o.waitUntilDone).toBe(false);
    expect(o.sendTimeoutMs).toBe(5000);
  });

  it.each([
    [undefined, /providerOptions are required/],
    [{}, /Set "connectionString", or "auth"/],
    [{ connectionString: '' }, /is empty/],
    [{ connectionString: '   ' }, /is empty/],
    [{ connectionString: `endpoint=${ENDPOINT}/` }, /must look like/],
    [{ connectionString: `accesskey=${FAKE_KEY}` }, /must look like/],
    [{ connectionString: `endpoint=http://acs.example.com/;accesskey=${FAKE_KEY}` }, /must use https/],
    [{ connectionString: CONNECTION_STRING, auth: { type: 'accessKey' } }, /not both/],
    [{ auth: { type: 'nope' } }, /Unknown auth type/],
    [{ auth: { type: 'accessKey', endpoint: ENDPOINT } }, /auth.accessKey/],
    [{ auth: { type: 'servicePrincipal', endpoint: ENDPOINT, tenantId: 't' } }, /auth.clientId, auth.clientSecret/],
    [{ auth: { type: 'managedIdentity', endpoint: 'https://user:pw@acs.example.com' } }, /plain https URL/],
    [{ auth: { type: 'tokenCredential', endpoint: ENDPOINT, credential: {} } }, /TokenCredential/],
    [{ connectionString: CONNECTION_STRING, sendTimeoutMs: 5 }, /sendTimeoutMs/],
    [{ connectionString: CONNECTION_STRING, maxRecipients: 0 }, /maxRecipients/],
    [{ connectionString: CONNECTION_STRING, waitUntilDone: 'yes' }, /waitUntilDone/],
    [{ connectionString: CONNECTION_STRING, allowedSenders: 'a@b.com' }, /allowedSenders/],
  ])('rejects invalid options %#', (raw, message) => {
    expect(() => resolveOptions(raw)).toThrow(ConfigError);
    expect(() => resolveOptions(raw)).toThrow(message);
  });

  it('never quotes the access key in a config error', () => {
    for (const raw of [
      { connectionString: `endpoint=http://acs.example.com/;accesskey=${FAKE_KEY}` },
      { connectionString: `accesskey=${FAKE_KEY}` },
      { connectionString: `garbage${FAKE_KEY}` },
    ]) {
      try {
        resolveOptions(raw);
        throw new Error('should have thrown');
      } catch (error) {
        expect((error as Error).message).not.toContain(FAKE_KEY);
      }
    }
  });

  it('requires a valid defaultFrom', () => {
    const o = resolveOptions({ connectionString: CONNECTION_STRING });
    expect(() => resolveSettings({}, o)).toThrow(/defaultFrom is required/);
    expect(() => resolveSettings({ defaultFrom: 'not-an-address' }, o)).toThrow(ConfigError);
    expect(() => resolveSettings({ defaultFrom: 'a@b.com, c@d.com' }, o)).toThrow(/exactly one/);
    expect(resolveSettings({ defaultFrom: 'Araya <noreply@example.com>' }, o).defaultFrom).toEqual({
      address: 'noreply@example.com',
      displayName: 'Araya',
    });
  });

  it('builds the client from each auth type', () => {
    provider();
    expect(state.captured[0].constructorArgs[0]).toBe(`${ENDPOINT}/`);
    expect((state.captured[0].constructorArgs[1] as { key: string }).key).toBe(FAKE_KEY);

    reset();
    init({ auth: { type: 'accessKey', endpoint: `${ENDPOINT}/`, accessKey: FAKE_KEY } }, settings);
    expect(state.captured[0].constructorArgs[0]).toBe(ENDPOINT);
    expect((state.captured[0].constructorArgs[1] as { key: string }).key).toBe(FAKE_KEY);

    reset();
    const credential = { getToken: vi.fn() };
    init({ auth: { type: 'tokenCredential', endpoint: ENDPOINT, credential } }, settings);
    expect(state.captured[0].constructorArgs[1]).toBe(credential);

    reset();
    init({ auth: { type: 'managedIdentity', endpoint: ENDPOINT, clientId: 'abc' } }, settings);
    expect(state.captured[0].constructorArgs[1]?.constructor.name).toBe('ManagedIdentityCredential');

    reset();
    init({ auth: { type: 'servicePrincipal', endpoint: ENDPOINT, tenantId: 't', clientId: 'c', clientSecret: 's' } }, settings);
    expect(state.captured[0].constructorArgs[1]?.constructor.name).toBe('ClientSecretCredential');

    reset();
    init({ auth: { type: 'defaultAzureCredential', endpoint: ENDPOINT } }, settings);
    expect(state.captured[0].constructorArgs[1]?.constructor.name).toBe('DefaultAzureCredential');
  }, 30_000);

  it('turns a credential that cannot be created into a ConfigError', () => {
    const previous = process.env.AZURE_FEDERATED_TOKEN_FILE;
    delete process.env.AZURE_FEDERATED_TOKEN_FILE;
    try {
      expect(() => init({ auth: { type: 'workloadIdentity', endpoint: ENDPOINT, clientId: 'c', tenantId: 't' } }, settings)).toThrow(
        /Could not set up workloadIdentity auth/
      );
    } finally {
      if (previous !== undefined) process.env.AZURE_FEDERATED_TOKEN_FILE = previous;
    }
  });

  it('passes retry and user agent options to the Azure SDK', () => {
    provider({ maxRetries: 5 });
    expect(state.captured[0].constructorArgs[2]).toMatchObject({
      retryOptions: { maxRetries: 5 },
      userAgentOptions: { userAgentPrefix: 'strapi-provider-email-azure-acs' },
    });
  });
});

describe('addresses', () => {
  it.each([
    'a@b.co',
    'first.last+tag@sub.example.com',
    "o'brien@example.ie",
    'x@xn--80ak6aa92e.com',
  ])('accepts %s', (address) => expect(isValidAddress(address)).toBe(true));

  it.each([
    '',
    'plain',
    '@example.com',
    'a@',
    'a@b',
    'a@@b.com',
    'a b@c.com',
    '.a@b.com',
    'a..b@c.com',
    'a@-b.com',
    'a@b.c',
    `${'a'.repeat(65)}@b.com`,
    `a@${'b'.repeat(250)}.com`,
  ])('rejects %j', (address) => expect(isValidAddress(address)).toBe(false));

  it('parses every supported shape and removes duplicates', () => {
    expect(
      parseAddresses(
        [
          'a@example.com',
          '"Doe, Jane" <jane@example.com>',
          { address: 'b@example.com', displayName: 'B' },
          { email: 'c@example.com', name: 'C' },
          'A@EXAMPLE.COM',
        ],
        'to'
      )
    ).toEqual([
      { address: 'a@example.com' },
      { address: 'jane@example.com', displayName: 'Doe, Jane' },
      { address: 'b@example.com', displayName: 'B' },
      { address: 'c@example.com', displayName: 'C' },
    ]);
    expect(parseAddresses('a@example.com, Bee <b@example.com>; c@example.com', 'to')).toHaveLength(3);
  });

  it.each([
    'victim@example.com\r\nBcc: attacker@evil.com',
    'Name\n <a@example.com>',
    { address: 'a@example.com', displayName: 'x\r\nBcc: y@evil.com' },
    { address: 'a@example.com\n' },
    'Name <a@example.com',
    42,
  ])('rejects header injection and malformed input %#', (input) => {
    expect(() => parseAddresses(input as any, 'to')).toThrow();
  });

  it('handles very long hostile input quickly', () => {
    const started = Date.now();
    expect(() => parseAddresses(`${'a'.repeat(50_000)}@`, 'to')).toThrow();
    expect(() => parseAddresses('<'.repeat(60_000), 'to')).toThrow();
    expect(() => parseAddresses('a'.repeat(100_000), 'to')).toThrow(/too long/);
    expect(Date.now() - started).toBeLessThan(1000);
  });
});

describe('message', () => {
  it('sends a basic message with safe defaults', async () => {
    const result = await provider().send(basic);
    expect(result.status).toBe('Succeeded');
    expect(result.messageId).toMatch(/^[0-9a-f-]{36}$/);
    expect(lastMessage()).toEqual({
      senderAddress: 'DoNotReply@example.com',
      content: { subject: 'Hello', plainText: 'Hi' },
      recipients: { to: [{ address: 'user@example.org' }] },
      disableUserEngagementTracking: true,
    });
  });

  it('maps html, cc, bcc, replyTo, headers and the per-message tracking flag', async () => {
    await provider({}, { defaultReplyTo: 'support@example.com' }).send({
      from: 'Sender <DoNotReply@example.com>',
      to: ['a@example.org'],
      cc: 'b@example.org',
      bcc: { address: 'c@example.org' },
      replyTo: 'reply@example.com',
      subject: 'Report',
      text: 'plain',
      html: '<p>html</p>',
      headers: { 'X-Campaign': 'q4', 'X-Priority': 1 as any },
      disableUserEngagementTracking: false,
    });
    expect(lastMessage()).toEqual({
      senderAddress: 'DoNotReply@example.com',
      content: { subject: 'Report', html: '<p>html</p>', plainText: 'plain' },
      recipients: {
        to: [{ address: 'a@example.org' }],
        cc: [{ address: 'b@example.org' }],
        bcc: [{ address: 'c@example.org' }],
      },
      replyTo: [{ address: 'reply@example.com' }],
      headers: { 'X-Campaign': 'q4', 'X-Priority': '1' },
      disableUserEngagementTracking: false,
    });
  });

  it('uses defaultReplyTo when replyTo is not given', async () => {
    await provider({}, { defaultReplyTo: 'support@example.com' }).send(basic);
    expect(lastMessage().replyTo).toEqual([{ address: 'support@example.com' }]);
  });

  it('accepts what Strapi core, the users-permissions plugin and the MFA plugin send', async () => {
    const p = provider();
    await p.send({ to: 'admin@example.org', subject: 'Strapi test mail to: admin@example.org', text: 'Great!' });
    await p.send({ to: 'admin@example.org', from: 'DoNotReply@example.com', replyTo: 'DoNotReply@example.com', subject: 'Reset password', html: '<p>link</p>', text: 'link' } as any);
    await p.send({ to: 'admin@example.org', subject: 'Your sign-in code', text: 'code 123456', html: '<p>123456</p>' });
    expect(state.sends).toBe(3);
  });

  it('folds line breaks in the subject instead of letting them start a header', async () => {
    await provider().send({ ...basic, subject: 'Hi\r\nBcc: attacker@evil.com' });
    expect(lastMessage().content.subject).toBe('Hi Bcc: attacker@evil.com');
  });

  it.each([
    [{ ...basic, to: undefined }, /At least one recipient/],
    [{ ...basic, subject: undefined }, /"subject" is required/],
    [{ ...basic, subject: '  ' }, /"subject" is empty/],
    [{ ...basic, text: undefined }, /Either "text" or "html"/],
    [{ ...basic, text: 5 }, /"text" must be text/],
    [{ ...basic, from: 'a@example.com, b@example.com' }, /exactly one/],
    [{ ...basic, to: 'x\r\nBcc: y@evil.com' }, /control characters/],
    [{ ...basic, headers: { From: 'ceo@example.com' } }, /set by ACS/],
    [{ ...basic, headers: { 'Bad Name': 'x' } }, /not valid/],
    [{ ...basic, headers: { 'X-Test': 'a\r\nBcc: y@evil.com' } }, /line breaks/],
    [{ ...basic, headers: ['x'] }, /must be an object/],
    [{ ...basic, attachments: 'x' }, /must be a list/],
  ])('refuses invalid input before calling ACS %#', async (input, message) => {
    const error = await sendError(provider().send(input as any));
    expect(error.code).toBe('INVALID_MESSAGE');
    expect(error.message).toMatch(message);
    expect(state.captured[0].message).toBeUndefined();
  });

  it('enforces the recipient limit across to, cc and bcc', async () => {
    const many = Array.from({ length: 30 }, (_, i) => `u${i}@example.org`);
    const error = await sendError(provider().send({ ...basic, to: many, cc: many.map((a) => `cc.${a}`) }));
    expect(error.message).toMatch(/Too many recipients: 60/);
    await expect(provider({ maxRecipients: 60 }).send({ ...basic, to: many, cc: many.map((a) => `cc.${a}`) })).resolves.toBeTruthy();
  });

  it('enforces allowedSenders, always allowing defaultFrom', async () => {
    const p = provider({ allowedSenders: ['alerts@example.com'] });
    await expect(p.send(basic)).resolves.toBeTruthy();
    await expect(p.send({ ...basic, from: 'alerts@example.com' })).resolves.toBeTruthy();
    const error = await sendError(p.send({ ...basic, from: 'ceo@example.com' }));
    expect(error.message).toMatch(/allowed senders/);
  });

  it('error messages mask recipient addresses', async () => {
    const error = await sendError(provider().send({ ...basic, to: 'john.smith@' }));
    expect(error.message).not.toContain('john.smith');
    const named = await sendError(provider().send({ ...basic, to: 'Jane Private <jane.private@nowhere' }));
    expect(named.message).not.toMatch(/jane/i);
  });
});

describe('attachments', () => {
  it('accepts the nodemailer and ACS shapes', async () => {
    await provider().send({
      ...basic,
      attachments: [
        { filename: 'resume.pdf', content: Buffer.from('%PDF-1.7'), contentType: 'application/pdf' },
        { filename: 'notes.txt', content: 'hello' },
        { filename: 'b64.bin', content: Buffer.from('raw').toString('base64'), encoding: 'base64' },
        { name: 'logo.png', contentType: 'image/png', contentInBase64: 'iVBORw0KGgo=', contentId: 'logo' },
        { filename: 'C:\\Users\\x\\..\\report.csv', content: new Uint8Array([97, 44, 98]), cid: 'r1' },
      ],
    });
    expect(lastMessage().attachments).toEqual([
      { name: 'resume.pdf', contentType: 'application/pdf', contentInBase64: Buffer.from('%PDF-1.7').toString('base64') },
      { name: 'notes.txt', contentType: 'text/plain', contentInBase64: Buffer.from('hello').toString('base64') },
      { name: 'b64.bin', contentType: 'application/octet-stream', contentInBase64: Buffer.from('raw').toString('base64') },
      { name: 'logo.png', contentType: 'image/png', contentInBase64: 'iVBORw0KGgo=', contentId: 'logo' },
      { name: 'report.csv', contentType: 'text/csv', contentInBase64: Buffer.from('a,b').toString('base64'), contentId: 'r1' },
    ]);
  });

  it.each([
    [{ filename: 'x.txt', path: '/etc/passwd' }, /"path" and "href" are not supported/],
    [{ filename: 'x.txt', href: 'http://169.254.169.254/latest/meta-data' }, /"path" and "href" are not supported/],
    [{ content: 'x' }, /needs a "filename"/],
    [{ filename: '..', content: 'x' }, /not valid/],
    [{ filename: 'a\r\n.txt', content: 'x' }, /control characters/],
    [{ filename: 'x.txt' }, /needs "content"/],
    [{ filename: 'x.txt', contentInBase64: 'not base64!' }, /not valid base64/],
    [{ filename: 'x.txt', content: '@@@', encoding: 'base64' }, /not valid base64/],
    [{ filename: 'x.txt', content: 'x', contentType: 'text/html\r\nX: y' }, /not a valid content type/],
    [{ filename: 'x.txt', content: 'x', contentId: 'a b' }, /contentId/],
  ])('rejects unsafe attachment %#', async (attachment, message) => {
    const error = await sendError(provider().send({ ...basic, attachments: [attachment as any] }));
    expect(error.code).toBe('INVALID_MESSAGE');
    expect(error.message).toMatch(message);
  });

  it('enforces the message size limit, attachments included', async () => {
    const error = await sendError(
      provider({ maxMessageBytes: 2048 }).send({ ...basic, attachments: [{ filename: 'big.bin', content: Buffer.alloc(4096) }] })
    );
    expect(error.message).toMatch(/limit is 2048/);
  });
});

describe('send', () => {
  it('passes its own operation id, timeout signal and poll interval to ACS', async () => {
    const result = await provider({ pollIntervalMs: 250 }).send(basic);
    const options = state.captured[0].sendOptions!;
    expect(options.operationId).toBe(result.messageId);
    expect(options.abortSignal).toBeInstanceOf(AbortSignal);
    expect(options.updateIntervalInMs).toBe(250);
  });

  it('returns at once when waitUntilDone is false', async () => {
    state.behaviour = { kind: 'hang' };
    await expect(provider({ waitUntilDone: false }).send(basic)).resolves.toMatchObject({ status: 'Running' });
  });

  it('reports a failed status as SEND_FAILED', async () => {
    state.behaviour = { kind: 'status', status: 'Failed', error: { code: 'EmailDroppedAllRecipientsSuppressed', message: 'dropped' } };
    const error = await sendError(provider().send(basic));
    expect(error.code).toBe('SEND_FAILED');
    expect(error.details.azureCode).toBe('EmailDroppedAllRecipientsSuppressed');
    expect(error.details.operationId).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('removes keys, signatures and the Azure error object from failures', async () => {
    const azureError = Object.assign(
      new Error(`Invalid connection string ${ENDPOINT}/;accesskey=${FAKE_KEY} for user.name@example.org Authorization: HMAC-SHA256 SignedHeaders=x&Signature=abc123`),
      { statusCode: 401, code: 'Denied', request: { headers: { authorization: 'HMAC secret' } } }
    );
    state.behaviour = { kind: 'throwOnBegin', error: azureError };
    const error = await sendError(provider().send(basic));
    expect(error.code).toBe('SEND_FAILED');
    expect(error.details).toMatchObject({ statusCode: 401, azureCode: 'Denied' });
    expect(error.message).not.toContain(FAKE_KEY);
    expect(error.message).not.toContain('user.name');
    expect(error.message).not.toContain('abc123');
    expect(error.message).toContain('accesskey=<redacted>');
    expect((error as any).cause).toBeUndefined();
    expect(JSON.stringify(error)).not.toContain('HMAC secret');
  });

  it('times out with TIMEOUT and says the message may still arrive', async () => {
    state.behaviour = { kind: 'hang' };
    const error = await sendError(provider({ sendTimeoutMs: 1000 }).send(basic));
    expect(error.code).toBe('TIMEOUT');
    expect(error.message).toMatch(/may still be delivered/);
  });

  it('wraps a polling failure', async () => {
    state.behaviour = { kind: 'throwOnPoll', error: new Error('service unavailable') };
    const error = await sendError(provider().send(basic));
    expect(error.code).toBe('SEND_FAILED');
    expect(error.message).toMatch(/service unavailable/);
  });
});

describe('redact', () => {
  it('cleans secrets and personal data and bounds the length', () => {
    const out = redact(`accesskey=${FAKE_KEY};sig=abcdef&token=xyz password=hunter2 jane.doe@example.com\r\nnext`);
    expect(out).not.toMatch(/abcdef|xyz|hunter2|jane\.doe|\r|\n/);
    expect(out).toContain('j***@example.com');
    expect(redact('x'.repeat(10_000))).toHaveLength(500);
  });
});
