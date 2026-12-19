import { Request, Response } from 'express';
import { StatusCodes } from 'http-status-codes';
import catchAsync from '../../../shared/catchAsync';
import sendResponse from '../../../shared/sendResponse';
import { StaffServices } from './staff.service';

const ok = (res: Response, message: string, data: unknown, statusCode = StatusCodes.OK) =>
  sendResponse(res, { statusCode, success: true, message, data });

const myAccess = catchAsync(async (req: Request, res: Response) =>
  ok(res, 'Access retrieved', await StaffServices.myAccess(req.user.id)),
);
const list = catchAsync(async (req: Request, res: Response) =>
  ok(res, 'Staff retrieved', await StaffServices.list(req.user.id)),
);
const create = catchAsync(async (req: Request, res: Response) =>
  ok(res, 'Staff member added', await StaffServices.create(req.user.id, req.body), StatusCodes.CREATED),
);
const update = catchAsync(async (req: Request, res: Response) =>
  ok(res, 'Staff member updated', await StaffServices.update(req.user.id, req.params.id, req.body)),
);
const remove = catchAsync(async (req: Request, res: Response) =>
  ok(res, 'Staff member removed', await StaffServices.remove(req.user.id, req.params.id)),
);

export const StaffController = { myAccess, list, create, update, remove };
