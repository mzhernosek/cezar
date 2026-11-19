import { z } from 'zod';
import { workflowStepDefSchema } from './workflows.ts';

/**
 * TASK-106 / FR-103: AI planner decomposes a task into proposed child runs. The proposal
 * always comes from `planChain` (spec 008) and NEVER dispatches on its own — the user must
 * `POST /runs/:id/plan/approve` first. Re-approval is idempotent; the existing child-cap in
 * `dispatch()` still refuses anything past the in-flight ceiling.
 */

/** One proposed child of a decomposed plan (local id, not a run id yet). */
export const proposedChildSchema = z.object({
  id: z.string().trim().min(1).max(80),
  title: z.string().trim().min(1).max(120),
  objective: z.string().trim().min(1).max(4000),
  /** File / skill / module boundary — becomes the child's `scope` on dispatch. */
  scope: z.string().trim().min(1).max(1000).optional(),
  /** Local ids of siblings that must finish first (resolved to run ids at approve). */
  dependsOn: z.array(z.string().trim().min(1).max(80)).max(20).default([]),
});
export type ProposedChild = z.infer<typeof proposedChildSchema>;

/** `POST /plan/decompose` — planChain steps plus the child proposals derived from them. */
export const decomposePlanResponseSchema = z.object({
  name: z.string().optional(),
  steps: z.array(workflowStepDefSchema),
  rationale: z.string(),
  fallback: z.boolean(),
  /** Stable id of this proposal (hash of the children). Approve must send the same id. */
  planId: z.string().min(1).max(128),
  children: z.array(proposedChildSchema).min(1).max(50),
});
export type DecomposePlanResponse = z.infer<typeof decomposePlanResponseSchema>;

/** `POST /runs/:id/plan/approve` — confirm a planChain decomposition and dispatch children. */
export const approvePlanInputSchema = z
  .object({
    planId: z.string().trim().min(1).max(128),
    children: z.array(proposedChildSchema).min(1).max(50),
    idempotencyKey: z.string().uuid(),
  })
  .strict();
export type ApprovePlanInput = z.infer<typeof approvePlanInputSchema>;

export const approvePlanChildResultSchema = z.object({
  id: z.string(),
  runId: z.string(),
  branch: z.string().optional(),
});
export type ApprovePlanChildResult = z.infer<typeof approvePlanChildResultSchema>;

export const approvePlanResponseSchema = z.object({
  planId: z.string(),
  children: z.array(approvePlanChildResultSchema),
  /** True when at least one proposed child was not dispatched because of the in-flight cap. */
  capped: z.boolean(),
});
export type ApprovePlanResponse = z.infer<typeof approvePlanResponseSchema>;

/**
 * Persisted on `run.dispatch.approvedPlan` after the first successful approve. Additive —
 * absent on every pre-TASK-106 record. Re-approve with the same planId reuses these run ids.
 */
export const approvedPlanSchema = z.object({
  planId: z.string().min(1).max(128),
  idempotencyKey: z.string().min(1).max(200),
  children: z
    .array(
      z.object({
        id: z.string().min(1).max(80),
        runId: z.string().min(1),
      }),
    )
    .max(50),
});
export type ApprovedPlan = z.infer<typeof approvedPlanSchema>;
