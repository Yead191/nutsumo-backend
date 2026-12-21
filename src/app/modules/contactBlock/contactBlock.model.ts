import { model, Schema, Types } from 'mongoose';

export interface IContactBlock {
  _id?: Types.ObjectId;
  user?: Types.ObjectId;
  source: 'photo' | 'text';
  where: string;
  found: string[];
  excerpt?: string;
  path?: string;
  createdAt?: Date;
}

/** One refused attempt to share contact details (photo or text). */
const contactBlockSchema = new Schema<IContactBlock>(
  {
    user: { type: Schema.Types.ObjectId, ref: 'User', index: true },
    source: { type: String, enum: ['photo', 'text'], required: true },
    where: { type: String, required: true },
    found: { type: [String], default: [] },
    excerpt: { type: String },
    path: { type: String },
  },
  { timestamps: { createdAt: true, updatedAt: false } },
);

contactBlockSchema.index({ createdAt: -1 });
// Old entries clear themselves after a year.
contactBlockSchema.index({ createdAt: 1 }, { expireAfterSeconds: 365 * 24 * 60 * 60 });

export const ContactBlock = model<IContactBlock>('ContactBlock', contactBlockSchema);
