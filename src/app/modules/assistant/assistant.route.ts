import express from 'express';
import rateLimit from 'express-rate-limit';
import { Secret } from 'jsonwebtoken';
import config from '../../../config';
import { jwtHelper } from '../../../helpers/jwtHelper';
import validateRequest from '../../middlewares/validateRequest';
import { AssistantController } from './assistant.controller';
import { AssistantValidations } from './assistant.validation';
import auth from '../../middlewares/auth';
import { USER_ROLES } from '../../../enums/user';

const router = express.Router();

// Every message costs model tokens, and guests can use the assistant: cap it per IP.
const assistantLimiter = rateLimit({
  windowMs: 10 * 60 * 1000,
  limit: 30,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  message: { success: false, message: 'Too many messages. Please wait a few minutes and try again.' },
});

// Writing help is lighter and used while typing: its own, roomier budget.
const writeLimiter = rateLimit({
  windowMs: 10 * 60 * 1000,
  limit: 60,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  message: { success: false, message: 'Too many requests. Please wait a few minutes and try again.' },
});

/** Signed-in users get booking help; a missing or expired token just means "guest". */
const optionalAuth: express.RequestHandler = (req, _res, next) => {
  const header = req.headers.authorization;
  if (header?.startsWith('Bearer ')) {
    try {
      req.user = jwtHelper.verifyToken(header.slice(7), config.jwt.jwt_secret as Secret);
    } catch {
      // Treat as a guest.
    }
  }
  next();
};

router.post(
  '/chat',
  assistantLimiter,
  optionalAuth,
  validateRequest(AssistantValidations.chatValidationSchema),
  AssistantController.chat,
);

// "Write with AI" wherever people type: drafting a job, searching, polishing text.
router.post(
  '/write',
  writeLimiter,
  optionalAuth,
  validateRequest(AssistantValidations.writeValidationSchema),
  AssistantController.write,
);

// Admin: support & dispute desk for tickets opened through the assistant.
router.get(
  '/tickets',
  auth(USER_ROLES.ADMIN, USER_ROLES.SUPER_ADMIN),
  AssistantController.listTickets,
);
router
  .route('/tickets/:id')
  .get(auth(USER_ROLES.ADMIN, USER_ROLES.SUPER_ADMIN), AssistantController.getTicket)
  .patch(
    auth(USER_ROLES.ADMIN, USER_ROLES.SUPER_ADMIN),
    validateRequest(AssistantValidations.updateTicketValidationSchema),
    AssistantController.updateTicket,
  );

export const AssistantRoutes = router;
