import React, { useEffect, useMemo, useState } from 'react';
import { ExternalLink, X } from 'lucide-react';
import {
  formatCompactTime,
  formatEff,
  formatPP,
  formatPct,
  formatPrice,
  formatShortDateTime,
  formatVolume,
} from '../lib/format';
import type { BoardSpec, BtcRegimeSummary, CoinAnalysis } from '../lib/types';

interface CoinDrawerProps {
  coin: CoinAnalysis | null;
  regime: BtcRegimeSummary | null;
  boards: BoardSpec[];
  intervalLabel: string;
  onClose: () => void;
}

const W = 540;
const H = 224;
const PAD = { top: 20, right: 56, bottom: 26, left: 10 };

export const CoinDrawer: React.FC<CoinDrawerProps> = ({
  coin,
  regime,
  boards,
  intervalLabel,
  onClose,
}) => {
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const appearances = useMemo(() => {
    if (!coin) return [];
    const list: { title: string; rank: number; accent: string }[] = [];
    for (const b of boards) {
      const hit = b.rows.find((r) => r.symbol === coin.symbol);
      if (hit) list.push({ title: b.title, rank: hit.rank, accent: b.accent });
    }
    return list;
  }, [coin, boards]);

  const chartData = useMemo(() => {
    if (!coin || coin.alignedCloses.length < 2) return null;
    const baseCoin = coin.startOpen;
    const baseBtc = regime?.startPrice || coin.alignedBtcCloses[0];
    const coinNorm = coin.alignedCloses.map((p) => (p - baseCoin) / baseCoin);
    const btcNorm = coin.alignedBtcCloses.map((p) => (p - baseBtc) / baseBtc);
    const all = [...coinNorm, ...btcNorm, 0];
    let lo = Math.min(...all);
    let hi = Math.max(...all);
    const pad = Math.max(0.015, (hi - lo) * 0.12);
    lo -= pad;
    hi += pad;
    return { coinNorm, btcNorm, lo, hi, n: coinNorm.length };
  }, [coin, regime]);

  if (!coin || !regime || !chartData) return null;

  const innerW = W - PAD.left - PAD.right;
  const innerH = H - PAD.top - PAD.bottom;
  const xOf = (i: number) => PAD.left + (i / (chartData.n - 1)) * innerW;
  const yOf = (v: number) =>
    PAD.top + (1 - (v - chartData.lo) / Math.max(1e-6, chartData.hi - chartData.lo)) * innerH;

  const coinPath = chartData.coinNorm
    .map((v, i) => `${i === 0 ? 'M' : 'L'}${xOf(i).toFixed(1)},${yOf(v).toFixed(1)}`)
    .join(' ');
  const btcPath = chartData.btcNorm
    .map((v, i) => `${i === 0 ? 'M' : 'L'}${xOf(i).toFixed(1)},${yOf(v).toFixed(1)}`)
    .join(' ');

  const pivotRel =
    regime.pivotIdx !== null
      ? Math.max(0, Math.min(chartData.n - 1, regime.pivotIdx - regime.startIdx))
      : null;

  const yTicks = [0, 0.33, 0.67, 1].map((t) => chartData.lo + t * (chartData.hi - chartData.lo));

  const hIdx = hoverIdx !== null && hoverIdx < chartData.n ? hoverIdx : chartData.n - 1;
  const hCoinRet = chartData.coinNorm[hIdx];
  const hBtcRet = chartData.btcNorm[hIdx];
  const hSpread = (hCoinRet - hBtcRet) * 100;
  const coinLineColor = coin.fullReturn >= 0 ? '#007A3D' : '#C81E1E';

  return (
    <div className="drawer-backdrop" onClick={onClose}>
      <aside
        className="coin-drawer"
        onClick={(e) => e.stopPropagation()}
        aria-label={`${coin.displayName} 详情`}
      >
        <header className="drawer-head">
          <div>
            <div className="drawer-title-row">
              <h2>{coin.displayName}</h2>
              {coin.marketCapRank !== null && (
                <span className="mc-rank-tag mc-rank-tag-inv">MC #{coin.marketCapRank}</span>
              )}
              <span className="drawer-symbol-sub">{coin.symbol}</span>
              {coin.sectors.map((s) => (
                <span key={s} className="sector-badge">
                  {s}
                </span>
              ))}
            </div>
            <div className="drawer-price-meta">
              现价 ${formatPrice(coin.lastPrice)} · 24h 额 {formatVolume(coin.quoteVolume24h)} · Beta{' '}
              {coin.betaToBtc.toFixed(2)} · {intervalLabel}
            </div>
          </div>

          <div className="drawer-head-actions">
            <a
              href={`https://www.binance.com/zh-CN/futures/${coin.symbol}`}
              target="_blank"
              rel="noreferrer"
              className="ghost-btn"
            >
              币安 K 线 <ExternalLink size={13} />
            </a>
            <button type="button" className="icon-close-btn" onClick={onClose} aria-label="关闭抽屉">
              <X size={18} />
            </button>
          </div>
        </header>

        {appearances.length > 0 && (
          <div className="drawer-badges">
            <span className="drawer-badges-label">本次上榜 //</span>
            {appearances.map((a) => (
              <span key={a.title} className={`rank-pill rank-pill-${a.accent}`}>
                #{a.rank} {a.title}
              </span>
            ))}
          </div>
        )}

        <div className="drawer-chart-box">
          <div className="drawer-chart-legend">
            <div className="legend-left">
              <span className="legend-item">
                <i className="swatch" style={{ background: coinLineColor }} /> {coin.displayName}{' '}
                <strong className={hCoinRet >= 0 ? 'txt-pos' : 'txt-neg'}>{formatPct(hCoinRet)}</strong>
              </span>
              <span className="legend-item">
                <i className="swatch swatch-btc" /> BTC{' '}
                <strong className={hBtcRet >= 0 ? 'txt-pos' : 'txt-neg'}>{formatPct(hBtcRet)}</strong>
              </span>
              <span className="legend-item">
                超额{' '}
                <strong className={hSpread >= 0 ? 'txt-pos' : 'txt-neg'}>
                  {formatPP(hSpread)} pp
                </strong>
              </span>
            </div>
            <span className="legend-time">
              {formatShortDateTime(coin.alignedTimes[hIdx], true)} · ${formatPrice(coin.alignedCloses[hIdx])}
            </span>
          </div>

          <svg
            viewBox={`0 0 ${W} ${H}`}
            className="drawer-svg"
            onMouseMove={(e) => {
              const rect = e.currentTarget.getBoundingClientRect();
              const rx = ((e.clientX - rect.left) / rect.width) * W - PAD.left;
              const idx = Math.max(0, Math.min(chartData.n - 1, Math.round((rx / innerW) * (chartData.n - 1))));
              setHoverIdx(idx);
            }}
            onMouseLeave={() => setHoverIdx(null)}
          >
            {yTicks.map((t, idx) => (
              <g key={idx}>
                <line x1={PAD.left} y1={yOf(t)} x2={W - PAD.right} y2={yOf(t)} stroke="#E0E0E0" />
                <text x={W - PAD.right + 6} y={yOf(t) + 3.5} className="axis-label">
                  {formatPct(t, true, 0)}
                </text>
              </g>
            ))}

            {/* 0% baseline */}
            <line
              x1={PAD.left}
              y1={yOf(0)}
              x2={W - PAD.right}
              y2={yOf(0)}
              stroke="#000000"
              strokeWidth="1.1"
              strokeDasharray="3 3"
              opacity="0.55"
            />

            {/* BTC Pivot marker */}
            {pivotRel !== null && (
              <line
                x1={xOf(pivotRel)}
                y1={PAD.top}
                x2={xOf(pivotRel)}
                y2={H - PAD.bottom}
                stroke="#D9480F"
                strokeWidth="1.5"
                strokeDasharray="4 3"
              />
            )}

            {/* BTC line */}
            <path d={btcPath} fill="none" stroke="#555555" strokeWidth="1.6" strokeDasharray="4 2.5" />
            {/* Coin line */}
            <path
              d={coinPath}
              fill="none"
              stroke={coinLineColor}
              strokeWidth="2.3"
              strokeLinejoin="miter"
            />

            {hoverIdx !== null && (
              <g pointerEvents="none">
                <line
                  x1={xOf(hIdx)}
                  y1={PAD.top}
                  x2={xOf(hIdx)}
                  y2={H - PAD.bottom}
                  stroke="#000000"
                  strokeWidth="1"
                  strokeDasharray="2 2"
                />
                <rect x={xOf(hIdx) - 3} y={yOf(hBtcRet) - 3} width="6" height="6" fill="#555555" />
                <rect
                  x={xOf(hIdx) - 4}
                  y={yOf(hCoinRet) - 4}
                  width="8"
                  height="8"
                  fill={coinLineColor}
                  stroke="#000000"
                  strokeWidth="1.5"
                />
              </g>
            )}
          </svg>
        </div>

        <div className="drawer-kpi-grid">
          <div className="kpi-cell">
            <span className="kpi-label">全段涨跌</span>
            <strong className={coin.fullReturn >= 0 ? 'txt-pos' : 'txt-neg'}>
              {formatPct(coin.fullReturn)}
            </strong>
            <small>超 BTC {formatPP(coin.alphaFull)} pp</small>
          </div>
          <div className="kpi-cell">
            <span className="kpi-label">{regime.pivotTime ? '首段涨跌' : '区间最大回撤'}</span>
            <strong className={regime.pivotTime ? (coin.leg1Return >= 0 ? 'txt-pos' : 'txt-neg') : 'txt-neg'}>
              {regime.pivotTime ? formatPct(coin.leg1Return) : formatPct(coin.fullMaxDrawdown)}
            </strong>
            <small>
              {regime.pivotTime
                ? `超 BTC ${formatPP(coin.alphaLeg1)} pp`
                : `振幅 ${formatPct(coin.fullAmplitude, false)}`}
            </small>
          </div>
          {regime.pivotTime && (
            <div className="kpi-cell">
              <span className="kpi-label">次段（反弹/回落）</span>
              <strong className={(coin.leg2Return ?? 0) >= 0 ? 'txt-pos' : 'txt-neg'}>
                {formatPct(coin.leg2Return)}
              </strong>
              <small>段内最高 {formatPct(coin.leg2PeakGain)}</small>
            </div>
          )}
          <div className="kpi-cell">
            <span className="kpi-label">首段最大回撤</span>
            <strong className="txt-neg">{formatPct(coin.leg1MaxDrawdown)}</strong>
            <small>盘中最低 {formatPct(coin.leg1IntradayMin)}</small>
          </div>
          <div className="kpi-cell">
            <span className="kpi-label">自身低点至高点</span>
            <strong className="txt-pos">{formatPct(coin.selfLowToHigh)}</strong>
            <small>低点时刻 {formatCompactTime(coin.selfLowTime)}</small>
          </div>
          <div className="kpi-cell">
            <span className="kpi-label">方向效率</span>
            <strong>{formatEff(coin.leg1Efficiency)}</strong>
            <small>段内最大反弹 {formatPct(coin.leg1MaxRebound)}</small>
          </div>
          {regime.pivotTime && (
            <div className="kpi-cell">
              <span className="kpi-label">次段高位回吐</span>
              <strong className="txt-neg">{formatPct(coin.leg2DrawdownFromPeak)}</strong>
              <small>次段最大回撤 {formatPct(coin.leg2MaxDrawdown)}</small>
            </div>
          )}
          <div className="kpi-cell">
            <span className="kpi-label">价格路径</span>
            <strong>${formatPrice(coin.endClose)}</strong>
            <small>起点 ${formatPrice(coin.startOpen)}</small>
          </div>
        </div>
      </aside>
    </div>
  );
};
