// Ambient bed for the presentation: low drone + filtered air, generated with
// WebAudio (no asset to ship). Off by default; browsers require a gesture.
let context: AudioContext | null = null;
let master: GainNode | null = null;
let nodes: AudioNode[] = [];
let on = false;

const LEVEL = 0.12;
const FADE_S = 1.6;

export const ambientSoundOn = () => on;

function build(ctx: AudioContext, out: GainNode) {
  const drone = [55, 82.4, 110.3].map((frequency, index) => {
    const osc = ctx.createOscillator();
    osc.type = index === 0 ? 'sine' : 'triangle';
    osc.frequency.value = frequency;
    const gain = ctx.createGain();
    gain.gain.value = index === 0 ? 0.5 : 0.12;
    osc.connect(gain).connect(out);
    osc.start();
    return [osc, gain];
  }).flat();
  const length = ctx.sampleRate * 4;
  const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
  const data = buffer.getChannelData(0);
  let last = 0;
  for (let i = 0; i < length; i++) { last = (last + 0.02 * (Math.random() * 2 - 1)) / 1.02; data[i] = last * 3; }
  const air = ctx.createBufferSource();
  air.buffer = buffer;
  air.loop = true;
  const filter = ctx.createBiquadFilter();
  filter.type = 'lowpass';
  filter.frequency.value = 520;
  const airGain = ctx.createGain();
  airGain.gain.value = 0.35;
  air.connect(filter).connect(airGain).connect(out);
  air.start();
  return [...drone, air, filter, airGain];
}

/** Toggles the bed; returns the new state. Must be called from a user gesture. */
export function toggleAmbientSound(): boolean {
  if (typeof window === 'undefined') return false;
  if (!context) {
    const Ctor = window.AudioContext ?? (window as unknown as {webkitAudioContext?: typeof AudioContext}).webkitAudioContext;
    if (!Ctor) return false;
    context = new Ctor();
    master = context.createGain();
    master.gain.value = 0;
    master.connect(context.destination);
    nodes = build(context, master);
  }
  on = !on;
  window.dispatchEvent(new Event('tanga:sound'));
  void context.resume();
  const now = context.currentTime;
  master!.gain.cancelScheduledValues(now);
  master!.gain.setTargetAtTime(on ? LEVEL : 0, now, FADE_S / 3);
  return on;
}

export function disposeAmbientSound() {
  nodes.forEach(node => { try { (node as AudioScheduledSourceNode).stop?.(); } catch { /* already stopped */ } node.disconnect(); });
  nodes = [];
  void context?.close();
  context = null;
  master = null;
  on = false;
}
