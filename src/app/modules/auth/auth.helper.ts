import { Response } from 'express';
import { StatusCodes } from 'http-status-codes';
import generateOTP from '../../../util/generateOTP';
import { User } from '../user/user.model';
import { emailTemplate } from '../../../shared/emailTemplate';
import { emailHelper } from '../../../helpers/emailHelper';
import { smsHelper } from '../../../helpers/smsHelper';
import { firebaseHelper } from '../../../helpers/firebaseHelper';
import ApiError from '../../../errors/ApiError';
import { errorLogger } from '../../../shared/logger';
import { maskEmail, maskPhone } from '../../../shared/phone';

/** How long a code stays valid. Long enough for a slow inbox or text. */
export const CODE_TTL_MS = 10 * 60 * 1000;

export type CodeChannel = 'sms' | 'email';

type CodeTarget = {
  _id: unknown;
  name?: string;
  email?: string;
  phone?: string;
  verified?: boolean;
};

/**
 * Options from the app or website asking for a code. `firebase`: the client
 * can verify the phone with Firebase itself (it sends `phoneVerifier:
 * "firebase"`). Older clients don't, and keep getting a code by text or email.
 */
export type CodeOptions = { firebase?: boolean };

/** True when this client verifies phones with Firebase and the server is set up for it. */
const usesFirebase = (opts?: CodeOptions) => Boolean(opts?.firebase) && firebaseHelper.isConfigured();

/** Text the code (or verify by Firebase) when the account has a phone, else email it. */
const preferredChannel = (user: CodeTarget, opts?: CodeOptions): CodeChannel =>
  user.phone && (usesFirebase(opts) || smsHelper.isConfigured()) ? 'sms' : 'email';

const smsText = (otp: number, purpose: 'verify' | 'reset') =>
  purpose === 'verify'
    ? `Your Nutsumo verification code is ${otp}. It expires in 10 minutes. Never share it with anyone.`
    : `Your Nutsumo password reset code is ${otp}. It expires in 10 minutes. If you didn't ask for it, ignore this message.`;

/** `firebase`: no code was sent by us; the client verifies the phone with Firebase. */
export type CodeSent = { channel: CodeChannel | 'firebase'; sentTo: string; fellBack?: boolean };

const saveCode = async (userId: unknown, channel: CodeChannel) => {
  const otp = generateOTP();
  await User.updateOne(
    { _id: userId },
    {
      $set: {
        authentication: {
          isResetPassword: false,
          oneTimeCode: otp,
          channel,
          expireAt: new Date(Date.now() + CODE_TTL_MS),
        },
      },
    },
  );
  return otp;
};

const emailCode = async (user: CodeTarget, purpose: 'verify' | 'reset'): Promise<CodeSent> => {
  if (!user.email) {
    throw new ApiError(
      StatusCodes.BAD_REQUEST,
      'This account has no email address. Please choose phone instead.',
    );
  }
  const otp = await saveCode(user._id, 'email');
  const template =
    purpose === 'verify'
      ? emailTemplate.createAccount({ name: user.name || 'there', email: user.email, otp })
      : emailTemplate.resetPassword({ email: user.email, otp });
  void emailHelper.sendCodeEmail(template);
  return { channel: 'email', sentTo: maskEmail(user.email) };
};

/**
 * Make a new code, save it on the account and send it by text or email.
 * When a text can't be sent (Twilio not set up, account not approved yet,
 * number refused) and the account has an email, the code is emailed instead
 * and `fellBack` is true, so sign-up and password reset keep working.
 * Throws only when neither way works. Returns where the code went (masked).
 */
const sendCode = async (
  user: CodeTarget,
  channel: CodeChannel,
  purpose: 'verify' | 'reset' = user.verified ? 'reset' : 'verify',
  opts?: CodeOptions,
): Promise<CodeSent> => {
  if (channel === 'email') return emailCode(user, purpose);

  if (!user.phone) {
    throw new ApiError(
      StatusCodes.BAD_REQUEST,
      'This account has no phone number. Please choose email instead.',
    );
  }

  // The client sends the text through Firebase and proves it with /auth/verify-phone.
  if (usesFirebase(opts)) return { channel: 'firebase', sentTo: maskPhone(user.phone) };

  const fallBack = async (reason: unknown) => {
    errorLogger.error('Text message failed, emailing the code instead', reason);
    return { ...(await emailCode(user, purpose)), fellBack: true };
  };

  if (!smsHelper.isConfigured()) {
    if (user.email) return fallBack('Twilio is not configured');
    throw new ApiError(
      StatusCodes.SERVICE_UNAVAILABLE,
      'Text messages are not available right now. Please choose email instead.',
    );
  }

  const otp = await saveCode(user._id, 'sms');
  try {
    await smsHelper.sendSms(user.phone, smsText(otp, purpose));
  } catch (error) {
    if (user.email) return fallBack(error);
    throw new ApiError(
      StatusCodes.BAD_GATEWAY,
      "We couldn't send a text to this number. Check the number, or choose email instead.",
    );
  }
  return { channel: 'sms', sentTo: maskPhone(user.phone) };
};

/** The message shown after a code is sent, e.g. "We sent a code to +233 ••• ••• 567." */
const sentMessage = (sent: CodeSent, lead: string) => {
  if (sent.channel === 'firebase') return `${lead} Verify your phone number ${sent.sentTo} to continue.`;
  if (sent.fellBack) {
    return `${lead} We couldn't send a text message right now, so we emailed your code to ${sent.sentTo}.`;
  }
  return `${lead} We sent your code to ${sent.sentTo}.`;
};

/**
 * Someone tried to sign in or sign up again before verifying: send a fresh
 * code (by text when possible, email otherwise) and tell the app where it went.
 */
const unverifiedAccountHandle = async (email: string, response: Response, opts?: CodeOptions) => {
  const user = await User.findOne({ email });
  if (!user) throw new ApiError(StatusCodes.BAD_REQUEST, "User doesn't exist!");

  const sent = await sendCode(user, preferredChannel(user, opts), 'verify', opts);

  response.status(400).json({
    success: false,
    statusCode: 400,
    message: sentMessage(sent, 'Account is not verified.'),
    suggestRoute: sent.channel === 'firebase' ? '/api/v1/auth/verify-phone' : '/api/v1/auth/verify-email',
    email,
    channel: sent.channel,
    sentTo: sent.sentTo,
  });
};

export const AuthHelper = {
  preferredChannel,
  sendCode,
  sentMessage,
  unverifiedAccountHandle,
};
