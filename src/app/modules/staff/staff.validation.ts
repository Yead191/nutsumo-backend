import { z } from 'zod';
import { STAFF_SECTION_KEYS } from './staff.constants';

const permissions = z.array(z.enum(STAFF_SECTION_KEYS as [string, ...string[]])).max(STAFF_SECTION_KEYS.length);

const createStaffSchema = z.object({
  body: z.object({
    name: z.string().trim().min(2).max(80),
    email: z.string().trim().toLowerCase().email(),
    password: z.string().min(8, 'Use at least 8 characters').max(100),
    phone: z.string().trim().max(30).optional(),
    staffTitle: z.string().trim().max(60).optional(),
    permissions,
  }),
});

const updateStaffSchema = z.object({
  body: z
    .object({
      name: z.string().trim().min(2).max(80).optional(),
      phone: z.string().trim().max(30).optional(),
      staffTitle: z.string().trim().max(60).optional(),
      permissions: permissions.optional(),
      status: z.enum(['active', 'blocked']).optional(),
      password: z.string().min(8, 'Use at least 8 characters').max(100).optional(),
    })
    .refine(b => Object.values(b).some(v => v !== undefined), 'Nothing to update'),
});

export const StaffValidation = { createStaffSchema, updateStaffSchema };
