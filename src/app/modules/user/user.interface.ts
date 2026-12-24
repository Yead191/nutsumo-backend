import { Model, Types } from 'mongoose';
import { USER_ROLES } from '../../../enums/user';
import { IArtisanProfile } from '../artisanProfile/artisanProfile.interface';

export interface IUser {
  name: string;
  email: string;
  password?: string;
  image?: string;
  role: USER_ROLES;
  googleId?: string;
  authType?: 'credentials' | 'google';

  subscription?: Types.ObjectId;

  verified: boolean;

  status: 'active' | 'blocked' | 'rejected' | 'pending';
  rejectionReason?: string;

  mustChangePassword: boolean;
  phone?: string;
  phoneVerified?: boolean;
  location?: string;
  postCode?: string;
  serviceLatitude?: number;
  serviceLongitude?: number;
  serviceRadiusKm?: number;

  // Identity Verification (NID Front, Back & Selfie)
  idCardFront?: string;
  idCardBack?: string;
  selfie?: string;
  trade?: string;

  /**
   * Staff (ADMIN) access: the dashboard sections this person may use. Undefined
   * means full access (admins created before staff roles existed).
   */
  staffPermissions?: string[];
  /** Job title shown in the dashboard, e.g. "Support agent". */
  staffTitle?: string;
  identityStatus?: 'not_submitted' | 'pending' | 'verified' | 'needs_update';
  identityRejectionReason?: string;

  // Referral tracking: who invited whom (rewards live in the referral module)
  referralCode?: string;
  referredBy?: Types.ObjectId | null;
  referredAt?: Date | null;
  /** Fraud checks for referrals: where the account signed up / signs in from. */
  signupIp?: string;
  deviceIds?: string[];
  pushTokens?: { token: string; platform: 'ios' | 'android'; updatedAt: Date }[];

  // Reference to separated ArtisanProfile module
  artisanProfile?: Types.ObjectId | IArtisanProfile;

  // Backward compatibility convenience accessors (hydrated from artisanProfile)
  businessName?: string;
  bio?: string;
  experienceYears?: number;
  availabilityStatus?: 'Available' | 'Booked' | 'Unavailable';

  /** Customer's saved card for automatic recurring payments (Stripe). */
  paymentProfile?: {
    stripeCustomerId?: string | null;
    paymentMethodId?: string | null;
    cardBrand?: string | null;
    cardLast4?: string | null;
    cardExpMonth?: number | null;
    cardExpYear?: number | null;
    savedAt?: Date | null;
    provider?: 'stripe' | 'paystack';
    paystackAuthorizationCode?: string | null;
    paystackEmail?: string | null;
    paystackCustomerCode?: string | null;
  };

  stripeAccountInfo?: {
    accountId?: string;
    loginUrl?: string;
    charges_enabled?: boolean;
    payouts_enabled?: boolean;
    details_submitted?: boolean;
  };

  authentication?: {
    isResetPassword: boolean;
    oneTimeCode: number;
    channel?: 'sms' | 'email' | null;
    expireAt: Date;
  };
}

export type UserModal = {
  isExistUserById(id: string): any;
  isExistUserByEmail(email: string): any;
  isMatchPassword(password: string, hashPassword: string): boolean;
} & Model<IUser>;
