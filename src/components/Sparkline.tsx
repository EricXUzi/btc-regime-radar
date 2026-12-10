import React, { useId } from 'react';

interface SparklineProps {
  values: number[];
  pivotFrac?: number | null;
  tone?: 'positive' | 'negative' | 'neutral';
  width?: number;
  height?: number;
}

export const Sparkline: React.FC<SparklineProps> = React.memo(
  ({ values, pivotFrac = null, tone = 'positive', width = 82, height = 22 }) => {
    const uid = useId();
    if (!values || values.length < 2) {
      return <span className="spark-empty">—</span>;
    }

    let min = Infinity;
    let max = -Infinity;
    for (let i = 0; i < values.length; i++) {
      if (values[i] < min) min = values[i];
      if (values[i] > max) max = values[i];
    }

    const padX = 2;
    const padY = 2.5;
    const innerW = width - padX * 2;
    const innerH = height - padY * 2;
    const span = max - min;

    const coords = values.map((v, idx) => {
      const x = padX + (idx / (values.length - 1)) * innerW;
      const norm = span > 1e-12 ? (v - min) / span : 0.5;
      const y = padY + (1 - norm) * innerH;
      return [x, y] as const;
    });

    const linePath = coords
      .map(([x, y], i) => `${i === 0 ? 'M' : 'L'}${x.toFixed(1)},${y.toFixed(1)}`)
      .join(' ');

    const areaPath = `${linePath} L${coords[coords.length - 1][0].toFixed(1)},${(
      height - padY
    ).toFixed(1)} L${coords[0][0].toFixed(1)},${(height - padY).toFixed(1)} Z`;

    const stroke =
      tone === 'negative' ? '#C81E1E' : tone === 'neutral' ? '#000000' : '#007A3D';
    const fill =
      tone === 'negative'
        ? 'rgba(200, 30, 30, 0.11)'
        : tone === 'neutral'
        ? 'rgba(0, 0, 0, 0.08)'
        : 'rgba(0, 122, 61, 0.11)';

    const pivotX =
      pivotFrac !== null && pivotFrac > 0.03 && pivotFrac < 0.97
        ? padX + pivotFrac * innerW
        : null;

    const lastPt = coords[coords.length - 1];

    return (
      <svg
        width={width}
        height={height}
        viewBox={`0 0 ${width} ${height}`}
        className="sparkline-svg"
        aria-hidden="true"
        data-uid={uid}
      >
        <path d={areaPath} fill={fill} />
        {pivotX !== null && (
          <line
            x1={pivotX}
            y1={1.5}
            x2={pivotX}
            y2={height - 1.5}
            stroke="#D9480F"
            strokeWidth="1"
            strokeDasharray="2 1.8"
            opacity="0.85"
          />
        )}
        <path
          d={linePath}
          fill="none"
          stroke={stroke}
          strokeWidth="1.5"
          strokeLinejoin="miter"
          strokeLinecap="square"
        />
        <rect x={lastPt[0] - 1.75} y={lastPt[1] - 1.75} width="3.5" height="3.5" fill={stroke} />
      </svg>
    );
  }
);

Sparkline.displayName = 'Sparkline';
