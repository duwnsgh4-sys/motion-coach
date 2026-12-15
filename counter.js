// 반복 횟수 세기 로직 (화면·카메라와 분리된 순수 로직 → 단독 테스트 가능)
//
// 판정 원칙 (v2)
//  1) 각도는 화면 평면이 아니라 3D 좌표로 계산 → 몸을 돌려도 각도가 변하지 않음
//  2) 이중 확인: 관절 각도(무릎/팔꿈치) + 몸 높이(엉덩이/어깨가 실제로 내려갔는지)
//  3) 학생별 기준: '그 학생의 편 자세'에서 얼마나 굽혔는지로 판정 (고정 각도 X)
//  4) 확실할 때만: 내려간 자세가 잠깐(dwell) 유지돼야 인정, 판정선 간격 최소 15°

export const EXERCISES = {
  squat: {
    name: '스쿼트',
    jointName: '무릎',
    auxName: '엉덩이',
    // 각도: [엉덩이, 무릎, 발목]
    sides: { L: [23, 25, 27], R: [24, 26, 28] },
    // 높이: 발목→엉덩이 세로 거리 / 다리 길이  (서 있으면 ≈1, 앉으면 작아짐)
    aux: { L: [23, 25, 27], R: [24, 26, 28] },
    // 'straighter': 덜 굽은 쪽 무릎 + 바닥 딛은 발 기준 높이 → 두 다리가 다 굽어야 인정
    //   (한 발 들고 무릎만 굽히기 방지 — 2026-12-15 실측 기록에서 확인된 오작동)
    combine: 'straighter',
    asymMsg: '양발로 서서 해요 🦶🦶',
    // 높이 확인은 '화면 속 엉덩이 위치'로 (단위: 몸통 길이)
    //   한 발을 들면 가려진 다리를 모델이 굽었다고 잘못 짐작하는 일이 있어(12/15 실측)
    //   다리 추정값 대신 잘 보이는 엉덩이·어깨의 실제 위치를 사용
    auxMode: 'hipImage',
    initialTop: 170,
    levels: {
      // hipUpTol: 엉덩이가 선 자세에서 이만큼(몸통 단위) 안까지 올라오면 무릎이 덜 펴져도 '일어남' 인정
      //   (연속 스쿼트에서 무릎 125°까지만 펴고 다시 앉는 경우 — 12/15 6차 기록). 엄격은 끝까지 펴야 함
      easy:   { depth: 35, tol: 18, auxDepth: 0.12, hipUpTol: 0.20 },
      normal: { depth: 45, tol: 18, auxDepth: 0.20, hipUpTol: 0.15 },
      strict: { depth: 65, tol: 15, auxDepth: 0.35, hipUpTol: null },
    },
    shallowMsg: '조금만 더 깊게! 💪',
    auxMsg: '엉덩이를 더 내려요! ⬇️',
    hint: '몸 전체가 보이게 서 주세요 (정면·비스듬히 모두 OK)',
  },
  pushup: {
    name: '팔굽혀펴기',
    jointName: '팔꿈치',
    auxName: '어깨',
    // 각도: [어깨, 팔꿈치, 손목]
    sides: { L: [11, 13, 15], R: [12, 14, 16] },
    // 높이: 손목→어깨 세로 거리 / 팔 길이
    aux: { L: [11, 13, 15], R: [12, 14, 16] },
    // 옆에서 찍으면 반대쪽 팔이 가려지므로 '보이는 정도'로 가중 평균
    combine: 'average',
    initialTop: 165,
    levels: {
      easy:   { depth: 35, tol: 18, auxDepth: 0.10 },
      normal: { depth: 50, tol: 18, auxDepth: 0.18 },
      strict: { depth: 70, tol: 15, auxDepth: 0.28 },
    },
    shallowMsg: '조금만 더 깊게! 💪',
    auxMsg: '가슴을 더 내려요! ⬇️',
    hint: '카메라에 옆모습이 보이게 엎드려 주세요',
  },
};

export const LEVEL_NAMES = { easy: '쉬움', normal: '보통', strict: '엄격' };

// 이 값보다 잘 보이는 쪽이 있어야 판정 (깊이 앉으면 다리가 흐려져 0.3~0.4로 떨어짐 — 12/15 실측)
export const VIS_GATE = 0.3;

const MIN_GAP = 15;      // 내려감/올라옴 판정선 최소 간격(도)
const median = (arr) => {
  const s = [...arr].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

export class RepCounter {
  constructor({ initialTop = 165, depth = 45, tol = 18, auxDepth = null, hipUpTol = null, minRepMs = 600, dwellMs = 100, upDwellMs = 150, stuckMs = 1000 } = {}) {
    this.initialTop = initialTop;
    this.minRepMs = minRepMs;
    this.dwellMs = dwellMs;
    this.upDwellMs = upDwellMs;
    this.stuckMs = stuckMs;
    this.hipUpTol = hipUpTol;
    this.setThresholds(depth, tol, auxDepth);
    this.reset();
  }

  setThresholds(depth, tol, auxDepth = this.auxDepth) {
    this.depth = depth;
    this.tol = Math.max(5, Math.min(tol, depth - MIN_GAP));
    this.auxDepth = auxDepth;
  }

  reset() {
    this.count = 0;
    this.state = 'up';
    this.tops = [];
    this.phaseMax = -Infinity; this.phaseMin = Infinity;
    this.auxRefVal = null;          // 서 있을 때 몸 높이 (확실히 서 있을 때만 천천히 학습)
    this.downAuxMin = Infinity;
    this.belowMs = 0; this.aboveMs = 0; this.straightMs = 0;
    this.smoothed = null; this.auxSmoothed = null;
    this.lastT = null;
    this.lastRepT = -Infinity;
    this.angle = null; this.auxVal = null;
  }

  get refTop() {
    let top;
    if (this.tops.length) top = median(this.tops);
    else if (this.phaseMax > 0) top = Math.min(this.initialTop, this.phaseMax);
    else top = this.initialTop;
    return Math.max(120, Math.min(180, top));
  }
  get auxRef() { return this.auxRefVal; }
  get downAt() { return this.refTop - this.depth; }
  get upAt() { return this.refTop - this.tol; }
  get useAux() { return this.auxDepth != null && this.auxVal != null; }
  get auxUpTol() { return Math.max(0.05, (this.auxDepth || 0) * 0.6); }

  // 게이지: 0 = 편 자세, 1 = 목표 도달 (각도·높이 둘 다 만족해야 1)
  get progress() {
    if (this.angle == null) return 0;
    let p = (this.refTop - this.angle) / this.depth;
    if (this.useAux && this.auxRef != null) {
      p = Math.min(p, (this.auxRef - this.auxVal) / this.auxDepth);
    }
    return Math.max(0, Math.min(1.3, p));
  }

  /**
   * @param {number} rawAngle 관절 각도(도)
   * @param {number} t 시각(ms)
   * @param {number|null} rawAux 몸 높이(선택, 클수록 높음)
   * @param {boolean} confident 인식이 선명한 프레임인지 (기준 학습에만 사용)
   * @returns {null | {type:'rep', count} | {type:'shallow', reason:'angle'|'aux'}}
   */
  update(rawAngle, t, rawAux = null, confident = true) {
    const gap = this.lastT == null ? 0 : t - this.lastT;
    if (gap > 1500) { this.smoothed = null; this.auxSmoothed = null; }   // 오래 끊겼다 돌아옴
    const dt = Math.min(gap, 100);
    this.lastT = t;

    this.smoothed = this.smoothed == null ? rawAngle : this.smoothed + 0.6 * (rawAngle - this.smoothed);
    const a = this.smoothed;
    this.angle = a;
    let x = null;
    if (rawAux != null) {
      this.auxSmoothed = this.auxSmoothed == null ? rawAux : this.auxSmoothed + 0.6 * (rawAux - this.auxSmoothed);
      x = this.auxSmoothed;
    }
    this.auxVal = x;

    const straight = a > this.upAt;
    this.straightMs = straight ? this.straightMs + dt : 0;

    // 서 있을 때 몸 높이 학습: '서 있음' 상태 + 무릎 펴짐 + 선명한 인식일 때만, 천천히
    //   (화면으로 걸어 들어올 때의 값으로 기준이 오염돼 '앉음'에 갇혔던 문제 — 12/15 실측)
    if (x != null && this.state === 'up' && straight && confident) {
      this.auxRefVal = this.auxRefVal == null ? x : this.auxRefVal + 0.08 * (x - this.auxRefVal);
    }

    if (this.state === 'up') {
      this.phaseMax = Math.max(this.phaseMax, a);
      this.phaseMin = Math.min(this.phaseMin, a);

      // 내려감: 판정선 아래에 dwellMs 이상 머물러야 인정 (순간 튐 무시)
      this.belowMs = a < this.downAt ? this.belowMs + dt : 0;
      if (this.belowMs >= this.dwellMs) {
        if (this.phaseMax > 0) { this.tops.push(this.phaseMax); if (this.tops.length > 3) this.tops.shift(); }
        this.state = 'down';
        this.downAuxMin = x ?? Infinity;
        this.belowMs = 0; this.aboveMs = 0;
        return null;
      }

      // 내려가다 말고 돌아옴 → 세지 않고 격려
      const dipLevel = this.refTop - Math.max(15, this.depth * 0.5);
      if (this.phaseMin < dipLevel && straight) {
        this.phaseMin = a;
        return { type: 'shallow', reason: 'angle' };
      }
      return null;
    }

    // state === 'down'
    if (x != null) this.downAuxMin = Math.min(this.downAuxMin, x);
    const auxRef = this.auxRef;

    // 올라옴: 관절이 펴지고 + 몸 높이도 선 자세 근처까지 돌아오고 + 그 상태가 upDwellMs 유지
    //   (깊이 앉은 채 무릎 각도만 0.1~0.2초 튀는 인식 오류로 두 번 세는 것 방지 — 12/15 실측)
    const auxUp = this.auxDepth == null || x == null || auxRef == null || x > auxRef - this.auxUpTol;
    const hipUp = this.hipUpTol != null && x != null && auxRef != null
      && x > auxRef - this.hipUpTol && a > this.downAt + MIN_GAP;
    this.aboveMs = (straight && auxUp) || hipUp ? this.aboveMs + dt : 0;

    // 갇힘 복구: 무릎은 계속 펴져 있는데 높이 기준 때문에 못 올라오면 → 세지 않고 '서 있음'으로
    if (!auxUp && this.straightMs >= this.stuckMs) {
      this.state = 'up';
      this.phaseMax = a; this.phaseMin = a;
      this.auxRefVal = x;
      this.aboveMs = 0;
      return null;
    }

    if (this.aboveMs >= this.upDwellMs) {
      this.state = 'up';
      this.phaseMax = a; this.phaseMin = a;
      this.aboveMs = 0;
      // 이중 확인: 몸 높이도 충분히 내려갔었는지
      if (this.auxDepth != null && auxRef != null && this.downAuxMin !== Infinity
          && auxRef - this.downAuxMin < this.auxDepth) {
        return { type: 'shallow', reason: 'aux' };
      }
      if (t - this.lastRepT >= this.minRepMs) {
        this.lastRepT = t;
        this.count += 1;
        return { type: 'rep', count: this.count };
      }
    }
    return null;
  }
}

// 화면 속 엉덩이 높이: '서 있을 때 엉덩이 위치(px)'와의 차이를 몸통 길이로 나눈 값 (0 = 선 자세, 앉을수록 음수)
//   - 기준 위치·몸통 길이는 확실히 서 있을 때만 천천히 학습
//   - 상체를 숙여 몸통이 짧아 보이는 순간(기준의 80% 미만)은 몸통 학습에서 제외
//   (예전 방식 '위치÷몸통'은 몸통 기준이 바뀌면 값 전체가 밀려 연속 스쿼트를 놓침 — 12/15 6차 기록)
export class HipScale {
  constructor() { this.reset(); }
  reset() { this.refTorso = null; this.refY = null; }
  update(torso, hipY, standing) {
    if (!standing || !(torso > 0)) return;
    if (this.refTorso == null) { this.refTorso = torso; this.refY = hipY; return; }
    if (torso >= this.refTorso * 0.8) this.refTorso += 0.05 * (torso - this.refTorso);
    this.refY += 0.08 * (hipY - this.refY);
  }
  aux(hipY) { return this.refTorso ? -(hipY - this.refY) / this.refTorso : null; }
}

// ---------- 좌우 합치기 ----------
// per = { L: {angle, aux, w}, R: {...} }  (w = 잘 보이는 정도 0~1)
export function combineSides(per, mode) {
  const W = per.L.w + per.R.w;
  if (mode === 'straighter') {
    return {
      angle: Math.max(per.L.angle, per.R.angle),   // 덜 굽은 쪽
      aux: Math.max(per.L.aux, per.R.aux),         // 바닥 딛은 발 → 엉덩이 높이
      asym: Math.abs(per.L.angle - per.R.angle),
    };
  }
  const avg = (k) => (per.L[k] * per.L.w + per.R[k] * per.R.w) / W;
  return { angle: avg('angle'), aux: avg('aux'), asym: 0 };
}

// ---------- 기하 ----------
const sub = (a, b) => ({ x: a.x - b.x, y: a.y - b.y, z: (a.z || 0) - (b.z || 0) });
const len = (v) => Math.hypot(v.x, v.y, v.z);

// 세 점(a-b-c)에서 b의 각도(도). z가 있으면 3D로 계산
export function jointAngle(a, b, c) {
  const v1 = sub(a, b), v2 = sub(c, b);
  const n = len(v1) * len(v2);
  if (n === 0) return null;
  const dot = v1.x * v2.x + v1.y * v2.y + v1.z * v2.z;
  return (Math.acos(Math.max(-1, Math.min(1, dot / n))) * 180) / Math.PI;
}

// [위, 가운데, 끝] 세 점에서 '끝→위' 세로 거리 / 마디 길이 합
export function heightRatio(top, mid, end) {
  const L = len(sub(top, mid)) + len(sub(mid, end));
  if (L === 0) return null;
  return Math.abs(end.y - top.y) / L;
}
