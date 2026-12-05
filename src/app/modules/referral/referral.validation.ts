import { z } from 'zod';
import { INVITE_CHANNELS, REFERRAL_WITHDRAWAL_METHODS } from './referral.model';

const note = z.string().trim().max(500).optional();
const date = z.union([z.coerce.date(), z.null()]).optional();

const invite = z.object({ body: z.object({ channel: z.enum(INVITE_CHANNELS).optional() }) });

const withdraw = z.object({
  body: z.object({
    amount: z.coerce.number().positive('Enter an amount to withdraw').max(1_000_000),
    method: z.enum(REFERRAL_WITHDRAWAL_METHODS),
    destination: z
      .object({
        accountName: z.string().trim().max(120).optional(),
        bankName: z.string().trim().max(120).optional(),
        accountNumber: z.string().trim().max(40).optional(),
        momoNetwork: z.enum(['MTN', 'VODAFONE', 'AIRTELTIGO']).optional(),
        momoNumber: z.string().trim().max(20).optional(),
      })
      .optional(),
  }),
});

const referralAction = z.object({
  body: z.object({ action: z.enum(['REJECT', 'RESTORE', 'CLEAR_FLAGS']), note }),
});

const earningAction = z.object({
  body: z.object({ action: z.enum(['APPROVE', 'REJECT', 'REVIEW', 'REVERSE']), note }),
});

const withdrawalAction = z.object({
  body: z.object({
    action: z.enum(['PAID', 'REJECT']),
    reference: z.string().trim().max(120).optional(),
    note,
  }),
});

const campaignFields = {
  title: z.string().trim().min(2).max(120),
  description: z.string().trim().max(500).optional(),
  type: z.enum(['MILESTONE', 'PROMOTION']),
  threshold: z.coerce.number().int().min(0).max(100_000).optional(),
  bonusAmount: z.coerce.number().min(0).max(1_000_000),
  audience: z.enum(['ALL', 'USER', 'ARTISAN']).optional(),
  startsAt: date,
  endsAt: date,
  active: z.boolean().optional(),
};

const createCampaign = z.object({ body: z.object(campaignFields).strict() });
const updateCampaign = z.object({ body: z.object(campaignFields).partial().strict() });

export const ReferralValidation = {
  invite,
  withdraw,
  referralAction,
  earningAction,
  withdrawalAction,
  createCampaign,
  updateCampaign,
};
