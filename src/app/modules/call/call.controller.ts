import { Request, Response } from 'express';
import { StatusCodes } from 'http-status-codes';
import catchAsync from '../../../shared/catchAsync';
import sendResponse from '../../../shared/sendResponse';
import { CallServices } from './call.service';

const getIceServers = catchAsync(async (req: Request, res: Response) => {
  sendResponse(res, {
    statusCode: StatusCodes.OK,
    success: true,
    message: 'ICE servers retrieved successfully',
    data: CallServices.getIceServers(req.user.id),
  });
});

const getHistory = catchAsync(async (req: Request, res: Response) => {
  const result = await CallServices.getHistory(req.user.id, req.query);
  sendResponse(res, {
    statusCode: StatusCodes.OK,
    success: true,
    message: 'Call history retrieved successfully',
    pagination: result.pagination,
    data: result.calls,
  });
});

/** Decline from a push-notification action, before the app has a socket. */
const declineCall = catchAsync(async (req: Request, res: Response) => {
  const ok = await CallServices.declineCall(req.user.id, String(req.params.id));
  sendResponse(res, {
    statusCode: StatusCodes.OK,
    success: true,
    message: ok ? 'Call declined' : 'This call is no longer ringing',
    data: { declined: ok },
  });
});

const getActiveCall = catchAsync(async (req: Request, res: Response) => {
  sendResponse(res, {
    statusCode: StatusCodes.OK,
    success: true,
    message: 'Active call retrieved successfully',
    data: await CallServices.getActiveCall(req.user.id),
  });
});

const canCall = catchAsync(async (req: Request, res: Response) => {
  sendResponse(res, {
    statusCode: StatusCodes.OK,
    success: true,
    message: 'Call permission checked',
    data: { allowed: await CallServices.canCall(req.user.id, String(req.params.userId)) },
  });
});

export const CallController = { getIceServers, getHistory, getActiveCall, canCall, declineCall };
