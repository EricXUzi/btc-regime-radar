import type { BinanceInterval, Candle, SymbolMeta, TimeframePreset, UniverseConfig } from './types';

const DIRECT_FAPI_BASE = 'https://fapi.binance.com/fapi';
const PROXY_FAPI_BASE = '/api/fapi';

const GOLD_AND_STABLE_SYMBOLS = new Set([
  'PAXGUSDT',
  'XAUTUSDT',
  'USDCUSDT',
  'USDEUSDT',
  'FDUSDUSDT',
  'TUSDUSDT',
  'BUSDUSDT',
  'DAIUSDT',
  'EURUSDT',
  'USD1USDT',
  'USDPUSDT',
  'RLUSDUSDT',
  'AEURUSDT',
  'PYUSDUSDT',
  'XAUUSDT',
  'XAGUSDT',
]);

const INTERVAL_MS: Record<BinanceInterval, number> = {
  '1m': 60_000,
  '3m': 3 * 60_000,
  '5m': 5 * 60_000,
  '15m': 15 * 60_000,
  '30m': 30 * 60_000,
  '1h': 60 * 60_000,
  '2h': 2 * 60 * 60_000,
  '4h': 4 * 60 * 60_000,
  '1d': 24 * 60 * 60_000,
};

export function intervalToMs(interval: BinanceInterval): number {
  return INTERVAL_MS[interval];
}

export function intervalLabelZh(interval: BinanceInterval): string {
  switch (interval) {
    case '1m': return '1 分钟收盘';
    case '3m': return '3 分钟收盘';
    case '5m': return '5 分钟收盘';
    case '15m': return '15 分钟收盘';
    case '30m': return '30 分钟收盘';
    case '1h': return '1 小时收盘';
    case '2h': return '2 小时收盘';
    case '4h': return '4 小时收盘';
    case '1d': return '日线收盘';
  }
}

export type PrecisionMode = 'auto' | 'fine' | 'fast';

export function pickIntervalForSpan(spanMs: number, precision: PrecisionMode = 'auto'): BinanceInterval {
  const hours = spanMs / (3600 * 1000);
  if (precision === 'fine') {
    if (hours <= 24) return '1m';
    if (hours <= 60) return '3m';
    if (hours <= 120) return '5m';
    if (hours <= 300) return '15m';
    if (hours <= 900) return '1h';
    if (hours <= 2400) return '2h';
    return '4h';
  }
  if (precision === 'fast') {
    if (hours <= 24) return '15m';
    if (hours <= 72) return '15m';
    if (hours <= 240) return '1h';
    if (hours <= 900) return '4h';
    return '1d';
  }
  // auto: crisp precision with ~200-600 candles
  if (hours <= 14) return '3m';
  if (hours <= 60) return '5m';
  if (hours <= 120) return '15m';
  if (hours <= 260) return '30m';
  if (hours <= 800) return '2h';
  if (hours <= 2400) return '4h';
  return '1d';
}

export function presetToWindow(preset: TimeframePreset, now = Date.now()): { startTime: number; endTime: number } {
  const endTime = now;
  const hour = 3600 * 1000;
  const day = 24 * hour;
  switch (preset) {
    case '24h':
      return { startTime: endTime - 24 * hour, endTime };
    case '48h': {
      // Align cleanly to yesterday 00:00 local time if that's between 32h and 48h ago, else 48h
      const d = new Date(endTime);
      d.setHours(0, 0, 0, 0);
      const yesterdayStart = d.getTime() - day;
      const diffHours = (endTime - yesterdayStart) / hour;
      if (diffHours >= 30 && diffHours <= 48) {
        return { startTime: yesterdayStart, endTime };
      }
      return { startTime: endTime - 48 * hour, endTime };
    }
    case '7d':
      return { startTime: endTime - 7 * day, endTime };
    case '30d':
      return { startTime: endTime - 30 * day, endTime };
    case '90d':
      return { startTime: endTime - 90 * day, endTime };
    case '180d':
      return { startTime: endTime - 180 * day, endTime };
    default:
      return { startTime: endTime - 48 * hour, endTime };
  }
}

// Detect whether local proxy server is running; fallback cleanly to direct Binance CORS API
let detectedApiBase: string | null = null;
let apiDetectPromise: Promise<string> | null = null;

export async function getApiBase(): Promise<string> {
  if (detectedApiBase) return detectedApiBase;
  if (apiDetectPromise) return apiDetectPromise;

  apiDetectPromise = (async () => {
    const isLocal =
      window.location.hostname === '127.0.0.1' ||
      window.location.hostname === 'localhost';

    if (!isLocal) {
      detectedApiBase = DIRECT_FAPI_BASE;
      return detectedApiBase;
    }

    try {
      const resp = await fetch('/api/health', { signal: AbortSignal.timeout(1000) });
      if (resp.ok) {
        const data = await resp.json().catch(() => null);
        if (data && data.ok) {
          detectedApiBase = PROXY_FAPI_BASE;
          return detectedApiBase;
        }
      }
    } catch {
      // ignore, check vite proxy or fallback to direct
    }

    try {
      const r2 = await fetch(`${PROXY_FAPI_BASE}/v1/time`, { signal: AbortSignal.timeout(1500) });
      if (r2.ok) {
        detectedApiBase = PROXY_FAPI_BASE;
        return detectedApiBase;
      }
    } catch {
      // fallback to direct
    }

    detectedApiBase = DIRECT_FAPI_BASE;
    return detectedApiBase;
  })();

  return apiDetectPromise;
}

// In-memory cache + lightweight IndexedDB cache for instant reloads
interface CacheEntry<T> {
  data: T;
  expiresAt: number;
}

const memCache = new Map<string, CacheEntry<unknown>>();
const IDB_NAME = 'btc-regime-radar-cache-v1';
const IDB_STORE = 'kv';
let idbPromise: Promise<IDBDatabase | null> | null = null;

function openIdb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null);
  if (idbPromise) return idbPromise;
  idbPromise = new Promise((resolve) => {
    try {
      const req = indexedDB.open(IDB_NAME, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(IDB_STORE)) {
          db.createObjectStore(IDB_STORE);
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
  return idbPromise;
}

async function idbGet<T>(key: string): Promise<T | null> {
  const db = await openIdb();
  if (!db) return null;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(IDB_STORE, 'readonly');
      const req = tx.objectStore(IDB_STORE).get(key);
      req.onsuccess = () => {
        const entry = req.result as CacheEntry<T> | undefined;
        if (entry && Date.now() < entry.expiresAt) {
          resolve(entry.data);
        } else {
          resolve(null);
        }
      };
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

async function idbSet<T>(key: string, data: T, ttlMs: number): Promise<void> {
  const db = await openIdb();
  if (!db) return;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(IDB_STORE, 'readwrite');
      tx.objectStore(IDB_STORE).put({ data, expiresAt: Date.now() + ttlMs }, key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}

export async function clearBrowserCache(): Promise<void> {
  memCache.clear();
  const db = await openIdb();
  if (db) {
    try {
      const tx = db.transaction(IDB_STORE, 'readwrite');
      tx.objectStore(IDB_STORE).clear();
    } catch {
      // ignore
    }
  }
  const base = await getApiBase();
  if (base === PROXY_FAPI_BASE) {
    fetch('/api/cache/clear', { method: 'POST' }).catch(() => {});
  }
}

async function fetchJsonWithRetry<T>(path: string, signal?: AbortSignal, forceFresh = false): Promise<T> {
  const base = await getApiBase();
  const sep = path.includes('?') ? '&' : '?';
  const freshParam = forceFresh && base === PROXY_FAPI_BASE ? `${sep}_fresh=1` : '';
  const url = `${base}${path}${freshParam}`;

  let lastError: unknown;
  for (let attempt = 0; attempt < 3; attempt++) {
    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
    try {
      const resp = await fetch(url, { signal });
      if (resp.status === 429 || resp.status === 418 || resp.status >= 500) {
        const waitMs = 500 * (attempt + 1);
        await new Promise((r) => setTimeout(r, waitMs));
        continue;
      }
      if (!resp.ok) {
        throw new Error(`HTTP ${resp.status} for ${path}`);
      }
      return (await resp.json()) as T;
    } catch (err) {
      if ((err as Error)?.name === 'AbortError') throw err;
      lastError = err;
      await new Promise((r) => setTimeout(r, 350 * (attempt + 1)));
    }
  }
  throw lastError instanceof Error ? lastError : new Error('Binance API request failed');
}

interface RawExchangeSymbol {
  symbol: string;
  baseAsset: string;
  quoteAsset: string;
  contractType: string;
  status: string;
  underlyingType?: string;
  underlyingSubType?: string[];
}

interface RawTicker24h {
  symbol: string;
  lastPrice: string;
  quoteVolume: string;
  priceChangePercent: string;
}

export async function fetchAllSymbolsMeta(forceFresh = false, signal?: AbortSignal): Promise<SymbolMeta[]> {
  const key = 'universe-meta-v1';
  if (!forceFresh) {
    const cached = memCache.get(key) as CacheEntry<SymbolMeta[]> | undefined;
    if (cached && Date.now() < cached.expiresAt) return cached.data;
  }

  const [exchangeInfo, tickers] = await Promise.all([
    fetchJsonWithRetry<{ symbols: RawExchangeSymbol[] }>('/v1/exchangeInfo', signal, forceFresh),
    fetchJsonWithRetry<RawTicker24h[]>('/v1/ticker/24hr', signal, forceFresh),
  ]);

  const tickerMap = new Map<string, RawTicker24h>();
  for (const t of tickers) {
    tickerMap.set(t.symbol, t);
  }

  const results: SymbolMeta[] = [];
  for (const s of exchangeInfo.symbols) {
    if (s.quoteAsset !== 'USDT' || s.status !== 'TRADING') continue;
    const isPerp = s.contractType === 'PERPETUAL';
    const isTradFi = s.contractType === 'TRADIFI_PERPETUAL';
    if (!isPerp && !isTradFi) continue;
    if (s.underlyingType === 'INDEX' || s.underlyingType === 'PREMARKET') continue;

    const tk = tickerMap.get(s.symbol);
    if (!tk) continue;

    const quoteVolume24h = Number(tk.quoteVolume) || 0;
    const lastPrice = Number(tk.lastPrice) || 0;
    const priceChangePercent24h = Number(tk.priceChangePercent) || 0;

    const rawSub = Array.isArray(s.underlyingSubType) ? s.underlyingSubType : [];
    const sectors = rawSub.filter((tag) => tag !== 'Crypto');
    const isGoldOrStable =
      GOLD_AND_STABLE_SYMBOLS.has(s.symbol) ||
      s.baseAsset === 'PAXG' ||
      s.baseAsset === 'XAUT' ||
      s.baseAsset === 'USDC' ||
      s.baseAsset === 'USDE';

    const displayName = s.symbol.endsWith('USDT') ? s.symbol.slice(0, -4) : s.baseAsset;

    results.push({
      symbol: s.symbol,
      baseAsset: s.baseAsset,
      displayName,
      quoteVolume24h,
      lastPrice,
      priceChangePercent24h,
      sectors: sectors.length > 0 ? sectors : ['Other'],
      contractType: s.contractType,
      underlyingType: s.underlyingType || 'COIN',
      isTradFi,
      isGoldOrStable,
    });
  }

  results.sort((a, b) => b.quoteVolume24h - a.quoteVolume24h);
  memCache.set(key, { data: results, expiresAt: Date.now() + 60_000 });
  return results;
}

export function filterUniverse(allSymbols: SymbolMeta[], config: UniverseConfig): SymbolMeta[] {
  const minVol = config.minVolumeMillions * 1_000_000;
  const filtered = allSymbols.filter((s) => {
    if (s.symbol === 'BTCUSDT') return true;
    if (!config.includeTradFi && s.isTradFi) return false;
    if (config.excludeGoldAndStable && s.isGoldOrStable) return false;
    if (s.quoteVolume24h < minVol) return false;
    return true;
  });

  // Always keep BTCUSDT first, then up to maxCoins - 1 alts
  const btc = filtered.find((s) => s.symbol === 'BTCUSDT');
  const alts = filtered.filter((s) => s.symbol !== 'BTCUSDT').slice(0, Math.max(10, config.maxCoins - 1));
  return btc ? [btc, ...alts] : alts;
}

type RawKline = [
  number, string, string, string, string, string,
  number, string, number, string, string, string
];

function parseCandles(raw: RawKline[]): Candle[] {
  const out: Candle[] = new Array(raw.length);
  for (let i = 0; i < raw.length; i++) {
    const r = raw[i];
    out[i] = {
      time: r[0],
      open: Number(r[1]),
      high: Number(r[2]),
      low: Number(r[3]),
      close: Number(r[4]),
      volume: Number(r[5]),
      closeTime: r[6],
      quoteVolume: Number(r[7]),
    };
  }
  return out;
}

export async function fetchSymbolKlines(
  symbol: string,
  interval: BinanceInterval,
  startTime: number,
  endTime: number,
  signal?: AbortSignal,
  forceFresh = false
): Promise<Candle[]> {
  const stepMs = intervalToMs(interval);
  // Quantize cache key to candle grid so slight timestamp shifts reuse cached klines!
  const alignedStart = Math.floor(startTime / stepMs) * stepMs;
  const alignedEnd = Math.ceil(endTime / stepMs) * stepMs;
  const isHistorical = Date.now() - alignedEnd > 15 * 60_000;
  const ttlMs = isHistorical ? 12 * 3600_000 : 90_000;
  const key = `kl:${symbol}:${interval}:${alignedStart}:${alignedEnd}`;

  if (!forceFresh) {
    const mem = memCache.get(key) as CacheEntry<Candle[]> | undefined;
    if (mem && Date.now() < mem.expiresAt) return mem.data;
    const disk = await idbGet<Candle[]>(key);
    if (disk) {
      memCache.set(key, { data: disk, expiresAt: Date.now() + ttlMs });
      return disk;
    }
  }

  const all: Candle[] = [];
  let cursor = alignedStart;
  let guard = 0;

  while (cursor < alignedEnd && guard < 8) {
    guard++;
    const params = new URLSearchParams({
      symbol,
      interval,
      startTime: String(cursor),
      endTime: String(alignedEnd),
      limit: '1500',
    });
    const raw = await fetchJsonWithRetry<RawKline[]>(`/v1/klines?${params.toString()}`, signal, forceFresh);
    if (!Array.isArray(raw) || raw.length === 0) break;
    const parsed = parseCandles(raw);
    for (const c of parsed) {
      if (all.length === 0 || c.time > all[all.length - 1].time) {
        all.push(c);
      }
    }
    if (raw.length < 1500) break;
    cursor = parsed[parsed.length - 1].time + stepMs;
  }

  memCache.set(key, { data: all, expiresAt: Date.now() + ttlMs });
  idbSet(key, all, ttlMs).catch(() => {});
  return all;
}

export async function fetchBatchKlines(
  symbols: string[],
  interval: BinanceInterval,
  startTime: number,
  endTime: number,
  onProgress: (completed: number, total: number, latestSymbol: string) => void,
  signal?: AbortSignal,
  forceFresh = false,
  concurrency = 10
): Promise<Map<string, Candle[]>> {
  const results = new Map<string, Candle[]>();
  const total = symbols.length;
  let nextIdx = 0;
  let completed = 0;

  async function worker() {
    while (nextIdx < total) {
      if (signal?.aborted) return;
      const myIdx = nextIdx++;
      const sym = symbols[myIdx];
      try {
        const candles = await fetchSymbolKlines(sym, interval, startTime, endTime, signal, forceFresh);
        if (candles.length > 0) {
          results.set(sym, candles);
        }
      } catch (err) {
        if ((err as Error)?.name === 'AbortError') return;
        // Skip failed single symbol gracefully without breaking the whole scan
      } finally {
        completed++;
        if (!signal?.aborted) {
          onProgress(completed, total, sym);
        }
      }
    }
  }

  const workers = Array.from({ length: Math.min(concurrency, total) }, () => worker());
  await Promise.all(workers);
  return results;
}
