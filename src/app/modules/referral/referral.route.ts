import express from 'express';
import auth from '../../middlewares/auth';
import { USER_ROLES } from '../../../enums/user';
import { ReferralController } from './referral.controller';

const router = express.Router();

router.get(
  '/me',
  auth(USER_ROLES.USER, USER_ROLES.ARTISAN),
  ReferralController.getMySummary,
);

router.get(
  '/my-referrals',
  auth(USER_ROLES.USER, USER_ROLES.ARTISAN),
  ReferralController.getMyReferrals,
);

router.get(
  '/admin/stats',
  auth(USER_ROLES.ADMIN, USER_ROLES.SUPER_ADMIN),
  ReferralController.getReferralStatsAdmin,
);

router.get(
  '/admin',
  auth(USER_ROLES.ADMIN, USER_ROLES.SUPER_ADMIN),
  ReferralController.getAllReferralsAdmin,
);

// Public: lets the signup page show "Invited by <name>".
router.get('/validate/:code', ReferralController.validateCode);

export const ReferralRoutes = router;
