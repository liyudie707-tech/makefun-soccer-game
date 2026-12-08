// Tiny Turf Showdown — an original five-a-side soccer game in one module.
// Top-down pitch, one player you steer (the game auto-switches to your closest
// teammate), simple team AI, a goalkeeper at each end, a 90 second match clock,
// synthesized whistle/kick/goal sounds, and title / play / goal / full-time
// screens. No libraries, no network: everything is drawn on one canvas.
//
// ?seed=N fixes the kickoff randomness. ?shot=start|play|end (with &seed=N)
// stages a deterministic scene instead of running the loop, paints it and sets
// window.__shotReady so a screenshot tool can grab the frame.

// ---------- tiny deterministic RNG (mulberry32) ----------
function createRandom(seed) {
  let a = seed >>> 0;
  return function () {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ---------- synthesized sound (no audio files) ----------
const Sound = {
  ctx: null,
  ensure() {
    if (!this.ctx) {
      try { this.ctx = new (window.AudioContext || window.webkitAudioContext)(); } catch { this.ctx = null; }
    }
    if (this.ctx && this.ctx.state === 'suspended') this.ctx.resume();
  },
  tone(freq, dur, type = 'square', vol = 0.05, when = 0) {
    if (!this.ctx) return;
    const t0 = this.ctx.currentTime + when;
    const o = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    o.type = type; o.frequency.value = freq;
    g.gain.setValueAtTime(vol, t0);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    o.connect(g).connect(this.ctx.destination);
    o.start(t0); o.stop(t0 + dur + 0.02);
  },
  kick() { this.tone(140, 0.07, 'triangle', 0.08); },
  whistle(n = 1) { for (let i = 0; i < n; i++) this.tone(2350, 0.16, 'square', 0.03, i * 0.22); },
  goal() { [523, 659, 784, 1046].forEach((f, i) => this.tone(f, 0.18, 'square', 0.05, i * 0.11)); },
};

// ---------- field & match constants ----------
const W = 960, H = 600;                 // logical pitch size the canvas scales to fit
const MARGIN = 46;                      // grass border around the touchlines
const GOAL_W = 132;                     // goal mouth width
const GOAL_DEPTH = 18;
const MATCH_SECONDS = 90;
const STEP = 1 / 60;
const BALL_R = 8;
const PLAYER_R = 13;

// Formation spots as fractions of the pitch (x: own goal -> attack), per team of 5.
const FORMATION = [
  { x: 0.06, y: 0.50, role: 'gk' },
  { x: 0.24, y: 0.28, role: 'def' },
  { x: 0.24, y: 0.72, role: 'def' },
  { x: 0.45, y: 0.50, role: 'mid' },
  { x: 0.62, y: 0.42, role: 'fwd' },
];

function makeTeam(side, color, dark, name) {
  // side: 0 defends the left goal and attacks right; 1 the reverse.
  return FORMATION.map((f, i) => {
    const x = side === 0 ? f.x : 1 - f.x;
    return {
      team: side, idx: i, role: f.role, name,
      color, dark,
      homeX: x * W, homeY: f.y * H,
      x: x * W, y: f.y * H, vx: 0, vy: 0,
      speed: f.role === 'gk' ? 265 : 218 + (i * 7) % 40,
      kickCd: 0,
    };
  });
}

function createWorld(rand) {
  const world = {
    rand,
    teams: [makeTeam(0, '#2f7fe0', '#1660b8', 'YOU'), makeTeam(1, '#e0483e', '#b02a22', 'CPU')],
    ball: { x: W / 2, y: H / 2, vx: 0, vy: 0, owner: null },
    score: [0, 0],
    clock: MATCH_SECONDS,
    state: 'title',        // title | play | goal | over
    stateT: 0,
    lastScorer: -1,
    controlled: 3,         // index into teams[0]: the midfielder starts selected
    msg: '',
  };
  resetKickoff(world, -1);
  return world;
}

function resetKickoff(world, conceder) {
  for (const team of world.teams) {
    for (const p of team) { p.x = p.homeX; p.y = p.homeY; p.vx = 0; p.vy = 0; p.kickCd = 0; }
  }
  world.ball.x = W / 2; world.ball.y = H / 2;
  world.ball.vx = 0; world.ball.vy = 0; world.ball.owner = null;
  // The side that conceded kicks off toward the other half, gently.
  if (conceder === 0 || conceder === 1) {
    const dir = conceder === 0 ? 1 : -1;
    world.ball.vx = 60 * dir;
  }
  world.controlled = 3;
}

// ---------- helpers ----------
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const dist2 = (ax, ay, bx, by) => { const dx = ax - bx, dy = ay - by; return dx * dx + dy * dy; };

function moveToward(p, tx, ty, dt, speedMul = 1) {
  const dx = tx - p.x, dy = ty - p.y;
  const d = Math.hypot(dx, dy);
  const sp = p.speed * speedMul;
  if (d < 4) { p.vx *= 0.6; p.vy *= 0.6; return; }
  p.vx = (dx / d) * sp; p.vy = (dy / d) * sp;
}

function kickBall(world, p, tx, ty, power) {
  const b = world.ball;
  const dx = tx - b.x, dy = ty - b.y;
  const d = Math.hypot(dx, dy) || 1;
  b.vx = (dx / d) * power; b.vy = (dy / d) * power;
  b.owner = null;
  p.kickCd = 0.35;
  Sound.kick();
}

function nearestMate(world, p) {
  let best = null, bd = Infinity;
  for (const m of world.teams[p.team]) {
    if (m === p || m.role === 'gk') continue;
    const d = dist2(p.x, p.y, m.x, m.y);
    if (d < bd) { bd = d; best = m; }
  }
  return best;
}

// ---------- AI & physics ----------
function stepWorld(world, dt, input) {
  world.stateT += dt;
  if (world.state !== 'play') return;
  world.clock = Math.max(0, world.clock - dt);
  if (world.clock <= 0) {
    world.state = 'over'; world.stateT = 0; Sound.whistle(3);
    return;
  }
  const ball = world.ball;

  // Pick the controlled player: closest outfield teammate to the ball.
  {
    let bd = Infinity;
    world.teams[0].forEach((p, i) => {
      if (p.role === 'gk') return;
      const d = dist2(p.x, p.y, ball.x, ball.y);
      if (d < bd) { bd = d; world.controlled = i; }
    });
  }

  for (const team of world.teams) {
    const atkGoalX = team[0].team === 0 ? W : 0;         // goal this team attacks
    const ownGoalX = team[0].team === 0 ? 0 : W;
    // Which one chases: the closest outfielder to the ball.
    let chaser = null, cd = Infinity;
    for (const p of team) {
      if (p.role === 'gk') continue;
      const d = dist2(p.x, p.y, ball.x, ball.y);
      if (d < cd) { cd = d; chaser = p; }
    }
    for (const p of team) {
      p.kickCd = Math.max(0, p.kickCd - dt);
      const isControlled = p.team === 0 && team[world.controlled] === p;
      if (p.role === 'gk') {
        // Keeper hugs the goal line and tracks the ball's height, lunging if it is close.
        const gx = ownGoalX === 0 ? MARGIN * 0.55 : W - MARGIN * 0.55;
        const ty = clamp(ball.y, H / 2 - GOAL_W / 2 + 10, H / 2 + GOAL_W / 2 - 10);
        moveToward(p, gx, ty, dt, dist2(p.x, p.y, ball.x, ball.y) < 120 * 120 ? 1.25 : 0.9);
      } else if (isControlled && input) {
        const sp = p.speed * (input.sprint ? 1.35 : 1);
        p.vx = input.mx * sp; p.vy = input.my * sp;
        if (input.shoot && p.kickCd <= 0 && dist2(p.x, p.y, ball.x, ball.y) < 30 * 30) {
          kickBall(world, p, atkGoalX, H / 2 + (world.rand() - 0.5) * GOAL_W * 0.7, 560);
        } else if (input.pass && p.kickCd <= 0 && dist2(p.x, p.y, ball.x, ball.y) < 30 * 30) {
          const m = nearestMate(world, p);
          if (m) kickBall(world, p, m.x + m.vx * 0.25, m.y + m.vy * 0.25, 380);
        }
      } else if (p === chaser) {
        moveToward(p, ball.x, ball.y, dt, 1.02);
        if (p.kickCd <= 0 && dist2(p.x, p.y, ball.x, ball.y) < 30 * 30) {
          // In range: shoot if the goal is near, else dribble forward / clear upfield.
          const gd = Math.abs(atkGoalX - p.x);
          if (gd < 330) kickBall(world, p, atkGoalX, H / 2 + (world.rand() - 0.5) * GOAL_W * 0.8, 540);
          else if (p.team === 1 || world.rand() < 0.5) kickBall(world, p, atkGoalX, p.y + (world.rand() - 0.5) * 160, 430);
        }
      } else {
        // Others drift between their formation spot and the ball's pull.
        const tx = p.homeX * 0.72 + ball.x * 0.28;
        const ty = p.homeY * 0.72 + ball.y * 0.28;
        moveToward(p, tx, ty, dt, 0.82);
      }
      p.x = clamp(p.x + p.vx * dt, PLAYER_R, W - PLAYER_R);
      p.y = clamp(p.y + p.vy * dt, PLAYER_R, H - PLAYER_R);
    }
  }

  // Ball physics.
  ball.x += ball.vx * dt; ball.y += ball.vy * dt;
  ball.vx *= Math.pow(0.35, dt); ball.vy *= Math.pow(0.35, dt);
  if (Math.hypot(ball.vx, ball.vy) < 4) { ball.vx = 0; ball.vy = 0; }

  const inMouth = Math.abs(ball.y - H / 2) < GOAL_W / 2;
  // Goals.
  if (ball.x < -BALL_R && inMouth) return goal(world, 1);
  if (ball.x > W + BALL_R && inMouth) return goal(world, 0);
  // Walls: posts bounce, everything else bounces, goal mouths let it through only in range.
  if (ball.y < BALL_R) { ball.y = BALL_R; ball.vy = Math.abs(ball.vy); }
  if (ball.y > H - BALL_R) { ball.y = H - BALL_R; ball.vy = -Math.abs(ball.vy); }
  if (!inMouth) {
    if (ball.x < BALL_R) { ball.x = BALL_R; ball.vx = Math.abs(ball.vx); }
    if (ball.x > W - BALL_R) { ball.x = W - BALL_R; ball.vx = -Math.abs(ball.vx); }
  } else {
    if (ball.x < -GOAL_DEPTH - 14) { ball.x = -GOAL_DEPTH - 14; ball.vx = Math.abs(ball.vx); }
    if (ball.x > W + GOAL_DEPTH + 14) { ball.x = W + GOAL_DEPTH + 14; ball.vx = -Math.abs(ball.vx); }
  }
  // Players nudge a slow ball by running into it (dribbling).
  for (const team of world.teams) for (const p of team) {
    const d2 = dist2(p.x, p.y, ball.x, ball.y);
    const rr = PLAYER_R + BALL_R;
    if (d2 < rr * rr && Math.hypot(ball.vx, ball.vy) < 130) {
      const d = Math.sqrt(d2) || 1;
      ball.x = p.x + ((ball.x - p.x) / d) * rr;
      ball.y = p.y + ((ball.y - p.y) / d) * rr;
      ball.vx = p.vx * 0.55; ball.vy = p.vy * 0.55;
    }
  }
}

function goal(world, scorer) {
  world.score[scorer]++;
  world.lastScorer = scorer;
  world.state = 'goal'; world.stateT = 0;
  Sound.goal(); Sound.whistle(1);
}

// ---------- rendering ----------
function drawPitch(ctx) {
  // Grass with mowing stripes.
  for (let i = 0; i < 10; i++) {
    ctx.fillStyle = i % 2 ? '#2e9e4f' : '#34b357';
    ctx.fillRect((W / 10) * i, 0, W / 10 + 1, H);
  }
  ctx.fillStyle = '#267a3d';
  ctx.fillRect(0, 0, W, 4); ctx.fillRect(0, H - 4, W, 4);
  // Goals behind the lines.
  ctx.fillStyle = '#e8e8e8';
  ctx.fillRect(-GOAL_DEPTH, H / 2 - GOAL_W / 2, GOAL_DEPTH, GOAL_W);
  ctx.fillRect(W, H / 2 - GOAL_W / 2, GOAL_DEPTH, GOAL_W);
  ctx.strokeStyle = 'rgba(255,255,255,0.9)';
  ctx.lineWidth = 3;
  ctx.strokeRect(14, 14, W - 28, H - 28);
  ctx.beginPath(); ctx.moveTo(W / 2, 14); ctx.lineTo(W / 2, H - 14); ctx.stroke();
  ctx.beginPath(); ctx.arc(W / 2, H / 2, 62, 0, Math.PI * 2); ctx.stroke();
  ctx.fillStyle = '#fff';
  ctx.beginPath(); ctx.arc(W / 2, H / 2, 4, 0, Math.PI * 2); ctx.fill();
  // Boxes.
  ctx.strokeRect(14, H / 2 - 130, 104, 260);
  ctx.strokeRect(W - 118, H / 2 - 130, 104, 260);
  ctx.strokeRect(14, H / 2 - 62, 42, 124);
  ctx.strokeRect(W - 56, H / 2 - 62, 42, 124);
  // Posts.
  ctx.fillStyle = '#ffffff';
  for (const gx of [0, W]) for (const gy of [H / 2 - GOAL_W / 2, H / 2 + GOAL_W / 2]) {
    ctx.beginPath(); ctx.arc(gx, gy, 5, 0, Math.PI * 2); ctx.fill();
  }
}

function drawPlayer(ctx, p, isControlled) {
  if (isControlled) {
    ctx.strokeStyle = '#ffd83d';
    ctx.lineWidth = 3;
    ctx.beginPath(); ctx.arc(p.x, p.y + 4, PLAYER_R + 6, 0, Math.PI * 2); ctx.stroke();
    ctx.fillStyle = '#ffd83d';
    ctx.beginPath();
    ctx.moveTo(p.x - 6, p.y - PLAYER_R - 16); ctx.lineTo(p.x + 6, p.y - PLAYER_R - 16); ctx.lineTo(p.x, p.y - PLAYER_R - 8);
    ctx.closePath(); ctx.fill();
  }
  ctx.fillStyle = 'rgba(0,0,0,0.25)';
  ctx.beginPath(); ctx.ellipse(p.x, p.y + PLAYER_R - 2, PLAYER_R, 5, 0, 0, Math.PI * 2); ctx.fill();
  ctx.fillStyle = p.color;
  ctx.beginPath(); ctx.arc(p.x, p.y, PLAYER_R, 0, Math.PI * 2); ctx.fill();
  ctx.fillStyle = p.dark;
  ctx.fillRect(p.x - PLAYER_R, p.y - 3, PLAYER_R * 2, 6);
  ctx.fillStyle = '#f6c89f';
  ctx.beginPath(); ctx.arc(p.x, p.y - 3, 6.5, 0, Math.PI * 2); ctx.fill();
  ctx.fillStyle = '#fff';
  ctx.font = 'bold 10px system-ui, sans-serif';
  ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  ctx.fillText(String(p.idx + 1), p.x, p.y + 8);
}

function drawBall(ctx, b) {
  ctx.fillStyle = 'rgba(0,0,0,0.25)';
  ctx.beginPath(); ctx.ellipse(b.x, b.y + 5, BALL_R, 3.5, 0, 0, Math.PI * 2); ctx.fill();
  ctx.fillStyle = '#ffffff';
  ctx.beginPath(); ctx.arc(b.x, b.y, BALL_R, 0, Math.PI * 2); ctx.fill();
  ctx.fillStyle = '#222';
  ctx.beginPath(); ctx.arc(b.x, b.y, 3.2, 0, Math.PI * 2); ctx.fill();
  for (const a of [0, 2.1, 4.2]) {
    ctx.beginPath(); ctx.arc(b.x + Math.cos(a) * 5.6, b.y + Math.sin(a) * 5.6, 1.8, 0, Math.PI * 2); ctx.fill();
  }
}

function fmtClock(s) {
  const m = Math.floor(s / 60), r = Math.ceil(s % 60);
  return m + ':' + String(r === 60 ? 0 : r).padStart(2, '0');
}

function drawHUD(ctx, world) {
  ctx.fillStyle = 'rgba(10,20,14,0.82)';
  const bw = 300;
  ctx.beginPath(); ctx.roundRect(W / 2 - bw / 2, 10, bw, 46, 10); ctx.fill();
  ctx.font = 'bold 24px system-ui, sans-serif';
  ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  ctx.fillStyle = '#7db8ff';
  ctx.fillText('YOU', W / 2 - 92, 34);
  ctx.fillStyle = '#ff9a92';
  ctx.fillText('CPU', W / 2 + 92, 34);
  ctx.fillStyle = '#ffffff';
  ctx.font = 'bold 28px system-ui, sans-serif';
  ctx.fillText(world.score[0] + ' - ' + world.score[1], W / 2, 34);
  ctx.font = 'bold 13px system-ui, sans-serif';
  ctx.fillStyle = world.clock <= 10 && world.state === 'play' ? '#ffd83d' : '#cfe8d4';
  ctx.fillText(fmtClock(world.clock), W / 2 + 136, 35);
}

function panel(ctx, title, lines, accent) {
  ctx.fillStyle = 'rgba(8,18,12,0.78)';
  ctx.fillRect(0, 0, W, H);
  ctx.textAlign = 'center';
  ctx.fillStyle = accent;
  ctx.font = '900 64px system-ui, sans-serif';
  ctx.fillText(title, W / 2, H / 2 - 92);
  ctx.fillStyle = '#ffffff';
  ctx.font = '500 22px system-ui, sans-serif';
  lines.forEach((ln, i) => ctx.fillText(ln, W / 2, H / 2 - 18 + i * 34));
}

function render(ctx, world) {
  ctx.clearRect(0, 0, W, H);
  drawPitch(ctx);
  const all = [...world.teams[0], ...world.teams[1]].sort((a, b) => a.y - b.y);
  for (const p of all) drawPlayer(ctx, p, world.state !== 'title' && p.team === 0 && world.teams[0][world.controlled] === p);
  drawBall(ctx, world.ball);
  if (world.state !== 'title') drawHUD(ctx, world);
  if (world.state === 'title') {
    panel(ctx, 'TINY TURF SHOWDOWN', ['', 'Move: WASD / Arrows · Sprint: Shift · Pass: J · Shoot: Space', 'Beat the CPU before the final whistle. Press Enter or click to kick off.'], '#ffd83d');
  } else if (world.state === 'goal') {
    ctx.fillStyle = 'rgba(8,18,12,0.45)';
    ctx.fillRect(0, 0, W, H);
    ctx.textAlign = 'center';
    ctx.fillStyle = world.lastScorer === 0 ? '#7db8ff' : '#ff9a92';
    ctx.font = '900 84px system-ui, sans-serif';
    ctx.fillText('GOAL!', W / 2, H / 2 - 10);
    ctx.fillStyle = '#fff';
    ctx.font = 'bold 26px system-ui, sans-serif';
    ctx.fillText((world.lastScorer === 0 ? 'You scored!' : 'CPU scored.') + '  ' + world.score[0] + ' - ' + world.score[1], W / 2, H / 2 + 48);
  } else if (world.state === 'over') {
    const won = world.score[0] > world.score[1];
    const drew = world.score[0] === world.score[1];
    panel(ctx, 'FULL TIME', [
      'YOU  ' + world.score[0] + ' - ' + world.score[1] + '  CPU',
      drew ? "It's a draw. Run it back." : won ? 'You win the Tiny Turf cup!' : 'CPU takes this one. Rematch?',
      'Press Enter to play again.',
    ], won ? '#ffd83d' : '#ffffff');
  } else if (world.state === 'play' && world.stateT < 1.4 && world.clock > MATCH_SECONDS - 2) {
    ctx.textAlign = 'center';
    ctx.fillStyle = 'rgba(255,255,255,0.92)';
    ctx.font = '900 44px system-ui, sans-serif';
    ctx.fillText('KICK OFF!', W / 2, 110);
  }
}

// ---------- input ----------
function createInput() {
  const keys = new Set();
  const input = { mx: 0, my: 0, sprint: false, shoot: false, pass: false, confirm: false };
  window.addEventListener('keydown', (e) => {
    if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', ' '].includes(e.key)) e.preventDefault();
    keys.add(e.key.toLowerCase());
    if (e.key === 'Enter') input.confirm = true;
    Sound.ensure();
  });
  window.addEventListener('keyup', (e) => keys.delete(e.key.toLowerCase()));
  window.addEventListener('pointerdown', () => { input.confirm = true; Sound.ensure(); });
  input.poll = () => {
    const l = keys.has('arrowleft') || keys.has('a');
    const r = keys.has('arrowright') || keys.has('d');
    const u = keys.has('arrowup') || keys.has('w');
    const d = keys.has('arrowdown') || keys.has('s');
    input.mx = (r ? 1 : 0) - (l ? 1 : 0);
    input.my = (d ? 1 : 0) - (u ? 1 : 0);
    const n = Math.hypot(input.mx, input.my);
    if (n > 0) { input.mx /= n; input.my /= n; }
    input.sprint = keys.has('shift');
    input.shoot = keys.has(' ');
    input.pass = keys.has('j');
    return input;
  };
  return input;
}

// An autopilot for staged screenshots and the end scene: chase the ball with
// the controlled player, shoot in range. Deterministic for a fixed seed.
function autopilot(world) {
  const p = world.teams[0][world.controlled];
  const b = world.ball;
  const dx = b.x - p.x, dy = b.y - p.y;
  const n = Math.hypot(dx, dy) || 1;
  const nearGoal = b.x > W - 330;
  return {
    mx: dx / n, my: dy / n, sprint: true,
    shoot: nearGoal && Math.hypot(dx, dy) < 34,
    pass: false,
  };
}

// ---------- boot ----------
const params = new URLSearchParams(window.location.search);
const seedParam = Number.parseInt(params.get('seed') ?? '', 10);
const seed = Number.isInteger(seedParam) ? seedParam : 20261208;
const shot = params.get('shot');

const canvas = document.getElementById('game');
const status = document.getElementById('status');
const ctx = canvas.getContext('2d');

function fit() {
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  canvas.width = Math.round(window.innerWidth * dpr);
  canvas.height = Math.round(window.innerHeight * dpr);
}
window.addEventListener('resize', fit);
fit();

function paint(world) {
  const scale = Math.min(canvas.width / W, canvas.height / H);
  ctx.setTransform(scale, 0, 0, scale, (canvas.width - W * scale) / 2, (canvas.height - H * scale) / 2);
  ctx.fillStyle = '#0b3d24';
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.setTransform(scale, 0, 0, scale, (canvas.width - W * scale) / 2, (canvas.height - H * scale) / 2);
  render(ctx, world);
}

function announce(world) {
  status.textContent = 'Tiny Turf Showdown. Score you ' + world.score[0] + ', CPU ' + world.score[1] + '. ' + fmtClock(world.clock) + ' left.';
}

if (shot) {
  const world = createWorld(createRandom(seed));
  if (shot === 'start') {
    world.state = 'title';
  } else if (shot === 'play') {
    world.state = 'play';
    for (let i = 0; i < 60 * 13; i++) stepWorld(world, STEP, autopilot(world));
    if (world.state === 'goal') { world.state = 'play'; }
    world.stateT = 3;
  } else if (shot === 'end') {
    world.state = 'play';
    let guard = 0;
    while (world.state === 'play' && guard++ < 60 * 240) {
      stepWorld(world, STEP, autopilot(world));
      if (world.state === 'goal') { resetKickoff(world, world.lastScorer === 0 ? 1 : 0); world.state = 'play'; }
    }
    if (world.score[0] === world.score[1]) world.score[0]++;  // a decided cup reads better
    world.state = 'over';
  }
  paint(world);
  requestAnimationFrame(() => { paint(world); window.__shotReady = true; });
} else {
  const world = createWorld(createRandom(seed));
  const input = createInput();
  let last = performance.now(), acc = 0;
  function frame(now) {
    requestAnimationFrame(frame);
    let dt = (now - last) / 1000;
    last = now;
    if (dt > 0.25) dt = 0.25;
    acc += dt;
    const inp = input.poll();
    while (acc >= STEP) {
      acc -= STEP;
      if (world.state === 'title') {
        if (input.confirm) { world.state = 'play'; world.stateT = 0; input.confirm = false; Sound.whistle(1); }
      } else if (world.state === 'goal') {
        stepWorld(world, 0, null);
        world.stateT += STEP;
        if (world.stateT > 1.6) { resetKickoff(world, world.lastScorer === 0 ? 1 : 0); world.state = 'play'; world.stateT = 0; }
      } else if (world.state === 'over') {
        if (input.confirm) {
          const fresh = createWorld(createRandom((Math.random() * 4294967296) >>> 0));
          Object.assign(world, fresh);
          world.state = 'play'; world.stateT = 0; input.confirm = false;
        }
      } else {
        stepWorld(world, STEP, inp);
      }
    }
    paint(world);
    announce(world);
  }
  requestAnimationFrame(frame);
}
