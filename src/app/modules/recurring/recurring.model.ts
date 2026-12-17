import { Schema, model } from 'mongoose';
import { IRecurringPlan, RecurringPlanModel } from './recurring.interface';
import {
  RECURRING_FREQUENCIES,
  RECURRING_PLAN_STATUSES,
} from './recurring.constants';

const recurringPlanSchema = new Schema<IRecurringPlan, RecurringPlanModel>(
  {
    customer: { type: Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    artisan: { type: Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    originBooking: { type: Schema.Types.ObjectId, ref: 'Booking', default: null },
    originJob: { type: Schema.Types.ObjectId, ref: 'Job', default: null, index: true },

    title: { type: String, required: true, trim: true, maxlength: 150 },
    description: { type: String, required: true, trim: true, maxlength: 5000 },
    location: { type: String, required: true, trim: true, maxlength: 500 },
    latitude: { type: Number, default: null },
    longitude: { type: Number, default: null },
    postCode: { type: String, default: '' },
    category: { type: Schema.Types.ObjectId, ref: 'Category', default: null },
    service: { type: Schema.Types.ObjectId, ref: 'Service', default: null },
    customServiceName: { type: String, default: '' },
    workMode: { type: String, enum: ['ON_SITE', 'REMOTE'], default: 'ON_SITE' },
    images: { type: [String], default: [] },

    amount: { type: Number, required: true, min: 1 },
    rateType: { type: String, default: 'FIXED' },

    frequency: { type: String, enum: [...RECURRING_FREQUENCIES], required: true },
    intervalDays: { type: Number, default: null },
    daysOfWeek: { type: [Number], default: [] },
    startDate: { type: Date, required: true },
    endDate: { type: Date, default: null },
    nextRunAt: { type: Date, default: null, index: true },

    status: {
      type: String,
      enum: Object.values(RECURRING_PLAN_STATUSES),
      default: RECURRING_PLAN_STATUSES.PENDING_PRO,
      index: true,
    },
    autoPay: { type: Boolean, default: false },
    occurrences: { type: Number, default: 0 },
    lastBooking: { type: Schema.Types.ObjectId, ref: 'Booking', default: null },
    notes: { type: String, default: '', maxlength: 1000 },

    respondedAt: { type: Date, default: null },
    declineReason: { type: String, default: '' },
    pausedAt: { type: Date, default: null },
    cancelledAt: { type: Date, default: null },
    cancelledBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    cancelReason: { type: String, default: '' },
    lastPaymentError: { type: String, default: '' },
  },
  { timestamps: true },
);

recurringPlanSchema.index({ status: 1, nextRunAt: 1 });

export const RecurringPlan = model<IRecurringPlan, RecurringPlanModel>(
  'RecurringPlan',
  recurringPlanSchema,
);
