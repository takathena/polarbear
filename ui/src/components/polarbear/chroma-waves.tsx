// Chroma Waves: soft waves of light with a chromatic shimmer (adapted from the
// React Bits Pro spec: colour/background, speed, frequency/amplitude, distortion,
// chromatic shift, noise, flatness, opacity, quality). Local WebGL implementation.
"use client";

import * as React from "react";

export interface ChromaWavesProps {
  width?: number | string;
  height?: number | string;
  speed?: number;
  /** Primary wave colour (hex or CSS var). */
  color?: string;
  /** Background colour (hex or CSS var). */
  backgroundColor?: string;
  waveFrequency?: number;
  waveAmplitude?: number;
  distortion?: number;
  chromaShift?: number;
  noiseLevel?: number;
  flatness?: number;
  opacity?: number;
  /** Phase offset so each card's flow differs; random per mount when omitted. */
  seed?: number;
  /** ASCII mode: skip cells deeper than this inset (frame-only rendering). */
  frameInset?: number;
  /** Render the flow as moving ASCII glyphs (2D canvas) instead of smooth WebGL waves. */
  ascii?: boolean;
  quality?: "low" | "medium" | "high";
  className?: string;
  style?: React.CSSProperties;
  children?: React.ReactNode;
}

const VERT = `
attribute vec2 p;
varying vec2 vUv;
void main() {
  vUv = p * 0.5 + 0.5;
  gl_Position = vec4(p, 0.0, 1.0);
}`;

const FRAG = `
precision highp float;
varying vec2 vUv;
uniform vec2 uRes;
uniform float uTime;
uniform float uSpeed;
uniform vec3 uBg;
uniform vec3 uCol;
uniform float uFreq;
uniform float uAmp;
uniform float uDist;
uniform float uShift;
uniform float uNoise;
uniform float uFlat;
uniform float uOpacity;
uniform float uSeed;

float hash(vec2 p) {
  return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453123);
}
float noise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1.0, 0.0)), f.x),
             mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), f.x), f.y);
}
float waveI(vec2 p, float t) {
  float n = noise(p * 0.9 + t * 0.12) * 2.0 - 1.0;
  float w = sin(p.x * 1.6 - t * 0.9 + n * uDist * 1.4 + sin(p.y * 1.25 + t * 0.55) * uAmp * 2.2);
  w += 0.6 * sin(p.y * 2.2 + t * 0.7 + n * uDist * 0.8);
  w = w / 1.6 * 0.5 + 0.5;
  return pow(clamp(w, 0.0, 1.0), 1.0 + uFlat * 1.5);
}
void main() {
  vec2 uv = vUv;
  uv.x *= uRes.x / max(uRes.y, 1.0);
  float t = uTime * uSpeed + uSeed * 7.31;
  vec2 p = uv * uFreq * 30.0 + uSeed * vec2(9.17, 5.43);
  vec2 dir = normalize(vec2(0.83, 0.55)) * uShift * 0.35;
  float ig = waveI(p, t);
  float ir = waveI(p + dir, t);
  float ib = waveI(p - dir, t);
  vec3 tint = clamp(vec3(ir, ig, ib) / max(ig, 1e-3), 0.0, 1.6);
  float a = clamp(ig * 1.15, 0.0, 1.0) * uOpacity;
  vec3 col = uCol * tint + uBg * 0.15;
  float grain = (hash(gl_FragCoord.xy + fract(uTime) * 91.7) - 0.5) * uNoise;
  col += grain * 0.14 * (0.3 + a);
  gl_FragColor = vec4(col, a);
}`;

type Rgb = [number, number, number];

let probeCtx: CanvasRenderingContext2D | null = null;
function resolveRgb(input: string): Rgb {
  let v = input.trim();
  if (v.startsWith("var(")) {
    const name = v.slice(4, -1).split(",")[0].trim();
    v = getComputedStyle(document.documentElement).getPropertyValue(name).trim() || v;
  }
  probeCtx ??= document.createElement("canvas").getContext("2d", { willReadFrequently: true });
  if (!probeCtx) return [1, 1, 1];
  probeCtx.clearRect(0, 0, 1, 1);
  probeCtx.fillStyle = "#ffffff";
  probeCtx.fillStyle = v;
  probeCtx.fillRect(0, 0, 1, 1);
  const d = probeCtx.getImageData(0, 0, 1, 1).data;
  return [d[0] / 255, d[1] / 255, d[2] / 255];
}

export function ChromaWaves({
  width = "100%",
  height = "100%",
  speed = 0.5,
  color = "#FFFFFF",
  backgroundColor = "#8B5CF6",
  waveFrequency = 0.2,
  waveAmplitude = 0.3,
  distortion = 1.5,
  chromaShift = 0.25,
  noiseLevel = 0.1,
  flatness = 1.0,
  opacity = 1,
  seed,
  ascii = false,
  frameInset = 0,
  quality = "high",
  className = "",
  style,
  children,
}: ChromaWavesProps) {
  const wrapRef = React.useRef<HTMLDivElement>(null);
  const canvasRef = React.useRef<HTMLCanvasElement>(null);
  const seedRef = React.useRef(seed ?? Math.random() * 100);
  const settingsRef = React.useRef({ speed, color, backgroundColor, waveFrequency, waveAmplitude, distortion, chromaShift, noiseLevel, flatness, opacity, quality, seed: seedRef.current });
  settingsRef.current = { speed, color, backgroundColor, waveFrequency, waveAmplitude, distortion, chromaShift, noiseLevel, flatness, opacity, quality, seed: seed ?? seedRef.current };

  React.useEffect(() => {
    const canvas = canvasRef.current;
    const wrap = wrapRef.current;
    if (!canvas || !wrap) return undefined;

    if (ascii) {
      const ctx = canvas.getContext("2d");
      if (!ctx) return undefined;
      const reducedA = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      let rafA = 0;
      let lastDrawA = 0;
      let visibleA = true;
      const hash2 = (x: number, y: number) => { const s = Math.sin(x * 127.1 + y * 311.7) * 43758.5453; return s - Math.floor(s); };
      const noise2 = (x: number, y: number) => {
        const ix = Math.floor(x), iy = Math.floor(y), fx = x - ix, fy = y - iy;
        const ux = fx * fx * (3 - 2 * fx), uy = fy * fy * (3 - 2 * fy);
        return hash2(ix, iy) * (1 - ux) * (1 - uy) + hash2(ix + 1, iy) * ux * (1 - uy) + hash2(ix, iy + 1) * (1 - ux) * uy + hash2(ix + 1, iy + 1) * ux * uy;
      };
      const CHARSET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789#$%&@*+=<>^~|/;:+";
      const drawA = (now: number) => {
        rafA = 0;
        if (!visibleA || document.hidden) return;
        if (now - lastDrawA < 67) { rafA = requestAnimationFrame(drawA); return; }
        lastDrawA = now;
        const s = settingsRef.current;
        const w = wrap.clientWidth, h = wrap.clientHeight;
        if (!w || !h) return;
        const scale = s.quality === "low" ? 0.5 : s.quality === "medium" ? 0.75 : 1;
        const cw = Math.max(1, Math.round(w * scale)), ch = Math.max(1, Math.round(h * scale));
        if (canvas.width !== cw || canvas.height !== ch) { canvas.width = cw; canvas.height = ch; }
        ctx.setTransform(scale, 0, 0, scale, 0, 0);
        ctx.clearRect(0, 0, w, h);
        const col = resolveRgb(s.color);
        const t = (now / 1000) * s.speed + s.seed * 7.31;
        const cell = 12;
        ctx.font = "700 12px ui-monospace, SFMono-Regular, Menlo, monospace";
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        const aspect = w / Math.max(1, h);
        for (let gy = cell / 2; gy < h; gy += cell) {
          for (let gx = cell / 2; gx < w; gx += cell) {
            if (frameInset > 0 && gx > frameInset + 4 && gx < w - frameInset - 4 && gy > frameInset + 4 && gy < h - frameInset - 4) continue;
            const px = (gx / w) * aspect * s.waveFrequency * 30 + s.seed * 9.17;
            const py = (gy / h) * s.waveFrequency * 30 + s.seed * 5.43;
            const n1 = noise2(px * 1.4 + t * 0.25, py * 1.4 - t * 0.18) * 2 - 1;
            const n2 = Math.sin(px * 2.9 - t * 0.8) * Math.sin(py * 3.3 + t * 0.6);
            let wv = Math.sin(px * 1.7 - t * 1.1 + n1 * s.distortion * 2.0 + Math.sin(py * 1.4 + t * 0.7) * s.waveAmplitude * 2.4);
            wv += 0.7 * Math.sin(py * 2.6 + t * 0.9 + n1 * s.distortion * 1.2 + n2 * 1.3);
            wv = wv / 1.7 * 0.5 + 0.5;
            const inten = Math.pow(Math.min(1, Math.max(0, wv + n2 * 0.12)), 1 + s.flatness * 1.2);
            const cr = Math.round(col[0] * 255), cg = Math.round(col[1] * 255), cb = Math.round(col[2] * 255);
            if (inten < 0.12) {
              ctx.shadowBlur = 0;
              ctx.fillStyle = `rgba(${cr}, ${cg}, ${cb}, ${(0.08 + inten * 0.8) * s.opacity})`;
              ctx.fillRect(gx - 0.75, gy - 0.75, 1.5, 1.5);
              continue;
            }
            const bucket = Math.floor(t * 9);
            const hsh = hash2(gx * 0.37 + bucket * 17.13, gy * 0.53 - bucket * 9.71);
            const ch2 = CHARSET[Math.floor(hsh * CHARSET.length) % CHARSET.length];
            const a = Math.min(1, 0.3 + inten * 0.9) * s.opacity;
            if (inten > 0.72) {
              ctx.font = "700 17px ui-monospace, SFMono-Regular, Menlo, monospace";
              ctx.fillStyle = `rgba(${cr}, ${cg}, ${cb}, ${(a * 0.32).toFixed(3)})`;
              ctx.fillText(ch2, gx, gy);
              ctx.font = "700 12px ui-monospace, SFMono-Regular, Menlo, monospace";
            }
            ctx.fillStyle = `rgba(${cr}, ${cg}, ${cb}, ${a.toFixed(3)})`;
            ctx.fillText(ch2, gx, gy);
          }
        }
        if (!reducedA) rafA = requestAnimationFrame(drawA);
      };
      const kickA = () => { if (!rafA) rafA = requestAnimationFrame(drawA); };
      const roA = new ResizeObserver(() => kickA());
      roA.observe(wrap);
      const ioA = new IntersectionObserver(([e]) => { visibleA = e.isIntersecting; if (visibleA) kickA(); });
      ioA.observe(wrap);
      const onVisA = () => { if (!document.hidden) kickA(); };
      document.addEventListener("visibilitychange", onVisA);
      kickA();
      return () => { cancelAnimationFrame(rafA); roA.disconnect(); ioA.disconnect(); document.removeEventListener("visibilitychange", onVisA); };
    }

    const gl = canvas.getContext("webgl", { alpha: true, premultipliedAlpha: false, antialias: false, depth: false, stencil: false, powerPreference: "low-power" }) as WebGLRenderingContext | null;
    if (!gl) return undefined;

    const compile = (type: number, src: string) => {
      const sh = gl.createShader(type);
      if (!sh) return null;
      gl.shaderSource(sh, src);
      gl.compileShader(sh);
      return gl.getShaderParameter(sh, gl.COMPILE_STATUS) ? sh : null;
    };
    const vert = compile(gl.VERTEX_SHADER, VERT);
    const frag = compile(gl.FRAGMENT_SHADER, FRAG);
    const prog = gl.createProgram();
    if (!vert || !frag || !prog) return undefined;
    gl.attachShader(prog, vert);
    gl.attachShader(prog, frag);
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) return undefined;
    gl.useProgram(prog);

    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    const loc = gl.getAttribLocation(prog, "p");
    gl.enableVertexAttribArray(loc);
    gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);

    const u = (name: string) => gl.getUniformLocation(prog, name);
    const U = { res: u("uRes"), time: u("uTime"), speed: u("uSpeed"), bg: u("uBg"), col: u("uCol"), freq: u("uFreq"), amp: u("uAmp"), dist: u("uDist"), shift: u("uShift"), noise: u("uNoise"), flat: u("uFlat"), opacity: u("uOpacity"), seed: u("uSeed") };

    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    let raf = 0;
    let visible = true;
    let colorsDirty = true;
    let bgRgb: Rgb = [1, 1, 1];
    let colRgb: Rgb = [1, 1, 1];
    const scaleFor = (q: string) => (q === "low" ? 0.5 : q === "medium" ? 0.75 : Math.min(1.5, window.devicePixelRatio || 1));

    const resize = () => {
      const w = wrap.clientWidth;
      const h = wrap.clientHeight;
      if (!w || !h) return;
      const s = scaleFor(settingsRef.current.quality);
      const cw = Math.max(1, Math.round(w * s));
      const ch = Math.max(1, Math.round(h * s));
      if (canvas.width !== cw || canvas.height !== ch) {
        canvas.width = cw;
        canvas.height = ch;
        gl.viewport(0, 0, cw, ch);
      }
    };

    const frame = (now: number) => {
      raf = 0;
      if (!visible || document.hidden) return;
      const s = settingsRef.current;
      if (colorsDirty) {
        bgRgb = resolveRgb(s.backgroundColor);
        colRgb = resolveRgb(s.color);
        colorsDirty = false;
      }
      resize();
      gl.uniform2f(U.res, canvas.width, canvas.height);
      gl.uniform1f(U.time, now / 1000);
      gl.uniform1f(U.speed, s.speed);
      gl.uniform3fv(U.bg, bgRgb);
      gl.uniform3fv(U.col, colRgb);
      gl.uniform1f(U.freq, s.waveFrequency);
      gl.uniform1f(U.amp, s.waveAmplitude);
      gl.uniform1f(U.dist, s.distortion);
      gl.uniform1f(U.shift, s.chromaShift);
      gl.uniform1f(U.noise, s.noiseLevel);
      gl.uniform1f(U.flat, s.flatness);
      gl.uniform1f(U.opacity, s.opacity);
      gl.uniform1f(U.seed, s.seed);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      if (!reduced) raf = requestAnimationFrame(frame);
    };
    const kick = () => { if (!raf) raf = requestAnimationFrame(frame); };

    const ro = new ResizeObserver(() => { resize(); kick(); });
    ro.observe(wrap);
    const io = new IntersectionObserver(([entry]) => {
      visible = entry.isIntersecting;
      if (visible) kick();
    });
    io.observe(wrap);
    const onVis = () => { if (!document.hidden) kick(); };
    document.addEventListener("visibilitychange", onVis);
    const mo = new MutationObserver(() => { colorsDirty = true; kick(); });
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ["class", "data-theme", "style"] });

    resize();
    kick();

    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
      io.disconnect();
      mo.disconnect();
      document.removeEventListener("visibilitychange", onVis);
      gl.getExtension("WEBGL_lose_context")?.loseContext();
      gl.deleteProgram(prog);
    };
  }, []);

  return (
    <div ref={wrapRef} className={`relative h-full w-full overflow-hidden ${className}`} style={{ width, height, ...style }}>
      <canvas ref={canvasRef} aria-hidden="true" className="absolute inset-0 block h-full w-full" />
      {children && <div className="relative h-full">{children}</div>}
    </div>
  );
}
