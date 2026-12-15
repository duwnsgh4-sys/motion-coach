// 이 PC에서 미리보기용 간단 서버: node serve.js → http://localhost:8080
// (카메라는 https 또는 localhost에서만 켜지므로 파일을 더블클릭해서 열면 동작하지 않음)
const http = require('http');
const fs = require('fs');
const path = require('path');

const ROOT = __dirname;
const PORT = +process.env.PORT || 8080;
const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.wasm': 'application/wasm', '.task': 'application/octet-stream', '.json': 'application/json',
  '.png': 'image/png', '.svg': 'image/svg+xml',
};

// 시험용 가짜 본부 서버: 실제 서버 코드(server/src)를 가짜 구글 환경에서 실행
//   학생 앱을 index.html?api=/mock-api&c=코드 로 열면 실제 구글 서버 대신 여기로 연결
let mockGas = null;
function mock() {
  if (!mockGas) {
    const { createGas } = require('./server/test/fake-gas');
    mockGas = createGas();
    const names = ['가나다', '라마바', '사아자', '차카타', '파하가'];
    const text = names.map((n, i) => `2030${i + 1}\t${n}`).join('\n');
    mockGas.ctx.api({ pin: '1234', action: 'importRoster', data: { text, replace: true } });
  }
  return mockGas;
}

http.createServer((req, res) => {
  if (req.method === 'POST' && req.url === '/mock-api') {
    let body = ''; req.on('data', (c) => (body += c));
    req.on('end', () => {
      let out;
      try { out = mock().post(body); } catch (e) { out = { ok: false, error: String(e.message) }; }
      res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(out));
    });
    return;
  }
  // 앱의 '기록' 버튼 → tests/logs/ 에 JSON 저장 (분석용)
  if (req.method === 'POST' && req.url === '/log') {
    const chunks = []; let size = 0;
    req.on('data', (c) => { size += c.length; if (size > 50e6) req.destroy(); else chunks.push(c); });
    req.on('end', () => {
      try {
        const body = Buffer.concat(chunks).toString('utf8'); JSON.parse(body);
        const dir = path.join(ROOT, 'tests', 'logs'); fs.mkdirSync(dir, { recursive: true });
        const d = new Date(); const p2 = (n) => String(n).padStart(2, '0');
        const name = `log-${d.getFullYear()}${p2(d.getMonth() + 1)}${p2(d.getDate())}-${p2(d.getHours())}${p2(d.getMinutes())}${p2(d.getSeconds())}.json`;
        fs.writeFileSync(path.join(dir, name), body);
        console.log('기록 저장:', name);
        res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ file: name }));
      } catch { res.writeHead(400); res.end(); }
    });
    return;
  }
  // 본부 현황판 미리보기: server/src/Index.html 의 <?= ?> 부분을 채워서 보여줌 (가짜 서버와 연결)
  if (req.method === 'GET' && req.url.split('?')[0] === '/board') {
    const src = path.join(ROOT, 'server', 'src');
    const html = fs.readFileSync(path.join(src, 'Index.html'), 'utf8')
      .replace(/<\?!= include\('(\w+)'\) \?>/g, (_, n) => fs.readFileSync(path.join(src, n + '.html'), 'utf8'))
      .replace(/<\?= title \?>/g, '모션 코치');
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); res.end(html);
    return;
  }
  const urlPath = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  const file = path.normalize(path.join(ROOT, urlPath === '/' ? 'index.html' : urlPath));
  if (!file.startsWith(ROOT)) { res.writeHead(403); return res.end(); }
  fs.readFile(file, (err, data) => {
    if (err) { res.writeHead(404); return res.end('not found'); }
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream' });
    res.end(data);
  });
}).listen(PORT, '127.0.0.1', () => console.log(`모션 코치: http://localhost:${PORT}`));
