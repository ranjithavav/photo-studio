/* Lumière — automatic photo enhancer.
 * Everything runs locally in the browser on <canvas>.
 *
 * Layers, from bottom to top:
 *   1. ENHANCE     auto levels / colour cast / exposure / contrast / vibrance + looks
 *   2. BACKGROUND  original · portrait blur (DSLR bokeh) · removed · colour pop
 *   3. TEXT        stylish text layers (optionally tucked *behind* the subject)
 */

const $ = (s) => document.querySelector(s);
const $$ = (s) => [...document.querySelectorAll(s)];
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const clamp01 = (v) => clamp(v, 0, 1);
const makeCanvas = (w, h) => { const c = document.createElement("canvas"); c.width = w; c.height = h; return c; };

// Phones get a lighter workload so sliders stay smooth and memory stays low.
const IS_MOBILE = matchMedia("(pointer: coarse)").matches || /Android|iPhone|iPad|iPod|Mobi/i.test(navigator.userAgent);
const PREVIEW_MAX = IS_MOBILE ? 1200 : 1600;    // longest side used for live editing
const EXPORT_MAX = 6000;                         // longest side used for download
const EXPORT_MAX_PIXELS = 16_000_000;            // iPhone Safari can't make canvases above ~16.7 MP
const BOKEH_WORK = IS_MOBILE ? 520 : 720;        // resolution the lens blur is computed at
const AI_MODEL = IS_MOBILE ? "isnet_quint8" : "isnet_fp16"; // ~40 MB vs ~80 MB download
const BG_REMOVAL_URL = "https://cdn.jsdelivr.net/npm/@imgly/background-removal@1.7.0/+esm";

/* =========================================================
 *  SETTINGS
 * ========================================================= */
const SLIDERS = [
  { key: "strength",   label: "Auto strength", min: 0,    max: 100, def: 100 },
  { key: "exposure",   label: "Exposure",      min: -100, max: 100, def: 0 },
  { key: "contrast",   label: "Contrast",      min: -100, max: 100, def: 0 },
  { key: "warmth",     label: "Warmth",        min: -100, max: 100, def: 0 },
  { key: "tint",       label: "Tint",          min: -100, max: 100, def: 0 },
  { key: "saturation", label: "Saturation",    min: -100, max: 100, def: 0 },
  { key: "vibrance",   label: "Vibrance",      min: -100, max: 100, def: 0 },
  { key: "fade",       label: "Fade",          min: 0,    max: 100, def: 0 },
  { key: "vignette",   label: "Vignette",      min: 0,    max: 100, def: 0 },
  { key: "grain",      label: "Grain",         min: 0,    max: 100, def: 0 },
];
const DEFAULTS = Object.fromEntries(SLIDERS.map((s) => [s.key, s.def]));

const PRESETS = {
  auto:    { name: "Auto" },
  vivid:   { name: "Vivid",   contrast: 18, saturation: 12, vibrance: 25 },
  film:    { name: "Film",    warmth: 14, fade: 22, contrast: -6, saturation: -12, grain: 18, vignette: 22,
             split: { sh: [0, 0.05, 0.1], hi: [0.1, 0.05, -0.06] } },
  matte:   { name: "Matte",   fade: 30, contrast: -12, saturation: -18, warmth: -6,
             split: { sh: [-0.04, 0.02, 0.1], hi: [0.05, 0.03, 0] } },
  golden:  { name: "Golden",  warmth: 30, tint: 6, vibrance: 18, vignette: 28,
             split: { sh: [0.06, 0, -0.05], hi: [0.12, 0.07, -0.08] } },
  cool:    { name: "Cool",    warmth: -25, contrast: 8, saturation: -5, fade: 8,
             split: { sh: [-0.04, 0.02, 0.1], hi: [0, 0.03, 0.06] } },
  moody:   { name: "Moody",   exposure: -18, contrast: 22, saturation: -28, fade: 12, vignette: 45,
             split: { sh: [-0.03, 0.05, 0.09], hi: [0.08, 0.04, 0] } },
  bw:      { name: "B&W",     bw: true, contrast: 25, grain: 14, vignette: 22 },
};

const BOKEH_SLIDERS = [
  { key: "blur",  label: "Blur (aperture)", min: 0, max: 100, def: 55 },
  { key: "bloom", label: "Bokeh highlights", min: 0, max: 100, def: 50 },
];
const FOCUS_SLIDER = { key: "focusSize", label: "Sharp area size", min: 10, max: 90, def: 38 };

const BG_FILLS = [
  { id: "transparent", label: "Transparent", css: null },
  { id: "white",  fill: "#ffffff" },
  { id: "black",  fill: "#0d0d0f" },
  { id: "cream",  fill: "#f3eadb" },
  { id: "blush",  fill: "#f2c9c4" },
  { id: "sage",   fill: "#b9c8b0" },
  { id: "sky",    fill: "#bcd6ee" },
  { id: "sunset", grad: ["#ff9a6b", "#ff5e8a", "#7a4dd8"] },
  { id: "ocean",  grad: ["#38d1c8", "#2b7bd6", "#1b2a6b"] },
  { id: "peach",  grad: ["#fde3c8", "#f7b9a3"] },
  { id: "studio", radial: ["#5a5a62", "#1a1a1e"] },
  { id: "mint",   grad: ["#d8f5e3", "#9ed9c7"] },
  { id: "dusk",   grad: ["#2d1b4e", "#e0796a"] },
  { id: "gold",   radial: ["#fff1c9", "#d9a441"] },
];

const FONTS = [
  "Playfair Display", "Great Vibes", "Bebas Neue", "Montserrat", "Pacifico", "Anton",
  "Abril Fatface", "Caveat", "Cinzel", "Dancing Script", "Oswald", "Space Mono",
  "Lobster", "Permanent Marker", "Georgia", "Arial",
];

const TEXT_SLIDERS = [
  { key: "size",     label: "Size",            min: 2,    max: 40,  step: 0.5 },
  { key: "spacing",  label: "Letter spacing",  min: -5,   max: 60 },
  { key: "rotation", label: "Rotation",        min: -180, max: 180 },
  { key: "opacity",  label: "Opacity",         min: 5,    max: 100 },
  { key: "shadow",   label: "Soft shadow",     min: 0,    max: 100 },
  { key: "outline",  label: "Outline",         min: 0,    max: 100 },
  { key: "glow",     label: "Glow",            min: 0,    max: 100 },
];

const TEXT_BASE = {
  font: "Playfair Display", size: 9, bold: false, italic: false, upper: false, align: "center",
  spacing: 0, opacity: 100, fill: true, color: "#ffffff", gradient: false, color2: "#ffb86b",
  shadow: 30, outline: 0, outlineColor: "#000000", glow: 0, glowColor: "#ff2bd6",
  pill: false, pillColor: "#111111", hard: false, hardColor: "#2b1a4a",
};

const TEXT_STYLES = {
  elegant:  { label: "Elegant",  font: "Playfair Display", italic: true, size: 9, shadow: 35, spacing: 2 },
  script:   { label: "Script",   font: "Great Vibes", size: 13, shadow: 40 },
  poster:   { label: "POSTER",   font: "Bebas Neue", size: 18, upper: true, spacing: 6, shadow: 20 },
  neon:     { label: "Neon",     font: "Pacifico", size: 10, glow: 75, glowColor: "#ff2bd6", shadow: 0 },
  outline:  { label: "OUTLINE",  font: "Anton", size: 14, upper: true, fill: false, outline: 30, outlineColor: "#ffffff", spacing: 3, shadow: 0 },
  retro:    { label: "Retro",    font: "Abril Fatface", size: 12, gradient: true, color: "#ffd56b", color2: "#ff6a3d", hard: true, hardColor: "#3b1f5c", shadow: 0 },
  minimal:  { label: "MINIMAL",  font: "Montserrat", size: 4.5, upper: true, spacing: 40, shadow: 25 },
  label:    { label: "label",    font: "Space Mono", size: 4, pill: true, pillColor: "#111111", spacing: 2, shadow: 0 },
  hand:     { label: "Handmade", font: "Caveat", bold: true, size: 10, color: "#fff8e7", shadow: 30 },
  cinema:   { label: "CINEMA",   font: "Cinzel", size: 7, upper: true, spacing: 25, color: "#f5e6c8", shadow: 45 },
  marker:   { label: "Marker",   font: "Permanent Marker", size: 9, color: "#ffe14d", shadow: 30, rotation: -6 },
  bold:     { label: "Bold",     font: "Oswald", bold: true, size: 12, upper: true, gradient: true, color: "#ffffff", color2: "#9fd3ff", shadow: 40 },
};

/* =========================================================
 *  STATE
 * ========================================================= */
const state = {
  image: null, fileName: "photo",
  src: null, analysis: null, auto: null,
  params: { ...DEFAULTS }, preset: "auto", split: null, bw: false,
  bg: { mode: "original", blur: 55, bloom: 50, focus: "ai", focusSize: 38, fx: 0.5, fy: 0.45, fill: "transparent", custom: "#d9cbb8" },
  mask: null, maskPromise: null,
  texts: [], selected: null,
  compare: true, divider: 50,
  photoCanvas: null, layers: null,
  dirty: { enhance: true, bg: true },
};

/* =========================================================
 *  1. ENHANCE — analysis + processing
 * ========================================================= */
function analyze(d) {
  const h = [new Uint32Array(256), new Uint32Array(256), new Uint32Array(256)];
  const step = Math.max(1, Math.floor(d.length / 4 / 300000)) * 4;
  let n = 0, sumL = 0, sumL2 = 0, sumS = 0;
  for (let i = 0; i < d.length; i += step) {
    const r = d[i], g = d[i + 1], b = d[i + 2];
    h[0][r]++; h[1][g]++; h[2][b]++;
    const l = (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
    sumL += l; sumL2 += l * l;
    const mx = Math.max(r, g, b), mn = Math.min(r, g, b);
    sumS += mx ? (mx - mn) / mx : 0;
    n++;
  }
  const pct = (hist, p) => {
    const target = p * n; let c = 0;
    for (let v = 0; v < 256; v++) { c += hist[v]; if (c >= target) return v; }
    return 255;
  };
  const mean = h.map((hist) => { let s = 0; for (let v = 0; v < 256; v++) s += hist[v] * v; return s / n / 255; });
  const meanL = sumL / n;
  return {
    h, n, mean, meanL,
    stdL: Math.sqrt(Math.max(0, sumL2 / n - meanL * meanL)),
    meanS: sumS / n,
    lo: h.map((x) => pct(x, 0.004)),
    hi: h.map((x) => pct(x, 0.996)),
  };
}

function computeAuto(a) {
  const loShared = Math.min(...a.lo), hiShared = Math.max(...a.hi);
  const wb = 0.75;
  const levels = [0, 1, 2].map((c) => {
    let lo = a.lo[c] * wb + loShared * (1 - wb);
    let hi = a.hi[c] * wb + hiShared * (1 - wb);
    lo = Math.min(lo, 70);
    hi = Math.max(hi, 180);
    if (hi - lo < 50) hi = lo + 50;
    return [lo, hi];
  });
  const meanAfter = [0, 1, 2].map((c) => {
    const [lo, hi] = levels[c]; let s = 0;
    for (let v = 0; v < 256; v++) s += a.h[c][v] * clamp01((v - lo) / (hi - lo));
    return s / a.n;
  });
  const L = 0.2126 * meanAfter[0] + 0.7152 * meanAfter[1] + 0.0722 * meanAfter[2];
  const gamma = clamp(Math.log(0.47) / Math.log(clamp(L, 0.03, 0.97)), 0.55, 1.6);
  const contrast = clamp(0.15 + (0.24 - a.stdL) * 2.4, 0.05, 0.55);
  const vibrance = clamp(0.12 + (0.32 - a.meanS) * 1.0, 0.05, 0.45);

  const notes = [];
  if (a.meanL < 0.33) notes.push(["Exposure", "too dark → brightened"]);
  else if (a.meanL > 0.62) notes.push(["Exposure", "too bright → toned down"]);
  else notes.push(["Exposure", "good"]);
  const [mr, mg, mb] = a.mean;
  if (mr - mb > 0.07) notes.push(["Colour cast", "warm/orange → neutralised"]);
  else if (mb - mr > 0.05) notes.push(["Colour cast", "blue → neutralised"]);
  else if (mg - (mr + mb) / 2 > 0.04) notes.push(["Colour cast", "green → neutralised"]);
  else notes.push(["Colour", "balanced"]);
  notes.push(["Contrast", a.stdL < 0.18 ? "flat → boosted" : a.stdL > 0.28 ? "strong → kept gentle" : "good"]);
  notes.push(["Colours", a.meanS < 0.2 ? "dull → richer" : "healthy"]);
  return { levels, gamma, contrast, vibrance, notes };
}

function buildLuts(auto, p) {
  const s = p.strength / 100;
  const ev = Math.pow(2, p.exposure / 100);
  const gamma = 1 + (auto.gamma - 1) * s;
  const k = auto.contrast * s + (p.contrast / 100) * 0.9;
  const w = p.warmth / 100, t = p.tint / 100;
  const mult = [1 + w * 0.12 + t * 0.04, 1 - t * 0.1, 1 - w * 0.14 + t * 0.04];
  const luts = [new Float32Array(256), new Float32Array(256), new Float32Array(256)];
  for (let c = 0; c < 3; c++) {
    const [lo, hi] = auto.levels[c];
    for (let v = 0; v < 256; v++) {
      let x = v / 255;
      const leveled = clamp01((v - lo) / (hi - lo));
      x = x + (leveled - x) * s;
      x = Math.pow(x, gamma) * ev;
      x = clamp01(x * mult[c]);
      const sm = x * x * (3 - 2 * x);
      x = clamp01(x + (sm - x) * k);
      luts[c][v] = x * 255;
    }
  }
  return luts;
}

function processImage(src, w, h, auto, opts) {
  const p = opts.params;
  const [lr, lg, lb] = buildLuts(auto, p);
  const d = src.data;
  const out = new ImageData(w, h);
  const o = out.data;
  const s = p.strength / 100;
  const sat = p.saturation / 100;
  const vib = auto.vibrance * s + (p.vibrance / 100) * 0.6;
  const bw = opts.bw, split = opts.split;
  const fadeLo = (p.fade / 100) * 0.2 * 255;
  const fadeScale = (255 - (p.fade / 100) * 0.06 * 255 - fadeLo) / 255;
  const vig = p.vignette / 100;
  const grain = (p.grain / 100) * 38;
  const cx = w / 2, cy = h / 2, maxD = Math.sqrt(cx * cx + cy * cy);
  let seed = 1234567;

  for (let y = 0; y < h; y++) {
    const dy = (y - cy) / maxD;
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      let r = lr[d[i]], g = lg[d[i + 1]], b = lb[d[i + 2]];
      const l = 0.299 * r + 0.587 * g + 0.114 * b;
      if (bw) {
        r = g = b = l;
      } else {
        const mx = Math.max(r, g, b), mn = Math.min(r, g, b);
        const curSat = mx > 0 ? (mx - mn) / mx : 0;
        const f = 1 + sat + vib * (1 - curSat) * (1 - curSat);
        r = l + (r - l) * f; g = l + (g - l) * f; b = l + (b - l) * f;
        if (split) {
          const tl = clamp01(l / 255), ts = 1 - tl;
          r += (split.sh[0] * ts + split.hi[0] * tl) * 100;
          g += (split.sh[1] * ts + split.hi[1] * tl) * 100;
          b += (split.sh[2] * ts + split.hi[2] * tl) * 100;
        }
      }
      if (fadeLo > 0) { r = fadeLo + r * fadeScale; g = fadeLo + g * fadeScale; b = fadeLo + b * fadeScale; }
      if (vig > 0) {
        const dx = (x - cx) / maxD;
        const e = clamp01((Math.sqrt(dx * dx + dy * dy) * 1.41 - 0.45) / 0.6);
        const m = 1 - vig * 0.75 * e * e * (3 - 2 * e);
        r *= m; g *= m; b *= m;
      }
      if (grain > 0) {
        seed = (seed * 1664525 + 1013904223) >>> 0;
        const nz = ((seed / 4294967296) - 0.5) * grain;
        r += nz; g += nz; b += nz;
      }
      o[i] = r; o[i + 1] = g; o[i + 2] = b; o[i + 3] = d[i + 3];
    }
  }
  return out;
}

/* =========================================================
 *  2. BACKGROUND — subject mask, DSLR lens blur, replacement
 * ========================================================= */

// Subject mask from the AI model (alpha = how much a pixel belongs to the subject).
async function ensureMask() {
  if (state.mask) return state.mask;
  if (state.maskPromise) return state.maskPromise;
  state.maskPromise = (async () => {
    showBusy("Loading AI model…", 0);
    const lib = await import(BG_REMOVAL_URL);
    const blob = await new Promise((r) => origCanvas.toBlob(r, "image/png"));
    const result = await lib.removeBackground(blob, {
      model: AI_MODEL,
      output: { format: "image/png" },
      progress: (key, cur, total) => {
        if (key.startsWith("fetch")) showBusy("Downloading AI model (first time only)…", total ? cur / total : 0);
        else showBusy("Finding the subject…", 1);
      },
    });
    const bmp = await createImageBitmap(result);
    const m = makeCanvas(origCanvas.width, origCanvas.height);
    m.getContext("2d").drawImage(bmp, 0, 0, m.width, m.height);
    state.mask = m;
    return m;
  })();
  try { return await state.maskPromise; }
  catch (e) {
    console.error(e);
    state.maskPromise = null;
    throw e;
  } finally { hideBusy(); }
}

// Soft elliptical "focus" mask around a tapped point (no AI needed).
function pointMask(W, H) {
  const c = makeCanvas(W, H), ctx = c.getContext("2d");
  const r = (state.bg.focusSize / 100) * Math.max(W, H) * 0.6;
  const x = state.bg.fx * W, y = state.bg.fy * H;
  ctx.translate(x, y); ctx.scale(0.8, 1.15);
  const g = ctx.createRadialGradient(0, 0, 0, 0, 0, r);
  g.addColorStop(0, "#000"); g.addColorStop(0.55, "#000"); g.addColorStop(1, "rgba(0,0,0,0)");
  ctx.fillStyle = g;
  ctx.fillRect(-r, -r, r * 2, r * 2);
  return c;
}

function activeMask(W, H) {
  if (state.bg.mode === "bokeh" && state.bg.focus === "point") return pointMask(W, H);
  return state.mask; // may be null while the AI is still running
}

// DSLR-style lens blur: Vogel-disc sampling (round aperture), highlights weighted
// heavily so bright spots bloom into soft bokeh balls; subject pixels are excluded
// so the subject does not "bleed" into the background.
function lensBlur(photo, mask, W, H, amount, bloom, workMax) {
  const sc = Math.min(1, workMax / Math.max(W, H));
  const ww = Math.max(1, Math.round(W * sc)), hh = Math.max(1, Math.round(H * sc));
  const radius = (amount / 100) * 0.032 * Math.max(ww, hh);
  const out = makeCanvas(W, H);
  if (radius < 0.6) { out.getContext("2d").drawImage(photo, 0, 0, W, H); return out; }

  const small = makeCanvas(ww, hh), sctx = small.getContext("2d", { willReadFrequently: true });
  sctx.drawImage(photo, 0, 0, ww, hh);
  const px = sctx.getImageData(0, 0, ww, hh);
  let m = null;
  if (mask) {
    const mc = makeCanvas(ww, hh), mctx = mc.getContext("2d", { willReadFrequently: true });
    mctx.drawImage(mask, 0, 0, ww, hh);
    m = mctx.getImageData(0, 0, ww, hh).data;
  }

  const n = ww * hh, d = px.data;
  const R = new Float32Array(n), G = new Float32Array(n), B = new Float32Array(n), Wt = new Float32Array(n);
  const boost = (bloom / 100) * 30;
  for (let i = 0, j = 0; i < n; i++, j += 4) {
    const r = d[j], g = d[j + 1], b = d[j + 2];
    const l = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
    const l4 = l * l * l * l;
    let w = 1 + boost * l4 * l4;
    if (m) w *= Math.max(1 - m[j + 3] / 255, 0.002);
    R[i] = r * w; G[i] = g * w; B[i] = b * w; Wt[i] = w;
  }

  const N = clamp(Math.round(radius * radius * 0.5), 24, 110);
  const ox = new Int32Array(N), oy = new Int32Array(N);
  for (let k = 0; k < N; k++) {
    const rr = Math.sqrt((k + 0.5) / N) * radius, th = k * 2.399963;
    ox[k] = Math.round(Math.cos(th) * rr); oy[k] = Math.round(Math.sin(th) * rr);
  }

  for (let y = 0; y < hh; y++) {
    for (let x = 0; x < ww; x++) {
      let sr = 0, sg = 0, sb = 0, sw = 0;
      for (let k = 0; k < N; k++) {
        let sx = x + ox[k], sy = y + oy[k];
        if (sx < 0) sx = 0; else if (sx >= ww) sx = ww - 1;
        if (sy < 0) sy = 0; else if (sy >= hh) sy = hh - 1;
        const idx = sy * ww + sx;
        sr += R[idx]; sg += G[idx]; sb += B[idx]; sw += Wt[idx];
      }
      const j = (y * ww + x) * 4;
      d[j] = sr / sw; d[j + 1] = sg / sw; d[j + 2] = sb / sw; d[j + 3] = 255;
    }
  }
  sctx.putImageData(px, 0, 0);

  const octx = out.getContext("2d");
  const smooth = (radius / Math.sqrt(N)) * 0.7 / sc;
  octx.filter = `blur(${smooth.toFixed(2)}px)`;
  octx.drawImage(small, 0, 0, W, H);
  octx.filter = "none";
  return out;
}

function paintFill(ctx, W, H, fillId) {
  if (fillId === "custom") { ctx.fillStyle = state.bg.custom; ctx.fillRect(0, 0, W, H); return; }
  const f = BG_FILLS.find((b) => b.id === fillId);
  if (!f || f.id === "transparent") return;
  if (f.fill) ctx.fillStyle = f.fill;
  else if (f.grad) {
    const g = ctx.createLinearGradient(0, 0, W * 0.4, H);
    f.grad.forEach((c, i) => g.addColorStop(i / (f.grad.length - 1), c));
    ctx.fillStyle = g;
  } else if (f.radial) {
    const g = ctx.createRadialGradient(W / 2, H * 0.4, 0, W / 2, H * 0.4, Math.max(W, H) * 0.75);
    g.addColorStop(0, f.radial[0]); g.addColorStop(1, f.radial[1]);
    ctx.fillStyle = g;
  }
  ctx.fillRect(0, 0, W, H);
}

// Returns { back, subject }: text marked "behind" is drawn between the two.
function composeBackground(photo, W, H, mask, workMax) {
  const mode = state.bg.mode;
  const needsSubject = mode !== "original" || state.texts.some((t) => t.behind);
  let subject = null;
  if (needsSubject && mask) {
    subject = makeCanvas(W, H);
    const sctx = subject.getContext("2d");
    sctx.drawImage(mask, 0, 0, W, H);
    sctx.globalCompositeOperation = "source-in";
    sctx.drawImage(photo, 0, 0, W, H);
  }
  if (!subject || mode === "original") return { back: photo, subject };

  let back;
  if (mode === "bokeh") {
    back = lensBlur(photo, mask, W, H, state.bg.blur, state.bg.bloom, workMax);
  } else if (mode === "remove") {
    back = makeCanvas(W, H);
    paintFill(back.getContext("2d"), W, H, state.bg.fill);
  } else if (mode === "pop") {
    back = makeCanvas(W, H);
    // Manual greyscale: ctx.filter isn't supported on iPhones before iOS 18.
    const bctx = back.getContext("2d", { willReadFrequently: true });
    bctx.drawImage(photo, 0, 0, W, H);
    const img = bctx.getImageData(0, 0, W, H), d = img.data;
    for (let i = 0; i < d.length; i += 4) {
      const l = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
      d[i] = d[i + 1] = d[i + 2] = (l - 128) * 1.08 + 128;
    }
    bctx.putImageData(img, 0, 0);
  }
  return { back, subject };
}

/* =========================================================
 *  3. TEXT
 * ========================================================= */
let textId = 0;
const fontLoaded = new Set();

function fontString(L, px) {
  return `${L.italic ? "italic " : ""}${L.bold ? 700 : 400} ${px}px "${L.font}", sans-serif`;
}

function ensureFont(L) {
  const key = `${L.font}|${L.bold}|${L.italic}`;
  if (fontLoaded.has(key) || !document.fonts) return;
  fontLoaded.add(key);
  document.fonts.load(fontString(L, 40), L.text || "A").then(() => drawFinal(), () => {});
}

function drawText(ctx, L, W, H) {
  ensureFont(L);
  const px = (L.size / 100) * W;
  const lines = (L.upper ? L.text.toUpperCase() : L.text).split("\n");
  ctx.save();
  ctx.font = fontString(L, px);
  if ("letterSpacing" in ctx) ctx.letterSpacing = `${(L.spacing / 100) * px}px`;
  const lh = px * 1.18;
  const bw = Math.max(1, ...lines.map((l) => ctx.measureText(l).width));
  const bh = lh * lines.length;
  const cx = L.x * W, cy = L.y * H, rot = (L.rotation * Math.PI) / 180;
  ctx.translate(cx, cy);
  ctx.rotate(rot);
  ctx.globalAlpha = L.opacity / 100;
  ctx.textAlign = L.align;
  ctx.textBaseline = "middle";
  const ax = L.align === "left" ? -bw / 2 : L.align === "right" ? bw / 2 : 0;
  const y0 = -bh / 2 + lh / 2;
  const each = (fn) => lines.forEach((ln, i) => fn(ln, ax, y0 + i * lh));

  if (L.pill) {
    const padX = px * 0.45, padY = px * 0.28;
    ctx.fillStyle = L.pillColor;
    ctx.beginPath();
    ctx.roundRect(-bw / 2 - padX, -bh / 2 - padY, bw + padX * 2, bh + padY * 2, px * 0.35);
    ctx.fill();
  }
  if (L.glow > 0) {
    ctx.shadowColor = L.glowColor;
    ctx.fillStyle = L.glowColor;
    for (const k of [1, 0.45]) {
      ctx.shadowBlur = (L.glow / 100) * px * k;
      each((ln, x, y) => ctx.fillText(ln, x, y));
    }
    ctx.shadowBlur = 0; ctx.shadowColor = "transparent";
  }
  if (L.hard) {
    ctx.fillStyle = L.hardColor;
    const o = px * 0.07;
    each((ln, x, y) => ctx.fillText(ln, x + o, y + o));
  }
  if (L.shadow > 0) {
    ctx.shadowColor = `rgba(0,0,0,${0.3 + L.shadow / 220})`;
    ctx.shadowBlur = (L.shadow / 100) * px * 0.45;
    ctx.shadowOffsetY = (L.shadow / 100) * px * 0.05;
  }
  if (L.outline > 0) {
    ctx.lineWidth = (L.outline / 100) * px * 0.18;
    ctx.lineJoin = "round";
    ctx.strokeStyle = L.outlineColor;
    each((ln, x, y) => ctx.strokeText(ln, x, y));
    ctx.shadowColor = "transparent";
  }
  if (L.fill) {
    if (L.gradient) {
      const g = ctx.createLinearGradient(0, -bh / 2, 0, bh / 2);
      g.addColorStop(0, L.color); g.addColorStop(1, L.color2);
      ctx.fillStyle = g;
    } else ctx.fillStyle = L.color;
    each((ln, x, y) => ctx.fillText(ln, x, y));
  }
  ctx.restore();
  L._box = { cx, cy, w: bw + px * 0.4, h: bh + px * 0.2, rot };
}

function hitText(xPx, yPx) {
  for (let i = state.texts.length - 1; i >= 0; i--) {
    const L = state.texts[i], b = L._box;
    if (!b) continue;
    const dx = xPx - b.cx, dy = yPx - b.cy;
    const c = Math.cos(-b.rot), s = Math.sin(-b.rot);
    const lx = dx * c - dy * s, ly = dx * s + dy * c;
    // Tolerance in *screen* pixels, so small text is still easy to grab with a finger.
    const tol = (IS_MOBILE ? 18 : 8) * (outCanvas.width / (outCanvas.getBoundingClientRect().width || outCanvas.width));
    if (Math.abs(lx) <= b.w / 2 + tol && Math.abs(ly) <= b.h / 2 + tol) return L;
  }
  return null;
}

/* =========================================================
 *  RENDER PIPELINE
 * ========================================================= */
const origCanvas = $("#origCanvas");
const outCanvas = $("#outCanvas");
const compare = $("#compare");

let renderQueued = false;
function invalidate(level) {
  if (level === "enhance") state.dirty.enhance = state.dirty.bg = true;
  if (level === "bg") state.dirty.bg = true;
  if (renderQueued) return;
  renderQueued = true;
  requestAnimationFrame(() => { renderQueued = false; render(); });
}

let paletteTimer;
function render() {
  if (!state.src) return;
  const { width: W, height: H } = state.src;
  if (state.dirty.enhance) {
    const out = processImage(state.src, W, H, state.auto, state);
    state.photoCanvas ??= makeCanvas(W, H);
    state.photoCanvas.getContext("2d").putImageData(out, 0, 0);
    clearTimeout(paletteTimer);
    paletteTimer = setTimeout(() => renderPalette(out), 150);
    state.dirty.enhance = false;
  }
  if (state.dirty.bg) {
    state.layers = composeBackground(state.photoCanvas, W, H, activeMask(W, H), BOKEH_WORK);
    state.dirty.bg = false;
  }
  drawFinal();
}

function drawLayers(ctx, W, H, layers, showSelection) {
  ctx.clearRect(0, 0, W, H);
  ctx.drawImage(layers.back, 0, 0, W, H);
  for (const L of state.texts) if (L.behind && layers.subject) drawText(ctx, L, W, H);
  if (layers.subject && (state.bg.mode !== "original" || state.texts.some((t) => t.behind)))
    ctx.drawImage(layers.subject, 0, 0, W, H);
  for (const L of state.texts) if (!(L.behind && layers.subject)) drawText(ctx, L, W, H);

  if (showSelection) {
    const L = state.texts.find((t) => t.id === state.selected);
    if (L && L._box) {
      const b = L._box;
      ctx.save();
      ctx.translate(b.cx, b.cy); ctx.rotate(b.rot);
      ctx.setLineDash([6, 5]);
      ctx.lineWidth = Math.max(1.5, W / 700);
      ctx.strokeStyle = "rgba(232,184,109,.95)";
      ctx.strokeRect(-b.w / 2, -b.h / 2, b.w, b.h);
      ctx.restore();
    }
  }
}

function drawFinal() {
  if (!state.layers) return;
  const ctx = outCanvas.getContext("2d");
  drawLayers(ctx, outCanvas.width, outCanvas.height, state.layers, !state.compare);
}

/* =========================================================
 *  UI HELPERS
 * ========================================================= */
function makeSlider(container, def, get, set) {
  const el = document.createElement("div");
  el.className = "slider";
  el.innerHTML = `
    <div class="slider-head"><span>${def.label}</span><span class="val"></span></div>
    <input type="range" min="${def.min}" max="${def.max}" step="${def.step ?? 1}">`;
  container.appendChild(el);
  const input = el.querySelector("input"), val = el.querySelector(".val");
  const show = () => { const v = get(); val.textContent = def.min < 0 && v > 0 ? `+${v}` : v; };
  input.addEventListener("input", () => { set(+input.value); show(); });
  if (def.def !== undefined) input.addEventListener("dblclick", () => { set(def.def); sync(); });
  const sync = () => { input.value = get(); show(); };
  sync();
  return sync;
}

function toast(msg, ms = 1800) {
  const t = $("#toast");
  t.textContent = msg;
  t.classList.add("show");
  clearTimeout(t._timer);
  t._timer = setTimeout(() => t.classList.remove("show"), ms);
}
function showBusy(text, frac) {
  $("#busy").classList.remove("hidden");
  $("#busyText").textContent = text;
  $("#busyBar").style.width = `${Math.round(clamp01(frac) * 100)}%`;
}
function hideBusy() { $("#busy").classList.add("hidden"); }

/* ---------- Tabs ---------- */
$$("#tabs button").forEach((b) => b.addEventListener("click", () => {
  $$("#tabs button").forEach((x) => x.classList.toggle("active", x === b));
  $$(".tab-page").forEach((p) => p.classList.toggle("hidden", p.dataset.page !== b.dataset.tab));
}));
function openTab(name) { $(`#tabs button[data-tab="${name}"]`).click(); }

/* ---------- Adjust tab ---------- */
const adjustSyncs = SLIDERS.map((s) =>
  makeSlider($("#sliders"), s, () => state.params[s.key], (v) => { state.params[s.key] = v; invalidate("enhance"); }));

function applyPreset(key) {
  const p = PRESETS[key];
  state.preset = key;
  state.params = { ...DEFAULTS };
  for (const s of SLIDERS) if (p[s.key] !== undefined) state.params[s.key] = p[s.key];
  state.split = p.split || null;
  state.bw = !!p.bw;
  $$(".preset").forEach((b) => b.classList.toggle("active", b.dataset.key === key));
  adjustSyncs.forEach((f) => f());
  invalidate("enhance");
}

function buildPresets() {
  const box = $("#presets");
  box.innerHTML = "";
  const size = 120;
  const iw = state.src.width, ih = state.src.height, side = Math.min(iw, ih);
  const tmp = makeCanvas(size, size), tctx = tmp.getContext("2d");
  tctx.drawImage(origCanvas, (iw - side) / 2, (ih - side) / 2, side, side, 0, 0, size, size);
  const thumbSrc = tctx.getImageData(0, 0, size, size);
  for (const [key, p] of Object.entries(PRESETS)) {
    const btn = document.createElement("button");
    btn.className = "preset";
    btn.dataset.key = key;
    const c = makeCanvas(size, size);
    const params = { ...DEFAULTS };
    for (const s of SLIDERS) if (p[s.key] !== undefined) params[s.key] = p[s.key];
    c.getContext("2d").putImageData(processImage(thumbSrc, size, size, state.auto, { params, split: p.split, bw: p.bw }), 0, 0);
    btn.append(c, document.createTextNode(p.name));
    btn.addEventListener("click", () => applyPreset(key));
    box.appendChild(btn);
  }
}

function extractPalette(img, count = 6) {
  const d = img.data, buckets = new Map();
  const step = Math.max(1, Math.floor(d.length / 4 / 60000)) * 4;
  for (let i = 0; i < d.length; i += step) {
    const key = ((d[i] >> 3) << 10) | ((d[i + 1] >> 3) << 5) | (d[i + 2] >> 3);
    let bk = buckets.get(key);
    if (!bk) { bk = [0, 0, 0, 0]; buckets.set(key, bk); }
    bk[0] += d[i]; bk[1] += d[i + 1]; bk[2] += d[i + 2]; bk[3]++;
  }
  const sorted = [...buckets.values()].sort((a, b) => b[3] - a[3]).map(([r, g, b, n]) => [r / n, g / n, b / n]);
  const picked = [];
  for (const c of sorted) {
    if (picked.every((p) => Math.hypot(p[0] - c[0], p[1] - c[1], p[2] - c[2]) > 48)) picked.push(c);
    if (picked.length === count) break;
  }
  return picked.sort((a, b) => (a[0] + a[1] + a[2]) - (b[0] + b[1] + b[2]));
}
const toHex = (c) => "#" + c.map((v) => Math.round(v).toString(16).padStart(2, "0")).join("");

function renderPalette(img) {
  const box = $("#palette");
  box.innerHTML = "";
  for (const c of extractPalette(img)) {
    const hex = toHex(c);
    const sw = document.createElement("div");
    sw.className = "swatch";
    sw.style.background = hex;
    sw.title = hex;
    sw.innerHTML = `<span>${hex}</span>`;
    sw.addEventListener("click", () => { navigator.clipboard?.writeText(hex); toast(`Copied ${hex}`); });
    box.appendChild(sw);
  }
}
$("#resetBtn").addEventListener("click", () => applyPreset("auto"));

/* ---------- Background tab ---------- */
BOKEH_SLIDERS.forEach((s) =>
  makeSlider($("#bokehSliders"), s, () => state.bg[s.key], (v) => { state.bg[s.key] = v; invalidate("bg"); }));
makeSlider($("#focusSizeBox"), FOCUS_SLIDER, () => state.bg.focusSize, (v) => { state.bg.focusSize = v; invalidate("bg"); });

function updateBgUI() {
  const { mode, focus, fill } = state.bg;
  $$("#bgModes button").forEach((b) => b.classList.toggle("active", b.dataset.mode === mode));
  $$("#focusModes button").forEach((b) => b.classList.toggle("active", b.dataset.focus === focus));
  $$(".bg-swatch").forEach((b) => b.classList.toggle("active", b.dataset.id === fill));
  $("#bokehOpts").classList.toggle("hidden", mode !== "bokeh");
  $("#removeOpts").classList.toggle("hidden", mode !== "remove");
  $("#focusSizeBox").classList.toggle("hidden", focus !== "point");
  $("#focusNote").textContent = focus === "point"
    ? "Tap the photo to choose what stays sharp (turn Compare off first)."
    : "The AI finds the person or main subject and keeps it sharp.";
  updateStageHint();
}

async function setBgMode(mode) {
  state.bg.mode = mode;
  updateBgUI();
  if (mode !== "original") setCompare(false);
  const needsAI = mode === "remove" || mode === "pop" || (mode === "bokeh" && state.bg.focus === "ai");
  if (needsAI) {
    try { await ensureMask(); }
    catch {
      if (mode === "bokeh") {
        state.bg.focus = "point";
        toast("AI model couldn't load — using tap-to-focus instead", 3500);
      } else {
        toast("AI model couldn't load (check your internet connection)", 3500);
        state.bg.mode = "original";
      }
      updateBgUI();
    }
  }
  invalidate("bg");
}

$$("#bgModes button").forEach((b) => b.addEventListener("click", () => setBgMode(b.dataset.mode)));
$$("#focusModes button").forEach((b) => b.addEventListener("click", () => {
  state.bg.focus = b.dataset.focus;
  setBgMode("bokeh");
}));

(function buildBgSwatches() {
  const box = $("#bgSwatches");
  for (const f of BG_FILLS) {
    const sw = document.createElement("div");
    sw.className = "bg-swatch" + (f.id === "transparent" ? " checker" : "");
    sw.dataset.id = f.id;
    sw.title = f.label || f.id;
    if (f.fill) sw.style.background = f.fill;
    if (f.grad) sw.style.background = `linear-gradient(160deg, ${f.grad.join(",")})`;
    if (f.radial) sw.style.background = `radial-gradient(circle at 50% 40%, ${f.radial.join(",")})`;
    sw.addEventListener("click", () => { state.bg.fill = f.id; updateBgUI(); invalidate("bg"); });
    box.appendChild(sw);
  }
  const custom = document.createElement("label");
  custom.className = "bg-swatch custom";
  custom.dataset.id = "custom";
  custom.title = "Custom colour";
  custom.innerHTML = `<input type="color" value="${state.bg.custom}">`;
  const inp = custom.querySelector("input");
  inp.addEventListener("input", () => { state.bg.custom = inp.value; state.bg.fill = "custom"; updateBgUI(); invalidate("bg"); });
  box.appendChild(custom);
})();

/* ---------- Text tab ---------- */
const tFont = $("#tFont");
FONTS.forEach((f) => {
  const o = document.createElement("option");
  o.value = o.textContent = f;
  o.style.fontFamily = `"${f}"`;
  tFont.appendChild(o);
});

const selectedText = () => state.texts.find((t) => t.id === state.selected);

function addText(styleKey = "elegant") {
  const st = TEXT_STYLES[styleKey];
  const L = { ...TEXT_BASE, ...st, id: ++textId, text: "Your text", x: 0.5, y: 0.2 + (state.texts.length % 4) * 0.18, rotation: st.rotation ?? 0, behind: false };
  delete L.label;
  state.texts.push(L);
  selectText(L.id);
  setCompare(false);
  drawFinal();
  setTimeout(() => { $("#tText").focus(); $("#tText").select(); }, 0);
}

function selectText(id) {
  state.selected = id;
  refreshTextUI();
  drawFinal();
}

function refreshLayers() {
  const box = $("#layers");
  box.innerHTML = "";
  for (const L of state.texts) {
    const b = document.createElement("button");
    b.className = "layer-chip" + (L.id === state.selected ? " active" : "");
    b.textContent = L.text.split("\n")[0] || "(empty)";
    b.addEventListener("click", () => selectText(L.id));
    box.appendChild(b);
  }
}

const textSyncs = TEXT_SLIDERS.map((s) =>
  makeSlider($("#textSliders"), s, () => selectedText()?.[s.key] ?? 0, (v) => {
    const L = selectedText(); if (!L) return;
    L[s.key] = v; drawFinal();
  }));

function refreshTextUI() {
  refreshLayers();
  const L = selectedText();
  $("#textEditor").classList.toggle("hidden", !L);
  if (!L) return;
  $("#tText").value = L.text;
  tFont.value = L.font;
  tFont.style.fontFamily = `"${L.font}"`;
  $$("[data-toggle]").forEach((b) => b.classList.toggle("active", !!L[b.dataset.toggle]));
  $$("[data-align]").forEach((b) => b.classList.toggle("active", L.align === b.dataset.align));
  $$("#textEditor [data-prop]").forEach((inp) => {
    if (inp.type === "checkbox") inp.checked = !!L[inp.dataset.prop];
    else inp.value = L[inp.dataset.prop];
  });
  textSyncs.forEach((f) => f());
}

(function buildTextStyles() {
  const box = $("#textStyles");
  for (const [key, st] of Object.entries(TEXT_STYLES)) {
    const b = document.createElement("button");
    b.className = "text-style";
    b.textContent = st.label;
    b.style.fontFamily = `"${st.font}"`;
    b.style.fontStyle = st.italic ? "italic" : "normal";
    b.style.fontWeight = st.bold ? 700 : 400;
    b.style.letterSpacing = `${(st.spacing || 0) / 200}em`;
    if (st.gradient) {
      b.style.background = "linear-gradient(135deg, #3a3346, #24303a)";
      b.style.color = st.color;
    }
    if (st.fill === false) { b.style.color = "transparent"; b.style.webkitTextStroke = `1px ${st.outlineColor}`; }
    if (st.glow) b.style.textShadow = `0 0 8px ${st.glowColor}, 0 0 2px ${st.glowColor}`;
    if (st.hard) b.style.textShadow = `2px 2px 0 ${st.hardColor}`;
    if (st.color && !st.gradient) b.style.color = st.color;
    b.addEventListener("click", () => {
      const L = selectedText();
      if (!L) return addText(key);
      const { label, ...rest } = st;
      Object.assign(L, TEXT_BASE, rest);
      refreshTextUI(); drawFinal();
    });
    box.appendChild(b);
  }
})();

$("#addTextBtn").addEventListener("click", () => addText());
$("#tText").addEventListener("input", (e) => {
  const L = selectedText(); if (!L) return;
  L.text = e.target.value; refreshLayers(); drawFinal();
});
tFont.addEventListener("change", () => {
  const L = selectedText(); if (!L) return;
  L.font = tFont.value; tFont.style.fontFamily = `"${L.font}"`; drawFinal();
});
$$("[data-toggle]").forEach((b) => b.addEventListener("click", () => {
  const L = selectedText(); if (!L) return;
  L[b.dataset.toggle] = !L[b.dataset.toggle]; refreshTextUI(); drawFinal();
}));
$$("[data-align]").forEach((b) => b.addEventListener("click", () => {
  const L = selectedText(); if (!L) return;
  L.align = b.dataset.align; refreshTextUI(); drawFinal();
}));
$$("#textEditor [data-prop]").forEach((inp) => inp.addEventListener("input", async () => {
  const L = selectedText(); if (!L) return;
  const prop = inp.dataset.prop;
  L[prop] = inp.type === "checkbox" ? inp.checked : inp.value;
  if (prop === "behind" && L.behind) {
    try { await ensureMask(); }
    catch { L.behind = false; inp.checked = false; toast("AI model couldn't load (check your internet connection)", 3500); }
    invalidate("bg");
  } else if (prop === "behind") invalidate("bg");
  else drawFinal();
}));
$("#delTextBtn").addEventListener("click", deleteSelected);
$("#dupTextBtn").addEventListener("click", () => {
  const L = selectedText(); if (!L) return;
  const copy = { ...L, id: ++textId, x: clamp01(L.x + 0.03), y: clamp01(L.y + 0.05), _box: null };
  state.texts.push(copy); selectText(copy.id);
});
function deleteSelected() {
  const i = state.texts.findIndex((t) => t.id === state.selected);
  if (i < 0) return;
  const behind = state.texts[i].behind;
  state.texts.splice(i, 1);
  state.selected = state.texts.at(-1)?.id ?? null;
  refreshTextUI();
  behind ? invalidate("bg") : drawFinal();
}
document.addEventListener("keydown", (e) => {
  if ((e.key === "Delete" || e.key === "Backspace") && !e.target.closest("input, textarea, select") && state.selected) {
    e.preventDefault(); deleteSelected();
  }
});

/* ---------- Stage: compare, drag text, tap to focus ---------- */
function setCompare(on) {
  state.compare = on;
  $("#compareBtn").classList.toggle("active", on);
  compare.classList.toggle("no-compare", !on);
  if (on) setDivider(state.divider);
  updateStageHint();
  drawFinal();
}
function updateStageHint() {
  let hint;
  if (state.compare) hint = "Drag across the photo to compare before / after";
  else if (state.bg.mode === "bokeh" && state.bg.focus === "point") hint = "Tap the photo to set the focus point · drag text to move it";
  else hint = state.texts.length ? "Drag text to move it" : "Compare is off";
  $("#stageHint").textContent = hint;
  compare.classList.toggle("can-tap", state.bg.mode === "bokeh" && state.bg.focus === "point");
}
$("#compareBtn").addEventListener("click", () => setCompare(!state.compare));

// Phones: "Bigger" hides the controls so the photo fills the screen.
function setExpanded(on) {
  $("#editorView").classList.toggle("expanded", on);
  $("#expandBtn").textContent = on ? "⤡ Show controls" : "⤢ Bigger";
  requestAnimationFrame(() => state.compare && setDivider(state.divider));
}
$("#expandBtn").addEventListener("click", () => setExpanded(!$("#editorView").classList.contains("expanded")));

function setDivider(pct) {
  pct = clamp(pct, 0, 100);
  const cr = compare.getBoundingClientRect(), or = outCanvas.getBoundingClientRect();
  $("#divider").style.left = `${or.left - cr.left + (or.width * pct) / 100}px`;
  origCanvas.style.clipPath = `inset(0 ${100 - pct}% 0 0)`;
  state.divider = pct;
}

function canvasPoint(e) {
  const r = outCanvas.getBoundingClientRect();
  const nx = (e.clientX - r.left) / r.width, ny = (e.clientY - r.top) / r.height;
  return { nx, ny, x: nx * outCanvas.width, y: ny * outCanvas.height };
}

let drag = null;
compare.addEventListener("pointerdown", (e) => {
  if (!state.src) return;
  try { compare.setPointerCapture(e.pointerId); } catch { /* not fatal */ }
  const p = canvasPoint(e);
  if (state.compare) { setDivider(p.nx * 100); drag = { type: "divider" }; return; }
  const hit = hitText(p.x, p.y);
  if (hit) {
    if (state.selected !== hit.id) { selectText(hit.id); openTab("text"); }
    drag = { type: "text", L: hit, dx: hit.x - p.nx, dy: hit.y - p.ny };
    return;
  }
  if (state.bg.mode === "bokeh" && state.bg.focus === "point") {
    state.bg.fx = clamp01(p.nx); state.bg.fy = clamp01(p.ny);
    invalidate("bg");
    drag = null;
    return;
  }
  if (state.selected) selectText(null);
});
compare.addEventListener("pointermove", (e) => {
  const p = canvasPoint(e);
  if (!drag) {
    if (!state.compare) compare.classList.toggle("over-text", !!hitText(p.x, p.y));
    return;
  }
  if (drag.type === "divider") setDivider(p.nx * 100);
  if (drag.type === "text") {
    let x = p.nx + drag.dx, y = p.ny + drag.dy;
    if (Math.abs(x - 0.5) < 0.012) x = 0.5;   // snap to centre
    if (Math.abs(y - 0.5) < 0.012) y = 0.5;
    drag.L.x = clamp01(x); drag.L.y = clamp01(y);
    drawFinal();
  }
});
const endDrag = () => { drag = null; };
compare.addEventListener("pointerup", endDrag);
compare.addEventListener("pointercancel", endDrag);
window.addEventListener("resize", () => state.src && state.compare && setDivider(state.divider));

/* =========================================================
 *  LOAD / DOWNLOAD
 * ========================================================= */
function renderDiagnosis() {
  const html = state.auto.notes.map(([k, v]) => `<span class="chip">${k}: <b>${v}</b></span>`).join("");
  $("#diagnosis").innerHTML = html;
  $("#diagnosisM").innerHTML = html;   // phones show it inside the Adjust tab to save photo space
}

async function loadFile(file) {
  if (!file || !file.type.startsWith("image/")) { toast("Please choose an image file"); return; }
  state.fileName = file.name.replace(/\.[^.]+$/, "") || "photo";
  let image;
  try {
    image = await createImageBitmap(file, { imageOrientation: "from-image" });
  } catch {
    try {
      image = await new Promise((res, rej) => {
        const im = new Image();
        im.onload = () => res(im); im.onerror = rej;
        im.src = URL.createObjectURL(file);
      });
    } catch {
      const heic = /hei[cf]/i.test(file.type) || /\.hei[cf]$/i.test(file.name);
      toast(heic ? "This browser can't open HEIC photos — please use a JPG or PNG" : "Couldn't open that image", 4000);
      return;
    }
  }
  state.image = image;

  const scale = Math.min(1, PREVIEW_MAX / Math.max(image.width, image.height));
  const w = Math.round(image.width * scale), h = Math.round(image.height * scale);
  for (const c of [origCanvas, outCanvas]) { c.width = w; c.height = h; }
  const octx = origCanvas.getContext("2d", { willReadFrequently: true });
  octx.drawImage(image, 0, 0, w, h);
  state.src = octx.getImageData(0, 0, w, h);
  state.analysis = analyze(state.src.data);
  state.auto = computeAuto(state.analysis);

  // fresh photo → fresh mask, background & text
  state.mask = null; state.maskPromise = null;
  state.photoCanvas = null; state.layers = null;
  state.bg.mode = "original";
  state.texts = []; state.selected = null;

  $("#uploadView").classList.add("hidden");
  $("#editorView").classList.remove("hidden");
  $("#topActions").classList.remove("hidden");

  renderDiagnosis();
  buildPresets();
  updateBgUI();
  refreshTextUI();
  openTab("adjust");
  applyPreset("auto");
  render();
  setCompare(true);
  setDivider(50);
  toast("Auto-enhanced ✨  drag the photo to compare");
}
window.loadFile = loadFile;

const dz = $("#dropzone");
if (IS_MOBILE) {
  dz.querySelector("h1").textContent = "Tap to choose a photo";
  dz.querySelector("p").textContent = "From your gallery or camera. Colour, exposure and contrast are fixed automatically.";
}
$("#fileInput").addEventListener("change", (e) => loadFile(e.target.files[0]));
["dragenter", "dragover"].forEach((ev) => document.addEventListener(ev, (e) => { e.preventDefault(); dz.classList.add("drag"); }));
["dragleave", "drop"].forEach((ev) => document.addEventListener(ev, (e) => { e.preventDefault(); dz.classList.remove("drag"); }));
document.addEventListener("drop", (e) => loadFile(e.dataTransfer.files[0]));
document.addEventListener("paste", (e) => {
  if (e.target.closest?.("input, textarea")) return;
  const item = [...(e.clipboardData?.items || [])].find((i) => i.type.startsWith("image/"));
  if (item) loadFile(item.getAsFile());
});
$("#newBtn").addEventListener("click", () => {
  $("#fileInput").value = "";
  $("#editorView").classList.add("hidden");
  $("#topActions").classList.add("hidden");
  $("#uploadView").classList.remove("hidden");
});

// Full-resolution export: re-run every layer at the original size.
async function exportImage() {
  const img = state.image;
  const scale = Math.min(1,
    EXPORT_MAX / Math.max(img.width, img.height),
    Math.sqrt(EXPORT_MAX_PIXELS / (img.width * img.height)));
  const W = Math.round(img.width * scale), H = Math.round(img.height * scale);
  const photo = makeCanvas(W, H);
  const pctx = photo.getContext("2d", { willReadFrequently: true });
  pctx.drawImage(img, 0, 0, W, H);
  pctx.putImageData(processImage(pctx.getImageData(0, 0, W, H), W, H, state.auto, state), 0, 0);
  const layers = composeBackground(photo, W, H, activeMask(W, H), 1400);
  const out = makeCanvas(W, H);
  drawLayers(out.getContext("2d"), W, H, layers, false);
  drawFinal(); // restore preview text boxes (drawText updates hit boxes)
  return out;
}

/* ---------- Save window: sizes for WhatsApp / Instagram ---------- */
const SIZES = [
  { id: "original", label: "Actual size",            sub: "Full resolution" },
  { id: "whatsapp", label: "WhatsApp Status",        w: 1080, h: 1920 },
  { id: "igport",   label: "Instagram Portrait",     w: 1080, h: 1350 },
  { id: "igsquare", label: "Instagram Square",       w: 1080, h: 1080 },
  { id: "igreel",   label: "Instagram Reel / Story", w: 1080, h: 1920 },
];
const save = {
  full: null,              // full-resolution edited canvas
  size: "original",
  fit: "crop",
  pos: 0,                  // crop position -100..100 along the cropped axis
  focus: { x: 0.5, y: 0.4 },
  transparent: false,
  out: null,               // { blob, url, file, w, h }
};

// Where to centre a crop: the AI subject (biased to the head), else the focus point, else upper-middle.
function subjectFocus() {
  if (state.bg.mode === "bokeh" && state.bg.focus === "point") return { x: state.bg.fx, y: state.bg.fy };
  if (!state.mask) return { x: 0.5, y: 0.4 };
  const S = 96, c = makeCanvas(S, S), ctx = c.getContext("2d", { willReadFrequently: true });
  ctx.drawImage(state.mask, 0, 0, S, S);
  const d = ctx.getImageData(0, 0, S, S).data;
  let sx = 0, n = 0, top = S, bottom = 0;
  for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
    if (d[(y * S + x) * 4 + 3] > 128) { sx += x; n++; if (y < top) top = y; if (y > bottom) bottom = y; }
  }
  if (!n) return { x: 0.5, y: 0.4 };
  return { x: sx / n / S, y: (top + (bottom - top) * 0.38) / S };
}

function cropGeometry(FW, FH, w, h) {
  const scale = Math.max(w / FW, h / FH);
  const dw = FW * scale, dh = FH * scale;
  const overX = dw - w, overY = dh - h;
  const axis = overX > 1 ? "x" : overY > 1 ? "y" : null;
  return { scale, dw, dh, overX, overY, axis };
}
function posFromFocus(FW, FH, w, h) {
  const g = cropGeometry(FW, FH, w, h);
  if (g.axis === "x") return clamp(((save.focus.x * g.dw - w / 2) / g.overX) * 200 - 100, -100, 100);
  if (g.axis === "y") return clamp(((save.focus.y * g.dh - h / 2) / g.overY) * 200 - 100, -100, 100);
  return 0;
}

function renderSized() {
  const full = save.full, FW = full.width, FH = full.height;
  const size = SIZES.find((s) => s.id === save.size);
  if (!size.w) return full;
  const { w, h } = size;
  const c = makeCanvas(w, h), ctx = c.getContext("2d");
  ctx.imageSmoothingQuality = "high";
  if (save.fit === "crop") {
    const g = cropGeometry(FW, FH, w, h);
    const t = (save.pos + 100) / 200;
    ctx.drawImage(full, -g.overX * t, -g.overY * t, g.dw, g.dh);
  } else {
    if (!save.transparent) {
      // Blurred background: shrink a lot, then stretch back up (works on every browser).
      const g = cropGeometry(FW, FH, w, h);
      const tiny = makeCanvas(Math.max(1, Math.round(w / 28)), Math.max(1, Math.round(h / 28)));
      const tctx = tiny.getContext("2d");
      tctx.imageSmoothingQuality = "high";
      tctx.drawImage(full, -g.overX / 2 / 28, -g.overY / 2 / 28, g.dw / 28, g.dh / 28);
      ctx.drawImage(tiny, 0, 0, w, h);
      ctx.fillStyle = "rgba(0,0,0,.18)";
      ctx.fillRect(0, 0, w, h);
    }
    const s = Math.min(w / FW, h / FH), dw = FW * s, dh = FH * s;
    ctx.shadowColor = "rgba(0,0,0,.35)"; ctx.shadowBlur = w * 0.03;
    ctx.drawImage(full, (w - dw) / 2, (h - dh) / 2, dw, dh);
  }
  return c;
}

const posSlider = makeSlider($("#posBox"), { key: "pos", label: "Crop position", min: -100, max: 100, def: 0 },
  () => Math.round(save.pos), (v) => { save.pos = v; queueSaveRender(); });

function updateSaveUI() {
  const FW = save.full.width, FH = save.full.height;
  const box = $("#sizeList");
  box.innerHTML = "";
  for (const s of SIZES) {
    const w = s.w || FW, h = s.h || FH;
    const k = 26 / Math.max(w, h);
    const b = document.createElement("button");
    b.className = "size-opt" + (s.id === save.size ? " active" : "");
    b.innerHTML = `<span class="shape" style="width:${Math.round(w * k)}px;height:${Math.round(h * k)}px"></span>
      <span>${s.label}<small>${w} × ${h}${s.w ? "" : " · original"}</small></span>`;
    b.addEventListener("click", () => {
      save.size = s.id;
      if (s.w) save.pos = posFromFocus(FW, FH, s.w, s.h);
      updateSaveUI(); queueSaveRender();
    });
    box.appendChild(b);
  }
  const size = SIZES.find((s) => s.id === save.size);
  const g = size.w ? cropGeometry(FW, FH, size.w, size.h) : null;
  const mismatch = g && g.axis;
  $("#fitBox").classList.toggle("hidden", !mismatch);
  $$("#fitModes button").forEach((b) => b.classList.toggle("active", b.dataset.fit === save.fit));
  $("#posBox").classList.toggle("hidden", !(mismatch && save.fit === "crop"));
  $("#posBox .slider-head span").textContent = g?.axis === "y" ? "Crop position (up ↕ down)" : "Crop position (left ↔ right)";
  posSlider();
}
$$("#fitModes button").forEach((b) => b.addEventListener("click", () => {
  save.fit = b.dataset.fit; updateSaveUI(); queueSaveRender();
}));

let saveTimer, saveJob = 0;
function queueSaveRender() {
  clearTimeout(saveTimer);
  $("#saveFileBtn").disabled = $("#shareBtn").disabled = true;
  saveTimer = setTimeout(buildSaveFile, 120);
}
async function buildSaveFile() {
  const job = ++saveJob;
  const canvas = renderSized();
  const type = save.transparent ? "image/png" : "image/jpeg";
  const blob = await new Promise((r) => canvas.toBlob(r, type, 0.93));
  if (job !== saveJob) return;              // a newer choice superseded this one
  if (!blob) { toast("Export failed — try a smaller photo", 4000); return; }
  if (save.out) URL.revokeObjectURL(save.out.url);
  const suffix = save.size === "original" ? "" : `-${save.size}`;
  const name = `${state.fileName}-lumiere${suffix}.${save.transparent ? "png" : "jpg"}`;
  save.out = { blob, url: URL.createObjectURL(blob), file: new File([blob], name, { type }), w: canvas.width, h: canvas.height };
  $("#savePreview").src = save.out.url;
  $("#saveInfo").textContent = `${canvas.width} × ${canvas.height} px · ${save.transparent ? "PNG" : "JPG"} · ${(blob.size / 1048576).toFixed(1)} MB`;
  const canShare = IS_MOBILE && !!navigator.canShare?.({ files: [save.out.file] });
  $("#shareBtn").classList.toggle("hidden", !canShare);
  $("#saveFileBtn").textContent = canShare ? "Download file" : "Download";
  $("#saveFileBtn").classList.toggle("primary", !canShare);
  $("#saveHint").textContent = canShare ? "Tap Share and choose “Save Image” to put it in your Photos."
    : IS_MOBILE ? "Tip: you can also long-press the picture to save it." : "";
  $("#saveFileBtn").disabled = $("#shareBtn").disabled = false;
}

function downloadSaved() {
  if (!save.out) return;
  const a = document.createElement("a");
  a.href = save.out.url;
  a.download = save.out.file.name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  toast("Saved ✓");
}

$("#downloadBtn").addEventListener("click", async () => {
  toast("Preparing full-resolution image…", 4000);
  await new Promise((r) => setTimeout(r, 40));
  try { save.full = await exportImage(); }
  catch (e) { console.error(e); toast("Not enough memory to export — try a smaller photo", 4000); return; }
  save.transparent = !!(state.bg.mode === "remove" && state.bg.fill === "transparent" && state.mask);
  save.focus = subjectFocus();
  const size = SIZES.find((s) => s.id === save.size);
  if (size.w) save.pos = posFromFocus(save.full.width, save.full.height, size.w, size.h);
  updateSaveUI();
  $("#saveSheet").classList.remove("hidden");
  $("#toast").classList.remove("show");
  queueSaveRender();
});

$("#shareBtn").addEventListener("click", async () => {
  try { await navigator.share({ files: [save.out.file], title: "Lumière photo" }); }
  catch (e) { if (e.name !== "AbortError") downloadSaved(); }
});
$("#saveFileBtn").addEventListener("click", downloadSaved);
const closeSheet = () => $("#saveSheet").classList.add("hidden");
$("#closeSheetBtn").addEventListener("click", closeSheet);
$("#saveSheet").addEventListener("click", (e) => { if (e.target.id === "saveSheet") closeSheet(); });
document.addEventListener("keydown", (e) => { if (e.key === "Escape") closeSheet(); });
