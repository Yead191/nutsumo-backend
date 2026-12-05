import { z } from 'zod';

const score = z.coerce.number().min(1, 'Scores are 1 to 5').max(5, 'Scores are 1 to 5');
const criteriaShape = {
  qualityRating: score.optional(),
  communicationRating: score.optional(),
  timelinessRating: score.optional(),
  professionalismRating: score.optional(),
  valueRating: score.optional(),
};
const hasAllCriteria = (b: Record<string, unknown>) =>
  Object.keys(criteriaShape).every(k => typeof b[k] === 'number');

const createReviewValidationSchema = z.object({
  body: z
    .object({
      booking: z.string({ required_error: 'Booking ID is required' }),
      // Optional when all five criteria are scored: it is then their average.
      rating: score.optional(),
      comment: z
        .string({ required_error: 'Review comment is required' })
        .min(3, 'Comment must be at least 3 characters')
        .max(2000, 'Comment cannot exceed 2000 characters'),
      ...criteriaShape,
    })
    .refine(b => typeof b.rating === 'number' || hasAllCriteria(b), {
      message: 'Score all five criteria (or give an overall rating)',
      path: ['rating'],
    }),
});

const replyReviewValidationSchema = z.object({
  body: z.object({
    comment: z
      .string({
        required_error: 'Reply comment is required',
      })
      .min(2, 'Reply must be at least 2 characters')
      .max(1000, 'Reply cannot exceed 1000 characters'),
  }),
});

const updateReviewValidationSchema = z.object({
  body: z.object({
    rating: score.optional(),
    comment: z.string().min(3).max(2000).optional(),
    ...criteriaShape,
  }),
});

export const reviewCriteriaShape = criteriaShape;
export const reviewHasAllCriteria = hasAllCriteria;

export const ReviewValidation = {
  createReviewValidationSchema,
  replyReviewValidationSchema,
  updateReviewValidationSchema,
};
