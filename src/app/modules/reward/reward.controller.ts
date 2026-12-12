import { Request, Response } from 'express';
import { StatusCodes } from 'http-status-codes';
import catchAsync from '../../../shared/catchAsync';
import sendResponse from '../../../shared/sendResponse';
import ApiError from '../../../errors/ApiError';
import { Booking } from '../booking/booking.model';
import { RewardServices } from './reward.service';

const ok = (res: Response, message: string, data: unknown, pagination?: any) =>
  sendResponse(res, { statusCode: StatusCodes.OK, success: true, message, data, ...(pagination ? { pagination } : {}) });

/* Customers */
const getMyRewards = catchAsync(async (req: Request, res: Response) => {
  ok(res, 'Rewards retrieved successfully', await RewardServices.getMyRewards(req.user.id));
});

const getMyHistory = catchAsync(async (req: Request, res: Response) => {
  const result = await RewardServices.getMyHistory(req.user.id, req.query);
  ok(res, 'Rewards history retrieved successfully', result.items, result.pagination);
});

const previewForBooking = catchAsync(async (req: Request, res: Response) => {
  const booking = await Booking.findById(req.params.bookingId).select('customer totalAmount rewardPointsRedeemed').lean();
  if (!booking) throw new ApiError(StatusCodes.NOT_FOUND, 'Booking not found');
  if (String(booking.customer) !== String(req.user.id)) {
    throw new ApiError(StatusCodes.FORBIDDEN, 'This is not your booking');
  }
  ok(res, 'Rewards preview retrieved successfully', await RewardServices.previewForBooking(req.user.id, booking as any));
});

/* Admin */
const getOverviewAdmin = catchAsync(async (_req: Request, res: Response) => {
  ok(res, 'Rewards overview retrieved successfully', await RewardServices.getOverviewAdmin());
});

const listAccountsAdmin = catchAsync(async (req: Request, res: Response) => {
  const result = await RewardServices.listAccountsAdmin(req.query);
  ok(res, 'Rewards members retrieved successfully', result.items, result.pagination);
});

const getUserHistoryAdmin = catchAsync(async (req: Request, res: Response) => {
  const result = await RewardServices.getUserHistoryAdmin(req.params.userId, req.query);
  ok(res, 'Rewards history retrieved successfully', result.items, result.pagination);
});

const adjustAdmin = catchAsync(async (req: Request, res: Response) => {
  ok(res, 'Points updated', await RewardServices.adjustAdmin(req.user.id, req.params.userId, req.body));
});

export const RewardController = {
  getMyRewards,
  getMyHistory,
  previewForBooking,
  getOverviewAdmin,
  listAccountsAdmin,
  getUserHistoryAdmin,
  adjustAdmin,
};
