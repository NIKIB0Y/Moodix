import { useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";

/** Tracks an element's content width so SVG text is drawn at real pixel size. */
export function useWidth<T extends HTMLElement>(fallback = 300) {
  const ref = useRef<T>(null);
  const [w, setW] = useState(fallback);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    setW(el.clientWidth || fallback);
    const ro = new ResizeObserver(([e]) => setW(Math.max(40, Math.round(e.contentRect.width))));
    ro.observe(el);
    return () => ro.disconnect();
  }, [fallback]);
  return [ref, w] as const;
}

export const scale = (d0: number, d1: number, r0: number, r1: number) => (v: number) => (d1 === d0 ? (r0 + r1) / 2 : r0 + ((v - d0) / (d1 - d0)) * (r1 - r0));

/** Clean tick values across [lo, hi]. */
export function niceTicks(lo: number, hi: number, count = 4): number[] {
  if (!Number.isFinite(lo) || !Number.isFinite(hi)) return [];
  if (lo === hi) { lo -= 1; hi += 1; }
  const span = hi - lo;
  const step0 = span / count;
  const mag = 10 ** Math.floor(Math.log10(step0));
  const err = step0 / mag;
  const step = (err >= 7.5 ? 10 : err >= 3.5 ? 5 : err >= 1.5 ? 2 : 1) * mag;
  const out: number[] = [];
  for (let v = Math.ceil(lo / step) * step; v <= hi + step * 1e-9; v += step) out.push(Math.abs(v) < step * 1e-9 ? 0 : v);
  return out;
}

export function niceDomain(values: number[], pad = 0.08, includeZero = false): [number, number] {
  const xs = values.filter(Number.isFinite);
  if (!xs.length) return [0, 1];
  let lo = Math.min(...xs), hi = Math.max(...xs);
  if (includeZero) { lo = Math.min(lo, 0); hi = Math.max(hi, 0); }
  const span = hi - lo || Math.abs(hi) || 1;
  const t = niceTicks(lo - span * pad, hi + span * pad, 4);
  return [Math.min(t[0] ?? lo, lo), Math.max(t[t.length - 1] ?? hi, hi)];
}

export const compact = (v: number) => {
  const a = Math.abs(v);
  const s = a >= 1e6 ? `${+(a / 1e6).toFixed(1)}M` : a >= 1e4 ? `${+(a / 1e3).toFixed(0)}K` : a >= 1000 ? `${+(a / 1e3).toFixed(1)}K` : `${+a.toFixed(a < 10 && a % 1 ? 1 : 0)}`;
  return (v < 0 ? "−" : "") + s;
};

/* ---- Tooltip: values lead, labels follow ---- */
export interface TipRow { key?: string; color?: string; label: string; value: string; line?: boolean }
export interface TipState { x: number; y: number; title: string; rows: TipRow[] }

export function Tooltip({ tip, width }: { tip: TipState | null; width: number }) {
  if (!tip) return null;
  const left = Math.min(Math.max(tip.x + 14, 4), width - 190);
  const flip = tip.x + 14 + 190 > width;
  return (
    <div className="mx-tip" style={{ left: flip ? Math.max(4, tip.x - 200) : left, top: Math.max(0, tip.y - 12) }} role="status" aria-live="polite">
      <div className="mx-tip__title">{tip.title}</div>
      {tip.rows.map((r, i) => (
        <div className="mx-tip__row" key={r.key ?? i}>
          {r.color && <i className={r.line === false ? "sq" : ""} style={{ background: r.color }} />}
          <b>{r.value}</b>
          <span>{r.label}</span>
        </div>
      ))}
    </div>
  );
}

/* ---- Legend: line keys for lines, rects for areas/bars ---- */
export function Legend({ items }: { items: { label: string; color: string; kind?: "line" | "rect" | "band" | "dot" }[] }) {
  return (
    <ul className="mx-legend">
      {items.map((it) => (
        <li key={it.label}><i className={`k-${it.kind ?? "line"}`} style={{ background: it.color }} />{it.label}</li>
      ))}
    </ul>
  );
}

/* ---- Every chart can show its data as a table ---- */
export function ChartFrame({ children, table, showTable, caption }: { children: ReactNode; table: { head: string[]; rows: (string | number)[][] }; showTable: boolean; caption: string }) {
  if (!showTable) return <>{children}</>;
  return (
    <div className="mx-table-wrap" tabIndex={0} aria-label={caption}>
      <table className="mx-table">
        <caption className="sr-only">{caption}</caption>
        <thead><tr>{table.head.map((h) => <th key={h} scope="col">{h}</th>)}</tr></thead>
        <tbody>
          {table.rows.map((r, i) => <tr key={i}>{r.map((c, j) => (j === 0 ? <th key={j} scope="row">{c}</th> : <td key={j}>{c}</td>))}</tr>)}
        </tbody>
      </table>
    </div>
  );
}

/** Keyboard navigation for crosshair charts: ←/→ move, Home/End jump. */
export function useCrosshairKeys(n: number, onIndex: (i: number | null) => void) {
  const idx = useRef<number | null>(null);
  return {
    tabIndex: 0,
    onKeyDown: (e: KeyboardEvent) => {
      if (!n) return;
      let i = idx.current ?? n - 1;
      if (e.key === "ArrowRight") i = Math.min(n - 1, i + 1);
      else if (e.key === "ArrowLeft") i = Math.max(0, i - 1);
      else if (e.key === "Home") i = 0;
      else if (e.key === "End") i = n - 1;
      else if (e.key === "Escape") { idx.current = null; onIndex(null); return; }
      else return;
      e.preventDefault();
      idx.current = i;
      onIndex(i);
    },
    onBlur: () => { idx.current = null; onIndex(null); },
  };
}
