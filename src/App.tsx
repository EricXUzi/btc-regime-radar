import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Calendar,
  Check,
  Copy,
  Download,
  LayoutGrid,
  Link2,
  Pause,
  Play,
  RefreshCw,
  ScatterChart,
  SlidersHorizontal,
  Table2,
} from 'lucide-react';
import {
  binanceScheduler,
  clearBrowserCache,
  fetchAllSymbolsMeta,
  fetchBatchKlines,
  fetchSymbolKlines,
  filterUniverse,
  getApiBase,
  getCachedKlinesSync,
  getSchedulerSnapshot,
  INTERVAL_SAFE_SPAN,
  intervalLabelZh,
  intervalToMs,
  pickIntervalForSpan,
  presetToWindow,
  RateLimitCooldownError,
  resolveIntervalForSpan,
  setSchedulerPaused,
  subscribeSchedulerTelemetry,
  type PrecisionMode,
} from './lib/binance';
import { exportRegimePosterPng } from './lib/exportPoster';
import {
  formatDateHeader,
  formatPct,
  formatShortDateTime,
  toDateTimeLocalValue,
} from './lib/format';
import { marketCapSourceLabel, marketCapTierLabel } from './lib/marketCap';
import { analyzeCoins, buildBoards, generateSummaryText, resolveBtcRegime } from './lib/metrics';
import type {
  BinanceInterval,
  Candle,
  CoinAnalysis,
  IntervalOverride,
  MarketCapSnapshot,
  MarketCapTier,
  SchedulerTelemetry,
  SelectionState,
  SymbolMeta,
  TimeframePreset,
  UniverseConfig,
  ViewTab,
} from './lib/types';
import { BtcRangeChart } from './components/BtcRangeChart';
import { CoinDrawer } from './components/CoinDrawer';
import { LeaderboardCard } from './components/LeaderboardCard';
import { QuadrantScatter } from './components/QuadrantScatter';
import { ScreenerTable } from './components/ScreenerTable';

const PRESETS: { id: TimeframePreset; label: string }[] = [
  { id: '24h', label: '24H' },
  { id: '48h', label: '48H' },
  { id: '7d', label: '7D' },
  { id: '30d', label: '30D' },
  { id: '90d', label: '90D' },
  { id: '180d', label: '180D' },
];

const MARKET_CAP_TIERS: { id: MarketCapTier; label: string; shortTag: string }[] = [
  { id: 'top50', label: '市值前 50', shortTag: 'TOP_50' },
  { id: 'top100', label: '市值前 100', shortTag: 'TOP_100' },
  { id: 'top200', label: '市值前 200', shortTag: 'TOP_200' },
  { id: 'all', label: '全部活跃合约', shortTag: 'ALL_PERP' },
];

const ALLOWED_VOLS = [0, 5, 10, 20, 50, 100];
const DEFAULT_MIN_VOL = 5;

interface ParsedUrlState {
  preset: TimeframePreset;
  bounds: { startTime: number; endTime: number };
  intervalOverride: IntervalOverride;
  selStartTime: number | null;
  selEndTime: number | null;
  pivotMode: SelectionState['pivotMode'];
  pivotTime: number | null;
  marketCapTier: MarketCapTier;
  minVol: number;
  sector: string;
  tab: ViewTab;
}

function parseInitialUrl(): ParsedUrlState {
  const sp = new URLSearchParams(window.location.search);
  const rawPreset = sp.get('preset') as TimeframePreset | null;
  const from = Number(sp.get('from') || 0);
  const to = Number(sp.get('to') || 0);
  const validCustom = from > 1_500_000_000_000 && to > from + 1_800_000;

  let preset: TimeframePreset = validCustom
    ? 'custom'
    : rawPreset && ['24h', '48h', '7d', '30d', '90d', '180d'].includes(rawPreset)
    ? rawPreset
    : '48h';

  let bounds = validCustom ? { startTime: from, endTime: to } : presetToWindow(preset);

  const rawIv = sp.get('iv');
  const intervalOverride: IntervalOverride =
    rawIv === '15m' || rawIv === '1h' || rawIv === '4h' || rawIv === '1d' ? rawIv : 'auto';

  // Enforce single-request safe bounds on initial URL load if iv is locked
  if (intervalOverride !== 'auto') {
    const policy = INTERVAL_SAFE_SPAN[intervalOverride];
    const span = bounds.endTime - bounds.startTime;
    if (span > policy.maxSpanMs) {
      bounds = { startTime: bounds.endTime - policy.shrinkSpanMs, endTime: bounds.endTime };
      if (!validCustom) preset = policy.shrinkPreset;
    } else if (span < policy.minSpanMs) {
      bounds = { startTime: bounds.endTime - policy.expandSpanMs, endTime: bounds.endTime };
      if (!validCustom) preset = policy.expandPreset;
    }
  }

  const sT = Number(sp.get('s') || 0);
  const eT = Number(sp.get('e') || 0);
  const pT = Number(sp.get('p') || 0);
  const rawPm = sp.get('pm') as SelectionState['pivotMode'] | null;
  const pivotMode: SelectionState['pivotMode'] =
    rawPm && ['auto', 'auto-low', 'auto-high', 'manual', 'single'].includes(rawPm)
      ? rawPm
      : 'auto';

  const rawCap = sp.get('cap') as MarketCapTier | null;
  const marketCapTier: MarketCapTier =
    rawCap && ['top50', 'top100', 'top200', 'all'].includes(rawCap) ? rawCap : 'top100';

  const hasVolParam = sp.has('vol');
  const rawVol = Number(sp.get('vol'));
  const minVol = hasVolParam && ALLOWED_VOLS.includes(rawVol) ? rawVol : DEFAULT_MIN_VOL;

  const sector = sp.get('sec') || 'ALL';
  const rawTab = sp.get('tab') as ViewTab | null;
  const tab: ViewTab =
    rawTab && ['boards', 'table', 'scatter'].includes(rawTab) ? rawTab : 'boards';

  return {
    preset,
    bounds,
    intervalOverride,
    selStartTime: sT > 1_500_000_000_000 ? sT : null,
    selEndTime: eT > 1_500_000_000_000 ? eT : null,
    pivotMode,
    pivotTime: pT > 1_500_000_000_000 ? pT : null,
    marketCapTier,
    minVol,
    sector,
    tab,
  };
}

function findClosestCandleIdx(candles: Candle[], targetMs: number): number {
  let bestIdx = 0;
  let bestDiff = Infinity;
  for (let i = 0; i < candles.length; i++) {
    const diff = Math.abs(candles[i].time - targetMs);
    if (diff < bestDiff) {
      bestDiff = diff;
      bestIdx = i;
    }
  }
  return bestIdx;
}

export const App: React.FC = () => {
  const initialUrlRef = useRef<ParsedUrlState | null>(null);
  if (!initialUrlRef.current) {
    initialUrlRef.current = parseInitialUrl();
  }
  const initState = initialUrlRef.current;

  const [preset, setPreset] = useState<TimeframePreset>(initState.preset);
  const [customStart, setCustomStart] = useState<string>(() =>
    toDateTimeLocalValue(initState.bounds.startTime)
  );
  const [customEnd, setCustomEnd] = useState<string>(() =>
    toDateTimeLocalValue(initState.bounds.endTime)
  );
  const [showCustomPicker, setShowCustomPicker] = useState(false);
  const [showSettings, setShowSettings] = useState(false);

  const [precision, setPrecision] = useState<PrecisionMode>('auto');
  const [intervalOverride, setIntervalOverride] = useState<IntervalOverride>(
    initState.intervalOverride
  );
  const [topN, setTopN] = useState<number>(10);
  const [universeConfig, setUniverseConfig] = useState<UniverseConfig>({
    marketCapTier: initState.marketCapTier,
    minVolumeMillions: initState.minVol,
    maxCoins: 150,
    excludeGoldAndStable: true,
    includeTradFi: false,
    sectorFilter: initState.sector,
  });

  const [viewTab, setViewTab] = useState<ViewTab>(initState.tab);
  const [apiModeLabel, setApiModeLabel] = useState<string>('CONNECTING...');
  const [marketCapMeta, setMarketCapMeta] = useState<MarketCapSnapshot | null>(null);

  const [allMeta, setAllMeta] = useState<SymbolMeta[]>([]);
  const [btcCandles, setBtcCandles] = useState<Candle[]>([]);
  const [klineMap, setKlineMap] = useState<Map<string, Candle[]>>(() => new Map());
  const [activeInterval, setActiveInterval] = useState<BinanceInterval>('5m');

  const [selection, setSelection] = useState<SelectionState>({
    startIdx: 0,
    endIdx: 1,
    pivotMode: initState.pivotMode,
    manualPivotIdx: null,
  });

  const pendingUrlSelRef = useRef<{
    s: number | null;
    e: number | null;
    pm: SelectionState['pivotMode'];
    p: number | null;
  } | null>(
    initState.selStartTime || initState.selEndTime || initState.pivotMode !== 'auto'
      ? {
          s: initState.selStartTime,
          e: initState.selEndTime,
          pm: initState.pivotMode,
          p: initState.pivotTime,
        }
      : null
  );

  const [loadingStage, setLoadingStage] = useState<'idle' | 'btc' | 'alts'>('idle');
  const [progress, setProgress] = useState({ done: 0, total: 0, symbol: '', failed: 0 });
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [lastUpdated, setLastUpdated] = useState<number | null>(null);
  const [telemetry, setTelemetry] = useState<SchedulerTelemetry>(() => getSchedulerSnapshot());
  const [nowTick, setNowTick] = useState<number>(() => Date.now());

  const [hoveredSymbol, setHoveredSymbol] = useState<string | null>(null);
  const [selectedSymbol, setSelectedSymbol] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [linkCopied, setLinkCopied] = useState(false);
  const [toast, setToast] = useState<string | null>(null);

  const abortRef = useRef<AbortController | null>(null);
  const debounceTimerRef = useRef<number | null>(null);
  const hasMountedRef = useRef(false);
  const klineMapRef = useRef<Map<string, Candle[]>>(klineMap);
  const allMetaRef = useRef<SymbolMeta[]>(allMeta);
  const loadedFrameRef = useRef<{
    windowStart: number;
    windowEnd: number;
    precision: PrecisionMode;
    interval: BinanceInterval;
    btcStart: number;
    btcEnd: number;
  } | null>(null);

  klineMapRef.current = klineMap;
  allMetaRef.current = allMeta;

  // Subscribe to scheduler live telemetry
  useEffect(() => {
    return subscribeSchedulerTelemetry((snap) => {
      setTelemetry(snap);
    });
  }, []);

  // 1s countdown ticker while in cooldown
  useEffect(() => {
    if (telemetry.cooldownUntil <= Date.now()) return;
    const id = window.setInterval(() => setNowTick(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [telemetry.cooldownUntil]);

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    window.setTimeout(() => setToast((cur) => (cur === msg ? null : cur)), 2400);
  }, []);

  const universeMeta = useMemo(
    () => filterUniverse(allMeta, universeConfig),
    [allMeta, universeConfig]
  );

  // Active window boundaries
  const [windowBounds, setWindowBounds] = useState<{ startTime: number; endTime: number }>(
    () => initState.bounds
  );

  const loadMarketData = useCallback(
    async (
      bounds: { startTime: number; endTime: number },
      prec: PrecisionMode,
      ivOverride: IntervalOverride,
      uConfig: UniverseConfig,
      forceFresh = false
    ) => {
      abortRef.current?.abort();
      const ctrl = new AbortController();
      abortRef.current = ctrl;

      setErrorMsg(null);

      const spanMs = Math.max(3600_000, bounds.endTime - bounds.startTime);
      const resolvedInterval = resolveIntervalForSpan(spanMs, prec, ivOverride);

      // Check if we are staying on the exact same timeframe + interval and only changed universe filters!
      const frame = loadedFrameRef.current;
      const sameTimeFrame =
        !forceFresh &&
        frame !== null &&
        frame.windowStart === bounds.startTime &&
        frame.windowEnd === bounds.endTime &&
        frame.precision === prec &&
        frame.interval === resolvedInterval &&
        allMetaRef.current.length > 0;

      if (sameTimeFrame && frame) {
        const activeUniverse = filterUniverse(allMetaRef.current, uConfig);
        const targetAlts = activeUniverse
          .filter((m) => m.symbol !== 'BTCUSDT')
          .map((m) => m.symbol);

        // First hydrate any synchronously-cached symbols from memory (0 network requests)
        const syncCached = getCachedKlinesSync(
          targetAlts,
          frame.interval,
          frame.btcStart,
          frame.btcEnd
        );
        const mergedMap = new Map(klineMapRef.current);
        let addedSync = false;
        for (const [sym, candles] of syncCached) {
          if (!mergedMap.has(sym)) {
            mergedMap.set(sym, candles);
            addedSync = true;
          }
        }
        if (addedSync) {
          setKlineMap(mergedMap);
          klineMapRef.current = mergedMap;
        }

        const missingAlts = targetAlts.filter((sym) => !mergedMap.has(sym));
        if (missingAlts.length === 0) {
          // ZERO network requests! Pure frontend subset switch!
          setLoadingStage('idle');
          setProgress({ done: targetAlts.length, total: targetAlts.length, symbol: '', failed: 0 });
          return;
        }

        // Incremental backfill ONLY for missing symbols
        const alreadyHave = targetAlts.length - missingAlts.length;
        setLoadingStage('alts');
        setProgress({
          done: alreadyHave,
          total: targetAlts.length,
          symbol: missingAlts[0] || '',
          failed: 0,
        });

        let pendingPatch = new Map<string, Candle[]>();
        let lastFlush = Date.now();
        const flushPatch = (force = false) => {
          if (pendingPatch.size === 0) return;
          if (!force && pendingPatch.size < 6 && Date.now() - lastFlush < 260) return;
          const batch = pendingPatch;
          pendingPatch = new Map();
          lastFlush = Date.now();
          setKlineMap((prev) => {
            const next = new Map(prev);
            for (const [k, v] of batch) next.set(k, v);
            klineMapRef.current = next;
            return next;
          });
        };

        try {
          const { failedCount, cooldownHit } = await fetchBatchKlines(
            missingAlts,
            frame.interval,
            frame.btcStart,
            frame.btcEnd,
            (p) => {
              setProgress({
                done: alreadyHave + p.completed,
                total: targetAlts.length,
                symbol: p.latestSymbol,
                failed: p.failedCount,
              });
            },
            (sym, candles) => {
              pendingPatch.set(sym, candles);
              flushPatch(false);
            },
            ctrl.signal,
            false
          );
          if (ctrl.signal.aborted) return;
          flushPatch(true);
          setLoadingStage('idle');
          setLastUpdated(Date.now());
          if (cooldownHit) {
            showToast('触发 Binance 限流保护，已保留已加载标的并暂停补拉');
          } else if (failedCount > 0) {
            showToast(`补拉完成（${failedCount} 个异常标的已自动跳过）`);
          }
        } catch (err) {
          if ((err as Error)?.name === 'AbortError') return;
          flushPatch(true);
          setLoadingStage('idle');
        }
        return;
      }

      // Full window load (timeframe or precision changed, or initial load / forceFresh)
      setLoadingStage('btc');
      setProgress({ done: 0, total: 0, symbol: 'BTCUSDT', failed: 0 });
      if (forceFresh) {
        binanceScheduler.resetSessionCounters();
      }

      try {
        const base = await getApiBase();
        setApiModeLabel(base.startsWith('/api') ? 'LOCAL_PROXY' : 'DIRECT_FAPI');

        const interval = resolvedInterval;
        setActiveInterval(interval);

        // Fetch universe metadata + MarketCap + BTC klines in parallel
        const [metaRes, btcRes] = await Promise.all([
          fetchAllSymbolsMeta(forceFresh, ctrl.signal),
          fetchSymbolKlines('BTCUSDT', interval, bounds.startTime, bounds.endTime, ctrl.signal, forceFresh),
        ]);

        if (ctrl.signal.aborted) return;
        const btc = btcRes.candles;
        if (btc.length < 3) {
          throw new Error('所选时间段未返回足够的 BTC K 线数据，请调整起止时间。');
        }

        const metaList = metaRes.symbols;
        setMarketCapMeta(metaRes.marketCap);
        setAllMeta(metaList);
        allMetaRef.current = metaList;
        setBtcCandles(btc);

        loadedFrameRef.current = {
          windowStart: bounds.startTime,
          windowEnd: bounds.endTime,
          precision: prec,
          interval,
          btcStart: btc[0].time,
          btcEnd: btc[btc.length - 1].closeTime,
        };

        const pending = pendingUrlSelRef.current;
        if (pending) {
          pendingUrlSelRef.current = null;
          const btcMinT = btc[0].time;
          const btcMaxT = btc[btc.length - 1].closeTime;
          const stepMs = intervalToMs(interval);
          const hasTs = pending.s !== null || pending.e !== null;
          const reqStart = pending.s ?? btcMinT;
          const reqEnd = pending.e ?? btcMaxT;
          const hasOverlap =
            hasTs && reqEnd > btcMinT + stepMs * 2 && reqStart < btcMaxT - stepMs * 2;

          if (hasOverlap) {
            const sIdx = pending.s
              ? findClosestCandleIdx(btc, Math.max(btcMinT, pending.s))
              : 0;
            const eIdx = pending.e
              ? findClosestCandleIdx(btc, Math.min(btcMaxT, pending.e))
              : btc.length - 1;
            const lo = Math.max(0, Math.min(sIdx, btc.length - 3));
            const hi = Math.max(lo + 2, Math.min(eIdx, btc.length - 1));
            const pivotInside =
              pending.pm === 'manual' &&
              pending.p !== null &&
              pending.p > btc[lo].time &&
              pending.p < btc[hi].time;
            const pIdx = pivotInside
              ? Math.max(lo + 1, Math.min(hi - 1, findClosestCandleIdx(btc, pending.p!)))
              : null;
            setSelection({
              startIdx: lo,
              endIdx: hi,
              pivotMode: pending.pm === 'manual' && !pivotInside ? 'auto' : pending.pm,
              manualPivotIdx: pIdx,
            });
          } else {
            setSelection({
              startIdx: 0,
              endIdx: btc.length - 1,
              pivotMode: pending.pm === 'manual' ? 'auto' : pending.pm,
              manualPivotIdx: null,
            });
          }
        } else {
          setSelection({
            startIdx: 0,
            endIdx: btc.length - 1,
            pivotMode: 'auto',
            manualPivotIdx: null,
          });
        }

        const activeUniverse = filterUniverse(metaList, uConfig);
        const altSymbols = activeUniverse
          .filter((m) => m.symbol !== 'BTCUSDT')
          .map((m) => m.symbol);

        // Immediately hydrate any memory-cached candles for this interval/range so UI populates instantly
        const instantCached = forceFresh
          ? new Map<string, Candle[]>()
          : getCachedKlinesSync(altSymbols, interval, btc[0].time, btc[btc.length - 1].closeTime);
        setKlineMap(instantCached);
        klineMapRef.current = instantCached;

        setLoadingStage('alts');
        setProgress({ done: 0, total: altSymbols.length, symbol: '', failed: 0 });

        let pendingPatch = new Map<string, Candle[]>();
        let lastFlush = Date.now();
        const flushPatch = (force = false) => {
          if (pendingPatch.size === 0) return;
          if (!force && pendingPatch.size < 6 && Date.now() - lastFlush < 260) return;
          const batch = pendingPatch;
          pendingPatch = new Map();
          lastFlush = Date.now();
          setKlineMap((prev) => {
            const next = new Map(prev);
            for (const [k, v] of batch) next.set(k, v);
            klineMapRef.current = next;
            return next;
          });
        };

        const { results, cooldownHit } = await fetchBatchKlines(
          altSymbols,
          interval,
          btc[0].time,
          btc[btc.length - 1].closeTime,
          (p) => {
            setProgress({
              done: p.completed,
              total: p.total,
              symbol: p.latestSymbol,
              failed: p.failedCount,
            });
          },
          (sym, candles) => {
            pendingPatch.set(sym, candles);
            flushPatch(false);
          },
          ctrl.signal,
          forceFresh
        );

        if (ctrl.signal.aborted) return;

        flushPatch(true);
        if (results.size > 0) {
          setKlineMap((prev) => {
            const next = new Map(prev);
            for (const [k, v] of results) next.set(k, v);
            klineMapRef.current = next;
            return next;
          });
        }
        setLoadingStage('idle');
        setLastUpdated(Date.now());
        if (cooldownHit) {
          showToast('触发 Binance 速率保护，已保留已加载合约并暂停队列');
        }
      } catch (err) {
        if ((err as Error)?.name === 'AbortError') return;
        setLoadingStage('idle');
        if (err instanceof RateLimitCooldownError) {
          const waitSec = Math.max(1, Math.ceil((err.cooldownUntil - Date.now()) / 1000));
          setErrorMsg(
            `Binance 接口当前处于冷却保护（约 ${waitSec}s 后恢复）。已保留本地已缓存数据，冷却结束后可点击「继续补拉」或刷新。`
          );
        } else {
          setErrorMsg(
            `行情拉取异常：${err instanceof Error ? err.message : String(err)}。已保护现有视图，请稍后重试。`
          );
        }
      }
    },
    [showToast]
  );

  // Debounced load trigger with immediate AbortController cancellation on rapid switches
  useEffect(() => {
    if (debounceTimerRef.current !== null) {
      window.clearTimeout(debounceTimerRef.current);
      debounceTimerRef.current = null;
    }

    // Immediately abort any previous in-flight queue when user clicks a new timeframe/filter
    abortRef.current?.abort();

    const delayMs = hasMountedRef.current ? 380 : 0;
    hasMountedRef.current = true;

    debounceTimerRef.current = window.setTimeout(() => {
      debounceTimerRef.current = null;
      loadMarketData(windowBounds, precision, intervalOverride, universeConfig, false);
    }, delayMs);

    return () => {
      if (debounceTimerRef.current !== null) {
        window.clearTimeout(debounceTimerRef.current);
        debounceTimerRef.current = null;
      }
      abortRef.current?.abort();
    };
  }, [
    windowBounds,
    precision,
    intervalOverride,
    universeConfig.marketCapTier,
    universeConfig.minVolumeMillions,
    universeConfig.maxCoins,
    universeConfig.excludeGoldAndStable,
    universeConfig.includeTradFi,
    loadMarketData,
  ]);

  const captureCurrentSelectionForRealign = useCallback(() => {
    if (btcCandles.length < 2) return;
    const isSubSel = selection.startIdx > 0 || selection.endIdx < btcCandles.length - 1;
    if (!isSubSel && selection.pivotMode === 'auto') return;
    const sTs = isSubSel ? btcCandles[selection.startIdx]?.time ?? null : null;
    const eTs = isSubSel ? btcCandles[selection.endIdx]?.time ?? null : null;
    const pTs =
      selection.pivotMode === 'manual' && selection.manualPivotIdx !== null
        ? btcCandles[selection.manualPivotIdx]?.time ?? null
        : null;
    pendingUrlSelRef.current = {
      s: sTs,
      e: eTs,
      pm: selection.pivotMode,
      p: pTs,
    };
  }, [btcCandles, selection]);

  const handleChangeInterval = useCallback(
    (nextIv: IntervalOverride) => {
      if (nextIv === intervalOverride) return;
      captureCurrentSelectionForRealign();

      const spanMs = Math.max(3600_000, windowBounds.endTime - windowBounds.startTime);

      if (nextIv === 'auto') {
        setIntervalOverride('auto');
        const autoIv = pickIntervalForSpan(spanMs, precision);
        showToast(`已切回自动周期（当前对应 ${intervalLabelZh(autoIv)}）`);
        return;
      }

      const policy = INTERVAL_SAFE_SPAN[nextIv];
      if (spanMs > policy.maxSpanMs) {
        const nextBounds = presetToWindow(policy.shrinkPreset);
        setPreset(policy.shrinkPreset);
        setCustomStart(toDateTimeLocalValue(nextBounds.startTime));
        setCustomEnd(toDateTimeLocalValue(nextBounds.endTime));
        setWindowBounds(nextBounds);
        setIntervalOverride(nextIv);
        showToast(
          `为防 API 限流，${policy.shortLabel} 周期已自动对齐至近 ${policy.maxDaysHint} 窗口（单次拉取）`
        );
        return;
      }

      if (spanMs < policy.minSpanMs) {
        const nextBounds = presetToWindow(policy.expandPreset);
        setPreset(policy.expandPreset);
        setCustomStart(toDateTimeLocalValue(nextBounds.startTime));
        setCustomEnd(toDateTimeLocalValue(nextBounds.endTime));
        setWindowBounds(nextBounds);
        setIntervalOverride(nextIv);
        showToast(
          `${policy.shortLabel} 周期需更长跨度，已自动扩展至近 ${policy.expandPreset.toUpperCase()} 窗口`
        );
        return;
      }

      setIntervalOverride(nextIv);
    },
    [intervalOverride, windowBounds, precision, captureCurrentSelectionForRealign, showToast]
  );

  const handleSelectPreset = (nextPreset: TimeframePreset) => {
    setPreset(nextPreset);
    if (nextPreset === 'custom') {
      setShowCustomPicker(true);
      return;
    }
    setShowCustomPicker(false);
    const bounds = presetToWindow(nextPreset);
    setCustomStart(toDateTimeLocalValue(bounds.startTime));
    setCustomEnd(toDateTimeLocalValue(bounds.endTime));

    if (intervalOverride !== 'auto') {
      const policy = INTERVAL_SAFE_SPAN[intervalOverride];
      const span = bounds.endTime - bounds.startTime;
      if (span > policy.maxSpanMs || span < policy.minSpanMs) {
        setIntervalOverride('auto');
        showToast(
          `${nextPreset.toUpperCase()} 跨度超出 ${policy.shortLabel} 单次安全范围，K 线周期已切回自动`
        );
      }
    }
    setWindowBounds(bounds);
  };

  const handleApplyCustomRange = (e: React.FormEvent) => {
    e.preventDefault();
    const s = new Date(customStart).getTime();
    const en = new Date(customEnd).getTime();
    if (!Number.isFinite(s) || !Number.isFinite(en) || en - s < 30 * 60_000) {
      showToast('结束时间需至少晚于开始时间 30 分钟');
      return;
    }
    if (intervalOverride !== 'auto') {
      const policy = INTERVAL_SAFE_SPAN[intervalOverride];
      const span = en - s;
      if (span > policy.maxSpanMs || span < policy.minSpanMs) {
        setIntervalOverride('auto');
        showToast(
          `自定义跨度超出 ${policy.shortLabel} 单次安全范围，K 线周期已切回自动`
        );
      }
    }
    setPreset('custom');
    setWindowBounds({ startTime: s, endTime: en });
    setShowCustomPicker(false);
  };

  const handleForceRefresh = async () => {
    if (telemetry.paused) setSchedulerPaused(false);
    await clearBrowserCache();
    loadedFrameRef.current = null;
    const bounds = preset === 'custom' ? windowBounds : presetToWindow(preset);
    if (preset !== 'custom') setWindowBounds(bounds);
    else loadMarketData(bounds, precision, intervalOverride, universeConfig, true);
    showToast('已清理本地缓存，按安全限速重新拉取行情...');
  };

  const handleTogglePause = () => {
    const nextPaused = !telemetry.paused;
    setSchedulerPaused(nextPaused);
    if (nextPaused) {
      showToast('已暂停后台补拉，当前已加载合约仍可自由切片复盘');
    } else {
      showToast('已恢复补拉队列');
      // If loading had stopped due to cooldown and cooldown is over, resume backfill
      if (loadingStage === 'idle' && loadedAltCount < targetAltCount) {
        loadMarketData(windowBounds, precision, intervalOverride, universeConfig, false);
      }
    }
  };

  // Pure-frontend auto-snap (0 network requests)
  const handleAutoSwingSnap = useCallback(() => {
    const n = btcCandles.length;
    if (n < 10) return;
    let maxHigh = -Infinity;
    let maxIdx = 0;
    const peakLimit = Math.floor(n * 0.75);
    for (let i = 0; i <= peakLimit; i++) {
      if (btcCandles[i].high > maxHigh) {
        maxHigh = btcCandles[i].high;
        maxIdx = i;
      }
    }
    setSelection({
      startIdx: maxIdx,
      endIdx: n - 1,
      pivotMode: 'auto',
      manualPivotIdx: null,
    });
    showToast(`已自动对齐高点 ${formatShortDateTime(btcCandles[maxIdx].time)} 至今波段`);
  }, [btcCandles, showToast]);

  const handleSelectFullRange = useCallback(() => {
    if (btcCandles.length < 2) return;
    setSelection({
      startIdx: 0,
      endIdx: btcCandles.length - 1,
      pivotMode: 'auto',
      manualPivotIdx: null,
    });
  }, [btcCandles]);

  // --- REAL-TIME METRICS ENGINE (pure frontend, 0 requests on drag/slice/filter) ---
  const baseRegime = useMemo(
    () => resolveBtcRegime(btcCandles, selection),
    [btcCandles, selection]
  );

  const { allAnalyses, regime, skippedCount } = useMemo(() => {
    if (!baseRegime || btcCandles.length < 2) {
      return { allAnalyses: [] as CoinAnalysis[], regime: baseRegime, skippedCount: 0 };
    }
    const res = analyzeCoins(btcCandles, klineMap, universeMeta, baseRegime);
    return {
      allAnalyses: res.analyses,
      regime: res.regimeWithSecondary,
      skippedCount: res.skippedCount,
    };
  }, [btcCandles, klineMap, universeMeta, baseRegime]);

  const targetAltCount = useMemo(
    () => universeMeta.filter((m) => m.symbol !== 'BTCUSDT').length,
    [universeMeta]
  );

  const loadedAltCount = useMemo(() => {
    let count = 0;
    for (const m of universeMeta) {
      if (m.symbol !== 'BTCUSDT' && klineMap.has(m.symbol)) count++;
    }
    return count;
  }, [universeMeta, klineMap]);

  // Count matched contracts per Market Cap tier so user sees immediate scale
  const tierCounts = useMemo(() => {
    const out: Record<MarketCapTier, number> = { top50: 0, top100: 0, top200: 0, all: 0 };
    for (const tier of ['top50', 'top100', 'top200', 'all'] as MarketCapTier[]) {
      const list = filterUniverse(allMeta, { ...universeConfig, marketCapTier: tier });
      out[tier] = Math.max(0, list.length - 1); // exclude BTC
    }
    return out;
  }, [
    allMeta,
    universeConfig.minVolumeMillions,
    universeConfig.maxCoins,
    universeConfig.excludeGoldAndStable,
    universeConfig.includeTradFi,
  ]);

  // Available sectors sorted by frequency
  const sectorOptions = useMemo(() => {
    const counts = new Map<string, number>();
    for (const c of allAnalyses) {
      for (const s of c.sectors) {
        counts.set(s, (counts.get(s) || 0) + 1);
      }
    }
    return [...counts.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 10)
      .map(([name, count]) => ({ name, count }));
  }, [allAnalyses]);

  // Reset sector filter gracefully if current sector has 0 matches after tier change
  useEffect(() => {
    if (
      universeConfig.sectorFilter !== 'ALL' &&
      allAnalyses.length > 0 &&
      !allAnalyses.some((c) => c.sectors.includes(universeConfig.sectorFilter))
    ) {
      setUniverseConfig((u) => ({ ...u, sectorFilter: 'ALL' }));
    }
  }, [allAnalyses, universeConfig.sectorFilter]);

  const filteredAnalyses = useMemo(() => {
    if (universeConfig.sectorFilter === 'ALL') return allAnalyses;
    return allAnalyses.filter((c) => c.sectors.includes(universeConfig.sectorFilter));
  }, [allAnalyses, universeConfig.sectorFilter]);

  const boards = useMemo(() => {
    if (!regime || filteredAnalyses.length === 0) return [];
    return buildBoards(filteredAnalyses, regime, topN);
  }, [filteredAnalyses, regime, topN]);

  const selectedCoin = useMemo(
    () => (selectedSymbol ? allAnalyses.find((c) => c.symbol === selectedSymbol) || null : null),
    [selectedSymbol, allAnalyses]
  );

  const scopeLabel = useMemo(() => {
    const tierTxt = marketCapTierLabel(universeConfig.marketCapTier);
    return universeConfig.sectorFilter === 'ALL'
      ? tierTxt
      : `${tierTxt} · ${universeConfig.sectorFilter}`;
  }, [universeConfig.marketCapTier, universeConfig.sectorFilter]);

  // Market breadth & standout callout
  const breadth = useMemo(() => {
    if (filteredAnalyses.length === 0 || !regime) return null;
    const up = filteredAnalyses.filter((c) => c.fullReturn > 0).length;
    const beatBtc = filteredAnalyses.filter((c) => c.alphaFull > 0).length;
    const sortedFull = [...filteredAnalyses].sort((a, b) => a.fullReturn - b.fullReturn);
    const median = sortedFull[Math.floor(sortedFull.length / 2)]?.fullReturn ?? 0;

    let standouts = '';
    if (regime.regime === 'v-rebound') {
      const topReb = [...filteredAnalyses]
        .filter((c) => c.leg2Return !== null)
        .sort((a, b) => (b.leg2Return ?? -999) - (a.leg2Return ?? -999))
        .slice(0, 2);
      if (topReb.length > 0) {
        standouts = topReb
          .map((c) => `${c.displayName} 同段反弹 ${formatPct(c.leg2Return, false)}`)
          .join('，');
      }
    } else if (regime.regime === 'inv-v-pullback') {
      const topRes = [...filteredAnalyses]
        .filter((c) => c.leg2Return !== null)
        .sort((a, b) => (b.leg2Return ?? -999) - (a.leg2Return ?? -999))
        .slice(0, 2);
      if (topRes.length > 0) {
        standouts = topRes
          .map((c) => `${c.displayName} 回落段 ${formatPct(c.leg2Return)}`)
          .join('，');
      }
    } else {
      const top = [...filteredAnalyses].sort((a, b) => b.fullReturn - a.fullReturn).slice(0, 2);
      standouts = top.map((c) => `${c.displayName} ${formatPct(c.fullReturn)}`).join('，');
    }

    return {
      up,
      down: filteredAnalyses.length - up,
      beatPct: Math.round((beatBtc / filteredAnalyses.length) * 100),
      median,
      standouts,
    };
  }, [filteredAnalyses, regime]);

  const handleCopyShareLink = async () => {
    if (!regime || btcCandles.length < 2) return;
    const url = new URL(window.location.href);
    const sp = new URLSearchParams();
    sp.set('from', String(btcCandles[0].time));
    sp.set('to', String(btcCandles[btcCandles.length - 1].closeTime));
    sp.set('s', String(regime.startTime));
    sp.set('e', String(btcCandles[regime.endIdx].time));
    sp.set('cap', universeConfig.marketCapTier);
    if (intervalOverride !== 'auto') sp.set('iv', intervalOverride);
    if (selection.pivotMode !== 'auto') sp.set('pm', selection.pivotMode);
    if (selection.pivotMode === 'manual' && regime.pivotIdx !== null) {
      sp.set('p', String(btcCandles[regime.pivotIdx].time));
    }
    if (universeConfig.minVolumeMillions !== DEFAULT_MIN_VOL) {
      sp.set('vol', String(universeConfig.minVolumeMillions));
    }
    if (universeConfig.sectorFilter !== 'ALL') {
      sp.set('sec', universeConfig.sectorFilter);
    }
    if (viewTab !== 'boards') {
      sp.set('tab', viewTab);
    }
    url.search = sp.toString();
    try {
      await navigator.clipboard.writeText(url.toString());
      setLinkCopied(true);
      showToast('已复制当前 BTC 区间与市值范围分享链接');
      setTimeout(() => setLinkCopied(false), 1800);
    } catch {
      showToast('复制链接失败，请检查剪贴板权限');
    }
  };

  const handleCopySummary = async () => {
    if (!regime || boards.length === 0) return;
    const text = generateSummaryText(regime, boards, filteredAnalyses.length, scopeLabel);
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      showToast('已复制区间复盘简报');
      setTimeout(() => setCopied(false), 1800);
    } catch {
      showToast('复制失败，请检查浏览器剪贴板权限');
    }
  };

  const handleExportPng = () => {
    if (!regime || boards.length === 0 || btcCandles.length < 2) return;
    exportRegimePosterPng({
      btcCandles,
      regime,
      boards,
      coinCount: filteredAnalyses.length,
      intervalLabel: intervalLabelZh(activeInterval),
      minVolMillions: universeConfig.minVolumeMillions,
      scopeLabel,
      highlightSummary: breadth?.standouts || '',
    });
    showToast('已导出 2x 高清复盘长图 PNG');
  };

  const cooldownSecLeft = Math.max(0, Math.ceil((telemetry.cooldownUntil - nowTick) / 1000));
  const weightPct = Math.min(
    100,
    Math.round((telemetry.usedWeight1m / Math.max(1, telemetry.weightBudget)) * 100)
  );
  const canResumeBackfill =
    loadingStage !== 'idle' ||
    telemetry.paused ||
    (targetAltCount > 0 && loadedAltCount < targetAltCount);

  return (
    <>
      <div className="grid-overlay" aria-hidden="true" />
      <div className="app-shell">
        {/* MASTHEAD */}
        <header className="masthead">
          <div className="masthead-left">
            <div className="masthead-eyebrow">
              <span className="source-dot" />
              <span>// PROTOCOL: BTC_REGIME_RADAR</span>
              <span>|</span>
              <span>
                {regime
                  ? `${formatDateHeader(regime.startTime, regime.endTime)} / LOCAL_TIME`
                  : 'SYNCING_FEED'}
              </span>
              <span>|</span>
              <span>{apiModeLabel}</span>
            </div>
            <div className="masthead-title-wrap">
              <h1 className="masthead-title">
                {regime ? regime.headline : 'BTC 区间镜 · 强弱复盘台'}
              </h1>
              <span className="status-badge">
                {MARKET_CAP_TIERS.find((t) => t.id === universeConfig.marketCapTier)?.shortTag ||
                  'TOP_100'}
              </span>
            </div>
            <p className="masthead-sub">
              {filteredAnalyses.length > 0
                ? `${scopeLabel} · ${filteredAnalyses.length + 1} 个永续合约 · ${boards.length} 榜各 ${topN} 币 · 币安 USDT 永续`
                : '拖动下方 BTC 价格区间，零请求即时拆解全市场山寨抗跌度、反弹弹性与强弱分层'}
            </p>
          </div>

          <div className="masthead-controls">
            <div className="segmented-pill" role="group" aria-label="时间跨度">
              {PRESETS.map((p) => (
                <button
                  key={p.id}
                  type="button"
                  className={preset === p.id ? 'active' : ''}
                  onClick={() => handleSelectPreset(p.id)}
                >
                  {p.label}
                </button>
              ))}
              <button
                type="button"
                className={preset === 'custom' || showCustomPicker ? 'active' : ''}
                onClick={() => setShowCustomPicker((v) => !v)}
              >
                <Calendar size={12} style={{ verticalAlign: '-1px', marginRight: 3 }} />
                自定义
              </button>
            </div>

            <button
              type="button"
              className={`ghost-btn ${showSettings ? 'is-active' : ''}`}
              onClick={() => setShowSettings((v) => !v)}
            >
              <SlidersHorizontal size={13} />
              口径设置
            </button>

            <button
              type="button"
              className="ghost-btn"
              onClick={handleCopyShareLink}
              disabled={!regime}
              title="复制带有当前精确 BTC 区间、切分点与市值范围的分享链接"
            >
              {linkCopied ? <Check size={13} /> : <Link2 size={13} />}
              分享区间
            </button>

            <button
              type="button"
              className="ghost-btn"
              onClick={handleCopySummary}
              disabled={boards.length === 0}
            >
              {copied ? <Check size={13} /> : <Copy size={13} />}
              复制简报
            </button>

            <button
              type="button"
              className="primary-btn"
              onClick={handleExportPng}
              disabled={boards.length === 0}
            >
              <Download size={13} />
              导出长图
            </button>

            <button
              type="button"
              className="ghost-btn"
              onClick={handleForceRefresh}
              disabled={loadingStage !== 'idle' && !telemetry.paused}
              title="清空缓存并按安全限速拉取最新行情"
            >
              <RefreshCw size={13} className={loadingStage !== 'idle' && !telemetry.paused ? 'spin' : ''} />
            </button>
          </div>
        </header>

        {/* TELEMETRY / RATE-LIMIT GUARD STRIP */}
        <section className="telemetry-strip" aria-label="系统与 API 速率保护状态">
          <div className="telemetry-group">
            <span className="telemetry-tag">TELEMETRY //</span>
            <span className="telemetry-item">
              已加载{' '}
              <strong>
                {loadedAltCount}/{targetAltCount || progress.total}
              </strong>{' '}
              合约
            </span>
            <span className="telemetry-sep">|</span>
            <span className="telemetry-item">
              缓存命中 <strong>{telemetry.cacheHits}</strong>
            </span>
            <span className="telemetry-sep">|</span>
            <span className="telemetry-item">
              API 权重{' '}
              <strong
                className={
                  weightPct >= 85 ? 'txt-neg' : weightPct >= 65 ? 'txt-pivot' : 'txt-pos'
                }
              >
                {telemetry.usedWeight1m}/{telemetry.weightBudget}
              </strong>
            </span>
            <span className="telemetry-sep">|</span>
            <span className={`rate-pill rate-pill-${telemetry.rateState}`}>
              {telemetry.paused
                ? 'PAUSED // 已暂停补拉'
                : cooldownSecLeft > 0
                ? `COOLDOWN // 限流冷却 ${cooldownSecLeft}s`
                : telemetry.rateState === 'throttled'
                ? 'THROTTLED // 自适应降速'
                : 'RATE_OK // 限速保护就绪'}
            </span>
          </div>

          <div className="telemetry-group telemetry-right">
            <span className="telemetry-item telemetry-mcap" title="市值排名数据源（24H 本地持久化缓存 + 内置 Top200 兜底）">
              市值源: <strong>{marketCapSourceLabel(marketCapMeta)}</strong>
            </span>
            {progress.failed > 0 && (
              <span className="telemetry-item txt-neg">已跳过异常 {progress.failed}</span>
            )}
            {canResumeBackfill && (
              <button
                type="button"
                className={`telemetry-action-btn ${telemetry.paused ? 'is-paused' : ''}`}
                onClick={handleTogglePause}
              >
                {telemetry.paused || loadingStage === 'idle' ? (
                  <>
                    <Play size={11} /> 继续补拉
                  </>
                ) : (
                  <>
                    <Pause size={11} /> 暂停补拉
                  </>
                )}
              </button>
            )}
          </div>
        </section>

        {/* CUSTOM DATETIME PICKER */}
        {showCustomPicker && (
          <form className="popover-panel" onSubmit={handleApplyCustomRange}>
            <div className="field-group">
              <label htmlFor="custom-start">开始时间（本地）</label>
              <input
                id="custom-start"
                type="datetime-local"
                value={customStart}
                onChange={(e) => setCustomStart(e.target.value)}
              />
            </div>
            <div className="field-group">
              <label htmlFor="custom-end">结束时间（本地）</label>
              <input
                id="custom-end"
                type="datetime-local"
                value={customEnd}
                onChange={(e) => setCustomEnd(e.target.value)}
              />
            </div>
            <button type="submit" className="primary-btn">
              拉取该时间段行情
            </button>
            <button type="button" className="ghost-btn" onClick={() => setShowCustomPicker(false)}>
              收起
            </button>
          </form>
        )}

        {/* UNIVERSE & PRECISION SETTINGS */}
        {showSettings && (
          <div className="popover-panel">
            <div className="field-group">
              <label htmlFor="min-vol">24h 成交额门槛</label>
              <select
                id="min-vol"
                value={universeConfig.minVolumeMillions}
                onChange={(e) =>
                  setUniverseConfig((u) => ({ ...u, minVolumeMillions: Number(e.target.value) }))
                }
              >
                <option value={0}>不限（含低成交主流币）</option>
                <option value={5}>≥ $5M（推荐默认）</option>
                <option value={10}>≥ $10M</option>
                <option value={20}>≥ $20M</option>
                <option value={50}>≥ $50M</option>
                <option value={100}>≥ $100M（高流动）</option>
              </select>
            </div>

            <div className="field-group">
              <label htmlFor="max-coins">全部模式扫描上限</label>
              <select
                id="max-coins"
                value={universeConfig.maxCoins}
                disabled={universeConfig.marketCapTier !== 'all'}
                onChange={(e) =>
                  setUniverseConfig((u) => ({ ...u, maxCoins: Number(e.target.value) }))
                }
              >
                <option value={60}>Top 60</option>
                <option value={100}>Top 100</option>
                <option value={150}>Top 150（默认）</option>
                <option value={220}>Top 220（全活跃）</option>
              </select>
            </div>

            <div className="field-group">
              <label htmlFor="precision-mode">K 线采样精度</label>
              <select
                id="precision-mode"
                value={precision}
                disabled={intervalOverride !== 'auto'}
                title={
                  intervalOverride !== 'auto'
                    ? '当前已手动锁定 K 线周期，切回「自动」后生效'
                    : '自动周期模式下的采样密度'
                }
                onChange={(e) => setPrecision(e.target.value as PrecisionMode)}
              >
                <option value="auto">自动均衡（推荐）</option>
                <option value="fine">精细（更高频）</option>
                <option value="fast">极速（低延迟）</option>
              </select>
            </div>

            <div className="field-group">
              <label htmlFor="top-n">每榜展示条数</label>
              <select id="top-n" value={topN} onChange={(e) => setTopN(Number(e.target.value))}>
                <option value={10}>前 10 名</option>
                <option value={15}>前 15 名</option>
                <option value={20}>前 20 名</option>
              </select>
            </div>

            <label className="checkbox-label">
              <input
                type="checkbox"
                checked={universeConfig.excludeGoldAndStable}
                onChange={(e) =>
                  setUniverseConfig((u) => ({ ...u, excludeGoldAndStable: e.target.checked }))
                }
              />
              剔除黄金锚定 & 稳定币
            </label>

            <label className="checkbox-label">
              <input
                type="checkbox"
                checked={universeConfig.includeTradFi}
                onChange={(e) =>
                  setUniverseConfig((u) => ({ ...u, includeTradFi: e.target.checked }))
                }
              />
              纳入 TradFi 股指/大宗永续
            </label>
          </div>
        )}

        {/* LOADING / ERROR STATUS */}
        {errorMsg && (
          <div className="status-bar is-error">
            <span>{errorMsg}</span>
            <button
              type="button"
              className="ghost-btn"
              onClick={() =>
                loadMarketData(windowBounds, precision, intervalOverride, universeConfig, false)
              }
            >
              重试续传
            </button>
          </div>
        )}

        {loadingStage !== 'idle' && (
          <div className="status-bar">
            <span>
              {loadingStage === 'btc'
                ? 'SYNC // 正在获取币安永续列表、市值排名与 BTC 基准 K 线...'
                : telemetry.paused
                ? `PAUSED // 已暂停补拉（${progress.done} / ${progress.total}）`
                : `SYNC // 安全并发(4)同步 ${marketCapTierLabel(universeConfig.marketCapTier)} K 线（${progress.done} / ${progress.total}）${
                    progress.symbol ? ` · ${progress.symbol}` : ''
                  }`}
            </span>
            <div className="progress-track">
              <div
                className="progress-fill"
                style={{
                  width:
                    loadingStage === 'btc'
                      ? '12%'
                      : `${Math.max(
                          10,
                          Math.round((progress.done / Math.max(1, progress.total)) * 100)
                        )}%`,
                }}
              />
            </div>
          </div>
        )}

        {/* SIGNATURE HERO: INTERACTIVE BTC RANGE SLICER */}
        <BtcRangeChart
          candles={btcCandles}
          selection={selection}
          regime={regime}
          intervalLabel={intervalLabelZh(activeInterval)}
          activeInterval={activeInterval}
          intervalOverride={intervalOverride}
          onChangeInterval={handleChangeInterval}
          onChangeSelection={setSelection}
          onAutoSwingSnap={handleAutoSwingSnap}
          onSelectFullRange={handleSelectFullRange}
        />

        {/* REGIME CALLOUT STRIPS */}
        {regime && (
          <div className="callout-stack">
            <div
              className={`callout-primary ${
                regime.fullReturn < 0 && !regime.pivotTime ? 'is-down' : ''
              }`}
            >
              <span className="callout-main-text">{regime.subline}</span>
              {breadth?.standouts && <span className="callout-standouts">{breadth.standouts}</span>}
            </div>

            {regime.secondaryRebound && (
              <div className="callout-secondary">
                <div className="callout-sec-left">
                  <strong>只看二次回落后的反弹</strong>
                  <span>
                    {formatShortDateTime(regime.secondaryRebound.startTime)} ~{' '}
                    {formatShortDateTime(regime.secondaryRebound.endTime)}
                  </span>
                  <span>|</span>
                  <strong
                    className={regime.secondaryRebound.btcReturn >= 0 ? 'txt-pos' : 'txt-neg'}
                  >
                    BTC {formatPct(regime.secondaryRebound.btcReturn)}
                  </strong>
                </div>
                <div className="callout-sec-top5">
                  <span style={{ color: 'var(--ink-3)' }}>TOP 5</span>
                  {regime.secondaryRebound.top5.map((item) => (
                    <button
                      key={item.displayName}
                      type="button"
                      className="sec-coin-chip"
                      onClick={() => setSelectedSymbol(`${item.displayName}USDT`)}
                    >
                      {item.displayName}
                      <em>{formatPct(item.ret)}</em>
                    </button>
                  ))}
                </div>
              </div>
            )}

            {breadth && (
              <div className="breadth-strip">
                <div className="breadth-metrics">
                  <span>
                    区间宽度：<strong className="txt-pos">{breadth.up} 涨</strong> /{' '}
                    <strong className="txt-neg">{breadth.down} 跌</strong>
                  </span>
                  <span className="breadth-sep">|</span>
                  <span>
                    跑赢 BTC <strong>{breadth.beatPct}%</strong>
                  </span>
                  <span className="breadth-sep">|</span>
                  <span>
                    山寨中位{' '}
                    <strong className={breadth.median >= 0 ? 'txt-pos' : 'txt-neg'}>
                      {formatPct(breadth.median)}
                    </strong>
                  </span>
                </div>
                <span className="breadth-tip">
                  悬停标的跨榜联动高亮 · 点击标的查看 BTC 叠图 · 拖选区间零网络请求
                </span>
              </div>
            )}
          </div>
        )}

        {/* VIEW SWITCHER, MARKET CAP TIER FILTER & SECTOR FILTER */}
        <section className="filter-scaffold">
          <div className="view-toolbar">
            <div className="view-tabs" role="tablist">
              <button
                type="button"
                role="tab"
                aria-selected={viewTab === 'boards'}
                className={viewTab === 'boards' ? 'active' : ''}
                onClick={() => setViewTab('boards')}
              >
                <LayoutGrid size={14} />
                8 榜全景
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={viewTab === 'table'}
                className={viewTab === 'table' ? 'active' : ''}
                onClick={() => setViewTab('table')}
              >
                <Table2 size={14} />
                全市场矩阵 ({filteredAnalyses.length})
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={viewTab === 'scatter'}
                className={viewTab === 'scatter' ? 'active' : ''}
                onClick={() => setViewTab('scatter')}
              >
                <ScatterChart size={14} />
                象限散点图
              </button>
            </div>

            {/* MARKET CAP TIER SWITCHER */}
            <div className="mcap-tier-group" role="group" aria-label="主流币市值层级筛选">
              <span className="filter-label">市值层级</span>
              <div className="segmented-pill mcap-pill">
                {MARKET_CAP_TIERS.map((tier) => (
                  <button
                    key={tier.id}
                    type="button"
                    className={universeConfig.marketCapTier === tier.id ? 'active' : ''}
                    onClick={() =>
                      setUniverseConfig((u) => ({ ...u, marketCapTier: tier.id }))
                    }
                  >
                    <span>{tier.label}</span>
                    {allMeta.length > 0 && (
                      <em className="tier-count">({tierCounts[tier.id]})</em>
                    )}
                  </button>
                ))}
              </div>
            </div>
          </div>

          {/* SECTOR FILTER STRIP */}
          {sectorOptions.length > 0 && (
            <div className="sector-row">
              <span className="filter-label">板块叠加</span>
              <div className="sector-strip" aria-label="板块筛选">
                <button
                  type="button"
                  className={`sector-pill ${universeConfig.sectorFilter === 'ALL' ? 'active' : ''}`}
                  onClick={() => setUniverseConfig((u) => ({ ...u, sectorFilter: 'ALL' }))}
                >
                  全部 ({allAnalyses.length})
                </button>
                {sectorOptions.map((sec) => (
                  <button
                    key={sec.name}
                    type="button"
                    className={`sector-pill ${
                      universeConfig.sectorFilter === sec.name ? 'active' : ''
                    }`}
                    onClick={() => setUniverseConfig((u) => ({ ...u, sectorFilter: sec.name }))}
                  >
                    {sec.name} ({sec.count})
                  </button>
                ))}
              </div>
            </div>
          )}
        </section>

        {/* MAIN CONTENT VIEW */}
        {viewTab === 'boards' && (
          <main className="boards-grid">
            {boards.map((board, idx) => (
              <LeaderboardCard
                key={board.id}
                board={board}
                boardIndex={idx}
                hoveredSymbol={hoveredSymbol}
                selectedSymbol={selectedSymbol}
                onHoverSymbol={setHoveredSymbol}
                onSelectCoin={(c) => setSelectedSymbol(c.symbol)}
              />
            ))}
          </main>
        )}

        {viewTab === 'table' && regime && (
          <ScreenerTable
            analyses={filteredAnalyses}
            regime={regime}
            selectedSymbol={selectedSymbol}
            onSelectCoin={(c) => setSelectedSymbol(c.symbol)}
          />
        )}

        {viewTab === 'scatter' && regime && (
          <QuadrantScatter
            analyses={filteredAnalyses}
            regime={regime}
            onSelectCoin={(c) => setSelectedSymbol(c.symbol)}
          />
        )}

        {/* METHODOLOGY FOOTER */}
        <footer className="methodology-footer">
          <div>
            <strong>口径 //</strong>
            以 BTC 区间内拐点（默认自动识别低点/高点，也可在顶部 BTC 图手动拖动橙色切分线或切换单段模式）所在 K 线收盘切段；各行同期走势小图纵轴独立缩放。
          </div>
          <div>
            ¹ 相对 BTC 的涨跌幅差，单位为百分点（pp）。 ² 较所选区间起点开盘价的盘中最低成交价变动。 ³ 方向效率 = 净对数变动占逐段绝对对数变动之和，衡量单边走势流畅度。
          </div>
          <div>
            币安 USDT 永续公开行情（{intervalLabelZh(activeInterval)}）· 筛选范围：{scopeLabel} · 24h 滚动成交额 ≥ $
            {universeConfig.minVolumeMillions}M
            {universeConfig.excludeGoldAndStable ? ' · 剔除黄金锚定币与稳定币' : ''} · BTC 作基准，
            {filteredAnalyses.length} 个山寨币参与排名
            {skippedCount > 0 ? `（${skippedCount} 个区间数据不完整标的已自动略过）` : ''} · 同一币可跨榜
            {lastUpdated ? ` · 更新于 ${formatShortDateTime(lastUpdated, true)}` : ''}。
          </div>
        </footer>

        {/* COIN DETAIL OVERLAY DRAWER */}
        <CoinDrawer
          coin={selectedCoin}
          regime={regime}
          boards={boards}
          intervalLabel={intervalLabelZh(activeInterval)}
          onClose={() => setSelectedSymbol(null)}
        />

        {toast && <div className="toast-banner">{toast}</div>}
      </div>
    </>
  );
};

export default App;
