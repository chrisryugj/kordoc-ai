/** XLSX 서식 유지 수합 — 시트 레벨 병합 + 스타일 병합 */

import { readFile, mkdir } from 'node:fs/promises';
import { atomicWriteFile } from '../files/io.js';
import { dirname, basename } from 'node:path';
import JSZip from 'jszip';
import { DOMParser } from '@xmldom/xmldom';
import { sendProgress } from '../../infra/progress.js';
import { logger } from '../../infra/logger.js';
import type { MergeFailure, MergeFilesParams, MergeFilesResult } from './types.js';
import { stemOf } from '../output/index.js';
import { entryText } from '../files/zip-read.js';
import { errorText } from '../errors.js';
import { replaceSpans, xmlSpans, type XmlSpan } from '../files/xml-scan.js';
import { outOfPair } from '../../../studio-plugin/whole-cut.mjs';

const RESAVE = '통합 문서의 시트 목록을 읽지 못했습니다. 엑셀에서 열어 다른 이름으로 저장(xlsx)한 뒤 다시 넣으세요.';
const EMPTY = '내용이 없는 빈 파일(0바이트)입니다. 저장이 끝나지 않았을 수 있으니 원본을 다시 받아 넣으세요.';
const LOCKED = '암호가 걸린 파일이라 열 수 없습니다. 엑셀에서 암호를 풀어 다시 저장한 뒤 넣으세요.';
const OLD_XLS = '이름만 xlsx 이고 예전 엑셀 형식(xls)인 파일입니다. 엑셀에서 열어 xlsx 로 다시 저장한 뒤 넣으세요.';
const READ_FAILED = '이 파일을 읽지 못해 넣지 못했습니다. 원래 프로그램에서 열리는지 확인하세요.';
/** 까닭을 그대로 알릴 오류 (그 밖의 오류는 READ_FAILED 로) */
const KNOWN = new Set([RESAVE, EMPTY, LOCKED, OLD_XLS]);
/** 암호 건 xlsx·예전 xls 는 zip 이 아니라 OLE 복합 문서다. 암호 건 것에는 EncryptionInfo 항목이 있다 */
const OLE_MAGIC = Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
const ENCRYPTION_INFO = Buffer.from('EncryptionInfo', 'utf16le');

/* eslint-disable @typescript-eslint/no-explicit-any */

function parseXml(text: string): any {
  return new DOMParser().parseFromString(text, 'text/xml');
}

function getElements(parent: any, tagName: string): any[] {
  const nodes = parent.getElementsByTagName(tagName);
  const result: any[] = [];
  for (let i = 0; i < nodes.length; i++) result.push(nodes[i]);
  return result;
}

// ─── shared strings 파싱 ────────────────────────────────

/** 공유 문자열마다 칸 안 글(<is> 안에 넣을 XML). 칸 안 일부 서식(서식 있는 글: 글자마다 굵게·색)은 원래 XML 그대로 옮긴다.
 *  이름공간 접두사가 붙은 꼴은 시트에 그 선언이 없을 수 있어 글만 옮긴다 */
function parseSharedStringsText(xml: string): string[] {
  const doc = parseXml(xml);
  const strings: string[] = [];
  const siList = getElements(doc.documentElement, 'si');
  const raw = [...xml.matchAll(/<si\b[^>]*?(?:\/>|>([\s\S]*?)<\/si>)/g)].map((m) => m[1] ?? '');
  for (const [i, si] of siList.entries()) {
    if (raw.length === siList.length && /<r\b[^>]*>\s*<rPr\b/.test(raw[i]) && !/<\/?[\w.-]+:/.test(raw[i])) { strings.push(raw[i]); continue; }
    // 읽는 법 표기(rPh, 한자 위의 후리가나)는 본문이 아니다
    const tElements = getElements(si, 't').filter((t: any) => t.parentNode?.nodeName !== 'rPh');
    const text = tElements.map((t: any) => t.textContent ?? '').join('');
    // 앞뒤 빈칸·줄바꿈은 지키라고 적어야 엑셀이 버리지 않는다
    const keep = /^\s|\s$|\n/.test(text) ? ' xml:space="preserve"' : '';
    strings.push(`<t${keep}>${text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')}</t>`);
  }
  return strings;
}

// ─── workbook 파싱 ──────────────────────────────────────

interface SheetInfo {
  name: string;
  sheetId: string;
  rId: string;
  /** hidden · veryHidden (숨긴 시트는 합본에서도 숨긴다) */
  state?: string;
}

function parseWorkbook(xml: string): SheetInfo[] {
  const doc = parseXml(xml);
  const sheets: SheetInfo[] = [];
  const els = getElements(doc.documentElement, 'sheet');
  for (const el of els) {
    sheets.push({
      name: el.getAttribute('name') ?? `Sheet${sheets.length + 1}`,
      sheetId: el.getAttribute('sheetId') ?? '',
      rId: el.getAttribute('r:id') ?? '',
      // visible 은 숨긴 것이 아니다 (그렇게 적는 프로그램이 있다)
      ...(/^(?:hidden|veryHidden)$/.test(el.getAttribute('state') ?? '') ? { state: el.getAttribute('state') } : {}),
    });
  }
  return sheets;
}

function parseRels(xml: string): Map<string, string> {
  const doc = parseXml(xml);
  const map = new Map<string, string>();
  const rels = getElements(doc.documentElement, 'Relationship');
  for (const rel of rels) {
    const id = rel.getAttribute('Id');
    const target = rel.getAttribute('Target');
    if (id && target) map.set(id, target);
  }
  return map;
}

function resolveSharedStrings(sheetXml: string, strings: string[]): string {
  // 칸 하나씩 본다 (값 없는 t="s" 칸에서 다음 칸의 <v> 까지 먹으면 시트가 깨진다).
  // 정규식(`<c…>[\s\S]*?</c>`)은 닫히지 않는 칸마다 시트 끝까지 훑어(제곱 시간) 받은 파일 하나로 엔진이 멈춘다 → xmlSpans
  return replaceSpans(sheetXml, xmlSpans(sheetXml, '<c', '</c>'), (full, cell) => {
    const empty = cell.head.endsWith('/>');
    const attrs = cell.head.slice(2, empty ? -2 : -1);
    const tail = empty ? '/>' : `>${cell.inner}</c>`;
    const body = empty ? undefined : cell.inner;
    if (!/\bt="s"/.test(attrs)) return full;
    const index = body?.match(/<v>(\d+)<\/v>/)?.[1];
    if (index === undefined) return `<c${attrs.replace(/\s*\bt="s"/, '')}${tail === '/>' ? '/>' : `>${body ?? ''}</c>`}`;
    const inner = strings[parseInt(index, 10)] ?? '<t></t>';
    return `<c${attrs.replace(/\bt="s"/, 't="inlineStr"')}><is>${inner}</is></c>`;
  });
}

const xmlText = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const xmlAttr = (s: string) => xmlText(s).replace(/"/g, '&quot;');
const reEsc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** 엑셀이 받는 시트 이름으로 — \ / ? * [ ] : 는 못 쓰고, 앞뒤 ' 도 안 되고, 31자까지 (파일 이름을 그대로 쓰면 통합 문서가 깨진다) */
export function safeSheetName(raw: string): string {
  const s = raw.replace(/[\\/?*[\]:]/g, ' ').replace(/^'+|'+$/g, '').replace(/\s+/g, ' ').trim();
  return s.slice(0, outOfPair(s, 31, -1)).trim() || 'Sheet';
}

/** existing 은 소문자로 담는다 (엑셀은 시트 이름의 대소문자를 가리지 않는다) */
function uniqueSheetName(name: string, existing: Set<string>): string {
  const base = safeSheetName(name);
  if (!existing.has(base.toLowerCase())) return base;
  for (let i = 2; ; i++) {
    const tail = ` (${i})`;
    const candidate = base.slice(0, outOfPair(base, 31 - tail.length, -1)).trimEnd() + tail;
    if (!existing.has(candidate.toLowerCase())) return candidate;
  }
}

/** 수식 속 시트 참조의 이름 바꾸기 ('가 나'!A1 · 가나!A1). 글은 XML 에 적힌 그대로(&amp; 등) 받는다.
 *  합치면서 시트 이름이 바뀌는데 수식을 그대로 두면 다시 계산할 때 다른 파일의 같은 이름 시트 값을 가져온다 */
export function renameSheetRefs(formula: string, renames: Map<string, string>): string {
  if (!renames.size) return formula;
  // 큰따옴표 안의 글("주의:필독!")은 시트 참조가 아니다 → 글 밖에서만 바꾼다
  return formula.replace(/"[^"]*"|&quot;[\s\S]*?&quot;|(?:[^"&]|&(?!quot;))+/g, (part) => (part[0] === '"' || part.startsWith('&quot;') ? part : renameRefsOutside(part, renames)));
}

function renameRefsOutside(formula: string, renames: Map<string, string>): string {
  // 여러 시트에 걸친 참조('1월:12월'!C5 · Sheet1:Sheet3!A1)는 양 끝 이름을 함께 바꿔 한 따옴표 안에 적는다.
  // 맨 이름 꼴은 앞이 "!" 면 칸 범위다 (Sheet1!A1:Sheet1!B1 의 "A1:Sheet1!")
  const span = (a: string, b: string, whole: string) => {
    if (!renames.has(a) && !renames.has(b)) return whole;
    return xmlText(`'${(renames.get(a) ?? a).replace(/'/g, "''")}:${(renames.get(b) ?? b).replace(/'/g, "''")}'!`);
  };
  const plain = (s: string) => s.replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/''/g, "'");
  formula = formula
    .replace(/(?<![\p{L}\p{N}_.'\]])'((?:[^':]|'')+):((?:[^':]|'')+)'!/gu, (whole, a: string, b: string) => span(plain(a), plain(b), whole))
    .replace(/(?<![\p{L}\p{N}_.'\]!$])([\p{L}_][\p{L}\p{N}_.]*):([\p{L}_][\p{L}\p{N}_.]*)!/gu, (whole, a: string, b: string) => span(a, b, whole));
  const table = new Map<string, string>();
  for (const [from, to] of renames) {
    const next = xmlText(`'${to.replace(/'/g, "''")}'!`);
    table.set(xmlText(`'${from.replace(/'/g, "''")}'!`), next);
    if (/^[\p{L}_][\p{L}\p{N}_.]*$/u.test(from)) table.set(xmlText(`${from}!`), next);
  }
  const alt = [...table.keys()].sort((a, b) => b.length - a.length).map(reEsc).join('|');
  return formula.replace(new RegExp(`(?<![\\p{L}\\p{N}_.'\\]])(?:${alt})`, 'gu'), (m) => table.get(m) ?? m);
}

/** 수식 속 이름 정의의 이름 바꾸기 (names 의 열쇠는 소문자). 따옴표 안(글·시트 이름)·대괄호 안(표의 열 이름)과 함수 이름·시트 이름·칸 주소는 건드리지 않는다.
 *  같은 서식의 파일은 같은 이름을 쓴다 → 뒤 파일의 이름을 그대로 두면 그 수식이 앞 파일의 범위를 읽는다 */
export function renameDefinedNames(formula: string, names: Map<string, string>): string {
  if (!names.size) return formula;
  // 칸·열 범위의 글자(A:B · A1:B2)는 이름이 아니다 → 콜론에 붙은 낱말은 건드리지 않는다
  return formula.replace(/"[^"]*"|&quot;[\s\S]*?&quot;|'[^']*'|\[[^\]]*\]|(?:[^"'[&]|&(?!quot;))+/g, (part) => (part[0] === '"' || part[0] === "'" || part[0] === '[' || part.startsWith('&quot;')
    ? part
    : part.replace(/(?<![\p{L}\p{N}_.\\!$&:])[\p{L}_\\][\p{L}\p{N}_.\\]*(?![\p{L}\p{N}_.\\(![:])/gu, (id) => names.get(id.toLowerCase()) ?? id)));
}

/** 시트 안의 수식(셀·조건부 서식·유효성 검사)과 문서 안 링크에서 시트 이름·이름 정의 바꾸기 */
function renameInSheet(xml: string, renames: Map<string, string>, names: Map<string, string>): string {
  if (!renames.size && !names.size) return xml;
  return xml
    .replace(/(<((?:\w+:)?(?:f|formula|formula1|formula2))\b[^>]*>)([^<]*)(<\/\2>)/g, (_, open, _tag, body, close) => open + renameDefinedNames(renameSheetRefs(body, renames), names) + close)
    .replace(/(<hyperlink\b[^>]*\blocation=")([^"]*)(")/g, (_, a, loc, z) => a + renameSheetRefs(loc, renames) + z);
}

/** 옮기지 않는 딸린 부품의 종류 → 안내에 쓸 말 (인쇄 설정·메모 도형 틀은 알릴 것이 없다) */
const PART_LABEL: Record<string, string> = { drawing: '그림·도형·차트', comments: '메모', table: '표 서식', pivotTable: '피벗 테이블', oleObject: '삽입 개체', control: '양식 단추', image: '배경 그림' };

/** 뒤에 붙는 파일의 시트: 딸린 부품(그림·메모·표·인쇄 설정)은 옮기지 않는다 → 바깥 링크만 남기고 그 부품을 가리키는 곳을 지운다.
 *  남겨 두면 첫 파일의 같은 이름 부품(다른 문서의 그림)이 붙거나 없는 부품을 가리켜 엑셀이 복구 창을 띄운다 */
function dropParts(sheetXml: string, relsXml: string | null): { xml: string; rels: string | null; dropped: string[] } {
  if (!relsXml) return { xml: sheetXml, rels: null, dropped: [] };
  const gone = new Set<string>();
  const dropped = new Set<string>();
  let kept = 0;
  const rels = relsXml.replace(/<Relationship\b[^>]*?\/?>(?:\s*<\/Relationship>)?/g, (el) => {
    if (/\bTargetMode="External"/.test(el)) { kept++; return el; }
    const id = el.match(/\bId="([^"]*)"/)?.[1];
    if (id) gone.add(id);
    const label = PART_LABEL[el.match(/\bType="[^"]*\/([^"/]+)"/)?.[1] ?? ''];
    if (label) dropped.add(label);
    return '';
  });
  if (!gone.size) return { xml: sheetXml, rels: relsXml, dropped: [] };
  const refs = (s: string) => [...s.matchAll(/\br:id="([^"]*)"/g)].some((m) => gone.has(m[1]));
  // 묶음 찾기는 xmlSpans (`<태그…>[\s\S]*?</태그>` 정규식은 닫히지 않는 여는 태그마다 끝까지 훑는다)
  const cut = (x: string, tag: string) => replaceSpans(x, xmlSpans(x, `<${tag}`, `</${tag}>`, (h) => !h.endsWith('/>')), (b) => (refs(b) ? '' : b));
  const xml = ['mc:AlternateContent', 'tableParts', 'oleObjects', 'controls', 'customProperties', 'webPublishItems'].reduce(cut, sheetXml)
    .replace(/<pageSetup\b[^>]*\/>/g, (el) => el.replace(/\s+r:id="([^"]*)"/, (a, id) => (gone.has(id) ? '' : a)))
    .replace(/<[\w:]+\b[^>]*\br:id="([^"]*)"[^>]*\/>/g, (el, id) => (gone.has(id) ? '' : el));
  return { xml, rels: kept ? rels : null, dropped: [...dropped] };
}

function patchWorkbook(originalXml: string, sheetEntries: Array<{ name: string; rId: string; sheetId: number; state?: string }>, definedNames: string[] = []): string {
  const sheetsContent = sheetEntries.map(s =>
    `<sheet name="${xmlAttr(s.name)}" sheetId="${s.sheetId}"${s.state ? ` state="${xmlAttr(s.state)}"` : ''} r:id="${s.rId}"/>`,
  ).join('');
  let xml = replaceFirst(originalXml, 'sheets', () => `<sheets>${sheetsContent}</sheets>`);
  // 시트 줄이 쓰는 r:id 의 이름공간을 뿌리에 둔다. 파이썬(openpyxl·pandas)이 만든 파일은 이 선언이 뿌리가 아니라 <sheet> 줄마다 있어,
  // 시트 줄을 새로 쓰면 선언이 사라지고 합본이 열리지 않는다
  xml = xml.replace(/<workbook\b[^>]*>/, (tag) => (/\bxmlns:r=/.test(tag) ? tag : tag.replace(/>$/, ' xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">')));
  // 열어 둘 시트(activeTab)는 숨기지 않은 첫 시트로 (숨긴 시트가 열려 있다고 적혀 있으면 안 된다)
  const firstShown = Math.max(0, sheetEntries.findIndex((s) => !s.state));
  xml = xml.replace(/(<workbookView\b[^>]*?)\s+activeTab="\d+"/g, '$1').replace(/<workbookView\b/, `<workbookView activeTab="${firstShown}"`);
  // 보기 설정이 아예 없으면 엑셀은 첫 시트를 연다 → 첫 시트가 숨긴 시트면 보기 설정을 만들어 보이는 시트를 열게 한다 (규격 자리: sheets 앞)
  if (firstShown > 0 && !/<workbookView\b/.test(xml)) xml = xml.replace(/<sheets>/, () => `<bookViews><workbookView activeTab="${firstShown}"/></bookViews><sheets>`);
  // 이름 정의(인쇄 영역·인쇄 제목 포함)는 시트 번호와 시트 이름이 바뀐 대로 다시 적는다
  const block = definedNames.length ? `<definedNames>${definedNames.join('')}</definedNames>` : '';
  if (/<definedNames\b/.test(xml)) xml = replaceFirst(xml, 'definedNames', () => block);
  else if (block) xml = xml.replace(xml.includes('</externalReferences>') ? '</externalReferences>' : '</sheets>', (m) => m + block);
  return xml;
}

function patchWorkbookRels(originalXml: string, sheetEntries: Array<{ rId: string; target: string }>): string {
  const WORKSHEET_TYPE = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet';
  let patched = originalXml.replace(
    new RegExp(`<Relationship[^>]*Type="${WORKSHEET_TYPE.replace(/[.*+?^${}()|[\]\\\/]/g, '\\$&')}"[^>]*/?>`, 'g'),
    '',
  );
  const newRels = sheetEntries.map(s =>
    `<Relationship Id="${s.rId}" Target="${s.target}" Type="${WORKSHEET_TYPE}"/>`,
  ).join('');
  return patched.replace('</Relationships>', `${newRels}</Relationships>`);
}

function patchContentTypes(originalXml: string, sheetEntries: Array<{ target: string }>): string {
  const SHEET_CT = 'application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml';
  const escapedCT = SHEET_CT.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  let patched = originalXml.replace(
    new RegExp(`<Override[^>]*ContentType="${escapedCT}"[^>]*/?>`, 'g'),
    '',
  );
  const newOverrides = sheetEntries.map(s =>
    `<Override PartName="/xl/${s.target}" ContentType="${SHEET_CT}"/>`,
  ).join('');
  return patched.replace('</Types>', `${newOverrides}</Types>`);
}

// ─── styles.xml 파싱 + 병합 ────────────────────────────

interface ParsedStyles {
  numFmts: Array<{ id: number; xml: string }>;
  fonts: string[];
  fills: string[];
  borders: string[];
  cellStyleXfs: string[];
  cellXfs: string[];
  dxfs: string[];
}

/** 부모 블록 안에서만 자식 요소 추출 (dxfs 등과의 혼동 방지) */
function extractFromBlock(xml: string, blockTag: string, childTag: string): string[] {
  const block = firstEl(xml, blockTag)?.inner;
  if (!block) return [];
  return [...xmlSpans(block, `<${childTag}`, `</${childTag}>`)].map((m) => block.slice(m.start, m.end));
}

/** xml 의 첫 <tag …/> 또는 <tag …>…</tag> (정규식 `<tag\b[^>]*>[\s\S]*?</tag>` 은 닫히지 않는 여는 태그마다 끝까지 훑는다) */
function firstEl(xml: string, tag: string): XmlSpan | undefined {
  for (const m of xmlSpans(xml, `<${tag}`, `</${tag}>`)) return m;
  return undefined;
}

/** 첫 <tag> 묶음을 바꾼다 (없으면 그대로) */
function replaceFirst(xml: string, tag: string, fn: (whole: string) => string): string {
  const m = firstEl(xml, tag);
  return m ? xml.slice(0, m.start) + fn(xml.slice(m.start, m.end)) + xml.slice(m.end) : xml;
}

/** styles.xml 전체 파싱 — 각 블록 범위 제한 */
function parseStylesXmlFull(xml: string): ParsedStyles {
  // numFmts
  const numFmts: Array<{ id: number; xml: string }> = [];
  const nfBlock = firstEl(xml, 'numFmts')?.inner;
  if (nfBlock) {
    const nfRe = /<numFmt\b[^>]*numFmtId="(\d+)"[^>]*\/?>/g;
    let nfm;
    while ((nfm = nfRe.exec(nfBlock))) {
      numFmts.push({ id: parseInt(nfm[1], 10), xml: nfm[0] });
    }
  }

  return {
    numFmts,
    fonts: extractFromBlock(xml, 'fonts', 'font'),
    fills: extractFromBlock(xml, 'fills', 'fill'),
    borders: extractFromBlock(xml, 'borders', 'border'),
    cellStyleXfs: extractFromBlock(xml, 'cellStyleXfs', 'xf'),
    cellXfs: extractFromBlock(xml, 'cellXfs', 'xf'),
    dxfs: extractFromBlock(xml, 'dxfs', 'dxf'),
  };
}

/** 두 styles 병합 + cellXf 리매핑 테이블 */
function mergeXlsxStyles(
  base: ParsedStyles,
  donor: ParsedStyles,
): { merged: ParsedStyles; cellXfRemap: Map<number, number>; dxfOffset: number } {
  // 헬퍼: XML 문자열 정규화 (공백 차이 무시)
  // XML 정규화: 공백 + 속성 순서 + 자식 요소 순서 정규화
  const normalize = (s: string): string => {
    // 1. 공백 정규화
    let n = s.replace(/\s+/g, ' ').trim();
    // 2. self-closing 일관화: <tag /> → <tag/>
    n = n.replace(/\s+\/>/g, '/>');
    // 3. 각 태그의 속성을 알파벳 순 정렬
    n = n.replace(/<(\w+)((?:\s+[\w:]+="[^"]*")+)\s*(\/?)>/g, (_, tag, attrs, close) => {
      const sorted = (attrs.match(/\s+[\w:]+="[^"]*"/g) || [])
        .map((a: string) => a.trim())
        .sort()
        .join(' ');
      return `<${tag} ${sorted}${close}>`;
    });
    return n;
  };

  // ── numFmts ──
  const mergedNumFmts = [...base.numFmts];
  const numFmtRemap = new Map<number, number>();
  let nextCustomNumFmtId = base.numFmts.reduce((m, n) => Math.max(m, n.id + 1), 164);

  for (const dnf of donor.numFmts) {
    if (dnf.id < 164) {
      // 빌트인: 리매핑 불필요
      numFmtRemap.set(dnf.id, dnf.id);
      continue;
    }
    // 동일 formatCode 존재하면 재사용
    const existing = mergedNumFmts.find(b => {
      const bCode = b.xml.match(/formatCode="([^"]*)"/)?.[1];
      const dCode = dnf.xml.match(/formatCode="([^"]*)"/)?.[1];
      return bCode && dCode && bCode === dCode;
    });
    if (existing) {
      numFmtRemap.set(dnf.id, existing.id);
    } else {
      const newId = nextCustomNumFmtId++;
      numFmtRemap.set(dnf.id, newId);
      mergedNumFmts.push({
        id: newId,
        xml: dnf.xml.replace(/numFmtId="\d+"/, `numFmtId="${newId}"`),
      });
    }
  }

  /** 정규화한 모양 → 첫 차례 (같은 서식 찾기를 표 한 번 찾기로. 항목마다 목록 전체를 다시 정규화하면 서식이 수천 개일 때 엔진이 멈춘다) */
  const indexOf = (arr: string[]): Map<string, number> => {
    const index = new Map<string, number>();
    arr.forEach((item, i) => { const key = normalize(item); if (!index.has(key)) index.set(key, i); });
    return index;
  };

  // ── 위치 기반 배열 병합 (fonts, fills, borders) ──
  const mergePositional = (baseArr: string[], donorArr: string[]): { merged: string[]; remap: Map<number, number> } => {
    const merged = [...baseArr];
    const remap = new Map<number, number>();
    const index = indexOf(merged);

    for (let i = 0; i < donorArr.length; i++) {
      const norm = normalize(donorArr[i]);
      const existingIdx = index.get(norm) ?? -1;
      if (existingIdx >= 0) {
        remap.set(i, existingIdx);
      } else {
        remap.set(i, merged.length);
        index.set(norm, merged.length);
        merged.push(donorArr[i]);
      }
    }
    return { merged, remap };
  };

  const fonts = mergePositional(base.fonts, donor.fonts);
  const fills = mergePositional(base.fills, donor.fills);
  const borders = mergePositional(base.borders, donor.borders);

  // ── cellStyleXfs — 내용 비교 + sub-index 리매핑 ──
  const mergedCellStyleXfs = [...base.cellStyleXfs];
  const cellStyleXfRemap = new Map<number, number>();

  const remapXfSubIds = (xf: string): string => {
    let result = xf;
    result = result.replace(/\bfontId="(\d+)"/, (_, n) => `fontId="${fonts.remap.get(parseInt(n, 10)) ?? parseInt(n, 10)}"`);
    result = result.replace(/\bfillId="(\d+)"/, (_, n) => `fillId="${fills.remap.get(parseInt(n, 10)) ?? parseInt(n, 10)}"`);
    result = result.replace(/\bborderId="(\d+)"/, (_, n) => `borderId="${borders.remap.get(parseInt(n, 10)) ?? parseInt(n, 10)}"`);
    result = result.replace(/\bnumFmtId="(\d+)"/, (_, n) => { const o = parseInt(n, 10); return `numFmtId="${numFmtRemap.get(o) ?? o}"`; });
    return result;
  };

  const cellStyleXfIndex = indexOf(mergedCellStyleXfs);
  for (let i = 0; i < donor.cellStyleXfs.length; i++) {
    const remapped = remapXfSubIds(donor.cellStyleXfs[i]);
    const norm = normalize(remapped);
    const existingIdx = cellStyleXfIndex.get(norm) ?? -1;
    if (existingIdx >= 0) {
      cellStyleXfRemap.set(i, existingIdx);
    } else {
      cellStyleXfRemap.set(i, mergedCellStyleXfs.length);
      cellStyleXfIndex.set(norm, mergedCellStyleXfs.length);
      mergedCellStyleXfs.push(remapped);
    }
  }

  // ── cellXfs — donor의 xf를 리매핑 후 병합 ──
  const mergedCellXfs = [...base.cellXfs];
  const cellXfRemap = new Map<number, number>();
  const cellXfIndex = indexOf(mergedCellXfs);

  for (let i = 0; i < donor.cellXfs.length; i++) {
    let xf = donor.cellXfs[i];

    // fontId 리매핑
    xf = xf.replace(/\bfontId="(\d+)"/, (_, n) => {
      const newIdx = fonts.remap.get(parseInt(n, 10)) ?? parseInt(n, 10);
      return `fontId="${newIdx}"`;
    });
    // fillId 리매핑
    xf = xf.replace(/\bfillId="(\d+)"/, (_, n) => {
      const newIdx = fills.remap.get(parseInt(n, 10)) ?? parseInt(n, 10);
      return `fillId="${newIdx}"`;
    });
    // borderId 리매핑
    xf = xf.replace(/\bborderId="(\d+)"/, (_, n) => {
      const newIdx = borders.remap.get(parseInt(n, 10)) ?? parseInt(n, 10);
      return `borderId="${newIdx}"`;
    });
    // numFmtId 리매핑
    xf = xf.replace(/\bnumFmtId="(\d+)"/, (_, n) => {
      const oldId = parseInt(n, 10);
      const newId = numFmtRemap.get(oldId) ?? oldId;
      return `numFmtId="${newId}"`;
    });
    // xfId 리매핑
    xf = xf.replace(/\bxfId="(\d+)"/, (_, n) => {
      const newIdx = cellStyleXfRemap.get(parseInt(n, 10)) ?? parseInt(n, 10);
      return `xfId="${newIdx}"`;
    });

    // 중복 체크
    const norm = normalize(xf);
    const existingIdx = cellXfIndex.get(norm) ?? -1;
    if (existingIdx >= 0) {
      cellXfRemap.set(i, existingIdx);
    } else {
      cellXfRemap.set(i, mergedCellXfs.length);
      cellXfIndex.set(norm, mergedCellXfs.length);
      mergedCellXfs.push(xf);
    }
  }

  // ── dxfs (조건부 서식) — donor 것을 base 뒤에 추가 ──
  const mergedDxfs = [...base.dxfs];
  const dxfOffset = base.dxfs.length;
  for (const dxf of donor.dxfs) {
    mergedDxfs.push(dxf);
  }

  return {
    merged: {
      numFmts: mergedNumFmts,
      fonts: fonts.merged,
      fills: fills.merged,
      borders: borders.merged,
      cellStyleXfs: mergedCellStyleXfs,
      cellXfs: mergedCellXfs,
      dxfs: mergedDxfs,
    },
    cellXfRemap,
    dxfOffset,
  };
}

/** 시트 XML의 dxfId 속성 리매핑 (조건부 서식) */
function remapDxfIds(sheetXml: string, offset: number): string {
  if (offset === 0) return sheetXml;
  return sheetXml.replace(
    /\bdxfId="(\d+)"/g,
    (_, num) => `dxfId="${parseInt(num, 10) + offset}"`,
  );
}

/** 시트 XML의 셀+행 s 속성 리매핑 */
function remapCellStyles(sheetXml: string, remap: Map<number, number>): string {
  if (remap.size === 0) return sheetXml;
  // <c> 셀과 <row> 행 모두 처리
  return sheetXml.replace(
    /(<(?:c|row)\b[^>]*)\bs="(\d+)"/g,
    (full, pre, num) => {
      const oldIdx = parseInt(num, 10);
      const newIdx = remap.get(oldIdx) ?? oldIdx;
      return `${pre}s="${newIdx}"`;
    },
  ).replace(
    // 열의 기본 서식(빈 칸이 따르는 서식)도 같은 번호표를 쓴다
    /(<col\b[^>]*)\bstyle="(\d+)"/g,
    (full, pre, num) => `${pre}style="${remap.get(parseInt(num, 10)) ?? num}"`,
  );
}

/** 병합된 스타일을 원본 styles.xml에 패치 */
function patchStylesXml(originalXml: string, merged: ParsedStyles): string {
  let xml = originalXml;
  // 바꿔 넣을 글은 함수로 준다: 글로 주면 표시 형식의 "$" 가 바꾸기 표지로 읽혀 "$$" 가 "$" 로 줄거나 "$1" 이 사라진다.
  // 묶음 태그는 빈 꼴(<dxfs count="0"/>)도 본다: 엑셀 기본값이 그 꼴이라, 닫는 태그만 찾으면 뒤 파일의 것이 하나도 안 들어간다
  const block = (tag: string, items: string[]) => `<${tag} count="${items.length}">${items.join('')}</${tag}>`;
  const put = (tag: string, items: string[]) => { xml = replaceFirst(xml, tag, () => block(tag, items)); };

  // numFmts
  if (merged.numFmts.length > 0) {
    const items = merged.numFmts.map((n) => n.xml);
    if (firstEl(xml, 'numFmts')) put('numFmts', items);
    else xml = xml.replace(/<fonts\b/, () => `${block('numFmts', items)}<fonts`); // 없으면 fonts 앞에
  }
  put('fonts', merged.fonts);
  put('fills', merged.fills);
  put('borders', merged.borders);
  if (merged.cellStyleXfs.length > 0) put('cellStyleXfs', merged.cellStyleXfs);
  put('cellXfs', merged.cellXfs);

  // dxfs (조건부 서식). 없으면 규격 자리에: cellStyles 뒤, 그것도 없으면 cellXfs 뒤
  if (merged.dxfs.length > 0) {
    if (firstEl(xml, 'dxfs')) put('dxfs', merged.dxfs);
    else if (firstEl(xml, 'cellStyles')) xml = replaceFirst(xml, 'cellStyles', (m) => `${m}${block('dxfs', merged.dxfs)}`);
    else xml = xml.replace(/<\/cellXfs>/, () => `</cellXfs>${block('dxfs', merged.dxfs)}`);
  }

  return xml;
}

// ─── 메인 함수 ─────────────────────────────────────────

export async function concatXlsx(
  params: MergeFilesParams,
  signal: AbortSignal,
): Promise<MergeFilesResult> {
  const { files, output_path } = params;
  const failedFiles: string[] = [];

  const failures: MergeFailure[] = [];
  /** 첫 파일의 시트 이름이 바뀐 것 (첫 파일은 차트·피벗 부품이 그대로 남으므로 그 안의 시트 이름도 바꿔야 한다) */
  let baseRenames = new Map<string, string>();

  const collectedSheets: Array<{
    name: string;
    xml: string;
    relsXml: string | null;
    state?: string;
  }> = [];
  const usedSheetNames = new Set<string>();
  const warnings: string[] = [];
  /** 합본에 실을 이름 정의(<definedName …>…</definedName>)와 통합 문서 범위 이름(소문자) */
  const definedNames: string[] = [];
  const globalNames = new Set<string>();

  let baseZip: JSZip | null = null;
  let baseWorkbookXml = '';
  let baseRelsXml = '';
  let baseContentTypesXml = '';
  let baseStylesXml = '';
  let mergedStyles: ParsedStyles | null = null;

  logger.info(`[concat-xlsx] ${files.length}개 XLSX 수합 시작`);

  for (let fi = 0; fi < files.length; fi++) {
    if (signal.aborted) throw new DOMException('Aborted', 'AbortError');

    sendProgress({
      current: fi + 1,
      total: files.length,
      message: `XLSX 합치는 중 ${fi + 1}/${files.length}: ${basename(files[fi])}`,
    });

    try {
      const buffer = await readFile(files[fi]);
      if (!buffer.length) throw new Error(EMPTY);
      if (buffer.subarray(0, 8).equals(OLE_MAGIC)) throw new Error(buffer.includes(ENCRYPTION_INFO) ? LOCKED : OLD_XLS);
      const zip = await JSZip.loadAsync(buffer);
      const workbookXml = (await entryText(zip, 'xl/workbook.xml')) ?? '';
      const sheets = workbookXml ? parseWorkbook(workbookXml) : [];
      // 시트 목록을 못 읽는 꼴(이름 앞에 접두사가 붙은 통합 문서 등)은 넣지 않는다.
      // 그대로 두면 뒤 파일은 시트가 말없이 빠지고, 첫 파일이면 깨진 합본이 성공으로 나간다
      if (!sheets.length || !/<sheets\b/.test(workbookXml) || !/\bxmlns:r=/.test(workbookXml)) throw new Error(RESAVE);
      const isFirst = !baseZip;

      if (isFirst) {
        baseZip = zip;
        baseWorkbookXml = workbookXml;
        const relsFile = zip.file('xl/_rels/workbook.xml.rels');
        if (relsFile) baseRelsXml = (await entryText(zip, relsFile))!;
        const ctFile = zip.file('[Content_Types].xml');
        if (ctFile) baseContentTypesXml = (await entryText(zip, ctFile))!;
        // 스타일 파싱
        const stylesFile = zip.file('xl/styles.xml');
        if (stylesFile) {
          baseStylesXml = (await entryText(zip, stylesFile))!;
          mergedStyles = parseStylesXmlFull(baseStylesXml);
        }
      }

      // 추가 파일의 shared strings + styles
      let sharedStrings: string[] = [];
      let cellXfRemap = new Map<number, number>();
      let dxfOffset = 0;

      if (!isFirst) {
        const ssFile = zip.file('xl/sharedStrings.xml');
        if (ssFile) {
          sharedStrings = parseSharedStringsText((await entryText(zip, ssFile))!);
        }

        // 스타일 병합
        const stylesFile = zip.file('xl/styles.xml');
        if (stylesFile && mergedStyles) {
          const donorStylesXml = (await entryText(zip, stylesFile))!;
          const donorStyles = parseStylesXmlFull(donorStylesXml);
          const result = mergeXlsxStyles(mergedStyles, donorStyles);
          mergedStyles = result.merged;
          cellXfRemap = result.cellXfRemap;
          dxfOffset = result.dxfOffset;
        }
      }

      const relsFile = zip.file('xl/_rels/workbook.xml.rels');
      const relsMap = relsFile ? parseRels((await entryText(zip, relsFile))!) : new Map<string, string>();

      const fileBaseName = stemOf(files[fi]); // 맥 경로의 자소 갈라진 이름은 완성형으로 (시트 이름이 윈도에서 갈라져 보이지 않게)
      // 이 파일의 시트가 합본에서 받을 이름을 먼저 정한다 (같은 파일 안의 수식이 서로의 새 이름을 알아야 한다)
      const renames = new Map<string, string>();
      const finalNames = sheets.map((sheet) => {
        const finalName = uniqueSheetName(files.length > 1 && sheets.length === 1 ? fileBaseName : sheet.name, usedSheetNames);
        usedSheetNames.add(finalName.toLowerCase());
        if (finalName !== sheet.name) renames.set(sheet.name, finalName);
        return finalName;
      });
      if (isFirst) baseRenames = renames;
      // 통합 문서 범위의 이름 정의가 앞 파일과 겹치면 새 이름으로 (이 파일의 수식도 그 이름으로 바꾼다)
      const definedHere = [...workbookXml.matchAll(/<definedName\b([^>]*)>([^<]*)<\/definedName>/g)];
      const nameRenames = new Map<string, string>();
      for (const m of definedHere) {
        if (/\blocalSheetId="/.test(m[1])) continue;
        const own = m[1].match(/\bname="([^"]*)"/)?.[1] ?? '';
        // 엑셀이 정해 둔 이름(_xlnm.…)은 이름을 바꿀 수 없다 → 겹치면 아래에서 뺀다
        if (own.startsWith('_xlnm.')) continue;
        let name = own;
        for (let n = 2; globalNames.has(name.toLowerCase()); n++) name = `${own}_${n}`;
        globalNames.add(name.toLowerCase());
        if (name !== own) nameRenames.set(own.toLowerCase(), name);
      }
      /** 이 파일의 시트 차례 → 합본의 시트 차례 (이름 정의의 localSheetId) */
      const placed = new Map<number, number>();
      const droppedParts = new Set<string>();
      let chartSheets = 0;
      let outsideLinks = false;
      for (const [si, sheet] of sheets.entries()) {
        let target = (relsMap.get(sheet.rId) || `worksheets/sheet${sheet.sheetId}.xml`).replace(/^\//, '');
        if (!target.startsWith('xl/')) target = 'xl/' + target;
        // 차트 시트·매크로 시트는 워크시트가 아니다 (워크시트로 실으면 통합 문서가 깨진다)
        if (!target.startsWith('xl/worksheets/')) { chartSheets++; continue; }

        const sheetFile = zip.file(target);
        if (!sheetFile) continue;

        let sheetXml = renameInSheet((await entryText(zip, sheetFile))!, renames, nameRenames);

        // 첫 파일: 원본 그대로, 추가 파일: shared string → 인라인 + 스타일 리매핑
        if (!isFirst) {
          if (sharedStrings.length > 0) {
            sheetXml = resolveSharedStrings(sheetXml, sharedStrings);
          }
          if (cellXfRemap.size > 0) {
            sheetXml = remapCellStyles(sheetXml, cellXfRemap);
          }
          if (dxfOffset > 0) {
            sheetXml = remapDxfIds(sheetXml, dxfOffset);
          }
        }

        const sheetRelsPath = target.replace(/([^/]+)$/, '_rels/$1.rels');
        const sheetRelsFile = zip.file(sheetRelsPath);
        let sheetRelsContent = sheetRelsFile ? (await entryText(zip, sheetRelsFile))! : null;
        if (!isFirst) {
          const cut = dropParts(sheetXml, sheetRelsContent);
          sheetXml = cut.xml;
          sheetRelsContent = cut.rels;
          cut.dropped.forEach((x) => droppedParts.add(x));
        }

        if (!isFirst && /<(?:\w+:)?f\b[^>]*>[^<]*\[\d+\]/.test(sheetXml)) outsideLinks = true;
        placed.set(si, collectedSheets.length);
        collectedSheets.push({ name: finalNames[si], xml: sheetXml, relsXml: sheetRelsContent, ...(sheet.state ? { state: sheet.state } : {}) });
      }

      // 이름 정의: 시트에 딸린 것(인쇄 영역·인쇄 제목)은 새 시트 번호로, 통합 문서 범위는 위에서 정한 이름으로
      for (const m of definedHere) {
        const local = m[1].match(/\blocalSheetId="(\d+)"/);
        const body = renameDefinedNames(renameSheetRefs(m[2], renames), nameRenames);
        if (local) {
          const at = placed.get(parseInt(local[1], 10));
          if (at !== undefined) definedNames.push(`<definedName${m[1].replace(/\blocalSheetId="\d+"/, `localSheetId="${at}"`)}>${body}</definedName>`);
          continue;
        }
        const builtin = m[1].match(/\bname="(_xlnm\.[^"]*)"/)?.[1].toLowerCase();
        if (builtin) {
          if (globalNames.has(builtin)) continue;
          globalNames.add(builtin);
        }
        const attrs = m[1].replace(/\bname="([^"]*)"/, (all, own: string) => (nameRenames.has(own.toLowerCase()) ? `name="${nameRenames.get(own.toLowerCase())}"` : all));
        definedNames.push(`<definedName${attrs}>${body}</definedName>`);
      }
      const fileName = basename(files[fi]);
      if (droppedParts.size) {
        const what = [...droppedParts].join(', ');
        const last = what.charCodeAt(what.length - 1) - 0xac00;
        warnings.push(`${fileName}: ${what}${last >= 0 && last <= 11171 && last % 28 ? '은' : '는'} 합본으로 옮기지 못했습니다. 글자·숫자·서식·수식은 그대로입니다.${droppedParts.has('표 서식') ? ' 표 이름을 쓰는 수식(표1[열])이 있으면 값을 확인하세요.' : ''}`);
      }
      if (chartSheets) warnings.push(`${fileName}: 차트 시트 ${chartSheets}개는 넣지 못했습니다.`);
      if (outsideLinks) warnings.push(`${fileName}: 다른 통합 문서를 가리키는 수식이 있습니다. 그 연결은 합본으로 옮기지 못하니 해당 칸의 값을 확인하세요.`);
      // 날짜 기준이 다르면(1900·1904) 같은 숫자가 4년쯤 다른 날짜로 보인다. 합본은 첫 파일 기준을 쓴다
      const is1904 = (xml: string) => /<workbookPr\b[^>]*\bdate1904="(?:1|true)"/.test(xml);
      if (!isFirst && is1904(workbookXml) !== is1904(baseWorkbookXml)) warnings.push(`${fileName}: 날짜 기준(1904 날짜 체계)이 첫 파일과 달라 이 파일의 날짜가 4년쯤 어긋나 보입니다. 날짜 칸을 확인하세요.`);
    } catch (err) {
      failures.push({ path: files[fi], error: err instanceof Error && (KNOWN.has(err.message) || (err as { code?: unknown }).code === 'ZIP_TOO_BIG') ? err.message : READ_FAILED });
      failedFiles.push(files[fi]);
      // 로그에는 파일 이름만. 파일 오류 원문에도 전체 경로가 들어 다듬은 문장으로
      logger.warn(`[concat-xlsx] 실패: ${basename(files[fi])}: ${errorText(err)}`);
    }
  }

  if (!baseZip || collectedSheets.length === 0) {
    // 어느 파일을 왜 못 넣었는지 함께 알린다 (못 넣은 까닭이 없으면 시트가 없는 파일들이다)
    const why = failures.map((x) => `${basename(x.path)}: ${x.error}`).join(' / ');
    throw new Error(`합칠 수 있는 엑셀 파일이 없습니다.${why ? ` 읽지 못한 파일 ${why}` : ' 고른 파일에 넣을 시트가 없습니다.'}`);
  }

  // ── 출력 ZIP 구성 ──

  const sheetEntries: Array<{ name: string; target: string; rId: string; sheetId: number; state?: string }> = [];

  // 첫 파일의 차트·피벗 원본 범위가 가리키는 시트 이름 (파일 이름으로 바뀐 시트를 그대로 가리키면 다른 파일의 같은 이름 시트를 읽는다)
  if (baseRenames.size) {
    for (const path of Object.keys(baseZip.files)) {
      if (/^xl\/charts\/[^/]+\.xml$/.test(path)) {
        const xml = (await entryText(baseZip, path))!;
        const next = xml.replace(/(<c:f>)([^<]*)(<\/c:f>)/g, (_, a, body, z) => a + renameSheetRefs(body, baseRenames) + z);
        if (next !== xml) baseZip.file(path, next);
      } else if (/^xl\/pivotCache\/pivotCacheDefinition\d*\.xml$/.test(path)) {
        const xml = (await entryText(baseZip, path))!;
        const plain = (s: string) => s.replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
        const next = xml.replace(/(<worksheetSource\b[^>]*\bsheet=")([^"]*)(")/g, (_, a, name, z) => a + xmlAttr(baseRenames.get(plain(name)) ?? plain(name)) + z);
        if (next !== xml) baseZip.file(path, next);
      }
    }
  }
  // 파일마다 첫 시트가 "선택됨"으로 적혀 있다. 그대로 합치면 엑셀이 여러 시트를 묶어 선택한 채 열어, 한 칸에 적은 것이 그 시트들에 모두 들어간다
  const shown = Math.max(0, collectedSheets.findIndex((c) => !c.state));
  collectedSheets.forEach((c, i) => { if (i !== shown) c.xml = c.xml.replace(/(<sheetView\b[^>]*?)\s+tabSelected="(?:1|true)"/g, '$1'); });
  // 열어 둘 시트(숨기지 않은 첫 시트)는 "선택됨"으로 (첫 파일의 첫 시트가 숨긴 시트였으면 선택된 시트가 하나도 없게 된다)
  const open = collectedSheets[shown];
  if (open && !/<sheetView\b[^>]*\btabSelected="(?:1|true)"/.test(open.xml)) open.xml = open.xml.replace(/(<sheetView\b[^>]*?)\s+tabSelected="[^"]*"/, '$1').replace(/<sheetView\b/, '<sheetView tabSelected="1"');

  const existingSheets = Object.keys(baseZip.files).filter(p =>
    (p.startsWith('xl/worksheets/') && p.endsWith('.xml')) ||
    (p.startsWith('xl/worksheets/_rels/') && p.endsWith('.xml.rels')),
  );
  for (const p of existingSheets) baseZip.remove(p);

  if (baseZip.file('xl/calcChain.xml')) baseZip.remove('xl/calcChain.xml');

  // 시트 관계 id 는 첫 파일의 다른 관계(서식·테마·공유 문자열 …)가 쓰지 않는 번호로. 정해 둔 번호(rId100 …)를 쓰면
  // 첫 파일 시트가 많을 때(그 관계들이 rId100 을 넘으면) 같은 id 가 둘이 되어 통합 문서가 깨진다
  const usedRelIds = new Set([...baseRelsXml.matchAll(/<Relationship\b[^>]*>/g)]
    .filter((m) => !/\bType="[^"]*\/worksheet"/.test(m[0]))
    .map((m) => m[0].match(/\bId="([^"]*)"/)?.[1]));
  let nextRelNo = 1;
  const freshRelId = () => {
    while (usedRelIds.has(`rId${nextRelNo}`)) nextRelNo++;
    return `rId${nextRelNo++}`;
  };

  for (let i = 0; i < collectedSheets.length; i++) {
    const sheetPath = `xl/worksheets/sheet${i + 1}.xml`;
    baseZip.file(sheetPath, collectedSheets[i].xml);
    const sheetRels = collectedSheets[i].relsXml;
    if (sheetRels) {
      baseZip.file(`xl/worksheets/_rels/sheet${i + 1}.xml.rels`, sheetRels);
    }
    sheetEntries.push({
      name: collectedSheets[i].name,
      target: `worksheets/sheet${i + 1}.xml`,
      rId: freshRelId(),
      sheetId: i + 1,
      ...(collectedSheets[i].state ? { state: collectedSheets[i].state } : {}),
    });
  }

  if (baseWorkbookXml) {
    baseZip.file('xl/workbook.xml', patchWorkbook(baseWorkbookXml, sheetEntries, definedNames));
  }

  if (baseRelsXml) {
    let patchedRels = patchWorkbookRels(baseRelsXml, sheetEntries);
    patchedRels = patchedRels.replace(/<Relationship[^>]*Target="calcChain\.xml"[^>]*\/?>/g, '');
    baseZip.file('xl/_rels/workbook.xml.rels', patchedRels);
  }

  if (baseContentTypesXml) {
    let ct = baseContentTypesXml.replace(/<Override[^>]*PartName="\/xl\/calcChain\.xml"[^>]*\/?>/g, '');
    baseZip.file('[Content_Types].xml', patchContentTypes(ct, sheetEntries));
  }

  // 병합된 styles.xml 쓰기
  if (mergedStyles && baseStylesXml) {
    baseZip.file('xl/styles.xml', patchStylesXml(baseStylesXml, mergedStyles));
  }

  await mkdir(dirname(output_path), { recursive: true });
  const outputBuffer = await baseZip.generateAsync({
    type: 'nodebuffer',
    compression: 'DEFLATE',
    compressionOptions: { level: 6 },
  });
  await atomicWriteFile(output_path, outputBuffer);

  logger.info(`[concat-xlsx] done → ${basename(output_path)} (${outputBuffer.length} bytes, ${collectedSheets.length} sheets, ${failedFiles.length}개 실패)`);

  return {
    success: true,
    output_path,
    file_count: files.length,
    total_length: outputBuffer.length,
    failed_files: failedFiles,
    failed: failures,
    ...(warnings.length ? { warnings } : {}),
  };
}
