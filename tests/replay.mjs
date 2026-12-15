// 실측 기록 재생: node tests/replay.mjs tests/logs/파일.json
// 기록된 관절 각도를 판정 로직에 다시 넣어 '몇 번, 언제' 세는지 확인
import fs from 'fs';
import { RepCounter, EXERCISES, combineSides, VIS_GATE, HipScale } from '../counter.js';

const file = process.argv[2];
const log = JSON.parse(fs.readFileSync(file, 'utf8'));
const ex = EXERCISES[log.exercise];
const lv = ex.levels[log.level];

function run(label, pick, gate = (f) => f.a != null) {
  const c = new RepCounter({ initialTop: ex.initialTop, ...lv });
  run.c = c;
  const reps = [], shallow = [];
  for (const f of log.frames) {
    if (f.lost || !gate(f)) continue;
    const { angle, aux, confident = true } = pick(f, c);
    const e = c.update(angle, f.t, aux, confident);
    if (e?.type === 'rep') reps.push((f.t / 1000).toFixed(1));
    if (e?.type === 'shallow') shallow.push(`${(f.t / 1000).toFixed(1)}(${e.reason})`);
  }
  console.log(`\n[${label}] ${reps.length}회`);
  console.log('  카운트 시점(초):', reps.join(', ') || '-');
  console.log('  격려 메시지   :', shallow.join(', ') || '-');
  return reps.map(Number);
}

const hasSideAux = log.frames.some((f) => f.xL != null);
const hasHip = log.frames.some((f) => f.hy != null);
const old = hasHip ? [] : run('예전 판정: 좌우 평균', (f) => ({ angle: f.a, aux: f.x }));
const hipScale = new HipScale();
const neu = hasHip ? run('새 판정: 덜 굽은 쪽 + 화면 속 엉덩이 높이', (f, c) => {
  const per = { L: { angle: f.aL, aux: f.xL, w: f.wL }, R: { angle: f.aR, aux: f.xR, w: f.wR } };
  const r = combineSides(per, 'straighter');
  const confident = Math.max(f.vL, f.vR) >= 0.6;
  const a = c.smoothed;   // 학습 조건은 앱과 동일: 서 있음 + 무릎 펴짐 + 선명
  hipScale.update(f.tor, f.hy, confident && c.state === 'up' && a != null && a > c.upAt);
  return { angle: r.angle, aux: ex.auxMode === 'hipImage' ? hipScale.aux(f.hy) : r.aux, confident };
}, (f) => f.vL != null && Math.max(f.vL, f.vR) >= VIS_GATE) : run(`새 판정: 덜 굽은 쪽${hasSideAux ? ' + 딛은 발 높이' : ' (높이 확인은 기록에 좌우값이 없어 각도만)'}`, (f) => {
  const per = { L: { angle: f.aL, aux: f.xL ?? f.x, w: f.wL }, R: { angle: f.aR, aux: f.xR ?? f.x, w: f.wR } };
  const r = combineSides(per, 'straighter');
  return { angle: r.angle, aux: hasSideAux ? r.aux : null };
}, (f) => f.vL != null && Math.max(f.vL, f.vR) >= VIS_GATE);

// 구간별 정리 (선생님 기록 분석에서 확인한 실제 동작)
const SEGMENTS = process.argv[3] ? JSON.parse(process.argv[3]) : null;
if (SEGMENTS) {
  console.log('\n구간별 비교');
  for (const [from, to, name, want] of SEGMENTS) {
    const n = (arr) => arr.filter((t) => t >= from && t <= to).length;
    console.log(`  ${String(from).padStart(4)}~${String(to).padEnd(4)}s ${name.padEnd(14)} 예전 ${n(old)}회 → 새 ${n(neu)}회  (정답 ${want})`);
  }
}
