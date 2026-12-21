import { z } from 'zod';

const createUserZodSchema = z.object({
  body: z.object({
    name: z.string({ required_error: 'Name is required' }),
    email: z.string({ required_error: 'Email is required' }),
    password: z.string({ required_error: 'Password is required' }),
    profile: z.string().optional(),
  }),
});

const updateUserZodSchema = z
  .object({
    name: z.string().optional(),
    contact: z.string().optional(),
    phone: z.string().optional(),
    email: z.string().optional(),
    password: z.string().optional(),
    location: z.string().optional(),
    postCode: z.string().optional(),
    serviceLatitude: z.number().min(-90).max(90).optional(),
    serviceLongitude: z.number().min(-180).max(180).optional(),
    serviceRadiusKm: z.number().min(1).max(150).optional(),
    image: z.string().optional(),
    trade: z.string().optional(),
    businessName: z.string().optional(),
    bio: z.string().optional(),
    // Short labels shown on a professional's profile.
    skills: z
      .array(z.string().trim().max(60, 'Keep each skill under 60 characters'))
      .max(20, 'Add at most 20 skills')
      .transform(items => [...new Set(items.filter(Boolean))])
      .optional(),
    tools: z
      .array(z.string().trim().max(60, 'Keep each item under 60 characters'))
      .max(20, 'Add at most 20 tools')
      .transform(items => [...new Set(items.filter(Boolean))])
      .optional(),
    experienceYears: z.number().optional(),
    availabilityStatus: z
      .enum(['Available', 'Booked', 'Unavailable'])
      .optional(),
    services: z
      .array(
        z.object({
          category: z.string({ required_error: 'Category is required' }),
          serviceName: z.string({ required_error: 'Service name is required' }),
          rateType: z.enum(['hourly', 'daily', 'weekly', 'monthly', 'fixed']),
          rate: z.number().min(0),
          description: z.string().optional(),
        }),
      )
      .optional(),
  })
  .passthrough();

const updateProfileVisibilityZodSchema = z.object({
  body: z.object({
    isProfileVisible: z.boolean({
      required_error: 'isProfileVisible is required',
    }),
  }),
});

const deleteMultipleUsersSchema = z.object({
  body: z.object({
    ids: z
      .array(z.string({ required_error: 'User ID must be a string' }), {
        required_error: 'Array of user IDs is required',
      })
      .min(1, 'At least one user ID must be provided'),
  }),
});

const updateUserByAdminZodSchema = z.object({
  body: z.object({
    name: z.string().optional(),
    role: z.string().optional(),
    status: z.enum(['active', 'blocked', 'rejected', 'pending']).optional(),
    verified: z.boolean().optional(),
    company: z.string().optional(),
    interest: z.string().optional(),
    rejectionReason: z.string().optional(),
    phone: z.string().optional(),
    trade: z.string().optional(),
    identityStatus: z
      .enum(['not_submitted', 'pending', 'verified', 'needs_update'])
      .optional(),
    identityRejectionReason: z.string().optional(),
  }),
});

const changeStatusZodSchema = z.object({
  body: z
    .object({
      status: z.enum(['active', 'blocked', 'rejected', 'pending']).optional(),
      rejectionReason: z.string().optional(),
      identityStatus: z
        .enum(['not_submitted', 'pending', 'verified', 'needs_update'])
        .optional(),
      identityRejectionReason: z.string().optional(),
    })
    .optional(),
});

const switchRoleZodSchema = z.object({
  body: z.object({
    role: z.enum(['USER', 'ARTISAN']),
  }),
});

const pushTokenZodSchema = z.object({
  body: z.object({
    token: z.string().min(10).max(300),
    platform: z.enum(['ios', 'android']).optional(),
  }),
});

export const UserValidation = {
  pushTokenZodSchema,
  switchRoleZodSchema,
  createUserZodSchema,
  updateUserZodSchema,
  updateProfileVisibilityZodSchema,
  deleteMultipleUsersSchema,
  updateUserByAdminZodSchema,
  changeStatusZodSchema,
};
