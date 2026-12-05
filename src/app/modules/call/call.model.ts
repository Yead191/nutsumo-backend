import { Model, Schema, Types, model } from 'mongoose';
import { CALL_STATUSES, CALL_TYPES, CallStatus, CallType } from './call.constants';

export interface ICall {
  _id?: Types.ObjectId;
  caller: Types.ObjectId;
  callee: Types.ObjectId;
  type: CallType;
  status: CallStatus;
  conversation?: Types.ObjectId | null;
  booking?: Types.ObjectId | null;
  answeredAt?: Date | null;
  endedAt?: Date | null;
  /** Seconds between answer and end. */
  duration: number;
  endedBy?: Types.ObjectId | null;
  endReason?: string;
  lastActiveAt: Date;
  createdAt?: Date;
  updatedAt?: Date;
}

export type CallModel = Model<ICall>;

const callSchema = new Schema<ICall, CallModel>(
  {
    caller: { type: Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    callee: { type: Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    type: { type: String, enum: CALL_TYPES, default: 'AUDIO' },
    status: { type: String, enum: CALL_STATUSES, default: 'RINGING', index: true },
    conversation: { type: Schema.Types.ObjectId, ref: 'Conversation', default: null },
    booking: { type: Schema.Types.ObjectId, ref: 'Booking', default: null },
    answeredAt: { type: Date, default: null },
    endedAt: { type: Date, default: null },
    duration: { type: Number, default: 0 },
    endedBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    endReason: { type: String, default: '' },
    lastActiveAt: { type: Date, default: Date.now },
  },
  { timestamps: true },
);

callSchema.index({ caller: 1, createdAt: -1 });
callSchema.index({ callee: 1, createdAt: -1 });

export const Call = model<ICall, CallModel>('Call', callSchema);
