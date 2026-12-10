import React, { useMemo, useState } from 'react';
import { ArrowDown, ArrowUp, Search } from 'lucide-react';
import { formatEff, formatPP, formatPct, formatVolume } from '../lib/format';
import type { BtcRegimeSummary, CoinAnalysis } from '../lib/types';
import { Sparkline } from './Sparkline';

interface ScreenerTableProps {
  analyses: CoinAnalysis[];
  regime: BtcRegimeSummary;
  selectedSymbol: string | null;
  onSelectCoin: (coin: CoinAnalysis) => void;
}

type SortKey =
  | 'marketCapRank'
  | 'leg1Return'
  | 'leg2Return'
  | 'fullReturn'
  | 'alphaFull'
  | 'leg1MaxDrawdown'
  | 'selfLowToHigh'
  | 'leg2DrawdownFromPeak'
  | 'leg1Efficiency'
  | 'betaToBtc'
  | 'quoteVolume24h';

export const ScreenerTable: React.FC<ScreenerTableProps> = ({
  analyses,
  regime,
  selectedSymbol,
  onSelectCoin,
}) => {
  const hasSplit = regime.pivotTime !== null;
  const [query, setQuery] = useState('');
  const [sortKey, setSortKey] = useState<SortKey>(hasSplit ? 'leg2Return' : 'fullReturn');
  const [sortDir, setSortDir] = useState<'desc' | 'asc'>('desc');

  const toggleSort = (key: SortKey) => {
    if (sortKey === key) {
      setSortDir((d) => (d === 'desc' ? 'asc' : 'desc'));
    } else {
      setSortKey(key);
      setSortDir(key === 'marketCapRank' ? 'asc' : 'desc');
    }
  };

  const rows = useMemo(() => {
    const q = query.trim().toUpperCase();
    const list = q
      ? analyses.filter(
          (c) =>
            c.displayName.toUpperCase().includes(q) ||
            c.symbol.toUpperCase().includes(q) ||
            c.sectors.some((s) => s.toUpperCase().includes(q)) ||
            (c.marketCapRank !== null && `#${c.marketCapRank}`.includes(q))
        )
      : analyses;

    const sorted = [...list].sort((a, b) => {
      if (sortKey === 'marketCapRank') {
        const ra = a.marketCapRank ?? 999999;
        const rb = b.marketCapRank ?? 999999;
        return sortDir === 'asc' ? ra - rb : rb - ra;
      }
      const va = a[sortKey] ?? -999;
      const vb = b[sortKey] ?? -999;
      return sortDir === 'desc' ? Number(vb) - Number(va) : Number(va) - Number(vb);
    });
    return sorted;
  }, [analyses, query, sortKey, sortDir]);

  const SortIcon = ({ col }: { col: SortKey }) => {
    if (sortKey !== col) return null;
    return sortDir === 'desc' ? <ArrowDown size={12} /> : <ArrowUp size={12} />;
  };

  return (
    <section className="screener-card" data-mod="MATRIX_ALL">
      <div className="screener-toolbar">
        <div className="search-input-wrap">
          <Search size={14} />
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="搜索标的 / 板块 / 市值排名（如 SOL、PEPE、AI、#12）"
            aria-label="搜索标的或板块"
          />
          {query && (
            <button type="button" className="clear-search" onClick={() => setQuery('')}>
              清除
            </button>
          )}
        </div>
        <span className="screener-count">
          共 {rows.length} 个符合条件的山寨永续合约 · 点击任意行查看与 BTC 叠加对比
        </span>
      </div>

      <div className="screener-scroll">
        <table className="screener-table">
          <thead>
            <tr>
              <th className="col-rank">#</th>
              <th className="col-sym">标的 / 板块</th>
              <th className="col-num sortable" onClick={() => toggleSort('marketCapRank')}>
                <span>
                  市值 <SortIcon col="marketCapRank" />
                </span>
              </th>
              {hasSplit && (
                <th className="col-num sortable" onClick={() => toggleSort('leg1Return')}>
                  <span>
                    {regime.regime === 'v-rebound' ? '跌段涨跌' : '首段涨跌'}{' '}
                    <SortIcon col="leg1Return" />
                  </span>
                </th>
              )}
              {hasSplit && (
                <th className="col-num sortable" onClick={() => toggleSort('leg2Return')}>
                  <span>
                    {regime.regime === 'v-rebound' ? '反弹净涨' : '次段涨跌'}{' '}
                    <SortIcon col="leg2Return" />
                  </span>
                </th>
              )}
              <th className="col-num sortable" onClick={() => toggleSort('fullReturn')}>
                <span>
                  全段涨跌 <SortIcon col="fullReturn" />
                </span>
              </th>
              <th className="col-num sortable" onClick={() => toggleSort('alphaFull')}>
                <span>
                  超 BTC(pp) <SortIcon col="alphaFull" />
                </span>
              </th>
              <th className="col-num sortable" onClick={() => toggleSort('leg1MaxDrawdown')}>
                <span>
                  {hasSplit ? '首段最大回撤' : '最大回撤'} <SortIcon col="leg1MaxDrawdown" />
                </span>
              </th>
              <th className="col-num sortable" onClick={() => toggleSort('selfLowToHigh')}>
                <span>
                  自低点弹性 <SortIcon col="selfLowToHigh" />
                </span>
              </th>
              {hasSplit && (
                <th className="col-num sortable" onClick={() => toggleSort('leg2DrawdownFromPeak')}>
                  <span>
                    反弹高位回吐 <SortIcon col="leg2DrawdownFromPeak" />
                  </span>
                </th>
              )}
              <th className="col-num sortable" onClick={() => toggleSort('leg1Efficiency')}>
                <span>
                  方向效率 <SortIcon col="leg1Efficiency" />
                </span>
              </th>
              <th className="col-num sortable" onClick={() => toggleSort('betaToBtc')}>
                <span>
                  Beta <SortIcon col="betaToBtc" />
                </span>
              </th>
              <th className="col-num sortable" onClick={() => toggleSort('quoteVolume24h')}>
                <span>
                  24h 成交额 <SortIcon col="quoteVolume24h" />
                </span>
              </th>
              <th className="col-spark">全段走势</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((c, idx) => (
              <tr
                key={c.symbol}
                className={`board-row ${selectedSymbol === c.symbol ? 'is-selected' : ''}`}
                onClick={() => onSelectCoin(c)}
              >
                <td className="col-rank">{String(idx + 1).padStart(2, '0')}</td>
                <td className="col-sym">
                  <div className="screener-sym-cell">
                    <span className="sym-name">{c.displayName}</span>
                    <span className="sym-sector">{c.sectors[0]}</span>
                  </div>
                </td>
                <td className="col-num">
                  {c.marketCapRank !== null ? (
                    <span className="mc-rank-tag">#{c.marketCapRank}</span>
                  ) : (
                    <span className="val-neutral">—</span>
                  )}
                </td>
                {hasSplit && (
                  <td className={`col-num ${c.leg1Return >= 0 ? 'val-pos' : 'val-neg'}`}>
                    {formatPct(c.leg1Return)}
                  </td>
                )}
                {hasSplit && (
                  <td
                    className={`col-num col-primary-metric ${
                      (c.leg2Return ?? 0) >= 0 ? 'val-pos' : 'val-neg'
                    }`}
                  >
                    {formatPct(c.leg2Return)}
                  </td>
                )}
                <td className={`col-num ${c.fullReturn >= 0 ? 'val-pos' : 'val-neg'}`}>
                  {formatPct(c.fullReturn)}
                </td>
                <td className={`col-num ${c.alphaFull >= 0 ? 'val-pos' : 'val-neg'}`}>
                  {formatPP(c.alphaFull)}
                </td>
                <td className="col-num val-neg">{formatPct(c.leg1MaxDrawdown)}</td>
                <td className="col-num val-pos">{formatPct(c.selfLowToHigh)}</td>
                {hasSplit && (
                  <td className="col-num val-neg">{formatPct(c.leg2DrawdownFromPeak)}</td>
                )}
                <td className="col-num val-ink">{formatEff(c.leg1Efficiency)}</td>
                <td className="col-num val-neutral">{c.betaToBtc.toFixed(2)}</td>
                <td className="col-num val-neutral">{formatVolume(c.quoteVolume24h)}</td>
                <td className="col-spark">
                  <Sparkline
                    values={c.sparkFull}
                    pivotFrac={c.sparkPivotFrac}
                    tone={c.fullReturn >= 0 ? 'positive' : 'negative'}
                    width={86}
                    height={22}
                  />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
};
