// Stable "[routex] ..." log lines. The simulator runner and HUD tests key off these.
// Never log coordinates, search text or keys here.
export function rlog(message: string): void {
  console.log(`[routex] ${message}`);
}

export function rwarn(message: string, error?: unknown): void {
  const detail = error instanceof Error ? ` (${error.message})` : '';
  console.warn(`[routex] ${message}${detail}`);
}
