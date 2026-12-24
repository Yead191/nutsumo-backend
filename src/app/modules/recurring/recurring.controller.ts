import { Request, Response } from 'express';
import { StatusCodes } from 'http-status-codes';
import catchAsync from '../../../shared/catchAsync';
import sendResponse from '../../../shared/sendResponse';
import { RecurringServices } from './recurring.service';
import { RecurringPayments } from './recurring.payment';

const reply = (res: Response, message: string, data: unknown, statusCode = StatusCodes.OK) =>
  sendResponse(res, { statusCode, success: true, message, data });

const rebook = catchAsync(async (req: Request, res: Response) => {
  const plan = await RecurringServices.createFromBooking(req.user.id, req.body);
  reply(res, 'Request sent to the pro', plan, StatusCodes.CREATED);
});

const getMyPlans = catchAsync(async (req: Request, res: Response) => {
  reply(res, 'Recurring plans retrieved', await RecurringServices.getMyPlans(req.user.id, req.user.role, req.query));
});

const getPlan = catchAsync(async (req: Request, res: Response) => {
  reply(res, 'Recurring plan retrieved', await RecurringServices.getPlan(req.params.id, req.user.id, req.user.role));
});

const respond = catchAsync(async (req: Request, res: Response) => {
  const plan = await RecurringServices.respond(req.params.id, req.user.id, req.body.accept, req.body.reason);
  reply(res, req.body.accept ? 'Plan accepted' : 'Plan declined', plan);
});

const pause = catchAsync(async (req: Request, res: Response) => {
  reply(res, 'Plan paused', await RecurringServices.pause(req.params.id, req.user.id));
});

const resume = catchAsync(async (req: Request, res: Response) => {
  reply(res, 'Plan resumed', await RecurringServices.resume(req.params.id, req.user.id));
});

const skipNext = catchAsync(async (req: Request, res: Response) => {
  reply(res, 'Next visit skipped', await RecurringServices.skipNext(req.params.id, req.user.id));
});

const reschedule = catchAsync(async (req: Request, res: Response) => {
  reply(res, 'Plan updated', await RecurringServices.reschedule(req.params.id, req.user.id, req.body));
});

const cancel = catchAsync(async (req: Request, res: Response) => {
  reply(res, 'Plan cancelled', await RecurringServices.cancel(req.params.id, req.user.id, req.body?.reason));
});

const setAutoPay = catchAsync(async (req: Request, res: Response) => {
  reply(res, req.body.autoPay ? 'Automatic payments on' : 'Automatic payments off', await RecurringServices.setAutoPay(req.params.id, req.user.id, req.body.autoPay));
});

const getCard = catchAsync(async (req: Request, res: Response) => {
  reply(res, 'Saved card retrieved', await RecurringPayments.getSavedCard(req.user.id));
});

const setupCard = catchAsync(async (req: Request, res: Response) => {
  reply(res, 'Card page created', await RecurringPayments.createCardSetupSession(req.user.id, req.body?.provider));
});

const verifyCard = catchAsync(async (req: Request, res: Response) => {
  reply(res, 'Card saved', await RecurringPayments.saveCardFromSetupSession(req.body.sessionId || req.body.reference, req.user.id));
});

const removeCard = catchAsync(async (req: Request, res: Response) => {
  await RecurringPayments.removeSavedCard(req.user.id);
  reply(res, 'Card removed', null);
});

const getAllAdmin = catchAsync(async (req: Request, res: Response) => {
  const result = await RecurringServices.getAllPlansAdmin(req.query);
  sendResponse(res, {
    statusCode: StatusCodes.OK,
    success: true,
    message: 'Recurring plans retrieved',
    data: { plans: result.plans, summary: result.summary },
    pagination: result.pagination,
  });
});

const getOneAdmin = catchAsync(async (req: Request, res: Response) => {
  reply(res, 'Recurring plan retrieved', await RecurringServices.getPlanAdmin(req.params.id));
});

const cancelAdmin = catchAsync(async (req: Request, res: Response) => {
  reply(res, 'Plan cancelled', await RecurringServices.cancelPlanAdmin(req.params.id, req.user.id, req.body?.reason));
});

export const RecurringController = {
  getAllAdmin,
  getOneAdmin,
  cancelAdmin,
  rebook,
  getMyPlans,
  getPlan,
  respond,
  pause,
  resume,
  skipNext,
  reschedule,
  cancel,
  setAutoPay,
  getCard,
  setupCard,
  verifyCard,
  removeCard,
};
