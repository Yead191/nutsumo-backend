import { Types } from 'mongoose';
import { Category } from './category.model';
import { Job } from '../job/job.model';
import { Booking } from '../booking/booking.model';
import { Service } from '../service/service.model';

/**
 * "Popular services" for the home screens: the categories people actually use
 * most (jobs posted and bookings made in the last 180 days), mixed across kinds
 * of work so the list is never only construction and trades. With little or no
 * usage yet, a varied default list fills the gaps.
 */

/** Broad kinds of work, matched on the category name. First match wins. */
const GROUPS: Array<[string, RegExp]> = [
  ['auto', /\bauto|\bcar\b|vehicle|mechanic(?!al)|\btire|\btow|motorcycle|bicycle/i],
  ['lessons', /tutor|lesson|test prep|tech training|teach|academic|educat/i],
  ['tech', /software|web|mobile app|devops|cloud|cyber|quality assurance|testing|e-?commerce|data science|database|\bai\b|machine learning|blockchain|game dev|computer|laptop|phone|tablet|it support|network/i],
  ['creative', /\bui\b|\bux\b|design|graphic|photo|video|anim|music|audio|illustrat|3d|voice|print|sign/i],
  ['marketing', /writ|content|translat|proofread|market|seo|search engine|social media|copy|public relations/i],
  ['business', /account|bookkeep|financ|\btax|virtual assist|legal|human resource|recruit|consult|data entry|transcri|customer support|sales|project manag|real estate|insurance/i],
  ['care', /nann|child|babysit|elder|caregiv|nursing|chef|cook|cater|\bpet\b|\bdog|errand|laundry/i],
  ['wellness', /fitness|massage|physio|counsel|therapy|nutrition|yoga|hair|barber|makeup|nail|skin|tailor/i],
  ['events', /event|wedding|\bdj\b|entertain|florist|rental|decor/i],
  ['transport', /moving|relocat|courier|deliver|freight|truck|chauffeur|driver|logistic/i],
  ['home', /clean|plumb|electric|hvac|handyman|landscap|garden|tree|appliance|pest|solar|generator|locksmith|pool|junk|pressure wash|security|smart home/i],
  ['construction', /mason|tile|\broof|carpent|wood|paint|floor|remodel|contract|window|door|drywall|plaster|fenc|concrete|paving|interior|weld|insulation|cabinet|glass|demolition|architect|engineer/i],
];

const groupOf = (name: string) => GROUPS.find(([, re]) => re.test(name))?.[0] ?? 'other';

/** Used, in this order, when there isn't enough real usage yet: a deliberate mix. */
const DEFAULT_MIX = [
  /house cleaning/i,
  /plumbing/i,
  /graphic design/i,
  /chauffeur|driver/i,
  /electrical/i,
  /social media/i,
  /hair styling|barber/i,
  /web development/i,
  /tutoring/i,
  /moving/i,
  /event planning/i,
  /phone & tablet/i,
  /personal chef|catering/i,
  /photography/i,
  /childcare|babysit/i,
  /painting/i,
  /auto repair/i,
  /digital marketing/i,
];

const SINCE_DAYS = 180;
const CACHE_MS = 10 * 60 * 1000;
let cache: { at: number; limit: number; value: unknown[] } | null = null;

const usageByCategory = async () => {
  const since = new Date(Date.now() - SINCE_DAYS * 24 * 60 * 60 * 1000);
  const score = new Map<string, number>();
  const add = (id: unknown, n: number) => {
    if (!id) return;
    const key = String(id);
    score.set(key, (score.get(key) ?? 0) + n);
  };

  // Jobs posted: by their category, or by the category of the service they name.
  const jobs = await Job.aggregate<{ _id: { category: Types.ObjectId | null; service: Types.ObjectId | null }; n: number }>([
    { $match: { createdAt: { $gte: since } } },
    { $group: { _id: { category: '$category', service: '$service' }, n: { $sum: 1 } } },
  ]);
  const serviceIds = jobs.filter(j => !j._id.category && j._id.service).map(j => j._id.service);
  const serviceCategory = new Map(
    (await Service.find({ _id: { $in: serviceIds } }).select('category').lean()).map(s => [String(s._id), s.category]),
  );
  for (const j of jobs) add(j._id.category ?? serviceCategory.get(String(j._id.service)), j.n);

  // Bookings count for more: money actually changed hands.
  const bookings = await Booking.aggregate<{ _id: Types.ObjectId | null; n: number }>([
    { $match: { createdAt: { $gte: since } } },
    { $lookup: { from: 'jobs', localField: 'job', foreignField: '_id', as: 'job', pipeline: [{ $project: { category: 1 } }] } },
    { $group: { _id: { $first: '$job.category' }, n: { $sum: 1 } } },
  ]);
  for (const b of bookings) add(b._id, b.n * 3);

  return score;
};

const getPopularCategories = async (limit = 10) => {
  const size = Math.min(24, Math.max(4, Number(limit) || 10));
  if (cache && cache.limit === size && Date.now() - cache.at < CACHE_MS) return cache.value;

  const [categories, usage] = await Promise.all([
    Category.find({ isActive: true }).sort({ priority: -1, name: 1 }).lean(),
    usageByCategory().catch(() => new Map<string, number>()),
  ]);

  // One card per name (the catalogue has a few duplicates).
  const seen = new Set<string>();
  const unique = categories.filter(c => {
    const key = c.name.trim().toLowerCase();
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });

  const used = unique
    .map(c => ({ c, score: usage.get(String(c._id)) ?? 0, group: groupOf(c.name) }))
    .filter(x => x.score > 0)
    .sort((a, b) => b.score - a.score);

  // Mix: take the best of each kind of work in turn, so one kind can't fill the list.
  const picked: typeof used = [];
  const byGroup = new Map<string, typeof used>();
  for (const x of used) byGroup.set(x.group, [...(byGroup.get(x.group) ?? []), x]);
  const order = [...byGroup.keys()];
  while (picked.length < size && order.some(g => byGroup.get(g)!.length)) {
    for (const g of order) {
      const next = byGroup.get(g)!.shift();
      if (next && picked.length < size) picked.push(next);
    }
  }

  // Not enough usage yet: fill from the varied default mix, then anything else.
  const pickedIds = new Set(picked.map(x => String(x.c._id)));
  const fill = [
    ...DEFAULT_MIX.map(re => unique.find(c => re.test(c.name))).filter(Boolean),
    ...unique,
  ] as typeof unique;
  for (const c of fill) {
    if (picked.length >= size) break;
    if (pickedIds.has(String(c._id))) continue;
    pickedIds.add(String(c._id));
    picked.push({ c, score: 0, group: groupOf(c.name) });
  }

  const value = picked.map(x => ({ ...x.c, usageCount: x.score, group: x.group }));
  cache = { at: Date.now(), limit: size, value };
  return value;
};

export const CategoryPopularServices = { getPopularCategories };
