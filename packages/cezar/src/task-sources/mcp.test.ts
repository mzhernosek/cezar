import { afterEach, describe, expect, it } from 'vitest';
import { externalTaskListResultSchema } from '@open-mercato/cezar-contract';
import { listMcpTasks, McpTaskSourceRegistry } from './mcp.ts';

const savedDryRun = process.env.CEZ_DRY_RUN;

afterEach(() => {
  if (savedDryRun === undefined) delete process.env.CEZ_DRY_RUN;
  else process.env.CEZ_DRY_RUN = savedDryRun;
});

describe('OPS-805 MCP task source', () => {
  it('returns offline fixtures that satisfy the contract schema', async () => {
    process.env.CEZ_DRY_RUN = '1';
    const result = await listMcpTasks({ projectId: 'proj-a', serverKey: 'tracker_board' });
    expect(externalTaskListResultSchema.parse(result)).toEqual(result);
    expect(result.available).toBe(true);
    if (!result.available) throw new Error(result.reason);
    expect(result.items[0]?.sourceKind).toBe('mcp');
    expect(result.items[0]?.sourceId).toBe('tracker_board');
    expect(JSON.stringify(result)).not.toMatch(/token|secret|password/i);
  });

  it('refuses live reads without a transport outside dry-run', async () => {
    delete process.env.CEZ_DRY_RUN;
    const result = await listMcpTasks({ projectId: 'proj-a', serverKey: 'tracker_board' });
    expect(result).toMatchObject({ available: false, code: 'not_configured' });
  });

  it('parses an injected MCP tool payload', async () => {
    const result = await listMcpTasks(
      { projectId: 'proj-a', serverKey: 'board' },
      {
        callTool: async () => ({
          serverKey: 'board',
          tool: 'list_tasks',
          payload: {
            items: [
              {
                id: 'T-1',
                title: 'From MCP',
                body: 'Body',
                url: 'https://example.com/T-1',
                labels: ['ext'],
              },
            ],
          },
        }),
      },
    );
    expect(result).toMatchObject({
      available: true,
      items: [{ id: 'T-1', title: 'From MCP', sourceKind: 'mcp', sourceId: 'board' }],
    });
  });

  it('rejects a tool answer from another server key', async () => {
    const result = await listMcpTasks(
      { projectId: 'proj-a', serverKey: 'board' },
      {
        callTool: async () => ({
          serverKey: 'other',
          tool: 'list_tasks',
          payload: { items: [] },
        }),
      },
    );
    expect(result).toMatchObject({ available: false, code: 'unauthorized' });
  });

  it('isolates registry bindings per project', async () => {
    const registry = new McpTaskSourceRegistry();
    registry.set({ projectId: 'a', serverKey: 'server-a' });
    registry.set({ projectId: 'b', serverKey: 'server-b' });

    const fromA = await registry.list('a', {
      callTool: async (binding) => ({
        serverKey: binding.serverKey,
        tool: 'list_tasks',
        payload: {
          items: [{ id: '1', title: binding.serverKey, body: 'x', labels: [] }],
        },
      }),
    });
    const fromB = await registry.list('b', {
      callTool: async (binding) => ({
        serverKey: binding.serverKey,
        tool: 'list_tasks',
        payload: {
          items: [{ id: '1', title: binding.serverKey, body: 'x', labels: [] }],
        },
      }),
    });
    expect(fromA).toMatchObject({ available: true, items: [{ title: 'server-a' }] });
    expect(fromB).toMatchObject({ available: true, items: [{ title: 'server-b' }] });
    expect(await registry.list('c')).toMatchObject({ available: false, code: 'not_configured' });

    // Removing A must not touch B.
    expect(registry.remove('a')).toBe(true);
    expect(await registry.list('a')).toMatchObject({ code: 'not_configured' });
    expect(registry.get('b')?.serverKey).toBe('server-b');
  });
});
