import { FilesetResolver, PoseLandmarker } from './lib/vision_bundle.mjs';
import { RepCounter, EXERCISES, LEVEL_NAMES, jointAngle, heightRatio, combineSides, VIS_GATE, HipScale } from './counter.js';
import { LandmarkFilter } from './filters.js';

const $ = (id) => document.getElementById(id);
const video = $('video');
const canvas = $('view');
const ctx = canvas.getContext('2d');

// ---------- 상태 ----------
const saved = JSON.parse(localStorage.getItem('motion-coach') || '{}');
const S = {
  ex: saved.ex || 'squat',
  lv: saved.lv || 'normal',
  custom: saved.custom || {},     // 선생님이 슬라이더로 직접 조절한 값 { squat: {depth, tol}, ... }
  goal: 0,
  sound: saved.sound ?? true,
  voice: saved.voice ?? false,
  facing: saved.facing || 'user',
  model: saved.model || 'full',
  graph: saved.graph ?? true,
};
const persist = () => localStorage.setItem('motion-coach', JSON.stringify({
  ex: S.ex, lv: S.lv, custom: S.custom, sound: S.sound, voice: S.voice, facing: S.facing, model: S.model, graph: S.graph,
}));

let fileset = null;
let landmarker = null;
let stream = null;
let counter = null;
let lastVideoTime = -1;
let lastSeen = 0;
let lastPose = 0;
let running = false;

// 떨림 제거 필터: 화면 좌표(그리기용)와 3D 좌표(판정용)
const imgFilter = new LandmarkFilter(['x', 'y'], { minCutoff: 1.0, beta: 0.01 });     // 픽셀 단위로 환산해서 거름
const worldFilter = new LandmarkFilter(['x', 'y', 'z'], { minCutoff: 1.0, beta: 0.1 }); // cm 단위로 환산해서 거름
const sideW = { L: 0, R: 0 };   // 왼쪽/오른쪽 반영 비율 (천천히 변해서 갑자기 튀지 않음)

// 그래프·기록
const history = [];
let rec = null;   // { start, frames: [] }

// ---------- 횟수 세기 설정 ----------
function thresholds() {
  const base = EXERCISES[S.ex].levels[S.lv];
  const c = S.custom[S.ex];
  return c ? { ...base, depth: c.depth, tol: c.tol } : base;
}
function buildCounter() {
  const th = thresholds();
  counter = new RepCounter({ initialTop: EXERCISES[S.ex].initialTop, ...th });
  history.length = 0;
  renderControls();
}
function applyThresholds() {
  const th = thresholds();
  counter.setThresholds(th.depth, th.tol, th.auxDepth);
  renderControls();
}

// ---------- 화면 갱신 ----------
function renderControls() {
  const ex = EXERCISES[S.ex];
  const on = (sel, fn) => document.querySelectorAll(sel).forEach((b) => b.classList.toggle('on', fn(b)));
  const isCustom = !!S.custom[S.ex];
  on('#exSeg button', (b) => b.dataset.ex === S.ex);
  on('#lvSeg button', (b) => !isCustom && b.dataset.lv === S.lv);
  on('#goalSeg button', (b) => +b.dataset.goal === S.goal);
  on('#voiceSeg button', (b) => +b.dataset.voice === +S.voice);
  on('#modelSeg button', (b) => b.dataset.model === S.model);
  on('#graphSeg button', (b) => +b.dataset.graph === +S.graph);
  $('soundBtn').textContent = S.sound ? '🔊 소리' : '🔇 소리';
  $('soundBtn').classList.toggle('on', S.sound);
  $('exName').textContent = ex.name + (isCustom ? ' · 직접설정' : ` · ${LEVEL_NAMES[S.lv]}`);
  $('gaugeLabel').textContent = `${ex.jointName}·${ex.auxName}`;
  const th = thresholds();
  $('depth').value = th.depth; $('depthVal').textContent = `${th.depth}°`;
  $('tol').value = counter ? counter.tol : th.tol; $('tolVal').textContent = `${counter ? counter.tol : th.tol}°`;
  renderCount(false);
}
function renderCount(pop) {
  const el = $('count');
  el.textContent = counter ? counter.count : 0;
  if (pop) { el.classList.remove('pop'); void el.offsetWidth; el.classList.add('pop'); }
  $('goalText').textContent = S.goal ? `목표 ${S.goal}회` : '목표 없음';
}

let toastTimer = 0;
function toast(msg, good = false, ms = 1300) {
  const t = $('toast');
  t.textContent = msg; t.classList.toggle('good', good); t.classList.add('show');
  clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.remove('show'), ms);
}

// ---------- 소리 ----------
let audioCtx = null;
function beep(freq = 880, dur = 0.12, when = 0) {
  if (!S.sound || !audioCtx) return;
  const o = audioCtx.createOscillator(); const g = audioCtx.createGain();
  o.type = 'sine'; o.frequency.value = freq;
  const t0 = audioCtx.currentTime + when;
  g.gain.setValueAtTime(0.0001, t0);
  g.gain.exponentialRampToValueAtTime(0.35, t0 + 0.01);
  g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
  o.connect(g).connect(audioCtx.destination); o.start(t0); o.stop(t0 + dur + 0.02);
}
function sayCount(n) {
  if (!S.sound || !S.voice || !('speechSynthesis' in window)) return false;
  speechSynthesis.cancel();
  const u = new SpeechSynthesisUtterance(String(n));
  u.lang = 'ko-KR'; u.rate = 1.3;
  speechSynthesis.speak(u);
  return true;
}
function fanfare() { [523, 659, 784, 1047].forEach((f, i) => beep(f, 0.18, i * 0.13)); }
function celebrate() {
  $('celebrateSub').textContent = `${EXERCISES[S.ex].name} ${counter.count}회 완료`;
  $('celebrate').classList.add('show');
  fanfare();
  setTimeout(() => $('celebrate').classList.remove('show'), 2800);
}

// ---------- 카메라·모델 ----------
async function startCamera() {
  if (stream) stream.getTracks().forEach((t) => t.stop());
  stream = await navigator.mediaDevices.getUserMedia({
    audio: false,
    video: { facingMode: S.facing, width: { ideal: 1280 }, height: { ideal: 720 } },
  });
  video.srcObject = stream;
  await video.play();
  lastVideoTime = -1;
}

async function loadModel() {
  fileset = fileset || await FilesetResolver.forVisionTasks(new URL('./lib/wasm', location.href).href);
  const path = new URL(`./models/pose_landmarker_${S.model}.task`, location.href).href;
  const opts = (delegate) => ({
    baseOptions: { modelAssetPath: path, delegate },
    runningMode: 'VIDEO', numPoses: 1,
    minPoseDetectionConfidence: 0.5, minPosePresenceConfidence: 0.5, minTrackingConfidence: 0.6,
  });
  const old = landmarker; landmarker = null;
  old?.close();
  try { landmarker = await PoseLandmarker.createFromOptions(fileset, opts('GPU')); }
  catch (e) { console.warn('GPU 실패, CPU로 전환', e); landmarker = await PoseLandmarker.createFromOptions(fileset, opts('CPU')); }
  imgFilter.reset(); worldFilter.reset();
}

// ---------- 좌표 변환 ----------
const BONES = [[11, 12], [11, 13], [13, 15], [12, 14], [14, 16], [11, 23], [12, 24], [23, 24],
  [23, 25], [25, 27], [24, 26], [26, 28], [27, 31], [28, 32], [27, 29], [28, 30]];

function fitCanvas() {
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const w = Math.round(innerWidth * dpr), h = Math.round(innerHeight * dpr);
  if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
  return dpr;
}
// 영상을 화면에 꽉 차게(cover) 그릴 때의 배치
function layout() {
  const vw = video.videoWidth, vh = video.videoHeight;
  const cw = canvas.width, ch = canvas.height;
  const s = Math.max(cw / vw, ch / vh);
  const dw = vw * s, dh = vh * s;
  return { vw, vh, ox: (cw - dw) / 2, oy: (ch - dh) / 2, dw, dh, mirror: S.facing === 'user' };
}
const toScreen = (p, L) => ({ x: L.ox + (L.mirror ? 1 - p.x : p.x) * L.dw, y: L.oy + p.y * L.dh });

// ---------- 화면 속 엉덩이 높이 ----------
// 엉덩이 중심의 화면 높이를 '몸통 길이(어깨~엉덩이)' 단위로. 클수록 높이 서 있음.
// 몸통 길이는 천천히만 갱신 → 앉을 때 잠깐 짧아 보여도 기준이 흔들리지 않음
const hipScale = new HipScale();
const CONFIDENT_VIS = 0.6;   // 이보다 선명할 때만 '서 있는 기준'을 학습
function hipImage(img, confident) {
  const L = layout();
  const mid = (a, b) => ({ x: ((img[a].x + img[b].x) / 2) * L.vw, y: ((img[a].y + img[b].y) / 2) * L.vh });
  const hipP = mid(23, 24), sh = mid(11, 12);
  const torso = Math.hypot(sh.x - hipP.x, sh.y - hipP.y);
  const standing = confident && counter.state === 'up' && counter.angle != null && counter.angle > counter.upAt;
  hipScale.update(torso, hipP.y, standing);
  return { aux: hipScale.aux(hipP.y), y: hipP.y, torso };
}

// ---------- 판정값 계산 ----------
// 양쪽 관절을 '잘 보이는 정도'로 가중 평균. 가중치는 천천히 바뀌어 각도가 튀지 않음.
function measure(img, world) {
  const ex = EXERCISES[S.ex];
  const per = {};
  for (const side of ['L', 'R']) {
    const idx = ex.sides[side];
    const vis = Math.min(...idx.map((i) => img[i].visibility ?? 1));
    const target = Math.max(0, Math.min(1, (vis - VIS_GATE + 0.1) / 0.4));
    sideW[side] += 0.12 * (target - sideW[side]);
    const angle = jointAngle(...idx.map((i) => world[i]));
    const aux = heightRatio(...ex.aux[side].map((i) => world[i]));
    per[side] = { idx, vis, angle, aux, w: sideW[side] };
  }
  const W = per.L.w + per.R.w;
  const bestVis = Math.max(per.L.vis, per.R.vis);
  const confident = bestVis >= CONFIDENT_VIS;
  const hip = hipImage(img, confident);
  if (W < 0.15 || bestVis < VIS_GATE) return { angle: null, aux: null, asym: 0, used: [], per, hip, confident };
  let { angle, aux, asym } = combineSides(per, ex.combine);
  if (ex.auxMode === 'hipImage') aux = hip.aux;
  return {
    angle, aux, asym, hip, confident,
    used: ex.combine === 'straighter'
      ? ['L', 'R'].map((s) => per[s])
      : ['L', 'R'].filter((s) => per[s].w > 0.3).map((s) => per[s]),
    per,
  };
}

// ---------- 그리기 ----------
function draw(img, m, dpr) {
  const L = layout();
  ctx.save();
  if (L.mirror) { ctx.translate(canvas.width, 0); ctx.scale(-1, 1); }
  ctx.drawImage(video, L.ox, L.oy, L.dw, L.dh);
  ctx.restore();

  if (img) {
    const P = img.map((p) => ({ ...toScreen(p, L), v: p.visibility ?? 1 }));
    ctx.lineCap = 'round'; ctx.lineJoin = 'round';
    ctx.lineWidth = 6 * dpr; ctx.strokeStyle = 'rgba(255,255,255,.7)';
    for (const [a, b] of BONES) {
      if (P[a].v < 0.4 || P[b].v < 0.4) continue;
      ctx.beginPath(); ctx.moveTo(P[a].x, P[a].y); ctx.lineTo(P[b].x, P[b].y); ctx.stroke();
    }
    for (const i of [11, 12, 13, 14, 15, 16, 23, 24, 25, 26, 27, 28]) {
      if (P[i].v < 0.4) continue;
      ctx.beginPath(); ctx.arc(P[i].x, P[i].y, 7 * dpr, 0, Math.PI * 2); ctx.fillStyle = '#fff'; ctx.fill();
    }
    const ok = counter.progress >= 1;
    const col = ok ? '#38e08c' : '#ffb547';
    for (const side of m.used) {
      const [a, b, c] = side.idx.map((i) => P[i]);
      ctx.lineWidth = 10 * dpr; ctx.strokeStyle = col;
      ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.lineTo(c.x, c.y); ctx.stroke();
      ctx.beginPath(); ctx.arc(b.x, b.y, 14 * dpr, 0, Math.PI * 2); ctx.fillStyle = col; ctx.fill();
      const label = `${Math.round(side.angle)}°`;
      ctx.font = `800 ${28 * dpr}px system-ui, sans-serif`;
      const tw = ctx.measureText(label).width;
      const lx = b.x + 22 * dpr, ly = b.y - 20 * dpr;
      ctx.fillStyle = 'rgba(0,0,0,.65)';
      ctx.beginPath(); ctx.roundRect(lx - 10 * dpr, ly - 30 * dpr, tw + 20 * dpr, 42 * dpr, 10 * dpr); ctx.fill();
      ctx.fillStyle = '#fff'; ctx.fillText(label, lx, ly);
    }
  }
  if (S.graph) drawGraph(dpr);
}

// 최근 6초 각도 그래프 + 판정선 + 카운트 표시
function drawGraph(dpr) {
  const W = Math.min(canvas.width * 0.46, 620 * dpr), H = 120 * dpr;
  const x0 = (canvas.width - W) / 2, y0 = canvas.height - H - 92 * dpr;
  ctx.fillStyle = 'rgba(12,17,24,.78)';
  ctx.beginPath(); ctx.roundRect(x0, y0, W, H, 14 * dpr); ctx.fill();
  const now = performance.now(), span = 6000;
  const lo = 40, hi = 185;
  const Y = (a) => y0 + 8 * dpr + (1 - (a - lo) / (hi - lo)) * (H - 16 * dpr);
  const X = (t) => x0 + W - ((now - t) / span) * W;

  // 판정선
  const line = (a, color, label, below) => {
    ctx.strokeStyle = color; ctx.setLineDash([8 * dpr, 6 * dpr]); ctx.lineWidth = 2 * dpr;
    ctx.beginPath(); ctx.moveTo(x0, Y(a)); ctx.lineTo(x0 + W, Y(a)); ctx.stroke(); ctx.setLineDash([]);
    ctx.fillStyle = color; ctx.font = `700 ${13 * dpr}px system-ui`;
    ctx.fillText(label, x0 + 8 * dpr, Y(a) + (below ? 15 : -4) * dpr);
  };
  line(counter.upAt, 'rgba(255,255,255,.6)', `올라옴 ${Math.round(counter.upAt)}°`, false);
  line(counter.downAt, '#38e08c', `내려감 ${Math.round(counter.downAt)}°`, true);

  // 각도 선
  ctx.strokeStyle = '#ffb547'; ctx.lineWidth = 3 * dpr; ctx.beginPath();
  let started = false;
  for (const h of history) {
    if (h.a == null) { started = false; continue; }
    const px = X(h.t), py = Y(Math.max(lo, Math.min(hi, h.a)));
    if (!started) { ctx.moveTo(px, py); started = true; } else ctx.lineTo(px, py);
  }
  ctx.stroke();
  // 이벤트 표시: ● 카운트, ✕ 얕음
  for (const h of history) {
    if (!h.ev) continue;
    const px = X(h.t), py = Y(Math.max(lo, Math.min(hi, h.a)));
    ctx.font = `900 ${18 * dpr}px system-ui`;
    ctx.fillStyle = h.ev === 'rep' ? '#38e08c' : '#ff5c7a';
    ctx.fillText(h.ev === 'rep' ? '●' : '✕', px - 6 * dpr, py + 6 * dpr);
  }
}

function renderGauge(angle) {
  const p = angle == null ? 0 : counter.progress;
  $('gaugeFill').style.height = `${(p / 1.3) * 100}%`;
  $('gaugeFill').classList.toggle('ok', p >= 1);
  $('gaugeTarget').style.top = `calc(${(1 / 1.3) * 100}% - 2px)`;
  $('angleLabel').textContent = angle == null ? '–°' : `${Math.round(angle)}°`;
}

// ---------- 메인 루프 ----------
let lastImg = null, lastM = { angle: null, aux: null, used: [] };
let asymMs = 0, lastAsymToast = 0;
function loop() {
  requestAnimationFrame(loop);
  if (!landmarker || video.readyState < 2) return;
  const dpr = fitCanvas();
  const now = performance.now();

  if (video.currentTime !== lastVideoTime) {
    lastVideoTime = video.currentTime;
    const res = landmarker.detectForVideo(video, now);
    const rawImg = res.landmarks?.[0], rawWorld = res.worldLandmarks?.[0];
    let ev = null;
    if (rawImg && rawWorld) {
      if (now - lastPose > 1000) { imgFilter.reset(); worldFilter.reset(); hipScale.reset(); }
      lastPose = now;
      const img = imgFilter.apply(rawImg, now, 1000);
      const world = worldFilter.apply(rawWorld, now, 100);
      const m = measure(img, world);
      lastImg = img; lastM = m;
      if (m.angle != null) {
        lastSeen = now;
        // 한쪽 다리만 크게 굽힌 상태가 0.5초 넘게 이어지면 안내 (3초에 한 번)
        const ex = EXERCISES[S.ex];
        asymMs = ex.asymMsg && m.asym > 40 ? asymMs + Math.min(100, now - (loop.prevT || now)) : 0;
        if (asymMs > 500 && now - lastAsymToast > 3000) { toast(ex.asymMsg); lastAsymToast = now; }
        loop.prevT = now;
        ev = counter.update(m.angle, now, m.aux, m.confident);
        if (ev?.type === 'rep') {
          renderCount(true);
          if (!sayCount(ev.count)) beep(880);
          if (S.goal && ev.count === S.goal) celebrate();
        } else if (ev?.type === 'shallow') {
          const oneLeg = ex.asymMsg && (asymMs > 0 || now - lastAsymToast < 2000);
          toast(oneLeg ? ex.asymMsg : ev.reason === 'aux' ? ex.auxMsg : ex.shallowMsg);
          beep(330, 0.1);
        }
      }
      if (rec) rec.frames.push(frameLog(now, m, ev));
    } else {
      lastImg = null; lastM = { angle: null, aux: null, used: [] };
      if (rec) rec.frames.push({ t: Math.round(now - rec.start), lost: 1 });
    }
    history.push({ t: now, a: counter.angle != null && lastM.angle != null ? counter.angle : null, ev: ev?.type === 'rep' ? 'rep' : ev ? 'shallow' : null });
    while (history.length && now - history[0].t > 6500) history.shift();
  }

  draw(lastImg, lastM, dpr);
  renderGauge(lastM.angle);

  const ex = EXERCISES[S.ex];
  $('status').textContent = !lastImg
    ? '사람이 보이지 않아요 · 몸 전체가 화면에 들어오게 서 주세요'
    : now - lastSeen > 800 ? `${ex.jointName}이 잘 안 보여요 · ${ex.hint}` : '';
}

// ---------- 기록 ----------
const r1 = (v) => (v == null ? null : Math.round(v * 10) / 10);
const r3 = (v) => (v == null ? null : Math.round(v * 1000) / 1000);
function frameLog(now, m, ev) {
  return {
    t: Math.round(now - rec.start),
    a: r1(m.angle), x: r3(m.aux), sa: r1(counter.angle), sx: r3(counter.auxVal),
    aL: r1(m.per?.L.angle), aR: r1(m.per?.R.angle), xL: r3(m.per?.L.aux), xR: r3(m.per?.R.aux),
    vL: r3(m.per?.L.vis), vR: r3(m.per?.R.vis),
    hy: r1(m.hip?.y), tor: r1(m.hip?.torso), hx: r3(m.hip?.aux),
    wL: r3(m.per?.L.w), wR: r3(m.per?.R.w),
    st: counter.state, n: counter.count, top: r1(counter.refTop), xTop: r3(counter.auxRef),
    ev: ev ? (ev.type === 'rep' ? 'rep' : `shallow-${ev.reason}`) : undefined,
  };
}
function startRec() {
  rec = { start: performance.now(), frames: [] };
  $('recBtn').textContent = '⏹ 기록 중지'; $('recBtn').classList.add('rec');
  toast('기록 시작! 평소처럼 운동하세요', true, 1500);
}
async function stopRec() {
  const data = {
    savedAt: new Date().toISOString(), exercise: S.ex, level: S.lv, thresholds: thresholds(),
    model: S.model, facing: S.facing, video: [video.videoWidth, video.videoHeight],
    count: counter.count, userAgent: navigator.userAgent, frames: rec.frames,
  };
  rec = null;
  $('recBtn').textContent = '⏺ 기록'; $('recBtn').classList.remove('rec');
  const body = JSON.stringify(data);
  try {
    const r = await fetch('./log', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body });
    if (!r.ok) throw new Error(r.status);
    const { file } = await r.json();
    toast(`기록 저장됨 · ${file}`, true, 2500);
  } catch {
    // 배포 주소 등 저장 서버가 없을 때 → 파일로 내려받기
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([body], { type: 'application/json' }));
    a.download = `motion-log-${Date.now()}.json`; a.click();
    toast('기록 파일을 내려받았어요', true, 2500);
  }
}

// ---------- 버튼 ----------
function bind() {
  $('exSeg').onclick = (e) => {
    const ex = e.target.dataset.ex; if (!ex || ex === S.ex) return;
    S.ex = ex; persist(); buildCounter(); toast(EXERCISES[ex].hint, true, 2000);
  };
  $('lvSeg').onclick = (e) => {
    const lv = e.target.dataset.lv; if (!lv) return;
    S.lv = lv; delete S.custom[S.ex]; persist(); applyThresholds();
    toast(`난이도: ${LEVEL_NAMES[lv]}`, true, 900);
  };
  $('goalSeg').onclick = (e) => {
    const g = e.target.dataset.goal; if (g == null) return;
    S.goal = +g; renderControls();
  };
  $('resetBtn').onclick = () => { buildCounter(); toast('다시 시작!', true, 800); };
  $('soundBtn').onclick = () => { S.sound = !S.sound; persist(); renderControls(); };
  $('recBtn').onclick = () => { if (!running) return; rec ? stopRec() : startRec(); };
  $('camBtn').onclick = async () => {
    S.facing = S.facing === 'user' ? 'environment' : 'user'; persist();
    try { await startCamera(); } catch { toast('카메라를 바꿀 수 없어요'); }
  };
  $('fsBtn').onclick = () => {
    if (document.fullscreenElement) document.exitFullscreen();
    else document.documentElement.requestFullscreen?.().catch(() => {});
  };
  $('settingsBtn').onclick = () => $('settings').classList.add('open');
  $('closeSettings').onclick = () => $('settings').classList.remove('open');
  $('settings').onclick = (e) => { if (e.target.id === 'settings') $('settings').classList.remove('open'); };
  const onSlide = () => {
    S.custom[S.ex] = { depth: +$('depth').value, tol: +$('tol').value }; persist(); applyThresholds();
  };
  $('depth').oninput = onSlide; $('tol').oninput = onSlide;
  $('voiceSeg').onclick = (e) => {
    const v = e.target.dataset.voice; if (v == null) return;
    S.voice = v === '1'; persist(); renderControls();
  };
  $('graphSeg').onclick = (e) => {
    const v = e.target.dataset.graph; if (v == null) return;
    S.graph = v === '1'; persist(); renderControls();
  };
  $('modelSeg').onclick = async (e) => {
    const v = e.target.dataset.model; if (!v || v === S.model) return;
    S.model = v; persist(); renderControls();
    toast('인식 방식 바꾸는 중…', true, 3000);
    try { await loadModel(); toast(v === 'full' ? '정확하게 모드' : '빠르게 모드', true, 1200); }
    catch { toast('바꾸지 못했어요'); }
  };
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && stream) requestWakeLock();
  });
}

async function requestWakeLock() {
  try { await navigator.wakeLock?.request('screen'); } catch { /* 지원 안 하면 무시 */ }
}

// ---------- 시작 ----------
async function init() {
  bind();
  buildCounter();
  const btn = $('startBtn'), msg = $('startMsg');
  if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) {
    btn.textContent = '사용할 수 없음';
    msg.textContent = '카메라는 https 주소에서만 켤 수 있어요.';
    return;
  }
  try {
    await loadModel();
    btn.disabled = false; btn.textContent = '시작하기';
  } catch (e) {
    console.error(e);
    btn.textContent = '불러오기 실패';
    msg.textContent = '자세 인식 프로그램을 불러오지 못했어요. 새로고침해 주세요.';
    return;
  }
  btn.onclick = async () => {
    btn.disabled = true; btn.textContent = '카메라 켜는 중…';
    audioCtx = audioCtx || new (window.AudioContext || window.webkitAudioContext)();
    try {
      await startCamera();
      $('start').style.display = 'none';
      requestWakeLock();
      toast(EXERCISES[S.ex].hint, true, 2500);
      running = true;
      loop();
    } catch (e) {
      console.error(e);
      btn.disabled = false; btn.textContent = '다시 시도';
      msg.textContent = e.name === 'NotAllowedError'
        ? '카메라 권한을 허용해 주세요 (주소창 왼쪽 자물쇠 아이콘).'
        : '카메라를 찾을 수 없어요.';
    }
  };
}

window.__motionCoach = { get counter() { return counter; }, get ready() { return !!landmarker; } };
init();
