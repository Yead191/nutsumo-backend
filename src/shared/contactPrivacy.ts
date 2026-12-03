/**
 * Contact privacy: customers and professionals talk through Nutsumo, so one
 * party never receives the other's personal phone number or email.
 * Admin views keep the full details.
 */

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
