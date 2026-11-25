import { z } from 'zod';

/**
 * OPS-805 — external task sources (MCP and future adapters).
 * Project-scoped; credentials never ride this read shape.
 */

export const externalTaskSourceKindSchema = z.enum(['mcp']);
export type ExternalTaskSourceKind = z.infer<typeof externalTaskSourceKindSchema>;

/** One task offered by an external source, ready for the New Task composer. */
export const externalTaskItemSchema = z
  .object({
    id: z.string().min(1).max(256),
    title: z.string().min(1).max(512),
    body: z.string().max(60_000),
    url: z.url({ protocol: /^https$/ }).optional(),
    labels: z.array(z.string().min(1).max(64)).max(32).default([]),
    sourceKind: externalTaskSourceKindSchema,
    /** Opaque server-side source id (MCP server key); never a credential. */
    sourceId: z.string().min(1).max(128),
  })
  .strict();
export type ExternalTaskItem = z.infer<typeof externalTaskItemSchema>;

export const externalTaskListResultSchema = z.discriminatedUnion('available', [
  z
    .object({
      available: z.literal(true),
      items: z.array(externalTaskItemSchema),
      truncated: z.boolean(),
    })
    .strict(),
  z
    .object({
      available: z.literal(false),
      code: z.enum(['not_configured', 'unavailable', 'unauthorized', 'invalid_response']),
      reason: z.string().min(1),
    })
    .strict(),
]);
export type ExternalTaskListResult = z.infer<typeof externalTaskListResultSchema>;
