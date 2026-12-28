// music bars and pictures sampled onto the keys, for live lighting
import type { KeyDef } from './types';

export type Rgb = [number, number, number];
export type Frame = Record<number, Rgb>;

const COLUMNS = 16;
const ROWS = 6;

export interface KeyCell {
  code: number;
  /** band (0 = bass) and row (0 = bottom) */
  col: number;
  row: number;
  /** key rect in 0..1 of the whole board */
  u0: number; v0: number; u1: number; v1: number;
}

export function keyCells(keys: KeyDef[]): KeyCell[] {
  const x0 = Math.min(...keys.map((k) => k.x)), x1 = Math.max(...keys.map((k) => k.x + k.w));
  const y0 = Math.min(...keys.map((k) => k.y)), y1 = Math.max(...keys.map((k) => k.y + k.h));
  const cx = (k: KeyDef): number => k.x + k.w / 2, cy = (k: KeyDef): number => k.y + k.h / 2;
  const cx0 = Math.min(...keys.map(cx)), cx1 = Math.max(...keys.map(cx));
  const cy0 = Math.min(...keys.map(cy)), cy1 = Math.max(...keys.map(cy));
  return keys.map((k) => ({
    code: k.code,
    col: Math.min(COLUMNS - 1, Math.floor(((cx(k) - cx0) / (cx1 - cx0 || 1)) * COLUMNS)),
    row: ROWS - 1 - Math.round(((cy(k) - cy0) / (cy1 - cy0 || 1)) * (ROWS - 1)),
    u0: (k.x - x0) / (x1 - x0), v0: (k.y - y0) / (y1 - y0), u1: (k.x + k.w - x0) / (x1 - x0), v1: (k.y + k.h - y0) / (y1 - y0),
  }));
}

export const BAR_COLUMNS = COLUMNS;

// same order as in the official driver
export const RHYTHM_SCHEMES = ['traffic', 'rainbow', 'rainbowRev', 'gradient', 'cycle', 'white', 'red', 'orange', 'yellow', 'green', 'blue', 'ambient'] as const;
export type RhythmScheme = (typeof RHYTHM_SCHEMES)[number];

// official driver's list, without off
export const BACKGROUNDS: Rgb[] = [[255, 255, 255], [255, 0, 0], [255, 110, 0], [255, 200, 0], [0, 255, 0], [0, 230, 255], [0, 60, 255], [150, 0, 255]];

const SOLID: Partial<Record<RhythmScheme, Rgb>> = { white: [255, 255, 255], red: [255, 0, 0], orange: [255, 110, 0], yellow: [255, 200, 0], green: [0, 255, 0], blue: [0, 60, 255] };

export function hsv(h: number, s = 1, v = 1): Rgb {
  const f = (n: number): number => { const k = (n + h / 60) % 6; return v - v * s * Math.max(0, Math.min(k, 4 - k, 1)); };
  return [Math.round(f(5) * 255), Math.round(f(3) * 255), Math.round(f(1) * 255)];
}

const scale = (c: Rgb, x: number): Rgb => [Math.round(c[0] * x), Math.round(c[1] * x), Math.round(c[2] * x)];

export interface BarOptions {
  scheme: RhythmScheme;
  /** seconds, for 'cycle' */
  time: number;
  background: Rgb | null;
  /** 0..1 */
  backgroundBrightness: number;
}

export function renderBars(cells: KeyCell[], levels: number[], o: BarOptions): Frame {
  const out: Frame = {};
  const bg: Rgb = o.background ? scale(o.background, o.backgroundBrightness) : [0, 0, 0];
  const cycle = hsv((o.time * 36) % 360); // one turn every 10 s
  if (o.scheme === 'ambient') {
    // whole board pulses with the volume
    const loud = levels.reduce((a, b) => a + b, 0) / Math.max(1, levels.length);
    for (const c of cells) out[c.code] = scale(cycle, Math.min(1, loud * 1.6));
    return out;
  }
  for (const c of cells) {
    const height = Math.round(Math.max(0, Math.min(1, levels[c.col] ?? 0)) * ROWS);
    if (c.row >= height) { out[c.code] = bg; continue; }
    switch (o.scheme) {
      case 'traffic': out[c.code] = c.row >= ROWS - 1 ? [255, 0, 0] : c.row >= ROWS - 3 ? [255, 200, 0] : [0, 255, 0]; break;
      case 'rainbow': out[c.code] = hsv((c.col / COLUMNS) * 300); break;
      case 'rainbowRev': out[c.code] = hsv(300 - (c.col / COLUMNS) * 300); break;
      case 'gradient': out[c.code] = hsv(200 + (c.row / (ROWS - 1)) * 120); break;
      case 'cycle': out[c.code] = cycle; break;
      default: out[c.code] = SOLID[o.scheme] ?? [255, 255, 255];
    }
  }
  return out;
}

/** FFT bins (0..255) to BAR_COLUMNS log bands, 60 Hz - 10 kHz, distinct bins + perceptual treble tilt. */
export function bandLevels(bins: ArrayLike<number>, sampleRate: number, gain: number, out: number[] = new Array<number>(COLUMNS).fill(0)): number[] {
  const n = bins.length;
  if (!n) { out.fill(0); return out; }
  const hzPerBin = sampleRate / 2 / n;
  const lo = 60, hi = 10000;
  let prevEnd = 0;
  for (let b = 0; b < COLUMNS; b++) {
    const f0 = lo * (hi / lo) ** (b / COLUMNS), f1 = lo * (hi / lo) ** ((b + 1) / COLUMNS);
    const i0 = Math.min(n - 1, Math.max(prevEnd + 1, Math.floor(f0 / hzPerBin)));
    const i1 = Math.min(n - 1, Math.max(i0, Math.ceil(f1 / hzPerBin) - 1));
    prevEnd = i1;
    let peak = 0;
    for (let i = i0; i <= i1; i++) {
      if (bins[i] > peak) peak = bins[i];
    }
    const t = b / (COLUMNS - 1);
    const tilt = 0.85 + t * 1.75; // 0.85x bass -> 2.60x treble
    const shaped = Math.pow(peak / 255, 1.2) * tilt * gain;
    out[b] = Math.max(0, Math.min(1, shaped));
  }
  return out;
}

/** bars jump up and fall slowly */
export function settle(prev: number[], next: number[], fall = 0.07): number[] {
  return next.map((v, i) => Math.max(v, (prev[i] ?? 0) - fall));
}

/** average colour per key */
export function sampleKeys(cells: KeyCell[], rgba: ArrayLike<number>, w: number, h: number, brightness = 1): Frame {
  const out: Frame = {};
  for (const c of cells) {
    const xa = Math.max(0, Math.floor(c.u0 * w)), xb = Math.min(w, Math.max(xa + 1, Math.ceil(c.u1 * w)));
    const ya = Math.max(0, Math.floor(c.v0 * h)), yb = Math.min(h, Math.max(ya + 1, Math.ceil(c.v1 * h)));
    let r = 0, g = 0, b = 0, n = 0;
    for (let y = ya; y < yb; y++) for (let x = xa; x < xb; x++) { const i = (y * w + x) * 4; r += rgba[i]; g += rgba[i + 1]; b += rgba[i + 2]; n++; }
    out[c.code] = n ? [Math.round((r / n) * brightness), Math.round((g / n) * brightness), Math.round((b / n) * brightness)] : [0, 0, 0];
  }
  return out;
}

export interface CompositorOptions {
  rainSpeed?: number;
  rainColor?: Rgb;
  bgEnabled?: boolean;
  bgColor?: Rgb;
  rippleColor?: Rgb;
  audioMode?: 'rainbow' | 'solid';
  audioColor?: Rgb;
  audioGain?: number;
  noiseGate?: number;
}

export interface ThreeLayerCompositor {
  triggerBurst(code: number, now?: number): void;
  render(now: number, rawBands: number[]): Frame;
  renderFlat(now: number, rawBands: number[], out: Uint8Array): void;
}

interface KeyGridNode {
  code: number;
  cx: number;
  cy: number;
  col: number;
  row: number;
}

interface RippleTarget {
  code: number;
  dist: number;
}

interface RainDrop {
  colIdx: number;
  x: number;
  y: number;
  speedPx: number;
  tailPx: number;
  waitSec: number;
}

interface RippleWave {
  targets: RippleTarget[];
  t0: number;
}

const RIPPLE_MS = 460;
const RIPPLE_ATTACK_MS = 16;
const RIPPLE_ORIGIN_FADE_MS = 100;
const AUDIO_TRIGGER_DELAY_MS = 400;
const AUDIO_HOLD_MS = 1200;

const lerpRgb = (a: Rgb, b: Rgb, t: number): Rgb => [
  Math.round(a[0] + (b[0] - a[0]) * t),
  Math.round(a[1] + (b[1] - a[1]) * t),
  Math.round(a[2] + (b[2] - a[2]) * t),
];

/**
 * Low-latency 3-layer live RGB compositor:
 * 1. Base: vertical rain drops snapped to physical (x, y) key columns (paused during active audio).
 * 2. Audio: exclusive multi-band FFT spectrum (rainbow gradient or custom colour) with 1.2s release delay.
 * 3. Reactive: tight traveling circular ring ripple from pressed key's physical (x, y) position.
 */
export function createThreeLayerCompositor(keys: KeyDef[], opts: CompositorOptions = {}): ThreeLayerCompositor {
  const keyCx = (k: KeyDef): number => k.x + k.w / 2;
  const keyCy = (k: KeyDef): number => k.y + k.h / 2;
  const cx0 = keys.length ? Math.min(...keys.map(keyCx)) : 0;
  const cx1 = keys.length ? Math.max(...keys.map(keyCx)) : 1;
  const cy0 = keys.length ? Math.min(...keys.map(keyCy)) : 0;
  const cy1 = keys.length ? Math.max(...keys.map(keyCy)) : 1;

  // Physical key-unit pitch in layout coordinates (~35-39 px on F75 / S75 Pro)
  const heights = keys.map((k) => k.h).sort((a, b) => a - b);
  const medianH = heights.length ? heights[Math.floor(heights.length / 2)] : 28;
  const keyUnit = Math.max(16, medianH * 1.32);

  const nodes: KeyGridNode[] = keys.map((k) => {
    const cx = keyCx(k), cy = keyCy(k);
    const nx = (cx - cx0) / (cx1 - cx0 || 1);
    const ny = (cy - cy0) / (cy1 - cy0 || 1);
    return {
      code: k.code,
      cx,
      cy,
      col: Math.min(COLUMNS - 1, Math.floor(nx * COLUMNS)),
      row: ROWS - 1 - Math.round(ny * (ROWS - 1)),
    };
  });

  // Tight traveling circular ring ripple (~2.8 key units max radius, ~0.45 key units band width)
  const maxRadius = keyUnit * 2.8;
  const bandWidth = keyUnit * 0.45;
  const cutoffRadius = maxRadius + bandWidth * 2.5;

  const rippleMap = new Map<number, RippleTarget[]>();
  for (let i = 0; i < keys.length; i++) {
    const ki = keys[i];
    const ix = keyCx(ki), iy = keyCy(ki);
    const targets: RippleTarget[] = [];
    for (let j = 0; j < keys.length; j++) {
      const kj = keys[j];
      const d = Math.hypot(keyCx(kj) - ix, keyCy(kj) - iy);
      if (d <= cutoffRadius) targets.push({ code: kj.code, dist: d });
    }
    targets.sort((a, b) => a.dist - b.dist);
    rippleMap.set(ki.code, targets);
  }

  // Fixed physical column X-coordinates snapped from actual key positions
  const colHalfW = keyUnit * 0.45;
  const sortedX = nodes.map((n) => n.cx).sort((a, b) => a - b);
  const colXs: number[] = [];
  for (const x of sortedX) {
    if (!colXs.length || x - colXs[colXs.length - 1] > keyUnit * 0.72) colXs.push(x);
  }
  if (!colXs.length) colXs.push((cx0 + cx1) / 2);

  let seed = 1337;
  const rand = (): number => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };

  const dropCount = Math.min(11, Math.max(1, colXs.length));
  const drops: RainDrop[] = [];
  const pickFreeCol = (exclude?: RainDrop): number => {
    const used = new Set(drops.filter((d) => d !== exclude).map((d) => d.colIdx));
    const free: number[] = [];
    for (let i = 0; i < colXs.length; i++) if (!used.has(i)) free.push(i);
    if (free.length) return free[Math.floor(rand() * free.length)];
    return Math.floor(rand() * colXs.length);
  };

  const boardH = Math.max(keyUnit, cy1 - cy0);
  for (let i = 0; i < dropCount; i++) {
    const colIdx = pickFreeCol();
    drops.push({
      colIdx,
      x: colXs[colIdx],
      y: cy0 - keyUnit * 0.4 + (i / dropCount) * boardH,
      speedPx: keyUnit * (4.2 + rand() * 3.4),
      tailPx: keyUnit * (1.4 + rand() * 1.1),
      waitSec: 0,
    });
  }

  const ripples: RippleWave[] = [];
  const levels = new Float32Array(COLUMNS);
  const rippleWeights = new Map<number, number>();
  let audioActive = false;
  let audioBlend = 0;
  let audioAboveSince: number | null = null;
  let lastAudioAt = -Infinity;
  let lastNow: number | null = null;
  let cycleHue = 195;

  const rainSpeed = opts.rainSpeed ?? 1;
  const rainColor: Rgb = opts.rainColor ?? [35, 165, 255];
  const headColor: Rgb = lerpRgb(rainColor, [225, 248, 255], 0.55);
  const bedColor: Rgb = opts.bgEnabled ? (opts.bgColor ?? [8, 18, 40]) : [0, 0, 0];
  const rippleColor: Rgb = opts.rippleColor ?? [255, 255, 255];
  const audioMode = opts.audioMode ?? 'rainbow';
  const audioColor: Rgb = opts.audioColor ?? [0, 230, 255];
  const audioGain = (opts.audioGain ?? 100) / 100;
  const gate = (opts.noiseGate ?? 18) / 100;

  const stepAndCompose = (now: number, rawBands: number[], write: (idx: number, code: number, r: number, g: number, b: number) => void): void => {
    // Clamp dt <= 50ms so spikes never freeze or jump drops
    const dt = lastNow !== null ? Math.min(0.05, Math.max(0.001, (now - lastNow) / 1000)) : 0.02;
    lastNow = now;

    // Advance global Spectrum Cycle hue (~22 deg/sec)
    cycleHue = (cycleHue + 22 * dt) % 360;
    const activeAudioRgb: Rgb = audioMode === 'solid' ? audioColor : hsv(cycleHue, 1, 1);

    // Frame-rate-independent asymmetric smoothing (20ms fast attack, 190ms smooth decay)
    const attackAlpha = 1 - Math.exp(-dt / 0.020);
    const decayAlpha = 1 - Math.exp(-dt / 0.190);
    let peak = 0;
    for (let b = 0; b < COLUMNS; b++) {
      const raw = rawBands[b] ?? 0;
      const gated = raw <= gate ? 0 : Math.min(1, ((raw - gate) / (1 - gate)) * audioGain);
      if (gated > peak) peak = gated;
      const cur = levels[b];
      levels[b] = cur + (gated - cur) * (gated > cur ? attackAlpha : decayAlpha);
    }

    if (peak > 0.02) {
      lastAudioAt = now;
      if (audioAboveSince === null) audioAboveSince = now;
      if (now - audioAboveSince >= AUDIO_TRIGGER_DELAY_MS) audioActive = true;
    } else {
      audioAboveSince = null;
      if (audioActive && now - lastAudioAt > AUDIO_HOLD_MS) {
        audioActive = false;
      }
    }

    if (audioActive) audioBlend = Math.min(1, audioBlend + dt * 14);
    else audioBlend = Math.max(0, audioBlend - dt * 2.5);

    // Advance rain drops monotonically down fixed physical columns (paused while exclusive audio is active)
    if (audioBlend < 0.99) {
      for (const d of drops) {
        if (d.waitSec > 0) {
          d.waitSec -= dt;
          continue;
        }
        d.y += d.speedPx * rainSpeed * dt;
        if (d.y - d.tailPx > cy1 + keyUnit * 0.4) {
          d.colIdx = pickFreeCol(d);
          d.x = colXs[d.colIdx];
          d.y = cy0 - keyUnit * 0.5;
          d.speedPx = keyUnit * (4.2 + rand() * 3.4);
          d.tailPx = keyUnit * (1.4 + rand() * 1.1);
          d.waitSec = rand() * 0.3;
        }
      }
    }

    const bass = (levels[0] + levels[1] + levels[2]) / 3;

    // Accumulate tight traveling circular ring ripples (origin decays to 0 before edge)
    rippleWeights.clear();
    while (ripples.length && now - ripples[0].t0 > RIPPLE_MS) ripples.shift();
    for (const r of ripples) {
      const age = now - r.t0;
      if (age < 0 || age > RIPPLE_MS) continue;
      const progress = age / RIPPLE_MS;
      const waveRadius = progress * maxRadius;
      const attack = age < RIPPLE_ATTACK_MS ? age / RIPPLE_ATTACK_MS : 1;
      const env = attack * Math.pow(1 - progress, 0.85);
      const originFade = Math.max(0, 1 - age / RIPPLE_ORIGIN_FADE_MS);
      for (const t of r.targets) {
        const x = (t.dist - waveRadius) / bandWidth;
        const ring = Math.exp(-(x * x));
        const fade = t.dist < keyUnit * 0.6 ? originFade : 1;
        const w = ring * env * fade;
        if (w > 0.01) {
          const prev = rippleWeights.get(t.code) ?? 0;
          if (w > prev) rippleWeights.set(t.code, w);
        }
      }
    }

    // Composite Rain / Exclusive Spectrum Cycle Audio + Key Ripple per key
    for (let idx = 0; idx < nodes.length; idx++) {
      const n = nodes[idx];
      let rgb: Rgb = bedColor;

      // Layer 1: Rain (suppressed when exclusive audio is active)
      if (audioBlend < 0.99) {
        let rainInt = 0;
        let headInt = 0;
        for (const d of drops) {
          if (d.waitSec > 0 || Math.abs(n.cx - d.x) > colHalfW) continue;
          const dy = d.y - n.cy;
          if (dy < -keyUnit * 0.35 || dy > d.tailPx) continue;
          const v = dy < 0 ? Math.max(0, 1 + dy / (keyUnit * 0.35)) * 0.85 : Math.pow(1 - dy / d.tailPx, 2.2);
          if (v > rainInt) rainInt = v;
          if (dy >= -keyUnit * 0.25 && dy <= keyUnit * 0.45) headInt = Math.max(headInt, v);
        }
        if (rainInt > 0.01) {
          rgb = lerpRgb(bedColor, lerpRgb(rainColor, headColor, headInt), Math.min(1, rainInt));
        }
      }

      // Layer 2: Exclusive Spectrum Cycle Audio with sub-row fractional interpolation
      if (audioBlend > 0.01) {
        const h = levels[n.col] * ROWS;
        const fullRows = Math.floor(h);
        const fill = n.row < fullRows ? 1 : n.row === fullRows ? h - fullRows : 0;
        let audioRgb: Rgb = bedColor;
        if (fill > 0.01) {
          audioRgb = lerpRgb(bedColor, activeAudioRgb, fill);
        } else if (bass > 0.05) {
          audioRgb = scale(bedColor, 1 + bass * 0.45);
        }
        rgb = audioBlend >= 0.99 ? audioRgb : lerpRgb(rgb, audioRgb, audioBlend);
      }

      // Layer 3: Traveling Key Ripple
      const rw = rippleWeights.get(n.code);
      if (rw && rw > 0.01) {
        rgb = lerpRgb(rgb, rippleColor, Math.min(1, rw));
      }

      write(idx, n.code, Math.min(255, rgb[0]), Math.min(255, rgb[1]), Math.min(255, rgb[2]));
    }
  };

  return {
    triggerBurst(code: number, now = performance.now()): void {
      const targets = rippleMap.get(code);
      if (!targets) return;
      ripples.push({ targets, t0: now });
      if (ripples.length > 16) ripples.shift();
    },

    render(now: number, rawBands: number[]): Frame {
      const out: Frame = {};
      stepAndCompose(now, rawBands, (_idx, code, r, g, b) => { out[code] = [r, g, b]; });
      return out;
    },

    renderFlat(now: number, rawBands: number[], out: Uint8Array): void {
      stepAndCompose(now, rawBands, (idx, _code, r, g, b) => {
        const o = idx * 3;
        out[o] = r;
        out[o + 1] = g;
        out[o + 2] = b;
      });
    },
  };
}
