import crypto from 'crypto';
import { StatusCodes } from 'http-status-codes';
import config from '../config';
import ApiError from '../errors/ApiError';
import { errorLogger } from '../shared/logger';

/**
 * Small Paystack REST client (https://api.paystack.co). Field names follow
 * Paystack's OpenAPI spec (PaystackOSS/openapi). Amounts are sent in pesewas
 * (GHS x 100); Nutsumo always charges and pays out in Ghana cedis on Paystack.
 */

const BASE_URL = 'https://api.paystack.co';
export const PAYSTACK_CURRENCY = 'GHS';

/** Ghana mobile money networks as Paystack's List Banks returns them (currency=GHS, type=mobile_money). */
export const MOMO_BANK_CODES: Record<string, string> = {
  MTN: 'MTN',
  VODAFONE: 'VOD',
  AIRTELTIGO: 'ATL',
};

export const isPaystackConfigured = () => Boolean(config.paystack.secretKey);

/** GH₵ to pesewas. */
export const toPesewas = (amount: number) => Math.round((Number(amount) || 0) * 100);
export const fromPesewas = (amount?: number | null) => Number(((Number(amount) || 0) / 100).toFixed(2));

/** Transaction reference: letters, digits and dashes (Paystack allows -, ., =). */
export const newReference = (prefix: string) =>
  `nts-${prefix}-${Date.now().toString(36)}-${crypto.randomBytes(6).toString('hex')}`;

/** Transfer reference: lowercase letters and digits only, at least 16 characters. */
export const newTransferReference = () => `ntswd${Date.now().toString(36)}${crypto.randomBytes(8).toString('hex')}`;

type PaystackEnvelope<T> = { status: boolean; message: string; data: T; meta?: unknown };

const request = async <T>(method: 'GET' | 'POST' | 'PUT', path: string, body?: unknown): Promise<T> => {
  if (!isPaystackConfigured()) {
    throw new ApiError(StatusCodes.SERVICE_UNAVAILABLE, 'Paystack is not set up yet. Please choose another payment method.');
  }
  let res: Response;
  try {
    res = await fetch(`${BASE_URL}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${config.paystack.secretKey}`,
        'Content-Type': 'application/json',
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(30_000),
    });
  } catch (error) {
    errorLogger.error(`[Paystack] ${method} ${path} could not be reached`, error);
    throw new ApiError(StatusCodes.BAD_GATEWAY, "We couldn't reach Paystack. Please try again in a moment.");
  }
  const json = (await res.json().catch(() => null)) as PaystackEnvelope<T> | null;
  if (!res.ok || !json?.status) {
    const message = json?.message || `Paystack error (${res.status})`;
    errorLogger.error(`[Paystack] ${method} ${path} failed: ${res.status} ${message}`);
    throw new ApiError(res.status >= 500 ? StatusCodes.BAD_GATEWAY : StatusCodes.BAD_REQUEST, message);
  }
  return json.data;
};

/* ----------------------------------------------------------- transactions */

export type PaystackChannel = 'card' | 'mobile_money' | 'bank' | 'bank_transfer' | 'ussd' | 'qr';

export interface PaystackAuthorization {
  authorization_code?: string;
  reusable?: boolean;
  channel?: string;
  brand?: string;
  card_type?: string;
  last4?: string;
  exp_month?: string | number;
  exp_year?: string | number;
  signature?: string;
  bank?: string;
}

export interface PaystackTransaction {
  id: number;
  status: string; // 'success' | 'failed' | 'abandoned' | 'ongoing' | 'pending' | 'reversed' ...
  reference: string;
  amount: number;
  currency: string;
  channel?: string;
  paid_at?: string | null;
  gateway_response?: string;
  metadata?: unknown;
  authorization?: PaystackAuthorization;
  customer?: { id?: number; email?: string; customer_code?: string };
  plan?: unknown;
}

/** Paystack may hand metadata back as an object or as a JSON string. */
export const readMetadata = (raw: unknown): Record<string, string> => {
  let value = raw;
  if (typeof value === 'string') {
    try {
      value = JSON.parse(value);
    } catch {
      return {};
    }
  }
  if (!value || typeof value !== 'object') return {};
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    if (v !== undefined && v !== null && typeof v !== 'object') out[k] = String(v);
  }
  return out;
};

const initialize = (payload: {
  email: string;
  amount: number; // pesewas
  reference: string;
  callback_url: string;
  metadata: Record<string, string>;
  channels?: PaystackChannel[];
  plan?: string;
}) =>
  request<{ authorization_url: string; access_code: string; reference: string }>('POST', '/transaction/initialize', {
    currency: PAYSTACK_CURRENCY,
    ...payload,
  });

const verify = (reference: string) =>
  request<PaystackTransaction>('GET', `/transaction/verify/${encodeURIComponent(reference)}`);

const chargeAuthorization = (payload: {
  email: string;
  amount: number;
  authorization_code: string;
  reference: string;
  metadata: Record<string, string>;
}) =>
  request<PaystackTransaction>('POST', '/transaction/charge_authorization', {
    currency: PAYSTACK_CURRENCY,
    ...payload,
    // This endpoint takes metadata as a JSON string.
    metadata: JSON.stringify(payload.metadata),
  });

const refund = (payload: { transaction: string; amount?: number; merchant_note?: string; customer_note?: string }) =>
  request<{ status?: string; id?: number; transaction?: { reference?: string } }>('POST', '/refund', {
    currency: PAYSTACK_CURRENCY,
    ...payload,
  });

/* ------------------------------------------------------ plans & subscriptions */

export type PaystackInterval = 'daily' | 'weekly' | 'monthly' | 'biannually' | 'annually';

const createPlan = (payload: { name: string; amount: number; interval: PaystackInterval; description?: string }) =>
  request<{ plan_code: string; id: number }>('POST', '/plan', { currency: PAYSTACK_CURRENCY, ...payload });

export interface PaystackSubscription {
  id: number;
  status: string; // 'active' | 'non-renewing' | 'attention' | 'completed' | 'cancelled'
  subscription_code: string;
  email_token: string;
  amount?: number;
  next_payment_date?: string | null;
  plan?: { plan_code?: string; name?: string; interval?: string };
  customer?: { email?: string; customer_code?: string };
}

const createSubscription = (payload: { customer: string; plan: string; authorization?: string; start_date?: string }) =>
  request<PaystackSubscription>('POST', '/subscription', payload);

const fetchSubscription = (code: string) =>
  request<PaystackSubscription>('GET', `/subscription/${encodeURIComponent(code)}`);

const disableSubscription = (payload: { code: string; token: string }) =>
  request<unknown>('POST', '/subscription/disable', payload);

/* -------------------------------------------------------------- transfers */

export interface PaystackBank {
  name: string;
  code: string;
  type?: string;
  currency?: string;
  active?: boolean;
}

const listBanks = (type: 'mobile_money' | 'ghipss') =>
  request<PaystackBank[]>('GET', `/bank?currency=${PAYSTACK_CURRENCY}&type=${type}&perPage=100`);

const createRecipient = (payload: {
  type: 'mobile_money' | 'ghipss';
  name: string;
  account_number: string;
  bank_code: string;
  description?: string;
}) =>
  request<{ recipient_code: string; active?: boolean }>('POST', '/transferrecipient', {
    currency: PAYSTACK_CURRENCY,
    ...payload,
  });

export interface PaystackTransfer {
  status: string; // 'success' | 'pending' | 'otp' | 'failed' | 'reversed' | 'received' | 'processing' ...
  transfer_code?: string;
  reference?: string;
  amount?: number;
  reason?: string;
  failures?: unknown;
}

const initiateTransfer = (payload: { amount: number; recipient: string; reference: string; reason?: string }) =>
  request<PaystackTransfer>('POST', '/transfer', { source: 'balance', currency: PAYSTACK_CURRENCY, ...payload });

const verifyTransfer = (reference: string) =>
  request<PaystackTransfer>('GET', `/transfer/verify/${encodeURIComponent(reference)}`);

/* --------------------------------------------------------------- webhooks */

/** Paystack signs each webhook: x-paystack-signature = HMAC-SHA512(raw body, secret key). */
export const isValidWebhookSignature = (rawBody: Buffer | string, signature?: string | string[]) => {
  const secret = config.paystack.secretKey;
  if (!secret || typeof signature !== 'string' || !signature) return false;
  const expected = crypto.createHmac('sha512', secret).update(rawBody).digest('hex');
  const a = Buffer.from(expected, 'utf8');
  const b = Buffer.from(signature, 'utf8');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
};

export const paystack = {
  initialize,
  verify,
  chargeAuthorization,
  refund,
  createPlan,
  createSubscription,
  fetchSubscription,
  disableSubscription,
  listBanks,
  createRecipient,
  initiateTransfer,
  verifyTransfer,
};
