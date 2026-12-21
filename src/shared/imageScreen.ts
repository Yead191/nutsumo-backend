import Anthropic from '@anthropic-ai/sdk';
import { betaZodOutputFormat } from '@anthropic-ai/sdk/helpers/beta/zod';
import * as z from 'zod/v4';
import fs from 'fs/promises';
import { errorLogger, logger } from './logger';

/**
 * Photo check: finds contact details (phone or WhatsApp numbers, emails,
 * social handles, websites, QR codes) in uploaded photos, so people can't
 * use a profile picture or portfolio image to move work off Nutsumo.
 *
 * If the check can't run (no API key, API down), the upload goes through and
 * the problem is logged: a broken check must not stop people using the app.
 */
const MODEL = 'claude-opus-5-5';
const client = new Anthropic({ timeout: 30_000, maxRetries: 1 });

// The API takes images up to 5 MB; anything this wide is plenty to read text.
const MAX_SIDE = 1568;

const Verdict = z.object({
  images: z.array(
    z.object({
      index: z.number().describe('The image number, starting at 1.'),
      containsContactInfo: z
        .boolean()
        .describe('True when the image shows a way to contact someone outside the app.'),
      found: z
        .array(z.string())
        .describe('What was found, e.g. "phone number", "WhatsApp number", "email", "Instagram handle", "website", "QR code". Empty when nothing.'),
    }),
  ),
});

const SYSTEM = `You check photos uploaded to Nutsumo, a marketplace in Ghana where customers hire professionals. All contact must stay inside the app.
For each image, decide whether it shows contact details someone could use to reach a person outside the app: phone or WhatsApp numbers (any format, including Ghana numbers like 024 123 4567 or +233 24 123 4567), email addresses, social media handles or usernames, website addresses, or QR codes.
Do not flag numbers that are not contact details: prices, dates, times, sizes, measurements, model or part numbers, vehicle licence plates, house numbers or room numbers. A business name or logo alone is fine.`;

/** Loads an image as a small JPEG for the check, or null if it can't be read. */
const loadForCheck = async (filePath: string): Promise<string | null> => {
  try {
    const { default: sharp } = await import('sharp');
    const buffer = await sharp(filePath)
      .rotate()
      .resize({ width: MAX_SIDE, height: MAX_SIDE, fit: 'inside', withoutEnlargement: true })
      .jpeg({ quality: 82 })
      .toBuffer();
    return buffer.toString('base64');
  } catch (error) {
    // sharp missing or the file isn't an image it can read: send it as-is if small enough.
    try {
      const raw = await fs.readFile(filePath);
      if (raw.length > 3_500_000) return null;
      const isJpeg = raw[0] === 0xff && raw[1] === 0xd8;
      return isJpeg ? raw.toString('base64') : null;
    } catch {
      return null;
    }
  }
};

export type ScreenResult = { flagged: boolean; found: string[] };

/** Checks image files on disk. Returns which ones show contact details. */
export const screenImages = async (filePaths: string[]): Promise<ScreenResult> => {
  if (!filePaths.length) return { flagged: false, found: [] };
  if (!process.env.ANTHROPIC_API_KEY && !process.env.ANTHROPIC_AUTH_TOKEN) {
    logger.warn('Photo check skipped: ANTHROPIC_API_KEY is not set');
    return { flagged: false, found: [] };
  }

  const loaded = (await Promise.all(filePaths.map(loadForCheck))).filter(
    (data): data is string => !!data,
  );
  if (!loaded.length) return { flagged: false, found: [] };

  const content: Anthropic.Beta.BetaContentBlockParam[] = [];
  loaded.forEach((data, i) => {
    content.push({ type: 'text', text: `Image ${i + 1}:` });
    content.push({ type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data } });
  });
  content.push({ type: 'text', text: `Check all ${loaded.length} image(s).` });

  try {
    const response = await client.beta.messages.parse({
      model: MODEL,
      max_tokens: 2000,
      // A yes/no look at a few photos: low effort keeps uploads quick.
      output_config: { effort: 'low', format: betaZodOutputFormat(Verdict) },
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',
      system: [{ type: 'text', text: SYSTEM, cache_control: { type: 'ephemeral' } }],
      messages: [{ role: 'user', content }],
    });
    const verdict = response.parsed_output;
    if (response.stop_reason === 'refusal' || !verdict) {
      logger.warn(`Photo check gave no verdict (${response.stop_reason})`);
      return { flagged: false, found: [] };
    }
    const hits = verdict.images.filter(img => img.containsContactInfo);
    return {
      flagged: hits.length > 0,
      found: [...new Set(hits.flatMap(img => img.found))],
    };
  } catch (error) {
    errorLogger.error('Photo check failed; upload allowed', error);
    return { flagged: false, found: [] };
  }
};
