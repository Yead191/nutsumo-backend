import crypto from 'crypto';
import mongoose from 'mongoose';

// No 0/O/1/I so codes are easy to read aloud and type.
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const CODE_LENGTH = 8;

const randomCode = () => {
  const bytes = crypto.randomBytes(CODE_LENGTH);
  let code = '';
  for (let i = 0; i < CODE_LENGTH; i++) {
    code += ALPHABET[bytes[i] % ALPHABET.length];
  }
  return code;
};

export const normalizeReferralCode = (code?: string | null) =>
  (code || '').trim().toUpperCase();

/**
 * Looks up the User model lazily (mongoose registry) so this file can be
 * imported from user.model.ts without a circular import.
 */
export const generateUniqueReferralCode = async (): Promise<string> => {
  const User = mongoose.model('User');
  for (let attempt = 0; attempt < 10; attempt++) {
    const code = randomCode();
    const taken = await User.exists({ referralCode: code });
    if (!taken) return code;
  }
  throw new Error('Could not generate a unique referral code');
};
