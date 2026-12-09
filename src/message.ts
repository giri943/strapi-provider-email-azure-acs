import type { EmailAttachment, EmailMessage } from '@azure/communication-email';
import { basename } from 'node:path';
import { AddressError, parseAddresses, parseSingleAddress } from './address';
import type { ResolvedOptions, ResolvedSettings } from './config';
import { EmailError } from './errors';
import type { AttachmentInput, SendOptions } from './types';

const MAX_SUBJECT_LENGTH = 998;
const MAX_HEADERS = 50;
const MAX_HEADER_VALUE_LENGTH = 998;
const MAX_ATTACHMENT_NAME_LENGTH = 255;
const MAX_ATTACHMENTS = 100;

const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;
const HEADER_NAME = /^[!#$%&'*+.^_`|~0-9A-Za-z-]{1,76}$/;
const CONTENT_TYPE = /^[A-Za-z0-9][A-Za-z0-9!#$&^_.+-]{0,126}\/[A-Za-z0-9][A-Za-z0-9!#$&^_.+-]{0,126}$/;
const CONTENT_ID = /^[A-Za-z0-9!#$%&'*+/=?^_`{|}~.@-]{1,255}$/;
const BASE64 = /^[A-Za-z0-9+/]*={0,2}$/;

/** Set by ACS from the message itself; a custom header with one of these names could spoof it. */
const RESERVED_HEADERS = new Set([
  'from',
  'sender',
  'to',
  'cc',
  'bcc',
  'reply-to',
  'subject',
  'date',
  'message-id',
  'return-path',
  'received',
  'mime-version',
  'content-type',
  'content-transfer-encoding',
  'content-disposition',
  'dkim-signature',
  'arc-seal',
  'arc-message-signature',
  'arc-authentication-results',
  'authentication-results',
]);

const MIME_BY_EXTENSION: Record<string, string> = {
  '.pdf': 'application/pdf',
  '.txt': 'text/plain',
  '.csv': 'text/csv',
  '.htm': 'text/html',
  '.html': 'text/html',
  '.ics': 'text/calendar',
  '.json': 'application/json',
  '.xml': 'application/xml',
  '.zip': 'application/zip',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.doc': 'application/msword',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.xls': 'application/vnd.ms-excel',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  '.ppt': 'application/vnd.ms-powerpoint',
  '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
};

const invalid = (message: string): EmailError => new EmailError('INVALID_MESSAGE', message);

const optionalText = (value: unknown, field: string): string | undefined => {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'string') throw invalid(`"${field}" must be text.`);
  return value === '' ? undefined : value;
};

const buildSubject = (value: unknown): string => {
  if (typeof value !== 'string') throw invalid('"subject" is required and must be text.');
  // Line breaks in a subject would start a new header; fold them into spaces.
  const subject = value.replace(/[\r\n]+/g, ' ').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').trim();
  if (subject === '') throw invalid('"subject" is empty.');
  if (subject.length > MAX_SUBJECT_LENGTH) throw invalid(`"subject" is longer than ${MAX_SUBJECT_LENGTH} characters.`);
  return subject;
};

const buildHeaders = (value: unknown): Record<string, string> | undefined => {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'object' || Array.isArray(value)) throw invalid('"headers" must be an object of name: value.');
  const entries = Object.entries(value as Record<string, unknown>);
  if (entries.length === 0) return undefined;
  if (entries.length > MAX_HEADERS) throw invalid(`At most ${MAX_HEADERS} custom headers are allowed.`);
  const headers: Record<string, string> = {};
  for (const [name, raw] of entries) {
    if (!HEADER_NAME.test(name)) throw invalid(`Header name "${name.slice(0, 40)}" is not valid.`);
    if (RESERVED_HEADERS.has(name.toLowerCase())) throw invalid(`Header "${name}" is set by ACS and cannot be overridden.`);
    if (typeof raw !== 'string' && typeof raw !== 'number') throw invalid(`Header "${name}" must be text.`);
    const headerValue = String(raw);
    if (CONTROL_CHARS.test(headerValue)) throw invalid(`Header "${name}" contains line breaks or control characters.`);
    if (headerValue.length > MAX_HEADER_VALUE_LENGTH) throw invalid(`Header "${name}" is too long.`);
    headers[name] = headerValue;
  }
  return headers;
};

const attachmentName = (raw: unknown, index: number): string => {
  if (typeof raw !== 'string' || raw.trim() === '') throw invalid(`Attachment ${index + 1} needs a "filename" or "name".`);
  if (CONTROL_CHARS.test(raw)) throw invalid(`Attachment ${index + 1}: the file name contains control characters.`);
  // Only the last path segment, so a name can never point into a folder.
  const name = basename(raw.replace(/\\/g, '/')).trim();
  if (name === '' || name === '.' || name === '..') throw invalid(`Attachment ${index + 1}: the file name is not valid.`);
  if (name.length > MAX_ATTACHMENT_NAME_LENGTH) throw invalid(`Attachment ${index + 1}: the file name is too long.`);
  return name;
};

const attachmentContentType = (raw: unknown, name: string, index: number): string => {
  if (raw === undefined || raw === null || raw === '') {
    const dot = name.lastIndexOf('.');
    return (dot >= 0 && MIME_BY_EXTENSION[name.slice(dot).toLowerCase()]) || 'application/octet-stream';
  }
  if (typeof raw !== 'string') throw invalid(`Attachment ${index + 1}: "contentType" must be text.`);
  const type = raw.split(';')[0].trim().toLowerCase();
  if (!CONTENT_TYPE.test(type)) throw invalid(`Attachment ${index + 1}: "${type.slice(0, 60)}" is not a valid content type.`);
  return type;
};

const attachmentBase64 = (input: AttachmentInput, index: number): string => {
  if (input.contentInBase64 !== undefined) {
    if (typeof input.contentInBase64 !== 'string') throw invalid(`Attachment ${index + 1}: "contentInBase64" must be text.`);
    const value = input.contentInBase64.replace(/\s+/g, '');
    if (value.length % 4 !== 0 || !BASE64.test(value)) throw invalid(`Attachment ${index + 1}: "contentInBase64" is not valid base64.`);
    return value;
  }
  const { content } = input;
  if (Buffer.isBuffer(content)) return content.toString('base64');
  if (content instanceof Uint8Array) return Buffer.from(content).toString('base64');
  if (typeof content === 'string') {
    const encoding = input.encoding ?? 'utf8';
    if (encoding === 'base64') {
      const value = content.replace(/\s+/g, '');
      if (value.length % 4 !== 0 || !BASE64.test(value)) throw invalid(`Attachment ${index + 1}: "content" is not valid base64.`);
      return value;
    }
    if (!Buffer.isEncoding(encoding)) throw invalid(`Attachment ${index + 1}: unknown encoding.`);
    return Buffer.from(content, encoding).toString('base64');
  }
  throw invalid(`Attachment ${index + 1} needs "content" (Buffer or string) or "contentInBase64".`);
};

const buildAttachments = (value: unknown): EmailAttachment[] | undefined => {
  if (value === undefined || value === null) return undefined;
  if (!Array.isArray(value)) throw invalid('"attachments" must be a list.');
  if (value.length === 0) return undefined;
  if (value.length > MAX_ATTACHMENTS) throw invalid(`At most ${MAX_ATTACHMENTS} attachments are allowed.`);
  return value.map((raw, index) => {
    if (!raw || typeof raw !== 'object') throw invalid(`Attachment ${index + 1} must be an object.`);
    const input = raw as AttachmentInput;
    // Reading a server path or fetching a URL on a caller's behalf would expose files or internal hosts.
    if (input.path !== undefined || input.href !== undefined) {
      throw invalid(`Attachment ${index + 1}: "path" and "href" are not supported. Pass the file as "content".`);
    }
    const name = attachmentName(input.filename ?? input.name, index);
    const attachment: EmailAttachment = {
      name,
      contentType: attachmentContentType(input.contentType, name, index),
      contentInBase64: attachmentBase64(input, index),
    };
    const contentId = input.contentId ?? input.cid;
    if (contentId !== undefined) {
      if (typeof contentId !== 'string' || !CONTENT_ID.test(contentId)) {
        throw invalid(`Attachment ${index + 1}: "contentId" is not valid.`);
      }
      attachment.contentId = contentId;
    }
    return attachment;
  });
};

/** Turns Strapi's send() options into an ACS message. Throws EmailError('INVALID_MESSAGE') on bad input. */
export const buildMessage = (input: SendOptions, options: ResolvedOptions, settings: ResolvedSettings): EmailMessage => {
  if (!input || typeof input !== 'object') throw invalid('send() needs an options object.');
  try {
    const sender =
      input.from === undefined || input.from === null || input.from === ''
        ? settings.defaultFrom
        : parseSingleAddress(input.from, 'from');
    if (options.allowedSenders.size > 0 && !options.allowedSenders.has(sender.address.toLowerCase())) {
      throw invalid('"from" is not one of the allowed senders.');
    }

    const to = parseAddresses(input.to, 'to');
    const cc = parseAddresses(input.cc, 'cc');
    const bcc = parseAddresses(input.bcc, 'bcc');
    const total = to.length + cc.length + bcc.length;
    if (total === 0) throw invalid('At least one recipient is required in "to", "cc" or "bcc".');
    if (total > options.maxRecipients) throw invalid(`Too many recipients: ${total}, the limit is ${options.maxRecipients}.`);

    const replyTo = input.replyTo ? parseAddresses(input.replyTo, 'replyTo') : settings.defaultReplyTo;

    const subject = buildSubject(input.subject);
    const html = optionalText(input.html, 'html');
    const plainText = optionalText(input.text, 'text');
    if (!html && !plainText) throw invalid('Either "text" or "html" is required.');

    const message: EmailMessage = {
      senderAddress: sender.address,
      content: html ? { subject, html, plainText } : { subject, plainText: plainText as string },
      recipients: {
        to,
        ...(cc.length ? { cc } : {}),
        ...(bcc.length ? { bcc } : {}),
      },
      disableUserEngagementTracking:
        typeof input.disableUserEngagementTracking === 'boolean'
          ? input.disableUserEngagementTracking
          : options.disableUserEngagementTracking,
    };
    if (replyTo.length) message.replyTo = replyTo;
    const headers = buildHeaders(input.headers);
    if (headers) message.headers = headers;
    const attachments = buildAttachments(input.attachments);
    if (attachments) message.attachments = attachments;

    const size = Buffer.byteLength(JSON.stringify(message), 'utf8');
    if (size > options.maxMessageBytes) {
      throw invalid(`The message is ${size} bytes with attachments; the limit is ${options.maxMessageBytes}.`);
    }
    return message;
  } catch (error) {
    if (error instanceof AddressError) throw invalid(error.message);
    throw error;
  }
};
