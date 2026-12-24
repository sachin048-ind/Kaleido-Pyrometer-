/*
 * G1509: KALEIDO PYROMETER
 * ---------------------------------------------------------------------------
 * HOW TO PLAY
 *   The rose window is a ring of glass shards. Each shard has a mirror partner
 *   on the other side of the vertical axis, and each pair feeds a kiln.
 *   Rotate shards until a pair mirrors itself (the axis line turns green).
 *   A matched pair pulls its kiln toward the target temperature; a mismatched
 *   pair lets it heat. Keep every kiln in its safe band long enough to win.
 *   In Level 2 the central kiln is fed by all pairs together, axes drift off
 *   alignment, and sentries listen for noise from the walkway.
 *
 * CONTROLS
 *   Left/Right or A/D   select shard            (or click a shard)
 *   Up / Down or W/S    outer petal (fine, quiet tuning) / inner shard
 *   Q / E or wheel      rotate the selected shard
 *   Shift               quiet, half-speed rotation
 *   Space               snap and lock a nearly matched pair (loud)
 *   V                   vent the selected pair's kiln (medium noise)
 *   P / Esc             pause
 *   R                   restart level instantly
 *   N                   next level (after a win)
 *   M                   menu (from pause, win or lose)
 *   K                   mute
 *   F3                  FPS readout
 *
 * WIN / LOSE
 *   Win : every pair tuned at least once, then all kilns held in the safe band
 *         (10s on Level 1, 25s on Level 2) with all cores intact.
 *   Lose: any core melts, the alert limit is reached, or the timer runs out.
 * ---------------------------------------------------------------------------
 */
(() => {
  'use strict';

  /* ===================== CONFIG (all tuning lives here) ===================== */

  const CONFIG = {
    width: 960,
    height: 640,
    maxDt: 0.05,

    window: { x: 310, y: 285, radius: 170, hubRadius: 38, petalOuter: 192, chamberDist: 222, shardCount: 8 },

    rotation: {
      speed: 1.6,            // rad/s
      quietMul: 0.5,         // Shift
      fineMul: 0.3,          // outer petal ring
      easing: 14,
      wheelStep: 0.1,        // rad per wheel notch
    },

    snap: { rangeMul: 1.8, rangeExtra: 0.07, cooldown: 1.2 },
    vent: { cooling: 35, cooldown: 4, hubShare: 0.5 },

    noise: {
      rotatePerSec: 32,
      quietPerSec: 16,
      fineNoiseMul: 0.45,
      snapSpike: 55,
      ventSpike: 30,
      decayPerSec: 14,
    },

    sentry: {
      suspicionTime: 1.2,
      alertKeepRatio: 0.75,  // noise still above threshold*this after suspicion => alert
      alertTime: 2,
      cooldown: 4,
      y: 612,
      patrolMin: 30,
      patrolMax: 930,
    },

    kiln: {
      safeMin: 575,
      safeMax: 690,
      target: 630,
      minTemp: 450,
      maxTemp: 900,
      warnMargin: 20,
      recoverPerSec: 2,
    },

    meltDelay: 1.6,
    maxParticles: 220,

    drift: { extraMin: 0.35, extraMax: 0.9, warnCountdown: 6 },

    levels: {
      one: {
        shards: 6, zones: 3, sentries: [], timer: 100,
        tolerance: 0.24,     // ~14 deg
        heatRate: 3, coolRate: 14, meltRate: 3, misalignMul: 1.5, spike: 20,
        driftInterval: 18, driftGrace: 30, lockTime: 6, holdToWin: 10,
        noiseThreshold: 70, alertLimit: 3,
        startTemps: [590, 610, 580],
      },
      two: {
        shards: 8, zones: 5,
        sentries: [
          { x: 640, dir: 1, speed: 55, hearingRadius: 175 },
          { x: 900, dir: -1, speed: 85, hearingRadius: 160 },
        ],
        timer: 120,
        tolerance: 0.14,     // ~8 deg
        heatRate: 4, coolRate: 16, meltRate: 4.5, misalignMul: 2, spike: 35,
        driftInterval: 8, driftGrace: 10, lockTime: 6, holdToWin: 25,
        noiseThreshold: 45, alertLimit: 3,
        startTemps: [590, 600, 580, 595, 590],
      },
    },

    hud: { x: 632, y: 10, w: 318, h: 520, pad: 14 },
    font: 'Georgia, "Times New Roman", serif',
  };

  const LEVELS = [
    {
      name: 'Level 1: The First Firing',
      objective: 'Tune all three pairs, then hold every kiln in its band for 10s.',
      tips: [
        'Select a shard with the arrows or a click.',
        'Rotate with Q / E until the mirror line turns green.',
        'Press Space to snap and lock the pair.',
        'No sentries tonight. Take your time.',
      ],
      guided: true,
      ...CONFIG.levels.one,
    },
    {
      name: 'Level 2: The Listening Nave',
      objective: 'Five kilns, two sentries. Hold all safe bands for 25s.',
      tips: [
        'The hub kiln is fed by all four pairs together.',
        'Axes slip about every 8s. Fix the flashing pair.',
        'Snap only in a quiet window, or the sentries hear it.',
        'Shift, or the outer petal ring, rotates quietly. V vents heat.',
      ],
      guided: false,
      ...CONFIG.levels.two,
    },
  ];

  const STATES = { MENU: 'MENU', PLAYING: 'PLAYING', PAUSED: 'PAUSED', WIN: 'WIN', LOSE: 'LOSE' };
  const TAU = Math.PI * 2;
  const GLASS = ['#c2334d', '#d9822b', '#c9b037', '#2f9e6b', '#2b8fb8', '#3f59c4', '#7a46b8', '#b23f8e'];

  /* ===================== Helpers ===================== */

  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const lerp = (a, b, t) => a + (b - a) * t;
  const rand = (a, b) => a + Math.random() * (b - a);
  const wrapPi = (a) => {
    const m = (a + Math.PI) % TAU;
    return (m < 0 ? m + TAU : m) - Math.PI;
  };
  const wrapTau = (a) => ((a % TAU) + TAU) % TAU;
  const easeOutBack = (t) => 1 + 2.7 * Math.pow(t - 1, 3) + 1.7 * Math.pow(t - 1, 2);
  const deg = (r) => Math.round((r * 180) / Math.PI);
  const rgba = (hex, a) => {
    const n = parseInt(hex.slice(1), 16);
    return `rgba(${n >> 16},${(n >> 8) & 255},${n & 255},${a})`;
  };

  /* ===================== Canvas and global state ===================== */

  const canvas = document.getElementById('game');
  const ctx = canvas.getContext('2d');
  const W = CONFIG.width;
  const H = CONFIG.height;
  const WIN_CFG = CONFIG.window;

  const loadUnlocked = () => {
    try { return localStorage.getItem('kp_unlocked2') === '1'; } catch (e) { return false; }
  };
  const saveUnlocked = () => {
    try { localStorage.setItem('kp_unlocked2', '1'); } catch (e) { /* storage may be blocked */ }
  };

  const state = {
    gameState: STATES.MENU,
    stateTime: 0,
    time: 0,
    fade: 1,
    fps: 60,
    showFps: false,
    level: null,
    levelIndex: 0,
    unlocked2: loadUnlocked(),
    howTo: false,
    muted: false,
  };

  const input = { held: new Set(), mouse: { x: W / 2, y: H / 2 }, buttons: [] };

  function changeState(next) {
    const prev = state.gameState;
    state.gameState = next;
    state.stateTime = 0;
    input.held.clear();
    input.buttons = [];
    if (prev === STATES.MENU || next === STATES.MENU) state.fade = 1;
    if (next === STATES.WIN) audio.jingle(true);
    if (next === STATES.LOSE) audio.jingle(false);
  }

  /* ===================== Audio (procedural WebAudio) ===================== */

  const audio = {
    ac: null,
    master: null,
    hum: null,
    roar: null,
    noiseBuf: null,

    unlock() {
      if (!this.ac) {
        const AC = window.AudioContext || window.webkitAudioContext;
        if (!AC) return;
        this.ac = new AC();
        this.master = this.ac.createGain();
        this.master.gain.value = state.muted ? 0 : 0.6;
        this.master.connect(this.ac.destination);
        const len = this.ac.sampleRate * 2;
        this.noiseBuf = this.ac.createBuffer(1, len, this.ac.sampleRate);
        const data = this.noiseBuf.getChannelData(0);
        for (let i = 0; i < len; i++) data[i] = Math.random() * 2 - 1;
        this.hum = this.loop('bandpass', 420, 6, 68);
        this.roar = this.loop('lowpass', 220, 0.8, 0);
      }
      if (this.ac.state === 'suspended') this.ac.resume();
    },

    loop(type, freq, q, oscFreq) {
      const gain = this.ac.createGain();
      gain.gain.value = 0;
      gain.connect(this.master);
      const filter = this.ac.createBiquadFilter();
      filter.type = type;
      filter.frequency.value = freq;
      filter.Q.value = q;
      filter.connect(gain);
      const src = this.ac.createBufferSource();
      src.buffer = this.noiseBuf;
      src.loop = true;
      src.connect(filter);
      src.start();
      if (oscFreq) {
        const osc = this.ac.createOscillator();
        const og = this.ac.createGain();
        osc.type = 'sawtooth';
        osc.frequency.value = oscFreq;
        og.gain.value = 0.25;
        osc.connect(og);
        og.connect(gain);
        osc.start();
      }
      return { gain, filter };
    },

    setLoops(humLevel, heat) {
      if (!this.ac) return;
      const t = this.ac.currentTime;
      this.hum.gain.gain.setTargetAtTime(humLevel * 0.25, t, 0.05);
      this.roar.gain.gain.setTargetAtTime(heat * heat * 0.45, t, 0.2);
      this.roar.filter.frequency.setTargetAtTime(150 + heat * 500, t, 0.2);
    },

    setMuted(m) {
      state.muted = m;
      if (this.master) this.master.gain.value = m ? 0 : 0.6;
    },

    tone(freq, dur, type, vol, delay = 0, endFreq = 0) {
      if (!this.ac) return;
      const t = this.ac.currentTime + delay;
      const o = this.ac.createOscillator();
      const g = this.ac.createGain();
      o.type = type;
      o.frequency.setValueAtTime(freq, t);
      if (endFreq) o.frequency.exponentialRampToValueAtTime(endFreq, t + dur);
      g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(vol, t + 0.01);
      g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
      o.connect(g);
      g.connect(this.master);
      o.start(t);
      o.stop(t + dur + 0.05);
    },

    burst(freq, dur, vol, delay = 0) {
      if (!this.ac) return;
      const t = this.ac.currentTime + delay;
      const src = this.ac.createBufferSource();
      src.buffer = this.noiseBuf;
      const f = this.ac.createBiquadFilter();
      f.type = 'highpass';
      f.frequency.value = freq;
      const g = this.ac.createGain();
      g.gain.setValueAtTime(vol, t);
      g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
      src.connect(f);
      f.connect(g);
      g.connect(this.master);
      src.start(t, Math.random());
      src.stop(t + dur + 0.02);
    },

    chime() {
      [1046, 1568, 2093, 2637].forEach((f, i) => this.tone(f, 0.9 - i * 0.12, 'sine', 0.22, i * 0.035));
      this.burst(5000, 0.06, 0.3);
    },
    crack() {
      this.burst(2500, 0.12, 0.7);
      this.burst(1200, 0.2, 0.4, 0.07);
      this.tone(180, 0.2, 'square', 0.15, 0, 60);
    },
    huh() { this.tone(170, 0.35, 'triangle', 0.4, 0, 290); },
    alarm() {
      for (let i = 0; i < 6; i++) {
        this.tone(i % 2 ? 660 : 880, 0.22, 'square', 0.14, i * 0.16);
        this.tone(i % 2 ? 1650 : 2200, 0.18, 'sine', 0.08, i * 0.16);
      }
    },
    vent() { this.burst(900, 0.6, 0.35); },
    click() { this.tone(900, 0.06, 'triangle', 0.15); },
    jingle(win) {
      const notes = win ? [523, 659, 784, 1046, 1318] : [392, 349, 311, 233];
      notes.forEach((f, i) => this.tone(f, 0.5, win ? 'triangle' : 'sawtooth', win ? 0.25 : 0.12, i * 0.16));
    },
  };

  /* ===================== Level construction ===================== */

  // Wedges start at the top, so the vertical mirror axis always falls on a
  // boundary and shard i pairs with shard n-1-i (never with itself).
  function createShards(n) {
    const size = TAU / n;
    return Array.from({ length: n }, (_, i) => ({
      id: i,
      angleStart: -Math.PI / 2 + i * size,
      angleEnd: -Math.PI / 2 + (i + 1) * size,
      mid: -Math.PI / 2 + (i + 0.5) * size,
      color: GLASS[Math.min(i, n - 1 - i) % GLASS.length],
      rotation: 0,
      visRot: 0,
      vel: 0,
      mirrorId: n - 1 - i,
      zoneId: Math.min(i, n - 1 - i),
      glow: 0,
    }));
  }

  function createLevelState(index) {
    const cfg = LEVELS[index];
    const shards = createShards(cfg.shards || WIN_CFG.shardCount);
    const pairCount = shards.length / 2;

    const pairs = Array.from({ length: pairCount }, (_, k) => {
      const a = shards[k];
      const b = shards[a.mirrorId];
      // For mirrored glass the rotations must cancel: a.rotation + b.rotation = 0.
      a.rotation = rand(-1.4, 1.4);
      const offset = rand(0.7, 1.8) * (Math.random() < 0.5 ? -1 : 1);
      b.rotation = wrapPi(-a.rotation + offset);
      a.visRot = a.rotation;
      b.visRot = b.rotation;
      return { id: k, a: a.id, b: b.id, error: 0, quality: 0, matched: false, locked: 0, misaligned: null, tuned: false };
    });

    const zones = [];
    for (let z = 0; z < cfg.zones; z++) {
      const hub = z >= pairCount;
      let x = WIN_CFG.x;
      let y = WIN_CFG.y;
      if (!hub) {
        const angle = z % 2 === 0 ? shards[z].mid : Math.PI - shards[z].mid;
        x += Math.cos(angle) * WIN_CFG.chamberDist;
        y += Math.sin(angle) * WIN_CFG.chamberDist;
      }
      const pairIds = hub ? pairs.map((p) => p.id) : [z];
      zones.push({
        id: z,
        name: hub ? 'Hub' : `Kiln ${'ABCD'[z]}`,
        hub,
        x,
        y,
        temp: cfg.startTemps[z],
        safeMin: CONFIG.kiln.safeMin,
        safeMax: CONFIG.kiln.safeMax,
        coreHealth: 100,
        pairIds,
        shardIds: pairIds.flatMap((k) => [pairs[k].a, pairs[k].b]),
        dripTimer: 0,
      });
    }

    const sentries = cfg.sentries.map((s) => ({
      x: s.x,
      y: CONFIG.sentry.y,
      dir: s.dir,
      face: s.dir,
      speed: s.speed,
      state: 'PATROL',
      hearingRadius: s.hearingRadius,
      timer: 0,
      cooldown: 0,
      ring: 0,
      walk: 0,
    }));

    return {
      cfg,
      index,
      shards,
      pairs,
      zones,
      sentries,
      particles: [],
      popups: [],
      rings: [],
      selected: 0,
      outer: false,
      noise: 0,
      noiseShown: 0,
      ringTimer: 0,
      alerts: 0,
      time: 0,
      timeLeft: cfg.timer,
      hold: 0,
      driftTimer: cfg.driftGrace,
      snapCooldown: 0,
      ventCooldown: 0,
      wheel: 0,
      rotating: false,
      flash: 0,
      flashColor: '#ffffff',
      shake: 0,
      meltTimer: 0,
      matchSum: 0,
      hintStep: 0,
      intro: false,
      loseReason: '',
      stats: null,
    };
  }

  function startLevel(index, showIntro) {
    state.levelIndex = index;
    state.level = createLevelState(index);
    state.level.intro = showIntro;
    updatePairs(state.level);
    changeState(STATES.PLAYING);
  }

  function toMenu() {
    state.level = null;
    state.howTo = false;
    changeState(STATES.MENU);
  }

  /* ===================== Gameplay logic ===================== */

  const centroid = (shard, radius = WIN_CFG.radius * 0.66) => ({
    x: WIN_CFG.x + Math.cos(shard.mid) * radius,
    y: WIN_CFG.y + Math.sin(shard.mid) * radius,
  });

  const pairOf = (lv, shardId) => lv.pairs[lv.shards[shardId].zoneId];

  const canHear = (sentry) => Math.abs(sentry.x - WIN_CFG.x) <= sentry.hearingRadius;

  const isQuiet = (lv) => lv.sentries.every((s) => !canHear(s) && s.state === 'PATROL');

  const canAct = () => state.gameState === STATES.PLAYING && state.level && !state.level.intro && state.level.meltTimer <= 0;

  function addPopup(lv, x, y, text, color) {
    lv.popups.push({ x, y, text, color, life: 1.2 });
    if (lv.popups.length > 12) lv.popups.shift();
  }

  function addParticle(lv, p) {
    if (lv.particles.length >= CONFIG.maxParticles) lv.particles.shift();
    p.max = p.life;
    lv.particles.push(p);
  }

  function addNoise(lv, amount, ring) {
    lv.noise = clamp(lv.noise + amount, 0, 100);
    if (ring && lv.rings.length < 10) lv.rings.push({ r: WIN_CFG.hubRadius, life: 1 });
  }

  function updatePairs(lv) {
    for (const p of lv.pairs) {
      const a = lv.shards[p.a];
      const b = lv.shards[p.b];
      p.error = Math.abs(wrapPi(a.rotation + b.rotation));
      p.quality = 1 - clamp((p.error - lv.cfg.tolerance) / (Math.PI / 2), 0, 1);
      const was = p.matched;
      p.matched = p.error <= lv.cfg.tolerance;
      if (p.matched) {
        p.tuned = true;
        p.misaligned = null;
        if (!was) {
          a.glow = 1;
          b.glow = 1;
        }
      }
    }
  }

  function trySnap() {
    const lv = state.level;
    const shard = lv.shards[lv.selected];
    const pair = pairOf(lv, shard.id);
    const at = centroid(shard);
    if (pair.locked > 0) return addPopup(lv, at.x, at.y, 'LOCKED', '#a9d6ff');
    if (lv.snapCooldown > 0) return addPopup(lv, at.x, at.y, 'WAIT', '#c9c2e8');
    if (pair.error > lv.cfg.tolerance * CONFIG.snap.rangeMul + CONFIG.snap.rangeExtra) {
      return addPopup(lv, at.x, at.y, 'TOO FAR', '#ff9a8a');
    }
    const partner = lv.shards[shard.mirrorId];
    shard.rotation = wrapPi(-partner.rotation);
    shard.vel = 0;
    partner.vel = 0;
    lv.wheel = 0;
    pair.locked = lv.cfg.lockTime;
    lv.snapCooldown = CONFIG.snap.cooldown;
    lv.flash = 0.45;
    lv.flashColor = '#cfefff';
    shard.glow = 1.6;
    partner.glow = 1.6;
    updatePairs(lv);
    for (const s of [shard, partner]) {
      const c = centroid(s);
      addPopup(lv, c.x, c.y - 10, 'MATCH!', '#8dffb0');
      for (let i = 0; i < 18; i++) {
        const a = rand(0, TAU);
        const v = rand(40, 170);
        addParticle(lv, { x: c.x, y: c.y, vx: Math.cos(a) * v, vy: Math.sin(a) * v, g: 120, life: rand(0.3, 0.8), color: '#e6f7ff', size: rand(1.5, 3) });
      }
    }
    addNoise(lv, CONFIG.noise.snapSpike, true);
    audio.chime();
    return undefined;
  }

  function tryVent() {
    const lv = state.level;
    const shard = lv.shards[lv.selected];
    const at = centroid(shard);
    if (lv.ventCooldown > 0) return addPopup(lv, at.x, at.y, 'VENT COOLING', '#c9c2e8');
    const pair = pairOf(lv, shard.id);
    for (const z of lv.zones) {
      if (!z.pairIds.includes(pair.id)) continue;
      z.temp = Math.max(CONFIG.kiln.minTemp, z.temp - CONFIG.vent.cooling * (z.hub ? CONFIG.vent.hubShare : 1));
      for (let i = 0; i < 14; i++) {
        addParticle(lv, { x: z.x + rand(-14, 14), y: z.y - 14, vx: rand(-20, 20), vy: rand(-90, -30), g: -20, life: rand(0.5, 1.1), color: '#b9c6e8', size: rand(3, 6) });
      }
    }
    lv.ventCooldown = CONFIG.vent.cooldown;
    addNoise(lv, CONFIG.noise.ventSpike, true);
    audio.vent();
    return undefined;
  }

  function updateRotation(lv, dt) {
    const keys = input.held;
    const dir = (keys.has('KeyE') ? 1 : 0) - (keys.has('KeyQ') ? 1 : 0);
    const quiet = keys.has('ShiftLeft') || keys.has('ShiftRight');
    let speed = CONFIG.rotation.speed;
    if (quiet) speed *= CONFIG.rotation.quietMul;
    if (lv.outer) speed *= CONFIG.rotation.fineMul;

    const selected = lv.shards[lv.selected];
    const locked = pairOf(lv, selected.id).locked > 0;
    let moved = 0;

    for (const s of lv.shards) {
      const target = s === selected && !locked ? dir * speed : 0;
      s.vel += (target - s.vel) * Math.min(1, dt * CONFIG.rotation.easing);
      if (Math.abs(s.vel) < 0.01 && target === 0) s.vel = 0;
      if (pairOf(lv, s.id).locked > 0) s.vel = 0;
      s.rotation = wrapPi(s.rotation + s.vel * dt);
      if (s === selected) moved += Math.abs(s.vel * dt);
    }

    if (locked) {
      lv.wheel = 0;
    } else if (lv.wheel !== 0) {
      const step = clamp(lv.wheel, -speed * dt, speed * dt);
      selected.rotation = wrapPi(selected.rotation + step);
      lv.wheel -= step;
      if (Math.abs(lv.wheel) < 1e-4) lv.wheel = 0;
      moved += Math.abs(step);
    }

    lv.rotating = moved > 0.001;
    if (lv.rotating) {
      let rate = quiet ? CONFIG.noise.quietPerSec : CONFIG.noise.rotatePerSec;
      if (lv.outer) rate *= CONFIG.noise.fineNoiseMul;
      addNoise(lv, rate * dt, false);
      lv.ringTimer -= dt;
      if (lv.ringTimer <= 0) {
        lv.ringTimer = quiet || lv.outer ? 0.7 : 0.3;
        addNoise(lv, 0, true);
      }
    }
  }

  function updateDrift(lv, dt) {
    lv.driftTimer -= dt;
    if (lv.driftTimer <= 0) {
      lv.driftTimer = lv.cfg.driftInterval;
      let pool = lv.pairs.filter((p) => p.locked <= 0 && p.matched);
      if (!pool.length) pool = lv.pairs.filter((p) => p.locked <= 0 && !p.misaligned);
      if (pool.length) knockOff(lv, pool[Math.floor(Math.random() * pool.length)]);
    }

    for (const p of lv.pairs) {
      const m = p.misaligned;
      if (!m || m.spiked) continue;
      m.countdown -= dt;
      if (m.countdown <= 0) {
        m.spiked = true;
        for (const z of lv.zones) {
          if (z.pairIds.includes(p.id)) z.temp = Math.min(CONFIG.kiln.maxTemp, z.temp + lv.cfg.spike / z.pairIds.length);
        }
        addPopup(lv, lv.zones[p.id].x, lv.zones[p.id].y - 34, 'HEAT SPIKE', '#ff6a4a');
      }
    }
  }

  function knockOff(lv, pair) {
    const shard = lv.shards[Math.random() < 0.5 ? pair.a : pair.b];
    const amount = lv.cfg.tolerance * 2 + rand(CONFIG.drift.extraMin, CONFIG.drift.extraMax);
    const partner = lv.shards[shard.mirrorId];
    shard.rotation = wrapPi(-partner.rotation + amount * (Math.random() < 0.5 ? -1 : 1));
    pair.misaligned = { shardId: shard.id, countdown: CONFIG.drift.warnCountdown, spiked: false };
    lv.flash = 0.35;
    lv.flashColor = '#ff3b30';
    const c = centroid(shard);
    addPopup(lv, c.x, c.y, 'MISALIGNED', '#ff7a6a');
    audio.crack();
    updatePairs(lv);
  }

  function updateZones(lv, dt) {
    const K = CONFIG.kiln;
    for (const z of lv.zones) {
      const list = z.pairIds.map((k) => lv.pairs[k]);
      const matchedShare = list.filter((p) => p.matched).length / list.length;
      const errorShare = list.reduce((sum, p) => sum + Math.min(1, p.error / (Math.PI / 2)), 0) / list.length;
      const misaligned = list.some((p) => p.misaligned);

      const pull = clamp((K.target - z.temp) * 2, -lv.cfg.coolRate, lv.cfg.coolRate);
      let heat = lv.cfg.heatRate * (0.6 + 0.4 * errorShare);
      if (misaligned) heat *= lv.cfg.misalignMul;
      z.temp = clamp(z.temp + (pull * matchedShare + heat * (1 - matchedShare)) * dt, K.minTemp, K.maxTemp);

      if (z.coreHealth <= 0) continue;
      if (z.temp > z.safeMax) {
        const over = (z.temp - z.safeMax) / 100;
        z.coreHealth = Math.max(0, z.coreHealth - lv.cfg.meltRate * (0.6 + over) * dt);
        z.dripTimer -= dt;
        if (z.dripTimer <= 0) {
          z.dripTimer = 0.25;
          addParticle(lv, { x: z.x + rand(-7, 7), y: z.y + 8, vx: 0, vy: rand(5, 20), g: 140, life: 0.7, color: '#ffb347', size: rand(2, 3.5) });
        }
        if (z.coreHealth <= 0) meltCore(lv, z);
      } else if (z.temp < z.safeMin) {
        z.coreHealth = Math.min(100, z.coreHealth + K.recoverPerSec * dt);
      }
    }
  }

  function meltCore(lv, zone) {
    lv.meltTimer = CONFIG.meltDelay;
    lv.loseReason = 'CORE MELTED';
    lv.shake = 1;
    lv.flash = 0.6;
    lv.flashColor = '#ffb347';
    addPopup(lv, zone.x, zone.y - 30, 'CORE MELTED', '#ffd27a');
    for (let i = 0; i < 50; i++) {
      addParticle(lv, { x: zone.x, y: zone.y, vx: rand(-140, 140), vy: rand(-180, 60), g: 260, life: rand(0.6, 1.4), color: i % 2 ? '#ffb347' : '#fff1c4', size: rand(2, 5) });
    }
    audio.crack();
  }

  function updateSentries(lv, dt) {
    const S = CONFIG.sentry;
    for (const s of lv.sentries) {
      const heard = canHear(s);
      const loud = lv.noise > lv.cfg.noiseThreshold;
      if (s.cooldown > 0) s.cooldown -= dt;

      if (s.state === 'PATROL') {
        s.x += s.dir * s.speed * dt;
        s.walk += dt * s.speed * 0.12;
        if (s.x >= S.patrolMax) { s.x = S.patrolMax; s.dir = -1; }
        if (s.x <= S.patrolMin) { s.x = S.patrolMin; s.dir = 1; }
        s.face = s.dir;
        if (loud && heard && s.cooldown <= 0) {
          s.state = 'SUSPICIOUS';
          s.timer = S.suspicionTime;
          s.face = WIN_CFG.x >= s.x ? 1 : -1;
          audio.huh();
        }
      } else if (s.state === 'SUSPICIOUS') {
        s.timer -= dt;
        if (s.timer <= 0) {
          if (lv.noise > lv.cfg.noiseThreshold * S.alertKeepRatio) {
            s.state = 'ALERT';
            s.timer = S.alertTime;
            lv.alerts += 1;
            lv.flash = 0.5;
            lv.flashColor = '#ff2a1f';
            audio.alarm();
          } else {
            s.state = 'PATROL';
          }
        }
      } else {
        s.timer -= dt;
        if (s.timer <= 0) {
          s.state = 'PATROL';
          s.cooldown = S.cooldown;
        }
      }

      const ringTarget = lv.noise > lv.cfg.noiseThreshold * 0.4 || s.state !== 'PATROL' ? 1 : 0;
      s.ring += (ringTarget - s.ring) * Math.min(1, dt * 5);
    }
  }

  function updateEffects(lv, dt) {
    for (let i = lv.particles.length - 1; i >= 0; i--) {
      const p = lv.particles[i];
      p.life -= dt;
      p.vy += p.g * dt;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      if (p.life <= 0) lv.particles.splice(i, 1);
    }
    for (let i = lv.popups.length - 1; i >= 0; i--) {
      const p = lv.popups[i];
      p.life -= dt;
      p.y -= 24 * dt;
      if (p.life <= 0) lv.popups.splice(i, 1);
    }
    for (let i = lv.rings.length - 1; i >= 0; i--) {
      const r = lv.rings[i];
      r.life -= dt * 1.2;
      r.r += 190 * dt;
      if (r.life <= 0) lv.rings.splice(i, 1);
    }
    for (const s of lv.shards) {
      s.visRot = wrapPi(s.visRot + wrapPi(s.rotation - s.visRot) * Math.min(1, dt * 18));
      s.glow = Math.max(0, s.glow - dt * 1.4);
    }
    lv.flash = Math.max(0, lv.flash - dt * 1.6);
    lv.shake = Math.max(0, lv.shake - dt * 0.8);
    lv.noiseShown += (lv.noise - lv.noiseShown) * Math.min(1, dt * 12);
  }

  function finishLevel(lv, won) {
    const cores = lv.zones.filter((z) => z.coreHealth > 0).length;
    const avgHealth = lv.zones.reduce((s, z) => s + z.coreHealth, 0) / lv.zones.length;
    const accuracy = lv.time > 0 ? Math.round((lv.matchSum / lv.time) * 100) : 0;
    let stars = 0;
    if (won) stars = 1 + (avgHealth >= 80 ? 1 : 0) + (lv.alerts === 0 && accuracy >= 50 ? 1 : 0);
    lv.stats = { time: lv.time, cores, total: lv.zones.length, alerts: lv.alerts, accuracy, stars };
    if (won && lv.index === 0) {
      state.unlocked2 = true;
      saveUnlocked();
    }
    changeState(won ? STATES.WIN : STATES.LOSE);
  }

  function updatePlaying(lv, dt) {
    if (lv.intro) return;

    if (lv.meltTimer > 0) {
      lv.meltTimer -= dt;
      updateEffects(lv, dt);
      if (lv.meltTimer <= 0) finishLevel(lv, false);
      return;
    }

    lv.time += dt;
    lv.timeLeft = Math.max(0, lv.timeLeft - dt);
    lv.snapCooldown = Math.max(0, lv.snapCooldown - dt);
    lv.ventCooldown = Math.max(0, lv.ventCooldown - dt);
    for (const p of lv.pairs) p.locked = Math.max(0, p.locked - dt);

    lv.noise = Math.max(0, lv.noise - CONFIG.noise.decayPerSec * dt);
    updateRotation(lv, dt);
    updatePairs(lv);
    updateDrift(lv, dt);
    updateZones(lv, dt);
    updateSentries(lv, dt);
    updateEffects(lv, dt);
    lv.matchSum += (lv.pairs.filter((p) => p.matched).length / lv.pairs.length) * dt;

    if (lv.meltTimer > 0) return;

    if (lv.alerts >= lv.cfg.alertLimit) {
      lv.loseReason = 'THE SENTRIES FOUND YOU';
      finishLevel(lv, false);
      return;
    }

    const tuned = lv.pairs.every((p) => p.tuned);
    const inBand = lv.zones.every((z) => z.temp >= z.safeMin && z.temp <= z.safeMax);
    lv.hold = tuned && inBand ? lv.hold + dt : 0;
    if (lv.hold >= lv.cfg.holdToWin) {
      finishLevel(lv, true);
    } else if (lv.timeLeft <= 0) {
      lv.loseReason = 'TIME RAN OUT';
      finishLevel(lv, false);
    }
  }

  function update(dt) {
    state.time += dt;
    state.stateTime += dt;
    state.fade = Math.max(0, state.fade - dt * 2);
    updateMotes(dt);

    const lv = state.level;
    if (state.gameState === STATES.PLAYING) updatePlaying(lv, dt);
    else if (lv && state.gameState !== STATES.PAUSED) updateEffects(lv, dt);

    let hum = 0;
    let heat = 0;
    if (state.gameState === STATES.PLAYING && lv && !lv.intro) {
      hum = lv.rotating ? 1 : 0;
      const hottest = Math.max(...lv.zones.map((z) => z.temp));
      heat = clamp((hottest - CONFIG.kiln.target) / 170, 0, 1);
    }
    audio.setLoops(hum, heat);
  }

  /* ===================== Input ===================== */

  const GAME_KEYS = new Set(['Space', 'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'F3']);

  function selectStep(step) {
    const lv = state.level;
    lv.selected = (lv.selected + step + lv.shards.length) % lv.shards.length;
    lv.wheel = 0;
    lv.hintStep = Math.max(lv.hintStep, 1);
    audio.click();
  }

  function togglePause() {
    if (state.gameState === STATES.PLAYING && !state.level.intro && state.level.meltTimer <= 0) changeState(STATES.PAUSED);
    else if (state.gameState === STATES.PAUSED) changeState(STATES.PLAYING);
  }

  window.addEventListener('keydown', (e) => {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (GAME_KEYS.has(e.code)) e.preventDefault();
    audio.unlock();
    input.held.add(e.code);
    if (e.repeat) return;

    if (e.code === 'F3') { state.showFps = !state.showFps; return; }
    if (e.code === 'KeyK') { audio.setMuted(!state.muted); return; }

    const gs = state.gameState;
    if (gs === STATES.MENU) {
      if (e.code === 'Escape') state.howTo = false;
      else if (e.code === 'Enter' || e.code === 'Space') startLevel(0, true);
      else if (e.code === 'Digit1') startLevel(0, true);
      else if (e.code === 'Digit2' && state.unlocked2) startLevel(1, true);
      return;
    }

    const lv = state.level;
    if (e.code === 'KeyR') { startLevel(lv.index, false); return; }
    if (e.code === 'KeyM' && gs !== STATES.PLAYING) { toMenu(); return; }
    if (e.code === 'KeyN' && gs === STATES.WIN) {
      if (lv.index + 1 < LEVELS.length) startLevel(lv.index + 1, true);
      else toMenu();
      return;
    }
    if (e.code === 'KeyP' || e.code === 'Escape') { togglePause(); return; }

    if (gs !== STATES.PLAYING) return;
    if (lv.intro) {
      if (e.code === 'Enter' || e.code === 'Space') {
        lv.intro = false;
        input.held.clear();
      }
      return;
    }
    if (!canAct()) return;

    if (e.code === 'ArrowLeft' || e.code === 'KeyA') selectStep(-1);
    else if (e.code === 'ArrowRight' || e.code === 'KeyD') selectStep(1);
    else if (e.code === 'ArrowUp' || e.code === 'KeyW') lv.outer = true;
    else if (e.code === 'ArrowDown' || e.code === 'KeyS') lv.outer = false;
    else if (e.code === 'Space') trySnap();
    else if (e.code === 'KeyV') tryVent();
  });

  window.addEventListener('keyup', (e) => input.held.delete(e.code));

  window.addEventListener('blur', () => {
    input.held.clear();
    if (state.gameState === STATES.PLAYING && state.level && !state.level.intro && state.level.meltTimer <= 0) {
      changeState(STATES.PAUSED);
    }
  });

  function toCanvas(e) {
    const rect = canvas.getBoundingClientRect();
    return { x: ((e.clientX - rect.left) * W) / rect.width, y: ((e.clientY - rect.top) * H) / rect.height };
  }

  const buttonAt = (p) => input.buttons.find((b) => p.x >= b.x && p.x <= b.x + b.w && p.y >= b.y && p.y <= b.y + b.h);

  canvas.addEventListener('pointermove', (e) => {
    input.mouse = toCanvas(e);
    canvas.style.cursor = buttonAt(input.mouse) ? 'pointer' : 'default';
  });

  canvas.addEventListener('pointerdown', (e) => {
    audio.unlock();
    if (e.button !== 0) return;
    const p = toCanvas(e);
    const btn = buttonAt(p);
    if (btn) {
      audio.click();
      btn.action();
      return;
    }
    if (!canAct()) return;
    const lv = state.level;
    const dx = p.x - WIN_CFG.x;
    const dy = p.y - WIN_CFG.y;
    const r = Math.hypot(dx, dy);
    if (r < WIN_CFG.hubRadius || r > WIN_CFG.petalOuter) return;
    const size = TAU / lv.shards.length;
    lv.selected = Math.min(lv.shards.length - 1, Math.floor(wrapTau(Math.atan2(dy, dx) + Math.PI / 2) / size));
    lv.outer = r > WIN_CFG.radius;
    lv.wheel = 0;
    lv.hintStep = Math.max(lv.hintStep, 1);
    audio.click();
  });

  canvas.addEventListener('wheel', (e) => {
    e.preventDefault();
    // Shift+wheel arrives as horizontal scroll in some browsers.
    const delta = e.deltaY || e.deltaX;
    if (!canAct() || delta === 0) return;
    const lv = state.level;
    lv.wheel = clamp(lv.wheel + Math.sign(delta) * CONFIG.rotation.wheelStep * (lv.outer ? 0.4 : 1), -0.5, 0.5);
  }, { passive: false });

  /* ===================== Drawing primitives ===================== */

  function text(str, x, y, size, color, align = 'left', weight = '') {
    ctx.font = `${weight} ${size}px ${CONFIG.font}`;
    ctx.fillStyle = color;
    ctx.textAlign = align;
    ctx.textBaseline = 'middle';
    ctx.fillText(str, x, y);
  }

  function wrapText(str, x, y, maxW, lineH, size, color, align = 'left') {
    ctx.font = `${size}px ${CONFIG.font}`;
    let line = '';
    let cy = y;
    for (const word of str.split(' ')) {
      const next = line ? `${line} ${word}` : word;
      if (line && ctx.measureText(next).width > maxW) {
        text(line, x, cy, size, color, align);
        line = word;
        cy += lineH;
      } else {
        line = next;
      }
    }
    if (line) text(line, x, cy, size, color, align);
    return cy + lineH;
  }

  function roundRect(x, y, w, h, r) {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
  }

  function panel(x, y, w, h, alpha = 0.88) {
    roundRect(x, y, w, h, 10);
    ctx.fillStyle = `rgba(18,13,36,${alpha})`;
    ctx.fill();
    ctx.lineWidth = 2;
    ctx.strokeStyle = '#6c57a8';
    ctx.stroke();
  }

  function bar(x, y, w, h, frac, color) {
    ctx.fillStyle = '#0b0818';
    ctx.fillRect(x, y, w, h);
    ctx.fillStyle = color;
    ctx.fillRect(x, y, w * clamp(frac, 0, 1), h);
    ctx.lineWidth = 1;
    ctx.strokeStyle = 'rgba(200,190,240,0.4)';
    ctx.strokeRect(x, y, w, h);
  }

  function glowCircle(x, y, r, color, alpha) {
    const g = ctx.createRadialGradient(x, y, 0, x, y, r);
    g.addColorStop(0, `rgba(${color},${alpha})`);
    g.addColorStop(1, `rgba(${color},0)`);
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(x, y, r, 0, TAU);
    ctx.fill();
  }

  function button(label, x, y, w, h, action, enabled = true) {
    const m = input.mouse;
    const hover = enabled && m.x >= x && m.x <= x + w && m.y >= y && m.y <= y + h;
    roundRect(x, y, w, h, 8);
    ctx.fillStyle = !enabled ? '#2a2540' : hover ? '#6a4fc0' : '#43327e';
    ctx.fill();
    ctx.lineWidth = 2;
    ctx.strokeStyle = enabled ? '#c9b5ff' : '#4d4668';
    ctx.stroke();
    text(label, x + w / 2, y + h / 2 + 1, 17, enabled ? '#fff' : '#77708f', 'center');
    if (enabled) input.buttons.push({ x, y, w, h, action });
  }

  /* ===================== Cathedral background ===================== */

  const LAYER_PAD = 24;

  function makeLayer(draw) {
    const c = document.createElement('canvas');
    c.width = W + LAYER_PAD * 2;
    c.height = H;
    const g = c.getContext('2d');
    g.translate(LAYER_PAD, 0);
    draw(g);
    return c;
  }

  function drawPillarLayer(g, spacing, offset, width, top, bottom, color, edge) {
    for (let x = offset; x < W + spacing; x += spacing) {
      const grad = g.createLinearGradient(x - width / 2, 0, x + width / 2, 0);
      grad.addColorStop(0, color);
      grad.addColorStop(0.45, edge);
      grad.addColorStop(1, color);
      g.fillStyle = grad;
      g.fillRect(x - width / 2, top, width, bottom - top);
      g.fillRect(x - width * 0.75, top - 8, width * 1.5, 12);
      g.fillRect(x - width * 0.75, bottom - 12, width * 1.5, 12);
      // Pointed gothic arch to the next pillar.
      g.strokeStyle = edge;
      g.lineWidth = width * 0.4;
      const mid = x + spacing / 2;
      g.beginPath();
      g.moveTo(x, top);
      g.quadraticCurveTo(x + spacing * 0.08, top - spacing * 0.5, mid, top - spacing * 0.62);
      g.quadraticCurveTo(x + spacing * 0.92, top - spacing * 0.5, x + spacing, top);
      g.stroke();
    }
  }

  const layers = {
    base: makeLayer((g) => {
      const grad = g.createLinearGradient(0, 0, 0, H);
      grad.addColorStop(0, '#0d0b18');
      grad.addColorStop(0.6, '#1c1830');
      grad.addColorStop(1, '#100d1c');
      g.fillStyle = grad;
      g.fillRect(-LAYER_PAD, 0, W + LAYER_PAD * 2, H);
      g.strokeStyle = 'rgba(160,150,200,0.05)';
      for (let y = 0; y < 525; y += 34) {
        g.beginPath();
        g.moveTo(-LAYER_PAD, y);
        g.lineTo(W + LAYER_PAD, y);
        g.stroke();
        for (let x = (y / 34) % 2 ? 0 : 36; x < W + LAYER_PAD; x += 72) g.strokeRect(x, y, 0.5, 34);
      }
    }),
    far: makeLayer((g) => drawPillarLayer(g, 160, 30, 20, 150, 525, '#17132a', '#27213f')),
    near: makeLayer((g) => drawPillarLayer(g, 320, -20, 44, 190, 540, '#100d1e', '#2e2748')),
    floor: makeLayer((g) => {
      const grad = g.createLinearGradient(0, 520, 0, H);
      grad.addColorStop(0, '#2b2638');
      grad.addColorStop(1, '#13101c');
      g.fillStyle = grad;
      g.fillRect(-LAYER_PAD, 525, W + LAYER_PAD * 2, H - 525);
      g.strokeStyle = 'rgba(0,0,0,0.45)';
      for (let x = -200; x < W + 200; x += 80) {
        g.beginPath();
        g.moveTo(W / 2 + (x - W / 2) * 0.7, 525);
        g.lineTo(W / 2 + (x - W / 2) * 1.2, H);
        g.stroke();
      }
      g.fillStyle = 'rgba(96,30,52,0.55)';
      g.fillRect(-LAYER_PAD, 580, W + LAYER_PAD * 2, 44);
      g.fillStyle = '#8b6d35';
      g.fillRect(-LAYER_PAD, 580, W + LAYER_PAD * 2, 2);
      g.fillRect(-LAYER_PAD, 622, W + LAYER_PAD * 2, 2);
    }),
  };

  const BEAMS = [
    { x: 250, spread: -170, color: '255,120,90' },
    { x: 310, spread: 20, color: '255,210,110' },
    { x: 370, spread: 230, color: '110,160,255' },
  ];

  const motes = Array.from({ length: 60 }, (_, i) => ({
    beam: i % BEAMS.length,
    t: Math.random(),
    off: rand(-1, 1),
    speed: rand(0.01, 0.035),
    phase: rand(0, TAU),
  }));

  function updateMotes(dt) {
    for (const m of motes) {
      m.t += m.speed * dt;
      if (m.t > 1) m.t -= 1;
    }
  }

  function drawBackground() {
    const par = (input.mouse.x - W / 2) / (W / 2);
    ctx.drawImage(layers.base, -LAYER_PAD, 0);
    ctx.drawImage(layers.far, -LAYER_PAD - par * 5, 0);
    ctx.drawImage(layers.near, -LAYER_PAD - par * 12, 0);
    ctx.drawImage(layers.floor, -LAYER_PAD, 0);

    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    for (const b of BEAMS) {
      ctx.fillStyle = `rgba(${b.color},0.035)`;
      ctx.beginPath();
      ctx.moveTo(b.x - 30, WIN_CFG.y);
      ctx.lineTo(b.x + 30, WIN_CFG.y);
      ctx.lineTo(b.x + b.spread + 90, H);
      ctx.lineTo(b.x + b.spread - 90, H);
      ctx.fill();
    }
    for (const m of motes) {
      const b = BEAMS[m.beam];
      const x = b.x + b.spread * m.t + m.off * lerp(28, 85, m.t) + Math.sin(state.time + m.phase) * 4;
      const y = lerp(WIN_CFG.y, H, m.t);
      ctx.fillStyle = `rgba(${b.color},${0.45 * Math.sin(m.t * Math.PI)})`;
      ctx.fillRect(x, y, 2, 2);
    }
    ctx.restore();
  }

  /* ===================== Rose window and kilns ===================== */

  // Glow runs from warm orange to white-hot with average kiln temperature.
  function heatLevel(lv) {
    if (!lv) return 0.25;
    const avg = lv.zones.reduce((s, z) => s + z.temp, 0) / lv.zones.length;
    return clamp((avg - CONFIG.kiln.safeMin) / 190, 0, 1);
  }

  const heatRgb = (h) => `255,${Math.round(lerp(135, 244, h))},${Math.round(lerp(45, 225, h))}`;

  function wedgePath(start, end, r0, r1) {
    ctx.beginPath();
    ctx.arc(WIN_CFG.x, WIN_CFG.y, r1, start, end);
    ctx.arc(WIN_CFG.x, WIN_CFG.y, r0, end, start, true);
    ctx.closePath();
  }

  function drawShard(s, heat) {
    const { radius: R, hubRadius: hub, petalOuter } = WIN_CFG;
    const c = centroid(s);

    wedgePath(s.angleStart, s.angleEnd, hub, R);
    const g = ctx.createRadialGradient(WIN_CFG.x, WIN_CFG.y, hub, WIN_CFG.x, WIN_CFG.y, R);
    g.addColorStop(0, rgba(s.color, 0.95));
    g.addColorStop(0.55, rgba(s.color, 0.72));
    g.addColorStop(1, rgba(s.color, 0.42));
    ctx.fillStyle = g;
    ctx.fill();

    // Inner pattern turns with the shard.
    ctx.save();
    ctx.clip();
    ctx.translate(c.x, c.y);
    ctx.rotate(s.mid + s.visRot);
    ctx.strokeStyle = 'rgba(255,255,255,0.2)';
    ctx.lineWidth = 1.5;
    for (let i = -3; i <= 3; i++) {
      ctx.beginPath();
      ctx.moveTo(-70, i * 18);
      ctx.quadraticCurveTo(0, i * 6, 70, i * 18);
      ctx.stroke();
    }
    ctx.fillStyle = 'rgba(255,250,230,0.9)';
    ctx.strokeStyle = '#1a1420';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(30, 0);
    ctx.lineTo(4, -12);
    ctx.lineTo(8, -4);
    ctx.lineTo(-22, -3);
    ctx.lineTo(-22, 3);
    ctx.lineTo(8, 4);
    ctx.lineTo(4, 12);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
    ctx.restore();

    if (s.glow > 0) {
      ctx.save();
      ctx.globalCompositeOperation = 'lighter';
      wedgePath(s.angleStart, s.angleEnd, hub, R);
      ctx.fillStyle = `rgba(180,255,210,${Math.min(0.6, s.glow * (0.3 + 0.12 * Math.sin(state.time * 18)))})`;
      ctx.fill();
      ctx.restore();
    }

    wedgePath(s.angleStart, s.angleEnd, hub, R);
    ctx.strokeStyle = '#120e16';
    ctx.lineWidth = 5;
    ctx.stroke();

    // Outer petal for this shard.
    const pad = 0.05;
    const half = (s.angleEnd - s.angleStart) / 2 - pad;
    ctx.beginPath();
    ctx.arc(WIN_CFG.x, WIN_CFG.y, R + 4, s.mid - half, s.mid + half);
    ctx.quadraticCurveTo(
      WIN_CFG.x + Math.cos(s.mid) * (petalOuter + 12),
      WIN_CFG.y + Math.sin(s.mid) * (petalOuter + 12),
      WIN_CFG.x + Math.cos(s.mid - half) * (R + 4),
      WIN_CFG.y + Math.sin(s.mid - half) * (R + 4),
    );
    ctx.fillStyle = rgba(s.color, 0.6 + 0.2 * heat);
    ctx.fill();
    ctx.lineWidth = 3;
    ctx.stroke();
  }

  function drawWindow(lv, shards) {
    const { x, y, radius: R, hubRadius: hub } = WIN_CFG;
    const heat = heatLevel(lv);
    const pulse = 0.04 * Math.sin(state.time * 2);
    glowCircle(x, y, R * (1.55 + heat * 0.25), heatRgb(heat), 0.42 + heat * 0.35 + pulse);

    ctx.fillStyle = '#1a1520';
    ctx.beginPath();
    ctx.arc(x, y, R + 6, 0, TAU);
    ctx.fill();

    for (const s of shards) drawShard(s, heat);

    ctx.strokeStyle = '#2a2233';
    ctx.lineWidth = 8;
    ctx.beginPath();
    ctx.arc(x, y, R + 3, 0, TAU);
    ctx.stroke();

    ctx.fillStyle = `rgb(${heatRgb(heat)})`;
    ctx.beginPath();
    ctx.arc(x, y, hub, 0, TAU);
    ctx.fill();
    ctx.fillStyle = 'rgba(30,16,40,0.55)';
    ctx.fill();
    ctx.strokeStyle = '#120e16';
    ctx.lineWidth = 6;
    ctx.stroke();
  }

  function drawCore(x, y, z) {
    const hurt = 1 - z.coreHealth / 100;
    if (z.coreHealth <= 0) {
      ctx.fillStyle = '#ff9a3c';
      ctx.beginPath();
      ctx.ellipse(x, y + 9, 15, 5, 0, 0, TAU);
      ctx.fill();
      return;
    }
    if (z.temp > z.safeMax) glowCircle(x, y, 26, '255,120,40', 0.7);
    ctx.save();
    ctx.translate(x, y);
    ctx.scale(1, 1 - hurt * 0.3);
    ctx.beginPath();
    ctx.moveTo(0, 11);
    ctx.bezierCurveTo(-18, -2, -9, -15, 0, -5);
    ctx.bezierCurveTo(9, -15, 18, -2, 0, 11);
    ctx.fillStyle = z.temp > z.safeMax ? '#ffc48a' : '#bfeaff';
    ctx.fill();
    ctx.lineWidth = 1.5;
    ctx.strokeStyle = '#2b2040';
    ctx.stroke();
    ctx.strokeStyle = '#5a1020';
    const cracks = [[0, -5, -4, 2, -1, 8], [6, -7, 3, -1, 8, 3], [-8, -5, -5, -1, -9, 2], [1, 1, 5, 5, 2, 9]];
    const count = Math.ceil(hurt * cracks.length - 0.05);
    for (let i = 0; i < count; i++) {
      const k = cracks[i];
      ctx.beginPath();
      ctx.moveTo(k[0], k[1]);
      ctx.lineTo(k[2], k[3]);
      ctx.lineTo(k[4], k[5]);
      ctx.stroke();
    }
    ctx.fillStyle = 'rgba(255,255,255,0.75)';
    ctx.fillRect(-7, -6, 3, 3);
    ctx.restore();
  }

  const tempFrac = (t) => clamp((t - CONFIG.kiln.minTemp) / (CONFIG.kiln.maxTemp - CONFIG.kiln.minTemp), 0, 1);
  const tempColor = (z) => (z.temp > z.safeMax ? '#ff5b3d' : z.temp < z.safeMin ? '#62a8ff' : '#63e08a');
  const nearDanger = (z) => z.temp > z.safeMax - CONFIG.kiln.warnMargin;

  function drawChambers(lv) {
    for (const z of lv.zones) {
      const h = tempFrac(z.temp);
      const blink = nearDanger(z) && Math.sin(state.time * 12) > 0;

      if (z.hub) {
        // Hub gauge is an arc around the centre.
        const a0 = Math.PI * 0.75;
        const span = Math.PI * 1.5;
        ctx.lineWidth = 5;
        ctx.strokeStyle = '#0b0818';
        ctx.beginPath();
        ctx.arc(z.x, z.y, 30, a0, a0 + span);
        ctx.stroke();
        ctx.strokeStyle = blink ? '#ffe36a' : tempColor(z);
        ctx.beginPath();
        ctx.arc(z.x, z.y, 30, a0, a0 + span * h);
        ctx.stroke();
        drawCore(z.x, z.y, z);
        continue;
      }

      glowCircle(z.x, z.y, 34 + h * 20, heatRgb(h), 0.25 + h * 0.45);
      ctx.beginPath();
      ctx.arc(z.x, z.y, 26, 0, TAU);
      ctx.fillStyle = '#231520';
      ctx.fill();
      glowCircle(z.x, z.y, 25, heatRgb(h), 0.2 + h * 0.5);
      ctx.beginPath();
      ctx.arc(z.x, z.y, 26, 0, TAU);
      ctx.lineWidth = 4;
      ctx.strokeStyle = blink ? '#ffe36a' : '#8b6d55';
      ctx.stroke();
      drawCore(z.x, z.y, z);

      if (z.temp > z.safeMax) {
        ctx.strokeStyle = 'rgba(255,220,170,0.3)';
        ctx.lineWidth = 2;
        for (let i = -1; i <= 1; i++) {
          ctx.beginPath();
          for (let k = 0; k <= 8; k++) {
            const px = z.x + i * 13 + Math.sin(state.time * 8 + k + i * 2) * 3;
            const py = z.y - 26 - k * 4;
            if (k === 0) ctx.moveTo(px, py);
            else ctx.lineTo(px, py);
          }
          ctx.stroke();
        }
      }

      const gx = z.x < WIN_CFG.x ? z.x - 40 : z.x + 33;
      const gy = z.y - 26;
      ctx.fillStyle = '#0b0818';
      ctx.fillRect(gx, gy, 7, 52);
      ctx.fillStyle = 'rgba(99,224,138,0.35)';
      ctx.fillRect(gx, gy + 52 * (1 - tempFrac(z.safeMax)), 7, 52 * (tempFrac(z.safeMax) - tempFrac(z.safeMin)));
      ctx.fillStyle = blink ? '#ffe36a' : tempColor(z);
      ctx.fillRect(gx - 2, gy + 52 * (1 - h) - 2, 11, 4);
      ctx.lineWidth = 1;
      ctx.strokeStyle = 'rgba(220,210,255,0.6)';
      ctx.strokeRect(gx, gy, 7, 52);
      text(z.name, z.x, z.y + 35, 11, '#ddd4ff', 'center');
    }
  }

  function drawConduits(lv) {
    ctx.strokeStyle = 'rgba(255,190,110,0.18)';
    ctx.lineWidth = 3;
    for (const z of lv.zones) {
      if (z.hub) continue;
      for (const id of z.shardIds) {
        const c = centroid(lv.shards[id], WIN_CFG.radius);
        ctx.beginPath();
        ctx.moveTo(z.x, z.y);
        ctx.quadraticCurveTo(WIN_CFG.x, z.y, c.x, c.y);
        ctx.stroke();
      }
    }
  }

  function drawSelection(lv) {
    const { x, y, radius: R, hubRadius: hub, petalOuter } = WIN_CFG;
    const s = lv.shards[lv.selected];
    const partner = lv.shards[s.mirrorId];
    const pair = pairOf(lv, s.id);
    const hue = pair.matched ? 130 : Math.round(pair.quality * 55);
    const color = `hsl(${hue},95%,60%)`;
    const c = centroid(s);
    const pc = centroid(partner);

    // Mirror axis, red to green with match quality.
    ctx.setLineDash([10, 7]);
    ctx.lineWidth = 4;
    ctx.strokeStyle = color;
    ctx.beginPath();
    ctx.moveTo(x, y - petalOuter - 14);
    ctx.lineTo(x, y + petalOuter + 14);
    ctx.stroke();
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(c.x, c.y);
    ctx.lineTo(pc.x, pc.y);
    ctx.stroke();

    // Ghost needle: where this arrow must point to mirror its partner.
    const ghost = s.mid - partner.visRot;
    ctx.lineWidth = 3;
    ctx.setLineDash([4, 4]);
    ctx.strokeStyle = 'rgba(255,255,255,0.85)';
    ctx.beginPath();
    ctx.moveTo(c.x, c.y);
    ctx.lineTo(c.x + Math.cos(ghost) * 44, c.y + Math.sin(ghost) * 44);
    ctx.stroke();
    ctx.setLineDash([]);

    // Angle tick marks around the selected motif.
    ctx.lineWidth = 1.5;
    ctx.strokeStyle = 'rgba(255,255,255,0.6)';
    for (let i = 0; i < 24; i++) {
      const a = s.mid + (i * TAU) / 24;
      const inner = i % 6 === 0 ? 34 : 39;
      ctx.beginPath();
      ctx.moveTo(c.x + Math.cos(a) * inner, c.y + Math.sin(a) * inner);
      ctx.lineTo(c.x + Math.cos(a) * 43, c.y + Math.sin(a) * 43);
      ctx.stroke();
    }

    const pulse = 0.65 + 0.35 * Math.sin(state.time * 7);
    ctx.strokeStyle = `rgba(255,255,255,${pulse})`;
    ctx.lineWidth = 4;
    if (lv.outer) wedgePath(s.angleStart + 0.05, s.angleEnd - 0.05, R + 3, petalOuter + 3);
    else wedgePath(s.angleStart, s.angleEnd, hub + 3, R - 3);
    ctx.stroke();

    // Line(s) to the linked kiln(s).
    ctx.lineWidth = 2;
    ctx.setLineDash([3, 5]);
    ctx.strokeStyle = '#ffe9b0';
    for (const z of lv.zones) {
      if (!z.pairIds.includes(pair.id)) continue;
      ctx.beginPath();
      ctx.moveTo(c.x, c.y);
      ctx.lineTo(z.x, z.y);
      ctx.stroke();
    }
    ctx.setLineDash([]);

    const label = `Shard ${s.id + 1}${lv.outer ? ' (petal)' : ''}`;
    const lp = { x: x + Math.cos(s.mid) * R * 0.92, y: y + Math.sin(s.mid) * R * 0.92 };
    roundRect(lp.x - 44, lp.y - 11, 88, 22, 6);
    ctx.fillStyle = 'rgba(10,8,20,0.82)';
    ctx.fill();
    text(label, lp.x, lp.y + 1, 12, '#fff', 'center');

    for (const p of lv.pairs) {
      if (p.locked <= 0) continue;
      for (const id of [p.a, p.b]) {
        const q = centroid(lv.shards[id], R * 0.36);
        ctx.strokeStyle = '#d6f1ff';
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.arc(q.x, q.y - 3, 4, Math.PI, 0);
        ctx.stroke();
        ctx.fillStyle = '#d6f1ff';
        ctx.fillRect(q.x - 6, q.y - 3, 12, 9);
      }
    }
  }

  function drawMisaligned(lv) {
    const flash = 0.5 + 0.5 * Math.sin(state.time * 10);
    let banner = null;
    for (const p of lv.pairs) {
      const m = p.misaligned;
      if (!m) continue;
      const s = lv.shards[m.shardId];
      wedgePath(s.angleStart, s.angleEnd, WIN_CFG.hubRadius + 6, WIN_CFG.radius - 6);
      ctx.strokeStyle = `rgba(255,60,40,${flash})`;
      ctx.lineWidth = 6;
      ctx.stroke();
      const c = centroid(s);
      const label = m.spiked ? 'MISALIGNED' : `MISALIGNED ${Math.ceil(m.countdown)}`;
      text(label, c.x, c.y + 30, 13, '#fff', 'center', 'bold');
      if (!banner || m.countdown < banner.countdown) banner = { ...m };
    }
    if (banner) {
      const when = banner.spiked ? 'heat spiking' : `heat spike in ${Math.ceil(banner.countdown)}s`;
      panel(WIN_CFG.x - 160, 10, 320, 30);
      text(`Reposition shard ${banner.shardId + 1}: ${when}`, WIN_CFG.x, 26, 15, '#ff9a8a', 'center');
    }
  }

  // Kaleidoscope light cast on the floor, turning with the shards.
  function drawFloorLight(shards, heat) {
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    ctx.translate(WIN_CFG.x + 20, 562);
    ctx.scale(1, 0.22);
    for (const s of shards) {
      const a = s.mid + s.visRot;
      ctx.fillStyle = rgba(s.color, 0.09 + heat * 0.08);
      ctx.beginPath();
      ctx.moveTo(0, 0);
      ctx.arc(0, 0, 200, a - 0.22, a + 0.22);
      ctx.fill();
      ctx.beginPath();
      ctx.arc(Math.cos(a) * 140, Math.sin(a) * 140, 22, 0, TAU);
      ctx.fill();
    }
    ctx.restore();
  }

  /* ===================== Sentries and effects ===================== */

  function drawSentry(s) {
    if (s.ring > 0.02) {
      ctx.save();
      ctx.lineWidth = 2;
      ctx.setLineDash([8, 6]);
      ctx.strokeStyle = `rgba(${canHear(s) ? '255,110,90' : '190,180,255'},${s.ring * 0.8})`;
      ctx.beginPath();
      ctx.ellipse(s.x, s.y, s.hearingRadius, 20, 0, 0, TAU);
      ctx.stroke();
      ctx.restore();
    }

    const bob = s.state === 'PATROL' ? Math.abs(Math.sin(s.walk)) * 3 : 0;
    const f = s.face;
    const lx = s.x + f * 20;
    const ly = s.y - 24 - bob;
    glowCircle(lx, ly, 46, '255,190,90', 0.35);

    ctx.fillStyle = 'rgba(0,0,0,0.45)';
    ctx.beginPath();
    ctx.ellipse(s.x, s.y, 18, 5, 0, 0, TAU);
    ctx.fill();

    ctx.fillStyle = s.state === 'ALERT' ? '#5a1f2c' : '#2c2342';
    ctx.strokeStyle = '#8c7bc0';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(s.x - 16, s.y - 2);
    ctx.quadraticCurveTo(s.x - 11, s.y - 40 - bob, s.x - 9, s.y - 46 - bob);
    ctx.quadraticCurveTo(s.x, s.y - 68 - bob, s.x + 9, s.y - 46 - bob);
    ctx.quadraticCurveTo(s.x + 11, s.y - 40 - bob, s.x + 16, s.y - 2);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = '#07050c';
    ctx.beginPath();
    ctx.ellipse(s.x + f * 3, s.y - 47 - bob, 6, 8, 0, 0, TAU);
    ctx.fill();
    ctx.fillStyle = '#ffd98a';
    ctx.fillRect(s.x + f * 5 - 1, s.y - 49 - bob, 2, 2);

    ctx.strokeStyle = '#8c7bc0';
    ctx.beginPath();
    ctx.moveTo(s.x + f * 8, s.y - 34 - bob);
    ctx.lineTo(lx, ly - 7);
    ctx.stroke();
    ctx.fillStyle = '#ffcf6b';
    ctx.fillRect(lx - 4, ly - 6, 8, 11);
    ctx.strokeStyle = '#3a2a18';
    ctx.strokeRect(lx - 4, ly - 6, 8, 11);

    if (s.state === 'SUSPICIOUS') text('?', s.x, s.y - 78, 28, '#ffe36a', 'center', 'bold');
    if (s.state === 'ALERT') text('!', s.x, s.y - 78, 32, '#ff4a3a', 'center', 'bold');
  }

  function drawEffects(lv) {
    for (const r of lv.rings) {
      ctx.strokeStyle = `rgba(190,220,255,${r.life * 0.45})`;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(WIN_CFG.x, WIN_CFG.y, r.r, 0, TAU);
      ctx.stroke();
    }
    for (const p of lv.particles) {
      ctx.globalAlpha = clamp(p.life / p.max, 0, 1);
      ctx.fillStyle = p.color;
      ctx.fillRect(p.x - p.size / 2, p.y - p.size / 2, p.size, p.size);
    }
    for (const p of lv.popups) {
      ctx.globalAlpha = clamp(p.life, 0, 1);
      ctx.lineWidth = 4;
      ctx.font = `bold 20px ${CONFIG.font}`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.strokeStyle = '#140d22';
      ctx.strokeText(p.text, p.x, p.y);
      text(p.text, p.x, p.y, 20, p.color, 'center', 'bold');
    }
    ctx.globalAlpha = 1;
  }

  /* ===================== HUD ===================== */

  function guidedHint(lv) {
    if (lv.pairs.every((p) => p.tuned)) return 'Hold all three kilns inside their green bands.';
    const pair = pairOf(lv, lv.selected);
    if (lv.hintStep === 0) return 'Select a shard (arrows or click).';
    if (pair.matched) return pair.locked > 0 ? 'Locked. Select another shard.' : 'Matched! Press Space to snap, or pick another shard.';
    if (pair.error <= lv.cfg.tolerance * CONFIG.snap.rangeMul + CONFIG.snap.rangeExtra) return 'Close. Press Space to snap.';
    return 'Rotate (Q / E) until the mirror line turns green.';
  }

  function drawHud(lv) {
    const { x, y, w, h, pad } = CONFIG.hud;
    const left = x + pad;
    const inner = w - pad * 2;
    panel(x, y, w, h);

    text(lv.cfg.name, left, y + 20, 18, '#ffe9b0', 'left', 'bold');
    wrapText(lv.cfg.objective, left, y + 42, inner, 15, 12, '#c9c2e8');

    const secs = Math.ceil(lv.timeLeft);
    text(`${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')}`, left, y + 88, 30, secs <= 15 ? '#ff7a6a' : '#fff');
    const tuned = lv.pairs.filter((p) => p.tuned).length;
    const holdLabel = tuned < lv.pairs.length ? `Tune pairs first ${tuned}/${lv.pairs.length}` : `Hold ${lv.hold.toFixed(1)} / ${lv.cfg.holdToWin}s`;
    text(holdLabel, x + w - pad, y + 80, 12, '#c9c2e8', 'right');
    bar(x + w - pad - 160, y + 90, 160, 9, lv.hold / lv.cfg.holdToWin, '#8dffb0');

    text('Kiln', left, y + 120, 12, '#9b93c4');
    text('Temperature', left + 52, y + 120, 12, '#9b93c4');
    text('Core', left + 212, y + 120, 12, '#9b93c4');
    lv.zones.forEach((z, i) => {
      const ry = y + 134 + i * 28;
      const blink = nearDanger(z) && Math.sin(state.time * 12) > 0;
      text(z.name, left, ry + 6, 12, blink ? '#ffe36a' : '#eee8ff');
      bar(left + 52, ry, 110, 12, 0, '#000');
      ctx.fillStyle = 'rgba(99,224,138,0.28)';
      ctx.fillRect(left + 52 + 110 * tempFrac(z.safeMin), ry, 110 * (tempFrac(z.safeMax) - tempFrac(z.safeMin)), 12);
      ctx.fillStyle = blink ? '#ffe36a' : tempColor(z);
      ctx.fillRect(left + 50 + 110 * tempFrac(z.temp), ry - 2, 5, 16);
      text(`${Math.round(z.temp)}°`, left + 170, ry + 6, 12, tempColor(z));
      bar(left + 212, ry, inner - 212, 12, z.coreHealth / 100, z.coreHealth > 50 ? '#7fd6ff' : '#ff8a5a');
    });

    let cy = y + 282;
    const loud = lv.noise > lv.cfg.noiseThreshold;
    text(`Noise ${Math.round(lv.noise)}`, left, cy, 13, loud ? '#ff7a6a' : '#eee8ff');
    bar(left, cy + 10, inner, 14, lv.noiseShown / 100, loud ? '#ff5b3d' : '#8fb4ff');
    const tx = left + (inner * lv.cfg.noiseThreshold) / 100;
    ctx.fillStyle = '#ffe36a';
    ctx.fillRect(tx - 1, cy + 7, 2, 20);

    cy = y + 326;
    if (lv.sentries.length) {
      text(`Alerts ${lv.alerts} / ${lv.cfg.alertLimit}`, left, cy, 13, lv.alerts ? '#ff9a8a' : '#eee8ff');
      lv.sentries.forEach((s, i) => {
        const where = canHear(s) ? 'NEAR' : 'far';
        const col = s.state === 'ALERT' ? '#ff5b3d' : s.state === 'SUSPICIOUS' ? '#ffe36a' : canHear(s) ? '#ffb38a' : '#9fe6b4';
        text(`Sentry ${i + 1}: ${s.state.toLowerCase()} (${where})`, left, cy + 19 + i * 17, 12, col);
      });
      const quiet = isQuiet(lv);
      roundRect(left, cy + 54, inner, 24, 6);
      ctx.fillStyle = quiet ? '#1f5c39' : '#5c2a2a';
      ctx.fill();
      text(quiet ? 'QUIET WINDOW: safe to snap' : 'SENTRY IN EARSHOT: hush', x + w / 2, cy + 67, 13, '#fff', 'center');
    } else {
      text('No sentries tonight.', left, cy, 13, '#9fe6b4');
    }

    cy = y + 424;
    const pair = pairOf(lv, lv.selected);
    const s = lv.shards[lv.selected];
    const status = pair.locked > 0 ? `locked ${pair.locked.toFixed(1)}s` : pair.matched ? 'matched' : `off by ${deg(pair.error)}°`;
    text(`Shard ${s.id + 1} ⇄ ${s.mirrorId + 1}: ${status}`, left, cy, 13, pair.matched ? '#8dffb0' : '#ffd0a0');
    bar(left, cy + 10, inner, 7, pair.quality, pair.matched ? '#63e08a' : '#e0a045');
    text(lv.ventCooldown > 0 ? `Vent ready in ${lv.ventCooldown.toFixed(1)}s` : 'Vent ready (V)', left, cy + 30, 12, '#b9c6e8');

    const hints = [
      '←→/AD select   ↑↓/WS petal ring',
      'Q/E or wheel rotate   Shift quiet',
      'Space snap   V vent   P pause',
      `R restart   K ${state.muted ? 'unmute' : 'mute'}   F3 fps`,
    ];
    hints.forEach((line, i) => text(line, left, y + 470 + i * 13, 11, '#9b93c4'));

    if (lv.cfg.guided && !lv.intro) {
      panel(WIN_CFG.x - 200, 528, 400, 32);
      text(guidedHint(lv), WIN_CFG.x, 545, 15, '#ffe9b0', 'center');
    }
  }

  /* ===================== Screens ===================== */

  function dim(alpha) {
    ctx.fillStyle = `rgba(6,4,14,${alpha})`;
    ctx.fillRect(0, 0, W, H);
  }

  const DEMO_SHARDS = createShards(WIN_CFG.shardCount);

  function drawMenu() {
    DEMO_SHARDS.forEach((s) => {
      s.rotation = Math.sin(state.time * 0.5) * (s.id < s.mirrorId ? 0.7 : -0.7);
      s.visRot = s.rotation;
    });
    drawFloorLight(DEMO_SHARDS, 0.25);
    drawWindow(null, DEMO_SHARDS);

    panel(560, 70, 360, 470);
    text('G1509', 740, 112, 18, '#c9b5ff', 'center');
    text('Kaleido', 740, 150, 44, '#ffe9b0', 'center', 'bold');
    text('Pyrometer', 740, 196, 44, '#ffe9b0', 'center', 'bold');
    button('Start', 640, 240, 200, 46, () => startLevel(0, true));
    button('How to Play', 640, 298, 200, 40, () => { state.howTo = true; });
    text('Level Select', 740, 372, 15, '#c9c2e8', 'center');
    button('1 · First Firing', 590, 392, 145, 44, () => startLevel(0, true));
    button(state.unlocked2 ? '2 · Nave' : '2 · Locked', 745, 392, 145, 44, () => startLevel(1, true), state.unlocked2);
    if (!state.unlocked2) text('Win Level 1 to unlock Level 2', 740, 458, 13, '#9b93c4', 'center');
    text(`K: ${state.muted ? 'unmute' : 'mute'} sound`, 740, 512, 13, '#9b93c4', 'center');

    if (state.howTo) {
      input.buttons = [];
      dim(0.7);
      panel(180, 80, 600, 480, 0.97);
      text('How to Play', 480, 118, 28, '#ffe9b0', 'center', 'bold');
      const lines = [
        'Each shard has a mirror partner across the vertical axis.',
        'Rotate until the pair mirrors itself and the axis turns green.',
        'Matched pairs hold their kiln steady; mismatched pairs overheat it.',
        'Too hot and the fragile core melts.',
        'Win by holding all safe bands: 10s on Level 1, 25s on Level 2.',
        'Sentries hear noise: rotating, snapping and venting all count.',
        '',
        'Arrows / A D / click: select      Up, Down: petal (fine) / shard',
        'Q E / mouse wheel: rotate           Shift: quiet rotation',
        'Space: snap and lock                   V: vent heat',
        'P / Esc: pause    R: restart    M: menu    K: mute',
      ];
      lines.forEach((l, i) => text(l, 480, 164 + i * 28, 15, '#e9e3ff', 'center'));
      button('Close', 420, 500, 120, 38, () => { state.howTo = false; });
    }
  }

  function drawIntro(lv) {
    dim(0.62);
    panel(190, 120, 580, 390, 0.97);
    text(lv.cfg.name, 480, 162, 27, '#ffe9b0', 'center', 'bold');
    const next = wrapText(lv.cfg.objective, 480, 208, 520, 22, 16, '#fff', 'center');
    lv.cfg.tips.forEach((tip, i) => text(`• ${tip}`, 232, next + 18 + i * 30, 15, '#c9c2e8'));
    button('Begin (Enter)', 390, 448, 180, 42, () => { lv.intro = false; input.held.clear(); });
  }

  function drawPause(lv) {
    dim(0.6);
    panel(340, 190, 280, 270, 0.97);
    text('Paused', 480, 228, 30, '#ffe9b0', 'center', 'bold');
    button('Resume (P)', 390, 262, 180, 40, () => changeState(STATES.PLAYING));
    button('Restart (R)', 390, 312, 180, 40, () => startLevel(lv.index, false));
    button('Menu (M)', 390, 362, 180, 40, toMenu);
    text('All timers are frozen.', 480, 432, 13, '#9b93c4', 'center');
  }

  function drawStar(x, y, r, filled) {
    ctx.beginPath();
    for (let i = 0; i < 10; i++) {
      const a = -Math.PI / 2 + (i * Math.PI) / 5;
      const rr = i % 2 ? r * 0.45 : r;
      const px = x + Math.cos(a) * rr;
      const py = y + Math.sin(a) * rr;
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    }
    ctx.closePath();
    ctx.fillStyle = filled ? '#ffd45a' : '#332c50';
    ctx.fill();
    ctx.strokeStyle = '#8b6d35';
    ctx.lineWidth = 2;
    ctx.stroke();
  }

  function drawEnd(lv, won) {
    const t = clamp(state.stateTime * 2.2, 0, 1);
    dim(0.65 * t);
    ctx.save();
    ctx.translate(0, (1 - easeOutBack(t)) * 180);
    ctx.globalAlpha = t;
    panel(270, 110, 420, 420, 0.97);
    text(won ? 'Window Restored' : lv.loseReason, 480, 154, won ? 28 : 22, won ? '#8dffb0' : '#ff8a6a', 'center', 'bold');
    const st = lv.stats;
    for (let i = 0; i < 3; i++) drawStar(420 + i * 60, 206, 24, i < st.stars);
    const rows = [
      ['Time', `${st.time.toFixed(1)}s`],
      ['Cores intact', `${st.cores} / ${st.total}`],
      ['Alerts', `${st.alerts}`],
      ['Match accuracy', `${st.accuracy}%`],
    ];
    rows.forEach((r, i) => {
      text(r[0], 330, 260 + i * 30, 16, '#c9c2e8');
      text(r[1], 630, 260 + i * 30, 16, '#fff', 'right');
    });
    ctx.restore();

    if (t < 1) return;
    const hasNext = lv.index + 1 < LEVELS.length;
    if (won) {
      button(hasNext ? 'Next Level (N)' : 'Finish (N)', 390, 388, 180, 40, () => (hasNext ? startLevel(lv.index + 1, true) : toMenu()));
    }
    button('Restart (R)', 300, 448, 170, 40, () => startLevel(lv.index, false));
    button('Menu (M)', 490, 448, 170, 40, toMenu);
  }

  /* ===================== Render ===================== */

  function render() {
    input.buttons = [];
    ctx.clearRect(0, 0, W, H);
    ctx.save();
    const lv = state.level;
    if (lv && lv.shake > 0 && state.gameState === STATES.PLAYING) {
      ctx.translate(rand(-9, 9) * lv.shake, rand(-9, 9) * lv.shake);
    }
    drawBackground();

    if (state.gameState === STATES.MENU) {
      drawMenu();
    } else {
      drawFloorLight(lv.shards, heatLevel(lv));
      drawConduits(lv);
      drawWindow(lv, lv.shards);
      drawChambers(lv);
      drawSelection(lv);
      drawMisaligned(lv);
      for (const s of lv.sentries) drawSentry(s);
      drawEffects(lv);
      drawHud(lv);
      if (lv.meltTimer > 0) text('CORE MELTED', WIN_CFG.x, WIN_CFG.y, 40, '#fff1c4', 'center', 'bold');
    }
    ctx.restore();

    if (lv && lv.flash > 0 && state.gameState === STATES.PLAYING) {
      ctx.globalAlpha = lv.flash * 0.45;
      ctx.fillStyle = lv.flashColor;
      ctx.fillRect(0, 0, W, H);
      ctx.globalAlpha = 1;
    }

    if (state.gameState === STATES.PLAYING && lv.intro) drawIntro(lv);
    else if (state.gameState === STATES.PAUSED) drawPause(lv);
    else if (state.gameState === STATES.WIN) drawEnd(lv, true);
    else if (state.gameState === STATES.LOSE) drawEnd(lv, false);

    if (state.fade > 0) dim(state.fade);
    if (state.showFps) text(`${Math.round(state.fps)} FPS`, 8, H - 10, 12, '#8dffb0');
  }

  /* ===================== Main loop ===================== */

  let last = null;

  function frame(now) {
    const raw = last === null ? 0 : (now - last) / 1000;
    last = now;
    if (raw > 0) state.fps = lerp(state.fps, 1 / raw, 0.08);
    update(clamp(raw, 0, CONFIG.maxDt));
    render();
    requestAnimationFrame(frame);
  }

  requestAnimationFrame(frame);
})();
