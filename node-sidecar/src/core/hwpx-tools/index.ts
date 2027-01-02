/** 한글 문서 손질 — 도장 찍기(seal) · 고친 글 반영(patch_document) · HWPX 구조 검사(validate_hwpx) */

import { writeClaimed } from '../files/io.js';
import { readFile } from 'node:fs/promises';
import { extname } from 'node:path';
import JSZip from 'jszip';
import { patchHwp, patchHwpx, placeSealHwpx, scanSectionXml, validateHwpx, type ScanTable } from 'kordoc';
import { formatOf } from '../files/format.js';
import { outputFile, stemOf } from '../output/index.js';
import { DAMAGED } from '../errors.js';
import { skipReason } from '../skip-reason.js';
import { withVersionXml } from '../merge/hwpx-merge.js';
import { entryText } from '../files/zip-read.js';

const toAB = (b: Buffer): ArrayBuffer => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;
const SEAL_EXT = new Set(['png', 'jpg', 'jpeg', 'bmp', 'gif']);

/** 도장 자리 글을 찾을 문단 — kordoc place_seal 과 같은 차례(구역마다 본문·표 칸 문단을 문서 위치 순)라 등장 차례(occurrence)를 맞게 센다 */
async function sealTexts(doc: Buffer): Promise<string[]> {
  const zip = await JSZip.loadAsync(doc);
  const sections = Object.keys(zip.files)
    .filter((n) => /[Ss]ection\d+\.xml$/i.test(n))
    .sort((a, b) => Number(a.match(/(\d+)\.xml$/i)?.[1] ?? 0) - Number(b.match(/(\d+)\.xml$/i)?.[1] ?? 0));
  const out: string[] = [];
  for (const [si, name] of sections.entries()) {
    // 받은 문서 항목은 크기 상한을 세며 푼다 (files/zip-read)
    const scan = scanSectionXml((await entryText(zip, name))!, si);
    const paras = [...scan.bodyParagraphs];
    const walk = (tables: ScanTable[], depth: number) => {
      if (depth > 16) return;
      for (const t of tables) for (const row of t.rows) for (const cell of row) { paras.push(...cell.paragraphs); walk(cell.tables, depth + 1); }
    };
    walk(scan.tables, 0);
    walk(scan.orphanTables, 0);
    paras.sort((a, b) => a.start - b.start);
    for (const p of paras) out.push(p.text);
  }
  return out;
}

/** 자리 글 꼴 — 띄어쓰기·전각 괄호가 달라도 찾는다 ("( 인 )"·"（인）") */
function anchorPattern(anchor: string): RegExp {
  const parts = [...anchor.replace(/\s+/g, '')].map((ch) => (ch === '(' || ch === '（' ? '[(（]' : ch === ')' || ch === '）' ? '[)）]' : ch.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  return new RegExp(parts.join('\\s*'));
}

const IN_ANCHOR = /^[(（]\s*인\s*[)）]$/;
/** "(인)" 이 없을 때 차례로 볼 서명 자리 */
const SIGN_ANCHORS = ['(서명 또는 인)', '(서명)'];
/** 발신명의 끝말 (행정기관의 장) — "가온시장"·"가온도지사"·"가온교육청 교육감" 같은 한 줄 */
const HEAD_TITLE = /(?:도지사|시장|군수|구청장|교육감|교육장|청장|장관|처장|위원장|원장|총장|이사장|본부장|센터장|관장|소장|사장)$/;

/** 받는 쪽 줄 ("수 신 ○○위원장"·"○○소장 귀하"·바로 다음 줄이 "귀하") — 발신명의가 아니다 (그 줄에 관인을 찍었다, 66차) */
const TO_LINE = /^(?:수신자?|경유|참조)|귀하$/;

/** 문단 가운데 발신명의로 보이는 마지막 줄 (짧은 한 줄, 기관 이름 + 장의 직함) */
function senderIndex(texts: string[]): number {
  for (let i = texts.length - 1; i >= 0; i--) {
    const t = texts[i].replace(/\s+/g, '');
    if (TO_LINE.test(t) || /^귀하/.test(texts[i + 1]?.trim() ?? '')) continue;
    const m = HEAD_TITLE.exec(t);
    if (m && t.length <= 20 && t.length > m[0].length && /^[가-힣○◯]+$/.test(t)) return i;
  }
  return -1;
}

const countOf = (text: string, ch: string) => text.split(ch).length - 1;

type Pick = { anchor: string; occurrence: number; mode?: 'overlap' };

/** 문서에 있는 서명 자리("(인)"·"( 인 )" 등) 수 — 첫 곳만 찍고 나머지 수를 알린다 */
function signSpots(texts: string[], anchor: string): number {
  if (!IN_ANCHOR.test(anchor)) return 0;
  for (const a of [anchor, ...SIGN_ANCHORS]) {
    const re = new RegExp(anchorPattern(a).source, 'g');
    const n = texts.reduce((k, t) => k + [...t.matchAll(re)].length, 0);
    if (n) return n;
  }
  return 0;
}

/** 찍을 자리 고르기 — 적은 글(꼴이 조금 달라도) → "(인)" 이면 서명 자리 → 발신명의 끝 글자. 처음 한 곳만.
 *  "(인)" 이 여러 곳이어도 모두 찍지 않는다: 위임장·동의서의 (인)은 남(위임인·수임인·본인)의 자리라 내 도장이 들어가면 안 된다 */
function pickAnchor(texts: string[], anchor: string): Pick[] {
  const every = IN_ANCHOR.test(anchor);
  const tries = every ? [anchor, ...SIGN_ANCHORS] : [anchor];
  for (const a of tries) {
    if (texts.some((t) => t.includes(a))) return [{ anchor: a, occurrence: 0 }];
    const re = anchorPattern(a);
    for (const t of texts) {
      const m = re.exec(t);
      // 처음 맞은 꼴은 그보다 앞에 같은 글이 없다 (있으면 앞에서 맞았다) → 0번째
      if (m) return [{ anchor: m[0], occurrence: 0 }];
    }
  }
  if (!every) return [];
  // 관인은 발신명의의 마지막 글자가 인영의 가운데에 오도록 찍는다 (행정업무운영 편람)
  const i = senderIndex(texts);
  if (i < 0) return [];
  const last = texts[i].trimEnd().slice(-1);
  const before = texts.slice(0, i).reduce((n, t) => n + countOf(t, last), 0);
  return [{ anchor: last, occurrence: before + countOf(texts[i], last) - 1, mode: 'overlap' }];
}

export async function seal(p: { path: string; image_path: string; anchor: string; output_path?: string }): Promise<{ output_path: string; placed: number; anchor?: string; reason?: string; others?: number; note?: string }> {
  if (formatOf(p.path) !== 'hwpx') throw new Error('도장은 HWPX 문서에만 찍을 수 있습니다. 한글에서 HWPX로 저장해 넣으세요.');
  const ext = extname(p.image_path).slice(1).toLowerCase();
  if (!SEAL_EXT.has(ext)) throw new Error('도장 그림은 PNG·JPG 파일로 넣으세요. 배경이 투명한 PNG가 좋습니다.');
  const anchor = p.anchor?.trim() || '(인)';
  const [doc, image] = await Promise.all([readFile(p.path), readFile(p.image_path)]);
  const texts = await sealTexts(doc);
  let picks = pickAnchor(texts, anchor);
  const place = (list: Pick[]) => placeSealHwpx(toAB(doc), list.map((pick) => ({ anchor: pick.anchor, occurrence: pick.occurrence, ...(pick.mode ? { mode: pick.mode } : {}), image: new Uint8Array(image), ext: ext as 'png' | 'jpg' | 'jpeg' | 'bmp' | 'gif' })));
  let r: Awaited<ReturnType<typeof placeSealHwpx>> | undefined;
  // 한컴 기호(사설 영역 글자)로 적은 "(인)" 은 우리가 읽은 글에 "(인)" 글자가 없다. kordoc 은 그 기호를 글자로 바꿔 찾으므로
  // 글자 "(인)" 을 못 찾았으면 kordoc 에 먼저 맡긴다(법령 서식 (인)의 약 40%. 못 찾아 찍지 않거나 "(서명 또는 인)"·받는 쪽 줄에 찍었다, 66차)
  if (IN_ANCHOR.test(anchor) && !(picks[0] && IN_ANCHOR.test(picks[0].anchor))) {
    const symbol: Pick[] = [{ anchor: '(인)', occurrence: 0 }];
    const tried = await place(symbol).catch((err: unknown) => (/앵커 .*찾지 못했습니다/.test(err instanceof Error ? err.message : String(err)) ? undefined : sealError(err)));
    if (tried === null) return { ...NOT_PLACED };
    if (tried) { r = tried; picks = symbol; }
  }
  if (!r && !picks.length) {
    return {
      output_path: '',
      placed: 0,
      reason: IN_ANCHOR.test(anchor)
        ? '문서에서 (인) 자리나 발신명의(예: ○○시장)를 찾지 못해 찍지 않았습니다. 편집기에서 도장 찍을 곳에 (인)을 넣고 다시 하세요.'
        : `문서에서 "${anchor}" 글자를 찾지 못해 찍지 않았습니다. 문서에 쓰인 글자 그대로 넣어 보세요.`,
    };
  }
  const viaSymbol = !!r;
  if (!r) {
    const placed = await place(picks).catch(sealError);
    if (!placed) return { ...NOT_PLACED };
    r = placed;
  }
  const sealed = await withVersionXml(new Uint8Array(r.buffer));
  // 이름은 빈 파일로 먼저 잡는다: 고르기만 하면 같은 이름을 고른 다른 작업(다른 창·MCP 엔진)과 겹칠 때 뒤 작업이 앞 결과를 덮었다
  const outPath = outputFile({ output_path: p.output_path, source: p.path, name: `${stemOf(p.path)}_날인.hwpx`, claim: true });
  await writeClaimed(outPath, sealed);
  // 기호로 적은 (인)은 우리 글로 셀 수 없어 남은 자리 수를 알리지 않는다
  const others = viaSymbol ? 0 : Math.max(0, signSpots(texts, anchor) - r.placed.length);
  // kordoc 의 경고(여러 줄 문단·여러 쪽에 걸친 표·용지 끝·조판 못 한 문서)는 개발자용 문장이라 할 일로 바꿔 알린다
  const note = r.placed.some((s) => s.warnings?.length) ? '도장이 글자에서 조금 벗어났을 수 있습니다. 사본을 열어 자리를 확인하고, 벗어났으면 한글에서 도장을 옮기세요.' : '';
  return { output_path: outPath, placed: r.placed.length, anchor: picks[0].anchor, ...(others ? { others } : {}), ...(note ? { note } : {}) };
}

const NOT_PLACED = { output_path: '', placed: 0, reason: '도장 찍을 자리에 그림을 넣지 못해 찍지 않았습니다. 편집기에서 도장 찍을 곳에 (인)을 넣고 다시 하세요.' };

/** kordoc 도장 넣기 오류: 그림이 아닌 파일은 할 일 문장으로 던지고, 자리에 넣지 못함은 null */
function sealError(err: unknown): null {
  const msg = err instanceof Error ? err.message : String(err);
  if (/매직|형식이 아닙니다/.test(msg)) throw new Error('도장 그림 파일의 내용이 PNG·JPG 그림이 아닙니다. 그림 파일을 다시 골라 넣으세요.');
  // kordoc 4.26.45~ 는 중간에 끊긴 그림을 거절한다: 아래 줄로 보내면 "(인)을 넣고 다시 하세요" 로 틀린 이유를 알린다
  if (/끝까지 있지 않/.test(msg)) throw new Error('도장 그림 파일이 중간에 끊겨 있어 찍지 않았습니다. 원본 그림을 다시 받아 넣으세요.');
  if (/^place_seal:/.test(msg)) return null;
  throw err;
}

/** 고친 글을 반영한 문서 (파일로 쓰지 않는다) */
export async function patchedBytes(path: string, markdown: string): Promise<{ data: Uint8Array; applied: number; skipped: Awaited<ReturnType<typeof patchHwpx>>['skipped'] }> {
  const fmt = formatOf(path);
  if (fmt !== 'hwpx' && fmt !== 'hwp') throw new Error('서식 그대로 반영은 HWPX·HWP 문서만 됩니다.');
  if (typeof markdown !== 'string' || !markdown.trim()) throw new Error('반영할 글이 비어 있습니다.');
  const original = new Uint8Array(await readFile(path));
  const r = fmt === 'hwpx' ? await patchHwpx(original, markdown) : await patchHwp(original, markdown);
  if (!r.success || !r.data) throw new Error(r.error || '고친 글을 반영하지 못했습니다.');
  // 예전 판으로 만든 문서에는 version.xml 이 없다 → 고친 사본에는 넣어 둔다 (엄격한 판독기가 거부하지 않게)
  return { data: fmt === 'hwpx' ? await withVersionXml(new Uint8Array(r.data)) : r.data, applied: r.applied, skipped: r.skipped };
}

export async function patchDocument(p: { path: string; markdown: string; output_path?: string }): Promise<{ output_path: string; applied: number; skipped: Array<{ reason: string; excerpt?: string }> }> {
  const r = await patchedBytes(p.path, p.markdown);
  const fmt = formatOf(p.path);
  const outPath = outputFile({ output_path: p.output_path, source: p.path, name: `${stemOf(p.path)}_수정.${fmt}`, claim: true });
  await writeClaimed(outPath, r.data);
  return {
    output_path: outPath,
    applied: r.applied,
    skipped: r.skipped.map((s) => ({ reason: skipReason(s.reason), ...(s.before ?? s.after ? { excerpt: s.before ?? s.after } : {}) })),
  };
}

export async function validateHwpxFile(path: string): Promise<{ ok: boolean; issues: Array<{ severity: string; message: string; part?: string }> }> {
  if (formatOf(path) !== 'hwpx') throw new Error('구조 검사는 HWPX 문서만 됩니다.');
  const r = await validateHwpx(await readFile(path));
  // 열지 못한 파일(entryCount 0)의 엔진 글은 개발자용(형식 이름·명령 이름)이라 할 일로 바꾼다
  const text = (m: string) => (r.entryCount ? m : /감지된 포맷/.test(m) ? '이름만 .hwpx이고 내용은 HWPX 문서가 아닙니다. 한글에서 열어 HWPX로 저장한 뒤 넣으세요.' : DAMAGED);
  return { ok: r.ok, issues: r.issues.map((i) => ({ severity: 'error', message: text(i.message), ...(i.path ? { part: i.path } : {}) })) };
}
