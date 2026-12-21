import express, { Request, Response } from 'express';
import { StatusCodes } from 'http-status-codes';
import { z } from 'zod';
import { USER_ROLES } from '../../../enums/user';
import auth from '../../middlewares/auth';
import fileUploadHandler from '../../middlewares/fileUploadHandler';
import validateRequest from '../../middlewares/validateRequest';
import catchAsync from '../../../shared/catchAsync';
import sendResponse from '../../../shared/sendResponse';
import { getMultipleFilesPath } from '../../../shared/getFilePath';
import { ChatAdminServices } from './chat.admin.service';

const router = express.Router();
const staff = auth(USER_ROLES.ADMIN, USER_ROLES.SUPER_ADMIN);
const imageUpload = fileUploadHandler([
  { name: 'image', maxCount: 5 },
  { name: 'images', maxCount: 5 },
]);

const objectId = z.string().regex(/^[a-f\d]{24}$/i, 'Invalid ID');
const idParams = z.object({ params: z.object({ id: objectId }) });

const ok = (res: Response, message: string, data: unknown, extra: Record<string, unknown> = {}) =>
  sendResponse(res, { statusCode: StatusCodes.OK, success: true, message, data, ...extra });

router.get(
  '/unread-count',
  staff,
  catchAsync(async (_req: Request, res: Response) => ok(res, 'Unread count retrieved', await ChatAdminServices.unreadTotal())),
);

router.get(
  '/people',
  staff,
  catchAsync(async (req: Request, res: Response) => ok(res, 'People retrieved', await ChatAdminServices.searchPeople(req.query))),
);

router
  .route('/conversations')
  .get(
    staff,
    catchAsync(async (req: Request, res: Response) => {
      const { items, pagination } = await ChatAdminServices.list(req.query);
      return ok(res, 'Conversations retrieved', items, { pagination });
    }),
  )
  .post(
    staff,
    validateRequest(z.object({ body: z.object({ userId: objectId }) })),
    catchAsync(async (req: Request, res: Response) =>
      ok(res, 'Conversation ready', await ChatAdminServices.openForUser(req.body.userId)),
    ),
  );

router.get(
  '/conversations/:id',
  staff,
  validateRequest(idParams),
  catchAsync(async (req: Request, res: Response) => ok(res, 'Conversation retrieved', await ChatAdminServices.getOne(req.params.id))),
);

router
  .route('/conversations/:id/messages')
  .get(
    staff,
    validateRequest(idParams),
    catchAsync(async (req: Request, res: Response) =>
      ok(res, 'Messages retrieved', await ChatAdminServices.getMessages(req.params.id, req.query)),
    ),
  )
  .post(
    staff,
    imageUpload,
    validateRequest(
      z.object({
        params: z.object({ id: objectId }),
        body: z.object({ text: z.string().max(4000, 'Message is too long').optional() }),
      }),
    ),
    catchAsync(async (req: Request, res: Response) => {
      const images = [
        ...(getMultipleFilesPath(req.files, 'image') || []),
        ...(getMultipleFilesPath(req.files, 'images') || []),
      ];
      const data = await ChatAdminServices.send(req.params.id, req.user.id, req.body.text || '', images);
      return sendResponse(res, { statusCode: StatusCodes.CREATED, success: true, message: 'Message sent', data });
    }),
  );

router.patch(
  '/conversations/:id/read',
  staff,
  validateRequest(idParams),
  catchAsync(async (req: Request, res: Response) => ok(res, 'Marked as read', await ChatAdminServices.markRead(req.params.id, req.user.id))),
);

export const ChatAdminRoutes = router;
