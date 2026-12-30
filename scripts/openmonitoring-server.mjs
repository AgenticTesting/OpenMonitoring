// Same endpoints for local Vite and single-process self-hosting.
// Production Vercel reads the independently scheduled Railway snapshot.
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { resolve, sep, extname } from 'node:path';
import { pathToFileURL } from 'node:url';
import { isIP } from 'node:net';
import { publishedDetail, searchPublished, submitAssessment } from '../api/_openmonitoring.js';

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

async function assessment(request, response) {
  const reject = status => response.writeHead(status).end('{"status":"invalid"}');
  if (request.method !== 'POST') return response.writeHead(405, { Allow: 'POST' }).end('{}');
  const { origin, host } = request.headers;
  if (!host || !origin || !['https://' + host, 'http://' + host].includes(origin)
      || ['cross-site', 'same-site'].includes(request.headers['sec-fetch-site'])) return reject(403);
  if (request.headers['content-type']?.split(';')[0] !== 'application/json') return reject(415);
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > 4096) return reject(413);
    chunks.push(chunk);
  }
  let payload;
  try { payload = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { return reject(400); }
  // The production container only binds to loopback behind cloudflared.
  const forwarded = request.headers['cf-connecting-ip'];
  const ip = process.env.TRUST_CLOUDFLARED === 'true' && typeof forwarded === 'string' && isIP(forwarded)
    ? forwarded : request.socket.remoteAddress;
  response.end(JSON.stringify(await submitAssessment(payload, ip)));
}

export async function issueApi(request, response) {
  const { pathname, searchParams } = new URL(request.url, 'http://localhost');
  response.setHeader('Content-Type', 'application/json; charset=utf-8');
  response.setHeader('Cache-Control', 'no-store');
  response.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
  if (pathname === '/api/issues/v1/request-assessment') return assessment(request, response);
  if (request.method !== 'GET') return response.writeHead(405, { Allow: 'GET' }).end('{}');
  const id = searchParams.get('id');
  if (pathname === '/api/issues/v1/search-findings' ||
      (pathname === '/api/issues/v1/get-product-issue' && id?.startsWith('ow-'))) {
    try {
      const result = pathname.endsWith('/search-findings')
        ? await searchPublished({
          ...Object.fromEntries(searchParams), page: Number(searchParams.get('page') ?? 1),
          days: Number(searchParams.get('days') ?? 0),
        }) : await publishedDetail(id);
      return response.end(JSON.stringify(result));
    } catch (error) {
      return response.writeHead(error?.statusCode === 400 ? 400 : 503).end('{}');
    }
  }
  if (!['/api/issues/v1/list-product-issues', '/api/issues/v1/get-product-issue'].includes(pathname)) {
    return response.writeHead(404).end('{}');
  }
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
