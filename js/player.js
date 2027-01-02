// Birleşik ses yürütücü: 4/6 kanallı şarkı desteleri (EQ + DJ Filtre), canlı FX pedleri,
// Synthesizer/Davul (Sidechain, Gam Kilidi, Akor, Arpeggiator) tek AudioContext'te senkron çalar.
import {
  BAR, DECKS, EDGE, barCeil, chordNotes, clipEnd, curveAt, defaultDeckFx,
  envelope, extent, fileSec, findTrack, newNote, placeRecording, playBpm,
  quantize, segmentsOf, snapToScale, stemsOf, synthEnd,
} from './model.js';
import {
  TrackGraph, audibleSynthTracks, createSynthBus, hasSynthSolo,
  metronomeClick, scheduleSynthOffline, synthTailSeconds,
} from './synth-engine.js';
import { createDeckFxChain, createLiveFxRack } from './live-fx.js';
import { state, prefs, activeScale, on, emit, edit, readyDecks, selectedTrack, api } from './store.js';

const RATE = 44100;
const AHEAD = 0.13;
const QUANT = 0.25;

export const player = {
  playing: false,
  waiting: false,
  pos: 0,
  loading: 0,
  needed: 0,
  rec: null,
};

let ctx = null, master = null, analyser = null, liveFx = null, synthBus = null;
const graphs = new Map();     // trackId -> TrackGraph
const deckChains = new Map(); // deckKey ('a'..'h') -> DeckFxChain

export function ensureAudio() {
  if (!ctx) {
    ctx = new AudioContext({ sampleRate: RATE, latencyHint: 'interactive' });
    master = ctx.createGain();
    master.gain.value = state.project?.master ?? 1;
    analyser = ctx.createAnalyser();
    analyser.fftSize = 2048;
    liveFx = createLiveFxRack(ctx, master, () => state.project?.bpm || 120);
    master.connect(analyser).connect(ctx.destination);
    synthBus = createSynthBus(ctx, liveFx.input);
    syncSynthGraphs();
    syncDeckChains();
  }
  if (ctx.state !== 'running') ctx.resume();
  return ctx;
}
export const getAnalyser = () => analyser;
const latency = () => (ctx ? ctx.outputLatency || ctx.baseLatency || 0 : 0);

function syncSynthGraphs() {
  if (!ctx || !state.project) return;
  const audible = audibleSynthTracks(state.project);
  const alive = new Set(state.project.tracks.map((t) => t.id));
  for (const [id, g] of graphs) if (!alive.has(id)) { g.dispose(); graphs.delete(id); }
  for (const t of state.project.tracks) {
    const g = graphs.get(t.id);
    if (g) g.apply(t, audible.has(t.id));
    else graphs.set(t.id, new TrackGraph(synthBus, t, audible.has(t.id)));
  }
}

function deckChainFor(d) {
  let chain = deckChains.get(d);
  if (!chain) {
    chain = createDeckFxChain(ctx, liveFx.input, state.project?.decks?.[d]?.fx || defaultDeckFx());
    deckChains.set(d, chain);
  }
  return chain;
}

function syncDeckChains() {
  if (!ctx || !state.project) return;
  for (const d of DECKS) {
    const deck = state.project.decks[d];
    const chain = deckChains.get(d);
    if (!deck) {
      if (chain) { chain.dispose(); deckChains.delete(d); }
      continue;
    }
    if (chain) chain.apply(deck.fx || defaultDeckFx());
  }
}

export function applyDeckFx(d = null) {
  if (!ctx || !state.project) return;
  if (d) {
    const deck = state.project.decks[d];
    if (deck) deckChainFor(d).apply(deck.fx || defaultDeckFx());
  } else {
    syncDeckChains();
  }
}

/* ---------- Canlı DJ FX Pedleri ---------- */

let braking = false;
let frozen = null; // Tekrar pedi basılıyken parçanın beklediği vuruş
const STUTTERS = ['stutter4', 'stutter8'];
export function setLiveFxPad(id, on) {
  ensureAudio();
  if (id === 'brake') {
    if (on === braking) return;
    braking = on;
    const t = ctx.currentTime;
    if (on) {
      if (player.playing && !player.waiting && !player.rec) {
        // Plak yavaşlarken parça yaklaşık 0,14 saniye daha ilerler; orada durur.
        frozen ??= Math.max(0, beatAtTime(t + 0.143));
        stopSynthScheduled();
      }
      for (const v of voices.values()) v.brake?.(t);
    } else if (player.playing && !player.waiting) {
      const b = Math.max(0, heardBeat());
      silenceDecks();
      stopSynthScheduled();
      beginAt(b, 0.03);
      for (const v of voices.values()) v.spinUp?.(ctx.currentTime + 0.03);
    }
    emit('livefx');
    return;
  }
  const stutter = STUTTERS.includes(id);
  if (stutter && on && frozen == null && player.playing && !player.waiting && !player.rec) {
    frozen = Math.max(0, beatAtTime(ctx.currentTime));
  }
  liveFx.setPad(id, on);
  if (stutter && !on && !braking && frozen != null && !STUTTERS.some((s) => liveFx.active.has(s))) {
    const b = frozen;
    frozen = null;
    if (player.playing && !player.waiting) {
      silenceDecks();
      stopSynthScheduled();
      beginAt(b, 0.01);
    } else player.pos = b;
  }
  emit('livefx');
}
export function isLiveFxActive(id) {
  if (id === 'brake') return braking;
  return !!liveFx?.active.has(id);
}
export function releaseAllLiveFx() {
  if (braking) setLiveFxPad('brake', false);
  for (const id of STUTTERS) if (liveFx?.active.has(id)) setLiveFxPad(id, false);
  liveFx?.releaseAll();
  emit('livefx');
}

/* ---------- Şarkı ses dosyaları (4 veya 6 kanal) ---------- */

const buffers = new Map();
function urlOf({ deck, song }, stem) {
  const q = new URLSearchParams({ bpm: playBpm(deck, state.project.bpm).toFixed(5), v: song.rev });
  const semi = deck.semi + deck.cents / 100;
  if (stem !== 'drums' && semi) q.set('semi', semi.toFixed(2));
  return `/api/songs/${song.id}/audio/${stem}?${q}`;
}
const bufferOf = (url) => buffers.get(url)?.buffer;

function loadStems() {
  const current = new Set(), wanted = [];
  for (const x of readyDecks()) for (const [stem] of stemsOf(x.song)) {
    const url = urlOf(x, stem);
    current.add(url);
    if (x.deck.stems[stem]?.on !== false) wanted.push(url);
  }
  for (const [url, entry] of buffers) if (!current.has(url)) { entry.abort.abort(); buffers.delete(url); }
  for (const url of wanted) if (!buffers.has(url)) fetchBuffer(url);
  player.needed = wanted.length;
  player.loading = wanted.filter((u) => !bufferOf(u) && !buffers.get(u)?.error).length;
  emit('loading');
}

let slots = 4;
const line = [];
async function fetchBuffer(url) {
  const entry = { abort: new AbortController() };
  buffers.set(url, entry);
  if (slots > 0) slots--; else await new Promise((go) => line.push(go));
  try {
    entry.abort.signal.throwIfAborted();
    const res = await api(url.slice(5), { signal: entry.abort.signal });
    entry.buffer = await new OfflineAudioContext(2, 1, RATE).decodeAudioData(await res.arrayBuffer());
  } catch (err) {
    if (entry.abort.signal.aborted) return;
    entry.error = true;
    emit('toast', err.message);
  } finally {
    if (line.length) line.shift()(); else slots++;
  }
  if (buffers.get(url) === entry) sync();
}

/* ---------- Şarkı sesleri ---------- */

const voices = new Map();
const loopGhosts = new Set();

const whole = (sec) => Math.round(sec * RATE) / RATE;

function automate(gain, seg, points, from, endLimit, at) {
  const lim = Math.min(seg.end, endLimit);
  for (let i = 0; i < points.length - 1; i++) {
    const p = points[i], q = points[i + 1], end = seg.at + q.b, start = Math.max(seg.at + p.b, from);
    if (end <= from) continue;
    if (start >= lim) break;
    const begin = p.kind === 'step' ? Math.max(start, end - EDGE) : start;
    if (begin >= lim) break;
    gain.setValueAtTime(curveAt(points, begin - seg.at), at(begin));
    const steps = p.kind === 'smooth' ? 24 : 1;
    const segEnd = Math.min(end, lim);
    for (let k = 1; k <= steps; k++) {
      const b = begin + ((segEnd - begin) * k) / steps;
      const v = k === steps && segEnd === end ? q.v : curveAt(points, b - seg.at);
      gain.linearRampToValueAtTime(v, at(b));
    }
  }
}

function levelOf(deck, stem) {
  if (state.project && hasSynthSolo(state.project)) return 0;
  const st = deck.stems[stem];
  return st && st.on ? st.gain * deck.gain : 0;
}

function startVoice(out, x, stem, buffer, time, beat, tempo, endLimit = Infinity, offline = false) {
  const c = out.context, spb = 60 / tempo, at = (b) => time + (b - beat) * spb;
  const level = c.createGain(), parts = [];
  const st = x.deck.stems[stem] || { on: true, gain: 1 };
  level.gain.value = offline ? (st.on ? st.gain * x.deck.gain : 0) : levelOf(x.deck, stem);
  level.connect(out);
  for (const [n, seg] of segmentsOf(x.song, x.deck).entries()) {
    const segEnd = Math.min(seg.end, endLimit);
    const lead = seg.fadeIn ? 0 : EDGE;
    const from = Math.max(beat, seg.start - lead, seg.at + extent(x.song, x.deck)[0]);
    if (from >= segEnd - 1e-6) continue;
    const src = c.createBufferSource(), env = c.createGain(), vol = c.createGain(), points = seg.curves?.[stem] ?? [];
    src.buffer = buffer;
    src.connect(env).connect(vol).connect(level);
    const startAt = Math.max(offline ? 0 : c.currentTime, whole(at(from)));
    const offsetSec = Math.max(0, fileSec(x.song, x.deck, seg.at, tempo, from));
    src.start(startAt, whole(offsetSec), Math.max(0.001, (segEnd - from) * spb));
    env.gain.setValueAtTime(envelope(seg, from), startAt);
    for (const [a, b] of [[seg.start - lead, seg.start + seg.fadeIn], [seg.end - (seg.fadeOut || EDGE), seg.end]]) {
      const hi = Math.min(b, segEnd);
      if (hi <= from) continue;
      const s = Math.max(a, from), steps = hi - s > 0.1 ? 32 : 6;
      env.gain.setValueAtTime(envelope(seg, s), Math.max(startAt, at(s)));
      for (let i = 1; i <= steps; i++) { const k = s + ((hi - s) * i) / steps; env.gain.linearRampToValueAtTime(envelope(seg, k), Math.max(startAt, at(k))); }
    }
    if (endLimit < seg.end - 1e-6 && segEnd - from > EDGE) {
      env.gain.setValueAtTime(envelope(seg, segEnd - EDGE), Math.max(startAt, at(segEnd - EDGE)));
      env.gain.linearRampToValueAtTime(0, Math.max(startAt, at(segEnd)));
    }
    if (points.length) {
      vol.gain.setValueAtTime(curveAt(points, from - seg.at), startAt);
      automate(vol.gain, seg, points, from, segEnd, (b) => Math.max(startAt, at(b)));
    }
    parts.push({ src, vol, points, n, from, endLimit: segEnd });
  }
  function recurve(time2, beat2) {
    const at2 = (b) => time2 + (b - beat2) * spb, segs = segmentsOf(x.song, x.deck);
    for (const part of parts) {
      const seg = segs[part.n], next = seg?.curves?.[stem] ?? [], start = Math.max(beat2, part.from), settled = start + 0.02 / spb, { gain } = part.vol;
      if (!seg || start >= part.endLimit) continue;
      if (gain.cancelAndHoldAtTime) gain.cancelAndHoldAtTime(at2(start)); else gain.cancelScheduledValues(at2(start));
      gain.setValueAtTime(curveAt(part.points, start - seg.at), at2(start));
      gain.linearRampToValueAtTime(curveAt(next, settled - seg.at), at2(settled));
      automate(gain, seg, next, settled, part.endLimit, at2);
      part.points = next;
    }
  }
  return {
    level, recurve,
    brake(t) {
      for (const { src } of parts) {
        try {
          src.playbackRate.cancelScheduledValues(t);
          src.playbackRate.setValueAtTime(src.playbackRate.value, t);
          src.playbackRate.exponentialRampToValueAtTime(0.04, t + 0.48);
        } catch { /* bitmiş */ }
      }
      level.gain.setTargetAtTime(0, t + 0.4, 0.03);
    },
    spinUp(t) {
      // Yavaştan hızlanır, kısa süre hızlı gidip kaybettiği zamanı kapatır; böylece ritim kaymaz.
      for (const { src } of parts) {
        try {
          const rate = src.playbackRate;
          rate.setValueAtTime(0.04, t);
          rate.linearRampToValueAtTime(1.617, t + 0.45);
          rate.linearRampToValueAtTime(1, t + 0.7);
        } catch { /* bitmiş */ }
      }
    },
    stop() {
      level.gain.setTargetAtTime(0, c.currentTime, 0.004);
      for (const { src } of parts) try { src.stop(c.currentTime + 0.03); } catch { /* bitmiş */ }
    },
  };
}

const placeOf = ({ deck, song }) => JSON.stringify([deck.id, song.rev, deck.mult, state.project.bpm, segmentsOf(song, deck).map(({ curves, ...seg }) => seg)]);
const curveOf = ({ deck, song }, stem) => JSON.stringify(segmentsOf(song, deck).map((seg) => seg.curves?.[stem] ?? []));

/* ---------- Birleşik saat, Synthesizer ve Sidechain zamanlayıcısı ---------- */

let segs = [];
let sched = 0;
let playTempo = 120;
let playLoopKey = '';

const activeLoop = () => {
  const l = state.project?.loop;
  return l && l.on && !player.rec ? l : null;
};
const loopKeyOf = () => {
  const l = activeLoop();
  return l ? `${l.start}/${l.end}` : '';
};

function beatAtTime(t) {
  if (!segs.length) return player.pos;
  let seg = segs[0];
  for (const s of segs) if (s.time <= t) seg = s;
  return seg.beat + Math.max(0, t - seg.time) * seg.bps;
}

export const audioEnd = () => Math.max(0, ...readyDecks().flatMap((x) => segmentsOf(x.song, x.deck).map((s) => s.end)));
export const mixEnd = () => Math.max(audioEnd(), state.project ? synthEnd(state.project) : 0);

export function heardBeat() {
  if (!player.playing || player.waiting || !ctx) return player.pos;
  if (frozen != null) return frozen;
  return beatAtTime(ctx.currentTime - latency());
}

function scheduleSynthRange(a, b, limit, chase = false) {
  const seg = segs[segs.length - 1];
  const time = (beat) => Math.max(ctx.currentTime, seg.time + (beat - seg.beat) / seg.bps);
  const spb = 1 / seg.bps;
  const rec = player.rec;
  if (rec) {
    for (let k = Math.ceil(a - 1e-9); k < b; k++) {
      if (k < rec.start || prefs.metro) metronomeClick(ctx, master, time(k), ((k % BAR) + BAR) % BAR === 0);
    }
    a = Math.max(a, rec.start);
  }
  if (b <= a && !chase) return;

  // Her tam vuruşta sidechain (pump) eğrisini sıraya koy
  if (b > a) {
    for (let k = Math.ceil(a - 1e-9); k < b; k++) {
      const tBeat = time(k);
      for (const graph of graphs.values()) {
        if (graph.pump > 0.005) graph.schedulePump(tBeat, spb);
      }
    }
  }

  for (const track of state.project.tracks) {
    const graph = graphs.get(track.id);
    if (!graph) continue;
    if (b > a) graph.scheduleAutoRange(track, a, b, time, false);
    for (const clip of track.clips) {
      if (clip.start >= b && !chase) continue;
      if (clipEnd(clip) <= a) continue;
      for (const n of clip.notes) {
        if (n.t >= clip.length) continue;
        const s = clip.start + n.t;
        const e = Math.min(s + n.d, clipEnd(clip), limit);
        if (chase ? s < a && e > a + 0.05 && track.type !== 'drum' : s >= a && s < b) {
          const from = Math.max(s, a);
          graph.schedule(n.p, n.v, time(from), Math.max(0.02, (e - from) / seg.bps));
        }
      }
    }
  }
}

function scheduleDecksAt(startTime, startBeat, endLimit, keepOld = false) {
  if (keepOld) {
    for (const v of voices.values()) {
      loopGhosts.add(v);
      setTimeout(() => loopGhosts.delete(v), 500);
    }
    voices.clear();
  } else {
    silenceDecks();
  }
  for (const x of readyDecks()) {
    const dest = deckChainFor(x.d).input;
    for (const [stem] of stemsOf(x.song)) {
      const key = `${x.d}/${stem}`, url = urlOf(x, stem), buffer = bufferOf(url);
      if (!buffer) continue;
      voices.set(key, {
        ...startVoice(dest, x, stem, buffer, startTime, startBeat, state.project.bpm, endLimit),
        url, place: placeOf(x), curve: curveOf(x, stem), song: x.deck.id,
      });
    }
  }
}

function tick() {
  if (!player.playing || player.waiting || !ctx || (braking && !player.rec)) return;
  const now = ctx.currentTime;
  while (segs.length > 1 && segs[1].time < now - 1) segs.shift();
  for (let guard = 0; guard < 64; guard++) {
    const seg = segs[segs.length - 1];
    const target = seg.beat + (now + AHEAD - seg.time) * seg.bps;
    const loop = activeLoop();
    if (loop && sched < loop.end && target >= loop.end) {
      scheduleSynthRange(sched, loop.end, loop.end);
      const wrapTime = seg.time + (loop.end - seg.beat) / seg.bps;
      segs.push({ time: wrapTime, beat: loop.start, bps: seg.bps });
      sched = loop.start;
      scheduleDecksAt(wrapTime, loop.start, loop.end, true);
      continue;
    }
    if (target > sched) {
      scheduleSynthRange(sched, target, loop && sched < loop.end ? loop.end : Infinity);
      sched = target;
    }
    break;
  }
  const end = mixEnd();
  if (!player.rec && !activeLoop() && end > 0 && heardBeat() >= Math.max(audioEnd(), barCeil(synthEnd(state.project))) + 0.5) {
    stop();
    seek(0);
  }
}

let clock = null;
function startClock() {
  if (clock) return;
  const url = URL.createObjectURL(new Blob(['setInterval(() => postMessage(0), 25)'], { type: 'text/javascript' }));
  clock = new Worker(url);
  clock.onmessage = tick;
}

function silenceDecks() {
  for (const v of voices.values()) v.stop();
  voices.clear();
  for (const v of loopGhosts) v.stop();
  loopGhosts.clear();
}
function stopSynthScheduled() {
  for (const g of graphs.values()) g.stopScheduled();
}

function sync() {
  if (!state.project) return;
  loadStems();
  syncSynthGraphs();
  syncDeckChains();
  liveFx?.syncTempo();
  if (ctx) master.gain.setTargetAtTime(state.project.master, ctx.currentTime, 0.01);
  if (player.waiting && !player.loading) { player.waiting = false; begin(); return; }
  if (!player.playing || player.waiting || (braking && !player.rec)) return;

  const hasAudio = readyDecks().length > 0;
  if (state.project.bpm !== playTempo) {
    if (hasAudio) { hold(); return; }
    const now = ctx.currentTime, last = segs[segs.length - 1], bps = state.project.bpm / 60;
    if (last.time > now) last.bps = bps;
    else segs.push({ time: now, beat: beatAtTime(now), bps });
    playTempo = state.project.bpm;
  }
  const lk = loopKeyOf();
  if (lk !== playLoopKey) {
    playLoopKey = lk;
    const b = Math.max(0, heardBeat());
    silenceDecks();
    stopSynthScheduled();
    beginAt(b, 0.03);
    return;
  }

  const seen = new Set();
  const time = ctx.currentTime + 0.03, beat = beatAtTime(time);
  const loop = activeLoop();
  const limit = loop && beat < loop.end ? loop.end : Infinity;
  for (const x of readyDecks()) {
    const dest = deckChainFor(x.d).input;
    for (const [stem] of stemsOf(x.song)) {
      const key = `${x.d}/${stem}`, url = urlOf(x, stem), place = placeOf(x), curve = curveOf(x, stem), old = voices.get(key);
      seen.add(key);
      const buffer = bufferOf(url);
      if (old && (old.url === url ? old.place === place : !buffer && old.song === x.deck.id)) {
        old.level.gain.setTargetAtTime(levelOf(x.deck, stem), ctx.currentTime, 0.01);
        if (old.url === url && old.curve !== curve) { old.recurve(time, beat); old.curve = curve; }
        continue;
      }
      old?.stop();
      voices.delete(key);
      if (!buffer) continue;
      const deckStart = player.rec ? Math.max(beat, player.rec.start >= BAR ? player.rec.start - BAR : player.rec.start) : beat;
      const deckTime = time + ((deckStart - beat) * 60) / state.project.bpm;
      voices.set(key, { ...startVoice(dest, x, stem, buffer, deckTime, deckStart, state.project.bpm, limit), url, place, curve, song: x.deck.id });
    }
  }
  for (const [key, v] of voices) if (!seen.has(key)) { v.stop(); voices.delete(key); }
}

function beginAt(beat, delay = 0.06) {
  frozen = null;
  startClock();
  const t0 = ctx.currentTime + delay;
  playTempo = state.project.bpm;
  playLoopKey = loopKeyOf();
  segs = [{ time: t0, beat, bps: playTempo / 60 }];
  sched = beat;
  const loop = activeLoop();
  const limit = loop && beat < loop.end ? loop.end : Infinity;
  const deckBeat = player.rec ? Math.max(0, beat) : beat;
  const deckTime = t0 + ((deckBeat - beat) * 60) / playTempo;
  scheduleDecksAt(deckTime, deckBeat, limit, false);
  scheduleSynthRange(beat, beat, limit, true);
  tick();
}

function begin() {
  const startBeat = player.rec ? player.rec.start - BAR : player.pos;
  beginAt(startBeat, 0.08);
  emit('transport');
}

function hold() {
  player.pos = Math.max(0, heardBeat());
  silenceDecks();
  stopSynthScheduled();
  player.waiting = true;
  emit('transport');
  sync();
}

/* ---------- Taşıma ---------- */

export async function play() {
  if (player.playing) return;
  const end = mixEnd();
  if (!end) return;
  ensureAudio();
  if (ctx.state !== 'running') await ctx.resume();
  const loop = activeLoop();
  if (!loop && player.pos >= end - 0.05) player.pos = 0;
  if (loop && (player.pos < loop.start || player.pos >= loop.end)) player.pos = loop.start;
  for (const [url, e] of buffers) if (e.error) buffers.delete(url);
  player.playing = true;
  player.waiting = true;
  sync();
  emit('transport');
}

export function stop() {
  if (!player.playing) return null;
  releaseAllLiveFx();
  const beat = heardBeat(), rec = player.rec;
  let clip = null;
  if (rec) {
    for (const n of rec.open.values()) n.d = Math.max(0.1, beat - rec.start - n.t);
    player.rec = null;
    const notes = prefs.quant ? quantize(rec.notes, QUANT) : rec.notes;
    if (notes.length) clip = edit((p) => { const t = findTrack(p, rec.trackId); return t && placeRecording(t, rec.start, notes); });
    if (clip) { state.noteClips.clear(); state.noteClips.add(clip.id); state.focus = 'synth'; emit('select'); }
  }
  player.playing = false;
  player.waiting = false;
  silenceDecks();
  stopSynthScheduled();
  player.pos = rec ? rec.start : Math.max(0, beat);
  emit('transport');
  if (rec && !clip && beat > rec.start + 1) emit('toast', 'Kayıtta hiç nota yok. Geri sayım bitince klavyenle çalmaya başla.');
  return clip;
}

export const toggle = () => (player.playing ? stop() : play());

export function seek(beat) {
  beat = Math.max(0, beat);
  if (player.rec) return;
  player.pos = beat;
  if (player.playing && !player.waiting) {
    silenceDecks();
    stopSynthScheduled();
    beginAt(beat, 0.03);
  }
  emit('transport');
}

export async function record() {
  if (player.rec) { stop(); return; }
  if (!selectedTrack()) { emit('toast', 'Kayıt için önce bir Synthesizer veya Davul kanalı ekle.'); return; }
  if (player.playing) stop();
  ensureAudio();
  if (ctx.state !== 'running') await ctx.resume();
  const at = Math.floor(player.pos / BAR + 1e-6) * BAR;
  player.rec = { trackId: state.trackId, start: at, notes: [], open: new Map() };
  player.playing = true;
  player.waiting = true;
  state.focus = 'synth';
  sync();
  emit('transport');
}

/* ---------- Canlı çalma: Gam Kilidi + Tek Tuş Akor + BPM Arpeggiator ---------- */

export const live = new Map(); // voiceKey -> { voice, p, trackId }
const heldDirect = new Map();  // src -> [voiceKey, ...]
const arpHeld = new Map();     // src -> [pitch, ...]
let arpTimer = null;
let arpStep = 0;
let arpVoiceKey = null;

function rawNoteOn(key, p, v = 0.8) {
  const track = selectedTrack();
  if (!track || live.has(key)) return;
  ensureAudio();
  syncSynthGraphs();
  const graph = graphs.get(track.id);
  if (!graph) return;
  const voice = graph.start(p, v, ctx.currentTime, true);
  live.set(key, { voice, p, trackId: track.id });
  const rec = player.rec;
  if (rec && rec.trackId === track.id && !player.waiting) {
    const beat = heardBeat();
    if (beat > rec.start - 0.5) {
      const note = newNote(p, Math.max(0, beat - rec.start), 0.25, v);
      rec.notes.push(note);
      if (track.type !== 'drum') rec.open.set(key, note);
    }
  }
  emit('live');
}

function rawNoteOff(key) {
  const held = live.get(key);
  if (!held) return;
  live.delete(key);
  held.voice.release(ctx.currentTime);
  const rec = player.rec, note = rec?.open.get(key);
  if (note) { note.d = Math.max(0.1, heardBeat() - rec.start - note.t); rec.open.delete(key); }
  emit('live');
}

function arpPool() {
  const set = new Set();
  for (const list of arpHeld.values()) for (const p of list) set.add(p);
  return [...set].sort((a, b) => a - b);
}

function stopArp() {
  clearTimeout(arpTimer);
  arpTimer = null;
  if (arpVoiceKey) { rawNoteOff(arpVoiceKey); arpVoiceKey = null; }
}

function stepArp() {
  const pool = arpPool();
  const track = selectedTrack();
  if (!pool.length || !track || track.type === 'drum' || prefs.arpMode === 'off') {
    stopArp();
    return;
  }
  if (arpVoiceKey) { rawNoteOff(arpVoiceKey); arpVoiceKey = null; }
  const mode = prefs.arpMode;
  let pitch;
  if (mode === 'random') {
    pitch = pool[Math.floor(Math.random() * pool.length)];
  } else if (mode === 'down') {
    pitch = pool[pool.length - 1 - (arpStep % pool.length)];
  } else if (mode === 'updown' && pool.length > 1) {
    const span = pool.length * 2 - 2;
    const idx = arpStep % span;
    pitch = pool[idx < pool.length ? idx : span - idx];
  } else {
    pitch = pool[arpStep % pool.length];
  }
  arpStep++;
  const stepMs = (60 / (state.project?.bpm || 120)) * (prefs.arpRate || 0.25) * 1000;
  arpVoiceKey = `arp#${arpStep}`;
  rawNoteOn(arpVoiceKey, pitch, 0.8);
  const curKey = arpVoiceKey;
  setTimeout(() => { if (live.has(curKey)) rawNoteOff(curKey); }, Math.max(30, stepMs * 0.8));
  arpTimer = setTimeout(stepArp, Math.max(40, stepMs));
}

export function noteOn(src, p, v = 0.8) {
  const track = selectedTrack();
  if (!track) return;
  if (track.type === 'drum') {
    if (heldDirect.has(src)) return;
    heldDirect.set(src, [src]);
    rawNoteOn(src, p, v);
    return;
  }
  if (heldDirect.has(src) || arpHeld.has(src)) return;
  const sc = activeScale();
  const baseP = prefs.scaleLock && sc.mode !== 'off' ? snapToScale(p, sc.root, sc.mode) : p;
  const pitches = chordNotes(baseP, sc.root, sc.mode, prefs.chordMode);

  if (prefs.arpMode !== 'off') {
    const wasEmpty = arpHeld.size === 0;
    arpHeld.set(src, pitches);
    if (wasEmpty) { arpStep = 0; stepArp(); }
    return;
  }
  const keys = pitches.map((pitch, i) => `${src}#${i}`);
  heldDirect.set(src, keys);
  pitches.forEach((pitch, i) => rawNoteOn(keys[i], pitch, v));
}

export function noteOff(src) {
  if (arpHeld.has(src)) {
    arpHeld.delete(src);
    if (!arpHeld.size) stopArp();
  }
  const keys = heldDirect.get(src);
  if (keys) {
    heldDirect.delete(src);
    for (const k of keys) rawNoteOff(k);
  }
}

export function allNotesOff() {
  arpHeld.clear();
  stopArp();
  for (const src of [...heldDirect.keys()]) noteOff(src);
  for (const k of [...live.keys()]) rawNoteOff(k);
}

export function preview(track, p) {
  if (!track) return;
  ensureAudio();
  syncSynthGraphs();
  graphs.get(track.id)?.schedule(p, 0.7, ctx.currentTime, 0.22);
}

export function soundingNotes(track, beat) {
  const out = new Set();
  if (!track) return out;
  for (const c of track.clips) {
    if (beat < c.start || beat >= clipEnd(c)) continue;
    for (const n of c.notes) if (c.start + n.t <= beat && beat < c.start + n.t + Math.max(0.12, n.d)) out.add(n.p);
  }
  return out;
}

/* ---------- Ölçer ve anlık düzey ---------- */

const waveBuf = new Float32Array(2048);
export function level() {
  if (!analyser) return 0;
  analyser.getFloatTimeDomainData(waveBuf);
  let peak = 0;
  for (const v of waveBuf) peak = Math.max(peak, Math.abs(v));
  return peak;
}
export function waveData() {
  if (!analyser) return null;
  analyser.getFloatTimeDomainData(waveBuf);
  return waveBuf;
}

export function applyLevels() {
  if (!ctx || !state.project) return;
  master.gain.setTargetAtTime(state.project.master, ctx.currentTime, 0.01);
  for (const x of readyDecks()) for (const [stem] of stemsOf(x.song)) {
    voices.get(`${x.d}/${stem}`)?.level.gain.setTargetAtTime(levelOf(x.deck, stem), ctx.currentTime, 0.01);
  }
  syncSynthGraphs();
}

let syncTimer;
on('change songs', () => {
  syncSynthGraphs();
  syncDeckChains();
  clearTimeout(syncTimer);
  syncTimer = setTimeout(sync, 200);
});
on('live-edit', () => { syncSynthGraphs(); });
on('project', () => {
  releaseAllLiveFx();
  player.rec = null;
  if (player.playing) { player.playing = false; player.waiting = false; silenceDecks(); stopSynthScheduled(); }
  allNotesOff();
  player.pos = 0;
  syncSynthGraphs();
  syncDeckChains();
  loadStems();
  emit('transport');
});
on('select', () => { if (!player.rec) allNotesOff(); });

/* ---------- Birleşik Dışa Aktarma (6 kanallı desteler + EQ/DJ Filtre + Synth/Sidechain) ---------- */

export async function renderMix() {
  const p = state.project;
  const solo = hasSynthSolo(p);
  const decks = solo ? [] : readyDecks().filter((x) => x.deck.clips.length && stemsOf(x.song).some(([s]) => x.deck.stems[s]?.on && x.deck.stems[s].gain * x.deck.gain > 0));
  const audibleSynth = audibleSynthTracks(p);
  const synths = p.tracks.filter((t) => t.clips.length && audibleSynth.has(t.id));
  if (!decks.length && !synths.length) throw new Error('Kaydedilecek ses yok: bütün kanallar kapalı ya da proje boş.');

  const audioSegs = decks.flatMap((x) => segmentsOf(x.song, x.deck));
  const synthClips = synths.flatMap((t) => t.clips);
  const starts = [...audioSegs.map((s) => s.start), ...synthClips.map((c) => c.start)];
  const ends = [...audioSegs.map((s) => s.end), ...synthClips.map(clipEnd)];
  const from = Math.min(...starts), to = Math.max(...ends);
  const tempo = p.bpm;
  const tail = synths.length ? synthTailSeconds(p) : 0;
  const totalSec = ((to - from) * 60) / tempo + tail;

  const off = new OfflineAudioContext(2, Math.max(RATE, Math.ceil(totalSec * RATE)), RATE);
  const out = off.createGain();
  out.gain.value = p.master;
  out.connect(off.destination);

  for (const x of decks) {
    const chain = createDeckFxChain(off, out, x.deck.fx || defaultDeckFx());
    for (const [stem] of stemsOf(x.song)) {
      const st = x.deck.stems[stem];
      if (!st?.on || !(st.gain * x.deck.gain)) continue;
      const buffer = bufferOf(urlOf(x, stem));
      if (!buffer) throw new Error('Ses hâlâ hazırlanıyor. Birkaç saniye sonra yeniden dene.');
      startVoice(chain.input, x, stem, buffer, 0, from, tempo, Infinity, true);
    }
  }
  scheduleSynthOffline(off, out, p, from, to, tempo);

  const rendered = await off.startRendering();
  const minSamples = Math.ceil((((to - from) * 60) / tempo) * RATE);
  return encodeWav(rendered, minSamples);
}

function encodeWav(audioBuffer, minSamples) {
  const l = audioBuffer.getChannelData(0), r = audioBuffer.getChannelData(1);
  let n = l.length;
  while (n > minSamples && Math.abs(l[n - 1]) < 3e-4 && Math.abs(r[n - 1]) < 3e-4) n--;
  let peak = 0;
  for (let i = 0; i < n; i++) peak = Math.max(peak, Math.abs(l[i]), Math.abs(r[i]));
  const scale = peak > 0.98 ? 0.98 / peak : 1;
  const view = new DataView(new ArrayBuffer(44 + n * 4));
  const text = (at, s) => { for (let i = 0; i < s.length; i++) view.setUint8(at + i, s.charCodeAt(i)); };
  text(0, 'RIFF'); view.setUint32(4, 36 + n * 4, true); text(8, 'WAVEfmt ');
  view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 2, true);
  view.setUint32(24, RATE, true); view.setUint32(28, RATE * 4, true);
  view.setUint16(32, 4, true); view.setUint16(34, 16, true);
  text(36, 'data'); view.setUint32(40, n * 4, true);
  for (let i = 0, at = 44; i < n; i++, at += 4) {
    view.setInt16(at, Math.round(l[i] * scale * 32767), true);
    view.setInt16(at + 2, Math.round(r[i] * scale * 32767), true);
  }
  return { blob: new Blob([view], { type: 'audio/wav' }), cut: scale < 1 ? -20 * Math.log10(scale) : 0 };
}

export async function toMp3(blob) {
  return (await api('mp3', { method: 'POST', body: blob, headers: { 'Content-Type': 'application/octet-stream' } })).blob();
}
