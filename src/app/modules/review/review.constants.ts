export const REVIEW_STATUSES = {
  ACTIVE: 'ACTIVE',
  FLAGGED: 'FLAGGED',
  HIDDEN: 'HIDDEN',
} as const;

export const REVIEW_SEARCHABLE_FIELDS = ['comment', 'reply.comment'];

/**
 * The five criteria a customer rates a professional on. The overall rating is
 * their average. Labels can be renamed freely; the keys are stored in the DB.
 */
export const REVIEW_CRITERIA = [
  { key: 'qualityRating', label: 'Quality of work' },
  { key: 'communicationRating', label: 'Communication' },
  { key: 'timelinessRating', label: 'Timeliness' },
  { key: 'professionalismRating', label: 'Professionalism' },
  { key: 'valueRating', label: 'Value for money' },
] as const;

export type ReviewCriterionKey = (typeof REVIEW_CRITERIA)[number]['key'];
export type ReviewCriteriaInput = Partial<Record<ReviewCriterionKey, number | null>>;

/**
 * Overall rating from the five criteria (average, 1 decimal). Falls back to a
 * given star rating when not every criterion was scored (older clients).
 */
export const overallRating = (input: ReviewCriteriaInput & { rating?: number | null }) => {
  const scores = REVIEW_CRITERIA.map(c => input[c.key]).filter(
    (v): v is number => typeof v === 'number' && v >= 1 && v <= 5,
  );
  if (scores.length === REVIEW_CRITERIA.length) {
    return Number((scores.reduce((a, b) => a + b, 0) / scores.length).toFixed(1));
  }
  return typeof input.rating === 'number' ? input.rating : null;
};

/** Picks the criterion scores out of a payload, as fields ready to save. */
export const criteriaFields = (input: ReviewCriteriaInput) =>
  Object.fromEntries(REVIEW_CRITERIA.map(c => [c.key, input[c.key] ?? null])) as Record<
    ReviewCriterionKey,
    number | null
  >;
