export type BinanceInterval = '1m' | '3m' | '5m' | '15m' | '30m' | '1h' | '2h' | '4h' | '1d';

export type IntervalOverride = 'auto' | '15m' | '1h' | '4h' | '1d';

export type TimeframePreset = '24h' | '48h' | '7d' | '30d' | '90d' | '180d' | 'custom';

export type PivotMode = 'auto' | 'auto-low' | 'auto-high' | 'manual' | 'single';

export type RegimeType = 'v-rebound' | 'inv-v-pullback' | 'single-down' | 'single-up';

export type ViewTab = 'boards' | 'table' | 'scatter';

export type MarketCapTier = 'top50' | 'top100' | 'top200' | 'all';

export type MarketCapSource = 'coingecko' | 'coinpaprika' | 'static-fallback';

export interface MarketCapSnapshot {
  ranks: Record<string, number>;
  source: MarketCapSource;
  updatedAt: number;
  fromCache: boolean;
  stale?: boolean;
}

export interface SchedulerTelemetry {
  activeRequests: number;
  queuedRequests: number;
  usedWeight1m: number;
  weightBudget: number;
  serverWeight1m: number | null;
  rateState: 'normal' | 'throttled' | 'cooldown' | 'paused';
  cooldownUntil: number;
  cooldownReason: string | null;
  paused: boolean;
  cacheHits: number;
  networkRequests: number;
  failedSymbols: number;
}

export interface Candle {
  time: number;       // openTime ms
  closeTime: number;  // closeTime ms
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  quoteVolume: number;
}

export interface SymbolMeta {
  symbol: string;
  baseAsset: string;
  normalizedBase: string;
  displayName: string;
  marketCapRank: number | null;
  quoteVolume24h: number;
  lastPrice: number;
  priceChangePercent24h: number;
  sectors: string[];
  contractType: string;
  underlyingType: string;
  isTradFi: boolean;
  isGoldOrStable: boolean;
}

export interface UniverseConfig {
  marketCapTier: MarketCapTier;
  minVolumeMillions: number;
  maxCoins: number;
  excludeGoldAndStable: boolean;
  includeTradFi: boolean;
  sectorFilter: string; // 'ALL' or sector name
}

export interface SelectionState {
  startIdx: number;
  endIdx: number;
  pivotMode: PivotMode;
  manualPivotIdx: number | null;
}

export interface BtcRegimeSummary {
  regime: RegimeType;
  startIdx: number;
  endIdx: number;
  pivotIdx: number | null;
  startTime: number;
  pivotTime: number | null;
  endTime: number;
  startPrice: number;
  pivotPrice: number | null;
  endPrice: number;
  rangeHigh: number;
  rangeHighTime: number;
  rangeLow: number;
  rangeLowTime: number;
  fullReturn: number;        // decimal e.g. -0.12
  leg1Return: number;        // decimal
  leg2Return: number | null; // decimal
  amplitude: number;         // (high - low) / low
  headline: string;
  subline: string;
  secondaryRebound: {
    startTime: number;
    endTime: number;
    btcReturn: number;
    top5: { displayName: string; ret: number }[];
  } | null;
}

export interface CoinAnalysis {
  symbol: string;
  displayName: string;
  marketCapRank: number | null;
  sectors: string[];
  quoteVolume24h: number;
  lastPrice: number;
  coverage: number;

  startOpen: number;
  pivotClose: number | null;
  endClose: number;
  minLow: number;
  maxHigh: number;

  fullReturn: number;
  alphaFull: number;       // percentage points (fullReturn - btcFullReturn) * 100
  fullMaxDrawdown: number; // negative decimal
  fullAmplitude: number;
  betaToBtc: number;

  leg1Return: number;
  alphaLeg1: number;         // pp vs BTC leg1
  leg1IntradayMin: number;   // (min(low) - startOpen) / startOpen
  leg1IntradayMax: number;   // (max(high) - startOpen) / startOpen
  leg1MaxDrawdown: number;   // negative decimal
  leg1MaxRebound: number;    // positive decimal (max trough-to-peak inside leg1)
  leg1Efficiency: number;    // 0..1 directional efficiency

  leg2Return: number | null;
  alphaLeg2: number | null;
  leg2PeakGain: number | null;       // max close gain from pivotClose
  leg2DrawdownFromPeak: number | null; // (endClose - peakClose) / peakClose
  leg2MaxDrawdown: number | null;
  leg2IntradayMin: number | null;

  selfLowToHigh: number;
  selfLowToEnd: number;
  selfLowTime: number;
  selfHighToLow: number;
  selfHighToEnd: number;
  selfHighTime: number;

  sparkLeg1: number[];
  sparkLeg2: number[];
  sparkFull: number[];
  sparkPivotFrac: number | null;

  alignedTimes: number[];
  alignedCloses: number[];
  alignedBtcCloses: number[];
}

export interface BoardColumn {
  key: string;
  label: string;
  footnote?: string;
  align?: 'right' | 'left';
  format: 'pct' | 'pp' | 'eff' | 'time';
  colorMode: 'signed' | 'positive' | 'negative' | 'neutral';
}

export interface BoardRow {
  rank: number;
  symbol: string;
  displayName: string;
  marketCapRank: number | null;
  sectors: string[];
  values: Record<string, number | string | null>;
  spark: number[];
  sparkPivotFrac: number | null;
  sparkTone: 'positive' | 'negative' | 'neutral';
  analysis: CoinAnalysis;
}

export interface BoardSpec {
  id: string;
  title: string;
  subtitle: string;
  timeRangeLabel: string;
  segment: 'leg1' | 'leg2' | 'full';
  accent: 'positive' | 'negative' | 'neutral';
  columns: BoardColumn[];
  rows: BoardRow[];
  totalEligible: number;
}
