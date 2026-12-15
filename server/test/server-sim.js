// 가짜 구글 환경(시트·캐시·속성·잠금)에서 서버 전체 흐름 시험
// 실행: node motion-coach/server/test/server-sim.js
const fs = require('fs');
const path = require('path');
const vm = require('vm');

let fail = 0, pass = 0;
const check = (name, got, want) => {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  ok ? pass++ : fail++;
  if (!ok) console.log(`❌ ${name}: ${JSON.stringify(got)} (기대 ${JSON.stringify(want)})`);
  else console.log(`✅ ${name}`);
};

// ---------- 가짜 구글 서비스 ----------
let NOW = Date.UTC(2026, 11, 16, 1, 0, 0);
const { createGas } = require('./fake-gas');
const G = createGas({ now: () => NOW });
const { ctx, sheets, props, stats, post } = G;
let cacheGets = 0;
const admin = (action, data, pin = '1234') => ctx.api({ pin, action, data });
const tick = (sec) => { NOW += sec * 1000; };

// ---------- 시나리오 ----------
check('시트 4개 생성', Object.keys(sheets).sort(), ['기록', '로그', '명렬표', '설정'].sort());

check('PIN 틀림', admin('board', {}, '9999').badPin, true);

// 명렬표 (가짜 이름)
const r1 = admin('importRoster', { text: '학번\t이름\n20301\t가나다\n20302\t라마바\n20303\t사아자\n2 3 4 차카타\n999\t잘못\n20301\t중복', replace: true });
check('명렬표 4명 올림 (머리글 무시, 학년 반 번호 형식 지원)', r1.imported, 4);
check('명렬표 오류 줄 번호', r1.bad, [6, 7]);
check('명렬표 시트 저장', sheets['명렬표'].getRange(2, 1, 4, 5).getValues().map((r) => r[0] + r[4]), ['20301가나다', '20302라마바', '20303사아자', '20304차카타']);

// 관리용 POST(PIN 포함)도 동작
check('관리 POST로 board 조회', post({ pin: '1234', action: 'board' }).ok, true);

// 수업 열기 전 학생 접속
check('수업 없음 → 코드 오류', post({ action: 'lookup', code: '1111', sid: '20301' }).badCode, true);

const o = admin('open', { exercise: 'squat', level: 'normal', goal: 10 });
const code = o.board.session.code;
check('수업 열기 → 대기', o.board.session.phase, 'lobby');
check('수업 코드 4자리', /^\d{4}$/.test(code), true);

check('틀린 코드', post({ action: 'lookup', code: '0000', sid: '20301' }).badCode, true);
check('학번 형식 오류', post({ action: 'lookup', code, sid: '123' }).ok, false);
check('없는 학번', post({ action: 'lookup', code, sid: '20399' }).error.includes('명렬표'), true);
const lk = post({ action: 'lookup', code, sid: '2-03-01' });
check('학번 조회 → 이름·반 표시', [lk.student.name, lk.student.label], ['가나다', '2학년 3반 1번']);

['20301', '20302', '20303'].forEach((sid) => post({ action: 'join', code, sid }));
post({ action: 'join', code, sid: '20301' });   // 두 번 접속해도 1명
let b = admin('board').board;
check('참가 3명 (중복 없음)', b.students.map((s) => s.sid), ['20301', '20302', '20303']);
check('접속만 함 → 신호 없음(⚫)', b.students.map((s) => s.light), ['off', 'off', 'off']);

// 학생 상태 보내기: 1·2번 준비 완료, 3번 이름 확인 중
const beat = (sid, d) => post({ action: 'beat', code, sid, ...d });
beat('20301', { ready: true }); beat('20302', { ready: true }); beat('20303', {});
b = admin('board').board;
check('준비 완료 / 확인 중', b.students.map((s) => s.light), ['ready', 'ready', 'wait']);
check('요약: 준비 2명', b.summary.ready, 2);

// 운동·목표 바꾸기
admin('config', { exercise: 'pushup', goal: 20 });
check('대기 중 운동·목표 변경', [admin('board').board.session.exercise, admin('board').board.session.goal], ['pushup', 20]);

// 전체 시작
const st = admin('start');
const startAt = st.board.session.startAt;
check('전체 시작 → 5초 뒤 출발 시각', startAt - NOW, 5000);
check('학생 응답에 시작 정보', [beat('20301', { ready: true }).session.phase, beat('20301', { ready: true }).session.startAt], ['running', startAt]);
check('진행 중 운동 변경은 무시, 목표는 변경', (admin('config', { exercise: 'squat', goal: 10 }), [admin('board').board.session.exercise, admin('board').board.session.goal]), ['pushup', 10]);

tick(6);   // 출발 1초 뒤
beat('20301', { ready: true, started: true, startedAt: startAt, count: 2, lastRepAt: NOW - 500 });
beat('20302', { ready: true, started: true, startedAt: startAt, count: 0 });
beat('20303', { ready: true, started: true, startedAt: startAt, count: 0, hidden: true });
b = admin('board').board;
check('운동 중 🟢 / 막 시작 🟢 / 다른 앱 🔴', b.students.map((s) => s.light), ['green', 'green', 'red']);
check('다른 앱 사유', b.students[2].reason, '다른 화면으로 나감');

tick(11);  // 2번은 11초째 카운트 없음
beat('20301', { started: true, startedAt: startAt, count: 6, lastRepAt: NOW - 300 });
beat('20302', { started: true, startedAt: startAt, count: 0 });
beat('20303', { started: true, startedAt: startAt, count: 1, lastRepAt: NOW - 1000, away: true });
b = admin('board').board;
check('10초 멈춤 🟡, 화면에서 막 사라짐은 아직 🟢', b.students.map((s) => s.light), ['green', 'yellow', 'green']);
tick(6);
beat('20303', { started: true, startedAt: startAt, count: 1, lastRepAt: NOW - 7000, away: true });
beat('20301', { started: true, startedAt: startAt, count: 7, lastRepAt: NOW });
beat('20302', { started: true, startedAt: startAt, count: 0 });
b = admin('board').board;
check('5초 넘게 화면에서 사라짐 🔴', b.students[2].light, 'red');
check('사라짐 사유', b.students[2].reason, '화면에서 사라짐');
tick(14);
beat('20301', { started: true, startedAt: startAt, count: 10, lastRepAt: NOW });
beat('20302', { started: true, startedAt: startAt, count: 0 });
b = admin('board').board;
check('목표 달성 🏁 / 30초 멈춤 🔴 / 3번 신호 끊김 ⚫', b.students.map((s) => s.light), ['done', 'red', 'off']);
check('달성률', b.students.map((s) => s.pct), [100, 0, 10]);
check('카운트가 줄어든 신호는 무시', (beat('20301', { started: true, count: 4 }), admin('board').board.students[0].count), 10);

// 다른 앱으로 나간 뒤 신호가 끊겨도 ⚫가 아니라 🔴
beat('20302', { started: true, startedAt: startAt, count: 0, hidden: true });
tick(13);
check('다른 앱으로 나가 신호 끊김 → 🔴', admin('board').board.students[1].light, 'red');
beat('20301', { started: true, startedAt: startAt, count: 10, lastRepAt: NOW });

// 잘못 들어온 학생 빼기
admin('kick', { sid: '20303' });
check('학생 빼기', admin('board').board.students.length, 2);

// 종료 → 결과 저장
const e = admin('end');
check('종료 → 결과 2명 저장', e.saved, 2);
const rows = sheets['기록'].getRange(2, 1, 2, 10).getValues();
check('결과 행 (학번·이름·운동·목표·횟수·달성·초)', rows.map((r) => [r[2], r[3], r[4], r[6], r[7], r[8], r[9]]),
  [['20301', '가나다', '팔굽혀펴기', 10, 10, 'O', 32], ['20302', '라마바', '팔굽혀펴기', 10, 0, '', '']]);
check('종료 후 학생 응답 phase', beat('20301', {}).session.phase, 'ended');
check('두 번 종료 방지', admin('end').ok, false);
// 종료 후 오래 지나 신호가 없어도 '끊김'이 아니라 최종 기록으로 표시
{
  const L = ctx;
  const ended = { phase: 'ended', goal: 10 };
  check('종료 후 미달성 → end(끊김 아님)', L.computeLight({ count: 7, at: 0 }, ended, 999999).light, 'end');
  check('종료 후 달성 → done', L.computeLight({ count: 10, at: 0 }, ended, 999999).light, 'done');
}

// 다시 들어오면 서버가 기억하는 개수부터
{
  const j = post({ action: 'join', code, sid: '20301' });
  check('재접속 → 이전 개수·시작 여부 돌려줌', [j.prev.count, j.prev.started], [10, true]);
}
// 종료 취소 → 같은 코드로 다시 운동 중, 다시 종료해도 기록 중복 없음
tick(60);
check('종료 취소', admin('reopen').board.session.phase, 'running');
check('종료 취소 후 학생도 운동 중', beat('20301', { started: true, count: 12, lastRepAt: NOW }).session.phase, 'running');
check('다시 종료 → 2명', admin('end').saved, 2);
check('기록 중복 없음(2행 그대로)', sheets['기록'].getLastRow(), 3);
check('최신 개수로 다시 기록', sheets['기록'].getRange(2, 8, 1, 1).getValues()[0][0], 12);
tick(11 * 60);
check('10분 지나면 종료 취소 불가', admin('reopen').ok, false);

// 앱에서 나감 표시
{
  const L = ctx, lobby = { phase: 'lobby', goal: 10 }, run = { phase: 'running', goal: 10, startAt: 1 };
  check('대기 중 다른 화면 → ⚫ 앱에서 나감', [L.computeLight({ ready: true, hidden: true, at: 1000 }, lobby, 2000).light, L.computeLight({ ready: true, hidden: true, at: 1000 }, lobby, 2000).reason], ['off', '앱에서 나감']);
  check('대기 중 앱 닫음 → ⚫', L.computeLight({ ready: true, left: true, at: 1000 }, lobby, 2000).light, 'off');
  check('운동 중 앱 닫음 → 🔴', L.computeLight({ started: true, left: true, at: 1000, lastRepAt: 1000 }, run, 2000).light, 'red');
  check('운동 중 앱 닫고 끊김 → 🔴 유지', L.computeLight({ started: true, left: true, at: 1000 }, run, 60000).light, 'red');
  check('다시 돌아옴 → 정상', L.computeLight({ ready: true, at: 1000 }, lobby, 2000).light, 'ready');
}

// 새 수업 → 새 코드, 이전 코드로는 접속 불가
const o2 = admin('open', { goal: 15 });
check('새 수업 코드 다름', o2.board.session.code !== code, true);
check('이전 코드로 접속 불가', post({ action: 'beat', code, sid: '20301' }).badCode, true);
check('새 수업 참가자 0명', o2.board.students.length, 0);
check('지난 참가자 목록 속성 정리', props['mem_' + code], undefined);

// 진행 중 새 수업 열기 방지
admin('start');
check('진행 중엔 새 수업 못 엶', admin('open', {}).ok, false);

// 설정 저장
admin('saveSettings', { studentUrl: 'https://example.github.io/motion-coach/', pinMain: '' });
check('설정 저장 (빈 값은 무시)', [ctx.readSettings_().studentUrl, ctx.readSettings_().pinMain], ['https://example.github.io/motion-coach/', '1234']);

// 부하: 학생 30명이 2.5초마다 신호 → 요청당 캐시 읽기 수
admin('end'); const o3 = admin('open', { goal: 30 }); const c3 = o3.board.session.code;
let text = ''; for (let i = 1; i <= 30; i++) text += `1${String(Math.ceil(i / 30)).padStart(2, '0')}${String(i).padStart(2, '0')}\t학생${i}\n`;
admin('importRoster', { text, replace: false });
for (let i = 1; i <= 30; i++) post({ action: 'join', code: c3, sid: `101${String(i).padStart(2, '0')}` });
stats.cacheGets = 0;
for (let i = 1; i <= 30; i++) post({ action: 'beat', code: c3, sid: `101${String(i).padStart(2, '0')}`, ready: true });
check('신호 1번당 캐시 읽기 2회 이하 (세션+자기 상태)', stats.cacheGets / 30 <= 2, true);
check('30명 현황판', admin('board').board.summary.ready, 30);

console.log(`\n${pass}개 통과, ${fail}개 실패`);
process.exit(fail ? 1 : 0);
