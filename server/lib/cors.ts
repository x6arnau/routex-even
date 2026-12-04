// CORS (api-contract §2.2, architecture §9.6; birdie pattern). GET-only API, no credentials.
// Retry-After and X-Cache are not CORS-safelisted, so they are exposed explicitly.
export function corsHeaders(origin: string | undefined): Record<string, string> {
  return {
    'Access-Control-Allow-Origin': origin || '*',
    'Access-Control-Allow-Methods': 'GET, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Access-Control-Max-Age': '86400',
    'Access-Control-Expose-Headers': 'Retry-After, X-Cache',
  };
}
