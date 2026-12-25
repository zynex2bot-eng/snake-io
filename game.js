'use strict';

/* ================= Configuration ================= */
const ARENA = 2400;          // arena radius
const AI_COUNT = 14;
const FOOD_TARGET = 1300;
const FOOD_MAX = 2200;
const SPACING = 6;           // distance between body points
const START_MASS = 20;
const TAU = Math.PI * 2;
const PALETTE = ['#39ff88', '#35e7ff', '#ff3df2', '#ffd93d', '#ff6b3d', '#8f6bff', '#ff4d6d', '#4d8dff'];
const AI_NAMES = ['Viper', 'Cobra', 'Noodle', 'Mamba', 'Slinky', 'Fang', 'Pixel', 'Nova',
  'Ziggy', 'Python', 'Comet', 'Blaze', 'Wiggles', 'Toxin'];
const AI_COLORS = ['#ff4d6d', '#35e7ff', '#ffd93d', '#8f6bff', '#ff6b3d', '#39ff88', '#ff3df2',
  '#4d8dff', '#b6ff3d', '#ff9ecb', '#3dffd8', '#ffae3d', '#c77dff', '#f2f5ff'];

/* ================= Helpers ================= */
const $ = id => document.getElementById(id);
const rand = (a, b) => a + Math.random() * (b - a);
const pick = list => list[Math.floor(Math.random() * list.length)];
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const angleDiff = (a, b) => Math.atan2(Math.sin(a - b), Math.cos(a - b));

const store = {
  get(key, fallback) {
    try { const v = localStorage.getItem('snakeio.' + key); return v === null ? fallback : v; }
    catch (e) { return fallback; }
  },
  set(key, value) {
    try { localStorage.setItem('snakeio.' + key, String(value)); } catch (e) { /* storage blocked */ }
  }
};

/* ================= Sound (Web Audio) ================= */
const Sound = {
  on: store.get('sound', 'on') === 'on',
  ctx: null,
  lastEat: 0,
  unlock() {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    if (!this.ctx) this.ctx = new AC();
    if (this.ctx.state === 'suspended') this.ctx.resume().catch(() => {});
  },
  tone(from, to, duration, type, volume, delay = 0) {
    if (!this.on || !this.ctx) return;
    const t = this.ctx.currentTime + delay;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(from, t);
    osc.frequency.exponentialRampToValueAtTime(to, t + duration);
    gain.gain.setValueAtTime(volume, t);
    gain.gain.exponentialRampToValueAtTime(0.001, t + duration);
    osc.connect(gain);
    gain.connect(this.ctx.destination);
    osc.start(t);
    osc.stop(t + duration);
  },
  eat() {
    const now = performance.now();
    if (now - this.lastEat < 60) return;
    this.lastEat = now;
    this.tone(rand(500, 620), 980, 0.07, 'sine', 0.07);
  },
  boost() { this.tone(150, 320, 0.16, 'sawtooth', 0.025); },
  click() { this.tone(420, 700, 0.08, 'triangle', 0.1); },
  kill() { [523, 659, 880].forEach((f, i) => this.tone(f, f, 0.12, 'square', 0.05, i * 0.08)); },
  die() { this.tone(420, 50, 0.7, 'sawtooth', 0.14); },
  toggle() {
    this.on = !this.on;
    store.set('sound', this.on ? 'on' : 'off');
    this.unlock();
    this.click();
    updateSoundButtons();
  }
};

function updateSoundButtons() {
  document.querySelectorAll('.sound-toggle').forEach(btn => {
    const icon = Sound.on ? '🔊' : '🔇';
    btn.textContent = btn.classList.contains('long') ? `${icon} SOUND: ${Sound.on ? 'ON' : 'OFF'}` : icon;
    btn.setAttribute('aria-pressed', String(Sound.on));
  });
}

/* ================= Game state ================= */
const canvas = $('game');
const ctx = canvas.getContext('2d');
const mini = $('minimap');
const mctx = mini.getContext('2d');

let width = 0, height = 0, dpr = 1;
let state = 'loading';
let snakes = [], food = [], particles = [];
let player = null;
let foodGrid = new Map(), bodyGrid = new Map();
let elapsed = 0, clock = 0, lastTime = 0, hudTimer = 0, dieTimer = 0, boostSoundTimer = 0, shake = 0;
let best = Number(store.get('best', 0)) || 0;
let chosenColor = store.get('color', PALETTE[0]);
let nickname = 'Player';
const camera = { x: 0, y: 0, zoom: 1 };
const input = { angle: 0, mouseBoost: false, keyBoost: false, touchBoost: false };
const sprites = new Map();

/* ================= Spatial grids ================= */
const cellKey = (cx, cy) => (cx + 500) * 1000 + (cy + 500);

function gridAdd(grid, size, x, y, item) {
  const key = cellKey(Math.floor(x / size), Math.floor(y / size));
  const cell = grid.get(key);
  if (cell) cell.push(item); else grid.set(key, [item]);
}

function gridQuery(grid, size, x, y, radius, visit) {
  const x1 = Math.floor((x + radius) / size), y1 = Math.floor((y + radius) / size);
  for (let cx = Math.floor((x - radius) / size); cx <= x1; cx++) {
    for (let cy = Math.floor((y - radius) / size); cy <= y1; cy++) {
      const cell = grid.get(cellKey(cx, cy));
      if (cell) for (let i = 0; i < cell.length; i++) visit(cell[i]);
    }
  }
}

function rebuildGrids() {
  foodGrid = new Map();
  for (const f of food) gridAdd(foodGrid, 120, f.x, f.y, f);
  bodyGrid = new Map();
  for (const s of snakes) {
    if (!s.alive) continue;
    for (let i = 0; i < s.pts.length; i++) {
      gridAdd(bodyGrid, 100, s.pts[i].x, s.pts[i].y, { s, x: s.pts[i].x, y: s.pts[i].y });
    }
  }
}

/* ================= Food & particles ================= */
function makeFood(x, y, value = 1, color = pick(PALETTE)) {
  return { x, y, value, color, r: value > 1 ? rand(7, 9) : rand(3.5, 5.5), phase: rand(0, TAU), eaten: false };
}

function randomFood() {
  const a = rand(0, TAU), d = Math.sqrt(Math.random()) * (ARENA - 40);
  return makeFood(Math.cos(a) * d, Math.sin(a) * d);
}

function glowSprite(color) {
  let sprite = sprites.get(color);
  if (sprite) return sprite;
  sprite = document.createElement('canvas');
  sprite.width = sprite.height = 64;
  const g = sprite.getContext('2d');
  const grad = g.createRadialGradient(32, 32, 0, 32, 32, 32);
  grad.addColorStop(0, '#ffffff');
  grad.addColorStop(0.22, color);
  grad.addColorStop(0.36, color + '88');
  grad.addColorStop(1, color + '00');
  g.fillStyle = grad;
  g.fillRect(0, 0, 64, 64);
  sprites.set(color, sprite);
  return sprite;
}

function burst(x, y, color, count, speed) {
  for (let i = 0; i < count && particles.length < 600; i++) {
    const a = rand(0, TAU), v = rand(speed * 0.2, speed);
    const life = rand(0.3, 0.8);
    particles.push({ x, y, vx: Math.cos(a) * v, vy: Math.sin(a) * v, life, max: life, color, size: rand(5, 11) });
  }
}

/* ================= Snakes ================= */
const radiusFor = mass => 10 + Math.min(16, Math.sqrt(mass) * 0.6);
const lengthFor = mass => Math.min(520, Math.floor(18 + mass * 0.9));

function findSpawn() {
  let bestSpot = { x: 0, y: 0 }, bestDist = -1;
  for (let i = 0; i < 25; i++) {
    const a = rand(0, TAU), d = Math.sqrt(Math.random()) * (ARENA * 0.75);
    const spot = { x: Math.cos(a) * d, y: Math.sin(a) * d };
    let near = Infinity;
    for (const s of snakes) {
      if (!s.alive) continue;
      for (let j = 0; j < s.pts.length; j += 5) {
        near = Math.min(near, Math.hypot(s.pts[j].x - spot.x, s.pts[j].y - spot.y));
      }
    }
    if (near > bestDist) { bestDist = near; bestSpot = spot; }
    if (near > 800) break;
  }
  return bestSpot;
}

function makeSnake(name, color, mass, isPlayer) {
  const spot = findSpawn();
  const angle = Math.atan2(-spot.y, -spot.x) + rand(-0.6, 0.6);
  const pts = [];
  for (let i = 0; i < lengthFor(mass); i++) {
    pts.push({ x: spot.x - Math.cos(angle) * i * SPACING, y: spot.y - Math.sin(angle) * i * SPACING });
  }
  return {
    name, color, mass, isPlayer, pts, angle, target: angle,
    r: radiusFor(mass), score: isPlayer ? 0 : Math.floor(mass - START_MASS), kills: 0,
    alive: true, boosting: false, shield: 2.5, think: 0, respawn: 0, drop: 0,
    box: { x1: spot.x, y1: spot.y, x2: spot.x, y2: spot.y }
  };
}

function makeBot(i) {
  return makeSnake(AI_NAMES[i], AI_COLORS[i], rand(START_MASS, 130), false);
}

function resetWorld(withPlayer) {
  snakes = [];
  particles = [];
  food = [];
  elapsed = 0;
  shake = 0;
  for (let i = 0; i < FOOD_TARGET; i++) food.push(randomFood());
  player = null;
  if (withPlayer) {
    player = makeSnake(nickname, chosenColor, START_MASS, true);
    snakes.push(player);
    input.angle = player.angle;
  }
  for (let i = 0; i < AI_COUNT; i++) snakes.push(makeBot(i));
  const focus = player || snakes[0];
  camera.x = focus.pts[0].x;
  camera.y = focus.pts[0].y;
  camera.zoom = targetZoom(focus);
  rebuildGrids();
}

const speedMultiplier = () => 1 + Math.min(0.4, elapsed / 500);

/* ================= AI ================= */
function clearance(snake, angle) {
  const head = snake.pts[0];
  const reach = snake.boosting ? 260 : 180;
  for (let d = snake.r + 20; d <= reach; d += 28) {
    const x = head.x + Math.cos(angle) * d, y = head.y + Math.sin(angle) * d;
    if (Math.hypot(x, y) > ARENA - snake.r - 10) return d;
    let hit = false;
    gridQuery(bodyGrid, 100, x, y, snake.r + 34, p => {
      if (!hit && p.s !== snake && Math.hypot(p.x - x, p.y - y) < p.s.r + snake.r + 8) hit = true;
    });
    if (hit) return d;
  }
  return Infinity;
}

function thinkBot(s) {
  const head = s.pts[0];
  let goal = s.angle;
  let wantBoost = false;

  // 1. Look for the most rewarding food nearby
  let bestValue = 0;
  gridQuery(foodGrid, 120, head.x, head.y, 320, f => {
    const d = Math.hypot(f.x - head.x, f.y - head.y);
    const a = Math.atan2(f.y - head.y, f.x - head.x);
    const value = f.value / (d + 60) * (1.4 - Math.abs(angleDiff(a, s.angle)) / Math.PI);
    if (value > bestValue) { bestValue = value; goal = a; }
  });

  // 2. Bigger snakes sometimes try to cut off the player
  if (player && player.alive && s.mass > 45 && s.mass > player.mass * 0.8) {
    const p = player.pts[0];
    const d = Math.hypot(p.x - head.x, p.y - head.y);
    if (d < 380) {
      goal = Math.atan2(p.y + Math.sin(player.angle) * 130 - head.y, p.x + Math.cos(player.angle) * 130 - head.x);
      wantBoost = d > 120 && Math.random() < 0.35;
    }
  }

  // 3. Turn back before reaching the wall
  if (Math.hypot(head.x, head.y) > ARENA - 320) goal = Math.atan2(-head.y, -head.x);

  // 4. Steer around danger: pick the clear heading closest to the goal
  s.boosting = wantBoost && s.mass > START_MASS + 8;
  let choice = goal, choiceScore = -Infinity;
  for (const offset of [0, 0.4, -0.4, 0.85, -0.85, 1.4, -1.4, 2.2, -2.2, Math.PI]) {
    const a = goal + offset;
    const free = clearance(s, a);
    const score = Math.min(free, 400) - Math.abs(offset) * 12 - Math.abs(angleDiff(a, s.angle)) * 8;
    if (score > choiceScore) { choiceScore = score; choice = a; }
    if (free === Infinity && offset === 0) break;
  }
  if (choice !== goal) s.boosting = false;
  s.target = choice;
}

/* ================= Simulation ================= */
function moveSnake(s, dt) {
  const boosting = s.boosting && s.mass > 10;
  const speed = (boosting ? 310 : 165) * speedMultiplier();
  const turn = 4.6 / (1 + (s.r - 10) * 0.04) * dt;
  s.angle += clamp(angleDiff(s.target, s.angle), -turn, turn);
  s.shield = Math.max(0, s.shield - dt);

  const head = s.pts[0];
  head.x += Math.cos(s.angle) * speed * dt;
  head.y += Math.sin(s.angle) * speed * dt;

  // Lay down evenly spaced body points behind the head
  let neck = s.pts[1];
  let dist = Math.hypot(head.x - neck.x, head.y - neck.y);
  while (dist >= SPACING) {
    const k = SPACING / dist;
    neck = { x: neck.x + (head.x - neck.x) * k, y: neck.y + (head.y - neck.y) * k };
    s.pts.splice(1, 0, neck);
    dist -= SPACING;
  }

  if (boosting) {
    s.mass -= 5 * dt;
    s.drop += dt;
    const tail = s.pts[s.pts.length - 1];
    if (s.drop > 0.22) {
      s.drop = 0;
      food.push(makeFood(tail.x + rand(-6, 6), tail.y + rand(-6, 6), 1, s.color));
    }
    if (Math.random() < dt * 30 && particles.length < 600) {
      particles.push({ x: tail.x, y: tail.y, vx: rand(-30, 30), vy: rand(-30, 30), life: 0.45, max: 0.45, color: s.color, size: 8 });
    }
  }

  s.r = radiusFor(s.mass);
  const length = lengthFor(s.mass);
  while (s.pts.length > length) s.pts.pop();

  const box = s.box;
  box.x1 = box.x2 = head.x;
  box.y1 = box.y2 = head.y;
  for (const p of s.pts) {
    if (p.x < box.x1) box.x1 = p.x; else if (p.x > box.x2) box.x2 = p.x;
    if (p.y < box.y1) box.y1 = p.y; else if (p.y > box.y2) box.y2 = p.y;
  }
}

function eatFood(s, dt) {
  const head = s.pts[0];
  const reach = s.r * 2.6 + 14;
  gridQuery(foodGrid, 120, head.x, head.y, reach, f => {
    if (f.eaten) return;
    const d = Math.hypot(head.x - f.x, head.y - f.y);
    if (d < s.r + f.r) {
      f.eaten = true;
      s.mass += f.value;
      s.score += f.value;
      if (s.isPlayer) {
        Sound.eat();
        burst(f.x, f.y, f.color, 5, 90);
      }
    } else if (d < reach) {          // magnet effect
      const pull = Math.min(1, 520 * dt / d);
      f.x += (head.x - f.x) * pull;
      f.y += (head.y - f.y) * pull;
    }
  });
}

// Returns null when safe, otherwise { killer } (killer is null for the wall)
function findCollision(s) {
  const head = s.pts[0];
  if (Math.hypot(head.x, head.y) > ARENA - s.r * 0.5) return { killer: null };
  if (s.shield > 0) return null;
  let result = null;
  gridQuery(bodyGrid, 100, head.x, head.y, s.r + 30, p => {
    const other = p.s;
    if (result || other === s || other.shield > 0) return;
    if (Math.hypot(p.x - head.x, p.y - head.y) > (s.r + other.r) * 0.78) return;
    // Head-to-head: only the smaller snake is eliminated
    const oh = other.pts[0];
    if (Math.hypot(oh.x - head.x, oh.y - head.y) < s.r + other.r && s.mass > other.mass) return;
    result = { killer: other };
  });
  return result;
}

function eliminate(s, killer) {
  s.alive = false;
  s.respawn = 3;
  const drops = Math.min(110, Math.ceil(s.pts.length / 3));
  const value = Math.max(1, Math.round(s.mass * 0.7 / drops));
  const step = s.pts.length / drops;
  for (let i = 0; i < drops; i++) {
    const p = s.pts[Math.floor(i * step)];
    food.push(makeFood(p.x + rand(-10, 10), p.y + rand(-10, 10), value, s.color));
    if (i % 4 === 0) burst(p.x, p.y, s.color, 6, 170);
  }
  if (killer) {
    killer.kills++;
    if (killer.isPlayer) Sound.kill();
  }
  if (s.isPlayer) {
    state = 'dying';
    dieTimer = 1.1;
    shake = 16;
    s.reason = killer ? `You crashed into ${killer.name}` : 'You hit the arena wall';
    releaseControls();
    Sound.die();
  }
}

function update(dt) {
  clock += dt;
  if (state === 'playing') elapsed += dt;
  rebuildGrids();

  if (player && player.alive) {
    player.target = input.angle;
    player.boosting = input.mouseBoost || input.keyBoost || input.touchBoost;
    boostSoundTimer -= dt;
    if (player.boosting && player.mass > 10 && boostSoundTimer <= 0) {
      Sound.boost();
      boostSoundTimer = 0.15;
    }
  }

  for (let i = 0; i < snakes.length; i++) {
    const s = snakes[i];
    if (!s.alive) {
      if (!s.isPlayer && (s.respawn -= dt) <= 0) snakes[i] = makeBot(AI_NAMES.indexOf(s.name));
      continue;
    }
    if (!s.isPlayer && (s.think -= dt) <= 0) {
      s.think = rand(0.09, 0.16);
      thinkBot(s);
    }
    moveSnake(s, dt);
    eatFood(s, dt);
  }

  food = food.filter(f => !f.eaten);
  rebuildGrids();

  // Detect all collisions first so that no snake gets an order advantage
  const dead = [];
  for (const s of snakes) {
    if (!s.alive) continue;
    const hit = findCollision(s);
    if (hit) dead.push([s, hit.killer]);
  }
  for (const [s, killer] of dead) eliminate(s, killer);

  if (food.length > FOOD_MAX) food.splice(0, food.length - FOOD_MAX);
  for (let i = 0; i < 6 && food.length < FOOD_TARGET; i++) food.push(randomFood());

  for (const p of particles) {
    p.x += p.vx * dt;
    p.y += p.vy * dt;
    p.vx *= 0.95;
    p.vy *= 0.95;
    p.life -= dt;
  }
  particles = particles.filter(p => p.life > 0);
  shake = Math.max(0, shake - dt * 30);

  if (state === 'dying' && (dieTimer -= dt) <= 0) gameOver();
}

/* ================= Rendering ================= */
function targetZoom(s) {
  const base = clamp(Math.min(width, height) / 720, 0.55, 1.25);
  return base / (1 + (s.r - 11) * 0.025);
}

function updateCamera(dt) {
  let focus = player;
  if (!focus) focus = snakes.filter(s => s.alive).sort((a, b) => b.mass - a.mass)[0];
  if (!focus) return;
  const k = 1 - Math.exp(-(player ? 12 : 2) * dt);
  camera.x += (focus.pts[0].x - camera.x) * k;
  camera.y += (focus.pts[0].y - camera.y) * k;
  camera.zoom += (targetZoom(focus) - camera.zoom) * (1 - Math.exp(-3 * dt));
}

function drawBackground(view) {
  const size = 80;
  ctx.strokeStyle = 'rgba(90, 120, 255, 0.09)';
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  for (let x = Math.floor(view.x1 / size) * size; x <= view.x2; x += size) {
    ctx.moveTo(x, view.y1);
    ctx.lineTo(x, view.y2);
  }
  for (let y = Math.floor(view.y1 / size) * size; y <= view.y2; y += size) {
    ctx.moveTo(view.x1, y);
    ctx.lineTo(view.x2, y);
  }
  ctx.stroke();

  // Darken everything outside the arena and draw the neon wall
  ctx.fillStyle = 'rgba(255, 30, 80, 0.13)';
  ctx.beginPath();
  ctx.rect(view.x1, view.y1, view.x2 - view.x1, view.y2 - view.y1);
  ctx.arc(0, 0, ARENA, 0, TAU, true);
  ctx.fill('evenodd');
  for (const [w, c] of [[26, 'rgba(255, 61, 120, 0.18)'], [6, '#ff3d78']]) {
    ctx.lineWidth = w;
    ctx.strokeStyle = c;
    ctx.beginPath();
    ctx.arc(0, 0, ARENA, 0, TAU);
    ctx.stroke();
  }
}

function drawSnake(s) {
  const pts = s.pts, r = s.r, head = pts[0];
  ctx.save();
  ctx.globalAlpha = s.shield > 0 ? 0.55 + 0.3 * Math.sin(clock * 14) : 1;
  const alpha = ctx.globalAlpha;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.beginPath();
  ctx.moveTo(head.x, head.y);
  for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i].x, pts[i].y);

  const stroke = (color, w, a) => {
    ctx.globalAlpha = alpha * a;
    ctx.strokeStyle = color;
    ctx.lineWidth = w;
    ctx.stroke();
  };
  const boosting = s.boosting && s.mass > 10;
  stroke(s.color, r * 2 + (boosting ? 22 : 11), boosting ? 0.32 + 0.1 * Math.sin(clock * 30) : 0.18);
  stroke('#05071a', r * 2 + 3, 1);
  stroke(s.color, r * 2, 1);
  ctx.setLineDash([r * 0.2, r * 2.2]);
  stroke('#000000', r * 1.9, 0.22);
  ctx.setLineDash([]);
  stroke('#ffffff', r * 0.55, 0.22);

  // Eyes
  ctx.globalAlpha = alpha;
  for (const side of [-1, 1]) {
    const a = s.angle + side * 0.75;
    const ex = head.x + Math.cos(a) * r * 0.6, ey = head.y + Math.sin(a) * r * 0.6;
    ctx.fillStyle = '#ffffff';
    ctx.beginPath();
    ctx.arc(ex, ey, r * 0.36, 0, TAU);
    ctx.fill();
    ctx.fillStyle = '#080a18';
    ctx.beginPath();
    ctx.arc(ex + Math.cos(s.angle) * r * 0.14, ey + Math.sin(s.angle) * r * 0.14, r * 0.19, 0, TAU);
    ctx.fill();
  }

  ctx.font = '700 14px system-ui, sans-serif';
  ctx.textAlign = 'center';
  ctx.fillStyle = 'rgba(255, 255, 255, 0.88)';
  ctx.fillText(s.name, head.x, head.y - r - 10);
  ctx.restore();
}

function render() {
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.fillStyle = '#070a18';
  ctx.fillRect(0, 0, width, height);

  const z = camera.zoom;
  ctx.translate(width / 2 + rand(-shake, shake), height / 2 + rand(-shake, shake));
  ctx.scale(z, z);
  ctx.translate(-camera.x, -camera.y);
  const view = {
    x1: camera.x - width / 2 / z - 40, x2: camera.x + width / 2 / z + 40,
    y1: camera.y - height / 2 / z - 40, y2: camera.y + height / 2 / z + 40
  };
  drawBackground(view);

  ctx.globalCompositeOperation = 'lighter';
  for (const f of food) {
    if (f.x < view.x1 || f.x > view.x2 || f.y < view.y1 || f.y > view.y2) continue;
    const size = f.r * (4.6 + Math.sin(clock * 4 + f.phase) * 0.8);
    ctx.drawImage(glowSprite(f.color), f.x - size / 2, f.y - size / 2, size, size);
  }
  ctx.globalCompositeOperation = 'source-over';

  // Player is drawn last so it stays visible
  const order = snakes.filter(s => s.alive).sort((a, b) => a.isPlayer - b.isPlayer);
  for (const s of order) {
    const b = s.box, m = s.r + 40;
    if (b.x2 + m < view.x1 || b.x1 - m > view.x2 || b.y2 + m < view.y1 || b.y1 - m > view.y2) continue;
    drawSnake(s);
  }

  ctx.globalCompositeOperation = 'lighter';
  for (const p of particles) {
    ctx.globalAlpha = Math.max(0, p.life / p.max);
    ctx.drawImage(glowSprite(p.color), p.x - p.size, p.y - p.size, p.size * 2, p.size * 2);
  }
  ctx.globalAlpha = 1;
  ctx.globalCompositeOperation = 'source-over';
}

function drawMinimap() {
  const c = 150, scale = 142 / ARENA;
  mctx.clearRect(0, 0, 300, 300);
  mctx.fillStyle = 'rgba(10, 15, 38, 0.8)';
  mctx.strokeStyle = '#ff3d78';
  mctx.lineWidth = 4;
  mctx.beginPath();
  mctx.arc(c, c, 146, 0, TAU);
  mctx.fill();
  mctx.stroke();
  for (const s of snakes) {
    if (!s.alive) continue;
    mctx.fillStyle = s.isPlayer ? '#ffffff' : s.color;
    mctx.beginPath();
    mctx.arc(c + s.pts[0].x * scale, c + s.pts[0].y * scale, s.isPlayer ? 10 : 6, 0, TAU);
    mctx.fill();
    if (s.isPlayer) {
      mctx.strokeStyle = s.color;
      mctx.lineWidth = 5;
      mctx.stroke();
    }
  }
}

/* ================= HUD & screens ================= */
function updateHud() {
  if (!player) return;
  $('score').textContent = player.score;
  $('best').textContent = Math.max(best, player.score);
  $('speed').textContent = speedMultiplier().toFixed(2) + 'x';

  const ranked = snakes.filter(s => s.alive).sort((a, b) => b.score - a.score);
  $('leaders').replaceChildren(...ranked.slice(0, 5).map((s, i) => {
    const li = document.createElement('li');
    if (s.isPlayer) li.className = 'me';
    for (const [cls, text] of [['pos', `${i + 1}.`], ['name', s.name], ['pts', s.score]]) {
      const span = document.createElement('span');
      span.className = cls;
      span.textContent = text;
      if (cls === 'name') span.style.color = s.color;
      li.appendChild(span);
    }
    return li;
  }));
  const rank = ranked.indexOf(player) + 1;
  $('rank').textContent = rank ? `Your rank: ${rank} / ${ranked.length}` : '';
}

function showScreen(id) {
  for (const name of ['loading', 'menu', 'pause', 'gameover']) $(name).classList.toggle('hidden', name !== id);
}

function releaseControls() {
  input.mouseBoost = input.keyBoost = input.touchBoost = false;
  joystickId = null;
  boostId = null;
  $('boostBtn').classList.remove('active');
  resetJoystick();
}

function startGame() {
  Sound.unlock();
  Sound.click();
  nickname = $('nickname').value.trim() || 'Player';
  store.set('nick', $('nickname').value.trim());
  if (document.activeElement) document.activeElement.blur();
  releaseControls();
  resetWorld(true);
  state = 'playing';
  showScreen(null);
  $('hud').classList.remove('hidden');
  updateHud();
}

function pauseGame() {
  if (state !== 'playing') return;
  state = 'paused';
  releaseControls();
  showScreen('pause');
}

function resumeGame() {
  if (state !== 'paused') return;
  Sound.unlock();
  Sound.click();
  if (document.activeElement) document.activeElement.blur();
  state = 'playing';
  showScreen(null);
}

function saveBest() {
  if (!player || player.score <= best) return false;
  best = player.score;
  store.set('best', best);
  $('menuBest').textContent = best;
  return true;
}

function gameOver() {
  state = 'over';
  const isRecord = saveBest();
  $('deathReason').textContent = player.reason;
  $('finalScore').textContent = player.score;
  $('finalBest').textContent = best;
  $('finalLength').textContent = player.pts.length;
  $('finalKills').textContent = player.kills;
  $('newBest').classList.toggle('hidden', !isRecord);
  $('hud').classList.add('hidden');
  showScreen('gameover');
}

function goToMenu() {
  Sound.click();
  saveBest();
  releaseControls();
  resetWorld(false);
  state = 'menu';
  $('hud').classList.add('hidden');
  showScreen('menu');
}

/* ================= Controls ================= */
let joystickId = null, boostId = null;
const joyOrigin = { x: 0, y: 0 };

function setTouchMode(on) {
  document.body.classList.toggle('touch', on);
}

function resetJoystick() {
  const joy = $('joystick');
  joy.style.left = joy.style.top = joy.style.bottom = '';
  $('knob').style.transform = '';
}

function moveJoystick(e) {
  let dx = e.clientX - joyOrigin.x, dy = e.clientY - joyOrigin.y;
  const d = Math.hypot(dx, dy);
  if (d > 6) input.angle = Math.atan2(dy, dx);
  if (d > 46) { dx *= 46 / d; dy *= 46 / d; }
  $('knob').style.transform = `translate(${dx}px, ${dy}px)`;
}

function steerWithMouse(e) {
  if (state !== 'playing' || !player) return;
  const hx = width / 2 + (player.pts[0].x - camera.x) * camera.zoom;
  const hy = height / 2 + (player.pts[0].y - camera.y) * camera.zoom;
  if (Math.hypot(e.clientX - hx, e.clientY - hy) > 8) input.angle = Math.atan2(e.clientY - hy, e.clientX - hx);
}

function bindControls() {
  canvas.addEventListener('pointerdown', e => {
    e.preventDefault();
    setTouchMode(e.pointerType !== 'mouse');
    if (state !== 'playing') return;
    if (e.pointerType === 'mouse') {
      if (e.button === 0) { input.mouseBoost = true; steerWithMouse(e); }
    } else if (joystickId === null) {      // floating joystick appears under the thumb
      joystickId = e.pointerId;
      joyOrigin.x = e.clientX;
      joyOrigin.y = e.clientY;
      const joy = $('joystick');
      joy.style.left = `${e.clientX - 60}px`;
      joy.style.top = `${e.clientY - 60}px`;
      joy.style.bottom = 'auto';
    }
  });

  window.addEventListener('pointermove', e => {
    if (e.pointerType === 'mouse') steerWithMouse(e);
    else if (e.pointerId === joystickId) moveJoystick(e);
  });

  const release = e => {
    if (e.pointerType === 'mouse') input.mouseBoost = false;
    if (e.pointerId === joystickId) { joystickId = null; resetJoystick(); }
    if (e.pointerId === boostId) {
      boostId = null;
      input.touchBoost = false;
      $('boostBtn').classList.remove('active');
    }
  };
  window.addEventListener('pointerup', release);
  window.addEventListener('pointercancel', release);

  $('boostBtn').addEventListener('pointerdown', e => {
    e.preventDefault();
    Sound.unlock();
    boostId = e.pointerId;
    input.touchBoost = true;
    $('boostBtn').classList.add('active');
  });

  window.addEventListener('keydown', e => {
    if (e.code === 'Space' && (state === 'playing' || state === 'dying')) {
      e.preventDefault();
      input.keyBoost = state === 'playing';
    } else if ((e.code === 'Escape' || e.code === 'KeyP') && !e.repeat) {
      if (state === 'playing') pauseGame();
      else if (state === 'paused') resumeGame();
    }
  });
  window.addEventListener('keyup', e => {
    if (e.code !== 'Space') return;
    input.keyBoost = false;
    if (state === 'playing') e.preventDefault();
  });

  window.addEventListener('blur', releaseControls);
  document.addEventListener('visibilitychange', () => { if (document.hidden) pauseGame(); });
  document.addEventListener('contextmenu', e => e.preventDefault());
  document.addEventListener('touchmove', e => {
    if (state === 'playing') e.preventDefault();
  }, { passive: false });
  window.addEventListener('resize', resize);

  $('menuForm').addEventListener('submit', e => { e.preventDefault(); startGame(); });
  $('againBtn').addEventListener('click', startGame);
  $('restartBtn').addEventListener('click', () => { saveBest(); startGame(); });
  $('pauseBtn').addEventListener('click', pauseGame);
  $('resumeBtn').addEventListener('click', resumeGame);
  document.querySelectorAll('.menu-btn').forEach(b => b.addEventListener('click', goToMenu));
  document.querySelectorAll('.sound-toggle').forEach(b => b.addEventListener('click', () => {
    Sound.toggle();
    b.blur();
  }));
}

function buildColorPicker() {
  const holder = $('colors');
  const custom = document.createElement('input');
  const select = (el, color) => {
    chosenColor = color;
    store.set('color', color);
    holder.querySelectorAll('.swatch').forEach(s => s.classList.toggle('selected', s === el));
  };
  if (!/^#[0-9a-f]{6}$/i.test(chosenColor)) chosenColor = PALETTE[0];
  for (const color of PALETTE) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'swatch' + (color === chosenColor ? ' selected' : '');
    b.style.background = b.style.color = color;
    b.setAttribute('aria-label', 'Snake color ' + color);
    b.addEventListener('click', () => { Sound.unlock(); Sound.click(); select(b, color); });
    holder.appendChild(b);
  }
  custom.type = 'color';
  custom.className = 'swatch';
  custom.title = 'Custom color';
  custom.setAttribute('aria-label', 'Custom snake color');
  custom.value = chosenColor;
  custom.style.color = chosenColor;
  if (!PALETTE.includes(chosenColor)) custom.classList.add('selected');
  custom.addEventListener('input', () => { custom.style.color = custom.value; select(custom, custom.value); });
  holder.appendChild(custom);
}

/* ================= Main loop ================= */
function resize() {
  width = window.innerWidth;
  height = window.innerHeight;
  dpr = Math.min(window.devicePixelRatio || 1, 2);
  canvas.width = Math.round(width * dpr);
  canvas.height = Math.round(height * dpr);
}

function frame(now) {
  let dt = clamp((now - lastTime) / 1000 || 0, 0, 0.05);
  lastTime = now;
  if (state !== 'paused') {
    const frameTime = dt;
    while (dt > 0.0001) {             // small physics steps keep collisions accurate
      const step = Math.min(dt, 1 / 60);
      update(step);
      dt -= step;
    }
    updateCamera(frameTime);
  }
  render();
  if (player && (state === 'playing' || state === 'dying' || state === 'paused')) {
    drawMinimap();
    hudTimer -= 1;
    if (hudTimer <= 0) { updateHud(); hudTimer = 12; }
  }
  requestAnimationFrame(frame);
}

function init() {
  resize();
  setTouchMode(window.matchMedia('(pointer: coarse)').matches);
  buildColorPicker();
  bindControls();
  updateSoundButtons();
  $('nickname').value = store.get('nick', '');
  $('menuBest').textContent = best;

  // Loading screen: pre-render glow sprites and build the arena while the bar fills
  const tasks = [...new Set([...PALETTE, ...AI_COLORS])].map(c => () => glowSprite(c));
  tasks.push(() => resetWorld(false));
  let done = 0;
  const total = tasks.length;
  const next = () => {
    tasks[done]();
    done++;
    $('loadBar').style.width = `${done / total * 100}%`;
    if (done < total) return setTimeout(next, 55);
    setTimeout(() => {
      state = 'menu';
      showScreen('menu');
      requestAnimationFrame(frame);
    }, 300);
  };
  next();
}

init();
