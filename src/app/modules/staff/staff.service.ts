import { StatusCodes } from 'http-status-codes';
import mongoose from 'mongoose';
import { USER_ROLES } from '../../../enums/user';
import ApiError from '../../../errors/ApiError';
import { User } from '../user/user.model';
import { STAFF_SECTIONS, STAFF_SECTION_KEYS, StaffSection } from './staff.constants';

const STAFF_FIELDS = 'name email phone image role status staffTitle staffPermissions createdAt updatedAt';

/** Full access: the owner account, or an admin from before staff roles existed. */
export const hasFullAccess = (user: { role?: string; staffPermissions?: string[] | null }) =>
  user.role === USER_ROLES.SUPER_ADMIN ||
  (user.role === USER_ROLES.ADMIN && !Array.isArray(user.staffPermissions));

const assertManager = async (managerId: string) => {
  const manager = await User.findById(managerId).select('role staffPermissions').lean();
  if (!manager || !hasFullAccess(manager as any)) {
    throw new ApiError(StatusCodes.FORBIDDEN, 'Only a full-access admin can manage staff.');
  }
};

const shape = (user: any) => ({
  ...user,
  fullAccess: hasFullAccess(user),
  permissions: hasFullAccess(user) ? STAFF_SECTION_KEYS : user.staffPermissions ?? [],
});

const sections = () => STAFF_SECTION_KEYS.map(key => ({ key, label: STAFF_SECTIONS[key] }));

/** What the signed-in staff member may open (used by the dashboard to build its menu). */
const myAccess = async (userId: string) => {
  const user = await User.findById(userId).select(STAFF_FIELDS).lean();
  if (!user) throw new ApiError(StatusCodes.NOT_FOUND, 'Account not found');
  const shaped = shape(user);
  return { fullAccess: shaped.fullAccess, permissions: shaped.permissions, sections: sections() };
};

const list = async (managerId: string) => {
  await assertManager(managerId);
  const staff = await User.find({ role: { $in: [USER_ROLES.ADMIN, USER_ROLES.SUPER_ADMIN] } })
    .select(STAFF_FIELDS)
    .sort({ role: -1, createdAt: 1 })
    .lean();
  return { staff: staff.map(shape), sections: sections() };
};

const create = async (
  managerId: string,
  body: { name: string; email: string; password: string; phone?: string; staffTitle?: string; permissions: StaffSection[] },
) => {
  await assertManager(managerId);
  const exists = await User.findOne({ email: body.email }).select('_id role').lean();
  if (exists) {
    throw new ApiError(
      StatusCodes.CONFLICT,
      'This email already has a Nutsumo account. Staff need their own work email, separate from any customer or worker account.',
    );
  }
  const user = await User.create({
    name: body.name,
    email: body.email,
    password: body.password,
    phone: body.phone,
    role: USER_ROLES.ADMIN,
    verified: true,
    status: 'active',
    staffTitle: body.staffTitle || 'Staff',
    staffPermissions: Array.from(new Set(body.permissions)),
  });
  const saved = await User.findById(user._id).select(STAFF_FIELDS).lean();
  return shape(saved);
};

const update = async (
  managerId: string,
  id: string,
  body: { name?: string; phone?: string; staffTitle?: string; permissions?: StaffSection[]; status?: 'active' | 'blocked'; password?: string },
) => {
  await assertManager(managerId);
  if (!mongoose.Types.ObjectId.isValid(id)) throw new ApiError(StatusCodes.BAD_REQUEST, 'Invalid staff id');
  const user = await User.findById(id);
  if (!user || ![USER_ROLES.ADMIN, USER_ROLES.SUPER_ADMIN].includes(user.role)) {
    throw new ApiError(StatusCodes.NOT_FOUND, 'Staff member not found');
  }
  if (user.role === USER_ROLES.SUPER_ADMIN) {
    throw new ApiError(StatusCodes.FORBIDDEN, 'The owner account cannot be changed here.');
  }
  if (String(user._id) === String(managerId) && (body.status === 'blocked' || body.permissions)) {
    throw new ApiError(StatusCodes.BAD_REQUEST, "You can't block yourself or change your own access.");
  }
  if (body.name !== undefined) user.name = body.name;
  if (body.phone !== undefined) user.phone = body.phone;
  if (body.staffTitle !== undefined) user.staffTitle = body.staffTitle;
  if (body.permissions) user.staffPermissions = Array.from(new Set(body.permissions));
  if (body.status) user.status = body.status;
  if (body.password) user.password = body.password;
  await user.save();
  const saved = await User.findById(id).select(STAFF_FIELDS).lean();
  return shape(saved);
};

const remove = async (managerId: string, id: string) => {
  await assertManager(managerId);
  if (!mongoose.Types.ObjectId.isValid(id)) throw new ApiError(StatusCodes.BAD_REQUEST, 'Invalid staff id');
  if (String(id) === String(managerId)) throw new ApiError(StatusCodes.BAD_REQUEST, "You can't remove your own account.");
  const user = await User.findById(id).select('role').lean();
  if (!user || user.role !== USER_ROLES.ADMIN) throw new ApiError(StatusCodes.NOT_FOUND, 'Staff member not found');
  await User.deleteOne({ _id: id });
  return { removed: true };
};

export const StaffServices = { myAccess, list, create, update, remove };
