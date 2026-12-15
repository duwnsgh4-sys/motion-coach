# 학교 명렬표 엑셀 → "학번<TAB>이름" 텍스트 (본부 '명렬표 올리기'에 붙여넣는 형식)
# 사용: python -I roster_from_xlsx.py 명렬표.xlsx 출력.tsv
# 엑셀 구조: 학년별 시트, 4행(0부터 3) 머리글 '번호 | 성명 비고 | 성명 비고 ...', 반 k의 성명 = 2k열, 비고 = 2k+1열
# 비고가 '전출'인 학생은 제외. 이름은 화면에 출력하지 않음(개수만 출력).
import re
import sys

import openpyxl

src, dst = sys.argv[1], sys.argv[2]
wb = openpyxl.load_workbook(src, read_only=True, data_only=True)
out, skipped = [], 0
for ws in wb.worksheets:
    m = re.match(r'\s*(\d)\s*학년', ws.title)
    if not m:
        continue
    grade = int(m.group(1))
    rows = list(ws.iter_rows(values_only=True))
    # 반 이름이 있는 행(예: '1반') 찾기
    head = next(i for i, r in enumerate(rows) if any(isinstance(c, str) and re.fullmatch(r'\s*1반\s*', c) for c in r))
    class_cols = {}
    for c, v in enumerate(rows[head]):
        mm = re.fullmatch(r'\s*(\d+)반\s*', v) if isinstance(v, str) else None
        if mm:
            class_cols[int(mm.group(1))] = c          # '1반' 칸 = 그 반의 성명 열
    for r in rows[head + 2:]:
        no = r[1] if len(r) > 1 else None
        if not isinstance(no, (int, float)) or not (1 <= no <= 99):
            continue
        for cls, c in class_cols.items():
            name = r[c] if c < len(r) else None
            note = r[c + 1] if c + 1 < len(r) else None
            if not isinstance(name, str) or not name.strip():
                continue
            if isinstance(note, str) and '전출' in note:
                skipped += 1
                continue
            out.append(f"{grade}{cls:02d}{int(no):02d}\t{name.strip()}")
    print(f"{grade}학년: {sum(1 for x in out if x.startswith(str(grade)))}명")
with open(dst, 'w', encoding='utf-8') as f:
    f.write('\n'.join(out) + '\n')
print(f"합계 {len(out)}명 (전출 제외 {skipped}명) → {dst}")
