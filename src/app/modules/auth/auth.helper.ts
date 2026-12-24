import { Response } from 'express';
import { StatusCodes } from 'http-status-codes';
import generateOTP from '../../../util/generateOTP';
import { User } from '../user/user.model';
import { emailTemplate } from '../../../shared/emailTemplate';
import { emailHelper } from '../../../helpers/emailHelper';
import { smsHelper } from '../../../helpers/smsHelper';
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

/** Text the code when the account has a phone and SMS is set up, else email it. */
const preferredChannel = (user: CodeTarget): CodeChannel =>
  user.phone && smsHelper.isConfigured() ? 'sms' : 'email';

const smsText = (otp: number, purpose: 'verify' | 'reset') =>
  purpose === 'verify'
    ? `Your Nutsumo verification code is ${otp}. It expires in 10 minutes. Never share it with anyone.`
    : `Your Nutsumo password reset code is ${otp}. It expires in 10 minutes. If you didn't ask for it, ignore this message.`;

/**
 * Make a new code, save it on the account and send it by text or email.
 * Throws a clear error when the chosen channel can't be used, so the person
 * can pick the other one. Returns where the code went (masked).
 */
const sendCode = async (
  user: CodeTarget,
  channel: CodeChannel,
  purpose: 'verify' | 'reset' = user.verified ? 'reset' : 'verify',
) => {
  if (channel === 'sms') {
    if (!user.phone) {
      throw new ApiError(
        StatusCodes.BAD_REQUEST,
        'This account has no phone number. Please choose email instead.',
      );
    }
    if (!smsHelper.isConfigured()) {
      throw new ApiError(
        StatusCodes.SERVICE_UNAVAILABLE,
        'Text messages are not available right now. Please choose email instead.',
      );
    }
  } else if (!user.email) {
    throw new ApiError(
      StatusCodes.BAD_REQUEST,
      'This account has no email address. Please choose phone instead.',
    );
  }

  const otp = generateOTP();
  await User.updateOne(
    { _id: user._id },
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

  if (channel === 'sms') {
    try {
      await smsHelper.sendSms(user.phone!, smsText(otp, purpose));
    } catch {
      throw new ApiError(
        StatusCodes.BAD_GATEWAY,
        "We couldn't send a text to this number. Check the number, or choose email instead.",
      );
    }
    return { channel, sentTo: maskPhone(user.phone!) };
  }

  const template =
    purpose === 'verify'
      ? emailTemplate.createAccount({ name: user.name || 'there', email: user.email!, otp })
      : emailTemplate.resetPassword({ email: user.email!, otp });
  void emailHelper.sendCodeEmail(template);
  return { channel, sentTo: maskEmail(user.email!) };
};

/**
 * Someone tried to sign in or sign up again before verifying: send a fresh
 * code (by text when possible, email otherwise) and tell the app where it went.
 */
const unverifiedAccountHandle = async (email: string, response: Response) => {
  const user = await User.findOne({ email });
  if (!user) throw new ApiError(StatusCodes.BAD_REQUEST, "User doesn't exist!");

  let sent: { channel: CodeChannel; sentTo: string };
  const channel = preferredChannel(user);
  try {
    sent = await sendCode(user, channel, 'verify');
  } catch (error) {
    if (channel !== 'sms') throw error;
    errorLogger.error('Verification text failed, emailing the code instead', error);
    sent = await sendCode(user, 'email', 'verify');
  }

  response.status(400).json({
    success: false,
    statusCode: 400,
    message:
      sent.channel === 'sms'
        ? `Account is not verified. We sent a verification code to ${sent.sentTo}.`
        : 'Account is not verified. Please check your email for verification code.',
    suggestRoute: '/api/v1/auth/verify-email',
    email,
    channel: sent.channel,
    sentTo: sent.sentTo,
  });
};

export const AuthHelper = {
  preferredChannel,
  sendCode,
  unverifiedAccountHandle,
};
