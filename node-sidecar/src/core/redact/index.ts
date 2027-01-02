/** 개인정보 가림 (redact·redact_batch)
 *
 * HWPX·HWP 는 kordoc CLI `redact --json` — 본문·표·머리말·각주·미리보기·문서 정보까지 같은 길이로 가리고
 * 가린 뒤 다시 검사(잔존)한다. 남길 것(keep: 기관 대표번호·담당 공무원 이름 등)은 엔진에 넘겨(--keep) 처음부터 가리지 않는다.
 * --keep 을 모르는 옛 kordoc 이면 가린 사본에서 되살린다.
 * PDF·스캔·그림은 쪽 그림에 검은 상자를 칠한 새 PDF(글자층 없음, ./pdf.ts). 워드·엑셀 등은 원본을 건드리지 않고 가린 Markdown(.md).
 * 결과·로그에는 원본 개인정보를 싣지 않는다 — samples 는 가려진 문자열, 파일 이름 속 개인정보도 가린다.
 */

import { copyFile, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import * as kordocLib from 'kordoc';
import { DEFAULT_REDACT_RULES, parse, type RedactHit } from 'kordoc';
import type { BatchItemResult, RedactResult, RedactRule } from '../../types/rpc-contract.js';
import { getSettings } from '../../infra/config.js';
import { progressScope, sendProgress } from '../../infra/progress.js';
import { renameRetry } from '../../infra/rename.js';
import { registerJob, runJob } from '../../infra/worker.js';
import { errorText } from '../errors.js';
import { atomicWriteFile } from '../files/io.js';
import { parseDoc } from '../converter/index.js';
import { formatOf } from '../files/format.js';
import { parseCliJson, runKordocCli, type CliResult } from '../kordoc-cli.js';
import { batchOutput, outputFile, stemOf } from '../output/index.js';
import { withVersionXml } from '../merge/hwpx-merge.js';
import { exportPdf } from '../export/index.js';
import { hasLiveOwner, isRedactWorkFile } from '../privacy/wipe.js';
import { imageToPdf, redactPdf } from './pdf.js';
import { pictureNotes, scanPictures, type PictureScan } from './pictures.js';
import { clearAuthors, clearHwpAuthors, leftInHwpx, sealPreview } from './preview.js';
import { joinBroken, missedHits, redactMarkdown, redactMarkdownCells, redactText, STYLE_MARK } from './rules.js';

export const ALL_RULES: readonly RedactRule[] = ['rrn', 'phone', 'email', 'card', 'account', 'passport', 'driver', 'brn', 'crn', 'ip', 'name', 'address', 'birth', 'vehicle'];
export const RULE_LABELS: Record<RedactRule, string> = {
  rrn: '주민등록번호', phone: '전화번호', email: '전자우편', card: '카드번호', account: '계좌번호', passport: '여권번호',
  driver: '운전면허번호', brn: '사업자등록번호', crn: '법인등록번호', ip: 'IP 주소', name: '사람 이름', address: '주소', birth: '생년월일', vehicle: '차량번호',
};
/** "가린 뒤 남은 곳 없음"이라 말할 때 함께 밝힐, 이번에 보지 않은 항목 (개인정보 갈래만 — 법인번호·IP 는 개인정보가 아니라 뺀다) */
const PERSONAL: readonly RedactRule[] = ['rrn', 'phone', 'email', 'card', 'account', 'passport', 'driver', 'name', 'address', 'birth', 'vehicle'];

export interface RedactParams {
  path: string;
  rules?: RedactRule[];
  mask_char?: string;
  dry_run?: boolean;
  output_path?: string;
  output_dir?: string;
  /** 가리지 않고 남길 글 (기관 대표번호·담당 공무원 이름 등) — 띄어쓰기·하이픈은 무시하고 비교 */
  keep?: string[];
  /** 한글 문서를 가린 뒤 PDF 로도 저장 */
  also_pdf?: boolean;
  /** 결과 이름 뒷말 (`<이름>_<뒷말>.<확장자>`, 기본 "가림") */
  suffix?: string;
}

/** where: 찾은 자리 갈래 (본문 table·paragraph …, 첫 쪽 미리보기 글은 preview). index·length: 기본 출력(원본 parse 기본값)에서의 자리 (hits 만) */
interface CliHit { rule: RedactRule; masked: string; where?: string; index?: number; length?: number }

/** 미리보기 글(PrvText)은 본문 앞부분을 옮긴 것이라 같은 개인정보를 두 번 센다: 30줄 명부의 전화가 56건이었다.
 *  본문에서 같은 가린 모양을 찾은 만큼은 미리보기 몫을 빼고, 본문에 없는 것(예전 판 글이 남은 미리보기)만 센다 */
export function dropPreviewDuplicates<T extends CliHit>(hits: T[]): T[] {
  const body = new Map<string, number>();
  for (const h of hits) if (h.where !== 'preview') body.set(h.masked, (body.get(h.masked) ?? 0) + 1);
  return hits.filter((h) => {
    if (h.where !== 'preview') return true;
    const n = body.get(h.masked) ?? 0;
    if (!n) return true;
    body.set(h.masked, n - 1);
    return false;
  });
}

/** 칸 안에서 두세 줄로 적은 주소를 엔진은 본문 글(hits)에서는 한 곳("…●●●,<br>●●●● ●●●●●")으로, 파일 안(fileHits)에서는 줄마다
 *  (어떤 꼴은 줄과 이은 글을 함께) 센다. 주소마다 한 곳으로 합친다: 그대로 세면 주소 하나가 "주소 3곳"(두 줄 + 미리보기 글)이 되고 글 파일 사본(1곳)과도 다르다.
 *  본문에 한 줄로 적은 주소의 몫(own)을 먼저 뺀다: 두 줄 주소를 이은 글과 가린 모양이 같아서, 빼지 않으면 한 줄 주소와 두 줄 주소가 한 곳이 된다 */
export function joinSplitLines(fileHits: CliHit[], hits: readonly CliHit[]): CliHit[] {
  const key = (rule: string, masked: string) => `${rule} ${masked.trim()}`;
  const parts = new Map<string, Array<{ masked: string; seen?: true }>>();
  const own = new Map<string, number>();
  for (const h of hits) {
    const lines = h.masked.split(BR).map((s) => s.trim());
    if (lines.length < 2) { const k = key(h.rule, h.masked); own.set(k, (own.get(k) ?? 0) + 1); continue; }
    const one = { masked: lines.join(' ') };
    // 파일 안에서는 첫 줄의 기본 주소("…●●● ●●●,")만 따로 세기도 한다 ("자양로 117, 101동" / "1004호" 가 주소 2곳이었다)
    const base = lines[0].split(',')[0];
    for (const s of new Set([one.masked, ...lines, base, `${base},`])) {
      const list = parts.get(key(h.rule, s));
      if (list) list.push(one);
      else parts.set(key(h.rule, s), [one]);
    }
  }
  if (!parts.size) return fileHits;
  return fileHits.flatMap((h) => {
    if (h.where === 'preview') return [h];
    const k = key(h.rule, h.masked);
    const n = own.get(k) ?? 0;
    if (n) { own.set(k, n - 1); return [h]; }
    const one = parts.get(k)?.pop();
    if (!one) return [h];
    if (one.seen) return [];
    one.seen = true;
    return [{ ...h, masked: one.masked }];
  });
}
interface CliReport {
  format: string;
  hits: CliHit[];
  fileHits: CliHit[];
  residual: CliHit[];
  unscanned: string[];
  /** 엔진이 검사·가리기를 못 한 것들의 안내 (삽입 그림·삽입 개체·문서 이력·미리보기 그림) */
  warnings?: string[];
  output: string | null;
  /** --keep 을 받은 엔진: 걸렸지만 남길 글이라 가리지 않은 본문 자리 수 (옛 엔진은 없다) */
  kept?: number;
}

/** kordoc CLI 가 redact --keep 을 아는가: 같은 판의 라이브러리가 남길 글 비교(redactKeepMatcher)를 내보내면 안다.
 *  그래도 CLI 가 "unknown option" 으로 거절하면 그때부터 예전 길로 간다 */
let cliKeeps: boolean = 'redactKeepMatcher' in kordocLib;
const unknownKeep = (r: CliResult) => r.code !== 0 && /unknown option '--keep/.test(r.stderr);

/** 엔진 안내에서 "가렸다고 말하면 안 되는 것"을 센다: 삽입 개체(OLE·EMF)·문서 이력·지우지 못한 미리보기 그림.
 *  이것을 버리면 가리지 못한 것이 있는데 "못 본 곳 0"으로 나간다. 삽입 그림(pictures)은 수만 돌려준다:
 *  그림 속 글자는 scanPictures 가 따로 읽어, 걸리는 글이 있거나 읽지 못한 그림만 알린다 */
export function blindSpots(warnings: readonly string[] = []): { count: number; notes: string[]; pictures: number } {
  const num = (re: RegExp) => warnings.reduce((n, w) => n + Number(re.exec(w)?.[1] ?? 0), 0);
  const pictures = num(/삽입 그림 (\d+)개/);
  const objects = num(/삽입 개체 (\d+)개/);
  const history = warnings.some((w) => /문서 이력/.test(w));
  const preview = warnings.some((w) => /미리보기 이미지.*지우지 못했/.test(w));
  // 파일 안의 빈 자리(옛 판의 글 조각이 남을 수 있다)를 못 비웠거나, 무엇인지 모르는 부품을 검사하지 못했다
  const slack = warnings.some((w) => /미할당 섹터.*비우지 못했/.test(w));
  const unknown = warnings.some((w) => /알 수 없는 바이너리.*검사하지 못했/.test(w));
  const notes: string[] = [];
  // 할 일까지 적는다 (44차: 무엇을 하면 되는지 말하지 않았다)
  if (objects) notes.push(`문서 안 개체 ${objects}개(다른 프로그램으로 넣은 문서·그림)는 가리지 못했습니다. 한글에서 그 개체를 열어 직접 지우거나 그림으로 바꾼 뒤 다시 가리세요.`);
  if (history) notes.push('문서 이력이 들어 있습니다. 이전 판의 글은 조각 단위로만 검사했습니다. 한글에서 문서 이력을 지우고 다시 저장한 뒤 가리면 더 확실합니다.');
  if (preview) notes.push('첫 쪽 미리보기 그림을 지우지 못했습니다. 한글에서 다시 저장하면 새로 만들어집니다.');
  if (slack) notes.push('파일 안의 빈 자리를 비우지 못했습니다. 고치기 전 글 조각이 남아 있을 수 있으니, 한글에서 다른 이름으로 저장한 뒤 내보내세요.');
  if (unknown) notes.push('파일 안에 무엇인지 알 수 없는 부품이 있어 검사하지 못했습니다. 한글에서 다른 이름으로 저장한 사본을 가리세요.');
  return { count: objects + (history ? 1 : 0) + (preview ? 1 : 0) + (slack ? 1 : 0) + (unknown ? 1 : 0), notes, pictures };
}

/** 표 칸 안 줄바꿈 표지 */
const BR = /<br\s*\/?>/gi;
const norm = (s: string) => s.replace(/[\s\-–.()·,|]/g, '').toLowerCase();

const SEP = /[\s\-–.()·,|]/g;
const esc = (c: string) => c.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** 남길 글 안에 걸린 글이 낱말째 들어 있나 (앞뒤가 글자·숫자가 아님). 전자우편은 점·밑줄도 낱말 글자다 */
function unitIn(keep: string, hit: string): boolean {
  const chars = [...hit.replace(SEP, '')];
  if (chars.length < 2) return false;
  const word = hit.includes('@') ? /[가-힣A-Za-z0-9._%+-]/ : /[가-힣A-Za-z0-9]/;
  for (const m of keep.matchAll(new RegExp(chars.map(esc).join('[\\s\\-–.()·,|]*'), 'gi'))) {
    const before = keep[m.index - 1];
    const after = keep[m.index + m[0].length];
    if ((!before || !word.test(before)) && (!after || !word.test(after))) return true;
  }
  return false;
}

/** 원문에서 남길 글이 나온 자리가 걸린 곳(at, len)을 덮나 (띄어쓰기·하이픈 무시) */
function coveredIn(keep: string, text: string, at: number, len: number): boolean {
  const chars = [...keep.replace(SEP, '')];
  const from = Math.max(0, at - keep.length * 3);
  const re = new RegExp(chars.map(esc).join('[\\s\\-–.()·,|]*'), 'gi');
  for (const m of text.slice(from, at + len + keep.length * 3).matchAll(re)) {
    const start = from + m.index;
    if (start <= at && start + m[0].length >= at + len) return true;
  }
  return false;
}

/** 남길 것인가: 같은 글이거나(띄어쓰기·하이픈 무시) 남길 글 안에 낱말째 들어 있으면("가온시청 031-123-4567" 안의 번호).
 *  글자 일부만 겹치면 남기지 않는다: 남길 것 "김민수" 가 남의 이름 "김민"을, "시청로 123" 이 이웃 주소 "시청로 1" 을 남겼다.
 *  원문(text)과 자리(at)를 주면 원문에서 남길 글이 나온 자리가 걸린 곳을 덮을 때도 남긴다(주소 찾기가 "시청로 123" 의 "시청로 1" 만 잡은 것).
 *  part: 걸린 글이 앞 주소에서 떼어 낸 상세주소(동·호)다. 남길 글 안의 낱말로는 보지 않는다: 남길 글 "… 한빛로 123, 202동 303호" 가
 *  다른 주소의 괄호 뒤 "202동 303호" 를 남겨 "●●● ●● (●●●, ●●●●●) 202동 303호" 가 되었다 (남길 글이 그 동·호 자체이거나 원문에서 덮을 때만 남긴다) */
export function keepMatcher(keep?: string[]): (s: string, text?: string, at?: number, part?: boolean) => boolean {
  const list = (keep ?? []).map((raw) => ({ raw, n: norm(raw) })).filter((k) => k.n.length >= 2);
  if (!list.length) return () => false;
  return (hit: string, text?: string, at?: number, part?: boolean) => {
    // 칸 안 줄바꿈을 넘어 걸린 주소("시청로<br>123")도 남길 글("시청로 123")과 견준다
    const s = hit.replace(BR, ' ');
    const n = norm(s);
    return n.length >= 2 && list.some((k) => k.n === n || (k.n.includes(n) && ((!part && unitIn(k.raw, s)) || (text !== undefined && at !== undefined && coveredIn(k.raw, text, at, hit.length)))));
  };
}

/** 룰별 건수 + 가려진 견본 (최대 3개) */
function summarize(hits: Array<{ rule: RedactRule; masked: string }>): RedactResult['hits'] {
  const by = new Map<RedactRule, { count: number; samples: Set<string> }>();
  for (const h of hits) {
    const e = by.get(h.rule) ?? { count: 0, samples: new Set<string>() };
    e.count++;
    // 칸 안 줄바꿈을 넘어 걸린 주소의 가린 꼴에는 줄바꿈 표지(<br>)가 든다: 화면 견본에는 빈칸으로
    if (e.samples.size < 3) e.samples.add(h.masked.replace(BR, ' '));
    by.set(h.rule, e);
  }
  return [...by].map(([rule, e]) => ({ rule, count: e.count, samples: [...e.samples] }));
}

/** 파일 이름 속 개인정보도 가린다 (예: 홍길동_900101-1234567.hwpx) */
function maskName(name: string, rules: readonly RedactRule[], maskChar: string): string {
  const probe = name.replace(/_/g, ' ');
  const out = [...name];
  const mask = /[*?\\/:"<>|]/.test(maskChar) ? '●' : maskChar;
  for (const h of redactText(probe, { rules, maskChar: mask }).hits) {
    for (let k = 0; k < h.length; k++) if (h.masked[k] !== probe[h.index + k]) out[h.index + k] = mask;
  }
  return out.join('');
}

/** count: 되살리기 패치에 쓰는 출력(views[0])에서 센 수. shared: 남기지 않을 다른 원문도 같은 가린 모양을 가진다 */
interface KeptForm { orig: string; count: number; shared: boolean }

/** 남길 원문 → 가린 모양. views[0] 은 되살리기 패치에 쓰는 출력(keep), 나머지는 엔진(CLI)이 가릴 곳을 찾는 기본 출력:
 *  테두리 없는 틀 표 속 명단처럼 기본 출력에서만 머리글 문맥이 보여 가려지는 이름이 있다. 남길 원문이 둘인 모양은 되살리지 않고,
 *  남기지 않을 원문도 가진 모양(shared)은 통째로 되살리면 그것까지 드러나거나 남의 자리에 남길 글이 들어간다 */
function keptForms(views: readonly string[], rules: readonly RedactRule[], maskChar: string, keep: (s: string, text?: string, at?: number) => boolean): Map<string, KeptForm> {
  const forms = new Map<string, KeptForm | null>();
  const shared = new Set<string>();
  views.forEach((markdown, v) => {
    for (const h of redactMarkdown(markdown, { rules, maskChar }).hits) {
      const orig = markdown.slice(h.index, h.index + h.length);
      const cur = forms.get(h.masked);
      if (!keep(orig, markdown, h.index)) { shared.add(h.masked); continue; }
      if (cur === null) continue;
      if (cur && cur.orig !== orig) forms.set(h.masked, null);
      else forms.set(h.masked, { orig, count: (cur?.count ?? 0) + (v === 0 ? 1 : 0), shared: false });
    }
  });
  return new Map([...forms].flatMap(([m, f]): Array<[string, KeptForm]> => (f ? [[m, { ...f, shared: shared.has(m) }]] : [])));
}

/** 견본 목록에서 남길 것을 뺀다 (그 가린 모양은 남길 원문에서만 나온다 — keptForms 가 확인) */
function dropKept(hits: CliHit[], forms: Map<string, unknown>): CliHit[] {
  return hits.filter((h) => !forms.has(h.masked));
}

const unchecked = (rules: readonly RedactRule[]) => PERSONAL.filter((r) => !rules.includes(r));

/** 손질 작업자가 kordoc CLI 를 돌려 달라고 주 스레드에 부탁한다. 주 스레드가 멈춤 신호와 함께 돌려 멈추면 자식도 끝난다
 *  (작업자가 직접 띄우면 작업자를 끝내도 자식이 남는다). 무거운 parse·patch 를 엔진 밖 자식에서 하고 끝나면 메모리를 모두 놓는다 */
type AskCli = (args: string[]) => Promise<CliResult>;
/** 서식 그대로 읽기 인자와 그 결과 글 (CLI 기본 출력은 parse(layoutTables keep).markdown 과 같다). 못 읽으면 null */
const keepArgs = (path: string) => [path, '--keep-layout-tables', '--silent'];
const keepOut = (r: CliResult): string | null => (r.code === 0 ? r.stdout.replace(/\n$/, '') : null);

/** 가린 사본의 글을 고친 마크다운대로 서식 그대로 바꿔 넣는다. kordoc CLI patch 로(1만 5천 줄 명부 하나에 patchHwpx 가
 *  작업자 RSS 1.5GB 를 썼다). 결과 바이트는 patchDocument 와 같다(HWPX 는 version.xml 보탬). 작업 파일은 사본 옆 작업 폴더에 */
async function patchInPlace(ask: AskCli, path: string, markdown: string, format: 'hwp' | 'hwpx'): Promise<void> {
  // CLI 는 내용으로 형식을 고르고 출력 확장자가 그 형식이어야 한다 (HWPX 를 .hwp 이름으로 저장한 파일)
  const real = await sniffHangul(path, format);
  const edited = join(dirname(path), 'work.md');
  const out = join(dirname(path), `.${Date.now()}_가림.${real}`);
  try {
    await writeFile(edited, markdown, 'utf-8');
    const r = parseCliJson<{ success?: boolean; error?: string }>(await ask(['patch', path, edited, '-o', out, '--json', '--silent']), '고친 글을 반영하지 못했습니다.');
    if (!r.success) throw new Error(r.error || '고친 글을 반영하지 못했습니다.');
    const data = new Uint8Array(await readFile(out));
    await atomicWriteFile(path, real === 'hwpx' ? await withVersionXml(data) : data);
  } finally {
    // 제자리 반영을 못 한 편집이 있으면 CLI 가 대체본(.rewrite.hwpx)도 쓴다: 쓰지 않으니 함께 지운다
    await Promise.all([edited, out, out.replace(/\.hwpx?$/i, '.rewrite.hwpx')].map((f) => rm(f, { force: true })));
  }
}

/** 한글 문서 가리기의 작업 사본을 두는 임시 폴더 이름 앞머리 */
const REDACT_WORK = 'kordoc-redact-';

/** 임시 폴더의 다 된 사본을 잡아 둔 결과 이름 자리로. 임시 폴더가 다른 디스크면(EXDEV: 결과 폴더가 다른 드라이브·공유 폴더) 옆에 다 쓴 뒤 바꿔 넣는다 */
async function moveInto(from: string, to: string): Promise<void> {
  try {
    await renameRetry(from, to);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'EXDEV') throw err;
    await atomicWriteFile(to, await readFile(from));
  }
}

/** 엔진 시작 때: 꺼지며 남은 가리기 작업 사본을 치운다. 임시 폴더의 작업 폴더, 그리고 예전 판이 결과 폴더(설정의 저장 폴더)에 두던
 *  숨은 사본 `.kordoc-redact-*`. 한 시간 넘은 것만(MCP 엔진이 지금 쓰는 것을 지우지 않게). 지운 수 */
export async function sweepRedactLeftovers(olderThanMs = 60 * 60_000): Promise<number> {
  let n = 0;
  const sweep = async (dir: string, ok: (name: string) => boolean) => {
    for (const name of await readdir(dir).catch(() => [] as string[])) {
      if (!ok(name)) continue;
      const full = join(dir, name);
      const st = await stat(full).catch(() => null);
      if (!st || Date.now() - st.mtimeMs < olderThanMs) continue;
      if (name.startsWith(REDACT_WORK)) {
        const files = await readdir(full, { withFileTypes: true }).catch(() => null);
        if (!files?.every((f) => f.isFile() && isRedactWorkFile(f.name))) continue;
      }
      await rm(full, { recursive: true, force: true }).then(() => { n++; }, () => undefined);
    }
  };
  await sweep(tmpdir(), (name) => name.startsWith(REDACT_WORK) && !hasLiveOwner(name));
  const out = getSettings().convert.output_dir?.trim();
  if (out) await sweep(out, (name) => name.startsWith(`.${REDACT_WORK}`));
  return n;
}

/** 한글 파일의 실제 형식: ZIP(PK) 이면 HWPX, 아니면 HWP. 못 읽으면 확장자대로 */
async function sniffHangul(path: string, fallback: 'hwp' | 'hwpx'): Promise<'hwp' | 'hwpx'> {
  const head = await readFile(path).then((b) => b.subarray(0, 2).toString('latin1'), () => '');
  return head === 'PK' ? 'hwpx' : head ? 'hwp' : fallback;
}

/** 엔진(CLI)이 걸린 곳을 찾은 기본 출력의 자리와 가린 모양 */
export interface CliMark { index: number; length: number; masked: string }

/** 서식 그대로 읽은 원본 글이 기본 출력과 같은가: 엔진이 기본 출력에서 찾은 걸린 곳마다 그 자리 글이 가린 모양의 안 가린 글자와 모두 맞는지 본다.
 *  테두리 없는 틀 표가 있으면 두 출력은 그 표부터 글 자리가 어긋나 맞지 않는다 → 그때는 기본 출력을 따로 읽는다.
 *  마지막 걸린 곳 뒤의 틀 표는 이것으로 못 가르지만, 그 뒤에서는 엔진이 기본 출력으로 걸린 곳을 하나도 찾지 못했다 */
export function sameView(text: string, marks: readonly CliMark[], maskChar: string): boolean {
  if (!marks.length) return false;
  for (const m of marks) {
    if (m.masked.length !== m.length || m.index < 0 || m.index + m.length > text.length) return false;
    for (let k = 0; k < m.length; k++) if (m.masked[k] !== maskChar && m.masked[k] !== text[m.index + k]) return false;
  }
  return true;
}

/** 원본 글에서 엔진이 가린 글자를 가림 글자로 바꾼다 (sameView 가 참일 때 사본 글의 어림) */
export function overlayMarks(text: string, marks: readonly CliMark[], maskChar: string): string {
  const chars = text.split('');
  for (const m of marks) for (let k = 0; k < m.length; k++) if (m.masked[k] === maskChar) chars[m.index + k] = maskChar;
  return chars.join('');
}

/** 한글 문서를 읽은 글(마크다운)만 돌려준다: parse 결과의 블록·그림은 바로 놓는다. 못 읽은 문서는 null */
const readMd = (path: string, keepLayout: boolean): Promise<string | null> =>
  readFile(path).then((b) => parse(b, { reflowPages: false, ...(keepLayout ? { layoutTables: 'keep' } : {}) })).then((r) => (r.success ? r.markdown : null));

/** 원본을 서식 그대로 읽은 글을 kordoc CLI 자식에서 받는다(CLI 기본 출력은 parse(layoutTables keep).markdown 과 같다).
 *  엔진 작업자에서 읽으면 35MB XML 명부 한 번에 작업자 RSS 가 800MB 를 넘고 끝난 뒤에도 엔진에 650MB 가 남았다.
 *  엔진이 본 기본 출력과 같은지도 맞춰 본다(sameView). 못 읽었으면 빈 값: 손질이 예전처럼 읽는다 */
async function readKeepByCli(path: string, marks: readonly CliMark[], maskChar: string, signal?: AbortSignal): Promise<FinishPre> {
  const text = keepOut(await runKordocCli(keepArgs(path), { signal }));
  return text === null ? {} : { keepText: text, tried: !sameView(text, marks, maskChar) };
}

/** 사본 손질 작업에 넘기는 것 (구조화 복제되는 값만). 엔진 결과 JSON 은 통째로 넘기지 않는다 (1만 5천 줄 명부에서 8MB) */
interface FinishIn {
  path: string; format: 'hwp' | 'hwpx'; rules: readonly RedactRule[]; maskChar: string; keep?: string[]; dryRun: boolean;
  /** 사본 이름을 가리려고 원본 글(기본 읽기)이 필요한가 */
  names: boolean; work?: string;
  /** 찾은 곳 목록(미리보기 겹침 뺀 것)·기본 출력의 걸린 자리·남은 곳 수·사본. kept: 엔진이 남길 글을 받아 가리지 않은 곳 수(되살리기 없음) */
  cli: { listed: CliHit[]; marks: CliMark[]; residual: number; output: string | null; kept?: number };
}
/** 작업자를 띄운 뒤 port 로 넘기는 것: CLI 로 서식 그대로 읽어 둔 원본 글 (없으면 손질이 필요할 때 읽는다).
 *  tried: 그 글이 기본 출력과 같지 않다 (틀 표 문서 등) */
interface FinishPre { keepText?: string; tried?: boolean }
interface FinishOut { listed: CliHit[]; keptCount: number; more: string[]; leftover: number; output: string | null; plain?: string | null }

/** 엔진(CLI) 뒤의 사본 손질: 남길 글 되살리기·놓친 주소 마저 가리기·남은 곳 세기. 작업자 스레드에서 돈다(registerJob 'redact-finish'):
 *  엔진 주 스레드에서 kordoc parse 를 여러 번 돌려 1만 5천 줄 명부에서 13.9초·1,660MB, 주 스레드가 1.9초씩 멈췄다.
 *  원본은 서식 그대로 한 번만 읽고(보통 엔진 주 쪽이 CLI 로 미리, readKeepByCli), 기본 출력은 그 글이 엔진이 찾은 자리와 모두 맞으면 다시 읽지 않는다(sameView).
 *  사본 이름 가리기(maskOutputNames)에 쓸 원본 글도 여기서 돌려준다. 1만 5천 줄 명부에서 원본 읽기 2번에 사본 읽기 1번(각 1초 남짓)이었다 */
async function finishHangul(d: FinishIn, stage: (message: string) => void, next: () => Promise<unknown>, ask: AskCli): Promise<FinishOut> {
  const { format, rules, maskChar } = d;
  const report = { output: d.cli.output, residual: d.cli.residual };
  const keep = keepMatcher(d.keep);
  // 작업자는 CLI 가 원본을 읽는 동안 미리 떠 있다가 그 글을 받는다 (작업자 띄우는 시간을 겹친다)
  const { keepText, tried } = (await next()) as FinishPre;
  let keepView: Promise<string | null> | undefined = keepText !== undefined ? Promise.resolve(keepText) : undefined;
  let plainView: Promise<string | null> | undefined;
  let checked: Promise<string | null> | undefined;
  /** 서식 그대로 읽은 원본 글이 기본 출력과 같으면 그 글, 아니면 null. 맞춰 볼 자리가 없거나 이미 아니라고 확인됐으면 읽지 않는다 */
  const verified = () => (checked ??= !d.cli.marks.length || tried ? Promise.resolve(null)
    : original(true).then((k) => (k !== null && sameView(k, d.cli.marks, maskChar) ? k : null), () => null));
  /** 한글 문서를 서식 그대로 읽은 글: kordoc CLI 자식에서. CLI 가 못 읽으면 예전처럼 여기서 읽는다(그래도 못 읽으면 null) */
  const readKeepText = (path: string) => ask(keepArgs(path)).then(keepOut).then((md) => md ?? readMd(path, true));
  const original = (keepLayout: boolean): Promise<string | null> => {
    if (keepLayout) return (keepView ??= readKeepText(d.path));
    // 서식 그대로 읽은 글이 있고 기본 출력과 같으면 그것을 쓴다
    plainView ??= keepView ? verified().then((k) => k ?? readMd(d.path, false)) : readMd(d.path, false);
    return plainView;
  };
  const readKeep = (path: string) => readKeepText(path).then((md) => md ?? '', () => '');
  let listed = d.cli.listed;
  let keptCount = 0;
  const more: string[] = [];
  let leftover = 0;
  /** 지금 사본(report.output)의 서식 그대로 읽은 글: 손대지 않았으면 다음 단계가 다시 읽지 않는다 */
  let outText: string | undefined;
  /** 남길 글을 되살려 사본 글이 엔진이 가린 글과 달라졌다 (그 뒤 주소 찾기는 사본을 읽는다) */
  let restoredCopy = false;
  if (d.cli.kept !== undefined) keptCount = d.cli.kept;
  else if (d.keep?.length) {
    stage('남길 글 되살리는 중');
    // 되살리기 패치는 keep 출력으로 (틀 표 문서에서 기본 출력은 엔진이 거부). 원본·사본을 같은 출력으로 맞춘다.
    // 같은 가린 모양을 남의 글도 가졌는지는 엔진이 가릴 곳을 찾은 기본 출력에서도 본다
    const orig = await original(true);
    const seen = orig !== null ? await original(false) : null;
    // 두 출력이 같으면 한 번만 훑는다 (같은 글을 두 번 훑어도 결과는 같다)
    const forms = orig !== null ? keptForms([orig, ...(seen !== null && seen !== orig ? [seen] : [])], rules, maskChar, keep) : new Map<string, KeptForm>();
    if (orig !== null && forms.size) {
      // 남의 글과 같은 모양으로 가려진 것은 찾은 곳에서 빼지 않는다 (빼면 그 사람 것까지 "찾지 못했습니다"로 나온다)
      const own = new Map([...forms].filter(([, f]) => !f.shared));
      listed = dropKept(listed, own);
      keptCount = [...own.values()].reduce((a, f) => a + f.count, 0);
      // 가린 사본에서 남길 글을 되살린다 (본문·표 — 서식 그대로 패치)
      if (report.output && !report.output.toLowerCase().endsWith('.md')) {
        const masked = await readKeepText(report.output);
        if (masked !== null) {
          const before = orig;
          let md = masked;
          // 사본은 같은 길이로 가려 원본과 글자 자리가 맞는다 → 원본 그 자리가 남길 원문인 곳만 되살린다 (남의 "김●●" 자리에 남길 이름을 넣지 않게).
          // 자리가 안 맞으면(가림 글자가 마크다운 기호라 \ 가 붙는 등) 남길 원문에서만 나오는 모양만 되살리고 나머지는 가린 채로 둔다
          const aligned = md.length === before.length;
          // 가린 모양이 더 긴 가림의 앞부분과 같을 수 있다: 남길 이름 "김민"(김●)을 되살리다 다른 사람의 "김●●"까지 "김민●"로 바꾸면
          // 가린 글에 엉뚱한 글자가 들어간다 → 앞뒤가 가림 글자가 아닌 자리만 되살린다
          const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
          let restored = 0;
          let left = 0;
          for (const [form, f] of forms) {
            if (!aligned && f.shared) { left += f.count; continue; }
            md = md.replace(new RegExp(`(?<!${esc(maskChar)})${esc(form)}(?!${esc(maskChar)})`, 'g'), (m: string, at: number) => {
              if (aligned && !before.startsWith(f.orig, at)) return m;
              restored++;
              return f.orig;
            });
          }
          keptCount = restored;
          if (left) more.push(`남길 것 ${left}곳은 다른 글과 같은 모양으로 가려져 가린 채로 두었습니다. 가린 사본에서 직접 고치세요.`);
          if (md !== masked) { await patchInPlace(ask, report.output, md, format); restoredCopy = true; }
          else outText = md;
        }
      }
    }
  }
  // kordoc 주소 규칙이 놓친 도로명·지번 주소(rules.ts): 가린 사본에서 마저 가리고(미리 찾아보기면 원본에서 세기만) 목록에 더한다
  // 엔진 전화 규칙이 못 잡는 지역번호 없는 전화("홍가온☎2345-7240")도 같은 길로 (rules.ts missedHits: 보낼 글·글 파일 사본·PDF 와 같은 판정)
  if (rules.includes('address') || rules.includes('phone')) {
    const missedIn = (text: string, orig?: string | null) => missedHits(text, rules, maskChar, orig ?? undefined);
    const what = [...(rules.includes('address') ? ['주소'] : []), ...(rules.includes('phone') ? ['전화번호'] : [])].join('·');
    stage(`놓친 ${what} 찾는 중`);
    const target = report.output ?? d.path;
    const isMd = target.toLowerCase().endsWith('.md');
    // 사본을 다시 읽기(1만 5천 줄 명부에서 1초 남짓) 전에, 기본 출력과 같다고 확인된 원본 글에서 엔진이 가린 글자를 가림 글자로 바꾼 글에서 먼저 찾는다.
    // 사본 글은 그 글에서 더 가렸을 뿐이라 거기서 못 찾으면 사본에서도 못 찾는다. 찾거나 남길 글을 되살렸으면 사본을 읽어 예전대로 한다
    // (미리 찾아보기는 사본이 없어 이 글로 센다)
    const same = !isMd && outText === undefined && !restoredCopy ? await verified() : null;
    const guess = same !== null ? overlayMarks(same, d.cli.marks, maskChar) : null;
    const guessed = guess !== null ? missedIn(guess, same) : [];
    const none = guess !== null && guessed.every((h) => keep(guess.slice(h.index, h.index + h.length), guess, h.index, h.tail));
    // 엔진이 못 잡고 이 규칙만 잡는 주소를 남길 글로 남긴 곳도 남긴 곳으로 센다 (글 파일 사본과 같게. 안 세면 남긴 곳이 놓친 곳처럼 보였다).
    // 이어진 상세주소(tail)는 앞 주소와 한 곳이라 따로 세지 않는다
    if (none) keptCount += guessed.filter((h) => !h.tail).length;
    const md = none ? '' : isMd ? await readFile(target, 'utf-8') : outText ?? (report.output ? await readKeep(target) : guess ?? (await original(true).catch(() => null)) ?? '');
    // 가리기 전 글에서 찾는다: 엔진이 앞부분만 가린 주소는 가린 글만 보아서는 모른다 (본문에서 가린 것이 없으면 사본 글이 곧 원본 글이다)
    const orig = none || !d.cli.marks.length ? null : same ?? (report.output ? await original(!isMd).catch(() => null) : null);
    const kept = (h: { index: number; length: number; tail?: true }, from = h.index, text = md) => keep(text.slice(from, h.index + h.length), text, from, from === h.index && h.tail);
    const extra: ReturnType<typeof missedHits> = [];
    for (const h of none ? [] : missedIn(md, orig)) {
      if (kept(h) || (h.owner && kept(h, h.owner.index))) { if (!h.tail) keptCount++; continue; }
      // 남길 글이 앞 주소까지만이면(엔진이 그 앞부분을 남겼다) 동·호가 이어진 이 주소는 남길 글과 다른 주소다: 한 주소 = 한 곳이라 앞부분도 가린다.
      // 동·호만 가리면 "… 자양로 117 (자양동, 광진아파트) ●●●● ●●●●●" 처럼 누구 집인지 거의 다 남고, 글 파일 사본(통째로 가림)과도 달랐다
      // (앞부분과 동·호를 한 걸림으로 묶는다: 따로 두면 첫 쪽 글·문서 정보 손질이 남길 글 그대로인 다른 자리의 같은 주소까지 가린다)
      if (h.owner && kept(h.owner)) {
        extra.push({ rule: h.rule, index: h.owner.index, length: h.index + h.length - h.owner.index, masked: h.owner.masked + md.slice(h.owner.index + h.owner.length, h.index) + h.masked });
        keptCount = Math.max(0, keptCount - 1);
      } else extra.push(h);
    }
    if (extra.length) {
      // 다른 주소에서 찾아 이 주소에서도 가린 동·호("101동 1004호")를 엔진이 따로 한 곳으로 셌으면 뺀다: 주소 둘이 "주소 3곳" 으로 나왔다
      const again = new Map<string, number>();
      for (const h of extra) for (const s of h.done ?? []) again.set(s, (again.get(s) ?? 0) + 1);
      listed = listed.filter((x) => {
        const n = x.rule === 'address' ? again.get(x.masked) ?? 0 : 0;
        if (n) again.set(x.masked, n - 1);
        return !n;
      });
      // 괄호 뒤에 이어진 상세주소(tail)는 앞 주소와 한 곳이다: 따로 세면 주소 하나가 "주소 2곳" 으로 나왔다
      listed = [...listed, ...extra.filter((h) => !h.tail).map((h) => ({ rule: h.rule, masked: h.masked }))];
      // 엔진 규칙에 걸린 것이 없으면 엔진은 사본을 만들지 않는다 → 원본을 복사해 거기서 가린다 (안 그러면 찾았다고만 하고 파일이 없다)
      const fresh = !report.output && Boolean(d.work);
      if (fresh) { await copyFile(d.path, d.work!); report.output = d.work!; }
      if (report.output) {
        let out = md;
        for (const h of extra) out = out.slice(0, h.index) + h.masked + out.slice(h.index + h.length);
        if (isMd) await writeFile(report.output, out, 'utf-8');
        else {
          stage(`놓친 ${what} 가리는 중`);
          await patchInPlace(ask, report.output, out, format);
          // 본문 패치는 첫 쪽 미리보기 글·그림을 건드리지 않는다 → 거기 남은 주소를 마저 가린다
          // 칸 안 줄바꿈을 넘는 주소는 줄마다 나눠 찾는다(첫 쪽 글·문서 정보에는 줄바꿈 표지가 없다). 나눈 조각은 한글이 든 것만:
          // 숫자뿐인 조각("60")을 XML 전체에서 바꾸면 서식 값까지 바뀐다
          // 상세주소(tail)는 앞 주소와 묶어 찾는다(앞 주소가 이미 가려졌으면 그 가린 꼴과): 동·호만 따로 바꾸면 같은 동·호가 든 남길 글까지 가린다
          const pairs = extra.flatMap((h) => {
            let from = h.owner?.index ?? h.index;
            // 칸 안 줄바꿈 앞의 가린 주소까지 (줄마다 나눈 뒤 동·호만 남은 조각은 아래에서 남길 글과 견준다)
            if (h.tail && !h.owner) for (let br: RegExpExecArray | null; from > 0 && h.index - from < 80;) {
              if (md[from - 1] === maskChar || /[^\S\r\n]|[,，()\p{Cf}]/u.test(md[from - 1])) from--;
              else if ((br = /(?:<br\s*\/?>|\*\*|<\/?[a-z]{1,6}>)$/i.exec(md.slice(Math.max(0, from - 9), from)))) from -= br[0].length;
              else break;
            }
            const lead = h.owner ? h.owner.masked + md.slice(h.owner.index + h.owner.length, h.index) : md.slice(from, h.index);
            // 첫 쪽 글·문서 정보에는 꾸밈 표지(굵게 ** 등)가 없다
            const orig = md.slice(from, h.index + h.length).replace(STYLE_MARK, '').split(BR);
            const masked = (lead + h.masked).replace(STYLE_MARK, '').split(BR);
            return orig.length === 1 ? [[orig[0], masked[0]] as const] : orig.map((o, k) => [o.trim(), (masked[k] ?? '').trim()] as const).filter(([o, m]) => o !== m && /[가-힣]/.test(o) && !keep(o));
          });
          const { imageLeft } = await sealPreview(report.output, format, pairs, fresh);
          if (imageLeft) { leftover++; more.push(`첫 쪽 미리보기 그림에 ${[...new Set(extra.map((h) => (h.rule === 'phone' ? '전화번호' : '주소')))].join('·')}가 남아 있을 수 있습니다. 한글에서 다시 저장하면 새로 만들어집니다.`); }
          // 본문·표가 아닌 곳(머리말·글상자 등)에 있어 패치가 닿지 않은 주소
          const back = await readKeep(report.output);
          // (남길 글은 위와 같이 앞 주소와 묶어서도 견준다: 칸 안에서 줄이 갈린 남길 주소 "… 광진빌라<br>201호" 를 못 가린 곳으로 알렸다)
          const left = missedIn(back, orig).filter((h) => !kept(h, h.index, back) && !(h.owner && kept(h, h.owner.index, back)));
          const still = left.length;
          const phones = left.filter((h) => h.rule === 'phone').length;
          if (still) { leftover += still; more.push(`${[...(still > phones ? [`주소 ${still - phones}곳`] : []), ...(phones ? [`전화번호 ${phones}곳`] : [])].join('·')}은 가리지 못했습니다. 눈으로 확인하세요.`); }
        }
      }
    }
  }
  // 가린 사본을 마지막으로 다시 훑어 아직 남은 개인정보 모양을 센다 (표 칸에 나눠 적은 번호·메모·문서 정보 등).
  // 엔진·주소 규칙이 이미 남았다고 센 것보다 많으면 그만큼 더한다: 남은 곳이 있는데 "남은 곳이 없습니다"로 나가지 않게
  // HWP 요약 정보의 지은이·마지막 저장한 사람도 이름만 홀로 적힌 칸이다 (HWPX 는 아래 clearAuthors)
  // 형식은 확장자가 아니라 사본 첫 바이트로 (HWPX 를 .hwp 이름으로 저장한 파일은 작성자 지우기·남은 곳 검사를 건너뛰어 lastsaveby 가 남았다)
  const outFormat = report.output && !d.dryRun && /\.hwpx?$/i.test(report.output) ? await sniffHangul(report.output, format) : format;
  if (report.output && !d.dryRun && outFormat === 'hwp' && rules.includes('name')) await clearHwpAuthors(report.output);
  if (report.output && !d.dryRun && (outFormat === 'hwpx' || outFormat === 'hwp')) {
    if (outFormat === 'hwpx' && rules.includes('name')) await clearAuthors(report.output);
    const find = (text: string) => redactText(text, { rules, maskChar }).hits.filter((h) => !keep(text.slice(h.index, h.index + h.length), text, h.index)).map((h) => text.slice(h.index, h.index + h.length));
    // HWP 는 사본을 다시 읽은 글과 줄이 바뀌어 끊긴 번호를 이은 글로 센다: 엔진이 강제 줄바꿈·칸 안 두 문단으로 끊긴 주민번호를
    // 못 가렸는데 HWP 는 이 검사가 없어 "남은 곳 0" 으로 나갔다
    const found = outFormat === 'hwpx' ? await leftInHwpx(report.output, find).catch(() => 0)
      : await readKeepText(report.output).then((md) => (md !== null ? new Set([...find(md), ...find(joinBroken(md))]).size : 0), () => 0);
    const known = report.residual + leftover;
    if (found > known) {
      leftover += found - known;
      more.push(`가린 사본에 개인정보로 보이는 글 ${found - known}곳이 남아 있습니다(표 칸에 나눠 적은 번호, 메모, 문서 정보 등). 한글에서 열어 확인하고 직접 지우세요.`);
    }
  }
  // 예전 판으로 만든 문서에는 version.xml 이 없다 → 가린 사본에는 넣어 둔다 (엄격한 판독기가 거부하지 않게)
  if (report.output && !d.dryRun && outFormat === 'hwpx') {
    const bytes = new Uint8Array(await readFile(report.output));
    const fixed = await withVersionXml(bytes);
    if (fixed !== bytes) await writeFile(report.output, fixed);
  }
  const plain = d.names && report.output && !d.dryRun ? await original(false).catch(() => null) : undefined;
  return { listed, keptCount, more, leftover, output: report.output, ...(plain !== undefined ? { plain } : {}) };
}

registerJob('redact-finish', (d: FinishIn, port) => finishHangul(d, (message) => port.send(message), port.next, async (cli) => {
  port.send({ cli });
  return (await port.next()) as CliResult;
}));

async function redactHangul(p: RedactParams, rules: readonly RedactRule[], maskChar: string, stem: string, signal?: AbortSignal): Promise<RedactResult & { plain?: string | null }> {
  const format = formatOf(p.path) as 'hwp' | 'hwpx';
  // 작업 사본과 손질은 이름이 아니라 실제 형식으로: kordoc 4.25.87 부터 내용과 다른 확장자로는 쓰지 않아(HWPX 를 .hwp 이름으로 저장한 파일) 가리기가 실패한다
  const real = await sniffHangul(p.path, format);
  const keep = keepMatcher(p.keep);
  // 엔진(CLI)과 뒤 손질(남길 글 되살리기·주소 마저 가리기)은 임시 폴더의 작업 사본에서 하고, 다 끝난 뒤에야 결과 이름을 잡아 옮긴다.
  // 결과 폴더에 이름을 먼저 빈 파일로 잡고 숨은 작업 사본을 두었더니, 도중에 엔진이 꺼지면 0바이트 "_가림" 파일과 덜 가린 사본이 결과 폴더에 남았다
  const workDir = p.dry_run ? undefined : await mkdtemp(join(tmpdir(), REDACT_WORK + process.pid + '-'));
  const work = workDir ? join(workDir, `work.${real}`) : undefined;
  const dropWork = () => (workDir ? rm(workDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }).catch(() => undefined) : undefined);
  let outPath: string | undefined;
  const args = ['redact', p.path, '--json', '--silent', `--rules=${rules.join(',')}`, `--mask-char=${maskChar}`, ...(work ? [`--output=${work}`] : ['--dry-run'])];
  // 남길 글은 엔진이 처음부터 가리지 않게 넘긴다(--keep). 예전에는 다 가린 사본을 다시 읽고 남길 글을 되살려 패치했다(1만 5천 줄 명부에서
  // 원본·사본 읽기와 패치로 CLI 를 세 번 더 띄웠다). 옛 kordoc 은 --keep 을 몰라 바로 끝나므로 그때는 예전 길로 간다
  let keepArgs = p.keep?.length && cliKeeps ? p.keep.map((k) => `--keep=${k}`) : [];
  let report: CliReport;
  try {
    // 가리기 자식은 V8 을 메모리 아끼는 쪽으로 띄운다: 1만 5천 줄 명부에서 자식 최고 RSS 880 → 620MB(시간 +0.6초).
    // 엔진·자식 트리 최고가 1GB 를 넘나들었다
    const nodeArgs = ['--optimize-for-size'];
    let r = await runKordocCli([...args, ...keepArgs], { signal, nodeArgs });
    if (keepArgs.length && unknownKeep(r)) {
      cliKeeps = false;
      keepArgs = [];
      r = await runKordocCli(args, { signal, nodeArgs });
    }
    report = parseCliJson<CliReport>(r, '개인정보를 가리지 못했습니다.');
  } catch (err) {
    await dropWork();
    throw err;
  }
  // 단계마다 알리고 멈춤을 본다: 큰 문서는 단계 하나가 수십 초라 멈추기가 늦게 먹혀 사본이 그대로 저장됐다(44차)
  const stage = (message: string) => { signal?.throwIfAborted(); sendProgress({ current: 0, total: 0, message }); };
  let pdfPath: string | undefined;
  const blind = blindSpots(report.warnings);
  let pics: PictureScan | null = null;
  let fin: FinishOut;
  try {
  // 사본 손질은 작업자에서 (멈추면 작업자째 끝낸다. 작업 사본은 임시 폴더라 아래 dropWork 가 치운다)
  // 작업자에는 쓰는 값만 넘기고 엔진 결과의 긴 목록은 놓는다 (1만 5천 줄 명부에서 걸린 곳 6만 개, JSON 8MB)
  const listed = dropPreviewDuplicates(report.fileHits.length ? joinSplitLines(report.fileHits, report.hits) : report.hits).map(({ rule, masked }) => ({ rule, masked }));
  const marks = report.hits.flatMap((h): CliMark[] => (typeof h.index === 'number' && typeof h.length === 'number' ? [{ index: h.index, length: h.length, masked: h.masked }] : []));
  report.hits = [];
  report.fileHits = [];
  // 엔진이 남길 글을 받아 처리했으면(--keep) 되살리기를 건너뛴다
  const engineKept = keepArgs.length && cliKeeps && typeof report.kept === 'number' ? report.kept : undefined;
  const job: FinishIn = { path: p.path, format: real, rules, maskChar, keep: p.keep, dryRun: !!p.dry_run, names: !p.output_path, work, cli: { listed, marks, residual: report.residual.length, output: report.output, ...(engineKept !== undefined ? { kept: engineKept } : {}) } };
  const finish = runJob<FinishOut>('redact-finish', job, { signal, onMessage: (m: string | { cli: string[] }) => {
    // 멈춘 뒤에도 끝낸 작업자가 앞서 보낸 메시지가 도착한다: 여기서 던지면 처리 안 된 오류로 엔진이 꺼진다
    if (signal?.aborted) return;
    if (typeof m === 'string') { stage(m); return; }
    // 작업자가 부탁한 kordoc CLI(AskCli): 멈춤 신호와 함께 돌려 답을 돌려준다
    void runKordocCli(m.cli, { signal }).then((r) => finish.next(r), (err: unknown) => finish.next({ code: -1, stdout: '', stderr: errorText(err) } satisfies CliResult));
  } });
  finish.result.catch(() => undefined); // 아래 읽기가 멈춤으로 끝나도 처리 안 된 거절로 남지 않게 (기다리는 곳은 아래)
  // 남길 것·주소 규칙·사본 이름 가리기는 원본 글을 쓴다 → 작업자가 뜨는 동안 CLI 로 읽어 넘긴다. 못 읽으면 손질이 예전처럼 읽고 그 오류를 알린다
  const read = marks.length && ((p.keep?.length && engineKept === undefined) || rules.includes('address') || rules.includes('phone') || (!p.output_path && !p.dry_run))
    ? await readKeepByCli(p.path, marks, maskChar, signal).catch((err: unknown) => { if (signal?.aborted) throw err; return {}; })
    : {};
  finish.next(read satisfies FinishPre);
  fin = await finish.result;
  report.output = fin.output;
  // 손질이 다 끝났다: 이제 결과 이름을 빈 파일로 잡고(claim: 같은 원본을 둘이 가리면 둘이 같은 이름을 골라 뒤 작업이 앞 사본을 덮었다)
  // 작업 사본을 그 자리로 옮긴다
  signal?.throwIfAborted();
  if (work && report.output === work) {
    outPath = outputFile({ output_path: p.output_path, output_dir: p.output_dir, source: p.path, name: `${stem}_${p.suffix || '가림'}.${format}`, claim: true });
    await moveInto(work, outPath);
    report.output = outPath;
  }
  if (report.output && p.also_pdf && !report.output.toLowerCase().endsWith('.md')) {
    // PDF 를 못 만들어도 가린 한글 사본은 온전하다 → 그것까지 버리지 않고 알리기만 한다
    try {
      pdfPath = (await exportPdf({ path: report.output, output_path: report.output.replace(/\.(hwpx|hwp)$/i, '.pdf') }, signal)).output_path;
    } catch (err) {
      if (signal?.aborted) throw err;
      fin.more.push(`PDF로는 저장하지 못했습니다: ${errorText(err)}`);
    }
  }
  // 엔진이 삽입 그림이 있다고 알리면 그림 속 글자를 읽어 본다 (엔진은 화소를 보지 않는다). 걸리는 글이 없으면 조용히
  pics = blind.pictures ? await scanPictures(p.path, rules, keep, signal) : null;
  // 그림을 읽는 도중의 멈춤은 엔진이 오류 없이 삼키기도 한다 → 멈췄으면 그림을 다 보지 않은 결과를 내지 않는다
  signal?.throwIfAborted();
  } catch (err) {
    // 사본을 만든 뒤의 손질(남길 글 되살리기·주소 마저 가리기)이 실패하거나, PDF 저장·그림 속 글자 읽기 도중에 멈추면 반쯤 가린 사본,
    // 원본을 복사만 한 사본, 그림을 보지 않은 사본이 "가림" 이름으로 폴더에 남는다 → 그 파일(과 PDF)을 지우고 실패를 알린다
    // (가리지 않은 파일을 가린 것으로 알고 내보내지 않게)
    if (report.output && !p.dry_run) await rm(report.output, { force: true }).catch(() => undefined);
    if (outPath) await rm(outPath, { force: true }).catch(() => undefined);
    if (pdfPath) await rm(pdfPath, { force: true }).catch(() => undefined);
    await dropWork();
    throw err;
  }
  await dropWork();
  const { listed, keptCount, more, leftover } = fin;
  const picNotes = pics ? pictureNotes(pics) : [];
  const notes = [...picNotes, ...blind.notes, ...more];
  const unseen = report.unscanned.length + blind.count + (pics?.unread ?? 0);
  return {
    ...(report.output ? { output_path: report.output } : {}),
    ...(pdfPath ? { pdf_path: pdfPath } : {}),
    hits: summarize(listed),
    total: listed.length,
    residual: report.residual.length + unseen + (pics?.hits ?? 0) + leftover,
    unscanned: unseen,
    ...(notes.length ? { notes } : {}),
    preserved: !report.output || !report.output.toLowerCase().endsWith('.md'),
    unchecked_rules: unchecked(rules),
    ...(keptCount ? { kept: keptCount } : {}),
    ...(fin.plain !== undefined ? { plain: fin.plain } : {}),
  };
}

/** 고른 이름에 새 파일로만 쓴다(있으면 다음 번호): 같은 원본을 동시에 가리면 둘이 같은 이름을 골라 뒤 사본이 앞 사본을 덮고
 *  둘 다 성공으로 알렸다 (한글 사본은 claim, PDF 저장은 export 의 savePdf 와 같은 방식) */
async function saveNew(opts: Parameters<typeof outputFile>[0], data: Uint8Array | string): Promise<string> {
  for (;;) {
    const path = outputFile(opts);
    try {
      await atomicWriteFile(path, data, false);
      return path;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
    }
  }
}

async function redactPdfLike(p: RedactParams, rules: readonly RedactRule[], stem: string, signal?: AbortSignal): Promise<RedactResult> {
  const raw = new Uint8Array(await readFile(p.path));
  const bytes = formatOf(p.path) === 'image' ? await imageToPdf(raw) : raw;
  const r = await redactPdf(bytes, { rules, keep: keepMatcher(p.keep), dryRun: p.dry_run, signal });
  let outPath: string | undefined;
  // 다시 읽어 마저 칠한 곳만 있어도(처음 읽기에서는 0곳) 가린 사본을 만든다: 안 만들면 칠했다고 알리고 파일은 없다
  if (!p.dry_run && r.pdf && (r.hits.length || r.repainted)) {
    // 옆에 다 쓴 뒤 바꿔 넣는다: 제자리로 쓰다 엔진이 꺼지면 결과 이름에 반쪽 PDF 가 남았다
    outPath = await saveNew({ output_path: p.output_path, output_dir: p.output_dir, source: p.path, name: `${stem}_${p.suffix || '가림'}.pdf` }, r.pdf);
  }
  return {
    ...(outPath ? { output_path: outPath } : {}),
    hits: summarize(r.hits),
    total: r.hits.length,
    residual: r.residual,
    unscanned: r.unscanned.length,
    ...(r.unscanned.length ? { unscanned_pages: r.unscanned } : {}),
    ...(r.notes.length ? { notes: r.notes } : {}),
    preserved: false,
    unchecked_rules: unchecked(rules),
  };
}

export async function redact(p: RedactParams, signal?: AbortSignal): Promise<RedactResult> {
  const rules = p.rules?.length ? p.rules : [...DEFAULT_REDACT_RULES];
  const maskChar = p.mask_char || '●';
  redactText('', { rules, maskChar }); // 마스크 문자·룰 검사 (잘못되면 여기서 오류)
  const format = formatOf(p.path);
  const stem = maskName(stemOf(p.path), rules, maskChar);

  if (format === 'hwp' || format === 'hwpx') {
    // 사본 이름 가리기는 손질 작업자가 읽어 둔 원본 글을 쓴다 (원본을 엔진 주 스레드에서 또 읽지 않게)
    const { plain, ...r } = await redactHangul(p, rules, maskChar, stem, signal);
    return maskOutputNames(p, r, rules, maskChar, signal, plain);
  }
  if (format === 'pdf' || format === 'image') return maskOutputNames(p, await redactPdfLike(p, rules, stem, signal), rules, maskChar, signal);

  const r = await parseDoc(p.path, { images: false, signal });
  const keep = keepMatcher(p.keep);
  // 워드·엑셀 표 칸에 나눠 적은 번호(| 900101 | - | 1234567 |)도 가린다: 이 길은 가린 뒤 다시 훑는 단계가 없어 "남은 곳 0"으로 나갔다
  // 칸 안 줄바꿈(<br>)을 넘는 주소도: 줄마다 보면 둘째 줄의 동·호("자양로 117,<br>101동 1004호")가 가린 사본에 남았다
  const masked = redactMarkdownCells(r.markdown, { rules, maskChar, breaks: true });
  const hits = masked.hits.filter((h) => !keep(r.markdown.slice(h.index, h.index + h.length), r.markdown, h.index));
  // 남길 것은 원문으로 되돌린다 (같은 길이라 자리 그대로)
  let text = masked.text;
  for (const h of masked.hits) if (!hits.includes(h)) text = text.slice(0, h.index) + r.markdown.slice(h.index, h.index + h.length) + text.slice(h.index + h.length);
  const residual: RedactHit[] = hits.length ? redactMarkdownCells(text, { rules, maskChar, breaks: true }).hits.filter((h) => !keep(text.slice(h.index, h.index + h.length), text, h.index)) : [];
  let outPath: string | undefined;
  if (!p.dry_run && hits.length) {
    outPath = await saveNew({ output_path: p.output_path, output_dir: p.output_dir, source: p.path, name: `${stem}_${p.suffix || '가림'}.md` }, text);
  }
  // 사본 이름의 사람 이름도 가린다 (한글·PDF 와 같게)
  // 남길 것으로 뺀 수도 알린다 (한글 문서처럼: 안 알리면 남긴 곳을 놓친 것으로 보였다)
  const kept = masked.hits.length - hits.length;
  return maskOutputNames(p, { ...(outPath ? { output_path: outPath } : {}), hits: summarize(hits), total: hits.length, residual: residual.length, preserved: false, unchecked_rules: unchecked(rules), ...(kept ? { kept } : {}) }, rules, maskChar, signal);
}

/** 가린 사본 이름에 남은, 문서에서 가린 글(이름 등)을 가린다. 파일 이름만으로는 이름 규칙이 못 잡는다("홍길동_민원처리" 는 앞에
 *  "신청인" 같은 말이 없다) → 원문에서 가린 글을 모아 같은 글이 이름에 있으면 가리고 사본(·PDF) 이름을 바꾼다 */
async function maskOutputNames(p: RedactParams, r: RedactResult, rules: readonly RedactRule[], maskChar: string, signal?: AbortSignal, plain?: string | null): Promise<RedactResult> {
  if (p.dry_run || !r.output_path || p.output_path) return r;
  // 멈춤은 삼키지 않는다: 삼키면 그 파일을 다 된 것으로 알리고, 이름의 개인정보("홍길동_민원_가림.hwpx")도 가리지 못한 사본이 남았다
  const drop = () => Promise.all([r.output_path, r.pdf_path].filter((x): x is string => !!x).map((x) => rm(x, { force: true })));
  if (signal?.aborted) { await drop(); signal.throwIfAborted(); }
  const doc = plain !== undefined ? { markdown: plain } : await parseDoc(p.path, { images: false, ocr: 'off', signal }).catch(async (err) => {
    if (!signal?.aborted) return null;
    await drop();
    throw err;
  });
  if (!doc?.markdown) return r;
  const keep = keepMatcher(p.keep);
  const mark = /[*?\\/:"<>|]/.test(maskChar) ? '●' : maskChar;
  // 이름 한 줄을 정하려고 문서 전체를 redactText 로 훑으면 걸린 곳 수에 따라 제곱으로 느려져, 6만 줄 명부에서 엔진 주 스레드가 35초 멈췄다.
  // 가린 글이 사본 이름에 들려면 그 글이 든 줄에 이름의 글자 두 개짜리 조각이 있다 → 그런 줄만 줄 단위(redactMarkdown)로 본다.
  // 표 줄은 머리 칸이 이름 칸인지 알려 주므로 남긴다(빈 줄로 바꾼 줄은 자리만 지킨다)
  const pairs = [...new Set([r.output_path, r.pdf_path].filter((x): x is string => !!x).flatMap((x) => {
    const c = [...basename(x)];
    return c.slice(1).map((ch, i) => c[i] + ch);
  }))];
  const text = doc.markdown.split('\n').map((line) => (/^\s*\|/.test(line) || pairs.some((s) => line.includes(s)) ? line : '')).join('\n');
  // 조각으로 나눠 보는 것은 이름만 ("신청인 홍길동" 의 홍길동). 주소·번호까지 나누면 "광진구"·"3층"·"010" 같은 흔한 낱말이 파일 이름에서 가려졌다
  const found = [...new Set(redactMarkdown(text, { rules, maskChar }).hits
    .map((h) => ({ rule: h.rule, o: text.slice(h.index, h.index + h.length), at: h.index }))
    .filter(({ o, at }) => !keep(o, text, at))
    .flatMap(({ rule, o }) => (rule === 'name' ? [o, ...o.split(/[\s,]+/).filter((x) => !/\d/.test(x))] : [o]))
    .filter((o) => o.replace(/\s/g, '').length >= 2))].sort((a, b) => b.length - a.length);
  const rename = async (path: string): Promise<string> => {
    const name = basename(path);
    let next = name;
    for (const o of found) next = next.split(o).join(o.replace(/\S/g, mark));
    if (next === name) return path;
    const to = outputFile({ output_dir: dirname(path), name: next, claim: true });
    await renameRetry(path, to);
    return to;
  };
  const output_path = await rename(r.output_path);
  const pdf_path = r.pdf_path ? await rename(r.pdf_path) : undefined;
  return { ...r, output_path, ...(pdf_path ? { pdf_path } : {}) };
}

export async function redactBatch(
  p: { paths: string[]; rules?: RedactRule[]; mask_char?: string; output_dir?: string; keep?: string[] },
  signal: AbortSignal,
): Promise<{ results: Array<BatchItemResult & { total?: number; residual?: number; notes?: string[] }>; output_dir: string }> {
  const results: Array<BatchItemResult & { total?: number; residual?: number; notes?: string[] }> = [];
  const out = batchOutput(p.output_dir);
  for (const [i, path] of p.paths.entries()) {
    signal.throwIfAborted();
    // 수는 끝낸 파일 수: 시작할 때 i+1 을 보내면 마지막 파일을 하는 내내 100%로 보였다(끝난 파일 알림만 i+1)
    const step = { current: i, total: p.paths.length, message: `${i + 1}/${p.paths.length} 가리는 중` };
    sendProgress(step);
    try {
      // 결과 폴더에 못 쓰면 가리기 전에 실패로 (convert_batch 와 같다)
      const bad = out.problem(path);
      if (bad) throw bad;
      const r = await progressScope.run(step, () => redact({ path, rules: p.rules, mask_char: p.mask_char, output_dir: p.output_dir, keep: p.keep }, signal));
      // 남은 곳의 까닭(표 칸에 나눠 적은 번호·개체·문서 이력 …)도 넘긴다: 일괄에서는 "남은 의심 1곳"만 보여 어디를 볼지 몰랐다
      results.push({ path, ok: true, output_path: r.output_path, total: r.total, residual: r.residual, ...(r.notes?.length ? { notes: r.notes } : {}) });
    } catch (err) {
      if (signal.aborted) throw err;
      results.push({ path, ok: false, error: errorText(err) });
    }
    // 끝난 파일마다 결과를 알린다 (멈춰도 화면이 만든 사본과 남은 의심 곳 수를 안다)
    sendProgress({ ...step, current: i + 1, item: results[results.length - 1] });
  }
  return { results, output_dir: out.dir(p.paths[0]) };
}
