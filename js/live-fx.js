// DJ efekt motoru: şarkı başına 3 bant EQ + çift yönlü DJ filtresi ve canlı master FX pedleri.
import { clamp, defaultDeckFx } from './model.js';

/* ---------- Şarkı başına 3 bant EQ + çift yönlü DJ filtresi (canlı & dışa aktarım) ---------- */

export function createDeckFxChain(ctx, dest, fx = defaultDeckFx()) {
  const input = ctx.createGain();

  const low = ctx.createBiquadFilter();
  low.type = 'lowshelf';
  low.frequency.value = 250;

  const mid = ctx.createBiquadFilter();
  mid.type = 'peaking';
  mid.frequency.value = 1200;
  mid.Q.value = 0.9;

  const high = ctx.createBiquadFilter();
  high.type = 'highshelf';
  high.frequency.value = 4500;

  const lp = ctx.createBiquadFilter();
  lp.type = 'lowpass';
  const hp = ctx.createBiquadFilter();
  hp.type = 'highpass';

  input.connect(low).connect(mid).connect(high).connect(lp).connect(hp).connect(dest);

  function apply(nextFx, instant = false) {
    const f = { ...defaultDeckFx(), ...nextFx };
    const set = (param, v) => {
      if (instant) param.value = v;
      else param.setTargetAtTime(v, ctx.currentTime, 0.015);
    };
    set(low.gain, f.lowKill ? -36 : clamp(f.low, -18, 6));
    set(mid.gain, clamp(f.mid, -18, 6));
    set(high.gain, clamp(f.high, -18, 6));

    const v = clamp(f.filter, -1, 1);
    if (v < -0.015) {
      const a = -v;
      set(lp.frequency, 18000 * Math.pow(120 / 18000, a));
      set(lp.Q, 0.7 + 4.2 * Math.sin(Math.PI * Math.min(1, a)));
      set(hp.frequency, 18);
      set(hp.Q, 0.7);
    } else if (v > 0.015) {
      const a = v;
      set(hp.frequency, 25 * Math.pow(6500 / 25, a));
      set(hp.Q, 0.7 + 4.2 * Math.sin(Math.PI * Math.min(1, a)));
      set(lp.frequency, 20000);
      set(lp.Q, 0.7);
    } else {
      set(lp.frequency, 20000);
      set(lp.Q, 0.7);
      set(hp.frequency, 18);
      set(hp.Q, 0.7);
    }
  }

  apply(fx, true);
  return {
    input,
    apply,
    dispose() {
      try { hp.disconnect(); input.disconnect(); } catch { /* kapalı */ }
    },
  };
}

/* ---------- Canlı DJ FX pedleri (Master hattı üzerinde anlık performans efektleri) ---------- */

function buildHallImpulse(ctx) {
  const sr = ctx.sampleRate, n = Math.floor(sr * 3.4), pre = Math.floor(sr * 0.018);
  const buf = ctx.createBuffer(2, n, sr);
  for (let ch = 0; ch < 2; ch++) {
    const out = buf.getChannelData(ch);
    let lp = 0;
    for (let i = pre; i < n; i++) {
      const t = (i - pre) / sr;
      const k = 0.10 + 0.55 * Math.exp(-t * 1.6);
      lp += k * ((Math.random() * 2 - 1) - lp);
      out[i] = lp * Math.exp(-t * 1.9);
    }
  }
  return buf;
}

export const LIVE_FX_PADS = [
  { id: 'stutter4', name: '1/4 Tekrar', tip: 'Basılı tut: son 1/4 vuruşu tekrarlar, bırakınca oradan devam eder' },
  { id: 'stutter8', name: '1/8 Tekrar', tip: 'Basılı tut: son 1/8 vuruşu hızla tekrarlar, bırakınca oradan devam eder' },
  { id: 'sweep', name: 'Drop Yükseliş', tip: 'Basılı tut: bası süpürür, bırakınca geri süpürerek iner' },
  { id: 'reverb', name: 'Yankı Fırlat', tip: 'Basılı tut: büyük salon yankısına fırlatır, bırakınca yavaşça söner' },
  { id: 'dub', name: 'Dub Eko', tip: 'Basılı tut: ritme kilitli 3/16 dub eko gönderir, bırakınca yavaşça söner' },
  { id: 'brake', name: 'Plak Durdur', tip: 'Basılı tut: çalan şarkıları plak gibi yavaşlatıp durdurur, bırakınca yeniden hızlandırır' },
];

export function createLiveFxRack(ctx, dest, getBpm) {
  const input = ctx.createGain();
  const postSweep = ctx.createBiquadFilter();
  postSweep.type = 'highpass';
  postSweep.frequency.value = 18;
  postSweep.Q.value = 0.7;

  // 1) Stutter (Beat Repeat) dairesel gecikme döngüsü
  const dryGate = ctx.createGain();
  dryGate.gain.value = 1;
  const recGate = ctx.createGain();
  recGate.gain.value = 1;
  const stutterDelay = ctx.createDelay(2.0);
  stutterDelay.delayTime.value = 0.25;
  const stutterFb = ctx.createGain();
  stutterFb.gain.value = 0;
  const wetGate = ctx.createGain();
  wetGate.gain.value = 0;

  input.connect(postSweep);
  postSweep.connect(dryGate).connect(dest);
  postSweep.connect(recGate).connect(stutterDelay);
  stutterDelay.connect(stutterFb).connect(stutterDelay);
  stutterDelay.connect(wetGate).connect(dest);

  // 2) Yankı Fırlat (Reverb Throw) — bırakınca kuyruk doğal söner
  const throwSend = ctx.createGain();
  throwSend.gain.value = 0;
  const throwHp = ctx.createBiquadFilter();
  throwHp.type = 'highpass';
  throwHp.frequency.value = 280;
  const convolver = ctx.createConvolver();
  convolver.buffer = buildHallImpulse(ctx);
  const throwOut = ctx.createGain();
  throwOut.gain.value = 0.85;
  postSweep.connect(throwSend).connect(throwHp).connect(convolver).connect(throwOut).connect(dest);

  // 3) Dub Eko (3/16 ritmik geri beslemeli bant-geçiren eko)
  const dubSend = ctx.createGain();
  dubSend.gain.value = 0;
  const dubDelay = ctx.createDelay(2.0);
  dubDelay.delayTime.value = 0.375;
  const dubBp = ctx.createBiquadFilter();
  dubBp.type = 'bandpass';
  dubBp.frequency.value = 1600;
  dubBp.Q.value = 0.8;
  const dubFb = ctx.createGain();
  dubFb.gain.value = 0.62;
  const dubOut = ctx.createGain();
  dubOut.gain.value = 0.75;
  postSweep.connect(dubSend).connect(dubDelay);
  dubDelay.connect(dubBp).connect(dubFb).connect(dubDelay);
  dubDelay.connect(dubBp).connect(dubOut).connect(dest);

  const active = new Set();

  function syncTempo() {
    const spb = 60 / Math.max(30, getBpm());
    if (!active.has('stutter4') && !active.has('stutter8')) {
      stutterDelay.delayTime.setValueAtTime(clamp(spb * 0.5, 0.04, 1.9), ctx.currentTime);
    }
    dubDelay.delayTime.setTargetAtTime(clamp(spb * 0.75, 0.05, 1.9), ctx.currentTime, 0.02);
  }

  // Pedden gelen değeri olduğu yerden hedefe götürür: süre verilirse düz rampayla (çıkış efekti), verilmezse hızlıca.
  function glide(param, value, { over = 0, tc = 0.015, exp = false } = {}) {
    const t = ctx.currentTime, now = param.value;
    param.cancelScheduledValues(t);
    param.setValueAtTime(now, t);
    if (!over) param.setTargetAtTime(value, t, tc);
    else if (exp) param.exponentialRampToValueAtTime(value, t + over);
    else param.linearRampToValueAtTime(value, t + over);
  }

  function setPad(id, on) {
    if (on === active.has(id)) return;
    const t = ctx.currentTime;
    const spb = 60 / Math.max(30, getBpm());
    if (on) active.add(id); else active.delete(id);

    if (id === 'stutter4' || id === 'stutter8') {
      const want4 = active.has('stutter4'), want8 = active.has('stutter8');
      if (want4 || want8) {
        const beats = id === 'stutter8' && want8 ? 0.25 : want4 ? 0.5 : 0.25;
        stutterDelay.delayTime.setValueAtTime(clamp(spb * beats, 0.04, 1.9), t);
        recGate.gain.setTargetAtTime(0, t, 0.004);
        stutterFb.gain.setTargetAtTime(0.992, t, 0.004);
        dryGate.gain.setTargetAtTime(0, t, 0.006);
        wetGate.gain.setTargetAtTime(1, t, 0.006);
      } else {
        wetGate.gain.setTargetAtTime(0, t, 0.008);
        dryGate.gain.setTargetAtTime(1, t, 0.008);
        stutterFb.gain.setTargetAtTime(0, t, 0.008);
        recGate.gain.setTargetAtTime(1, t, 0.01);
      }
      return;
    }

    if (id === 'reverb') {
      glide(throwSend.gain, on ? 0.95 : 0, on ? { tc: 0.02 } : { over: spb * 4 });
      return;
    }

    if (id === 'dub') {
      dubDelay.delayTime.setValueAtTime(clamp(spb * 0.75, 0.05, 1.9), t);
      glide(dubSend.gain, on ? 0.9 : 0, on ? { tc: 0.015 } : { over: spb * 4 });
      return;
    }

    if (id === 'sweep') {
      if (on) {
        const from = Math.max(30, postSweep.frequency.value);
        postSweep.frequency.cancelScheduledValues(t);
        postSweep.Q.cancelScheduledValues(t);
        postSweep.frequency.setValueAtTime(from, t);
        postSweep.frequency.exponentialRampToValueAtTime(2800, t + Math.min(2.2, spb * 3));
        postSweep.Q.setTargetAtTime(5.5, t, 0.15);
      } else {
        glide(postSweep.frequency, 18, { over: spb * 2, exp: true });
        glide(postSweep.Q, 0.7, { over: spb * 2 });
      }
    }
  }

  function releaseAll() {
    for (const id of [...active]) setPad(id, false);
  }

  return { input, active, setPad, syncTempo, releaseAll };
}
