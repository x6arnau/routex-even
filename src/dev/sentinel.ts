// Marker that only exists in dev-only modules. scripts/check-bundle.ts fails the build if it
// ever shows up in dist/, which proves every src/dev module was tree-shaken from production.
export const DEV_SENTINEL = '__ROUTEX_DEV_ONLY__';
