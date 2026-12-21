import { StatusCodes } from 'http-status-codes';
import ApiError from './ApiError';

export type ContactBlockSource = 'photo' | 'text';

export interface ContactBlockDetails {
  source: ContactBlockSource;
  /** Where it was found, e.g. "bio", "quote message", "profile photo". */
  where: string;
  /** What was found, e.g. ["phone number"]. */
  found: string[];
  /** The text that was refused (text only), trimmed for the admin log. */
  excerpt?: string;
}

/**
 * A request refused because it held contact details. The error handler
 * records it so admins can see who keeps trying to move work off Nutsumo.
 */
class ContactInfoError extends ApiError {
  details: ContactBlockDetails;
  constructor(message: string, details: ContactBlockDetails) {
    super(StatusCodes.BAD_REQUEST, message);
    this.details = details;
  }
}

export default ContactInfoError;
