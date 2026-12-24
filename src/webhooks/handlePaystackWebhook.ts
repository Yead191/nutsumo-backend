import { Request, Response } from 'express';
import { errorLogger, logger } from '../shared/logger';
import { isValidWebhookSignature, paystack } from '../helpers/paystack';
import { PaystackServices } from '../app/modules/payment/paystack.service';
import { WalletServices } from '../app/modules/wallet/wallet.service';

/** Subscription code from a subscription or invoice event. */
const subscriptionCodeOf = (data: any): string | undefined =>
  data?.subscription_code || data?.subscription?.subscription_code || undefined;

/**
 * POST /api/paystack/webhook (raw body). Set this URL in the Paystack
 * dashboard (Settings, API Keys & Webhooks).
 *
 * The body is only used to know what changed. Every event is re-read from
 * Paystack's API before anything is applied, and applying is idempotent,
 * so retries and duplicate events are safe.
 */
export const handlePaystackWebhook = async (req: Request, res: Response) => {
  const raw = req.body as Buffer;
  if (!Buffer.isBuffer(raw) || !isValidWebhookSignature(raw, req.headers['x-paystack-signature'])) {
    return res.status(401).send('Invalid signature');
  }

  let event: { event?: string; data?: any };
  try {
    event = JSON.parse(raw.toString('utf8'));
  } catch {
    return res.status(400).send('Invalid JSON');
  }

  const name = event.event || '';
  const data = event.data || {};
  try {
    if (name === 'charge.success' && data.reference) {
      const tx = await paystack.verify(String(data.reference));
      await PaystackServices.applyTransaction(tx);
      // A membership renewal: bring the subscription's paid-until date forward.
      const code = subscriptionCodeOf(data);
      if (code) await PaystackServices.syncSubscription(code);
    } else if (name.startsWith('subscription.') || name.startsWith('invoice.')) {
      const code = subscriptionCodeOf(data);
      if (code) await PaystackServices.syncSubscription(code);
    } else if (name.startsWith('transfer.') && data.reference) {
      await WalletServices.syncPaystackTransfer(String(data.reference));
    } else {
      logger.info(`[Paystack] Webhook ${name} received (nothing to do)`);
    }
    return res.status(200).send('ok');
  } catch (error) {
    // A 5xx makes Paystack send the event again later.
    errorLogger.error(`[Paystack] Webhook ${name} failed`, error);
    return res.status(500).send('Webhook processing failed');
  }
};
