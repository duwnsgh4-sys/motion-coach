// 동작 인식 엔진: 카메라 → 자세 인식 → 판정 → 이벤트
// 화면 흐름(학생 앱)과 분리. 판정 로직은 counter.js, 떨림 필터는 filters.js
import { FilesetResolver, PoseLandmarker } from './lib/vision_bundle.mjs';
import { RepCounter, EXERCISES, jointAngle, heightRatio, combineSides, VIS_GATE, HipScale } from './counter.js?v=7';
import { LandmarkFilter } from './filters.js?v=7';

const BONES = [[11, 12], [11, 13], [13, 15], [12, 14], [14, 16], [11, 23], [12, 24], [23, 24],
  [23, 25], [25, 27], [24, 26], [26, 28], [27, 31], [28, 32], [27, 29], [28, 30]];
const CONFIDENT_VIS = 0.6;   // 이보다 선명할 때만 '서 있는 기준'을 학습

export class Engine {
  /**
   * @param {{video: HTMLVideoElement, canvas: HTMLCanvasElement, debug?: boolean,
   *          onEvent?: (ev: {type: string, [k: string]: any}) => void}} opts
   *  이벤트: rep {count} / shallow {msg} / asym {msg} / person {visible} / model {name} / frame
   */
  constructor({ video, canvas, debug = false, onEvent = () => {} }) {
    Object.assign(this, { video, canvas, debug, onEvent });
    this.ctx = canvas.getContext('2d');
    this.facing = 'user';
    this.ex = 'squat'; this.level = 'normal';
    this.counting = false;
    this.fileset = null; this.landmarker = null; this.model = null; this.stream = null;
    this.imgFilter = new LandmarkFilter(['x', 'y'], { minCutoff: 1.0, beta: 0.01 });
    this.worldFilter = new LandmarkFilter(['x', 'y', 'z'], { minCutoff: 1.0, beta: 0.1 });
    this.hipScale = new HipScale();
    this.sideW = { L: 0, R: 0 };
    this.lastVideoTime = -1; this.lastPose = 0; this.lastSeen = 0;
    this.lastImg = null; this.lastM = { angle: null, aux: null, used: [] };
    this.asymMs = 0; this.lastAsymMsg = 0; this.prevT = 0;
    this.personVisible = false; this.lastRepAt = 0;
    this.detectMs = [];   // 최근 인식 시간 (느린 기기 자동 전환용)
    this.history = []; this.rec = null;
    this.setExercise('squat', 'normal');
  }

  // ---------- 설정 ----------
  setExercise(ex, level, keepCount = false) {
    const def = EXERCISES[ex] || EXERCISES.squat;
    const lv = def.levels[level] || def.levels.normal;
    const prev = this.counter;
    this.ex = EXERCISES[ex] ? ex : 'squat'; this.level = def.levels[level] ? level : 'normal';
    this.counter = new RepCounter({ initialTop: def.initialTop, ...lv });
    if (keepCount && prev) this.counter.count = prev.count;
    this.history.length = 0;
  }
  get def() { return EXERCISES[this.ex]; }
  get count() { return this.counter.count; }
  setCount(n) { this.counter.count = Math.max(0, n | 0); }

  // ---------- 모델·카메라 ----------
  async loadModel(name = 'full') {
    this.fileset = this.fileset || await FilesetResolver.forVisionTasks(new URL('./lib/wasm', location.href).href);
    const path = new URL(`./models/pose_landmarker_${name}.task`, location.href).href;
    const opts = (delegate) => ({
      baseOptions: { modelAssetPath: path, delegate },
      runningMode: 'VIDEO', numPoses: 1,
      minPoseDetectionConfidence: 0.5, minPosePresenceConfidence: 0.5, minTrackingConfidence: 0.6,
    });
    const old = this.landmarker; this.landmarker = null;
    old?.close();
    try { this.landmarker = await PoseLandmarker.createFromOptions(this.fileset, opts('GPU')); }
    catch (e) { console.warn('GPU 실패, CPU로 전환', e); this.landmarker = await PoseLandmarker.createFromOptions(this.fileset, opts('CPU')); }
    this.model = name; this.detectMs = [];
    this.imgFilter.reset(); this.worldFilter.reset();
    this.onEvent({ type: 'model', name });
  }

  async startCamera(facing = this.facing) {
    this.facing = facing;
    if (this.stream) this.stream.getTracks().forEach((t) => t.stop());
    this.stream = await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: { facingMode: facing, width: { ideal: 1280 }, height: { ideal: 720 } },
    });
    this.video.srcObject = this.stream;
    await this.video.play();
    this.lastVideoTime = -1;
    if (!this.looping) { this.looping = true; this.loop(); }
  }
  flipCamera() { return this.startCamera(this.facing === 'user' ? 'environment' : 'user'); }

  // ---------- 좌표 ----------
  fitCanvas() {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const c = this.canvas;
    const w = Math.round(c.clientWidth * dpr), h = Math.round(c.clientHeight * dpr);
    if (c.width !== w || c.height !== h) { c.width = w; c.height = h; }
    return dpr;
  }
  layout() {
    const vw = this.video.videoWidth, vh = this.video.videoHeight;
    const cw = this.canvas.width, ch = this.canvas.height;
    const s = Math.max(cw / vw, ch / vh);
    const dw = vw * s, dh = vh * s;
    return { vw, vh, ox: (cw - dw) / 2, oy: (ch - dh) / 2, dw, dh, mirror: this.facing === 'user' };
  }

  hipImage(img, confident) {
    const L = this.layout();
    const mid = (a, b) => ({ x: ((img[a].x + img[b].x) / 2) * L.vw, y: ((img[a].y + img[b].y) / 2) * L.vh });
    const hipP = mid(23, 24), sh = mid(11, 12);
    const torso = Math.hypot(sh.x - hipP.x, sh.y - hipP.y);
    const c = this.counter;
    const standing = confident && c.state === 'up' && c.angle != null && c.angle > c.upAt;
    this.hipScale.update(torso, hipP.y, standing);
    return { aux: this.hipScale.aux(hipP.y), y: hipP.y, torso };
  }

  measure(img, world) {
    const ex = this.def;
    const per = {};
    for (const side of ['L', 'R']) {
      const idx = ex.sides[side];
      const vis = Math.min(...idx.map((i) => img[i].visibility ?? 1));
      const target = Math.max(0, Math.min(1, (vis - VIS_GATE + 0.1) / 0.4));
      this.sideW[side] += 0.12 * (target - this.sideW[side]);
      per[side] = {
        idx, vis, w: this.sideW[side],
        angle: jointAngle(...idx.map((i) => world[i])),
        aux: heightRatio(...ex.aux[side].map((i) => world[i])),
      };
    }
    const W = per.L.w + per.R.w;
    const bestVis = Math.max(per.L.vis, per.R.vis);
    const confident = bestVis >= CONFIDENT_VIS;
    const hip = this.hipImage(img, confident);
    if (W < 0.15 || bestVis < VIS_GATE) return { angle: null, aux: null, asym: 0, used: [], per, hip, confident };
    let { angle, aux, asym } = combineSides(per, ex.combine);
    if (ex.auxMode === 'hipImage') aux = hip.aux;
    return {
      angle, aux, asym, hip, confident, per,
      used: ex.combine === 'straighter' ? ['L', 'R'].map((s) => per[s]) : ['L', 'R'].filter((s) => per[s].w > 0.3).map((s) => per[s]),
    };
  }

  // ---------- 메인 루프 ----------
  // 다른 앱에서 돌아왔을 때: 카메라가 끊겼으면 다시 켜고, 멈춰 있으면 재생
  async resumeCamera() {
    const track = this.stream?.getVideoTracks()[0];
    if (!track || track.readyState === 'ended') await this.startCamera(this.facing);
    else if (this.video.paused) await this.video.play();
  }
  loop() {
    requestAnimationFrame(() => this.loop());
    if (!this.landmarker || this.video.readyState < 2) return;
    const dpr = this.fitCanvas();
    const now = performance.now();

    if (this.video.currentTime !== this.lastVideoTime) {
      this.lastVideoTime = this.video.currentTime;
      const t0 = performance.now();
      const res = this.landmarker.detectForVideo(this.video, now);
      this.detectMs.push(performance.now() - t0); if (this.detectMs.length > 30) this.detectMs.shift();
      const rawImg = res.landmarks?.[0], rawWorld = res.worldLandmarks?.[0];
      let ev = null, m = { angle: null, aux: null, used: [] };
      if (rawImg && rawWorld) {
        if (now - this.lastPose > 1000) { this.imgFilter.reset(); this.worldFilter.reset(); this.hipScale.reset(); }
        this.lastPose = now;
        const img = this.imgFilter.apply(rawImg, now, 1000);
        const world = this.worldFilter.apply(rawWorld, now, 100);
        m = this.measure(img, world);
        this.lastImg = img;
        if (m.angle != null) {
          this.lastSeen = now;
          const ex = this.def;
          this.asymMs = ex.asymMsg && m.asym > 40 ? this.asymMs + Math.min(100, now - (this.prevT || now)) : 0;
          this.prevT = now;
          if (this.counting && this.asymMs > 500 && now - this.lastAsymMsg > 3000) {
            this.lastAsymMsg = now; this.onEvent({ type: 'asym', msg: ex.asymMsg });
          }
          ev = this.counter.update(m.angle, now, m.aux, m.confident);
          if (!this.counting && ev?.type === 'rep') this.counter.count -= 1;   // 시작 전 동작은 세지 않음
          else if (ev?.type === 'rep') { this.lastRepAt = Date.now(); this.onEvent({ type: 'rep', count: ev.count }); }
          else if (ev?.type === 'shallow' && this.counting) {
            const oneLeg = ex.asymMsg && (this.asymMs > 0 || now - this.lastAsymMsg < 2000);
            this.onEvent({ type: 'shallow', msg: oneLeg ? ex.asymMsg : ev.reason === 'aux' ? ex.auxMsg : ex.shallowMsg });
          }
        }
        if (this.rec) this.rec.frames.push(this.frameLog(now, m, ev));
      } else {
        this.lastImg = null;
        if (this.rec) this.rec.frames.push({ t: Math.round(now - this.rec.start), lost: 1 });
      }
      this.lastM = m;
      const visible = !!this.lastImg && now - this.lastSeen < 1500;
      if (visible !== this.personVisible) { this.personVisible = visible; this.onEvent({ type: 'person', visible }); }
      this.history.push({ t: now, a: m.angle != null ? this.counter.angle : null, ev: ev?.type === 'rep' ? 'rep' : ev ? 'shallow' : null });
      while (this.history.length && now - this.history[0].t > 6500) this.history.shift();
    }
    this.draw(dpr);
    this.onEvent({ type: 'frame' });
  }

  // 최근 평균 인식 시간(ms)
  get avgDetectMs() { return this.detectMs.length ? this.detectMs.reduce((a, b) => a + b, 0) / this.detectMs.length : 0; }

  // ---------- 그리기 ----------
  draw(dpr) {
    const { ctx, canvas } = this;
    const L = this.layout();
    ctx.save();
    if (L.mirror) { ctx.translate(canvas.width, 0); ctx.scale(-1, 1); }
    ctx.drawImage(this.video, L.ox, L.oy, L.dw, L.dh);
    ctx.restore();
    const img = this.lastImg;
    if (!img) return;
    const P = img.map((p) => ({ x: L.ox + (L.mirror ? 1 - p.x : p.x) * L.dw, y: L.oy + p.y * L.dh, v: p.visibility ?? 1 }));
    ctx.lineCap = 'round'; ctx.lineJoin = 'round';
    if (this.debug) {   // 진단 모드에서만 전체 뼈대
      ctx.lineWidth = 5 * dpr; ctx.strokeStyle = 'rgba(255,255,255,.7)';
      for (const [a, b] of BONES) {
        if (P[a].v < 0.4 || P[b].v < 0.4) continue;
        ctx.beginPath(); ctx.moveTo(P[a].x, P[a].y); ctx.lineTo(P[b].x, P[b].y); ctx.stroke();
      }
    }
    // 판정하는 관절만 굵은 선 (목표 깊이면 초록)
    const col = this.counter.progress >= 1 ? '#38e08c' : '#ffb547';
    for (const side of this.lastM.used || []) {
      const [a, b, c] = side.idx.map((i) => P[i]);
      if (a.v < 0.3 && b.v < 0.3) continue;
      ctx.lineWidth = 9 * dpr; ctx.strokeStyle = col;
      ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.lineTo(c.x, c.y); ctx.stroke();
    }
    if (this.debug) this.drawGraph(dpr);
  }

  drawGraph(dpr) {
    const { ctx, canvas, counter } = this;
    const W = Math.min(canvas.width * 0.46, 620 * dpr), H = 110 * dpr;
    const x0 = (canvas.width - W) / 2, y0 = canvas.height - H - 100 * dpr;
    ctx.fillStyle = 'rgba(12,17,24,.78)';
    ctx.beginPath(); ctx.roundRect(x0, y0, W, H, 14 * dpr); ctx.fill();
    const now = performance.now(), span = 6000, lo = 40, hi = 185;
    const Y = (a) => y0 + 8 * dpr + (1 - (Math.max(lo, Math.min(hi, a)) - lo) / (hi - lo)) * (H - 16 * dpr);
    const X = (t) => x0 + W - ((now - t) / span) * W;
    for (const [a, col] of [[counter.upAt, 'rgba(255,255,255,.6)'], [counter.downAt, '#38e08c']]) {
      ctx.strokeStyle = col; ctx.setLineDash([8 * dpr, 6 * dpr]); ctx.lineWidth = 2 * dpr;
      ctx.beginPath(); ctx.moveTo(x0, Y(a)); ctx.lineTo(x0 + W, Y(a)); ctx.stroke(); ctx.setLineDash([]);
    }
    ctx.strokeStyle = '#ffb547'; ctx.lineWidth = 3 * dpr; ctx.beginPath();
    let on = false;
    for (const h of this.history) {
      if (h.a == null) { on = false; continue; }
      if (!on) { ctx.moveTo(X(h.t), Y(h.a)); on = true; } else ctx.lineTo(X(h.t), Y(h.a));
    }
    ctx.stroke();
    ctx.font = `900 ${18 * dpr}px system-ui`;
    for (const h of this.history) if (h.ev) { ctx.fillStyle = h.ev === 'rep' ? '#38e08c' : '#ff5c7a'; ctx.fillText(h.ev === 'rep' ? '●' : '✕', X(h.t) - 6 * dpr, Y(h.a) + 6 * dpr); }
  }

  // ---------- 진단 기록 ----------
  startRec() { this.rec = { start: performance.now(), frames: [] }; }
  stopRec(meta = {}) {
    const data = { savedAt: new Date().toISOString(), exercise: this.ex, level: this.level,
      thresholds: this.def.levels[this.level], model: this.model, facing: this.facing,
      video: [this.video.videoWidth, this.video.videoHeight], count: this.count,
      userAgent: navigator.userAgent, avgDetectMs: Math.round(this.avgDetectMs), ...meta, frames: this.rec?.frames || [] };
    this.rec = null;
    return data;
  }
  frameLog(now, m, ev) {
    const r1 = (v) => (v == null ? null : Math.round(v * 10) / 10), r3 = (v) => (v == null ? null : Math.round(v * 1000) / 1000);
    const c = this.counter;
    return {
      t: Math.round(now - this.rec.start), a: r1(m.angle), x: r3(m.aux), sa: r1(c.angle), sx: r3(c.auxVal),
      aL: r1(m.per?.L.angle), aR: r1(m.per?.R.angle), xL: r3(m.per?.L.aux), xR: r3(m.per?.R.aux),
      vL: r3(m.per?.L.vis), vR: r3(m.per?.R.vis), wL: r3(m.per?.L.w), wR: r3(m.per?.R.w),
      hy: r1(m.hip?.y), tor: r1(m.hip?.torso), hx: r3(m.hip?.aux),
      st: c.state, n: c.count, top: r1(c.refTop), xTop: r3(c.auxRef),
      ev: ev ? (ev.type === 'rep' ? 'rep' : `shallow-${ev.reason}`) : undefined,
    };
  }
}
