"use strict";

// ============================================================
//  NEON SURVIVAL - a tiny twin-stick arcade game
//  Move: WASD / arrow keys   Aim: mouse   Shoot: hold click or Space
// ============================================================

const canvas = document.getElementById("game");
const ctx = canvas.getContext("2d");

function resize() {
  canvas.width = window.innerWidth;
  canvas.height = window.innerHeight;
}
window.addEventListener("resize", resize);
resize();

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

// ---------- Game data ----------
const TYPES = {
  drone:  { r: 12, speed: 90,  hp: 1, color: "#ff3d81", points: 10, sides: 4 },
  runner: { r: 9,  speed: 170, hp: 1, color: "#ffe14d", points: 20, sides: 3 },
  tank:   { r: 22, speed: 55,  hp: 4, color: "#a64dff", points: 50, sides: 6 },
};

let state = "menu"; // "menu" | "playing" | "gameover"
let player = null;
let bullets = [];
let enemies = [];
let particles = [];
let score = 0;
let chain = 0;      // kills in a row
let chainTimer = 0; // seconds left before the chain breaks
let elapsed = 0;    // seconds survived in this run
let clock = 0;      // always-running clock for animations
let spawnTimer = 0;
let shake = 0;
let gameOverAt = 0;
let best = 0;
try {
  best = Number(localStorage.getItem("neonBest")) || 0;
} catch (err) {
  /* storage may be blocked; the game still works */
}

const multiplier = () => Math.min(1 + Math.floor(chain / 5), 8);

// ---------- Input ----------
const keys = {};
const mouse = { x: window.innerWidth / 2, y: window.innerHeight / 2, down: false };

window.addEventListener("keydown", (e) => {
  keys[e.code] = true;
  if (e.code === "Space" || e.code.startsWith("Arrow")) e.preventDefault();
  if ((e.code === "Space" || e.code === "Enter") && state !== "playing") startGame();
});
window.addEventListener("keyup", (e) => {
  keys[e.code] = false;
});
canvas.addEventListener("mousemove", (e) => {
  mouse.x = e.clientX;
  mouse.y = e.clientY;
});
canvas.addEventListener("mousedown", () => {
  mouse.down = true;
  if (state !== "playing") startGame();
});
window.addEventListener("mouseup", () => {
  mouse.down = false;
});

// ---------- Sound (synthesised, so no audio files are needed) ----------
let audio = null;
function beep(freq, duration, type, volume) {
  try {
    if (!audio) audio = new (window.AudioContext || window.webkitAudioContext)();
    if (audio.state === "suspended") audio.resume();
    const osc = audio.createOscillator();
    const gain = audio.createGain();
    osc.type = type;
    osc.frequency.value = freq;
    gain.gain.setValueAtTime(volume, audio.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.0001, audio.currentTime + duration);
    osc.connect(gain);
    gain.connect(audio.destination);
    osc.start();
    osc.stop(audio.currentTime + duration);
  } catch (err) {
    /* sound is optional */
  }
}

// ---------- Game flow ----------
function startGame() {
  if (state === "gameover" && performance.now() - gameOverAt < 600) return;
  player = { x: canvas.width / 2, y: canvas.height / 2, vx: 0, vy: 0, r: 12, hp: 3, invuln: 0, cooldown: 0, angle: 0 };
  bullets = [];
  enemies = [];
  particles = [];
  score = 0;
  chain = 0;
  chainTimer = 0;
  elapsed = 0;
  spawnTimer = 0.5;
  shake = 0;
  state = "playing";
  beep(440, 0.1, "square", 0.05);
}

function endGame() {
  state = "gameover";
  gameOverAt = performance.now();
  if (score > best) {
    best = score;
    try {
      localStorage.setItem("neonBest", String(best));
    } catch (err) {
      /* ignore */
    }
  }
  beep(60, 0.6, "sawtooth", 0.1);
}

function burst(x, y, color, count, speed) {
  for (let i = 0; i < count; i++) {
    const a = Math.random() * Math.PI * 2;
    const s = Math.random() * speed;
    const life = 0.4 + Math.random() * 0.5;
    particles.push({ x, y, vx: Math.cos(a) * s, vy: Math.sin(a) * s, life, max: life, color });
  }
}

function spawnEnemy() {
  // choose a random point just outside one of the four screen edges
  const side = Math.floor(Math.random() * 4);
  const m = 30;
  let x, y;
  if (side === 0) { x = Math.random() * canvas.width; y = -m; }
  else if (side === 1) { x = canvas.width + m; y = Math.random() * canvas.height; }
  else if (side === 2) { x = Math.random() * canvas.width; y = canvas.height + m; }
  else { x = -m; y = Math.random() * canvas.height; }

  // the longer you survive, the nastier the mix gets
  const d = Math.min(elapsed / 90, 1);
  const roll = Math.random();
  let t = TYPES.drone;
  if (roll < 0.25 * d) t = TYPES.tank;
  else if (roll < 0.25 * d + 0.1 + 0.3 * d) t = TYPES.runner;

  enemies.push({
    x, y,
    r: t.r,
    speed: t.speed * (1 + 0.3 * d),
    hp: t.hp,
    maxHp: t.hp,
    color: t.color,
    points: t.points,
    sides: t.sides,
    phase: Math.random() * Math.PI * 2,
    hit: 0,
    dead: false,
  });
}

function killEnemy(e) {
  chain += 1;
  chainTimer = 2.5;
  score += e.points * multiplier();
  shake = Math.max(shake, e.maxHp > 1 ? 8 : 3);
  burst(e.x, e.y, e.color, 14 + e.maxHp * 4, 260);
  beep(120 + Math.random() * 40, 0.12, "triangle", 0.07);
}

// ---------- Update ----------
function updatePlaying(dt) {
  elapsed += dt;

  // movement: accelerate in the pressed direction, then apply friction
  let ax = 0;
  let ay = 0;
  if (keys.KeyA || keys.ArrowLeft) ax -= 1;
  if (keys.KeyD || keys.ArrowRight) ax += 1;
  if (keys.KeyW || keys.ArrowUp) ay -= 1;
  if (keys.KeyS || keys.ArrowDown) ay += 1;
  const len = Math.hypot(ax, ay) || 1;
  const accel = 1800;
  const friction = 6;
  player.vx += (ax / len) * accel * dt;
  player.vy += (ay / len) * accel * dt;
  player.vx -= player.vx * friction * dt;
  player.vy -= player.vy * friction * dt;
  player.x = clamp(player.x + player.vx * dt, player.r, canvas.width - player.r);
  player.y = clamp(player.y + player.vy * dt, player.r, canvas.height - player.r);
  player.angle = Math.atan2(mouse.y - player.y, mouse.x - player.x);
  player.invuln = Math.max(0, player.invuln - dt);

  // shooting
  player.cooldown -= dt;
  if ((mouse.down || keys.Space) && player.cooldown <= 0) {
    player.cooldown = 0.12;
    const a = player.angle + (Math.random() - 0.5) * 0.06;
    bullets.push({
      x: player.x + Math.cos(player.angle) * player.r,
      y: player.y + Math.sin(player.angle) * player.r,
      vx: Math.cos(a) * 700,
      vy: Math.sin(a) * 700,
      life: 1.2,
    });
    beep(660 + Math.random() * 80, 0.05, "square", 0.03);
  }

  // spawning (gets faster over time)
  spawnTimer -= dt;
  if (spawnTimer <= 0) {
    spawnEnemy();
    spawnTimer = Math.max(0.25, 1.1 - elapsed * 0.012);
  }

  // bullets
  for (const b of bullets) {
    b.x += b.vx * dt;
    b.y += b.vy * dt;
    b.life -= dt;
  }
  bullets = bullets.filter(
    (b) => b.life > 0 && b.x > -20 && b.x < canvas.width + 20 && b.y > -20 && b.y < canvas.height + 20
  );

  // enemies
  for (const e of enemies) {
    const dx = player.x - e.x;
    const dy = player.y - e.y;
    const d = Math.hypot(dx, dy) || 1;
    e.x += (dx / d) * e.speed * dt;
    e.y += (dy / d) * e.speed * dt;
    e.hit = Math.max(0, e.hit - dt);

    // bullets hitting this enemy
    for (const b of bullets) {
      if (b.life <= 0) continue;
      if (Math.hypot(b.x - e.x, b.y - e.y) < e.r + 3) {
        b.life = 0;
        e.hp -= 1;
        e.hit = 0.08;
        burst(b.x, b.y, e.color, 3, 120);
        beep(220, 0.04, "sawtooth", 0.03);
      }
    }
    if (e.hp <= 0 && !e.dead) {
      e.dead = true;
      killEnemy(e);
      continue;
    }

    // this enemy touching the player
    if (!e.dead && player.invuln <= 0 && d < e.r + player.r) {
      player.hp -= 1;
      player.invuln = 1.2;
      shake = 14;
      chain = 0;
      e.dead = true;
      burst(player.x, player.y, "#4df3ff", 25, 260);
      burst(e.x, e.y, e.color, 15, 200);
      beep(90, 0.25, "sawtooth", 0.08);
      if (player.hp <= 0) {
        endGame();
        return;
      }
    }
  }
  enemies = enemies.filter((e) => !e.dead);

  // the chain breaks if you stop killing
  if (chainTimer > 0) {
    chainTimer -= dt;
    if (chainTimer <= 0) chain = 0;
  }
}

function updateEffects(dt) {
  const drag = Math.pow(0.02, dt);
  for (const p of particles) {
    p.x += p.vx * dt;
    p.y += p.vy * dt;
    p.vx *= drag;
    p.vy *= drag;
    p.life -= dt;
  }
  particles = particles.filter((p) => p.life > 0);
  shake = Math.max(0, shake - 40 * dt);
}

// ---------- Drawing ----------
function polygon(x, y, r, sides, rot) {
  ctx.beginPath();
  for (let i = 0; i < sides; i++) {
    const a = rot + (i / sides) * Math.PI * 2;
    const px = x + Math.cos(a) * r;
    const py = y + Math.sin(a) * r;
    if (i === 0) ctx.moveTo(px, py);
    else ctx.lineTo(px, py);
  }
  ctx.closePath();
}

function drawGrid() {
  ctx.strokeStyle = "rgba(77, 243, 255, 0.07)";
  ctx.lineWidth = 1;
  const size = 50;
  const off = (clock * 10) % size;
  ctx.beginPath();
  for (let x = -off; x < canvas.width; x += size) {
    ctx.moveTo(x, 0);
    ctx.lineTo(x, canvas.height);
  }
  for (let y = -off; y < canvas.height; y += size) {
    ctx.moveTo(0, y);
    ctx.lineTo(canvas.width, y);
  }
  ctx.stroke();
}

function drawPlayer() {
  // blink while invulnerable
  if (player.invuln > 0 && Math.floor(player.invuln * 12) % 2 === 0) return;
  ctx.save();
  ctx.translate(player.x, player.y);
  ctx.rotate(player.angle);
  ctx.shadowColor = "#4df3ff";
  ctx.shadowBlur = 18;
  ctx.strokeStyle = "#4df3ff";
  ctx.lineWidth = 2.5;
  ctx.beginPath();
  ctx.moveTo(player.r * 1.4, 0);
  ctx.lineTo(-player.r, -player.r * 0.9);
  ctx.lineTo(-player.r * 0.5, 0);
  ctx.lineTo(-player.r, player.r * 0.9);
  ctx.closePath();
  ctx.stroke();
  ctx.restore();
}

function drawEnemy(e) {
  ctx.shadowColor = e.color;
  ctx.shadowBlur = 14;
  ctx.strokeStyle = e.hit > 0 ? "#ffffff" : e.color;
  ctx.lineWidth = 2.5;
  polygon(e.x, e.y, e.r, e.sides, clock * 2 + e.phase);
  ctx.stroke();
  if (e.maxHp > 1) {
    ctx.globalAlpha = 0.15 + 0.35 * (e.hp / e.maxHp);
    ctx.fillStyle = e.color;
    ctx.fill();
    ctx.globalAlpha = 1;
  }
}

function drawHud() {
  ctx.shadowBlur = 0;
  ctx.textAlign = "left";
  ctx.fillStyle = "#e8faff";
  ctx.font = "bold 24px monospace";
  ctx.fillText("SCORE " + score, 20, 38);
  ctx.fillStyle = "#6f8396";
  ctx.font = "16px monospace";
  ctx.fillText("BEST " + best, 20, 62);

  // lives
  ctx.fillStyle = "#4df3ff";
  for (let i = 0; i < player.hp; i++) {
    ctx.beginPath();
    ctx.arc(canvas.width - 30 - i * 26, 30, 8, 0, Math.PI * 2);
    ctx.fill();
  }

  // score multiplier and the time left before the chain breaks
  const m = multiplier();
  if (m > 1) {
    ctx.fillStyle = "#ffe14d";
    ctx.font = "bold 28px monospace";
    ctx.fillText("x" + m, 20, 98);
    ctx.fillRect(20, 108, 90 * clamp(chainTimer / 2.5, 0, 1), 5);
  }
}

function centerText(lines) {
  ctx.textAlign = "center";
  for (const l of lines) {
    ctx.shadowBlur = l.glow ? 20 : 0;
    ctx.shadowColor = l.color;
    ctx.font = l.font;
    ctx.fillStyle = l.color;
    ctx.fillText(l.text, canvas.width / 2, canvas.height / 2 + l.dy);
  }
  ctx.shadowBlur = 0;
}

function draw() {
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.fillStyle = "#05060f";
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  ctx.save();
  if (shake > 0) ctx.translate((Math.random() - 0.5) * shake, (Math.random() - 0.5) * shake);
  drawGrid();

  for (const p of particles) {
    ctx.globalAlpha = clamp(p.life / p.max, 0, 1);
    ctx.fillStyle = p.color;
    ctx.fillRect(p.x - 1.5, p.y - 1.5, 3, 3);
  }
  ctx.globalAlpha = 1;

  for (const e of enemies) drawEnemy(e);

  ctx.shadowColor = "#4df3ff";
  ctx.shadowBlur = 10;
  ctx.fillStyle = "#ffffff";
  for (const b of bullets) {
    ctx.beginPath();
    ctx.arc(b.x, b.y, 3, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.shadowBlur = 0;

  if (state === "playing") drawPlayer();
  ctx.restore();

  if (state === "playing") {
    drawHud();
  } else if (state === "menu") {
    centerText([
      { text: "NEON SURVIVAL", font: "bold 56px monospace", color: "#4df3ff", dy: -40, glow: true },
      { text: "WASD / arrows to move  -  mouse to aim  -  hold click or Space to shoot", font: "18px monospace", color: "#8fa3b3", dy: 10 },
      { text: "Press Enter, Space or click to start", font: "bold 20px monospace", color: "#ffe14d", dy: 60 },
      { text: "BEST " + best, font: "16px monospace", color: "#6f8396", dy: 100 },
    ]);
  } else {
    centerText([
      { text: "GAME OVER", font: "bold 56px monospace", color: "#ff3d81", dy: -40, glow: true },
      { text: "SCORE " + score + (score >= best && score > 0 ? "  -  NEW BEST!" : ""), font: "bold 24px monospace", color: "#e8faff", dy: 10 },
      { text: "BEST " + best, font: "16px monospace", color: "#6f8396", dy: 40 },
      { text: "Press Enter or click to play again", font: "bold 20px monospace", color: "#ffe14d", dy: 90 },
    ]);
  }
}

// ---------- Main loop ----------
let last = performance.now();
function frame(now) {
  const dt = Math.min((now - last) / 1000, 0.05); // cap so a lag spike can't teleport things
  last = now;
  clock += dt;
  if (state === "playing") updatePlaying(dt);
  updateEffects(dt);
  draw();
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);
