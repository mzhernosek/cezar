import type { InferResponseType } from 'hono/client';
import { hc } from 'hono/client';
import { describe, expect, it } from 'vitest';
import type { z } from 'zod';
import {
  routingDecisionsResponseSchema,
  routingPoliciesResponseSchema,
  routingSimulationSchema,
  routingSimulateRequestSchema,
  setRoutingPoliciesInputSchema,
  runnerModelCatalogResponseSchema,
  routingModelsQuerySchema,
} from '@open-mercato/cezar-contract';
import type { AppType } from './app-type.ts';

/**
 * The routing family's request and response shapes are described by the contract, and each
 * route answers EXACTLY that — no wider, no narrower (the same rule the other
 * `contract-parity*.test.ts` files enforce for their families).
 *
 * The simulator response matters more than usual: its whole promise is that it explains the
 * SAME decision the router makes. Policies and decisions are the Settings/history surfaces
 * UX-601 reads after reload — a drift here would silently drop reasons or write a key the
 * resolver never sees.
 */
describe('the routing contract matches its routes', () => {
  const client = hc<AppType>('http://127.0.0.1');

  type Mutual<A, B> = [A] extends [B] ? ([B] extends [A] ? true : 'route-is-wider') : 'schema-is-wider';
  type Exact<Schema, Route> = Mutual<Schema, Route>;
  type Assert<T extends true> = T;

  type Simulate200 = InferResponseType<(typeof client.api.v1.routing.simulate)['$post'], 200>;
  type PoliciesGet200 = InferResponseType<(typeof client.api.v1.routing.policies)['$get'], 200>;
  type ModelsGet200 = InferResponseType<(typeof client.api.v1.routing.models)['$get'], 200>;
  type PoliciesPut200 = InferResponseType<(typeof client.api.v1.routing.policies)['$put'], 200>;
  type Decisions200 = InferResponseType<
    (typeof client.api.v1.routing.decisions)[':taskId']['$get'],
    200
  >;

  type _Checks = [
    Assert<Exact<z.infer<typeof routingSimulationSchema>, Simulate200>>,
    Assert<Exact<z.input<typeof routingSimulateRequestSchema>, Parameters<typeof client.api.v1.routing.simulate.$post>[0]['json']>>,
    Assert<Exact<z.infer<typeof routingPoliciesResponseSchema>, PoliciesGet200>>,
    Assert<Exact<z.infer<typeof runnerModelCatalogResponseSchema>, ModelsGet200>>,
    Assert<Exact<z.input<typeof routingModelsQuerySchema>, Parameters<typeof client.api.v1.routing.models.$get>[0]['query']>>,
    Assert<Exact<z.infer<typeof routingPoliciesResponseSchema>, PoliciesPut200>>,
    Assert<Exact<z.input<typeof setRoutingPoliciesInputSchema>, Parameters<typeof client.api.v1.routing.policies.$put>[0]['json']>>,
    Assert<Exact<z.infer<typeof routingDecisionsResponseSchema>, Decisions200>>,
  ];

  it('is enforced by tsc, not at runtime', () => {
    const wider: Mutual<{ a: string }, { a: string; b: number }> = 'schema-is-wider';
    expect(wider).toBe('schema-is-wider');
  });
});
