/** 결재 전 한 번에 점검 (precheck) — AI 없이 빠른 검사를 한 목록으로
 *
 * 표기법(kordoc lint + 본문·표 숫자 + 단계 서식) · 날짜와 요일 · 표 합계 · 비율과 증감 · "끝."·붙임 · 채우지 않은 자리 ·
 * 빈칸 안내 글자(HWPX 누름틀) · 남은 개인정보(정보공개 기준 룰, 남길 것 제외) · 사진의 촬영 위치 · 인쇄 상태(한글: 흐릴 그림·작은 글자) · 쪽 나눔(한글: 넘친 몇 줄·쪽 끝 제목·제목 줄 없이 쪽을 넘는 표,
 * page_fit 으로 고친다). 지적마다 쪽(알 때)과 낱말 단위 발췌.
 * K팀장(ai_review)·법령 근거(law_check)는 화면이 이 결과를 보인 뒤 뒤에서 따로 부른다.
 */

import { readFile } from 'node:fs/promises';
import { extractClickHereFields, findPhotoLocations } from 'kordoc';
// 가리기 도구와 같은 규칙으로 본다 (보충 주소 규칙 포함. 점검은 0건인데 가리기에서는 걸리면 안 된다)
import { applyHits, redactMarkdownCells } from '../redact/rules.js';
import type { LintFinding, PrecheckResult, RedactRule } from '../../types/rpc-contract.js';
import { parseDoc } from '../converter/index.js';
import { formatOf, TEXT_FORMATS } from '../files/format.js';
import { HEAVY_XML_BYTES, zipXmlBytes } from '../files/zip-read.js';
import { ALL_RULES, RULE_LABELS, keepMatcher } from '../redact/index.js';
import { contextOf, countFindings, lintWithText, plainText, replaceWords, sortFindings } from './lint.js';
import { endMarkFindings, placeholderFindings, recipientFindings, sumFindings, weekdayFindings } from './consistency.js';
import { spacingFindings } from './spacing.js';
import { ratioFindings, tableRatioFindings } from './ratio.js';
import { findPage, pagePrint, pageTexts } from './pages.js';
import { printFindings } from './print-check.js';
import { pageFitScan } from '../page-fit/index.js';

/** 남은 개인정보 지적 상한 (명단 문서는 이름이 수백 개라 앞의 것만 하나씩, 나머지는 한 줄로) */
const PRIVACY_MAX = 15;
/** 안에 든 사진을 살필 수 있는 형식 */
const PHOTO_FORMATS = new Set(['hwp', 'hwpx', 'docx', 'pptx', 'xlsx']);
const SEVERE: RedactRule[] = ['rrn'];
const NUMBERS: RedactRule[] = ['card', 'account', 'passport', 'driver', 'phone', 'email', 'birth', 'vehicle'];

/** 받침 있으면 "으로", 없거나 ㄹ 받침이면 "로" */
function withRo(word: string): string {
  const c = word.charCodeAt(word.length - 1) - 0xac00;
  const jong = c >= 0 && c < 11172 ? c % 28 : 0;
  return `${word}${jong && jong !== 8 ? '으로' : '로'}`;
}

export async function precheck(p: { path: string; munche?: boolean; keep?: string[] }, signal?: AbortSignal): Promise<PrecheckResult> {
  const fmt = formatOf(p.path);
  const hangul = fmt === 'hwp' || fmt === 'hwpx';
  const parsedDoc = await parseDoc(p.path, { images: false, ocr: 'off', signal });
  const markdown = parsedDoc.markdown;
  if (!markdown.trim()) throw new Error('문서에서 글자를 찾지 못했습니다. 스캔 문서라면 내보내기에서 글자 읽기(OCR)를 한 뒤 그 결과로 점검하세요.');
  const parsed = !TEXT_FORMATS.has(fmt);
  const checked: string[] = ['표기법'];
  const skipped: string[] = [];

  // 쪽 글은 kordoc 조판·PDFium 으로 따로 — 표기 검사와 같이 돌린다.
  // 아주 큰 문서(풀린 XML 30MB~)만 차례로: 쪽 글 조판·쪽 나눔 살피기·표기 검사 자식이 겹치면 2만 행 표 문서에 3.4GB 였다
  const heavy = fmt === 'hwpx' && zipXmlBytes(await readFile(p.path)) >= HEAVY_XML_BYTES;
  const startPages = () => pageTexts(p.path, signal, hangul ? parsedDoc : undefined);
  const startFit = () => (hangul ? pageFitScan(p.path, signal).catch(() => null) : Promise.resolve(null));
  const pagesP = heavy ? undefined : startPages();
  const fitP = heavy ? undefined : startFit();
  // 표기법 검사(kordoc CLI)가 실패해도 나머지 점검은 낸다: 종전엔 표기법 하나가 실패하면 점검 결과가 통째로 없었다
  const lint = await lintWithText({ path: p.path, markdown, numbers: true, styles: fmt === 'hwpx', munche: p.munche }, signal).catch((err: unknown) => {
    if (signal?.aborted) throw err;
    checked.splice(checked.indexOf('표기법'), 1);
    skipped.push(`표기법(${err instanceof Error ? err.message.replace(/[.。]\s*$/, '') : '검사하지 못했습니다'})`);
    return { findings: [] as LintFinding[], counts: countFindings([]), markdown };
  });
  const lines = markdown.split('\n');

  // ── 엔진 검사 (kordoc 이 보지 않는 것) ──
  const extra: LintFinding[] = [];
  // kordoc 이 짚은 요일 지적과 같은 줄·겹치는 발췌만 거른다: 글자 포함만 보면 다른 줄의 "1. 15.(월)" 처럼 다른 자리 지적을 버렸다
  const kordocWeekdays = lint.findings.filter((f) => f.rule === 'WEEKDAY_MISMATCH');
  extra.push(...weekdayFindings(markdown).filter((f) => !kordocWeekdays.some((k) => (k.line === undefined || k.line === f.line)
    && !!k.excerpt && !!f.excerpt && (k.excerpt.includes(f.excerpt) || f.excerpt.includes(k.excerpt)))));
  checked.push('날짜와 요일');
  const sums = sumFindings(parsedDoc.blocks ?? [], markdown);
  // 합계 칸 값이 문서에 한 번만 나올 때만 고칠 거리로 (같은 숫자가 다른 곳에 있으면 잘못 바꿀 수 있다)
  for (const { table: _table, ...f } of sums) {
    if (f.fix && replaceWords(markdown, f.fix.from, f.fix.to).count !== 1) delete f.fix;
    extra.push(f);
  }
  checked.push('표 합계');
  extra.push(...ratioFindings(markdown), ...tableRatioFindings(parsedDoc.blocks ?? [], markdown));
  checked.push('비율·증감');
  // 글 파일은 kordoc 원고 규칙이 "끝."을 본다. 파싱한 글은 여기서 있고 없음만
  if (parsed) {
    const mine = endMarkFindings(markdown);
    // kordoc CLI 도 붙임 뒤 "끝." 없음을 짚으면 고칠 거리가 있는 쪽 하나만
    if (mine.length) lint.findings = lint.findings.filter((f) => f.rule !== 'END_MARK_MISSING');
    extra.push(...mine);
  }
  checked.push('끝. 표시');
  extra.push(...placeholderFindings(markdown));
  if (hangul) {
    checked.push('기안문 수신란');
    extra.push(...recipientFindings(markdown));
  }

  // ── 빈칸 안내 글자 (HWPX 누름틀) ──
  const fieldItems: LintFinding[] = [];
  if (fmt === 'hwpx') {
    checked.push('빈칸 안내 글자');
    try {
      const fields = (await extractClickHereFields(new Uint8Array(await readFile(p.path)).buffer as ArrayBuffer)).filter((f) => !f.value.trim() && f.placeholder?.trim());
      for (const f of fields.slice(0, 10)) {
        fieldItems.push({
          rule: 'EMPTY_FIELD', severity: 'warning', category: '빈칸 안내 글자',
          message: `'${f.name}' 칸을 채우지 않았습니다. 그대로 PDF로 저장하거나 인쇄하면 안내 글자 '${f.placeholder!.trim()}'가 찍힐 수 있습니다.`,
          excerpt: f.placeholder!.trim(), context: f.placeholder!.trim(),
        });
      }
      if (fields.length > 10) fieldItems.push({ rule: 'EMPTY_FIELD', severity: 'warning', category: '빈칸 안내 글자', message: `그 밖에 채우지 않은 칸이 ${fields.length - 10}곳 더 있습니다.` });
    } catch {
      skipped.push('빈칸 안내 글자(문서에서 칸을 읽지 못했습니다)');
    }
  } else if (fmt === 'hwp') skipped.push('빈칸 안내 글자(HWP는 아직 보지 못합니다. HWPX로 저장하면 봅니다)');

  // ── 남은 개인정보 (정보공개 기준: 이름·주소·생년월일·차량번호까지) ──
  checked.push('개인정보');
  // 법인등록번호는 개인정보가 아니고, IP 는 "1.2.3.4" 절 번호와 겹쳐 뺀다
  // 표 칸에 나눠 적은 번호(| 900101 | - | 1234567 |)까지: 가리기는 잡는데 점검이 0건이면 안 된다
  const masked = redactMarkdownCells(markdown, { rules: ALL_RULES.filter((r) => r !== 'crn' && r !== 'ip') });
  const keep = keepMatcher(p.keep);
  // 주민등록번호는 앞자리를 보인다: 생년월일과 함께 찾으면 앞자리까지 가려져, 명부에서 어느 줄의 번호인지 알 수 없다
  const hits = masked.hits.filter((h) => !keep(markdown.slice(h.index, h.index + h.length))).map((h) => {
    const front = h.rule === 'rrn' && h.masked.length === h.length ? /^(?:\D*\d){6}/.exec(markdown.slice(h.index, h.index + h.length))?.[0] ?? '' : '';
    return front ? { ...h, masked: front + h.masked.slice(front.length) } : h;
  });
  const privacy: Array<LintFinding & { needle: string }> = [];
  const offsets: number[] = [];
  let acc = 0;
  for (const l of lines) { offsets.push(acc); acc += l.length + 1; }
  // 이분 찾기: 앞에서부터 세면 걸린 곳마다 줄 수만큼 돌아 4만 곳·2만 줄 명부에서 엔진 스레드가 그만큼 더 멈춘다
  const rowOf = (index: number) => {
    let lo = 0;
    let hi = offsets.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (offsets[mid] <= index) lo = mid;
      else hi = mid - 1;
    }
    return lo;
  };
  // 화면 발췌는 가린 글로 (남길 것은 원문 그대로)
  const maskedLines = applyHits(markdown, hits).split('\n');
  // 가린 글에서 찾는다 (알림 글에 이름이 실리지 않게). PDF 는 줄 끝 띄어쓰기를 알 수 없어 보지 않는다
  if (fmt !== 'pdf') {
    checked.push('띄어쓰기 통일');
    extra.push(...spacingFindings(maskedLines.join('\n')));
  }
  for (const h of hits.slice(0, PRIVACY_MAX)) {
    const r = rowOf(h.index);
    const at = h.index - offsets[r];
    privacy.push({
      rule: `PRIVACY_${h.rule.toUpperCase()}`,
      severity: SEVERE.includes(h.rule) ? 'error' : NUMBERS.includes(h.rule) ? 'warning' : 'info',
      category: '개인정보',
      message: `${withRo(RULE_LABELS[h.rule])} 보이는 글이 있습니다: ${h.masked.replace(/\s*(?:\||<[^>]*>)\s*/g, '')}. 밖으로 보내거나 공개할 문서라면 가리세요.`,
      line: r + 1,
      context: contextOf(maskedLines[r] ?? '', at, at + h.length),
      needle: contextOf(lines[r] ?? '', at, at + h.length),
    });
  }
  if (hits.length > PRIVACY_MAX) {
    privacy.push({ rule: 'PRIVACY_MORE', severity: 'info', category: '개인정보', message: `그 밖에 개인정보로 보이는 곳이 ${hits.length - PRIVACY_MAX}곳 더 있습니다. 개인정보 가리기에서 한꺼번에 가릴 수 있습니다.`, needle: '' });
  }
  // 휴대전화로 찍은 사진에는 찍은 곳의 위도·경도가 남는다. 화면에는 안 보여 글을 가린 문서도 그대로 나간다
  if (PHOTO_FORMATS.has(fmt)) {
    try {
      const photos = await findPhotoLocations(new Uint8Array(await readFile(p.path)).buffer as ArrayBuffer);
      checked.push('사진의 촬영 위치');
      if (photos.length) privacy.push({
        rule: 'PRIVACY_PHOTO_LOCATION', severity: 'warning', category: '개인정보', needle: '',
        message: `사진 ${photos.length}장에 찍은 곳의 위치(위도·경도)가 남아 있습니다. 밖으로 보내거나 공개할 문서라면 ${hangul ? '개인정보 가리기에서 주소를 켜고 가리세요. 사진은 그대로 두고 위치만 지웁니다.' : '위치 정보를 지운 사진으로 바꿔 넣으세요.'}`,
      });
    } catch {
      skipped.push('사진의 촬영 위치(문서 속 사진을 읽지 못했습니다)');
    }
  }
  // 다른 지적의 발췌도 그 줄의 개인정보는 가린 글로 (표기·자리 표시 지적 줄에 든 전화번호가 원문 그대로 화면과 작업 AI 로 갔다).
  // 쪽 찾기는 원문 발췌로 한 뒤에 바꾼다. 고칠 값(fix)은 문서를 고치는 데 쓰여 그대로 둔다
  const hitsByRow = new Map<number, Array<{ o: string; m: string }>>();
  for (const h of hits) {
    const r = rowOf(h.index);
    const o = plainText(markdown.slice(h.index, h.index + h.length));
    if (o) hitsByRow.set(r, [...(hitsByRow.get(r) ?? []), { o, m: plainText(h.masked) }]);
  }
  const maskContext = <T extends LintFinding>(f: T): T => {
    const row = f.line ? hitsByRow.get(f.line - 1) : undefined;
    if (!row || !f.context) return f;
    let c = f.context;
    for (const { o, m } of row) {
      if (c.includes(o)) { c = c.split(o).join(m); continue; }
      // 발췌가 낱말 경계에서 잘려 주소의 일부만 든 때: 낱말끼리 짝지어 바꾼다
      const os = o.split(' ');
      const ms = m.split(' ');
      if (os.length > 1 && os.length === ms.length) os.forEach((w, k) => { if (w !== ms[k] && w.length > 1) c = c.split(w).join(ms[k]); });
    }
    return c === f.context ? f : { ...f, context: c };
  };

  // 줄을 모르는 글(쪽 그림에서 뽑은 작은 글자)은 그 글만 보고 가린다
  const maskText = (t: string) => applyHits(t, redactMarkdownCells(t, { rules: ALL_RULES.filter((r) => r !== 'crn' && r !== 'ip') }).hits.filter((h) => !keep(t.slice(h.index, h.index + h.length))));

  // ── 쪽 나눔 (kordoc 조판: 쪽 다듬기와 같은 기준) ──
  const pageItems: LintFinding[] = [];
  if (hangul) {
    const fit = await (fitP ?? startFit());
    if (fit && !fit.unsure) {
      checked.push('쪽 나눔');
      for (const f of fit.findings) pageItems.push({ rule: `PAGE_${f.kind.toUpperCase()}`, severity: 'warning', category: '쪽 나눔', message: f.message, page: f.page, ...(f.text ? { context: f.text } : {}) });
    } else skipped.push(`쪽 나눔(${fit?.unsure ?? '문서를 조판하지 못했습니다'})`);
  }

  // ── 쪽 붙이기 ──
  // 쪽 나눔 살피기는 실패를 삼킨다: 그사이 멈췄으면 다음 단계(쪽 글)를 시작하지 않는다 (차례로 도는 큰 문서에서 멈춘 뒤에도 문서를 다시 읽었다)
  signal?.throwIfAborted();
  const pages = await (pagesP ?? startPages());
  if (!pages && (hangul || fmt === 'pdf')) skipped.push('쪽 번호(쪽을 나누지 못해 지적에 쪽 번호를 달지 못했습니다)');
  // ── 인쇄 상태 (같은 조판에서: 늘려 넣어 흐릴 그림, 읽기 어려운 작은 글자) ──
  const print = pages && hangul ? await pagePrint(p.path, signal) : undefined;
  if (print) checked.push('인쇄 상태');
  // 같은 글의 지적이 여럿이면 문서 차례대로 그 글이 나오는 곳을 하나씩 짚는다
  const used = new Map<string, number>();
  const withPage = <T extends LintFinding>(f: T, needle?: string): T => {
    const text = needle ?? f.context ?? f.excerpt;
    const key = `${f.rule ?? ''}\u0000${text ?? ''}`;
    const nth = used.get(key) ?? 0;
    used.set(key, nth + 1);
    const page = findPage(pages, text, nth);
    return page ? { ...f, page } : f;
  };
  const items = sortFindings([
    ...lint.findings.map((f) => maskContext(withPage(f, f.context && f.rule !== 'NUMBER_CHECK' ? f.context : f.excerpt))),
    ...extra.map((f) => maskContext(withPage(f))),
    ...fieldItems.map((f) => withPage(f)),
    ...privacy.map(({ needle, ...f }) => withPage(f, needle || undefined)),
    ...pageItems,
    ...printFindings(print ?? []).map((f) => (f.context ? { ...f, context: maskText(f.context) } : f)),
  ]);
  return {
    items,
    counts: countFindings(items),
    fixable: hangul ? items.filter((f) => f.fix).length : 0,
    page_fit: pageItems.length,
    checked,
    skipped,
    ...(pages ? { page_count: pages.length } : {}),
  };
}
