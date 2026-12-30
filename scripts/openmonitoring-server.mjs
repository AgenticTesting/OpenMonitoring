// Same read-only endpoints for local Vite and single-process self-hosting.
// Production Vercel reads the independently scheduled Railway snapshot.
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { resolve, sep, extname } from 'node:path';
import { pathToFileURL } from 'node:url';

let snapshot;
let refresh;
let retryAt = 0;

async function currentSnapshot() {
  if (!refresh && Date.now() >= retryAt) {
    retryAt = Date.now() + 300_000;
    refresh = import('./seed-product-issues.mjs')
      .then(({ collectProductIssues }) => collectProductIssues(snapshot))
      .then((result) => {
        if (!result.sources.some((source) => source.status === 'ok')) {
          retryAt = Date.now() + 60_000;
          if (snapshot) result.generatedAt = snapshot.generatedAt;
        }
        snapshot = result;
      })
      .catch((error) => {
        console.error('Issue collection failed', error.message);
        retryAt = Date.now() + 60_000;
      })
      .finally(() => {
        refresh = undefined;
      });
  }
  // The UI polls at the collector interval. Return the completed snapshot
  // on that request rather than keeping the map one cycle behind.
  if (refresh) await refresh;
  return snapshot;
}

export async function issueApi(request, response) {
  const { pathname, searchParams } = new URL(request.url, 'http://localhost');
  response.setHeader('Content-Type', 'application/json; charset=utf-8');
  response.setHeader('Cache-Control', 'no-store');
  if (request.method !== 'GET') return response.writeHead(405, { Allow: 'GET' }).end('{}');
  if (!['/api/issues/v1/list-product-issues', '/api/issues/v1/get-product-issue'].includes(pathname)) {
    return response.writeHead(404).end('{}');
  }
  const id = searchParams.get('id');
  if (pathname.endsWith('/get-product-issue') && (!id || id.length > 256)) {
    return response.writeHead(400).end('{}');
  }
  const data = await currentSnapshot();
  if (!data) return response.writeHead(503).end('{}');
  const body = pathname.endsWith('/get-product-issue') ? { issue: data.issues.find((i) => i.id === id) } : data;
  response.end(JSON.stringify(body));
}

const types = {
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.svg': 'image/svg+xml',
  '.html': 'text/html',
  '.json': 'application/json',
  '.webmanifest': 'application/manifest+json',
  '.txt': 'text/plain',
  '.woff2': 'font/woff2',
  '.png': 'image/png',
};
const dist = resolve('dist');
async function serve(request, response) {
  const { pathname } = new URL(request.url, 'http://localhost');
  if (pathname.startsWith('/api/')) return issueApi(request, response);
  const name = ['/', '/dashboard', '/dashboard/'].includes(pathname) ? '/index.html' : pathname;
  const file = resolve(dist, '.' + name);
  if (!file.startsWith(dist + sep) || !Object.hasOwn(types, extname(file)))
    return response.writeHead(404).end();
  const value = await readFile(file);
  response.setHeader('Content-Type', types[extname(file)]);
  response.setHeader('X-Content-Type-Options', 'nosniff');
  response.setHeader('Referrer-Policy', 'no-referrer');
  response.end(value);
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const port = Number(process.env.PORT || 3000);
  createServer((req, res) => {
    serve(req, res).catch((error) => res.writeHead(error.code === 'ENOENT' ? 404 : 500).end());
  }).listen(port, () => {
    console.log('OpenMonitoring listening on port ' + port);
    void currentSnapshot();
  });
}
