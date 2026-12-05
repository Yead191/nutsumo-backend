import { z } from 'zod';

const chatValidationSchema = z.object({
  body: z.object({
    messages: z
      .array(
        z.object({
          role: z.enum(['user', 'assistant']),
          content: z.string().trim().min(1).max(4000),
        }),
      )
      .min(1)
      .max(30, 'This conversation is too long. Please start a new one.')
      .refine(list => list[0]?.role === 'user', 'The conversation must start with a user message')
      .refine(list => list[list.length - 1]?.role === 'user', 'The last message must be from the user'),
  }),
});

const updateTicketValidationSchema = z.object({
  body: z
    .object({
      status: z.enum(['OPEN', 'IN_PROGRESS', 'RESOLVED', 'CLOSED']).optional(),
      priority: z.enum(['LOW', 'NORMAL', 'HIGH', 'URGENT']).optional(),
      assignToMe: z.boolean().optional(),
      note: z.string().trim().min(1).max(5000).optional(),
      reply: z.string().trim().min(2).max(5000).optional(),
    })
    .refine(b => Object.values(b).some(v => v !== undefined), 'Nothing to update'),
});

export const AssistantValidations = { chatValidationSchema, updateTicketValidationSchema };
