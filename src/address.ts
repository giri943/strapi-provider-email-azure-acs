import type { AddressInput, EmailAddress } from './types';

const MAX_ADDRESS_LENGTH = 254;
const MAX_LOCAL_LENGTH = 64;
const MAX_DISPLAY_NAME_LENGTH = 256;
const MAX_LIST_INPUT_LENGTH = 64 * 1024;

const LOCAL_PART = /^[A-Za-z0-9!#$%&'*+/=?^_`{|}~-]+(?:\.[A-Za-z0-9!#$%&'*+/=?^_`{|}~-]+)*$/;
const DOMAIN_LABEL = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?$/;
// Control characters, including CR and LF, would let a value add its own mail headers.
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;

export class AddressError extends Error {}

export const isValidAddress = (address: string): boolean => {
  if (address.length > MAX_ADDRESS_LENGTH) return false;
  const at = address.lastIndexOf('@');
  if (at <= 0 || at !== address.indexOf('@')) return false;
  const local = address.slice(0, at);
  const domain = address.slice(at + 1);
  if (local.length > MAX_LOCAL_LENGTH || !LOCAL_PART.test(local)) return false;
  const labels = domain.split('.');
  if (labels.length < 2 || domain.length > 253) return false;
  if (!labels.every((label) => DOMAIN_LABEL.test(label))) return false;
  return /^[A-Za-z][A-Za-z0-9-]*[A-Za-z0-9]$|^xn--[A-Za-z0-9-]+$/.test(labels[labels.length - 1]);
};

const cleanDisplayName = (value: unknown, field: string): string | undefined => {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'string') throw new AddressError(`${field}: the display name must be text.`);
  if (CONTROL_CHARS.test(value)) throw new AddressError(`${field}: the display name contains line breaks or control characters.`);
  const name = value.trim().replace(/^"(.*)"$/s, '$1').replace(/\\(["\\])/g, '$1').trim();
  if (name.length > MAX_DISPLAY_NAME_LENGTH) throw new AddressError(`${field}: the display name is too long.`);
  return name === '' ? undefined : name;
};

const checkAddress = (value: unknown, field: string): string => {
  if (typeof value !== 'string') throw new AddressError(`${field}: an email address must be text.`);
  if (CONTROL_CHARS.test(value)) throw new AddressError(`${field}: the address contains line breaks or control characters.`);
  const address = value.trim();
  // The value is not quoted back: it may be personal data and ends up in logs.
  if (!isValidAddress(address)) throw new AddressError(`${field}: an address is not a valid email address.`);
  return address;
};

/** Splits on commas and semicolons that are not inside quotes or angle brackets. */
const splitList = (value: string): string[] => {
  const parts: string[] = [];
  let current = '';
  let quoted = false;
  let angled = false;
  for (let i = 0; i < value.length; i += 1) {
    const char = value[i];
    if (char === '\\' && quoted && i + 1 < value.length) {
      current += char + value[i + 1];
      i += 1;
      continue;
    }
    if (char === '"' && !angled) quoted = !quoted;
    else if (char === '<' && !quoted) angled = true;
    else if (char === '>' && !quoted) angled = false;
    if ((char === ',' || char === ';') && !quoted && !angled) {
      parts.push(current);
      current = '';
    } else {
      current += char;
    }
  }
  parts.push(current);
  return parts.map((part) => part.trim()).filter((part) => part !== '');
};

const parseString = (value: string, field: string): EmailAddress => {
  if (CONTROL_CHARS.test(value)) throw new AddressError(`${field}: the address contains line breaks or control characters.`);
  const open = value.lastIndexOf('<');
  if (open === -1) return { address: checkAddress(value, field) };
  if (!value.endsWith('>')) throw new AddressError(`${field}: an address is not a valid email address.`);
  return {
    address: checkAddress(value.slice(open + 1, -1), field),
    displayName: cleanDisplayName(value.slice(0, open), field),
  };
};

const parseOne = (value: unknown, field: string): EmailAddress[] => {
  if (typeof value === 'string') {
    if (value.length > MAX_LIST_INPUT_LENGTH) throw new AddressError(`${field}: the address list is too long.`);
    return splitList(value).map((part) => parseString(part, field));
  }
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    const entry = value as Record<string, unknown>;
    const raw = entry.address ?? entry.email;
    const parsed: EmailAddress = { address: checkAddress(raw, field) };
    const displayName = cleanDisplayName(entry.displayName ?? entry.name, field);
    if (displayName) parsed.displayName = displayName;
    return [parsed];
  }
  throw new AddressError(`${field}: expected an email address, "Name <address>", { address, displayName } or a list of these.`);
};

/** Parses any supported address input into a de-duplicated list. Empty input gives an empty list. */
export const parseAddresses = (input: AddressInput | undefined | null, field: string): EmailAddress[] => {
  if (input === undefined || input === null || input === '') return [];
  const items = Array.isArray(input) ? input : [input];
  const seen = new Set<string>();
  const result: EmailAddress[] = [];
  for (const item of items) {
    for (const parsed of parseOne(item, field)) {
      const key = parsed.address.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      result.push(parsed);
    }
  }
  return result;
};

/** Parses exactly one address, e.g. a sender. */
export const parseSingleAddress = (input: AddressInput | undefined | null, field: string): EmailAddress => {
  const list = parseAddresses(input, field);
  if (list.length !== 1) throw new AddressError(`${field}: expected exactly one email address, got ${list.length}.`);
  return list[0];
};
