// Subtle synthesized brutalist terminal audio cues via Web Audio API

let audioCtx: AudioContext | null = null;

function getCtx(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  if (!audioCtx) {
    const Ctx = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctx) return null;
    audioCtx = new Ctx();
  }
  if (audioCtx.state === 'suspended') {
    void audioCtx.resume().catch(() => {});
  }
  return audioCtx;
}

function tone(freq: number, duration: number, type: OscillatorType, gainVal: number, delay = 0): void {
  const ctx = getCtx();
  if (!ctx) return;
  const now = ctx.currentTime + delay;
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.type = type;
  osc.frequency.setValueAtTime(freq, now);
  gain.gain.setValueAtTime(0.0001, now);
  gain.gain.exponentialRampToValueAtTime(gainVal, now + 0.012);
  gain.gain.exponentialRampToValueAtTime(0.0001, now + duration);
  osc.connect(gain);
  gain.connect(ctx.destination);
  osc.start(now);
  osc.stop(now + duration + 0.02);
}

export function playTick(urgent = false): void {
  tone(urgent ? 920 : 560, 0.045, 'square', urgent ? 0.045 : 0.025);
}

export function playChargeIssued(): void {
  tone(190, 0.14, 'sawtooth', 0.06, 0);
  tone(135, 0.22, 'sawtooth', 0.07, 0.11);
}

export function playVerdict(verdict: 'PARDONED' | 'TIMEOUT (10M)' | 'PERMANENT BAN'): void {
  if (verdict === 'PARDONED') {
    tone(440, 0.14, 'triangle', 0.06, 0);
    tone(660, 0.24, 'triangle', 0.06, 0.1);
  } else if (verdict === 'TIMEOUT (10M)') {
    tone(320, 0.16, 'sawtooth', 0.055, 0);
    tone(240, 0.28, 'sawtooth', 0.06, 0.12);
  } else {
    tone(110, 0.28, 'sawtooth', 0.09, 0);
    tone(82, 0.42, 'square', 0.07, 0.12);
  }
}
