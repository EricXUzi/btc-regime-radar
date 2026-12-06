import http from 'node:http';
import fs from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DIST_DIR = path.join(__dirname, 'dist');
const CACHE_DIR = path.join(__dirname, 'data', 'cache');
const PORT = Number(process.env.PORT || 8790);
const HOST = process.env.HOST || '127.0.0.1';

const ALLOWED_FAPI_PATHS = new Set([
  '/fapi/v1/exchangeInfo',
  '/fapi/v1/ticker/24hr',
  '/fapi/v1/klines',
  '/fapi/v1/time',
]);

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
};

const memCache = new Map();
const inflight = new Map();

await fs.mkdir(CACHE_DIR, { recursive: true });

function computeTtlMs(pathname, searchParams) {
  if (pathname === '/fapi/v1/exchangeInfo') return 10 * 60 * 1000;
  if (pathname === '/fapi/v1/ticker/24hr') return 45 * 1000;
  if (pathname === '/fapi/v1/klines') {
    const endTime = Number(searchParams.get('endTime') || 0);
    if (endTime > 0 && Date.now() - endTime > 15 * 60 * 1000) {
      return 24 * 60 * 60 * 1000; // historical closed candles
    }
    return 60 * 1000;
  }
  return 10 * 1000;
}

function cacheKey(urlStr) {
  return crypto.createHash('sha1').update(urlStr).digest('hex');
}

async function readDiskCache(key, ttlMs) {
  const filePath = path.join(CACHE_DIR, `${key}.json`);
  try {
    const stat = await fs.stat(filePath);
    if (Date.now() - stat.mtimeMs > ttlMs) return null;
    const raw = await fs.readFile(filePath, 'utf8');
    return raw;
  } catch {
    return null;
  }
}

async function writeDiskCache(key, body) {
  const filePath = path.join(CACHE_DIR, `${key}.json`);
  try {
    await fs.writeFile(filePath, body, 'utf8');
  } catch {
    // ignore disk cache write failure
  }
}

async function fetchBinanceWithRetry(targetUrl, retries = 3) {
  let lastErr;
  for (let attempt = 0; attempt < retries; attempt++) {
    try {
      const resp = await fetch(targetUrl, {
        headers: {
          'User-Agent': 'btc-regime-radar/1.0',
          Accept: 'application/json',
        },
        signal: AbortSignal.timeout(15000),
      });
      if (resp.status === 429 || resp.status === 418 || resp.status >= 500) {
        const retryAfter = Number(resp.headers.get('retry-after') || 0);
        const waitMs = retryAfter > 0 ? retryAfter * 1000 : 600 * (attempt + 1);
        await new Promise((r) => setTimeout(r, waitMs));
        continue;
      }
      const text = await resp.text();
      return { status: resp.status, body: text };
    } catch (err) {
      lastErr = err;
      await new Promise((r) => setTimeout(r, 400 * (attempt + 1)));
    }
  }
  throw lastErr || new Error('Upstream Binance request failed');
}

async function handleApiProxy(req, res, parsedUrl) {
  const fapiPath = parsedUrl.pathname.replace(/^\/api\/fapi/, '/fapi');
  if (!ALLOWED_FAPI_PATHS.has(fapiPath)) {
    res.writeHead(403, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'Endpoint not allowed' }));
    return;
  }

  const bypassCache = parsedUrl.searchParams.get('_fresh') === '1';
  const cleanParams = new URLSearchParams(parsedUrl.searchParams);
  cleanParams.delete('_fresh');
  const qs = cleanParams.toString();
  const targetUrl = `https://fapi.binance.com${fapiPath}${qs ? `?${qs}` : ''}`;
  const ttlMs = computeTtlMs(fapiPath, cleanParams);
  const key = cacheKey(targetUrl);

  if (!bypassCache) {
    const cached = memCache.get(key);
    if (cached && Date.now() < cached.expiresAt) {
      res.writeHead(200, {
        'Content-Type': 'application/json; charset=utf-8',
        'X-Cache': 'MEM',
      });
      res.end(cached.body);
      return;
    }

    const diskBody = await readDiskCache(key, ttlMs);
    if (diskBody) {
      memCache.set(key, { body: diskBody, expiresAt: Date.now() + ttlMs });
      res.writeHead(200, {
        'Content-Type': 'application/json; charset=utf-8',
        'X-Cache': 'DISK',
      });
      res.end(diskBody);
      return;
    }
  }

  try {
    let promise = inflight.get(key);
    if (!promise) {
      promise = fetchBinanceWithRetry(targetUrl).finally(() => inflight.delete(key));
      inflight.set(key, promise);
    }
    const { status, body } = await promise;
    if (status === 200) {
      memCache.set(key, { body, expiresAt: Date.now() + ttlMs });
      if (memCache.size > 2500) {
        const firstKey = memCache.keys().next().value;
        if (firstKey) memCache.delete(firstKey);
      }
      writeDiskCache(key, body);
    }
    res.writeHead(status, {
      'Content-Type': 'application/json; charset=utf-8',
      'X-Cache': 'MISS',
    });
    res.end(body);
  } catch (err) {
    res.writeHead(502, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ error: String(err?.message || err) }));
  }
}

async function handleStatic(req, res, parsedUrl) {
  let pathname = decodeURIComponent(parsedUrl.pathname);
  if (pathname === '/') pathname = '/index.html';

  const safePath = path.normalize(pathname).replace(/^(\.\.[/\\])+/, '');
  let filePath = path.join(DIST_DIR, safePath);

  if (!existsSync(filePath)) {
    filePath = path.join(DIST_DIR, 'index.html');
  }

  try {
    const stat = await fs.stat(filePath);
    if (stat.isDirectory()) {
      filePath = path.join(filePath, 'index.html');
    }
    const ext = path.extname(filePath).toLowerCase();
    const content = await fs.readFile(filePath);
    res.writeHead(200, {
      'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
      'Cache-Control': ext === '.html' ? 'no-cache' : 'public, max-age=31536000, immutable',
    });
    res.end(content);
  } catch {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Not found. Run `npm run build` first.');
  }
}

const server = http.createServer(async (req, res) => {
  const parsedUrl = new URL(req.url || '/', `http://${HOST}:${PORT}`);

  if (parsedUrl.pathname === '/api/health') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true, proxy: true, cacheEntries: memCache.size }));
    return;
  }

  if (parsedUrl.pathname === '/api/cache/clear' && req.method === 'POST') {
    memCache.clear();
    try {
      const files = await fs.readdir(CACHE_DIR);
      await Promise.all(files.map((f) => fs.unlink(path.join(CACHE_DIR, f)).catch(() => {})));
    } catch {
      // ignore
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true }));
    return;
  }

  if (parsedUrl.pathname.startsWith('/api/fapi/')) {
    await handleApiProxy(req, res, parsedUrl);
    return;
  }

  await handleStatic(req, res, parsedUrl);
});

server.listen(PORT, HOST, () => {
  console.log(`[BTC 区间镜] 服务已启动: http://${HOST}:${PORT}`);
});
