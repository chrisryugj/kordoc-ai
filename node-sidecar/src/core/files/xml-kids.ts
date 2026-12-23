/** XML 글에서 한 요소의 바로 아래 노드가 어디서 어디까지인지 찾는다 (DOM 을 세우지 않는다)
 *
 * 구역 XML 을 통째로 DOM(xmldom)으로 세우면 힙이 XML 의 약 32배다: 2만 행 표 HWPX(1.6MB, 구역 XML 66MB)를 나누거나
 * 서식을 읽을 때 작업자 하나가 3~5GB 를 썼다. 범위만 알면 작은 조각만 DOM 으로 세울 수 있다(`xml-lazy.ts`).
 * 태그 여닫음 깊이만 센다(이름이 맞는지는 보지 않는다). 읽지 못하는 꼴(요소 안의 DOCTYPE, 안 닫힌 태그)은 던진다.
 */

export interface XmlKid {
  /** 요소면 접두사를 포함한 이름, 글·주석·처리 지시·CDATA 면 '' */
  name: string;
  start: number;
  end: number;
  /** 요소: 여는 태그가 끝난 자리(속이 시작하는 자리). 요소가 아니면 end */
  openEnd: number;
  /** 요소: 닫는 태그가 시작하는 자리(속이 끝나는 자리). `<a/>` 꼴이면 openEnd 와 같다 */
  closeStart: number;
}

const bad = () => new Error('문서 안의 XML 을 읽을 수 없습니다. 파일이 손상됐을 수 있습니다. 한글에서 다시 저장해 넣으세요.');

/** `<` 자리에서 시작한 태그가 끝난 바로 뒤 자리 (속성 값 따옴표 안의 `>` 는 건너뛴다) */
function tagEnd(xml: string, lt: number): number {
  for (let j = lt + 1; j < xml.length; j++) {
    const c = xml.charCodeAt(j);
    if (c === 62) return j + 1;
    if (c === 34 || c === 39) {
      j = xml.indexOf(c === 34 ? '"' : "'", j + 1);
      if (j < 0) break;
    }
  }
  throw bad();
}

/** 주석·CDATA·처리 지시가 끝난 바로 뒤 자리. 그런 것이 아니면 -1. top: 문서 맨 위(뿌리 요소 밖)면 DOCTYPE 도 건너뛴다 */
function skipOther(xml: string, lt: number, top = false): number {
  const c = xml.charCodeAt(lt + 1);
  if (c === 63) return after(xml, '?>', lt + 2);
  if (c !== 33) return -1;
  if (xml.startsWith('<!--', lt)) return after(xml, '-->', lt + 4);
  if (xml.startsWith('<![CDATA[', lt)) return after(xml, ']]>', lt + 9);
  if (top && xml.startsWith('<!DOCTYPE', lt)) return doctypeEnd(xml, lt);
  throw bad();
}

/** DOCTYPE 이 끝난 바로 뒤 자리 (따옴표 안과 안쪽 선언 `[ … ]` 의 `>` 는 건너뛴다) */
function doctypeEnd(xml: string, lt: number): number {
  let depth = 0;
  for (let j = lt + 9; j < xml.length; j++) {
    const c = xml.charCodeAt(j);
    if (c === 34 || c === 39) {
      j = xml.indexOf(c === 34 ? '"' : "'", j + 1);
      if (j < 0) break;
    } else if (c === 91) depth++;
    else if (c === 93) depth--;
    else if (c === 62 && depth <= 0) return j + 1;
  }
  throw bad();
}

function after(xml: string, mark: string, from: number): number {
  const i = xml.indexOf(mark, from);
  if (i < 0) throw bad();
  return i + mark.length;
}

/** 여는 태그 글(`<hp:p id="1">`)의 요소 이름 */
function nameAt(xml: string, lt: number): string {
  let j = lt + 1;
  for (; j < xml.length; j++) {
    const c = xml.charCodeAt(j);
    if (c === 62 || c === 47 || c === 32 || c === 9 || c === 10 || c === 13) break;
  }
  return xml.slice(lt + 1, j);
}

/** xml 의 [from, to) 를 한 요소의 속으로 보고 바로 아래 노드를 차례로 낸다. top: 문서 맨 위를 훑는다(DOCTYPE 을 글·주석처럼 이름 없는 노드로 낸다) */
export function* xmlKids(xml: string, from: number, to: number, top = false): Generator<XmlKid> {
  let i = from;
  while (i < to) {
    const lt = xml.indexOf('<', i);
    if (lt < 0 || lt >= to) {
      yield { name: '', start: i, end: to, openEnd: to, closeStart: to };
      return;
    }
    if (lt > i) yield { name: '', start: i, end: lt, openEnd: lt, closeStart: lt };
    const other = skipOther(xml, lt, top);
    if (other >= 0) {
      yield { name: '', start: lt, end: other, openEnd: other, closeStart: other };
      i = other;
      continue;
    }
    if (xml.charCodeAt(lt + 1) === 47) throw bad();
    const openEnd = tagEnd(xml, lt);
    const name = nameAt(xml, lt);
    if (xml.charCodeAt(openEnd - 2) === 47) {
      yield { name, start: lt, end: openEnd, openEnd, closeStart: openEnd };
      i = openEnd;
      continue;
    }
    let depth = 1;
    let j = openEnd;
    let closeStart = -1;
    while (depth > 0) {
      const p = xml.indexOf('<', j);
      if (p < 0 || p >= to) throw bad();
      const o = skipOther(xml, p);
      if (o >= 0) { j = o; continue; }
      j = tagEnd(xml, p);
      if (xml.charCodeAt(p + 1) === 47) { if (--depth === 0) closeStart = p; }
      else if (xml.charCodeAt(j - 2) !== 47) depth++;
    }
    yield { name, start: lt, end: j, openEnd, closeStart };
    i = j;
  }
}

/** 문서 뿌리 요소 (앞의 XML 선언·주석·DOCTYPE 은 건너뛴다: 구역을 통째로 DOM 으로 세우던 때는 DOCTYPE 이 든 구역도 읽혔다) */
export function xmlRoot(xml: string): XmlKid {
  for (const k of xmlKids(xml, 0, xml.length, true)) if (k.name) return k;
  throw bad();
}

/** 이름에서 접두사를 뗀 것 (`hp:p` → `p`) */
export const localOf = (name: string) => name.slice(name.indexOf(':') + 1);
