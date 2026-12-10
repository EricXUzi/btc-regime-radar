import {
  getMarketCapSnapshot,
  isStableOrGoldSymbol,
  marketCapTierLimit,
  normalizeBinanceBase,
  resolveMarketCapRank,
} from './marketCap';
import type {
  BinanceInterval,
  Candle,
  IntervalOverride,
  MarketCapSnapshot,
  SchedulerTelemetry,
  SymbolMeta,
  TimeframePreset,
  UniverseConfig,
} from './types';

const DIRECT_FAPI_BASE = 'https://fapi.binance.com/fapi';
const PROXY_FAPI_BASE = '/api/fapi';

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

const HOUR_MS = 3600 * 1000;
const DAY_MS = 24 * HOUR_MS;

export interface IntervalSafePolicy {
  maxSpanMs: number;
  minSpanMs: number;
  shrinkPreset: TimeframePreset;
  shrinkSpanMs: number;
  expandPreset: TimeframePreset;
  expandSpanMs: number;
  shortLabel: string;
  maxDaysHint: string;
}

// Each locked interval stays strictly <= 960 candles (1 single Binance klines request per symbol,
// zero pagination bursts) while guaranteeing enough candles to draw a meaningful chart.
export const INTERVAL_SAFE_SPAN: Record<
  Exclude<IntervalOverride, 'auto'>,
  IntervalSafePolicy
> = {
  '15m': {
    maxSpanMs: 10 * DAY_MS,      // <= 960 candles (single request)
    minSpanMs: 6 * HOUR_MS,      // >= 24 candles
    shrinkPreset: '7d',
    shrinkSpanMs: 7 * DAY_MS,    // ~672 candles
    expandPreset: '24h',
    expandSpanMs: 24 * HOUR_MS,
    shortLabel: '15m',
    maxDaysHint: '7 天',
  },
  '1h': {
    maxSpanMs: 40 * DAY_MS,      // <= 960 candles (single request)
    minSpanMs: 24 * HOUR_MS,     // >= 24 candles
    shrinkPreset: '30d',
    shrinkSpanMs: 30 * DAY_MS,   // ~720 candles
    expandPreset: '48h',
    expandSpanMs: 48 * HOUR_MS,
    shortLabel: '1h',
    maxDaysHint: '30 天',
  },
  '4h': {
    maxSpanMs: 160 * DAY_MS,     // <= 960 candles (single request)
    minSpanMs: 72 * HOUR_MS,     // >= 18 candles
    shrinkPreset: '90d',
    shrinkSpanMs: 90 * DAY_MS,   // ~540 candles
    expandPreset: '30d',
    expandSpanMs: 30 * DAY_MS,   // ~180 candles
    shortLabel: '4h',
    maxDaysHint: '90 天',
  },
  '1d': {
    maxSpanMs: 960 * DAY_MS,     // <= 960 candles (single request)
    minSpanMs: 14 * DAY_MS,      // >= 14 candles
    shrinkPreset: '180d',
    shrinkSpanMs: 180 * DAY_MS,
    expandPreset: '90d',
    expandSpanMs: 90 * DAY_MS,   // ~90 candles
    shortLabel: '1D',
    maxDaysHint: '90 天',
  },
};

export function resolveIntervalForSpan(
  spanMs: number,
  precision: PrecisionMode = 'auto',
  override: IntervalOverride = 'auto'
): BinanceInterval {
  if (override === 'auto') {
    return pickIntervalForSpan(spanMs, precision);
  }
  const policy = INTERVAL_SAFE_SPAN[override];
  // Hard safety net: never let a mismatched span trigger multi-page bursts or < 3 candles
  if (spanMs > policy.maxSpanMs || spanMs < policy.minSpanMs) {
    return pickIntervalForSpan(spanMs, precision);
  }
  return override;
}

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
  // auto: crisp precision with ~180-480 candles (keeps klines weight low at 2!)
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

// --- API Base Detection (Local Proxy vs Direct Binance CORS) ---
let detectedApiBase: string | null = null;
let apiDetectPromise: Promise<string> | null = null;

export async function getApiBase(): Promise<string> {
  if (detectedApiBase) return detectedApiBase;
  if (apiDetectPromise) return apiDetectPromise;

  apiDetectPromise = (async () => {
    const isLocal =
      typeof window !== 'undefined' &&
      (window.location.hostname === '127.0.0.1' || window.location.hostname === 'localhost');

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
      // check vite dev proxy next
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

// --- IndexedDB + In-Memory Incremental Storage ---
interface KvEntry<T> {
  data: T;
  expiresAt: number;
}

interface StoredCandleSeries {
  candles: Candle[];
  minTime: number;
  maxTime: number;
  updatedAt: number;
}

const IDB_NAME = 'btc-regime-radar-cache-v2';
const IDB_KV_STORE = 'kv';
const IDB_SERIES_STORE = 'kseries';
const MAX_STORED_CANDLES = 2600;

const kvMemCache = new Map<string, KvEntry<unknown>>();
const seriesMemCache = new Map<string, StoredCandleSeries>();
let idbPromise: Promise<IDBDatabase | null> | null = null;

function openIdb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null);
  if (idbPromise) return idbPromise;
  idbPromise = new Promise((resolve) => {
    try {
      const req = indexedDB.open(IDB_NAME, 2);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(IDB_KV_STORE)) {
          db.createObjectStore(IDB_KV_STORE);
        }
        if (!db.objectStoreNames.contains(IDB_SERIES_STORE)) {
          db.createObjectStore(IDB_SERIES_STORE);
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

async function idbGetStore<T>(storeName: string, key: string): Promise<T | null> {
  const db = await openIdb();
  if (!db) return null;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(storeName, 'readonly');
      const req = tx.objectStore(storeName).get(key);
      req.onsuccess = () => resolve((req.result as T | undefined) ?? null);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

async function idbPutStore<T>(storeName: string, key: string, value: T): Promise<void> {
  const db = await openIdb();
  if (!db) return;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(storeName, 'readwrite');
      tx.objectStore(storeName).put(value, key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}

export async function clearBrowserCache(): Promise<void> {
  kvMemCache.clear();
  seriesMemCache.clear();
  const db = await openIdb();
  if (db) {
    try {
      const tx = db.transaction([IDB_KV_STORE, IDB_SERIES_STORE], 'readwrite');
      tx.objectStore(IDB_KV_STORE).clear();
      tx.objectStore(IDB_SERIES_STORE).clear();
    } catch {
      // ignore
    }
  }
  const base = await getApiBase();
  if (base === PROXY_FAPI_BASE) {
    fetch('/api/cache/clear', { method: 'POST' }).catch(() => {});
  }
}

// --- Abortable Sleep Helper ---
function abortableSleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  if (signal?.aborted) return Promise.reject(new DOMException('Aborted', 'AbortError'));
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      window.clearTimeout(timer);
      reject(new DOMException('Aborted', 'AbortError'));
    };
    const timer = window.setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function estimateBinanceWeight(path: string): number {
  if (path.startsWith('/v1/exchangeInfo')) return 1;
  if (path.startsWith('/v1/ticker/24hr')) return 40;
  if (path.startsWith('/v1/klines')) {
    const qIdx = path.indexOf('?');
    if (qIdx >= 0) {
      const sp = new URLSearchParams(path.slice(qIdx + 1));
      const limit = Number(sp.get('limit') || 500);
      if (limit < 100) return 1;
      if (limit < 500) return 2;
      if (limit <= 1000) return 5;
      return 10;
    }
    return 5;
  }
  return 1;
}

function pickOptimalKlineLimit(missingCandles: number): number {
  if (missingCandles <= 95) return 99;     // weight 1
  if (missingCandles <= 495) return 499;   // weight 2
  if (missingCandles <= 995) return 1000;  // weight 5
  return 1500;                             // weight 10
}

function parseBannedUntilMs(bodyText: string): number {
  const m = /banned until (\d{10,16})/i.exec(bodyText);
  if (!m) return 0;
  const ts = Number(m[1]);
  return Number.isFinite(ts) && ts > Date.now() ? ts : 0;
}

function parseRetryAfterMs(headerVal: string | null): number {
  if (!headerVal) return 0;
  const num = Number(headerVal);
  if (Number.isFinite(num) && num > 0) return num * 1000;
  const dt = Date.parse(headerVal);
  if (Number.isFinite(dt) && dt > Date.now()) return dt - Date.now();
  return 0;
}

// --- Global Unified Rate-Limited Request Scheduler ---
class BinanceRequestScheduler {
  private readonly maxConcurrency = 4;
  private readonly weightBudget = 1350; // Conservative cap below Binance Futures 2400/min
  private readonly throttleThreshold = 950;
  private readonly windowMs = 60_000;

  private active = 0;
  private queue: Array<{
    resolve: () => void;
    reject: (err: unknown) => void;
    signal?: AbortSignal;
    onAbort?: () => void;
  }> = [];

  private weightEvents: Array<{ ts: number; weight: number }> = [];
  private serverWeight1m: number | null = null;
  private serverWeightAt = 0;

  private cooldownUntil = 0;
  private cooldownReason: string | null = null;
  private consecutiveRateLimits = 0;

  private paused = false;
  private pauseWaiters: Array<() => void> = [];

  private inflight = new Map<string, Promise<unknown>>();
  private listeners = new Set<(t: SchedulerTelemetry) => void>();

  private cacheHits = 0;
  private networkRequests = 0;
  private failedSymbols = 0;

  public subscribe(listener: (t: SchedulerTelemetry) => void): () => void {
    this.listeners.add(listener);
    listener(this.getSnapshot());
    return () => {
      this.listeners.delete(listener);
    };
  }

  public getSnapshot(): SchedulerTelemetry {
    this.pruneWindow();
    const now = Date.now();
    const localW = this.localWindowWeight();
    const freshServerW =
      this.serverWeight1m !== null && now - this.serverWeightAt < this.windowMs
        ? this.serverWeight1m
        : null;
    const effectiveW = Math.max(localW, freshServerW ?? 0);
    const inCooldown = this.cooldownUntil > now;

    let rateState: SchedulerTelemetry['rateState'] = 'normal';
    if (this.paused) rateState = 'paused';
    else if (inCooldown) rateState = 'cooldown';
    else if (effectiveW >= this.throttleThreshold) rateState = 'throttled';

    return {
      activeRequests: this.active,
      queuedRequests: this.queue.length,
      usedWeight1m: effectiveW,
      weightBudget: this.weightBudget,
      serverWeight1m: freshServerW,
      rateState,
      cooldownUntil: inCooldown ? this.cooldownUntil : 0,
      cooldownReason: inCooldown ? this.cooldownReason : null,
      paused: this.paused,
      cacheHits: this.cacheHits,
      networkRequests: this.networkRequests,
      failedSymbols: this.failedSymbols,
    };
  }

  public resetSessionCounters(): void {
    this.cacheHits = 0;
    this.networkRequests = 0;
    this.failedSymbols = 0;
    this.emit();
  }

  public recordCacheHit(): void {
    this.cacheHits++;
    this.emit();
  }

  public recordFailedSymbol(): void {
    this.failedSymbols++;
    this.emit();
  }

  public setPaused(nextPaused: boolean): void {
    if (this.paused === nextPaused) return;
    this.paused = nextPaused;
    if (!nextPaused) {
      const waiters = this.pauseWaiters.splice(0, this.pauseWaiters.length);
      for (const wake of waiters) wake();
    }
    this.emit();
  }

  public isPaused(): boolean {
    return this.paused;
  }

  private emit(): void {
    const snap = this.getSnapshot();
    for (const l of this.listeners) {
      try {
        l(snap);
      } catch {
        // ignore listener errors
      }
    }
  }

  private pruneWindow(): void {
    const cutoff = Date.now() - this.windowMs;
    while (this.weightEvents.length > 0 && this.weightEvents[0].ts < cutoff) {
      this.weightEvents.shift();
    }
  }

  private localWindowWeight(): number {
    this.pruneWindow();
    let sum = 0;
    for (let i = 0; i < this.weightEvents.length; i++) {
      sum += this.weightEvents[i].weight;
    }
    return sum;
  }

  private effectiveUsedWeight(): number {
    const localW = this.localWindowWeight();
    const freshServerW =
      this.serverWeight1m !== null && Date.now() - this.serverWeightAt < this.windowMs
        ? this.serverWeight1m
        : 0;
    return Math.max(localW, freshServerW);
  }

  private async waitIfPaused(signal?: AbortSignal): Promise<void> {
    while (this.paused) {
      if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
      await new Promise<void>((resolve, reject) => {
        const onWake = () => {
          signal?.removeEventListener('abort', onAbort);
          resolve();
        };
        const onAbort = () => {
          const idx = this.pauseWaiters.indexOf(onWake);
          if (idx >= 0) this.pauseWaiters.splice(idx, 1);
          reject(new DOMException('Aborted', 'AbortError'));
        };
        this.pauseWaiters.push(onWake);
        signal?.addEventListener('abort', onAbort, { once: true });
      });
    }
  }

  private async waitForSlot(signal?: AbortSignal): Promise<void> {
    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
    if (this.active < this.maxConcurrency) {
      this.active++;
      this.emit();
      return;
    }
    await new Promise<void>((resolve, reject) => {
      const entry: {
        resolve: () => void;
        reject: (err: unknown) => void;
        signal?: AbortSignal;
        onAbort?: () => void;
      } = { resolve, reject, signal };

      if (signal) {
        const onAbort = () => {
          const idx = this.queue.indexOf(entry);
          if (idx >= 0) this.queue.splice(idx, 1);
          this.emit();
          reject(new DOMException('Aborted', 'AbortError'));
        };
        entry.onAbort = onAbort;
        signal.addEventListener('abort', onAbort, { once: true });
      }
      this.queue.push(entry);
      this.emit();
    });
  }

  private releaseSlot(): void {
    this.active = Math.max(0, this.active - 1);
    while (this.queue.length > 0 && this.active < this.maxConcurrency) {
      const next = this.queue.shift()!;
      if (next.signal && next.onAbort) {
        next.signal.removeEventListener('abort', next.onAbort);
      }
      if (next.signal?.aborted) {
        next.reject(new DOMException('Aborted', 'AbortError'));
        continue;
      }
      this.active++;
      next.resolve();
    }
    this.emit();
  }

  private async waitForBudgetAndCooldown(weight: number, signal?: AbortSignal): Promise<void> {
    while (true) {
      if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
      await this.waitIfPaused(signal);

      const now = Date.now();
      if (this.cooldownUntil > now) {
        const remaining = this.cooldownUntil - now;
        // If IP ban / cooldown is very long (> 45s), don't hang silently — surface cooldown error quickly
        if (remaining > 45_000) {
          throw new RateLimitCooldownError(this.cooldownUntil, this.cooldownReason || 'Binance 限流冷却中');
        }
        await abortableSleep(Math.min(remaining + 250, 5000), signal);
        continue;
      }

      const used = this.effectiveUsedWeight();
      if (used + weight > this.weightBudget) {
        // Wait until oldest local weight event rolls off (or 1.2s if server-reported)
        const oldest = this.weightEvents[0];
        const waitMs = oldest ? Math.max(400, Math.min(4000, oldest.ts + this.windowMs - now + 150)) : 1500;
        await abortableSleep(waitMs, signal);
        continue;
      }

      if (used >= this.throttleThreshold) {
        // Smooth adaptive pacing as we approach conservative ceiling
        const ratio = (used - this.throttleThreshold) / Math.max(1, this.weightBudget - this.throttleThreshold);
        const paceMs = Math.round(160 + ratio * 380);
        await abortableSleep(paceMs, signal);
      }

      // Reserve weight
      this.weightEvents.push({ ts: Date.now(), weight });
      this.emit();
      return;
    }
  }

  public async fetchJson<T>(
    path: string,
    options: { signal?: AbortSignal; forceFresh?: boolean; priority?: 'high' | 'normal' } = {}
  ): Promise<T> {
    const { signal, forceFresh = false } = options;
    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');

    const dedupeKey = `${forceFresh ? 'F:' : ''}${path}`;
    const existing = this.inflight.get(dedupeKey) as Promise<T> | undefined;
    if (existing) {
      // Allow caller to abort their own wait without cancelling the shared in-flight fetch
      if (!signal) return existing;
      return new Promise<T>((resolve, reject) => {
        const onAbort = () => reject(new DOMException('Aborted', 'AbortError'));
        signal.addEventListener('abort', onAbort, { once: true });
        existing.then(
          (val) => {
            signal.removeEventListener('abort', onAbort);
            resolve(val);
          },
          (err) => {
            signal.removeEventListener('abort', onAbort);
            reject(err);
          }
        );
      });
    }

    const workPromise = this.executeWithControl<T>(path, forceFresh, signal).finally(() => {
      if (this.inflight.get(dedupeKey) === workPromise) {
        this.inflight.delete(dedupeKey);
      }
    });

    this.inflight.set(dedupeKey, workPromise);
    return workPromise;
  }

  private async executeWithControl<T>(
    path: string,
    forceFresh: boolean,
    signal?: AbortSignal
  ): Promise<T> {
    const base = await getApiBase();
    const sep = path.includes('?') ? '&' : '?';
    const freshParam = forceFresh && base === PROXY_FAPI_BASE ? `${sep}_fresh=1` : '';
    const url = `${base}${path}${freshParam}`;
    const weight = estimateBinanceWeight(path);

    let lastError: unknown;

    for (let attempt = 0; attempt < 3; attempt++) {
      if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');

      await this.waitForBudgetAndCooldown(weight, signal);
      await this.waitForSlot(signal);

      let timeoutId: number | undefined;
      let reqCtrl: AbortController | undefined;
      try {
        reqCtrl = new AbortController();
        const forwardAbort = () => reqCtrl?.abort();
        signal?.addEventListener('abort', forwardAbort, { once: true });
        timeoutId = window.setTimeout(() => reqCtrl?.abort(), 12_000);

        this.networkRequests++;
        this.emit();

        const resp = await fetch(url, { signal: reqCtrl.signal });

        signal?.removeEventListener('abort', forwardAbort);
        window.clearTimeout(timeoutId);

        // Sync Binance used weight header if readable (local proxy exposes it via Access-Control-Expose-Headers)
        const usedWHeader = resp.headers.get('x-mbx-used-weight-1m');
        if (usedWHeader) {
          const parsed = Number(usedWHeader);
          if (Number.isFinite(parsed) && parsed >= 0) {
            this.serverWeight1m = parsed;
            this.serverWeightAt = Date.now();
          }
        }

        const proxyCooldownHeader = resp.headers.get('x-cooldown-until');
        if (proxyCooldownHeader) {
          const cd = Number(proxyCooldownHeader);
          if (Number.isFinite(cd) && cd > this.cooldownUntil) {
            this.cooldownUntil = cd;
            this.cooldownReason = '代理上游处于限流冷却';
          }
        }

        if (resp.status === 429 || resp.status === 418) {
          const bodyText = await resp.text().catch(() => '');
          this.consecutiveRateLimits++;
          const retryAfterMs = parseRetryAfterMs(resp.headers.get('retry-after'));
          const bannedUntilMs = parseBannedUntilMs(bodyText);
          const jitter = Math.floor(500 + Math.random() * 1800);
          const expBackoff =
            resp.status === 418
              ? 60_000 + jitter
              : Math.min(60_000, 10_000 * Math.pow(2, Math.min(3, this.consecutiveRateLimits - 1))) + jitter;

          const targetUntil = Math.max(
            Date.now() + (retryAfterMs > 0 ? retryAfterMs + 800 : expBackoff),
            bannedUntilMs > 0 ? bannedUntilMs + 1000 : 0
          );
          this.cooldownUntil = Math.max(this.cooldownUntil, targetUntil);
          this.cooldownReason =
            resp.status === 418
              ? '触发 Binance 418 IP 冷却保护，已暂停队列防止封禁延长'
              : '触发 Binance 429 速率保护，队列冷却后自动续传';
          this.emit();

          const remaining = this.cooldownUntil - Date.now();
          if (resp.status === 418 || remaining > 45_000) {
            throw new RateLimitCooldownError(this.cooldownUntil, this.cooldownReason);
          }
          // Wait through short cooldown before retrying
          await abortableSleep(remaining + 200, signal);
          continue;
        }

        if (resp.status >= 500) {
          const backoff = 900 * Math.pow(2, attempt) + Math.floor(Math.random() * 450);
          await abortableSleep(backoff, signal);
          continue;
        }

        if (!resp.ok) {
          throw new Error(`HTTP ${resp.status} for ${path}`);
        }

        // Success resets consecutive 429 counter
        this.consecutiveRateLimits = 0;
        const json = (await resp.json()) as T;
        this.emit();
        return json;
      } catch (err) {
        if (timeoutId !== undefined) window.clearTimeout(timeoutId);
        if (err instanceof RateLimitCooldownError) throw err;
        if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
        lastError = err;
        const backoff = 700 * Math.pow(2, attempt) + Math.floor(Math.random() * 400);
        await abortableSleep(backoff, signal);
      } finally {
        this.releaseSlot();
      }
    }

    throw lastError instanceof Error ? lastError : new Error('Binance API request failed');
  }
}

export class RateLimitCooldownError extends Error {
  public readonly cooldownUntil: number;
  constructor(cooldownUntil: number, message: string) {
    super(message);
    this.name = 'RateLimitCooldownError';
    this.cooldownUntil = cooldownUntil;
  }
}

export const binanceScheduler = new BinanceRequestScheduler();

export function subscribeSchedulerTelemetry(listener: (t: SchedulerTelemetry) => void): () => void {
  return binanceScheduler.subscribe(listener);
}

export function setSchedulerPaused(paused: boolean): void {
  binanceScheduler.setPaused(paused);
}

export function getSchedulerSnapshot(): SchedulerTelemetry {
  return binanceScheduler.getSnapshot();
}

// --- Universe Metadata + Market Cap Enrichment ---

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

export interface SymbolsMetaResult {
  symbols: SymbolMeta[];
  marketCap: MarketCapSnapshot;
}

export async function fetchAllSymbolsMeta(
  forceFresh = false,
  signal?: AbortSignal
): Promise<SymbolsMetaResult> {
  const key = 'universe-meta-v2';
  const base = await getApiBase();
  const useLocalProxy = base === PROXY_FAPI_BASE;

  if (!forceFresh) {
    const cached = kvMemCache.get(key) as KvEntry<SymbolsMetaResult> | undefined;
    if (cached && Date.now() < cached.expiresAt) {
      binanceScheduler.recordCacheHit();
      return cached.data;
    }
  }

  // Fetch Binance metadata + MarketCap Top 250 in parallel (MarketCap never throws!)
  const mcapPromise = getMarketCapSnapshot({ forceFresh, useLocalProxy });

  let exchangeInfo: { symbols: RawExchangeSymbol[] } | null = null;
  let tickers: RawTicker24h[] | null = null;

  try {
    const [ex, tk] = await Promise.all([
      binanceScheduler.fetchJson<{ symbols: RawExchangeSymbol[] }>('/v1/exchangeInfo', {
        signal,
        forceFresh,
      }),
      binanceScheduler.fetchJson<RawTicker24h[]>('/v1/ticker/24hr', {
        signal,
        forceFresh,
      }),
    ]);
    exchangeInfo = ex;
    tickers = tk;
  } catch (err) {
    if ((err as Error)?.name === 'AbortError') throw err;
    // Fallback to IndexedDB cached universe metadata if Binance is temporarily cooling down!
    const idbCached = await idbGetStore<KvEntry<SymbolsMetaResult>>(IDB_KV_STORE, key);
    if (idbCached?.data?.symbols?.length) {
      kvMemCache.set(key, { data: idbCached.data, expiresAt: Date.now() + 60_000 });
      binanceScheduler.recordCacheHit();
      return idbCached.data;
    }
    throw err;
  }

  const mcapSnap = await mcapPromise;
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
    const isGoldOrStable = isStableOrGoldSymbol(s.symbol, s.baseAsset);
    const displayName = s.symbol.endsWith('USDT') ? s.symbol.slice(0, -4) : s.baseAsset;
    const normalizedBase = normalizeBinanceBase(s.symbol, s.baseAsset);
    const marketCapRank = resolveMarketCapRank(s.symbol, s.baseAsset, mcapSnap.ranks);

    results.push({
      symbol: s.symbol,
      baseAsset: s.baseAsset,
      normalizedBase,
      displayName,
      marketCapRank,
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
  const payload: SymbolsMetaResult = { symbols: results, marketCap: mcapSnap };
  kvMemCache.set(key, { data: payload, expiresAt: Date.now() + 90_000 });
  idbPutStore(IDB_KV_STORE, key, { data: payload, expiresAt: Date.now() + 24 * 3600_000 }).catch(
    () => {}
  );
  return payload;
}

export function filterUniverse(allSymbols: SymbolMeta[], config: UniverseConfig): SymbolMeta[] {
  const minVol = config.minVolumeMillions * 1_000_000;
  const rankCap = marketCapTierLimit(config.marketCapTier);

  const filtered = allSymbols.filter((s) => {
    if (s.symbol === 'BTCUSDT') return true;
    if (!config.includeTradFi && s.isTradFi) return false;
    if (config.excludeGoldAndStable && s.isGoldOrStable) return false;
    if (s.quoteVolume24h < minVol) return false;
    if (rankCap !== null) {
      if (s.marketCapRank === null || s.marketCapRank > rankCap) return false;
    }
    return true;
  });

  const btc = filtered.find((s) => s.symbol === 'BTCUSDT');
  const alts = filtered.filter((s) => s.symbol !== 'BTCUSDT');

  if (rankCap !== null) {
    // Sort by market cap rank ascending so highest-cap mainstream coins load first
    alts.sort((a, b) => {
      const ra = a.marketCapRank ?? 999999;
      const rb = b.marketCapRank ?? 999999;
      if (ra !== rb) return ra - rb;
      return b.quoteVolume24h - a.quoteVolume24h;
    });
    return btc ? [btc, ...alts] : alts;
  }

  // 'all' tier respects maxCoins sorted by 24h volume
  alts.sort((a, b) => b.quoteVolume24h - a.quoteVolume24h);
  const capped = alts.slice(0, Math.max(10, config.maxCoins - 1));
  return btc ? [btc, ...capped] : capped;
}

// --- Incremental (Symbol x Interval) Candle Cache + Fetcher ---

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

function mergeCandleArrays(existing: Candle[], incoming: Candle[]): Candle[] {
  if (existing.length === 0) return incoming.slice().sort((a, b) => a.time - b.time);
  if (incoming.length === 0) return existing;
  const byTime = new Map<number, Candle>();
  for (let i = 0; i < existing.length; i++) byTime.set(existing[i].time, existing[i]);
  for (let i = 0; i < incoming.length; i++) byTime.set(incoming[i].time, incoming[i]);
  const merged = Array.from(byTime.values()).sort((a, b) => a.time - b.time);
  if (merged.length > MAX_STORED_CANDLES) {
    return merged.slice(merged.length - MAX_STORED_CANDLES);
  }
  return merged;
}

function sliceCandles(candles: Candle[], startTime: number, endTime: number): Candle[] {
  return candles.filter((c) => c.time >= startTime && c.time <= endTime);
}

async function fetchKlineRangeRaw(
  symbol: string,
  interval: BinanceInterval,
  startTime: number,
  endTime: number,
  signal?: AbortSignal,
  forceFresh = false
): Promise<Candle[]> {
  const stepMs = intervalToMs(interval);
  const all: Candle[] = [];
  let cursor = startTime;
  let guard = 0;

  while (cursor <= endTime && guard < 6) {
    guard++;
    const estCandles = Math.max(1, Math.ceil((endTime - cursor) / stepMs) + 2);
    const limit = pickOptimalKlineLimit(estCandles);
    const params = new URLSearchParams({
      symbol,
      interval,
      startTime: String(cursor),
      endTime: String(endTime),
      limit: String(limit),
    });

    const raw = await binanceScheduler.fetchJson<RawKline[]>(`/v1/klines?${params.toString()}`, {
      signal,
      forceFresh,
    });
    if (!Array.isArray(raw) || raw.length === 0) break;
    const parsed = parseCandles(raw);
    for (const c of parsed) {
      if (all.length === 0 || c.time > all[all.length - 1].time) {
        all.push(c);
      }
    }
    if (raw.length < limit) break;
    cursor = parsed[parsed.length - 1].time + stepMs;
  }

  return all;
}

export interface KlineFetchResult {
  candles: Candle[];
  fromCache: boolean;
}

export async function fetchSymbolKlines(
  symbol: string,
  interval: BinanceInterval,
  startTime: number,
  endTime: number,
  signal?: AbortSignal,
  forceFresh = false
): Promise<KlineFetchResult> {
  const stepMs = intervalToMs(interval);
  const alignedStart = Math.floor(startTime / stepMs) * stepMs;
  const alignedEnd = Math.ceil(endTime / stepMs) * stepMs;
  const seriesKey = `${symbol}:${interval}`;

  let stored = forceFresh ? null : seriesMemCache.get(seriesKey) ?? null;
  if (!stored && !forceFresh) {
    stored = await idbGetStore<StoredCandleSeries>(IDB_SERIES_STORE, seriesKey);
    if (stored && stored.candles?.length) {
      seriesMemCache.set(seriesKey, stored);
    }
  }

  const now = Date.now();
  const isLiveTail = now - alignedEnd < Math.max(15 * 60_000, stepMs * 2);

  if (stored && stored.candles.length > 0 && !forceFresh) {
    const coversHead = alignedStart >= stored.minTime - stepMs;
    const tailFreshEnough = !isLiveTail || now - stored.updatedAt < 90_000;
    const coversTail = alignedEnd <= stored.maxTime + stepMs * 2 && tailFreshEnough;

    if (coversHead && coversTail) {
      binanceScheduler.recordCacheHit();
      return {
        candles: sliceCandles(stored.candles, alignedStart, alignedEnd),
        fromCache: true,
      };
    }

    // Incremental fetch: ONLY request missing head and/or tail gap!
    let merged = stored.candles;
    let minTime = stored.minTime;
    let maxTime = stored.maxTime;
    let fetchedAny = false;

    try {
      if (!coversHead && alignedStart < stored.minTime) {
        const headEnd = Math.min(alignedEnd, stored.minTime - stepMs);
        if (headEnd >= alignedStart) {
          const headCandles = await fetchKlineRangeRaw(
            symbol,
            interval,
            alignedStart,
            headEnd,
            signal,
            false
          );
          if (headCandles.length > 0) {
            merged = mergeCandleArrays(merged, headCandles);
            fetchedAny = true;
          }
          // Even if coin was listed later than alignedStart, mark minTime to avoid re-querying empty pre-listing period
          minTime = Math.min(minTime, alignedStart);
        }
      }

      if (!coversTail) {
        const tailStart = Math.max(alignedStart, stored.maxTime - stepMs * 2);
        const tailCandles = await fetchKlineRangeRaw(
          symbol,
          interval,
          tailStart,
          alignedEnd,
          signal,
          false
        );
        if (tailCandles.length > 0) {
          merged = mergeCandleArrays(merged, tailCandles);
          fetchedAny = true;
        }
        maxTime = Math.max(maxTime, alignedEnd);
      }

      const nextStored: StoredCandleSeries = {
        candles: merged,
        minTime: Math.min(minTime, merged[0]?.time ?? alignedStart),
        maxTime: Math.max(maxTime, merged[merged.length - 1]?.time ?? alignedEnd),
        updatedAt: Date.now(),
      };
      seriesMemCache.set(seriesKey, nextStored);
      idbPutStore(IDB_SERIES_STORE, seriesKey, nextStored).catch(() => {});

      return {
        candles: sliceCandles(merged, alignedStart, alignedEnd),
        fromCache: !fetchedAny,
      };
    } catch (err) {
      if ((err as Error)?.name === 'AbortError') throw err;
      // Graceful degradation: if tail refresh hits rate limit, still return cached slice!
      const fallbackSlice = sliceCandles(stored.candles, alignedStart, alignedEnd);
      if (fallbackSlice.length >= 2) {
        binanceScheduler.recordCacheHit();
        return { candles: fallbackSlice, fromCache: true };
      }
      throw err;
    }
  }

  // Full fetch for uncached (symbol, interval)
  const fresh = await fetchKlineRangeRaw(symbol, interval, alignedStart, alignedEnd, signal, forceFresh);
  const nextStored: StoredCandleSeries = {
    candles: fresh,
    minTime: fresh.length > 0 ? Math.min(alignedStart, fresh[0].time) : alignedStart,
    maxTime: fresh.length > 0 ? Math.max(alignedEnd, fresh[fresh.length - 1].time) : alignedEnd,
    updatedAt: Date.now(),
  };
  if (fresh.length > 0) {
    seriesMemCache.set(seriesKey, nextStored);
    idbPutStore(IDB_SERIES_STORE, seriesKey, nextStored).catch(() => {});
  }
  return {
    candles: sliceCandles(fresh, alignedStart, alignedEnd),
    fromCache: false,
  };
}

/**
 * Synchronous check to inspect already-in-memory candles for a list of symbols
 * so UI can render cached coins instantaneously before any network request fires.
 */
export function getCachedKlinesSync(
  symbols: string[],
  interval: BinanceInterval,
  startTime: number,
  endTime: number
): Map<string, Candle[]> {
  const out = new Map<string, Candle[]>();
  const stepMs = intervalToMs(interval);
  const alignedStart = Math.floor(startTime / stepMs) * stepMs;
  const alignedEnd = Math.ceil(endTime / stepMs) * stepMs;

  for (const sym of symbols) {
    const stored = seriesMemCache.get(`${sym}:${interval}`);
    if (!stored || stored.candles.length < 2) continue;
    const sliced = sliceCandles(stored.candles, alignedStart, alignedEnd);
    if (sliced.length >= 2) {
      out.set(sym, sliced);
    }
  }
  return out;
}

export interface BatchKlinesProgress {
  completed: number;
  total: number;
  latestSymbol: string;
  cacheHits: number;
  failedCount: number;
}

export async function fetchBatchKlines(
  symbols: string[],
  interval: BinanceInterval,
  startTime: number,
  endTime: number,
  onProgress: (p: BatchKlinesProgress) => void,
  onChunk?: (symbol: string, candles: Candle[]) => void,
  signal?: AbortSignal,
  forceFresh = false
): Promise<{ results: Map<string, Candle[]>; failedCount: number; cooldownHit: boolean }> {
  const results = new Map<string, Candle[]>();
  const total = symbols.length;
  let nextIdx = 0;
  let completed = 0;
  let cacheHits = 0;
  let failedCount = 0;
  let cooldownHit = false;

  // Worker pool size matches scheduler concurrency (4) — never floods Binance!
  const workerCount = Math.min(4, total);

  async function worker() {
    while (nextIdx < total) {
      if (signal?.aborted) return;
      if (cooldownHit) return;

      const myIdx = nextIdx++;
      const sym = symbols[myIdx];
      try {
        const res = await fetchSymbolKlines(sym, interval, startTime, endTime, signal, forceFresh);
        if (res.fromCache) cacheHits++;
        if (res.candles.length > 0) {
          results.set(sym, res.candles);
          onChunk?.(sym, res.candles);
        }
      } catch (err) {
        if ((err as Error)?.name === 'AbortError') return;
        if (err instanceof RateLimitCooldownError) {
          cooldownHit = true;
          return;
        }
        failedCount++;
        binanceScheduler.recordFailedSymbol();
      } finally {
        if (!signal?.aborted && !cooldownHit) {
          completed++;
          onProgress({
            completed,
            total,
            latestSymbol: sym,
            cacheHits,
            failedCount,
          });
        }
      }
    }
  }

  await Promise.all(Array.from({ length: workerCount }, () => worker()));
  return { results, failedCount, cooldownHit };
}
