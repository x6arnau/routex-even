// Thin client for the evenhub-simulator automation API (docs/simulator.md, root repo).
export type InputAction =
  | 'up' | 'down' | 'click' | 'double_click' | 'long_press' | 'long_press_release' | 'context_menu';

export interface ConsoleEntry {
  id: number;
  level: string;
  message: string;
  raw: unknown;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function asEntry(raw: unknown): ConsoleEntry {
  const o = (raw ?? {}) as Record<string, unknown>;
  const message = String(o.message ?? o.text ?? o.msg ?? o.args ?? JSON.stringify(o));
  return { id: Number(o.id ?? 0), level: String(o.level ?? o.type ?? 'log'), message, raw };
}

/** A console match and the index of its entry in `Automation.seen`. */
export type LogMatch = RegExpMatchArray & { entry: number };

export class Automation {
  private lastId = -1;
  readonly seen: ConsoleEntry[] = [];

  constructor(readonly base = 'http://127.0.0.1:9898') {}

  async ping(): Promise<boolean> {
    try {
      const res = await fetch(`${this.base}/api/ping`);
      return res.ok;
    } catch {
      return false;
    }
  }

  async waitForPing(timeoutMs = 30_000): Promise<void> {
    const end = Date.now() + timeoutMs;
    while (Date.now() < end) {
      if (await this.ping()) return;
      await sleep(300);
    }
    throw new Error('simulator automation API did not answer /api/ping');
  }

  /** Fetches new console entries (and remembers them). */
  async poll(): Promise<ConsoleEntry[]> {
    const url = `${this.base}/api/console${this.lastId >= 0 ? `?since_id=${this.lastId}` : ''}`;
    const res = await fetch(url);
    const body = (await res.json()) as { entries?: unknown[] } | unknown[];
    const list = Array.isArray(body) ? body : (body.entries ?? []);
    const fresh = list.map(asEntry).filter((e) => e.id > this.lastId);
    for (const e of fresh) {
      this.lastId = Math.max(this.lastId, e.id);
      this.seen.push(e);
    }
    return fresh;
  }

  /**
   * Waits until a console message at or after `fromIndex` matches `pattern` (searching
   * already-seen entries first). The match carries `entry`, the index of the matching entry in
   * `seen`: continue from `entry + 1` so nothing logged right after the match is skipped.
   */
  async waitForLog(pattern: RegExp, timeoutMs = 15_000, fromIndex = 0): Promise<LogMatch> {
    const end = Date.now() + timeoutMs;
    for (;;) {
      for (let i = fromIndex; i < this.seen.length; i++) {
        const m = this.seen[i].message.match(pattern);
        if (m) return Object.assign(m, { entry: i });
      }
      if (Date.now() > end) throw new Error(`timeout waiting for log ${pattern}`);
      await this.poll();
      await sleep(150);
    }
  }

  mark(): number {
    return this.seen.length;
  }

  async input(action: InputAction): Promise<void> {
    const res = await fetch(`${this.base}/api/input`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action }),
    });
    if (!res.ok) throw new Error(`input ${action} -> HTTP ${res.status}`);
  }

  async screenshot(): Promise<Buffer> {
    const res = await fetch(`${this.base}/api/screenshot/glasses`);
    if (!res.ok) throw new Error(`screenshot -> HTTP ${res.status}`);
    return Buffer.from(await res.arrayBuffer());
  }

  async webviewScreenshot(): Promise<Buffer> {
    const res = await fetch(`${this.base}/api/screenshot/webview`);
    if (!res.ok) throw new Error(`webview screenshot -> HTTP ${res.status}`);
    return Buffer.from(await res.arrayBuffer());
  }

  /** Console errors that should fail a run. `allow` filters expected entries. */
  errors(allow: RegExp[] = []): ConsoleEntry[] {
    return this.seen.filter((e) => {
      const bad = /error/i.test(e.level) || /^\[(uncaught|unhandledrejection)\]/.test(e.message);
      return bad && !allow.some((a) => a.test(e.message));
    });
  }
}

export { sleep };
