// Streams live frames (setLiveLight, op 0x20) to a keyboard, one loop per keyboard. Frames also go to
// store.liveLight for the keyboard picture since the LED read-back pauses while we write.
import { modelById } from '@shared/models';
import { BACKGROUNDS, BAR_COLUMNS, RHYTHM_SCHEMES, createThreeLayerCompositor, keyCells, renderBars, sampleKeys, settle, type Frame } from '@shared/liveLighting';
import { hidFromDomCode, hidFromVkCode } from '@shared/keycodes';
import type { KeyAnimation, KeyDef, LiveCompositorEffect, MusicEffect } from '@shared/types';
import { audioLevels } from './audio';
import { decodeImage, drawInto } from './media';
import { useStore } from './store';

const MIN_FRAME_GAP_MS = 55; // ~18 fps max so F75 Pro Max MCU (with TFT screen) is never flooded
const BREATH_MS = 15; // minimum breathing room after each completed HID write
const BUSY_COOLDOWN_MS = 100; // short cooldown when keyboard reports busy/lock/timeout
const REFUSAL_COOLDOWN_MS = 150; // cooldown when keyboard returns live frame refused or stalls >400ms
const STALL_WARN_MS = 150;
const STALL_COOLDOWN_MS = 400;
const DIFF_THRESHOLD = 0; // skip USB HID send when rendered buffer is identical to last sent frame
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

export type SourceFrame = Frame | Uint8Array;
export type Source = ((now: number) => SourceFrame) & { cleanup?: () => void; noStoreUpdate?: boolean };

interface Loop {
  stop: boolean;
  done: Promise<void>;
  cleanup?: () => void;
  isSending: boolean;
  pendingWake: boolean;
  lastSentBuf: Uint8Array | null;
  lastWriteEnd: number;
  nextTimer?: ReturnType<typeof setTimeout>;
}
const loops = new Map<string, Loop>();
const loopSources = new Map<string, Source>();
const loopDoneResolvers = new Map<string, () => void>();
const burstHandlers = new Map<string, (code: number) => void>();

export function triggerLiveBurst(modelId: string, code: number): void {
  burstHandlers.get(modelId)?.(code);
}

function wakeLoop(modelId: string): void {
  const loop = loops.get(modelId);
  if (!loop || loop.stop) return;
  if (loop.isSending) {
    loop.pendingWake = true;
    return;
  }
  const src = loopSources.get(modelId);
  if (!src) return;
  if (loop.nextTimer) {
    clearTimeout(loop.nextTimer);
    loop.nextTimer = undefined;
  }
  const sinceEnd = performance.now() - loop.lastWriteEnd;
  const delay = sinceEnd >= BREATH_MS ? 0 : BREATH_MS - sinceEnd;
  scheduleNext(modelId, loop, src, delay);
}

function isDirty(next: Uint8Array, prev: Uint8Array | null): boolean {
  if (!prev || prev.length !== next.length) return true;
  for (let i = 0; i < next.length; i++) {
    if (Math.abs(next[i] - prev[i]) > DIFF_THRESHOLD) return true;
  }
  return false;
}

function scheduleNext(modelId: string, loop: Loop, source: Source, delayMs: number): void {
  if (loop.stop) return;
  if (loop.nextTimer) clearTimeout(loop.nextTimer);
  loop.nextTimer = setTimeout(() => {
    loop.nextTimer = undefined;
    if (!loop.stop) void stepAndSchedule(modelId, loop, source);
  }, Math.max(0, delayMs));
}

let refusalStreak = 0;
let lastRefusalLogAt = 0;
let lastReinitAt = 0;

async function stepAndSchedule(modelId: string, loop: Loop, source: Source): Promise<void> {
  if (loop.stop || loop.isSending) return;
  const dev = useStore.getState().deviceFor(modelId);
  if (!dev || dev.link !== 'usb') {
    scheduleNext(modelId, loop, source, 400);
    return;
  }

  const t0 = performance.now();
  let frame: SourceFrame;
  try {
    frame = source(t0);
  } catch (e) {
    console.warn(`[liveEngine] frame error (${modelId}):`, e);
    scheduleNext(modelId, loop, source, MIN_FRAME_GAP_MS);
    return;
  }
  const renderMs = performance.now() - t0;
  if (renderMs > STALL_WARN_MS) console.warn(`[liveEngine] renderMs stall (${modelId}): ${Math.round(renderMs)}ms`);

  if (frame instanceof Uint8Array && !isDirty(frame, loop.lastSentBuf)) {
    scheduleNext(modelId, loop, source, MIN_FRAME_GAP_MS);
    return;
  }

  loop.isSending = true;
  loop.pendingWake = false;
  const w0 = performance.now();
  let nextDelay = MIN_FRAME_GAP_MS;

  try {
    const res = await window.aula.call<boolean | { ok: boolean; refused?: boolean }>(dev.key, 'setLiveLight', frame);
    const hidWriteMs = performance.now() - w0;
    if (hidWriteMs > STALL_WARN_MS) console.warn(`[liveEngine] hidWriteMs stall (${modelId}): ${Math.round(hidWriteMs)}ms`);

    const refused = typeof res === 'object' && res !== null && !!res.refused;
    const taken = res === true || (typeof res === 'object' && res !== null && res.ok);

    if (refused) {
      loop.pendingWake = false;
      refusalStreak++;
      if (refusalStreak === 1 || Date.now() - lastRefusalLogAt > 5000) {
        lastRefusalLogAt = Date.now();
        window.aula.addLog(`live frame refused (${modelId}, #${refusalStreak})`);
      }
      if (refusalStreak >= 3 && Date.now() - lastReinitAt > 2000) {
        refusalStreak = 0;
        lastReinitAt = Date.now();
        window.aula.addLog(`live lighting re-init (${modelId}) after consecutive refusals`);
        await window.aula.call(dev.key, 'setUserLight', {}, 5).catch(() => undefined);
      }
      nextDelay = REFUSAL_COOLDOWN_MS;
    } else {
      refusalStreak = 0;
      if (taken && frame instanceof Uint8Array) {
        if (!loop.lastSentBuf || loop.lastSentBuf.length !== frame.length) {
          loop.lastSentBuf = new Uint8Array(frame);
        } else {
          loop.lastSentBuf.set(frame);
        }
      }
      if (taken && !source.noStoreUpdate && !document.hidden && !(frame instanceof Uint8Array)) {
        useStore.setState((s) => ({ liveLight: { ...s.liveLight, [modelId]: { colors: frame, at: Date.now() } } }));
      }
      if (hidWriteMs > STALL_COOLDOWN_MS) {
        loop.pendingWake = false;
        nextDelay = REFUSAL_COOLDOWN_MS;
      } else if (!taken) {
        loop.pendingWake = false;
        nextDelay = BUSY_COOLDOWN_MS;
      } else {
        const elapsed = performance.now() - t0;
        nextDelay = loop.pendingWake ? BREATH_MS : Math.max(BREATH_MS, MIN_FRAME_GAP_MS - elapsed);
      }
    }
  } catch (e) {
    loop.pendingWake = false;
    const msg = (e as Error).message ?? String(e);
    if (/live frame refused/i.test(msg)) {
      refusalStreak++;
      if (refusalStreak === 1 || Date.now() - lastRefusalLogAt > 5000) {
        lastRefusalLogAt = Date.now();
        window.aula.addLog(`live frame refused (${modelId}, #${refusalStreak}): ${msg}`);
      }
      if (refusalStreak >= 3 && Date.now() - lastReinitAt > 2000) {
        refusalStreak = 0;
        lastReinitAt = Date.now();
        window.aula.addLog(`live lighting re-init (${modelId}) after consecutive refusals`);
        await window.aula.call(dev.key, 'setUserLight', {}, 5).catch(() => undefined);
      }
      nextDelay = REFUSAL_COOLDOWN_MS;
    } else {
      if (Date.now() - lastRefusalLogAt > 5000) {
        lastRefusalLogAt = Date.now();
        window.aula.addLog(`live HID write error (${modelId}): ${msg}`);
      }
      nextDelay = REFUSAL_COOLDOWN_MS;
    }
  } finally {
    loop.lastWriteEnd = performance.now();
    loop.isSending = false;
  }

  if (!loop.stop) scheduleNext(modelId, loop, source, nextDelay);
}

export function startLive(modelId: string, source: Source): void {
  const prev = loops.get(modelId);
  if (prev) {
    prev.stop = true;
    if (prev.nextTimer) clearTimeout(prev.nextTimer);
    prev.cleanup?.();
  }
  let resolveDone!: () => void;
  const done = new Promise<void>((r) => { resolveDone = r; });
  const loop: Loop = {
    stop: false,
    done,
    cleanup: source.cleanup,
    isSending: false,
    pendingWake: false,
    lastSentBuf: null,
    lastWriteEnd: 0,
  };
  loopSources.set(modelId, source);
  loops.set(modelId, loop);
  loopDoneResolvers.set(modelId, resolveDone);
  window.aula.setLiveStreaming(true);

  scheduleNext(modelId, loop, source, 0);
}

export async function stopLive(modelId: string): Promise<void> {
  const loop = loops.get(modelId);
  if (!loop) return;
  loop.stop = true;
  if (loop.nextTimer) clearTimeout(loop.nextTimer);
  loop.nextTimer = undefined;
  loop.cleanup?.();
  loops.delete(modelId);
  loopSources.delete(modelId);
  loopDoneResolvers.get(modelId)?.();
  loopDoneResolvers.delete(modelId);
  if (!loops.size) window.aula.setLiveStreaming(false);
  await loop.done;
}

const keysOf = (modelId: string): KeyDef[] => (modelById(modelId)?.layout ?? []) as KeyDef[];

let isMediaPlaying = false;
export function setMediaPlayingState(playing: boolean): void { isMediaPlaying = playing; }
const emptyBands = new Array<number>(BAR_COLUMNS).fill(0);

export const COMPOSITOR_DEFAULTS: Omit<LiveCompositorEffect, 'enabled'> = {
  rainSpeed: 1,
  rainColor: [35, 165, 255],
  bgEnabled: false,
  bgColor: [8, 18, 40],
  rippleColor: [255, 255, 255],
  audioMode: 'rainbow',
  audioColor: [0, 230, 255],
  audioGain: 100,
  noiseGate: 18,
  musicOnly: true,
};

export function threeLayerSource(modelId: string, cfg: LiveCompositorEffect): Source {
  const keys = keysOf(modelId);
  const compositor = createThreeLayerCompositor(keys, {
    rainSpeed: cfg.rainSpeed ?? COMPOSITOR_DEFAULTS.rainSpeed,
    rainColor: cfg.rainColor ?? COMPOSITOR_DEFAULTS.rainColor,
    bgEnabled: cfg.bgEnabled ?? COMPOSITOR_DEFAULTS.bgEnabled,
    bgColor: cfg.bgColor ?? COMPOSITOR_DEFAULTS.bgColor,
    rippleColor: cfg.rippleColor ?? COMPOSITOR_DEFAULTS.rippleColor,
    audioMode: cfg.audioMode ?? COMPOSITOR_DEFAULTS.audioMode,
    audioColor: cfg.audioColor ?? COMPOSITOR_DEFAULTS.audioColor,
    audioGain: cfg.audioGain ?? COMPOSITOR_DEFAULTS.audioGain,
    noiseGate: cfg.noiseGate ?? COMPOSITOR_DEFAULTS.noiseGate,
  });
  const flatBuf = new Uint8Array(keys.length * 3);

  const lastHit = new Map<number, number>();
  let loggedHookErr = false;
  const fire = (hid: number): void => {
    try {
      const now = performance.now();
      const prev = lastHit.get(hid) ?? -Infinity;
      if (now - prev < 20) return;
      lastHit.set(hid, now);
      compositor.triggerBurst(hid, now);
      wakeLoop(modelId);
    } catch (e) {
      if (!loggedHookErr) {
        loggedHookErr = true;
        window.aula.addLog(`live ripple trigger error (${modelId}): ${(e as Error).message}`);
      }
    }
  };

  const onKeyDown = (e: KeyboardEvent): void => {
    try {
      if (e.repeat) return;
      const hid = hidFromDomCode(e.code);
      if (hid !== undefined) fire(hid);
    } catch (err) {
      if (!loggedHookErr) {
        loggedHookErr = true;
        window.aula.addLog(`live keydown error (${modelId}): ${(err as Error).message}`);
      }
    }
  };

  window.addEventListener('keydown', onKeyDown, true);
  const offGlobal = window.aula.onKeyPress((vk) => {
    try {
      const hid = hidFromVkCode(vk);
      if (hid !== undefined) fire(hid);
    } catch (err) {
      if (!loggedHookErr) {
        loggedHookErr = true;
        window.aula.addLog(`live global key error (${modelId}): ${(err as Error).message}`);
      }
    }
  });
  window.aula.setKeyWatch(true);
  burstHandlers.set(modelId, fire);

  const musicOnly = cfg.musicOnly ?? COMPOSITOR_DEFAULTS.musicOnly ?? true;
  const fn: Source = (now) => {
    const bands = musicOnly && !isMediaPlaying ? emptyBands : audioLevels(1);
    compositor.renderFlat(now, bands, flatBuf);
    return flatBuf;
  };
  fn.noStoreUpdate = true;
  fn.cleanup = () => {
    window.removeEventListener('keydown', onKeyDown, true);
    offGlobal();
    window.aula.setKeyWatch(false);
    burstHandlers.delete(modelId);
  };
  return fn;
}

export const MUSIC_DEFAULTS = { kind: 'rhythm' as const, scheme: 4, amplitude: 50, background: -1, backgroundBrightness: 30 };

export function rhythmSource(modelId: string, m: MusicEffect): Source {
  const cells = keyCells(keysOf(modelId));
  const scheme = RHYTHM_SCHEMES[m.scheme ?? MUSIC_DEFAULTS.scheme] ?? 'cycle';
  const gain = (m.amplitude ?? MUSIC_DEFAULTS.amplitude) / 50;
  const bgIndex = m.background ?? MUSIC_DEFAULTS.background;
  const background = bgIndex >= 0 ? BACKGROUNDS[bgIndex] ?? null : null;
  const backgroundBrightness = (m.backgroundBrightness ?? MUSIC_DEFAULTS.backgroundBrightness) / 100;
  let levels: number[] = [];
  return (now) => {
    // cut the noise floor
    const raw = audioLevels(1).map((x) => Math.max(0, Math.min(1, ((x - 0.35) / 0.65) * gain)));
    levels = settle(levels, raw);
    return renderBars(cells, levels, { scheme, time: now / 1000, background, backgroundBrightness });
  };
}

interface KeyFrames { frames: Frame[]; starts: number[]; total: number }
const gifCache = new Map<string, KeyFrames>();

async function keyFrames(modelId: string, a: KeyAnimation): Promise<KeyFrames | null> {
  const id = `${modelId}|${a.libraryId}|${a.mode}|${a.brightness}`;
  const hit = gifCache.get(id);
  if (hit) return hit;
  const dataUrl = await window.aula.libraryGet(a.libraryId);
  if (!dataUrl) return null;
  const decoded = await decodeImage(dataUrl);
  const keys = keysOf(modelId);
  const cells = keyCells(keys);
  // draw at the keyboard's aspect ratio, then average per key
  const wKeys = Math.max(...keys.map((k) => k.x + k.w)) - Math.min(...keys.map((k) => k.x));
  const hKeys = Math.max(...keys.map((k) => k.y + k.h)) - Math.min(...keys.map((k) => k.y));
  const w = 192, h = Math.max(1, Math.round((w * hKeys) / wKeys));
  const ctx = new OffscreenCanvas(w, h).getContext('2d')!;
  const frames: Frame[] = [], starts: number[] = [];
  let total = 0;
  for (const f of decoded) {
    drawInto(ctx, f.bitmap, w, h, a.mode);
    frames.push(sampleKeys(cells, ctx.getImageData(0, 0, w, h).data, w, h, a.brightness / 100));
    starts.push(total);
    total += f.delayMs;
    f.bitmap.close();
  }
  const out = { frames, starts, total };
  gifCache.set(id, out);
  return out;
}

export async function animationSource(modelId: string, a: KeyAnimation): Promise<((now: number) => Frame) | null> {
    const kf = await keyFrames(modelId, a);
    if (!kf || !kf.frames.length) return null;
    const t0 = performance.now();
    const speed = a.speed > 0 ? a.speed : 1;
    return (now) => {
      if (kf.frames.length === 1) return kf.frames[0];
      // frame at this point of the loop (short ones get skipped)
      const t = (((now - t0) * speed) % kf.total + kf.total) % kf.total;
      let lo = 0, hi = kf.starts.length - 1;
      while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (kf.starts[mid] <= t) lo = mid; else hi = mid - 1; }
      return kf.frames[lo];
    };
  }

if (import.meta.hot) {
  import.meta.hot.dispose(() => {
    for (const id of [...loops.keys()]) void stopLive(id);
  });
}
