import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useGlass } from "../design/glass";
import { Icon, type IconName } from "./icons";

/* ---- Glass button ---- */
export function GlassButton(props: {
  children?: ReactNode;
  icon?: IconName;
  label?: string;
  onClick?: () => void;
  prominent?: boolean;
  small?: boolean;
  disabled?: boolean;
  className?: string;
  type?: "button" | "submit";
  title?: string;
}) {
  const { children, icon, label, onClick, prominent, small, disabled, className = "", type = "button", title } = props;
  const ref = useGlass<HTMLButtonElement>({ press: true });
  const iconOnly = icon && !children;
  return (
    <button
      ref={ref}
      type={type}
      className={`lg lg-btn ${iconOnly ? "lg-btn--icon" : ""} ${small ? "lg-btn--sm" : ""} ${prominent ? "lg-btn--prominent" : ""} ${className}`}
      onClick={onClick}
      disabled={disabled}
      aria-label={iconOnly ? label : undefined}
      title={title ?? (iconOnly ? label : undefined)}
    >
      {icon && <Icon name={icon} />}
      {children}
    </button>
  );
}

/** Several related actions in one glass capsule (toolbar rule). */
export function GlassGroup({ items }: { items: { icon: IconName; label: string; onClick: () => void; active?: boolean }[] }) {
  const ref = useGlass<HTMLDivElement>();
  return (
    <div ref={ref} className="lg lg-group mx-group">
      {items.map((it) => (
        <button key={it.label} onClick={it.onClick} aria-label={it.label} title={it.label} aria-pressed={it.active}>
          <Icon name={it.icon} />
        </button>
      ))}
    </div>
  );
}

/* ---- Segmented capsule ---- */
export function Segmented<T extends string>({ options, value, onChange, label, className = "" }: {
  options: { value: T; label: string }[];
  value: T;
  onChange: (v: T) => void;
  label: string;
  className?: string;
}) {
  const i = Math.max(0, options.findIndex((o) => o.value === value));
  return (
    <div className={`lg-seg mx-seg ${className}`} role="radiogroup" aria-label={label} style={{ "--n": options.length, "--i": i } as CSSProperties}>
      <div className="lg-seg__thumb" />
      {options.map((o, k) => (
        <button
          key={o.value}
          role="radio"
          aria-checked={k === i}
          tabIndex={k === i ? 0 : -1}
          onClick={() => onChange(o.value)}
          onKeyDown={(e) => {
            if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
              e.preventDefault();
              const n = (i + (e.key === "ArrowRight" ? 1 : -1) + options.length) % options.length;
              onChange(options[n].value);
              (e.currentTarget.parentElement?.children[n + 1] as HTMLElement | undefined)?.focus();
            }
          }}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

/* ---- Switch: knob turns to glass while pressed ---- */
export function Switch({ checked, onChange, label }: { checked: boolean; onChange: (v: boolean) => void; label: string }) {
  const [active, setActive] = useState(false);
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      className={`lg-switch mx-switch ${active ? "is-active" : ""}`}
      onPointerDown={() => setActive(true)}
      onPointerUp={() => setTimeout(() => setActive(false), 160)}
      onPointerLeave={() => setActive(false)}
      onClick={() => onChange(!checked)}
    >
      <span className="lg-switch__knob" />
    </button>
  );
}

/* ---- Slider: thin track, glass knob while dragging ---- */
export function Slider({ value, onChange, min = 0, max = 100, step = 1, label }: { value: number; onChange: (v: number) => void; min?: number; max?: number; step?: number; label: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const [active, setActive] = useState(false);
  const v = (value - min) / (max - min);
  const set = (x: number) => {
    const b = ref.current!.getBoundingClientRect();
    const t = Math.max(0, Math.min(1, (x - b.left - 19) / (b.width - 38)));
    onChange(Math.round((min + t * (max - min)) / step) * step);
  };
  return (
    <div
      ref={ref}
      className={`lg-slider mx-slider ${active ? "is-active" : ""}`}
      style={{ "--v": v } as CSSProperties}
      role="slider"
      tabIndex={0}
      aria-label={label}
      aria-valuemin={min}
      aria-valuemax={max}
      aria-valuenow={value}
      onPointerDown={(e) => {
        setActive(true);
        e.currentTarget.setPointerCapture(e.pointerId);
        set(e.clientX);
      }}
      onPointerMove={(e) => { if (active) set(e.clientX); }}
      onPointerUp={() => setActive(false)}
      onPointerCancel={() => setActive(false)}
      onKeyDown={(e) => {
        const d = e.key === "ArrowRight" || e.key === "ArrowUp" ? step : e.key === "ArrowLeft" || e.key === "ArrowDown" ? -step : 0;
        if (d) { e.preventDefault(); onChange(Math.max(min, Math.min(max, value + d * (e.shiftKey ? 10 : 1)))); }
      }}
    >
      <div className="lg-slider__track"><div className="lg-slider__fill" /></div>
      <div className="lg-slider__knob" />
    </div>
  );
}

/* ---- Stepper for small integers ---- */
export function Stepper({ value, onChange, min = 0, max = 99, step = 1, label, format = String }: { value: number; onChange: (v: number) => void; min?: number; max?: number; step?: number; label: string; format?: (v: number) => string }) {
  return (
    <div className="mx-stepper" role="group" aria-label={label}>
      <button onClick={() => onChange(Math.max(min, +(value - step).toFixed(2)))} aria-label={`Decrease ${label}`} disabled={value <= min}><Icon name="minus" size={16} /></button>
      <span className="mx-stepper__value" aria-live="polite">{format(value)}</span>
      <button onClick={() => onChange(Math.min(max, +(value + step).toFixed(2)))} aria-label={`Increase ${label}`} disabled={value >= max}><Icon name="plus" size={16} /></button>
    </div>
  );
}

/* ---- Sheet: floating glass panel, centered on desktop, blur in/out ---- */
export function Sheet({ open, onClose, title, children, actions, width = 520, onDone, doneLabel = "Done", doneDisabled }: {
  open: boolean;
  onClose: () => void;
  title: string;
  children: ReactNode;
  actions?: ReactNode;
  width?: number;
  onDone?: () => void;
  doneLabel?: string;
  doneDisabled?: boolean;
}) {
  const [mounted, setMounted] = useState(open);
  const [visible, setVisible] = useState(false);
  const ref = useGlass<HTMLDivElement>();
  useEffect(() => {
    if (open) {
      setMounted(true);
      const id = requestAnimationFrame(() => requestAnimationFrame(() => setVisible(true)));
      return () => cancelAnimationFrame(id);
    }
    setVisible(false);
    const t = setTimeout(() => setMounted(false), 420);
    return () => clearTimeout(t);
  }, [open]);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  useEffect(() => {
    if (!open) return;
    const prev = document.activeElement as HTMLElement | null;
    const k = (e: KeyboardEvent) => { if (e.key === "Escape") closeRef.current(); };
    addEventListener("keydown", k);
    const t = setTimeout(() => ref.current?.querySelector<HTMLElement>(".mx-sheet__body :is(input, select, textarea, button, [tabindex='0']):not(:disabled)")?.focus(), 60);
    return () => { clearTimeout(t); removeEventListener("keydown", k); prev?.focus?.(); };
  }, [open, ref]);
  if (!mounted) return null;
  return createPortal(
    <div className={`mx-sheet-layer ${visible ? "is-open" : ""}`}>
      <div className="mx-scrim" onClick={onClose} />
      <div ref={ref} className="lg mx-sheet" role="dialog" aria-modal="true" aria-label={title} style={{ width, "--r": "30px" } as CSSProperties}>
        <header className="mx-sheet__head">
          <GlassButton icon="xmark" label="Close" small onClick={onClose} className="mx-sheet__close" />
          <b>{title}</b>
          {onDone ? <GlassButton icon="check" label={doneLabel} small prominent onClick={onDone} disabled={doneDisabled} /> : <span style={{ width: 36 }} />}
        </header>
        <div className="mx-sheet__body">{children}</div>
        {actions && <footer className="mx-sheet__foot">{actions}</footer>}
      </div>
    </div>,
    document.body,
  );
}

/* ---- Field ---- */
export function Field({ label, children, hint }: { label: string; children: ReactNode; hint?: string }) {
  return (
    <label className="mx-field">
      <span className="mx-field__label">{label}</span>
      {children}
      {hint && <span className="mx-field__hint">{hint}</span>}
    </label>
  );
}

/* ---- Toast: one calm line, floats with the halo shadow ---- */
export function Toast({ message, onDone }: { message: string | null; onDone: () => void }) {
  const doneRef = useRef(onDone);
  doneRef.current = onDone;
  useEffect(() => {
    if (!message) return;
    const t = setTimeout(() => doneRef.current(), 4200);
    return () => clearTimeout(t);
  }, [message]);
  if (!message) return null;
  return createPortal(<div className="halo-notification mx-toast halo-enter" role="status">{message}</div>, document.body);
}
