// System audio (loopback) as frequency levels for the music rhythm. Shared, only runs while needed.
import { BAR_COLUMNS, bandLevels } from '@shared/liveLighting';

let users = 0;
let stream: MediaStream | null = null;
let ctx: AudioContext | null = null;
let analyser: AnalyserNode | null = null;
let bins: Uint8Array<ArrayBuffer> | null = null;
let starting: Promise<boolean> | null = null;

let loggedReadErr = false;

async function open(): Promise<boolean> {
  try {
    const raw = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: true });
    for (const t of raw.getVideoTracks()) {
      t.enabled = false;
      t.stop();
      raw.removeTrack(t);
    }
    const audioTracks = raw.getAudioTracks();
    if (!audioTracks.length) throw new Error('no system audio');
    stream = new MediaStream(audioTracks);
    ctx = new AudioContext();
    analyser = ctx.createAnalyser();
    analyser.fftSize = 1024;
    analyser.smoothingTimeConstant = 0;
    analyser.minDecibels = -78;
    analyser.maxDecibels = -16;
    ctx.createMediaStreamSource(stream).connect(analyser);
    bins = new Uint8Array(analyser.frequencyBinCount);
    loggedReadErr = false;
    return true;
  } catch (e) {
    const err = e as Error;
    window.aula.addLog(`system audio: ${err.name ? `${err.name}: ` : ''}${err.message}`);
    close();
    return false;
  }
}

function close(): void {
  for (const t of stream?.getTracks() ?? []) t.stop();
  void ctx?.close();
  stream = null; ctx = null; analyser = null; bins = null;
}

/** false if there is no system audio */
export function acquireAudio(): Promise<boolean> {
  users++;
  if (analyser) return Promise.resolve(true);
  starting ??= open().finally(() => { starting = null; });
  return starting;
}

export function releaseAudio(): void {
  users = Math.max(0, users - 1);
  if (!users) close();
}

const levelsBuf = new Array<number>(BAR_COLUMNS).fill(0);
const emptyBins: number[] = [];

export function audioLevels(gain: number): number[] {
  if (!analyser || !bins || !ctx) return bandLevels(emptyBins, 48000, gain, levelsBuf);
  try {
    if (ctx.state === 'suspended') void ctx.resume().catch(() => undefined);
    analyser.getByteFrequencyData(bins);
    return bandLevels(bins, ctx.sampleRate, gain, levelsBuf);
  } catch (e) {
    if (!loggedReadErr) {
      loggedReadErr = true;
      window.aula.addLog(`audio read error: ${(e as Error).message}`);
    }
    return bandLevels(emptyBins, 48000, gain, levelsBuf);
  }
}

if (import.meta.hot) {
  import.meta.hot.dispose(() => {
    users = 0;
    close();
  });
}
