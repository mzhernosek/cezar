import { describe, expect, it } from 'vitest';
import { BUILT_IN_GRAPH_WORKFLOWS, LEAD_REVIEW_IMPLEMENT } from './templates.ts';
import { graphIssues } from './graph.ts';

describe('lead-review-implement built-in workflow', () => {
  it('ships as a valid template with distinct lead and implementation models and bounded rework', () => {
    expect(BUILT_IN_GRAPH_WORKFLOWS).toContain(LEAD_REVIEW_IMPLEMENT);
    expect(graphIssues(LEAD_REVIEW_IMPLEMENT.graph!)).toEqual([]);
    const nodes = new Map(LEAD_REVIEW_IMPLEMENT.graph!.nodes.map((node) => [node.id, node]));
    expect(nodes.get('lead')).toMatchObject({ type: 'agent', model: 'opus' });
    expect(nodes.get('implement')).toMatchObject({ type: 'agent', model: 'sonnet' });
    expect(nodes.get('review')).toMatchObject({ type: 'agent', model: 'opus', verdicts: ['approve', 'changes'] });
    expect(nodes.get('rework')).toMatchObject({ type: 'agent', model: 'sonnet', session: { continue: 'implement' } });
    expect(nodes.get('rework-rounds')).toMatchObject({ type: 'loop', max: 3 });
  });
});
