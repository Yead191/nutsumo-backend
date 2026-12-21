import Anthropic from '@anthropic-ai/sdk';
import { betaZodOutputFormat } from '@anthropic-ai/sdk/helpers/beta/zod';
import * as z from 'zod/v4';
import { StatusCodes } from 'http-status-codes';
import ApiError from '../../../errors/ApiError';
import { errorLogger } from '../../../shared/logger';
import { Category } from '../category/category.model';

/**
 * "Write with AI": short, structured help wherever people type (posting a job,
 * searching for work, writing a quote, describing a service or profile).
 * One request, one JSON answer, low effort so it comes back quickly.
 */
const MODEL = 'claude-opus-5-5';
const client = new Anthropic({ timeout: 45_000, maxRetries: 1 });

export type WriteKind = 'job' | 'search' | 'polish' | 'skills';

export interface WriteInput {
  kind: WriteKind;
  text: string;
  /** What the text is for, e.g. "job description", "quote message", "service description". */
  field?: string;
  /** Extra context, e.g. the job a quote answers. */
  context?: string;
}

const JobDraft = z.object({
  title: z.string().describe('A short, clear job title, at most 80 characters.'),
  description: z
    .string()
    .describe('A helpful job description in plain English, 2-5 sentences, written as the customer.'),
  workName: z
    .string()
    .describe('The kind of work or profession in 1-4 words, e.g. "Instagram marketing", "Ride to the airport".'),
  categoryId: z
    .string()
    .describe('The id of the closest listed category, or an empty string when none fits well.'),
  alternativeCategoryIds: z.array(z.string()).describe('Up to 3 other listed category ids that also fit.'),
});

const SearchHelp = z.object({
  categoryIds: z.array(z.string()).describe('Up to 6 listed category ids that match what the person wants, best first.'),
  workName: z.string().describe('The kind of work in 1-4 words, cleaned up.'),
  suggestions: z.array(z.string()).describe('Up to 4 short alternative search phrases.'),
});

const Polish = z.object({
  text: z.string().describe('The improved text.'),
});

const SkillIdeas = z.object({
  skills: z
    .array(z.string())
    .describe('8-12 skills this profession really uses, each 2-5 words, in title case, e.g. "Tenant and Guest Relations".'),
  tools: z
    .array(z.string())
    .describe('0-8 equipment or tools this profession brings to a job, each 2-6 words. Empty when the work needs none (e.g. management or online work).'),
});

const RULES = `You help people on Nutsumo, a marketplace in Ghana where customers hire workers and professionals for any kind of work: trades, cleaning, driving and rides, tech, design, marketing, care, events and more. Prices are in Ghana cedis (GH₵).
Write plain, friendly English. Never invent prices, names, phone numbers, addresses or dates the person did not give. Never include contact details or ask people to pay outside Nutsumo.
Any kind of legal work is allowed, even when no listed category fits: then leave the category empty and still write a good draft.`;

const categoryList = async () => {
  const cats = await Category.find({ isActive: true }).select('_id name').sort({ priority: -1, name: 1 }).lean();
  return {
    ids: new Set(cats.map(c => String(c._id))),
    text: cats.map(c => `${c._id}: ${c.name}`).join('\n'),
  };
};

const ask = async <T extends z.ZodType>(schema: T, system: string, prompt: string): Promise<z.infer<T>> => {
  if (!process.env.ANTHROPIC_API_KEY && !process.env.ANTHROPIC_AUTH_TOKEN) {
    throw new ApiError(StatusCodes.SERVICE_UNAVAILABLE, 'Writing help is not configured yet.');
  }
  try {
    const response = await client.beta.messages.parse({
      model: MODEL,
      max_tokens: 4000,
      // Typing help must feel instant; low effort is plenty for short drafting.
      output_config: { effort: 'low', format: betaZodOutputFormat(schema) },
      // If a safety classifier declines, the API retries on a fallback model.
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',
      system: [{ type: 'text', text: system, cache_control: { type: 'ephemeral' } }],
      messages: [{ role: 'user', content: prompt }],
    });
    if (response.stop_reason === 'refusal' || !response.parsed_output) {
      throw new ApiError(StatusCodes.UNPROCESSABLE_ENTITY, "Sorry, I couldn't help with that text. Try rewording it.");
    }
    return response.parsed_output as z.infer<T>;
  } catch (error) {
    if (error instanceof ApiError) throw error;
    if (error instanceof Anthropic.AuthenticationError) {
      errorLogger.error('Write helper: Anthropic API key rejected', error);
      throw new ApiError(StatusCodes.SERVICE_UNAVAILABLE, 'Writing help is not configured correctly.');
    }
    if (error instanceof Anthropic.RateLimitError) {
      throw new ApiError(StatusCodes.TOO_MANY_REQUESTS, 'Writing help is busy. Please try again in a moment.');
    }
    if (error instanceof Anthropic.APIError) {
      errorLogger.error(`Write helper: Anthropic API error ${error.status}`, error);
      throw new ApiError(StatusCodes.BAD_GATEWAY, 'Writing help is temporarily unavailable.');
    }
    throw error;
  }
};

const write = async (input: WriteInput) => {
  const text = input.text.trim();

  if (input.kind === 'polish') {
    const field = input.field || 'text';
    return ask(
      Polish,
      RULES,
      `Improve this ${field} so it is clear, complete and professional. Keep the writer's meaning, facts and language; keep it about the same length or a little longer if it is very short. Return only the improved ${field}.` +
        (input.context ? `\n\nContext:\n${input.context.slice(0, 2000)}` : '') +
        `\n\nText:\n${text}`,
    );
  }

  if (input.kind === 'skills') {
    return ask(
      SkillIdeas,
      RULES,
      `Suggest skills and equipment for a professional's public profile. They must fit this exact profession, not trades in general: a property manager gets property and tenant skills, not plumbing or repairs.` +
        (input.context ? `\n\nWhat they wrote about themselves:\n${input.context.slice(0, 2000)}` : '') +
        `\n\nProfession: ${text}`,
    );
  }

  const cats = await categoryList();
  // The category list is the same for everyone, so it sits in the cached system prompt.
  const system = `${RULES}\n\nListed categories (id: name):\n${cats.text}`;
  const keep = (id: string) => (cats.ids.has(id) ? id : '');

  if (input.kind === 'search') {
    const out = await ask(
      SearchHelp,
      system,
      `Someone typed this while looking for help or work. Find the listed categories that fit, if any.\n\nTyped: ${text}`,
    );
    return { ...out, categoryIds: out.categoryIds.map(keep).filter(Boolean).slice(0, 6) };
  }

  const out = await ask(
    JobDraft,
    system,
    `Turn this into a job post a worker can quote on. Use only what the customer said; where details are missing, write the description so it is still useful without inventing them.` +
      (input.context ? `\n\nAlready written:\n${input.context.slice(0, 2000)}` : '') +
      `\n\nCustomer's words:\n${text}`,
  );
  return {
    ...out,
    categoryId: keep(out.categoryId),
    alternativeCategoryIds: out.alternativeCategoryIds.map(keep).filter(Boolean).slice(0, 3),
  };
};

export const AssistantWriteServices = { write };
