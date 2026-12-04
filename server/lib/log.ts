// One structured log line per request (architecture §9.7): route template, provider chain with
// upstream status and latency, cache status, HTTP status and total latency. Never coordinates,
// query text, IPs or keys.

export interface ProviderCall {
  provider: string;
  /** Upstream HTTP status, or 'timeout' / 'network' / 'error'. */
  status: number | string;
  ms: number;
}

export class RequestLog {
  readonly started = Date.now();
  readonly calls: ProviderCall[] = [];
  cache = 'BYPASS';
  notes: string[] = [];

  constructor(public route: string) {}

  provider(call: ProviderCall): void {
    this.calls.push(call);
  }

  /** Short, fixed tokens only (e.g. 'tmb-auth', 'geometry-precision-6'). Never user data. */
  note(token: string): void {
    if (!this.notes.includes(token)) this.notes.push(token);
  }

  line(status: number): string {
    return JSON.stringify({
      route: this.route,
      status,
      cache: this.cache,
      ms: Date.now() - this.started,
      providers: this.calls.map((c) => `${c.provider}:${c.status}:${c.ms}ms`),
      ...(this.notes.length ? { notes: this.notes } : {}),
    });
  }
}

/** Sink for request lines; tests replace it to assert on what would be logged. */
export const logSink = {
  write(line: string): void {
    console.log(line);
  },
};
