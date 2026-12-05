import express from 'express';
import auth from '../../middlewares/auth';
import { USER_ROLES } from '../../../enums/user';
import validateRequest from '../../middlewares/validateRequest';
import { ReferralController } from './referral.controller';
import { ReferralValidation } from './referral.validation';

const router = express.Router();
const member = auth(USER_ROLES.USER, USER_ROLES.ARTISAN);
const admin = auth(USER_ROLES.ADMIN, USER_ROLES.SUPER_ADMIN);

// Public: lets the signup page show "Invited by <name>".
router.get('/validate/:code', ReferralController.validateCode);

// Referral dashboard and wallet (customers and professionals alike)
router.get('/me', member, ReferralController.getMySummary);
router.get('/my-referrals', member, ReferralController.getMyReferrals);
router.post('/invites', member, validateRequest(ReferralValidation.invite), ReferralController.logInvite);
router.get('/wallet', member, ReferralController.getMyWallet);
router.get('/earnings', member, ReferralController.getMyEarnings);
router.get('/transactions', member, ReferralController.getMyTransactions);
router.get('/withdrawals', member, ReferralController.getMyWithdrawals);
router.post('/withdraw', member, validateRequest(ReferralValidation.withdraw), ReferralController.withdraw);

// Admin
router.get('/admin/stats', admin, ReferralController.getReferralStatsAdmin);
router.get('/admin/referrals', admin, ReferralController.getAllReferralsAdmin);
router.patch(
  '/admin/referrals/:id',
  admin,
  validateRequest(ReferralValidation.referralAction),
  ReferralController.adminReferralAction,
);
router.get('/admin/earnings', admin, ReferralController.getEarningsAdmin);
router.patch(
  '/admin/earnings/:id',
  admin,
  validateRequest(ReferralValidation.earningAction),
  ReferralController.adminEarningAction,
);
router.get('/admin/withdrawals', admin, ReferralController.getWithdrawalsAdmin);
router.patch(
  '/admin/withdrawals/:id',
  admin,
  validateRequest(ReferralValidation.withdrawalAction),
  ReferralController.processWithdrawal,
);
router
  .route('/admin/campaigns')
  .get(admin, ReferralController.listCampaignsAdmin)
  .post(admin, validateRequest(ReferralValidation.createCampaign), ReferralController.createCampaign);
router
  .route('/admin/campaigns/:id')
  .patch(admin, validateRequest(ReferralValidation.updateCampaign), ReferralController.updateCampaign)
  .delete(admin, ReferralController.deleteCampaign);

export const ReferralRoutes = router;
