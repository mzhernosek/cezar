import type { InferResponseType } from 'hono/client';
import { hc } from 'hono/client';
import { describe, expect, it } from 'vitest';
import type { z } from 'zod';
import {
  releaseApproveInputSchema,
  releaseApproveResponseSchema,
  releaseDeployInputSchema,
  releaseDeployResponseSchema,
  releaseDetailResponseSchema,
  releaseRollbackInputSchema,
  releaseRollbackResponseSchema,
  releasesListResponseSchema,
} from '@open-mercato/cezar-contract';
import type { AppType } from './app-type.ts';

/**
 * UX-602 — the release family's request/response shapes must match the contract
 * exactly (same rule as contract-parity.routing.test.ts).
 */
describe('the releases contract matches its routes', () => {
  const client = hc<AppType>('http://127.0.0.1');

  type Mutual<A, B> = [A] extends [B] ? ([B] extends [A] ? true : 'route-is-wider') : 'schema-is-wider';
  type Exact<Schema, Route> = Mutual<Schema, Route>;
  type Assert<T extends true> = T;

  type List200 = InferResponseType<(typeof client.api.v1.releases)['$get'], 200>;
  type Detail200 = InferResponseType<(typeof client.api.v1.releases)[':id']['$get'], 200>;
  type Approve200 = InferResponseType<(typeof client.api.v1.releases)[':id']['approve']['$post'], 200>;
  type Deploy200 = InferResponseType<(typeof client.api.v1.releases)[':id']['deploy']['$post'], 200>;
  type Rollback200 = InferResponseType<(typeof client.api.v1.releases)[':id']['rollback']['$post'], 200>;

  type _Checks = [
    Assert<Exact<z.infer<typeof releasesListResponseSchema>, List200>>,
    Assert<Exact<z.infer<typeof releaseDetailResponseSchema>, Detail200>>,
    Assert<Exact<z.infer<typeof releaseApproveResponseSchema>, Approve200>>,
    Assert<
      Exact<
        z.input<typeof releaseApproveInputSchema>,
        Parameters<(typeof client.api.v1.releases)[':id']['approve']['$post']>[0]['json']
      >
    >,
    Assert<Exact<z.infer<typeof releaseDeployResponseSchema>, Deploy200>>,
    Assert<
      Exact<
        z.input<typeof releaseDeployInputSchema>,
        Parameters<(typeof client.api.v1.releases)[':id']['deploy']['$post']>[0]['json']
      >
    >,
    Assert<Exact<z.infer<typeof releaseRollbackResponseSchema>, Rollback200>>,
    Assert<
      Exact<
        z.input<typeof releaseRollbackInputSchema>,
        Parameters<(typeof client.api.v1.releases)[':id']['rollback']['$post']>[0]['json']
      >
    >,
  ];

  it('is enforced by tsc, not at runtime', () => {
    const wider: Mutual<{ a: string }, { a: string; b: number }> = 'schema-is-wider';
    expect(wider).toBe('schema-is-wider');
  });
});
