import { Model, Types } from 'mongoose';

export type ConversationKind = 'DIRECT' | 'SUPPORT';

export interface IConversation {
  /**
   * DIRECT: a customer and a professional. SUPPORT: one customer or
   * professional and the Nutsumo team (any staff member can reply).
   */
  kind?: ConversationKind;
  /** SUPPORT only: the customer or professional the team is talking to. */
  supportUser?: Types.ObjectId | null;
  participants: Types.ObjectId[];
  /** Optional job the conversation started from (shown as context in the UI). */
  job?: Types.ObjectId | null;
  lastMessage?: string;
  lastMessageAt?: Date | null;
  lastSender?: Types.ObjectId | null;
  /** Unread message count per participant id ("team" for the Nutsumo team on SUPPORT). */
  unread: Map<string, number>;
  createdAt: Date;
  updatedAt: Date;
}

export interface IMessage {
  conversation: Types.ObjectId;
  sender: Types.ObjectId;
  text: string;
  images: string[];
  /** True when phone numbers/emails/messenger links were hidden from the text. */
  contactMasked?: boolean;
  /** Sent by Nutsumo staff in a SUPPORT conversation. */
  fromTeam?: boolean;
  readBy: Types.ObjectId[];
  createdAt: Date;
  updatedAt: Date;
}

export type ConversationModel = Model<IConversation>;
export type MessageModel = Model<IMessage>;
