import { NextFunction, Request, Response } from 'express';
import fs from 'fs/promises';
import { StatusCodes } from 'http-status-codes';
import ApiError from '../../errors/ApiError';
import { screenImages } from '../../shared/imageScreen';

const isImage = (file: Express.Multer.File) =>
  file.mimetype.startsWith('image/') ||
  (file.mimetype === 'application/octet-stream' &&
    /\.(jpe?g|png|webp|heic|heif)$/i.test(file.originalname));

const allFiles = (req: Request): Express.Multer.File[] => {
  const files = req.files;
  if (!files) return req.file ? [req.file] : [];
  return Array.isArray(files) ? files : Object.values(files).flat();
};

/**
 * Put after fileUploadHandler on routes where other people will see the photo
 * (profile picture, portfolio, job photos, chat photos). Photos showing phone
 * numbers or other contact details are deleted and the request is refused.
 */
const screenUploads = () => async (req: Request, _res: Response, next: NextFunction) => {
  try {
    const files = allFiles(req);
    const images = files.filter(isImage);
    if (!images.length) return next();

    const result = await screenImages(images.map(f => f.path));
    if (!result.flagged) return next();

    // Nothing from this request is kept.
    await Promise.all(files.map(f => fs.unlink(f.path).catch(() => undefined)));
    const what = result.found.length ? ` (${result.found.slice(0, 3).join(', ')})` : '';
    return next(
      new ApiError(
        StatusCodes.BAD_REQUEST,
        `This photo shows contact details${what}. For everyone's protection, contact stays on Nutsumo. Please upload a photo without them.`,
      ),
    );
  } catch (error) {
    return next(error);
  }
};

export default screenUploads;
