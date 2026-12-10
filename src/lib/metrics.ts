import { formatBtcPrice, formatCompactTime, formatPct, formatRangeLabel } from './format';
import type {
  BoardColumn,
  BoardRow,
  BoardSpec,
  BtcRegimeSummary,
  Candle,
  CoinAnalysis,
  RegimeType,
  SelectionState,
  SymbolMeta,
} from './types';

function downsampleExtrema(values: number[], targetLen = 44): number[] {
  const n = values.length;
  if (n <= targetLen) return values.slice();
  const out: number[] = [];
  const step = (n - 1) / (targetLen - 1);
  for (let i = 0; i < targetLen; i++) {
    const start = Math.floor(i * step);
    const end = Math.min(n - 1, Math.ceil((i + 1) * step));
    if (i === 0) {
      out.push(values[0]);
      continue;
    }
    if (i === targetLen - 1) {
      out.push(values[n - 1]);
      continue;
    }
    // Preserve midpoint or strongest local deviation
    const mid = values[Math.round(i * step)];
    let best = mid;
    let maxDev = 0;
    const prev = out[out.length - 1];
    for (let j = start; j <= end; j++) {
      const dev = Math.abs(values[j] - prev);
      if (dev > maxDev) {
        maxDev = dev;
        best = values[j];
      }
    }
    out.push(best);
  }
  return out;
}

function calcMaxDrawdown(series: number[], baselineOpen: number): number {
  let peak = baselineOpen;
  let maxDd = 0;
  for (let i = 0; i < series.length; i++) {
    const v = series[i];
    if (v > peak) peak = v;
    const dd = (v - peak) / peak;
    if (dd < maxDd) maxDd = dd;
  }
  return maxDd;
}

function calcMaxRebound(series: number[]): number {
  if (series.length < 2) return 0;
  let trough = series[0];
  let maxReb = 0;
  for (let i = 1; i < series.length; i++) {
    const v = series[i];
    if (v < trough) {
      trough = v;
    } else if (trough > 0) {
      const reb = (v - trough) / trough;
      if (reb > maxReb) maxReb = reb;
    }
  }
  return maxReb;
}

/**
 * Directional efficiency (matches reference footnote 3):
 * |ln(P_end / P_start)| / sum(|ln(P_t / P_{t-1})|)
 * Resamples dense legs down to ~45 steps so 1m/5m microstructure noise does not wash out trend clarity.
 */
function calcDirectionalEfficiency(closes: number[], startOpen: number): number {
  if (closes.length < 2 || startOpen <= 0) return 0;
  const points: number[] = [startOpen];
  const n = closes.length;
  const maxSteps = 52;
  if (n <= maxSteps) {
    for (let i = 0; i < n; i++) points.push(closes[i]);
  } else {
    const stride = n / maxSteps;
    for (let k = 1; k <= maxSteps; k++) {
      const idx = Math.min(n - 1, Math.round(k * stride) - 1);
      points.push(closes[idx]);
    }
    if (points[points.length - 1] !== closes[n - 1]) {
      points[points.length - 1] = closes[n - 1];
    }
  }

  const net = Math.abs(Math.log(points[points.length - 1] / points[0]));
  let totalPath = 0;
  for (let i = 1; i < points.length; i++) {
    if (points[i] > 0 && points[i - 1] > 0) {
      totalPath += Math.abs(Math.log(points[i] / points[i - 1]));
    }
  }
  if (totalPath <= 1e-12) return 0;
  return Math.min(1, net / totalPath);
}

function calcBeta(altCloses: number[], btcCloses: number[]): number {
  const n = Math.min(altCloses.length, btcCloses.length);
  if (n < 5) return 1;
  const altRets: number[] = [];
  const btcRets: number[] = [];
  for (let i = 1; i < n; i++) {
    if (altCloses[i - 1] > 0 && btcCloses[i - 1] > 0) {
      altRets.push((altCloses[i] - altCloses[i - 1]) / altCloses[i - 1]);
      btcRets.push((btcCloses[i] - btcCloses[i - 1]) / btcCloses[i - 1]);
    }
  }
  const m = altRets.length;
  if (m < 4) return 1;
  let meanA = 0;
  let meanB = 0;
  for (let i = 0; i < m; i++) {
    meanA += altRets[i];
    meanB += btcRets[i];
  }
  meanA /= m;
  meanB /= m;
  let cov = 0;
  let varB = 0;
  for (let i = 0; i < m; i++) {
    const da = altRets[i] - meanA;
    const db = btcRets[i] - meanB;
    cov += da * db;
    varB += db * db;
  }
  if (varB <= 1e-12) return 1;
  return cov / varB;
}

export function resolveBtcRegime(
  btcCandles: Candle[],
  selection: SelectionState
): BtcRegimeSummary | null {
  if (btcCandles.length < 2) return null;

  const startIdx = Math.max(0, Math.min(selection.startIdx, btcCandles.length - 2));
  const endIdx = Math.max(startIdx + 1, Math.min(selection.endIdx, btcCandles.length - 1));
  const len = endIdx - startIdx + 1;

  let minIdx = startIdx;
  let minLow = Infinity;
  let maxIdx = startIdx;
  let maxHigh = -Infinity;

  for (let i = startIdx; i <= endIdx; i++) {
    const c = btcCandles[i];
    if (c.low < minLow) {
      minLow = c.low;
      minIdx = i;
    }
    if (c.high > maxHigh) {
      maxHigh = c.high;
      maxIdx = i;
    }
  }

  const startOpen = btcCandles[startIdx].open;
  const endClose = btcCandles[endIdx].close;
  const fullReturn = (endClose - startOpen) / startOpen;
  const amplitude = minLow > 0 ? (maxHigh - minLow) / minLow : 0;

  const edgeMargin = Math.max(1, Math.floor(len * 0.04));
  const canUseMin = minIdx > startIdx + edgeMargin && minIdx < endIdx - edgeMargin;
  const canUseMax = maxIdx > startIdx + edgeMargin && maxIdx < endIdx - edgeMargin;

  let pivotIdx: number | null = null;
  let regime: RegimeType;

  if (selection.pivotMode === 'single') {
    pivotIdx = null;
    regime = fullReturn < 0 ? 'single-down' : 'single-up';
  } else if (selection.pivotMode === 'manual' && selection.manualPivotIdx !== null) {
    const clamped = Math.max(startIdx + 1, Math.min(endIdx - 1, selection.manualPivotIdx));
    pivotIdx = clamped;
    const leg1 = (btcCandles[clamped].close - startOpen) / startOpen;
    const leg2 = (endClose - btcCandles[clamped].close) / btcCandles[clamped].close;
    if (leg1 <= 0 && leg2 >= 0) regime = 'v-rebound';
    else if (leg1 >= 0 && leg2 <= 0) regime = 'inv-v-pullback';
    else regime = leg1 < 0 ? 'v-rebound' : 'inv-v-pullback';
  } else if (selection.pivotMode === 'auto-low') {
    if (minIdx > startIdx && minIdx < endIdx) {
      pivotIdx = minIdx;
      regime = 'v-rebound';
    } else {
      pivotIdx = null;
      regime = fullReturn < 0 ? 'single-down' : 'single-up';
    }
  } else if (selection.pivotMode === 'auto-high') {
    if (maxIdx > startIdx && maxIdx < endIdx) {
      pivotIdx = maxIdx;
      regime = 'inv-v-pullback';
    } else {
      pivotIdx = null;
      regime = fullReturn < 0 ? 'single-down' : 'single-up';
    }
  } else {
    // 'auto' mode: detect strongest V-rebound vs inverse-V pullback
    const dropLeg = canUseMin ? (btcCandles[minIdx].close - startOpen) / startOpen : 0;
    const rebLeg = canUseMin ? (endClose - btcCandles[minIdx].close) / btcCandles[minIdx].close : 0;
    const vScore = canUseMin && dropLeg < -0.005 && rebLeg > 0.004 ? Math.abs(dropLeg) + rebLeg : 0;

    const rallyLeg = canUseMax ? (btcCandles[maxIdx].close - startOpen) / startOpen : 0;
    const pullLeg = canUseMax ? (endClose - btcCandles[maxIdx].close) / btcCandles[maxIdx].close : 0;
    const invScore = canUseMax && rallyLeg > 0.005 && pullLeg < -0.004 ? rallyLeg + Math.abs(pullLeg) : 0;

    if (vScore > 0 && vScore >= invScore) {
      pivotIdx = minIdx;
      regime = 'v-rebound';
    } else if (invScore > 0) {
      pivotIdx = maxIdx;
      regime = 'inv-v-pullback';
    } else {
      pivotIdx = null;
      regime = fullReturn < 0 ? 'single-down' : 'single-up';
    }
  }

  const pivotPrice = pivotIdx !== null ? btcCandles[pivotIdx].close : null;
  const pivotTime = pivotIdx !== null ? btcCandles[pivotIdx].closeTime : null;
  const leg1Return = pivotPrice !== null ? (pivotPrice - startOpen) / startOpen : fullReturn;
  const leg2Return =
    pivotPrice !== null && pivotPrice > 0 ? (endClose - pivotPrice) / pivotPrice : null;

  let headline = 'BTC 区间山寨强弱复盘';
  let subline = '';
  if (regime === 'v-rebound' && pivotPrice !== null && leg2Return !== null) {
    headline = 'BTC 跌后的反弹';
    subline = `BTC 先跌 ${(Math.abs(leg1Return) * 100).toFixed(2)}%（${formatBtcPrice(startOpen)} → ${formatBtcPrice(pivotPrice)}），随后从低点回升 ${(leg2Return * 100).toFixed(2)}%（→ ${formatBtcPrice(endClose)}）。`;
  } else if (regime === 'inv-v-pullback' && pivotPrice !== null && leg2Return !== null) {
    headline = 'BTC 冲高后的回落';
    subline = `BTC 先涨 ${(leg1Return * 100).toFixed(2)}%（${formatBtcPrice(startOpen)} → ${formatBtcPrice(pivotPrice)}），随后从高点回落 ${(Math.abs(leg2Return) * 100).toFixed(2)}%（→ ${formatBtcPrice(endClose)}）。`;
  } else if (regime === 'single-down') {
    headline = 'BTC 单边下跌区间';
    subline = `BTC 全段下跌 ${(Math.abs(fullReturn) * 100).toFixed(2)}%（${formatBtcPrice(startOpen)} → ${formatBtcPrice(endClose)}），区间振幅 ${(amplitude * 100).toFixed(2)}%。`;
  } else {
    headline = 'BTC 单边拉升区间';
    subline = `BTC 全段上涨 ${(fullReturn * 100).toFixed(2)}%（${formatBtcPrice(startOpen)} → ${formatBtcPrice(endClose)}），区间振幅 ${(amplitude * 100).toFixed(2)}%。`;
  }

  return {
    regime,
    startIdx,
    endIdx,
    pivotIdx,
    startTime: btcCandles[startIdx].time,
    pivotTime,
    endTime: btcCandles[endIdx].closeTime,
    startPrice: startOpen,
    pivotPrice,
    endPrice: endClose,
    rangeHigh: maxHigh,
    rangeHighTime: btcCandles[maxIdx].time,
    rangeLow: minLow,
    rangeLowTime: btcCandles[minIdx].time,
    fullReturn,
    leg1Return,
    leg2Return,
    amplitude,
    headline,
    subline,
    secondaryRebound: null,
  };
}

export function analyzeCoins(
  btcCandles: Candle[],
  klineMap: Map<string, Candle[]>,
  universeMeta: SymbolMeta[],
  regime: BtcRegimeSummary
): { analyses: CoinAnalysis[]; regimeWithSecondary: BtcRegimeSummary; skippedCount: number } {
  const { startIdx, endIdx, pivotIdx } = regime;
  const sliceBtc = btcCandles.slice(startIdx, endIdx + 1);
  const n = sliceBtc.length;
  const relPivot = pivotIdx !== null ? pivotIdx - startIdx : null;
  const btcTimes = sliceBtc.map((c) => c.time);
  const btcCloses = sliceBtc.map((c) => c.close);

  const analyses: CoinAnalysis[] = [];
  let skippedCount = 0;

  // Optionally detect a secondary local dip inside Leg 2 for V-rebound (like "只看早盘回落后的反弹")
  let secondaryStartRel: number | null = null;
  if (regime.regime === 'v-rebound' && relPivot !== null && n - relPivot >= 18) {
    let bestDrop = 0;
    let bestDipIdx = -1;
    let runningPeak = sliceBtc[relPivot].close;
    // Search middle 20%..80% of Leg 2 for a meaningful local pullback before final rally
    const sFrom = relPivot + Math.floor((n - relPivot) * 0.22);
    const sTo = relPivot + Math.floor((n - relPivot) * 0.82);
    for (let i = relPivot + 1; i <= sTo; i++) {
      if (sliceBtc[i].close > runningPeak) runningPeak = sliceBtc[i].close;
      if (i >= sFrom) {
        const pull = (sliceBtc[i].close - runningPeak) / runningPeak;
        const rallyAfter = (sliceBtc[n - 1].close - sliceBtc[i].close) / sliceBtc[i].close;
        if (pull < -0.01 && rallyAfter > 0.015 && Math.abs(pull) > bestDrop) {
          bestDrop = Math.abs(pull);
          bestDipIdx = i;
        }
      }
    }
    if (bestDipIdx > relPivot) {
      secondaryStartRel = bestDipIdx;
    }
  }

  const secondaryPerf: { displayName: string; ret: number }[] = [];

  for (const meta of universeMeta) {
    if (meta.symbol === 'BTCUSDT') continue;
    const candles = klineMap.get(meta.symbol);
    if (!candles || candles.length < 2) {
      skippedCount++;
      continue;
    }

    // Fast time -> candle index lookup
    const byTime = new Map<number, Candle>();
    for (let i = 0; i < candles.length; i++) {
      byTime.set(candles[i].time, candles[i]);
    }

    let matched = 0;
    const aligned: (Candle | null)[] = new Array(n);
    for (let i = 0; i < n; i++) {
      const c = byTime.get(btcTimes[i]) || null;
      aligned[i] = c;
      if (c) matched++;
    }

    const coverage = matched / n;
    const startCandle = aligned[0];
    const endCandle = aligned[n - 1];
    const pivotCandle = relPivot !== null ? aligned[relPivot] : null;

    if (
      coverage < 0.92 ||
      !startCandle ||
      !endCandle ||
      (relPivot !== null && !pivotCandle) ||
      startCandle.open <= 0
    ) {
      skippedCount++;
      continue;
    }

    // Forward-fill tiny single-candle gaps if any
    const filled: Candle[] = new Array(n);
    let lastValid = startCandle;
    for (let i = 0; i < n; i++) {
      const cur = aligned[i];
      if (cur) {
        filled[i] = cur;
        lastValid = cur;
      } else {
        filled[i] = lastValid;
      }
    }

    const startOpen = startCandle.open;
    const endClose = endCandle.close;
    const pivotClose = pivotCandle ? pivotCandle.close : null;

    const fullCloses = filled.map((c) => c.close);
    let minLow = Infinity;
    let maxHigh = -Infinity;
    for (let i = 0; i < n; i++) {
      if (filled[i].low < minLow) minLow = filled[i].low;
      if (filled[i].high > maxHigh) maxHigh = filled[i].high;
    }

    const fullReturn = (endClose - startOpen) / startOpen;
    const alphaFull = (fullReturn - regime.fullReturn) * 100;
    const fullMaxDrawdown = calcMaxDrawdown(fullCloses, startOpen);
    const fullAmplitude = minLow > 0 ? (maxHigh - minLow) / minLow : 0;
    const betaToBtc = calcBeta(fullCloses, btcCloses);

    // Leg 1 slice (0 .. relPivot, or full if single leg)
    const leg1End = relPivot !== null ? relPivot : n - 1;
    const leg1Candles = filled.slice(0, leg1End + 1);
    const leg1Closes = leg1Candles.map((c) => c.close);
    let leg1Low = Infinity;
    let leg1High = -Infinity;
    for (let i = 0; i < leg1Candles.length; i++) {
      if (leg1Candles[i].low < leg1Low) leg1Low = leg1Candles[i].low;
      if (leg1Candles[i].high > leg1High) leg1High = leg1Candles[i].high;
    }
    const leg1FinalClose = leg1Candles[leg1Candles.length - 1].close;
    const leg1Return = (leg1FinalClose - startOpen) / startOpen;
    const alphaLeg1 = (leg1Return - regime.leg1Return) * 100;
    const leg1IntradayMin = (leg1Low - startOpen) / startOpen;
    const leg1IntradayMax = (leg1High - startOpen) / startOpen;
    const leg1MaxDrawdown = calcMaxDrawdown(leg1Closes, startOpen);
    const leg1MaxRebound = calcMaxRebound(leg1Closes);
    const leg1Efficiency = calcDirectionalEfficiency(leg1Closes, startOpen);

    // Leg 2 slice (relPivot .. n-1)
    let leg2Return: number | null = null;
    let alphaLeg2: number | null = null;
    let leg2PeakGain: number | null = null;
    let leg2DrawdownFromPeak: number | null = null;
    let leg2MaxDrawdown: number | null = null;
    let leg2IntradayMin: number | null = null;
    let sparkLeg2: number[] = [];

    if (relPivot !== null && pivotClose !== null && pivotClose > 0) {
      const leg2Candles = filled.slice(relPivot);
      const leg2Closes = leg2Candles.map((c) => c.close);
      let l2PeakClose = pivotClose;
      let l2MinLow = pivotClose;
      for (let i = 0; i < leg2Candles.length; i++) {
        if (leg2Candles[i].close > l2PeakClose) l2PeakClose = leg2Candles[i].close;
        if (leg2Candles[i].low < l2MinLow) l2MinLow = leg2Candles[i].low;
      }
      leg2Return = (endClose - pivotClose) / pivotClose;
      alphaLeg2 = regime.leg2Return !== null ? (leg2Return - regime.leg2Return) * 100 : null;
      leg2PeakGain = (l2PeakClose - pivotClose) / pivotClose;
      leg2DrawdownFromPeak = l2PeakClose > 0 ? (endClose - l2PeakClose) / l2PeakClose : 0;
      leg2MaxDrawdown = calcMaxDrawdown(leg2Closes, pivotClose);
      leg2IntradayMin = (l2MinLow - pivotClose) / pivotClose;
      sparkLeg2 = downsampleExtrema(leg2Closes, 44);
    }

    // Full-range self-low rebound & self-high drawdown
    let selfMinClose = Infinity;
    let selfMinIdx = 0;
    let selfMaxClose = -Infinity;
    let selfMaxIdx = 0;
    for (let i = 0; i < n; i++) {
      if (fullCloses[i] < selfMinClose) {
        selfMinClose = fullCloses[i];
        selfMinIdx = i;
      }
      if (fullCloses[i] > selfMaxClose) {
        selfMaxClose = fullCloses[i];
        selfMaxIdx = i;
      }
    }
    let postMinPeak = selfMinClose;
    for (let i = selfMinIdx; i < n; i++) {
      if (fullCloses[i] > postMinPeak) postMinPeak = fullCloses[i];
    }
    const selfLowToHigh = selfMinClose > 0 ? (postMinPeak - selfMinClose) / selfMinClose : 0;
    const selfLowToEnd = selfMinClose > 0 ? (endClose - selfMinClose) / selfMinClose : 0;
    const selfLowTime = filled[selfMinIdx].closeTime;

    let postMaxTrough = selfMaxClose;
    for (let i = selfMaxIdx; i < n; i++) {
      if (fullCloses[i] < postMaxTrough) postMaxTrough = fullCloses[i];
    }
    const selfHighToLow = selfMaxClose > 0 ? (postMaxTrough - selfMaxClose) / selfMaxClose : 0;
    const selfHighToEnd = selfMaxClose > 0 ? (endClose - selfMaxClose) / selfMaxClose : 0;
    const selfHighTime = filled[selfMaxIdx].closeTime;

    if (secondaryStartRel !== null) {
      const secBase = filled[secondaryStartRel].close;
      if (secBase > 0) {
        secondaryPerf.push({
          displayName: meta.displayName,
          ret: (endClose - secBase) / secBase,
        });
      }
    }

    const sparkLeg1 = downsampleExtrema([startOpen, ...leg1Closes], 44);
    const sparkFull = downsampleExtrema([startOpen, ...fullCloses], 48);
    const sparkPivotFrac = relPivot !== null ? relPivot / (n - 1) : null;

    analyses.push({
      symbol: meta.symbol,
      displayName: meta.displayName,
      marketCapRank: meta.marketCapRank,
      sectors: meta.sectors,
      quoteVolume24h: meta.quoteVolume24h,
      lastPrice: meta.lastPrice,
      coverage,

      startOpen,
      pivotClose,
      endClose,
      minLow,
      maxHigh,

      fullReturn,
      alphaFull,
      fullMaxDrawdown,
      fullAmplitude,
      betaToBtc,

      leg1Return,
      alphaLeg1,
      leg1IntradayMin,
      leg1IntradayMax,
      leg1MaxDrawdown,
      leg1MaxRebound,
      leg1Efficiency,

      leg2Return,
      alphaLeg2,
      leg2PeakGain,
      leg2DrawdownFromPeak,
      leg2MaxDrawdown,
      leg2IntradayMin,

      selfLowToHigh,
      selfLowToEnd,
      selfLowTime,
      selfHighToLow,
      selfHighToEnd,
      selfHighTime,

      sparkLeg1,
      sparkLeg2,
      sparkFull,
      sparkPivotFrac,

      alignedTimes: btcTimes,
      alignedCloses: fullCloses,
      alignedBtcCloses: btcCloses,
    });
  }

  let secondaryRebound: BtcRegimeSummary['secondaryRebound'] = null;
  if (secondaryStartRel !== null && secondaryPerf.length >= 5) {
    secondaryPerf.sort((a, b) => b.ret - a.ret);
    const btcBase = sliceBtc[secondaryStartRel].close;
    secondaryRebound = {
      startTime: sliceBtc[secondaryStartRel].closeTime,
      endTime: sliceBtc[n - 1].closeTime,
      btcReturn: (sliceBtc[n - 1].close - btcBase) / btcBase,
      top5: secondaryPerf.slice(0, 5),
    };
  }

  return {
    analyses,
    regimeWithSecondary: { ...regime, secondaryRebound },
    skippedCount,
  };
}

function makeRows(
  items: CoinAnalysis[],
  topN: number,
  segment: 'leg1' | 'leg2' | 'full',
  tone: 'positive' | 'negative' | 'neutral',
  extractor: (c: CoinAnalysis) => Record<string, number | string | null>
): BoardRow[] {
  return items.slice(0, topN).map((c, idx) => ({
    rank: idx + 1,
    symbol: c.symbol,
    displayName: c.displayName,
    marketCapRank: c.marketCapRank,
    sectors: c.sectors,
    values: extractor(c),
    spark: segment === 'leg1' ? c.sparkLeg1 : segment === 'leg2' ? c.sparkLeg2 : c.sparkFull,
    sparkPivotFrac: segment === 'full' ? c.sparkPivotFrac : null,
    sparkTone: tone,
    analysis: c,
  }));
}

export function buildBoards(
  analyses: CoinAnalysis[],
  regime: BtcRegimeSummary,
  topN = 10
): BoardSpec[] {
  const leg1Label =
    regime.pivotTime !== null
      ? formatRangeLabel(regime.startTime, regime.pivotTime)
      : formatRangeLabel(regime.startTime, regime.endTime);
  const leg2Label =
    regime.pivotTime !== null
      ? formatRangeLabel(regime.pivotTime, regime.endTime)
      : formatRangeLabel(regime.startTime, regime.endTime);
  const fullLabel = formatRangeLabel(regime.startTime, regime.endTime);

  if (regime.regime === 'v-rebound' && regime.pivotTime !== null) {
    // 1. 逆势上涨
    const counterTrend = [...analyses].sort((a, b) => b.leg1Return - a.leg1Return);
    // 2. 回撤最小
    const minDrawdown = [...analyses].sort((a, b) => b.leg1MaxDrawdown - a.leg1MaxDrawdown);
    // 3. 持续下跌 (fell more than BTC, ranked by directional efficiency)
    const worseThanBtc = analyses.filter((c) => c.leg1Return < regime.leg1Return);
    const steadyFallPool = worseThanBtc.length >= 5 ? worseThanBtc : analyses.filter((c) => c.leg1Return < 0);
    const steadyFall = [...steadyFallPool].sort((a, b) => b.leg1Efficiency - a.leg1Efficiency);
    // 4. 跌幅最大
    const biggestDrop = [...analyses].sort((a, b) => a.leg1Return - b.leg1Return);
    // 5. BTC 触底后领涨
    const reboundLeaders = [...analyses]
      .filter((c) => c.leg2Return !== null)
      .sort((a, b) => (b.leg2Return ?? -999) - (a.leg2Return ?? -999));
    // 6. 深跌后强反弹 (adaptive deep-drop threshold: 10% if BTC fell >= 4%, else scaled)
    const deepThresh = Math.abs(regime.leg1Return) >= 0.04 ? -0.1 : Math.min(-0.03, regime.leg1Return * 1.25);
    let deepPool = analyses.filter((c) => c.leg1Return <= deepThresh && c.leg2Return !== null);
    let usedDeepThresh = deepThresh;
    if (deepPool.length < 6) {
      usedDeepThresh = Math.min(-0.02, regime.leg1Return);
      deepPool = analyses.filter((c) => c.leg1Return <= usedDeepThresh && c.leg2Return !== null);
    }
    const deepBounce = [...deepPool].sort((a, b) => (b.leg2Return ?? -999) - (a.leg2Return ?? -999));
    // 7. 从自身低点弹得最高
    const selfBounce = [...analyses].sort((a, b) => b.selfLowToHigh - a.selfLowToHigh);
    // 8. 反弹后回吐最多 (rose >= 3% after BTC bottom, ranked by peak-to-end drawdown)
    const minPeakGain = 0.03;
    let fadePool = analyses.filter(
      (c) => (c.leg2PeakGain ?? 0) >= minPeakGain && c.leg2DrawdownFromPeak !== null
    );
    let usedPeakGain = minPeakGain;
    if (fadePool.length < 6) {
      usedPeakGain = 0.01;
      fadePool = analyses.filter(
        (c) => (c.leg2PeakGain ?? 0) >= usedPeakGain && c.leg2DrawdownFromPeak !== null
      );
    }
    const reboundFade = [...fadePool].sort(
      (a, b) => (a.leg2DrawdownFromPeak ?? 0) - (b.leg2DrawdownFromPeak ?? 0)
    );

    const cols1: BoardColumn[] = [
      { key: 'leg1Return', label: '跌段涨跌', format: 'pct', colorMode: 'signed' },
      { key: 'alphaLeg1', label: '超 BTC', footnote: '1', format: 'pp', colorMode: 'signed' },
      { key: 'leg1IntradayMin', label: '盘中最低', footnote: '2', format: 'pct', colorMode: 'negative' },
    ];
    const cols2: BoardColumn[] = [
      { key: 'leg1MaxDrawdown', label: '最大回撤', format: 'pct', colorMode: 'negative' },
      { key: 'leg1Return', label: '跌段涨跌', format: 'pct', colorMode: 'signed' },
      { key: 'leg1IntradayMin', label: '盘中最低', footnote: '2', format: 'pct', colorMode: 'negative' },
    ];
    const cols3: BoardColumn[] = [
      { key: 'leg1Efficiency', label: '方向效率', footnote: '3', format: 'eff', colorMode: 'neutral' },
      { key: 'leg1Return', label: '跌段涨跌', format: 'pct', colorMode: 'negative' },
      { key: 'leg1MaxRebound', label: '最大反弹', format: 'pct', colorMode: 'positive' },
    ];
    const cols4: BoardColumn[] = [
      { key: 'leg1Return', label: '跌段涨跌', format: 'pct', colorMode: 'negative' },
      { key: 'leg1IntradayMin', label: '盘中最低', footnote: '2', format: 'pct', colorMode: 'negative' },
      { key: 'leg1MaxRebound', label: '最大反弹', format: 'pct', colorMode: 'positive' },
    ];
    const cols5: BoardColumn[] = [
      { key: 'leg2Return', label: '反弹净涨', format: 'pct', colorMode: 'signed' },
      { key: 'leg2PeakGain', label: '段内最高', format: 'pct', colorMode: 'positive' },
      { key: 'fullReturn', label: '全段涨跌', format: 'pct', colorMode: 'signed' },
    ];
    const cols6: BoardColumn[] = [
      { key: 'leg2Return', label: '反弹净涨', format: 'pct', colorMode: 'signed' },
      { key: 'leg1Return', label: '此前跌幅', format: 'pct', colorMode: 'negative' },
      { key: 'fullReturn', label: '全段涨跌', format: 'pct', colorMode: 'signed' },
    ];
    const cols7: BoardColumn[] = [
      { key: 'selfLowToHigh', label: '低点至高点', format: 'pct', colorMode: 'positive' },
      { key: 'selfLowToEnd', label: '低点至截点', format: 'pct', colorMode: 'positive' },
      { key: 'selfLowTime', label: '低点时刻', format: 'time', colorMode: 'neutral' },
    ];
    const cols8: BoardColumn[] = [
      { key: 'leg2DrawdownFromPeak', label: '高位回撤', format: 'pct', colorMode: 'negative' },
      { key: 'leg2PeakGain', label: '段内最高', format: 'pct', colorMode: 'positive' },
      { key: 'leg2Return', label: '反弹净涨', format: 'pct', colorMode: 'signed' },
    ];

    return [
      {
        id: 'counter-trend',
        title: '逆势上涨',
        subtitle: '按跌段净涨幅排序。',
        timeRangeLabel: leg1Label,
        segment: 'leg1',
        accent: 'positive',
        columns: cols1,
        totalEligible: counterTrend.length,
        rows: makeRows(counterTrend, topN, 'leg1', 'positive', (c) => ({
          leg1Return: c.leg1Return,
          alphaLeg1: c.alphaLeg1,
          leg1IntradayMin: c.leg1IntradayMin,
        })),
      },
      {
        id: 'min-drawdown',
        title: '回撤最小',
        subtitle: '按从先前收盘高点到后续低点的最大回撤排序。',
        timeRangeLabel: leg1Label,
        segment: 'leg1',
        accent: 'positive',
        columns: cols2,
        totalEligible: minDrawdown.length,
        rows: makeRows(minDrawdown, topN, 'leg1', 'positive', (c) => ({
          leg1MaxDrawdown: c.leg1MaxDrawdown,
          leg1Return: c.leg1Return,
          leg1IntradayMin: c.leg1IntradayMin,
        })),
      },
      {
        id: 'steady-fall',
        title: '持续下跌',
        subtitle: '筛出跌幅超过 BTC 的币，再按下跌方向效率排序。',
        timeRangeLabel: leg1Label,
        segment: 'leg1',
        accent: 'negative',
        columns: cols3,
        totalEligible: steadyFall.length,
        rows: makeRows(steadyFall, topN, 'leg1', 'negative', (c) => ({
          leg1Efficiency: c.leg1Efficiency,
          leg1Return: c.leg1Return,
          leg1MaxRebound: c.leg1MaxRebound,
        })),
      },
      {
        id: 'biggest-drop',
        title: '跌幅最大',
        subtitle: '从区间起点到 BTC 触底，按跌段净跌幅排序。',
        timeRangeLabel: leg1Label,
        segment: 'leg1',
        accent: 'negative',
        columns: cols4,
        totalEligible: biggestDrop.length,
        rows: makeRows(biggestDrop, topN, 'leg1', 'negative', (c) => ({
          leg1Return: c.leg1Return,
          leg1IntradayMin: c.leg1IntradayMin,
          leg1MaxRebound: c.leg1MaxRebound,
        })),
      },
      {
        id: 'rebound-leaders',
        title: 'BTC 触底后领涨',
        subtitle: '以 BTC 触底收盘为共同起点，按反弹净涨幅排序。',
        timeRangeLabel: leg2Label,
        segment: 'leg2',
        accent: 'positive',
        columns: cols5,
        totalEligible: reboundLeaders.length,
        rows: makeRows(reboundLeaders, topN, 'leg2', 'positive', (c) => ({
          leg2Return: c.leg2Return,
          leg2PeakGain: c.leg2PeakGain,
          fullReturn: c.fullReturn,
        })),
      },
      {
        id: 'deep-bounce',
        title: '深跌后强反弹',
        subtitle: `下跌段先跌至少 ${Math.round(Math.abs(usedDeepThresh) * 100)}%，再按反弹净涨幅排序。`,
        timeRangeLabel: leg2Label,
        segment: 'leg2',
        accent: 'positive',
        columns: cols6,
        totalEligible: deepBounce.length,
        rows: makeRows(deepBounce, topN, 'leg2', 'positive', (c) => ({
          leg2Return: c.leg2Return,
          leg1Return: c.leg1Return,
          fullReturn: c.fullReturn,
        })),
      },
      {
        id: 'self-low-bounce',
        title: '从自身低点弹得最高',
        subtitle: '取各币自身最低收盘价，只统计随后出现的最高收盘价。',
        timeRangeLabel: fullLabel,
        segment: 'full',
        accent: 'positive',
        columns: cols7,
        totalEligible: selfBounce.length,
        rows: makeRows(selfBounce, topN, 'full', 'positive', (c) => ({
          selfLowToHigh: c.selfLowToHigh,
          selfLowToEnd: c.selfLowToEnd,
          selfLowTime: formatCompactTime(c.selfLowTime),
        })),
      },
      {
        id: 'rebound-fade',
        title: '反弹后回吐最多',
        subtitle: `BTC 触底后曾涨至少 ${Math.round(usedPeakGain * 100)}%，按最高收盘价至截点的回撤排序。`,
        timeRangeLabel: leg2Label,
        segment: 'leg2',
        accent: 'negative',
        columns: cols8,
        totalEligible: reboundFade.length,
        rows: makeRows(reboundFade, topN, 'leg2', 'negative', (c) => ({
          leg2DrawdownFromPeak: c.leg2DrawdownFromPeak,
          leg2PeakGain: c.leg2PeakGain,
          leg2Return: c.leg2Return,
        })),
      },
    ];
  }

  if (regime.regime === 'inv-v-pullback' && regime.pivotTime !== null) {
    // Mirror regime: BTC rallied first, then pulled back
    const rallyLeaders = [...analyses].sort((a, b) => b.leg1Return - a.leg1Return);
    const steadyRally = [...analyses]
      .filter((c) => c.leg1Return > regime.leg1Return)
      .sort((a, b) => b.leg1Efficiency - a.leg1Efficiency);
    const rallyLaggards = [...analyses].sort((a, b) => a.leg1Return - b.leg1Return);
    const fullAlpha = [...analyses].sort((a, b) => b.alphaFull - a.alphaFull);

    const pullbackResilient = [...analyses]
      .filter((c) => c.leg2MaxDrawdown !== null)
      .sort((a, b) => (b.leg2MaxDrawdown ?? -999) - (a.leg2MaxDrawdown ?? -999));
    const pullbackCounter = [...analyses]
      .filter((c) => c.leg2Return !== null)
      .sort((a, b) => (b.leg2Return ?? -999) - (a.leg2Return ?? -999));
    const rallyFadePool = analyses.filter((c) => c.leg1Return >= 0.03 && c.leg2Return !== null);
    const rallyFade = [...(rallyFadePool.length >= 6 ? rallyFadePool : analyses)].sort(
      (a, b) => (a.leg2Return ?? 0) - (b.leg2Return ?? 0)
    );
    const selfHighDrop = [...analyses].sort((a, b) => a.selfHighToLow - b.selfHighToLow);

    return [
      {
        id: 'rally-leaders',
        title: '拉升段领涨龙头',
        subtitle: 'BTC 冲高段内按净涨幅排序。',
        timeRangeLabel: leg1Label,
        segment: 'leg1',
        accent: 'positive',
        totalEligible: rallyLeaders.length,
        columns: [
          { key: 'leg1Return', label: '涨段净涨', format: 'pct', colorMode: 'positive' },
          { key: 'alphaLeg1', label: '超 BTC', footnote: '1', format: 'pp', colorMode: 'signed' },
          { key: 'fullReturn', label: '全段涨跌', format: 'pct', colorMode: 'signed' },
        ],
        rows: makeRows(rallyLeaders, topN, 'leg1', 'positive', (c) => ({
          leg1Return: c.leg1Return,
          alphaLeg1: c.alphaLeg1,
          fullReturn: c.fullReturn,
        })),
      },
      {
        id: 'steady-rally',
        title: '主升最流畅',
        subtitle: '筛出涨幅跑赢 BTC 的币，按上涨方向效率排序。',
        timeRangeLabel: leg1Label,
        segment: 'leg1',
        accent: 'positive',
        totalEligible: steadyRally.length,
        columns: [
          { key: 'leg1Efficiency', label: '方向效率', footnote: '3', format: 'eff', colorMode: 'neutral' },
          { key: 'leg1Return', label: '涨段净涨', format: 'pct', colorMode: 'positive' },
          { key: 'leg1MaxDrawdown', label: '途中回撤', format: 'pct', colorMode: 'negative' },
        ],
        rows: makeRows(steadyRally, topN, 'leg1', 'positive', (c) => ({
          leg1Efficiency: c.leg1Efficiency,
          leg1Return: c.leg1Return,
          leg1MaxDrawdown: c.leg1MaxDrawdown,
        })),
      },
      {
        id: 'pullback-counter',
        title: '回落段逆势续涨',
        subtitle: '以 BTC 见顶收盘为起点，按回落段净涨幅排序。',
        timeRangeLabel: leg2Label,
        segment: 'leg2',
        accent: 'positive',
        totalEligible: pullbackCounter.length,
        columns: [
          { key: 'leg2Return', label: '回落段涨跌', format: 'pct', colorMode: 'signed' },
          { key: 'alphaLeg2', label: '超 BTC', footnote: '1', format: 'pp', colorMode: 'signed' },
          { key: 'fullReturn', label: '全段涨跌', format: 'pct', colorMode: 'signed' },
        ],
        rows: makeRows(pullbackCounter, topN, 'leg2', 'positive', (c) => ({
          leg2Return: c.leg2Return,
          alphaLeg2: c.alphaLeg2,
          fullReturn: c.fullReturn,
        })),
      },
      {
        id: 'pullback-resilient',
        title: '回落最抗跌',
        subtitle: 'BTC 见顶回落段内，按最大回撤最小排序。',
        timeRangeLabel: leg2Label,
        segment: 'leg2',
        accent: 'positive',
        totalEligible: pullbackResilient.length,
        columns: [
          { key: 'leg2MaxDrawdown', label: '最大回撤', format: 'pct', colorMode: 'negative' },
          { key: 'leg2Return', label: '回落段涨跌', format: 'pct', colorMode: 'signed' },
          { key: 'fullReturn', label: '全段涨跌', format: 'pct', colorMode: 'signed' },
        ],
        rows: makeRows(pullbackResilient, topN, 'leg2', 'positive', (c) => ({
          leg2MaxDrawdown: c.leg2MaxDrawdown,
          leg2Return: c.leg2Return,
          fullReturn: c.fullReturn,
        })),
      },
      {
        id: 'full-alpha',
        title: '全段超额领跑',
        subtitle: '历经冲高与回落后，全段跑赢 BTC 最多的标的。',
        timeRangeLabel: fullLabel,
        segment: 'full',
        accent: 'positive',
        totalEligible: fullAlpha.length,
        columns: [
          { key: 'fullReturn', label: '全段涨跌', format: 'pct', colorMode: 'signed' },
          { key: 'alphaFull', label: '超 BTC', footnote: '1', format: 'pp', colorMode: 'signed' },
          { key: 'fullMaxDrawdown', label: '全段回撤', format: 'pct', colorMode: 'negative' },
        ],
        rows: makeRows(fullAlpha, topN, 'full', 'positive', (c) => ({
          fullReturn: c.fullReturn,
          alphaFull: c.alphaFull,
          fullMaxDrawdown: c.fullMaxDrawdown,
        })),
      },
      {
        id: 'rally-fade',
        title: '冲高后回吐最多',
        subtitle: '涨段曾上涨的标的中，BTC 见顶后跌得最惨。',
        timeRangeLabel: leg2Label,
        segment: 'leg2',
        accent: 'negative',
        totalEligible: rallyFade.length,
        columns: [
          { key: 'leg2Return', label: '回落净跌', format: 'pct', colorMode: 'negative' },
          { key: 'leg1Return', label: '此前涨幅', format: 'pct', colorMode: 'positive' },
          { key: 'fullReturn', label: '全段涨跌', format: 'pct', colorMode: 'signed' },
        ],
        rows: makeRows(rallyFade, topN, 'leg2', 'negative', (c) => ({
          leg2Return: c.leg2Return,
          leg1Return: c.leg1Return,
          fullReturn: c.fullReturn,
        })),
      },
      {
        id: 'rally-laggards',
        title: '拉升段跑输滞涨',
        subtitle: 'BTC 冲高期间涨幅垫底或逆势下跌的标的。',
        timeRangeLabel: leg1Label,
        segment: 'leg1',
        accent: 'negative',
        totalEligible: rallyLaggards.length,
        columns: [
          { key: 'leg1Return', label: '涨段涨跌', format: 'pct', colorMode: 'signed' },
          { key: 'alphaLeg1', label: '超 BTC', footnote: '1', format: 'pp', colorMode: 'signed' },
          { key: 'fullReturn', label: '全段涨跌', format: 'pct', colorMode: 'signed' },
        ],
        rows: makeRows(rallyLaggards, topN, 'leg1', 'negative', (c) => ({
          leg1Return: c.leg1Return,
          alphaLeg1: c.alphaLeg1,
          fullReturn: c.fullReturn,
        })),
      },
      {
        id: 'self-high-drop',
        title: '从自身高点跌得最惨',
        subtitle: '取各币自身最高收盘价，统计随后出现的最低收盘价。',
        timeRangeLabel: fullLabel,
        segment: 'full',
        accent: 'negative',
        totalEligible: selfHighDrop.length,
        columns: [
          { key: 'selfHighToLow', label: '高点至低点', format: 'pct', colorMode: 'negative' },
          { key: 'selfHighToEnd', label: '高点至截点', format: 'pct', colorMode: 'negative' },
          { key: 'selfHighTime', label: '高点时刻', format: 'time', colorMode: 'neutral' },
        ],
        rows: makeRows(selfHighDrop, topN, 'full', 'negative', (c) => ({
          selfHighToLow: c.selfHighToLow,
          selfHighToEnd: c.selfHighToEnd,
          selfHighTime: formatCompactTime(c.selfHighTime),
        })),
      },
    ];
  }

  // Single-leg mode (single-down or single-up)
  const topGainers = [...analyses].sort((a, b) => b.fullReturn - a.fullReturn);
  const minDd = [...analyses].sort((a, b) => b.fullMaxDrawdown - a.fullMaxDrawdown);
  const topLosers = [...analyses].sort((a, b) => a.fullReturn - b.fullReturn);
  const trendLeaders = [...analyses]
    .filter((c) => (regime.regime === 'single-down' ? c.fullReturn < regime.fullReturn : c.fullReturn > regime.fullReturn))
    .sort((a, b) => b.leg1Efficiency - a.leg1Efficiency);
  const selfBounce = [...analyses].sort((a, b) => b.selfLowToHigh - a.selfLowToHigh);
  const selfDrop = [...analyses].sort((a, b) => a.selfHighToLow - b.selfHighToLow);
  const highAmp = [...analyses].sort((a, b) => b.fullAmplitude - a.fullAmplitude);
  const lowBetaResilient = [...analyses].sort((a, b) => Math.abs(a.betaToBtc) - Math.abs(b.betaToBtc));

  return [
    {
      id: 'single-gainers',
      title: regime.regime === 'single-down' ? '逆势领涨' : '区间领涨龙头',
      subtitle: '按选定区间净涨幅排序。',
      timeRangeLabel: fullLabel,
      segment: 'full',
      accent: 'positive',
      totalEligible: topGainers.length,
      columns: [
        { key: 'fullReturn', label: '区间涨跌', format: 'pct', colorMode: 'signed' },
        { key: 'alphaFull', label: '超 BTC', footnote: '1', format: 'pp', colorMode: 'signed' },
        { key: 'leg1IntradayMin', label: '盘中最低', footnote: '2', format: 'pct', colorMode: 'negative' },
      ],
      rows: makeRows(topGainers, topN, 'full', 'positive', (c) => ({
        fullReturn: c.fullReturn,
        alphaFull: c.alphaFull,
        leg1IntradayMin: c.leg1IntradayMin,
      })),
    },
    {
      id: 'single-min-dd',
      title: '回撤最小（最抗跌）',
      subtitle: '按区间内最高收盘至后续低点的最大回撤排序。',
      timeRangeLabel: fullLabel,
      segment: 'full',
      accent: 'positive',
      totalEligible: minDd.length,
      columns: [
        { key: 'fullMaxDrawdown', label: '最大回撤', format: 'pct', colorMode: 'negative' },
        { key: 'fullReturn', label: '区间涨跌', format: 'pct', colorMode: 'signed' },
        { key: 'leg1IntradayMin', label: '盘中最低', footnote: '2', format: 'pct', colorMode: 'negative' },
      ],
      rows: makeRows(minDd, topN, 'full', 'positive', (c) => ({
        fullMaxDrawdown: c.fullMaxDrawdown,
        fullReturn: c.fullReturn,
        leg1IntradayMin: c.leg1IntradayMin,
      })),
    },
    {
      id: 'single-efficiency',
      title: regime.regime === 'single-down' ? '持续阴跌' : '趋势最流畅',
      subtitle:
        regime.regime === 'single-down'
          ? '筛出跌幅超过 BTC 的币，按趋势方向效率排序。'
          : '筛出涨幅超过 BTC 的币，按上涨方向效率排序。',
      timeRangeLabel: fullLabel,
      segment: 'full',
      accent: regime.regime === 'single-down' ? 'negative' : 'positive',
      totalEligible: trendLeaders.length,
      columns: [
        { key: 'leg1Efficiency', label: '方向效率', footnote: '3', format: 'eff', colorMode: 'neutral' },
        { key: 'fullReturn', label: '区间涨跌', format: 'pct', colorMode: 'signed' },
        { key: 'leg1MaxRebound', label: '最大反弹', format: 'pct', colorMode: 'positive' },
      ],
      rows: makeRows(
        trendLeaders.length >= 4 ? trendLeaders : analyses,
        topN,
        'full',
        regime.regime === 'single-down' ? 'negative' : 'positive',
        (c) => ({
          leg1Efficiency: c.leg1Efficiency,
          fullReturn: c.fullReturn,
          leg1MaxRebound: c.leg1MaxRebound,
        })
      ),
    },
    {
      id: 'single-losers',
      title: '跌幅最大',
      subtitle: '按选定区间净跌幅排序。',
      timeRangeLabel: fullLabel,
      segment: 'full',
      accent: 'negative',
      totalEligible: topLosers.length,
      columns: [
        { key: 'fullReturn', label: '区间涨跌', format: 'pct', colorMode: 'negative' },
        { key: 'leg1IntradayMin', label: '盘中最低', footnote: '2', format: 'pct', colorMode: 'negative' },
        { key: 'leg1MaxRebound', label: '最大反弹', format: 'pct', colorMode: 'positive' },
      ],
      rows: makeRows(topLosers, topN, 'full', 'negative', (c) => ({
        fullReturn: c.fullReturn,
        leg1IntradayMin: c.leg1IntradayMin,
        leg1MaxRebound: c.leg1MaxRebound,
      })),
    },
    {
      id: 'single-self-bounce',
      title: '从自身低点弹得最高',
      subtitle: '取各币自身最低收盘价，统计随后出现的最高收盘价。',
      timeRangeLabel: fullLabel,
      segment: 'full',
      accent: 'positive',
      totalEligible: selfBounce.length,
      columns: [
        { key: 'selfLowToHigh', label: '低点至高点', format: 'pct', colorMode: 'positive' },
        { key: 'selfLowToEnd', label: '低点至截点', format: 'pct', colorMode: 'positive' },
        { key: 'selfLowTime', label: '低点时刻', format: 'time', colorMode: 'neutral' },
      ],
      rows: makeRows(selfBounce, topN, 'full', 'positive', (c) => ({
        selfLowToHigh: c.selfLowToHigh,
        selfLowToEnd: c.selfLowToEnd,
        selfLowTime: formatCompactTime(c.selfLowTime),
      })),
    },
    {
      id: 'single-self-drop',
      title: '从自身高点回撤最深',
      subtitle: '取各币自身最高收盘价，统计随后出现的最低收盘价。',
      timeRangeLabel: fullLabel,
      segment: 'full',
      accent: 'negative',
      totalEligible: selfDrop.length,
      columns: [
        { key: 'selfHighToLow', label: '高点至低点', format: 'pct', colorMode: 'negative' },
        { key: 'selfHighToEnd', label: '高点至截点', format: 'pct', colorMode: 'negative' },
        { key: 'selfHighTime', label: '高点时刻', format: 'time', colorMode: 'neutral' },
      ],
      rows: makeRows(selfDrop, topN, 'full', 'negative', (c) => ({
        selfHighToLow: c.selfHighToLow,
        selfHighToEnd: c.selfHighToEnd,
        selfHighTime: formatCompactTime(c.selfHighTime),
      })),
    },
    {
      id: 'single-amplitude',
      title: '区间振幅最大',
      subtitle: '按 (最高价 - 最低价) / 最低价 排序，捕捉高弹性标的。',
      timeRangeLabel: fullLabel,
      segment: 'full',
      accent: 'neutral',
      totalEligible: highAmp.length,
      columns: [
        { key: 'fullAmplitude', label: '区间振幅', format: 'pct', colorMode: 'neutral' },
        { key: 'fullReturn', label: '区间涨跌', format: 'pct', colorMode: 'signed' },
        { key: 'selfLowToHigh', label: '低点弹性', format: 'pct', colorMode: 'positive' },
      ],
      rows: makeRows(highAmp, topN, 'full', 'neutral', (c) => ({
        fullAmplitude: c.fullAmplitude,
        fullReturn: c.fullReturn,
        selfLowToHigh: c.selfLowToHigh,
      })),
    },
    {
      id: 'single-independent',
      title: '独立行情（低 Beta）',
      subtitle: '与 BTC 逐根走势相关性最低、走独立结构的标的。',
      timeRangeLabel: fullLabel,
      segment: 'full',
      accent: 'neutral',
      totalEligible: lowBetaResilient.length,
      columns: [
        { key: 'fullReturn', label: '区间涨跌', format: 'pct', colorMode: 'signed' },
        { key: 'alphaFull', label: '超 BTC', footnote: '1', format: 'pp', colorMode: 'signed' },
        { key: 'fullMaxDrawdown', label: '最大回撤', format: 'pct', colorMode: 'negative' },
      ],
      rows: makeRows(lowBetaResilient, topN, 'full', 'neutral', (c) => ({
        fullReturn: c.fullReturn,
        alphaFull: c.alphaFull,
        fullMaxDrawdown: c.fullMaxDrawdown,
      })),
    },
  ];
}

export function generateSummaryText(
  regime: BtcRegimeSummary,
  boards: BoardSpec[],
  coinCount: number,
  scopeLabel?: string
): string {
  const lines: string[] = [];
  lines.push(`【${regime.headline}】${formatRangeLabel(regime.startTime, regime.endTime)}`);
  lines.push(regime.subline);
  lines.push(
    `样本：币安 USDT 永续合约${scopeLabel ? ` · ${scopeLabel}` : ''}（BTC + ${coinCount} 个山寨币）`
  );
  lines.push('');

  for (const b of boards) {
    const top3 = b.rows
      .slice(0, 3)
      .map((r) => {
        const firstCol = b.columns[0];
        const raw = r.values[firstCol.key];
        const txt =
          typeof raw === 'number'
            ? firstCol.format === 'eff'
              ? `${(raw * 100).toFixed(1)}%`
              : formatPct(raw)
            : String(raw ?? '—');
        const mcTag = r.marketCapRank ? `(#${r.marketCapRank})` : '';
        return `${r.displayName}${mcTag} ${txt}`;
      })
      .join(' · ');
    lines.push(`• ${b.title}：${top3}`);
  }
  return lines.join('\n');
}
