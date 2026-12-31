import { NextFunction, Request, Response } from 'express';
import { StatusCodes } from 'http-status-codes';
import catchAsync from '../../../shared/catchAsync';
import sendResponse from '../../../shared/sendResponse';
import { AuthService } from './auth.service';
import { AuthHelper } from './auth.helper';
import { getSingleFilePath } from '../../../shared/getFilePath';
import { ReferralServices } from '../referral/referral.service';

/** Install / browser id sent by the apps (body or header), for referral fraud checks. */
const deviceIdOf = (req: Request) =>
  String(req.body?.deviceId || req.get('x-device-id') || '').trim().slice(0, 100);

const verifyEmail = catchAsync(async (req: Request, res: Response) => {
  const { ...verifyData } = req.body;
  const result = await AuthService.verifyEmailToDB(verifyData);

  sendResponse(res, {
    success: true,
    statusCode: StatusCodes.OK,
    message: result.message,
    data: result.data,
  });
});

// Phone verified with Firebase by the app or website.
const verifyPhone = catchAsync(async (req: Request, res: Response) => {
  const { idToken, email, phone } = req.body;
  const result = await AuthService.verifyPhoneToDB({ idToken, email, phone });

  sendResponse(res, {
    success: true,
    statusCode: StatusCodes.OK,
    message: result.message,
    data: result.data,
  });
});

const loginUser = catchAsync(async (req: Request, res: Response) => {
  const { ...loginData } = req.body;
  const result = await AuthService.loginUserFromDB(loginData, res);
  if (result && (result as any).createToken) {
    void ReferralServices.recordDevice({ email: loginData.email, deviceId: deviceIdOf(req) });
  }

  sendResponse(res, {
    success: true,
    statusCode: StatusCodes.OK,
    message: 'User logged in successfully.',
    data: result,
  });
});

const forgetPassword = catchAsync(async (req: Request, res: Response) => {
  const { email, phone, channel, phoneVerifier } = req.body;
  const result = await AuthService.forgetPasswordToDB({ email, phone, channel, phoneVerifier });

  sendResponse(res, {
    success: true,
    statusCode: StatusCodes.OK,
    message: AuthHelper.sentMessage(result, 'Reset code sent.'),
    data: result,
  });
});

const resetPassword = catchAsync(async (req: Request, res: Response) => {
  const token = req.headers.authorization;
  const { ...resetData } = req.body;
  const result = await AuthService.resetPasswordToDB(token!, resetData);

  sendResponse(res, {
    success: true,
    statusCode: StatusCodes.OK,
    message: 'Your password has been successfully reset.',
    data: result,
  });
});

const changePassword = catchAsync(async (req: Request, res: Response) => {
  const user = req.user;
  const { ...passwordData } = req.body;
  await AuthService.changePasswordToDB(user, passwordData);

  sendResponse(res, {
    success: true,
    statusCode: StatusCodes.OK,
    message: 'Your password has been successfully changed',
  });
});

const registerUser = catchAsync(async (req: Request, res: Response) => {
  const { ...userData } = req.body;
  userData.deviceId = deviceIdOf(req);
  userData.signupIp = req.ip || '';
  const result = await AuthService.registerUserToDB(userData, res);
  if (res.headersSent) return; // already answered: unverified account, code resent
  const sentTo = (result as any)?.verification;
  sendResponse(res, {
    success: true,
    statusCode: StatusCodes.OK,
    message: sentTo ? AuthHelper.sentMessage(sentTo, 'Account created.') : 'Account created.',
    data: result,
  });
});


const registerVendor = catchAsync(async (req: Request, res: Response, next: NextFunction) => {
  let image = getSingleFilePath(req.files, 'image')
  const data = { ...req.body }
  if (image) {
    data.image = image;
  }
  if (req?.body?.vendorProfile) {
    data.vendorProfile = JSON.parse(req.body.vendorProfile);
  }
  const result = await AuthService.registerVendorToDB(data, res)

  sendResponse(res, {
    success: true,
    statusCode: StatusCodes.OK,
    message: 'Your registration was successful. Please check your email for the verification OTP.',
    data: result,
  });
});

const loginWithGoogle = catchAsync(async (req: Request, res: Response) => {
  const { idToken, referralCode } = req.body;
  const result = await AuthService.loginWithGoogleToDB(idToken, referralCode, {
    deviceId: deviceIdOf(req),
    signupIp: req.ip || '',
  });

  sendResponse(res, {
    success: true,
    statusCode: StatusCodes.OK,
    message: 'User logged in successfully with Google.',
    data: result,
  });
});

const verifyIdentity = catchAsync(async (req: Request, res: Response) => {
  const idCardFront = getSingleFilePath(req.files, 'nidFront');
  const idCardBack = getSingleFilePath(req.files, 'nidBack');
  const selfie = getSingleFilePath(req.files, 'selfie');

  const userId = (req as any).user?.id || (req as any).user?._id;

  const result = await AuthService.verifyIdentityToDB({
    userId,
    idCardFront,
    idCardBack,
    selfie,
  });

  sendResponse(res, {
    success: true,
    statusCode: StatusCodes.OK,
    message:
      'Identity verification documents submitted successfully! Your application is under review.',
    data: result,
  });
});

const getIdentityStatus = catchAsync(async (req: Request, res: Response) => {
  const userId = (req as any).user?.id || (req as any).user?._id;

  const result = await AuthService.getIdentityStatusFromDB({ userId });

  sendResponse(res, {
    success: true,
    statusCode: StatusCodes.OK,
    message: 'Identity status fetched successfully.',
    data: result,
  });
});

export const AuthController = {
  verifyEmail,
  verifyPhone,
  loginUser,
  loginWithGoogle,
  forgetPassword,
  resetPassword,
  changePassword,
  registerUser,
  registerVendor,
  verifyIdentity,
  getIdentityStatus,
};

