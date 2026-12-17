import express from 'express';
import auth from '../../middlewares/auth';
import validateRequest from '../../middlewares/validateRequest';
import { USER_ROLES } from '../../../enums/user';
import { RecurringController } from './recurring.controller';
import { RecurringValidation } from './recurring.validation';

const router = express.Router();
const customer = auth(USER_ROLES.USER);
const either = auth(USER_ROLES.USER, USER_ROLES.ARTISAN, USER_ROLES.ADMIN, USER_ROLES.SUPER_ADMIN);

// Saved card for automatic payments
router.get('/payment-method', customer, RecurringController.getCard);
router.delete('/payment-method', customer, RecurringController.removeCard);
router.post('/payment-method/setup', customer, RecurringController.setupCard);
router.post('/payment-method/verify', customer, validateRequest(RecurringValidation.verifyCard), RecurringController.verifyCard);

// Book again / start a recurring plan from a past booking
router.post('/rebook', customer, validateRequest(RecurringValidation.rebook), RecurringController.rebook);

// Admin dashboard
const admin = auth(USER_ROLES.ADMIN, USER_ROLES.SUPER_ADMIN);
router.get('/admin/all', admin, RecurringController.getAllAdmin);
router.get('/admin/:id', admin, RecurringController.getOneAdmin);
router.patch('/admin/:id/cancel', admin, validateRequest(RecurringValidation.cancel), RecurringController.cancelAdmin);

router.get('/my', either, RecurringController.getMyPlans);
router.get('/:id', either, RecurringController.getPlan);

router.patch('/:id/respond', auth(USER_ROLES.ARTISAN), validateRequest(RecurringValidation.respond), RecurringController.respond);
router.patch('/:id/pause', customer, RecurringController.pause);
router.patch('/:id/resume', customer, RecurringController.resume);
router.patch('/:id/skip-next', customer, RecurringController.skipNext);
router.patch('/:id/reschedule', customer, validateRequest(RecurringValidation.reschedule), RecurringController.reschedule);
router.patch('/:id/autopay', customer, validateRequest(RecurringValidation.autoPay), RecurringController.setAutoPay);
router.patch('/:id/cancel', auth(USER_ROLES.USER, USER_ROLES.ARTISAN), validateRequest(RecurringValidation.cancel), RecurringController.cancel);

export const RecurringRoutes = router;
