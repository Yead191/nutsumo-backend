import express, { Request, Response } from 'express';
import { StatusCodes } from 'http-status-codes';
import { USER_ROLES } from '../../../enums/user';
import auth from '../../middlewares/auth';
import catchAsync from '../../../shared/catchAsync';
import sendResponse from '../../../shared/sendResponse';
import { ContactBlockServices } from './contactBlock.service';

const router = express.Router();
const admins = auth(USER_ROLES.ADMIN, USER_ROLES.SUPER_ADMIN);

router.get(
  '/summary',
  admins,
  catchAsync(async (_req: Request, res: Response) =>
    sendResponse(res, {
      statusCode: StatusCodes.OK,
      success: true,
      message: 'Contact blocks summary retrieved',
      data: await ContactBlockServices.summary(),
    }),
  ),
);

router.get(
  '/',
  admins,
  catchAsync(async (req: Request, res: Response) => {
    const { items, pagination } = await ContactBlockServices.list(req.query);
    sendResponse(res, {
      statusCode: StatusCodes.OK,
      success: true,
      message: 'Contact blocks retrieved',
      data: items,
      pagination,
    });
  }),
);

export const ContactBlockRoutes = router;
