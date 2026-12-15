// 학생 앱 버전 올리기: node tools/bump-version.mjs
// version.json, index.html·student.js·engine.js 의 ?v= 와 APP_V 를 한꺼번에 +1
// (GitHub Pages는 파일을 최대 10분 저장하므로, 버전이 바뀌어야 태블릿이 새 파일을 받음)
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const vf = path.join(root, 'version.json');
const old = JSON.parse(fs.readFileSync(vf, 'utf8')).v;
const v = old + 1;
fs.writeFileSync(vf, JSON.stringify({ v }) + '\n');
for (const f of ['index.html', 'student.js', 'engine.js']) {
  const p = path.join(root, f);
  const s = fs.readFileSync(p, 'utf8')
    .replace(/\?v=\d+/g, `?v=${v}`)
    .replace(/const APP_V = \d+;/, `const APP_V = ${v};`);
  fs.writeFileSync(p, s);
}
console.log(`버전 ${old} → ${v}`);
