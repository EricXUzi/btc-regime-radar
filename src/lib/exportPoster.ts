import {
  formatBtcPrice,
  formatDateHeader,
  formatEff,
  formatPP,
  formatPct,
  formatShortDateTime,
} from './format';
import type { BoardColumn, BoardSpec, BtcRegimeSummary, Candle } from './types';

const INK_BLACK = '#000000';
const INK_MUTED = '#4A4A4A';
const INK_LIGHT = '#666666';
const GRID_COLOR = '#E2E2E2';
const POS_COLOR = '#007A3D';
const NEG_COLOR = '#C81E1E';
const PIVOT_COLOR = '#D9480F';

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
  if (col.format === 'time' || typeof raw !== 'number' || !Number.isFinite(raw)) return INK_MUTED;
  if (col.colorMode === 'neutral') return INK_BLACK;
  if (col.colorMode === 'positive') return raw >= 0 ? POS_COLOR : NEG_COLOR;
  if (col.colorMode === 'negative') return raw <= 0 ? NEG_COLOR : POS_COLOR;
  if (raw > 0.00001) return POS_COLOR;
  if (raw < -0.00001) return NEG_COLOR;
  return INK_MUTED;
}

function drawBrutalistBox(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  options: { fill?: string; shadow?: number; borderWidth?: number } = {}
) {
  const { fill = '#FFFFFF', shadow = 5, borderWidth = 2 } = options;
  if (shadow > 0) {
    ctx.fillStyle = INK_BLACK;
    ctx.fillRect(x + shadow, y + shadow, w, h);
  }
  ctx.fillStyle = fill;
  ctx.fillRect(x, y, w, h);
  ctx.strokeStyle = INK_BLACK;
  ctx.lineWidth = borderWidth;
  ctx.strokeRect(x, y, w, h);
}

export function exportRegimePosterPng(params: {
  btcCandles: Candle[];
  regime: BtcRegimeSummary;
  boards: BoardSpec[];
  coinCount: number;
  intervalLabel: string;
  minVolMillions: number;
  scopeLabel: string;
  highlightSummary: string;
}) {
  const {
    btcCandles,
    regime,
    boards,
    coinCount,
    intervalLabel,
    minVolMillions,
    scopeLabel,
    highlightSummary,
  } = params;

  const W = 1280;
  const PAD_X = 40;
  const INNER_W = W - PAD_X * 2;
  const COL_GAP = 26;
  const ROW_GAP = 26;
  const CARD_W = (INNER_W - COL_GAP) / 2;

  const maxRowsPerBoard = Math.min(10, Math.max(...boards.map((b) => b.rows.length), 1));
  const ROW_H = 32;
  const CARD_H = 110 + maxRowsPerBoard * ROW_H + 14;
  const BOARD_PAIRS = Math.ceil(boards.length / 2);

  const hasSecondary = Boolean(regime.secondaryRebound);
  const HEADER_H = 148;
  const CALLOUT1_H = 56;
  const CALLOUT2_H = hasSecondary ? 66 : 0;
  const FOOTER_H = 88;

  const H =
    36 +
    HEADER_H +
    20 +
    CALLOUT1_H +
    (hasSecondary ? 14 + CALLOUT2_H : 0) +
    28 +
    BOARD_PAIRS * (CARD_H + ROW_GAP) +
    FOOTER_H +
    24;

  const dpr = 2;
  const canvas = document.createElement('canvas');
  canvas.width = W * dpr;
  canvas.height = H * dpr;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  ctx.scale(dpr, dpr);

  const SANS = '"PingFang SC", "Hiragino Sans GB", "Noto Sans SC", "Microsoft YaHei", sans-serif';
  const MONO = '"JetBrains Mono", "SF Mono", Menlo, monospace';

  // 1. Pure white background + #E0E0E0 40px technical grid overlay
  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, W, H);

  ctx.strokeStyle = GRID_COLOR;
  ctx.lineWidth = 1;
  ctx.beginPath();
  for (let gx = 0; gx <= W; gx += 40) {
    ctx.moveTo(gx + 0.5, 0);
    ctx.lineTo(gx + 0.5, H);
  }
  for (let gy = 0; gy <= H; gy += 40) {
    ctx.moveTo(0, gy + 0.5);
    ctx.lineTo(W, gy + 0.5);
  }
  ctx.stroke();

  // Outer industrial scaffold frame
  ctx.strokeStyle = INK_BLACK;
  ctx.lineWidth = 3;
  ctx.strokeRect(12, 12, W - 24, H - 24);

  let y = 38;

  // --- HEADER LEFT ---
  ctx.font = `700 12px ${MONO}`;
  ctx.fillStyle = INK_BLACK;
  ctx.fillText(
    `// BTC_REGIME_RADAR  |  ${formatDateHeader(regime.startTime, regime.endTime)}  |  ${scopeLabel}`,
    PAD_X,
    y + 14
  );

  ctx.font = `800 40px ${SANS}`;
  ctx.fillStyle = INK_BLACK;
  ctx.fillText(regime.headline, PAD_X, y + 68);

  // Scope inverted pill + meta
  const badgeText = scopeLabel.toUpperCase();
  ctx.font = `800 12px ${MONO}`;
  const badgeW = ctx.measureText(badgeText).width + 18;
  ctx.fillStyle = INK_BLACK;
  ctx.fillRect(PAD_X, y + 86, badgeW, 24);
  ctx.fillStyle = '#FFFFFF';
  ctx.fillText(badgeText, PAD_X + 9, y + 102);

  ctx.font = `600 14px ${SANS}`;
  ctx.fillStyle = INK_MUTED;
  ctx.fillText(
    `${coinCount + 1} 个永续标的 · ${boards.length} 类各 ${maxRowsPerBoard} 币 · ${intervalLabel}`,
    PAD_X + badgeW + 12,
    y + 103
  );

  // --- HEADER RIGHT MINI BTC CHART ---
  const miniW = 530;
  const miniH = 122;
  const miniX = W - PAD_X - miniW;
  const miniY = y + 2;

  drawBrutalistBox(ctx, miniX, miniY, miniW, miniH, { fill: '#FFFFFF', shadow: 5, borderWidth: 2 });

  ctx.fillStyle = INK_BLACK;
  ctx.fillRect(miniX, miniY, 130, 22);
  ctx.font = `800 11px ${MONO}`;
  ctx.fillStyle = '#FFFFFF';
  ctx.fillText('BTCUSDT // PERP', miniX + 10, miniY + 15);

  ctx.font = `600 11px ${MONO}`;
  ctx.fillStyle = INK_MUTED;
  ctx.textAlign = 'right';
  ctx.fillText(intervalLabel, miniX + miniW - 12, miniY + 15);
  ctx.textAlign = 'left';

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

    // Horizontal mid-grid
    ctx.strokeStyle = '#E5E5E5';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(cPadL, cPadT + ch / 2);
    ctx.lineTo(cPadR, cPadT + ch / 2);
    ctx.stroke();

    // Flat translucent area fill
    ctx.beginPath();
    slice.forEach((c, i) => {
      if (i === 0) ctx.moveTo(sx(i), sy(c.close));
      else ctx.lineTo(sx(i), sy(c.close));
    });
    ctx.lineTo(cPadR, cPadB);
    ctx.lineTo(cPadL, cPadB);
    ctx.closePath();
    ctx.fillStyle = regime.fullReturn >= 0 ? 'rgba(0, 122, 61, 0.1)' : 'rgba(200, 30, 30, 0.09)';
    ctx.fill();

    // Stroke line
    ctx.beginPath();
    slice.forEach((c, i) => {
      if (i === 0) ctx.moveTo(sx(i), sy(c.close));
      else ctx.lineTo(sx(i), sy(c.close));
    });
    ctx.strokeStyle = INK_BLACK;
    ctx.lineWidth = 2;
    ctx.stroke();

    // Key points
    const pts: { i: number; price: number; time: number; align: CanvasTextAlign; color: string }[] = [
      { i: 0, price: slice[0].open, time: slice[0].time, align: 'left', color: INK_BLACK },
    ];
    if (regime.pivotIdx !== null) {
      const rel = Math.max(1, Math.min(slice.length - 2, regime.pivotIdx - regime.startIdx));
      pts.push({
        i: rel,
        price: slice[rel].close,
        time: slice[rel].closeTime,
        align: 'center',
        color: PIVOT_COLOR,
      });
    }
    pts.push({
      i: slice.length - 1,
      price: slice[slice.length - 1].close,
      time: slice[slice.length - 1].closeTime,
      align: 'right',
      color: regime.fullReturn >= 0 ? POS_COLOR : NEG_COLOR,
    });

    for (const pt of pts) {
      const px = sx(pt.i);
      const py = sy(pt.price);
      ctx.fillStyle = pt.color;
      ctx.fillRect(px - 3.5, py - 3.5, 7, 7);

      ctx.font = `700 11px ${MONO}`;
      ctx.fillStyle = pt.color;
      ctx.textAlign = pt.align;
      ctx.fillText(formatBtcPrice(pt.price), px, Math.max(miniY + 35, py - 7));

      ctx.font = `500 10px ${MONO}`;
      ctx.fillStyle = INK_LIGHT;
      ctx.fillText(formatShortDateTime(pt.time), px, miniY + miniH - 6);
    }
    ctx.textAlign = 'left';
  }

  // Thick structural divider below header
  ctx.fillStyle = INK_BLACK;
  ctx.fillRect(PAD_X, y + HEADER_H - 6, INNER_W, 6);

  y += HEADER_H + 14;

  // --- CALLOUT BAR 1 ---
  const isDownSingle = regime.fullReturn < 0 && !regime.pivotTime;
  drawBrutalistBox(ctx, PAD_X, y, INNER_W, CALLOUT1_H, {
    fill: isDownSingle ? '#FDECEC' : '#E8F7EF',
    shadow: 4,
    borderWidth: 2,
  });
  ctx.fillStyle = isDownSingle ? NEG_COLOR : POS_COLOR;
  ctx.fillRect(PAD_X, y, 8, CALLOUT1_H);

  ctx.font = `700 15.5px ${SANS}`;
  ctx.fillStyle = INK_BLACK;
  ctx.fillText(regime.subline, PAD_X + 20, y + 34);

  if (highlightSummary) {
    ctx.font = `700 13.5px ${MONO}`;
    ctx.fillStyle = POS_COLOR;
    ctx.textAlign = 'right';
    ctx.fillText(highlightSummary, W - PAD_X - 18, y + 34);
    ctx.textAlign = 'left';
  }

  y += CALLOUT1_H;

  // --- CALLOUT BAR 2 (Secondary rebound if present) ---
  if (regime.secondaryRebound) {
    y += 14;
    const sec = regime.secondaryRebound;
    drawBrutalistBox(ctx, PAD_X, y, INNER_W, CALLOUT2_H, {
      fill: '#FFFFFF',
      shadow: 4,
      borderWidth: 2,
    });
    ctx.fillStyle = INK_BLACK;
    ctx.fillRect(PAD_X, y, 8, CALLOUT2_H);

    ctx.font = `700 13.5px ${SANS}`;
    ctx.fillStyle = INK_BLACK;
    ctx.fillText(
      `二次回落后反弹  ${formatShortDateTime(sec.startTime)} ~ ${formatShortDateTime(sec.endTime)}  |  BTC ${formatPct(sec.btcReturn)}`,
      PAD_X + 20,
      y + 26
    );

    const top5Str =
      'TOP 5 // ' +
      sec.top5.map((x) => `${x.displayName} ${formatPct(x.ret)}`).join('  ·  ');
    ctx.font = `700 12.5px ${MONO}`;
    ctx.fillStyle = POS_COLOR;
    ctx.fillText(top5Str, PAD_X + 20, y + 50);

    y += CALLOUT2_H;
  }

  y += 28;

  // --- 2x4 BOARDS GRID ---
  boards.forEach((board, idx) => {
    const colIdx = idx % 2;
    const rowIdx = Math.floor(idx / 2);
    const bx = PAD_X + colIdx * (CARD_W + COL_GAP);
    const by = y + rowIdx * (CARD_H + ROW_GAP);

    drawBrutalistBox(ctx, bx, by, CARD_W, CARD_H, { fill: '#FFFFFF', shadow: 6, borderWidth: 2 });

    // Brutalist top-edge module tag BRD_01..08
    const tagTxt = `BRD_${String(idx + 1).padStart(2, '0')}`;
    ctx.fillStyle = INK_BLACK;
    ctx.fillRect(bx + 14, by - 11, 58, 19);
    ctx.font = `800 10.5px ${MONO}`;
    ctx.fillStyle = '#FFFFFF';
    ctx.fillText(tagTxt, bx + 20, by + 2);

    // Accent bar + Title
    const accentHex =
      board.accent === 'negative' ? NEG_COLOR : board.accent === 'neutral' ? INK_BLACK : POS_COLOR;
    ctx.fillStyle = accentHex;
    ctx.fillRect(bx + 18, by + 22, 5, 20);

    ctx.font = `800 19px ${SANS}`;
    ctx.fillStyle = INK_BLACK;
    ctx.fillText(board.title, bx + 32, by + 39);

    // Time range badge
    ctx.font = `700 11px ${MONO}`;
    const pillW = ctx.measureText(board.timeRangeLabel).width + 16;
    ctx.fillStyle = '#F2F2F2';
    ctx.fillRect(bx + CARD_W - 18 - pillW, by + 19, pillW, 23);
    ctx.strokeStyle = INK_BLACK;
    ctx.lineWidth = 1.5;
    ctx.strokeRect(bx + CARD_W - 18 - pillW, by + 19, pillW, 23);
    ctx.fillStyle = INK_BLACK;
    ctx.textAlign = 'center';
    ctx.fillText(board.timeRangeLabel, bx + CARD_W - 18 - pillW / 2, by + 34.5);
    ctx.textAlign = 'left';

    // Subtitle
    ctx.font = `500 12px ${SANS}`;
    ctx.fillStyle = INK_MUTED;
    ctx.fillText(board.subtitle, bx + 18, by + 64);

    // Table header
    const thY = by + 90;
    ctx.font = `700 11px ${MONO}`;
    ctx.fillStyle = INK_LIGHT;
    ctx.fillText('RK', bx + 18, thY);
    ctx.fillText('标的 / MCAP', bx + 52, thY);

    const colXs = [bx + 272, bx + 368, bx + 462];
    board.columns.forEach((c, ci) => {
      ctx.textAlign = 'right';
      ctx.fillText(c.label + (c.footnote ? `^${c.footnote}` : ''), colXs[ci], thY);
    });
    ctx.textAlign = 'right';
    ctx.fillText('同期走势', bx + CARD_W - 18, thY);
    ctx.textAlign = 'left';

    ctx.strokeStyle = INK_BLACK;
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(bx + 18, thY + 8);
    ctx.lineTo(bx + CARD_W - 18, thY + 8);
    ctx.stroke();

    // Rows
    board.rows.slice(0, maxRowsPerBoard).forEach((row, rIdx) => {
      const ry = thY + 30 + rIdx * ROW_H;

      if (rIdx > 0) {
        ctx.strokeStyle = '#EAEAEA';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(bx + 18, ry - 21);
        ctx.lineTo(bx + CARD_W - 18, ry - 21);
        ctx.stroke();
      }

      ctx.font = `700 11.5px ${MONO}`;
      ctx.fillStyle = INK_LIGHT;
      ctx.fillText(String(row.rank).padStart(2, '0'), bx + 18, ry);

      ctx.font = `800 13px ${MONO}`;
      ctx.fillStyle = INK_BLACK;
      ctx.fillText(row.displayName, bx + 52, ry);

      if (row.marketCapRank !== null) {
        const nameW = ctx.measureText(row.displayName).width;
        ctx.font = `600 10px ${MONO}`;
        ctx.fillStyle = INK_LIGHT;
        ctx.fillText(`#${row.marketCapRank}`, bx + 52 + nameW + 6, ry - 0.5);
      }

      board.columns.forEach((col, ci) => {
        const raw = row.values[col.key];
        ctx.font = ci === 0 ? `800 13px ${MONO}` : `600 12.5px ${MONO}`;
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
            ? NEG_COLOR
            : row.sparkTone === 'neutral'
            ? INK_BLACK
            : POS_COLOR;
        ctx.lineWidth = 1.6;
        ctx.stroke();
      }
    });
  });

  // --- FOOTER ---
  const footY = y + BOARD_PAIRS * (CARD_H + ROW_GAP) + 6;
  ctx.fillStyle = INK_BLACK;
  ctx.fillRect(PAD_X, footY, INNER_W, 3);

  ctx.font = `600 11.5px ${SANS}`;
  ctx.fillStyle = INK_MUTED;
  ctx.fillText(
    '口径  以 BTC 拐点收盘价切段；各行小图纵轴独立缩放。¹ 相对 BTC 涨跌幅差（百分点）；² 较起点开盘的最低成交价变动；³ 净对数变动占逐段绝对对数变动之和。',
    PAD_X,
    footY + 26
  );
  ctx.fillText(
    `数据来源：币安 USDT 永续公开行情 · 范围：${scopeLabel} · 24h 成交额 ≥ $${minVolMillions}M · BTC 作基准，${coinCount} 个山寨币参与排名 · 同一币可跨榜。`,
    PAD_X,
    footY + 48
  );

  const link = document.createElement('a');
  const stamp = formatDateHeader(regime.startTime, regime.endTime).replace(/\./g, '-');
  link.download = `btc-regime-${stamp}.png`;
  link.href = canvas.toDataURL('image/png');
  link.click();
}
