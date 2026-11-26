import { useId, useMemo, useState, type ReactNode } from "react";
import { compact, niceDomain, niceTicks, scale, Tooltip, useCrosshairKeys, useWidth, type TipRow, type TipState } from "./base";
import type { SeriesPoint } from "../../core/metrics";
import { shortDate } from "../../core/format";
import { linreg } from "../../core/stats";

const AXIS_W = 44;
const X_BAND = 22;

/* =====================================================================
   PnlBars — thin diverging bars from a zero baseline (Trade widget)
   ===================================================================== */
export interface BarDatum { key: string; title: string; v: number; display: string; extra?: TipRow[] }

/** `color` draws every bar in one series color (for amounts that aren't gains or losses, like training load). */
export function PnlBars({ data, height = 64, axis = false, label, seriesLabel = "P&L", color }: { data: BarDatum[]; height?: number; axis?: boolean; label: string; seriesLabel?: string; color?: string }) {
  const [ref, w] = useWidth<HTMLDivElement>();
  const [tip, setTip] = useState<TipState | null>(null);
  const [hover, setHover] = useState<number | null>(null);
  const left = axis ? AXIS_W : 0;
  const plotW = Math.max(10, w - left);
  const plotH = height - (axis ? X_BAND : 0);
  const [lo, hi] = niceDomain(data.map((d) => d.v), 0.05, true);
  const y = scale(lo, hi, plotH - 2, 2);
  const slot = plotW / Math.max(1, data.length);
  const bw = Math.max(2, Math.min(axis ? 8 : 4, slot * 0.55));
  const zero = y(0);
  const show = (i: number) => {
    const d = data[i];
    setHover(i);
    setTip({ x: left + slot * i + slot / 2, y: Math.min(zero, y(d.v)), title: d.title, rows: [{ label: seriesLabel, value: d.display, color: color ?? (d.v >= 0 ? "var(--viz-pos)" : "var(--viz-neg)"), line: false }, ...(d.extra ?? [])] });
  };
  const keys = useCrosshairKeys(data.length, (i) => (i === null ? (setTip(null), setHover(null)) : show(i)));
  return (
    <div ref={ref} className="mx-chart" style={{ height }} aria-label={label} role="img" {...keys}>
      <svg width={w} height={height} aria-hidden="true">
        {axis && niceTicks(lo, hi, 3).map((t) => (
          <g key={t}>
            <line x1={left} x2={w} y1={y(t)} y2={y(t)} className="mx-gridline" />
            <text x={left - 8} y={y(t) + 4} className="mx-axis" textAnchor="end">{compact(t)}</text>
          </g>
        ))}
        <line x1={left} x2={w} y1={zero} y2={zero} className="mx-baseline" />
        {data.map((d, i) => {
          const x = left + slot * i + (slot - bw) / 2;
          const top = Math.min(zero, y(d.v)), h = Math.max(1.5, Math.abs(y(d.v) - zero));
          return <path key={d.key} d={roundedBar(x, top, bw, h, d.v >= 0)} className={`mx-bar ${d.v >= 0 ? "pos" : "neg"} ${hover === i ? "is-hover" : ""}`} style={color ? { fill: color } : undefined} />;
        })}
        {axis && data.length > 1 && [0, Math.floor(data.length / 2), data.length - 1].map((i) => (
          <text key={i} x={left + slot * i + slot / 2} y={height - 6} className="mx-axis" textAnchor={i === 0 ? "start" : i === data.length - 1 ? "end" : "middle"}>{data[i].title.replace(/^\w+, /, "")}</text>
        ))}
        {data.map((d, i) => (
          <rect key={`h${d.key}`} x={left + slot * i} y={0} width={slot} height={plotH} fill="transparent"
            onPointerEnter={() => show(i)} onPointerLeave={() => { setTip(null); setHover(null); }} />
        ))}
      </svg>
      <Tooltip tip={tip} width={w} />
    </div>
  );
}

/** Rounded at the data end, square at the baseline. */
function roundedBar(x: number, y: number, w: number, h: number, up: boolean) {
  const r = Math.min(w / 2, h, 4);
  if (up) return `M${x},${y + h} V${y + r} Q${x},${y} ${x + r},${y} H${x + w - r} Q${x + w},${y} ${x + w},${y + r} V${y + h} Z`;
  return `M${x},${y} V${y + h - r} Q${x},${y + h} ${x + r},${y + h} H${x + w - r} Q${x + w},${y + h} ${x + w},${y + h - r} V${y} Z`;
}

/* =====================================================================
   AreaLine — blue line with fading area (Predict widget, equity curve)
   ===================================================================== */
export interface LinePoint { key: string; title: string; v: number; display: string }
/** An event pinned to a point of the line (e.g. a deposit): a marker on the baseline and a tooltip row. */
export interface LineMark { i: number; label: string; value: string; tone: "pos" | "neg" }

export function AreaLine({ data, height = 60, axis = false, color = "var(--viz-line)", label, seriesLabel = "Value", zero = false, marks = [] }: {
  data: LinePoint[]; height?: number; axis?: boolean; color?: string; label: string; seriesLabel?: string; zero?: boolean; marks?: LineMark[];
}) {
  const [ref, w] = useWidth<HTMLDivElement>();
  const [hi, setHi] = useState<number | null>(null);
  const gid = useId().replace(/:/g, "");
  const left = axis ? AXIS_W : 0;
  const plotH = height - (axis ? X_BAND : 0);
  const [d0, d1] = niceDomain(data.map((d) => d.v), 0.1, zero);
  const x = scale(0, Math.max(1, data.length - 1), left + 2, w - 3);
  const y = scale(d0, d1, plotH - 3, 4);
  const path = data.map((d, i) => `${i ? "L" : "M"}${x(i).toFixed(1)},${y(d.v).toFixed(1)}`).join(" ");
  const keys = useCrosshairKeys(data.length, setHi);
  const tip: TipState | null = hi === null || !data[hi] ? null : { x: x(hi), y: y(data[hi].v), title: data[hi].title, rows: [
    { label: seriesLabel, value: data[hi].display, color },
    ...marks.filter((m) => m.i === hi).map((m) => ({ label: m.label, value: m.value, color: m.tone === "pos" ? "var(--viz-pos)" : "var(--viz-neg)", line: false })),
  ] };
  const pick = (cx: number) => setHi(Math.max(0, Math.min(data.length - 1, Math.round(((cx - left - 2) / (w - left - 5)) * (data.length - 1)))));
  if (data.length < 2) return <div className="mx-chart mx-chart--empty" style={{ height }}>Not enough data yet</div>;
  return (
    <div ref={ref} className="mx-chart" style={{ height }} role="img" aria-label={label} {...keys}
      onPointerMove={(e) => pick(e.clientX - e.currentTarget.getBoundingClientRect().left)} onPointerLeave={() => setHi(null)}>
      <svg width={w} height={height} aria-hidden="true">
        <defs>
          <linearGradient id={gid} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0" style={{ stopColor: color, stopOpacity: 0.3 }} />
            <stop offset="1" style={{ stopColor: color, stopOpacity: 0 }} />
          </linearGradient>
        </defs>
        {axis && niceTicks(d0, d1, 3).map((t) => (
          <g key={t}>
            <line x1={left} x2={w} y1={y(t)} y2={y(t)} className="mx-gridline" />
            <text x={left - 8} y={y(t) + 4} className="mx-axis" textAnchor="end">{compact(t)}</text>
          </g>
        ))}
        {zero && d0 < 0 && <line x1={left} x2={w} y1={y(0)} y2={y(0)} className="mx-baseline" />}
        <path d={`${path} L${x(data.length - 1)},${plotH} L${x(0)},${plotH} Z`} fill={`url(#${gid})`} />
        <path d={path} fill="none" style={{ stroke: color }} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />
        {marks.map((m, k) => (
          <path key={k} d={`M${x(m.i) - 4},${plotH - 1} L${x(m.i)},${plotH - 8} L${x(m.i) + 4},${plotH - 1} Z`} className={`mx-linemark mx-linemark--${m.tone}`} />
        ))}
        {axis && [0, data.length - 1].map((i) => (
          <text key={i} x={x(i)} y={height - 6} className="mx-axis" textAnchor={i === 0 ? "start" : "end"}>{data[i].title.replace(/^\w+, /, "")}</text>
        ))}
        {hi !== null && data[hi] && (
          <g>
            <line x1={x(hi)} x2={x(hi)} y1={0} y2={plotH} className="mx-crosshair" />
            <circle cx={x(hi)} cy={y(data[hi].v)} r={4.5} style={{ fill: color }} className="mx-ring" />
          </g>
        )}
      </svg>
      <Tooltip tip={tip} width={w} />
    </div>
  );
}

/* =====================================================================
   TrendChart — daily values, 7-day average, your usual range
   ===================================================================== */
export function TrendChart({ points, color, height = 260, label, fmt, unit }: { points: SeriesPoint[]; color: string; height?: number; label: string; fmt: (v?: number) => string; unit: string }) {
  const [ref, w] = useWidth<HTMLDivElement>(600);
  const [hi, setHi] = useState<number | null>(null);
  const gid = useId().replace(/:/g, "");
  const plotH = height - X_BAND;
  const vals = points.flatMap((p) => [p.v, p.avg7, p.lo, p.hi]).filter((v): v is number => v !== undefined);
  const [d0, d1] = niceDomain(vals, 0.06);
  const x = scale(0, Math.max(1, points.length - 1), AXIS_W + 4, w - 6);
  const y = scale(d0, d1, plotH - 4, 8);
  const keys = useCrosshairKeys(points.length, setHi);

  const line = (get: (p: SeriesPoint) => number | undefined) => {
    let d = "", pen = false;
    points.forEach((p, i) => {
      const v = get(p);
      if (v === undefined) { pen = false; return; }
      d += `${pen ? "L" : "M"}${x(i).toFixed(1)},${y(v).toFixed(1)}`;
      pen = true;
    });
    return d;
  };
  const band = useMemo(() => {
    const segs: string[] = [];
    let top: string[] = [], bot: string[] = [];
    const flush = () => { if (top.length > 1) segs.push(`M${top.join(" L")} L${bot.reverse().join(" L")} Z`); top = []; bot = []; };
    points.forEach((p, i) => {
      if (p.lo === undefined || p.hi === undefined) return flush();
      top.push(`${x(i).toFixed(1)},${y(p.hi).toFixed(1)}`);
      bot.push(`${x(i).toFixed(1)},${y(p.lo).toFixed(1)}`);
    });
    flush();
    return segs.join(" ");
  }, [points, x, y]);

  const ticks = niceTicks(d0, d1, 4);
  const xLabels = useMemo(() => {
    const n = points.length, k = Math.max(2, Math.min(6, Math.floor(w / 110)));
    return Array.from({ length: k }, (_, j) => Math.round((j / (k - 1)) * (n - 1)));
  }, [points.length, w]);
  const p = hi !== null ? points[hi] : null;
  const tip: TipState | null = p ? {
    x: x(hi!), y: y(p.v ?? p.avg7 ?? d1), title: shortDate(p.date),
    rows: [
      { label: "This day", value: p.v !== undefined ? `${fmt(p.v)}${unit ? " " + unit : ""}` : "No data", color, line: false },
      { label: "7-day average", value: fmt(p.avg7), color },
      { label: "Usual range", value: p.lo !== undefined ? `${fmt(p.lo)}–${fmt(p.hi)}` : "Building", color: "var(--viz-band)", line: false },
    ],
  } : null;

  return (
    <div ref={ref} className="mx-chart" style={{ height }} role="img" aria-label={label} {...keys}
      onPointerMove={(e) => {
        const cx = e.clientX - e.currentTarget.getBoundingClientRect().left;
        setHi(Math.max(0, Math.min(points.length - 1, Math.round(((cx - AXIS_W - 4) / (w - AXIS_W - 10)) * (points.length - 1)))));
      }}
      onPointerLeave={() => setHi(null)}>
      <svg width={w} height={height} aria-hidden="true">
        <defs>
          <linearGradient id={gid} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0" style={{ stopColor: color, stopOpacity: 0.14 }} />
            <stop offset="1" style={{ stopColor: color, stopOpacity: 0 }} />
          </linearGradient>
        </defs>
        {ticks.map((t) => (
          <g key={t}>
            <line x1={AXIS_W} x2={w} y1={y(t)} y2={y(t)} className="mx-gridline" />
            <text x={AXIS_W - 8} y={y(t) + 4} className="mx-axis" textAnchor="end">{compact(t)}</text>
          </g>
        ))}
        <path d={band} className="mx-band" />
        <path d={line((p) => p.v)} fill="none" style={{ stroke: color }} strokeOpacity={0.42} strokeWidth={1.5} strokeLinejoin="round" />
        {points.length <= 45 && points.map((p, i) => p.v !== undefined && <circle key={p.date} cx={x(i)} cy={y(p.v)} r={2.6} style={{ fill: color }} opacity={0.55} />)}
        <path d={line((p) => p.avg7)} fill="none" style={{ stroke: color }} strokeWidth={2.25} strokeLinejoin="round" strokeLinecap="round" />
        {xLabels.map((i) => points[i] && (
          <text key={i} x={x(i)} y={height - 6} className="mx-axis" textAnchor={i === 0 ? "start" : i === points.length - 1 ? "end" : "middle"}>{shortDate(points[i].date)}</text>
        ))}
        {p && (
          <g>
            <line x1={x(hi!)} x2={x(hi!)} y1={0} y2={plotH} className="mx-crosshair" />
            {p.avg7 !== undefined && <circle cx={x(hi!)} cy={y(p.avg7)} r={4.5} style={{ fill: color }} className="mx-ring" />}
            {p.v !== undefined && <circle cx={x(hi!)} cy={y(p.v)} r={4} style={{ fill: color }} opacity={0.6} className="mx-ring" />}
          </g>
        )}
      </svg>
      <Tooltip tip={tip} width={w} />
    </div>
  );
}

/* =====================================================================
   Scatter — morning readiness vs that day's P&L, with a fitted line
   ===================================================================== */
export interface ScatterPoint { key: string; x: number; y: number; title: string; rows: TipRow[]; color?: string }

export function Scatter({ data, height = 280, xLabel, yLabel, label, yFmt = compact }: { data: ScatterPoint[]; height?: number; xLabel: string; yLabel: string; label: string; yFmt?: (v: number) => string }) {
  const [ref, w] = useWidth<HTMLDivElement>(600);
  const [hi, setHi] = useState<number | null>(null);
  const plotH = height - X_BAND - 6;
  const [x0, x1] = niceDomain(data.map((d) => d.x), 0.04);
  const [y0, y1] = niceDomain(data.map((d) => d.y), 0.08, true);
  const x = scale(x0, x1, AXIS_W + 8, w - 10);
  const y = scale(y0, y1, plotH - 4, 8);
  const fit = linreg(data.map((d) => d.x), data.map((d) => d.y));
  const clip = useId().replace(/:/g, "");
  const keys = useCrosshairKeys(data.length, setHi);
  const order = useMemo(() => data.map((d, i) => [d.x, i] as const).sort((a, b) => a[0] - b[0]).map((a) => a[1]), [data]);
  const cur = hi !== null ? data[order[hi]] : null;
  const nearest = (cx: number, cy: number) => {
    let best = -1, bd = Infinity;
    data.forEach((d, i) => { const dd = (x(d.x) - cx) ** 2 + (y(d.y) - cy) ** 2; if (dd < bd) { bd = dd; best = i; } });
    return bd < 40 * 40 ? order.indexOf(best) : null;
  };
  return (
    <div ref={ref} className="mx-chart" style={{ height }} role="img" aria-label={label} {...keys}
      onPointerMove={(e) => { const b = e.currentTarget.getBoundingClientRect(); setHi(nearest(e.clientX - b.left, e.clientY - b.top)); }}
      onPointerLeave={() => setHi(null)}>
      <svg width={w} height={height} aria-hidden="true">
        {niceTicks(y0, y1, 4).map((t) => (
          <g key={t}>
            <line x1={AXIS_W} x2={w} y1={y(t)} y2={y(t)} className={t === 0 ? "mx-baseline" : "mx-gridline"} />
            <text x={AXIS_W - 8} y={y(t) + 4} className="mx-axis" textAnchor="end">{yFmt(t)}</text>
          </g>
        ))}
        {niceTicks(x0, x1, 5).map((t) => <text key={t} x={x(t)} y={plotH + 16} className="mx-axis" textAnchor="middle">{t}</text>)}
        <text x={w - 6} y={height - 2} className="mx-axis mx-axis--title" textAnchor="end">{xLabel} →</text>
        <text x={AXIS_W + 4} y={12} className="mx-axis mx-axis--title">{yLabel}</text>
        <clipPath id={clip}><rect x={AXIS_W} y={0} width={Math.max(0, w - AXIS_W)} height={plotH} /></clipPath>
        {Number.isFinite(fit.slope) && <line x1={x(x0)} x2={x(x1)} y1={y(fit.intercept + fit.slope * x0)} y2={y(fit.intercept + fit.slope * x1)} className="mx-fit" clipPath={`url(#${clip})`} />}
        {data.map((d) => <circle key={d.key} cx={x(d.x)} cy={y(d.y)} r={4} className="mx-dot mx-ring" style={{ fill: d.color ?? "var(--viz-line)" }} />)}
        {cur && <circle cx={x(cur.x)} cy={y(cur.y)} r={7} className="mx-dot-hover" />}
      </svg>
      <Tooltip tip={cur ? { x: x(cur.x), y: y(cur.y), title: cur.title, rows: cur.rows } : null} width={w} />
    </div>
  );
}

/* =====================================================================
   DotMatrix — readiness calendar (Halo "work" dot matrix)
   ===================================================================== */
export interface Cell { date: string; v?: number; title: string; sub?: string }

export function DotMatrix({ cells, label }: { cells: Cell[]; label: string }) {
  const [ref, w] = useWidth<HTMLDivElement>();
  const [tip, setTip] = useState<TipState | null>(null);
  const weeks = Math.ceil(cells.length / 7);
  const gap = 4;
  const size = Math.max(6, Math.min(22, (w - gap * (weeks - 1)) / weeks));
  const height = size * 7 + gap * 6;
  return (
    <div ref={ref} className="mx-chart" style={{ height }} role="img" aria-label={label}>
      <svg width={w} height={height} aria-hidden="true">
        {cells.map((c, i) => {
          const col = Math.floor(i / 7), row = i % 7;
          const op = c.v === undefined ? 1 : 0.15 + 0.85 * Math.pow(Math.max(0, Math.min(1, (c.v - 25) / 65)), 1.2);
          return (
            <rect key={c.date} x={col * (size + gap)} y={row * (size + gap)} width={size} height={size} rx={2}
              className={c.v === undefined ? "mx-cell-empty" : "mx-cell"} style={{ opacity: op }}
              onPointerEnter={() => setTip({ x: col * (size + gap), y: row * (size + gap), title: c.title, rows: c.v !== undefined ? [{ label: c.sub ?? "", value: String(Math.round(c.v)), color: "var(--viz-work)", line: false }] : [{ label: "", value: "No data" }] })}
              onPointerLeave={() => setTip(null)} />
          );
        })}
      </svg>
      <Tooltip tip={tip} width={w} />
    </div>
  );
}

/* =====================================================================
   SleepStages — stacked nightly columns with 2px surface gaps
   ===================================================================== */
export interface Night { date: string; deep?: number; rem?: number; light?: number; awake?: number }
export const STAGES = [
  { key: "deep", label: "Deep", color: "var(--viz-sleep-deep)" },
  { key: "rem", label: "REM", color: "var(--viz-sleep-rem)" },
  { key: "light", label: "Light", color: "var(--viz-sleep-light)" },
  { key: "awake", label: "Awake", color: "var(--viz-sleep-awake)" },
] as const;

export function SleepStages({ nights, height = 170, label }: { nights: Night[]; height?: number; label: string }) {
  const [ref, w] = useWidth<HTMLDivElement>();
  const [tip, setTip] = useState<TipState | null>(null);
  const plotH = height - X_BAND;
  const max = Math.max(9, ...nights.map((n) => (n.deep ?? 0) + (n.rem ?? 0) + (n.light ?? 0) + (n.awake ?? 0)));
  const y = scale(0, max, plotH, 4);
  const slot = (w - AXIS_W) / Math.max(1, nights.length);
  const bw = Math.min(16, slot * 0.62);
  const hm = (h: number) => `${Math.floor(h)}h ${Math.round((h % 1) * 60)}m`;
  return (
    <div ref={ref} className="mx-chart" style={{ height }} role="img" aria-label={label}>
      <svg width={w} height={height} aria-hidden="true">
        {[0, 3, 6, 9].filter((t) => t <= max).map((t) => (
          <g key={t}><line x1={AXIS_W} x2={w} y1={y(t)} y2={y(t)} className={t === 0 ? "mx-baseline" : "mx-gridline"} /><text x={AXIS_W - 8} y={y(t) + 4} className="mx-axis" textAnchor="end">{t}h</text></g>
        ))}
        {nights.map((n, i) => {
          let acc = 0;
          const x = AXIS_W + slot * i + (slot - bw) / 2;
          const segs = STAGES.map((s) => ({ ...s, v: (n as unknown as Record<string, number | undefined>)[s.key] ?? 0 })).filter((s) => s.v > 0);
          return (
            <g key={n.date} onPointerEnter={() => setTip({ x: x + bw / 2, y: y(segs.reduce((a, s) => a + s.v, 0)), title: shortDate(n.date), rows: segs.map((s) => ({ key: s.key, label: s.label, value: hm(s.v), color: s.color, line: false })) })} onPointerLeave={() => setTip(null)}>
              <rect x={AXIS_W + slot * i} y={0} width={slot} height={plotH} fill="transparent" />
              {segs.map((s, k) => {
                const y1 = y(acc), y2 = y(acc + s.v);
                acc += s.v;
                const top = k === segs.length - 1;
                const h = Math.max(0, y1 - y2 - (top ? 0 : 2));
                return top
                  ? <path key={s.key} d={roundedBar(x, y2, bw, h, true)} style={{ fill: s.color }} />
                  : <rect key={s.key} x={x} y={y2 + 2} width={bw} height={h} style={{ fill: s.color }} />;
              })}
            </g>
          );
        })}
        {nights.length > 1 && [0, nights.length - 1].map((i) => (
          <text key={i} x={AXIS_W + slot * i + slot / 2} y={height - 6} className="mx-axis" textAnchor={i === 0 ? "start" : "end"}>{shortDate(nights[i].date)}</text>
        ))}
      </svg>
      <Tooltip tip={tip} width={w} />
    </div>
  );
}

/* =====================================================================
   SleepWave — the blurred layered wave from the reference (decorative)
   ===================================================================== */
export function SleepWave({ values, height = 46 }: { values: number[]; height?: number }) {
  if (values.length < 2) return <div className="mx-sleepwave mx-sleepwave--empty" style={{ height }} aria-hidden="true" />;
  const vs = values;
  const mx = Math.max(...vs), mn = Math.min(...vs);
  const pts = vs.map((v, i) => [(i / (vs.length - 1)) * 300, 25 - ((v - (mn + mx) / 2) / Math.max(0.5, mx - mn)) * 16] as const);
  const smooth = (p: readonly (readonly [number, number])[], dy: number) => p.reduce((d, [x, yy], i) => {
    if (!i) return `M${x},${yy + dy}`;
    const [px, py] = p[i - 1];
    const cx = (px + x) / 2;
    return `${d} C${cx},${py + dy} ${cx},${yy + dy} ${x},${yy + dy}`;
  }, "");
  const top = smooth(pts, -6), bottom = smooth([...pts].reverse(), 8);
  return (
    <svg className="mx-sleepwave" viewBox="0 0 300 50" preserveAspectRatio="none" style={{ height }} aria-hidden="true">
      <path d={`${top} L300,${pts[pts.length - 1][1] + 8} ${bottom.replace(/^M/, "L")} Z`} style={{ fill: "var(--viz-sleep)" }} opacity={0.8} />
      <path d={`${smooth(pts, -1)} L300,30 L0,30 Z`} style={{ fill: "var(--viz-sleep-rem)" }} opacity={0.55} />
    </svg>
  );
}

/* =====================================================================
   Sparkline
   ===================================================================== */
export function Sparkline({ values, color, height = 34 }: { values: (number | undefined)[]; color: string; height?: number }) {
  const [ref, w] = useWidth<HTMLDivElement>(120);
  const xs = values.filter((v): v is number => v !== undefined);
  if (xs.length < 2) return <div ref={ref} className="mx-spark" style={{ height }} />;
  const lo = Math.min(...xs), hi = Math.max(...xs);
  const x = scale(0, values.length - 1, 2, w - 4);
  const y = scale(lo, hi, height - 3, 3);
  let d = "", pen = false, last = -1;
  values.forEach((v, i) => { if (v === undefined) { pen = false; return; } d += `${pen ? "L" : "M"}${x(i).toFixed(1)},${y(v).toFixed(1)}`; pen = true; last = i; });
  return (
    <div ref={ref} className="mx-spark" style={{ height }} aria-hidden="true">
      <svg width={w} height={height}>
        <path d={d} fill="none" style={{ stroke: color }} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />
        {last >= 0 && <circle cx={x(last)} cy={y(values[last]!)} r={4} style={{ fill: color }} className="mx-ring" />}
      </svg>
    </div>
  );
}

/* =====================================================================
   DivergingRows — horizontal bars around zero, in HTML (accessible)
   ===================================================================== */
export interface DivRow { key: string; label: ReactNode; v: number; display: string; sub?: string; muted?: boolean; title?: string }

export function DivergingRows({ rows, max, label }: { rows: DivRow[]; max?: number; label: string }) {
  const m = max ?? Math.max(1e-9, ...rows.map((r) => Math.abs(r.v)));
  return (
    <ul className="mx-divrows" aria-label={label}>
      {rows.map((r) => {
        const share = Math.min(1, Math.abs(r.v) / m) * 50;
        return (
          <li key={r.key} className={r.muted ? "is-muted" : ""} tabIndex={0} title={r.title} aria-label={r.title ?? `${typeof r.label === "string" ? r.label : r.key}: ${r.display}${r.sub ? ", " + r.sub : ""}`}>
            <span className="mx-divrows__label">{r.label}</span>
            <span className="mx-divrows__track">
              <i className="mx-divrows__zero" />
              <i className={`mx-divrows__bar ${r.v >= 0 ? "pos" : "neg"}`} style={r.v >= 0 ? { left: "50%", width: `${share}%` } : { right: "50%", width: `${share}%` }} />
            </span>
            <span className="mx-divrows__value"><b>{r.display}</b>{r.sub && <small>{r.sub}</small>}</span>
          </li>
        );
      })}
    </ul>
  );
}

/* =====================================================================
   ActivityBars — the three Halo activity bars, labelled
   ===================================================================== */
export function ActivityBars({ items }: { items: { label: string; share: number; display: string }[] }) {
  return (
    <div className="mx-activity">
      {items.map((it, i) => (
        <div className="mx-activity__row" key={it.label} title={`${it.label}: ${it.display}`}>
          <span className="mx-activity__track">{it.share > 0 && <i className={`a${i + 1}`} style={{ width: `${Math.max(4, Math.min(100, it.share * 100))}%` }} />}</span>
        </div>
      ))}
    </div>
  );
}
