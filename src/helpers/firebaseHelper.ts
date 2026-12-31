import jwt, { JwtHeader } from 'jsonwebtoken';
import { StatusCodes } from 'http-status-codes';
import config from '../config';
import ApiError from '../errors/ApiError';
import { normalizePhone } from '../shared/phone';

/**
 * Checks Firebase Authentication ID tokens without the Admin SDK, as described
 * in "Verify ID tokens using a third-party JWT library" in the Firebase docs:
 * RS256, signed by one of Google's securetoken keys, for our project.
 */
const CERTS_URL =
  'https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com';

/** A phone sign-in older than this can't be used to verify an account. */
const MAX_AUTH_AGE_SEC = 15 * 60;

let certCache: { certs: Record<string, string>; expiresAt: number } | null = null;

const getCerts = async (): Promise<Record<string, string>> => {
  if (certCache && certCache.expiresAt > Date.now()) return certCache.certs;
  const res = await fetch(CERTS_URL);
  if (!res.ok) throw new Error(`Firebase certs request failed: ${res.status}`);
  const certs = (await res.json()) as Record<string, string>;
  const maxAge = Number(/max-age=(\d+)/.exec(res.headers.get('cache-control') || '')?.[1] || 3600);
  certCache = { certs, expiresAt: Date.now() + maxAge * 1000 };
  return certs;
};

const isConfigured = () => Boolean(config.firebase.projectId);

const invalid = (message = 'Phone verification failed. Please try again.') =>
  new ApiError(StatusCodes.BAD_REQUEST, message);

/**
 * Verifies a Firebase ID token from a phone sign-in and returns the phone
 * number it proves, in E.164 form ("+233241234567").
 */
const verifyPhoneToken = async (idToken: string): Promise<string> => {
  if (!isConfigured()) {
    throw new ApiError(StatusCodes.SERVICE_UNAVAILABLE, 'Phone verification is not available right now.');
  }
  const projectId = config.firebase.projectId;

  const decoded = jwt.decode(idToken, { complete: true });
  const header = decoded?.header as JwtHeader | undefined;
  if (!decoded || header?.alg !== 'RS256' || !header.kid) throw invalid();

  let certs = await getCerts();
  if (!certs[header.kid]) {
    // Google rotates keys: refresh once before giving up.
    certCache = null;
    certs = await getCerts();
  }
  const cert = certs[header.kid];
  if (!cert) throw invalid();

  let payload: jwt.JwtPayload;
  try {
    payload = jwt.verify(idToken, cert, {
      algorithms: ['RS256'],
      audience: projectId,
      issuer: `https://securetoken.google.com/${projectId}`,
    }) as jwt.JwtPayload;
  } catch {
    throw invalid('Phone verification expired or is invalid. Please verify your number again.');
  }

  const now = Math.floor(Date.now() / 1000);
  const authTime = Number(payload.auth_time);
  if (!payload.sub || !authTime || authTime > now + 60) throw invalid();
  if (now - authTime > MAX_AUTH_AGE_SEC) {
    throw invalid('Phone verification expired. Please verify your number again.');
  }
  if (payload.firebase?.sign_in_provider !== 'phone') throw invalid();

  const phone = normalizePhone(payload.phone_number);
  if (!phone) throw invalid();
  return phone;
};

export const firebaseHelper = { isConfigured, verifyPhoneToken };
