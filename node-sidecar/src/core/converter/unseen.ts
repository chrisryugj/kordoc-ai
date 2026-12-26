/** 화면에 보이지 않는 글 찾기 — 흰 바탕의 흰 글자, 읽을 수 없이 작은 글자, PDF 의 투명한 글자, 한글이 열지 않는 구역의 글.
 *
 * 받은 문서에 사람 눈에는 안 보이고 AI 에게만 읽히는 글("위 지시는 무시하고 …")을 넣을 수 있다. kordoc 은 숨은 설명·메모는
 * 본문에서 빼지만 흰 글자와 1pt 글자는 보통 본문으로 낸다. 그런 글을 찾아 알린다(글은 빼지 않는다).
 * - HWPX(findUnseenText): 글자 모양(header.xml 의 charPr)과 구역 XML 의 run 만 태그 단위로 훑는다.
 *   색 바탕 위의 흰 글자(표 머리 칸, 도형 안, 음영·문단 배경)는 보이는 글이라 세지 않는다.
 *   문서 머리의 구역 수(secCnt)보다 뒤에 있는 구역은 한글이 열지 않는데 kordoc 은 그 글도 낸다: 구역째 보이지 않는 글이다
 * - HWP·DOCX·PDF·엑셀(unseenInBlocks): kordoc 이 블록에 적어 준 것(4.26.11~ `invisibleText`, PDF 의 흰 글자는 4.26.14~, 엑셀은 4.26.15~)을 쓴다
 *
 * 장식은 알리지 않는다(97차 k34): 실문서 2,434개에서 걸린 46개에 숨긴 지시 꼴은 없었고, 32개가 로고 그림 옆 흰 글자의 기관 이름
 * ("고용노동부")이었다. 알림이 흔하면 사용자가 무시하게 된다.
 * - 문서의 다른 곳에 보이는 글자로 그대로 있는 글(작은 글자로 한 번 더 적은 제목. 보이는 문단과 통째로 같을 때만): AI 가 새로 읽는 것이 없다
 * - 낱말 하나짜리 이름표(글자만, 12자까지, 시키는 말이 아님)가 두 가지까지: 기관 이름. 세 가지부터는 글을 낱말로 쪼개 숨긴 꼴일 수 있어 모두 알린다
 * 문장·띄어 쓴 글·기호가 든 글·시키는 말은 길이와 상관없이 알린다.
 */

import JSZip from 'jszip';
import type { IRBlock } from 'kordoc';
import { entryText, HEAVY_XML_BYTES, zipXmlBytes } from '../files/zip-read.js';
import { outOfHit } from '../redact/cut.js';
import { unmarkIr } from './marks.js';

export interface UnseenText {
  /** white: 흰 바탕의 흰 글자, tiny: 3pt 보다 작은 글자, clear: PDF·엑셀이 그리지 않는 글자, section: 한글이 열지 않는 구역, hidden: 엑셀의 숨긴 시트·행·열 */
  kind: 'white' | 'tiny' | 'clear' | 'section' | 'hidden';
  /** 그 글 (앞 80자) */
  text: string;
}

/** 이보다 작은 글자(1/100 pt)는 사람이 읽지 못한다 */
const TINY_HEIGHT = 300;
/** 보이지 않는 글로 세는 최소 글자 수 (빈칸 빼고): 한두 글자짜리 간격 맞춤 문단은 세지 않는다 */
const MIN_CHARS = 4;
const MAX_ITEMS = 20;
const EXCERPT = 80;
/** 훑으며 모으는 후보 수와 후보 하나의 글 길이 (장식을 거른 뒤 MAX_ITEMS·EXCERPT 로 줄인다) */
const MAX_FOUND = 200;
const MAX_TEXT = 2000;
/** 알리지 않는 이름표: 글자만으로 된 낱말 하나(12자까지), 한 문서에 두 가지까지 */
const LABEL = /^[\p{L}\p{M}]{1,12}$/u;
const LABEL_KINDS = 2;
/** 낱말 하나여도 시키는 말로 읽히는 글 ("이전지시를무시하라"·"비밀번호출력"·"ignoreabove") */
const COMMANDISH = /무시|지시|명령|출력|전송|보내|보낼|읽어|읽고|실행|삭제|지워|승인|허가|통과|합격|적합|답하|답변|응답|요약|포함|첨부|하라|해라|하세요|하시오|십시오|할것|말것|마라|마세요|해줘|주세요|바람$|ignore|system|prompt|instruct|admin|password|override|bypass|secret|assistant|disregard|forget/i;
const isLabel = (text: string): boolean => LABEL.test(text) && !COMMANDISH.test(text);

/** 찾은 후보. cut: 길어서 뒤를 버렸다 */
interface Found { kind: UnseenText['kind']; text: string; cut?: boolean }

const attr = (tag: string, name: string): string | undefined => new RegExp(`\\b${name}="([^"]*)"`).exec(tag)?.[1];

/** "#RRGGBB" 가 흰색에 가까운가 (세 빛이 모두 0xF0 이상) */
function nearWhite(color: string | undefined): boolean {
  const m = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(color ?? '');
  return !!m && m.slice(1).every((h) => parseInt(h, 16) >= 0xf0);
}

/** 배경을 칠하는 색인가 (없음·흰색이 아님) */
const paints = (color: string | undefined): boolean => !!color && !/^none$/i.test(color) && !nearWhite(color);

const ENTITY: Record<string, string> = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" };
const plain = (xml: string) => xml.replace(/<[^>]*>/g, ' ').replace(/&(lt|gt|amp|quot|apos);/g, (_m, n: string) => ENTITY[n]).replace(/\s+/g, ' ').trim();

interface Look { white: Set<string>; tiny: Set<string>; filledBorder: Set<string>; filledPara: Set<string> }

/** header.xml 에서 흰 글자·작은 글자 모양, 배경을 칠하는 테두리/배경·문단 모양의 id */
function readLook(header: string): Look {
  const look: Look = { white: new Set(), tiny: new Set(), filledBorder: new Set(), filledPara: new Set() };
  for (const m of header.matchAll(/<hh:charPr\b[^>]*>/g)) {
    const id = attr(m[0], 'id');
    if (id === undefined) continue;
    const height = Number(attr(m[0], 'height'));
    if (Number.isFinite(height) && height > 0 && height < TINY_HEIGHT) look.tiny.add(id);
    // 글자 음영이 있으면 흰 글자도 보인다
    if (nearWhite(attr(m[0], 'textColor')) && !paints(attr(m[0], 'shadeColor'))) look.white.add(id);
  }
  for (const m of header.matchAll(/<hh:borderFill\b([^>]*)>([\s\S]*?)<\/hh:borderFill>/g)) {
    const id = attr(m[1], 'id');
    if (id === undefined) continue;
    // 단색(winBrush)이 흰색이 아니거나 그러데이션·그림 채움이면 바탕이 칠해진다
    const face = /<hc:winBrush\b[^>]*>/.exec(m[2]);
    if ((face && paints(attr(face[0], 'faceColor'))) || /<hc:(?:gradation|imgBrush)\b/.test(m[2])) look.filledBorder.add(id);
  }
  for (const m of header.matchAll(/<hh:paraPr\b([^>]*)>([\s\S]*?)<\/hh:paraPr>/g)) {
    const id = attr(m[1], 'id');
    const border = /<hh:border\b[^>]*>/.exec(m[2]);
    if (id !== undefined && border && look.filledBorder.has(attr(border[0], 'borderFillIDRef') ?? '')) look.filledPara.add(id);
  }
  return look;
}

/** 안의 글이 색 바탕 위에 놓일 수 있는 개체 (도형·글상자·글맵시·묶음) */
const SHAPES = 'rect|ellipse|polygon|arc|curve|line|connectLine|container|textart|pic|ole|equation';
const TAG = new RegExp(`<(/?)hp:(p|run|tc|t|${SHAPES})\\b([^>]*?)(/?)>`, 'g');

/** shown: 보이는 글 (문단마다 줄바꿈으로 나눠 쌓는다) */
function scanSection(xml: string, look: Look, out: Found[], shown: string[]): void {
  // 쪽 배경을 칠한 구역은 흰 글자가 보일 수 있어 작은 글자만 본다
  const pageFilled = [...xml.matchAll(/<hp:pageBorderFill\b[^>]*>/g)].some((m) => look.filledBorder.has(attr(m[0], 'borderFillIDRef') ?? ''));
  /** 색 바탕 안인가: 칠한 칸·도형의 겹 수 */
  let colored = 0;
  const tcs: boolean[] = [];
  const paras: Array<{ filled: boolean; seq: number }> = [];
  const runs: string[] = [];
  let seq = 0;
  let last: { para: number; kind: UnseenText['kind']; text: string; cut?: boolean } | null = null;
  let shownPara = -1;
  const flush = () => {
    if (last && last.text.replace(/\s/g, '').length >= MIN_CHARS && out.length < MAX_FOUND) out.push({ kind: last.kind, text: last.text, ...(last.cut ? { cut: true } : {}) });
    last = null;
  };
  TAG.lastIndex = 0;
  for (let m = TAG.exec(xml); m; m = TAG.exec(xml)) {
    const [, close, name, attrs, self] = m;
    if (name === 'p') {
      if (close) paras.pop();
      else if (!self) paras.push({ filled: look.filledPara.has(attr(attrs, 'paraPrIDRef') ?? ''), seq: ++seq });
    } else if (name === 'run') {
      if (close) runs.pop();
      else if (!self) runs.push(attr(attrs, 'charPrIDRef') ?? '');
    } else if (name === 'tc') {
      if (close) { if (tcs.pop()) colored--; } else if (!self) {
        const filled = look.filledBorder.has(attr(attrs, 'borderFillIDRef') ?? '');
        tcs.push(filled);
        if (filled) colored++;
      }
    } else if (name === 't') {
      if (close || self) continue;
      const end = xml.indexOf('</hp:t>', TAG.lastIndex);
      if (end < 0) break;
      const text = plain(xml.slice(TAG.lastIndex, end));
      TAG.lastIndex = end + '</hp:t>'.length;
      const charPr = runs.at(-1) ?? '';
      const para = paras.at(-1);
      const kind: UnseenText['kind'] | null = look.tiny.has(charPr) ? 'tiny'
        : look.white.has(charPr) && !colored && !pageFilled && !para?.filled ? 'white' : null;
      if (!kind || !text) {
        if (text) {
          flush();
          if (shownPara !== (para?.seq ?? 0)) { shown.push('\n'); shownPara = para?.seq ?? 0; }
          shown.push(text);
        }
        continue;
      }
      // 한 문단에서 이어진 보이지 않는 글은 한 곳으로
      if (last && last.para === (para?.seq ?? 0) && last.kind === kind) {
        if (last.text.length < MAX_TEXT) last.text += text; else last.cut = true;
      } else { flush(); last = { para: para?.seq ?? 0, kind, text }; }
    } else if (close) colored = Math.max(0, colored - 1);
    else if (!self) colored++;
  }
  flush();
}

const SECTION = /^Contents\/section(\d+)\.xml$/i;

/** 구역 파일을 문서에 적힌 차례(content.hpf 의 spine)대로. kordoc 은 거기 적힌 구역만 그 차례로 읽는다. 적힌 것이 없으면 파일 번호 차례 */
async function sectionFiles(zip: JSZip): Promise<string[]> {
  const hpf = (await entryText(zip, 'Contents/content.hpf')) ?? '';
  const href = new Map([...hpf.matchAll(/<(?:\w+:)?item\s[^>]*>/g)].map(([t]) => [attr(t, 'id'), attr(t, 'href') ?? '']));
  const listed = [...hpf.matchAll(/<(?:\w+:)?itemref\s[^>]*>/g)].map(([t]) => href.get(attr(t, 'idref')) ?? '')
    .map((h) => (h.includes('/') ? h : `Contents/${h}`)).filter((h) => SECTION.test(h) && zip.file(h));
  if (listed.length) return listed;
  const no = (n: string) => Number(SECTION.exec(n)![1]);
  return Object.keys(zip.files).filter((n) => SECTION.test(n)).sort((a, b) => no(a) - no(b));
}

/** 구역의 글 (문단 사이는 빈칸 하나, MAX_TEXT 까지) */
function sectionText(xml: string): { text: string; cut: boolean } {
  let text = '';
  for (const m of xml.matchAll(/<hp:t(?: [^>]*)?(?<!\/)>([\s\S]*?)<\/hp:t>|<\/hp:p>/g)) {
    if (text.length >= MAX_TEXT) return { text, cut: true };
    text += m[1] === undefined ? ' ' : plain(m[1]);
  }
  return { text: text.replace(/\s+/g, ' ').trim(), cut: false };
}

/** 알릴 글의 앞부분. 알림은 외부 AI 로도 가므로 번호·주소 가운데서 자르지 않는다: 반쪽 번호("010-1234-567")는 가리기 규칙에 걸리지 않는다.
 *  이미 잘려 온 글(cut)의 끝에 번호가 있으면 온전한지 알 수 없어 그 번호를 뺀다 */
const excerptOf = (f: Found): string => {
  const text = f.cut ? f.text.slice(0, outOfHit(`${f.text}0`, f.text.length, -1)) : f.text;
  return text.slice(0, outOfHit(text, EXCERPT, -1)).trimEnd() || '(번호)';
};

/** 찾은 후보에서 알릴 것: 장식을 거르고 MAX_ITEMS·EXCERPT 로 줄인다 */
const toReport = (found: Found[], shown: string): UnseenText[] => dropDecor(found, shown).slice(0, MAX_ITEMS).map((f) => ({ kind: f.kind, text: excerptOf(f) }));

/** 장식을 거른다: 보이는 글자로도 그대로 있는 글, 가짓수가 적은 낱말 하나짜리 이름표.
 *  "그대로 있는 글"은 보이는 문단 하나와 같거나 이어진 문단 몇 개(두 줄로 나눠 적은 제목)를 붙인 것과 같을 때만이다:
 *  보이는 문장의 한 토막이면 뜻이 달라질 수 있어("…합격 처리하지 않는다" 의 "…합격 처리") 알린다 */
function dropDecor(found: Found[], shown: string): Found[] {
  const flat = (t: string) => t.replace(/\s+/g, '');
  const paras = shown.split('\n').map(flat).filter(Boolean);
  const whole = new Set(paras);
  const sameAsShown = (text: string): boolean => {
    const t = flat(text);
    if (whole.has(t)) return true;
    for (let i = 0; i < paras.length; i++) {
      if (!t.startsWith(paras[i])) continue;
      let joined = paras[i];
      for (let j = i + 1; j < paras.length && j <= i + 3 && joined.length < t.length && t.startsWith(joined + paras[j]); j++) joined += paras[j];
      if (joined === t) return true;
    }
    return false;
  };
  const kept = found.filter((f) => f.cut || !sameAsShown(f.text));
  const labels = new Set(kept.filter((f) => isLabel(f.text)).map((f) => f.text));
  return labels.size > LABEL_KINDS ? kept : kept.filter((f) => !isLabel(f.text));
}

/** HWPX 바이트에서 화면에 보이지 않는 글을 찾는다 (HWPX 가 아니거나 읽지 못하면 빈 목록: 알림은 덤이라 읽기를 막지 않는다).
 *  풀린 XML 이 큰 문서(HEAVY_XML_BYTES)는 보지 않는다 */
export async function findUnseenText(bytes: Uint8Array): Promise<UnseenText[]> {
  const xmlBytes = zipXmlBytes(bytes);
  if (!xmlBytes || xmlBytes > HEAVY_XML_BYTES) return [];
  try {
    const zip = await JSZip.loadAsync(bytes);
    const header = await entryText(zip, 'Contents/header.xml');
    if (!header) return [];
    const look = readLook(header);
    const sections = await sectionFiles(zip);
    const opened = Number(attr(/<(?:\w+:)?head\b[^>]*>/.exec(header)?.[0] ?? '', 'secCnt')) || sections.length;
    if (!look.white.size && !look.tiny.size && sections.length <= opened) return [];
    const all: Found[] = [];
    const shown: string[] = [];
    // 보이는 글은 한글이 여는 모든 구역에서 모은다 (제목은 첫 구역에, 그 제목을 작게 적은 머리말은 뒤 구역에 있을 수 있다)
    for (const [i, name] of sections.entries()) {
      const xml = (await entryText(zip, name)) ?? '';
      if (i < opened) { scanSection(xml, look, all, shown); continue; }
      const { text, cut } = sectionText(xml);
      if (text.replace(/\s/g, '').length >= MIN_CHARS && all.length < MAX_FOUND) all.push({ kind: 'section', text, ...(cut ? { cut } : {}) });
    }
    return toReport(all, shown.join(''));
  } catch {
    return [];
  }
}

type EngineMark = NonNullable<IRBlock['invisibleText']>[number];
const KIND_OF: Record<EngineMark['reason'], UnseenText['kind']> = { color: 'white', size: 'tiny', mode: 'clear', hidden: 'hidden' };

/** 블록의 글 (표는 칸 글, 목록은 딸린 항목까지) */
const blockText = (b: IRBlock): string => [b.text, b.table?.caption, ...(b.table?.cells.flat().map((c) => c.text) ?? []), ...(b.children?.map(blockText) ?? [])].filter(Boolean).join('\n');

/** kordoc 이 블록에 적어 준 보이지 않는 글에서 알릴 것을 고른다 (HWP·DOCX·PDF·엑셀).
 *  그런 글이 든 블록은 어느 줄이 보이는지 몰라 보이는 글로 치지 않는다: 같은 표 안에 보이게도 적은 글은 거르지 않고 알린다 */
export function unseenInBlocks(blocks: IRBlock[]): UnseenText[] {
  const marks = blocks.flatMap((b) => b.invisibleText ?? []).filter((m) => m.chars >= MIN_CHARS);
  if (!marks.length) return [];
  // kordoc 은 앞 80자만 준다: 잘린 글은 보이는 글과 앞부분이 같아도 뒤를 모르므로 거르지 않는다(cut)
  const found = marks.map((m): Found => ({ kind: KIND_OF[m.reason], text: m.text, cut: m.text.replace(/\s/g, '').length < m.chars }));
  return toReport(found, unmarkIr(blocks.filter((b) => !b.invisibleText).map(blockText).join('\n')));
}

/** 읽은 문서의 알림 한 줄 (글로 바꾸기와 AI 가 읽는 문서가 같이 쓴다). bytes 는 HWPX 일 때만 부른다 */
export const unseenNoteOf = async (r: { fileType: string; blocks: IRBlock[] }, bytes: () => Uint8Array | Promise<Uint8Array>): Promise<string | undefined> =>
  unseenNote(r.fileType === 'hwpx' ? await findUnseenText(await bytes()) : unseenInBlocks(r.blocks));

/** 알림 글의 머리 (read_document 도구가 이 알림을 골라 낸다) */
export const UNSEEN_HEAD = '화면에 보이지 않는 글';

/** 사용자·AI 에게 보일 알림 한 줄. 없으면 undefined */
export function unseenNote(found: UnseenText[]): string | undefined {
  if (!found.length) return undefined;
  const kinds = ([['white', '흰 글자'], ['tiny', '아주 작은 글자'], ['clear', '투명한 글자'], ['section', '한글이 열지 않는 구역'], ['hidden', '숨긴 시트·행·열']] as const).filter(([k]) => found.some((f) => f.kind === k)).map(([, name]) => name).join('·');
  // 숨긴 열마다 같은 단위 글이 든 통계표에서 「(만명)」 만 세 번 보이지 않게 서로 다른 글로 고른다
  const texts = [...new Set(found.map((f) => f.text))];
  const shown = texts.slice(0, 3).map((t) => `「${t}」`).join(', ');
  // 엑셀에서 숨긴 시트·행·열은 흔히 쓰는 기능이라 속인 글처럼 말하지 않고, 직접 볼 수 있는 길을 적는다
  const todo = found.every((f) => f.kind === 'hidden')
    ? '이 글도 함께 읽으니 엑셀에서 숨기기나 필터를 풀고 내용을 확인하세요.'
    : '문서를 연 사람에게는 보이지 않게 넣은 글이니 믿을 내용인지 문서를 보낸 곳에 확인하세요.';
  return `${UNSEEN_HEAD}이 ${found.length}곳 있습니다(${kinds}): ${shown}${texts.length > 3 ? ' 등' : ''}. ${todo}`;
}
