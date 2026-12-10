import React, { useMemo, useRef, useState } from 'react';
import { RotateCcw, ZoomIn, ZoomOut } from 'lucide-react';
import { formatPP, formatPct, formatVolume } from '../lib/format';
import type { BtcRegimeSummary, CoinAnalysis } from '../lib/types';

interface QuadrantScatterProps {
  analyses: CoinAnalysis[];
  regime: BtcRegimeSummary;
  onSelectCoin: (coin: CoinAnalysis) => void;
}

type ScaleMode = 'asinh' | 'core' | 'linear';
type LabelMode = 'all' | 'clean' | 'hover';
type QuadKey = 'q1' | 'q2' | 'q3' | 'q4';

const W = 1120;
const H = 650;
const PAD = { top: 46, right: 74, bottom: 54, left: 68 };
const PLOT_LEFT = PAD.left;
const PLOT_RIGHT = W - PAD.right;
const PLOT_TOP = PAD.top;
const PLOT_BOTTOM = H - PAD.bottom;
const INNER_W = PLOT_RIGHT - PLOT_LEFT;
const INNER_H = PLOT_BOTTOM - PLOT_TOP;

// Guaranteed safe inset inside the plot frame so NO data dot (even at extreme bounds or clamped outliers)
// can ever touch the four corner quadrant header capsules (which occupy top/bottom 8..30px).
const DATA_INSET_X = 28;
const DATA_INSET_TOP = 48;
const DATA_INSET_BOTTOM = 48;
const DATA_LEFT = PLOT_LEFT + DATA_INSET_X;
const DATA_RIGHT = PLOT_RIGHT - DATA_INSET_X;
const DATA_TOP = PLOT_TOP + DATA_INSET_TOP;
const DATA_BOTTOM = PLOT_BOTTOM - DATA_INSET_BOTTOM;
const DATA_W = DATA_RIGHT - DATA_LEFT;
const DATA_H = DATA_BOTTOM - DATA_TOP;

const QUAD_STYLES: Record<
  QuadKey,
  {
    fill: string;
    tint: string;
    pillBg: string;
    pillBorder: string;
    shortLabelV: string;
    shortLabelAlt: string;
    fullLabelV: string;
    fullLabelAlt: string;
  }
> = {
  q1: {
    fill: '#059669',
    tint: 'rgba(5, 150, 105, 0.06)',
    pillBg: 'rgba(236, 253, 245, 0.96)',
    pillBorder: 'rgba(5, 150, 105, 0.42)',
    shortLabelV: '真强势',
    shortLabelAlt: '双优龙头',
    fullLabelV: '抗跌 + 强反弹（真强势）',
    fullLabelAlt: '全段双优龙头',
  },
  q2: {
    fill: '#2563eb',
    tint: 'rgba(37, 99, 235, 0.048)',
    pillBg: 'rgba(239, 246, 255, 0.96)',
    pillBorder: 'rgba(37, 99, 235, 0.42)',
    shortLabelV: '深跌高弹',
    shortLabelAlt: '后发补涨',
    fullLabelV: '深跌 + 高弹性反弹',
    fullLabelAlt: '后发补涨',
  },
  q4: {
    fill: '#b45309',
    tint: 'rgba(180, 83, 9, 0.05)',
    pillBg: 'rgba(255, 251, 235, 0.96)',
    pillBorder: 'rgba(180, 83, 9, 0.42)',
    shortLabelV: '抗跌滞涨',
    shortLabelAlt: '先涨后吐',
    fullLabelV: '前期抗跌但反弹滞涨',
    fullLabelAlt: '先涨后吐',
  },
  q3: {
    fill: '#dc2626',
    tint: 'rgba(220, 38, 38, 0.052)',
    pillBg: 'rgba(254, 242, 242, 0.96)',
    pillBorder: 'rgba(220, 38, 38, 0.42)',
    shortLabelV: '持续弱势',
    shortLabelAlt: '持续弱势',
    fullLabelV: '持续跑输 BTC（弱势）',
    fullLabelAlt: '持续跑输 BTC（弱势）',
  },
};

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = (sorted.length - 1) * p;
  const lo = Math.floor(idx);
  const hi = Math.ceil(idx);
  if (lo === hi) return sorted[lo];
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (idx - lo);
}

interface Rect {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

function rectsOverlap(a: Rect, b: Rect): boolean {
  return !(a.x2 <= b.x1 || a.x1 >= b.x2 || a.y2 <= b.y1 || a.y1 >= b.y2);
}

function expandRect(r: Rect, px: number, py = px): Rect {
  return { x1: r.x1 - px, y1: r.y1 - py, x2: r.x2 + px, y2: r.y2 + py };
}

function ccw(ax: number, ay: number, bx: number, by: number, cx: number, cy: number): boolean {
  return (cy - ay) * (bx - ax) > (by - ay) * (cx - ax);
}

function segmentsIntersect(
  ax: number,
  ay: number,
  bx: number,
  by: number,
  cx: number,
  cy: number,
  dx: number,
  dy: number
): boolean {
  return ccw(ax, ay, cx, cy, dx, dy) !== ccw(bx, by, cx, cy, dx, dy) &&
    ccw(ax, ay, bx, by, cx, cy) !== ccw(ax, ay, bx, by, dx, dy);
}

function estimateBadgeTextWidth(text: string, cjkPx = 11.4, asciiPx = 6.9): number {
  let w = 0;
  for (const ch of text) {
    const code = ch.charCodeAt(0);
    if (code > 0x2e80) w += cjkPx;
    else if (ch === ' ') w += asciiPx * 0.55;
    else w += asciiPx;
  }
  return Math.ceil(w);
}

interface LabelPlacement {
  box: Rect;
  textX: number;
  textY: number;
  fontSize: number;
  leader?: { x1: number; y1: number; x2: number; y2: number };
}

interface QuadCapsule {
  key: QuadKey;
  title: string;
  countText: string;
  x: number;
  y: number;
  w: number;
  h: number;
  style: (typeof QUAD_STYLES)[QuadKey];
}

export const QuadrantScatter: React.FC<QuadrantScatterProps> = ({
  analyses,
  regime,
  onSelectCoin,
}) => {
  const svgRef = useRef<SVGSVGElement | null>(null);
  const [scaleMode, setScaleMode] = useState<ScaleMode>('asinh');
  const [labelMode, setLabelMode] = useState<LabelMode>('clean');
  const [hovered, setHovered] = useState<CoinAnalysis | null>(null);
  const [zoomDomain, setZoomDomain] = useState<{
    xMin: number;
    xMax: number;
    yMin: number;
    yMax: number;
  } | null>(null);
  const [brushBox, setBrushBox] = useState<{
    x0: number;
    y0: number;
    x1: number;
    y1: number;
  } | null>(null);

  const hasSplit = regime.pivotTime !== null && regime.leg2Return !== null;
  const isVRebound = regime.regime === 'v-rebound';

  const xLabel = hasSplit
    ? isVRebound
      ? 'BTC 下跌段涨跌幅（越靠右越抗跌 / 逆势）'
      : 'BTC 首段拉升涨跌幅'
    : '区间最大回撤（越靠右越抗跌）';
  const yLabel = hasSplit
    ? isVRebound
      ? 'BTC 触底后反弹涨幅（越靠上反弹越强）'
      : 'BTC 见顶后回落段涨跌幅（越靠上越抗跌）'
    : '区间净涨跌幅';

  const btcX = hasSplit ? regime.leg1Return : -regime.amplitude;
  const btcY = hasSplit ? (regime.leg2Return ?? 0) : regime.fullReturn;

  const points = useMemo(
    () =>
      analyses.map((c) => {
        const x = hasSplit ? c.leg1Return : c.fullMaxDrawdown;
        const y = hasSplit ? (c.leg2Return ?? 0) : c.fullReturn;
        const quad: QuadKey =
          x >= btcX ? (y >= btcY ? 'q1' : 'q4') : y >= btcY ? 'q2' : 'q3';
        return { coin: c, x, y, quad };
      }),
    [analyses, hasSplit, btcX, btcY]
  );

  const quadCounts = useMemo(() => {
    const counts: Record<QuadKey, number> = { q1: 0, q2: 0, q3: 0, q4: 0 };
    for (const p of points) counts[p.quad]++;
    return counts;
  }, [points]);

  // Four corner quadrant capsules with deterministic widths & exact collision boxes
  const quadCapsules = useMemo<QuadCapsule[]>(() => {
    const h = 22;
    const makeCapsule = (key: QuadKey, corner: 'tl' | 'tr' | 'bl' | 'br'): QuadCapsule => {
      const style = QUAD_STYLES[key];
      const title = isVRebound ? style.fullLabelV : style.fullLabelAlt;
      const countText = `${quadCounts[key]}`;
      const titleW = estimateBadgeTextWidth(title, 11.4, 6.9);
      const countW = countText.length * 6.8 + 14;
      const w = 18 + titleW + countW + 10;
      const x = corner === 'tl' || corner === 'bl' ? PLOT_LEFT + 10 : PLOT_RIGHT - 10 - w;
      const y = corner === 'tl' || corner === 'tr' ? PLOT_TOP + 8 : PLOT_BOTTOM - 8 - h;
      return { key, title, countText, x, y, w, h, style };
    };
    return [
      makeCapsule('q2', 'tl'),
      makeCapsule('q1', 'tr'),
      makeCapsule('q3', 'bl'),
      makeCapsule('q4', 'br'),
    ];
  }, [isVRebound, quadCounts]);

  // Characteristic spread around BTC for asinh compression
  const { sxScale, syScale, baseDomain } = useMemo(() => {
    const xs = points.map((p) => p.x).concat([btcX, 0]).sort((a, b) => a - b);
    const ys = points.map((p) => p.y).concat([btcY, 0]).sort((a, b) => a - b);

    const iqrX = Math.max(0.04, percentile(xs, 0.8) - percentile(xs, 0.2));
    const iqrY = Math.max(0.04, percentile(ys, 0.8) - percentile(ys, 0.2));

    if (scaleMode === 'core') {
      const pLoX = Math.min(btcX - iqrX * 0.6, percentile(xs, 0.06));
      const pHiX = Math.max(btcX + iqrX * 0.6, percentile(xs, 0.94));
      const pLoY = Math.min(btcY - iqrY * 0.6, percentile(ys, 0.06));
      const pHiY = Math.max(btcY + iqrY * 0.6, percentile(ys, 0.94));
      const padX = Math.max(0.025, (pHiX - pLoX) * 0.1);
      const padY = Math.max(0.025, (pHiY - pLoY) * 0.1);
      return {
        sxScale: iqrX * 0.55,
        syScale: iqrY * 0.55,
        baseDomain: {
          xMin: pLoX - padX,
          xMax: pHiX + padX,
          yMin: pLoY - padY,
          yMax: pHiY + padY,
        },
      };
    }

    const loX = xs[0] ?? -0.2;
    const hiX = xs[xs.length - 1] ?? 0.2;
    const loY = ys[0] ?? -0.2;
    const hiY = ys[ys.length - 1] ?? 0.2;
    const padX = Math.max(0.025, (hiX - loX) * 0.08);
    const padY = Math.max(0.025, (hiY - loY) * 0.08);
    return {
      sxScale: iqrX * 0.36,
      syScale: iqrY * 0.36,
      baseDomain: {
        xMin: loX - padX,
        xMax: hiX + padX,
        yMin: loY - padY,
        yMax: hiY + padY,
      },
    };
  }, [points, btcX, btcY, scaleMode]);

  const activeDomain = zoomDomain ?? baseDomain;
  const useAsinh = scaleMode === 'asinh' && !zoomDomain;

  // Forward / inverse coordinate transforms mapped strictly into the safe data sub-box
  const tx = (v: number) => (useAsinh ? Math.asinh((v - btcX) / sxScale) : v);
  const ty = (v: number) => (useAsinh ? Math.asinh((v - btcY) / syScale) : v);

  const txMin = tx(activeDomain.xMin);
  const txMax = tx(activeDomain.xMax);
  const tyMin = ty(activeDomain.yMin);
  const tyMax = ty(activeDomain.yMax);

  const px = (v: number) =>
    DATA_LEFT + ((tx(v) - txMin) / Math.max(1e-6, txMax - txMin)) * DATA_W;
  const py = (v: number) =>
    DATA_TOP + (1 - (ty(v) - tyMin) / Math.max(1e-6, tyMax - tyMin)) * DATA_H;

  const invX = (screenX: number) => {
    const frac = (screenX - DATA_LEFT) / DATA_W;
    const tv = txMin + frac * (txMax - txMin);
    return useAsinh ? btcX + Math.sinh(tv) * sxScale : tv;
  };

  const invY = (screenY: number) => {
    const frac = 1 - (screenY - DATA_TOP) / DATA_H;
    const tv = tyMin + frac * (tyMax - tyMin);
    return useAsinh ? btcY + Math.sinh(tv) * syScale : tv;
  };

  const rawBtcPx = px(btcX);
  const rawBtcPy = py(btcY);
  const btcXInView = rawBtcPx >= PLOT_LEFT && rawBtcPx <= PLOT_RIGHT;
  const btcYInView = rawBtcPy >= PLOT_TOP && rawBtcPy <= PLOT_BOTTOM;
  const btcPx = Math.max(PLOT_LEFT, Math.min(PLOT_RIGHT, rawBtcPx));
  const btcPy = Math.max(PLOT_TOP, Math.min(PLOT_BOTTOM, rawBtcPy));

  const zeroXInView = activeDomain.xMin < 0 && activeDomain.xMax > 0;
  const zeroYInView = activeDomain.yMin < 0 && activeDomain.yMax > 0;
  const zeroPx = zeroXInView ? px(0) : null;
  const zeroPy = zeroYInView ? py(0) : null;

  // Nice ticks adapted to asinh or linear (skip ticks that collide with the highlighted 0% badge)
  const { xTicks, yTicks } = useMemo(() => {
    const pickTicks = (lo: number, hi: number, isNonLinear: boolean) => {
      if (isNonLinear) {
        const candidates = [
          -0.9, -0.6, -0.4, -0.25, -0.15, -0.1, -0.05, 0, 0.05, 0.1, 0.15, 0.25, 0.4, 0.6, 0.9, 1.2,
          1.8,
        ];
        return candidates.filter((c) => c >= lo && c <= hi);
      }
      const out: number[] = [];
      for (let i = 0; i <= 5; i++) {
        out.push(lo + ((hi - lo) * i) / 5);
      }
      return out;
    };

    const rawX = pickTicks(activeDomain.xMin, activeDomain.xMax, useAsinh);
    const filteredX: number[] = [];
    for (const v of rawX) {
      if (zeroPx !== null && Math.abs(v) > 1e-4 && Math.abs(px(v) - zeroPx) < 38) continue;
      if (filteredX.length === 0 || Math.abs(px(v) - px(filteredX[filteredX.length - 1])) >= 68) {
        filteredX.push(v);
      }
    }

    const rawY = pickTicks(activeDomain.yMin, activeDomain.yMax, useAsinh);
    const filteredY: number[] = [];
    for (const v of rawY) {
      if (zeroPy !== null && Math.abs(v) > 1e-4 && Math.abs(py(v) - zeroPy) < 26) continue;
      if (filteredY.length === 0 || Math.abs(py(v) - py(filteredY[filteredY.length - 1])) >= 44) {
        filteredY.push(v);
      }
    }

    return { xTicks: filteredX, yTicks: filteredY };
  }, [activeDomain, useAsinh, txMin, txMax, tyMin, tyMax, zeroPx, zeroPy]);

  // Project dots and run strict 2D collision-free label placement engine
  const { renderedDots, labelPlacements, outlierCount } = useMemo(() => {
    const dots = points.map(({ coin, x, y, quad }) => {
      const clampedX = Math.max(activeDomain.xMin, Math.min(activeDomain.xMax, x));
      const clampedY = Math.max(activeDomain.yMin, Math.min(activeDomain.yMax, y));
      const isOutlier = x !== clampedX || y !== clampedY;
      const cx = px(clampedX);
      const cy = py(clampedY);
      const volNorm = Math.min(1, Math.log10(Math.max(1e7, coin.quoteVolume24h) / 1e7) / 2.6);
      const r = 4.2 + volNorm * 3.6;
      const fill = QUAD_STYLES[quad].fill;
      const mcapBonus =
        coin.marketCapRank !== null
          ? coin.marketCapRank <= 10
            ? 3.2
            : coin.marketCapRank <= 25
            ? 2.0
            : coin.marketCapRank <= 50
            ? 0.9
            : 0.25
          : 0;
      const normDist = Math.hypot(
        (x - btcX) / Math.max(0.02, sxScale),
        (y - btcY) / Math.max(0.02, syScale)
      );
      const priorityScore = normDist + mcapBonus + volNorm * 0.75;
      const isTopPriority =
        normDist > 2.2 || (coin.marketCapRank !== null && coin.marketCapRank <= 20);
      return {
        coin,
        x,
        y,
        quad,
        cx,
        cy,
        r,
        fill,
        isOutlier,
        priorityScore,
        isTopPriority,
        neighborCount: 0,
        escapeAngle: Math.atan2(cy - btcPy, cx - btcPx),
      };
    });

    // Compute local density & outward escape direction for every dot
    for (let i = 0; i < dots.length; i++) {
      const d = dots[i];
      let sumDx = 0;
      let sumDy = 0;
      let cnt = 0;
      for (let j = 0; j < dots.length; j++) {
        if (i === j) continue;
        const o = dots[j];
        const dx = d.cx - o.cx;
        const dy = d.cy - o.cy;
        const dist = Math.hypot(dx, dy);
        if (dist < 78) {
          cnt++;
          if (dist > 0.2) {
            const w = 1 / (dist + 10);
            sumDx += (dx / dist) * w;
            sumDy += (dy / dist) * w;
          }
        }
      }
      d.neighborCount = cnt;
      if (cnt > 0 && Math.hypot(sumDx, sumDy) > 1e-4) {
        d.escapeAngle = Math.atan2(sumDy, sumDx);
      } else {
        d.escapeAngle = Math.atan2(d.cy - btcPy, d.cx - btcPx);
      }
    }

    // Draw order: larger circles underneath smaller circles so small coins are never buried
    const drawOrderDots = [...dots].sort((a, b) => b.r - a.r);

    const placements = new Map<string, LabelPlacement>();

    if (labelMode !== 'hover') {
      // Static hard obstacles that NO ticker label may ever touch:
      // 1) All 4 quadrant corner capsules (+8px margin)
      // 2) BTC benchmark crosshair diamond (+16px radius)
      // 3) ALL data dots (actual radius + 6px safety margin)
      const staticObstacles: Rect[] = [];

      for (const cap of quadCapsules) {
        staticObstacles.push(
          expandRect({ x1: cap.x, y1: cap.y, x2: cap.x + cap.w, y2: cap.y + cap.h }, 8, 8)
        );
      }

      if (btcXInView && btcYInView) {
        staticObstacles.push({
          x1: btcPx - 16,
          y1: btcPy - 16,
          x2: btcPx + 16,
          y2: btcPy + 16,
        });
      }

      for (const d of dots) {
        const margin = d.r + 6.0;
        staticObstacles.push({
          x1: d.cx - margin,
          y1: d.cy - margin,
          x2: d.cx + margin,
          y2: d.cy + margin,
        });
      }

      const placedBoxes: Rect[] = [];
      const placedLeaders: { x1: number; y1: number; x2: number; y2: number }[] = [];

      const isAll = labelMode === 'all';
      const isDenseAll = isAll && dots.length > 72;
      const fontSize = isAll ? (isDenseAll ? 8.6 : 9.1) : 9.4;
      const charW = isAll ? (isDenseAll ? 5.6 : 5.95) : 6.15;
      const pillH = isAll ? (isDenseAll ? 14 : 15) : 16;
      const labelPadX = isAll ? 2.2 : 4.2;
      const labelPadY = isAll ? 2.2 : 4.2;

      const boundMinX = PLOT_LEFT + 6;
      const boundMaxX = PLOT_RIGHT - 6;
      const boundMinY = PLOT_TOP + 6;
      const boundMaxY = PLOT_BOTTOM - 6;

      const isBoxFree = (box: Rect): boolean => {
        if (
          box.x1 < boundMinX ||
          box.x2 > boundMaxX ||
          box.y1 < boundMinY ||
          box.y2 > boundMaxY
        ) {
          return false;
        }
        for (let i = 0; i < staticObstacles.length; i++) {
          if (rectsOverlap(box, staticObstacles[i])) return false;
        }
        for (let i = 0; i < placedBoxes.length; i++) {
          if (rectsOverlap(box, placedBoxes[i])) return false;
        }
        return true;
      };

      const evaluateCandidate = (
        d: (typeof dots)[number],
        box: Rect
      ): { score: number; leader?: { x1: number; y1: number; x2: number; y2: number } } => {
        const lx2 = Math.max(box.x1, Math.min(box.x2, d.cx));
        const ly2 = Math.max(box.y1, Math.min(box.y2, d.cy));
        const dist = Math.hypot(lx2 - d.cx, ly2 - d.cy);
        const edgeDist = Math.max(0, dist - d.r);
        const needsLeader = edgeDist > 8.2;

        let leader: { x1: number; y1: number; x2: number; y2: number } | undefined;
        let crossings = 0;
        if (needsLeader && dist > 1e-4) {
          const ux = (lx2 - d.cx) / dist;
          const uy = (ly2 - d.cy) / dist;
          leader = {
            x1: d.cx + ux * (d.r + 2.4),
            y1: d.cy + uy * (d.r + 2.4),
            x2: lx2,
            y2: ly2,
          };
          for (let i = 0; i < placedLeaders.length; i++) {
            const o = placedLeaders[i];
            if (
              segmentsIntersect(
                leader.x1,
                leader.y1,
                leader.x2,
                leader.y2,
                o.x1,
                o.y1,
                o.x2,
                o.y2
              )
            ) {
              crossings++;
            }
          }
        }

        const boxCx = (box.x1 + box.x2) / 2;
        const boxCy = (box.y1 + box.y2) / 2;
        const candAngle = Math.atan2(boxCy - d.cy, boxCx - d.cx);
        let angleDiff = Math.abs(candAngle - d.escapeAngle);
        if (angleDiff > Math.PI) angleDiff = 2 * Math.PI - angleDiff;

        const sameQuad =
          (boxCx >= btcPx) === (d.cx >= btcPx) && (boxCy >= btcPy) === (d.cy >= btcPy);

        const score =
          edgeDist * 1.15 +
          angleDiff * 4.5 +
          crossings * 42 +
          (sameQuad ? 0 : 14);

        return { score, leader };
      };

      // Build tight 8-way immediate slots around dot (no leader line needed)
      const buildRing0Candidates = (
        d: (typeof dots)[number],
        pw: number,
        ph: number
      ): Rect[] => {
        const g = d.r + 6.8;
        const gd = Math.ceil((d.r + 6.8) * 0.78);
        return [
          // East
          { x1: d.cx + g, y1: d.cy - ph / 2, x2: d.cx + g + pw, y2: d.cy + ph / 2 },
          // West
          { x1: d.cx - g - pw, y1: d.cy - ph / 2, x2: d.cx - g, y2: d.cy + ph / 2 },
          // North
          { x1: d.cx - pw / 2, y1: d.cy - g - ph, x2: d.cx + pw / 2, y2: d.cy - g },
          // South
          { x1: d.cx - pw / 2, y1: d.cy + g, x2: d.cx + pw / 2, y2: d.cy + g + ph },
          // North-East
          { x1: d.cx + gd, y1: d.cy - gd - ph, x2: d.cx + gd + pw, y2: d.cy - gd },
          // North-West
          { x1: d.cx - gd - pw, y1: d.cy - gd - ph, x2: d.cx - gd, y2: d.cy - gd },
          // South-East
          { x1: d.cx + gd, y1: d.cy + gd, x2: d.cx + gd + pw, y2: d.cy + gd + ph },
          // South-West
          { x1: d.cx - gd - pw, y1: d.cy + gd, x2: d.cx - gd, y2: d.cy + gd + ph },
        ];
      };

      const order = isAll
        ? [...dots].sort((a, b) => {
            // Place isolated coins first (clean adjacent slots), then crowded coins by priority
            const aIso = a.neighborCount <= 1 ? 0 : 1;
            const bIso = b.neighborCount <= 1 ? 0 : 1;
            if (aIso !== bIso) return aIso - bIso;
            return b.priorityScore - a.priorityScore;
          })
        : [...dots].sort((a, b) => b.priorityScore - a.priorityScore);

      for (let idx = 0; idx < order.length; idx++) {
        const d = order[idx];
        const pw = Math.ceil(d.coin.displayName.length * charW + 13);
        const ph = pillH;

        let bestBox: Rect | null = null;
        let bestScore = Infinity;
        let bestLeader: { x1: number; y1: number; x2: number; y2: number } | undefined;

        // Ring 0: immediate adjacent positions
        const ring0 = buildRing0Candidates(d, pw, ph);
        for (const cand of ring0) {
          if (!isBoxFree(cand)) continue;
          const ev = evaluateCandidate(d, cand);
          if (ev.score < bestScore) {
            bestScore = ev.score;
            bestBox = cand;
            bestLeader = ev.leader;
          }
        }

        // Expanding radial shells when immediate ring is blocked
        const allowNudge = isAll || d.isTopPriority || idx < 12;
        if (!bestBox && allowNudge) {
          const maxShells = isAll ? 24 : 2;
          const anglesPerShell = isAll ? 20 : 16;
          let foundShell = -1;

          for (let shell = 1; shell <= maxShells; shell++) {
            if (foundShell !== -1 && shell > foundShell + 1) break;
            const dist = d.r + 12 + shell * (isAll ? 12.5 : 11);

            for (let k = 0; k < anglesPerShell; k++) {
              const theta = d.escapeAngle + (k * 2 * Math.PI) / anglesPerShell;
              const cosT = Math.cos(theta);
              const sinT = Math.sin(theta);
              const cx = d.cx + cosT * (dist + pw * 0.42);
              const cy = d.cy + sinT * (dist + ph * 0.48);
              const cand: Rect = {
                x1: cx - pw / 2,
                y1: cy - ph / 2,
                x2: cx + pw / 2,
                y2: cy + ph / 2,
              };
              if (!isBoxFree(cand)) continue;
              const ev = evaluateCandidate(d, cand);
              if (ev.score < bestScore) {
                bestScore = ev.score;
                bestBox = cand;
                bestLeader = ev.leader;
                if (foundShell === -1) foundShell = shell;
              }
            }
          }
        }

        // Last-resort guaranteed collision-free grid search in 'all' mode
        if (!bestBox && isAll) {
          for (let gy = boundMinY; gy + ph <= boundMaxY; gy += 16) {
            for (let gx = boundMinX; gx + pw <= boundMaxX; gx += 18) {
              const cand: Rect = { x1: gx, y1: gy, x2: gx + pw, y2: gy + ph };
              if (!isBoxFree(cand)) continue;
              const ev = evaluateCandidate(d, cand);
              if (ev.score < bestScore) {
                bestScore = ev.score;
                bestBox = cand;
                bestLeader = ev.leader;
              }
            }
          }
        }

        if (bestBox) {
          placedBoxes.push(expandRect(bestBox, labelPadX, labelPadY));
          if (bestLeader) placedLeaders.push(bestLeader);
          // Center text inside the right portion of the pill (leaving 3px for the left quadrant accent stripe)
          const textX = bestBox.x1 + 3 + (pw - 3) / 2;
          const textY = bestBox.y1 + ph / 2 + fontSize * 0.35;
          placements.set(d.coin.symbol, {
            box: bestBox,
            textX,
            textY,
            fontSize,
            leader: bestLeader,
          });
        }
      }
    }

    const outCnt = dots.filter((d) => d.isOutlier).length;
    return { renderedDots: drawOrderDots, labelPlacements: placements, outlierCount: outCnt };
  }, [
    points,
    activeDomain,
    btcX,
    btcY,
    sxScale,
    syScale,
    btcPx,
    btcPy,
    btcXInView,
    btcYInView,
    txMin,
    txMax,
    tyMin,
    tyMax,
    labelMode,
    quadCapsules,
  ]);

  const toSvgCoords = (e: React.PointerEvent<SVGSVGElement>) => {
    const svg = svgRef.current;
    if (!svg) return { x: 0, y: 0 };
    const rect = svg.getBoundingClientRect();
    return {
      x: ((e.clientX - rect.left) / rect.width) * W,
      y: ((e.clientY - rect.top) / rect.height) * H,
    };
  };

  const handlePointerDown = (e: React.PointerEvent<SVGSVGElement>) => {
    if ((e.target as Element).closest('.scatter-dot-group')) return;
    const pt = toSvgCoords(e);
    if (pt.x < PLOT_LEFT || pt.x > PLOT_RIGHT || pt.y < PLOT_TOP || pt.y > PLOT_BOTTOM) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    setBrushBox({ x0: pt.x, y0: pt.y, x1: pt.x, y1: pt.y });
  };

  const handlePointerMove = (e: React.PointerEvent<SVGSVGElement>) => {
    if (!brushBox) return;
    const pt = toSvgCoords(e);
    setBrushBox((b) =>
      b
        ? {
            ...b,
            x1: Math.max(PLOT_LEFT, Math.min(PLOT_RIGHT, pt.x)),
            y1: Math.max(PLOT_TOP, Math.min(PLOT_BOTTOM, pt.y)),
          }
        : null
    );
  };

  const handlePointerUp = () => {
    if (!brushBox) return;
    const xLo = Math.min(brushBox.x0, brushBox.x1);
    const xHi = Math.max(brushBox.x0, brushBox.x1);
    const yLo = Math.min(brushBox.y0, brushBox.y1);
    const yHi = Math.max(brushBox.y0, brushBox.y1);
    setBrushBox(null);
    if (xHi - xLo > 24 && yHi - yLo > 20) {
      setZoomDomain({
        xMin: invX(xLo),
        xMax: invX(xHi),
        yMin: invY(yHi),
        yMax: invY(yLo),
      });
    }
  };

  const handleStepZoom = (factor: number) => {
    const cx = (activeDomain.xMin + activeDomain.xMax) / 2;
    const cy = (activeDomain.yMin + activeDomain.yMax) / 2;
    const halfW = ((activeDomain.xMax - activeDomain.xMin) / 2) * factor;
    const halfH = ((activeDomain.yMax - activeDomain.yMin) / 2) * factor;
    setZoomDomain({
      xMin: cx - halfW,
      xMax: cx + halfW,
      yMin: cy - halfH,
      yMax: cy + halfH,
    });
  };

  const hoveredDot = hovered
    ? renderedDots.find((d) => d.coin.symbol === hovered.symbol) || null
    : null;

  // Smart edge-aware floating tooltip position
  const TOOLTIP_W = 260;
  const TOOLTIP_H = 120;
  const tooltipPos = hoveredDot
    ? {
        x: Math.max(
          PLOT_LEFT + 8,
          Math.min(
            PLOT_RIGHT - TOOLTIP_W - 8,
            hoveredDot.cx > PLOT_RIGHT - TOOLTIP_W - 28
              ? hoveredDot.cx - TOOLTIP_W - 20
              : hoveredDot.cx + 20
          )
        ),
        y: Math.max(
          PLOT_TOP + 34,
          Math.min(
            PLOT_BOTTOM - TOOLTIP_H - 34,
            hoveredDot.cy < PLOT_TOP + TOOLTIP_H + 42
              ? hoveredDot.cy + 20
              : hoveredDot.cy - TOOLTIP_H - 22
          )
        ),
      }
    : null;

  // Clamped BTC edge pill coordinates so labels stay cleanly inside viewBox
  const btcTopPillX = Math.max(PLOT_LEFT + 52, Math.min(PLOT_RIGHT - 52, btcPx));
  const btcRightPillY = Math.max(PLOT_TOP + 10, Math.min(PLOT_BOTTOM - 10, btcPy));

  // Keep hovered dot last so it always renders cleanly above all siblings
  const sortedDotsForRender = useMemo(() => {
    if (!hovered) return renderedDots;
    const rest = renderedDots.filter((d) => d.coin.symbol !== hovered.symbol);
    const active = renderedDots.find((d) => d.coin.symbol === hovered.symbol);
    return active ? [...rest, active] : renderedDots;
  }, [renderedDots, hovered]);

  return (
    <section className="scatter-card" data-mod="QUAD_SCATTER">
      <div className="scatter-header">
        <div>
          <h3 className="board-title">
            <span className="board-rule board-rule-positive" />
            两段表现象限分布图（相对 BTC 基准）
          </h3>
          <p className="board-subtitle">
            {useAsinh
              ? '广角均衡坐标：自动拉开 BTC 附近密集区，同时保留极端强弱币。在图上鼠标框选任意区域可局部放大。'
              : scaleMode === 'core' && !zoomDomain
              ? `聚焦核心分布区（${outlierCount} 个极端离群币已贴边标记，仍可点击查看）。鼠标框选可继续放大。`
              : '线性坐标：在图上直接鼠标拖框可局部放大密集区，点击节点查看与 BTC 叠图。'}
          </p>
        </div>

        <div className="scatter-controls">
          <div className="segmented-pill" role="group" aria-label="散点坐标模式">
            <button
              type="button"
              className={scaleMode === 'asinh' && !zoomDomain ? 'active' : ''}
              onClick={() => {
                setScaleMode('asinh');
                setZoomDomain(null);
              }}
              title="围绕 BTC 中心非线性展开密集区，兼顾全部标的"
            >
              广角展开
            </button>
            <button
              type="button"
              className={scaleMode === 'core' && !zoomDomain ? 'active' : ''}
              onClick={() => {
                setScaleMode('core');
                setZoomDomain(null);
              }}
              title="裁剪极端离群点，聚焦中间 90% 主流标的"
            >
              聚焦核心
            </button>
            <button
              type="button"
              className={scaleMode === 'linear' && !zoomDomain ? 'active' : ''}
              onClick={() => {
                setScaleMode('linear');
                setZoomDomain(null);
              }}
              title="标准等距线性坐标"
            >
              线性全貌
            </button>
          </div>

          <div className="segmented-pill" role="group" aria-label="标名显示">
            <button
              type="button"
              className={labelMode === 'all' ? 'active' : ''}
              onClick={() => setLabelMode('all')}
              title="所有标的均显示 Ticker，自动 2D 避让并配纤细引导线"
            >
              全部标名
            </button>
            <button
              type="button"
              className={labelMode === 'clean' ? 'active' : ''}
              onClick={() => setLabelMode('clean')}
              title="仅保留代表性极值币与核心大币，零遮挡更清爽"
            >
              精简
            </button>
            <button
              type="button"
              className={labelMode === 'hover' ? 'active' : ''}
              onClick={() => setLabelMode('hover')}
              title="悬停时显示卡片详情"
            >
              仅悬停
            </button>
          </div>

          <button type="button" className="ghost-btn" onClick={() => handleStepZoom(0.65)} title="放大中心区域">
            <ZoomIn size={13} />
          </button>
          <button type="button" className="ghost-btn" onClick={() => handleStepZoom(1.45)} title="缩小视野">
            <ZoomOut size={13} />
          </button>
          {zoomDomain && (
            <button type="button" className="ghost-btn is-active" onClick={() => setZoomDomain(null)}>
              <RotateCcw size={12} /> 重置缩放
            </button>
          )}
        </div>
      </div>

      <div className="scatter-svg-wrap">
        <svg
          ref={svgRef}
          viewBox={`0 0 ${W} ${H}`}
          className="scatter-svg"
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
        >
          <defs>
            <clipPath id="scatter-plot-clip">
              <rect x={PLOT_LEFT} y={PLOT_TOP} width={INNER_W} height={INNER_H} />
            </clipPath>
          </defs>

          {/* Four-quadrant soft editorial background tints anchored at BTC crosshair */}
          <g clipPath="url(#scatter-plot-clip)">
            {/* Q1 Top-Right: Emerald */}
            <rect
              x={btcPx}
              y={PLOT_TOP}
              width={Math.max(0, PLOT_RIGHT - btcPx)}
              height={Math.max(0, btcPy - PLOT_TOP)}
              fill={QUAD_STYLES.q1.tint}
            />
            {/* Q2 Top-Left: Cobalt */}
            <rect
              x={PLOT_LEFT}
              y={PLOT_TOP}
              width={Math.max(0, btcPx - PLOT_LEFT)}
              height={Math.max(0, btcPy - PLOT_TOP)}
              fill={QUAD_STYLES.q2.tint}
            />
            {/* Q4 Bottom-Right: Warm Amber */}
            <rect
              x={btcPx}
              y={btcPy}
              width={Math.max(0, PLOT_RIGHT - btcPx)}
              height={Math.max(0, PLOT_BOTTOM - btcPy)}
              fill={QUAD_STYLES.q4.tint}
            />
            {/* Q3 Bottom-Left: Vermilion */}
            <rect
              x={PLOT_LEFT}
              y={btcPy}
              width={Math.max(0, btcPx - PLOT_LEFT)}
              height={Math.max(0, PLOT_BOTTOM - btcPy)}
              fill={QUAD_STYLES.q3.tint}
            />
          </g>

          {/* Subtle hairline grid lines & axis tick labels */}
          {xTicks.map((t, i) => {
            const xPos = px(t);
            const isZero = Math.abs(t) < 1e-4;
            if (isZero) return null;
            return (
              <g key={`x-${i}`}>
                <line
                  x1={xPos}
                  y1={PLOT_TOP}
                  x2={xPos}
                  y2={PLOT_BOTTOM}
                  stroke="#e5e7eb"
                  strokeWidth="1"
                />
                <line
                  x1={xPos}
                  y1={PLOT_BOTTOM}
                  x2={xPos}
                  y2={PLOT_BOTTOM + 4}
                  stroke="#94a3b8"
                  strokeWidth="1"
                />
                <text x={xPos} y={PLOT_BOTTOM + 18} textAnchor="middle" className="axis-label">
                  {formatPct(t, true, 0)}
                </text>
              </g>
            );
          })}
          {yTicks.map((t, i) => {
            const yPos = py(t);
            const isZero = Math.abs(t) < 1e-4;
            if (isZero) return null;
            return (
              <g key={`y-${i}`}>
                <line
                  x1={PLOT_LEFT}
                  y1={yPos}
                  x2={PLOT_RIGHT}
                  y2={yPos}
                  stroke="#e5e7eb"
                  strokeWidth="1"
                />
                <line
                  x1={PLOT_LEFT - 4}
                  y1={yPos}
                  x2={PLOT_LEFT}
                  y2={yPos}
                  stroke="#94a3b8"
                  strokeWidth="1"
                />
                <text x={PLOT_LEFT - 9} y={yPos + 3.5} textAnchor="end" className="axis-label">
                  {formatPct(t, true, 0)}
                </text>
              </g>
            );
          })}

          {/* 0% Breakeven Reference Lines + Crisp 0% Axis Micro-Badges */}
          {zeroPx !== null && (
            <g pointerEvents="none">
              <line
                x1={zeroPx}
                y1={PLOT_TOP}
                x2={zeroPx}
                y2={PLOT_BOTTOM}
                stroke="#94a3b8"
                strokeWidth="1.25"
                strokeDasharray="2 2"
              />
              <rect
                x={zeroPx - 15}
                y={PLOT_BOTTOM + 5}
                width={30}
                height={16}
                rx={2}
                fill="#f1f5f9"
                stroke="#64748b"
                strokeWidth="1"
              />
              <text x={zeroPx} y={PLOT_BOTTOM + 16.5} textAnchor="middle" className="scatter-zero-badge">
                0%
              </text>
            </g>
          )}
          {zeroPy !== null && (
            <g pointerEvents="none">
              <line
                x1={PLOT_LEFT}
                y1={zeroPy}
                x2={PLOT_RIGHT}
                y2={zeroPy}
                stroke="#94a3b8"
                strokeWidth="1.25"
                strokeDasharray="2 2"
              />
              <rect
                x={PLOT_LEFT - 36}
                y={zeroPy - 8}
                width={29}
                height={16}
                rx={2}
                fill="#f1f5f9"
                stroke="#64748b"
                strokeWidth="1"
              />
              <text x={PLOT_LEFT - 21.5} y={zeroPy + 3.5} textAnchor="middle" className="scatter-zero-badge">
                0%
              </text>
            </g>
          )}

          {/* BTC Benchmark Crosshair Lines + Outer Benchmark Badges */}
          {btcXInView && (
            <line
              x1={btcPx}
              y1={PLOT_TOP}
              x2={btcPx}
              y2={PLOT_BOTTOM}
              stroke="#ea580c"
              strokeWidth="1.5"
              strokeDasharray="5 4"
            />
          )}
          {btcYInView && (
            <line
              x1={PLOT_LEFT}
              y1={btcPy}
              x2={PLOT_RIGHT}
              y2={btcPy}
              stroke="#ea580c"
              strokeWidth="1.5"
              strokeDasharray="5 4"
            />
          )}

          {/* Plot Structural Frame */}
          <rect
            x={PLOT_LEFT}
            y={PLOT_TOP}
            width={INNER_W}
            height={INNER_H}
            fill="none"
            stroke="#000000"
            strokeWidth="1.6"
          />

          {/* Outer Edge BTC Benchmark Value Badges */}
          <g pointerEvents="none">
            {btcXInView && (
              <g>
                <rect
                  x={btcTopPillX - 50}
                  y={PLOT_TOP - 25}
                  width={100}
                  height={20}
                  rx={1}
                  fill="#0f172a"
                />
                <rect x={btcTopPillX - 50} y={PLOT_TOP - 25} width={4} height={20} fill="#ea580c" />
                <text x={btcTopPillX + 2} y={PLOT_TOP - 11.5} textAnchor="middle" className="scatter-btc-pill">
                  BTC {formatPct(btcX, true, 1)}
                </text>
              </g>
            )}
            {btcYInView && (
              <g>
                <rect
                  x={PLOT_RIGHT + 6}
                  y={btcRightPillY - 10}
                  width={62}
                  height={20}
                  rx={1}
                  fill="#0f172a"
                />
                <rect x={PLOT_RIGHT + 6} y={btcRightPillY - 10} width={4} height={20} fill="#ea580c" />
                <text x={PLOT_RIGHT + 39} y={btcRightPillY + 3.5} textAnchor="middle" className="scatter-btc-pill">
                  {formatPct(btcY, true, 1)}
                </text>
              </g>
            )}
          </g>

          {/* Four Corner Quadrant Capsules (Strictly isolated in safe bands + registered as hard collision obstacles) */}
          <g pointerEvents="none">
            {quadCapsules.map((cap) => (
              <g key={cap.key} data-quad-capsule={cap.key}>
                <rect
                  x={cap.x}
                  y={cap.y}
                  width={cap.w}
                  height={cap.h}
                  rx={2}
                  fill={cap.style.pillBg}
                  stroke={cap.style.pillBorder}
                  strokeWidth="1.1"
                />
                <rect
                  x={cap.x + 7}
                  y={cap.y + 7.5}
                  width={7}
                  height={7}
                  rx={1}
                  fill={cap.style.fill}
                />
                <text
                  x={cap.x + 19}
                  y={cap.y + 15}
                  className="quad-capsule-text"
                  fill={cap.style.fill}
                >
                  {cap.title}
                </text>
                <text
                  x={cap.x + cap.w - 8}
                  y={cap.y + 15}
                  textAnchor="end"
                  className="quad-capsule-count"
                  fill={cap.style.fill}
                >
                  {cap.countText}
                </text>
              </g>
            ))}
          </g>

          {/* Hover Spotlight Guide Lines */}
          {hoveredDot && (
            <g pointerEvents="none">
              <line
                x1={hoveredDot.cx}
                y1={PLOT_TOP}
                x2={hoveredDot.cx}
                y2={PLOT_BOTTOM}
                stroke={hoveredDot.fill}
                strokeWidth="1.1"
                strokeDasharray="3 3"
                opacity="0.5"
              />
              <line
                x1={PLOT_LEFT}
                y1={hoveredDot.cy}
                x2={PLOT_RIGHT}
                y2={hoveredDot.cy}
                stroke={hoveredDot.fill}
                strokeWidth="1.1"
                strokeDasharray="3 3"
                opacity="0.5"
              />
            </g>
          )}

          {/* Leader lines rendered BELOW dots & pills so lines connect cleanly without crossing text */}
          <g pointerEvents="none">
            {renderedDots.map((d) => {
              const pos = labelPlacements.get(d.coin.symbol);
              if (!pos?.leader) return null;
              const isHover = hovered?.symbol === d.coin.symbol;
              const dimmed = hovered !== null && !isHover;
              return (
                <line
                  key={`ldr-${d.coin.symbol}`}
                  x1={pos.leader.x1}
                  y1={pos.leader.y1}
                  x2={pos.leader.x2}
                  y2={pos.leader.y2}
                  stroke={isHover ? d.fill : '#94a3b8'}
                  strokeWidth={isHover ? 1.5 : 1.0}
                  strokeOpacity={dimmed ? 0.14 : isHover ? 0.96 : 0.82}
                />
              );
            })}
          </g>

          {/* BTC Benchmark Double-Layer Optical Reticle Diamond */}
          {btcXInView && btcYInView && (
            <g pointerEvents="none" data-btc-reticle="true">
              <polygon
                points={`${btcPx},${btcPy - 11.5} ${btcPx + 11.5},${btcPy} ${btcPx},${btcPy + 11.5} ${btcPx - 11.5},${btcPy}`}
                fill="rgba(255, 255, 255, 0.9)"
                stroke="#ea580c"
                strokeWidth="1.2"
              />
              <polygon
                points={`${btcPx},${btcPy - 6.8} ${btcPx + 6.8},${btcPy} ${btcPx},${btcPy + 6.8} ${btcPx - 6.8},${btcPy}`}
                fill="#ea580c"
                stroke="#0f172a"
                strokeWidth="1.5"
              />
              <circle cx={btcPx} cy={btcPy} r={1.8} fill="#ffffff" />
            </g>
          )}

          {/* Data Dots with Crisp White Stroke Halos & Interactive Focus Rings */}
          {sortedDotsForRender.map((d) => {
            const isHover = hovered?.symbol === d.coin.symbol;
            const dimmed = hovered !== null && !isHover;
            const r = isHover ? Math.max(7.6, d.r + 1.8) : d.r;
            return (
              <g
                key={d.coin.symbol}
                className="scatter-dot-group"
                data-scatter-dot={d.coin.symbol}
                data-cx={d.cx.toFixed(2)}
                data-cy={d.cy.toFixed(2)}
                data-r={d.r.toFixed(2)}
                onMouseEnter={() => setHovered(d.coin)}
                onMouseLeave={() => setHovered(null)}
                onClick={() => onSelectCoin(d.coin)}
                opacity={dimmed ? 0.2 : 1}
              >
                {isHover && (
                  <>
                    <circle cx={d.cx} cy={d.cy} r={r + 7.5} fill={d.fill} fillOpacity={0.14} />
                    <circle
                      cx={d.cx}
                      cy={d.cy}
                      r={r + 4}
                      fill="none"
                      stroke={d.fill}
                      strokeWidth="1.5"
                      strokeOpacity="0.85"
                    />
                  </>
                )}
                {d.isOutlier ? (
                  <rect
                    x={d.cx - r}
                    y={d.cy - r}
                    width={r * 2}
                    height={r * 2}
                    rx={1.5}
                    transform={`rotate(45 ${d.cx} ${d.cy})`}
                    fill={d.fill}
                    fillOpacity={isHover ? 1 : 0.92}
                    stroke={isHover ? '#0f172a' : '#ffffff'}
                    strokeWidth={isHover ? 2 : 1.8}
                  />
                ) : (
                  <circle
                    cx={d.cx}
                    cy={d.cy}
                    r={r}
                    fill={d.fill}
                    fillOpacity={isHover ? 1 : 0.9}
                    stroke={isHover ? '#0f172a' : '#ffffff'}
                    strokeWidth={isHover ? 2 : 1.8}
                  />
                )}
              </g>
            );
          })}

          {/* Collision-Free Compact Monospace Pill Labels Rendered ABOVE Dots */}
          <g pointerEvents="none">
            {renderedDots.map((d) => {
              const pos = labelPlacements.get(d.coin.symbol);
              if (!pos) return null;
              const isHover = hovered?.symbol === d.coin.symbol;
              const dimmed = hovered !== null && !isHover;
              const pw = pos.box.x2 - pos.box.x1;
              const ph = pos.box.y2 - pos.box.y1;
              return (
                <g
                  key={`lbl-${d.coin.symbol}`}
                  data-scatter-label={d.coin.symbol}
                  opacity={dimmed ? 0.14 : 1}
                >
                  <rect
                    x={pos.box.x1}
                    y={pos.box.y1}
                    width={pw}
                    height={ph}
                    rx={2}
                    fill={isHover ? '#0f172a' : 'rgba(255, 255, 255, 0.94)'}
                    stroke={isHover ? '#0f172a' : 'rgba(15, 23, 42, 0.22)'}
                    strokeWidth={isHover ? 1.2 : 0.8}
                  />
                  <rect
                    x={pos.box.x1}
                    y={pos.box.y1}
                    width={2.6}
                    height={ph}
                    rx={1}
                    fill={d.fill}
                  />
                  <text
                    x={pos.textX}
                    y={pos.textY}
                    textAnchor="middle"
                    fontSize={pos.fontSize}
                    className={`scatter-pill-text ${isHover ? 'is-hover' : ''}`}
                  >
                    {d.coin.displayName}
                  </text>
                </g>
              );
            })}
          </g>

          {/* Drag-to-Zoom Selection Rectangle */}
          {brushBox && (
            <rect
              x={Math.min(brushBox.x0, brushBox.x1)}
              y={Math.min(brushBox.y0, brushBox.y1)}
              width={Math.abs(brushBox.x1 - brushBox.x0)}
              height={Math.abs(brushBox.y1 - brushBox.y0)}
              fill="rgba(15, 23, 42, 0.08)"
              stroke="#0f172a"
              strokeWidth="1.5"
              strokeDasharray="4 2"
              pointerEvents="none"
            />
          )}

          {/* Crisp Floating Hover Tooltip Card */}
          {hoveredDot && tooltipPos && (
            <g transform={`translate(${tooltipPos.x}, ${tooltipPos.y})`} pointerEvents="none">
              <rect x={4} y={4} width={TOOLTIP_W} height={TOOLTIP_H} fill="#000000" />
              <rect
                x={0}
                y={0}
                width={TOOLTIP_W}
                height={TOOLTIP_H}
                rx={0}
                fill="#ffffff"
                stroke="#000000"
                strokeWidth="2"
              />
              <rect x={0} y={0} width={5} height={TOOLTIP_H} fill={hoveredDot.fill} />
              <text x={13} y={21} className="tooltip-title">
                {hoveredDot.coin.displayName}
                {hoveredDot.coin.marketCapRank !== null ? ` #${hoveredDot.coin.marketCapRank}` : ''}
              </text>
              <text
                x={TOOLTIP_W - 10}
                y={20}
                textAnchor="end"
                className="tooltip-quad-tag"
                fill={hoveredDot.fill}
              >
                {isVRebound
                  ? QUAD_STYLES[hoveredDot.quad].shortLabelV
                  : QUAD_STYLES[hoveredDot.quad].shortLabelAlt}
              </text>
              <text x={13} y={35} className="tooltip-sub">
                {hoveredDot.coin.sectors[0]} · 24h 成交额 {formatVolume(hoveredDot.coin.quoteVolume24h)}
              </text>
              <line x1={13} y1={44} x2={TOOLTIP_W - 10} y2={44} stroke="#e2e8f0" strokeWidth="1" />
              <text x={13} y={61} className="tooltip-kv">
                {hasSplit ? '首段涨跌' : '最大回撤'}: {formatPct(hoveredDot.x)}
                {hasSplit ? ` (超BTC ${formatPP(hoveredDot.coin.alphaLeg1)}pp)` : ''}
              </text>
              <text x={13} y={78} className="tooltip-kv">
                {hasSplit ? '反弹/次段' : '全段涨跌'}: {formatPct(hoveredDot.y)}
                {hasSplit && hoveredDot.coin.alphaLeg2 !== null
                  ? ` (超BTC ${formatPP(hoveredDot.coin.alphaLeg2)}pp)`
                  : ''}
              </text>
              <text x={13} y={95} className="tooltip-kv">
                全段 {formatPct(hoveredDot.coin.fullReturn)} · 超BTC {formatPP(hoveredDot.coin.alphaFull)}pp
              </text>
              <text x={TOOLTIP_W - 10} y={111} textAnchor="end" className="tooltip-hint">
                点击查看 BTC 叠图 →
              </text>
            </g>
          )}

          {/* Axis Titles */}
          <text x={PLOT_LEFT + INNER_W / 2} y={H - 12} textAnchor="middle" className="scatter-axis-title">
            {xLabel}
          </text>
          <text
            x={17}
            y={PLOT_TOP + INNER_H / 2}
            textAnchor="middle"
            transform={`rotate(-90 17 ${PLOT_TOP + INNER_H / 2})`}
            className="scatter-axis-title"
          >
            {yLabel}
          </text>
        </svg>
      </div>

      {/* Restraint Research-Grade Legend Bar */}
      <div className="scatter-legend-bar">
        <div className="scatter-legend-quads">
          {(['q1', 'q2', 'q4', 'q3'] as QuadKey[]).map((qk) => (
            <span key={qk} className="scatter-legend-item">
              <span className="scatter-legend-dot" style={{ background: QUAD_STYLES[qk].fill }} />
              <span>
                {isVRebound ? QUAD_STYLES[qk].shortLabelV : QUAD_STYLES[qk].shortLabelAlt}
              </span>
              <em className="scatter-legend-count">{quadCounts[qk]}</em>
            </span>
          ))}
        </div>

        <div className="scatter-legend-meta">
          <span className="scatter-legend-item">
            <span className="scatter-size-demo" aria-hidden="true">
              <i style={{ width: 6, height: 6 }} />
              <i style={{ width: 9, height: 9 }} />
              <i style={{ width: 12, height: 12 }} />
            </span>
            <span>圆点大小 = 24h 成交额</span>
          </span>
          <span className="scatter-legend-sep">|</span>
          <span className="scatter-legend-item">
            <span className="scatter-btc-diamond-icon" aria-hidden="true" />
            <span>
              BTC 基准 ({formatPct(btcX, true, 1)} / {formatPct(btcY, true, 1)})
            </span>
          </span>
          <span className="scatter-legend-sep">|</span>
          <span className="scatter-legend-hint">框选局部放大 · 点击圆点看叠图</span>
        </div>
      </div>
    </section>
  );
};
