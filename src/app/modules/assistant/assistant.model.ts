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

export interface ISupportTicket {
  reference: string;
  user?: Types.ObjectId | null;
  email: string;
  name?: string;
  category: SupportTicketCategory;
  subject: string;
  description: string;
  booking?: Types.ObjectId | null;
  status: 'OPEN' | 'IN_PROGRESS' | 'RESOLVED' | 'CLOSED';
  source: 'ASSISTANT';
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
      enum: ['OPEN', 'IN_PROGRESS', 'RESOLVED', 'CLOSED'],
      default: 'OPEN',
      index: true,
    },
    source: { type: String, enum: ['ASSISTANT'], default: 'ASSISTANT' },
  },
  { timestamps: true },
);

export const SupportTicket = model<ISupportTicket>('SupportTicket', supportTicketSchema);
