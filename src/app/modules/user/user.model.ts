import bcrypt from 'bcrypt';
import { StatusCodes } from 'http-status-codes';
import { model, Schema } from 'mongoose';
import config from '../../../config';
import { USER_ROLES } from '../../../enums/user';
import ApiError from '../../../errors/ApiError';
import { IUser, UserModal } from './user.interface';
import { generateUniqueReferralCode } from '../referral/referral.utils';

const userSchema = new Schema<IUser, UserModal>(
  {
    name: {
      type: String,
      required: true,
    },
    role: {
      type: String,
      enum: Object.values(USER_ROLES),
      required: true,
      default: USER_ROLES.USER,
    },
    email: {
      type: String,
      required: true,
      unique: true,
      lowercase: true,
    },
    password: {
      type: String,
      // required: true,
      select: 0,
      minlength: 8,
    },
    image: {
      type: String,
      default: 'https://i.ibb.co/z5YHLV9/profile.png',
    },
    phone: {
      type: String,
      default: '',
    },
    // Set once the person types back a code we texted to `phone`.
    phoneVerified: {
      type: Boolean,
      default: false,
    },
    status: {
      type: String,
      enum: ['active', 'blocked', 'rejected', 'pending'],
      default: 'active',
    },
    rejectionReason: {
      type: String,
      default: '',
    },
    verified: {
      type: Boolean,
      default: false,
    },

    googleId: {
      type: String,
      default: null,
    },
    authType: {
      type: String,
      enum: ['credentials', 'google'],
      default: 'credentials',
    },

    subscription: {
      type: Schema.Types.ObjectId,
      ref: 'Subscription',
    },

    // Identity Verification (NID Front, Back & Selfie)
    idCardFront: {
      type: String,
      default: '',
    },
    idCardBack: {
      type: String,
      default: '',
    },
    selfie: {
      type: String,
      default: '',
    },
    trade: {
      type: String,
      default: '',
    },
    staffPermissions: {
      type: [String],
      default: undefined,
    },
    staffTitle: {
      type: String,
      trim: true,
    },
    identityStatus: {
      type: String,
      enum: ['not_submitted', 'pending', 'verified', 'needs_update'],
      default: 'not_submitted',
    },
    identityRejectionReason: {
      type: String,
      default: '',
    },

    location: {
      type: String,
      default: '',
      trim: true,
    },

    postCode: {
      type: String,
      default: '',
      trim: true,
    },

    // Referral tracking: every user gets a shareable code; referredBy is set
    // once, at signup, when they joined through someone else's link.
    referralCode: {
      type: String,
      trim: true,
      uppercase: true,
    },
    referredBy: {
      type: Schema.Types.ObjectId,
      ref: 'User',
      default: null,
    },
    referredAt: {
      type: Date,
      default: null,
    },
    // Referral fraud checks (duplicate accounts, self-referrals). Never sent to clients.
    signupIp: { type: String, default: '', select: false },
    deviceIds: { type: [String], default: [], select: false },

    // Expo push tokens of the user's phones (mobile app), for calls and alerts.
    pushTokens: {
      type: [
        {
          _id: false,
          token: { type: String, required: true },
          platform: { type: String, enum: ['ios', 'android'], default: 'android' },
          updatedAt: { type: Date, default: Date.now },
        },
      ],
      default: [],
      select: false,
    },

    // Reference to separated ArtisanProfile module
    artisanProfile: {
      type: Schema.Types.ObjectId,
      ref: 'ArtisanProfile',
    },

    paymentProfile: {
      stripeCustomerId: { type: String, default: null },
      paymentMethodId: { type: String, default: null },
      cardBrand: { type: String, default: null },
      cardLast4: { type: String, default: null },
      cardExpMonth: { type: Number, default: null },
      cardExpYear: { type: Number, default: null },
      savedAt: { type: Date, default: null },
      // Which provider holds the saved card for auto-pay.
      provider: { type: String, enum: ['stripe', 'paystack'], default: 'stripe' },
      paystackAuthorizationCode: { type: String, default: null },
      paystackEmail: { type: String, default: null },
      paystackCustomerCode: { type: String, default: null },
    },

    stripeAccountInfo: {
      accountId: { type: String, default: null },
      loginUrl: { type: String, default: null },
      charges_enabled: { type: Boolean, default: false },
      payouts_enabled: { type: Boolean, default: false },
      details_submitted: { type: Boolean, default: false },
    },

    authentication: {
      type: {
        isResetPassword: {
          type: Boolean,
          default: false,
        },
        oneTimeCode: {
          type: Number,
          default: null,
        },
        // Where the current code was sent: 'sms' or 'email'.
        channel: {
          type: String,
          default: null,
        },
        expireAt: {
          type: Date,
          default: null,
        },
      },
      select: 0,
    },
  },
  {
    timestamps: true,
    toJSON: { virtuals: true },
    toObject: { virtuals: true },
  },
);

// Virtual relationship to ArtisanProfile
userSchema.virtual('artisanProfileData', {
  ref: 'ArtisanProfile',
  localField: '_id',
  foreignField: 'user',
  justOne: true,
});

// Performance indexes
userSchema.index({ role: 1, status: 1 });
userSchema.index({ createdAt: -1 });
userSchema.index({ referralCode: 1 }, { unique: true, sparse: true });
userSchema.index({ referredBy: 1, createdAt: -1 });
userSchema.index({ deviceIds: 1 });

//exist user check
userSchema.statics.isExistUserById = async (id: string) => {
  const isExist = await User.findById(id);
  return isExist;
};

userSchema.statics.isExistUserByEmail = async (email: string) => {
  const isExist = await User.findOne({ email });
  return isExist;
};

//is match password
userSchema.statics.isMatchPassword = async (
  password: string,
  hashPassword: string,
): Promise<boolean> => {
  return await bcrypt.compare(password, hashPassword);
};

//check user
userSchema.pre('save', async function (this: any, next) {
  //check user only for new records
  if (this.isNew) {
    const isExist = await User.findOne({ email: this.email });
    if (isExist) {
      throw new ApiError(StatusCodes.BAD_REQUEST, 'Email already exist!');
    }
    if (!this.referralCode) {
      this.referralCode = await generateUniqueReferralCode();
    }
  }

  //password hash only if present and modified
  if (this.isModified('password') && this.password) {
    this.password = await bcrypt.hash(
      this.password,
      Number(config.bcrypt_salt_rounds),
    );
  }
  next();
});

export const User = model<IUser, UserModal>('User', userSchema);
