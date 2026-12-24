/**
 * Phone numbers are stored in international (E.164) form: "+" then the country
 * code and number, digits only, e.g. "+233241234567".
 */
const E164 = /^\+[1-9]\d{6,14}$/;

/** "+233 24-123 4567" -> "+233241234567"; "00233…" -> "+233…". Null if it isn't a full international number. */
export const normalizePhone = (raw?: string | null): string | null => {
  if (!raw) return null;
  let value = String(raw).trim().replace(/[\s\-().]/g, '');
  if (value.startsWith('00')) value = `+${value.slice(2)}`;
  return E164.test(value) ? value : null;
};

/** "+233241234567" -> "+233 ••• ••• 567", for telling someone where a code went. */
export const maskPhone = (phone: string) =>
  phone.length > 7 ? `${phone.slice(0, 4)} ••• ••• ${phone.slice(-3)}` : phone;

/** "someone@gmail.com" -> "so•••@gmail.com" */
export const maskEmail = (email: string) => {
  const [name, domain] = email.split('@');
  if (!domain) return email;
  return `${name.slice(0, 2)}•••@${domain}`;
};
