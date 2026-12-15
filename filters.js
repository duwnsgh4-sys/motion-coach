// One Euro Filter (Casiez et al., 2012)
// 천천히 움직일 땐 강하게 떨림을 잡고, 빠르게 움직일 땐 지연 없이 따라감
class LowPass {
  constructor() { this.y = null; }
  filter(x, alpha) { this.y = this.y == null ? x : alpha * x + (1 - alpha) * this.y; return this.y; }
}
const alpha = (cutoff, dt) => 1 / (1 + 1 / (2 * Math.PI * cutoff * dt));

export class OneEuro {
  constructor({ minCutoff = 1.0, beta = 0.01, dCutoff = 1.0 } = {}) {
    Object.assign(this, { minCutoff, beta, dCutoff });
    this.x = new LowPass(); this.dx = new LowPass(); this.lastT = null;
  }
  filter(value, tMs) {
    const dt = this.lastT == null ? 1 / 30 : Math.max(1e-3, (tMs - this.lastT) / 1000);
    const prev = this.x.y;
    this.lastT = tMs;
    const d = prev == null ? 0 : (value - prev) / dt;
    const ed = this.dx.filter(d, alpha(this.dCutoff, dt));
    const cutoff = this.minCutoff + this.beta * Math.abs(ed);
    return this.x.filter(value, alpha(cutoff, dt));
  }
}

// 관절 33개 × 좌표(x,y[,z])를 한꺼번에 거르는 도우미
export class LandmarkFilter {
  constructor(dims, opts) { this.dims = dims; this.opts = opts; this.reset(); }
  reset() { this.f = null; }
  apply(points, tMs, scale = 1) {
    if (!this.f) this.f = points.map(() => this.dims.map(() => new OneEuro(this.opts)));
    return points.map((p, i) => {
      const out = { ...p };
      this.dims.forEach((k, j) => { out[k] = this.f[i][j].filter(p[k] * scale, tMs) / scale; });
      return out;
    });
  }
}
