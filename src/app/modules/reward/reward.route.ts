import express from 'express';
import { z } from 'zod';
import auth from '../../middlewares/auth';
import validateRequest from '../../middlewares/validateRequest';
import { USER_ROLES } from '../../../enums/user';
import { RewardController } from './reward.controller';

const router = express.Router();
// Customers earn rewards; a professional who also books jobs keeps the same account.
const member = auth(USER_ROLES.USER, USER_ROLES.ARTISAN);
const admin = auth(USER_ROLES.ADMIN, USER_ROLES.SUPER_ADMIN);

const adjustSchema = z.object({
  body: z
    .object({
      points: z.coerce
        .number()
        .int()
        .refine((v) => v !== 0, 'Points cannot be 0')
        .refine((v) => Math.abs(v) <= 10_000_000, 'That is too many points'),
      reason: z.string().trim().min(3, 'Give a reason').max(200),
    })
    .strict(),
});

router.get('/me', member, RewardController.getMyRewards);
router.get('/me/history', member, RewardController.getMyHistory);
router.get('/preview/:bookingId', member, RewardController.previewForBooking);

router.get('/admin/overview', admin, RewardController.getOverviewAdmin);
router.get('/admin/accounts', admin, RewardController.listAccountsAdmin);
router.get('/admin/accounts/:userId/history', admin, RewardController.getUserHistoryAdmin);
router.post('/admin/accounts/:userId/adjust', admin, validateRequest(adjustSchema), RewardController.adjustAdmin);

export const RewardRoutes = router;
