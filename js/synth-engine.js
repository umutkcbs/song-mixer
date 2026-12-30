// Synthesizer ve davul ses motoru. Hem canlı çalar (AudioContext) hem de mix dışa aktarımında (OfflineAudioContext) çalışır.
import { WAVES, attackTime, autoAt, clipEnd, decayTime, releaseTime, cutoffHz, echoTime } from './model.js';

const VOICE_LEVEL = 0.24;
const midiHz = (p) => 440 * Math.pow(2, (p - 69) / 12);

/* ---------- Hazır tamponlar: gürültü, salon yankısı, davullar ---------- */

function noiseData(type, length) {
  const out = new Float32Array(length);
  if (type === 0) for (let i = 0; i < length; i++) out[i] = Math.random() * 2 - 1;
  if (type === 1) {
    let a = 0, b = 0, c = 0;
    for (let i = 0; i < length; i++) {
      const w = Math.random() * 2 - 1;
      a = 0.99765 * a + w * 0.099046; b = 0.963 * b + w * 0.2965164; c = 0.57 * c + w * 1.0526913;
      out[i] = a + b + c + w * 0.1848;
    }
  }
  if (type === 2) {
    let last = 0;
    for (let i = 0; i < length; i++) { last = (last + 0.02 * (Math.random() * 2 - 1)) / 1.02; out[i] = last; }
  }
  let sum = 0;
  for (const v of out) sum += v * v;
  const gain = 0.35 / Math.sqrt(sum / length);
  for (let i = 0; i < length; i++) out[i] *= gain;
  return out;
}

function toBuffer(ctx, channels) {
  const buf = ctx.createBuffer(channels.length, channels[0].length, ctx.sampleRate);
  channels.forEach((c, i) => buf.copyToChannel(c, i));
  return buf;
}

function reverbImpulse(ctx) {
  const sr = ctx.sampleRate, n = Math.floor(sr * 2.8), pre = Math.floor(sr * 0.012);
  return toBuffer(ctx, [0, 1].map(() => {
    const out = new Float32Array(n);
    let lp = 0;
    for (let i = pre; i < n; i++) {
      const t = (i - pre) / sr;
      const k = 0.12 + 0.6 * Math.exp(-t * 2.2);
      lp += k * ((Math.random() * 2 - 1) - lp);
      out[i] = lp * Math.exp(-t * 2.4);
    }
    return out;
  }));
}

function biquad(data, type, freq, q, sr) {
  const w = (2 * Math.PI * freq) / sr, c = Math.cos(w), al = Math.sin(w) / (2 * q), a0 = 1 + al;
  const b = type === 'hp' ? [(1 + c) / 2, -(1 + c), (1 + c) / 2] : [al, 0, -al];
  let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
  for (let i = 0; i < data.length; i++) {
    const x = data[i];
    const y = (b[0] * x + b[1] * x1 + b[2] * x2 + 2 * c * y1 - (1 - al) * y2) / a0;
    x2 = x1; x1 = x; y2 = y1; y1 = y;
    data[i] = y;
  }
  return data;
}

function drumData(sr) {
  const make = (len, fn) => { const o = new Float32Array(Math.floor(len * sr)); for (let i = 0; i < o.length; i++) o[i] = fn(i / sr, i); return o; };
  const noise = () => Math.random() * 2 - 1;
  const sweep = (f0, f1, k) => { let ph = 0; return (t) => { ph += (2 * Math.PI * (f1 + (f0 - f1) * Math.exp(-t * k))) / sr; return Math.sin(ph); }; };
  const metal = (t) => [205.3, 304.4, 369.6, 522.7, 540, 800].reduce((s, f) => s + (((t * f * 1.6) % 1) < 0.5 ? 1 : -1), 0) / 6;
  const shape = (data, env) => { for (let i = 0; i < data.length; i++) data[i] *= env(i / sr); return data; };
  const peak = (data, level) => { let m = 0; for (const v of data) m = Math.max(m, Math.abs(v)); for (let i = 0; i < data.length; i++) data[i] *= level / m; return data; };

  const kick = sweep(175, 47, 30), body1 = sweep(240, 185, 40), body2 = sweep(400, 330, 40), tom = sweep(190, 95, 14);
  const sn = shape(biquad(make(0.3, noise), 'hp', 1400, 0.7, sr), (t) => Math.exp(-t * 17));
  const clapEnv = (t) => (t < 0.033 ? Math.exp(-((t % 0.011) * 260)) : Math.exp(-(t - 0.033) * 20));
  return [
    peak(make(0.5, (t) => Math.tanh(1.8 * kick(t) * Math.exp(-t * 7.5)) + noise() * 0.25 * Math.exp(-t * 350)), 1.5),
    peak(make(0.3, (t, i) => (body1(t) * 0.7 + body2(t) * 0.4) * Math.exp(-t * 24) + (sn[i] || 0) * 0.9), 2.2),
    peak(shape(biquad(make(0.1, (t) => metal(t) + noise() * 0.6), 'hp', 7500, 0.9, sr), (t) => Math.exp(-t * 60)), 1.5),
    peak(shape(biquad(make(0.6, (t) => metal(t) + noise() * 0.6), 'hp', 7000, 0.9, sr), (t) => Math.exp(-t * 7.5)), 0.9),
    peak(shape(biquad(make(0.35, noise), 'bp', 1250, 1.1, sr), clapEnv), 1.4),
    peak(make(0.55, (t) => tom(t) * Math.exp(-t * 8) + noise() * 0.08 * Math.exp(-t * 90)), 1.5),
    peak(shape(biquad(make(2.2, (t) => metal(t) * 0.7 + noise()), 'hp', 4200, 0.8, sr), (t) => Math.exp(-t * 2.4)), 0.6),
    peak(shape(biquad(make(0.12, noise), 'hp', 6000, 0.8, sr), (t) => Math.min(1, t / 0.018) * Math.exp(-Math.max(0, t - 0.018) * 48)), 1.2),
  ];
}

/* ---------- Synth veri yolu ---------- */

export function createSynthBus(ctx, dest) {
  const input = ctx.createGain();
  const limiter = ctx.createDynamicsCompressor();
  limiter.threshold.value = -9; limiter.knee.value = 6; limiter.ratio.value = 14;
  limiter.attack.value = 0.002; limiter.release.value = 0.14;
  const out = ctx.createGain();
  out.gain.value = 0.85;
  input.connect(limiter).connect(out).connect(dest);
  const reverb = ctx.createConvolver();
  reverb.buffer = reverbImpulse(ctx);
  reverb.connect(input);
  return {
    ctx, input, reverb, out,
    noise: [0, 1, 2].map((t) => toBuffer(ctx, [noiseData(t, Math.floor(ctx.sampleRate * 2.5))])),
    drums: drumData(ctx.sampleRate).map((d) => toBuffer(ctx, [d])),
  };
}

/* ---------- Tek bir nota ---------- */

class Voice {
  constructor(graph, p, v, time, live) {
    const { ctx, mixer, synth: s } = graph;
    this.graph = graph; this.live = live; this.time = time;
    this.attack = attackTime(s.a); this.tau = decayTime(s.d) / 3; this.sustain = s.s; this.peak = v * VOICE_LEVEL;
    this.out = ctx.createGain();
    this.env = ctx.createGain();
    this.env.connect(this.out).connect(graph.input);
    const g = this.env.gain;
    g.setValueAtTime(0, time);
    g.linearRampToValueAtTime(this.peak, time + this.attack);
    g.setTargetAtTime(this.peak * this.sustain, time + this.attack, this.tau);

    this.sources = [];
    const osc = () => {
      const o = ctx.createOscillator(); o.frequency.value = midiHz(p);
      const lvl = ctx.createGain(); o.connect(lvl).connect(this.env); o.start(time);
      this.sources.push(o);
      return { o, lvl };
    };
    this.o1 = osc();
    if (live || s.o2vol > 0) this.o2 = osc();
    if (live || s.nVol > 0) {
      const o = ctx.createBufferSource(); o.buffer = mixer.noise[s.nType]; o.loop = true;
      const lvl = ctx.createGain(); o.connect(lvl).connect(this.env); o.start(time, Math.random() * 2);
      this.sources.push(o); this.n = { o, lvl };
    }
    this.tune(s);
    this.o1.o.onended = () => { this.out.disconnect(); graph.voices.delete(this); };
    graph.voices.add(this);
  }
  tune(s) {
    this.o1.o.type = WAVES[s.o1wave];
    this.o1.o.detune.value = s.o1oct * 1200 + s.o1det * 50;
    this.o1.lvl.gain.value = s.o1vol;
    if (this.o2) { this.o2.o.type = WAVES[s.o2wave]; this.o2.lvl.gain.value = s.o2vol; }
    if (this.n) this.n.lvl.gain.value = s.nVol;
  }
  levelAt(t) {
    const x = t - this.time;
    if (x <= 0) return 0;
    if (x < this.attack) return (this.peak * x) / this.attack;
    return this.peak * (this.sustain + (1 - this.sustain) * Math.exp(-(x - this.attack) / this.tau));
  }
  release(t) {
    if (this.released) return;
    this.released = true;
    t = Math.max(t, this.time + 0.004);
    const g = this.env.gain, lvl = this.levelAt(t), tau = releaseTime(this.graph.synth.r) / 4;
    g.cancelScheduledValues(t);
    if (t <= this.time + this.attack) g.linearRampToValueAtTime(lvl, t); else g.setValueAtTime(lvl, t);
    g.setTargetAtTime(0, t, tau);
    this.stop(t + tau * 7 + 0.02);
  }
  kill(t) {
    this.released = true;
    this.out.gain.setTargetAtTime(0, t, 0.008);
    this.stop(t + 0.06);
  }
  stop(t) { for (const s of this.sources) try { s.stop(t); } catch { /* bitmiş */ } }
}

class DrumHit {
  constructor(graph, p, v, time) {
    const { ctx, mixer } = graph;
    this.p = p; this.time = time;
    this.src = ctx.createBufferSource(); this.src.buffer = mixer.drums[p];
    this.out = ctx.createGain(); this.out.gain.value = v * graph.levels[p] * 0.9;
    this.src.connect(this.out).connect(graph.input);
    this.src.start(time);
    this.src.onended = () => { this.out.disconnect(); graph.voices.delete(this); };
    if (p === 2) for (const h of graph.voices) if (h.p === 3 && h.time < time) h.out.gain.setTargetAtTime(0, time, 0.012);
    graph.voices.add(this);
  }
  release() {}
  kill(t) { this.out.gain.setTargetAtTime(0, t, 0.008); try { this.src.stop(t + 0.06); } catch { /* bitmiş */ } }
}

/* ---------- Kanal: filtre, efektler, ses seviyesi ---------- */

export class TrackGraph {
  constructor(mixer, track, audible) {
    const ctx = (this.ctx = mixer.ctx);
    this.mixer = mixer;
    this.voices = new Set();
    this.drum = track.type === 'drum';
    const gain = (v = 1) => { const g = ctx.createGain(); g.gain.value = v; return g; };

    this.input = gain();
    this.filter = ctx.createBiquadFilter(); this.filter.type = 'lowpass';
    const sum = gain(), post = gain();
    this.vol = gain(0);
    this.input.connect(this.filter).connect(sum);

    this.chorus = gain(0);
    this.lfos = [[0.011, 0.55, -0.7], [0.017, 0.83, 0.7]].map(([time, rate, pan]) => {
      const delay = ctx.createDelay(0.1); delay.delayTime.value = time;
      const lfo = ctx.createOscillator(); lfo.frequency.value = rate;
      const depth = gain(0.0028); lfo.connect(depth).connect(delay.delayTime); lfo.start();
      const panner = ctx.createStereoPanner(); panner.pan.value = pan;
      this.filter.connect(delay).connect(panner).connect(this.chorus);
      return lfo;
    });
    this.chorus.connect(sum);

    this.delay = ctx.createDelay(1);
    this.feedback = gain(0); this.echo = gain(0);
    sum.connect(this.delay).connect(this.feedback).connect(this.delay);
    this.delay.connect(this.echo).connect(post);
    sum.connect(post);

    this.send = gain(0);
    this.autoVol = gain(1);
    this.duck = gain(1);
    post.connect(this.vol).connect(this.autoVol).connect(this.duck).connect(mixer.input);
    this.duck.connect(this.send).connect(mixer.reverb);
    this.pump = 0;
    this.baseCut = 1;
    this.baseRev = 0;
    this.apply(track, audible, true);
  }

  apply(track, audible, now = false) {
    const set = (param, v) => { if (now) param.value = v; else param.setTargetAtTime(v, this.ctx.currentTime, 0.015); };
    const fx = this.drum ? { cut: 1, res: 0, cho: 0, eco: 0, ecoSpd: 0.5, rev: track.drum.rev, pump: 0 } : track.synth;
    const cutChanged = now || Math.abs(fx.cut - this.baseCut) > 1e-6;
    const revChanged = now || Math.abs(fx.rev - this.baseRev) > 1e-6;
    this.pump = fx.pump || 0;
    this.baseCut = fx.cut;
    this.baseRev = fx.rev;
    if (this.pump <= 0.005) set(this.duck.gain, 1);
    if (cutChanged) set(this.filter.frequency, Math.min(cutoffHz(fx.cut), this.ctx.sampleRate * 0.45));
    set(this.filter.Q, fx.res * 20);
    set(this.chorus.gain, fx.cho * 0.75);
    set(this.delay.delayTime, echoTime(fx.ecoSpd));
    set(this.feedback.gain, fx.eco > 0 ? 0.2 + fx.eco * 0.5 : 0);
    set(this.echo.gain, fx.eco * 0.7);
    if (revChanged) set(this.send.gain, fx.rev * fx.rev * 0.5 + fx.rev * 0.5);
    set(this.vol.gain, audible ? track.volume * track.volume * 1.4 : 0);
    if (this.drum) this.levels = [...track.drum.levels];
    else {
      this.synth = { ...track.synth };
      for (const v of this.voices) if (v.live) v.tune(this.synth);
    }
  }

  /** Synth kliplerindeki Filtre (cut), Reverb (rev) ve Ses (vol) otomasyon eğrilerini [a, b] aralığında planlar. */
  scheduleAutoRange(track, a, b, timeAtBeat, offline = false) {
    if (b <= a) return;
    const params = this.drum ? ['rev', 'vol'] : ['cut', 'rev', 'vol'];
    const srLim = this.ctx.sampleRate * 0.45;
    const STEP = 0.125;

    for (const key of params) {
      const hasAny = track.clips.some((c) => c.auto?.[key]?.length);
      if (!hasAny) continue;
      const baseV = key === 'cut' ? this.baseCut : key === 'rev' ? this.baseRev : 1;
      const toRaw = (v) => (key === 'cut' ? Math.min(cutoffHz(v), srLim) : key === 'rev' ? v * v * 0.5 + v * 0.5 : v);
      const audioParam = key === 'cut' ? this.filter.frequency : key === 'rev' ? this.send.gain : this.autoVol.gain;

      const valueAt = (beat) => {
        for (const c of track.clips) {
          if (beat >= c.start - 1e-6 && beat <= clipEnd(c) + 1e-6 && c.auto?.[key]?.length) {
            return autoAt(c.auto[key], beat - c.start, baseV);
          }
        }
        return baseV;
      };

      const tStart = timeAtBeat(a);
      if (offline) audioParam.setValueAtTime(toRaw(valueAt(a)), tStart);
      else audioParam.linearRampToValueAtTime(toRaw(valueAt(a)), tStart);

      const firstStep = Math.floor(a / STEP + 1) * STEP;
      for (let beat = firstStep; beat < b - 1e-6; beat += STEP) {
        audioParam.linearRampToValueAtTime(toRaw(valueAt(beat)), timeAtBeat(beat));
      }
      audioParam.linearRampToValueAtTime(toRaw(valueAt(b)), timeAtBeat(b));
    }
  }

  /** Vuruş başında Sidechain (pump) eğrisi uygular. */
  schedulePump(time, spb) {
    if (this.pump <= 0.005) return;
    const g = this.duck.gain;
    const floor = Math.max(0.08, 1 - this.pump * 0.88);
    g.setValueAtTime(1, Math.max(0, time - 0.004));
    g.linearRampToValueAtTime(floor, time + 0.008);
    g.setTargetAtTime(1, time + 0.018, spb * 0.22);
  }

  start(p, v, time, live = false) {
    return this.drum ? new DrumHit(this, p, v, time) : new Voice(this, p, v, time, live);
  }
  schedule(p, v, time, dur) { this.start(p, v, time).release(time + dur); }
  stopScheduled() {
    const t = this.ctx.currentTime;
    for (const v of this.voices) if (!v.live) v.kill(t);
    for (const [param, val] of [
      [this.duck.gain, 1],
      [this.autoVol.gain, 1],
      [this.filter.frequency, Math.min(cutoffHz(this.baseCut), this.ctx.sampleRate * 0.45)],
      [this.send.gain, this.baseRev * this.baseRev * 0.5 + this.baseRev * 0.5],
    ]) {
      param.cancelScheduledValues(t);
      param.setTargetAtTime(val, t, 0.015);
    }
  }
  dispose() {
    const t = this.ctx.currentTime;
    for (const v of this.voices) v.kill(t);
    this.vol.gain.setTargetAtTime(0, t, 0.01);
    setTimeout(() => { this.lfos.forEach((l) => { try { l.stop(); } catch { /* bitmiş */ } }); this.vol.disconnect(); this.autoVol.disconnect(); this.duck.disconnect(); this.send.disconnect(); }, 150);
  }
}

export const hasSynthSolo = (project) => project.tracks.some((t) => t.solo);
export const audibleSynthTracks = (project) => {
  const solo = hasSynthSolo(project);
  return new Set(project.tracks.filter((t) => (solo ? t.solo : !t.mute)).map((t) => t.id));
};

export function synthTailSeconds(project) {
  const audible = audibleSynthTracks(project);
  const tails = project.tracks
    .filter((t) => t.clips.length && audible.has(t.id))
    .map((t) => (t.synth ? releaseTime(t.synth.r) * 1.5 + (t.synth.eco > 0 ? 2.5 : 0) + (t.synth.rev > 0 ? 1.5 : 0) : 2.2));
  return tails.length ? Math.max(0.5, ...tails) : 0;
}

export function scheduleSynthOffline(ctx, dest, project, fromBeat, toBeat, tempo) {
  const audible = audibleSynthTracks(project);
  const active = project.tracks.filter((t) => t.clips.length && audible.has(t.id));
  if (!active.length) return;
  const bps = tempo / 60, spb = 60 / tempo;
  const bus = createSynthBus(ctx, dest);
  for (const track of active) {
    const graph = new TrackGraph(bus, track, true);
    const events = track.clips.flatMap((c) => c.notes
      .filter((n) => n.t < c.length && c.start + n.t + n.d > fromBeat)
      .map((n) => ({ ...n, at: c.start + n.t, d: Math.min(n.d, c.length - n.t) })));
    events.sort((a, b) => a.at - b.at);
    for (const n of events) {
      const start = Math.max(n.at, fromBeat);
      const dur = Math.max(0.02, n.at + n.d - start);
      graph.schedule(n.p, n.v, (start - fromBeat) / bps, dur / bps);
    }
    if (graph.pump > 0.005) {
      const firstBeat = Math.ceil(fromBeat - 1e-6);
      for (let k = firstBeat; k < toBeat; k++) {
        graph.schedulePump((k - fromBeat) / bps, spb);
      }
    }
    graph.scheduleAutoRange(track, fromBeat, toBeat, (b) => Math.max(0, (b - fromBeat) / bps), true);
  }
}

export function metronomeClick(ctx, dest, time, accent) {
  const o = ctx.createOscillator(), g = ctx.createGain();
  o.frequency.value = accent ? 1760 : 1175;
  g.gain.setValueAtTime(accent ? 0.35 : 0.22, time);
  g.gain.exponentialRampToValueAtTime(0.001, time + 0.05);
  o.connect(g).connect(dest);
  o.start(time); o.stop(time + 0.06);
}
