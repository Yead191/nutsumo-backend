import Anthropic from '@anthropic-ai/sdk';
import { StatusCodes } from 'http-status-codes';
import ApiError from '../../../errors/ApiError';
import { errorLogger } from '../../../shared/logger';
import { User } from '../user/user.model';
import { ASSISTANT_SYSTEM_PROMPT } from './assistant.prompt';
import { AssistantAction, AssistantContext, buildAssistantTools } from './assistant.tools';

const MODEL = 'claude-opus-5-5';

// Reads ANTHROPIC_API_KEY from the environment.
const client = new Anthropic({ timeout: 90_000, maxRetries: 2 });

export interface ChatTurn {
  role: 'user' | 'assistant';
  content: string;
}

const FALLBACK_REPLY =
  "Sorry, I couldn't help with that one. You can contact our team from the [contact page](/contact), or ask me to open a support ticket.";

const chat = async (
  history: ChatTurn[],
  user?: { id?: string; role?: string },
): Promise<{ reply: string; actions: AssistantAction[] }> => {
  if (!process.env.ANTHROPIC_API_KEY && !process.env.ANTHROPIC_AUTH_TOKEN) {
    throw new ApiError(StatusCodes.SERVICE_UNAVAILABLE, 'The assistant is not configured yet.');
  }

  const ctx: AssistantContext = { userId: user?.id, role: user?.role, actions: [] };

  // Who is asking goes in the first user turn (not the system prompt), so the
  // system prompt and tools stay an identical, cacheable prefix for everyone.
  let who = 'The user is not signed in (a guest).';
  if (user?.id) {
    const profile: any = await User.findById(user.id).select('name role').lean();
    const kind = profile?.role === 'ARTISAN' ? 'a pro (artisan)' : 'a client';
    who = `The user is signed in as ${profile?.name || 'a member'}, ${kind}.`;
  }

  const messages: Anthropic.Beta.BetaMessageParam[] = history.map((turn, index) => ({
    role: turn.role,
    content:
      index === 0
        ? [
            { type: 'text', text: `[Context from Nutsumo: ${who}]` },
            { type: 'text', text: turn.content },
          ]
        : turn.content,
  }));

  try {
    const final = await client.beta.messages.toolRunner({
      model: MODEL,
      max_tokens: 16000,
      max_iterations: 8,
      // Chat route: medium effort keeps replies quick while tool choice stays reliable.
      output_config: { effort: 'medium' },
      // If a safety classifier declines, retry the same request on a fallback model.
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',
      system: [
        { type: 'text', text: ASSISTANT_SYSTEM_PROMPT, cache_control: { type: 'ephemeral' } },
      ],
      tools: buildAssistantTools(ctx),
      messages,
    });

    if (final.stop_reason === 'refusal') {
      return { reply: FALLBACK_REPLY, actions: ctx.actions };
    }

    const reply = final.content
      .filter((block): block is Anthropic.Beta.BetaTextBlock => block.type === 'text')
      .map(block => block.text)
      .join('\n\n')
      .trim();

    return { reply: reply || FALLBACK_REPLY, actions: ctx.actions };
  } catch (error) {
    if (error instanceof Anthropic.AuthenticationError) {
      errorLogger.error('Assistant: Anthropic API key rejected', error);
      throw new ApiError(StatusCodes.SERVICE_UNAVAILABLE, 'The assistant is not configured correctly.');
    }
    if (error instanceof Anthropic.RateLimitError) {
      throw new ApiError(StatusCodes.TOO_MANY_REQUESTS, 'The assistant is busy. Please try again in a moment.');
    }
    if (error instanceof Anthropic.APIError) {
      errorLogger.error(`Assistant: Anthropic API error ${error.status}`, error);
      throw new ApiError(StatusCodes.BAD_GATEWAY, 'The assistant is temporarily unavailable.');
    }
    throw error;
  }
};

export const AssistantServices = { chat };
