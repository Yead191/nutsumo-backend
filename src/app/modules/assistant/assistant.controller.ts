import { Request, Response } from 'express';
import { StatusCodes } from 'http-status-codes';
import catchAsync from '../../../shared/catchAsync';
import sendResponse from '../../../shared/sendResponse';
import { AssistantServices } from './assistant.service';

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

export const AssistantController = { chat };
