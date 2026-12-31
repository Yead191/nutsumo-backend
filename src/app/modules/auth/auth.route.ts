import express, { NextFunction, Request, Response } from 'express';
import { USER_ROLES } from '../../../enums/user';
import auth from '../../middlewares/auth';
import validateRequest from '../../middlewares/validateRequest';
import { AuthController } from './auth.controller';
import { AuthValidation } from './auth.validation';
import fileUploadHandler from '../../middlewares/fileUploadHandler';
import rateLimit from 'express-rate-limit';
const router = express.Router();

// Codes are 4 digits: cap guesses per IP.
const codeLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 20,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  message: { success: false, message: 'Too many attempts. Please wait a few minutes and try again.' },
});

// Each code request may send a paid text message: cap them per IP.
// Generous enough for many people behind one mobile carrier IP.
const sendLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 15,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  message: { success: false, message: 'Too many code requests. Please wait a few minutes and try again.' },
});

router.post(
  '/login',
  validateRequest(AuthValidation.createLoginZodSchema),
  AuthController.loginUser,
);

router.post(
  '/google-login',
  validateRequest(AuthValidation.googleLoginZodSchema),
  AuthController.loginWithGoogle,
);

router.post(
  '/forget-password',
  sendLimiter,
  validateRequest(AuthValidation.createForgetPasswordZodSchema),
  AuthController.forgetPassword,
);

// Resend a sign-up or reset code, by text or email (same as forget-password).
router.post(
  '/resend-otp',
  sendLimiter,
  validateRequest(AuthValidation.createForgetPasswordZodSchema),
  AuthController.forgetPassword,
);

router.post(
  '/verify-email',
  codeLimiter,
  validateRequest(AuthValidation.createVerifyEmailZodSchema),
  AuthController.verifyEmail,
);

// Phone verified with Firebase: the app or website sends the Firebase ID token.
router.post(
  '/verify-phone',
  codeLimiter,
  validateRequest(AuthValidation.createVerifyPhoneZodSchema),
  AuthController.verifyPhone,
);
router.post(
  '/reset-password',
  validateRequest(AuthValidation.createResetPasswordZodSchema),
  AuthController.resetPassword,
);

router.post(
  '/change-password',
  auth(),
  validateRequest(AuthValidation.createChangePasswordZodSchema),
  AuthController.changePassword,
);
// router.post('/register', validateRequest(AuthValidation.createRegisterZodSchema), AuthController.registerUser)
router.post(
  '/register',
  sendLimiter,
  validateRequest(AuthValidation.createRegisterUserZodSchema),
  AuthController.registerUser,
);
router.post(
  '/register/vendor',
  fileUploadHandler(),
  validateRequest(AuthValidation.createRegisterVendorZodSchema),
  AuthController.registerVendor,
);

// Only the signed-in person can send or read their own ID documents.
router.post(
  '/verify-identity',
  auth(),
  fileUploadHandler([
    { name: 'nidFront' },
    { name: 'nidBack' },
    { name: 'selfie' },
  ]),
  AuthController.verifyIdentity,
);

router.get('/identity-status', auth(), AuthController.getIdentityStatus);

export const AuthRoutes = router;
