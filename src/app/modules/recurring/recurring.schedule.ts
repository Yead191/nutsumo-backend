import { RecurringFrequency } from './recurring.constants';

const DAY = 24 * 60 * 60 * 1000;

export interface ScheduleRule {
  frequency: RecurringFrequency;
  intervalDays?: number | null;
  daysOfWeek?: number[] | null;
}

const addMonths = (date: Date, months: number) => {
  const next = new Date(date);
  const day = next.getUTCDate();
  next.setUTCDate(1);
  next.setUTCMonth(next.getUTCMonth() + months);
  // Clamp 31st to the last day of shorter months.
  const lastDay = new Date(
    Date.UTC(next.getUTCFullYear(), next.getUTCMonth() + 1, 0),
  ).getUTCDate();
  next.setUTCDate(Math.min(day, lastDay));
  return next;
};

/** The visit after `date`, or null for one-off plans. Ghana runs on UTC. */
export const nextOccurrence = (date: Date, rule: ScheduleRule): Date | null => {
  const from = new Date(date);
  switch (rule.frequency) {
    case 'ONCE':
      return null;
    case 'DAILY':
      return new Date(from.getTime() + DAY);
    case 'WEEKLY': {
      const days = [...new Set(rule.daysOfWeek || [])].filter(
        d => d >= 0 && d <= 6,
      );
      if (days.length > 1) {
        for (let i = 1; i <= 7; i++) {
          const candidate = new Date(from.getTime() + i * DAY);
          if (days.includes(candidate.getUTCDay())) return candidate;
        }
      }
      return new Date(from.getTime() + 7 * DAY);
    }
    case 'BIWEEKLY':
      return new Date(from.getTime() + 14 * DAY);
    case 'MONTHLY':
      return addMonths(from, 1);
    case 'CUSTOM':
      return new Date(
        from.getTime() + Math.max(1, Number(rule.intervalDays) || 7) * DAY,
      );
    default:
      return null;
  }
};

/** First visit on or after `after` (used when resuming a paused plan). */
export const firstOccurrenceAfter = (
  start: Date,
  after: Date,
  rule: ScheduleRule,
): Date | null => {
  let current: Date | null = new Date(start);
  let guard = 0;
  while (current && current.getTime() < after.getTime() && guard < 1000) {
    current = nextOccurrence(current, rule);
    guard++;
  }
  return current;
};

/** For WEEKLY plans with chosen weekdays, move the start onto one of them. */
export const alignStart = (start: Date, rule: ScheduleRule) => {
  const days = rule.daysOfWeek || [];
  if (rule.frequency !== 'WEEKLY' || !days.length) return start;
  for (let i = 0; i < 7; i++) {
    const candidate = new Date(start.getTime() + i * DAY);
    if (days.includes(candidate.getUTCDay())) return candidate;
  }
  return start;
};
