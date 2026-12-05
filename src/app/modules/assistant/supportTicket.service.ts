import { StatusCodes } from 'http-status-codes';
import { Types } from 'mongoose';
import ApiError from '../../../errors/ApiError';
import { emailHelper } from '../../../helpers/emailHelper';
import { errorLogger } from '../../../shared/logger';
import { NotificationServices } from '../notification/notification.service';
import {
  SUPPORT_TICKET_CATEGORIES,
  SUPPORT_TICKET_PRIORITIES,
  SUPPORT_TICKET_STATUSES,
  SupportTicket,
} from './assistant.model';

const escapeRegex = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const escapeHtml = (text: string) =>
  text.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

const POPULATE = [
  { path: 'user', select: 'name email image role' },
  { path: 'booking', select: 'bookingNumber status paymentStatus totalAmount disputeStatus' },
  { path: 'assignedTo', select: 'name email' },
  { path: 'notes.author', select: 'name' },
];

const listTickets = async (query: Record<string, any>) => {
  const page = Math.max(1, Number(query.page) || 1);
  const limit = Math.min(100, Math.max(1, Number(query.limit) || 12));
  const filter: Record<string, any> = {};
  if (SUPPORT_TICKET_STATUSES.includes(query.status)) filter.status = query.status;
  if (SUPPORT_TICKET_CATEGORIES.includes(query.category)) filter.category = query.category;
  if (SUPPORT_TICKET_PRIORITIES.includes(query.priority)) filter.priority = query.priority;
  if (query.searchTerm) {
    const rx = new RegExp(escapeRegex(String(query.searchTerm).trim()), 'i');
    filter.$or = [{ reference: rx }, { subject: rx }, { email: rx }, { name: rx }];
  }

  const [rows, total, counts] = await Promise.all([
    SupportTicket.find(filter)
      .populate(POPULATE)
      .sort({ createdAt: -1 })
      .skip((page - 1) * limit)
      .limit(limit)
      .lean(),
    SupportTicket.countDocuments(filter),
    SupportTicket.aggregate([{ $group: { _id: '$status', count: { $sum: 1 } } }]),
  ]);

  return {
    tickets: rows,
    counts: Object.fromEntries(
      SUPPORT_TICKET_STATUSES.map(s => [s, counts.find(c => c._id === s)?.count || 0]),
    ),
    pagination: { total, page, limit, totalPage: Math.ceil(total / limit) || 1 },
  };
};

const getTicket = async (id: string) => {
  const ticket = await SupportTicket.findById(id).populate(POPULATE).lean();
  if (!ticket) throw new ApiError(StatusCodes.NOT_FOUND, 'Ticket not found');
  return ticket;
};

/**
 * Admin update: status, priority, assignment, an internal note, and/or a
 * reply that is emailed to the requester (and shown in their notifications).
 */
const updateTicket = async (
  id: string,
  adminId: string,
  payload: {
    status?: (typeof SUPPORT_TICKET_STATUSES)[number];
    priority?: (typeof SUPPORT_TICKET_PRIORITIES)[number];
    assignToMe?: boolean;
    note?: string;
    reply?: string;
  },
) => {
  const ticket = await SupportTicket.findById(id);
  if (!ticket) throw new ApiError(StatusCodes.NOT_FOUND, 'Ticket not found');

  if (payload.status) {
    ticket.status = payload.status;
    ticket.resolvedAt = ['RESOLVED', 'CLOSED'].includes(payload.status) ? new Date() : null;
  }
  if (payload.priority) ticket.priority = payload.priority;
  if (payload.assignToMe) ticket.assignedTo = new Types.ObjectId(adminId);
  if (payload.note) {
    ticket.notes.push({
      author: new Types.ObjectId(adminId),
      message: payload.note,
      internal: true,
      createdAt: new Date(),
    });
  }
  if (payload.reply) {
    ticket.notes.push({
      author: new Types.ObjectId(adminId),
      message: payload.reply,
      internal: false,
      createdAt: new Date(),
    });
    if (ticket.status === 'OPEN') ticket.status = 'IN_PROGRESS';
  }
  await ticket.save();

  if (payload.reply) {
    try {
      await emailHelper.sendEmail({
        to: ticket.email,
        subject: `Re: ${ticket.subject} (${ticket.reference})`,
        html: `<p>Hi${ticket.name ? ` ${escapeHtml(ticket.name)}` : ''},</p><p>${escapeHtml(payload.reply).replace(/\n/g, '<br/>')}</p><p>Reference: <strong>${ticket.reference}</strong><br/>Nutsumo Support</p>`,
      });
    } catch (err) {
      errorLogger.error(`Support ticket ${ticket.reference}: reply email could not be queued`, err);
    }
    if (ticket.user) {
      await NotificationServices.createNotification({
        receiver: ticket.user as Types.ObjectId,
        title: `Support replied (${ticket.reference})`,
        message: payload.reply.slice(0, 240),
        refId: ticket._id as Types.ObjectId,
        seen: false,
      } as any);
    }
  }

  return getTicket(id);
};

export const SupportTicketServices = { listTickets, getTicket, updateTicket };
