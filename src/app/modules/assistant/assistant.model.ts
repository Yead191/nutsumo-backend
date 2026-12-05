import { Schema, model, Types } from 'mongoose';

export const SUPPORT_TICKET_CATEGORIES = [
  'REFUND',
  'DISPUTE',
  'PAYMENT',
  'ACCOUNT',
  'JOB',
  'OTHER',
] as const;
export type SupportTicketCategory = (typeof SUPPORT_TICKET_CATEGORIES)[number];

export const SUPPORT_TICKET_STATUSES = ['OPEN', 'IN_PROGRESS', 'RESOLVED', 'CLOSED'] as const;
export const SUPPORT_TICKET_PRIORITIES = ['LOW', 'NORMAL', 'HIGH', 'URGENT'] as const;

export interface ISupportTicketNote {
  author?: Types.ObjectId | null;
  message: string;
  /** Internal notes stay on the desk; replies are emailed to the requester. */
  internal: boolean;
  createdAt: Date;
}

export interface ISupportTicket {
  reference: string;
  user?: Types.ObjectId | null;
  email: string;
  name?: string;
  category: SupportTicketCategory;
  subject: string;
  description: string;
  booking?: Types.ObjectId | null;
  status: (typeof SUPPORT_TICKET_STATUSES)[number];
  priority: (typeof SUPPORT_TICKET_PRIORITIES)[number];
  assignedTo?: Types.ObjectId | null;
  notes: ISupportTicketNote[];
  resolvedAt?: Date | null;
  source: 'ASSISTANT' | 'WEBSITE';
  createdAt: Date;
  updatedAt: Date;
}

const supportTicketSchema = new Schema<ISupportTicket>(
  {
    reference: { type: String, required: true, unique: true, index: true },
    user: { type: Schema.Types.ObjectId, ref: 'User', default: null, index: true },
    email: { type: String, required: true, lowercase: true, trim: true },
    name: { type: String, default: '' },
    category: { type: String, enum: SUPPORT_TICKET_CATEGORIES, default: 'OTHER' },
    subject: { type: String, required: true, trim: true, maxlength: 200 },
    description: { type: String, required: true, trim: true, maxlength: 5000 },
    booking: { type: Schema.Types.ObjectId, ref: 'Booking', default: null },
    status: {
      type: String,
      enum: SUPPORT_TICKET_STATUSES,
      default: 'OPEN',
      index: true,
    },
    priority: { type: String, enum: SUPPORT_TICKET_PRIORITIES, default: 'NORMAL', index: true },
    assignedTo: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    notes: {
      type: [
        new Schema(
          {
            author: { type: Schema.Types.ObjectId, ref: 'User', default: null },
            message: { type: String, required: true, trim: true, maxlength: 5000 },
            internal: { type: Boolean, default: true },
            createdAt: { type: Date, default: Date.now },
          },
          { _id: true },
        ),
      ],
      default: [],
    },
    resolvedAt: { type: Date, default: null },
    source: { type: String, enum: ['ASSISTANT', 'WEBSITE'], default: 'ASSISTANT' },
  },
  { timestamps: true },
);

export const SupportTicket = model<ISupportTicket>('SupportTicket', supportTicketSchema);
