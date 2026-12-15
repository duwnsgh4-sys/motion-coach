// =====================================================================
// 모션 코치 본부 — 순수 계산 로직 (시트·캐시와 무관 → node에서 테스트 가능)
// =====================================================================

// 경고등 기준 (초)
var LIGHT = {
  IDLE_YELLOW: 10,   // 이 시간 넘게 카운트 없음 → 🟡
  IDLE_RED: 30,      // 이 시간 넘게 카운트 없음 → 🔴
  AWAY_RED: 5,       // 화면에서 사람이 사라진 지 이만큼 → 🔴
  OFFLINE: 12        // 이 시간 넘게 신호 없음 → ⚫ 연결 끊김
};
var REOPEN_MIN = 10;   // 종료 후 이 시간(분) 안에는 '종료 취소'로 같은 수업 이어하기

var EXERCISE_NAMES = { squat: '스쿼트', pushup: '팔굽혀펴기' };
var LEVEL_NAMES = { easy: '쉬움', normal: '보통', strict: '엄격' };

// 학번 정리: 숫자만, 5자리 (학년1 + 반2 + 번호2)
function normalizeSid(v) {
  var s = String(v === undefined || v === null ? '' : v).replace(/[^0-9]/g, '');
  return /^\d{5}$/.test(s) ? s : '';
}

function sidParts(sid) {
  return { grade: +sid.charAt(0), cls: +sid.substr(1, 2), no: +sid.substr(3, 2) };
}

// 명렬표 붙여넣기 해석: 한 줄에 '학번 이름' (탭/쉼표/공백 구분)
// 또는 '학년 반 번호 이름'
function parseRosterText(text) {
  var out = [], bad = [], seen = {};
  String(text || '').split(/\r?\n/).forEach(function (line, i) {
    var t = line.trim();
    if (!t) return;
    var parts = t.split(/[\t,]+|\s{1,}/).map(function (x) { return x.trim(); }).filter(String);
    var sid = '', name = '';
    if (parts.length >= 2 && normalizeSid(parts[0])) { sid = normalizeSid(parts[0]); name = parts.slice(1).join(' '); }
    else if (parts.length >= 4 && /^\d+$/.test(parts[0]) && /^\d+$/.test(parts[1]) && /^\d+$/.test(parts[2])) {
      sid = makeSid(parts[0], parts[1], parts[2]); name = parts.slice(3).join(' ');
    }
    if (!sid || !name) { if (!/학번|이름|성명/.test(t)) bad.push(i + 1); return; }
    if (seen[sid]) { bad.push(i + 1); return; }
    seen[sid] = 1;
    out.push({ sid: sid, name: name });
  });
  return { rows: out, bad: bad };
}

function makeSid(grade, cls, no) {
  grade = +grade; cls = +cls; no = +no;
  if (!(grade >= 1 && grade <= 9 && cls >= 1 && cls <= 99 && no >= 1 && no <= 99)) return '';
  return String(grade) + ('0' + cls).slice(-2) + ('0' + no).slice(-2);
}

// 세션 코드: 4자리 숫자
function newCode(rand) {
  rand = rand || Math.random;
  return String(1000 + Math.floor(rand() * 9000));
}

// 학생 한 명의 경고등 계산
// st: 학생이 보낸 마지막 상태, sess: 세션, now: 서버 시각(ms)
// 반환: { light: 'off'|'wait'|'ready'|'green'|'yellow'|'red'|'done', reason }
function computeLight(st, sess, now) {
  if (!st) return { light: 'off', reason: '접속 안 함' };
  var goal = +sess.goal || 0;
  // 종료 후에는 태블릿 신호가 끊기는 게 정상 → 최종 기록만 표시
  if (sess.phase === 'ended') {
    if (goal && st.count >= goal) return { light: 'done', reason: '목표 달성' };
    return { light: 'end', reason: '종료' };
  }
  var since = function (t) { return t ? (now - t) / 1000 : Infinity; };
  if (since(st.at) > LIGHT.OFFLINE) {
    // 다른 앱으로 나가면 태블릿이 신호를 못 보냄 → 끊김이 아니라 경고로 표시
    if ((st.hidden || st.left) && sess.phase === 'running') return { light: 'red', reason: '앱에서 나감' };
    return { light: 'off', reason: st.left ? '앱에서 나감' : '연결 끊김' };
  }
  // 앱을 닫았거나 다른 화면으로 감
  var gone = st.left || st.hidden;
  if (gone && (sess.phase !== 'running' || !st.started)) return { light: 'off', reason: '앱에서 나감' };
  if (goal && st.count >= goal) return { light: 'done', reason: '목표 달성' };

  if (sess.phase !== 'running' || !st.started) {
    return st.ready ? { light: 'ready', reason: '준비 완료' } : { light: 'wait', reason: '이름 확인 중' };
  }
  if (st.left) return { light: 'red', reason: '앱에서 나감' };
  if (st.hidden) return { light: 'red', reason: '다른 화면으로 나감' };
  if (st.awaySince && since(st.awaySince) >= LIGHT.AWAY_RED) return { light: 'red', reason: '화면에서 사라짐' };
  // 마지막 카운트(없으면 시작 시각)부터 경과
  var ref = Math.max(st.lastRepAt || 0, st.startedAt || sess.startAt || 0);
  var idle = since(ref);
  if (idle >= LIGHT.IDLE_RED) return { light: 'red', reason: Math.floor(idle) + '초째 멈춤' };
  if (idle >= LIGHT.IDLE_YELLOW) return { light: 'yellow', reason: Math.floor(idle) + '초째 멈춤' };
  return { light: 'green', reason: '운동 중' };
}

// 현황판 데이터 조립
function buildBoard(sess, members, statuses, now) {
  var list = (members || []).map(function (m) {
    var st = statuses[m.sid] || null;
    var l = computeLight(st, sess, now);
    var count = st ? (+st.count || 0) : 0;
    return {
      sid: m.sid, name: m.name, count: count,
      pct: sess.goal ? Math.min(100, Math.round(count / sess.goal * 100)) : 0,
      light: l.light, reason: l.reason,
      doneAt: st && st.doneAt ? st.doneAt : null
    };
  });
  list.sort(function (a, b) { return a.sid < b.sid ? -1 : a.sid > b.sid ? 1 : 0; });
  var sum = { total: list.length, done: 0, red: 0, yellow: 0, off: 0, ready: 0, count: 0 };
  list.forEach(function (x) {
    sum.count += x.count;
    if (x.light === 'done') sum.done++;
    else if (x.light === 'red') sum.red++;
    else if (x.light === 'yellow') sum.yellow++;
    else if (x.light === 'off') sum.off++;
    else if (x.light === 'ready') sum.ready++;
  });
  return { students: list, summary: sum };
}

// 학생이 보낸 상태를 서버 기준으로 정리 (클라이언트 시각 → 서버 시각 보정은 학생 앱이 함)
function cleanStatus(d, prev, now) {
  prev = prev || {};
  var count = Math.max(0, Math.min(9999, Math.floor(+d.count || 0)));
  var st = {
    count: Math.max(count, prev.count || 0),         // 새로고침 등으로 줄어들지 않게
    ready: !!d.ready,
    started: !!d.started || !!prev.started,            // 한 번 시작했으면 유지 (재접속 때 이어하기용)
    startedAt: +d.startedAt || prev.startedAt || 0,
    lastRepAt: +d.lastRepAt || prev.lastRepAt || 0,
    awaySince: d.away ? (prev.awaySince || now) : 0,
    hidden: !!d.hidden,
    left: !!d.left,                                  // 앱 닫기·코드 화면으로 나감 (다음 신호가 오면 풀림)
    doneAt: prev.doneAt || 0,
    at: now
  };
  // 시각 값이 서버 시각보다 미래면 서버 시각으로
  ['startedAt', 'lastRepAt'].forEach(function (k) { if (st[k] > now) st[k] = now; });
  return st;
}

// 결과 기록 행
function resultRows(sess, board, dateStr) {
  return board.students.map(function (s) {
    var secs = s.doneAt && sess.startAt ? Math.round((s.doneAt - sess.startAt) / 1000) : '';
    return [dateStr, sess.code, s.sid, s.name, EXERCISE_NAMES[sess.exercise] || sess.exercise,
      LEVEL_NAMES[sess.level] || sess.level, sess.goal, s.count,
      sess.goal && s.count >= sess.goal ? 'O' : '', secs];
  });
}

if (typeof module !== 'undefined') {
  module.exports = { LIGHT: LIGHT, normalizeSid: normalizeSid, sidParts: sidParts, parseRosterText: parseRosterText,
    makeSid: makeSid, newCode: newCode, computeLight: computeLight, buildBoard: buildBoard,
    cleanStatus: cleanStatus, resultRows: resultRows, EXERCISE_NAMES: EXERCISE_NAMES, LEVEL_NAMES: LEVEL_NAMES };
}
