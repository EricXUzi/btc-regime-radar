import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Calendar,
  Check,
  Copy,
  Download,
  LayoutGrid,
  Link2,
  RefreshCw,
  ScatterChart,
  SlidersHorizontal,
  Table2,
} from 'lucide-react';
import {
  clearBrowserCache,
  fetchAllSymbolsMeta,
  fetchBatchKlines,
  fetchSymbolKlines,
  filterUniverse,
  getApiBase,
  intervalLabelZh,
  pickIntervalForSpan,
  presetToWindow,
  type PrecisionMode,
} from './lib/binance';
import { exportRegimePosterPng } from './lib/exportPoster';
import {
  formatDateHeader,
  formatPct,
  formatShortDateTime,
  toDateTimeLocalValue,
} from './lib/format';
import { analyzeCoins, buildBoards, generateSummaryText, resolveBtcRegime } from './lib/metrics';
import type {
  BinanceInterval,
  Candle,
  CoinAnalysis,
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

interface ParsedUrlState {
  preset: TimeframePreset;
  bounds: { startTime: number; endTime: number };
  selStartTime: number | null;
  selEndTime: number | null;
  pivotMode: SelectionState['pivotMode'];
  pivotTime: number | null;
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

  const preset: TimeframePreset = validCustom
    ? 'custom'
    : rawPreset && ['24h', '48h', '7d', '30d', '90d', '180d'].includes(rawPreset)
    ? rawPreset
    : '48h';

  const bounds = validCustom ? { startTime: from, endTime: to } : presetToWindow(preset);
  const sT = Number(sp.get('s') || 0);
  const eT = Number(sp.get('e') || 0);
  const pT = Number(sp.get('p') || 0);
  const rawPm = sp.get('pm') as SelectionState['pivotMode'] | null;
  const pivotMode: SelectionState['pivotMode'] =
    rawPm && ['auto', 'auto-low', 'auto-high', 'manual', 'single'].includes(rawPm)
      ? rawPm
      : 'auto';
  const rawVol = Number(sp.get('vol') || 20);
  const minVol = [5, 10, 20, 50, 100].includes(rawVol) ? rawVol : 20;
  const sector = sp.get('sec') || 'ALL';
  const rawTab = sp.get('tab') as ViewTab | null;
  const tab: ViewTab =
    rawTab && ['boards', 'table', 'scatter'].includes(rawTab) ? rawTab : 'boards';

  return {
    preset,
    bounds,
    selStartTime: sT > 1_500_000_000_000 ? sT : null,
    selEndTime: eT > 1_500_000_000_000 ? eT : null,
    pivotMode,
    pivotTime: pT > 1_500_000_000_000 ? pT : null,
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
  const [topN, setTopN] = useState<number>(10);
  const [universeConfig, setUniverseConfig] = useState<UniverseConfig>({
    minVolumeMillions: initState.minVol,
    maxCoins: 100,
    excludeGoldAndStable: true,
    includeTradFi: false,
    sectorFilter: initState.sector,
  });

  const [viewTab, setViewTab] = useState<ViewTab>(initState.tab);
  const [apiModeLabel, setApiModeLabel] = useState<string>('连接中...');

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
  const [progress, setProgress] = useState({ done: 0, total: 0, symbol: '' });
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [lastUpdated, setLastUpdated] = useState<number | null>(null);

  const [hoveredSymbol, setHoveredSymbol] = useState<string | null>(null);
  const [selectedSymbol, setSelectedSymbol] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [linkCopied, setLinkCopied] = useState(false);
  const [toast, setToast] = useState<string | null>(null);

  const abortRef = useRef<AbortController | null>(null);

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
      uConfig: UniverseConfig,
      forceFresh = false
    ) => {
      abortRef.current?.abort();
      const ctrl = new AbortController();
      abortRef.current = ctrl;

      setErrorMsg(null);
      setLoadingStage('btc');
      setProgress({ done: 0, total: 0, symbol: 'BTCUSDT' });

      try {
        const base = await getApiBase();
        setApiModeLabel(base.startsWith('/api') ? '本地缓存代理' : '币安公开行情直连');

        const spanMs = Math.max(3600_000, bounds.endTime - bounds.startTime);
        const interval = pickIntervalForSpan(spanMs, prec);
        setActiveInterval(interval);

        // Fetch universe metadata + BTC klines in parallel so BTC chart appears instantly!
        const [metaList, btc] = await Promise.all([
          fetchAllSymbolsMeta(forceFresh, ctrl.signal),
          fetchSymbolKlines('BTCUSDT', interval, bounds.startTime, bounds.endTime, ctrl.signal, forceFresh),
        ]);

        if (ctrl.signal.aborted) return;
        if (btc.length < 3) {
          throw new Error('所选时间段未返回足够的 BTC K 线数据，请调整起止时间。');
        }

        setAllMeta(metaList);
        setBtcCandles(btc);
        const pending = pendingUrlSelRef.current;
        if (pending) {
          pendingUrlSelRef.current = null;
          const sIdx = pending.s ? findClosestCandleIdx(btc, pending.s) : 0;
          const eIdx = pending.e ? findClosestCandleIdx(btc, pending.e) : btc.length - 1;
          const lo = Math.max(0, Math.min(sIdx, btc.length - 2));
          const hi = Math.max(lo + 1, Math.min(eIdx, btc.length - 1));
          const pIdx =
            pending.pm === 'manual' && pending.p
              ? Math.max(lo + 1, Math.min(hi - 1, findClosestCandleIdx(btc, pending.p)))
              : null;
          setSelection({
            startIdx: lo,
            endIdx: hi,
            pivotMode: pending.pm,
            manualPivotIdx: pIdx,
          });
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

        setLoadingStage('alts');
        setProgress({ done: 0, total: altSymbols.length, symbol: '' });

        const fetchedMap = await fetchBatchKlines(
          altSymbols,
          interval,
          btc[0].time,
          btc[btc.length - 1].closeTime,
          (done, total, sym) => {
            setProgress({ done, total, symbol: sym });
          },
          ctrl.signal,
          forceFresh,
          10
        );

        if (ctrl.signal.aborted) return;

        setKlineMap(fetchedMap);
        setLoadingStage('idle');
        setLastUpdated(Date.now());
      } catch (err) {
        if ((err as Error)?.name === 'AbortError') return;
        setLoadingStage('idle');
        setErrorMsg(
          `行情拉取失败：${err instanceof Error ? err.message : String(err)}。请检查网络连接或点击右上角刷新重试。`
        );
      }
    },
    []
  );

  // Trigger load whenever windowBounds, precision, or core universe filters change
  useEffect(() => {
    loadMarketData(windowBounds, precision, universeConfig, false);
    return () => {
      abortRef.current?.abort();
    };
  }, [
    windowBounds,
    precision,
    universeConfig.minVolumeMillions,
    universeConfig.maxCoins,
    universeConfig.excludeGoldAndStable,
    universeConfig.includeTradFi,
    loadMarketData,
  ]);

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
    setPreset('custom');
    setWindowBounds({ startTime: s, endTime: en });
    setShowCustomPicker(false);
  };

  const handleForceRefresh = async () => {
    await clearBrowserCache();
    const bounds = preset === 'custom' ? windowBounds : presetToWindow(preset);
    if (preset !== 'custom') setWindowBounds(bounds);
    else loadMarketData(bounds, precision, universeConfig, true);
    showToast('正在拉取最新币安永续行情...');
  };

  // Auto-snap selection to the strongest peak-to-trough-to-end swing in the loaded BTC data
  const handleAutoSwingSnap = useCallback(() => {
    const n = btcCandles.length;
    if (n < 10) return;
    let maxHigh = -Infinity;
    let maxIdx = 0;
    // Find major swing peak in first 75% of window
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

  // --- REAL-TIME METRICS ENGINE (recalculates in <15ms on every drag!) ---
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
    if (selection.pivotMode !== 'auto') sp.set('pm', selection.pivotMode);
    if (selection.pivotMode === 'manual' && regime.pivotIdx !== null) {
      sp.set('p', String(btcCandles[regime.pivotIdx].time));
    }
    if (universeConfig.minVolumeMillions !== 20) {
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
      showToast('已复制当前 BTC 区间分享链接');
      setTimeout(() => setLinkCopied(false), 1800);
    } catch {
      showToast('复制链接失败，请检查剪贴板权限');
    }
  };

  const handleCopySummary = async () => {
    if (!regime || boards.length === 0) return;
    const text = generateSummaryText(regime, boards, filteredAnalyses.length);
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
      highlightSummary: breadth?.standouts || '',
    });
    showToast('已导出 2x 高清复盘长图 PNG');
  };

  return (
    <div className="app-shell">
      {/* MASTHEAD */}
      <header className="masthead">
        <div>
          <div className="masthead-eyebrow">
            <span className="source-dot" />
            <span>
              {regime
                ? `${formatDateHeader(regime.startTime, regime.endTime)} / 本地时间`
                : 'BTC 区间镜 · 实时加载'}
            </span>
            <span>·</span>
            <span>{apiModeLabel}</span>
          </div>
          <h1 className="masthead-title">{regime ? regime.headline : 'BTC 区间山寨强弱复盘台'}</h1>
          <p className="masthead-sub">
            {filteredAnalyses.length > 0
              ? `${filteredAnalyses.length + 1} 个活跃永续合约 · ${boards.length} 类各 ${topN} 个币 · 币安 USDT 永续实时行情`
              : '拖动下方 BTC 价格区间，即时拆解全市场山寨抗跌度、反弹弹性与强弱分层'}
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
            title="复制带有当前精确 BTC 区间与切分点的分享链接"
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
            disabled={loadingStage !== 'idle'}
            title="强制刷新最新币安行情"
          >
            <RefreshCw size={13} className={loadingStage !== 'idle' ? 'spin' : ''} />
          </button>
        </div>
      </header>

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
              <option value={5}>≥ $5M</option>
              <option value={10}>≥ $10M</option>
              <option value={20}>≥ $20M（默认）</option>
              <option value={50}>≥ $50M</option>
              <option value={100}>≥ $100M（大市值）</option>
            </select>
          </div>

          <div className="field-group">
            <label htmlFor="max-coins">最大扫描币数</label>
            <select
              id="max-coins"
              value={universeConfig.maxCoins}
              onChange={(e) =>
                setUniverseConfig((u) => ({ ...u, maxCoins: Number(e.target.value) }))
              }
            >
              <option value={60}>Top 60</option>
              <option value={100}>Top 100（默认）</option>
              <option value={150}>Top 150</option>
              <option value={220}>Top 220（全活跃）</option>
            </select>
          </div>

          <div className="field-group">
            <label htmlFor="precision-mode">K 线采样精度</label>
            <select
              id="precision-mode"
              value={precision}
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
          <button type="button" className="ghost-btn" onClick={handleForceRefresh}>
            重试
          </button>
        </div>
      )}

      {loadingStage !== 'idle' && (
        <div className="status-bar">
          <span>
            {loadingStage === 'btc'
              ? '正在获取币安永续合约列表与 BTC 基准 K 线...'
              : `正在同步活跃永续合约 K 线（${progress.done} / ${progress.total}）${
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
                    : `${Math.max(12, Math.round((progress.done / Math.max(1, progress.total)) * 100))}%`,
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
        onChangeSelection={setSelection}
        onAutoSwingSnap={handleAutoSwingSnap}
        onSelectFullRange={handleSelectFullRange}
      />

      {/* REGIME CALLOUT STRIPS */}
      {regime && (
        <div className="callout-stack">
          <div className={`callout-primary ${regime.fullReturn < 0 && !regime.pivotTime ? 'is-down' : ''}`}>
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
                <strong className={regime.secondaryRebound.btcReturn >= 0 ? 'txt-pos' : 'txt-neg'}>
                  BTC {formatPct(regime.secondaryRebound.btcReturn)}
                </strong>
              </div>
              <div className="callout-sec-top5">
                <span style={{ color: 'var(--ink-3)' }}>前五</span>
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
                <span className="breadth-sep">·</span>
                <span>
                  跑赢 BTC <strong>{breadth.beatPct}%</strong>
                </span>
                <span className="breadth-sep">·</span>
                <span>
                  山寨中位{' '}
                  <strong className={breadth.median >= 0 ? 'txt-pos' : 'txt-neg'}>
                    {formatPct(breadth.median)}
                  </strong>
                </span>
              </div>
              <span className="breadth-tip">悬停任意标的自动跨榜高亮 · 点击标的查看与 BTC 叠图</span>
            </div>
          )}
        </div>
      )}

      {/* VIEW SWITCHER & SECTOR FILTER */}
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

        {sectorOptions.length > 0 && (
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
                className={`sector-pill ${universeConfig.sectorFilter === sec.name ? 'active' : ''}`}
                onClick={() => setUniverseConfig((u) => ({ ...u, sectorFilter: sec.name }))}
              >
                {sec.name} ({sec.count})
              </button>
            ))}
          </div>
        )}
      </div>

      {/* MAIN CONTENT VIEW */}
      {viewTab === 'boards' && (
        <main className="boards-grid">
          {boards.map((board) => (
            <LeaderboardCard
              key={board.id}
              board={board}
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
          <strong>口径</strong>
          以 BTC 区间内拐点（默认自动识别低点/高点，也可在顶部 BTC 图手动拖动橙色切分线或切换单段模式）所在 K 线收盘切段；各行同期走势小图纵轴独立缩放。
        </div>
        <div>
          ¹ 相对 BTC 的涨跌幅差，单位为百分点（pp）。 ² 较所选区间起点开盘价的盘中最低成交价变动。 ³ 方向效率 = 净对数变动占逐段绝对对数变动之和，衡量单边走势流畅度。
        </div>
        <div>
          币安 USDT 永续公开行情（{intervalLabelZh(activeInterval)}）· 24h 滚动成交额 ≥ ${universeConfig.minVolumeMillions}M
          {universeConfig.excludeGoldAndStable ? ' · 剔除黄金锚定币与稳定币' : ''} · BTC 作基准，{filteredAnalyses.length} 个山寨币参与排名
          {skippedCount > 0 ? `（${skippedCount} 个区间数据不完整标的已自动略过）` : ''} · 同一币可跨榜
          {lastUpdated ? ` · 更新于 ${formatShortDateTime(lastUpdated, true)}` : ''}。
        </div>
      </footer>

      {/* COIN DETAIL OVERLAY DRAWER */}
      <CoinDrawer
        coin={selectedCoin}
        regime={regime}
        boards={boards}
        onClose={() => setSelectedSymbol(null)}
      />

      {toast && <div className="toast-banner">{toast}</div>}
    </div>
  );
};

export default App;
