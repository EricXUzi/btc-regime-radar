import React from 'react';
import { formatEff, formatPP, formatPct } from '../lib/format';
import type { BoardColumn, BoardSpec, CoinAnalysis } from '../lib/types';
import { Sparkline } from './Sparkline';

interface LeaderboardCardProps {
  board: BoardSpec;
  boardIndex: number;
  hoveredSymbol: string | null;
  selectedSymbol: string | null;
  onHoverSymbol: (sym: string | null) => void;
  onSelectCoin: (coin: CoinAnalysis) => void;
}

function formatCellValue(col: BoardColumn, raw: number | string | null): string {
  if (raw === null || raw === undefined) return '—';
  if (col.format === 'time') return String(raw);
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return '—';
  if (col.format === 'pct') return formatPct(raw, true, 2);
  if (col.format === 'pp') return formatPP(raw, 2);
  if (col.format === 'eff') return formatEff(raw);
  return String(raw);
}

function cellColorClass(col: BoardColumn, raw: number | string | null): string {
  if (col.format === 'time' || typeof raw !== 'number' || !Number.isFinite(raw)) {
    return 'val-neutral';
  }
  if (col.colorMode === 'neutral') return 'val-ink';
  if (col.colorMode === 'positive') return raw >= 0 ? 'val-pos' : 'val-neg';
  if (col.colorMode === 'negative') return raw <= 0 ? 'val-neg' : 'val-pos';
  if (raw > 0.00001) return 'val-pos';
  if (raw < -0.00001) return 'val-neg';
  return 'val-neutral';
}

export const LeaderboardCard: React.FC<LeaderboardCardProps> = React.memo(
  ({ board, boardIndex, hoveredSymbol, selectedSymbol, onHoverSymbol, onSelectCoin }) => {
    const modTag = `BRD_${String(boardIndex + 1).padStart(2, '0')}`;
    return (
      <article className={`board-card board-accent-${board.accent}`} data-mod={modTag}>
        <header className="board-head">
          <div className="board-title-row">
            <h3 className="board-title">
              <span className={`board-rule board-rule-${board.accent}`} aria-hidden="true" />
              {board.title}
            </h3>
            <span className="board-time-tag">{board.timeRangeLabel}</span>
          </div>
          <p className="board-subtitle">{board.subtitle}</p>
        </header>

        {board.rows.length === 0 ? (
          <div className="board-empty">当前筛选条件下无符合阈值的标的</div>
        ) : (
          <div className="board-table-wrap">
            <table className="board-table">
              <thead>
                <tr>
                  <th className="col-rank">位次</th>
                  <th className="col-sym">标的</th>
                  {board.columns.map((col) => (
                    <th key={col.key} className="col-num">
                      {col.label}
                      {col.footnote && <sup className="fn-sup">{col.footnote}</sup>}
                    </th>
                  ))}
                  <th className="col-spark">同期走势</th>
                </tr>
              </thead>
              <tbody>
                {board.rows.map((row) => {
                  const isHovered = hoveredSymbol === row.symbol;
                  const isSelected = selectedSymbol === row.symbol;
                  return (
                    <tr
                      key={row.symbol}
                      className={`board-row ${isHovered ? 'is-hovered' : ''} ${
                        isSelected ? 'is-selected' : ''
                      }`}
                      onMouseEnter={() => onHoverSymbol(row.symbol)}
                      onMouseLeave={() => onHoverSymbol(null)}
                      onClick={() => onSelectCoin(row.analysis)}
                    >
                      <td className="col-rank">{String(row.rank).padStart(2, '0')}</td>
                      <td className="col-sym">
                        <span className="sym-cell-inline">
                          <span className="sym-name">{row.displayName}</span>
                          {row.marketCapRank !== null && (
                            <span className="mc-rank-tag" title={`市值排名 #${row.marketCapRank}`}>
                              #{row.marketCapRank}
                            </span>
                          )}
                        </span>
                      </td>
                      {board.columns.map((col, idx) => {
                        const raw = row.values[col.key];
                        return (
                          <td
                            key={col.key}
                            className={`col-num ${idx === 0 ? 'col-primary-metric' : ''} ${cellColorClass(
                              col,
                              raw
                            )}`}
                          >
                            {formatCellValue(col, raw)}
                          </td>
                        );
                      })}
                      <td className="col-spark">
                        <Sparkline
                          values={row.spark}
                          pivotFrac={row.sparkPivotFrac}
                          tone={row.sparkTone}
                        />
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </article>
    );
  }
);

LeaderboardCard.displayName = 'LeaderboardCard';
