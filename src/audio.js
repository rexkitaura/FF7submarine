// =============================================================================
// プロシージャルオーディオ: SFX + アンビエントBGM (外部アセット不要)
// バス構成: master ← sfx / bgm
// =============================================================================
import { settings } from './settings.js';

class AudioSys {
  constructor() {
    this.ctx = null;
    this.master = null; this.sfxBus = null; this.bgmBus = null;
    this.engineGain = null; this.engineFilter = null;
    this._bgmNodes = [];
    this._pluckTimer = null;
  }

  ensure() {
    if (this.ctx) { if (this.ctx.state === 'suspended') this.ctx.resume(); return; }
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    this.ctx = new AC();
    this.master = this.ctx.createGain();
    this.sfxBus = this.ctx.createGain();
    this.bgmBus = this.ctx.createGain();
    this.sfxBus.connect(this.master);
    this.bgmBus.connect(this.master);
    this.master.connect(this.ctx.destination);
    this.applyVolumes();

    // engine: looped brown noise -> lowpass
    const len = this.ctx.sampleRate * 2;
    const buf = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
    const d = buf.getChannelData(0);
    let last = 0;
    for (let i = 0; i < len; i++) { last = (last + (Math.random() * 2 - 1) * 0.04) * 0.985; d[i] = last * 6; }
    const src = this.ctx.createBufferSource(); src.buffer = buf; src.loop = true;
    this.engineFilter = this.ctx.createBiquadFilter();
    this.engineFilter.type = 'lowpass'; this.engineFilter.frequency.value = 120;
    this.engineGain = this.ctx.createGain(); this.engineGain.gain.value = 0;
    src.connect(this.engineFilter).connect(this.engineGain).connect(this.sfxBus);
    src.start();
  }

  applyVolumes() {
    if (!this.ctx) return;
    this.master.gain.value = settings.volMaster;
    this.sfxBus.gain.value = settings.volSfx;
    this.bgmBus.gain.value = settings.volBgm;
  }

  // ---------------- SFX primitives ----------------
  _blip(freq, dur, type = 'sine', vol = 0.2, sweep = 0, bus = null) {
    if (!this.ctx) return;
    const o = this.ctx.createOscillator(), g = this.ctx.createGain();
    o.type = type; o.frequency.value = freq;
    if (sweep) o.frequency.exponentialRampToValueAtTime(Math.max(30, freq + sweep), this.ctx.currentTime + dur);
    g.gain.setValueAtTime(vol, this.ctx.currentTime);
    g.gain.exponentialRampToValueAtTime(0.0001, this.ctx.currentTime + dur);
    o.connect(g).connect(bus || this.sfxBus);
    o.start(); o.stop(this.ctx.currentTime + dur);
  }
  _noise(dur, vol, freq) {
    if (!this.ctx) return;
    const len = Math.floor(this.ctx.sampleRate * dur);
    const buf = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
    const d = buf.getChannelData(0);
    for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * (1 - i / len);
    const src = this.ctx.createBufferSource(); src.buffer = buf;
    const f = this.ctx.createBiquadFilter(); f.type = 'lowpass'; f.frequency.value = freq;
    const g = this.ctx.createGain(); g.gain.value = vol;
    src.connect(f).connect(g).connect(this.sfxBus);
    src.start();
  }

  // ---------------- SFX ----------------
  ping()         { this._blip(1250, 0.9, 'sine', 0.07, -900); setTimeout(() => this._blip(1250, 0.7, 'sine', 0.02, -900), 350); }
  torpedo()      { this._noise(0.7, 0.25, 900); this._blip(190, 0.5, 'sawtooth', 0.09, -120); }
  explosion(v=1) { this._noise(1.4, 0.5 * v, 420); this._blip(55, 1.1, 'sine', 0.5 * v, -25); }
  hit()          { this._noise(0.5, 0.4, 700); this._blip(80, 0.5, 'square', 0.13, -40); }
  lock()         { this._blip(880, 0.09, 'square', 0.06); setTimeout(() => this._blip(1180, 0.12, 'square', 0.06), 90); }
  alarm()        { this._blip(620, 0.28, 'square', 0.08, -80); }
  uiMove()       { this._blip(700, 0.06, 'square', 0.04); }
  uiOk()         { this._blip(880, 0.08, 'square', 0.05); setTimeout(() => this._blip(1320, 0.14, 'square', 0.05), 70); }
  uiCancel()     { this._blip(440, 0.12, 'square', 0.05, -120); }
  fanfare() {
    [[660,0],[880,120],[990,240],[1320,400]].forEach(([f, t]) =>
      setTimeout(() => this._blip(f, 0.35, 'triangle', 0.12), t));
  }
  engine(sp) {
    if (this.engineGain) {
      this.engineGain.gain.value = 0.035 + sp * 0.1;
      this.engineFilter.frequency.value = 90 + sp * 260;
    }
  }

  // ---------------- BGM: ステージごとの環境ドローン ----------------
  startBgm(rootHz = 55, dark = 0.3) {
    this.stopBgm();
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    const mk = (freq, detune, vol, type = 'sawtooth') => {
      const o = this.ctx.createOscillator();
      o.type = type; o.frequency.value = freq; o.detune.value = detune;
      const g = this.ctx.createGain();
      g.gain.setValueAtTime(0, t);
      g.gain.linearRampToValueAtTime(vol, t + 4);
      const f = this.ctx.createBiquadFilter();
      f.type = 'lowpass'; f.frequency.value = 260 - dark * 120; f.Q.value = 0.7;
      o.connect(f).connect(g).connect(this.bgmBus);
      o.start();
      this._bgmNodes.push(o, g, f);
      return { o, g, f };
    };
    mk(rootHz, -6, 0.05);
    mk(rootHz, +6, 0.05);
    mk(rootHz * 1.5, -3, 0.025);
    mk(rootHz / 2, 0, 0.05, 'sine');

    // slow filter LFO (呼吸感)
    const lfo = this.ctx.createOscillator();
    lfo.frequency.value = 0.05;
    const lfoGain = this.ctx.createGain(); lfoGain.gain.value = 60;
    lfo.connect(lfoGain);
    this._bgmNodes.filter(n => n.type === 'lowpass').forEach(f => lfoGain.connect(f.frequency));
    lfo.start();
    this._bgmNodes.push(lfo, lfoGain);

    // sparse pentatonic pluck (echo付き)
    const delay = this.ctx.createDelay(2);
    delay.delayTime.value = 0.7;
    const fb = this.ctx.createGain(); fb.gain.value = 0.42;
    const wet = this.ctx.createGain(); wet.gain.value = 0.5;
    delay.connect(fb).connect(delay);
    delay.connect(wet).connect(this.bgmBus);
    this._bgmNodes.push(delay, fb, wet);
    const penta = [1, 1.2, 1.5, 1.8, 2, 2.4, 3];
    const pluck = () => {
      if (!this.ctx) return;
      const f = rootHz * 4 * penta[Math.floor(Math.random() * penta.length)];
      const o = this.ctx.createOscillator(); o.type = 'sine'; o.frequency.value = f;
      const g = this.ctx.createGain();
      g.gain.setValueAtTime(0.045, this.ctx.currentTime);
      g.gain.exponentialRampToValueAtTime(0.0001, this.ctx.currentTime + 2.2);
      o.connect(g); g.connect(this.bgmBus); g.connect(delay);
      o.start(); o.stop(this.ctx.currentTime + 2.3);
      this._pluckTimer = setTimeout(pluck, 3500 + Math.random() * 6000);
    };
    this._pluckTimer = setTimeout(pluck, 2500);
  }

  stopBgm() {
    if (this._pluckTimer) { clearTimeout(this._pluckTimer); this._pluckTimer = null; }
    for (const n of this._bgmNodes) {
      try { if (n.stop) n.stop(); } catch (_) {}
      try { n.disconnect(); } catch (_) {}
    }
    this._bgmNodes = [];
  }
}

export const audio = new AudioSys();
