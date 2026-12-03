import { Request, Response } from 'express';
import { StatusCodes } from 'http-status-codes';
import { z } from 'zod';
import catchAsync from '../../../shared/catchAsync';
import sendResponse from '../../../shared/sendResponse';
import { TrackingServices } from './booking.tracking';

export const trackingPointSchema = z.object({
  lat: z.coerce.number().min(-90).max(90),
  lng: z.coerce.number().min(-180).max(180),
  accuracy: z.coerce.number().min(0).nullable().optional(),
  heading: z.coerce.number().min(0).max(360).nullable().optional(),
  speed: z.coerce.number().min(0).nullable().optional(),
});

export const TrackingValidation = {
  pointSchema: z.object({ body: trackingPointSchema }),
  destinationSchema: z.object({
    body: z.object({
      lat: z.coerce.number().min(-90).max(90),
      lng: z.coerce.number().min(-180).max(180),
    }),
  }),
};

const respond = (res: Response, message: string, data: unknown) =>
  sendResponse(res, {
    statusCode: StatusCodes.OK,
    success: true,
    message,
    data,
  });

const getTracking = catchAsync(async (req: Request, res: Response) => {
  const result = await TrackingServices.getTracking(req.params.id, req.user.id);
  respond(res, 'Tracking retrieved successfully', result);
});

const startTrip = catchAsync(async (req: Request, res: Response) => {
  const result = await TrackingServices.startTrip(
    req.params.id,
    req.user.id,
    trackingPointSchema.parse(req.body),
  );
  respond(res, 'Live location sharing started', result);
});

const updateLocation = catchAsync(async (req: Request, res: Response) => {
  const result = await TrackingServices.updateLocation(
    req.params.id,
    req.user.id,
    trackingPointSchema.parse(req.body),
  );
  respond(res, 'Location updated', result);
});

const markArrived = catchAsync(async (req: Request, res: Response) => {
  const result = await TrackingServices.markArrived(req.params.id, req.user.id);
  respond(res, 'Marked as arrived', result);
});

const stopTrip = catchAsync(async (req: Request, res: Response) => {
  const result = await TrackingServices.stopTrip(req.params.id, req.user.id);
  respond(res, 'Live location sharing stopped', result);
});

const setDestination = catchAsync(async (req: Request, res: Response) => {
  const result = await TrackingServices.setDestination(
    req.params.id,
    req.user.id,
    TrackingValidation.destinationSchema.shape.body.parse(req.body),
  );
  respond(res, 'Destination updated', result);
});

export const TrackingController = {
  getTracking,
  startTrip,
  updateLocation,
  markArrived,
  stopTrip,
  setDestination,
};
