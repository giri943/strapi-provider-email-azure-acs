import type { TokenCredential } from '@azure/core-auth';
import { AddressError, parseAddresses, parseSingleAddress } from './address';
import { ConfigError } from './errors';
import type { AuthOptions, AuthType, EmailAddress, ProviderOptions, ProviderSettings } from './types';

export interface ResolvedOptions {
  auth: AuthOptions;
  allowedSenders: Set<string>;
  disableUserEngagementTracking: boolean;
  waitUntilDone: boolean;
  sendTimeoutMs: number;
  pollIntervalMs: number;
  maxRetries: number;
  maxRecipients: number;
  maxMessageBytes: number;
}

export interface ResolvedSettings {
  defaultFrom: EmailAddress;
  defaultReplyTo: EmailAddress[];
}

const ACS_MAX_RECIPIENTS = 50;
const ACS_MAX_MESSAGE_BYTES = 10 * 1024 * 1024;

const REQUIRED_AUTH_FIELDS: Record<AuthType, string[]> = {
  connectionString: ['connectionString'],
  accessKey: ['endpoint', 'accessKey'],
  managedIdentity: ['endpoint'],
  workloadIdentity: ['endpoint'],
  servicePrincipal: ['endpoint', 'tenantId', 'clientId', 'clientSecret'],
  defaultAzureCredential: ['endpoint'],
  tokenCredential: ['endpoint', 'credential'],
};

const text = (value: unknown): string | undefined => {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed === '' ? undefined : trimmed;
};

const toBool = (value: unknown, fallback: boolean, field: string): boolean => {
  if (value === undefined || value === null || value === '') return fallback;
  if (typeof value === 'boolean') return value;
  const normalised = String(value).trim().toLowerCase();
  if (normalised === 'true') return true;
  if (normalised === 'false') return false;
  throw new ConfigError(`"${field}" must be true or false.`);
};

const toInt = (value: unknown, fallback: number, field: string, min: number, max: number): number => {
  if (value === undefined || value === null || value === '') return fallback;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < min || parsed > max) {
    throw new ConfigError(`"${field}" must be a whole number from ${min} to ${max}.`);
  }
  return parsed;
};

/** Only https, no credentials or query in the URL. The value itself is not secret, so it may be quoted. */
const checkEndpoint = (value: string, field: string): string => {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new ConfigError(`"${field}" is not a valid URL.`);
  }
  if (url.protocol !== 'https:') throw new ConfigError(`"${field}" must use https.`);
  if (url.username || url.password || url.search || url.hash) {
    throw new ConfigError(`"${field}" must be a plain https URL such as https://<resource>.communication.azure.com.`);
  }
  return url.origin;
};

/**
 * Accepts the connection string as copied from the Azure portal. Adds a missing `endpoint=`
 * and checks both parts are there. Error messages never include the string itself.
 */
const normaliseConnectionString = (value: string): string => {
  const raw = /^https:\/\//i.test(value) ? `endpoint=${value}` : value;
  const parts = new Map<string, string>();
  for (const segment of raw.split(';')) {
    const index = segment.indexOf('=');
    if (index <= 0) continue;
    parts.set(segment.slice(0, index).trim().toLowerCase(), segment.slice(index + 1).trim());
  }
  const endpoint = parts.get('endpoint');
  const accessKey = parts.get('accesskey');
  if (!endpoint || !accessKey) {
    throw new ConfigError(
      'The connection string must look like "endpoint=https://<resource>.communication.azure.com/;accesskey=<key>". Copy it from the ACS resource > Keys in the Azure portal.'
    );
  }
  return `endpoint=${checkEndpoint(endpoint, 'connectionString endpoint')}/;accesskey=${accessKey}`;
};

const isTokenCredential = (value: unknown): value is TokenCredential =>
  Boolean(value) && typeof (value as TokenCredential).getToken === 'function';

const resolveAuth = (options: ProviderOptions): AuthOptions => {
  const shorthand = options.connectionString;
  if (shorthand !== undefined && options.auth !== undefined) {
    throw new ConfigError('Set either "connectionString" or "auth", not both.');
  }
  if (shorthand !== undefined) {
    const value = text(shorthand);
    if (!value) throw new ConfigError('"connectionString" is empty. Is the environment variable set?');
    return { type: 'connectionString', connectionString: normaliseConnectionString(value) };
  }

  const raw = options.auth as unknown;
  if (!raw || typeof raw !== 'object') {
    throw new ConfigError(
      `Set "connectionString", or "auth" with one of these types: ${Object.keys(REQUIRED_AUTH_FIELDS).join(', ')}.`
    );
  }
  const auth = { ...(raw as Record<string, unknown>) };
  const type = text(auth.type) as AuthType | undefined;
  if (!type || !(type in REQUIRED_AUTH_FIELDS)) {
    throw new ConfigError(`Unknown auth type. Supported types: ${Object.keys(REQUIRED_AUTH_FIELDS).join(', ')}.`);
  }
  auth.type = type;
  for (const [key, value] of Object.entries(auth)) {
    if (typeof value === 'string') auth[key] = text(value);
  }
  const missing = REQUIRED_AUTH_FIELDS[type].filter((field) => !auth[field]);
  if (missing.length) {
    throw new ConfigError(`auth type "${type}" requires: ${missing.map((field) => `auth.${field}`).join(', ')}.`);
  }
  if (type === 'connectionString') auth.connectionString = normaliseConnectionString(auth.connectionString as string);
  else auth.endpoint = checkEndpoint(auth.endpoint as string, 'auth.endpoint');
  if (type === 'tokenCredential' && !isTokenCredential(auth.credential)) {
    throw new ConfigError('auth.credential must be a TokenCredential, e.g. from @azure/identity.');
  }
  return auth as unknown as AuthOptions;
};

export const resolveOptions = (raw: unknown): ResolvedOptions => {
  if (!raw || typeof raw !== 'object') {
    throw new ConfigError('providerOptions are required, e.g. { connectionString: env("ACS_CONNECTION_STRING") }.');
  }
  const options = raw as ProviderOptions;

  const allowedSenders = new Set<string>();
  if (options.allowedSenders !== undefined) {
    if (!Array.isArray(options.allowedSenders)) throw new ConfigError('"allowedSenders" must be a list of addresses.');
    try {
      for (const sender of parseAddresses(options.allowedSenders, 'allowedSenders')) {
        allowedSenders.add(sender.address.toLowerCase());
      }
    } catch (error) {
      throw new ConfigError((error as Error).message);
    }
  }

  return {
    auth: resolveAuth(options),
    allowedSenders,
    disableUserEngagementTracking: toBool(options.disableUserEngagementTracking, true, 'disableUserEngagementTracking'),
    waitUntilDone: toBool(options.waitUntilDone, true, 'waitUntilDone'),
    sendTimeoutMs: toInt(options.sendTimeoutMs, 60_000, 'sendTimeoutMs', 1_000, 10 * 60_000),
    pollIntervalMs: toInt(options.pollIntervalMs, 1_000, 'pollIntervalMs', 100, 60_000),
    maxRetries: toInt(options.maxRetries, 3, 'maxRetries', 0, 10),
    maxRecipients: toInt(options.maxRecipients, ACS_MAX_RECIPIENTS, 'maxRecipients', 1, 1_000),
    maxMessageBytes: toInt(options.maxMessageBytes, ACS_MAX_MESSAGE_BYTES, 'maxMessageBytes', 1_024, 100 * 1024 * 1024),
  };
};

export const resolveSettings = (raw: unknown, options: ResolvedOptions): ResolvedSettings => {
  const settings = (raw && typeof raw === 'object' ? raw : {}) as Partial<ProviderSettings>;
  if (!text(settings.defaultFrom as string)) {
    throw new ConfigError('settings.defaultFrom is required: a sender address on a domain verified in ACS.');
  }
  try {
    const defaultFrom = parseSingleAddress(settings.defaultFrom, 'settings.defaultFrom');
    if (options.allowedSenders.size > 0) options.allowedSenders.add(defaultFrom.address.toLowerCase());
    return { defaultFrom, defaultReplyTo: parseAddresses(settings.defaultReplyTo, 'settings.defaultReplyTo') };
  } catch (error) {
    if (error instanceof AddressError) throw new ConfigError(error.message);
    throw error;
  }
};
