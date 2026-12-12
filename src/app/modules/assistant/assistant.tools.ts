import { betaTool } from '@anthropic-ai/sdk/helpers/beta/json-schema';
import { Types } from 'mongoose';
import config from '../../../config';
import { emailHelper } from '../../../helpers/emailHelper';
import { errorLogger } from '../../../shared/logger';
import { Booking } from '../booking/booking.model';
import { Category } from '../category/category.model';
import { FAQ } from '../faq/faq.model';
import { Service } from '../service/service.model';
import { User } from '../user/user.model';
import { ArtisanService } from '../artisanService/artisanService.model';
import { ArtisanProfile } from '../artisanProfile/artisanProfile.model';
import { SettingsServices } from '../settings/settings.service';
import {
  SUPPORT_TICKET_CATEGORIES,
  SupportTicket,
  SupportTicketCategory,
} from './assistant.model';

/** Structured results the UI renders next to the reply (draft card, ticket badge). */
export type AssistantAction =
  | {
      type: 'job_draft';
      draft: {
        title: string;
        description: string;
        categoryId?: string;
        categoryName?: string;
        serviceId?: string;
        serviceName?: string;
        location?: string;
        preferredDate?: string;
        budget?: number;
      };
    }
  | { type: 'ticket'; reference: string; email: string };

export interface AssistantContext {
  userId?: string;
  role?: string;
  /** Tools append here; the service returns them with the reply. */
  actions: AssistantAction[];
}

const escapeRegex = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const isObjectId = (value: unknown): value is string =>
  typeof value === 'string' && Types.ObjectId.isValid(value);
const clean = (value: unknown, max: number) =>
  typeof value === 'string' ? value.trim().slice(0, max) : '';
const escapeHtml = (text: string) =>
  text.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

const newTicketReference = () =>
  `NS-${Date.now().toString(36).slice(-4).toUpperCase()}${Math.random().toString(36).slice(2, 6).toUpperCase()}`;

/** Tools are rebuilt per request so each one is bound to the signed-in user. */
export const buildAssistantTools = (ctx: AssistantContext) => [
  betaTool({
    name: 'find_services',
    description:
      'Search Nutsumo\'s catalogue of categories and services by keyword (e.g. "leaking tap", "logo", "house cleaning"). Returns matching categories and services with their ids. Use before draft_job_post to pick the right category/service.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Keywords describing the work' },
      },
      required: ['query'],
      additionalProperties: false,
    },
    run: async ({ query }) => {
      const words = clean(query, 120)
        .toLowerCase()
        .split(/[^a-z0-9]+/)
        .filter(w => w.length > 2)
        .slice(0, 6);
      if (words.length === 0) return 'Please search with a few descriptive words.';
      const pattern = new RegExp(words.map(escapeRegex).join('|'), 'i');

      const [categories, services] = await Promise.all([
        Category.find({ isActive: true, name: pattern }).select('name').limit(6).lean(),
        Service.find({ isActive: true, name: pattern })
          .select('name category')
          .populate('category', 'name isActive')
          .limit(10)
          .lean(),
      ]);

      const results = [
        ...services
          .filter((s: any) => s.category?.isActive !== false)
          .map((s: any) => ({
            categoryId: String(s.category?._id ?? s.category),
            categoryName: s.category?.name,
            serviceId: String(s._id),
            serviceName: s.name,
          })),
        ...categories.map((c: any) => ({ categoryId: String(c._id), categoryName: c.name })),
      ];
      return results.length
        ? JSON.stringify(results)
        : 'No match. Try other words, or draft the job without a service.';
    },
  }),

  betaTool({
    name: 'count_professionals',
    description:
      'Count the professionals on Nutsumo who offer a kind of work, from the live database (e.g. "logo design", "plumbing", "house cleaning"), optionally in an area. Returns how many are verified, how many are available now, the matching services and a few example profiles. Use this for any "how many …", "are there any …" or "who can do …" question; never guess numbers.',
    inputSchema: {
      type: 'object',
      properties: {
        work: { type: 'string', description: 'The kind of work or profession, e.g. "logo designer"' },
        location: { type: 'string', description: 'Town or area to narrow to, if the user named one' },
      },
      required: ['work'],
      additionalProperties: false,
    },
    run: async ({ work, location }) => {
      // "logo designers" -> ["logo", "design"]: drop plurals/-er so names match.
      const words = clean(work, 120)
        .toLowerCase()
        .split(/[^a-z0-9]+/)
        .filter(w => w.length > 2)
        .map(w => w.replace(/(ers|er|ists|ist|s)$/, '') || w)
        .filter(w => w.length > 2)
        .slice(0, 5);
      if (words.length === 0) return 'Please describe the kind of work in a few words.';
      const pattern = new RegExp(words.map(escapeRegex).join('|'), 'i');

      const [services, categories] = await Promise.all([
        Service.find({ isActive: true, name: pattern }).select('name category').limit(25).lean(),
        Category.find({ isActive: true, name: pattern }).select('name').limit(10).lean(),
      ]);
      const serviceIds = services.map((s: any) => s._id);
      const categoryIds = categories.map((c: any) => c._id);

      const [offeringArtisans, tradeProfiles] = await Promise.all([
        ArtisanService.distinct('artisan', {
          isActive: true,
          reviewStatus: { $ne: 'REJECTED' },
          $or: [
            { service: { $in: serviceIds } },
            { category: { $in: categoryIds } },
            { customName: pattern },
          ],
        }),
        ArtisanProfile.distinct('user', { trade: pattern }),
      ]);
      const candidateIds = [...new Set([...offeringArtisans, ...tradeProfiles].map(String))].map(
        id => new Types.ObjectId(id),
      );

      const verifiedUsers = await User.find({
        _id: { $in: candidateIds },
        role: 'ARTISAN',
        identityStatus: 'verified',
        status: { $nin: ['blocked', 'rejected'] },
      })
        .select('_id name')
        .lean();
      const verifiedIds = verifiedUsers.map((u: any) => u._id);

      const area = clean(location, 80);
      const profileFilter: Record<string, unknown> = { user: { $in: verifiedIds } };
      if (area) profileFilter.location = new RegExp(escapeRegex(area), 'i');
      const profiles = await ArtisanProfile.find(profileFilter)
        .select('user availabilityStatus rating reviewsCount trade location')
        .sort({ rating: -1, reviewsCount: -1 })
        .lean();
      const names = new Map(verifiedUsers.map((u: any) => [String(u._id), u.name]));

      return JSON.stringify({
        searchedFor: words.join(' '),
        area: area || null,
        verifiedProfessionals: area ? profiles.length : verifiedIds.length,
        availableNow: profiles.filter((p: any) => p.availabilityStatus === 'Available').length,
        listedButNotYetVerified: candidateIds.length - verifiedIds.length,
        matchingServices: services.slice(0, 8).map((s: any) => s.name),
        matchingCategories: categories.map((c: any) => c.name),
        examples: profiles.slice(0, 5).map((p: any) => ({
          name: names.get(String(p.user)),
          trade: p.trade,
          location: p.location,
          rating: p.rating,
          reviews: p.reviewsCount,
          available: p.availabilityStatus === 'Available',
          profile: `/job-seeker/${p.user}`,
        })),
        browse: '/browse-pros',
      });
    },
  }),

  betaTool({
    name: 'get_fees_and_rewards',
    description:
      "Get Nutsumo's current fee rates (NHIL, GETFund levy, platform fee; there is no VAT), the referral reward terms and the Nutsumo Rewards loyalty programme. Rates are set by admins and can change, so call this whenever the user asks about fees, deductions, what a pro receives, or referral rewards.",
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    run: async () => {
      const settings = await SettingsServices.getPublicSettings();
      return JSON.stringify({
        feesPercentOfBookingAmount: {
          nhil: settings.fees.nhilRate,
          getFundLevy: settings.fees.getFundRate,
          taxesTotal: settings.fees.taxRate,
          nutsumoPlatformFee: settings.fees.platformFeeRate,
          totalDeducted: settings.fees.totalDeductionRate,
          proReceives: Number((100 - settings.fees.totalDeductionRate).toFixed(2)),
        },
        whoPays: 'Deducted from the professional\'s payout. The customer pays the quoted amount.',
        referral: settings.referral,
        nutsumoRewards: {
          ...settings.rewards,
          howItWorks:
            'Customers earn pointsPerCedi points per GH₵1 of every completed, paid booking (times the tier multiplier: Bronze 1x, Silver silverMultiplier, Gold goldMultiplier, by lifetime points). At checkout, points can be turned into a discount worth pointValue GH₵ each, from minRedeemPoints up to maxRedeemPercent of the booking. Find it under Account > Nutsumo Rewards.',
        },
      });
    },
  }),

  betaTool({
    name: 'search_faq',
    description:
      "Search Nutsumo's published FAQ for answers to general questions (payments, escrow, fees, verification, accounts).",
    inputSchema: {
      type: 'object',
      properties: { query: { type: 'string', description: 'The question or keywords' } },
      required: ['query'],
      additionalProperties: false,
    },
    run: async ({ query }) => {
      const words = clean(query, 200)
        .toLowerCase()
        .split(/[^a-z0-9]+/)
        .filter(w => w.length > 2);
      const groups = await FAQ.find({ isActive: true }).select('title items').lean();
      const scored = groups
        .flatMap((g: any) => (g.items || []).map((item: any) => ({ topic: g.title, ...item })))
        .map((item: any) => {
          const text = `${item.question} ${item.answer}`.toLowerCase();
          return { item, score: words.reduce((n, w) => n + (text.includes(w) ? 1 : 0), 0) };
        })
        .filter(x => x.score > 0)
        .sort((a, b) => b.score - a.score)
        .slice(0, 4)
        .map(x => ({ question: x.item.question, answer: x.item.answer }));
      return scored.length ? JSON.stringify(scored) : 'No FAQ entry matched.';
    },
  }),

  betaTool({
    name: 'get_my_bookings',
    description:
      "List the signed-in user's recent bookings (as client or pro) with status, payment status and amount. Use for questions about a booking, payment, refund or dispute.",
    inputSchema: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
    run: async () => {
      if (!ctx.userId) return 'The user is not signed in, so bookings are not available.';
      const uid = new Types.ObjectId(ctx.userId);
      const bookings = await Booking.find({ $or: [{ customer: uid }, { artisan: uid }] })
        .sort({ createdAt: -1 })
        .limit(10)
        .populate('job', 'title')
        .populate('customer', 'name')
        .populate('artisan', 'name')
        .lean();
      if (bookings.length === 0) return 'This user has no bookings yet.';
      return JSON.stringify(
        bookings.map((b: any) => {
          const asClient = String(b.customer?._id) === ctx.userId;
          return {
            bookingId: String(b._id),
            bookingNumber: b.bookingNumber,
            job: b.job?.title,
            yourRole: asClient ? 'client' : 'pro',
            otherParty: asClient ? b.artisan?.name : b.customer?.name,
            status: b.status,
            paymentStatus: b.paymentStatus,
            totalAmountGHS: b.totalAmount,
            createdAt: b.createdAt,
            page: asClient ? `/account/bookings/${b._id}` : `/pro/jobs/${b.job?._id ?? ''}`,
          };
        }),
      );
    },
  }),

  betaTool({
    name: 'draft_job_post',
    description:
      'Prepare a job post for the client to review. Shows a draft card with a "Review & post" button; it does NOT publish anything. Call once you know what needs doing and roughly where.',
    inputSchema: {
      type: 'object',
      properties: {
        title: { type: 'string', description: 'Short, clear job title (max ~80 chars)' },
        description: {
          type: 'string',
          description: 'Clear description of the work, details and requirements, written for pros',
        },
        categoryId: { type: 'string', description: 'Category id from find_services' },
        serviceId: { type: 'string', description: 'Service id from find_services, if one fits' },
        location: { type: 'string', description: 'Area / town, e.g. "East Legon, Accra"' },
        preferredDate: { type: 'string', description: 'Preferred date as YYYY-MM-DD' },
        budget: { type: 'number', description: 'Budget in GH₵, if the client gave one' },
      },
      required: ['title', 'description'],
      additionalProperties: false,
    },
    run: async input => {
      const title = clean(input.title, 120);
      const description = clean(input.description, 4000);
      if (title.length < 5 || description.length < 15) {
        return 'Title and description are too short. Ask the client for more detail first.';
      }

      const draft: Extract<AssistantAction, { type: 'job_draft' }>['draft'] = { title, description };

      if (isObjectId(input.serviceId)) {
        const service: any = await Service.findOne({ _id: input.serviceId, isActive: true })
          .populate('category', 'name isActive')
          .lean();
        if (service && service.category?.isActive !== false) {
          draft.serviceId = String(service._id);
          draft.serviceName = service.name;
          draft.categoryId = String(service.category?._id);
          draft.categoryName = service.category?.name;
        }
      }
      if (!draft.categoryId && isObjectId(input.categoryId)) {
        const category: any = await Category.findOne({ _id: input.categoryId, isActive: true }).lean();
        if (category) {
          draft.categoryId = String(category._id);
          draft.categoryName = category.name;
        }
      }

      const location = clean(input.location, 120);
      if (location) draft.location = location;
      const date = clean(input.preferredDate, 10);
      if (/^\d{4}-\d{2}-\d{2}$/.test(date) && !Number.isNaN(Date.parse(date))) draft.preferredDate = date;
      const budget = Number(input.budget);
      if (Number.isFinite(budget) && budget > 0 && budget < 10_000_000) draft.budget = Math.round(budget);

      // Replace any earlier draft from this turn.
      ctx.actions = ctx.actions.filter(a => a.type !== 'job_draft');
      ctx.actions.push({ type: 'job_draft', draft });

      const missing = [
        !draft.categoryId && 'category',
        !draft.location && 'location',
        !draft.preferredDate && 'date',
        !draft.budget && 'budget',
      ].filter(Boolean);
      return `Draft shown to the user.${missing.length ? ` They can still add: ${missing.join(', ')}.` : ''}`;
    },
  }),

  betaTool({
    name: 'create_support_ticket',
    description:
      "Open a ticket with Nutsumo's support team, who reply by email. Use for refund requests, disputes needing a person, payment problems, account issues or anything you can't resolve. Confirm the summary with the user first.",
    inputSchema: {
      type: 'object',
      properties: {
        category: { type: 'string', enum: [...SUPPORT_TICKET_CATEGORIES] },
        subject: { type: 'string', description: 'One-line summary' },
        description: {
          type: 'string',
          description: 'What happened, what the user wants, and relevant details (booking number, amounts, dates)',
        },
        bookingId: { type: 'string', description: 'Related booking id from get_my_bookings, if any' },
        email: { type: 'string', description: "Guest's email address (only needed when not signed in)" },
      },
      required: ['category', 'subject', 'description'],
      additionalProperties: false,
    },
    run: async input => {
      const subject = clean(input.subject, 200);
      const description = clean(input.description, 5000);
      if (subject.length < 3 || description.length < 10) {
        return 'The summary is too short. Ask the user for more detail first.';
      }
      const category = (SUPPORT_TICKET_CATEGORIES as readonly string[]).includes(String(input.category))
        ? (input.category as SupportTicketCategory)
        : 'OTHER';

      let email = '';
      let name = '';
      if (ctx.userId) {
        const user: any = await User.findById(ctx.userId).select('email name').lean();
        email = user?.email || '';
        name = user?.name || '';
      }
      if (!email) {
        email = clean(input.email, 200).toLowerCase();
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
          return 'A valid email address is needed so support can reply. Ask the user for it.';
        }
      }

      let booking: Types.ObjectId | null = null;
      if (ctx.userId && isObjectId(input.bookingId)) {
        const uid = new Types.ObjectId(ctx.userId);
        const owned = await Booking.exists({
          _id: input.bookingId,
          $or: [{ customer: uid }, { artisan: uid }],
        });
        if (owned) booking = new Types.ObjectId(input.bookingId);
      }

      const reference = newTicketReference();
      await SupportTicket.create({
        reference,
        user: ctx.userId ? new Types.ObjectId(ctx.userId) : null,
        email,
        name,
        category,
        subject,
        description,
        booking,
      });

      // Email is queued (Kafka); a delivery problem must not lose the ticket.
      const details = `<p><strong>${escapeHtml(subject)}</strong></p><p>${escapeHtml(description).replace(/\n/g, '<br/>')}</p>`;
      try {
        if (config.support?.admin) {
          await emailHelper.sendEmail({
            to: String(config.support.admin).trim(),
            subject: `[Support ${reference}] ${category}: ${subject}`,
            html: `<p>New ticket from ${escapeHtml(name || 'guest')} &lt;${escapeHtml(email)}&gt; via the website assistant.</p>${details}${booking ? `<p>Booking: ${booking}</p>` : ''}`,
          });
        }
        await emailHelper.sendEmail({
          to: email,
          subject: `We've received your request (${reference})`,
          html: `<p>Hi${name ? ` ${escapeHtml(name)}` : ''},</p><p>Thanks for contacting Nutsumo. Our support team will reply to this email address. Your reference is <strong>${reference}</strong>.</p>${details}`,
        });
      } catch (err) {
        errorLogger.error(`Support ticket ${reference}: email could not be queued`, err);
      }

      ctx.actions.push({ type: 'ticket', reference, email });
      return JSON.stringify({ reference, replyTo: email });
    },
  }),
];
