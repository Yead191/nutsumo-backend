import { StatusCodes } from 'http-status-codes';
import ApiError from '../../../errors/ApiError';
import { distanceKm } from '../../../shared/geo';
import { logger } from '../../../shared/logger';
import { userRoom } from '../chat/chat.constants';
import { NotificationServices } from '../notification/notification.service';
import { Booking } from './booking.model';
import { BOOKING_STATUSES } from './booking.constants';
import { IBookingTracking } from './booking.interface';

/**
 * Live location tracking for on-site jobs.
 *
 * Privacy rules:
 * - Only the professional can start sharing, by an explicit "I'm on my way"
 *   action; the browser asks them for location permission.
 * - Only the booking's customer and professional can see it (admins can't).
 * - Only the latest point is stored, never a route history, and it is
 *   cleared as soon as the trip ends (arrived, stopped, or work started).
 * - Tracking is only possible while the booking is active.
 */

export const TRACKING_EVENTS = {
  /** server -> both participants: the latest tracking state */
  UPDATE: 'tracking:update',
  /** professional -> server: a new GPS point */
  LOCATION: 'tracking:location',
} as const;

const TRACKABLE_STATUSES: string[] = [
  BOOKING_STATUSES.CONFIRMED,
  BOOKING_STATUSES.IN_PROGRESS,
  BOOKING_STATUSES.REVISION_REQUESTED,
];

/** Within this distance of the destination the trip counts as arrived. */
const ARRIVAL_RADIUS_KM = 0.1;
/** "Arriving soon" notification threshold. */
const ARRIVING_SOON_MINUTES = 5;
/** Ignore GPS points that arrive faster than this (client flooding). */
const MIN_UPDATE_INTERVAL_MS = 2000;
/** Straight-line distance x this ~ road distance. */
const ROAD_FACTOR = 1.35;
/** Assumed urban driving speed when the device reports none. */
const DEFAULT_SPEED_KMH = 30;

export type TrackingPointInput = {
  lat: number;
  lng: number;
  accuracy?: number | null;
  heading?: number | null;
  speed?: number | null;
};

const estimate = (
  point: TrackingPointInput,
  destination?: { lat: number; lng: number } | null,
) => {
  if (!destination) return { distanceKm: null, etaMinutes: null };
  const km = distanceKm(point.lat, point.lng, destination.lat, destination.lng);
  const reportedKmh =
    typeof point.speed === 'number' && point.speed > 1.5
      ? point.speed * 3.6
      : null;
  const speedKmh = reportedKmh
    ? Math.min(Math.max(reportedKmh, 15), 80)
    : DEFAULT_SPEED_KMH;
  const etaMinutes = Math.max(1, Math.ceil(((km * ROAD_FACTOR) / speedKmh) * 60));
  return { distanceKm: Number(km.toFixed(2)), etaMinutes };
};

const loadBooking = async (bookingId: string) => {
  const booking = await Booking.findById(bookingId)
    .populate('job', 'title location latitude longitude workMode')
    .populate('artisan', 'name image')
    .populate('customer', 'name image');
  if (!booking) throw new ApiError(StatusCodes.NOT_FOUND, 'Booking not found');
  return booking;
};

type LoadedBooking = Awaited<ReturnType<typeof loadBooking>>;

const idOf = (ref: any) => String(ref?._id ?? ref);

const isOnSite = (booking: LoadedBooking) =>
  (booking.job as any)?.workMode !== 'REMOTE';

const jobDestination = (booking: LoadedBooking) => {
  const job = booking.job as any;
  if (typeof job?.latitude === 'number' && typeof job?.longitude === 'number') {
    return { lat: job.latitude, lng: job.longitude, source: 'JOB' as const };
  }
  return null;
};

const assertArtisan = (booking: LoadedBooking, artisanId: string) => {
  if (idOf(booking.artisan) !== artisanId) {
    throw new ApiError(
      StatusCodes.FORBIDDEN,
      'Only the assigned professional can share location for this booking',
    );
  }
};

const assertTrackable = (booking: LoadedBooking) => {
  if (!isOnSite(booking)) {
    throw new ApiError(
      StatusCodes.BAD_REQUEST,
      'Live tracking is only available for on-site jobs',
    );
  }
  if (!TRACKABLE_STATUSES.includes(booking.status)) {
    throw new ApiError(
      StatusCodes.BAD_REQUEST,
      `Live tracking is not available while the booking is ${booking.status}`,
    );
  }
};

/** What participants see. Location is only exposed during an active trip. */
const toView = (booking: LoadedBooking) => {
  const t = (booking.tracking || { status: 'IDLE' }) as IBookingTracking;
  const active = t.status === 'EN_ROUTE' && TRACKABLE_STATUSES.includes(booking.status);
  return {
    bookingId: String(booking._id),
    status: active || t.status !== 'EN_ROUTE' ? t.status : 'ENDED',
    isOnSite: isOnSite(booking),
    canTrack: isOnSite(booking) && TRACKABLE_STATUSES.includes(booking.status),
    startedAt: t.startedAt ?? null,
    arrivedAt: t.arrivedAt ?? null,
    endedAt: t.endedAt ?? null,
    lastLocation: active ? t.lastLocation ?? null : null,
    destination: t.destination ?? jobDestination(booking),
    distanceKm: active ? t.distanceKm ?? null : null,
    etaMinutes: active ? t.etaMinutes ?? null : null,
    artisan: booking.artisan,
  };
};

const broadcast = (booking: LoadedBooking) => {
  const view = toView(booking);
  const io = global.socketServer;
  if (io) {
    for (const id of [idOf(booking.customer), idOf(booking.artisan)]) {
      io.to(userRoom(id)).emit(TRACKING_EVENTS.UPDATE, view);
    }
  }
  return view;
};

const notifyCustomer = (
  booking: LoadedBooking,
  title: string,
  message: string,
) => {
  NotificationServices.createNotification({
    receiver: (booking.customer as any)?._id ?? booking.customer,
    title,
    message,
    refId: booking._id,
    path: `/account/bookings/${booking._id}`,
    seen: false,
    type: 'tracking',
  } as any).catch(error => logger.error('Tracking notification failed', error));
};

const artisanName = (booking: LoadedBooking) =>
  (booking.artisan as any)?.name || 'Your professional';

const toPoint = (input: TrackingPointInput) => ({
  lat: input.lat,
  lng: input.lng,
  accuracy: input.accuracy ?? null,
  heading: input.heading ?? null,
  speed: input.speed ?? null,
  updatedAt: new Date(),
});

const startTrip = async (
  bookingId: string,
  artisanId: string,
  point: TrackingPointInput,
) => {
  const booking = await loadBooking(bookingId);
  assertArtisan(booking, artisanId);
  assertTrackable(booking);

  const previous = booking.tracking as IBookingTracking | undefined;
  const destination =
    previous?.destination?.source === 'CUSTOMER'
      ? previous.destination
      : jobDestination(booking);
  const { distanceKm: km, etaMinutes } = estimate(point, destination);

  booking.set('tracking', {
    status: 'EN_ROUTE',
    startedAt: new Date(),
    arrivedAt: null,
    endedAt: null,
    lastLocation: toPoint(point),
    destination,
    distanceKm: km,
    etaMinutes,
    arrivingSoonNotified: false,
  });
  await booking.save();

  notifyCustomer(
    booking,
    'Your professional is on the way 🚗',
    `${artisanName(booking)} is heading to you for Booking #${booking.bookingNumber}${
      etaMinutes ? ` (about ${etaMinutes} min away)` : ''
    }. Open the booking to follow them live.`,
  );
  return broadcast(booking);
};

const markArrived = async (bookingId: string, artisanId: string) => {
  const booking = await loadBooking(bookingId);
  assertArtisan(booking, artisanId);
  if (booking.tracking?.status !== 'EN_ROUTE') {
    throw new ApiError(StatusCodes.BAD_REQUEST, 'You are not sharing a trip');
  }
  return arrive(booking);
};

const arrive = async (booking: LoadedBooking) => {
  booking.set('tracking.status', 'ARRIVED');
  booking.set('tracking.arrivedAt', new Date());
  booking.set('tracking.lastLocation', null);
  booking.set('tracking.distanceKm', null);
  booking.set('tracking.etaMinutes', null);
  await booking.save();

  notifyCustomer(
    booking,
    'Your professional has arrived 📍',
    `${artisanName(booking)} has arrived for Booking #${booking.bookingNumber}.`,
  );
  return broadcast(booking);
};

const updateLocation = async (
  bookingId: string,
  artisanId: string,
  point: TrackingPointInput,
) => {
  const booking = await loadBooking(bookingId);
  assertArtisan(booking, artisanId);
  assertTrackable(booking);
  const tracking = booking.tracking as IBookingTracking | undefined;
  if (tracking?.status !== 'EN_ROUTE') {
    throw new ApiError(
      StatusCodes.BAD_REQUEST,
      'Start the trip before sending your location',
    );
  }

  const last = tracking.lastLocation?.updatedAt?.getTime() ?? 0;
  if (Date.now() - last < MIN_UPDATE_INTERVAL_MS) return toView(booking);

  const { distanceKm: km, etaMinutes } = estimate(point, tracking.destination);
  if (km !== null && km <= ARRIVAL_RADIUS_KM) return arrive(booking);

  booking.set('tracking.lastLocation', toPoint(point));
  booking.set('tracking.distanceKm', km);
  booking.set('tracking.etaMinutes', etaMinutes);

  const soon =
    etaMinutes !== null &&
    etaMinutes <= ARRIVING_SOON_MINUTES &&
    !tracking.arrivingSoonNotified;
  if (soon) booking.set('tracking.arrivingSoonNotified', true);
  await booking.save();

  if (soon) {
    notifyCustomer(
      booking,
      'Arriving soon ⏱️',
      `${artisanName(booking)} is about ${etaMinutes} min away.`,
    );
  }
  return broadcast(booking);
};

const stopTrip = async (bookingId: string, artisanId: string) => {
  const booking = await loadBooking(bookingId);
  assertArtisan(booking, artisanId);
  if (booking.tracking?.status !== 'EN_ROUTE') return toView(booking);

  booking.set('tracking.status', 'ENDED');
  booking.set('tracking.endedAt', new Date());
  booking.set('tracking.lastLocation', null);
  booking.set('tracking.distanceKm', null);
  booking.set('tracking.etaMinutes', null);
  await booking.save();

  notifyCustomer(
    booking,
    'Location sharing stopped',
    `${artisanName(booking)} stopped sharing their live location for Booking #${booking.bookingNumber}.`,
  );
  return broadcast(booking);
};

/** The customer can pin where the professional should come to. */
const setDestination = async (
  bookingId: string,
  customerId: string,
  point: { lat: number; lng: number },
) => {
  const booking = await loadBooking(bookingId);
  if (idOf(booking.customer) !== customerId) {
    throw new ApiError(
      StatusCodes.FORBIDDEN,
      'Only the customer can set the destination',
    );
  }
  assertTrackable(booking);

  const destination = { lat: point.lat, lng: point.lng, source: 'CUSTOMER' as const };
  booking.set('tracking.destination', destination);
  const tracking = booking.tracking as IBookingTracking | undefined;
  if (tracking?.status === 'EN_ROUTE' && tracking.lastLocation) {
    const { distanceKm: km, etaMinutes } = estimate(tracking.lastLocation, destination);
    booking.set('tracking.distanceKm', km);
    booking.set('tracking.etaMinutes', etaMinutes);
  }
  if (!booking.tracking?.status) booking.set('tracking.status', 'IDLE');
  await booking.save();
  return broadcast(booking);
};

const getTracking = async (bookingId: string, userId: string) => {
  const booking = await loadBooking(bookingId);
  const allowed = [idOf(booking.customer), idOf(booking.artisan)];
  if (!allowed.includes(userId)) {
    throw new ApiError(
      StatusCodes.FORBIDDEN,
      'Only the customer and professional on this booking can view tracking',
    );
  }
  return toView(booking);
};

/**
 * Called when work starts: the professional is on site, so an open trip is
 * closed as arrived and their location stops being shared.
 */
const closeTripOnWorkStart = async (bookingId: string) => {
  try {
    const booking = await loadBooking(bookingId);
    if (booking.tracking?.status === 'EN_ROUTE') await arrive(booking);
  } catch (error) {
    logger.error('Failed to close live tracking trip', error);
  }
};

export const TrackingServices = {
  startTrip,
  updateLocation,
  markArrived,
  stopTrip,
  setDestination,
  getTracking,
  closeTripOnWorkStart,
};
