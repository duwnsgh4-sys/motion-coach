// 학생 앱: QR(수업 코드) → 학번 → 이름 확인 → 시작(준비 완료) → 본부 '전체 시작' → 카운트다운 → 운동 → 종료
import { Engine } from './engine.js?v=7';
import { EXERCISES, LEVEL_NAMES } from './counter.js?v=7';
import { API_URL, BEAT_MS } from './config.js?v=7';

// 앱 버전: 올릴 때마다 version.json 과 ?v= 를 함께 올림 (tools/bump-version.sh)
const APP_V = 7;

const $ = (id) => document.getElementById(id);
const params = new URLSearchParams(location.search);
const DEBUG = params.has('debug');
const API = params.get('api') || API_URL;          // 시험용 서버 주소로 바꿀 때만 사용

// 새 버전이 올라왔는데 태블릿이 예전 파일(최대 10분 저장)을 쓰고 있으면 새 주소로 다시 열기
async function checkVersion() {
  try {
    const j = await (await fetch(`version.json?t=${Date.now()}`, { cache: 'no-store' })).json();
    if (j.v > APP_V && params.get('_v') !== String(j.v)) {
      params.set('_v', j.v);
      location.replace(`${location.pathname}?${params}`);
      return true;
    }
  } catch {}
  return false;
}

const CHEERS = [
  [100, '🎉 목표 달성!'],
  [90, '거의 다 왔어! 조금만 더! ⚡'],
  [70, '70% 돌파! 🔥'],
  [50, '벌써 절반! 💪'],
];

// ---------- 상태 ----------
const S = {
  code: params.get('c') || '', sid: '', name: '', label: '',
  session: null, offset: 0, bestRtt: Infinity,
  ready: false, started: false, startedAt: 0, ended: false,
  cheered: {}, countdown: null, beatTimer: null, modelTried: false,
};
const storeKey = () => `mc-${S.code}`;
function save() {
  if (!S.code || !S.sid) return;
  localStorage.setItem(storeKey(), JSON.stringify({ sid: S.sid, name: S.name, label: S.label, ready: S.ready,
    started: S.started, startedAt: S.startedAt, count: engine.count, cheered: S.cheered }));
}
function loadSaved() { try { return JSON.parse(localStorage.getItem(storeKey()) || 'null'); } catch { return null; } }

// ---------- 서버 ----------
const serverNow = () => Date.now() + S.offset;
async function api(body, { keepalive = false } = {}) {
  const t0 = Date.now();
  const r = await fetch(API, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: JSON.stringify(body), keepalive });
  const j = await r.json();
  const t1 = Date.now(), rtt = t1 - t0;
  // 서버 시계 보정: 왕복이 빠른 응답일수록 정확
  if (j.now && rtt <= S.bestRtt + 150) { S.offset = j.now - (t0 + t1) / 2; S.bestRtt = Math.min(S.bestRtt, rtt); }
  return j;
}

// ---------- 엔진 ----------
const engine = new Engine({ video: $('video'), canvas: $('view'), debug: DEBUG, onEvent });

function onEvent(ev) {
  if (ev.type === 'rep') onRep(ev.count);
  else if (ev.type === 'shallow' || ev.type === 'asym') toast(ev.msg);
  else if (ev.type === 'person') renderPerson();
  else if (ev.type === 'frame') onFrame();
}

// ---------- 화면 전환 ----------
const SCREENS = ['codeScreen', 'sidScreen', 'confirmScreen', 'endPanel'];
function show(id) {
  SCREENS.forEach((s) => $(s).classList.toggle('hidden', s !== id));
  $('workout').classList.toggle('hidden', id !== 'workout');
}

// 숫자 패드
function buildPad(el, onDigit, onBack, onOk) {
  const keys = ['1', '2', '3', '4', '5', '6', '7', '8', '9', '⌫', '0', '확인'];
  el.innerHTML = keys.map((k) => `<button data-k="${k}" class="${k === '확인' ? 'ok' : ''}">${k}</button>`).join('');
  el.addEventListener('click', (e) => {
    const k = e.target.dataset.k; if (!k) return;
    if (k === '⌫') onBack(); else if (k === '확인') onOk(); else onDigit(k);
  });
}
let codeBuf = '', sidBuf = '';
function renderBufs() {
  $('codeDisplay').textContent = codeBuf || ' ';
  $('sidDisplay').textContent = sidBuf || ' ';
  document.querySelector('[data-target="code"] .ok').disabled = codeBuf.length !== 4;
  document.querySelector('[data-target="sid"] .ok').disabled = sidBuf.length !== 5;
}
function err(el, msg) {
  $(el).textContent = msg;
  const d = el === 'codeMsg' ? 'codeDisplay' : el === 'sidMsg' ? 'sidDisplay' : null;
  if (d) { $(d).classList.add('err'); setTimeout(() => $(d).classList.remove('err'), 900); }
}

async function submitCode() {
  $('codeMsg').textContent = '확인 중…';
  try {
    const j = await api({ action: 'lookup', code: codeBuf, sid: '' });
    if (j.badCode) { err('codeMsg', '코드가 맞지 않아요. 화면의 코드를 다시 확인하세요.'); codeBuf = ''; renderBufs(); return; }
    S.code = codeBuf;
    history.replaceState(null, '', `?c=${S.code}${DEBUG ? '&debug' : ''}`);
    $('codeMsg').textContent = '';
    show('sidScreen');
  } catch { err('codeMsg', '인터넷 연결을 확인해 주세요.'); }
}

async function submitSid() {
  $('sidMsg').textContent = '찾는 중…';
  try {
    const j = await api({ action: 'lookup', code: S.code, sid: sidBuf });
    if (j.badCode) return toCodeScreen('수업이 바뀌었어요. 화면의 QR을 다시 찍어 주세요.');
    if (!j.ok) { err('sidMsg', j.error); return; }
    S.sid = j.student.sid; S.name = j.student.name; S.label = j.student.label;
    $('sidMsg').textContent = '';
    $('confirmName').textContent = S.name;
    $('confirmLabel').textContent = S.label;
    $('confirmMsg').textContent = '';
    show('confirmScreen');
  } catch { err('sidMsg', '인터넷 연결을 확인해 주세요.'); }
}

async function confirmYes() {
  unlockAudio();
  $('confirmYes').disabled = true; $('confirmMsg').textContent = '들어가는 중…';
  try {
    const j = await api({ action: 'join', code: S.code, sid: S.sid });
    if (j.badCode) return toCodeScreen('수업이 바뀌었어요. 화면의 QR을 다시 찍어 주세요.');
    if (!j.ok) { $('confirmMsg').textContent = j.error; return; }
    resetWorkout();
    save();
    await enterWorkout(j.session, mergeResume(null, j.prev));
  } catch { $('confirmMsg').textContent = '인터넷 연결을 확인해 주세요.'; }
  finally { $('confirmYes').disabled = false; }
}

// 새 수업·새 학생으로 바뀔 때: 개수·준비 상태를 처음으로 (이전 수업 개수가 넘어가지 않게)
function resetWorkout() {
  clearInterval(S.countdown); S.countdown = null;
  Object.assign(S, { ready: false, started: false, startedAt: 0, ended: false, cheered: {} });
  engine.counting = false; engine.lastRepAt = 0;
  engine.setExercise(engine.ex, engine.level);   // 개수 0으로 새로 시작
  $('center').innerHTML = '';
  renderCount(false);
}

// 태블릿에 남은 기록과 서버가 기억하는 기록 중 더 큰 개수로 이어하기
function mergeResume(saved, prev) {
  if (!saved && !prev) return null;
  const a = saved || {}, b = prev || {};
  return { ready: !!(a.ready || b.ready), started: !!(a.started || b.started),
    startedAt: a.startedAt || b.startedAt || 0, count: Math.max(a.count || 0, b.count || 0), cheered: a.cheered };
}
function cheersUpTo(count) {
  const goal = S.session?.goal || 0, out = {};
  CHEERS.forEach(([p]) => { if (goal && (count / goal) * 100 >= p) out[p] = true; });
  return out;
}

function toCodeScreen(msg) {
  sendLeave();
  stopBeat();
  resetWorkout();
  S.code = ''; codeBuf = ''; renderBufs();
  history.replaceState(null, '', DEBUG ? '?debug' : location.pathname);
  show('codeScreen');
  if (msg) $('codeMsg').textContent = msg;
}

// ---------- 운동 화면 ----------
async function enterWorkout(session, resume = null) {
  show('workout');
  $('whoChip').textContent = `${S.label} ${S.name}`;
  applySession(session);
  setReadyPanel('loading');
  requestWakeLock();
  try {
    await ensureModel();
    if (!engine.stream) await engine.startCamera('user');
  } catch (e) {
    console.error(e);
    setReadyPanel('error', e.name === 'NotAllowedError' ? '카메라 권한을 허용해 주세요. (주소창 왼쪽 자물쇠 → 카메라 허용)' : '카메라를 켤 수 없어요. 새로고침해 주세요.');
    return;
  }
  startBeat();
  if (resume?.started && S.session?.phase === 'running') {
    // 새로고침·재접속: 하던 개수부터 이어서
    S.ready = true; S.started = true; S.startedAt = resume.startedAt || serverNow();
    engine.setCount(resume.count || 0); renderCount(false);
    S.cheered = resume.cheered || cheersUpTo(engine.count);
    beginCounting(true);
    toast(engine.count ? `${engine.count}개부터 이어서 할게요!` : '이어서 할게요!', true);
  } else if (resume?.started && S.session?.phase === 'ended') {
    S.ready = true; S.started = true; engine.setCount(resume.count || 0);
    finish();
  } else if (resume?.ready) {
    pressStart(true);
  } else {
    setReadyPanel('ready');
  }
}

function setReadyPanel(mode, text) {
  const p = $('readyPanel'), btn = $('startBtn');
  p.classList.toggle('hidden', mode === 'hide');
  btn.classList.toggle('hidden', mode === 'waiting' || mode === 'loading' || mode === 'error');
  btn.disabled = mode !== 'ready';
  if (mode === 'loading') { $('readyTitle').textContent = '카메라 준비 중…'; $('readyDesc').innerHTML = '잠시만 기다려 주세요.'; }
  if (mode === 'ready') { $('readyTitle').innerHTML = personLine(); $('readyDesc').innerHTML = '태블릿에서 2~3m 떨어져 <b>몸 전체</b>가 화면에 보이게 서고<br>준비되면 <b>시작</b>을 누르세요.'; }
  if (mode === 'waiting') { $('readyTitle').textContent = '준비 완료! ✅'; $('readyDesc').innerHTML = '선생님이 <b>전체 시작</b>을 누르면 출발해요.<br>' + personLine(); }
  if (mode === 'error') { $('readyTitle').textContent = '⚠️ 문제가 생겼어요'; $('readyDesc').textContent = text; }
  p.dataset.mode = mode;
}
const personLine = () => engine.personVisible
  ? '<span class="person-ok">✔ 몸이 잘 보여요</span>' : '<span class="person-no">● 몸 전체가 보이게 서 주세요</span>';
function renderPerson() {
  const mode = $('readyPanel').dataset.mode;
  if (mode === 'ready' || mode === 'waiting') setReadyPanel(mode);
}

function pressStart(silent = false) {
  if (!silent) unlockAudio();
  S.ready = true; save();
  beat();
  if (S.session?.phase === 'running') startCountdown(serverNow() + 3000);   // 늦게 들어온 학생은 바로 출발
  else setReadyPanel('waiting');
  renderState();
}

// 본부 세션 정보 반영
function applySession(sess) {
  if (!sess) return;
  const prev = S.session;
  S.session = sess;
  const ex = EXERCISES[sess.exercise] || EXERCISES.squat;
  $('planChip').textContent = `${ex.name} · ${LEVEL_NAMES[sess.level] || ''} · 목표 ${sess.goal}개`;
  $('exName').textContent = ex.name;
  $('gaugeLabel').textContent = ex.jointName;
  if (!S.started && (engine.ex !== sess.exercise || engine.level !== sess.level)) engine.setExercise(sess.exercise, sess.level);
  renderCount(false);
  if (sess.phase === 'running' && S.ready && !S.started && !S.countdown) {
    const late = sess.startAt < serverNow() - 1000;
    startCountdown(late ? serverNow() + 3000 : sess.startAt);
  }
  if (sess.phase === 'ended' && !S.ended && (S.started || prev)) finish();
  if (sess.phase === 'running' && S.ended) resumeAfterReopen();
  renderState();
}

function renderState() {
  const c = $('stateChip');
  const st = S.ended ? ['종료', 'end'] : S.started ? ['운동 중', 'run'] : S.countdown ? ['곧 시작!', 'run'] : S.ready ? ['준비 완료', 'wait'] : ['대기 중', 'wait'];
  c.textContent = st[0]; c.className = `chip state-${st[1]}`;
}

// ---------- 카운트다운 ----------
function startCountdown(startAtServer) {
  clearInterval(S.countdown);
  setReadyPanel('hide');
  const target = startAtServer - S.offset;   // 내 기기 시각으로
  let last = null;
  S.countdown = setInterval(() => {
    const left = Math.ceil((target - Date.now()) / 1000);
    if (left === last) return;
    last = left;
    if (left > 3) { center('준비'); return; }
    if (left >= 1) { center(String(left)); say(['', '하나', '둘', '셋'][left]); return; }
    clearInterval(S.countdown); S.countdown = null;
    center('시작!', 900); say('시작!');
    beginCounting();
  }, 100);
  renderState();
}

function beginCounting(resumed = false) {
  S.started = true;
  if (!resumed) S.startedAt = serverNow();
  engine.counting = true;
  setReadyPanel('hide');
  save(); renderState(); beat();
}

// ---------- 카운트 ----------
function onRep(count) {
  renderCount(true);
  save();
  const goal = S.session?.goal || 0;
  const pct = goal ? (count / goal) * 100 : 0;
  // 이번에 넘은 기준 중 가장 높은 것 하나만
  const hit = CHEERS.find(([p]) => pct >= p && !S.cheered[p]);
  CHEERS.forEach(([p]) => { if (pct >= p) S.cheered[p] = true; });
  say(koNum(count), { cancel: true });
  if (hit) {
    cheer(hit[1]);
    if (hit[0] === 100) { say('목표 달성!'); fanfare(); beat(); }
  }
}

function renderCount(pop) {
  const goal = S.session?.goal || 0, n = engine.count;
  const el = $('count'); el.textContent = n;
  if (pop) { el.classList.remove('pop'); void el.offsetWidth; el.classList.add('pop'); }
  $('goalLine').textContent = goal ? `/ ${goal}개` : '';
  $('progFill').style.width = goal ? `${Math.min(100, (n / goal) * 100)}%` : '0';
  $('progFill').style.background = goal && n >= goal ? 'var(--blue)' : '';
}

// ---------- 종료 ----------
async function finish() {
  S.ended = true; engine.counting = false;
  clearInterval(S.countdown); S.countdown = null;
  S.endedAt = Date.now();
  await beat({ keepalive: true });   // 마지막 개수 확실히 보내기
  // 신호는 잠시 계속: 선생님이 '종료 취소'를 누르면 바로 이어서 하기 위해
  const goal = S.session?.goal || 0, n = engine.count;
  $('endSub').textContent = `${S.label} ${S.name} · ${EXERCISES[engine.ex].name}`;
  $('endCount').textContent = `${n}개`;
  $('endGoal').textContent = goal ? (n >= goal ? `🎉 목표 ${goal}개 달성!` : `목표 ${goal}개 중 ${n}개`) : '';
  show('endPanel');
  save();
}
function resumeAfterReopen() {
  S.ended = false;
  show('workout');
  if (S.started) {
    engine.counting = true;
    setReadyPanel('hide');
    toast(`선생님이 수업을 다시 열었어요! ${engine.count}개부터 계속해요 💪`, true);
  } else setReadyPanel(S.ready ? 'waiting' : 'ready');
  save(); renderState();
}
function resetForNext() {
  sendLeave();
  localStorage.removeItem(storeKey());
  Object.assign(S, { sid: '', name: '', label: '' });
  resetWorkout();
  sidBuf = ''; renderBufs();
  if (S.session?.phase === 'ended') toCodeScreen('다음 수업의 QR을 찍어 주세요.'); else show('sidScreen');
}

// ---------- 본부로 상태 보내기 ----------
function startBeat() { stopBeat(); S.beatTimer = setInterval(beat, BEAT_MS); beat(); }
function stopBeat() { clearInterval(S.beatTimer); S.beatTimer = null; }
let beating = false;
// 앱을 닫거나 코드 화면으로 나갈 때: 본부에 바로 '나감' 알림
function sendLeave() {
  if (!S.code || !S.sid) return;
  try {
    fetch(API, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, keepalive: true,
      body: JSON.stringify({ action: 'beat', code: S.code, sid: S.sid, ready: S.ready, started: S.started,
        startedAt: S.startedAt, count: engine.count, left: true, hidden: true }) }).catch(() => {});
  } catch {}
}
async function beat({ keepalive = false } = {}) {
  if (!S.code || !S.sid || (beating && !keepalive)) return;
  if (S.ended && Date.now() - (S.endedAt || 0) > 11 * 60 * 1000) { stopBeat(); return; }
  beating = true;
  try {
    const j = await api({
      action: 'beat', code: S.code, sid: S.sid, ready: S.ready, started: S.started,
      startedAt: S.startedAt, count: engine.count,
      lastRepAt: engine.lastRepAt ? engine.lastRepAt + S.offset : 0,
      away: S.started && !S.ended && !engine.personVisible,
      hidden: document.visibilityState === 'hidden',
    }, { keepalive });
    setOnline(true);
    if (j.badCode) { if (!S.ended) toCodeScreen('수업이 끝났거나 바뀌었어요. 화면의 QR을 다시 찍어 주세요.'); else stopBeat(); return; }
    if (j.session) applySession(j.session);
  } catch { setOnline(false); }
  finally { beating = false; }
}
function setOnline(ok) { if (!ok) $('status').textContent = '📶 인터넷 연결이 불안정해요 (개수는 계속 세고 있어요)'; else if ($('status').textContent.startsWith('📶')) $('status').textContent = ''; }

window.addEventListener('pagehide', sendLeave);
document.addEventListener('visibilitychange', () => {
  beat({ keepalive: true });   // 다른 앱으로 나가면 바로 본부에 알림
  if (document.visibilityState === 'visible') {
    requestWakeLock();
    // 다른 앱에 갔다 오면 안드로이드가 카메라를 꺼 둘 수 있음 → 다시 켜기
    if (engine.stream) engine.resumeCamera().catch(() => toast('카메라가 꺼졌어요. 새로고침해 주세요.'));
  }
});

// ---------- 매 프레임 ----------
let lastSlowCheck = 0;
function onFrame() {
  const p = engine.personVisible ? engine.counter.progress : 0;
  $('gaugeFill').style.height = `${(p / 1.3) * 100}%`;
  $('gaugeFill').classList.toggle('ok', p >= 1);
  const st = $('status');
  if (!st.textContent.startsWith('📶')) {
    st.textContent = S.started && !S.ended && !engine.personVisible ? '몸 전체가 화면에 보이게 서 주세요' : '';
  }
  const now = performance.now();
  if (now - lastSlowCheck > 1000) {
    lastSlowCheck = now;
    // 느린 기기: 정확 모델이 프레임당 90ms(초당 11장) 넘게 걸리면 가벼운 모델로 자동 전환
    if (engine.model === 'full' && !S.modelTried && engine.detectMs.length >= 30 && engine.avgDetectMs > 90) {
      S.modelTried = true; engine.loadModel('lite');
    }
    if (DEBUG) $('debugInfo').textContent = `${engine.model} · ${Math.round(engine.avgDetectMs)}ms · ${engine.ex}/${engine.level}`;
  }
}

// ---------- 안내·응원·카운트다운 표시 ----------
let toastT = 0;
function toast(msg, good = false, ms = 1400) {
  const t = $('toast'); t.textContent = msg;
  t.style.borderColor = good ? 'var(--accent)' : ''; t.style.color = good ? 'var(--accent)' : '';
  t.classList.add('show'); clearTimeout(toastT); toastT = setTimeout(() => t.classList.remove('show'), ms);
}
let cheerT = 0;
function cheer(msg) {
  const c = $('cheer'); c.textContent = msg; c.classList.add('show');
  clearTimeout(cheerT); cheerT = setTimeout(() => c.classList.remove('show'), 2200);
}
function center(text, ms = 0) {
  $('center').innerHTML = `<div class="num">${text}</div>`;
  if (ms) setTimeout(() => { if ($('center').textContent === text) $('center').innerHTML = ''; }, ms);
}

// ---------- 소리 (숫자 읽기) ----------
let audioCtx = null, koVoice = null;
let modelReady = null;   // 모델 내려받기 (한 번만)
const ensureModel = () => (modelReady = modelReady || engine.loadModel('full'));
function unlockAudio() {
  try { audioCtx = audioCtx || new (window.AudioContext || window.webkitAudioContext)(); audioCtx.resume(); } catch {}
  // 안드로이드 크롬은 버튼을 누른 순간에 한 번 말해 둬야 이후 음성이 나옴
  if ('speechSynthesis' in window) { const u = new SpeechSynthesisUtterance(' '); u.lang = 'ko-KR'; u.volume = 0.01; speechSynthesis.speak(u); pickVoice(); }
}
function pickVoice() {
  try { koVoice = speechSynthesis.getVoices().find((v) => /^ko/i.test(v.lang) || /korean|한국/i.test(v.name)) || null; } catch { koVoice = null; }
}
if ('speechSynthesis' in window) speechSynthesis.onvoiceschanged = pickVoice;

// 숫자는 항상 한국어 음성으로 읽기 (갤럭시탭은 음성 목록이 늦게·안 뜨는 경우가 있어 목록이 없어도 ko-KR로 말함)
// 음성이 아예 안 되는 기기에서만 삑 소리
function say(text, { cancel = false } = {}) {
  if (!text || S.session?.sound === false) return;
  if (!('speechSynthesis' in window)) { beep(); return; }
  if (!koVoice) pickVoice();
  const u = new SpeechSynthesisUtterance(text);
  u.lang = 'ko-KR'; u.rate = 1.2; if (koVoice) u.voice = koVoice;
  u.onerror = (e) => { if (e.error !== 'interrupted' && e.error !== 'canceled') beep(); };
  const busy = speechSynthesis.speaking || speechSynthesis.pending;
  if (cancel && busy) {
    // 안드로이드: cancel 직후 바로 speak 하면 무시되는 경우가 있어 살짝 늦춤
    speechSynthesis.cancel();
    setTimeout(() => speechSynthesis.speak(u), 60);
  } else speechSynthesis.speak(u);
}
function beep(freq = 880, dur = 0.12, when = 0) {
  if (!audioCtx || S.session?.sound === false) return;
  const o = audioCtx.createOscillator(), g = audioCtx.createGain();
  o.frequency.value = freq; const t0 = audioCtx.currentTime + when;
  g.gain.setValueAtTime(0.0001, t0); g.gain.exponentialRampToValueAtTime(0.3, t0 + 0.01); g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
  o.connect(g).connect(audioCtx.destination); o.start(t0); o.stop(t0 + dur + 0.02);
}
function fanfare() { [523, 659, 784, 1047].forEach((f, i) => beep(f, 0.18, 0.6 + i * 0.13)); }

// 우리말 수: 1~99 → 하나, 둘 … 아흔아홉 (100 이상은 숫자 그대로)
export function koNum(n) {
  if (!(n >= 1 && n <= 99)) return String(n);
  const ones = ['', '하나', '둘', '셋', '넷', '다섯', '여섯', '일곱', '여덟', '아홉'];
  const tens = ['', '열', '스물', '서른', '마흔', '쉰', '예순', '일흔', '여든', '아흔'];
  return tens[Math.floor(n / 10)] + ones[n % 10];
}

async function requestWakeLock() { try { await navigator.wakeLock?.request('screen'); } catch {} }

// ---------- 진단 모드 (?debug) ----------
if (DEBUG) {
  $('debugBar').classList.remove('hidden');
  $('recBtn').onclick = async () => {
    if (!engine.rec) { engine.startRec(); $('recBtn').textContent = '⏹ 중지'; return; }
    const data = engine.stopRec({ sid: S.sid ? S.sid.slice(0, 3) + 'xx' : '' });
    $('recBtn').textContent = '⏺ 기록';
    const body = JSON.stringify(data);
    try {
      const r = await fetch('./log', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body });
      if (!r.ok) throw 0; toast('기록 저장됨', true);
    } catch {
      const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([body], { type: 'application/json' }));
      a.download = `motion-log-${Date.now()}.json`; a.click();
    }
  };
}

// ---------- 시작 ----------
function bind() {
  buildPad(document.querySelector('[data-target="code"]'),
    (d) => { if (codeBuf.length < 4) codeBuf += d; renderBufs(); }, () => { codeBuf = codeBuf.slice(0, -1); renderBufs(); }, submitCode);
  buildPad(document.querySelector('[data-target="sid"]'),
    (d) => { if (sidBuf.length < 5) sidBuf += d; renderBufs(); }, () => { sidBuf = sidBuf.slice(0, -1); renderBufs(); }, submitSid);
  $('confirmYes').onclick = confirmYes;
  $('confirmNo').onclick = () => { sidBuf = ''; renderBufs(); show('sidScreen'); };
  $('startBtn').onclick = () => pressStart();
  $('camBtn').onclick = () => engine.flipCamera().catch(() => toast('카메라를 바꿀 수 없어요'));
  $('fsBtn').onclick = () => document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen?.().catch(() => {});
  $('endAgain').onclick = resetForNext;
}

async function init() {
  if (await checkVersion()) return;
  $('ver').textContent = `v${APP_V}`;
  bind(); renderBufs(); renderCount(false);
  if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) {
    show('codeScreen'); $('codeMsg').textContent = '카메라는 https 주소에서만 켤 수 있어요.'; return;
  }
  // 모델은 미리 내려받기 시작 (학번 입력하는 동안)
  const preload = ensureModel().catch((e) => console.warn(e));
  if (!S.code) { show('codeScreen'); return; }
  const saved = loadSaved();
  if (saved?.sid) {
    // 같은 수업에 다시 들어옴 (새로고침 등)
    Object.assign(S, { sid: saved.sid, name: saved.name, label: saved.label });
    try {
      const j = await api({ action: 'join', code: S.code, sid: S.sid });
      if (j.badCode) { localStorage.removeItem(storeKey()); return toCodeScreen('수업이 끝났거나 바뀌었어요. 화면의 QR을 다시 찍어 주세요.'); }
      if (j.ok) { await preload; return enterWorkout(j.session, mergeResume(saved, j.prev)); }
    } catch {}
  }
  show('sidScreen');
}
init();

// 진단·시험용 핸들 (?debug 일 때만)
if (DEBUG) window.__mc = { engine, S, onRep: (n) => { engine.setCount(n); engine.lastRepAt = Date.now(); onRep(n); } };
