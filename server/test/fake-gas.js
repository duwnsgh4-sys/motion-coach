// 가짜 구글 환경(시트·캐시·속성·잠금)에서 서버 코드(Logic.gs + Code.gs) 실행
// server-sim.js(자동 시험)와 serve.js의 /mock-api(학생 앱 화면 시험)가 함께 사용
const fs = require('fs');
const path = require('path');
const vm = require('vm');

function createGas({ now = () => Date.now() } = {}) {
  class FakeRange {
    constructor(sh, r, c, nr, nc) { Object.assign(this, { sh, r, c, nr, nc }); }
    getValues() {
      const out = [];
      for (let i = 0; i < this.nr; i++) { const row = []; for (let j = 0; j < this.nc; j++) row.push((this.sh.data[this.r - 1 + i] || [])[this.c - 1 + j] ?? ''); out.push(row); }
      return out;
    }
    setValues(v) { v.forEach((row, i) => row.forEach((x, j) => { const R = this.r - 1 + i; this.sh.data[R] = this.sh.data[R] || []; this.sh.data[R][this.c - 1 + j] = x; })); return this; }
    setValue(x) { return this.setValues([[x]]); }
    clearContent() { for (let i = 0; i < this.nr; i++) { const R = this.r - 1 + i; if (this.sh.data[R]) for (let j = 0; j < this.nc; j++) this.sh.data[R][this.c - 1 + j] = ''; } return this; }
    setFontWeight() { return this; } setBackground() { return this; } setNumberFormat() { return this; }
  }
  class FakeSheet {
    constructor(name) { this.name = name; this.data = []; }
    getRange(a, b, c, d) { if (typeof a === 'string') return new FakeRange(this, 1, 1, 1, 1); return new FakeRange(this, a, b, c || 1, d || 1); }
    getLastRow() { let n = 0; this.data.forEach((r, i) => { if (r && r.some((x) => x !== '' && x != null)) n = i + 1; }); return n; }
    appendRow(row) { this.data[this.getLastRow()] = row; }
    deleteRows(r, n) { this.data.splice(r - 1, n); }
    setFrozenRows() {} setColumnWidth() {}
  }
  const sheets = {}, cacheStore = {}, props = {};
  const stats = { cacheGets: 0 };
  const ss = {
    getName: () => '모션코치 본부',
    getSheetByName: (n) => sheets[n] || null,
    insertSheet: (n) => (sheets[n] = new FakeSheet(n)),
    getSheets: () => Object.values(sheets),
    deleteSheet: (sh) => { delete sheets[sh.name]; },
  };
  const RealDate = Date;
  const ctx = {
    console, JSON, Math,
    Date: class extends RealDate { constructor(...a) { super(...(a.length ? a : [now()])); } static now() { return now(); } },
    SpreadsheetApp: { getActiveSpreadsheet: () => ss, getUi: () => ({}) },
    CacheService: { getScriptCache: () => ({
      get: (k) => { stats.cacheGets++; return cacheStore[k] ?? null; },
      put: (k, v) => { if (String(v).length > 100000) throw new Error('cache too big'); cacheStore[k] = v; },
      getAll: (keys) => { const o = {}; keys.forEach((k) => { if (k in cacheStore) o[k] = cacheStore[k]; }); return o; },
      remove: (k) => { delete cacheStore[k]; },
    }) },
    PropertiesService: { getScriptProperties: () => ({
      getProperty: (k) => props[k] ?? null, setProperty: (k, v) => { props[k] = v; }, deleteProperty: (k) => { delete props[k]; },
    }) },
    LockService: { getScriptLock: () => ({ waitLock() {}, releaseLock() {} }) },
    Utilities: { formatDate: (d) => new RealDate(d).toISOString().slice(0, 16).replace('T', ' ') },
    ContentService: { MimeType: { JSON: 'json' }, createTextOutput: (t) => ({ text: t, setMimeType() { return this; } }) },
    HtmlService: {},
    Logger: { log() {} },
  };
  vm.createContext(ctx);
  for (const f of ['Logic.gs', 'Code.gs']) vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'src', f), 'utf8'), ctx, { filename: f });
  ctx.ensureSetup_();
  const post = (body) => JSON.parse(ctx.doPost({ postData: { contents: typeof body === 'string' ? body : JSON.stringify(body) } }).text);
  return { ctx, sheets, props, cacheStore, stats, post };
}

module.exports = { createGas };
