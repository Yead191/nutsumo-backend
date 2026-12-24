import { z } from 'zod';
import { RECURRING_FREQUENCIES } from './recurring.constants';

const schedule = {
  frequency: z.enum(RECURRING_FREQUENCIES),
  intervalDays: z.coerce.number().int().min(1).max(365).nullable().optional(),
  daysOfWeek: z.array(z.coerce.number().int().min(0).max(6)).max(7).optional(),
  startDate: z.coerce.date().nullable().optional(),
  endDate: z.coerce.date().nullable().optional(),
};

const rebook = z.object({
  body: z.object({
    bookingId: z.string({ required_error: 'bookingId is required' }).regex(/^[a-f\d]{24}$/i, 'Invalid booking id'),
    ...schedule,
    amount: z.coerce.number().positive().optional(),
    notes: z.string().max(1000).optional(),
    autoPay: z.boolean().optional(),
    title: z.string().max(150).optional(),
    description: z.string().max(5000).optional(),
  }),
});

const respond = z.object({
  body: z.object({
    accept: z.boolean({ required_error: 'accept is required' }),
    reason: z.string().max(500).optional(),
  }),
});

const reschedule = z.object({
  body: z.object({
    frequency: z.enum(RECURRING_FREQUENCIES).optional(),
    intervalDays: schedule.intervalDays,
    daysOfWeek: schedule.daysOfWeek,
    nextDate: z.coerce.date().optional(),
    endDate: z.coerce.date().nullable().optional(),
    amount: z.coerce.number().positive().optional(),
    notes: z.string().max(1000).optional(),
  }),
});

const cancel = z.object({
  body: z.object({ reason: z.string().max(500).optional() }).optional(),
});

const autoPay = z.object({
  body: z.object({ autoPay: z.boolean({ required_error: 'autoPay is required' }) }),
});

const verifyCard = z.object({
  // Stripe returns session_id; Paystack returns reference. Either is accepted.
  body: z
    .object({ sessionId: z.string().min(5).optional(), reference: z.string().min(5).optional() })
    .refine(b => b.sessionId || b.reference, 'sessionId or reference is required'),
});

export const RecurringValidation = { rebook, respond, reschedule, cancel, autoPay, verifyCard };
