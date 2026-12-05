import { Request, Response } from 'express';
import { StatusCodes } from 'http-status-codes';
import catchAsync from '../../../shared/catchAsync';
import sendResponse from '../../../shared/sendResponse';
import { SettingsServices } from './settings.service';

const getPublicSettings = catchAsync(async (_req: Request, res: Response) => {
  const result = await SettingsServices.getPublicSettings();
  sendResponse(res, {
    statusCode: StatusCodes.OK,
    success: true,
    message: 'Platform settings retrieved successfully',
    data: result,
  });
});

const getAdminSettings = catchAsync(async (_req: Request, res: Response) => {
  const result = await SettingsServices.getAdminSettings();
  sendResponse(res, {
    statusCode: StatusCodes.OK,
    success: true,
    message: 'Platform settings retrieved successfully',
    data: result,
  });
});

const updateSettings = catchAsync(async (req: Request, res: Response) => {
  const result = await SettingsServices.updateSettings(req.user.id, req.body);
  sendResponse(res, {
    statusCode: StatusCodes.OK,
    success: true,
    message: 'Platform settings updated. New rates apply to bookings created from now on.',
    data: result,
  });
});

export const SettingsController = { getPublicSettings, getAdminSettings, updateSettings };
