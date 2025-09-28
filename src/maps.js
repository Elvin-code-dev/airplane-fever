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

/* ===== Game state ===== */
let planes = [];
let bullets = [];
let particles = [];
let clouds = [];
let running = true;
let score = 0;
let best = +localStorage.getItem('atc_best') || 0;
let spawnTimer = 0;
const SPAWN_MIN = 1.2, SPAWN_MAX = 3.2;
let nextSpawnIn = rand(SPAWN_MIN, SPAWN_MAX);
let shootMode = false;                 // your current shoot toggle
let mode = 'classic';                  // 'classic' | 'attack' (enemy planes later)

const WORLD = { sep: 26 };
const BULLET = { speed: 420, radius: 7, cooldown: 0.6 };

/* === IMPORTANT: your plane art faces UP, while heading=0 points RIGHT.
      Rotate sprites by -90° so bullets/paths match the nose. === */
const SPRITE_ANGLE_OFFSET = -Math.PI / 2;

/* ===== Utils ===== */
function rand(a,b){ return a + Math.random() * (b-a); }
function dist(a,b){ const dx=a.x-b.x, dy=a.y-b.y; return Math.hypot(dx,dy); }
function angleLerp(a,b,t){ let d = ((b - a + Math.PI*3) % (Math.PI*2)) - Math.PI; return a + d * t; }
function clamp(v, a, b){ return Math.max(a, Math.min(b, v)); }
function pointInRect(px, py, rx, ry, rw, rh){ return px>=rx && px<=rx+rw && py>=ry && py<=ry+rh; }
function toCanvas(e){ const r = canvas.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; }

/* ===== Non-plane assets (optional) ===== */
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
    house1: '/assets/decor/house1.png',
    tree1:  '/assets/decor/tree1.png',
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

/* ===== Maps ===== */
const MAPS = {
  default: {
    name: 'Default Field',
    bg: '#18311f',
    runways: [
      { x: () => innerWidth*0.50 - 160, y: () => innerHeight*0.80, w: 320, h: 16, heading: -Math.PI/2 },
      { x: () => innerWidth*0.20 - 120, y: () => innerHeight*0.30, w: 240, h: 14, heading: 0 }
    ],
    decor: [
      { key: 'house1', x: () => innerWidth*0.75, y: () => innerHeight*0.65, scale: 0.9, rot: 0 },
      { key: 'tree1',  x: () => innerWidth*0.10, y: () => innerHeight*0.55, scale: 1.1, rot: 0 }
    ],
    cloudTint: 'rgba(255,255,255,0.15)'
  },
  city: {
    name: 'City Dusk',
    bg: '#0f1a2a',
    runways: [
      { x: () => innerWidth*0.70 - 180, y: () => innerHeight*0.75, w: 360, h: 16, heading: -Math.PI/2 },
      { x: () => innerWidth*0.25 - 140, y: () => innerHeight*0.20, w: 280, h: 14, heading: Math.PI/2 }
    ],
    decor: [
      { key: 'house1', x: () => innerWidth*0.20, y: () => innerHeight*0.70, scale: 1.0, rot: 0 },
      { key: 'tree1',  x: () => innerWidth*0.85, y: () => innerHeight*0.25, scale: 1.2, rot: 0 }
    ],
    cloudTint: 'rgba(255,255,255,0.12)'
  },
  islands: {
    name: 'Islands',
    bg: '#0c2a26',
    runways: [
      { x: () => innerWidth*0.30 - 140, y: () => innerHeight*0.65, w: 280, h: 14, heading: 0 },
      { x: () => innerWidth*0.75 - 160, y: () => innerHeight*0.35, w: 320, h: 16, heading: -Math.PI/2 }
    ],
    decor: [
      { key: 'tree1', x: () => innerWidth*0.40, y: () => innerHeight*0.40, scale: 1.4, rot: 0 },
      { key: 'house1',x: () => innerWidth*0.60, y: () => innerHeight*0.20, scale: 0.8, rot: 0 }
    ],
    cloudTint: 'rgba(255,255,255,0.14)'
  }
};
let currentMap = MAPS.default;

/* ===== Clouds ===== */
function spawnClouds(){
  clouds.length = 0;
  const count = 16;
  for(let i=0;i<count;i++){
    clouds.push({
      x: Math.random()*innerWidth,
      y: Math.random()*innerHeight*0.7,
      r: rand(30, 90),
      vx: rand(3, 10),
      img: Math.random()<0.5 ? IMAGES.cloud1 : IMAGES.cloud2
    });
  }
}

/* ===== Segment helpers (follow the drawn line exactly) ===== */
function len(ax,ay,bx,by){ return Math.hypot(bx-ax, by-ay); }
function projectOnSegment(A, B, P){
  const abx = B.x - A.x, aby = B.y - A.y;
  const apx = P.x - A.x, apy = P.y - A.y;
  const ab2 = abx*abx + aby*aby;
  if (ab2 === 0) return { x:A.x, y:A.y, t:0, length:0 };
  let t = (apx*abx + apy*aby) / ab2;
  t = clamp(t, 0, 1);
  return { x:A.x + abx*t, y:A.y + aby*t, t, length: Math.sqrt(ab2) };
}
function pointOnSegment(A, B, t){
  return { x: A.x + (B.x - A.x)*t, y: A.y + (B.y - A.y)*t };
}

/* ===== Spawning planes ===== */
function spawnPlane(){
  const edge = Math.floor(Math.random()*4);
  let x,y, heading;
  const margin = 20;
  if(edge===0){ x = rand(margin, innerWidth-margin); y = -margin; heading = rand(Math.PI*0.2, Math.PI*0.8); }
  else if(edge===1){ x = innerWidth+margin; y = rand(margin, innerHeight-margin); heading = rand(Math.PI*1.1, Math.PI*1.9); }
  else if(edge===2){ x = rand(margin, innerWidth-margin); y = innerHeight+margin; heading = rand(-Math.PI*0.8, -Math.PI*0.2); }
  else { x = -margin; y = rand(margin, innerHeight-margin); heading = rand(-Math.PI*0.1, Math.PI*0.1); }

  planes.push({
    id: Math.random().toString(36).slice(2),
    x, y,
    vx: Math.cos(heading)*90,
    vy: Math.sin(heading)*90,
    speed: rand(70, 110),
    heading,
    maxTurn: rand(2.2, 2.8),   // per-plane variety
    // path data
    path: [],
    segIdx: 0,                 // current segment index (A=path[segIdx], B=path[segIdx+1])
    targetT: 0,                // progress along current segment [0..1]
    img: pickPlaneSprite(),
    state: 'flying',
    fireCD: 0
  });
}

/* ===== Drawing ===== */
function drawBackground(dt){
  ctx.fillStyle = currentMap.bg;
  ctx.fillRect(0,0,innerWidth,innerHeight);

  // clouds
  if (IMAGES.cloud1 || IMAGES.cloud2) {
    for(const c of clouds){
      c.x += c.vx * dt * 6;
      if(c.x > innerWidth + 60) { c.x = -60; c.y = Math.random()*innerHeight*0.7; }
      if (c.img) drawSprite(c.img, c.x, c.y, 0, 0.6);
    }
  } else {
    ctx.fillStyle = currentMap.cloudTint;
    for(const c of clouds){
      c.x += c.vx * dt * 6;
      if(c.x - c.r > innerWidth) { c.x = -c.r; c.y = Math.random()*innerHeight*0.7; c.r = rand(30, 90); }
      ctx.beginPath(); ctx.arc(c.x, c.y, c.r, 0, Math.PI*2); ctx.fill();
    }
  }

  // decor
  for (const d of (currentMap.decor || [])) {
    const img = IMAGES[d.key];
    if (img) drawSprite(img, d.x(), d.y(), d.rot||0, d.scale||1);
  }

  // runways
  for (const r of currentMap.runways) {
    if (IMAGES.runway) ctx.drawImage(IMAGES.runway, r.x(), r.y(), r.w, r.h);
    else {
      ctx.fillStyle = '#808489';
      ctx.fillRect(r.x(), r.y(), r.w, r.h);
      ctx.strokeStyle = '#fff';
      ctx.setLineDash([8,8]); ctx.lineWidth = 2;
      ctx.beginPath(); ctx.moveTo(r.x()+8, r.y()+r.h/2); ctx.lineTo(r.x()+r.w-8, r.y()+r.h/2); ctx.stroke();
      ctx.setLineDash([]);
    }
  }
}

function drawRemainingPath(p){
  if (p.path.length < 2) return;
  const A = p.path[p.segIdx];
  const B = p.path[p.segIdx+1];
  // start at current projected point on segment
  const proj = projectOnSegment(A, B, {x:p.x, y:p.y});
  ctx.strokeStyle = '#9db2ff';
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.moveTo(proj.x, proj.y);
  // draw from current segment end to the rest
  ctx.lineTo(B.x, B.y);
  for (let i=p.segIdx+2;i<p.path.length;i++) ctx.lineTo(p.path[i].x, p.path[i].y);
  ctx.stroke();
}

function drawPlane(p){
  // remaining path only (behind parts auto-trimmed)
  if (p.path.length >= 2) drawRemainingPath(p);

  // safety radius
  ctx.globalAlpha = 0.12;
  ctx.fillStyle = '#ffffff';
  ctx.beginPath(); ctx.arc(p.x, p.y, WORLD.sep, 0, Math.PI*2); ctx.fill();
  ctx.globalAlpha = 1;

  // sprite / fallback
  if (p.img) drawSprite(p.img, p.x, p.y, p.heading + SPRITE_ANGLE_OFFSET, PLANE_SCALE);
  else {
    ctx.save(); ctx.translate(p.x, p.y); ctx.rotate(p.heading);
    ctx.fillStyle = '#ccc';
    ctx.beginPath();
    ctx.moveTo(14, 0);
    ctx.lineTo(-10, 6);
    ctx.lineTo(-6, 0);
    ctx.lineTo(-10, -6);
    ctx.closePath();
    ctx.fill(); ctx.restore();
  }
}

function drawBullets(dt){
  for (let i = bullets.length-1; i>=0; i--) {
    const b = bullets[i];
    b.x += b.vx * dt; b.y += b.vy * dt; b.life -= dt;
    if (IMAGES.bullet) { const s=0.6; drawSprite(IMAGES.bullet, b.x, b.y, b.angle, s); }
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

/* ===== Update ===== */
function updatePlane(p, dt){
  if(p.state !== 'flying') return;

  // === Segment-following path ===
  if (p.path.length >= 2) {
    // ensure segIdx is valid
    p.segIdx = Math.min(p.segIdx, p.path.length - 2);
    const A = p.path[p.segIdx], B = p.path[p.segIdx+1];

    // closest point on current segment
    const proj = projectOnSegment(A, B, {x:p.x, y:p.y});

    // look-ahead distance based on speed (prevents circling on sharp turns)
    const LA = clamp(p.speed * 0.20, 14, 60); // pixels ahead
    let tAhead = proj.t + LA / Math.max(1e-6, proj.length);

    // if look-ahead runs past this segment, roll into next segment(s)
    let segIdx = p.segIdx;
    let target = null;
    let leftover = LA;
    let curT = proj.t;

    while (true) {
      const A2 = p.path[segIdx], B2 = p.path[segIdx+1];
      const L = len(A2.x,A2.y,B2.x,B2.y);
      const remain = (1 - curT) * L;

      if (leftover <= remain || segIdx >= p.path.length-2) {
        const t = curT + leftover / Math.max(1e-6, L);
        target = pointOnSegment(A2, B2, clamp(t, 0, 1));
        break;
      } else {
        leftover -= remain;
        segIdx++;
        curT = 0;
        if (segIdx >= p.path.length-1) { target = {x:B2.x,y:B2.y}; break; }
      }
    }

    // steer toward target
    const desired = Math.atan2(target.y - p.y, target.x - p.x);
    p.heading = angleLerp(p.heading, desired, clamp(p.maxTurn * dt, 0, 1));

    // trim behind: if we progressed enough, replace A with proj and drop finished segments
    // move start point to the current projection to visually erase behind
    p.path[p.segIdx] = { x: proj.x, y: proj.y };

    // if we're effectively at the end of this segment, advance to next
    if (proj.t > 0.98 && p.segIdx < p.path.length - 2) {
      p.segIdx++;
      // drop fully completed points to keep array small
      if (p.segIdx > 0) {
        p.path.splice(0, p.segIdx);
        p.segIdx = 0;
      }
    }

    // if final point reached, clear path
    if (p.segIdx >= p.path.length - 1) {
      if (dist({x:proj.x,y:proj.y}, p.path[p.path.length-1]) < 16) {
        p.path = []; p.segIdx = 0;
      }
    }
  }

  // move forward
  p.vx = Math.cos(p.heading) * p.speed;
  p.vy = Math.sin(p.heading) * p.speed;
  p.x += p.vx * dt; p.y += p.vy * dt;

  // shooting (current player planes only; enemy mode later)
  if (shootMode && mode === 'classic') {
    p.fireCD -= dt;
    if (p.fireCD <= 0) {
      const noseX = p.x + Math.cos(p.heading) * 16;
      const noseY = p.y + Math.sin(p.heading) * 16;
      bullets.push({ x:noseX, y:noseY, vx:Math.cos(p.heading)*BULLET.speed, vy:Math.sin(p.heading)*BULLET.speed, angle:p.heading, life:2.5, owner:p });
      p.fireCD = BULLET.cooldown;
    }
  }

  // landing
  for (const r of currentMap.runways) {
    if (pointInRect(p.x, p.y, r.x(), r.y(), r.w, r.h)) {
      const diff = Math.abs(((p.heading - r.heading + Math.PI*3) % (Math.PI*2)) - Math.PI);
      if (diff < 0.6) {
        p.state = 'landing'; score++; best = Math.max(best, score); localStorage.setItem('atc_best', best);
        puff(p.x, p.y, '#fff'); const idx = planes.indexOf(p); if (idx>=0) planes.splice(idx,1); break;
      }
    }
  }

  // cull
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

function planeAt(x,y){
  for(let i=planes.length-1;i>=0;i--){ if(dist({x,y}, planes[i]) < 16) return planes[i]; }
  return null;
}

const MIN_POINT_DIST = 10; // decimate drawn points so the path is clean

canvas.addEventListener('pointerdown', (e)=>{
  if(!running) return;
  const {x,y} = toCanvas(e);
  const p = planeAt(x,y);
  if(p){
    activePlane = p; drawing = true;
    p.path = [{x,y}];       // start at pointer
    p.segIdx = 0;
  }
});
canvas.addEventListener('pointermove', (e)=>{
  if(!running || !drawing || !activePlane) return;
  const {x,y} = toCanvas(e);
  const path = activePlane.path;
  const last = path[path.length-1];
  if (!last || Math.hypot(x-last.x, y-last.y) > MIN_POINT_DIST) {
    path.push({x,y});
  }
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
if (mapSelect) mapSelect.addEventListener('change', ()=>{ const key = mapSelect.value; if(MAPS[key]){ currentMap = MAPS[key]; hardReset(false); } });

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
    await loadPlaneManifest();           // falls back if missing
    await ensurePlaneSet(ACTIVE_PLANE_SET);
  } catch (e) {
    console.warn('Init warning:', e);
  }
  spawnClouds();
  for(let i=0;i<2;i++) spawnPlane();
  requestAnimationFrame(loop);
}
init();
