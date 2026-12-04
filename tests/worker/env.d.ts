// Vitest runs the worker tests through Vite, so import.meta.glob is available; the Worker
// tsconfig has no vite/client types, hence this minimal declaration.
interface ImportMeta {
  url: string;
  glob<T = unknown>(pattern: string | string[], options: { eager: true; import: 'default' }): Record<string, T>;
}

// Binary fixtures (GTFS-RT .pb) are read with node:fs: vitest runs the worker tests in Node, but
// the Worker tsconfig has no Node types. Only what the tests use is declared.
declare module 'node:fs' {
  export function readFileSync(path: URL): Uint8Array;
}
