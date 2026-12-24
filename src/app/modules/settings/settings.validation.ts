import { z } from 'zod';

const rate = z.coerce.number().min(0, 'Must be 0 or more').max(100, 'Must be 100 or less');

const updateSettingsZodSchema = z.object({
  body: z
    .object({
      fees: z
        .object({
          // Ignored: VAT was removed. Still accepted so older admin clients don't break.
          vatRate: rate.optional(),
          nhilRate: rate.optional(),
          getFundRate: rate.optional(),
          platformFeeRate: rate.optional(),
        })
        .strict()
        .optional(),
      referral: z
        .object({
          enabled: z.boolean().optional(),
          referrerRewardPercent: rate.optional(),
          refereeRewardPercent: rate.optional(),
          maxCombinedPercent: rate.optional(),
          holdDays: z.coerce.number().int().min(0).max(365).optional(),
          autoApprove: z.boolean().optional(),
          requireVerification: z.boolean().optional(),
          minimumJobAmount: z.coerce.number().min(0).max(10_000_000).optional(),
          minimumWithdrawal: z.coerce.number().min(0).max(1_000_000).optional(),
          monthlyReferralLimit: z.coerce.number().int().min(0).max(100_000).optional(),
        })
        .strict()
        .optional(),
      payouts: z
        .object({
          minimumWithdrawal: z.coerce.number().min(0).max(1_000_000).optional(),
          maximumWithdrawal: z.coerce.number().min(0).max(10_000_000).optional(),
          withdrawalFeeFlat: z.coerce.number().min(0).max(1_000_000).optional(),
          withdrawalFeeRate: rate.optional(),
        })
        .strict()
        .optional(),
      payments: z
        .object({
          checkoutCurrency: z.enum(['usd', 'ghs']).optional(),
          stripeEnabled: z.boolean().optional(),
          paystackEnabled: z.boolean().optional(),
        })
        .strict()
        .optional(),
      rewards: z
        .object({
          enabled: z.boolean().optional(),
          pointsPerCedi: z.coerce.number().min(0).max(100).optional(),
          pointValue: z.coerce.number().min(0).max(100).optional(),
          minRedeemPoints: z.coerce.number().int().min(0).max(10_000_000).optional(),
          maxRedeemPercent: rate.optional(),
          welcomeBonusPoints: z.coerce.number().int().min(0).max(1_000_000).optional(),
          silverThreshold: z.coerce.number().int().min(0).max(100_000_000).optional(),
          goldThreshold: z.coerce.number().int().min(0).max(100_000_000).optional(),
          silverMultiplier: z.coerce.number().min(1).max(10).optional(),
          goldMultiplier: z.coerce.number().min(1).max(10).optional(),
        })
        .strict()
        .optional(),
    })
    .strict(),
});

export const SettingsValidation = { updateSettingsZodSchema };
