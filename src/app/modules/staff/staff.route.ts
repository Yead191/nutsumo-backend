import express from 'express';
import { USER_ROLES } from '../../../enums/user';
import auth from '../../middlewares/auth';
import validateRequest from '../../middlewares/validateRequest';
import { StaffController } from './staff.controller';
import { StaffValidation } from './staff.validation';

const router = express.Router();
const staff = auth(USER_ROLES.ADMIN, USER_ROLES.SUPER_ADMIN);

// Any staff member: what may I open?
router.get('/me', staff, StaffController.myAccess);

// Full-access admins only (checked in the service).
router.get('/', staff, StaffController.list);
router.post('/', staff, validateRequest(StaffValidation.createStaffSchema), StaffController.create);
router
  .route('/:id')
  .patch(staff, validateRequest(StaffValidation.updateStaffSchema), StaffController.update)
  .delete(staff, StaffController.remove);

export const StaffRoutes = router;
