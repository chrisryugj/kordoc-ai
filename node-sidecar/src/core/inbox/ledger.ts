/** 접수대장 엑셀 (inbox_export) — 받은 공문 목록을 접수대장 꼴 한 장으로 (할 일 먼저 기한 순, 목록 화면과 같은 순서) */

import { rm } from 'node:fs/promises';
import { buildXlsx } from '../excel/xlsx.js';
import { atomicWriteFile } from '../files/io.js';
import { outputFile } from '../output/index.js';
import { todayIso } from './dates.js';
import { inboxList } from './index.js';

const HEADER = ['접수일', '보낸 곳', '문서번호', '시행일', '제목', '요청 사항', '기한', '상태', '메모', '파일'];
/** 엑셀 칸 하나의 글자 한도 (넘으면 엑셀이 파일을 고쳐 열거나 칸을 자른다. 요청 600개 공문의 요청 사항 칸이 54,497자였다) */
const CELL_MAX = 32_767;

/** 요청 줄을 칸 한도 안에서 앞에서부터 넣고 남은 것은 "외 n건" 으로 */
function requestCell(lines: string[]): string {
  const all = lines.join('\n');
  if (all.length <= CELL_MAX) return all;
  const room = CELL_MAX - `\n외 ${lines.length}건`.length;
  let out = '';
  let n = 0;
  for (const l of lines) {
    const next = n ? `${out}\n${l}` : l;
    if (next.length > room) break;
    out = next;
    n++;
  }
  return `${out}${n ? '\n' : ''}외 ${lines.length - n}건`;
}

/** ISO 시각 → 이 PC 시간대의 YYYY-MM-DD */
const localDate = (iso: string) => {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

export async function inboxExport(p: { output_path?: string }): Promise<{ output_path: string; count: number }> {
  const { items } = await inboxList();
  if (!items.length) throw new Error('받은 공문이 없습니다. 공문을 먼저 넣은 뒤 접수대장을 만드세요.');
  const rows = items.map((it) => [
    localDate(it.added_at),
    it.sender ?? '',
    it.doc_number ?? '',
    it.sent_date ?? '',
    it.title ?? '',
    requestCell(it.requests.map((r) => (r.due ? `${r.text} (${r.due}${r.due_time ? ` ${r.due_time}` : ''}까지)` : r.text))),
    it.due ?? '',
    it.status === 'done' ? '끝냄' : '할 일',
    it.note ?? '',
    it.name,
  ]);
  const data = await buildXlsx([{ name: '접수대장', header: true, rows: [HEADER, ...rows] }]);
  // 이름을 먼저 잡고(같은 이름을 고른 두 작업이 서로 덮지 않게) 원자적으로 쓴다. 쓰기가 실패하면 잡아 둔 빈 파일을 지운다
  const outPath = outputFile({ output_path: p.output_path, name: `접수대장_${todayIso().replace(/-/g, '')}.xlsx`, claim: true });
  await atomicWriteFile(outPath, data).catch(async (err) => { await rm(outPath, { force: true }).catch(() => undefined); throw err; });
  return { output_path: outPath, count: items.length };
}
