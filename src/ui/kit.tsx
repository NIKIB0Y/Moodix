import { useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { MOOD_META, type MoodShare } from "../core/readiness";
import type { Mood } from "../core/types";
import { Icon, type IconName } from "./icons";
import { orbWeights, startOrb, type OrbRenderer } from "./orb";

/* ---- Orb: the hero; its colours are the mood, stirred in the mood's proportions ---- */
export function Orb({ mood, mix, size = 160, label }: { mood?: Mood; mix?: MoodShare[]; size?: number; label?: string }) {
  const m = mood ? MOOD_META[mood] : undefined;
  const canvas = useRef<HTMLCanvasElement>(null);
  const renderer = useRef<OrbRenderer | null>(null);
  const [gl, setGl] = useState(false);
  const key = mix?.map((x) => `${x.mood}:${x.w.toFixed(3)}`).join(",") ?? mood ?? "";
  const weights = useMemo(() => orbWeights(mix, mood), [key]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const c = canvas.current;
    if (!c) return;
    const reduced = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    const r = startOrb(c, weights, { reducedMotion: reduced });
    if (!r) return;
    renderer.current = r;
    setGl(true);
    const fallback = () => { setGl(false); r.destroy(); renderer.current = null; };
    c.addEventListener("orb-fallback", fallback);
    return () => { c.removeEventListener("orb-fallback", fallback); r.destroy(); renderer.current = null; };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { renderer.current?.setWeights(weights); }, [weights]);

  const described = mix && mix.length > 1
    ? `Mood: ${mix.map((x) => `${MOOD_META[x.mood].label} ${Math.round(x.w * 100)}%`).join(", ")}`
    : m ? `Mood: ${m.label}` : "Mood orb";
  return (
    <div
      className={`halo-orb${gl ? " is-gl" : ""}`}
      data-mood={m?.orb}
      style={{ "--size": `${size}px` } as CSSProperties}
      role="img"
      aria-label={label ?? described}
      title={mix && mix.length > 1 ? described.replace("Mood: ", "") : undefined}
    >
      <canvas ref={canvas} className="halo-orb__field" aria-hidden="true" />
    </div>
  );
}

/** A small static orb for rows and legends (no animation). */
export function MoodDot({ mood, size = 14 }: { mood: Mood; size?: number }) {
  return <span className="mx-mooddot" data-mood={MOOD_META[mood].orb} style={{ width: size, height: size }} aria-hidden="true" />;
}

/* ---- Widget: filled card, title + badge head ---- */
export function Widget(props: {
  title?: ReactNode;
  badge?: ReactNode;
  action?: ReactNode;
  children?: ReactNode;
  className?: string;
  white?: boolean;
  style?: CSSProperties;
  onClick?: () => void;
  label?: string;
}) {
  const { title, badge, action, children, className = "", white, style, onClick, label } = props;
  const interactive = !!onClick;
  return (
    <section
      className={`halo-widget mx-widget ${white ? "halo-widget--white" : ""} ${interactive ? "is-link" : ""} ${className}`}
      style={style}
      onClick={onClick}
      onKeyDown={interactive ? (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onClick!(); } } : undefined}
      tabIndex={interactive ? 0 : undefined}
      role={interactive ? "button" : undefined}
      aria-label={label}
    >
      {(title || badge || action) && (
        <header className="halo-widget__head">
          <span className="halo-widget__title">{title}</span>
          <span className="mx-head-right">{badge}{action}</span>
        </header>
      )}
      {children}
    </section>
  );
}

/* ---- Badge: tinted delta pill; always carries a sign, never color alone ---- */
export function Badge({ value, tone, children, title }: { value?: number; tone?: "pos" | "neg" | "neutral"; children: ReactNode; title?: string }) {
  const t = tone ?? (value === undefined ? "neutral" : value > 0 ? "pos" : value < 0 ? "neg" : "neutral");
  return <span className={`halo-badge ${t === "pos" ? "halo-badge--pos" : t === "neg" ? "halo-badge--neg" : "mx-badge--neutral"}`} title={title}>{children}</span>;
}

/* ---- Metric: big number, tiny unit ---- */
export function Metric({ value, unit, size, strong, title }: { value: ReactNode; unit?: string; size?: number; strong?: boolean; title?: string }) {
  return (
    <span className={`halo-metric ${strong ? "mx-metric--strong" : ""}`} style={size ? { fontSize: size, lineHeight: `${Math.round(size * 1.15)}px` } : undefined} title={title}>
      {value}
      {unit ? <small>{unit}</small> : null}
    </span>
  );
}

/* ---- Meter: thin track, fill carries the value ---- */
export function Meter({ value, label, detail }: { value: number; label: string; detail?: string }) {
  const v = Math.max(0, Math.min(100, value));
  return (
    <div className="mx-meter" role="meter" aria-valuenow={Math.round(v)} aria-valuemin={0} aria-valuemax={100} aria-label={label}>
      <div className="mx-meter__row">
        <span className="mx-meter__label">{label}</span>
        <span className="mx-meter__value">{Math.round(v)}</span>
      </div>
      <div className="mx-meter__track"><div className="mx-meter__fill" style={{ width: `${v}%` }} /></div>
      {detail && <div className="mx-meter__detail">{detail}</div>}
    </div>
  );
}

/* ---- Stat tile: label · value · delta ---- */
export function Stat({ label, value, unit, delta, hint }: { label: string; value: ReactNode; unit?: string; delta?: ReactNode; hint?: string }) {
  return (
    <div className="mx-stat" title={hint}>
      <span className="mx-stat__label">{label}</span>
      <span className="mx-stat__value">{value}{unit && <small>{unit}</small>}</span>
      {delta && <span className="mx-stat__delta">{delta}</span>}
    </div>
  );
}

export function StateIcon({ state }: { state: "ok" | "warn" | "stop" | "off" }) {
  const map: Record<string, [IconName, string]> = { ok: ["okcircle", "On track"], warn: ["warn", "Careful"], stop: ["stop", "Stop"], off: ["minus", "Off"] };
  const [icon, label] = map[state];
  return <span className={`mx-state mx-state--${state}`}><Icon name={icon} size={16} /><span className="sr-only">{label}</span></span>;
}

export function Empty({ icon = "sparkles", title, children, action }: { icon?: IconName; title: string; children?: ReactNode; action?: ReactNode }) {
  return (
    <div className="mx-empty">
      <Icon name={icon} size={22} />
      <div className="mx-empty__title">{title}</div>
      {children && <div className="mx-empty__body">{children}</div>}
      {action}
    </div>
  );
}

export function Section({ title, aside, children }: { title: string; aside?: ReactNode; children: ReactNode }) {
  return (
    <section className="mx-section">
      <header className="mx-section__head"><h2>{title}</h2>{aside}</header>
      {children}
    </section>
  );
}
