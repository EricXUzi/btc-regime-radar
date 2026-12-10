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

const EXPOSE_HEADERS = 'X-MBX-USED-WEIGHT-1M, Retry-After, X-Cache, X-Cooldown-Until';

const memCache = new Map();
const inflight = new Map();

// Backend Binance upstream concurrency & rate-limit guard
const MAX_UPSTREAM_CONCURRENCY = 4;
let activeUpstream = 0;
const upstreamQueue = [];
let upstreamCooldownUntil = 0;
let lastUsedWeight1m = null;
let lastWeightAt = 0;

await fs.mkdir(CACHE_DIR, { recursive: true });

function computeTtlMs(pathname, searchParams) {
  if (pathname === '/fapi/v1/exchangeInfo') return 15 * 60 * 1000;
  if (pathname === '/fapi/v1/ticker/24hr') return 60 * 1000;
  if (pathname === '/fapi/v1/klines') {
    const endTime = Number(searchParams.get('endTime') || 0);
    if (endTime > 0 && Date.now() - endTime > 15 * 60 * 1000) {
      return 24 * 60 * 60 * 1000; // historical closed candles
    }
    return 90 * 1000;
  }
  return 15 * 1000;
}

function cacheKey(urlStr) {
  return crypto.createHash('sha1').update(urlStr).digest('hex');
}

async function readDiskCache(key, ttlMs, allowStale = false) {
  const filePath = path.join(CACHE_DIR, `${key}.json`);
  try {
    const stat = await fs.stat(filePath);
    if (!allowStale && Date.now() - stat.mtimeMs > ttlMs) return null;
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

function parseBannedUntilMs(bodyText) {
  if (!bodyText) return 0;
  const match = /banned until (\d{10,16})/i.exec(bodyText);
  if (!match) return 0;
  const ts = Number(match[1]);
  return Number.isFinite(ts) && ts > Date.now() ? ts : 0;
}

function parseRetryAfterMs(headerVal) {
  if (!headerVal) return 0;
  const asNum = Number(headerVal);
  if (Number.isFinite(asNum) && asNum > 0) return asNum * 1000;
  const asDate = Date.parse(headerVal);
  if (Number.isFinite(asDate) && asDate > Date.now()) return asDate - Date.now();
  return 0;
}

function enqueueUpstream(fn) {
  return new Promise((resolve, reject) => {
    const run = async () => {
      activeUpstream++;
      try {
        resolve(await fn());
      } catch (err) {
        reject(err);
      } finally {
        activeUpstream--;
        const next = upstreamQueue.shift();
        if (next) next();
      }
    };
    if (activeUpstream < MAX_UPSTREAM_CONCURRENCY) {
      run();
    } else {
      upstreamQueue.push(run);
    }
  });
}

async function fetchBinanceControlled(targetUrl) {
  return enqueueUpstream(async () => {
    const now = Date.now();
    if (now < upstreamCooldownUntil) {
      const waitSec = Math.max(1, Math.ceil((upstreamCooldownUntil - now) / 1000));
      return {
        status: 429,
        body: JSON.stringify({
          code: -1003,
          msg: `Proxy rate-limit cooldown active (${waitSec}s remaining)`,
        }),
        retryAfter: String(waitSec),
        usedWeight: lastUsedWeight1m,
      };
    }

    // Gentle pacing when server-reported weight is high
    if (lastUsedWeight1m !== null && now - lastWeightAt < 60_000 && lastUsedWeight1m >= 1200) {
      await new Promise((r) => setTimeout(r, 350));
    }

    let lastErr;
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const resp = await fetch(targetUrl, {
          headers: {
            'User-Agent': 'btc-regime-radar/2.0',
            Accept: 'application/json',
          },
          signal: AbortSignal.timeout(12000),
        });

        const usedWeightHeader = resp.headers.get('x-mbx-used-weight-1m');
        if (usedWeightHeader) {
          const parsedW = Number(usedWeightHeader);
          if (Number.isFinite(parsedW)) {
            lastUsedWeight1m = parsedW;
            lastWeightAt = Date.now();
          }
        }

        const text = await resp.text();

        if (resp.status === 429 || resp.status === 418) {
          const retryMs = parseRetryAfterMs(resp.headers.get('retry-after'));
          const bannedUntil = parseBannedUntilMs(text);
          const fallbackMs = resp.status === 418 ? 60_000 : 12_000;
          const targetUntil = Math.max(
            Date.now() + (retryMs || fallbackMs),
            bannedUntil
          );
          upstreamCooldownUntil = Math.max(upstreamCooldownUntil, targetUntil);
          const waitSec = Math.max(1, Math.ceil((upstreamCooldownUntil - Date.now()) / 1000));
          // Do NOT blindly retry on 418/429 — return cooldown metadata immediately
          return {
            status: resp.status,
            body: text,
            retryAfter: String(waitSec),
            usedWeight: lastUsedWeight1m,
          };
        }

        if (resp.status >= 500 && attempt === 0) {
          await new Promise((r) => setTimeout(r, 800 + Math.random() * 400));
          continue;
        }

        return {
          status: resp.status,
          body: text,
          retryAfter: resp.headers.get('retry-after'),
          usedWeight: lastUsedWeight1m,
        };
      } catch (err) {
        lastErr = err;
        if (attempt === 0) {
          await new Promise((r) => setTimeout(r, 600 + Math.random() * 400));
        }
      }
    }
    throw lastErr || new Error('Upstream Binance request failed');
  });
}

function buildApiHeaders(extra = {}) {
  const headers = {
    'Content-Type': 'application/json; charset=utf-8',
    'Access-Control-Expose-Headers': EXPOSE_HEADERS,
    ...extra,
  };
  if (lastUsedWeight1m !== null && Date.now() - lastWeightAt < 65_000 && !headers['X-MBX-USED-WEIGHT-1M']) {
    headers['X-MBX-USED-WEIGHT-1M'] = String(lastUsedWeight1m);
  }
  return headers;
}

async function handleApiProxy(req, res, parsedUrl) {
  const fapiPath = parsedUrl.pathname.replace(/^\/api\/fapi/, '/fapi');
  if (!ALLOWED_FAPI_PATHS.has(fapiPath)) {
    res.writeHead(403, buildApiHeaders());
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
      res.writeHead(200, buildApiHeaders({ 'X-Cache': 'MEM' }));
      res.end(cached.body);
      return;
    }

    const diskBody = await readDiskCache(key, ttlMs, false);
    if (diskBody) {
      memCache.set(key, { body: diskBody, expiresAt: Date.now() + ttlMs });
      res.writeHead(200, buildApiHeaders({ 'X-Cache': 'DISK' }));
      res.end(diskBody);
      return;
    }
  }

  try {
    let promise = inflight.get(key);
    if (!promise) {
      promise = fetchBinanceControlled(targetUrl).finally(() => inflight.delete(key));
      inflight.set(key, promise);
    }
    const result = await promise;
    const { status, body, retryAfter, usedWeight } = result;

    if (status === 200) {
      memCache.set(key, { body, expiresAt: Date.now() + ttlMs });
      if (memCache.size > 3000) {
        const firstKey = memCache.keys().next().value;
        if (firstKey) memCache.delete(firstKey);
      }
      writeDiskCache(key, body);
      res.writeHead(
        200,
        buildApiHeaders({
          'X-Cache': 'MISS',
          ...(usedWeight !== null ? { 'X-MBX-USED-WEIGHT-1M': String(usedWeight) } : {}),
        })
      );
      res.end(body);
      return;
    }

    // If upstream is rate-limited/banned, serve stale disk cache if available!
    if ((status === 429 || status === 418) && !bypassCache) {
      const stale = await readDiskCache(key, ttlMs, true);
      if (stale) {
        res.writeHead(
          200,
          buildApiHeaders({
            'X-Cache': 'STALE',
            ...(usedWeight !== null ? { 'X-MBX-USED-WEIGHT-1M': String(usedWeight) } : {}),
            ...(upstreamCooldownUntil > Date.now()
              ? { 'X-Cooldown-Until': String(upstreamCooldownUntil) }
              : {}),
          })
        );
        res.end(stale);
        return;
      }
    }

    const errHeaders = buildApiHeaders({
      'X-Cache': 'MISS',
      ...(retryAfter ? { 'Retry-After': String(retryAfter) } : {}),
      ...(usedWeight !== null ? { 'X-MBX-USED-WEIGHT-1M': String(usedWeight) } : {}),
      ...(upstreamCooldownUntil > Date.now()
        ? { 'X-Cooldown-Until': String(upstreamCooldownUntil) }
        : {}),
    });
    res.writeHead(status, errHeaders);
    res.end(body);
  } catch (err) {
    // Serve stale disk cache on transient upstream network error
    const stale = await readDiskCache(key, ttlMs, true);
    if (stale) {
      res.writeHead(200, buildApiHeaders({ 'X-Cache': 'STALE' }));
      res.end(stale);
      return;
    }
    res.writeHead(502, buildApiHeaders());
    res.end(JSON.stringify({ error: String(err?.message || err) }));
  }
}

// --- Market Cap Proxy with 24h Disk Cache ---
const MCAP_TTL_MS = 24 * 60 * 60 * 1000;
const STABLE_SKIP = new Set([
  'USDT', 'USDC', 'FDUSD', 'USDE', 'DAI', 'TUSD', 'BUSD', 'USDS', 'USDD',
  'PYUSD', 'USD1', 'USDP', 'RLUSD', 'FRAX', 'GUSD', 'LUSD', 'EURC', 'EUR',
  'AEUR', 'CUSD', 'CRVUSD', 'GHO', 'SUSD', 'USD0', 'USDF', 'USDY', 'USDG',
  'PAXG', 'XAUT', 'STETH', 'WSTETH', 'WBTC', 'WETH', 'WEETH', 'CBETH', 'RETH',
  'WBNB', 'SUSDE', 'SDAI', 'SUSDS', 'USDT0',
]);

async function handleMarketCap(req, res, parsedUrl) {
  const key = 'marketcap-top250-v1';
  const bypass = parsedUrl.searchParams.get('_fresh') === '1';

  if (!bypass) {
    const cached = memCache.get(key);
    if (cached && Date.now() < cached.expiresAt) {
      res.writeHead(200, buildApiHeaders({ 'X-Cache': 'MEM' }));
      res.end(cached.body);
      return;
    }
    const disk = await readDiskCache(key, MCAP_TTL_MS, false);
    if (disk) {
      memCache.set(key, { body: disk, expiresAt: Date.now() + MCAP_TTL_MS });
      res.writeHead(200, buildApiHeaders({ 'X-Cache': 'DISK' }));
      res.end(disk);
      return;
    }
  }

  let payload = null;

  // 1. CoinGecko Top 250
  try {
    const resp = await fetch(
      'https://api.coingecko.com/api/v3/coins/markets?vs_currency=usd&order=market_cap_desc&per_page=250&page=1&sparkline=false',
      { headers: { Accept: 'application/json', 'User-Agent': 'btc-regime-radar/2.0' }, signal: AbortSignal.timeout(9000) }
    );
    if (resp.ok) {
      const rows = await resp.json();
      if (Array.isArray(rows) && rows.length >= 50) {
        const ranks = {};
        for (const r of rows) {
          const sym = String(r?.symbol || '').toUpperCase().trim();
          const rank = Number(r?.market_cap_rank);
          if (!sym || !Number.isFinite(rank) || rank <= 0 || STABLE_SKIP.has(sym)) continue;
          if (ranks[sym] === undefined || rank < ranks[sym]) ranks[sym] = rank;
        }
        if (Object.keys(ranks).length >= 50) {
          payload = JSON.stringify({ ranks, source: 'coingecko', updatedAt: Date.now() });
        }
      }
    }
  } catch {
    // fall through
  }

  // 2. CoinPaprika backup
  if (!payload) {
    try {
      const resp = await fetch('https://api.coinpaprika.com/v1/tickers?quotes=USD', {
        headers: { Accept: 'application/json', 'User-Agent': 'btc-regime-radar/2.0' },
        signal: AbortSignal.timeout(9000),
      });
      if (resp.ok) {
        const rows = await resp.json();
        if (Array.isArray(rows) && rows.length >= 50) {
          const ranks = {};
          for (const r of rows) {
            const sym = String(r?.symbol || '').toUpperCase().trim();
            const rank = Number(r?.rank);
            if (!sym || !Number.isFinite(rank) || rank <= 0 || rank > 280 || STABLE_SKIP.has(sym)) continue;
            if (ranks[sym] === undefined || rank < ranks[sym]) ranks[sym] = rank;
          }
          if (Object.keys(ranks).length >= 50) {
            payload = JSON.stringify({ ranks, source: 'coinpaprika', updatedAt: Date.now() });
          }
        }
      }
    } catch {
      // fall through
    }
  }

  if (payload) {
    memCache.set(key, { body: payload, expiresAt: Date.now() + MCAP_TTL_MS });
    writeDiskCache(key, payload);
    res.writeHead(200, buildApiHeaders({ 'X-Cache': 'MISS' }));
    res.end(payload);
    return;
  }

  const stale = await readDiskCache(key, MCAP_TTL_MS, true);
  if (stale) {
    res.writeHead(200, buildApiHeaders({ 'X-Cache': 'STALE' }));
    res.end(stale);
    return;
  }

  res.writeHead(502, buildApiHeaders());
  res.end(JSON.stringify({ error: 'Market cap providers unavailable' }));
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
    res.writeHead(200, buildApiHeaders());
    res.end(
      JSON.stringify({
        ok: true,
        proxy: true,
        cacheEntries: memCache.size,
        usedWeight1m: lastUsedWeight1m,
        cooldownUntil: upstreamCooldownUntil > Date.now() ? upstreamCooldownUntil : 0,
      })
    );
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
    res.writeHead(200, buildApiHeaders());
    res.end(JSON.stringify({ ok: true }));
    return;
  }

  if (parsedUrl.pathname === '/api/marketcap') {
    await handleMarketCap(req, res, parsedUrl);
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
