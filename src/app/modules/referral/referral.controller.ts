import { Request, Response } from 'express';
import { StatusCodes } from 'http-status-codes';
import catchAsync from '../../../shared/catchAsync';
import sendResponse from '../../../shared/sendResponse';
import { ReferralServices } from './referral.service';
import { ReferralRewardServices } from './referralReward.service';

const ok = (res: Response, message: string, data: unknown, pagination?: any) =>
  sendResponse(res, { statusCode: StatusCodes.OK, success: true, message, data, ...(pagination ? { pagination } : {}) });

/* Public */
const validateCode = catchAsync(async (req: Request, res: Response) => {
  const result = await ReferralServices.validateCode(req.params.code);
  ok(res, result.valid ? 'Referral code is valid' : 'Referral code not found', result);
});

/* Signed-in users (customers and professionals) */
const getMySummary = catchAsync(async (req: Request, res: Response) => {
  ok(res, 'Referral dashboard retrieved successfully', await ReferralServices.getMyReferralSummary(req.user.id));
});

const getMyReferrals = catchAsync(async (req: Request, res: Response) => {
  const result = await ReferralServices.getMyReferrals(req.user.id, req.query);
  ok(res, 'Referrals retrieved successfully', result.referrals, result.pagination);
});

const logInvite = catchAsync(async (req: Request, res: Response) => {
  ok(res, 'Invite recorded', await ReferralServices.logInvite(req.user.id, req.body?.channel));
});

const getMyWallet = catchAsync(async (req: Request, res: Response) => {
  ok(res, 'Referral wallet retrieved successfully', await ReferralRewardServices.getWallet(req.user.id));
});

const getMyEarnings = catchAsync(async (req: Request, res: Response) => {
  const result = await ReferralRewardServices.getMyEarnings(req.user.id, req.query);
  ok(res, 'Referral rewards retrieved successfully', result.earnings, result.pagination);
});

const getMyTransactions = catchAsync(async (req: Request, res: Response) => {
  const result = await ReferralRewardServices.getMyTransactions(req.user.id, req.query);
  ok(res, 'Referral transactions retrieved successfully', result.transactions, result.pagination);
});

const getMyWithdrawals = catchAsync(async (req: Request, res: Response) => {
  const result = await ReferralRewardServices.getMyWithdrawals(req.user.id, req.query);
  ok(res, 'Referral withdrawals retrieved successfully', result.withdrawals, result.pagination);
});

const withdraw = catchAsync(async (req: Request, res: Response) => {
  const result = await ReferralRewardServices.requestWithdrawal(req.user.id, req.user.role, req.body);
  ok(
    res,
    result.status === 'PAID' ? 'Moved to your Nutsumo balance' : 'Withdrawal requested. Nutsumo will send it shortly.',
    result,
  );
});

/* Admin */
const getReferralStatsAdmin = catchAsync(async (_req: Request, res: Response) => {
  ok(res, 'Referral stats retrieved successfully', await ReferralServices.getReferralStatsAdmin());
});

const getAllReferralsAdmin = catchAsync(async (req: Request, res: Response) => {
  const result = await ReferralServices.getAllReferralsAdmin(req.query);
  ok(res, 'Referrals retrieved successfully', result.referrals, result.pagination);
});

const adminReferralAction = catchAsync(async (req: Request, res: Response) => {
  ok(res, 'Referral updated', await ReferralServices.adminReferralAction(req.params.id, req.user.id, req.body));
});

const getEarningsAdmin = catchAsync(async (req: Request, res: Response) => {
  const result = await ReferralRewardServices.getEarningsAdmin(req.query);
  ok(res, 'Referral rewards retrieved successfully', result.earnings, result.pagination);
});

const adminEarningAction = catchAsync(async (req: Request, res: Response) => {
  ok(res, 'Referral reward updated', await ReferralRewardServices.adminEarningAction(req.params.id, req.user.id, req.body));
});

const getWithdrawalsAdmin = catchAsync(async (req: Request, res: Response) => {
  const result = await ReferralRewardServices.getWithdrawalsAdmin(req.query);
  ok(res, 'Referral withdrawals retrieved successfully', result.withdrawals, result.pagination);
});

const processWithdrawal = catchAsync(async (req: Request, res: Response) => {
  ok(res, 'Withdrawal updated', await ReferralRewardServices.processWithdrawal(req.params.id, req.user.id, req.body));
});

const listCampaignsAdmin = catchAsync(async (_req: Request, res: Response) => {
  ok(res, 'Campaigns retrieved successfully', await ReferralRewardServices.listCampaignsAdmin());
});

const createCampaign = catchAsync(async (req: Request, res: Response) => {
  ok(res, 'Campaign created', await ReferralRewardServices.createCampaign(req.user.id, req.body));
});

const updateCampaign = catchAsync(async (req: Request, res: Response) => {
  ok(res, 'Campaign updated', await ReferralRewardServices.updateCampaign(req.params.id, req.body));
});

const deleteCampaign = catchAsync(async (req: Request, res: Response) => {
  ok(res, 'Campaign removed', await ReferralRewardServices.deleteCampaign(req.params.id));
});

export const ReferralController = {
  validateCode,
  getMySummary,
  getMyReferrals,
  logInvite,
  getMyWallet,
  getMyEarnings,
  getMyTransactions,
  getMyWithdrawals,
  withdraw,
  getReferralStatsAdmin,
  getAllReferralsAdmin,
  adminReferralAction,
  getEarningsAdmin,
  adminEarningAction,
  getWithdrawalsAdmin,
  processWithdrawal,
  listCampaignsAdmin,
  createCampaign,
  updateCampaign,
  deleteCampaign,
};
