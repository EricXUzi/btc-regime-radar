import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { formatBtcPrice, formatDurationZh, formatPct, formatShortDateTime } from '../lib/format';
import type {
  BinanceInterval,
  BtcRegimeSummary,
  Candle,
  IntervalOverride,
  PivotMode,
  SelectionState,
} from '../lib/types';

interface BtcRangeChartProps {
  candles: Candle[];
  selection: SelectionState;
  regime: BtcRegimeSummary | null;
  intervalLabel: string;
  activeInterval: BinanceInterval;
  intervalOverride: IntervalOverride;
  onChangeInterval: (next: IntervalOverride) => void;
  onChangeSelection: (next: SelectionState) => void;
  onAutoSwingSnap: () => void;
  onSelectFullRange: () => void;
}

const INTERVAL_OPTIONS: { id: IntervalOverride; label: string; title: string }[] = [
  { id: 'auto', label: '自动', title: '按当前时间跨度自动匹配最佳 K 线周期' },
  { id: '15m', label: '15m', title: '锁定 15 分钟 K 线（单次拉取最多覆盖 10 天）' },
  { id: '1h', label: '1h', title: '锁定 1 小时 K 线（单次拉取最多覆盖 40 天）' },
  { id: '4h', label: '4h', title: '锁定 4 小时 K 线（单次拉取最多覆盖 160 天）' },
  { id: '1d', label: '1D', title: '锁定日线 K 线（至少覆盖 14 天）' },
];

type DragMode = 'none' | 'brush' | 'start' | 'end' | 'pivot' | 'pan';

const DEFAULT_HEIGHT = 400;
const MIN_HEIGHT = 260;
const MAX_HEIGHT = 680;
const HEIGHT_STORAGE_KEY = 'btc-regime-chart-height-v1';
const PAD = { top: 38, right: 118, bottom: 32, left: 16 };

function loadSavedHeight(): number {
  try {
    const raw = Number(localStorage.getItem(HEIGHT_STORAGE_KEY));
    if (Number.isFinite(raw) && raw >= MIN_HEIGHT && raw <= MAX_HEIGHT) return raw;
  } catch {
    // ignore
  }
  return DEFAULT_HEIGHT;
}

export const BtcRangeChart: React.FC<BtcRangeChartProps> = ({
  candles,
  selection,
  regime,
  intervalLabel,
  activeInterval,
  intervalOverride,
  onChangeInterval,
  onChangeSelection,
  onAutoSwingSnap,
  onSelectFullRange,
}) => {
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const svgRef = useRef<SVGSVGElement | null>(null);
  const [chartWidth, setChartWidth] = useState(960);
  const [chartHeight, setChartHeight] = useState<number>(loadSavedHeight);
  const [chartStyle, setChartStyle] = useState<'line' | 'candle'>('candle');
  const [fitYToSelection, setFitYToSelection] = useState(false);
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);
  const [dragMode, setDragMode] = useState<DragMode>('none');
  const [isResizingH, setIsResizingH] = useState(false);

  const dragOriginRef = useRef<{
    anchorIdx: number;
    origStart: number;
    origEnd: number;
  }>({ anchorIdx: 0, origStart: 0, origEnd: 0 });

  const resizeOriginRef = useRef<{ startY: number; origH: number }>({
    startY: 0,
    origH: DEFAULT_HEIGHT,
  });

  useEffect(() => {
    try {
      localStorage.setItem(HEIGHT_STORAGE_KEY, String(chartHeight));
    } catch {
      // ignore
    }
  }, [chartHeight]);

  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const ro = new ResizeObserver((entries) => {
      for (const entry of entries) {
        const w = Math.floor(entry.contentRect.width);
        if (w > 200) setChartWidth(w);
      }
    });
    ro.observe(el);
    setChartWidth(Math.max(320, Math.floor(el.getBoundingClientRect().width)));
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    if (!isResizingH) return;
    const onMove = (e: PointerEvent) => {
      const delta = e.clientY - resizeOriginRef.current.startY;
      const next = Math.max(MIN_HEIGHT, Math.min(MAX_HEIGHT, Math.round(resizeOriginRef.current.origH + delta)));
      setChartHeight(next);
    };
    const onUp = () => setIsResizingH(false);
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    return () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
  }, [isResizingH]);

  const innerW = Math.max(120, chartWidth - PAD.left - PAD.right);
  const innerH = chartHeight - PAD.top - PAD.bottom;
  const volZoneH = Math.round(innerH * 0.16);
  const pricePlotH = innerH - volZoneH - 8;
  const n = candles.length;

  const startIdx = regime ? regime.startIdx : Math.max(0, Math.min(selection.startIdx, Math.max(0, n - 2)));
  const endIdx = regime ? regime.endIdx : Math.max(startIdx + 1, Math.min(selection.endIdx, Math.max(0, n - 1)));
  const pivotIdx = regime ? regime.pivotIdx : null;

  const isSubSelection = n > 2 && (startIdx > 0 || endIdx < n - 1);

  const { minPrice, maxPrice, priceTicks, maxVol } = useMemo(() => {
    if (n === 0) return { minPrice: 0, maxPrice: 1, priceTicks: [] as number[], maxVol: 1 };
    const scanFrom = fitYToSelection && isSubSelection ? startIdx : 0;
    const scanTo = fitYToSelection && isSubSelection ? endIdx : n - 1;
    let lo = Infinity;
    let hi = -Infinity;
    let mVol = 0;
    for (let i = scanFrom; i <= scanTo; i++) {
      const c = candles[i];
      if (!c) continue;
      if (c.low < lo) lo = c.low;
      if (c.high > hi) hi = c.high;
    }
    for (let i = 0; i < n; i++) {
      if (candles[i].quoteVolume > mVol) mVol = candles[i].quoteVolume;
    }
    const span = Math.max(1, hi - lo);
    const paddedLo = lo - span * 0.04;
    const paddedHi = hi + span * 0.05;
    const ticks: number[] = [];
    const count = chartHeight >= 460 ? 7 : chartHeight >= 340 ? 6 : 4;
    for (let i = 0; i <= count; i++) {
      ticks.push(paddedLo + ((paddedHi - paddedLo) * i) / count);
    }
    return { minPrice: paddedLo, maxPrice: paddedHi, priceTicks: ticks, maxVol: Math.max(1, mVol) };
  }, [candles, n, fitYToSelection, isSubSelection, startIdx, endIdx, chartHeight]);

  const xOf = useCallback(
    (idx: number) => {
      if (n <= 1) return PAD.left;
      return PAD.left + (idx / (n - 1)) * innerW;
    },
    [n, innerW]
  );

  const yOf = useCallback(
    (price: number) => {
      const span = maxPrice - minPrice;
      if (span <= 1e-9) return PAD.top + pricePlotH / 2;
      return PAD.top + (1 - (price - minPrice) / span) * pricePlotH;
    },
    [minPrice, maxPrice, pricePlotH]
  );

  const clientXToIdx = useCallback(
    (clientX: number) => {
      if (!svgRef.current || n <= 1) return 0;
      const rect = svgRef.current.getBoundingClientRect();
      const relX = clientX - rect.left - PAD.left;
      const frac = Math.max(0, Math.min(1, relX / innerW));
      return Math.round(frac * (n - 1));
    },
    [n, innerW]
  );

  const startX = xOf(startIdx);
  const endX = xOf(endIdx);
  const pivotX = pivotIdx !== null ? xOf(pivotIdx) : null;

  const buildPath = useCallback(
    (from: number, to: number) => {
      if (n === 0 || to < from) return '';
      const parts: string[] = [];
      for (let i = from; i <= to; i++) {
        parts.push(`${i === from ? 'M' : 'L'}${xOf(i).toFixed(1)},${yOf(candles[i].close).toFixed(1)}`);
      }
      return parts.join(' ');
    },
    [candles, n, xOf, yOf]
  );

  const buildArea = useCallback(
    (from: number, to: number) => {
      const line = buildPath(from, to);
      if (!line) return '';
      const base = (PAD.top + pricePlotH).toFixed(1);
      return `${line} L${xOf(to).toFixed(1)},${base} L${xOf(from).toFixed(1)},${base} Z`;
    },
    [buildPath, pricePlotH, xOf]
  );

  const fullPath = useMemo(() => buildPath(0, n - 1), [buildPath, n]);

  const leg1End = pivotIdx !== null ? pivotIdx : endIdx;
  const leg1Line = useMemo(() => buildPath(startIdx, leg1End), [buildPath, startIdx, leg1End]);
  const leg1Area = useMemo(() => buildArea(startIdx, leg1End), [buildArea, startIdx, leg1End]);
  const leg2Line = useMemo(
    () => (pivotIdx !== null ? buildPath(pivotIdx, endIdx) : ''),
    [buildPath, pivotIdx, endIdx]
  );
  const leg2Area = useMemo(
    () => (pivotIdx !== null ? buildArea(pivotIdx, endIdx) : ''),
    [buildArea, pivotIdx, endIdx]
  );

  const leg1Positive = (regime?.leg1Return ?? 0) >= 0;
  const leg2Positive = (regime?.leg2Return ?? 0) >= 0;
  const leg1Color = leg1Positive ? '#007A3D' : '#C81E1E';
  const leg2Color = leg2Positive ? '#007A3D' : '#C81E1E';

  const handlePointerDown = (e: React.PointerEvent<SVGSVGElement>) => {
    if (n < 3) return;
    const svg = svgRef.current;
    if (!svg) return;
    svg.setPointerCapture(e.pointerId);

    const rect = svg.getBoundingClientRect();
    const px = e.clientX - rect.left;
    const py = e.clientY - rect.top;
    const idx = clientXToIdx(e.clientX);

    const nearPivot = pivotX !== null && Math.abs(px - pivotX) <= 11;
    const nearStart = Math.abs(px - startX) <= 10;
    const nearEnd = Math.abs(px - endX) <= 10;
    const inTopPanBar = py <= PAD.top + 18 && px > startX + 10 && px < endX - 10;

    if (nearPivot) {
      setDragMode('pivot');
    } else if (nearStart) {
      setDragMode('start');
    } else if (nearEnd) {
      setDragMode('end');
    } else if (inTopPanBar) {
      setDragMode('pan');
      dragOriginRef.current = { anchorIdx: idx, origStart: startIdx, origEnd: endIdx };
    } else {
      setDragMode('brush');
      dragOriginRef.current = { anchorIdx: idx, origStart: idx, origEnd: idx };
    }
  };

  const handlePointerMove = (e: React.PointerEvent<SVGSVGElement>) => {
    if (n < 2) return;
    const idx = clientXToIdx(e.clientX);
    setHoverIdx(idx);

    if (dragMode === 'none') return;

    if (dragMode === 'start') {
      const nextStart = Math.max(0, Math.min(idx, endIdx - 2));
      const nextManual =
        selection.pivotMode === 'manual' && selection.manualPivotIdx !== null
          ? Math.max(nextStart + 1, Math.min(endIdx - 1, selection.manualPivotIdx))
          : selection.manualPivotIdx;
      onChangeSelection({ ...selection, startIdx: nextStart, manualPivotIdx: nextManual });
    } else if (dragMode === 'end') {
      const nextEnd = Math.min(n - 1, Math.max(idx, startIdx + 2));
      const nextManual =
        selection.pivotMode === 'manual' && selection.manualPivotIdx !== null
          ? Math.max(startIdx + 1, Math.min(nextEnd - 1, selection.manualPivotIdx))
          : selection.manualPivotIdx;
      onChangeSelection({ ...selection, endIdx: nextEnd, manualPivotIdx: nextManual });
    } else if (dragMode === 'pivot') {
      const nextPivot = Math.max(startIdx + 1, Math.min(endIdx - 1, idx));
      onChangeSelection({
        ...selection,
        pivotMode: 'manual',
        manualPivotIdx: nextPivot,
      });
    } else if (dragMode === 'pan') {
      const { anchorIdx, origStart, origEnd } = dragOriginRef.current;
      const span = origEnd - origStart;
      const delta = idx - anchorIdx;
      let nextStart = origStart + delta;
      let nextEnd = origEnd + delta;
      if (nextStart < 0) {
        nextStart = 0;
        nextEnd = span;
      }
      if (nextEnd > n - 1) {
        nextEnd = n - 1;
        nextStart = Math.max(0, n - 1 - span);
      }
      const nextManual =
        selection.pivotMode === 'manual' && selection.manualPivotIdx !== null
          ? Math.max(nextStart + 1, Math.min(nextEnd - 1, selection.manualPivotIdx + (nextStart - startIdx)))
          : null;
      onChangeSelection({
        ...selection,
        startIdx: nextStart,
        endIdx: nextEnd,
        manualPivotIdx: nextManual,
      });
    } else if (dragMode === 'brush') {
      const a = dragOriginRef.current.anchorIdx;
      const lo = Math.min(a, idx);
      const hi = Math.max(a, idx);
      if (hi - lo >= 2) {
        onChangeSelection({
          startIdx: lo,
          endIdx: hi,
          pivotMode: selection.pivotMode === 'manual' ? 'auto' : selection.pivotMode,
          manualPivotIdx: null,
        });
      }
    }
  };

  const handlePointerUp = (e: React.PointerEvent<SVGSVGElement>) => {
    if (dragMode !== 'none') {
      try {
        svgRef.current?.releasePointerCapture(e.pointerId);
      } catch {
        // ignore
      }
      setDragMode('none');
    }
  };

  const timeTicks = useMemo(() => {
    if (n < 2) return [];
    const spanDays = (candles[n - 1].time - candles[0].time) / (24 * 3600 * 1000);
    const count = Math.min(6, Math.max(3, Math.floor(innerW / 150)));
    const out: { idx: number; label: string }[] = [];
    for (let i = 0; i <= count; i++) {
      const idx = Math.round(((n - 1) * i) / count);
      out.push({
        idx,
        label: formatShortDateTime(candles[idx].time, spanDays > 10),
      });
    }
    return out;
  }, [candles, n, innerW]);

  const hoverCandle = hoverIdx !== null && candles[hoverIdx] ? candles[hoverIdx] : null;
  const hoverRetFromStart =
    hoverCandle && regime && regime.startPrice > 0
      ? (hoverCandle.close - regime.startPrice) / regime.startPrice
      : null;

  const setPivotMode = (mode: PivotMode) => {
    if (mode === 'manual' && pivotIdx !== null) {
      onChangeSelection({ ...selection, pivotMode: 'manual', manualPivotIdx: pivotIdx });
    } else {
      onChangeSelection({ ...selection, pivotMode: mode, manualPivotIdx: null });
    }
  };

  // Prevent start/pivot/end labels from colliding visually
  const showPivotLabel =
    pivotX !== null && Math.abs(pivotX - startX) > 66 && Math.abs(endX - pivotX) > 66;
  const showStartEndSeparately = Math.abs(endX - startX) > 95;

  const cursorClass =
    dragMode === 'pan'
      ? 'cursor-grabbing'
      : dragMode !== 'none'
      ? 'cursor-ew-resize'
      : 'cursor-crosshair';

  return (
    <section className="btc-slicer-card" data-mod="SYS_BTC_SLICER">
      <div className="slicer-topbar">
        <div className="slicer-title-group">
          <span className="slicer-eyebrow" data-active-interval={activeInterval} data-candle-count={candles.length}>
            BTCUSDT 永续 · {intervalLabel}
            {candles.length > 0 ? ` · ${candles.length} 根` : ''}
            {intervalOverride !== 'auto' && <em className="interval-lock-tag">LOCKED</em>}
          </span>
          {regime && (
            <div className="slicer-price-strip">
              <span className="price-chip">
                <span className="chip-dot chip-dot-neutral" />
                起点 <strong>${formatBtcPrice(regime.startPrice)}</strong>
              </span>
              {regime.pivotPrice !== null && regime.leg2Return !== null ? (
                <>
                  <span className="price-arrow">→</span>
                  <span className={`price-chip ${regime.leg1Return >= 0 ? 'pos' : 'neg'}`}>
                    <span className="chip-dot chip-dot-pivot" />
                    {regime.regime === 'v-rebound' ? '低点' : '高点'}{' '}
                    <strong>${formatBtcPrice(regime.pivotPrice)}</strong>
                    <em>{formatPct(regime.leg1Return)}</em>
                  </span>
                  <span className="price-arrow">→</span>
                  <span className={`price-chip ${regime.leg2Return >= 0 ? 'pos' : 'neg'}`}>
                    终点 <strong>${formatBtcPrice(regime.endPrice)}</strong>
                    <em>{formatPct(regime.leg2Return)}</em>
                  </span>
                </>
              ) : (
                <>
                  <span className="price-arrow">→</span>
                  <span className={`price-chip ${regime.fullReturn >= 0 ? 'pos' : 'neg'}`}>
                    终点 <strong>${formatBtcPrice(regime.endPrice)}</strong>
                    <em>{formatPct(regime.fullReturn)}</em>
                  </span>
                </>
              )}
              <span className="price-meta-pill">
                振幅 {(regime.amplitude * 100).toFixed(1)}% ·{' '}
                {formatDurationZh(regime.endTime - regime.startTime)}
              </span>
            </div>
          )}
        </div>

        <div className="slicer-controls">
          <div className="segmented-pill interval-pill" role="group" aria-label="K 线周期">
            {INTERVAL_OPTIONS.map((opt) => {
              const isSelected = intervalOverride === opt.id;
              const isAutoMatched = intervalOverride === 'auto' && opt.id === activeInterval;
              return (
                <button
                  key={opt.id}
                  type="button"
                  data-interval-btn={opt.id}
                  className={isSelected ? 'active' : isAutoMatched ? 'is-auto-match' : ''}
                  onClick={() => onChangeInterval(opt.id)}
                  title={opt.title}
                >
                  {opt.label}
                </button>
              );
            })}
          </div>

          <div className="segmented-pill" role="group" aria-label="切段模式">
            <button
              type="button"
              className={selection.pivotMode === 'auto' ? 'active' : ''}
              onClick={() => setPivotMode('auto')}
              title="自动识别 V 型反转或倒 V 回落拐点"
            >
              自动识段
            </button>
            <button
              type="button"
              className={selection.pivotMode === 'auto-low' ? 'active' : ''}
              onClick={() => setPivotMode('auto-low')}
              title="强制以区间最低点切分为下跌段+反弹段"
            >
              按低点切
            </button>
            <button
              type="button"
              className={selection.pivotMode === 'auto-high' ? 'active' : ''}
              onClick={() => setPivotMode('auto-high')}
              title="强制以区间最高点切分为拉升段+回落段"
            >
              按高点切
            </button>
            <button
              type="button"
              className={selection.pivotMode === 'single' ? 'active' : ''}
              onClick={() => setPivotMode('single')}
              title="不切分，按单一段落整体排序"
            >
              单段
            </button>
          </div>

          <div className="segmented-pill" role="group" aria-label="图表形态">
            <button
              type="button"
              className={chartStyle === 'candle' ? 'active' : ''}
              onClick={() => setChartStyle('candle')}
            >
              K线
            </button>
            <button
              type="button"
              className={chartStyle === 'line' ? 'active' : ''}
              onClick={() => setChartStyle('line')}
            >
              折线
            </button>
          </div>

          <div className="segmented-pill" role="group" aria-label="图表高度">
            <button
              type="button"
              className={chartHeight <= 310 ? 'active' : ''}
              onClick={() => setChartHeight(280)}
              title="紧凑高度 280px"
            >
              紧凑
            </button>
            <button
              type="button"
              className={chartHeight > 310 && chartHeight <= 440 ? 'active' : ''}
              onClick={() => setChartHeight(400)}
              title="标准高度 400px"
            >
              标准
            </button>
            <button
              type="button"
              className={chartHeight > 440 ? 'active' : ''}
              onClick={() => setChartHeight(540)}
              title="放大高度 540px"
            >
              放大
            </button>
          </div>

          {isSubSelection && (
            <button
              type="button"
              className={`ghost-btn ${fitYToSelection ? 'is-active' : ''}`}
              onClick={() => setFitYToSelection((v) => !v)}
              title="纵轴仅按选中区间的最高/最低价自适应拉伸，更清晰观察细微波动"
            >
              {fitYToSelection ? '已放大纵轴' : '纵轴聚焦选区'}
            </button>
          )}

          <button type="button" className="ghost-btn" onClick={onAutoSwingSnap} title="自动框选当前视野内最具代表性的波段">
            自动框波段
          </button>
          <button type="button" className="ghost-btn" onClick={onSelectFullRange}>
            全选视野
          </button>
        </div>
      </div>

      <div className="slicer-canvas-wrap" ref={wrapRef}>
        {hoverCandle && (
          <div className="chart-hover-bar">
            <span>{formatShortDateTime(hoverCandle.time, true)}</span>
            <span>开 {formatBtcPrice(hoverCandle.open)}</span>
            <span>高 {formatBtcPrice(hoverCandle.high)}</span>
            <span>低 {formatBtcPrice(hoverCandle.low)}</span>
            <span>收 <strong>{formatBtcPrice(hoverCandle.close)}</strong></span>
            {hoverRetFromStart !== null && (
              <span className={hoverRetFromStart >= 0 ? 'txt-pos' : 'txt-neg'}>
                较起点 {formatPct(hoverRetFromStart)}
              </span>
            )}
          </div>
        )}

        <svg
          ref={svgRef}
          width={chartWidth}
          height={chartHeight}
          className={`btc-svg ${cursorClass}`}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          onPointerLeave={() => {
            setHoverIdx(null);
            if (dragMode !== 'none') setDragMode('none');
          }}
        >
          <defs>
            <linearGradient id="leg1-fill-pos" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="#007A3D" stopOpacity="0.14" />
              <stop offset="100%" stopColor="#007A3D" stopOpacity="0.02" />
            </linearGradient>
            <linearGradient id="leg1-fill-neg" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="#C81E1E" stopOpacity="0.14" />
              <stop offset="100%" stopColor="#C81E1E" stopOpacity="0.02" />
            </linearGradient>
            <linearGradient id="leg2-fill-pos" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="#007A3D" stopOpacity="0.14" />
              <stop offset="100%" stopColor="#007A3D" stopOpacity="0.02" />
            </linearGradient>
            <linearGradient id="leg2-fill-neg" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="#C81E1E" stopOpacity="0.14" />
              <stop offset="100%" stopColor="#C81E1E" stopOpacity="0.02" />
            </linearGradient>
            <clipPath id="btc-price-clip">
              <rect x={PAD.left} y={PAD.top} width={innerW} height={pricePlotH + 4} />
            </clipPath>
          </defs>

          {/* Horizontal price grid + dual Price / % vs Start labels */}
          {priceTicks.map((price, idx) => {
            const y = yOf(price);
            const pctFromStart =
              regime && regime.startPrice > 0
                ? (price - regime.startPrice) / regime.startPrice
                : null;
            return (
              <g key={idx}>
                <line
                  x1={PAD.left}
                  y1={y}
                  x2={chartWidth - PAD.right}
                  y2={y}
                  stroke="#E0E0E0"
                  strokeWidth="1"
                />
                <text
                  x={chartWidth - PAD.right + 12}
                  y={y + 3.5}
                  className="axis-label axis-price-strong"
                >
                  {formatBtcPrice(price)}
                </text>
                {pctFromStart !== null && (
                  <text
                    x={chartWidth - 6}
                    y={y + 3.5}
                    textAnchor="end"
                    className={`axis-pct-label ${
                      pctFromStart > 0.001
                        ? 'axis-pct-pos'
                        : pctFromStart < -0.001
                        ? 'axis-pct-neg'
                        : ''
                    }`}
                  >
                    {formatPct(pctFromStart, true, 1)}
                  </text>
                )}
              </g>
            );
          })}

          {/* Crisp divider between price plot and volume histogram */}
          <line
            x1={PAD.left}
            y1={PAD.top + pricePlotH + 4}
            x2={chartWidth - PAD.right}
            y2={PAD.top + pricePlotH + 4}
            stroke="#000000"
            strokeWidth="1"
            opacity="0.22"
          />

          {/* Selected zone shading */}
          {n > 1 && (
            <>
              <rect
                x={startX}
                y={PAD.top}
                width={Math.max(1, (pivotX ?? endX) - startX)}
                height={innerH}
                fill={leg1Positive ? 'rgba(0, 122, 61, 0.055)' : 'rgba(200, 30, 30, 0.05)'}
              />
              {pivotX !== null && (
                <rect
                  x={pivotX}
                  y={PAD.top}
                  width={Math.max(1, endX - pivotX)}
                  height={innerH}
                  fill={leg2Positive ? 'rgba(0, 122, 61, 0.06)' : 'rgba(200, 30, 30, 0.05)'}
                />
              )}

              {/* 0% Start-price horizontal reference line inside selection */}
              {regime && regime.startPrice >= minPrice && regime.startPrice <= maxPrice && (
                <line
                  x1={startX}
                  y1={yOf(regime.startPrice)}
                  x2={endX}
                  y2={yOf(regime.startPrice)}
                  stroke="#000000"
                  strokeWidth="1"
                  strokeDasharray="4 4"
                  opacity="0.45"
                />
              )}

              {/* Top pan grip bar */}
              <rect
                x={startX}
                y={PAD.top - 5}
                width={Math.max(2, endX - startX)}
                height={5}
                rx={0}
                fill="#000000"
                opacity="0.85"
                style={{ cursor: 'grab' }}
              />
            </>
          )}

          {/* Subtle volume bars in bottom zone */}
          <g>
            {candles.map((c, idx) => {
              const x = xOf(idx);
              const inSel = idx >= startIdx && idx <= endIdx;
              const up = c.close >= c.open;
              const h = Math.max(1, (c.quoteVolume / maxVol) * volZoneH);
              const barW = Math.max(1.2, Math.min(7, (innerW / Math.max(1, n)) * 0.65));
              return (
                <rect
                  key={`v-${c.time}`}
                  x={x - barW / 2}
                  y={PAD.top + innerH - h}
                  width={barW}
                  height={h}
                  fill={up ? '#007A3D' : '#C81E1E'}
                  opacity={inSel ? 0.28 : 0.08}
                />
              );
            })}
          </g>

          {/* Price series (clipped cleanly to price plot area) */}
          <g clipPath="url(#btc-price-clip)">
            {chartStyle === 'line' ? (
              <>
                <path
                  d={fullPath}
                  fill="none"
                  stroke="#999999"
                  strokeWidth="1.3"
                  opacity="0.55"
                />
                {leg1Area && (
                  <path
                    d={leg1Area}
                    fill={leg1Positive ? 'url(#leg1-fill-pos)' : 'url(#leg1-fill-neg)'}
                  />
                )}
                {leg1Line && (
                  <path
                    d={leg1Line}
                    fill="none"
                    stroke={leg1Color}
                    strokeWidth="2.2"
                    strokeLinejoin="miter"
                  />
                )}
                {leg2Area && (
                  <path
                    d={leg2Area}
                    fill={leg2Positive ? 'url(#leg2-fill-pos)' : 'url(#leg2-fill-neg)'}
                  />
                )}
                {leg2Line && (
                  <path
                    d={leg2Line}
                    fill="none"
                    stroke={leg2Color}
                    strokeWidth="2.2"
                    strokeLinejoin="miter"
                  />
                )}
              </>
            ) : (
              <g>
                {candles.map((c, idx) => {
                  const x = xOf(idx);
                  const inSel = idx >= startIdx && idx <= endIdx;
                  const up = c.close >= c.open;
                  const col = up ? '#007A3D' : '#C81E1E';
                  const bodyTop = yOf(Math.max(c.open, c.close));
                  const bodyBot = yOf(Math.min(c.open, c.close));
                  const barW = Math.max(1.5, Math.min(9, (innerW / Math.max(1, n)) * 0.72));
                  return (
                    <g key={c.time} opacity={inSel ? 1 : 0.24}>
                      <line
                        x1={x}
                        y1={yOf(c.high)}
                        x2={x}
                        y2={yOf(c.low)}
                        stroke={col}
                        strokeWidth="1.2"
                      />
                      <rect
                        x={x - barW / 2}
                        y={bodyTop}
                        width={barW}
                        height={Math.max(1.5, bodyBot - bodyTop)}
                        fill={col}
                      />
                    </g>
                  );
                })}
              </g>
            )}
          </g>

          {/* Range High / Low floating markers inside selection */}
          {regime && n > 1 && (
            <g pointerEvents="none">
              <text
                x={PAD.left + 6}
                y={PAD.top + 13}
                className="range-extreme-tag"
              >
                区间高 ${formatBtcPrice(regime.rangeHigh)} · 区间低 ${formatBtcPrice(regime.rangeLow)} · 振幅{' '}
                {(regime.amplitude * 100).toFixed(2)}%
              </text>
            </g>
          )}

          {/* Hover guide */}
          {hoverIdx !== null && candles[hoverIdx] && (
            <g pointerEvents="none">
              <line
                x1={xOf(hoverIdx)}
                y1={PAD.top}
                x2={xOf(hoverIdx)}
                y2={PAD.top + innerH}
                stroke="#000000"
                strokeWidth="1"
                strokeDasharray="3 3"
                opacity="0.6"
              />
              <line
                x1={PAD.left}
                y1={yOf(candles[hoverIdx].close)}
                x2={chartWidth - PAD.right}
                y2={yOf(candles[hoverIdx].close)}
                stroke="#000000"
                strokeWidth="1"
                strokeDasharray="3 3"
                opacity="0.4"
              />
              <rect
                x={xOf(hoverIdx) - 4}
                y={yOf(candles[hoverIdx].close) - 4}
                width="8"
                height="8"
                fill="#000000"
                stroke="#FFFFFF"
                strokeWidth="1.5"
              />
            </g>
          )}

          {/* Start handle */}
          {n > 1 && (
            <g className="handle-group">
              <line
                x1={startX}
                y1={PAD.top - 4}
                x2={startX}
                y2={PAD.top + innerH}
                stroke="#000000"
                strokeWidth="2"
              />
              <rect
                x={startX - 4.5}
                y={PAD.top + pricePlotH / 2 - 16}
                width={9}
                height={32}
                rx={0}
                fill="#FFFFFF"
                stroke="#000000"
                strokeWidth="2"
              />
              <line
                x1={startX}
                y1={PAD.top + pricePlotH / 2 - 7}
                x2={startX}
                y2={PAD.top + pricePlotH / 2 + 7}
                stroke="#000000"
                strokeWidth="1.5"
              />
              <rect
                x={startX - 4}
                y={yOf(candles[startIdx].open) - 4}
                width="8"
                height="8"
                fill="#000000"
                stroke="#FFFFFF"
                strokeWidth="1.4"
              />
              {showStartEndSeparately && (
                <text
                  x={Math.max(PAD.left + 2, Math.min(startX + 6, chartWidth - PAD.right - 74))}
                  y={PAD.top - 14}
                  className="point-label"
                >
                  起 {formatBtcPrice(candles[startIdx].open)}
                </text>
              )}
            </g>
          )}

          {/* Pivot draggable handle */}
          {pivotX !== null && pivotIdx !== null && candles[pivotIdx] && (
            <g className="handle-group">
              <line
                x1={pivotX}
                y1={PAD.top - 4}
                x2={pivotX}
                y2={PAD.top + innerH}
                stroke="#D9480F"
                strokeWidth="2"
                strokeDasharray="4 3"
              />
              <polygon
                points={`${pivotX},${PAD.top - 10} ${pivotX + 6},${PAD.top - 3} ${pivotX},${PAD.top + 4} ${pivotX - 6},${PAD.top - 3}`}
                fill="#D9480F"
                stroke="#000000"
                strokeWidth="1.2"
              />
              <rect
                x={pivotX - 4.5}
                y={yOf(candles[pivotIdx].close) - 4.5}
                width="9"
                height="9"
                fill="#D9480F"
                stroke="#000000"
                strokeWidth="1.4"
              />
              {showPivotLabel && (
                <text
                  x={pivotX}
                  y={PAD.top - 16}
                  textAnchor="middle"
                  className="point-label point-label-pivot"
                >
                  {selection.pivotMode === 'manual'
                    ? '切点'
                    : regime?.regime === 'v-rebound'
                    ? '低点'
                    : '高点'}{' '}
                  {formatBtcPrice(candles[pivotIdx].close)}
                </text>
              )}
            </g>
          )}

          {/* End handle */}
          {n > 1 && (
            <g className="handle-group">
              <line
                x1={endX}
                y1={PAD.top - 4}
                x2={endX}
                y2={PAD.top + innerH}
                stroke="#000000"
                strokeWidth="2"
              />
              <rect
                x={endX - 4.5}
                y={PAD.top + pricePlotH / 2 - 16}
                width={9}
                height={32}
                rx={0}
                fill="#FFFFFF"
                stroke="#000000"
                strokeWidth="2"
              />
              <line
                x1={endX}
                y1={PAD.top + pricePlotH / 2 - 7}
                x2={endX}
                y2={PAD.top + pricePlotH / 2 + 7}
                stroke="#000000"
                strokeWidth="1.5"
              />
              <rect
                x={endX - 4}
                y={yOf(candles[endIdx].close) - 4}
                width="8"
                height="8"
                fill="#000000"
                stroke="#FFFFFF"
                strokeWidth="1.4"
              />
              {showStartEndSeparately && (
                <text
                  x={Math.min(chartWidth - PAD.right - 4, Math.max(endX - 6, PAD.left + 74))}
                  y={PAD.top - 14}
                  textAnchor="end"
                  className="point-label"
                >
                  终 {formatBtcPrice(candles[endIdx].close)}
                </text>
              )}
            </g>
          )}

          {/* Time axis labels */}
          {timeTicks.map((t) => (
            <text
              key={t.idx}
              x={xOf(t.idx)}
              y={chartHeight - 9}
              textAnchor={t.idx === 0 ? 'start' : t.idx === n - 1 ? 'end' : 'middle'}
              className="axis-label"
            >
              {t.label}
            </text>
          ))}
        </svg>

        {/* Bottom tactile height-resize bar */}
        <div
          className={`chart-resize-bar ${isResizingH ? 'is-dragging' : ''}`}
          title="上下拖动自由调整 K 线图高度"
          onPointerDown={(e) => {
            e.preventDefault();
            resizeOriginRef.current = { startY: e.clientY, origH: chartHeight };
            setIsResizingH(true);
          }}
        >
          <span className="resize-pill" />
          <span className="resize-label">拖动调整高度（{chartHeight}px）</span>
        </div>

        <div className="slicer-hint-bar">
          <span>操作提示：直接鼠标拖选任意 BTC 区间；拖动左右把手微调起止点；拖动橙色菱形线自定义跌/涨切分点；拖动底部细条可自由拉高 K 线图。</span>
          {selection.pivotMode === 'manual' && (
            <button type="button" className="link-reset-btn" onClick={() => setPivotMode('auto')}>
              恢复自动拐点
            </button>
          )}
        </div>
      </div>
    </section>
  );
};
