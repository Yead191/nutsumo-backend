import { NextFunction, Request, Response } from 'express';
import fs from 'fs/promises';
import ContactInfoError from '../../errors/ContactInfoError';
import { screenImages } from '../../shared/imageScreen';

const isImage = (file: Express.Multer.File) =>
  file.mimetype.startsWith('image/') ||
  (file.mimetype === 'application/octet-stream' &&
    /\.(jpe?g|png|webp|heic|heif)$/i.test(file.originalname));

// Where the photo was going, for the admin log.
const PLACES: Array<[string, string]> = [
  ['/user', 'profile photo'],
  ['/portfolio', 'portfolio photo'],
  ['/job', 'job photo'],
  ['/chat', 'chat photo'],
];
const placeOf = (req: Request) =>
  PLACES.find(([prefix]) => req.baseUrl.replace(/s$/, '').endsWith(prefix))?.[1] ?? 'photo';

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
      new ContactInfoError(
        `This photo shows contact details${what}. For everyone's protection, contact stays on Nutsumo. Please upload a photo without them.`,
        { source: 'photo', where: placeOf(req), found: result.found },
      ),
    );
  } catch (error) {
    return next(error);
  }
};

export default screenUploads;
