/** 쪽 찾기용: 빈 누름틀의 안내 글자를 누름틀 안의 글로 넣은 사본
 *
 * kordoc 은 빈 누름틀의 안내문을 한글 인쇄처럼 그리지 않아, 쪽 글에서 "빈칸 안내 글자" 지적의 자리를 찾을 수 없다.
 * 글만 뽑는 사본이라 저장 파일·미리보기·PDF 에는 쓰지 않는다.
 */

import JSZip from 'jszip';
import { entryBytes, entryText } from '../files/zip-read.js';
import { xmlSpans } from '../files/xml-scan.js';

/** 누름틀 시작 (받은 문서에 닫는 태그 없이 여는 것만 수만 개일 수 있어 정규식 대신 xmlSpans) */
const BEGIN = '<hp:ctrl><hp:fieldBegin ';
const BEGIN_END = '</hp:fieldBegin></hp:ctrl>';
const ENTITY: Record<string, string> = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" };
const unescapeXml = (s: string) => s.replace(/&(lt|gt|amp|quot|apos|#\d+|#x[0-9a-f]+);/gi, (m, e: string) =>
  e[0] === '#' ? String.fromCodePoint(e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : Number(e.slice(1))) : ENTITY[e.toLowerCase()] ?? m);
const escapeXml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
/** 누름틀 시작과 끝 사이가 비었는가 — 빈 글 조각·run 경계만 */
const EMPTY_BETWEEN = /^(?:<\/hp:run><hp:run charPrIDRef="\d+">|<hp:t\/>|<hp:t><\/hp:t>|\s)*<hp:ctrl><hp:fieldEnd /;

/** 안내문을 넣은 누름틀은 채운 칸(dirty)으로 표시한다: 표시가 없으면 kordoc(4.26.8)은 안내문과 같은 글을 그리지 않는다 */
export async function showFieldGuides(bytes: Uint8Array): Promise<Uint8Array> {
  let zip: JSZip;
  try { zip = await JSZip.loadAsync(bytes); } catch { return bytes; }
  let changed = false;
  for (const name of Object.keys(zip.files).filter((n) => /^Contents\/section\d+\.xml$/.test(n))) {
    const xml = (await entryText(zip, name))!; // 크기 상한을 세며 푼다 (넘으면 알아들을 오류로 끊는다)
    const out: string[] = [];
    let from = 0;
    for (const m of xmlSpans(xml, BEGIN, BEGIN_END, (head) => head.includes('type="CLICK_HERE"'))) {
      if (!EMPTY_BETWEEN.test(xml.slice(m.end, m.end + 400))) continue;
      // "Clickhere:set:N:Direction:wstring:9:직위(직급) 서명 HelpState:…" — 글자 수(이스케이프를 푼 글자 기준)만큼이 안내문
      const d = /Direction:wstring:(\d+):/.exec(m.inner);
      if (!d) continue;
      const guide = escapeXml(unescapeXml(m.inner.slice(d.index + d[0].length)).slice(0, Number(d[1])));
      if (!guide.trim()) continue;
      const dirty = /\sdirty="[^"]*"/.exec(m.head);
      const at = m.start + (dirty ? dirty.index : BEGIN.length - 1);
      out.push(xml.slice(from, at), ' dirty="1"', xml.slice(at + (dirty?.[0].length ?? 0), m.end), `<hp:t>${guide}</hp:t>`);
      from = m.end;
    }
    if (!out.length) continue;
    // 원본 항목 시각을 그대로: 같은 문서면 언제 만들어도 같은 바이트 (zip 은 고친 시각을 찍는다).
    // createFolders 를 끄지 않으면 JSZip 이 Contents/ 폴더 항목을 지금 시각으로 새로 만들어 2초 경계마다 바이트가 바뀐다
    zip.file(name, out.join('') + xml.slice(from), { date: zip.file(name)!.date, createFolders: false });
    changed = true;
  }
  if (!changed) return bytes;
  const mime = zip.file('mimetype');
  if (mime) zip.file('mimetype', (await entryBytes(zip, mime))!, { compression: 'STORE', date: mime.date });
  return zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' });
}
