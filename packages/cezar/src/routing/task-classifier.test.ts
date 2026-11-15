import { describe, expect, it } from 'vitest';
import {
  classifyTask,
  classifyTaskByRules,
  taskClassificationSchema,
} from './task-classifier.ts';

describe('classifyTaskByRules — determinism', () => {
  it('gives the byte-identical classification for the same input, every time', () => {
    const input = {
      task: 'Deploy the release to production and rotate the API key',
      metadata: { labels: ['infra'] },
    };
    const a = classifyTaskByRules(input);
    const b = classifyTaskByRules(input);
    expect(b).toEqual(a);
    expect(JSON.stringify(b)).toBe(JSON.stringify(a));
  });

  it('is schema-valid on its own', () => {
    const parsed = taskClassificationSchema.safeParse(
      classifyTaskByRules({ task: 'Fix a typo in the README docs comment' }),
    );
    expect(parsed.success).toBe(true);
  });
});

describe('classifyTaskByRules — risk classes', () => {
  it('classifies destructive/irreversible work as high', () => {
    expect(classifyTaskByRules({ task: 'Drop the stale table and purge old logs' }).riskClass).toBe('high');
    expect(classifyTaskByRules({ task: 'Force-push the release branch' }).riskClass).toBe('high');
  });

  it('classifies broad cross-cutting work as medium', () => {
    expect(classifyTaskByRules({ task: 'Refactor the api schema handling' }).riskClass).toBe('medium');
  });

  it('classifies docs/read-only work as low', () => {
    expect(classifyTaskByRules({ task: 'Fix a typo in the README documentation' }).riskClass).toBe('low');
  });

  it('defaults an unrecognized task to the conservative medium', () => {
    expect(classifyTaskByRules({ task: 'Реорганизовать каталог ассетов' }).riskClass).toBe('medium');
  });

  it('the high rule wins over lower rules when both fire', () => {
    const result = classifyTaskByRules({ task: 'Review the docs about the api refactor, then delete the deploy script' });
    expect(result.riskClass).toBe('high');
    const fired = result.signals.filter((s) => s.matched !== undefined);
    expect(fired.map((s) => s.risk)).toContain('medium');
    expect(fired.map((s) => s.risk)).toContain('low');
  });

  it('an explicit riskOverride wins and is recorded in the trace', () => {
    const result = classifyTaskByRules({
      task: 'Fix a typo in the README docs',
      metadata: { riskOverride: 'high' },
    });
    expect(result.riskClass).toBe('high');
    expect(result.source).toBe('rules');
    expect(result.signals.at(-1)).toMatchObject({ rule: 'riskOverride', matched: 'high' });
  });
});

describe('classifyTask — optional classifier fallback', () => {
  it('with no classifier, IS the rule-based result', async () => {
    const input = { task: 'Deploy to production' };
    expect(await classifyTask(input)).toEqual(classifyTaskByRules(input));
  });

  it('uses the classifier answer when it is well-formed', async () => {
    const result = await classifyTask(
      { task: 'Refactor the api schema handling' },
      async () => ({
        riskClass: 'low',
        source: 'classifier',
        signals: [{ rule: 'model-judgment', risk: 'low' }],
      }),
      { timeoutMs: 1_000 },
    );
    expect(result).toMatchObject({ riskClass: 'low', source: 'classifier' });
  });

  it('falls back to the deterministic rules on a timeout', async () => {
    const input = { task: 'Deploy to production' };
    const hang = () => new Promise(() => {});
    const result = await classifyTask(input, hang, { timeoutMs: 10 });
    expect(result.source).toBe('classifier-fallback');
    expect(result.fallbackReason).toBe('timeout');
    const { source, ...rules } = classifyTaskByRules(input);
    expect({ ...result, source: 'rules', fallbackReason: undefined }).toEqual({ ...rules, source: 'rules' });
  });

  it('falls back on a malformed classifier response', async () => {
    const input = { task: 'Deploy to production' };
    for (const bad of [null, { riskClass: 'banana' }, 'ok', { riskClass: 'low', source: 'rules' }]) {
      const result = await classifyTask(input, async () => bad, { timeoutMs: 1_000 });
      expect(result.source).toBe('classifier-fallback');
      expect(result.fallbackReason).toBe('malformed response');
      expect(result.riskClass).toBe('high');
    }
  });

  it('falls back when the classifier throws', async () => {
    const input = { task: 'Deploy to production' };
    const result = await classifyTask(
      input,
      async () => {
        throw new Error('backend exploded');
      },
      { timeoutMs: 1_000 },
    );
    expect(result.source).toBe('classifier-fallback');
    expect(result.fallbackReason).toBe('malformed response');
    expect(result.riskClass).toBe('high');
  });

  it('a timeoutMs of 0 skips the classifier entirely', async () => {
    const input = { task: 'Deploy to production' };
    let called = 0;
    const result = await classifyTask(input, async () => { called += 1; }, { timeoutMs: 0 });
    expect(called).toBe(0);
    expect(result).toEqual(classifyTaskByRules(input));
  });
});
