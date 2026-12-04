import { describe, expect, it } from 'vitest';
import app from '../../../server/index';
import { checkRateLimit, LIMITS, WINDOW_MS } from '../../../server/lib/rate-limit';
import { TEST_ENV } from '../fixtures';

describe('CORS', () => {
  it('answers OPTIONS preflight with 204 and the CORS headers', async () => {
    const res = await app.request('/v1/plan', { method: 'OPTIONS', headers: { Origin: 'https://example.org', 'Access-Control-Request-Method': 'GET' } }, TEST_ENV);
    expect(res.status).toBe(204);
    expect(res.headers.get('Access-Control-Allow-Origin')).toBe('*');
    expect(res.headers.get('Access-Control-Allow-Methods')).toBe('GET, OPTIONS');
    expect(res.headers.get('Access-Control-Allow-Headers')).toBe('Content-Type');
    expect(res.headers.get('Access-Control-Max-Age')).toBe('86400');
  });

  it('exposes Retry-After and X-Cache on every response, errors included', async () => {
    for (const path of ['/v1/health', '/v1/nope', '/']) {
      const res = await app.request(path, {}, TEST_ENV);
      expect(res.headers.get('Access-Control-Allow-Origin')).toBe('*');
      expect(res.headers.get('Access-Control-Expose-Headers')).toBe('Retry-After, X-Cache');
      expect(res.headers.get('X-Cache')).toBeTruthy();
      expect(res.headers.get('Content-Type')).toContain('application/json');
    }
  });

  it('uses ALLOWED_ORIGIN', async () => {
    const res = await app.request('/v1/health', {}, { ...TEST_ENV, ALLOWED_ORIGIN: 'https://app.example' });
    expect(res.headers.get('Access-Control-Allow-Origin')).toBe('https://app.example');
  });
});

describe('rate limits (per IP, 60 s window)', () => {
  it('limits /plan to 10/min per IP with Retry-After', async () => {
    const now = 1_000_000;
    for (let i = 0; i < LIMITS.plan; i++) expect(checkRateLimit('plan', 'ip-a', now + i).ok).toBe(true);
    const denied = checkRateLimit('plan', 'ip-a', now + 100);
    expect(denied.ok).toBe(false);
    expect(denied.retryAfterS).toBe(60);
    expect(checkRateLimit('plan', 'ip-b', now + 100).ok).toBe(true); // other IP unaffected
    expect(checkRateLimit('plan', 'ip-a', now + WINDOW_MS + 1).ok).toBe(true); // window slid
  });

  it('answers 429 RATE_LIMITED through the app', async () => {
    const headers = { 'CF-Connecting-IP': '203.0.113.9' };
    for (let i = 0; i < LIMITS.default; i++) expect((await app.request('/v1/health', { headers }, TEST_ENV)).status).toBe(200);
    const res = await app.request('/v1/health', { headers }, TEST_ENV);
    expect(res.status).toBe(429);
    expect(res.headers.get('Retry-After')).toMatch(/^\d+$/);
    const body = (await res.json()) as { error: { code: string; retryAfterS: number }; status: number };
    expect(body.status).toBe(429);
    expect(body.error.code).toBe('RATE_LIMITED');
    expect(body.error.retryAfterS).toBeGreaterThan(0);
  });
});
