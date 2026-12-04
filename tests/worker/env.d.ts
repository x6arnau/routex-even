// Vitest runs the worker tests through Vite, so import.meta.glob is available; the Worker
// tsconfig has no vite/client types, hence this minimal declaration.
interface ImportMeta {
  glob<T = unknown>(pattern: string | string[], options: { eager: true; import: 'default' }): Record<string, T>;
}
