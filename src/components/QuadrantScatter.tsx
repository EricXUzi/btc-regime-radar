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

const W = 1080;
const H = 620;
const PAD = { top: 42, right: 60, bottom: 52, left: 68 };

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = (sorted.length - 1) * p;
  const lo = Math.floor(idx);
  const hi = Math.ceil(idx);
  if (lo === hi) return sorted[lo];
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (idx - lo);
}

interface PlacedLabel {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

function overlaps(a: PlacedLabel, b: PlacedLabel): boolean {
  return !(a.x2 < b.x1 || a.x1 > b.x2 || a.y2 < b.y1 || a.y1 > b.y2);
}

interface LabelPos {
  x: number;
  y: number;
  anchor: 'start' | 'end' | 'middle';
  leaderX1?: number;
  leaderY1?: number;
  leaderX2?: number;
  leaderY2?: number;
}

export const QuadrantScatter: React.FC<QuadrantScatterProps> = ({
  analyses,
  regime,
  onSelectCoin,
}) => {
  const svgRef = useRef<SVGSVGElement | null>(null);
  const [scaleMode, setScaleMode] = useState<ScaleMode>('asinh');
  const [labelMode, setLabelMode] = useState<LabelMode>('all');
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
      analyses.map((c) => ({
        coin: c,
        x: hasSplit ? c.leg1Return : c.fullMaxDrawdown,
        y: hasSplit ? (c.leg2Return ?? 0) : c.fullReturn,
      })),
    [analyses, hasSplit]
  );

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
      const padX = Math.max(0.025, (pHiX - pLoX) * 0.12);
      const padY = Math.max(0.025, (pHiY - pLoY) * 0.12);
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
    const padX = Math.max(0.03, (hiX - loX) * 0.1);
    const padY = Math.max(0.03, (hiY - loY) * 0.11);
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

  const innerW = W - PAD.left - PAD.right;
  const innerH = H - PAD.top - PAD.bottom;

  // Forward / inverse coordinate transforms
  const tx = (v: number) => (useAsinh ? Math.asinh((v - btcX) / sxScale) : v);
  const ty = (v: number) => (useAsinh ? Math.asinh((v - btcY) / syScale) : v);

  const txMin = tx(activeDomain.xMin);
  const txMax = tx(activeDomain.xMax);
  const tyMin = ty(activeDomain.yMin);
  const tyMax = ty(activeDomain.yMax);

  const px = (v: number) =>
    PAD.left + ((tx(v) - txMin) / Math.max(1e-6, txMax - txMin)) * innerW;
  const py = (v: number) =>
    PAD.top + (1 - (ty(v) - tyMin) / Math.max(1e-6, tyMax - tyMin)) * innerH;

  const invX = (screenX: number) => {
    const frac = Math.max(0, Math.min(1, (screenX - PAD.left) / innerW));
    const tv = txMin + frac * (txMax - txMin);
    return useAsinh ? btcX + Math.sinh(tv) * sxScale : tv;
  };

  const invY = (screenY: number) => {
    const frac = Math.max(0, Math.min(1, 1 - (screenY - PAD.top) / innerH));
    const tv = tyMin + frac * (tyMax - tyMin);
    return useAsinh ? btcY + Math.sinh(tv) * syScale : tv;
  };

  const btcPx = Math.max(PAD.left, Math.min(W - PAD.right, px(btcX)));
  const btcPy = Math.max(PAD.top, Math.min(H - PAD.bottom, py(btcY)));

  // Nice ticks adapted to asinh or linear
  const { xTicks, yTicks } = useMemo(() => {
    const pickTicks = (lo: number, hi: number, isNonLinear: boolean) => {
      if (isNonLinear) {
        const candidates = [-0.9, -0.6, -0.4, -0.25, -0.15, -0.1, -0.05, 0, 0.05, 0.1, 0.15, 0.25, 0.4, 0.6, 0.9, 1.2];
        const inside = candidates.filter((c) => c >= lo && c <= hi);
        // Thin out ticks that are too close in screen space
        return inside;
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
      if (filteredX.length === 0 || Math.abs(px(v) - px(filteredX[filteredX.length - 1])) >= 62) {
        filteredX.push(v);
      }
    }

    const rawY = pickTicks(activeDomain.yMin, activeDomain.yMax, useAsinh);
    const filteredY: number[] = [];
    for (const v of rawY) {
      if (filteredY.length === 0 || Math.abs(py(v) - py(filteredY[filteredY.length - 1])) >= 42) {
        filteredY.push(v);
      }
    }

    return { xTicks: filteredX, yTicks: filteredY };
  }, [activeDomain, useAsinh, txMin, txMax, tyMin, tyMax]);

  // Project points, separate clamped outliers in core/zoomed modes, and run 2D collision-free labeler
  const { renderedDots, labelPlacements, outlierCount } = useMemo(() => {
    const dots = points.map(({ coin, x, y }) => {
      const clampedX = Math.max(activeDomain.xMin, Math.min(activeDomain.xMax, x));
      const clampedY = Math.max(activeDomain.yMin, Math.min(activeDomain.yMax, y));
      const isOutlier = x !== clampedX || y !== clampedY;
      const cx = px(clampedX);
      const cy = py(clampedY);
      const volNorm = Math.min(1, Math.log10(Math.max(1e7, coin.quoteVolume24h) / 1e7) / 2.6);
      const r = 3.8 + volNorm * 3.4;
      const strong = x >= btcX && y >= btcY;
      const weak = x < btcX && y < btcY;
      const fill = strong ? '#007A3D' : weak ? '#C81E1E' : '#111111';
      const distScore =
        Math.abs((x - btcX) / Math.max(0.02, sxScale)) +
        Math.abs((y - btcY) / Math.max(0.02, syScale)) +
        volNorm * 0.8;
      return { coin, x, y, cx, cy, r, fill, isOutlier, distScore };
    });

    // Label placement engine:
    // - 'all': every visible coin shows its ticker cleanly using fast 2D force-relaxation + hairline leader lines when nudged
    // - 'clean': strict zero-overlap subset prioritizing key outliers & high volume
    // - 'hover': no static labels (tooltip on hover only)
    const placements = new Map<string, LabelPos>();

    if (labelMode === 'all') {
      const charW = 5.8;
      const boxH = 12;
      interface Node {
        sym: string;
        ax: number;
        ay: number;
        r: number;
        x: number;
        y: number;
        hw: number;
        hh: number;
      }
      const nodes: Node[] = dots.map((d) => {
        const hw = (d.coin.displayName.length * charW + 6) / 2;
        const hh = boxH / 2;
        // Start slightly outward away from BTC center so dense clusters fan radially
        const dx = d.cx - btcPx;
        const dy = d.cy - btcPy;
        const dist = Math.hypot(dx, dy) || 1;
        const initX = d.cx + (dx / dist) * (d.r + hw + 5);
        const initY = d.cy + (dy / dist) * (d.r + hh + 3);
        return {
          sym: d.coin.symbol,
          ax: d.cx,
          ay: d.cy,
          r: d.r,
          x: Math.max(PAD.left + hw + 3, Math.min(W - PAD.right - hw - 3, initX)),
          y: Math.max(PAD.top + 22 + hh, Math.min(H - PAD.bottom - 18 - hh, initY)),
          hw,
          hh,
        };
      });

      // 90 lightweight relaxation iterations (< 4ms for 80 nodes)
      const minX = PAD.left + 6;
      const maxX = W - PAD.right - 6;
      const minY = PAD.top + 28;
      const maxY = H - PAD.bottom - 28;

      for (let iter = 0; iter < 90; iter++) {
        // Pairwise box repulsion
        for (let i = 0; i < nodes.length; i++) {
          const a = nodes[i];
          for (let j = i + 1; j < nodes.length; j++) {
            const b = nodes[j];
            const ox = a.hw + b.hw + 5 - Math.abs(a.x - b.x);
            const oy = a.hh + b.hh + 3.5 - Math.abs(a.y - b.y);
            if (ox > 0 && oy > 0) {
              // Push along the axis requiring less displacement (prefer vertical separation slightly)
              if (oy * 1.4 <= ox) {
                const dir = a.y <= b.y ? -1 : 1;
                const push = oy * 0.54;
                a.y += dir * push;
                b.y -= dir * push;
              } else {
                const dir = a.x <= b.x ? -1 : 1;
                const push = ox * 0.54;
                a.x += dir * push;
                b.x -= dir * push;
              }
            }
          }
        }

        // Gentle spring back toward own dot + keep clear of own dot center + clamp to plot bounds
        for (let i = 0; i < nodes.length; i++) {
          const nd = nodes[i];
          const pull = iter < 55 ? 0.05 : 0.015;
          nd.x += (nd.ax - nd.x) * pull;
          nd.y += (nd.ay - nd.y) * pull;

          // Repel gently from own dot so label doesn't sit right on top of the circle
          const dx = nd.x - nd.ax;
          const dy = nd.y - nd.ay;
          const minDx = nd.hw + nd.r + 2;
          const minDy = nd.hh + nd.r + 1.5;
          if (Math.abs(dx) < minDx && Math.abs(dy) < minDy) {
            if (minDy - Math.abs(dy) < minDx - Math.abs(dx)) {
              nd.y += (dy >= 0 ? 1 : -1) * (minDy - Math.abs(dy)) * 0.45;
            } else {
              nd.x += (dx >= 0 ? 1 : -1) * (minDx - Math.abs(dx)) * 0.45;
            }
          }

          nd.x = Math.max(minX + nd.hw, Math.min(maxX - nd.hw, nd.x));
          nd.y = Math.max(minY + nd.hh, Math.min(maxY - nd.hh, nd.y));
        }
      }

      for (const nd of nodes) {
        const dist = Math.hypot(nd.x - nd.ax, nd.y - nd.ay);
        const needsLeader = dist > nd.hw + nd.r + 5;
        let lx2 = nd.x;
        let ly2 = nd.y;
        if (needsLeader) {
          // Connect leader to nearest edge of label box
          lx2 = Math.max(nd.x - nd.hw, Math.min(nd.x + nd.hw, nd.ax));
          ly2 = Math.max(nd.y - nd.hh, Math.min(nd.y + nd.hh, nd.ay));
        }
        placements.set(nd.sym, {
          x: nd.x,
          y: nd.y + 3.2,
          anchor: 'middle',
          ...(needsLeader
            ? { leaderX1: nd.ax, leaderY1: nd.ay, leaderX2: lx2, leaderY2: ly2 }
            : {}),
        });
      }
    } else if (labelMode === 'clean') {
      const priorityOrder = [...dots].sort((a, b) => b.distScore - a.distScore);
      const occupied: PlacedLabel[] = [
        { x1: btcPx - 14, y1: btcPy - 14, x2: btcPx + 14, y2: btcPy + 14 },
      ];
      for (const d of dots) {
        occupied.push({
          x1: d.cx - d.r - 1,
          y1: d.cy - d.r - 1,
          x2: d.cx + d.r + 1,
          y2: d.cy + d.r + 1,
        });
      }

      for (const d of priorityOrder) {
        const textW = d.coin.displayName.length * 6.2 + 6;
        const textH = 12;
        const candidates: {
          x: number;
          y: number;
          anchor: 'start' | 'end' | 'middle';
          box: PlacedLabel;
        }[] = [
          {
            x: d.cx + d.r + 5,
            y: d.cy + 3.5,
            anchor: 'start',
            box: { x1: d.cx + d.r + 3, y1: d.cy - 6, x2: d.cx + d.r + 5 + textW, y2: d.cy + 6 },
          },
          {
            x: d.cx - d.r - 5,
            y: d.cy + 3.5,
            anchor: 'end',
            box: { x1: d.cx - d.r - 5 - textW, y1: d.cy - 6, x2: d.cx - d.r - 3, y2: d.cy + 6 },
          },
          {
            x: d.cx,
            y: d.cy - d.r - 5,
            anchor: 'middle',
            box: {
              x1: d.cx - textW / 2,
              y1: d.cy - d.r - 4 - textH,
              x2: d.cx + textW / 2,
              y2: d.cy - d.r - 2,
            },
          },
          {
            x: d.cx,
            y: d.cy + d.r + 12,
            anchor: 'middle',
            box: {
              x1: d.cx - textW / 2,
              y1: d.cy + d.r + 2,
              x2: d.cx + textW / 2,
              y2: d.cy + d.r + 2 + textH,
            },
          },
        ];

        for (const cand of candidates) {
          if (
            cand.box.x1 < PAD.left + 2 ||
            cand.box.x2 > W - PAD.right - 2 ||
            cand.box.y1 < PAD.top + 18 ||
            cand.box.y2 > H - PAD.bottom - 14
          ) {
            continue;
          }
          if (!occupied.some((occ) => overlaps(cand.box, occ))) {
            occupied.push(cand.box);
            placements.set(d.coin.symbol, { x: cand.x, y: cand.y, anchor: cand.anchor });
            break;
          }
        }
      }
    }

    const outCnt = dots.filter((d) => d.isOutlier).length;
    return { renderedDots: dots, labelPlacements: placements, outlierCount: outCnt };
  }, [points, activeDomain, btcX, btcY, sxScale, syScale, btcPx, btcPy, txMin, txMax, tyMin, tyMax, labelMode]);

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
    if (pt.x < PAD.left || pt.x > W - PAD.right || pt.y < PAD.top || pt.y > H - PAD.bottom) return;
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
            x1: Math.max(PAD.left, Math.min(W - PAD.right, pt.x)),
            y1: Math.max(PAD.top, Math.min(H - PAD.bottom, pt.y)),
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

  // Floating tooltip position (auto-avoid edges)
  const tooltipPos = hoveredDot
    ? {
        x: hoveredDot.cx > W - 260 ? hoveredDot.cx - 216 : hoveredDot.cx + 16,
        y: hoveredDot.cy < PAD.top + 90 ? hoveredDot.cy + 14 : hoveredDot.cy - 92,
      }
    : null;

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
              title="所有标的均显示 Ticker，自动避让重叠并配牵引线"
            >
              全部标名
            </button>
            <button
              type="button"
              className={labelMode === 'clean' ? 'active' : ''}
              onClick={() => setLabelMode('clean')}
              title="仅显示关键代表标的，画面更留白"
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
          {/* Quadrant subtle background tints anchored at BTC crosshair */}
          <rect
            x={btcPx}
            y={PAD.top}
            width={Math.max(0, W - PAD.right - btcPx)}
            height={Math.max(0, btcPy - PAD.top)}
            fill="rgba(0, 122, 61, 0.055)"
          />
          <rect
            x={PAD.left}
            y={btcPy}
            width={Math.max(0, btcPx - PAD.left)}
            height={Math.max(0, H - PAD.bottom - btcPy)}
            fill="rgba(200, 30, 30, 0.045)"
          />

          {/* Plot structural frame */}
          <rect
            x={PAD.left}
            y={PAD.top}
            width={innerW}
            height={innerH}
            fill="none"
            stroke="#000000"
            strokeWidth="1.5"
          />

          {/* Grid lines */}
          {xTicks.map((t, i) => (
            <g key={`x-${i}`}>
              <line x1={px(t)} y1={PAD.top} x2={px(t)} y2={H - PAD.bottom} stroke="#E0E0E0" />
              <text x={px(t)} y={H - PAD.bottom + 18} textAnchor="middle" className="axis-label">
                {formatPct(t, true, 0)}
              </text>
            </g>
          ))}
          {yTicks.map((t, i) => (
            <g key={`y-${i}`}>
              <line x1={PAD.left} y1={py(t)} x2={W - PAD.right} y2={py(t)} stroke="#E0E0E0" />
              <text x={PAD.left - 8} y={py(t) + 3.5} textAnchor="end" className="axis-label">
                {formatPct(t, true, 0)}
              </text>
            </g>
          ))}

          {/* Zero lines */}
          {activeDomain.xMin < 0 && activeDomain.xMax > 0 && (
            <line x1={px(0)} y1={PAD.top} x2={px(0)} y2={H - PAD.bottom} stroke="#999999" strokeWidth="1" />
          )}
          {activeDomain.yMin < 0 && activeDomain.yMax > 0 && (
            <line x1={PAD.left} y1={py(0)} x2={W - PAD.right} y2={py(0)} stroke="#999999" strokeWidth="1" />
          )}

          {/* BTC reference crosshair + sharp edge pills */}
          <line
            x1={btcPx}
            y1={PAD.top}
            x2={btcPx}
            y2={H - PAD.bottom}
            stroke="#D9480F"
            strokeWidth="1.5"
            strokeDasharray="4 3"
          />
          <line
            x1={PAD.left}
            y1={btcPy}
            x2={W - PAD.right}
            y2={btcPy}
            stroke="#D9480F"
            strokeWidth="1.5"
            strokeDasharray="4 3"
          />
          <g pointerEvents="none">
            <rect x={btcPx - 46} y={PAD.top - 22} width={92} height={18} rx={0} fill="#000000" stroke="#000000" />
            <text x={btcPx} y={PAD.top - 9.5} textAnchor="middle" className="scatter-btc-pill">
              BTC {formatPct(btcX, true, 1)}
            </text>
            <rect x={W - PAD.right + 4} y={btcPy - 9} width={50} height={18} rx={0} fill="#000000" stroke="#000000" />
            <text x={W - PAD.right + 29} y={btcPy + 3.5} textAnchor="middle" className="scatter-btc-pill">
              {formatPct(btcY, true, 1)}
            </text>
          </g>

          {/* Quadrant Corner Labels */}
          <text x={W - PAD.right - 8} y={PAD.top + 16} textAnchor="end" className="quad-label quad-pos">
            {isVRebound ? '抗跌 + 强反弹（真强势）' : '全段双优龙头'}
          </text>
          <text x={PAD.left + 8} y={PAD.top + 16} textAnchor="start" className="quad-label quad-neutral">
            {isVRebound ? '深跌 + 高弹性反弹' : '后发补涨'}
          </text>
          <text x={W - PAD.right - 8} y={H - PAD.bottom - 10} textAnchor="end" className="quad-label quad-neutral">
            {isVRebound ? '前期抗跌但反弹滞涨' : '先涨后吐'}
          </text>
          <text x={PAD.left + 8} y={H - PAD.bottom - 10} textAnchor="start" className="quad-label quad-neg">
            持续跑输 BTC（弱势）
          </text>

          {/* Hover spotlight guide lines */}
          {hoveredDot && (
            <g pointerEvents="none">
              <line
                x1={hoveredDot.cx}
                y1={PAD.top}
                x2={hoveredDot.cx}
                y2={H - PAD.bottom}
                stroke="#111613"
                strokeWidth="1"
                strokeDasharray="2 3"
                opacity="0.35"
              />
              <line
                x1={PAD.left}
                y1={hoveredDot.cy}
                x2={W - PAD.right}
                y2={hoveredDot.cy}
                stroke="#111613"
                strokeWidth="1"
                strokeDasharray="2 3"
                opacity="0.35"
              />
            </g>
          )}

          {/* Data dots */}
          {renderedDots.map((d) => {
            const isHover = hovered?.symbol === d.coin.symbol;
            const dimmed = hovered !== null && !isHover;
            const r = isHover ? Math.max(7.5, d.r + 2) : d.r;
            return (
              <g
                key={d.coin.symbol}
                className="scatter-dot-group"
                onMouseEnter={() => setHovered(d.coin)}
                onMouseLeave={() => setHovered(null)}
                onClick={() => onSelectCoin(d.coin)}
                opacity={dimmed ? 0.25 : 1}
              >
                {d.isOutlier ? (
                  <rect
                    x={d.cx - r}
                    y={d.cy - r}
                    width={r * 2}
                    height={r * 2}
                    rx={2}
                    transform={`rotate(45 ${d.cx} ${d.cy})`}
                    fill={d.fill}
                    fillOpacity={isHover ? 1 : 0.85}
                    stroke={isHover ? '#111613' : '#FFFFFF'}
                    strokeWidth={isHover ? 2 : 1.3}
                  />
                ) : (
                  <circle
                    cx={d.cx}
                    cy={d.cy}
                    r={r}
                    fill={d.fill}
                    fillOpacity={isHover ? 1 : 0.78}
                    stroke={isHover ? '#111613' : '#FFFFFF'}
                    strokeWidth={isHover ? 2 : 1.2}
                  />
                )}
              </g>
            );
          })}

          {/* Collision-free static labels rendered ABOVE all dots with white halo + subtle leader lines */}
          <g pointerEvents="none">
            {renderedDots.map((d) => {
              const pos = labelPlacements.get(d.coin.symbol);
              if (!pos) return null;
              const isHover = hovered?.symbol === d.coin.symbol;
              const dimmed = hovered !== null && !isHover;
              return (
                <g key={`lbl-${d.coin.symbol}`} opacity={dimmed ? 0.16 : 1}>
                  {pos.leaderX1 !== undefined && (
                    <line
                      x1={pos.leaderX1}
                      y1={pos.leaderY1}
                      x2={pos.leaderX2}
                      y2={pos.leaderY2}
                      stroke={isHover ? '#111613' : '#B8C2BA'}
                      strokeWidth={isHover ? 1.1 : 0.75}
                    />
                  )}
                  <text
                    x={pos.x}
                    y={pos.y}
                    textAnchor={pos.anchor}
                    className={`scatter-dot-label ${isHover ? 'is-hover' : ''}`}
                  >
                    {d.coin.displayName}
                  </text>
                </g>
              );
            })}
          </g>

          {/* BTC Benchmark diamond */}
          <g pointerEvents="none">
            <polygon
              points={`${btcPx},${btcPy - 7.5} ${btcPx + 7.5},${btcPy} ${btcPx},${btcPy + 7.5} ${btcPx - 7.5},${btcPy}`}
              fill="#D9480F"
              stroke="#000000"
              strokeWidth="1.6"
            />
          </g>

          {/* Drag-to-zoom selection rectangle */}
          {brushBox && (
            <rect
              x={Math.min(brushBox.x0, brushBox.x1)}
              y={Math.min(brushBox.y0, brushBox.y1)}
              width={Math.abs(brushBox.x1 - brushBox.x0)}
              height={Math.abs(brushBox.y1 - brushBox.y0)}
              fill="rgba(0, 0, 0, 0.08)"
              stroke="#000000"
              strokeWidth="1.5"
              strokeDasharray="4 2"
              pointerEvents="none"
            />
          )}

          {/* Crisp Brutalist Floating Tooltip Card for hovered coin */}
          {hoveredDot && tooltipPos && (
            <g transform={`translate(${tooltipPos.x}, ${tooltipPos.y})`} pointerEvents="none">
              <rect x={4} y={4} width={212} height={88} fill="#000000" />
              <rect
                x={0}
                y={0}
                width={212}
                height={88}
                rx={0}
                fill="#FFFFFF"
                stroke="#000000"
                strokeWidth="2"
              />
              <text x={10} y={20} className="tooltip-title">
                {hoveredDot.coin.displayName}
                {hoveredDot.coin.marketCapRank !== null ? ` #${hoveredDot.coin.marketCapRank}` : ''}
              </text>
              <text x={202} y={20} textAnchor="end" className="tooltip-sub">
                {hoveredDot.coin.sectors[0]} · {formatVolume(hoveredDot.coin.quoteVolume24h)}
              </text>
              <line x1={10} y1={28} x2={202} y2={28} stroke="#000000" strokeWidth="1" />
              <text x={10} y={45} className="tooltip-kv">
                {hasSplit ? '首段涨跌' : '最大回撤'}: {formatPct(hoveredDot.x)}
              </text>
              <text x={10} y={62} className="tooltip-kv">
                {hasSplit ? '反弹/次段' : '全段涨跌'}: {formatPct(hoveredDot.y)}
              </text>
              <text x={10} y={78} className="tooltip-kv">
                全段 {formatPct(hoveredDot.coin.fullReturn)} · 超BTC {formatPP(hoveredDot.coin.alphaFull)}pp
              </text>
            </g>
          )}

          {/* Axis Titles */}
          <text x={PAD.left + innerW / 2} y={H - 10} textAnchor="middle" className="scatter-axis-title">
            {xLabel}
          </text>
          <text
            x={16}
            y={PAD.top + innerH / 2}
            textAnchor="middle"
            transform={`rotate(-90 16 ${PAD.top + innerH / 2})`}
            className="scatter-axis-title"
          >
            {yLabel}
          </text>
        </svg>
      </div>
    </section>
  );
};
