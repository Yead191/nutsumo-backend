import { StatusCodes } from 'http-status-codes';
import { JwtPayload } from 'jsonwebtoken';
import { USER_ROLES } from '../../../enums/user';
import ApiError from '../../../errors/ApiError';
import { emailHelper } from '../../../helpers/emailHelper';
import { emailTemplate } from '../../../shared/emailTemplate';
import unlinkFile from '../../../shared/unlinkFile';
import generateOTP from '../../../util/generateOTP';
import { normalizePhone } from '../../../shared/phone';
import { IUser } from './user.interface';
import { User } from './user.model';
import { ArtisanProfile } from '../artisanProfile/artisanProfile.model';
import { AuthHelper } from '../auth/auth.helper';
import { Response } from 'express';
import mongoose from 'mongoose';
import QueryBuilder from '../../builder/QueryBuilder';
import { Secret } from 'jsonwebtoken';
import config from '../../../config';
import { jwtHelper } from '../../../helpers/jwtHelper';
import { Booking } from '../booking/booking.model';
import { assertNoContactInfo } from '../../../shared/contactPrivacy';

const createUserToDB = async (payload: Partial<IUser>, res: Response) => {
  const isExist = await User.findOne({ email: payload.email });
  if (isExist) {
    if (isExist.status === 'blocked')
      throw new ApiError(
        StatusCodes.BAD_REQUEST,
        'You don’t have permission to access this content.It looks like your account has been deactivated.',
      );
    if (!isExist.verified) {
      return await AuthHelper.unverifiedAccountHandle(payload.email!, res);
    }
    throw new ApiError(StatusCodes.BAD_REQUEST, 'Email already exist!');
  }
  const createUser = await User.create(payload);
  if (!createUser) {
    throw new ApiError(StatusCodes.BAD_REQUEST, 'Failed to create user');
  }

  //send email
  const otp = generateOTP();
  const values = {
    name: createUser.name,
    otp: otp,
    email: createUser.email!,
  };
  const createAccountTemplate = emailTemplate.createAccount(values);
  emailHelper.sendEmail(createAccountTemplate);

  //save to DB
  const authentication = {
    oneTimeCode: otp,
    expireAt: new Date(Date.now() + 3 * 60000),
  };
  await User.findOneAndUpdate(
    { _id: createUser._id },
    { $set: { authentication } },
  );

  return createUser;
};

const getUserProfileFromDB = async (
  user: JwtPayload,
): Promise<Partial<IUser>> => {
  const { id } = user;
  const isExistUser = await User.findOne({ _id: id })
    .populate('subscription')
    .populate('artisanProfile');

  if (!isExistUser) {
    throw new ApiError(StatusCodes.BAD_REQUEST, "User doesn't exist!");
  }

  // If user is an artisan and has no artisanProfile linked yet, auto-create/link
  if (isExistUser.role === USER_ROLES.ARTISAN && !isExistUser.artisanProfile) {
    let profile = await ArtisanProfile.findOne({ user: id });
    if (!profile) {
      profile = await ArtisanProfile.create({
        user: id,
        businessName: isExistUser.name ? `${isExistUser.name} Services` : '',
        trade: isExistUser.trade || '',
        location: isExistUser.location || '',
        availabilityStatus: 'Available',
      });
    }
    await User.findByIdAndUpdate(id, { $set: { artisanProfile: profile._id } });
    (isExistUser as any).artisanProfile = profile;
  }

  // Ensure backward compatibility: decorate top-level fields from artisanProfile if present
  const userObj: any = isExistUser.toObject ? isExistUser.toObject() : isExistUser;
  if (userObj.artisanProfile && typeof userObj.artisanProfile === 'object') {
    const ap = userObj.artisanProfile;
    if (ap.businessName && !userObj.businessName) userObj.businessName = ap.businessName;
    if (ap.bio && !userObj.bio) userObj.bio = ap.bio;
    if (ap.experienceYears !== undefined && userObj.experienceYears === undefined)
      userObj.experienceYears = ap.experienceYears;
    if (ap.availabilityStatus)
      userObj.availabilityStatus = ap.availabilityStatus;
    if (ap.postCode !== undefined)
      userObj.postCode = ap.postCode;
    if (ap.serviceRadiusKm !== undefined) userObj.serviceRadiusKm = ap.serviceRadiusKm;
    if (ap.serviceLatitude !== undefined) userObj.serviceLatitude = ap.serviceLatitude;
    if (ap.serviceLongitude !== undefined) userObj.serviceLongitude = ap.serviceLongitude;
    if (ap.acceptRate !== undefined) userObj.acceptRate = ap.acceptRate;
    if (ap.responseTimeMinutes !== undefined)
      userObj.responseTimeMinutes = ap.responseTimeMinutes;
    if (ap.responseSamples !== undefined) userObj.responseSamples = ap.responseSamples;
  }

  return userObj;
};

const updateProfileToDB = async (
  user: JwtPayload,
  payload: Partial<IUser>,
): Promise<Partial<IUser | null>> => {
  const { id } = user;
  const isExistUser = await User.findById(id);
  if (!isExistUser) {
    throw new ApiError(StatusCodes.BAD_REQUEST, "User doesn't exist!");
  }

  const extra = payload as Partial<IUser> & { skills?: string[]; tools?: string[] };
  // Phone stays private; these fields are shown to other people.
  assertNoContactInfo({
    name: payload.name,
    bio: payload.bio,
    'business name': payload.businessName,
    profession: payload.trade,
    skills: extra.skills,
    tools: extra.tools,
  });

  const updateData: Record<string, any> = {};

  // Common User & Artisan Fields
  if (payload.name !== undefined) updateData.name = payload.name;
  if (payload.image !== undefined) updateData.image = payload.image;
  if (payload.phone !== undefined && payload.phone !== isExistUser.phone) {
    // A new number must be in international form and is no longer verified.
    const phone = payload.phone ? normalizePhone(payload.phone) : '';
    if (phone === null) {
      throw new ApiError(
        StatusCodes.BAD_REQUEST,
        'Please enter your phone number with the country code, e.g. +233 24 123 4567.',
      );
    }
    if (phone !== isExistUser.phone) {
      updateData.phone = phone;
      updateData.phoneVerified = false;
    }
  }
  if (payload.location !== undefined) updateData.location = payload.location;
  if (payload.trade !== undefined) updateData.trade = payload.trade;
  if (payload.postCode !== undefined) updateData.postCode = payload.postCode;

  //unlink file here
  if (payload.image && isExistUser.image !== payload.image) {
    unlinkFile(isExistUser.image!);
  }

  // Pass professional artisan fields to ArtisanProfile module
  const artisanFields: Record<string, any> = {};
  if (payload.businessName !== undefined)
    artisanFields.businessName = payload.businessName;
  if (payload.bio !== undefined) artisanFields.bio = payload.bio;
  if (extra.skills !== undefined) artisanFields.skills = extra.skills;
  if (extra.tools !== undefined) artisanFields.tools = extra.tools;
  if (payload.location !== undefined) artisanFields.location = payload.location;
  if (payload.trade !== undefined) artisanFields.trade = payload.trade;
  if (payload.experienceYears !== undefined)
    artisanFields.experienceYears = payload.experienceYears;
  if (payload.availabilityStatus !== undefined)
    artisanFields.availabilityStatus = payload.availabilityStatus;
  if (payload.postCode !== undefined)
    artisanFields.postCode = payload.postCode;
  if (payload.serviceLatitude !== undefined)
    artisanFields.serviceLatitude = payload.serviceLatitude;
  if (payload.serviceLongitude !== undefined)
    artisanFields.serviceLongitude = payload.serviceLongitude;
  if (payload.serviceRadiusKm !== undefined)
    artisanFields.serviceRadiusKm = payload.serviceRadiusKm;
  if (
    typeof payload.serviceLatitude === 'number' &&
    typeof payload.serviceLongitude === 'number'
  ) {
    artisanFields.baseLocation = {
      type: 'Point',
      coordinates: [payload.serviceLongitude, payload.serviceLatitude],
    };
  }

  // Only professionals have a worker profile. A customer saving their address
  // must not get one, or they would show up in professional search.
  if (isExistUser.role === USER_ROLES.ARTISAN) {
    const updatedProfile = await ArtisanProfile.findOneAndUpdate(
      { user: id },
      { $set: artisanFields },
      {
        new: true,
        upsert: true,
        runValidators: true,
        setDefaultsOnInsert: true,
      },
    );
    updateData.artisanProfile = updatedProfile._id;
  }

  const updateDoc = await User.findOneAndUpdate(
    { _id: id },
    { $set: updateData },
    {
      new: true,
      runValidators: true,
    },
  )
    .populate('subscription')
    .populate('artisanProfile');

  const resultObj: any = updateDoc?.toObject ? updateDoc.toObject() : updateDoc;
  if (resultObj?.artisanProfile && typeof resultObj.artisanProfile === 'object') {
    const ap = resultObj.artisanProfile;
    if (ap.businessName) resultObj.businessName = ap.businessName;
    if (ap.bio) resultObj.bio = ap.bio;
    if (ap.experienceYears !== undefined) resultObj.experienceYears = ap.experienceYears;
    if (ap.availabilityStatus) resultObj.availabilityStatus = ap.availabilityStatus;
    if (ap.postCode !== undefined) resultObj.postCode = ap.postCode;
    if (ap.serviceRadiusKm !== undefined) resultObj.serviceRadiusKm = ap.serviceRadiusKm;
    if (ap.serviceLatitude !== undefined) resultObj.serviceLatitude = ap.serviceLatitude;
    if (ap.serviceLongitude !== undefined) resultObj.serviceLongitude = ap.serviceLongitude;
  }

  return resultObj;
};

const getAllUsersFromDB = async (query: Record<string, any>) => {
  const filter: Record<string, any> = {};

  if (query.role) {
    filter.role = query.role;
    delete query.role;
  } else {
    filter.role = { $nin: [USER_ROLES.SUPER_ADMIN, USER_ROLES.ADMIN] };
  }

  if (query.identityStatus) {
    filter.identityStatus = query.identityStatus;
    delete query.identityStatus;
  }

  if (query.verified !== undefined) {
    filter.verified = query.verified === 'true' || query.verified === true;
    delete query.verified;
  }

  const userQuery = new QueryBuilder(
    User.find(filter)
      .select('-password -authentication')
      .populate('subscription')
      .populate('artisanProfile'),
    query,
  )
    .search(['name', 'email', 'phone'])
    .filter()
    .sort()
    .fields()
    .paginate();

  const [users, pagination] = await Promise.all([
    userQuery.modelQuery.lean(),
    userQuery.getPaginationInfo(),
  ]);

  return { users, pagination };
};

const getUserStatsFromDB = async () => {
  const now = new Date();
  const startOfMonth = new Date(now.getFullYear(), now.getMonth(), 1);

  const [
    totalUsers,
    activeUsers,
    blockedUsers,
    pendingUsers,
    verifiedUsers,
    unverifiedUsers,
    roleCounts,
    newThisMonth,
    pendingVerifications,
    verifiedArtisans,
  ] = await Promise.all([
    User.countDocuments({
      role: { $nin: [USER_ROLES.SUPER_ADMIN, USER_ROLES.ADMIN] },
    }),
    User.countDocuments({
      status: 'active',
      role: { $nin: [USER_ROLES.SUPER_ADMIN, USER_ROLES.ADMIN] },
    }),
    User.countDocuments({
      status: 'blocked',
      role: { $ne: USER_ROLES.SUPER_ADMIN },
    }),
    User.countDocuments({
      status: 'pending',
      role: { $ne: USER_ROLES.SUPER_ADMIN },
    }),
    User.countDocuments({
      verified: true,
      role: { $ne: USER_ROLES.SUPER_ADMIN },
    }),
    User.countDocuments({
      verified: false,
      role: { $ne: USER_ROLES.SUPER_ADMIN },
    }),
    User.aggregate([
      { $match: { role: { $ne: USER_ROLES.SUPER_ADMIN } } },
      { $group: { _id: '$role', count: { $sum: 1 } } },
    ]),
    User.countDocuments({
      createdAt: { $gte: startOfMonth },
      role: { $ne: USER_ROLES.SUPER_ADMIN },
    }),
    User.countDocuments({
      identityStatus: 'pending',
    }),
    User.countDocuments({
      role: USER_ROLES.ARTISAN,
      identityStatus: 'verified',
    }),
  ]);

  const roles: Record<string, number> = {
    USER: 0,
    ARTISAN: 0,
    VENDOR: 0,
    ADMIN: 0,
  };
  roleCounts.forEach((r: { _id: string; count: number }) => {
    if (r._id) {
      roles[r._id] = r.count;
    }
  });

  return {
    totalUsers,
    activeUsers,
    blockedUsers,
    pendingUsers,
    verifiedUsers,
    unverifiedUsers,
    regularUsers: roles.USER || 0,
    artisans: roles.ARTISAN || 0,
    vendors: roles.VENDOR || 0,
    admins: roles.ADMIN || 0,
    pendingVerifications,
    verifiedArtisans,
    newThisMonth,
  };
};

const getUserService = async (user: JwtPayload, id: any) => {
  if (!mongoose.Types.ObjectId.isValid(id)) {
    throw new ApiError(StatusCodes.BAD_REQUEST, 'Invalid user id');
  }

  const isAdmin = [USER_ROLES.SUPER_ADMIN, USER_ROLES.ADMIN].includes(
    user.role,
  );

  let result;
  if (isAdmin) {
    result = await User.findById(id)
      .select('-password -authentication')
      .populate('subscription')
      .populate('artisanProfile')
      .populate('referredBy', 'name email image role referralCode');
  } else {
    // Contact privacy: other users never get email/phone from this endpoint.
    result = await User.findById(id)
      .select(
        'name role location trade verified status image createdAt artisanProfile',
      )
      .populate('artisanProfile');
  }

  if (!result) {
    throw new ApiError(StatusCodes.NOT_FOUND, "User doesn't exist!");
  }

  return result;
};

// change status of user (toggle or explicit status)
const changeStatusOfUser = async (
  id: string,
  status?: string,
  rejectionReason?: string,
  identityStatus?: string,
  identityRejectionReason?: string,
) => {
  if (!mongoose.Types.ObjectId.isValid(id)) {
    throw new ApiError(StatusCodes.BAD_REQUEST, 'Invalid user id');
  }

  const isExistUser = await User.findById(id);

  if (!isExistUser) {
    throw new ApiError(StatusCodes.NOT_FOUND, "User doesn't exist!");
  }

  const updateData: Record<string, any> = {};

  if (status) {
    updateData.status = status;
    // Rejection reason is only allowed for blocked/rejected users
    if (status === 'blocked' || status === 'rejected') {
      if (rejectionReason !== undefined) {
        updateData.rejectionReason = rejectionReason;
      }
    } else {
      updateData.rejectionReason = '';
    }
  } else if (!identityStatus) {
    updateData.status = isExistUser.status === 'active' ? 'blocked' : 'active';
  }

  if (identityStatus) {
    updateData.identityStatus = identityStatus;
    if (identityStatus === 'verified') {
      updateData.verified = true;
      updateData.identityRejectionReason = '';
      if (!status) {
        updateData.status = 'active';
      }
    } else if (identityStatus === 'needs_update') {
      updateData.identityRejectionReason =
        identityRejectionReason || rejectionReason || '';
    }
  }

  const result = await User.findByIdAndUpdate(
    id,
    { $set: updateData },
    { new: true },
  ).select('-password -authentication');

  return result;
};

// update user by admin
const updateUserByAdmin = async (id: string, payload: Partial<IUser>) => {
  if (!mongoose.Types.ObjectId.isValid(id)) {
    throw new ApiError(StatusCodes.BAD_REQUEST, 'Invalid user id');
  }

  const isExistUser = await User.findById(id);
  if (!isExistUser) {
    throw new ApiError(StatusCodes.NOT_FOUND, "User doesn't exist!");
  }

  const allowedFields = [
    'name',
    'email',
    'phone',
    'role',
    'trade',
    'status',
    'verified',
    'company',
    'interest',
    'rejectionReason',
    'identityStatus',
    'identityRejectionReason',
    'idCardFront',
    'idCardBack',
    'selfie',
  ];
  const updateData: Record<string, any> = {};

  for (const field of allowedFields) {
    if ((payload as any)[field] !== undefined) {
      updateData[field] = (payload as any)[field];
    }
  }
  if (payload.status !== 'blocked' && payload.status !== 'rejected') {
    updateData.rejectionReason = '';
  }
  if (payload.identityStatus === 'verified') {
    updateData.identityRejectionReason = '';
    updateData.verified = true;
  }

  const result = await User.findByIdAndUpdate(
    id,
    { $set: updateData },
    { new: true, runValidators: true },
  ).select('-password -authentication');

  return result;
};

const deleteUserService = async (id: string) => {
  if (!mongoose.Types.ObjectId.isValid(id)) {
    throw new ApiError(StatusCodes.BAD_REQUEST, 'Invalid user id');
  }

  const isExistUser = await User.findById(id);
  if (!isExistUser) {
    throw new ApiError(StatusCodes.NOT_FOUND, "User doesn't exist!");
  }
  if (isExistUser.image) {
    unlinkFile(isExistUser.image);
  }
  const result = await User.deleteOne({ _id: id });
  return result;
};

const deleteMultipleUsersService = async (ids: string[]) => {
  if (!ids || !Array.isArray(ids) || ids.length === 0) {
    throw new ApiError(
      StatusCodes.BAD_REQUEST,
      'Please provide an array of user IDs to delete',
    );
  }

  const validIds = ids.filter(id => mongoose.Types.ObjectId.isValid(id));
  if (validIds.length === 0) {
    throw new ApiError(StatusCodes.BAD_REQUEST, 'No valid user IDs provided');
  }

  const users = await User.find({ _id: { $in: validIds } });
  for (const user of users) {
    if (user.image && !user.image.startsWith('http')) {
      unlinkFile(user.image);
    }
  }

  const result = await User.deleteMany({ _id: { $in: validIds } });
  return {
    deletedCount: result.deletedCount,
  };
};

/**
 * One account, two sides: switch between customer (USER) and professional
 * (ARTISAN). Bookings, chats, reviews, wallet and referrals all hang off the
 * same user id, so nothing is lost when switching back and forth.
 * Professionals still need identity verification before they can quote.
 */
const ACTIVE_BOOKING_STATUSES = [
  'CONFIRMED',
  'IN_PROGRESS',
  'DELIVERED',
  'REVISION_REQUESTED',
  'DISPUTED',
];

const switchRoleToDB = async (userId: string, targetRole: USER_ROLES) => {
  if (![USER_ROLES.USER, USER_ROLES.ARTISAN].includes(targetRole)) {
    throw new ApiError(StatusCodes.BAD_REQUEST, 'You can switch between customer and professional only.');
  }
  const user = await User.findById(userId).select('name email role status identityStatus artisanProfile trade');
  if (!user) {
    throw new ApiError(StatusCodes.NOT_FOUND, "User doesn't exist!");
  }
  if (![USER_ROLES.USER, USER_ROLES.ARTISAN].includes(user.role)) {
    throw new ApiError(StatusCodes.FORBIDDEN, 'Admin accounts cannot switch roles.');
  }
  if (user.status === 'blocked' || user.status === 'rejected') {
    throw new ApiError(StatusCodes.FORBIDDEN, 'This account cannot switch roles. Please contact support.');
  }

  if (user.role !== targetRole) {
    const update: Record<string, unknown> = { role: targetRole };
    if (targetRole === USER_ROLES.ARTISAN && !user.artisanProfile) {
      const existing = await ArtisanProfile.findOne({ user: user._id });
      const profile =
        existing ||
        (await ArtisanProfile.create({
          user: user._id,
          businessName: user.name ? `${user.name} Services` : '',
          trade: user.trade || '',
          availabilityStatus: 'Available',
        }));
      update.artisanProfile = profile._id;
    }
    await User.updateOne({ _id: user._id }, { $set: update });
  }

  // Work still open on the side the user is leaving: the UI warns about it.
  const leavingField = targetRole === USER_ROLES.ARTISAN ? 'customer' : 'artisan';
  const openElsewhere = await Booking.countDocuments({
    [leavingField]: user._id,
    status: { $in: ACTIVE_BOOKING_STATUSES },
  });

  const accessToken = jwtHelper.createToken(
    { id: user._id, role: targetRole, email: user.email, name: user.name },
    config.jwt.jwt_secret as Secret,
    config.jwt.jwt_expire_in as string,
  );

  return {
    accessToken,
    role: targetRole,
    identityStatus: user.identityStatus || 'not_submitted',
    needsVerification:
      targetRole === USER_ROLES.ARTISAN && user.identityStatus !== 'verified',
    activeBookingsInOtherRole: openElsewhere,
  };
};

/** Remember a phone for push notifications (a token belongs to one account at a time). */
const registerPushTokenToDB = async (userId: string, token: string, platform: 'ios' | 'android' = 'android') => {
  await User.updateMany({ _id: { $ne: userId }, 'pushTokens.token': token }, { $pull: { pushTokens: { token } } });
  await User.updateOne({ _id: userId }, { $pull: { pushTokens: { token } } });
  await User.updateOne(
    { _id: userId },
    { $push: { pushTokens: { $each: [{ token, platform, updatedAt: new Date() }], $slice: -5 } } },
  );
  return { registered: true };
};

const removePushTokenFromDB = async (userId: string, token: string) => {
  await User.updateOne({ _id: userId }, { $pull: { pushTokens: { token } } });
  return { removed: true };
};

export const UserService = {
  registerPushTokenToDB,
  removePushTokenFromDB,
  switchRoleToDB,
  createUserToDB,
  getUserProfileFromDB,
  updateProfileToDB,
  getAllUsersFromDB,
  getUserStatsFromDB,
  getUserService,
  changeStatusOfUser,
  updateUserByAdmin,
  deleteUserService,
  deleteMultipleUsersService,
};
