export function formatPct(val: number | null | undefined, signed = true, decimals = 2): string {
  if (val === null || val === undefined || !Number.isFinite(val)) return '—';
  const pct = val * 100;
  const sign = signed && pct > 0 ? '+' : '';
  return `${sign}${pct.toFixed(decimals)}%`;
}

export function formatPP(val: number | null | undefined, decimals = 2): string {
  if (val === null || val === undefined || !Number.isFinite(val)) return '—';
  const sign = val > 0 ? '+' : '';
  return `${sign}${val.toFixed(decimals)}`;
}

export function formatEff(val: number | null | undefined): string {
  if (val === null || val === undefined || !Number.isFinite(val)) return '—';
  return `${(val * 100).toFixed(2)}%`;
}

export function formatPrice(val: number | null | undefined): string {
  if (val === null || val === undefined || !Number.isFinite(val)) return '—';
  const abs = Math.abs(val);
  if (abs >= 1000) return val.toLocaleString('en-US', { maximumFractionDigits: 0 });
  if (abs >= 100) return val.toLocaleString('en-US', { minimumFractionDigits: 1, maximumFractionDigits: 2 });
  if (abs >= 1) return val.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 4 });
  if (abs >= 0.01) return val.toFixed(5);
  return val.toFixed(7);
}

export function formatBtcPrice(val: number | null | undefined): string {
  if (val === null || val === undefined || !Number.isFinite(val)) return '—';
  return Math.round(val).toLocaleString('en-US');
}

export function formatVolume(usd: number): string {
  if (!Number.isFinite(usd)) return '—';
  if (usd >= 1e9) return `$${(usd / 1e9).toFixed(2)}B`;
  if (usd >= 1e6) return `$${(usd / 1e6).toFixed(1)}M`;
  if (usd >= 1e3) return `$${(usd / 1e3).toFixed(0)}K`;
  return `$${usd.toFixed(0)}`;
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

export function formatShortDateTime(ms: number, includeMonth = false): string {
  const d = new Date(ms);
  const M = d.getMonth() + 1;
  const D = d.getDate();
  const h = pad2(d.getHours());
  const m = pad2(d.getMinutes());
  if (includeMonth) return `${M}/${D} ${h}:${m}`;
  return `${D}日 ${h}:${m}`;
}

export function formatCompactTime(ms: number): string {
  const d = new Date(ms);
  return `${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

export function formatClockOnly(ms: number): string {
  const d = new Date(ms);
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

export function formatDateHeader(startMs: number, endMs: number): string {
  const s = new Date(startMs);
  const e = new Date(endMs);
  const sy = s.getFullYear();
  const sm = pad2(s.getMonth() + 1);
  const sd = pad2(s.getDate());
  const ey = e.getFullYear();
  const em = pad2(e.getMonth() + 1);
  const ed = pad2(e.getDate());
  if (sy === ey && sm === em && sd === ed) {
    return `${sy}.${sm}.${sd}`;
  }
  if (sy === ey && sm === em) {
    return `${sy}.${sm}.${sd}–${ed}`;
  }
  if (sy === ey) {
    return `${sy}.${sm}.${sd}–${em}.${ed}`;
  }
  return `${sy}.${sm}.${sd}–${ey}.${em}.${ed}`;
}

export function formatRangeLabel(startMs: number, endMs: number): string {
  const s = new Date(startMs);
  const e = new Date(endMs);
  const spanDays = (endMs - startMs) / (24 * 3600 * 1000);
  const sameDay =
    s.getFullYear() === e.getFullYear() &&
    s.getMonth() === e.getMonth() &&
    s.getDate() === e.getDate();

  if (spanDays > 25) {
    return `${s.getMonth() + 1}/${s.getDate()}–${e.getMonth() + 1}/${e.getDate()}`;
  }
  if (sameDay) {
    return `${s.getDate()}日 ${pad2(s.getHours())}:${pad2(s.getMinutes())}–${pad2(e.getHours())}:${pad2(e.getMinutes())}`;
  }
  const sameMonth = s.getFullYear() === e.getFullYear() && s.getMonth() === e.getMonth();
  if (sameMonth) {
    return `${s.getDate()}日 ${pad2(s.getHours())}:${pad2(s.getMinutes())}–${e.getDate()}日 ${pad2(e.getHours())}:${pad2(e.getMinutes())}`;
  }
  return `${s.getMonth() + 1}/${s.getDate()} ${pad2(s.getHours())}:${pad2(s.getMinutes())}–${e.getMonth() + 1}/${e.getDate()} ${pad2(e.getHours())}:${pad2(e.getMinutes())}`;
}

export function formatDurationZh(ms: number): string {
  const mins = Math.max(1, Math.round(ms / 60000));
  if (mins < 60) return `${mins} 分钟`;
  const hours = mins / 60;
  if (hours < 48) {
    const h = Math.floor(hours);
    const m = mins % 60;
    return m === 0 ? `${h} 小时` : `${h} 小时 ${m} 分`;
  }
  const days = hours / 24;
  return `${days.toFixed(1)} 天`;
}

export function toDateTimeLocalValue(ms: number): string {
  const d = new Date(ms);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}T${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}
