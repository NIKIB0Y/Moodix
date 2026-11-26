/*
 * The mood orb as a stirred pot of colour.
 *
 * Every colour of every mood in the mix gets its own soft noise field. All fields are pushed
 * around by the same slowly changing swirl (domain-warped noise plus a gentle back-and-forth
 * vortex), and at each point the colours compete by field strength plus their share of the mix,
 * so a colour holding 30 % of the mood covers about 30 % of the orb. Nothing loops: the swirl
 * drifts through noise space, so the pattern never repeats.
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
const ORDER: OrbPalette[] = ["blue", "green", "orange", "red", "purple"];
/** How a mood's share splits over its five colours (core-heavy, like the original orb). */
const SPLIT = [0.26, 0.24, 0.2, 0.16, 0.14];
const SLOTS = ORDER.length * SPLIT.length;

const hex = (h: string): [number, number, number] => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16) / 255) as [number, number, number];

/** Per-slot weights (25 = 5 palettes × 5 colours) for a mood mix; no mood means the calm blue default. */
export function orbWeights(mix: MoodShare[] | undefined, mood?: Mood): number[] {
  const shares = mix?.length ? mix : [{ mood: mood ?? "calm", w: 1 }];
  const w = new Array<number>(SLOTS).fill(0);
  for (const s of shares) {
    const p = ORDER.indexOf(MOOD_META[s.mood].orb as OrbPalette);
    SPLIT.forEach((f, j) => { w[p * SPLIT.length + j] += s.w * f; });
  }
  return w;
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
uniform vec3 u_col[${SLOTS}];
uniform float u_w[${SLOTS}];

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
float fbm(vec2 p) {
  float v = 0.0, a = 0.55;
  for (int i = 0; i < 3; i++) { v += a * gnoise(p); p = p * 2.02 + vec2(1.7, 9.2); a *= 0.5; }
  return v;
}
mat2 rot(float a) { float c = cos(a), s = sin(a); return mat2(c, -s, s, c); }

void main() {
  vec2 uv = (gl_FragCoord.xy / u_res) * 2.0 - 1.0;
  float r = length(uv);
  float z = sqrt(max(0.0, 1.0 - min(r, 1.0) * min(r, 1.0)));
  float t = u_t;

  // On a sphere: the pattern compresses toward the edge.
  vec2 p = uv * (1.15 + 0.45 * (1.0 - z));
  // The stir: a slow vortex that turns one way, then the other, strongest in the middle.
  p = rot((0.9 * sin(t * 0.11) + 0.5 * sin(t * 0.047 + 1.3)) * (1.0 - r * r) + t * 0.035) * p;
  // Domain warp: the colours get dragged along the currents.
  vec2 q = vec2(fbm(p * 1.1 + vec2(0.0, t * 0.05)), fbm(p * 1.1 + vec2(5.2, 1.3) - t * 0.043));
  vec2 w = vec2(fbm(p * 1.3 + 1.8 * q + vec2(1.7, 9.2) + t * 0.031), fbm(p * 1.3 + 1.8 * q + vec2(8.3, 2.8) - t * 0.037));
  vec2 P = p + 2.1 * w;

  // Each colour's field, plus its share of the mix; core colours lean to the middle, rim colours outward.
  // A steep field against a matching multiple of the log share keeps colours distinct (not averaged
  // to grey) while each covers about its share. Scores are taken relative to the strongest, so the
  // exponentials can't overflow on GPUs with 16-bit floats.
  float sv[${SLOTS}];
  float best = -1e4;
  for (int i = 0; i < ${SLOTS}; i++) {
    sv[i] = -1e4;
    float wi = u_w[i];
    if (wi < 0.004) continue;
    float fi = float(i);
    float slot = mod(fi, 5.0) / 4.0;
    vec2 o = vec2(fi * 3.17, fi * 7.31) + vec2(cos(fi * 2.4), sin(fi * 2.4)) * t * 0.02;
    float d = fbm(P * 0.85 + o);
    sv[i] = d * 20.0 + 3.0 * log(wi) + 3.0 * (slot - 0.5) * (r - 0.45);
    best = max(best, sv[i]);
  }
  vec3 acc = vec3(0.0);
  float tot = 0.0;
  for (int i = 0; i < ${SLOTS}; i++) {
    if (sv[i] < -1e3) continue;
    float e = exp(sv[i] - best);
    acc += u_col[i] * e;
    tot += e;
  }
  vec3 col = acc / max(tot, 1e-6);

  // Washed, glassy sphere: soft light from the top left, a milky rim, a small highlight.
  vec3 n = vec3(uv, z);
  col = mix(vec3(dot(col, vec3(0.299, 0.587, 0.114))), col, 1.12);
  col *= 0.93 + 0.1 * dot(n, normalize(vec3(-0.45, 0.55, 0.7)));
  col = mix(col, vec3(1.0), 0.03 + 0.14 * pow(1.0 - z, 2.5));
  float hl = smoothstep(0.34, 0.0, length(uv - vec2(-0.34, 0.42)));
  col = mix(col, vec3(1.0), 0.5 * hl * hl);
  col *= 1.0 - 0.1 * smoothstep(0.55, 1.0, r) * smoothstep(0.1, -0.9, uv.y);
  gl_FragColor = vec4(clamp(col, 0.0, 1.0), 1.0);
}
`;

export interface OrbRenderer {
  /** Fade to new slot weights (over about 1.5 s). */
  setWeights(w: number[]): void;
  destroy(): void;
}

/** Starts drawing into `canvas`; returns null when WebGL isn't available (the CSS orb stays). */
export function startOrb(canvas: HTMLCanvasElement, weights: number[], opts: { reducedMotion?: boolean; seed?: number } = {}): OrbRenderer | null {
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
  const uRes = gl.getUniformLocation(prog, "u_res"), uT = gl.getUniformLocation(prog, "u_t");
  const uCol = gl.getUniformLocation(prog, "u_col"), uW = gl.getUniformLocation(prog, "u_w");
  gl.uniform3fv(uCol, new Float32Array(ORDER.flatMap((p) => ORB_PALETTES[p].flatMap(hex))));

  // Software GPUs (no driver) get a lower render resolution; CSS keeps the edge sharp regardless.
  const info = gl.getExtension("WEBGL_debug_renderer_info");
  const renderer = info ? String(gl.getParameter(info.UNMASKED_RENDERER_WEBGL)) : "";
  const slow = /swiftshader|llvmpipe|software/i.test(renderer);
  const scale = slow ? 0.5 : Math.min(2, window.devicePixelRatio || 1);
  const fps = slow ? 15 : 30;
  /** Speed of the stir: one unit of `t` per second; reduced motion stirs at a quarter of the pace. */
  const speed = opts.reducedMotion ? 0.35 : 1.3;

  let cur = weights.slice(), target = weights.slice();
  let t = opts.seed ?? Math.random() * 500;
  let last = performance.now(), lastDraw = 0, raf = 0, visible = true, dead = false;

  const draw = () => {
    const px = Math.max(8, Math.round(canvas.clientWidth * scale));
    if (canvas.width !== px || canvas.height !== px) { canvas.width = px; canvas.height = px; }
    gl.viewport(0, 0, px, px);
    gl.uniform2f(uRes, px, px);
    gl.uniform1f(uT, t);
    gl.uniform1fv(uW, new Float32Array(cur));
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  };
  const frame = (now: number) => {
    raf = requestAnimationFrame(frame);
    const dt = Math.min(0.1, (now - last) / 1000);
    last = now;
    t += dt * speed;
    // Ease the mix toward its target, so a new mood pours in rather than switching.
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
    setWeights(w) { target = w.slice(); },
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
