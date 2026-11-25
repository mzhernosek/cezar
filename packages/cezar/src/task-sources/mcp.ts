/**
 * OPS-805 — external MCP task source.
 *
 * Project-scoped: each project binds its own MCP server key + tool name.
 * Construction performs no network I/O. Live MCP transport is injectable;
 * the default dry/mock path returns fixtures so contract tests stay offline.
 * Credentials never appear on the read result shape (contract task-sources.ts).
 */

import {
  externalTaskItemSchema,
  externalTaskListResultSchema,
  type ExternalTaskItem,
  type ExternalTaskListResult,
} from '@open-mercato/cezar-contract';

export interface McpTaskSourceBinding {
  /** Project isolation key (cezar project id or absolute root). */
  projectId: string;
  /** MCP server key as Claude reports it (`mcp__<key>__…`). */
  serverKey: string;
  /** Tool that lists tasks (default `list_tasks`). */
  listTool?: string;
}

export interface McpTaskToolCall {
  serverKey: string;
  tool: string;
  /** Opaque JSON the MCP tool returned. */
  payload: unknown;
}

export interface McpTaskSourceOptions {
  /** Injected transport for tests / future live MCP bridge. */
  callTool?: (binding: McpTaskSourceBinding) => Promise<McpTaskToolCall | null>;
  /** Force unavailable without calling transport. */
  forceUnavailableReason?: string;
}

const fixtureItems = (binding: McpTaskSourceBinding): ExternalTaskItem[] => [
  externalTaskItemSchema.parse({
    id: `${binding.serverKey}:task-1`,
    title: 'MCP fixture task',
    body: 'Offline MCP task source fixture for OPS-805.',
    url: 'https://example.com/tasks/mcp-fixture-1',
    labels: ['mcp', 'ops-805'],
    sourceKind: 'mcp',
    sourceId: binding.serverKey,
  }),
];

function parseToolPayload(binding: McpTaskSourceBinding, payload: unknown): ExternalTaskListResult {
  if (!payload || typeof payload !== 'object') {
    return { available: false, code: 'invalid_response', reason: 'MCP task tool returned a non-object payload' };
  }
  const record = payload as Record<string, unknown>;
  const rawItems = Array.isArray(record.items) ? record.items : Array.isArray(record.tasks) ? record.tasks : null;
  if (!rawItems) {
    return { available: false, code: 'invalid_response', reason: 'MCP task tool payload missing items/tasks array' };
  }
  const items: ExternalTaskItem[] = [];
  for (const row of rawItems.slice(0, 100)) {
    if (!row || typeof row !== 'object') continue;
    const r = row as Record<string, unknown>;
    const parsed = externalTaskItemSchema.safeParse({
      id: String(r.id ?? ''),
      title: String(r.title ?? r.name ?? ''),
      body: String(r.body ?? r.description ?? ''),
      ...(typeof r.url === 'string' ? { url: r.url } : {}),
      labels: Array.isArray(r.labels) ? r.labels.filter((x): x is string => typeof x === 'string') : [],
      sourceKind: 'mcp',
      sourceId: binding.serverKey,
    });
    if (parsed.success) items.push(parsed.data);
  }
  return externalTaskListResultSchema.parse({
    available: true,
    items,
    truncated: rawItems.length > items.length,
  });
}

/**
 * List tasks for one project binding. Never crosses into another project's
 * binding — callers pass the project-scoped record explicitly.
 */
export async function listMcpTasks(
  binding: McpTaskSourceBinding,
  opts: McpTaskSourceOptions = {},
): Promise<ExternalTaskListResult> {
  if (opts.forceUnavailableReason) {
    return { available: false, code: 'unavailable', reason: opts.forceUnavailableReason };
  }
  if (!binding.projectId || !binding.serverKey) {
    return { available: false, code: 'not_configured', reason: 'MCP task source is not configured for this project' };
  }

  if (opts.callTool) {
    try {
      const result = await opts.callTool(binding);
      if (!result) {
        return { available: false, code: 'unavailable', reason: 'MCP task tool returned no result' };
      }
      if (result.serverKey !== binding.serverKey) {
        return {
          available: false,
          code: 'unauthorized',
          reason: 'MCP task tool answered for a different server key',
        };
      }
      return parseToolPayload(binding, result.payload);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      return { available: false, code: 'unavailable', reason: message.slice(0, 200) };
    }
  }

  // Offline default under dry-run: fixtures, never network. Without a transport
  // outside dry-run the binding exists but cannot be read yet.
  if (process.env.CEZ_DRY_RUN === '1') {
    return externalTaskListResultSchema.parse({
      available: true,
      items: fixtureItems(binding),
      truncated: false,
    });
  }

  return {
    available: false,
    code: 'not_configured',
    reason: 'No MCP task transport configured',
  };
}

/**
 * In-memory registry keyed by projectId — enforces project isolation for
 * concurrent bindings in one process (tests + future Settings wiring).
 */
export class McpTaskSourceRegistry {
  private readonly byProject = new Map<string, McpTaskSourceBinding>();

  set(binding: McpTaskSourceBinding): void {
    this.byProject.set(binding.projectId, { ...binding });
  }

  get(projectId: string): McpTaskSourceBinding | undefined {
    const found = this.byProject.get(projectId);
    return found ? { ...found } : undefined;
  }

  remove(projectId: string): boolean {
    return this.byProject.delete(projectId);
  }

  async list(projectId: string, opts?: McpTaskSourceOptions): Promise<ExternalTaskListResult> {
    const binding = this.byProject.get(projectId);
    if (!binding) {
      return {
        available: false,
        code: 'not_configured',
        reason: 'No MCP task source bound to this project',
      };
    }
    return listMcpTasks(binding, opts);
  }
}
