import { defineConfig, type PreviewServer, type ViteDevServer } from 'vite';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import pkg from './package.json';

async function install(server: ViteDevServer | PreviewServer) {
  const { issueApi } = await import(pathToFileURL(resolve('scripts/openmonitoring-server.mjs')).href);
  server.middlewares.use((request, response, next) => {
    const path = request.url?.split('?')[0];
    if (path?.startsWith('/api/')) {
      void issueApi(request, response).catch(next);
      return;
    }
    if (path === '/dashboard' || path === '/dashboard/') request.url = '/index.html';
    next();
  });
}

// Only this application's static directory and module graph belong in the web release.
export default defineConfig({
  root: resolve('src/openmonitoring'),
  publicDir: 'static',
  envDir: process.cwd(),
  appType: 'mpa',
  resolve: { alias: { '@': resolve('src') } },
  define: {
    __CLERK_JS_VERSION__: JSON.stringify(pkg.dependencies['@clerk/clerk-js']),
    __APP_VERSION__: JSON.stringify(pkg.version),
  },
  build: { outDir: resolve('dist'), emptyOutDir: true, target: 'es2022' },
  server: {
    fs: { allow: [process.cwd()] },
    watch: { ignored: ['**/src-tauri/target/**'] },
  },
  plugins: [{ name: 'openmonitoring', configureServer: install, configurePreviewServer: install }],
});
