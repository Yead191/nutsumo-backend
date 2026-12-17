import { Model, Types } from 'mongoose';
import { RecurringFrequency, RecurringPlanStatus } from './recurring.constants';

export interface IRecurringPlan {
  _id?: Types.ObjectId;
  customer: Types.ObjectId;
  artisan: Types.ObjectId;
  /** Booking this plan was started from ("Book again"), if any. */
  originBooking?: Types.ObjectId | null;
  /** Job posted with a recurring schedule, if any. */
  originJob?: Types.ObjectId | null;

  // Template copied onto every visit's job.
  title: string;
  description: string;
  location: string;
  latitude?: number | null;
  longitude?: number | null;
  postCode?: string;
  category?: Types.ObjectId | null;
  service?: Types.ObjectId | null;
  customServiceName?: string;
  workMode?: 'ON_SITE' | 'REMOTE';
  images?: string[];

  amount: number;
  rateType: string;

  frequency: RecurringFrequency;
  intervalDays?: number | null;
  daysOfWeek?: number[];
  startDate: Date;
  endDate?: Date | null;
  /** Date of the next visit still to be booked; null when none is left. */
  nextRunAt?: Date | null;

  status: RecurringPlanStatus;
  autoPay: boolean;
  occurrences: number;
  lastBooking?: Types.ObjectId | null;
  notes?: string;

  respondedAt?: Date | null;
  declineReason?: string;
  pausedAt?: Date | null;
  cancelledAt?: Date | null;
  cancelledBy?: Types.ObjectId | null;
  cancelReason?: string;
  lastPaymentError?: string;

  createdAt?: Date;
  updatedAt?: Date;
}

export type RecurringPlanModel = Model<IRecurringPlan>;
