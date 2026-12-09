export const PACKAGE_NAME = 'strapi-provider-email-azure-acs';

const MAX_MESSAGE_LENGTH = 500;

/** Thrown at startup when `providerOptions` or `settings` are wrong. Never quotes secret values. */
export class ConfigError extends Error {
  constructor(message: string) {
    super(`[${PACKAGE_NAME}] ${message}`);
    this.name = 'ConfigError';
  }
}

export type EmailErrorCode =
  /** The message was refused before anything was sent. */
  | 'INVALID_MESSAGE'
  /** ACS refused the request or reported that the send failed. */
  | 'SEND_FAILED'
  /** No answer in time. ACS may still deliver the message. */
  | 'TIMEOUT'
  /** `verify()` could not reach ACS, or ACS refused the credentials. */
  | 'CONNECTION_FAILED';

export interface EmailErrorDetails {
  /** HTTP status from ACS, when there was one. */
  statusCode?: number;
  /** Error code from ACS, e.g. `InvalidSenderUserName`. */
  azureCode?: string;
  /** Operation id sent to ACS, for its logs. */
  operationId?: string;
}

/**
 * Thrown by `send()`. The message is cleaned of access keys, signatures and the local part of
 * email addresses, and the original Azure error (which holds the signed request) is not attached.
 */
export class EmailError extends Error {
  readonly code: EmailErrorCode;
  readonly details: EmailErrorDetails;

  constructor(code: EmailErrorCode, message: string, details: EmailErrorDetails = {}) {
    super(`[${PACKAGE_NAME}] ${redact(message)}`);
    this.name = 'EmailError';
    this.code = code;
    this.details = details;
  }
}

/** Hides `j***@example.com` style: keeps the first character and the domain. */
const maskAddress = (_match: string, first: string, domain: string) => `${first}***@${domain}`;

/** Removes secrets and personal data from text that may end up in logs or API responses. */
export const redact = (value: unknown): string =>
  String(value ?? '')
    // Bounded first, so the patterns below never run on unbounded input.
    .slice(0, MAX_MESSAGE_LENGTH * 8)
    .replace(/accesskey=[^;\s"'&]*/gi, 'accesskey=<redacted>')
    .replace(/\b(sig|signature|key|secret|token|password|client_secret)=[^;\s"'&]+/gi, '$1=<redacted>')
    .replace(/\b(authorization|x-ms-content-sha256)(["']?\s*[:=]\s*["']?)[^"',;\n]+/gi, '$1$2<redacted>')
    .replace(/(?<![\w.+-])([\w.+-])[\w.+-]*@([\w-]+(?:\.[\w-]+)+)/g, maskAddress)
    .replace(/[\r\n\t]+/g, ' ')
    .slice(0, MAX_MESSAGE_LENGTH);
