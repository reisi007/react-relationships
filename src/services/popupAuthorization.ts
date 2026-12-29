export interface TokenResponse {
  access_token?: string;
  expires_in?: string | number;
  token_type?: string;
  scope?: string;
  error?: string;
}

interface PopupAdapter {
  request(callback: (response: TokenResponse) => void, failure: () => void): void;
  grantsRequiredScopes(response: TokenResponse): boolean;
}

export type AuthSnapshot = {
  authenticated: boolean;
  revision: number;
  status: 'idle' | 'authorizing' | 'error';
};

type Scheduler = (run: () => void, delay: number) => () => void;
const defaultSchedule: Scheduler = (run, delay) => {
  const timer = setTimeout(run, delay);
  return () => clearTimeout(timer);
};

/** Accept credentials only from the current, one-time provider popup callback. */
export class PopupAuthorization {
  private snapshot: AuthSnapshot = { authenticated: false, revision: 0, status: 'idle' };
  private session: { token: string; expiresAt: number } | null = null;
  private generation = 0;
  private cancelTimer: (() => void) | null = null;
  private readonly listeners = new Set<() => void>();
  private readonly adapter: PopupAdapter;
  private readonly now: () => number;
  private readonly schedule: Scheduler;

  constructor(adapter: PopupAdapter, now = Date.now, schedule = defaultSchedule) {
    this.adapter = adapter;
    this.now = now;
    this.schedule = schedule;
  }

  getSnapshot = (): AuthSnapshot => this.snapshot;
  peekToken = (): string | null => this.session && this.session.expiresAt > this.now() ? this.session.token : null;
  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };

  private publish(status: AuthSnapshot['status'], authenticated: boolean): void {
    this.snapshot = { status, authenticated, revision: this.snapshot.revision + 1 };
    for (const listener of this.listeners) listener();
  }

  private clearSession(): void {
    this.cancelTimer?.();
    this.cancelTimer = null;
    this.session = null;
  }

  logout = (): void => {
    this.generation++;
    this.clearSession();
    this.publish('idle', false);
  };

  login = (): void => {
    this.clearSession();
    const generation = ++this.generation;
    this.publish('authorizing', false);

    const fail = () => {
      if (this.generation !== generation) return;
      this.generation++;
      this.clearSession();
      this.publish('error', false);
    };
    this.cancelTimer = this.schedule(fail, 120_000);

    const accept = (response: TokenResponse) => {
      if (this.generation !== generation) return;
      const seconds = Number(response.expires_in);
      let grants = false;
      try { grants = this.adapter.grantsRequiredScopes(response); } catch { fail(); return; }
      if (response.error || !response.access_token || response.token_type?.toLowerCase() !== 'bearer' ||
          !Number.isFinite(seconds) || seconds <= 0 || seconds > 86_400 ||
          !grants) {
        fail();
        return;
      }

      // Consume this popup transaction before publishing credentials.
      this.generation++;
      this.clearSession();
      this.session = { token: response.access_token, expiresAt: this.now() + seconds * 1000 };
      const sessionGeneration = this.generation;
      this.cancelTimer = this.schedule(() => {
        if (this.generation === sessionGeneration) this.logout();
      }, seconds * 1000);
      this.publish('idle', true);
    };

    try {
      this.adapter.request(accept, fail);
    } catch {
      fail();
    }
  };
}
