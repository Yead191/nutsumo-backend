import express from 'express';
import auth from '../../middlewares/auth';
import validateRequest from '../../middlewares/validateRequest';
import { USER_ROLES } from '../../../enums/user';
import { SettingsController } from './settings.controller';
import { SettingsValidation } from './settings.validation';

const router = express.Router();

router.get('/public', SettingsController.getPublicSettings);

router
  .route('/')
  .get(auth(USER_ROLES.ADMIN, USER_ROLES.SUPER_ADMIN), SettingsController.getAdminSettings)
  .patch(
    auth(USER_ROLES.ADMIN, USER_ROLES.SUPER_ADMIN),
    validateRequest(SettingsValidation.updateSettingsZodSchema),
    SettingsController.updateSettings,
  );

export const SettingsRoutes = router;
