interface SparklineProps {
  values: number[];
  width?: number;
  height?: number;
  positive?: boolean;
}

export function Sparkline({ values, width = 96, height = 28, positive }: SparklineProps) {
  const clean = values.filter((v) => Number.isFinite(v));
  if (clean.length < 2) return null;
  const min = Math.min(...clean);
  const max = Math.max(...clean);
  const range = max - min || 1;
  const stepX = width / (clean.length - 1);
  const points = clean
    .map((v, i) => (i * stepX).toFixed(1) + ',' + (height - 2 - ((v - min) / range) * (height - 4)).toFixed(1))
    .join(' ');
  const up = positive ?? clean[clean.length - 1] >= clean[0];
  return (
    <svg width={width} height={height} viewBox={'0 0 ' + width + ' ' + height} aria-hidden="true">
      <polyline
        points={points}
        fill="none"
        stroke={up ? '#16a34a' : '#dc2626'}
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

interface EquityChartProps {
  values: number[];
  width?: number;
  height?: number;
}

export function EquityChart({ values, width = 560, height = 120 }: EquityChartProps) {
  const clean = values.filter((v) => Number.isFinite(v));
  if (clean.length < 2) return null;
  const min = Math.min(...clean);
  const max = Math.max(...clean);
  const range = max - min || 1;
  const stepX = width / (clean.length - 1);
  const line = clean
    .map((v, i) => (i * stepX).toFixed(1) + ',' + (height - 6 - ((v - min) / range) * (height - 12)).toFixed(1))
    .join(' ');
  const up = clean[clean.length - 1] >= clean[0];
  const color = up ? '#2563eb' : '#dc2626';
  const area = '0,' + height + ' ' + line + ' ' + width + ',' + height;
  return (
    <svg
      width="100%"
      height={height}
      viewBox={'0 0 ' + width + ' ' + height}
      preserveAspectRatio="none"
      aria-label="Backtest equity curve"
      role="img"
    >
      <polygon points={area} fill={color} opacity="0.12" />
      <polyline points={line} fill="none" stroke={color} strokeWidth="2" strokeLinejoin="round" />
    </svg>
  );
}
