import { z } from 'zod';

// Short labels, e.g. "Rent collection". Duplicates and blanks are dropped.
const labelList = z
  .array(z.string().trim().max(60, 'Keep each item under 60 characters'))
  .max(20, 'Add at most 20 items')
  .transform(items => [...new Set(items.filter(Boolean))]);

const createArtisanProfileZodSchema = z.object({
  body: z.object({
    businessName: z.string().optional(),
    trade: z.string().optional(),
    bio: z.string().optional(),
    skills: labelList.optional(),
    tools: labelList.optional(),
    location: z.string().optional(),
    postCode: z.string().optional(),
    serviceLatitude: z.number().min(-90).max(90).optional(),
    serviceLongitude: z.number().min(-180).max(180).optional(),
    serviceRadiusKm: z.number().min(1).max(150).optional(),
    experienceYears: z.number().min(0).optional(),
    availabilityStatus: z
      .enum(['Available', 'Booked', 'Unavailable'])
      .optional(),
    hourlyRate: z.number().min(0).optional(),
    startingRate: z.number().min(0).optional(),
    isProfilePublic: z.boolean().optional(),
  }),
});

const updateArtisanProfileZodSchema = z.object({
  body: z.object({
    businessName: z.string().optional(),
    trade: z.string().optional(),
    bio: z.string().optional(),
    skills: labelList.optional(),
    tools: labelList.optional(),
    location: z.string().optional(),
    postCode: z.string().optional(),
    serviceLatitude: z.number().min(-90).max(90).optional(),
    serviceLongitude: z.number().min(-180).max(180).optional(),
    serviceRadiusKm: z.number().min(1).max(150).optional(),
    experienceYears: z.number().min(0).optional(),
    availabilityStatus: z
      .enum(['Available', 'Booked', 'Unavailable'])
      .optional(),
    hourlyRate: z.number().min(0).optional(),
    startingRate: z.number().min(0).optional(),
    completedJobs: z.number().min(0).optional(),
    isProfilePublic: z.boolean().optional(),
  }),
});

export const ArtisanProfileValidation = {
  createArtisanProfileZodSchema,
  updateArtisanProfileZodSchema,
};
