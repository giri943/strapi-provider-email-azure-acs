import type { TokenCredential } from '@azure/core-auth';

/** How the provider signs in to Azure Communication Services. */
export type AuthOptions =
  | { type: 'connectionString'; connectionString: string }
  | { type: 'accessKey'; endpoint: string; accessKey: string }
  | { type: 'managedIdentity'; endpoint: string; clientId?: string }
  | { type: 'workloadIdentity'; endpoint: string; clientId?: string; tenantId?: string }
  | { type: 'servicePrincipal'; endpoint: string; tenantId: string; clientId: string; clientSecret: string }
  | { type: 'defaultAzureCredential'; endpoint: string; managedIdentityClientId?: string }
  | { type: 'tokenCredential'; endpoint: string; credential: TokenCredential };

export type AuthType = AuthOptions['type'];

/** `providerOptions` in `config/plugins`. */
export interface ProviderOptions {
  /** Shorthand for `auth: { type: 'connectionString', connectionString }`. */
  connectionString?: string;
  auth?: AuthOptions;
  /** Senders `from` may use. `settings.defaultFrom` is always allowed. Empty: any sender (ACS still requires a verified domain). */
  allowedSenders?: string[];
  /** Ask ACS not to track opens and clicks. Default `true`. */
  disableUserEngagementTracking?: boolean;
  /** Wait until ACS accepts the message (`true`, default) or return as soon as it is queued. */
  waitUntilDone?: boolean;
  /** Give up after this many milliseconds. Default 60000. */
  sendTimeoutMs?: number;
  /** How often to check the send status, in milliseconds. Default 1000. */
  pollIntervalMs?: number;
  /** HTTP retries for network errors, 429 and 5xx, done by the Azure SDK. Default 3. */
  maxRetries?: number;
  /** Most recipients across to, cc and bcc. Default 50, the ACS limit. */
  maxRecipients?: number;
  /** Largest request in bytes, attachments included. Default 10 MB, the ACS limit. */
  maxMessageBytes?: number;
}

/** `settings` in `config/plugins`. */
export interface ProviderSettings {
  /** Sender used when `from` is not given. Must belong to a domain verified in ACS. */
  defaultFrom: string;
  /** Reply-to used when `replyTo` is not given. */
  defaultReplyTo?: AddressInput;
}

export interface EmailAddress {
  address: string;
  displayName?: string;
}

/** `"a@b.com"`, `"Name <a@b.com>"`, a comma-separated list, `{ address, displayName }`, `{ email, name }`, or an array of these. */
export type AddressInput =
  | string
  | { address?: string; email?: string; displayName?: string; name?: string }
  | Array<string | { address?: string; email?: string; displayName?: string; name?: string }>;

/** Either the ACS shape or the Strapi / nodemailer shape. Files are never read from a path or URL. */
export interface AttachmentInput {
  /** ACS shape. */
  name?: string;
  contentInBase64?: string;
  /** Nodemailer shape. */
  filename?: string;
  content?: Buffer | Uint8Array | string;
  /** Encoding of a string `content`. Default `utf8`. */
  encoding?: 'base64' | 'utf8' | 'utf-8' | 'binary' | 'latin1' | 'ascii' | 'hex';
  contentType?: string;
  /** Inline image id, referenced as `cid:<id>` in the HTML. */
  contentId?: string;
  cid?: string;
  /** Not supported: rejected so a caller cannot make the server read a file or fetch a URL. */
  path?: unknown;
  href?: unknown;
}

/** What `strapi.plugin('email').service('email').send()` passes to the provider. */
export interface SendOptions {
  from?: AddressInput;
  to: AddressInput;
  cc?: AddressInput;
  bcc?: AddressInput;
  replyTo?: AddressInput;
  subject: string;
  text?: string;
  html?: string;
  attachments?: AttachmentInput[];
  headers?: Record<string, string>;
  disableUserEngagementTracking?: boolean;
}

export interface SendResult {
  /** ACS operation id. Use it to find the message in ACS logs. */
  messageId: string;
  /** `Succeeded`, or `Running` when `waitUntilDone` is `false`. */
  status: string;
}

export interface ProviderCapabilities {
  transport: { host: string; port: number; secure: boolean };
  auth: { type: string };
  features: string[];
}

export interface EmailProvider {
  send(options: SendOptions): Promise<SendResult>;
  /** Checks ACS is reachable and accepts the credentials, without sending. Used by Settings > Email > Test connection. */
  verify(): Promise<void>;
  /** Shown under "Provider capabilities" in Settings > Email. */
  getCapabilities(): ProviderCapabilities;
}
