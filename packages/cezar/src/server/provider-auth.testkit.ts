import {
  PROVIDER_IDS,
  ProviderAuthService,
  type ProviderStatusResponse,
} from '../core/provider-auth.ts';

class ConnectedProviderAuthService extends ProviderAuthService {
  override status(): Promise<ProviderStatusResponse> {
    return Promise.resolve({
      providers: PROVIDER_IDS.map((provider) => ({ provider, status: 'connected' })),
    });
  }
}

class NotInstalledProviderAuthService extends ProviderAuthService {
  override status(): Promise<ProviderStatusResponse> {
    return Promise.resolve({
      providers: PROVIDER_IDS.map((provider) => ({ provider, status: 'not-installed' })),
    });
  }
}

/** Deterministic provider discovery for route tests whose subject is not auth gating. */
export function connectedProviderAuth(): ProviderAuthService {
  return new ConnectedProviderAuthService();
}

/** Missing agents, no CLI spawn — for first-run setup routes that only allow `install`. */
export function notInstalledProviderAuth(): ProviderAuthService {
  return new NotInstalledProviderAuthService();
}
