/*
 * The mood orb: the original gradient orb, slowly stirred.
 *
 * Like the CSS orb it started as, its colour comes from one gradient through the leading mood's
 * palette, core → ring → rim. Slow, round currents and a gentle back-and-forth stir bend the
 * gradient, so the colours run into each other like paint. Every couple of seconds a soft, round
 * patch slowly swells up somewhere, shifted to another part of the palette (a bit of the core
 * welling up near the rim, say), then spreads out and melts back into the gradient, quicker than
 * it came, while new ones come up elsewhere. Patches sit on the sphere, so near the edge they're foreshortened like spots on a
 * ball. A mood the morning is close to colours about its share of the patches. Colours only ever
 * blend into their neighbours, so the orb keeps the original's few, soft colours, and nothing
 * loops: each patch's place and timing come from its slot and cycle.
 *
 * The edge is clipped by CSS at screen resolution, so it stays sharp even if the field renders
 * at a lower resolution on slow (software) GPUs. Without WebGL the CSS orb is used instead.
 */
import type { Mood } from "../core/types";
import { MOOD_META, type MoodShare } from "../core/readiness";

type OrbPalette = "blue" | "green" | "orange" | "red" | "purple";

/** Core → rim, as in halo.css. */
export const ORB_PALETTES: Record<OrbPalette, string[]> = {
  blue: ["#2836f5", "#2a67e5", "#30c8a3", "#1fff61", "#e8f542"],
  green: ["#30c8a3", "#1fff61", "#9bff5a", "#c9ff77", "#f5e642"],
  orange: ["#f06a00", "#ff9f0a", "#ffc23a", "#f5e642", "#c9ff77"],
  red: ["#d81b0c", "#f0381a", "#ff6a2b", "#ff9a3a", "#ffc23a"],
  purple: ["#4b3fd0", "#645ad8", "#8a6df0", "#c08bf5", "#f5a3d8"],
};
/** The one colour a close mood's patches carry (its most typical one). */
const ACCENT: Record<OrbPalette, number> = { blue: 1, green: 1, orange: 1, red: 1, purple: 2 };
/** A close mood needs at least this share before any patches take its colour. */
const ACCENT_MIN = 0.18;
const MAX_ACCENTS = 2;
/** Patches that can be up at once. */
const PATCHES = 6;

const hex = (h: string): [number, number, number] => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16) / 255) as [number, number, number];

/**
 * The orb's colours for a mood mix, as one flat vector (so it can be eased frame by frame):
 * 5 palette colours (15 numbers, core → rim), then 2 accent colours (6) and the share of patches
 * that take each (2, 0–1).
 * No mood means the calm blue default.
 */
export function orbState(mix: MoodShare[] | undefined, mood?: Mood): number[] {
  const shares = [...(mix?.length ? mix : [{ mood: mood ?? "calm", w: 1 }])].sort((a, b) => b.w - a.w);
  const main = MOOD_META[shares[0].mood].orb as OrbPalette;
  const accents = shares.slice(1).filter((s) => s.w >= ACCENT_MIN && MOOD_META[s.mood].orb !== main).slice(0, MAX_ACCENTS)
    .map((s) => { const p = MOOD_META[s.mood].orb as OrbPalette; return { c: hex(ORB_PALETTES[p][ACCENT[p]]), w: s.w }; });
  while (accents.length < MAX_ACCENTS) accents.push({ c: hex(ORB_PALETTES[main][2]), w: 0 });
  return [...ORB_PALETTES[main].flatMap(hex), ...accents.flatMap((a) => a.c), ...accents.map((a) => a.w)];
}

const VERT = `attribute vec2 a; void main() { gl_Position = vec4(a, 0.0, 1.0); }`;

const FRAG = `
#ifdef GL_FRAGMENT_PRECISION_HIGH
precision highp float;
#else
precision mediump float;
#endif
uniform vec2 u_res;
uniform float u_t;
uniform vec3 u_pal[5];
uniform vec3 u_acc[${MAX_ACCENTS}];
uniform float u_w[${MAX_ACCENTS}];

vec2 hash2(vec2 p) {
  p = vec2(dot(p, vec2(127.1, 311.7)), dot(p, vec2(269.5, 183.3)));
  return -1.0 + 2.0 * fract(sin(p) * 43758.5453);
}
float gnoise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(mix(dot(hash2(i), f), dot(hash2(i + vec2(1.0, 0.0)), f - vec2(1.0, 0.0)), u.x),
             mix(dot(hash2(i + vec2(0.0, 1.0)), f - vec2(0.0, 1.0)), dot(hash2(i + vec2(1.0, 1.0)), f - vec2(1.0, 1.0)), u.x), u.y);
}
float hash1(vec2 p) { return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }
mat2 rot(float a) { float c = cos(a), s = sin(a); return mat2(c, -s, s, c); }

/** The mood's gradient, core (0) → rim (1), with soft steps between its five colours. */
vec3 palette(float x) {
  float k = clamp(x, 0.0, 1.0) * 4.0;
  vec3 c = u_pal[0];
  c = mix(c, u_pal[1], smoothstep(0.0, 1.0, k));
  c = mix(c, u_pal[2], smoothstep(1.0, 2.0, k));
  c = mix(c, u_pal[3], smoothstep(2.0, 3.0, k));
  c = mix(c, u_pal[4], smoothstep(3.0, 4.0, k));
  return c;
}

/** Where in the gradient a point sits: mostly its distance from a drifting centre, bent by the flow. */
float gradientAt(vec2 uv, float t) {
  float r = length(uv);
  float z = sqrt(max(0.0, 1.0 - min(r, 1.0) * min(r, 1.0)));
  // On a sphere: the pattern compresses toward the edge.
  vec2 p = uv * (1.0 + 0.4 * (1.0 - z));
  // The stir: a slow vortex that turns one way, then the other, strongest in the middle.
  p = rot((0.7 * sin(t * 0.11) + 0.4 * sin(t * 0.047 + 1.3)) * (1.0 - r * r) + t * 0.03) * p;
  // Slow, round currents (broad noise only, so nothing gets drawn out into points).
  vec2 q = vec2(gnoise(p * 0.7 + vec2(0.0, t * 0.08)), gnoise(p * 0.7 + vec2(5.2, 1.3) - t * 0.07));
  vec2 P = p + 0.7 * q;
  vec2 centre = 0.15 * vec2(sin(t * 0.07 + 0.5), cos(t * 0.059));
  return length(uv - centre) * 0.92 + 0.55 * gnoise(P * 0.85 + vec2(3.1, 7.7)) + 0.12 * gnoise(P * 1.3 - vec2(t * 0.05, 0.0));
}

void main() {
  vec2 uv = (gl_FragCoord.xy / u_res) * 2.0 - 1.0;
  float r = length(uv);
  float z = sqrt(max(0.0, 1.0 - min(r, 1.0) * min(r, 1.0)));
  vec3 n = vec3(uv, z);
  float t = u_t;

  float x = gradientAt(uv, t);

  // Round patches: each slot swells one up, lets it melt back, then brings the next one elsewhere.
  float acc0 = 0.0, acc1 = 0.0;
  for (int i = 0; i < ${PATCHES}; i++) {
    float fi = float(i);
    float ph = t / (28.0 + 10.0 * hash1(vec2(fi, 1.3))) + hash1(vec2(fi, 7.1));
    float k = floor(ph), f = ph - k;
    vec2 s = vec2(fi * 17.0 + 3.0, k);
    float a = 6.2832 * hash1(s + 0.11);
    vec2 b = vec2(cos(a), sin(a)) * 0.75 * sqrt(hash1(s + 0.37));
    b.y += 0.2 * (f - 0.4); // drifts up a little, like something rising in a pot
    b *= min(1.0, 0.95 / max(length(b), 0.001));
    vec3 c = vec3(b, sqrt(max(0.0, 1.0 - dot(b, b))));
    // Swells up slowly (over about 7 s), then melts back in quicker (about 5 s).
    float swell = smoothstep(0.0, 0.55, f), melt = smoothstep(0.6, 1.0, f);
    float R = (0.24 + 0.12 * hash1(s + 0.73)) * (0.55 + 0.45 * swell) * (1.0 + 0.6 * melt);
    vec3 e1 = normalize(vec3(c.z, 0.0, -c.x)), e2 = cross(c, e1), dn = n - c;
    vec2 d = vec2(dot(dn, e1), dot(dn, e2)) / R; // measured on the sphere: foreshortened near the edge
    float q2 = dot(d, d);
    if (q2 > 9.0 || dot(n, c) < 0.0) continue;
    // A round, soft-edged patch while it's up, a plain soft glow as it melts.
    float g = exp(-0.8 * pow(max(q2, 1e-6), mix(1.6, 1.0, melt))) * swell * (1.0 - melt);
    float pick = hash1(s + 0.91);
    if (pick < u_w[0]) acc0 = max(acc0, g);
    else if (pick < u_w[0] + u_w[1]) acc1 = max(acc1, g);
    else x += (gradientAt(b, t) > 0.5 ? -0.28 : 0.28) * g; // the other end of the palette wells up
  }
  vec3 col = palette(x);
  col = mix(col, u_acc[0], 0.55 * acc0);
  col = mix(col, u_acc[1], 0.55 * acc1);

  // Washed, glassy sphere: soft light from the top left, a milky rim, a soft highlight.
  col = mix(vec3(dot(col, vec3(0.299, 0.587, 0.114))), col, 1.12);
  col *= 0.9 + 0.12 * dot(n, normalize(vec3(-0.45, 0.55, 0.7)));
  col = mix(col, vec3(1.0), 0.03 + 0.14 * pow(1.0 - z, 2.5));
  float hl = smoothstep(0.36, 0.0, length(uv - vec2(-0.34, 0.42)));
  col = mix(col, vec3(1.0), 0.5 * hl * hl);
  col *= 1.0 - 0.1 * smoothstep(0.55, 1.0, r) * smoothstep(0.1, -0.9, uv.y);
  gl_FragColor = vec4(clamp(col, 0.0, 1.0), 1.0);
}
`;

export interface OrbRenderer {
  /** Fade to new colours (over about 1.5 s). */
  setState(s: number[]): void;
  destroy(): void;
}

/** Starts drawing into `canvas`; returns null when WebGL isn't available (the CSS orb stays). */
export function startOrb(canvas: HTMLCanvasElement, state: number[], opts: { reducedMotion?: boolean; seed?: number } = {}): OrbRenderer | null {
  const gl = canvas.getContext("webgl", { alpha: true, antialias: false, premultipliedAlpha: true, preserveDrawingBuffer: true, powerPreference: "low-power" });
  if (!gl || gl.isContextLost()) return null;
  const sh = (type: number, src: string) => {
    const s = gl.createShader(type)!;
    gl.shaderSource(s, src); gl.compileShader(s);
    return gl.getShaderParameter(s, gl.COMPILE_STATUS) ? s : null;
  };
  const vs = sh(gl.VERTEX_SHADER, VERT), fs = sh(gl.FRAGMENT_SHADER, FRAG);
  if (!vs || !fs) return null;
  const prog = gl.createProgram()!;
  gl.attachShader(prog, vs); gl.attachShader(prog, fs); gl.linkProgram(prog);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) return null;
  gl.useProgram(prog);
  const buf = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, buf);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
  const loc = gl.getAttribLocation(prog, "a");
  gl.enableVertexAttribArray(loc);
  gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
  const u = (n: string) => gl.getUniformLocation(prog, n);
  const uRes = u("u_res"), uT = u("u_t"), uPal = u("u_pal"), uAcc = u("u_acc"), uW = u("u_w");

  // Software GPUs (no driver) get a lower render resolution; CSS keeps the edge sharp regardless.
  const info = gl.getExtension("WEBGL_debug_renderer_info");
  const renderer = info ? String(gl.getParameter(info.UNMASKED_RENDERER_WEBGL)) : "";
  const slow = /swiftshader|llvmpipe|software/i.test(renderer);
  const scale = slow ? 0.5 : Math.min(2, window.devicePixelRatio || 1);
  const fps = slow ? 15 : 30;
  /** Pace of the stir; reduced motion stirs at about a quarter of it. */
  const speed = opts.reducedMotion ? 0.5 : 2.2;

  let cur = state.slice(), target = state.slice();
  let t = opts.seed ?? Math.random() * 500;
  let last = performance.now(), lastDraw = 0, raf = 0, visible = true, dead = false;

  const draw = () => {
    const px = Math.max(8, Math.round(canvas.clientWidth * scale));
    if (canvas.width !== px || canvas.height !== px) { canvas.width = px; canvas.height = px; }
    gl.viewport(0, 0, px, px);
    gl.uniform2f(uRes, px, px);
    gl.uniform1f(uT, t);
    gl.uniform3fv(uPal, new Float32Array(cur.slice(0, 15)));
    gl.uniform3fv(uAcc, new Float32Array(cur.slice(15, 15 + 3 * MAX_ACCENTS)));
    gl.uniform1fv(uW, new Float32Array(cur.slice(15 + 3 * MAX_ACCENTS)));
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  };
  const frame = (now: number) => {
    raf = requestAnimationFrame(frame);
    const dt = Math.min(0.25, (now - last) / 1000); // capped, so waking from a pause doesn't jump
    last = now;
    t += dt * speed;
    // Ease toward the new colours, so a new mood pours in rather than switching.
    const k = 1 - Math.exp(-dt * 2);
    let moving = false;
    for (let i = 0; i < cur.length; i++) { const d = target[i] - cur[i]; if (Math.abs(d) > 1e-4) { cur[i] += d * k; moving = true; } }
    if (!visible || (now - lastDraw < 1000 / fps && !moving)) return;
    lastDraw = now;
    draw();
  };
  const io = new IntersectionObserver(([e]) => { visible = e.isIntersecting; });
  io.observe(canvas);
  const lost = (e: Event) => { e.preventDefault(); cancelAnimationFrame(raf); canvas.dispatchEvent(new CustomEvent("orb-fallback")); };
  canvas.addEventListener("webglcontextlost", lost);

  draw(); // first frame right away (also for hidden capture windows, where frames don't tick)
  raf = requestAnimationFrame(frame);

  return {
    setState(s) { target = s.slice(); },
    destroy() {
      if (dead) return;
      dead = true;
      cancelAnimationFrame(raf);
      io.disconnect();
      canvas.removeEventListener("webglcontextlost", lost);
      // The context isn't force-lost here: the same canvas can be started again (React remounts),
      // and an unmounted canvas releases its context when it's collected.
    },
  };
}
