import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig, loadEnv, type PluginOption } from 'vite';

// Full reload on any src/ or shared/ change so module-level SDK singletons (bridge, session,
// location stream) are re-initialised. Matches both POSIX and Windows separators.
const evenHudFullReload = (): PluginOption => ({
  name: 'even-hud-full-reload',
  apply: 'serve',
  handleHotUpdate({ server, file }) {
    if (
      file.endsWith('index.html') ||
      /[\\/](src|shared)[\\/]/.test(file)
    ) {
      server.ws.send({ type: 'full-reload', path: '*' });
      return [];
    }
  },
});

function isLocalWorkerUrl(value: string | undefined): boolean {
  return /^https?:\/\/(127\.0\.0\.1|localhost)(?::|\/|$)/i.test(value ?? '');
}

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '');
  if (mode === 'prod' && !env.VITE_WORKER_URL?.trim()) {
    throw new Error('[routex] VITE_WORKER_URL is required for a prod build. Create .env.prod (see .env.prod.example) with the deployed Worker URL.');
  }
  if (mode === 'prod' && isLocalWorkerUrl(env.VITE_WORKER_URL)) {
    throw new Error('[routex] Refusing to build prod with a local VITE_WORKER_URL. Create .env.prod with the deployed Worker URL.');
  }

  return {
    plugins: [react(), tailwindcss(), evenHudFullReload()],
    base: './',
    server: {
      host: true,
      port: 5173,
      proxy: {
        '/v1': { target: 'http://127.0.0.1:3001', changeOrigin: true },
      },
      watch: {
        ignored: ['**/tests/hud/out/**', '**/docs/screenshots/**', '**/.wrangler/**', '**/.cache/**'],
      },
    },
    build: {
      outDir: 'dist',
      emptyOutDir: true,
      chunkSizeWarningLimit: 1000,
    },
  };
});
