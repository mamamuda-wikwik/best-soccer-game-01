// Striker Showdown — a complete 5-a-side arcade soccer game.
// Canvas 2D, no libraries, no network. Runs offline from static files.
//
// Controls: WASD / arrows move, Shift sprint, Space shoot at goal,
// click passes toward the pointer, P pause, M sound, R restart.
// You control the ringed blue player; control switches to the blue
// outfield player nearest the ball. Two-minute match, then full time.
//
// Screenshot mode (?shot=start|play|goal|end&seed=N) renders one frozen,
// deterministic frame for the entry screenshots and never starts the loop.

const canvas = document.getElementById('game');
const ctx = canvas.getContext('2d');

const W = 960;
const H = 600;
const FIELD = { left: 60, right: 900, top: 50, bottom: 550 };
const GOAL_HALF = 75; // goal mouth: y 225..375
const GOAL_DEPTH = 26;
const MATCH_FRAMES = 120 * 60; // two minutes at 60fps

const $ = (id) => document.getElementById(id);
const scoreBlueEl = $('scoreBlue');
const scoreRedEl = $('scoreRed');
const clockEl = $('clock');
const goalBanner = $('goalBanner');
const goalScorerEl = $('goalScorer');
const titleOverlay = $('titleOverlay');
const endOverlay = $('endOverlay');
const endTitle = $('endTitle');
const endText = $('endText');
const pauseOverlay = $('pauseOverlay');

// ---------- deterministic rng (screenshot seeds) ----------
function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ---------- sound (WebAudio, created on first gesture) ----------
let audioCtx = null;
let muted = false;
function audio() {
  if (muted) return null;
  try {
    if (!audioCtx) audioCtx = new (window.AudioContext || window.webkitAudioContext)();
    if (audioCtx.state === 'suspended') void audioCtx.resume();
    return audioCtx;
  } catch { return null; }
}
function tone(freq, dur, type = 'sine', gain = 0.12, when = 0) {
  const ac = audio(); if (!ac) return;
  try {
    const o = ac.createOscillator();
    const g = ac.createGain();
    o.type = type; o.frequency.value = freq;
    g.gain.setValueAtTime(gain, ac.currentTime + when);
    g.gain.exponentialRampToValueAtTime(0.001, ac.currentTime + when + dur);
    o.connect(g).connect(ac.destination);
    o.start(ac.currentTime + when);
    o.stop(ac.currentTime + when + dur + 0.02);
  } catch { /* sound is decoration; never break the game */ }
}
function thump() { tone(150, 0.09, 'sine', 0.18); tone(70, 0.12, 'triangle', 0.12); }
function whistle() { tone(2200, 0.16, 'square', 0.06); tone(2200, 0.28, 'square', 0.06, 0.2); }
function goalCheer() {
  tone(523, 0.14, 'triangle', 0.14);
  tone(659, 0.14, 'triangle', 0.14, 0.12);
  tone(784, 0.3, 'triangle', 0.16, 0.24);
  tone(1047, 0.35, 'triangle', 0.12, 0.36);
}

// ---------- state ----------
let state = 'title'; // title | play | goal | fulltime
let paused = false;
let scoreBlue = 0;
let scoreRed = 0;
let framesLeft = MATCH_FRAMES;
let bannerTimer = 0;
let goalScorerText = '';
let controlled = null;
let controlCooldown = 0;
let particles = [];
let shotMode = null;

const ball = { x: 480, y: 300, vx: 0, vy: 0, r: 7, owner: null, freeTimer: 0, holdTimer: 0 };

function makePlayer(team, role, num, x, y, hx, hy, speed) {
  return { team, role, num, x, y, hx, hy, speed, vx: 0, vy: 0, face: team === 'blue' ? 1 : -1, kickCd: 0, holdT: 0 };
}

const BLUE_HOME = [
  ['GK', 1, 96, 300], ['DF', 2, 285, 175], ['DF', 3, 285, 425],
  ['MF', 8, 435, 300], ['FW', 9, 565, 300],
];
const RED_HOME = [
  ['GK', 1, 864, 300], ['DF', 4, 675, 175], ['DF', 5, 675, 425],
  ['MF', 10, 525, 300], ['FW', 11, 395, 300],
];

let players = [];
function buildTeams() {
  players = [];
  for (const [role, num, x, y] of BLUE_HOME) players.push(makePlayer('blue', role, num, x, y, x, y, role === 'GK' ? 2.4 : 3.1));
  for (const [role, num, x, y] of RED_HOME) players.push(makePlayer('red', role, num, x, y, x, y, role === 'GK' ? 2.4 : 2.9));
}
const blueTeam = () => players.filter((p) => p.team === 'blue');
const redTeam = () => players.filter((p) => p.team === 'red');
const outfield = (team) => players.filter((p) => p.team === team && p.role !== 'GK');
const gkOf = (team) => players.find((p) => p.team === team && p.role === 'GK');

function kickoff() {
  buildTeams();
  ball.x = 480; ball.y = 300; ball.vx = 0; ball.vy = 0; ball.owner = null; ball.freeTimer = 0;
  particles = [];
  controlled = outfield('blue').reduce((a, b) =>
    (Math.hypot(a.x - ball.x, a.y - ball.y) < Math.hypot(b.x - ball.x, b.y - ball.y) ? a : b));
  controlCooldown = 0;
}

function resetMatch() {
  scoreBlue = 0; scoreRed = 0; framesLeft = MATCH_FRAMES;
  kickoff();
  state = 'play';
  hideOverlays();
  updateHud();
}

function hideOverlays() {
  titleOverlay.classList.add('hidden');
  endOverlay.classList.add('hidden');
  pauseOverlay.classList.add('hidden');
  goalBanner.classList.remove('show');
}

// ---------- input ----------
const keys = new Set();
let mouse = { x: 700, y: 300 };
let clickQueue = [];

window.addEventListener('keydown', (e) => {
  if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space'].includes(e.code)) e.preventDefault();
  if (e.repeat) return;
  keys.add(e.code);
  if (e.code === 'KeyP' && state === 'play') togglePause();
  if (e.code === 'KeyM') toggleSound();
  if (e.code === 'KeyR') resetMatch();
  if (e.code === 'Enter' && state === 'title') startMatch();
  if (e.code === 'Space' && state === 'play' && !paused) shoot();
});
window.addEventListener('keyup', (e) => keys.delete(e.code));

canvas.addEventListener('mousemove', (e) => {
  const r = canvas.getBoundingClientRect();
  mouse.x = ((e.clientX - r.left) / r.width) * W;
  mouse.y = ((e.clientY - r.top) / r.height) * H;
});
canvas.addEventListener('click', (e) => {
  const r = canvas.getBoundingClientRect();
  clickQueue.push({
    x: ((e.clientX - r.left) / r.width) * W,
    y: ((e.clientY - r.top) / r.height) * H,
  });
});

$('startBtn').addEventListener('click', startMatch);
$('againBtn').addEventListener('click', resetMatch);
$('resumeBtn').addEventListener('click', togglePause);
$('pauseBtn').addEventListener('click', () => { if (state === 'play') togglePause(); });
$('restartBtn').addEventListener('click', resetMatch);
$('soundBtn').addEventListener('click', toggleSound);

function startMatch() {
  audio();
  resetMatch();
}
function togglePause() {
  paused = !paused;
  pauseOverlay.classList.toggle('hidden', !paused);
  $('pauseBtn').textContent = paused ? '▶ Resume (P)' : '⏸ Pause (P)';
}
function toggleSound() {
  muted = !muted;
  $('soundBtn').textContent = muted ? '🔇 Sound: Off' : '🔊 Sound: On';
  if (!muted) audio();
}

// ---------- helpers ----------
const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
function moveToward(p, tx, ty, speed) {
  const dx = tx - p.x, dy = ty - p.y;
  const d = Math.hypot(dx, dy);
  if (d < 1) return;
  const s = Math.min(speed, d);
  p.x += (dx / d) * s;
  p.y += (dy / d) * s;
  if (Math.abs(dx) > 0.5) p.face = dx > 0 ? 1 : -1;
}
function clampPlayer(p) {
  p.x = clamp(p.x, FIELD.left + 12, FIELD.right - 12);
  p.y = clamp(p.y, FIELD.top + 12, FIELD.bottom - 12);
}

// ---------- shooting / passing ----------
function kickBall(from, tx, ty, power) {
  const dx = tx - ball.x, dy = ty - ball.y;
  const d = Math.hypot(dx, dy) || 1;
  ball.vx = (dx / d) * power;
  ball.vy = (dy / d) * power;
  ball.owner = null;
  ball.freeTimer = 14;
  if (from) from.kickCd = 18;
  thump();
}

function shoot() {
  if (!controlled || controlled.kickCd > 0) return;
  const goalX = FIELD.right, goalY = clamp(mouse.y, 240, 360);
  if (ball.owner === controlled) {
    kickBall(controlled, goalX, goalY, 13.5);
  } else if (dist(controlled, ball) < 22 && ball.owner === null) {
    kickBall(controlled, goalX, goalY, 12);
  }
}

function passToward(x, y) {
  if (!controlled || controlled.kickCd > 0) return;
  if (ball.owner === controlled) {
    const power = clamp(dist(controlled, { x, y }) / 26, 5, 11);
    kickBall(controlled, x, y, power);
  } else if (dist(controlled, ball) < 22 && ball.owner === null) {
    const power = clamp(dist(ball, { x, y }) / 26, 5, 11);
    kickBall(controlled, x, y, power);
  }
}

// ---------- AI ----------
function nearestOutfieldToBall(team) {
  return outfield(team).reduce((a, b) =>
    (dist(a, ball) < dist(b, ball) ? a : b));
}

function aiMove(p, tx, ty, speed) {
  moveToward(p, tx, ty, speed);
  clampPlayer(p);
}

function updateAI() {
  const redHas = ball.owner && ball.owner.team === 'red';
  const blueHas = ball.owner && ball.owner.team === 'blue';

  for (const p of players) {
    if (p.kickCd > 0) p.kickCd--;
    if (p === controlled) continue;
    if (p.role === 'GK') { updateGK(p); continue; }

    if (p.team === 'red') {
      if (ball.owner === p) {
        // Dribble at the blue goal with a slight zig-zag; shoot when close.
        const gx = FIELD.left, gy = 300;
        const dGoal = Math.hypot(p.x - gx, p.y - gy);
        if (dGoal < 210) {
          kickBall(p, gx, 300 + (Math.random() - 0.5) * 110, 12.5);
        } else {
          const wobble = Math.sin(Date.now() / 350 + p.num * 1.7) * 26;
          aiMove(p, p.x - 70, clamp(300 + wobble, FIELD.top + 30, FIELD.bottom - 30), p.speed * 0.95);
        }
      } else if (!redHas && p === nearestOutfieldToBall('red')) {
        // Chase the ball (or the carrier).
        const tx = ball.owner ? ball.owner.x : ball.x + ball.vx * 8;
        const ty = ball.owner ? ball.owner.y : ball.y + ball.vy * 8;
        aiMove(p, tx, ty, p.speed + 0.25);
      } else {
        // Hold a shifted home position.
        const hx = p.hx + (ball.x - 480) * 0.12;
        const hy = p.hy + (ball.y - 300) * 0.15;
        aiMove(p, hx, hy, p.speed * 0.8);
      }
    } else {
      // Blue teammates (not controlled).
      if (ball.owner === p) {
        const gx = FIELD.right;
        const dGoal = Math.hypot(p.x - gx, p.y - 300);
        if (dGoal < 240) kickBall(p, gx, 300 + (Math.random() - 0.5) * 100, 12);
        else aiMove(p, p.x + p.speed * 0.8, p.y, p.speed * 0.85);
      } else if (p === nearestOutfieldToBall('blue') && (ball.owner === null || ball.owner.team === 'red')) {
        // Chase a loose ball, or press the red carrier.
        const tx = ball.owner ? ball.owner.x : ball.x + ball.vx * 6;
        const ty = ball.owner ? ball.owner.y : ball.y + ball.vy * 6;
        aiMove(p, tx, ty, p.speed);
      } else {
        const hx = p.hx + (ball.x - 480) * 0.12;
        const hy = p.hy + (ball.y - 300) * 0.15;
        aiMove(p, hx, hy, p.speed * 0.8);
      }
    }
  }
}

function updateGK(p) {
  const lineX = p.team === 'blue' ? FIELD.left + 16 : FIELD.right - 16;
  if (ball.owner === p) {
    // Hold briefly, then punt upfield to a teammate.
    p.holdT++;
    if (p.holdT > 45) {
      p.holdT = 0;
      const mates = outfield(p.team);
      const target = mates[Math.floor(Math.random() * mates.length)];
      kickBall(p, target.x, target.y, 11);
    }
    return;
  }
  p.holdT = 0;
  const targetY = clamp(ball.y, 300 - GOAL_HALF + 6, 300 + GOAL_HALF - 6);
  moveToward(p, lineX, targetY, p.speed);
  clampPlayer(p);
  // Catch a slow ball that reaches the keeper.
  if (ball.owner === null && ball.freeTimer <= 0 && dist(p, ball) < 24 && Math.hypot(ball.vx, ball.vy) < 8) {
    ball.owner = p;
    ball.vx = 0; ball.vy = 0;
  }
}

// ---------- player control ----------
function updateControlled() {
  if (!controlled) return;
  if (controlCooldown > 0) controlCooldown--;
  // Switch control to the blue outfielder nearest the ball (with hysteresis).
  if (controlCooldown === 0) {
    const best = nearestOutfieldToBall('blue');
    if (best !== controlled && dist(best, ball) < dist(controlled, ball) - 30) {
      controlled = best;
      controlCooldown = 20;
    }
  }
  const p = controlled;
  let dx = 0, dy = 0;
  if (keys.has('KeyA') || keys.has('ArrowLeft')) dx -= 1;
  if (keys.has('KeyD') || keys.has('ArrowRight')) dx += 1;
  if (keys.has('KeyW') || keys.has('ArrowUp')) dy -= 1;
  if (keys.has('KeyS') || keys.has('ArrowDown')) dy += 1;
  if (dx || dy) {
    const len = Math.hypot(dx, dy);
    const sprint = keys.has('ShiftLeft') || keys.has('ShiftRight');
    const sp = p.speed * (sprint ? 1.45 : 1) * (ball.owner === p ? 0.88 : 1);
    p.x += (dx / len) * sp;
    p.y += (dy / len) * sp;
    p.face = dx !== 0 ? Math.sign(dx) : p.face;
    clampPlayer(p);
  }
  while (clickQueue.length) {
    const c = clickQueue.shift();
    passToward(c.x, c.y);
  }
}

// ---------- ball ----------
function updateBall() {
  if (ball.freeTimer > 0) ball.freeTimer--;
  if (ball.owner) {
    const o = ball.owner;
    ball.x = o.x + o.face * 17;
    ball.y = o.y + 4;
    ball.vx = 0; ball.vy = 0;
    // Tackle: a nearby opponent can poke it loose.
    const foes = players.filter((p) => p.team !== o.team && dist(p, o) < 17);
    if (foes.length && Math.random() < 0.03) {
      const a = Math.random() * Math.PI * 2;
      ball.owner = null;
      ball.vx = Math.cos(a) * 4.5;
      ball.vy = Math.sin(a) * 4.5;
      ball.freeTimer = 14;
    }
    return;
  }
  ball.x += ball.vx;
  ball.y += ball.vy;
  ball.vx *= 0.988;
  ball.vy *= 0.988;
  if (Math.hypot(ball.vx, ball.vy) < 0.15) { ball.vx = 0; ball.vy = 0; }

  // Top / bottom walls.
  if (ball.y - ball.r < FIELD.top) { ball.y = FIELD.top + ball.r; ball.vy = Math.abs(ball.vy) * 0.7; }
  if (ball.y + ball.r > FIELD.bottom) { ball.y = FIELD.bottom - ball.r; ball.vy = -Math.abs(ball.vy) * 0.7; }

  // Goalkeeper save: a fast shot on target is parried away before it
  // reaches the line. Slow balls are caught instead (see updateGK).
  for (const gk of players.filter((p) => p.role === 'GK')) {
    const towardGoal = (gk.team === 'blue' && ball.vx < 0) || (gk.team === 'red' && ball.vx > 0);
    const speed = Math.hypot(ball.vx, ball.vy);
    if (towardGoal && speed > 6 && dist(gk, ball) < 26) {
      ball.vx = -ball.vx * 0.55;
      ball.vy += (Math.random() - 0.5) * 5;
      ball.freeTimer = 10;
      thump();
      break;
    }
  }

  // Goal lines: bounce outside the mouth, goal inside it.
  const inMouth = ball.y > 300 - GOAL_HALF && ball.y < 300 + GOAL_HALF;
  if (ball.x - ball.r < FIELD.left) {
    if (inMouth) return onGoal('red');
    ball.x = FIELD.left + ball.r; ball.vx = Math.abs(ball.vx) * 0.7;
  }
  if (ball.x + ball.r > FIELD.right) {
    if (inMouth) return onGoal('blue');
    ball.x = FIELD.right - ball.r; ball.vx = -Math.abs(ball.vx) * 0.7;
  }

  // Loose-ball pickup.
  if (ball.freeTimer <= 0) {
    for (const p of players) {
      if (dist(p, ball) < 15 && Math.hypot(ball.vx, ball.vy) < 7) {
        ball.owner = p;
        ball.vx = 0; ball.vy = 0;
        if (p.team === 'blue' && p.role !== 'GK') controlled = p;
        break;
      }
    }
  }
}

function onGoal(team) {
  if (team === 'blue') { scoreBlue++; goalScorerText = 'Azure FC — Striker No. 9'; }
  else { scoreRed++; goalScorerText = 'Crimson FC — Striker No. 11'; }
  ball.x = team === 'blue' ? FIELD.right - 8 : FIELD.left + 8;
  ball.y = 300; ball.vx = 0; ball.vy = 0;
  state = 'goal';
  bannerTimer = 110;
  goalScorerEl.textContent = goalScorerText;
  goalBanner.classList.add('show');
  spawnConfetti(team === 'blue' ? '#2f7fe0' : '#e0483e');
  goalCheer();
  updateHud();
}

function spawnConfetti(color) {
  const rng = mulberry32((Math.random() * 1e9) | 0);
  particles = [];
  for (let i = 0; i < 90; i++) {
    particles.push({
      x: 300 + rng() * 360, y: 120 + rng() * 240,
      vx: (rng() - 0.5) * 3, vy: 1 + rng() * 2.5,
      size: 4 + rng() * 5, rot: rng() * Math.PI, vr: (rng() - 0.5) * 0.2,
      color: [color, '#ffd76a', '#ffffff', '#7fd4ff'][i % 4],
    });
  }
}

// ---------- clock / hud ----------
function updateHud() {
  scoreBlueEl.textContent = scoreBlue;
  scoreRedEl.textContent = scoreRed;
  const s = Math.max(0, Math.ceil(framesLeft / 60));
  clockEl.textContent = `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
}

function fullTime() {
  state = 'fulltime';
  whistle();
  let title = 'Full Time — Draw';
  let text = `Dead level at ${scoreBlue}–${scoreRed}. Neither side could find a winner — run it back?`;
  if (scoreBlue > scoreRed) {
    title = 'Full Time — Azure Win!';
    text = `Azure FC take it ${scoreBlue}–${scoreRed} against Crimson FC. The blue wall holds and the strikers deliver. 🏆`;
  } else if (scoreRed > scoreBlue) {
    title = 'Full Time — Crimson Win';
    text = `Crimson FC edge it ${scoreRed}–${scoreBlue}. Azure FC will want revenge — hit Play Again.`;
  }
  endTitle.textContent = title;
  endText.textContent = text;
  endOverlay.classList.remove('hidden');
}

// ---------- main loop ----------
function step() {
  if (state === 'play' && !paused) {
    if (framesLeft > 0) framesLeft--;
    updateControlled();
    updateAI();
    updateBall();
    if (framesLeft <= 0 && state === 'play') fullTime();
    updateHud();
  } else if (state === 'goal') {
    updateParticles();
    if (--bannerTimer <= 0) {
      goalBanner.classList.remove('show');
      kickoff();
      state = 'play';
    }
  }
  render();
  if (!shotMode) requestAnimationFrame(step);
}

function updateParticles() {
  for (const pt of particles) {
    pt.x += pt.vx; pt.y += pt.vy; pt.rot += pt.vr;
    pt.vy = Math.min(pt.vy + 0.02, 3);
  }
}

// ---------- rendering ----------
function render() {
  ctx.clearRect(0, 0, W, H);
  drawPitch();
  drawGoals();
  for (const p of players) drawPlayer(p);
  drawBall();
  drawParticles();
}

function drawPitch() {
  // Stripes.
  for (let i = 0; i < 12; i++) {
    ctx.fillStyle = i % 2 ? '#2a9448' : '#2e9e4f';
    ctx.fillRect(FIELD.left + (i * (FIELD.right - FIELD.left)) / 12, FIELD.top,
      (FIELD.right - FIELD.left) / 12 + 1, FIELD.bottom - FIELD.top);
  }
  ctx.strokeStyle = 'rgba(255,255,255,0.9)';
  ctx.lineWidth = 3;
  ctx.strokeRect(FIELD.left, FIELD.top, FIELD.right - FIELD.left, FIELD.bottom - FIELD.top);
  // Halfway line + centre circle.
  ctx.beginPath();
  ctx.moveTo(480, FIELD.top); ctx.lineTo(480, FIELD.bottom);
  ctx.stroke();
  ctx.beginPath(); ctx.arc(480, 300, 70, 0, Math.PI * 2); ctx.stroke();
  ctx.fillStyle = '#fff';
  ctx.beginPath(); ctx.arc(480, 300, 4, 0, Math.PI * 2); ctx.fill();
  // Penalty boxes + goal areas + spots.
  for (const side of [0, 1]) {
    const x0 = side === 0 ? FIELD.left : FIELD.right;
    const dir = side === 0 ? 1 : -1;
    ctx.strokeRect(Math.min(x0, x0 + dir * 130), 150, 130, 300);
    ctx.strokeRect(Math.min(x0, x0 + dir * 55), 225, 55, 150);
    ctx.beginPath(); ctx.arc(x0 + dir * 92, 300, 4, 0, Math.PI * 2); ctx.fill();
  }
  // Corner arcs.
  ctx.lineWidth = 2;
  for (const [cx, cy, a0, a1] of [
    [FIELD.left, FIELD.top, 0, Math.PI / 2],
    [FIELD.right, FIELD.top, Math.PI / 2, Math.PI],
    [FIELD.right, FIELD.bottom, Math.PI, Math.PI * 1.5],
    [FIELD.left, FIELD.bottom, Math.PI * 1.5, Math.PI * 2],
  ]) {
    ctx.beginPath(); ctx.arc(cx, cy, 12, a0, a1); ctx.stroke();
  }
}

function drawGoals() {
  for (const side of [0, 1]) {
    const x0 = side === 0 ? FIELD.left - GOAL_DEPTH : FIELD.right;
    const x1 = side === 0 ? FIELD.left : FIELD.right + GOAL_DEPTH;
    // Net.
    ctx.fillStyle = 'rgba(255,255,255,0.16)';
    ctx.fillRect(Math.min(x0, x1), 300 - GOAL_HALF, GOAL_DEPTH, GOAL_HALF * 2);
    ctx.strokeStyle = 'rgba(255,255,255,0.5)';
    ctx.lineWidth = 1;
    for (let gx = Math.min(x0, x1); gx <= Math.max(x0, x1); gx += 8) {
      ctx.beginPath(); ctx.moveTo(gx, 300 - GOAL_HALF); ctx.lineTo(gx, 300 + GOAL_HALF); ctx.stroke();
    }
    for (let gy = 300 - GOAL_HALF; gy <= 300 + GOAL_HALF; gy += 10) {
      ctx.beginPath(); ctx.moveTo(Math.min(x0, x1), gy); ctx.lineTo(Math.max(x0, x1), gy); ctx.stroke();
    }
    // Posts.
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(side === 0 ? FIELD.left - 3 : FIELD.right - 1, 300 - GOAL_HALF - 3, 4, 8);
    ctx.fillRect(side === 0 ? FIELD.left - 3 : FIELD.right - 1, 300 + GOAL_HALF - 5, 4, 8);
  }
}

function drawPlayer(p) {
  // Shadow.
  ctx.fillStyle = 'rgba(0,0,0,0.25)';
  ctx.beginPath(); ctx.ellipse(p.x + 2, p.y + 9, 11, 4.5, 0, 0, Math.PI * 2); ctx.fill();
  // Ring for the controlled player.
  if (p === controlled && state !== 'title') {
    ctx.strokeStyle = '#ffd76a';
    ctx.lineWidth = 3;
    ctx.beginPath(); ctx.arc(p.x, p.y, 18, 0, Math.PI * 2); ctx.stroke();
    ctx.fillStyle = '#ffd76a';
    ctx.beginPath();
    ctx.moveTo(p.x, p.y - 28); ctx.lineTo(p.x - 6, p.y - 19); ctx.lineTo(p.x + 6, p.y - 19);
    ctx.closePath(); ctx.fill();
  }
  // Body.
  ctx.fillStyle = p.team === 'blue' ? '#2f7fe0' : '#e0483e';
  ctx.beginPath(); ctx.arc(p.x, p.y, 13, 0, Math.PI * 2); ctx.fill();
  ctx.strokeStyle = 'rgba(255,255,255,0.9)';
  ctx.lineWidth = 2;
  ctx.stroke();
  // Number.
  ctx.fillStyle = '#fff';
  ctx.font = 'bold 11px Arial';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(String(p.num), p.x, p.y + 0.5);
  // Facing tick.
  ctx.strokeStyle = 'rgba(255,255,255,0.75)';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(p.x + p.face * 12, p.y);
  ctx.lineTo(p.x + p.face * 18, p.y);
  ctx.stroke();
}

function drawBall() {
  ctx.fillStyle = 'rgba(0,0,0,0.3)';
  ctx.beginPath(); ctx.ellipse(ball.x + 2, ball.y + 5, 7, 3, 0, 0, Math.PI * 2); ctx.fill();
  ctx.fillStyle = '#ffffff';
  ctx.beginPath(); ctx.arc(ball.x, ball.y, ball.r, 0, Math.PI * 2); ctx.fill();
  ctx.strokeStyle = '#222';
  ctx.lineWidth = 1;
  ctx.stroke();
  ctx.fillStyle = '#222';
  for (let i = 0; i < 5; i++) {
    const a = (i / 5) * Math.PI * 2 + 0.6;
    ctx.beginPath();
    ctx.arc(ball.x + Math.cos(a) * 4, ball.y + Math.sin(a) * 4, 1.4, 0, Math.PI * 2);
    ctx.fill();
  }
}

function drawParticles() {
  for (const pt of particles) {
    ctx.save();
    ctx.translate(pt.x, pt.y);
    ctx.rotate(pt.rot);
    ctx.fillStyle = pt.color;
    ctx.fillRect(-pt.size / 2, -pt.size / 2, pt.size, pt.size * 0.6);
    ctx.restore();
  }
}

// ---------- screenshot mode (?shot=...) ----------
function setupShot(shot, seed) {
  shotMode = shot;
  const rng = mulberry32(seed || 1);
  hideOverlays();
  if (shot === 'start') {
    state = 'title';
    kickoff();
    titleOverlay.classList.remove('hidden');
  } else if (shot === 'play') {
    state = 'play';
    scoreBlue = 1; scoreRed = 0; framesLeft = 84 * 60;
    kickoff();
    // Hand-placed midfield action.
    ball.x = 640; ball.y = 290; ball.vx = 3; ball.vy = -1; ball.owner = null;
    const set = (team, role, x, y) => {
      const p = players.find((q) => q.team === team && q.role === role && q.num === (team === 'blue' ? { GK: 1, DF: 2, MF: 8, FW: 9 }[role] : { GK: 1, DF: 4, MF: 10, FW: 11 }[role]));
      if (p) { p.x = x; p.y = y; }
      return p;
    };
    set('blue', 'GK', 92, 305);
    set('blue', 'DF', 380, 200);
    const blueDF3 = players.find((q) => q.team === 'blue' && q.num === 3);
    if (blueDF3) { blueDF3.x = 380; blueDF3.y = 420; }
    set('blue', 'MF', 520, 335);
    set('blue', 'FW', 606, 296);
    set('red', 'GK', 868, 285);
    set('red', 'DF', 700, 420);
    const redDF5 = players.find((q) => q.team === 'red' && q.num === 5);
    if (redDF5) { redDF5.x = 770; redDF5.y = 180; }
    set('red', 'MF', 560, 385);
    set('red', 'FW', 700, 255);
    controlled = players.find((q) => q.team === 'blue' && q.role === 'FW');
  } else if (shot === 'goal') {
    state = 'goal';
    scoreBlue = 2; scoreRed = 1; framesLeft = 47 * 60;
    kickoff();
    ball.x = FIELD.right - 8; ball.y = 300; ball.vx = 0; ball.vy = 0;
    goalScorerText = 'Azure FC — Striker No. 9';
    goalScorerEl.textContent = goalScorerText;
    goalBanner.classList.add('show');
    const fw = players.find((q) => q.team === 'blue' && q.role === 'FW');
    if (fw) { fw.x = 815; fw.y = 300; }
    const mf = players.find((q) => q.team === 'blue' && q.role === 'MF');
    if (mf) { mf.x = 760; mf.y = 360; }
    particles = [];
    for (let i = 0; i < 90; i++) {
      particles.push({
        x: 300 + rng() * 360, y: 120 + rng() * 240,
        vx: 0, vy: 0, size: 4 + rng() * 5, rot: rng() * Math.PI, vr: 0,
        color: ['#2f7fe0', '#ffd76a', '#ffffff', '#7fd4ff'][i % 4],
      });
    }
  } else if (shot === 'end') {
    state = 'fulltime';
    scoreBlue = 2; scoreRed = 1; framesLeft = 0;
    kickoff();
    endTitle.textContent = 'Full Time — Azure Win!';
    endText.textContent = 'Azure FC take it 2–1 against Crimson FC. The blue wall holds and the strikers deliver. 🏆';
    endOverlay.classList.remove('hidden');
  }
  updateHud();
  render();
}

// ---------- boot ----------
kickoff();
updateHud();
const params = new URLSearchParams(window.location.search);
if (params.has('shot')) {
  setupShot(params.get('shot'), parseInt(params.get('seed') || '1', 10));
} else {
  render();
  requestAnimationFrame(step);
}
