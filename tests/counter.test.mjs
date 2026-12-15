// 실행: node tests/counter.test.mjs
import { RepCounter, EXERCISES, jointAngle, combineSides } from '../counter.js';

let fail = 0;
const check = (name, got, want) => {
  const ok = got === want;
  if (!ok) fail++;
  console.log(`${ok ? '✅' : '❌'} ${name}: ${got} (기대 ${want})`);
};

// 가상 동작: top→bottom→top 을 reps번 (30fps).
// auxDrop: 같은 모양으로 몸 높이 비율이 얼마나 내려가는지 (서 있을 때 0.95 기준)
function simulate(counter, { top, bottom, reps, periodMs = 1600, noise = 0, auxDrop = null, auxNoise = 0, holdMs = 500, spikes = 0 }) {
  let t = 0; const dt = 33; const ev = [];
  const feed = (shape) => {
    let a = top - (top - bottom) * shape + (noise ? (Math.random() * 2 - 1) * noise : 0);
    if (spikes && Math.random() < spikes) a -= 60;     // 한 프레임 튐
    const x = auxDrop == null ? null : 0.95 - auxDrop * shape + (auxNoise ? (Math.random() * 2 - 1) * auxNoise : 0);
    const e = counter.update(a, t, x); if (e) ev.push(e); t += dt;
  };
  for (let i = 0; i < holdMs / dt; i++) feed(0);
  for (let r = 0; r < reps; r++) {
    const n = Math.round(periodMs / dt);
    for (let s = 0; s < n; s++) feed(0.5 - 0.5 * Math.cos((s / n) * 2 * Math.PI));
  }
  for (let i = 0; i < holdMs / dt; i++) feed(0);
  return {
    reps: ev.filter((e) => e.type === 'rep').length,
    shallow: ev.filter((e) => e.type === 'shallow').length,
    auxShallow: ev.filter((e) => e.type === 'shallow' && e.reason === 'aux').length,
  };
}

const mk = (ex, lv) => {
  const e = EXERCISES[ex];
  return new RepCounter({ initialTop: e.initialTop, ...e.levels[lv] });
};

console.log('— 정상 동작은 잘 세는가 —');
for (const lv of ['easy', 'normal', 'strict']) {
  check(`깊은 스쿼트 10회 / ${lv}`, simulate(mk('squat', lv), { top: 172, bottom: 80, reps: 10, auxDrop: 0.45 }).reps, 10);
}
check('얕은(하프) 스쿼트 / easy 인정', simulate(mk('squat', 'easy'), { top: 172, bottom: 125, reps: 8, auxDrop: 0.15 }).reps, 8);
check('팔 덜 펴지는 팔굽혀펴기 / normal', simulate(mk('pushup', 'normal'), { top: 148, bottom: 88, reps: 10, auxDrop: 0.35 }).reps, 10);
check('빠른 스쿼트 0.8초/회', simulate(mk('squat', 'normal'), { top: 172, bottom: 85, reps: 15, periodMs: 800, auxDrop: 0.4 }).reps, 15);
let tot = 0;
for (let k = 0; k < 20; k++) tot += simulate(mk('squat', 'normal'), { top: 172, bottom: 85, reps: 10, noise: 6, auxDrop: 0.4, auxNoise: 0.02 }).reps;
check('떨림 있는 스쿼트, 20세트 평균', Math.round(tot / 20), 10);

console.log('\n— 선생님 테스트에서 나온 오작동 상황 —');
// ① 몸을 정면↔비스듬히 돌리기: 3D 각도는 거의 그대로 (떨림만 있음)
check('① 몸 돌리기 (3D 각도 유지) → 0회', simulate(mk('squat', 'normal'), { top: 172, bottom: 165, reps: 10, noise: 6, auxDrop: 0.02 }).reps, 0);
// ② 걷듯이 무릎만 살짝: 각도는 꽤 굽어 보여도 엉덩이는 거의 안 내려감
for (const lv of ['easy', 'normal', 'strict']) {
  check(`② 무릎만 까딱 (엉덩이 그대로) / ${lv} → 0회`, simulate(mk('squat', lv), { top: 172, bottom: 100, reps: 10, periodMs: 700, auxDrop: 0.03 }).reps, 0);
}
const w = simulate(mk('squat', 'normal'), { top: 172, bottom: 100, reps: 6, auxDrop: 0.03 });
check('② 무릎만 까딱 → "엉덩이를 더 내려요" 안내', w.auxShallow, 6);
// ③ 인식 순간 튐(프레임 3%에서 각도 60° 튐), 가만히 서 있음
tot = 0;
for (let k = 0; k < 20; k++) tot += simulate(mk('squat', 'easy'), { top: 172, bottom: 172, reps: 10, spikes: 0.03, noise: 4, auxDrop: 0 }).reps;
check('③ 순간 튐 + 가만히 서 있기, 20세트 합계 → 0회', tot, 0);
// ④ 엄격: 하프 스쿼트는 불인정
check('④ 하프 스쿼트 / strict → 0회', simulate(mk('squat', 'strict'), { top: 172, bottom: 125, reps: 8, auxDrop: 0.15 }).reps, 0);

// ⑤ 한 발 들고 무릎 굽히기 (2026-12-15 실측: 든 다리 70°, 딛은 다리 160°)
{
  const c = mk('squat', 'easy'); let t = 0; let reps = 0;
  for (let r = 0; r < 10; r++) for (let s = 0; s < 45; s++) {
    const sh = 0.5 - 0.5 * Math.cos((s / 45) * 2 * Math.PI);
    const per = {
      L: { angle: 168 - 98 * sh, aux: 0.95 - 0.35 * sh, w: 1 },   // 든 다리: 크게 굽고 발목이 올라감
      R: { angle: 168 - 8 * sh, aux: 0.95 - 0.02 * sh, w: 1 },    // 딛은 다리: 거의 그대로
    };
    const m = combineSides(per, EXERCISES.squat.combine);
    if (c.update(m.angle, (t += 33), m.aux)?.type === 'rep') reps++;
  }
  check('⑤ 한 발 들고 무릎 굽히기 / easy → 0회', reps, 0);
}

// ⑥ 한 발 들기 중 모델이 딛은 다리까지 굽었다고 잘못 추정 (12/15 3차 기록 7~10초: 두 무릎 82°)
//    → 화면 속 엉덩이 높이(몸통 단위)는 거의 그대로라서 세지 않아야 함
{
  const c = mk('squat', 'normal'); let t = 0; let reps = 0;
  for (let i = 0; i < 15; i++) c.update(168, (t += 83), -3.0);           // 서 있기 (12fps)
  for (let r = 0; r < 6; r++) for (let s = 0; s < 24; s++) {
    const sh = 0.5 - 0.5 * Math.cos((s / 24) * 2 * Math.PI);
    const e = c.update(168 - 86 * sh, (t += 83), -3.0 - 0.04 * sh);     // 무릎각은 깊게, 엉덩이는 0.04만
    if (e?.type === 'rep') reps++;
  }
  check('⑥ 다리 잘못 추정 + 엉덩이 그대로 → 0회', reps, 0);
  // 같은 조건에서 진짜 스쿼트(엉덩이가 몸통 0.6만큼 내려감)는 세야 함
  const c2 = mk('squat', 'normal'); t = 0; reps = 0;
  for (let i = 0; i < 15; i++) c2.update(168, (t += 83), -3.0);
  for (let r = 0; r < 6; r++) for (let s = 0; s < 24; s++) {
    const sh = 0.5 - 0.5 * Math.cos((s / 24) * 2 * Math.PI);
    if (c2.update(168 - 86 * sh, (t += 83), -3.0 - 0.6 * sh)?.type === 'rep') reps++;
  }
  check('⑥ 진짜 스쿼트 (엉덩이 0.6 하강, 12fps) → 6회', reps, 6);
}

// ⑦ '앉음'에 갇힘 (12/15 5차 기록): 걸어 들어올 때 높이 기준이 잘못 잡힌 뒤 진짜 스쿼트를 못 셈
for (const [name, garbageConfident] of [['흐린 인식', false], ['선명하게 잘못 잡힘 → 자동 복구', true]]) {
  const c = mk('squat', 'normal'); let t = 0; let reps = 0;
  // 걸어 들어오기: 무릎은 깊게 굽어 보이고(오인식) 엉덩이 값은 엉뚱하게 높음
  for (let i = 0; i < 12; i++) c.update(i < 6 ? 170 : 100, (t += 83), -0.9, garbageConfident);
  for (let i = 0; i < 12; i++) c.update(165, (t += 83), -0.95, garbageConfident);
  // 이제 제자리에 서서(진짜 높이 -1.3) 스쿼트 5회
  for (let i = 0; i < 24; i++) c.update(165, (t += 83), -1.3, true);
  for (let r = 0; r < 5; r++) for (let s = 0; s < 30; s++) {
    const sh = 0.5 - 0.5 * Math.cos((s / 30) * 2 * Math.PI);
    if (c.update(165 - 90 * sh, (t += 83), -1.3 - 0.5 * sh, true)?.type === 'rep') reps++;
  }
  check(`⑦ 기준 오염 후 스쿼트 5회 (${name})`, reps, 5);
}

console.log('\n— 3D 각도 —');
// 무릎 90° 굽힌 다리를 z축(몸 돌리기)으로 회전해도 각도 동일
const leg = [{ x: 0, y: 0, z: 0 }, { x: 0.4, y: 0, z: 0 }, { x: 0.4, y: 0.4, z: 0 }];
const rot = (p, th) => ({ x: p.x * Math.cos(th) - p.z * Math.sin(th), y: p.y, z: p.x * Math.sin(th) + p.z * Math.cos(th) });
const angles = [0, 30, 60].map((d) => Math.round(jointAngle(...leg.map((p) => rot(p, (d * Math.PI) / 180)))));
check('몸을 0°/30°/60° 돌려도 무릎 각도 동일', angles.join(','), '90,90,90');

console.log(fail ? `\n${fail}개 실패` : '\n모두 통과');
process.exit(fail ? 1 : 0);
