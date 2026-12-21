/**
 * Contact privacy: customers and professionals talk through Nutsumo, so one
 * party never receives the other's personal phone number or email.
 * Admin views keep the full details.
 */

import ContactInfoError from '../errors/ContactInfoError';

const CONTACT_FIELDS = ['phone', 'email', 'phoneNumber'] as const;

/** Removes contact fields from populated user refs on a lean document. */
export const stripContactDetails = <T extends Record<string, any>>(
  doc: T | null | undefined,
  paths: string[],
): T | null | undefined => {
  if (!doc) return doc;
  for (const path of paths) {
    const ref = doc[path];
    if (ref && typeof ref === 'object' && !Array.isArray(ref)) {
      for (const field of CONTACT_FIELDS) delete ref[field];
    }
  }
  return doc;
};

const MASK = '[contact hidden]';

// Emails, e.g. name@example.com
const EMAIL_RX = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi;

// Phone-like runs: 9+ digits, optionally with +, spaces, dots, dashes or
// brackets between them. Prices, dates and times have fewer digits.
const PHONE_RX = /\+?\(?\d(?:[\s().-]*\d){8,}/g;

// Links that move the conversation to another messenger.
const MESSENGER_RX =
  /\b(?:https?:\/\/)?(?:www\.)?(?:wa\.me|api\.whatsapp\.com|chat\.whatsapp\.com|t\.me|telegram\.me|m\.me|signal\.me)\/\S*/gi;

/**
 * Hides phone numbers, emails and messenger links in a chat message.
 * Returns the cleaned text and whether anything was hidden.
 */
export const maskContactInfo = (text: string) => {
  if (!text) return { text, masked: false };
  const cleaned = text
    .replace(MESSENGER_RX, MASK)
    .replace(EMAIL_RX, MASK)
    .replace(PHONE_RX, MASK);
  return { text: cleaned, masked: cleaned !== text };
};

/** True when the text holds a phone number, email or messenger link. */
export const hasContactInfo = (text?: string | null) =>
  !!text && maskContactInfo(text).masked;

/** What kinds of contact details a text holds, e.g. ["phone number"]. */
const contactKinds = (text: string) => {
  const kinds: string[] = [];
  // Fresh regexes: the shared ones are global and keep lastIndex between calls.
  if (new RegExp(MESSENGER_RX.source, 'i').test(text)) kinds.push('messenger link');
  if (new RegExp(EMAIL_RX.source, 'i').test(text)) kinds.push('email');
  if (new RegExp(PHONE_RX.source).test(text)) kinds.push('phone number');
  return kinds;
};

/**
 * Profiles, services, portfolios, quotes and jobs are public or go to the other
 * party, so contact details there would move work off Nutsumo. Throws a 400
 * naming the first field that holds one. Chat is masked instead (see above).
 */
export const assertNoContactInfo = (
  fields: Record<string, string | string[] | null | undefined>,
) => {
  for (const [label, value] of Object.entries(fields)) {
    const texts = Array.isArray(value) ? value : [value];
    const hit = texts.find(t => hasContactInfo(t));
    if (hit) {
      throw new ContactInfoError(
        `Please remove phone numbers, emails and messenger links from your ${label}. For everyone's protection, contact stays on Nutsumo.`,
        { source: 'text', where: label, found: contactKinds(hit), excerpt: hit.slice(0, 300) },
      );
    }
  }
};
