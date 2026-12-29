// Synthesized cyberpunk Web Audio SFX (zero external audio files)

class SoundEngine {
  constructor() {
    this.ctx = null;
    this.muted = false;
  }

  ensure() {
    if (this.muted) return null;
    if (!this.ctx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return null;
      this.ctx = new AC();
    }
    if (this.ctx.state === 'suspended') {
      this.ctx.resume().catch(() => {});
    }
    return this.ctx;
  }

  tone(freq, endFreq, duration, type = 'sawtooth', gainVal = 0.08) {
    const ctx = this.ensure();
    if (!ctx) return;
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, now);
    osc.frequency.exponentialRampToValueAtTime(Math.max(20, endFreq), now + duration);
    gain.gain.setValueAtTime(gainVal, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + duration);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + duration);
  }

  select() {
    this.tone(520, 740, 0.07, 'triangle', 0.06);
  }

  move() {
    this.tone(180, 120, 0.12, 'sine', 0.07);
  }

  laser() {
    this.tone(980, 220, 0.22, 'sawtooth', 0.09);
  }

  mortar() {
    this.tone(240, 65, 0.35, 'triangle', 0.11);
  }

  emp() {
    this.tone(640, 90, 0.26, 'square', 0.07);
  }

  shield() {
    this.tone(300, 620, 0.22, 'sine', 0.08);
  }

  hack() {
    this.tone(440, 880, 0.14, 'triangle', 0.07);
    setTimeout(() => this.tone(660, 1180, 0.16, 'triangle', 0.07), 90);
  }

  hit() {
    this.tone(150, 48, 0.18, 'sawtooth', 0.09);
  }

  turn() {
    this.tone(330, 495, 0.18, 'sine', 0.06);
  }
}

export const sfx = new SoundEngine();
