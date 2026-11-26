/*
 * Liquid Glass runtime for React — a port of the material parts of
 * apple-design/web/liquid-glass.js (refraction map, specular light, touch light).
 * The behaviours that own DOM state there (tab bar, switch, slider, segmented,
 * sheet) are implemented as React components instead, using the same CSS.
 */
import { useLayoutEffect, useRef } from "react";

const SVGNS = "http://www.w3.org/2000/svg";
const isChromium = typeof window !== "undefined" && !!(window as unknown as { chrome?: unknown }).chrome && CSS.supports("backdrop-filter", "url(#a)");
const reduceMotion = typeof matchMedia !== "undefined" && matchMedia("(prefers-reduced-motion: reduce)").matches;

type GlassEl = HTMLElement & { _lgKey?: string; _lgId?: string; _lgRaf?: number };

let defs: SVGDefsElement | null = null;
let uid = 0;
const lit = new Set<GlassEl>();
const mapCache = new Map<string, string>();

function ensureDefs() {
  if (defs) return defs;
  const svg = document.createElementNS(SVGNS, "svg");
  svg.setAttribute("width", "0");
  svg.setAttribute("height", "0");
  svg.setAttribute("aria-hidden", "true");
  svg.style.cssText = "position:absolute;width:0;height:0;overflow:hidden";
  defs = document.createElementNS(SVGNS, "defs") as SVGDefsElement;
  svg.appendChild(defs);
  document.body.appendChild(svg);
  return defs;
}

/** Displacement map: near the rim, sample toward the centre (convex lens profile). */
function buildMap(w: number, h: number, r: number, bezel: number): string {
  const key = `${w}x${h}r${r}b${bezel}`;
  const hit = mapCache.get(key);
  if (hit) return hit;
  const c = document.createElement("canvas");
  c.width = w; c.height = h;
  const ctx = c.getContext("2d")!;
  const img = ctx.createImageData(w, h), d = img.data;
  const cx = w / 2, cy = h / 2, hx = w / 2 - r, hy = h / 2 - r;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const px = x + 0.5 - cx, py = y + 0.5 - cy;
      const qx = Math.abs(px) - hx, qy = Math.abs(py) - hy;
      let dist: number, nx: number, ny: number;
      if (qx > 0 && qy > 0) {
        const l = Math.hypot(qx, qy) || 1;
        dist = r - l; nx = (Math.sign(px) * qx) / l; ny = (Math.sign(py) * qy) / l;
      } else if (qx > qy) { dist = r - qx; nx = Math.sign(px); ny = 0; }
      else { dist = r - qy; nx = 0; ny = Math.sign(py); }
      const t = Math.max(0, Math.min(1, 1 - dist / bezel));
      const m = Math.pow(t, 2.2);
      const i = (y * w + x) * 4;
      d[i] = 128 - 127 * nx * m;
      d[i + 1] = 128 - 127 * ny * m;
      d[i + 2] = 128; d[i + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  const url = c.toDataURL();
  if (mapCache.size > 64) mapCache.clear();
  mapCache.set(key, url);
  return url;
}

function filterMarkup(id: string, w: number, h: number, href: string, s: number, ab: number) {
  const ch = (scale: number, keep: string, res: string) => `
    <feDisplacementMap in="SourceGraphic" in2="map" scale="${scale}" xChannelSelector="R" yChannelSelector="G" result="d${res}"/>
    <feColorMatrix in="d${res}" type="matrix" values="${keep}" result="${res}"/>`;
  return `<filter id="${id}" x="0" y="0" width="${w}" height="${h}" filterUnits="userSpaceOnUse" primitiveUnits="userSpaceOnUse" color-interpolation-filters="sRGB">
    <feImage href="${href}" x="0" y="0" width="${w}" height="${h}" preserveAspectRatio="none" result="map"/>
    ${ch(s, "1 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 1 0", "r")}
    ${ch(s * (1 - ab), "0 0 0 0 0 0 1 0 0 0 0 0 0 0 0 0 0 0 1 0", "g")}
    ${ch(s * (1 - 2 * ab), "0 0 0 0 0 0 0 0 0 0 0 0 1 0 0 0 0 0 1 0", "b")}
    <feBlend in="r" in2="g" mode="screen" result="rg"/>
    <feBlend in="rg" in2="b" mode="screen"/>
  </filter>`;
}

function refract(el: GlassEl) {
  if (!isChromium || el.dataset.lgRefract === "off") return;
  const w = Math.round(el.offsetWidth), h = Math.round(el.offsetHeight);
  if (w < 8 || h < 8 || w * h > 1_400_000) return; // very large panes keep the blur-only material
  const key = `${w}x${h}`;
  if (el._lgKey === key) return;
  el._lgKey = key;
  const cs = getComputedStyle(el);
  const r = Math.min(parseFloat(cs.borderTopLeftRadius) || 0, w / 2, h / 2);
  const bezel = Number(el.dataset.lgBezel) || Math.min(h / 2, w / 2, 24);
  const scale = Number(el.dataset.lgScale) || Math.min(60, 18 + Math.min(w, h) * 0.22);
  const ab = el.dataset.lgAberration != null ? Number(el.dataset.lgAberration) : 0.07;
  const id = el._lgId || (el._lgId = `lg-f${++uid}`);
  const d = ensureDefs();
  d.querySelector(`#${id}`)?.remove();
  const tmp = document.createElementNS(SVGNS, "g");
  tmp.innerHTML = filterMarkup(id, w, h, buildMap(w, h, r, bezel), scale, ab);
  d.appendChild(tmp.firstElementChild!);
  const clear = el.classList.contains("lg--clear");
  const blur = el.dataset.lgBlur || (clear ? "var(--lg-clear-blur)" : "var(--lg-regular-blur)");
  el.style.setProperty("--lg-backdrop", `url(#${id}) blur(${blur}) saturate(${clear ? 1.5 : "var(--lg-saturate)"})${clear ? " brightness(1.06)" : ""}`);
}

const ro = typeof ResizeObserver !== "undefined"
  ? new ResizeObserver((entries) => {
      for (const e of entries) {
        const el = e.target as GlassEl;
        if (el._lgRaf) cancelAnimationFrame(el._lgRaf);
        el._lgRaf = requestAnimationFrame(() => refract(el));
      }
    })
  : null;

/* ---------- specular light follows the pointer ---------- */
let lightX = typeof innerWidth !== "undefined" ? innerWidth * 0.25 : 0, lightY = -200, lightRaf = 0;
function updateLights() {
  for (const el of lit) {
    const b = el.getBoundingClientRect();
    if (b.bottom < 0 || b.top > innerHeight) continue;
    const a = (Math.atan2(lightY - (b.top + b.height / 2), lightX - (b.left + b.width / 2)) * 180) / Math.PI + 90;
    el.style.setProperty("--lg-light", `${a.toFixed(1)}deg`);
  }
}
const scheduleLights = () => { cancelAnimationFrame(lightRaf); lightRaf = requestAnimationFrame(updateLights); };

let started = false;
function start() {
  if (started) return;
  started = true;
  addEventListener("pointermove", (e) => { lightX = e.clientX; lightY = e.clientY - 260; scheduleLights(); }, { passive: true });
  addEventListener("scroll", scheduleLights, { passive: true, capture: true });
  addEventListener("resize", scheduleLights, { passive: true });
  if (!reduceMotion) {
    let t = 0, last = performance.now();
    addEventListener("pointermove", () => (last = performance.now()), { passive: true });
    setInterval(() => {
      if (document.hidden || performance.now() - last < 3000) return;
      t += 0.02;
      lightX = innerWidth / 2 + Math.cos(t) * innerWidth * 0.45;
      lightY = -180 + Math.sin(t) * 120;
      scheduleLights();
    }, 50);
  }
}

/* ---------- touch: swell, light from the pointer, stretch toward drag ---------- */
function bindPress(el: HTMLElement) {
  const down = (e: PointerEvent) => {
    if (e.button !== 0) return;
    const b = el.getBoundingClientRect();
    el.style.setProperty("--px", `${e.clientX - b.left}px`);
    el.style.setProperty("--py", `${e.clientY - b.top}px`);
    el.classList.add("is-pressed");
    const sx = e.clientX, sy = e.clientY;
    const move = (ev: PointerEvent) => {
      const dx = Math.max(-1, Math.min(1, (ev.clientX - sx) / 120)), dy = Math.max(-1, Math.min(1, (ev.clientY - sy) / 120));
      el.style.translate = `${dx * 6}px ${dy * 6}px`;
      el.style.setProperty("--px", `${ev.clientX - b.left}px`);
      el.style.setProperty("--py", `${ev.clientY - b.top}px`);
    };
    const up = () => {
      el.classList.remove("is-pressed");
      el.style.translate = "";
      removeEventListener("pointermove", move);
      removeEventListener("pointerup", up);
      removeEventListener("pointercancel", up);
    };
    addEventListener("pointermove", move);
    addEventListener("pointerup", up);
    addEventListener("pointercancel", up);
  };
  el.addEventListener("pointerdown", down);
  return () => el.removeEventListener("pointerdown", down);
}

/** Registers an element as Liquid Glass. Returns a cleanup function. */
export function registerGlass(el: HTMLElement, opts: { press?: boolean } = {}): () => void {
  start();
  const g = el as GlassEl;
  lit.add(g);
  ro?.observe(g);
  refract(g);
  scheduleLights();
  const unpress = opts.press ? bindPress(el) : undefined;
  return () => {
    lit.delete(g);
    ro?.unobserve(g);
    unpress?.();
    if (g._lgId) defs?.querySelector(`#${g._lgId}`)?.remove();
    g._lgKey = undefined;
  };
}

/** `const ref = useGlass<HTMLDivElement>()` — put it on any element with class "lg". */
export function useGlass<T extends HTMLElement>(opts: { press?: boolean } = {}) {
  const ref = useRef<T>(null);
  const press = !!opts.press;
  useLayoutEffect(() => {
    if (!ref.current) return;
    return registerGlass(ref.current, { press });
  }, [press]);
  return ref;
}

export const glassSupportsRefraction = isChromium;
