import twilio from 'twilio';
import config from '../config';
import { errorLogger, logger } from '../shared/logger';

type TwilioClient = ReturnType<typeof twilio>;
let client: TwilioClient | null = null;

/** True when the Twilio account and a sender are set in the environment. */
const isConfigured = () =>
  Boolean(
    config.twilio.accountSid &&
      config.twilio.authToken &&
      (config.twilio.messagingServiceSid || config.twilio.from),
  );

const getClient = () => {
  if (!client) client = twilio(config.twilio.accountSid, config.twilio.authToken);
  return client;
};

/**
 * Send one text message. Throws when Twilio is not set up or refuses the
 * message (bad number, unverified number on a trial account, no balance).
 */
const sendSms = async (to: string, body: string) => {
  if (!isConfigured()) throw new Error('Twilio is not configured');
  try {
    const message = await getClient().messages.create({
      to,
      body,
      ...(config.twilio.messagingServiceSid
        ? { messagingServiceSid: config.twilio.messagingServiceSid }
        : { from: config.twilio.from }),
    });
    logger.info(`SMS queued: ${message.sid}`);
    return message.sid;
  } catch (error) {
    errorLogger.error('SMS send failed', error);
    throw error;
  }
};

export const smsHelper = { isConfigured, sendSms };
