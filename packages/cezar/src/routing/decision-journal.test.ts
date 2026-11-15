import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { appendRoutingDecision, readRoutingDecisions, routingDecisionsPath } from './decision-journal.ts';
import { routeTask, routingDecisionSchema, type RoutingDecision } from './router.ts';
import { resolveRoutingPolicy, ROUTING_ENV } from './policy.ts';
import { classifyTaskByRules } from './task-classifier.ts';
import { buildCapabilityRegistry } from './capability-registry.ts';
import type { RouterCandidate } from './router.ts';

/** ROUTE-204 — the decision journal: append-only NDJSON, degrade-don't-fail. */

const NOW = 1_700_000_000_000;
const REGISTRY = buildCapabilityRegistry([{ name: 'claude', available: true, version: '1.2.3' }]);

let dataDir: string;

afterEach(() => {
  if (dataDir) rmSync(dataDir, { recursive: true, force: true });
});

function decisionFor(taskId: string, now = NOW): RoutingDecision {
  const candidate: RouterCandidate = {
    backend: 'claude',
    capabilities: REGISTRY.find((entry) => entry.backend === 'claude') as RouterCandidate['capabilities'],
  };
  const outcome = routeTask({
    taskId,
    resolution: resolveRoutingPolicy({ env: { [ROUTING_ENV]: '1' } }),
    classification: classifyTaskByRules({ task: 'fix the failing test' }),
    candidates: [candidate],
    now,
  });
  if (outcome.status === 'passthrough') throw new Error('expected a decision');
  return outcome.decision;
}

describe('appendRoutingDecision / readRoutingDecisions', () => {
  it('round-trips a decision with its version and reasons intact', () => {
    dataDir = mkdtempSync(join(tmpdir(), 'cez-routing-journal-'));
    const decision = decisionFor('task-1');
    appendRoutingDecision(dataDir, decision);

    const records = readRoutingDecisions(dataDir);
    expect(records).toEqual([decision]);
    expect(records[0]?.version).toBeDefined();
    expect(records[0]?.reasons.length).toBeGreaterThanOrEqual(3);
    // The file is one JSON line per record — the runs event-log shape.
    const lines = readFileSync(routingDecisionsPath(dataDir), 'utf8').trimEnd().split('\n');
    expect(lines).toHaveLength(1);
    expect(routingDecisionSchema.parse(JSON.parse(lines[0] as string))).toEqual(decision);
  });

  it('appends chronologically and filters by task', () => {
    dataDir = mkdtempSync(join(tmpdir(), 'cez-routing-journal-'));
    appendRoutingDecision(dataDir, decisionFor('task-1', NOW));
    appendRoutingDecision(dataDir, decisionFor('task-2', NOW + 1));
    appendRoutingDecision(dataDir, decisionFor('task-1', NOW + 2));

    expect(readRoutingDecisions(dataDir).map((record) => record.taskId)).toEqual(['task-1', 'task-2', 'task-1']);
    expect(readRoutingDecisions(dataDir, { taskId: 'task-1' }).map((record) => record.decidedAt)).toEqual([NOW, NOW + 2]);
    expect(readRoutingDecisions(dataDir, { taskId: 'task-2' })).toHaveLength(1);
  });

  it('limit returns the most recent records, in chronological order', () => {
    dataDir = mkdtempSync(join(tmpdir(), 'cez-routing-journal-'));
    for (let i = 0; i < 5; i++) appendRoutingDecision(dataDir, decisionFor(`task-${i}`, NOW + i));
    expect(readRoutingDecisions(dataDir, { limit: 2 }).map((record) => record.taskId)).toEqual(['task-3', 'task-4']);
    expect(readRoutingDecisions(dataDir, { limit: 0 })).toEqual([]);
  });

  it('skips corrupt lines and keeps the readable ones', () => {
    dataDir = mkdtempSync(join(tmpdir(), 'cez-routing-journal-'));
    mkdirSync(dataDir, { recursive: true });
    const good = JSON.stringify(decisionFor('task-1'));
    const truncated = good.slice(0, Math.floor(good.length / 2));
    writeFileSync(routingDecisionsPath(dataDir), `${truncated}\n${good}\nnot json at all\n`, 'utf8');

    const records = readRoutingDecisions(dataDir);
    expect(records).toHaveLength(1);
    expect(records[0]?.taskId).toBe('task-1');
  });

  it('refuses to write a record the schema would not accept', () => {
    dataDir = mkdtempSync(join(tmpdir(), 'cez-routing-journal-'));
    const broken = { ...decisionFor('task-1'), taskId: '' } as unknown as RoutingDecision;
    appendRoutingDecision(dataDir, broken);
    expect(readRoutingDecisions(dataDir)).toEqual([]);
    expect(existsSync(routingDecisionsPath(dataDir))).toBe(false); // nothing was written at all
  });

  it('degrades to no record when the data dir cannot be created', () => {
    // A FILE where the directory should be: mkdirSync fails, the append must not throw.
    dataDir = mkdtempSync(join(tmpdir(), 'cez-routing-journal-'));
    const blocker = join(dataDir, 'blocked');
    writeFileSync(blocker, 'not a directory', 'utf8');
    expect(() => appendRoutingDecision(blocker, decisionFor('task-1'))).not.toThrow();
    expect(readRoutingDecisions(blocker)).toEqual([]);
  });

  it('an absent journal reads as no decisions, not an error', () => {
    dataDir = mkdtempSync(join(tmpdir(), 'cez-routing-journal-'));
    expect(readRoutingDecisions(dataDir)).toEqual([]);
  });
});
