import { USER_ROLES } from "../enums/user";

export type IVerifyEmail = {
  email?: string;
  phone?: string;
  oneTimeCode: number;
};

/** Sent by clients that verify phones with Firebase themselves. */
export type PhoneVerifier = 'firebase';

export type ILoginData = {
  email: string;
  password: string;
  phoneVerifier?: PhoneVerifier;
};

export type IAuthResetPassword = {
  newPassword: string;
  confirmPassword: string;
};

export type IChangePassword = {
  currentPassword: string;
  newPassword: string;
  confirmPassword: string;
};

export type IRegisterData = {
  name: string
  email: string
  password: string
  role?: USER_ROLES
  phone?: string
  trade?: string
  company?: string
  interest?: string
  referralCode?: string
  phoneVerifier?: PhoneVerifier
  /** Set by the controller for referral fraud checks. */
  deviceId?: string
  signupIp?: string
}
export type IRegisterVendor = {
  fullName: string;
  email: string;
  password: string
  image?: string
  contactNo: string;
  company: string;
  jobTitle: string;
  bio: string;
  expertise: string[];
  yearsExperience: string;
  degree?: string;
  linkedin?: string;
  hourlyRate: number;
  availability: string;
  consultationTypes: string[];
};