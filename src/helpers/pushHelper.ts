import { Types } from 'mongoose';
import config from '../config';
import { logger } from '../shared/logger';
import { User } from '../app/modules/user/user.model';

/**
 * Mobile push notifications through the Expo push service (FCM on Android,
 * APNs on iOS). The app registers its Expo push token with
 * POST /user/push-token. Set EXPO_ACCESS_TOKEN if "enhanced push security"
 * is enabled for the Expo project.
 */
const EXPO_PUSH_URL = 'https://exp.host/--/api/v2/push/send';
const CHUNK = 100;

export interface PushMessage {
  title: string;
  body: string;
  data?: Record<string, unknown>;
  /** Android channel created by the app: 'default' or 'calls'. */
  channelId?: 'default' | 'calls';
  /** Notification category registered by the app (action buttons). */
  categoryId?: string;
  priority?: 'default' | 'normal' | 'high';
  ttl?: number;
  sound?: 'default' | null;
  interruptionLevel?: 'active' | 'critical' | 'passive' | 'time-sensitive';
  /** Android: replaces an earlier notification with the same tag. */
  tag?: string;
}

const isExpoToken = (t: string) => /^Expo(nent)?PushToken\[.+\]$/.test(t);

const removeTokens = async (tokens: string[]) => {
  if (!tokens.length) return;
  await User.updateMany(
    { 'pushTokens.token': { $in: tokens } },
    { $pull: { pushTokens: { token: { $in: tokens } } } },
  ).catch(() => undefined);
};

/** Send one message to every registered device of the given users. Never throws. */
export const sendPushToUsers = async (
  userIds: Array<string | Types.ObjectId>,
  message: PushMessage,
): Promise<void> => {
  try {
    const ids = userIds.filter(Boolean).map(String);
    if (!ids.length) return;
    const users = await User.find({ _id: { $in: ids } })
      .select('+pushTokens')
      .lean();
    const tokens = users
      .flatMap((u: any) => (u.pushTokens || []).map((p: any) => p.token as string))
      .filter(isExpoToken);
    if (!tokens.length) return;

    const { tag, ...rest } = message;
    const payloads = tokens.map(to => ({
      to,
      sound: 'default',
      priority: 'high',
      channelId: 'default',
      ...rest,
      ...(tag ? { tag, collapseId: tag } : {}),
    }));

    const dead: string[] = [];
    for (let i = 0; i < payloads.length; i += CHUNK) {
      const batch = payloads.slice(i, i + CHUNK);
      const res = await fetch(EXPO_PUSH_URL, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          accept: 'application/json',
          ...(config.expo.accessToken ? { authorization: `Bearer ${config.expo.accessToken}` } : {}),
        },
        body: JSON.stringify(batch),
      });
      if (!res.ok) {
        logger.warn(`[Push] Expo push failed: ${res.status} ${await res.text().catch(() => '')}`);
        continue;
      }
      const json: any = await res.json().catch(() => null);
      (json?.data || []).forEach((ticket: any, idx: number) => {
        if (ticket?.status === 'error' && ticket?.details?.error === 'DeviceNotRegistered') {
          dead.push(batch[idx].to);
        }
      });
    }
    await removeTokens(dead);
  } catch (error) {
    logger.warn(`[Push] ${String(error)}`);
  }
};

export const PushHelper = { sendPushToUsers };
