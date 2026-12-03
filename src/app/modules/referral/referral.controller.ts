import { Request, Response } from 'express';
import { StatusCodes } from 'http-status-codes';
import catchAsync from '../../../shared/catchAsync';
import sendResponse from '../../../shared/sendResponse';
import { ReferralServices } from './referral.service';

const validateCode = catchAsync(async (req: Request, res: Response) => {
  const result = await ReferralServices.validateCode(req.params.code);
  sendResponse(res, {
    statusCode: StatusCodes.OK,
    success: true,
    message: result.valid ? 'Referral code is valid' : 'Referral code not found',
    data: result,
  });
});

const getMySummary = catchAsync(async (req: Request, res: Response) => {
  const result = await ReferralServices.getMyReferralSummary(req.user.id);
  sendResponse(res, {
    statusCode: StatusCodes.OK,
    success: true,
    message: 'Referral details retrieved successfully',
    data: result,
  });
});

const getMyReferrals = catchAsync(async (req: Request, res: Response) => {
  const result = await ReferralServices.getMyReferrals(req.user.id, req.query);
  sendResponse(res, {
    statusCode: StatusCodes.OK,
    success: true,
    message: 'Referrals retrieved successfully',
    pagination: result.pagination,
    data: result.referrals,
  });
});

const getAllReferralsAdmin = catchAsync(async (req: Request, res: Response) => {
  const result = await ReferralServices.getAllReferralsAdmin(req.query);
  sendResponse(res, {
    statusCode: StatusCodes.OK,
    success: true,
    message: 'Referrals retrieved successfully',
    pagination: result.pagination,
    data: result.referrals,
  });
});

const getReferralStatsAdmin = catchAsync(
  async (_req: Request, res: Response) => {
    const result = await ReferralServices.getReferralStatsAdmin();
    sendResponse(res, {
      statusCode: StatusCodes.OK,
      success: true,
      message: 'Referral stats retrieved successfully',
      data: result,
    });
  },
);

export const ReferralController = {
  validateCode,
  getMySummary,
  getMyReferrals,
  getAllReferralsAdmin,
  getReferralStatsAdmin,
};
