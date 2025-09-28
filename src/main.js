import './style.css';

/* ===== DOM refs ===== */
const canvas = document.getElementById('game');
const ctx = canvas.getContext('2d');
const hud = document.getElementById('hud');
const pauseBtn = document.getElementById('pauseBtn');
const restartBtn = document.getElementById('restartBtn');
const mapSelect = document.getElementById('mapSelect');
const shootToggle = document.getElementById('shootToggle');

/* ===== Resize / DPR ===== */
function resize(){
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  canvas.width = Math.floor(innerWidth * dpr);
  canvas.height = Math.floor(innerHeight * dpr);
  canvas.style.width = innerWidth + 'px';
  canvas.style.height = innerHeight + 'px';
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
}
addEventListener('resize', resize);
resize();

/* ===== Maps (in-file to avoid import issues) ===== */
const MAPS = {
  default: {
    name: 'Default Field',
    bg: '#18311f',
    cloudTint: 'rgba(255,255,255,0.15)',
    runways: [
      { // left -> right, must approach from left
        start: () => ({ x: innerWidth * 0.35, y: innerHeight * 0.80 }),
        end:   () => ({ x: innerWidth * 0.65, y: innerHeight * 0.80 }),
        width: 22, approach: 'start'
      },
      { // left -> right, must approach from left
        start: () => ({ x: innerWidth * 0.20, y: innerHeight * 0.30 }),
        end:   () => ({ x: innerWidth * 0.40, y: innerHeight * 0.30 }),
        width: 18, approach: 'start'
      }
    ],
    decor: []
  },
  city: {
    name: 'City Dusk',
    bg: '#0f1a2a',
    cloudTint: 'rgba(255,255,255,0.12)',
    runways: [
      { // vertical, top -> bottom, must approach from top
        start: () => ({ x: innerWidth * 0.75, y: innerHeight * 0.25 }),
        end:   () => ({ x: innerWidth * 0.75, y: innerHeight * 0.65 }),
        width: 22, approach: 'start'
      }
    ],
    decor: []
  },
  islands: {
    name: 'Islands',
    bg: '#0c2a26',
    cloudTint: 'rgba(255,255,255,0.14)',
    runways: [
      { // right -> left, must approach from right
        start: () => ({ x: innerWidth * 0.55, y: innerHeight * 0.65 }),
        end:   () => ({ x: innerWidth * 0.25, y: innerHeight * 0.65 }),
        width: 20, approach: 'start'
      }
    ],
    decor: []
  }
};
let currentMap = MAPS.default;

/* ===== Game state ===== */
let planes = [];
let bullets = [];
let particles = [];
let clouds = [];
let running = true;
let score = 0;
let best = +localStorage.getItem('atc_best') || 0;
let spawnTimer = 0;
const SPAWN_MIN = 1.4, SPAWN_MAX = 3.4;
let nextSpawnIn = rand(SPAWN_MIN, SPAWN_MAX);
let shootMode = false;
let mode = 'classic'; // later: 'attack' with enemies

// global tuning
const WORLD = { sep: 26, boundaryMargin: 36 };
const BULLET = { speed: 360, radius: 7, cooldown: 0.8 };

// your PNGs point UP; physics heading 0 points RIGHT.
// rotate sprites by -90° so they fly nose-first.
const SPRITE_ANGLE_OFFSET = -Math.PI / 2;

/* ===== Utils ===== */
function rand(a,b){ return a + Math.random() * (b-a); }
function dist(a,b){ const dx=a.x-b.x, dy=a.y-b.y; return Math.hypot(dx,dy); }
function angleLerp(a,b,t){ let d = ((b - a + Math.PI*3) % (Math.PI*2)) - Math.PI; return a + d * t; }
function clamp(v, a, b){ return Math.max(a, Math.min(b, v)); }
function toCanvas(e){ const r = canvas.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; }
function len(ax,ay,bx,by){ return Math.hypot(bx-ax, by-ay); }

/* ===== Asset helpers (optional decor) ===== */
async function loadImages(map) {
  const out = {};
  await Promise.all(Object.entries(map).map(([k, url]) => new Promise((res) => {
    const img = new Image();
    img.onload = () => { out[k] = img; res(); };
    img.onerror = () => { out[k] = null; res(); };
    img.src = url;
  })));
  return out;
}
let IMAGES = {};
async function loadDecorClouds(){
  IMAGES = await loadImages({
    runway: '/assets/runways/runway.png',
    cloud1: '/assets/clouds/cloud1.png',
    cloud2: '/assets/clouds/cloud2.png',
    bullet: '/assets/bullets/bullet.png'
  });
}
function drawSprite(img, x, y, angle=0, scale=1){
  if (!img) return;
  const w = img.width * scale, h = img.height * scale;
  ctx.save(); ctx.translate(x,y); ctx.rotate(angle);
  ctx.drawImage(img, -w/2, -h/2, w, h);
  ctx.restore();
}

/* ===== Plane sprites via manifest (with fallback) ===== */
let PLANE_MANIFEST = null;
let PLANE_SPRITES = {};            // { setName: [Image, ...] }
let ACTIVE_PLANE_SET = 'grey';
let PLANE_SCALE = 0.9;

const DEFAULT_GREY_FILES = [
  "plane_jet_grey_s_01.png","plane_jet_grey_s_02.png","plane_jet_grey_s_03.png",
  "plane_jet_grey_s_04.png","plane_jet_grey_s_05.png","plane_jet_grey_s_06.png",
  "plane_jet_grey_s_07.png","plane_jet_grey_s_08.png","plane_jet_grey_s_09.png",
  "plane_jet_grey_s_10.png","plane_jet_grey_s_11.png","plane_jet_grey_s_12.png"
];

async function loadPlaneManifest(){
  try {
    const r = await fetch('/assets/planes/planes.manifest.json');
    if (!r.ok) throw new Error('no manifest');
    PLANE_MANIFEST = await r.json();
    ACTIVE_PLANE_SET = PLANE_MANIFEST.defaultSet || 'grey';
    PLANE_SCALE = (PLANE_MANIFEST.scale && PLANE_MANIFEST.scale.s) || 0.9;
  } catch {
    PLANE_MANIFEST = { defaultSet: 'grey', sets: { grey: DEFAULT_GREY_FILES } };
    ACTIVE_PLANE_SET = 'grey'; PLANE_SCALE = 0.9;
  }
}
async function preloadPlaneSet(name){
  const files = PLANE_MANIFEST?.sets?.[name] || [];
  if (!files.length) { PLANE_SPRITES[name] = []; return; }
  const keyed = Object.fromEntries(files.map((f,i)=>[`${name}_${i}`, `/assets/planes/${f}`]));
  const imgs = await loadImages(keyed);
  PLANE_SPRITES[name] = files.map((_,i)=> imgs[`${name}_${i}`]).filter(Boolean);
}
async function ensurePlaneSet(name){
  if (!PLANE_SPRITES[name]) await preloadPlaneSet(name);
}
function pickPlaneSprite(){
  const arr = PLANE_SPRITES[ACTIVE_PLANE_SET] || [];
  return arr.length ? arr[Math.floor(Math.random()*arr.length)] : null;
}

/* ===== Clouds ===== */
function spawnClouds(){
  clouds.length = 0;
  const count = 14;
  for(let i=0;i<count;i++){
    clouds.push({
      x: Math.random()*innerWidth,
      y: Math.random()*innerHeight*0.7,
      r: rand(30, 90),
      vx: rand(2, 7),
      img: Math.random()<0.5 ? IMAGES.cloud1 : IMAGES.cloud2
    });
  }
}

/* ===== Geometry helpers ===== */
function projectOnSegmentFree(A, B, P){
  const abx = B.x - A.x, aby = B.y - A.y;
  const apx = P.x - A.x, apy = P.y - A.y;
  const ab2 = abx*abx + aby*aby;
  if (ab2 === 0) return { x:A.x, y:A.y, t:0, length:0, u:{x:1,y:0}, cross:0 };
  const t = (apx*abx + apy*aby) / ab2;
  const x = A.x + abx*t, y = A.y + aby*t;
  const L = Math.sqrt(ab2);
  const u = { x: abx / L, y: aby / L };
  const cross = (apx*aby - apy*abx) / L; // signed lateral offset
  return { x, y, t, length:L, u, cross };
}
function rectContains(x,y,w,h){ return x>=0 && x<=w && y>=0 && y<=h; }

/* ===== Spawning planes (slower + safe spacing) ===== */
function spawnPlane(){
  const margin = 24;
  const inward = [
    { x: rand(margin, innerWidth-margin), y: -margin,                  heading: rand(Math.PI*0.25, Math.PI*0.75) },   // top
    { x: innerWidth+margin,               y: rand(margin, innerHeight-margin), heading: rand(Math.PI*1.2, Math.PI*1.9) }, // right
    { x: rand(margin, innerWidth-margin), y: innerHeight+margin,       heading: rand(-Math.PI*0.75, -Math.PI*0.25) }, // bottom
    { x: -margin,                         y: rand(margin, innerHeight-margin), heading: rand(-Math.PI*0.2, Math.PI*0.2) }  // left
  ];

  for (let attempt = 0; attempt < 8; attempt++) {
    const pick = inward[Math.floor(Math.random()*inward.length)];
    const temp = { x: pick.x, y: pick.y };
    let ok = true;
    for (const p of planes) if (dist(temp, p) < WORLD.sep*2.0) { ok = false; break; }
    if (!ok) continue;

    const baseSpeed = rand(48, 76);
    planes.push({
      id: Math.random().toString(36).slice(2),
      x: pick.x, y: pick.y,
      speed: baseSpeed,
      targetSpeed: baseSpeed,
      vx: Math.cos(pick.heading) * baseSpeed,
      vy: Math.sin(pick.heading) * baseSpeed,
      heading: pick.heading,
      maxTurn: rand(2.2, 2.8),
      path: [],
      segIdx: 0,
      img: pickPlaneSprite(),
      state: 'flying',
      fireCD: 0,
      approachArmed: false
    });
    return;
  }
}

/* ===== Drawing ===== */
function drawBackground(dt){
  ctx.fillStyle = currentMap.bg;
  ctx.fillRect(0,0,innerWidth,innerHeight);

  // clouds
  for(const c of clouds){
    c.x += c.vx * dt * 6;
    if(c.x > innerWidth + 60) { c.x = -60; c.y = Math.random()*innerHeight*0.7; }
    if (c.img) drawSprite(c.img, c.x, c.y, 0, 0.6);
    else { ctx.fillStyle = currentMap.cloudTint; ctx.beginPath(); ctx.arc(c.x, c.y, c.r, 0, Math.PI*2); ctx.fill(); }
  }

  // runways as rotated rects with an approach arrow
  for (const rw of currentMap.runways) {
    const A = rw.start(), B = rw.end();
    const L = len(A.x,A.y,B.x,B.y);
    const ang = Math.atan2(B.y - A.y, B.x - A.x);
    const cx = (A.x + B.x)/2, cy = (A.y + B.y)/2;

    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate(ang);

    ctx.fillStyle = '#808489';
    ctx.fillRect(-L/2, -rw.width/2, L, rw.width);

    ctx.strokeStyle = '#fff';
    ctx.setLineDash([8,8]); ctx.lineWidth = 2;
    ctx.beginPath(); ctx.moveTo(-L/2 + 8, 0); ctx.lineTo(L/2 - 8, 0); ctx.stroke();
    ctx.setLineDash([]);

    // approach arrow
    ctx.fillStyle = '#d8dee9';
    const arrowX = rw.approach === 'start' ? -L/2 + 10 : L/2 - 10;
    ctx.beginPath();
    ctx.moveTo(arrowX, 0);
    ctx.lineTo(arrowX + (rw.approach==='start'?8:-8), -6);
    ctx.lineTo(arrowX + (rw.approach==='start'?8:-8),  6);
    ctx.closePath(); ctx.fill();

    ctx.restore();
  }
}

function drawRemainingPath(p){
  if (p.path.length < 2) return;
  const A = p.path[p.segIdx], B = p.path[p.segIdx+1];
  const proj = projectOnSegmentFree(A, B, {x:p.x, y:p.y});
  const clampedT = clamp(proj.t, 0, 1);
  const start = clampedT === proj.t ? {x:proj.x,y:proj.y} : A;

  ctx.strokeStyle = '#9db2ff';
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.moveTo(start.x, start.y);
  ctx.lineTo(B.x, B.y);
  for (let i=p.segIdx+2;i<p.path.length;i++) ctx.lineTo(p.path[i].x, p.path[i].y);
  ctx.stroke();
}

function drawPlane(p){
  drawRemainingPath(p);

  ctx.globalAlpha = 0.12;
  ctx.fillStyle = '#ffffff';
  ctx.beginPath(); ctx.arc(p.x, p.y, WORLD.sep, 0, Math.PI*2); ctx.fill();
  ctx.globalAlpha = 1;

  if (p.img) drawSprite(p.img, p.x, p.y, p.heading + SPRITE_ANGLE_OFFSET, PLANE_SCALE);
  else {
    ctx.save(); ctx.translate(p.x, p.y); ctx.rotate(p.heading);
    ctx.fillStyle = '#ccc';
    ctx.beginPath();
    ctx.moveTo(14, 0);
    ctx.lineTo(-10, 6);
    ctx.lineTo(-6, 0);
    ctx.lineTo(-10, -6);
    ctx.closePath(); ctx.fill(); ctx.restore();
  }
}

function drawBullets(dt){
  for (let i = bullets.length-1; i>=0; i--) {
    const b = bullets[i];
    b.x += b.vx * dt; b.y += b.vy * dt; b.life -= dt;
    if (IMAGES.bullet) drawSprite(IMAGES.bullet, b.x, b.y, b.angle, 0.6);
    else { ctx.fillStyle = '#ffd166'; ctx.beginPath(); ctx.arc(b.x, b.y, BULLET.radius, 0, Math.PI*2); ctx.fill(); }
    for (const p of planes) { if (p===b.owner || p.state!=='flying') continue; if (dist(b,p) < WORLD.sep*0.55) running=false; }
    if (b.life<=0 || b.x<-50 || b.x>innerWidth+50 || b.y<-50 || b.y>innerHeight+50) bullets.splice(i,1);
  }
}

function puff(x,y,color='#fff'){ particles.push({x,y,r:2,a:1,color}); }
function drawParticles(dt){
  for(let i=particles.length-1;i>=0;i--){
    const pr = particles[i]; pr.r += 30*dt; pr.a -= 0.8*dt;
    if(pr.a<=0){ particles.splice(i,1); continue; }
    ctx.globalAlpha = pr.a; ctx.fillStyle = pr.color;
    ctx.beginPath(); ctx.arc(pr.x, pr.y, pr.r, 0, Math.PI*2); ctx.fill(); ctx.globalAlpha = 1;
  }
}

/* ===== Path following (segment, no circling; continue straight at end) ===== */
function pointOnSegment(A, B, t){ return { x: A.x + (B.x - A.x)*t, y: A.y + (B.y - A.y)*t }; }

function followPath(p, dt){
  if (p.path.length < 2) return false;

  p.segIdx = Math.max(0, Math.min(p.segIdx, p.path.length - 2));
  const A = p.path[p.segIdx], B = p.path[p.segIdx+1];
  const proj = projectOnSegmentFree(A, B, {x:p.x, y:p.y});

  const LA = clamp(p.speed * 0.18, 12, 54);
  let leftover = LA, segIdx = p.segIdx, curT = clamp(proj.t, 0, 1);
  let target = null;
  while (true) {
    const A2 = p.path[segIdx], B2 = p.path[segIdx+1];
    const L = len(A2.x,A2.y,B2.x,B2.y);
    const remain = (1 - curT) * L;
    if (leftover <= remain || segIdx >= p.path.length-2) {
      const t = curT + leftover / Math.max(1e-6, L);
      target = pointOnSegment(A2, B2, clamp(t, 0, 1));
      break;
    } else {
      leftover -= remain; segIdx++; curT = 0;
      if (segIdx >= p.path.length-1) { target = {x:B2.x,y:B2.y}; break; }
    }
  }

  const desired = Math.atan2(target.y - p.y, target.x - p.x);
  p.heading = angleLerp(p.heading, desired, clamp(p.maxTurn * dt, 0, 1));

  const clampedT = clamp(proj.t, 0, 1);
  const clampedProj = clampedT === proj.t ? {x:proj.x,y:proj.y} : A;
  p.path[p.segIdx] = clampedProj;

  if (proj.t > 0.985 || dist({x:proj.x,y:proj.y}, B) < 10) {
    p.segIdx++;
    if (p.segIdx > 0) { p.path.splice(0, p.segIdx); p.segIdx = 0; }
  }

  if (p.segIdx >= p.path.length - 1 && dist({x:proj.x,y:proj.y}, p.path[p.path.length-1]) < 14) {
    p.path = []; p.segIdx = 0; // clears and the plane continues straight
  }
  return true;
}

/* ===== Update ===== */
function updatePlane(p, dt){
  if(p.state !== 'flying') return;

  const hasPath = followPath(p, dt);

  // soft boundary nudge
  const m = WORLD.boundaryMargin;
  if (!hasPath) {
    let steer = 0;
    if (p.x < m) steer += (Math.PI*0.5 - p.heading);
    if (p.x > innerWidth - m) steer += (-Math.PI*0.5 - p.heading);
    if (p.y < m) steer += (Math.PI - p.heading);
    if (p.y > innerHeight - m) steer += (0 - p.heading);
    if (steer !== 0) p.heading = angleLerp(p.heading, p.heading + steer, clamp(1.5*dt, 0, 0.3));
  }

  // move
  p.speed = p.speed + (p.targetSpeed - p.speed) * Math.min(1, dt * 0.8);
  p.vx = Math.cos(p.heading) * p.speed;
  p.vy = Math.sin(p.heading) * p.speed;
  p.x += p.vx * dt; p.y += p.vy * dt;

  // shooting (kept for classic mode; enemies later)
  if (shootMode && mode === 'classic') {
    p.fireCD -= dt;
    if (p.fireCD <= 0) {
      const noseX = p.x + Math.cos(p.heading) * 16;
      const noseY = p.y + Math.sin(p.heading) * 16;
      bullets.push({ x:noseX, y:noseY, vx:Math.cos(p.heading)*BULLET.speed, vy:Math.sin(p.heading)*BULLET.speed, angle:p.heading, life:2.5, owner:p });
      p.fireCD = BULLET.cooldown;
    }
  }

  // runway landing (must approach from configured side)
  for (const rw of currentMap.runways) {
    const A = rw.start(), B = rw.end();
    const proj = projectOnSegmentFree(A, B, p);
    const angRunway = Math.atan2(B.y - A.y, B.x - A.x);

    const lateralOK = Math.abs(proj.cross) <= rw.width * 0.45;
    const align = Math.abs(((p.heading - angRunway + Math.PI*3) % (Math.PI*2)) - Math.PI);

    const fromStart = proj.t < 0;
    const fromEnd   = proj.t > 1;
    const legalSide = rw.approach === 'start' ? fromStart : fromEnd;
    if (legalSide && lateralOK && align < 0.9) p.approachArmed = true;

    if (p.approachArmed && lateralOK && ((rw.approach==='start' && proj.t <= 0.15) || (rw.approach==='end' && proj.t >= 0.85))) {
      p.targetSpeed = Math.max(42, p.targetSpeed * 0.98);
    }

    const insideRunway = proj.t >= 0 && proj.t <= 1;
    if (p.approachArmed && insideRunway && lateralOK && align < 0.55 && p.speed < 58) {
      p.state = 'landing';
      score++; best = Math.max(best, score); localStorage.setItem('atc_best', best);
      puff(p.x, p.y, '#fff');
      const idx = planes.indexOf(p); if (idx>=0) planes.splice(idx,1);
      break;
    }
  }

  if(p.x < -80 || p.x > innerWidth+80 || p.y < -80 || p.y > innerHeight+80){
    const idx = planes.indexOf(p); if(idx>=0) planes.splice(idx,1);
  }
}

function checkCollisions(){
  for(let i=0;i<planes.length;i++){
    const a = planes[i]; if(a.state!=='flying') continue;
    for(let j=i+1;j<planes.length;j++){
      const b = planes[j]; if(b.state!=='flying') continue;
      if(dist(a,b) < WORLD.sep){ a.state=b.state='crashed'; puff(a.x,a.y,'#fff'); puff(b.x,b.y,'#fff'); running=false; return; }
    }
  }
}

/* ===== Input: draw a polyline path ===== */
let activePlane = null;
let drawing = false;
const MIN_POINT_DIST = 10;

function planeAt(x,y){
  for(let i=planes.length-1;i>=0;i--){ if(dist({x,y}, planes[i]) < 16) return planes[i]; }
  return null;
}

canvas.addEventListener('pointerdown', (e)=>{
  if(!running) return;
  const {x,y} = toCanvas(e);
  const p = planeAt(x,y);
  if(p){
    activePlane = p; drawing = true;
    p.path = [{x,y}];
    p.segIdx = 0;
    p.approachArmed = false; // must re-arm each new line
  }
});
canvas.addEventListener('pointermove', (e)=>{
  if(!running || !drawing || !activePlane) return;
  const {x,y} = toCanvas(e);
  const path = activePlane.path;
  const last = path[path.length-1];
  if (!last || Math.hypot(x-last.x, y-last.y) > MIN_POINT_DIST) path.push({x,y});
});
addEventListener('pointerup', ()=>{ drawing = false; activePlane = null; });
addEventListener('pointercancel', ()=>{ drawing = false; activePlane = null; });

/* ===== Loop & HUD ===== */
let last = performance.now();
function loop(now){
  const dt = Math.min(0.033, (now - last) / 1000);
  last = now;

  if(running){
    spawnTimer += dt;
    if(spawnTimer > nextSpawnIn){ spawnTimer = 0; nextSpawnIn = rand(SPAWN_MIN, SPAWN_MAX); spawnPlane(); }
    for(const p of planes) updatePlane(p, dt);
    checkCollisions();
  }

  drawBackground(dt);
  for(const p of planes) drawPlane(p);
  drawBullets(dt);
  drawParticles(dt);

  hud.innerHTML = `
    <div class="row"><b>Landed:</b> ${score}</div>
    <div class="row"><b>In air:</b> ${planes.length}</div>
    <div class="row"><b>Best:</b> ${best}</div>
    ${running ? '' : '<div class="row"><b>Game Over</b> – press Restart</div>'}
  `;
  requestAnimationFrame(loop);
}

/* ===== Controls ===== */
if (pauseBtn) pauseBtn.onclick = () => { running = !running; pauseBtn.textContent = running ? 'Pause' : 'Resume'; };
if (restartBtn) restartBtn.onclick = () => hardReset();
if (shootToggle) shootToggle.addEventListener('change', () => { shootMode = shootToggle.checked; });
if (mapSelect) mapSelect.addEventListener('change', ()=>{
  const key = mapSelect.value;
  if(MAPS[key]){ currentMap = MAPS[key]; hardReset(false); }
});

/* ===== Reset & bootstrap ===== */
function hardReset(resetBest = false){
  planes = []; bullets = []; particles = []; running = true;
  if(resetBest) best = 0;
  score = 0; spawnTimer = 0; nextSpawnIn = rand(SPAWN_MIN, SPAWN_MAX);
  spawnClouds(); if (pauseBtn) pauseBtn.textContent = 'Pause';
}

async function init(){
  try {
    await loadDecorClouds();
    await loadPlaneManifest();
    await ensurePlaneSet(ACTIVE_PLANE_SET);
  } catch (e) { console.warn('Init warn:', e); }
  spawnClouds();
  for(let i=0;i<2;i++) spawnPlane();
  requestAnimationFrame(loop);
}
init();
