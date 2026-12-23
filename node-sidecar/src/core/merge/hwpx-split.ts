/**
 * HWPX 서식 유지 나누기 — 합치기(hwpx-merge)의 반대. 한컴오피스 없이 XML 수준에서 자른다.
 *
 * 자르는 곳 (mode): section = 구역(section*.xml) 경계, pagebreak = 구역 경계 + 본문 맨 위 문단의 강제 쪽 나눔(pageBreak="1", Ctrl+Enter).
 * auto(기본) = 구역이 여럿이면 구역마다(합친 문서 되돌리기), 하나면 강제 쪽 나눔마다(표지·목차·본문).
 * 줄 배치로 정해지는 "쪽마다"는 한글 문서에서 정확히 알 수 없어 자르지 않는다.
 * 조각마다: 머리(글꼴·글자·문단 모양·스타일)는 그대로 두고, 본문은 그 조각의 문단만, 그림·바탕쪽·차트는 그 조각이 쓰는 것만.
 * 구역 중간에서 잘린 조각은 그 구역 첫 문단의 쪽 설정(secPr·단 설정)을 맨 앞에 붙여 용지·여백이 같다.
 * 앞 조각에서 정해 원래 이 조각 쪽에도 찍히던 머리말·꼬리말·쪽 번호도 조각 첫 문단에 옮긴다.
 * 줄 배치 정보(linesegarray)는 빼서 한글이 열 때 다시 배치한다.
 */

import JSZip from 'jszip';
import { DOMParser, XMLSerializer, type Element } from '@xmldom/xmldom';
import { ensureVersionXml, readManifest, sectionHrefs } from './hwpx-merge.js';
import { blankPng } from '../redact/preview.js';
import { DOM_WORKER_XML_BYTES, entryBytes, entryText, zipXmlBytes } from '../files/zip-read.js';
import { localOf, xmlKids, xmlRoot, type XmlKid } from '../files/xml-kids.js';
import { registerJob, runJob } from '../../infra/worker.js';
import { headOf } from '../../../studio-plugin/whole-cut.mjs';

type El = Element;

/** big: 이 글자 수를 넘는 요소는 통째로 DOM 으로 세우지 않고 자식 단위로 나눠 세운다 (시험이 작게 바꿔 나눠 세우는 길을 돌린다) */
export const SPLIT_TUNING = { big: 256 * 1024 };

const kids = (el: El): El[] => {
  const out: El[] = [];
  for (let n = el.firstChild; n; n = n.nextSibling) if (n.nodeType === 1) out.push(n as El);
  return out;
};
const local = (el: El) => el.localName ?? el.nodeName.replace(/^.*:/, '');

function dropLineseg(el: El) {
  for (const l of [...(el.getElementsByTagName('hp:linesegarray') as unknown as El[])]) l.parentNode?.removeChild(l);
}

/** 쪽 설정(secPr)·단 설정(colPr) 자체인 run 의 자식 */
const isSettings = (c: El) => local(c) === 'secPr' || (local(c) === 'ctrl' && kids(c).some((k) => local(k) === 'colPr'));
const isCols = (k: El) => local(k) === 'ctrl' && kids(k).some((x) => local(x) === 'colPr');
/** 같은 판정을 XML 글의 범위로 */
const hasKid = (xml: string, k: XmlKid, name: string) => { for (const x of xmlKids(xml, k.openEnd, k.closeStart)) if (x.name && localOf(x.name) === name) return true; return false; };
/** 이 요소 안(깊이 상관없이)에 그 이름의 요소가 있나 */
const hasInside = (xml: string, k: XmlKid, name: string): boolean => { for (const x of xmlKids(xml, k.openEnd, k.closeStart)) if (x.name && (x.name === name || hasInside(xml, x, name))) return true; return false; };
const isSettingsAt = (xml: string, k: XmlKid) => localOf(k.name) === 'secPr' || (localOf(k.name) === 'ctrl' && hasKid(xml, k, 'colPr'));

/** 구역 하나: XML 글과 맨 위 요소들의 범위. DOM 은 작은 조각만, 구역 뿌리로 감싸 세운다(이름공간 선언이 같아야 xmldom 이 같은 글을 낸다) */
interface Sec {
  xml: string;
  /** 구역 뿌리 바로 아래 요소(문단) */
  tops: XmlKid[];
  /** 조각 XML 의 앞머리(선언 + 뿌리 여는 태그, 첫 조각은 뿌리 바로 아래 주석·빈칸도)와 닫는 태그 */
  headFirst: string;
  headRest: string;
  close: string;
  /** 구역 첫 문단의 쪽 설정만 남긴 run */
  carrier: El | null;
  /** 조각 글을 구역 뿌리로 감싸 DOM 으로 (돌려주는 것은 감싼 뿌리) */
  parse(frag: string): El;
  /** parse 가 준 뿌리의 속을 다시 글로 */
  inner(w: El): string;
  /** 여는 태그의 속성 값 (없으면 null) */
  attr(k: XmlKid, name: string): string | null;
  /** 이 요소 안에 쪽 설정(hp:secPr)이 있나 */
  hasSecPr(k: XmlKid): boolean;
}

const selfClosed = (k: XmlKid) => k.openEnd === k.end;
/** 여는 태그만 (자식 없는 요소 꼴로) */
const openOnly = (xml: string, k: XmlKid) => (selfClosed(k) ? xml.slice(k.start, k.end) : `${xml.slice(k.start, k.openEnd - 1)}/>`);

const ATTR = /\s+([^\s=/>]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/y;
/** 여는 태그 글의 속성 값: 없으면 null, 글만으로는 DOM 과 같은 답을 못 내는 꼴(참조·줄바꿈이 든 값, 못 읽는 태그)이면 undefined */
function plainAttr(tag: string, name: string): string | null | undefined {
  ATTR.lastIndex = /^<[^\s/>]+/.exec(tag)?.[0].length ?? 0;
  let end = ATTR.lastIndex;
  for (let m = ATTR.exec(tag); m; m = ATTR.exec(tag)) {
    end = ATTR.lastIndex;
    if (m[1] !== name) continue;
    const v = m[2] ?? m[3];
    return /[&\t\r\n]/.test(v) ? undefined : v;
  }
  return /^\s*\/?>$/.test(tag.slice(end)) ? null : undefined;
}

function openSection(xml: string, parser: DOMParser, serializer: XMLSerializer): Sec {
  const root = xmlRoot(xml);
  const close = `</${root.name}>`;
  const wrapOpen = selfClosed(root) ? `${xml.slice(root.start, root.end - 2)}>` : xml.slice(root.start, root.openEnd);
  const parse = (frag: string) => parser.parseFromString(wrapOpen + frag + close, 'text/xml').documentElement as unknown as El;
  const empty = serializer.serializeToString(parse('') as never);
  const prefix = `${empty.slice(0, -2)}>`;
  const broken = () => new Error('HWPX 구조가 아니어서 나눌 수 없습니다.');
  if (!empty.endsWith('/>')) throw broken();
  const inner = (w: El) => {
    const s = serializer.serializeToString(w as never);
    if (s === empty) return '';
    if (!s.startsWith(prefix) || !s.endsWith(close)) throw broken();
    return s.slice(prefix.length, s.length - close.length);
  };
  const tops: XmlKid[] = [];
  let others = '';
  for (const k of xmlKids(xml, root.openEnd, root.closeStart)) {
    if (k.name) tops.push(k);
    else others += xml.slice(k.start, k.end);
  }
  // 문단을 뺀 뿌리(속성·이름공간 선언 그대로)를 한 번만 만든다.
  // 조각마다 구역 전체를 다시 쓰고 읽은 뒤 문단을 하나씩 지우면(removeChild) 쪽 나눔 6만 개 문서(59KB)에 13분·RSS 1.9GB 였다.
  // 뿌리 바로 아래 문단 아닌 것(주석·빈칸)은 그 구역의 첫 조각에만 (조각마다 넣으면 그것이 많은 문서에서 다시 제곱)
  const doc = parser.parseFromString(xml.slice(0, root.start) + wrapOpen + others + close, 'text/xml');
  const srcRoot = doc.documentElement as unknown as El;
  let prolog = '';
  for (let n = doc.firstChild; n && n !== doc.documentElement; n = n.nextSibling) prolog += serializer.serializeToString(n);
  const bare = srcRoot.cloneNode(false);
  const withOthers = srcRoot.cloneNode(false);
  for (let n = srcRoot.firstChild; n; n = n.nextSibling) if (n.nodeType !== 1) withOthers.appendChild(n.cloneNode(true));
  /** 문단을 붙이기 전까지의 조각 글: 뿌리가 비면 `<뿌리/>`, 아니면 `<뿌리>…</뿌리>` 로 끝난다 */
  const headOf = (shell: string) => {
    const t = serializer.serializeToString(parser.parseFromString(shell, 'text/xml'));
    if (t.endsWith('/>')) return `${t.slice(0, -2)}>`;
    if (!t.endsWith(close)) throw broken();
    return t.slice(0, t.length - close.length);
  };
  // 쪽 설정 자리는 글에서 한 번만 찾아 둔다 (run 마다 찾으면 run 이 많은 문단에서 제곱)
  const secPrs: number[] = [];
  for (let i = xml.indexOf('<hp:secPr'); i >= 0; i = xml.indexOf('<hp:secPr', i + 1)) if (/[\s/>]/.test(xml.charAt(i + 9))) secPrs.push(i);
  const sec: Sec = {
    xml, tops, close, parse, inner, carrier: null,
    headFirst: headOf(prolog + serializer.serializeToString(withOthers)),
    headRest: headOf(prolog + serializer.serializeToString(bare)),
    attr: (k, name) => {
      const tag = xml.slice(k.start, k.openEnd);
      if (!tag.includes(name)) return null;
      // 여는 태그의 속성을 앞에서부터 하나씩 읽어 글에서 바로 답하고, 참조·줄바꿈이 든 값과 못 읽는 꼴만 DOM 으로 (문단마다 DOM 을 세우지 않게).
      // 이름을 태그 글에서 바로 찾으면 다른 속성의 값이 ` pageBreak=` 로 끝날 때 그 닫는 따옴표부터를 값으로 읽는다
      const v = plainAttr(tag, name);
      return v !== undefined ? v : kids(parse(openOnly(xml, k)))[0]?.getAttribute(name) ?? null;
    },
    // 글에서 찾은 자리는 후보일 뿐이다: 주석·CDATA·처리 지시 안에 적힌 `<hp:secPr` 일 수 있어 요소로 있는지 한 번 더 본다
    hasSecPr: (k) => secPrs.some((i) => i >= k.openEnd && i < k.closeStart) && hasInside(xml, k, 'hp:secPr'),
  };
  sec.carrier = tops[0] ? settingsRun(sec, tops[0]) : null;
  return sec;
}

/** 구역 첫 문단에서 쪽 설정만 남긴 run (구역 중간에서 시작하는 조각의 첫 문단 맨 앞에 붙인다).
 *  머리말·쪽 번호·감추기는 뺀다: 머리말·쪽 번호는 조각마다 그때 살아 있는 것을 따로 넣고, 감추기는 원래 그 쪽에만 걸린다 */
function settingsRun(sec: Sec, first: XmlKid): El | null {
  const { xml } = sec;
  for (const run of xmlKids(xml, first.openEnd, first.closeStart)) {
    if (localOf(run.name) !== 'run' || !sec.hasSecPr(run)) continue;
    let frag = xml.slice(run.start, run.openEnd);
    for (const c of xmlKids(xml, run.openEnd, run.closeStart)) if (!c.name || isSettingsAt(xml, c)) frag += xml.slice(c.start, c.end);
    return parseUnder(sec, [first], `${frag}</${run.name}>`);
  }
  return null;
}

/** 머리말·꼬리말(쪽 종류별)·쪽 번호 컨트롤의 열쇠. 그 밖의 컨트롤이면 null */
function pageCtrlKey(ctrl: El): string | null {
  const inner = kids(ctrl)[0];
  if (!inner) return null;
  const name = local(inner);
  if (name === 'pageNum') return 'pageNum';
  if (name === 'header' || name === 'footer') return `${name}:${inner.getAttribute('applyPageType') || 'BOTH'}`;
  return null;
}

/** 문단에 나온 머리말·꼬리말·쪽 번호로 "지금 살아 있는 것" 표를 고친다 (한글은 앞에서 정한 것을 다음 쪽·구역에도 찍는다).
 *  문단에 단 정의가 있으면 마지막 것을 돌려준다. 컨트롤 하나씩만 DOM 으로 세운다 */
function trackPageCtrls(sec: Sec, p: XmlKid, live: Map<string, El>): El | null {
  const { xml } = sec;
  let cols: El | null = null;
  for (const run of xmlKids(xml, p.openEnd, p.closeStart)) {
    if (localOf(run.name) !== 'run') continue;
    for (const c of xmlKids(xml, run.openEnd, run.closeStart)) {
      if (localOf(c.name) !== 'ctrl') continue;
      let first = '';
      let hasCols = false;
      for (const x of xmlKids(xml, c.openEnd, c.closeStart)) {
        if (!x.name) continue;
        first ||= localOf(x.name);
        if (localOf(x.name) === 'colPr') hasCols = true;
      }
      if (!hasCols && first !== 'pageNum' && first !== 'header' && first !== 'footer') continue;
      const ctrl = parseUnder(sec, [p, run], xml.slice(c.start, c.end))!;
      if (hasCols) cols = ctrl;
      const key = pageCtrlKey(ctrl);
      if (!key) continue;
      // 양쪽(BOTH)은 홀·짝쪽 것을 덮는다
      if (key.endsWith(':BOTH')) for (const t of ['ODD', 'EVEN']) live.delete(key.replace('BOTH', t));
      live.delete(key);
      live.set(key, ctrl);
    }
  }
  return cols;
}

const declaresNs = (xml: string, k: XmlKid) => /\sxmlns[:=]/.test(xml.slice(k.start, k.openEnd));

/** 문단·run 안의 요소 하나를 따로 세운다. 위 요소(above, 바깥부터)가 제 태그에서 이름공간을 선언했으면 그 여는 태그로 감싸 세우고 겹을 벗긴다:
 *  구역 뿌리에만 감싸 세우면, 문단이 선언한 접두사를 머리말·쪽 번호 컨트롤이나 쪽 설정 run 이 쓰는 문서의 나누기가
 *  "NamespaceError" 영어 오류로 실패했다(구역을 통째로 세우던 때는 나뉘었다) */
function parseUnder(sec: Sec, above: XmlKid[], frag: string): El | null {
  const wraps = above.filter((k) => declaresNs(sec.xml, k));
  const open = wraps.map((k) => sec.xml.slice(k.start, k.openEnd)).join('');
  const close = wraps.map((k) => `</${k.name}>`).reverse().join('');
  let el: El | undefined = kids(sec.parse(open + frag + close))[0];
  for (let i = 0; el && i < wraps.length; i++) el = kids(el)[0];
  return el ?? null;
}

/** 제 여는 태그에서 이름공간을 선언한 요소의 속을 세우는 길: 구역 뿌리 안에 그 여는 태그로 한 겹 더 감싼다
 *  (속만 뿌리에 감싸 세우면 선언이 없어 xmldom 이 NamespaceError 로 던진다). parse 는 그 요소를, inner 는 그 요소의 속 글을 준다 */
function scoped(sec: Sec, k: XmlKid): Sec {
  const openTag = sec.xml.slice(k.start, k.openEnd);
  const empty = sec.inner(sec.parse(openOnly(sec.xml, k)));
  const prefix = `${empty.slice(0, -2)}>`;
  const close = `</${/^<([^\s/>]+)/.exec(empty)![1]}>`;
  return {
    ...sec,
    parse: (frag) => kids(sec.parse(`${openTag}${frag}</${k.name}>`))[0],
    inner: (w) => {
      const t = sec.inner(w.parentNode as unknown as El);
      if (t === empty) return '';
      if (!t.startsWith(prefix) || !t.endsWith(close)) throw new Error('HWPX 구조가 아니어서 나눌 수 없습니다.');
      return t.slice(prefix.length, t.length - close.length);
    },
  };
}

/** 요소 하나를 조각에 실을 글로: xmldom 으로 읽어 다시 쓴 것과 같은 글이되, 큰 요소는 여는 태그와 자식 묶음을 따로 세운다
 *  (요소의 글 = 여는 태그 + 자식들의 글 + 닫는 태그). 줄 배치 정보는 빼고, hp:t 의 글은 texts 에 차례로 모은다.
 *  edit: 여는 태그 고치기, lead: 속 맨 앞에 넣을 글, insert: 속의 그 자리(자식이 시작하는 자리나 속이 끝나는 자리)에 넣을 글 */
function emit(sec: Sec, k: XmlKid, texts: string[], opts: { edit?: (el: El) => void; lead?: string; insert?: { at: number; text: string } } = {}): string {
  const { xml } = sec;
  const { insert } = opts;
  const w = sec.parse(openOnly(xml, k));
  opts.edit?.(kids(w)[0]);
  const open = sec.inner(w);
  // 이 요소가 이름공간을 선언했으면 속은 그 선언 안에서 세운다
  const within = !selfClosed(k) && declaresNs(xml, k) ? scoped(sec, k) : sec;
  const parts: string[] = opts.lead ? [opts.lead] : [];
  let from = -1;
  let to = -1;
  const flush = () => {
    if (from < 0) return;
    const c = within.parse(xml.slice(from, to));
    for (const t of [...(c.getElementsByTagName('hp:t') as unknown as El[])]) texts.push(t.textContent ?? '');
    dropLineseg(c);
    parts.push(within.inner(c));
    from = -1;
  };
  for (const c of xmlKids(xml, k.openEnd, k.closeStart)) {
    if (insert && insert.at === c.start) { flush(); parts.push(insert.text); }
    if (c.name === 'hp:linesegarray') { flush(); continue; }
    const holds = !!insert && !!c.name && !selfClosed(c) && insert.at >= c.openEnd && insert.at <= c.closeStart;
    // hp:t 는 글을 통째로 모아야 한다
    if (holds || (c.name && c.name !== 'hp:t' && c.end - c.start > SPLIT_TUNING.big)) {
      flush();
      parts.push(emit(within, c, texts, { insert }));
      continue;
    }
    if (from < 0) from = c.start;
    to = c.end;
    if (to - from > SPLIT_TUNING.big) flush();
  }
  flush();
  if (insert && !selfClosed(k) && insert.at === k.closeStart) parts.push(insert.text);
  // 자식이 없으면 xmldom 처럼 `<a/>` (DOM 이 노드로 세우지 않는 빈 CDATA 만 든 요소도)
  const body = parts.join('');
  if (!body) return open;
  return `${open.slice(0, -2)}>${body}</${/^<([^\s/>]+)/.exec(open)![1]}>`;
}

export interface SplitHwpxResult {
  parts: Uint8Array[];
  /** 조각마다 첫 글 (파일 이름·안내용) */
  titles: string[];
  sections: number;
  pageBreaks: number;
}

const squeeze = (t: string) => t.replace(/\s+/g, ' ').trim();
const textOf = (el: El) => squeeze([...(el.getElementsByTagName('hp:t') as unknown as El[])].map((t) => t.textContent ?? '').join(''));

/** HWPX 바이트 → 구역·강제 쪽 나눔마다 나눈 HWPX 바이트들 */
export type SplitMode = 'auto' | 'section' | 'pagebreak';

registerJob('hwpx-split', ({ bytes, mode }: { bytes: Uint8Array; mode: SplitMode }) => splitHere(bytes, mode));

/** 큰 문서(풀린 XML 8MB~)는 작업자 스레드에서 나눈다: 구역을 통째로 DOM 으로 세워 엔진 스레드에서 하면 2만 행 표 문서(XML 66MB)의
 *  "나눌 곳이 없습니다" 한 줄에 엔진이 4.3초 멈추고 RSS 2.7GB 가 끝난 뒤에도 남았다. 멈추면 작업자를 끝낸다 */
export function splitHwpx(bytes: Uint8Array, mode: SplitMode = 'auto', signal?: AbortSignal): Promise<SplitHwpxResult> {
  if (zipXmlBytes(bytes) < DOM_WORKER_XML_BYTES) return splitHere(bytes, mode, signal);
  return runJob<SplitHwpxResult>('hwpx-split', { bytes, mode }, { signal }).result;
}

async function splitHere(bytes: Uint8Array, mode: SplitMode = 'auto', signal?: AbortSignal): Promise<SplitHwpxResult> {
  const src = await JSZip.loadAsync(bytes);
  const hpfPath = Object.keys(src.files).find((n) => /content\.hpf$/i.test(n));
  if (!hpfPath || !src.file('Contents/header.xml')) throw new Error('HWPX 구조가 아니어서 나눌 수 없습니다.');
  const hpfText = (await entryText(src, hpfPath))!;
  const manifest = readManifest(hpfText);
  const hrefs = sectionHrefs(manifest);
  const parser = new DOMParser();
  const serializer = new XMLSerializer();
  const atBreaks = mode === 'pagebreak' || (mode === 'auto' && hrefs.length < 2);
  const nowhere = () => new Error(atBreaks ? '나눌 곳이 없습니다. 구역이 하나이고 강제 쪽 나눔(Ctrl+Enter)도 없는 문서입니다.' : '나눌 곳이 없습니다. 구역이 하나뿐인 문서입니다. 강제 쪽 나눔마다 나누기를 고르세요.');
  // 구역이 하나뿐이고 그 XML 에 강제 쪽 나눔 표시가 한 곳도 없으면 DOM 을 세우지 않고도 나눌 곳이 없음을 안다
  // (2만 행 표 문서, XML 66MB: 이 한 줄을 알리려고 2.9초·RSS 2.7GB 를 썼다)
  // 여기서 푼 구역 글은 아래에서 다시 쓴다 (두 번 풀면 푼 양 상한을 두 번 센다)
  // 값 "1" 은 DOM 이 읽는 대로 본다: 문자 참조(&#49;·&#x31;)로 적은 것도 DOM 에서는 "1" 이라 예전에는 나뉘었다
  const only = hrefs.length < 2 && atBreaks && hrefs[0] ? await entryText(src, hrefs[0]) : undefined;
  if (hrefs.length < 2 && (!atBreaks || !/\bpageBreak\s*=\s*["'](?:1|&#0*49;|&#[xX]0*31;)["']/.test(only || ''))) throw nowhere();

  // 조각: [구역 경로, 맨 위 요소들의 범위, 구역의 첫 조각인지]. 구역 XML 은 통째로 DOM 으로 세우지 않고 맨 위 요소의 범위만 찾는다
  // (2만 행 표 문서, XML 66MB: DOM 으로 세우면 작업자 하나가 5GB 를 넘겨 메모리 부족으로 끝났다)
  const pieces: Array<{ href: string; paras: XmlKid[]; first: boolean }> = [];
  const secs = new Map<string, Sec>();
  let pageBreaks = 0;
  for (const href of hrefs) {
    signal?.throwIfAborted();
    const xml = only !== undefined && href === hrefs[0] ? only : await entryText(src, href);
    if (!xml) continue;
    const sec = openSection(xml, parser, serializer);
    secs.set(href, sec);
    let cur: XmlKid[] = [];
    let first = true;
    for (const [i, p] of sec.tops.entries()) {
      if (atBreaks && i > 0 && localOf(p.name) === 'p' && sec.attr(p, 'pageBreak') === '1' && cur.length) {
        pieces.push({ href, paras: cur, first });
        cur = [];
        first = false;
        pageBreaks++;
      }
      cur.push(p);
    }
    if (cur.length) pieces.push({ href, paras: cur, first });
  }
  if (pieces.length < 2) throw nowhere();

  // 구역 밖 XML(머리·바탕쪽·차트·설정)은 조각마다 같다: 한 번만 풀고 그 안의 차트·그림 참조도 한 번만 찾는다
  // (조각마다 모든 XML 을 한꺼번에 풀면 조각 수 × 머리 크기만큼 푼다)
  const binItems = manifest.items.filter((it) => /^BinData\//i.test(it.href) && it.id);
  const usesBins = (t: string) => new Set(binItems.filter((it) => t.includes(`"${it.id}"`)).map((it) => it.id));
  const chartRefs = (t: string) => [...t.matchAll(/\bchartIDRef="([^"]*)"/g)].map((m) => m[1]);
  const fixed = new Map<string, { charts: string[]; bins: Set<string> }>();
  for (const name of Object.keys(src.files)) {
    if (src.files[name].dir || !/\.xml$/i.test(name) || hrefs.includes(name) || name === 'Contents/section0.xml') continue;
    signal?.throwIfAborted();
    const t = (await entryText(src, name)) ?? '';
    fixed.set(name, { charts: /^Chart\//i.test(name) ? [] : chartRefs(t), bins: usesBins(t) });
  }
  const header = parser.parseFromString((await entryText(src, 'Contents/header.xml'))!, 'text/xml');
  // 이미 구역 하나(secCnt="1")라고 적힌 머리는 원본 그대로 둔다: 조각마다 다시 쓰면 머리(87KB)를 조각 수만큼 다시 압축한다(조각 1천 개에 10초)
  let headerXml: string | null = null;
  if (header.documentElement?.getAttribute('secCnt') !== '1') {
    header.documentElement?.setAttribute('secCnt', '1');
    headerXml = serializer.serializeToString(header);
  }
  const mimetype = await entryBytes(src, 'mimetype');
  let blank: Buffer | undefined;

  const parts: Uint8Array[] = [];
  const titles: string[] = [];
  /** 이 조각 앞에서 정해져 아직 살아 있는 머리말·꼬리말·쪽 번호 */
  const live = new Map<string, El>();
  /** 지금 살아 있는 단 정의(구역 첫 문단 것, 또는 구역 중간 다단 설정 나누기). 구역 중간에서 시작하는 조각은 이것으로 */
  let liveCols: El | null = null;
  for (const [index, piece] of pieces.entries()) {
    signal?.throwIfAborted();
    const zip = new JSZip();
    Object.assign(zip.files, src.files);
    const sec = secs.get(piece.href)!;
    const inherited = [...live.values()];
    // 구역 중간에서 시작하는 조각은 그 앞에서 마지막으로 정해진 단을 이어 쓴다: 구역 첫 문단의 단(1단)만 붙여 2단 영역이 한 단 폭으로 퍼졌다
    const inheritedCols = piece.first ? null : liveCols;
    for (const p of piece.paras) liveCols = trackPageCtrls(sec, p, live) ?? liveCols;
    const settings = piece.first ? null : sec.carrier;
    const out: string[] = [piece.first ? sec.headFirst : sec.headRest];
    /** 맨 위 요소마다 그 글 (파일 이름·미리보기 글) */
    const texts: string[] = [];

    // 조각 첫 문단: 쪽 설정은 여기에 넣는다 (따로 빈 문단을 만들면 조각 맨 위에 빈 줄이 생긴다)
    let lead = '';
    let insert: { at: number; text: string } | undefined;
    let placed = !inherited.length;
    if (settings) {
      const w = sec.parse('');
      const s = w.ownerDocument!.importNode(settings as never, true) as unknown as El;
      const own = kids(s).find(isCols);
      if (own && inheritedCols) s.replaceChild(w.ownerDocument!.importNode(inheritedCols as never, true) as never, own as never);
      w.appendChild(s as never);
      if (!placed && s.getElementsByTagName('hp:secPr').length > 0) {
        const after = kids(s).find((k) => !isSettings(k)) ?? null;
        for (const ctrl of inherited) s.insertBefore(w.ownerDocument!.importNode(ctrl as never, true), after);
        placed = true;
      }
      // 넣는 쪽 설정·머리말 안의 줄 배치 정보도 뺀다
      dropLineseg(w);
      lead = sec.inner(w);
    }
    const head = piece.paras[0];
    if (!placed) {
      // 앞 조각에서 정한 머리말·꼬리말·쪽 번호는 쪽 설정이 든 run 의 설정 바로 뒤에
      const run = [...xmlKids(sec.xml, head.openEnd, head.closeStart)].find((r) => localOf(r.name) === 'run' && sec.hasSecPr(r));
      if (run) {
        const after = [...xmlKids(sec.xml, run.openEnd, run.closeStart)].find((k) => k.name && !isSettingsAt(sec.xml, k));
        const w = sec.parse('');
        for (const ctrl of inherited) w.appendChild(w.ownerDocument!.importNode(ctrl as never, true));
        dropLineseg(w);
        insert = { at: after ? after.start : run.closeStart, text: sec.inner(w) };
      }
    }
    const headText: string[] = [];
    out.push(emit(sec, head, headText, { edit: (el) => el.setAttribute('pageBreak', '0'), lead, insert }));
    texts.push(squeeze(headText.join('')));

    // 나머지 문단: 작은 것은 모아서 한 번에 DOM 으로, 큰 것(큰 표가 든 문단)은 자식 단위로 나눠서
    let held: XmlKid[] = [];
    let size = 0;
    const flush = async () => {
      if (!held.length) return;
      const w = sec.parse(held.map((k) => sec.xml.slice(k.start, k.end)).join(''));
      for (const el of kids(w)) texts.push(textOf(el));
      dropLineseg(w);
      out.push(sec.inner(w));
      held = [];
      size = 0;
      // 문단이 아주 많은 조각(6만 개)도 엔진이 다른 요청·멈춤을 받게 사이사이 숨을 돌린다
      await new Promise((r) => setImmediate(r));
      signal?.throwIfAborted();
    };
    for (let i = 1; i < piece.paras.length; i++) {
      const p = piece.paras[i];
      if (p.end - p.start > SPLIT_TUNING.big) {
        await flush();
        const t: string[] = [];
        out.push(emit(sec, p, t));
        texts.push(squeeze(t.join('')));
        continue;
      }
      held.push(p);
      size += p.end - p.start;
      if (size > SPLIT_TUNING.big || held.length >= 2000) await flush();
    }
    await flush();
    out.push(sec.close);
    titles.push(headOf(texts.find(Boolean) ?? '', 40));

    // 구역 하나만 남긴다: 이 조각의 구역을 section0 으로 (항목 id 도. 원래 id 를 두면 조각을 차례를 바꿔 다시 합칠 때 같은 id 가 둘이 된다)
    for (const href of hrefs) zip.remove(href);
    const sectionXml = out.join('');
    zip.file('Contents/section0.xml', sectionXml);
    let hpf = hpfText;
    const keepItem = manifest.items.find((i) => i.href === piece.href);
    for (const it of manifest.items.filter((i) => hrefs.includes(i.href))) {
      const re = new RegExp(`<opf:item\\s${it.attrs.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\/>`);
      hpf = hpf.replace(re, it === keepItem ? `<opf:item ${it.attrs.replace(/\bid="[^"]*"/, 'id="section0"').replace(/\bhref="[^"]*"/, 'href="Contents/section0.xml"')}/>` : '');
    }
    hpf = hpf.replace(/<opf:itemref\s[^>]*idref="([^"]*)"[^>]*\/>/g, (m, id) => {
      if (!manifest.items.some((i) => i.id === id && hrefs.includes(i.href))) return m;
      return id === keepItem?.id ? m.replace(/\bidref="[^"]*"/, 'idref="section0"') : '';
    });

    // 바탕쪽·차트도 이 조각 구역이 가리키는 것만 남긴다. 조각마다 원본 묶음 전체에서 시작해서, 두면 조각 하나만 보내도 다른 조각(다른 부서)의
    // 바탕쪽 글·차트 숫자가 딸려 간다. 바탕쪽을 먼저 빼야 그 바탕쪽만 쓰던 차트·그림도 뒤에서 빠진다
    const drop = (name: string) => {
      zip.remove(name);
      const it = manifest.items.find((i) => i.href === name);
      if (it) hpf = hpf.replace(new RegExp(`<opf:item\\s${it.attrs.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\/>`), '');
    };
    const masters = new Set([...sectionXml.matchAll(/<hp:masterPage(?=[\s/>])[^>]*>/g)].map((m) => kids(sec.parse(m[0].endsWith('/>') ? m[0] : `${m[0].slice(0, -1)}/>`))[0]?.getAttribute('idRef')));
    for (const name of Object.keys(zip.files).filter((n) => /^Contents\/masterpage[^/]*\.xml$/i.test(n))) {
      if (!masters.has(manifest.items.find((i) => i.href === name)?.id ?? name.replace(/^.*\/|\.xml$/gi, ''))) drop(name);
    }
    const kept = () => Object.keys(zip.files).filter((n) => fixed.has(n)).map((n) => fixed.get(n)!);
    const charts = new Set([...chartRefs(sectionXml), ...kept().flatMap((f) => f.charts)]);
    for (const name of Object.keys(zip.files).filter((n) => /^Chart\/[^/]+$/i.test(n) && !charts.has(n))) drop(name);

    // 그림: 이 조각(과 머리·바탕쪽)이 쓰지 않는 것은 뺀다. 두면 조각 하나만 보내도 다른 조각의 그림이 모두 딸려 가고,
    // 조각 수만큼 용량이 불어난다
    const bins = new Set([...usesBins(sectionXml), ...kept().flatMap((f) => [...f.bins])]);
    for (const it of manifest.items) {
      if (!/^BinData\//i.test(it.href) || !it.id || bins.has(it.id)) continue;
      zip.remove(it.href);
      hpf = hpf.replace(new RegExp(`<opf:item\\s${it.attrs.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\/>`), '');
    }
    zip.file(hpfPath, hpf);

    // 미리보기: 원본 첫 쪽의 글과 그림이 조각마다 그대로 들어 있다 → 글은 이 조각의 글로, 그림은 첫 조각만 남긴다
    // (조각은 쪽이 바뀌는 곳에서 나뉘므로 첫 쪽 그림은 첫 조각의 내용이다)
    const preview = headOf(texts.filter(Boolean).join('\r\n'), 1000);
    for (const f of zip.file(/^Preview\/PrvText\.txt$/i)) zip.file(f.name, preview);
    if (index > 0) for (const f of zip.file(/^Preview\/PrvImage\./i)) zip.file(f.name, blank ??= await blankPng(), { compression: 'STORE' });
    if (headerXml !== null) zip.file('Contents/header.xml', headerXml);
    ensureVersionXml(zip);
    if (mimetype) zip.file('mimetype', mimetype, { compression: 'STORE' });
    parts.push(await zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE', compressionOptions: { level: 6 } }));
  }
  return { parts, titles, sections: hrefs.length, pageBreaks };
}
