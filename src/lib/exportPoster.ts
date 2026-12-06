import {
  formatBtcPrice,
  formatDateHeader,
  formatEff,
  formatPP,
  formatPct,
  formatShortDateTime,
} from './format';
import type { BoardColumn, BoardSpec, BtcRegimeSummary, Candle } from './types';

function fmtCol(col: BoardColumn, raw: number | string | null): string {
  if (raw === null || raw === undefined) return '—';
  if (col.format === 'time') return String(raw);
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return '—';
  if (col.format === 'pct') return formatPct(raw, true, 2);
  if (col.format === 'pp') return formatPP(raw, 2);
  if (col.format === 'eff') return formatEff(raw);
  return String(raw);
}

function colColor(col: BoardColumn, raw: number | string | null): string {
  if (col.format === 'time' || typeof raw !== 'number' || !Number.isFinite(raw)) return '#57625B';
  if (col.colorMode === 'neutral') return '#111613';
  if (col.colorMode === 'positive') return raw >= 0 ? '#16794B' : '#A83226';
  if (col.colorMode === 'negative') return raw <= 0 ? '#A83226' : '#16794B';
  if (raw > 0.00001) return '#16794B';
  if (raw < -0.00001) return '#A83226';
  return '#57625B';
}

function roundRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + w - r, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + r);
  ctx.lineTo(x + w, y + h - r);
  ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  ctx.lineTo(x + r, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - r);
  ctx.lineTo(x, y + r);
  ctx.quadraticCurveTo(x, y, x + r, y);
  ctx.closePath();
}

export function exportRegimePosterPng(params: {
  btcCandles: Candle[];
  regime: BtcRegimeSummary;
  boards: BoardSpec[];
  coinCount: number;
  intervalLabel: string;
  minVolMillions: number;
  highlightSummary: string;
}) {
  const { btcCandles, regime, boards, coinCount, intervalLabel, minVolMillions, highlightSummary } = params;

  const W = 1240;
  const PAD_X = 36;
  const INNER_W = W - PAD_X * 2;
  const COL_GAP = 20;
  const CARD_W = (INNER_W - COL_GAP) / 2;

  const maxRowsPerBoard = Math.min(10, Math.max(...boards.map((b) => b.rows.length), 1));
  const ROW_H = 31;
  const CARD_H = 104 + maxRowsPerBoard * ROW_H + 14;
  const BOARD_PAIRS = Math.ceil(boards.length / 2);

  const hasSecondary = Boolean(regime.secondaryRebound);
  const HEADER_H = 136;
  const CALLOUT1_H = 54;
  const CALLOUT2_H = hasSecondary ? 64 : 0;
  const FOOTER_H = 82;

  const H =
    32 +
    HEADER_H +
    14 +
    CALLOUT1_H +
    (hasSecondary ? 10 + CALLOUT2_H : 0) +
    20 +
    BOARD_PAIRS * (CARD_H + 18) +
    FOOTER_H +
    20;

  const dpr = 2;
  const canvas = document.createElement('canvas');
  canvas.width = W * dpr;
  canvas.height = H * dpr;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  ctx.scale(dpr, dpr);

  const SANS = '"PingFang SC", "IBM Plex Sans", "Hiragino Sans GB", "Microsoft YaHei", sans-serif';
  const MONO = '"IBM Plex Mono", "SF Mono", Menlo, monospace';

  // Background
  ctx.fillStyle = '#F3F5F2';
  ctx.fillRect(0, 0, W, H);

  let y = 32;

  // --- HEADER LEFT ---
  ctx.font = `600 13px ${MONO}`;
  ctx.fillStyle = '#16794B';
  ctx.fillText(`${formatDateHeader(regime.startTime, regime.endTime)}  /  本地时间`, PAD_X, y + 14);

  ctx.font = `700 40px ${SANS}`;
  ctx.fillStyle = '#111613';
  ctx.fillText(regime.headline, PAD_X, y + 66);

  ctx.font = `500 15px ${SANS}`;
  ctx.fillStyle = '#57625B';
  ctx.fillText(
    `${coinCount + 1} 个活跃永续合约 · ${boards.length} 类各 ${maxRowsPerBoard} 个币 · ${intervalLabel}`,
    PAD_X,
    y + 100
  );

  // --- HEADER RIGHT MINI BTC CHART ---
  const miniW = 540;
  const miniH = 118;
  const miniX = W - PAD_X - miniW;
  const miniY = y + 4;

  roundRect(ctx, miniX, miniY, miniW, miniH, 8);
  ctx.fillStyle = '#FAFBFA';
  ctx.fill();
  ctx.strokeStyle = '#DDE2DC';
  ctx.lineWidth = 1;
  ctx.stroke();

  ctx.font = `700 13px ${SANS}`;
  ctx.fillStyle = '#111613';
  ctx.fillText('BTC 永续价格', miniX + 16, miniY + 22);
  ctx.font = `500 11px ${MONO}`;
  ctx.fillStyle = '#79857D';
  ctx.fillText(`USDT · ${intervalLabel}`, miniX + 106, miniY + 22);

  const slice = btcCandles.slice(regime.startIdx, regime.endIdx + 1);
  if (slice.length >= 2) {
    const cPadL = miniX + 18;
    const cPadR = miniX + miniW - 18;
    const cPadT = miniY + 38;
    const cPadB = miniY + miniH - 22;
    const cw = cPadR - cPadL;
    const ch = cPadB - cPadT;

    let lo = Infinity;
    let hi = -Infinity;
    for (const c of slice) {
      if (c.close < lo) lo = c.close;
      if (c.close > hi) hi = c.close;
    }
    const sp = Math.max(1, hi - lo);
    const sx = (i: number) => cPadL + (i / (slice.length - 1)) * cw;
    const sy = (v: number) => cPadT + (1 - (v - lo) / sp) * ch;

    // Fill area
    ctx.beginPath();
    slice.forEach((c, i) => {
      if (i === 0) ctx.moveTo(sx(i), sy(c.close));
      else ctx.lineTo(sx(i), sy(c.close));
    });
    ctx.lineTo(cPadR, cPadB);
    ctx.lineTo(cPadL, cPadB);
    ctx.closePath();
    const grad = ctx.createLinearGradient(0, cPadT, 0, cPadB);
    grad.addColorStop(0, 'rgba(22, 121, 75, 0.16)');
    grad.addColorStop(1, 'rgba(22, 121, 75, 0.01)');
    ctx.fillStyle = grad;
    ctx.fill();

    // Stroke line
    ctx.beginPath();
    slice.forEach((c, i) => {
      if (i === 0) ctx.moveTo(sx(i), sy(c.close));
      else ctx.lineTo(sx(i), sy(c.close));
    });
    ctx.strokeStyle = '#16794B';
    ctx.lineWidth = 1.8;
    ctx.stroke();

    // Key points
    const pts: { i: number; price: number; time: number; align: CanvasTextAlign }[] = [
      { i: 0, price: slice[0].open, time: slice[0].time, align: 'left' },
    ];
    if (regime.pivotIdx !== null) {
      const rel = Math.max(1, Math.min(slice.length - 2, regime.pivotIdx - regime.startIdx));
      pts.push({ i: rel, price: slice[rel].close, time: slice[rel].closeTime, align: 'center' });
    }
    pts.push({
      i: slice.length - 1,
      price: slice[slice.length - 1].close,
      time: slice[slice.length - 1].closeTime,
      align: 'right',
    });

    for (const pt of pts) {
      const px = sx(pt.i);
      const py = sy(pt.price);
      ctx.beginPath();
      ctx.arc(px, py, 3, 0, Math.PI * 2);
      ctx.fillStyle = '#16794B';
      ctx.fill();

      ctx.font = `600 11px ${MONO}`;
      ctx.fillStyle = '#111613';
      ctx.textAlign = pt.align;
      ctx.fillText(formatBtcPrice(pt.price), px, Math.max(miniY + 34, py - 6));

      ctx.font = `500 10px ${SANS}`;
      ctx.fillStyle = '#738077';
      ctx.fillText(formatShortDateTime(pt.time), px, miniY + miniH - 7);
    }
    ctx.textAlign = 'left';
  }

  y += HEADER_H + 14;

  // --- CALLOUT BAR 1 ---
  roundRect(ctx, PAD_X, y, INNER_W, CALLOUT1_H, 6);
  ctx.fillStyle = '#EDF3EE';
  ctx.fill();
  ctx.fillStyle = '#16794B';
  ctx.fillRect(PAD_X, y, 4, CALLOUT1_H);

  ctx.font = `600 16px ${SANS}`;
  ctx.fillStyle = '#111613';
  ctx.fillText(regime.subline, PAD_X + 18, y + 33);

  if (highlightSummary) {
    ctx.font = `600 14px ${SANS}`;
    ctx.fillStyle = '#16794B';
    ctx.textAlign = 'right';
    ctx.fillText(highlightSummary, W - PAD_X - 18, y + 33);
    ctx.textAlign = 'left';
  }

  y += CALLOUT1_H;

  // --- CALLOUT BAR 2 (Secondary rebound if present) ---
  if (regime.secondaryRebound) {
    y += 10;
    const sec = regime.secondaryRebound;
    roundRect(ctx, PAD_X, y, INNER_W, CALLOUT2_H, 6);
    ctx.fillStyle = '#F7F9F7';
    ctx.fill();
    ctx.strokeStyle = '#DCE3DD';
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.fillStyle = '#16794B';
    ctx.fillRect(PAD_X, y, 4, CALLOUT2_H);

    ctx.font = `600 13.5px ${SANS}`;
    ctx.fillStyle = '#2A352E';
    ctx.fillText(
      `只看二次回落后的反弹  ${formatShortDateTime(sec.startTime)} ~ ${formatShortDateTime(
        sec.endTime
      )}   |   BTC ${formatPct(sec.btcReturn)}`,
      PAD_X + 18,
      y + 25
    );

    const top5Str =
      '前五  ' +
      sec.top5.map((x) => `${x.displayName} ${formatPct(x.ret)}`).join('  ·  ');
    ctx.font = `600 13px ${MONO}`;
    ctx.fillStyle = '#16794B';
    ctx.fillText(top5Str, PAD_X + 18, y + 48);

    y += CALLOUT2_H;
  }

  y += 20;

  // --- 2x4 BOARDS GRID ---
  boards.forEach((board, idx) => {
    const colIdx = idx % 2;
    const rowIdx = Math.floor(idx / 2);
    const bx = PAD_X + colIdx * (CARD_W + COL_GAP);
    const by = y + rowIdx * (CARD_H + 18);

    roundRect(ctx, bx, by, CARD_W, CARD_H, 8);
    ctx.fillStyle = '#FFFFFF';
    ctx.fill();
    ctx.strokeStyle = '#DDE2DC';
    ctx.lineWidth = 1;
    ctx.stroke();

    // Accent bar + Title
    const accentHex =
      board.accent === 'negative' ? '#A83226' : board.accent === 'neutral' ? '#4E5D54' : '#16794B';
    ctx.fillStyle = accentHex;
    ctx.fillRect(bx + 18, by + 20, 3.5, 20);

    ctx.font = `700 19px ${SANS}`;
    ctx.fillStyle = '#111613';
    ctx.fillText(board.title, bx + 30, by + 37);

    // Time range pill
    ctx.font = `500 11.5px ${MONO}`;
    const pillW = ctx.measureText(board.timeRangeLabel).width + 18;
    roundRect(ctx, bx + CARD_W - 18 - pillW, by + 18, pillW, 24, 4);
    ctx.fillStyle = '#F2F5F2';
    ctx.fill();
    ctx.fillStyle = '#57625B';
    ctx.textAlign = 'center';
    ctx.fillText(board.timeRangeLabel, bx + CARD_W - 18 - pillW / 2, by + 34);
    ctx.textAlign = 'left';

    // Subtitle
    ctx.font = `400 12.5px ${SANS}`;
    ctx.fillStyle = '#68746C';
    ctx.fillText(board.subtitle, bx + 18, by + 62);

    // Table header
    const thY = by + 88;
    ctx.font = `600 11.5px ${SANS}`;
    ctx.fillStyle = '#7A867E';
    ctx.fillText('位次', bx + 18, thY);
    ctx.fillText('标的', bx + 56, thY);

    const colXs = [bx + 260, bx + 356, bx + 452];
    board.columns.forEach((c, ci) => {
      ctx.textAlign = 'right';
      ctx.fillText(c.label + (c.footnote ? `^${c.footnote}` : ''), colXs[ci], thY);
    });
    ctx.textAlign = 'right';
    ctx.fillText('同期走势', bx + CARD_W - 18, thY);
    ctx.textAlign = 'left';

    ctx.strokeStyle = '#E6EAE5';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(bx + 18, thY + 8);
    ctx.lineTo(bx + CARD_W - 18, thY + 8);
    ctx.stroke();

    // Rows
    board.rows.slice(0, maxRowsPerBoard).forEach((row, rIdx) => {
      const ry = thY + 30 + rIdx * ROW_H;

      ctx.font = `500 12px ${MONO}`;
      ctx.fillStyle = '#8B968F';
      ctx.fillText(String(row.rank).padStart(2, '0'), bx + 18, ry);

      ctx.font = `700 13.5px ${SANS}`;
      ctx.fillStyle = '#111613';
      ctx.fillText(row.displayName, bx + 56, ry);

      board.columns.forEach((col, ci) => {
        const raw = row.values[col.key];
        ctx.font = ci === 0 ? `700 13.5px ${MONO}` : `500 13px ${MONO}`;
        ctx.fillStyle = colColor(col, raw);
        ctx.textAlign = 'right';
        ctx.fillText(fmtCol(col, raw), colXs[ci], ry);
      });
      ctx.textAlign = 'left';

      // Sparkline
      const spVals = row.spark;
      if (spVals && spVals.length >= 2) {
        const spW = 84;
        const spH = 18;
        const spX = bx + CARD_W - 18 - spW;
        const spY = ry - 13;
        let sMin = Infinity;
        let sMax = -Infinity;
        for (const v of spVals) {
          if (v < sMin) sMin = v;
          if (v > sMax) sMax = v;
        }
        const sSpan = Math.max(1e-9, sMax - sMin);
        ctx.beginPath();
        spVals.forEach((v, si) => {
          const sx = spX + (si / (spVals.length - 1)) * spW;
          const sy = spY + (1 - (v - sMin) / sSpan) * spH;
          if (si === 0) ctx.moveTo(sx, sy);
          else ctx.lineTo(sx, sy);
        });
        ctx.strokeStyle =
          row.sparkTone === 'negative'
            ? '#A83226'
            : row.sparkTone === 'neutral'
            ? '#4E5D54'
            : '#16794B';
        ctx.lineWidth = 1.4;
        ctx.stroke();
      }
    });
  });

  // --- FOOTER ---
  const footY = y + BOARD_PAIRS * (CARD_H + 18) + 8;
  ctx.strokeStyle = '#D8DFD8';
  ctx.beginPath();
  ctx.moveTo(PAD_X, footY);
  ctx.lineTo(W - PAD_X, footY);
  ctx.stroke();

  ctx.font = `500 11.5px ${SANS}`;
  ctx.fillStyle = '#6D7971';
  ctx.fillText(
    '口径  以 BTC 拐点收盘价切段；各行小图纵轴独立缩放。¹ 相对 BTC 涨跌幅差（百分点）；² 较起点开盘的最低成交价变动；³ 净对数变动占逐段绝对对数变动之和。',
    PAD_X,
    footY + 24
  );
  ctx.fillText(
    `数据来源：币安 USDT 永续公开行情 · 24h 成交额 ≥ $${minVolMillions}M · BTC 作基准，${coinCount} 个山寨币参与排名 · 同一币可跨榜。`,
    PAD_X,
    footY + 46
  );

  // Trigger download
  const link = document.createElement('a');
  const stamp = formatDateHeader(regime.startTime, regime.endTime).replace(/\./g, '-');
  link.download = `btc-regime-${stamp}.png`;
  link.href = canvas.toDataURL('image/png');
  link.click();
}
