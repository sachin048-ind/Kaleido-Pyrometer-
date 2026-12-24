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

