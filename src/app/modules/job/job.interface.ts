import { Model, Types } from 'mongoose';
import { JOB_STATUSES } from './job.constants';

export type JobStatus = (typeof JOB_STATUSES)[keyof typeof JOB_STATUSES];

export interface IJob {
  customer: Types.ObjectId;

  title: string;
  description: string;

  category?: Types.ObjectId | null;
  service?: Types.ObjectId | null;
  customServiceName?: string;
  postCode?: string;
  location: string;
  latitude?: number | null;
  longitude?: number | null;
  /** ON_SITE: the professional travels to the customer (live tracking applies). */
  workMode?: 'ON_SITE' | 'REMOTE';

  budget?: number | null;
  preferredDate?: Date | null;

  status: JobStatus;

  /** Set when the customer wants the work repeated (weekly cleaning, monthly service...). */
  recurrence?: IJobRecurrence | null;
  /** Set on jobs generated for a recurring plan's visits. */
  recurringPlan?: Types.ObjectId | null;

  selectedQuotation?: Types.ObjectId | null;
  selectedArtisan?: Types.ObjectId | null;

  createdAt: Date;
  updatedAt: Date;
  images?: string[];
}

export interface IJobRecurrence {
  frequency: 'DAILY' | 'WEEKLY' | 'BIWEEKLY' | 'MONTHLY' | 'CUSTOM';
  /** CUSTOM: repeat every this many days. */
  intervalDays?: number | null;
  /** WEEKLY: weekdays to visit (0 = Sunday), e.g. [1, 4] for twice a week. */
  daysOfWeek?: number[];
  startDate?: Date | null;
  endDate?: Date | null;
  /** Customer agreed to be charged automatically with a saved card. */
  autoPay?: boolean;
}

export type JobModel = Model<IJob>;
