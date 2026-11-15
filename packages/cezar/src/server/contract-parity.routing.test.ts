import type { InferResponseType } from 'hono/client';
import { hc } from 'hono/client';
import { describe, expect, it } from 'vitest';
import type { z } from 'zod';
import {
  routingSimulationSchema,
  routingSimulateRequestSchema,
} from '@open-mercato/cezar-contract';
import type { AppType } from './app-type.ts';

/**
 * The simulator's request and response are described by the contract, and the route answers
 * EXACTLY that — no wider, no narrower (the same rule the other `contract-parity*.test.ts`
 * files enforce for their families).
 *
 * The response matters more than usual here: the simulator's whole promise is that it explains
 * the SAME decision the router makes. A schema that drifted from the route's payload would let
 * the cockpit read a field the server never sends — or, worse, hide one it does.
 */
describe('the routing simulator contract matches its route', () => {
  const client = hc<AppType>('http://127.0.0.1');

  type Mutual<A, B> = [A] extends [B] ? ([B] extends [A] ? true : 'route-is-wider') : 'schema-is-wider';
  type Exact<Schema, Route> = Mutual<Schema, Route>;
  type Assert<T extends true> = T;

  type Simulate200 = InferResponseType<(typeof client.api.v1.routing.simulate)['$post'], 200>;

  type _Checks = [
    Assert<Exact<z.infer<typeof routingSimulationSchema>, Simulate200>>,
    // The request body is the contract's own, so a malformed simulation is refused at the
    // middleware boundary rather than guessed at in the handler.
    Assert<Exact<z.input<typeof routingSimulateRequestSchema>, Parameters<typeof client.api.v1.routing.simulate.$post>[0]['json']>>,
  ];

  it('is enforced by tsc, not at runtime', () => {
    const wider: Mutual<{ a: string }, { a: string; b: number }> = 'schema-is-wider';
    expect(wider).toBe('schema-is-wider');
  });
});
