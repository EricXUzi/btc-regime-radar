import type { MarketCapSnapshot, MarketCapSource, MarketCapTier } from './types';

const MCAP_CACHE_KEY = 'btc-regime-radar:mcap-ranks-v1';
const MCAP_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours
const IDB_NAME = 'btc-regime-radar-cache-v2';
const IDB_KV_STORE = 'kv';

export const STABLE_AND_GOLD_BASES = new Set([
  'USDT',
  'USDC',
  'FDUSD',
  'USDE',
  'DAI',
  'TUSD',
  'BUSD',
  'USDS',
  'USDD',
  'PYUSD',
  'USD1',
  'USDP',
  'RLUSD',
  'FRAX',
  'GUSD',
  'LUSD',
  'EURC',
  'EUR',
  'AEUR',
  'CUSD',
  'CRVUSD',
  'GHO',
  'SUSD',
  'USD0',
  'USDF',
  'USDY',
  'USDG',
  'USTC',
  'USDB',
  'SUSDE',
  'SDAI',
  'SUSDS',
  'PAXG',
  'XAUT',
  'XAU',
  'XAG',
]);

// Liquid-staked / wrapped derivatives excluded from raw market cap table so they don't mis-map
const WRAPPED_ONLY_BASES = new Set([
  'STETH',
  'WSTETH',
  'WBTC',
  'WETH',
  'WEETH',
  'CBETH',
  'RETH',
  'BETH',
  'WBETH',
  'WBNB',
  'BNSOL',
  'JITOSOL',
  'MSOL',
  'CBBTC',
  'FBTC',
  'LBTC',
  'EZETH',
  'RSETH',
  'METH',
  'SWETH',
  'EETH',
  'TBTC',
  'SOLVBTC',
  'USDT0',
]);

// Known Binance USDT-M perp ticker aliases -> canonical/fallback CoinGecko/CoinPaprika tickers
const BINANCE_ALIAS_CANDIDATES: Record<string, string[]> = {
  BEAMX: ['BEAM', 'BEAMX'],
  LUNA2: ['LUNA', 'LUNA2'],
  BTTC: ['BTT', 'BTTC'],
  RAYSOL: ['RAY', 'RAYSOL'],
  RONIN: ['RON', 'RONIN'],
  DODOX: ['DODO', 'DODOX'],
  POL: ['POL', 'MATIC'],
  MATIC: ['POL', 'MATIC'],
  S: ['S', 'FTM'],
  FTM: ['S', 'FTM'],
  SKY: ['SKY', 'MKR'],
  MKR: ['MKR', 'SKY'],
  RENDER: ['RENDER', 'RNDR'],
  RNDR: ['RENDER', 'RNDR'],
  FORM: ['FORM', 'BNX'],
  KAIA: ['KAIA', 'KLAY'],
  A: ['A', 'EOS'],
  EOS: ['A', 'EOS'],
  TON: ['TON', 'TONCOIN'],
  VELODROME: ['VELO', 'VELODROME'],
  BABYDOGE: ['BABYDOGE'],
  WHY: ['WHY'],
  PEPE: ['PEPE'],
  SHIB: ['SHIB'],
  BONK: ['BONK'],
  FLOKI: ['FLOKI'],
  SATS: ['SATS', '1000SATS'],
  LUNC: ['LUNC'],
  RATS: ['RATS'],
  XEC: ['XEC'],
  MOG: ['MOG'],
  CAT: ['CAT'],
  CHEEMS: ['CHEEMS'],
  TOSHI: ['TOSHI'],
  LUMIA: ['LUMIA', 'ORN'],
  EPIC: ['EPIC', 'ERN'],
  BERA: ['BERA'],
  HYPE: ['HYPE'],
  ASTER: ['ASTER'],
  PUMP: ['PUMP'],
  WLFI: ['WLFI'],
  IP: ['IP'],
  MON: ['MON'],
};

/**
 * Curated Top 200 mainstream crypto market-cap benchmark fallback
 * (ordered by realistic global market cap rank, excluding stablecoins & wrapped derivatives).
 * Used silently when both CoinGecko and CoinPaprika are unreachable/rate-limited.
 */
const STATIC_TOP_200_ORDERED: readonly string[] = [
  'BTC', 'ETH', 'XRP', 'BNB', 'SOL', 'TRX', 'DOGE', 'ADA', 'HYPE', 'BCH',
  'LINK', 'XLM', 'SUI', 'AVAX', 'LTC', 'TON', 'HBAR', 'SHIB', 'XMR', 'ZEC',
  'DOT', 'UNI', 'BGB', 'AAVE', 'PEPE', 'TAO', 'NEAR', 'APT', 'ICP', 'ONDO',
  'ETC', 'CRO', 'OKB', 'POL', 'KAS', 'VET', 'ARB', 'RENDER', 'ALGO', 'FET',
  'ATOM', 'FIL', 'ENA', 'TRUMP', 'OP', 'INJ', 'S', 'TIA', 'JUP', 'BONK',
  'WLD', 'STX', 'IMX', 'SEI', 'FLOKI', 'GRT', 'MKR', 'SKY', 'QNT', 'LDO',
  'THETA', 'IP', 'PENGU', 'VIRTUAL', 'PENDLE', 'WIF', 'PYTH', 'GALA', 'SAND', 'RUNE',
  'RAY', 'CAKE', 'ENS', 'JASMY', 'FLOW', 'AR', 'CRV', 'XTZ', 'STRK', 'MANA',
  'BEAM', 'IOTA', 'NEO', 'KAIA', 'AXS', 'CHZ', 'EIGEN', 'CFX', 'AERO', 'COMP',
  'DYDX', 'EGLD', 'KAVA', 'APE', 'ZK', 'BERA', 'MORPHO', 'FARTCOIN', 'SPX', 'ASTER',
  'PUMP', 'WLFI', 'SNX', 'MINA', 'MOVE', 'WAL', 'A', 'EOS', 'LUNC', '1INCH',
  'ZRO', 'W', 'JTO', 'ETHFI', 'NOT', 'ORDI', 'SATS', 'POPCAT', 'BRETT', 'MOG',
  'MEW', 'PNUT', 'NEIRO', 'TURBO', 'AKT', 'AIOZ', 'GRASS', 'AI16Z', 'KAITO', 'RON',
  'MNT', 'METIS', 'MANTA', 'ALT', 'DYM', 'SAGA', 'OMNI', 'BB', 'REZ', 'IO',
  'ATH', 'BLUR', 'GMT', 'YGG', 'SUPER', 'ILV', 'PIXEL', 'PORTAL', 'XAI', 'ACE',
  'MAGIC', 'DRIFT', 'KMNO', 'ORCA', 'TNSR', 'BOME', 'MEME', 'PEOPLE', 'DOGS', 'HMSTR',
  'CATI', 'ACT', 'CHILLGUY', 'GOAT', 'MOODENG', 'AIXBT', 'COOKIE', 'ARC', 'GRIFFAIN', 'SHELL',
  'LAYER', 'RED', 'BMT', 'FORM', 'NIL', 'PARTI', 'BABY', 'INIT', 'SYRUP', 'SOPH',
  'NXPC', 'HUMA', 'RESOLV', 'SPK', 'LINEA', 'SOMI', 'XPL', 'MON', 'CELO', 'ROSE',
  'ONE', 'ZIL', 'QTUM', 'ICX', 'ONT', 'ZRX', 'BAT', 'SUSHI', 'YFI', 'BAL',
  'KNC', 'LRC', 'ENJ', 'ANKR', 'SKL', 'CELR', 'COTI', 'BAND', 'API3', 'UMA',
  'RLC', 'NMR', 'LPT', 'STORJ', 'HOT', 'BTT', 'SUN', 'JST', 'RSR', 'TRB',
  'GAS', 'MASK', 'ACH', 'ID', 'EDU', 'GMX', 'SSV', 'RPL', 'USUAL', 'VANA',
  'BIO', 'SOLV', 'ANIME', 'CVX', 'FXS', 'LQTY', 'TWT', 'SFP', 'CKB', 'RVN',
  'DASH', 'DCR', 'SC', 'ZEN', 'XEC', 'KSM', 'GLMR', 'ASTR', 'LSK', 'KDA',
];

function buildStaticRankMap(): Record<string, number> {
  const ranks: Record<string, number> = {};
  // Offset slightly after BTC/ETH to approximate real global ranks including major stablecoins
  // BTC=1, ETH=2, XRP=4, BNB=5, SOL=6... keeps Top 50 / Top 100 / Top 200 membership clean & intuitive
  let rank = 1;
  for (const sym of STATIC_TOP_200_ORDERED) {
    if (ranks[sym] === undefined) {
      ranks[sym] = rank;
      rank++;
    }
  }
  return ranks;
}

const STATIC_RANKS = buildStaticRankMap();

export function normalizeBinanceBase(symbol: string, baseAsset?: string): string {
  const raw = (symbol.endsWith('USDT') ? symbol.slice(0, -4) : baseAsset || symbol).toUpperCase().trim();
  if (/^1000000[A-Z0-9]+$/.test(raw)) {
    return raw.slice(7);
  }
  if (/^1000[A-Z0-9]+$/.test(raw)) {
    return raw.slice(4);
  }
  return raw;
}

export function isStableOrGoldSymbol(symbol: string, baseAsset?: string): boolean {
  const norm = normalizeBinanceBase(symbol, baseAsset);
  const raw = (symbol.endsWith('USDT') ? symbol.slice(0, -4) : baseAsset || symbol).toUpperCase();
  return STABLE_AND_GOLD_BASES.has(norm) || STABLE_AND_GOLD_BASES.has(raw);
}

export function resolveMarketCapRank(
  symbol: string,
  baseAsset: string,
  ranks: Record<string, number>
): number | null {
  if (isStableOrGoldSymbol(symbol, baseAsset)) return null;
  const norm = normalizeBinanceBase(symbol, baseAsset);
  if (WRAPPED_ONLY_BASES.has(norm)) return null;

  const raw = (symbol.endsWith('USDT') ? symbol.slice(0, -4) : baseAsset).toUpperCase();
  const candidates = BINANCE_ALIAS_CANDIDATES[norm] || [norm];

  for (const cand of candidates) {
    const r = ranks[cand];
    if (typeof r === 'number' && Number.isFinite(r) && r > 0) {
      return r;
    }
  }
  if (raw !== norm && typeof ranks[raw] === 'number') {
    return ranks[raw];
  }
  return null;
}

export function marketCapTierLabel(tier: MarketCapTier): string {
  switch (tier) {
    case 'top50':
      return '市值前 50';
    case 'top100':
      return '市值前 100';
    case 'top200':
      return '市值前 200';
    case 'all':
      return '全部活跃合约';
  }
}

export function marketCapTierLimit(tier: MarketCapTier): number | null {
  switch (tier) {
    case 'top50':
      return 50;
    case 'top100':
      return 100;
    case 'top200':
      return 200;
    case 'all':
      return null;
  }
}

export function marketCapSourceLabel(snapshot: MarketCapSnapshot | null): string {
  if (!snapshot) return '市值表加载中';
  const base =
    snapshot.source === 'coingecko'
      ? 'CoinGecko'
      : snapshot.source === 'coinpaprika'
      ? 'CoinPaprika'
      : '内置基准 Top200';
  if (snapshot.source === 'static-fallback') return `${base}（降级）`;
  if (snapshot.stale) return `${base}（离线缓存）`;
  if (snapshot.fromCache) return `${base}（24H 缓存）`;
  return `${base}（实时）`;
}

// --- Persistence: Memory + localStorage + IndexedDB (24h TTL) ---

let memSnapshot: MarketCapSnapshot | null = null;
let inflightSnapshot: Promise<MarketCapSnapshot> | null = null;

function openMcapIdb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null);
  return new Promise((resolve) => {
    try {
      const req = indexedDB.open(IDB_NAME, 2);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(IDB_KV_STORE)) {
          db.createObjectStore(IDB_KV_STORE);
        }
        if (!db.objectStoreNames.contains('kseries')) {
          db.createObjectStore('kseries');
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

async function readIdbSnapshot(): Promise<MarketCapSnapshot | null> {
  const db = await openMcapIdb();
  if (!db) return null;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(IDB_KV_STORE, 'readonly');
      const req = tx.objectStore(IDB_KV_STORE).get(MCAP_CACHE_KEY);
      req.onsuccess = () => {
        const val = req.result as MarketCapSnapshot | undefined;
        resolve(val && val.ranks ? val : null);
      };
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

async function writeIdbSnapshot(snap: MarketCapSnapshot): Promise<void> {
  const db = await openMcapIdb();
  if (!db) return;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(IDB_KV_STORE, 'readwrite');
      tx.objectStore(IDB_KV_STORE).put(snap, MCAP_CACHE_KEY);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}

function readLocalStorageSnapshot(): MarketCapSnapshot | null {
  try {
    const raw = localStorage.getItem(MCAP_CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as MarketCapSnapshot;
    if (parsed && parsed.ranks && typeof parsed.updatedAt === 'number') {
      return parsed;
    }
  } catch {
    // ignore
  }
  return null;
}

function writeLocalStorageSnapshot(snap: MarketCapSnapshot): void {
  try {
    localStorage.setItem(MCAP_CACHE_KEY, JSON.stringify(snap));
  } catch {
    // ignore quota error
  }
}

interface CoinGeckoMarketRow {
  symbol?: string;
  market_cap_rank?: number | null;
}

function parseCoinGeckoRows(rows: CoinGeckoMarketRow[]): Record<string, number> {
  const ranks: Record<string, number> = {};
  for (const row of rows) {
    if (!row || typeof row.symbol !== 'string') continue;
    const r = Number(row.market_cap_rank);
    if (!Number.isFinite(r) || r <= 0) continue;
    const sym = row.symbol.toUpperCase().trim();
    if (!sym || STABLE_AND_GOLD_BASES.has(sym) || WRAPPED_ONLY_BASES.has(sym)) continue;
    if (ranks[sym] === undefined || r < ranks[sym]) {
      ranks[sym] = r;
    }
  }
  return ranks;
}

interface CoinPaprikaTickerRow {
  symbol?: string;
  rank?: number;
}

function parseCoinPaprikaRows(rows: CoinPaprikaTickerRow[]): Record<string, number> {
  const ranks: Record<string, number> = {};
  for (const row of rows) {
    if (!row || typeof row.symbol !== 'string') continue;
    const r = Number(row.rank);
    if (!Number.isFinite(r) || r <= 0 || r > 280) continue;
    const sym = row.symbol.toUpperCase().trim();
    if (!sym || STABLE_AND_GOLD_BASES.has(sym) || WRAPPED_ONLY_BASES.has(sym)) continue;
    if (ranks[sym] === undefined || r < ranks[sym]) {
      ranks[sym] = r;
    }
  }
  return ranks;
}

async function fetchWithTimeout(url: string, timeoutMs = 8000): Promise<Response> {
  const ctrl = new AbortController();
  const timer = window.setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    return await fetch(url, {
      signal: ctrl.signal,
      headers: { Accept: 'application/json' },
    });
  } finally {
    window.clearTimeout(timer);
  }
}

async function fetchLiveMarketCapRanks(useLocalProxy: boolean): Promise<{
  ranks: Record<string, number>;
  source: MarketCapSource;
} | null> {
  // 0. If local Node proxy is running, try its 24h disk-cached /api/marketcap first
  if (useLocalProxy) {
    try {
      const resp = await fetchWithTimeout('/api/marketcap', 9000);
      if (resp.ok) {
        const data = (await resp.json()) as { ranks?: Record<string, number>; source?: MarketCapSource };
        if (data?.ranks && Object.keys(data.ranks).length >= 50 && data.source) {
          return { ranks: data.ranks, source: data.source };
        }
      }
    } catch {
      // fall through to direct public APIs
    }
  }

  // 1. CoinGecko free public API (Top 250)
  try {
    const cgUrl =
      'https://api.coingecko.com/api/v3/coins/markets?vs_currency=usd&order=market_cap_desc&per_page=250&page=1&sparkline=false';
    const resp = await fetchWithTimeout(cgUrl, 8500);
    if (resp.ok) {
      const json = (await resp.json()) as CoinGeckoMarketRow[];
      if (Array.isArray(json) && json.length >= 50) {
        const ranks = parseCoinGeckoRows(json);
        if (Object.keys(ranks).length >= 50) {
          return { ranks, source: 'coingecko' };
        }
      }
    }
  } catch {
    // fallback to CoinPaprika
  }

  // 2. CoinPaprika free public API (Top 250)
  try {
    const cpUrl = 'https://api.coinpaprika.com/v1/tickers?quotes=USD';
    const resp = await fetchWithTimeout(cpUrl, 9000);
    if (resp.ok) {
      const json = (await resp.json()) as CoinPaprikaTickerRow[];
      if (Array.isArray(json) && json.length >= 50) {
        const ranks = parseCoinPaprikaRows(json);
        if (Object.keys(ranks).length >= 50) {
          return { ranks, source: 'coinpaprika' };
        }
      }
    }
  } catch {
    // fallback to static
  }

  return null;
}

export async function getMarketCapSnapshot(
  options: { forceFresh?: boolean; useLocalProxy?: boolean } = {}
): Promise<MarketCapSnapshot> {
  const { forceFresh = false, useLocalProxy = false } = options;
  const now = Date.now();

  if (!forceFresh && memSnapshot && now - memSnapshot.updatedAt < MCAP_TTL_MS) {
    return memSnapshot;
  }

  if (inflightSnapshot && !forceFresh) {
    return inflightSnapshot;
  }

  const run = (async (): Promise<MarketCapSnapshot> => {
    let staleCached: MarketCapSnapshot | null = null;

    if (!forceFresh) {
      const ls = readLocalStorageSnapshot();
      if (ls && Object.keys(ls.ranks).length >= 40) {
        if (now - ls.updatedAt < MCAP_TTL_MS && ls.source !== 'static-fallback') {
          memSnapshot = { ...ls, fromCache: true };
          return memSnapshot;
        }
        if (ls.source !== 'static-fallback') staleCached = ls;
      }

      const idb = await readIdbSnapshot();
      if (idb && Object.keys(idb.ranks).length >= 40) {
        if (now - idb.updatedAt < MCAP_TTL_MS && idb.source !== 'static-fallback') {
          writeLocalStorageSnapshot(idb);
          memSnapshot = { ...idb, fromCache: true };
          return memSnapshot;
        }
        if (!staleCached && idb.source !== 'static-fallback') staleCached = idb;
      }
    }

    const live = await fetchLiveMarketCapRanks(useLocalProxy);
    if (live) {
      const snap: MarketCapSnapshot = {
        ranks: live.ranks,
        source: live.source,
        updatedAt: Date.now(),
        fromCache: false,
      };
      memSnapshot = snap;
      writeLocalStorageSnapshot(snap);
      writeIdbSnapshot(snap).catch(() => {});
      return snap;
    }

    if (staleCached) {
      const snap: MarketCapSnapshot = {
        ...staleCached,
        fromCache: true,
        stale: true,
      };
      memSnapshot = snap;
      return snap;
    }

    const fallbackSnap: MarketCapSnapshot = {
      ranks: STATIC_RANKS,
      source: 'static-fallback',
      updatedAt: Date.now(),
      fromCache: false,
    };
    memSnapshot = fallbackSnap;
    return fallbackSnap;
  })();

  inflightSnapshot = run.finally(() => {
    inflightSnapshot = null;
  });
  return inflightSnapshot;
}

export function getStaticFallbackRanks(): Record<string, number> {
  return STATIC_RANKS;
}
