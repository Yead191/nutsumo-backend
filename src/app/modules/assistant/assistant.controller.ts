import { Request, Response } from 'express';
import { StatusCodes } from 'http-status-codes';
import catchAsync from '../../../shared/catchAsync';
import sendResponse from '../../../shared/sendResponse';
import { AssistantServices } from './assistant.service';
import { SupportTicketServices } from './supportTicket.service';
import { AssistantWriteServices } from './assistant.write';

const write = catchAsync(async (req: Request, res: Response) => {
  const result = await AssistantWriteServices.write(req.body);
  return sendResponse(res, {
    statusCode: StatusCodes.OK,
    success: true,
    message: 'Suggestion ready',
    data: result,
  });
});

const chat = catchAsync(async (req: Request, res: Response) => {
  const result = await AssistantServices.chat(req.body.messages, {
    id: req.user?.id,
    role: req.user?.role,
  });
  return sendResponse(res, {
    statusCode: StatusCodes.OK,
    success: true,
    message: 'Assistant replied',
    data: result,
  });
});

const listTickets = catchAsync(async (req: Request, res: Response) => {
  const result = await SupportTicketServices.listTickets(req.query);
  return sendResponse(res, {
    statusCode: StatusCodes.OK,
    success: true,
    message: 'Support tickets retrieved successfully',
    pagination: result.pagination,
    data: { tickets: result.tickets, counts: result.counts },
  });
});

const getTicket = catchAsync(async (req: Request, res: Response) => {
  const result = await SupportTicketServices.getTicket(req.params.id);
  return sendResponse(res, {
    statusCode: StatusCodes.OK,
    success: true,
    message: 'Support ticket retrieved successfully',
    data: result,
  });
});

const updateTicket = catchAsync(async (req: Request, res: Response) => {
  const result = await SupportTicketServices.updateTicket(req.params.id, req.user.id, req.body);
  return sendResponse(res, {
    statusCode: StatusCodes.OK,
    success: true,
    message: req.body.reply ? 'Reply sent to the requester' : 'Support ticket updated',
    data: result,
  });
});

export const AssistantController = {
  write, chat, listTickets, getTicket, updateTicket };
