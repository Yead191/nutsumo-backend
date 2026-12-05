import express from 'express';
import auth from '../../middlewares/auth';
import { USER_ROLES } from '../../../enums/user';
import { CallController } from './call.controller';

const router = express.Router();
const parties = auth(USER_ROLES.USER, USER_ROLES.ARTISAN);

router.get('/ice-servers', parties, CallController.getIceServers);
router.get('/history', parties, CallController.getHistory);
router.get('/active', parties, CallController.getActiveCall);
router.get('/can-call/:userId', parties, CallController.canCall);
router.post('/:id/decline', parties, CallController.declineCall);

export const CallRoutes = router;
