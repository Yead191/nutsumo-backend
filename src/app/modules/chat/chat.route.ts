import express from 'express';
import auth from '../../middlewares/auth';
import validateRequest from '../../middlewares/validateRequest';
import fileUploadHandler from '../../middlewares/fileUploadHandler';
import screenUploads from '../../middlewares/screenUploads';
import { USER_ROLES } from '../../../enums/user';
import { ChatController } from './chat.controller';
import { ChatValidations } from './chat.validation';
import { ChatAdminRoutes } from './chat.admin.route';

const router = express.Router();
const chatUsers = auth(USER_ROLES.USER, USER_ROLES.ARTISAN);

const chatImageUpload = fileUploadHandler([
  { name: 'image', maxCount: 5 },
  { name: 'images', maxCount: 5 },
]);

router
  .route('/conversations')
  .get(chatUsers, ChatController.getMyConversations)
  .post(
    chatUsers,
    validateRequest(ChatValidations.startConversationValidationSchema),
    ChatController.startConversation,
  );

router.get('/unread-count', chatUsers, ChatController.getUnreadTotal);

// The signed-in customer's or professional's conversation with Nutsumo Support.
router.post('/support', chatUsers, ChatController.openMySupport);

// Staff inbox for support conversations.
router.use('/admin', ChatAdminRoutes);

router
  .route('/conversations/:id/messages')
  .get(
    chatUsers,
    validateRequest(ChatValidations.conversationIdValidationSchema),
    ChatController.getMessages,
  )
  .post(
    chatUsers,
    chatImageUpload,
    screenUploads(),
    validateRequest(ChatValidations.sendMessageValidationSchema),
    ChatController.sendMessage,
  );

router.patch(
  '/conversations/:id/read',
  chatUsers,
  validateRequest(ChatValidations.conversationIdValidationSchema),
  ChatController.markAsRead,
);

export const ChatRoutes = router;
