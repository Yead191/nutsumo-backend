import { z } from 'zod';

const deliverBookingValidationSchema = z.object({
  body: z.object({
    deliveryNotes: z
      .string({
        required_error: 'Delivery notes are required',
      })
      .min(5, 'Delivery notes must be at least 5 characters'),
    deliveryProof: z
      .union([z.array(z.string()), z.string()])
      .optional(),
    workImages: z
      .union([z.array(z.string()), z.string()])
      .optional(),
  }),
});

const requestRevisionValidationSchema = z.object({
  body: z.object({
    revisionNotes: z
      .string({
        required_error: 'Revision notes are required',
      })
      .min(5, 'Revision notes must be at least 5 characters'),
  }),
});

const disputeBookingValidationSchema = z.object({
  body: z.object({
    reason: z
      .string({
        required_error: 'Dispute reason is required',
      })
      .min(10, 'Dispute reason must be at least 10 characters'),
  }),
});

const confirmCompletionValidationSchema = z.object({
  body: z.object({
    rating: z
      .number()
      .min(1, 'Rating must be at least 1')
      .max(5, 'Rating cannot exceed 5')
      .optional(),
    feedback: z.string().optional(),
    // Five-criteria review (1-5 each); the overall rating is their average.
    qualityRating: z.coerce.number().min(1).max(5).optional(),
    communicationRating: z.coerce.number().min(1).max(5).optional(),
    timelinessRating: z.coerce.number().min(1).max(5).optional(),
    professionalismRating: z.coerce.number().min(1).max(5).optional(),
    valueRating: z.coerce.number().min(1).max(5).optional(),
  }),
});

const resolveDisputeValidationSchema = z.object({
  body: z.object({
    decision: z.enum(['RELEASE_TO_ARTISAN', 'REFUND_CUSTOMER', 'RESUME_WORK']),
    notes: z
      .string({ required_error: 'Explain the decision' })
      .trim()
      .min(5, 'Explain the decision (at least 5 characters)')
      .max(2000),
    // STRIPE/PAYSTACK: back through the provider the customer paid with. MANUAL: already sent.
    refundMethod: z.enum(['STRIPE', 'PAYSTACK', 'MANUAL']).optional(),
    refundReference: z.string().trim().max(200).optional(),
  }),
});

const approvePayoutValidationSchema = z.object({
  body: z.object({
    notes: z.string().optional(),
  }),
});

const releasePayoutValidationSchema = z.object({
  body: z.object({
    payoutMethod: z
      .enum(['STRIPE_TRANSFER', 'MANUAL_BANK', 'WALLET'])
      .optional(),
    notes: z.string().optional(),
  }),
});

export const BookingValidation = {
  deliverBookingValidationSchema,
  requestRevisionValidationSchema,
  disputeBookingValidationSchema,
  confirmCompletionValidationSchema,
  resolveDisputeValidationSchema,
  approvePayoutValidationSchema,
  releasePayoutValidationSchema,
};
