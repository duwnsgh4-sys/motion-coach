// =====================================================================
// 모션 코치 본부 — 서버 (구글 시트 연결)
//   웹앱 주소 (본부 현황판)           : .../exec
//   학생 앱(GitHub Pages)이 부르는 API : POST .../exec  (본문 JSON, text/plain)
// 실시간 상태는 캐시(CacheService)에만, 결과·명렬표는 시트에 저장
// 계산 로직은 Logic.gs
// =====================================================================

var SH = { SET: '설정', ROSTER: '명렬표', RESULT: '기록', LOG: '로그' };
var CACHE_SEC = 6 * 60 * 60;   // 캐시 최대 6시간

// 설정 항목: [키, 항목명, 기본값, 설명]
var SETTING_DEFS = [
  ['title', '현황판 제목', '모션 코치', '대형 화면 맨 위 제목'],
  ['pinMain', '본부 PIN', '1234', '현황판 조작 번호 — 꼭 바꾸세요'],
  ['studentUrl', '학생 앱 주소', '', 'QR코드에 들어갈 주소 (배포 후 자동 입력)'],
  ['defaultExercise', '기본 운동', 'squat', 'squat / pushup'],
  ['defaultLevel', '기본 난이도', 'normal', 'easy / normal / strict'],
  ['defaultGoal', '기본 목표 개수', 30, ''],
  ['countdownSec', '시작 카운트다운(초)', 5, '전체 시작 후 태블릿이 함께 출발하기까지']
];

// ---------------------------------------------------------------------
// 웹 화면 (본부 현황판)
// ---------------------------------------------------------------------
function doGet(e) {
  ensureSetup_();
  var p = (e && e.parameter) || {};
  // 학생 앱이 GET으로 부르는 경우(연결 확인용)
  if (p.api) return json_(studentApi_(p));
  var s = readSettings_();
  var t = HtmlService.createTemplateFromFile('Index');
  t.title = s.title;
  return t.evaluate()
    .setTitle(s.title + ' 현황판')
    .addMetaTag('viewport', 'width=device-width, initial-scale=1')
    .setXFrameOptionsMode(HtmlService.XFrameOptionsMode.ALLOWALL);
}

function include(name) { return HtmlService.createHtmlOutputFromFile(name).getContent(); }

function onOpen() {
  SpreadsheetApp.getUi().createMenu('모션 코치').addItem('시트 초기 설정 확인', 'menuSetup').addToUi();
}
function menuSetup() { ensureSetup_(); SpreadsheetApp.getUi().alert('시트 구성이 확인되었습니다.'); }
function checkPermission() { ensureSetup_(); Logger.log(ss_().getName() + ' — 권한 허용 완료'); }

// ---------------------------------------------------------------------
// 학생 앱 API (POST, 본문 JSON)
//   { action: 'ping' | 'lookup' | 'join' | 'beat', code, sid, ... }
// ---------------------------------------------------------------------
function doPost(e) {
  var req = {};
  try { req = JSON.parse((e && e.postData && e.postData.contents) || '{}'); } catch (err) {}
  // PIN이 있으면 본부 API (명렬표 올리기 등 관리 작업)
  if (req.pin !== undefined) return json_(api(req));
  return json_(studentApi_(req));
}

function json_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

function studentApi_(req) {
  var now = Date.now();
  try {
    var a = req.action;
    if (a === 'ping') return { ok: true, now: now };
    var sess = readSession_();
    if (!sess || !sess.code || String(req.code) !== String(sess.code)) {
      return { ok: false, now: now, error: '수업 코드가 맞지 않아요. 화면의 QR을 다시 찍어 주세요.', badCode: true };
    }
    var sid = normalizeSid(req.sid);
    if (a === 'lookup' || a === 'join') {
      if (!sid) return { ok: false, now: now, error: '학번 5자리를 입력해 주세요. (예: 20312)' };
      var who = findStudent_(sid);
      if (!who) return { ok: false, now: now, error: '명렬표에 없는 학번이에요. 다시 확인해 주세요.' };
      if (a === 'lookup') return { ok: true, now: now, student: who };
      addMember_(sess.code, who);
      // 같은 수업에 다시 들어온 경우: 서버가 기억하는 개수부터 이어서
      var prevSt = null;
      try { prevSt = JSON.parse(CacheService.getScriptCache().get('st_' + sess.code + '_' + sid) || 'null'); } catch (err) {}
      var prev = prevSt ? { count: prevSt.count || 0, started: !!prevSt.started, startedAt: prevSt.startedAt || 0, ready: !!prevSt.ready } : null;
      return { ok: true, now: now, student: who, session: publicSession_(sess), prev: prev };
    }
    if (a === 'beat') {
      if (!sid) return { ok: false, now: now, error: '학번이 없어요.' };
      var cache = CacheService.getScriptCache();
      var key = 'st_' + sess.code + '_' + sid;
      var prev = null;
      try { prev = JSON.parse(cache.get(key) || 'null'); } catch (err) {}
      var st = cleanStatus(req, prev, now);
      if (!st.doneAt && sess.goal && st.count >= sess.goal) st.doneAt = now;
      cache.put(key, JSON.stringify(st), CACHE_SEC);
      return { ok: true, now: now, session: publicSession_(sess) };
    }
    return { ok: false, now: now, error: '알 수 없는 요청' };
  } catch (err) {
    return { ok: false, now: now, error: String(err && err.message || err) };
  }
}

// 학생에게 보내는 세션 정보 (PIN 등 제외)
function publicSession_(sess) {
  return { code: sess.code, phase: sess.phase, exercise: sess.exercise, level: sess.level,
    goal: sess.goal, sound: sess.sound, startAt: sess.startAt || 0, endAt: sess.endAt || 0, title: sess.title || '' };
}

// ---------------------------------------------------------------------
// 본부 API (현황판에서 google.script.run.api(req))
//   req = { pin, action, data }
// ---------------------------------------------------------------------
function api(req) {
  try {
    req = req || {};
    var s = readSettings_();
    if (!pinMatch_(req.pin, s.pinMain)) return { ok: false, error: 'PIN 번호가 맞지 않습니다.', badPin: true };
    var a = req.action, d = req.data || {};
    if (a === 'board') return { ok: true, board: board_(), settings: publicSettings_(s), now: Date.now() };

    var lock = LockService.getScriptLock();
    lock.waitLock(20000);
    try {
      var res = handle_(a, d, s) || {};
      res.ok = res.ok !== false;
      if (res.ok) { res.board = board_(); res.settings = publicSettings_(readSettings_()); res.now = Date.now(); }
      return res;
    } finally { lock.releaseLock(); }
  } catch (err) {
    return { ok: false, error: String(err && err.message || err) };
  }
}

function handle_(a, d, s) {
  var sess = readSession_();
  switch (a) {
    case 'open': {   // 새 수업 열기 (대기실)
      if (sess && sess.phase === 'running') return { ok: false, error: '진행 중인 수업을 먼저 종료하세요.' };
      var code = newCode();
      if (sess && sess.code === code) code = newCode();
      // 지난 수업의 참가자 목록 정리
      if (sess && sess.code) PropertiesService.getScriptProperties().deleteProperty('mem_' + sess.code);
      sess = {
        code: code, phase: 'lobby',
        exercise: pick_(d.exercise, EXERCISE_NAMES, s.defaultExercise),
        level: pick_(d.level, LEVEL_NAMES, s.defaultLevel),
        goal: clampGoal_(d.goal, s.defaultGoal), sound: d.sound !== false,
        title: s.title, createdAt: Date.now(), startAt: 0, endAt: 0
      };
      writeSession_(sess);
      log_('수업 열기', code + ' ' + EXERCISE_NAMES[sess.exercise] + ' ' + sess.goal + '개');
      return {};
    }
    case 'config': { // 운동·난이도·목표·소리 바꾸기 (대기 중에만 운동 변경 가능)
      if (!sess) return { ok: false, error: '열린 수업이 없습니다.' };
      if (sess.phase === 'lobby') {
        sess.exercise = pick_(d.exercise, EXERCISE_NAMES, sess.exercise);
        sess.level = pick_(d.level, LEVEL_NAMES, sess.level);
      }
      if (d.goal !== undefined) sess.goal = clampGoal_(d.goal, sess.goal);
      if (d.sound !== undefined) sess.sound = !!d.sound;
      writeSession_(sess);
      return {};
    }
    case 'start': {  // 전체 시작
      if (!sess || sess.phase !== 'lobby') return { ok: false, error: '대기 중인 수업이 없습니다.' };
      sess.phase = 'running';
      sess.startAt = Date.now() + (num(s.countdownSec) || 5) * 1000;
      writeSession_(sess);
      log_('전체 시작', sess.code);
      return {};
    }
    case 'end': {    // 종료 + 결과 저장
      if (!sess || sess.phase === 'ended') return { ok: false, error: '진행 중인 수업이 없습니다.' };
      var wasRunning = sess.phase === 'running';
      sess.phase = 'ended'; sess.endAt = Date.now();
      writeSession_(sess);
      var saved = 0;
      if (wasRunning) saved = saveResults_(sess);
      log_('종료', sess.code + ' 결과 ' + saved + '명 저장');
      return { saved: saved };
    }
    case 'reopen': { // 종료 취소: 같은 코드로 다시 운동 중 (종료 후 REOPEN_MIN분 안)
      if (!sess || sess.phase !== 'ended' || !sess.startAt) return { ok: false, error: '이어서 할 수 있는 수업이 없습니다.' };
      if (Date.now() - sess.endAt > REOPEN_MIN * 60 * 1000) return { ok: false, error: '종료한 지 ' + REOPEN_MIN + '분이 지나 이어서 할 수 없어요. 새 수업을 열어 주세요.' };
      sess.phase = 'running'; sess.endAt = 0;
      writeSession_(sess);
      log_('종료 취소', sess.code);
      return {};
    }
    case 'kick': {   // 잘못 들어온 학생 빼기
      if (!sess) return { ok: false, error: '열린 수업이 없습니다.' };
      removeMember_(sess.code, normalizeSid(d.sid));
      return {};
    }
    case 'importRoster': {
      var parsed = parseRosterText(d.text);
      if (!parsed.rows.length) return { ok: false, error: '읽을 수 있는 학생이 없습니다. "학번 이름" 형식인지 확인하세요.' };
      writeRoster_(parsed.rows, !!d.replace);
      log_('명렬표', parsed.rows.length + '명 ' + (d.replace ? '교체' : '추가/수정'));
      return { imported: parsed.rows.length, bad: parsed.bad };
    }
    case 'saveSettings': {
      writeSettings_(d);
      return {};
    }
  }
  return { ok: false, error: '알 수 없는 작업: ' + a };
}

function pick_(v, allowed, def) { return allowed[v] ? v : (allowed[def] ? def : Object.keys(allowed)[0]); }
function clampGoal_(v, def) { var n = Math.floor(num(v)); if (!(n >= 1)) n = Math.floor(num(def)) || 30; return Math.min(n, 999); }
function num(v) { var n = Number(v); return isNaN(n) ? 0 : n; }

// 시트가 숫자 PIN의 앞자리 0을 지운 경우(예: 0420 → 420)도 허용
function pinMatch_(input, pin) {
  input = String(input === undefined || input === null ? '' : input).trim();
  pin = String(pin).trim();
  if (!input || !pin) return false;
  if (input === pin) return true;
  return /^\d+$/.test(input) && /^\d+$/.test(pin) && Number(input) === Number(pin);
}

// ---------------------------------------------------------------------
// 세션 (스크립트 속성에 저장 + 캐시에 사본 — 학생 요청이 잦아 캐시 먼저 읽음)
// ---------------------------------------------------------------------
function readSession_() {
  var cache = CacheService.getScriptCache();
  var raw = cache.get('session');
  if (!raw) {
    raw = PropertiesService.getScriptProperties().getProperty('session');
    if (raw) cache.put('session', raw, CACHE_SEC);
  }
  try { return raw ? JSON.parse(raw) : null; } catch (e) { return null; }
}

function writeSession_(sess) {
  var raw = JSON.stringify(sess);
  PropertiesService.getScriptProperties().setProperty('session', raw);
  CacheService.getScriptCache().put('session', raw, CACHE_SEC);
}

// 참가 학생 목록 (캐시 + 속성 백업)
function readMembers_(code) {
  var raw = CacheService.getScriptCache().get('mem_' + code)
    || PropertiesService.getScriptProperties().getProperty('mem_' + code);
  try { return raw ? JSON.parse(raw) : []; } catch (e) { return []; }
}
function writeMembers_(code, list) {
  var raw = JSON.stringify(list);
  CacheService.getScriptCache().put('mem_' + code, raw, CACHE_SEC);
  PropertiesService.getScriptProperties().setProperty('mem_' + code, raw);
}
function addMember_(code, who) {
  var lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    var list = readMembers_(code);
    if (list.some(function (m) { return m.sid === who.sid; })) return;
    list.push({ sid: who.sid, name: who.name });
    writeMembers_(code, list);
  } finally { lock.releaseLock(); }
}
function removeMember_(code, sid) {
  writeMembers_(code, readMembers_(code).filter(function (m) { return m.sid !== sid; }));
}

function readStatuses_(code, members) {
  if (!members.length) return {};
  var keys = members.map(function (m) { return 'st_' + code + '_' + m.sid; });
  var got = CacheService.getScriptCache().getAll(keys);
  var out = {};
  members.forEach(function (m) {
    var raw = got['st_' + code + '_' + m.sid];
    if (raw) { try { out[m.sid] = JSON.parse(raw); } catch (e) {} }
  });
  return out;
}

function board_() {
  var sess = readSession_();
  if (!sess) return { session: null, students: [], summary: { total: 0 } };
  var members = readMembers_(sess.code);
  var b = buildBoard(sess, members, readStatuses_(sess.code, members), Date.now());
  b.session = sess;
  return b;
}

function saveResults_(sess) {
  var b = buildBoard(sess, readMembers_(sess.code), readStatuses_(sess.code, readMembers_(sess.code)), Date.now());
  if (!b.students.length) return 0;
  var date = Utilities.formatDate(new Date(sess.startAt || Date.now()), 'Asia/Seoul', 'yyyy-MM-dd HH:mm');
  var rows = resultRows(sess, b, date);
  var sh = sheet_(SH.RESULT);
  // 종료 취소 후 다시 종료한 경우: 이 수업이 지난번에 쓴 행을 지우고 새로 기록 (중복 방지)
  if (sess.savedRow && sess.savedCount && sh.getLastRow() >= sess.savedRow + sess.savedCount - 1) {
    var codes = sh.getRange(sess.savedRow, 2, sess.savedCount, 1).getValues();
    if (codes.every(function (r) { return String(r[0]) === String(sess.code); })) sh.deleteRows(sess.savedRow, sess.savedCount);
  }
  var at = sh.getLastRow() + 1;
  sh.getRange(at, 1, rows.length, rows[0].length).setValues(rows);
  sess.savedRow = at; sess.savedCount = rows.length;
  writeSession_(sess);
  return rows.length;
}

// ---------------------------------------------------------------------
// 명렬표
// ---------------------------------------------------------------------
function findStudent_(sid) {
  var map = rosterMap_();
  var name = map[sid];
  if (!name) return null;
  var p = sidParts(sid);
  return { sid: sid, name: name, label: p.grade + '학년 ' + p.cls + '반 ' + p.no + '번' };
}

// 명렬표는 자주 읽으므로 캐시 (명렬표 바꾸면 캐시 지움)
function rosterMap_() {
  var cache = CacheService.getScriptCache();
  var raw = cache.get('roster');
  if (raw) { try { return JSON.parse(raw); } catch (e) {} }
  var sh = sheet_(SH.ROSTER), map = {};
  if (sh && sh.getLastRow() > 1) {
    sh.getRange(2, 1, sh.getLastRow() - 1, 5).getValues().forEach(function (r) {
      var sid = normalizeSid(r[0]);
      if (sid && r[4]) map[sid] = String(r[4]).trim();
    });
  }
  cache.put('roster', JSON.stringify(map), CACHE_SEC);
  return map;
}

function writeRoster_(rows, replace) {
  var sh = sheet_(SH.ROSTER);
  var existing = {};
  if (!replace && sh.getLastRow() > 1) {
    sh.getRange(2, 1, sh.getLastRow() - 1, 5).getValues().forEach(function (r) {
      var sid = normalizeSid(r[0]); if (sid) existing[sid] = String(r[4]);
    });
  }
  rows.forEach(function (r) { existing[r.sid] = r.name; });
  var all = Object.keys(existing).sort().map(function (sid) {
    var p = sidParts(sid); return [sid, p.grade, p.cls, p.no, existing[sid]];
  });
  if (sh.getLastRow() > 1) sh.getRange(2, 1, sh.getLastRow() - 1, 5).clearContent();
  sh.getRange('A:A').setNumberFormat('@');
  if (all.length) sh.getRange(2, 1, all.length, 5).setValues(all);
  CacheService.getScriptCache().remove('roster');
}

// ---------------------------------------------------------------------
// 시트
// ---------------------------------------------------------------------
function ss_() { return SpreadsheetApp.getActiveSpreadsheet(); }
function sheet_(name) { return ss_().getSheetByName(name); }

function ensureSetup_() {
  var ss = ss_();
  var mk = function (name, header, widths) {
    var sh = ss.getSheetByName(name);
    if (sh) return sh;
    sh = ss.insertSheet(name);
    sh.getRange(1, 1, 1, header.length).setValues([header]).setFontWeight('bold').setBackground('#e8f7ee');
    sh.setFrozenRows(1);
    (widths || []).forEach(function (w, i) { if (w) sh.setColumnWidth(i + 1, w); });
    return sh;
  };
  var setSh = mk(SH.SET, ['키', '항목', '값', '설명'], [130, 170, 260, 320]);
  var have = {};
  if (setSh.getLastRow() > 1) setSh.getRange(2, 1, setSh.getLastRow() - 1, 1).getValues().forEach(function (r) { have[r[0]] = true; });
  setSh.getRange('C:C').setNumberFormat('@');
  var add = SETTING_DEFS.filter(function (d) { return !have[d[0]]; }).map(function (d) { return [d[0], d[1], String(d[2]), d[3]]; });
  if (add.length) setSh.getRange(setSh.getLastRow() + 1, 1, add.length, 4).setValues(add);
  mk(SH.ROSTER, ['학번', '학년', '반', '번호', '이름'], [80, 50, 50, 50, 120]);
  mk(SH.RESULT, ['날짜', '수업코드', '학번', '이름', '운동', '난이도', '목표', '횟수', '달성', '달성까지(초)'], [130, 70, 70, 90, 80, 60, 50, 50, 50, 90]);
  mk(SH.LOG, ['시각', '작업', '내용'], [150, 120, 320]);
  var def = ss.getSheetByName('시트1') || ss.getSheetByName('Sheet1');
  if (def && def.getLastRow() === 0 && ss.getSheets().length > 1) ss.deleteSheet(def);
}

function readSettings_() {
  var cache = CacheService.getScriptCache();
  var raw = cache.get('settings');
  if (raw) { try { return JSON.parse(raw); } catch (e) {} }
  var s = {};
  SETTING_DEFS.forEach(function (d) { s[d[0]] = d[2]; });
  var sh = sheet_(SH.SET);
  if (sh && sh.getLastRow() > 1) {
    sh.getRange(2, 1, sh.getLastRow() - 1, 3).getValues().forEach(function (r) { if (r[0] !== '' && r[2] !== '') s[r[0]] = r[2]; });
  }
  s.pinMain = String(s.pinMain);
  s.defaultGoal = num(s.defaultGoal) || 30;
  cache.put('settings', JSON.stringify(s), 60);   // 시트에서 직접 고쳐도 1분 안에 반영
  return s;
}

function writeSettings_(upd) {
  var sh = sheet_(SH.SET);
  var rows = sh.getRange(2, 1, sh.getLastRow() - 1, 3).getValues();
  var allowed = {};
  SETTING_DEFS.forEach(function (d) { allowed[d[0]] = true; });
  rows.forEach(function (r, i) {
    if (allowed[r[0]] && upd[r[0]] !== undefined && upd[r[0]] !== null && String(upd[r[0]]) !== '') {
      sh.getRange(i + 2, 3).setValue(String(upd[r[0]]));
    }
  });
  CacheService.getScriptCache().remove('settings');
}

function publicSettings_(s) {
  return { title: s.title, studentUrl: s.studentUrl, defaultExercise: s.defaultExercise,
    defaultLevel: s.defaultLevel, defaultGoal: s.defaultGoal };
}

function log_(what, detail) {
  try {
    var sh = sheet_(SH.LOG);
    sh.appendRow([Utilities.formatDate(new Date(), 'Asia/Seoul', 'yyyy-MM-dd HH:mm:ss'), what, detail || '']);
  } catch (e) {}
}
