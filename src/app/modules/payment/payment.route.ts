import express, { Request, Response } from 'express';
import { StatusCodes } from 'http-status-codes';
import auth from '../../middlewares/auth';
import { USER_ROLES } from '../../../enums/user';
import catchAsync from '../../../shared/catchAsync';
import sendResponse from '../../../shared/sendResponse';
import { SettingsServices } from '../settings/settings.service';
import { PaystackServices } from './paystack.service';

const router = express.Router();

const ok = (res: Response, message: string, data: unknown) =>
  sendResponse(res, { statusCode: StatusCodes.OK, success: true, message, data });

/** Which payment providers checkout should offer: { stripe, paystack }. */
router.get(
  '/gateways',
  catchAsync(async (_req: Request, res: Response) => ok(res, 'Payment options', await SettingsServices.getPaymentGateways())),
);

/**
 * After Paystack checkout (?reference=...): checks the payment with Paystack,
 * applies it (booking escrow, saved card, membership) and says what happened.
 */
router.get(
  '/paystack/verify',
  auth(USER_ROLES.USER, USER_ROLES.ARTISAN, USER_ROLES.ADMIN, USER_ROLES.SUPER_ADMIN),
  catchAsync(async (req: Request, res: Response) => {
    const reference = String(req.query.reference || req.query.trxref || '');
    ok(res, 'Payment checked', await PaystackServices.verifyForUser(reference, req.user.id));
  }),
);

/** Ghana banks (type=ghipss) or mobile money networks (type=mobile_money) for payout forms. */
router.get(
  '/paystack/banks',
  auth(USER_ROLES.ARTISAN, USER_ROLES.USER, USER_ROLES.ADMIN, USER_ROLES.SUPER_ADMIN),
  catchAsync(async (req: Request, res: Response) => {
    const type = req.query.type === 'mobile_money' ? 'mobile_money' : 'ghipss';
    ok(res, 'Banks', await PaystackServices.listBanks(type));
  }),
);

export const PaymentRoutes = router;
