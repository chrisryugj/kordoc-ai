/** 받은 공문 목록: 앱 데이터 폴더 inbox.json { version: 1, broken?, items } 에 이 PC 에만 보관
 *
 * 같은 파일(경로)에 같은 공문(문서번호, 없으면 내용 지문)을 다시 넣으면 뽑은 값만 새로 읽고, 사람이 정한 상태·메모·고친 기한은 그대로 둔다.
 * 같은 경로에 다른 공문을 덮어 받아 넣으면 앞 공문 줄은 두고 새 줄을 더한다.
 * id 는 경로 해시(맥 끌어 놓기 경로의 NFD·고르기 창의 NFC 를 같은 파일로 친다), 그 경로에 다른 공문 줄이 이미 있으면 경로 + 문서번호(지문) 해시.
 */

import { createHash, randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, open, readdir, readFile, rename, stat, unlink, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import type { IRBlock } from 'kordoc';
import type { InboxBroken, InboxHoliday, InboxItem } from '../../types/rpc-contract.js';
import { dataDir, getSettings } from '../../infra/config.js';
import { brokenMark, writeListFile } from '../../infra/list-file.js';
import { logger } from '../../infra/logger.js';
import { sendProgress } from '../../infra/progress.js';
import { decodeText, parseBytes, parseDoc } from '../converter/index.js';
import { errorText } from '../errors.js';
import { formatOf } from '../files/format.js';
import { ocrModelsReady } from '../system/index.js';
import { isIsoDate, todayIso } from './dates.js';
import { extractInbox } from './extract.js';
import { holidaysBetween } from './holidays.js';
import { headOf } from '../../../studio-plugin/whole-cut.mjs';

/** manual_due: 사람이 고친 기한 ('' 은 "기한 없음"으로 정함). 화면에는 due 하나로 나간다. fp: 읽은 글의 지문(문서번호 없는 공문끼리 견줌) */
type Stored = InboxItem & { manual_due?: string; fp?: string };
/** 목록과 깨진 목록 표지 (안내를 닫을 때까지 inbox.json 에 함께 적는다) */
type Loaded = { items: Stored[]; broken?: InboxBroken };

const READABLE = new Set(['hwp', 'hwp3', 'hwpx', 'hwpml', 'pdf', 'docx', 'image', 'txt', 'md']);
const file = () => join(dataDir(), 'inbox.json');

/** 읽고 고쳐 쓰기를 한 줄로 세운다 (공문 넣기와 상태 바꾸기가 겹쳐도 서로 덮어쓰지 않게) */
let chain: Promise<unknown> = Promise.resolve();
function serial<T>(fn: () => Promise<T>): Promise<T> {
  const run = chain.then(fn, fn);
  chain = run.catch(() => undefined);
  return run;
}

// Windows에서는 다른 엔진이 표지를 읽는 짧은 동안 삭제가 거절될 수 있다.
// 다시 시도할 때마다 소유자가 그대로인지 확인한다.
async function releaseLock(path: string, token: string): Promise<boolean> {
  for (let attempt = 0; attempt < 4; attempt++) {
    try {
      if (await readFile(path, 'utf-8') !== token) return false;
      await unlink(path);
      return true;
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code === 'ENOENT') return false;
      if (!['EPERM', 'EACCES', 'EBUSY'].includes(code ?? '') || attempt === 3) break;
      await new Promise((r) => setTimeout(r, 25 * (attempt + 1)));
    }
  }
  logger.warn('[inbox] 잠금 해제 실패');
  return false;
}

const stale = (path: string) => stat(path).then((st) => Date.now() - st.mtimeMs > 10_000, () => false);

// 오래된 잠금 정리는 한 엔진만 맡는다. 다른 엔진이 새로 만든 잠금을 옮기면
// 해제 시점에 파일이 사라져 새 주인의 잠금이 10초간 남을 수 있다.
async function clearStaleLock(lock: string, seen: string, token: string): Promise<boolean> {
  const guard = lock + '.cleanup';
  try {
    await writeFile(guard, token, { flag: 'wx' });
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
    const owner = await readFile(guard, 'utf-8').catch(() => undefined);
    if (owner !== undefined && await stale(guard)) await releaseLock(guard, owner);
    return false;
  }
  try {
    return await stale(lock) && await releaseLock(lock, seen);
  } finally {
    await releaseLock(guard, token);
  }
}

/** 앱 엔진과 MCP 엔진(inbox_add)도 같은 파일을 고친다 — 읽고 고쳐 쓰는 동안 잠금 파일을 쥔다(두 엔진이 겹치면 한쪽이 고친 것이
 *  말없이 사라졌다). 10초 넘은 잠금은 죽은 엔진이 남긴 것으로 본다 */
async function locked<T>(fn: () => Promise<T>): Promise<T> {
  await mkdir(dataDir(), { recursive: true });
  const lock = `${file()}.lock`;
  // 잠금마다 고유 표지: 오래된 잠금을 치울 때·풀 때 남의 새 잠금을 지우지 않게 (두 엔진이 같은 죽은 잠금을 보고 앞 엔진이 새로 쥔 잠금을
  // 뒤 엔진이 지워 둘 다 썼다: 한쪽 메모가 사라지고도 성공으로 알렸다)
  const token = `${process.pid}:${randomBytes(8).toString('hex')}`;
  for (let i = 0; ; i++) {
    try {
      await writeFile(lock, token, { flag: 'wx' });
      break;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
      const seen = await readFile(lock, 'utf-8').catch(() => undefined);
      if (seen !== undefined && await stale(lock) && await clearStaleLock(lock, seen, token)) continue;
      // 죽은 엔진의 잠금(10초 뒤 치움)보다 오래 기다린다: 5초에 그만두면 MCP 엔진이 꺼진 뒤 10초 동안 받은 공문을 못 고쳤다
      if (i >= 240) throw new Error('받은 공문 목록을 다른 곳(AI 연결)에서 고치는 중입니다. 잠시 뒤 다시 시도하세요.');
      await new Promise((r) => setTimeout(r, 50));
    }
  }
  try {
    return await fn();
  } finally {
    // 내 잠금일 때만 푼다 (오래 걸려 남이 죽은 잠금으로 치우고 새로 쥐었으면 그 잠금은 두고)
    await releaseLock(lock, token);
  }
}
const mutate = <T>(fn: () => Promise<T>) => serial(() => locked(fn));

/** inbox.json 에 적어 둔 깨진 목록 표지 (꼴이 틀리면 없음) */
function keptMark(b: unknown): InboxBroken | undefined {
  if (!b || typeof b !== 'object') return undefined;
  const { file: f, at, empty } = b as Record<string, unknown>;
  if (typeof f !== 'string' || !f) return undefined;
  return { file: f, ...(typeof at === 'string' && at ? { at } : {}), ...(empty === true ? { empty: true } : {}) };
}

const TEXT_KEYS = ['sender', 'doc_number', 'sent_date', 'title', 'due', 'note', 'manual_due', 'fp'] as const;

/** 손으로 고쳤거나 예전 판이 쓴 줄의 꼴을 맞춘다 (requests 가 빠진 줄의 상태를 바꾸면 영어 TypeError 로 실패했다) */
function shape(x: Stored): Stored {
  const o: Record<string, unknown> = { ...x };
  for (const k of TEXT_KEYS) if (k in o && typeof o[k] !== 'string') delete o[k];
  const requests = Array.isArray(x.requests)
    ? x.requests.filter((r) => r && typeof r.text === 'string')
      .map((r) => (typeof r.due === 'string' ? { text: r.text, due: r.due, ...(typeof r.due_time === 'string' ? { due_time: r.due_time } : {}) } : { text: r.text }))
    : [];
  return {
    ...(o as unknown as Stored), requests, status: x.status === 'done' ? 'done' : 'todo',
    name: typeof x.name === 'string' ? x.name : basename(x.path).normalize('NFC'), added_at: typeof x.added_at === 'string' ? x.added_at : '',
  };
}

async function load(): Promise<Loaded> {
  if (!existsSync(file())) {
    // 깨진 목록을 옆으로 옮긴 뒤 아직 새로 저장하지 않았다: 이 엔진이 옮겼든 다른 엔진(MCP)이 옮겼든 화면에 알린다
    const left = (await readdir(dataDir()).catch(() => [] as string[])).filter((n) => n.startsWith(`${basename(file())}.broken-`)).sort().at(-1);
    if (!left) return { items: [] };
    const kept = join(dataDir(), left);
    const text = await readFile(kept, 'utf-8').catch(() => null);
    return { items: [], broken: text === null ? { file: kept } : brokenMark(kept, text) };
  }
  // 잠깐 못 읽은 것(백신이 쥠·바꿔 넣는 중)은 깨진 것이 아니다: 그대로 알린다. 여기서 "깨진 파일"로 옮기고 빈 목록으로 시작하면
  // 목록 조회 한 번에 받은 공문의 상태·메모·고친 기한이 모두 사라진다
  const text = await readFile(file(), 'utf-8').catch((err: NodeJS.ErrnoException) => {
    throw new Error(`받은 공문 목록 파일을 읽지 못했습니다(${err.code ?? err}). 잠시 뒤 다시 시도하세요.`);
  });
  let j: { items?: unknown; broken?: unknown } | null = null;
  try { j = JSON.parse(text); } catch { /* 아래에서 깨진 파일로 */ }
  if (!j || typeof j !== 'object' || !Array.isArray(j.items)) {
    // 깨진 파일은 옆에 남겨 두고 새로 시작 (다음 저장이 덮어쓰지 않게). 못 옮기면 읽은 글을 그 이름으로 써 둔다.
    // 표지를 돌려 화면이 되살리기를 안내한다(설정 파일과 같게): 전에는 빈 목록만 돌려줘 받은 공문·상태·메모가 말없이 사라진 것으로 보였다
    const keep = `${file()}.broken-${Date.now()}`;
    if (!(await rename(file(), keep).then(() => true, () => false))) await writeFile(keep, text, { flag: 'wx' }).catch(() => undefined);
    logger.warn(`[inbox] 목록 파일을 못 읽어 ${basename(keep)} 로 옮기고 새로 시작`);
    return { items: [], broken: brokenMark(existsSync(keep) ? keep : file(), text) };
  }
  const items = (j.items as Stored[]).filter((x) => x && typeof x.id === 'string' && typeof x.path === 'string').map(shape);
  const broken = keptMark(j.broken);
  return broken ? { items, broken } : { items };
}

/** 쓴 뒤 sync 하고 바꿔 넣는다(writeListFile): sync 없이 바꿔 넣으면 정전 때 0바이트 inbox.json 이 남았다.
 *  깨진 목록 표지는 안내를 닫을 때까지 함께 적는다: 공문을 넣어 새로 저장해도(다른 엔진·다음 실행에서도) 사용자가 안내를 보기 전에 사라지지 않게 */
async function save(items: Stored[], broken?: InboxBroken): Promise<void> {
  await mkdir(dataDir(), { recursive: true });
  await writeListFile(file(), JSON.stringify({ version: 1, ...(broken ? { broken } : {}), items }, null, 2));
}

export function inboxId(path: string): string {
  // 맥에서 옮겨 온 이름은 자소가 갈라진(NFD) 채로 올 수 있어 어느 운영체제에서나 완성형(NFC)으로, Windows 는 대소문자도 무시
  const nfc = path.normalize('NFC');
  const key = process.platform === 'win32' ? nfc.toLowerCase() : nfc;
  return createHash('sha256').update(key).digest('hex').slice(0, 16);
}

/** 사람이 고친 기한 → 없으면 요청 기한 중 가장 이른 것 */
function withDue(it: Stored): Stored {
  const auto = it.requests.map((r) => r.due).filter((d): d is string => Boolean(d)).sort()[0];
  const due = it.manual_due !== undefined ? it.manual_due || undefined : auto;
  const { due: _old, ...rest } = it;
  return due ? { ...rest, due } : rest;
}

function view(it: Stored): InboxItem {
  const { manual_due: _m, fp: _f, ...rest } = it;
  return rest;
}

/** 같은 공문인가: 문서번호가 둘 다 있으면 문서번호로, 아니면 읽은 글의 지문으로(지문이 없는 예전 줄은 제목으로) */
const sameLetter = (x: Stored, ex: { doc_number?: string; title?: string; fp: string }) =>
  x.doc_number && ex.doc_number ? x.doc_number === ex.doc_number : x.fp ? x.fp === ex.fp : (x.title ?? '') === (ex.title ?? '');

/** 새 줄의 id: 처음 넣는 경로는 경로 해시, 그 id 가 이미 있으면(같은 경로의 다른 공문 줄) 경로 + 문서번호(없으면 지문) 해시 */
function newId(list: Stored[], path: string, key: string): string {
  let id = inboxId(path);
  for (let n = 0; list.some((x) => x.id === id); n++) id = inboxId(`${path}\n${key}${n ? `\n${n}` : ''}`);
  return id;
}

/** 할 일 먼저 기한 순(기한 없는 것은 뒤), 끝난 것은 아래 */
function order(a: Stored, b: Stored): number {
  if (a.status !== b.status) return a.status === 'todo' ? -1 : 1;
  if (a.due !== b.due) return !a.due ? 1 : !b.due ? -1 : a.due.localeCompare(b.due);
  return b.added_at.localeCompare(a.added_at);
}

function hasImage(blocks: IRBlock[] | undefined, depth = 0): boolean {
  if (!blocks || depth > 32) return false;
  return blocks.some((b) => b.type === 'image' || hasImage(b.children, depth + 1)
    || (b.table?.cells.some((row) => row.some((c) => hasImage(c.blocks, depth + 1))) ?? false));
}

const END_LINE = /(?:^|\s)끝\s*[.．]\s*$|^\s*시\s*행\s/m;

/** 공문 끝("끝." 이나 시행 줄)까지의 블록 (끝을 못 찾으면 전부) */
const beforeEnd = (blocks: IRBlock[]) => {
  const end = blocks.findIndex((b) => END_LINE.test(b.text ?? ''));
  return end >= 0 ? blocks.slice(0, end + 1) : blocks;
};

/** 공문 끝까지의 그림 글자를 그림마다 읽는다: 문서째 다시 읽으면 시행 줄 뒤 붙임 사진까지 읽어(요청·기한을 담지 않는데)
 *  붙임 사진 60장이면 3초 넘게 걸렸다 */
async function imageTextsBeforeEnd(path: string, signal?: AbortSignal): Promise<string> {
  const r = await parseDoc(path, { images: true, plain: true, signal });
  const names: string[] = [];
  const collect = (bs: IRBlock[] | undefined, depth = 0) => {
    if (!bs || depth > 32) return;
    for (const b of bs) {
      if (b.type === 'image' && b.text) names.push(b.text);
      collect(b.children, depth + 1);
      for (const row of b.table?.cells ?? []) for (const c of row) collect(c.blocks, depth + 1);
    }
  };
  collect(beforeEnd(r.blocks ?? []));
  const out: string[] = [];
  for (const name of names) {
    signal?.throwIfAborted();
    const img = r.images?.find((x) => x.filename === name);
    if (!img) continue;
    const o = await parseBytes(Buffer.from(img.data), { ocr: true }, undefined, signal);
    if (o.success && o.markdown.trim()) out.push(o.markdown.trim());
  }
  return out.join('\n\n');
}

/** 글 파일(.txt·.md)에서 읽는 앞부분 바이트. 통째로 읽으면 글 정리·뽑기를 주 스레드에서 해 50MB 파일에 엔진이 11초 멈췄다.
 *  공문 본문·요청·시행 줄은 앞에 있다(PDF 를 앞 10쪽만 읽는 것과 같다). 공문 한 건은 몇십 KB 라 넉넉히 */
const TEXT_HEAD = 256 * 1024;

/** 글 파일의 앞부분만 읽는다. 끝은 마지막 줄바꿈에서 자른다: 글자 가운데서 자르면 UTF-8 로 못 읽어 CP949 로 잘못 읽는다
 *  (줄바꿈 0x0A 는 UTF-8·CP949 어느 쪽에서도 여러 바이트 글자 안에 들지 않는다. UTF-16 은 두 바이트 단위로) */
async function textHead(path: string): Promise<string> {
  const fh = await open(path, 'r');
  try {
    const buf = Buffer.alloc(TEXT_HEAD);
    const { bytesRead } = await fh.read(buf, 0, TEXT_HEAD, 0);
    let head = buf.subarray(0, bytesRead);
    if (bytesRead === TEXT_HEAD) {
      const utf16 = (head[0] === 0xff && head[1] === 0xfe) || (head[0] === 0xfe && head[1] === 0xff);
      const nl = head.lastIndexOf(0x0a);
      head = utf16 ? head.subarray(0, bytesRead - (bytesRead % 2)) : nl > 0 ? head.subarray(0, nl + 1) : head;
    }
    return decodeText(head);
  } finally {
    await fh.close();
  }
}

/** 이진 내용인가 (그림·압축 파일의 이름만 .txt): 글 파일에 없는 제어 글자·못 읽은 글자가 1% 넘게. 그대로 받으면 깨진 글이 공문 제목이 됐다 */
const binaryText = (t: string) => (t.match(/[\u0000-\u0008\u000b\u000e-\u001f\u007f�]/g)?.length ?? 0) > Math.max(2, t.length * 0.01);

/** today: 시행일을 못 읽은 공문의 연도 없는 날짜를 짐작할 기준일(넣은 날) */
async function readOne(path: string, signal?: AbortSignal, today = todayIso()) {
  const format = formatOf(path);
  if (!READABLE.has(format)) throw new Error('받은 공문으로 읽을 수 없는 형식입니다. HWP·HWPX·PDF(스캔본 포함) 파일을 넣으세요.');
  // PDF 는 붙임까지 합친 긴 파일이 있어 앞 10쪽만 (공문 본문·시행 줄은 앞에 있다). 글 파일은 앞 TEXT_HEAD 바이트만
  const r = format === 'txt' || format === 'md'
    ? { markdown: await textHead(path), blocks: [] as IRBlock[] }
    : await parseDoc(path, { images: false, plain: true, pages: format === 'pdf' ? '1-10' : undefined, signal });
  if ((format === 'txt' || format === 'md') && binaryText(r.markdown)) {
    throw new Error('글 파일이 아닙니다(이름만 .txt·.md 인 그림·압축 파일 등). 받은 공문 원본(HWP·HWPX·PDF)을 넣으세요.');
  }
  const hangulPictures = (format === 'hwp' || format === 'hwpx') && hasImage(beforeEnd(r.blocks ?? [])) && ocrModelsReady();
  if (r.markdown.replace(/\s/g, '').length < 20 && !hangulPictures) {
    throw new Error('글자를 읽지 못했습니다. 스캔한 공문이면 설정 › 저장과 연결에서 스캔한 쪽 글자 읽기를 켜고 다시 넣으세요.');
  }
  // 읽은 글의 지문: 문서번호 없는 공문이 같은 경로에 다시 들어왔을 때 같은 공문인지 가른다
  const fp = createHash('sha256').update(r.markdown.replace(/\s+/g, '')).digest('hex').slice(0, 16);
  const ex = { ...extractInbox(r.markdown, today), fp };
  if (!hangulPictures) return ex;
  // 한글 공문 속 그림(기한 안내·붙임 표를 그림으로 넣은 것)은 OCR 모델이 있을 때만 다시 읽어 요청·기한을 보탠다.
  // 보낸 곳·문서번호·제목은 글로 읽은 값을 그대로 쓴다 (기관 상징·캠페인 그림 글자가 끼어들어 발신명의를 흐린다).
  // 그림 없는 공문은 한 번만 읽는다. 그림이 있으면 그림 수만큼 시간이 든다(예제 그림 1장 0.1~0.4초, 실공문 그림 여러 장 1초 안팎).
  // 그림 글자는 공문 끝 앞 자리에 넣어 읽는다 (끝 뒤 글은 요청으로 보지 않는다)
  const texts = await imageTextsBeforeEnd(path, signal);
  const lines = r.markdown.split('\n');
  const endAt = lines.findIndex((l) => END_LINE.test(l));
  const withTexts = endAt >= 0 ? [...lines.slice(0, endAt), texts, ...lines.slice(endAt)].join('\n') : `${r.markdown}\n\n${texts}`;
  const more = extractInbox(withTexts, today);
  const have = new Set(ex.requests.map((q) => q.text));
  const requests = [...ex.requests, ...more.requests.filter((q) => !have.has(q.text) && (q.due || !ex.requests.length))];
  if (!requests.length && r.markdown.replace(/\s/g, '').length < 20) return { ...more, fp };
  return { ...ex, requests };
}

/** 공문을 읽어 목록에 넣는다 — 같은 경로는 뽑은 값만 갱신 */
export async function inboxAdd(paths: string[], signal?: AbortSignal): Promise<{ items: InboxItem[]; failed: Array<{ path: string; error: string }>; added: number }> {
  const items: InboxItem[] = [];
  const failed: Array<{ path: string; error: string }> = [];
  /** 새로 생긴 줄 수 (같은 공문을 다시 넣어 있는 줄을 갱신하거나 그대로 둔 것은 빼고): 효과 집계가 이것만 센다 */
  let added = 0;
  for (const [i, path] of paths.entries()) {
    signal?.throwIfAborted();
    sendProgress({ current: i + 1, total: paths.length, message: `${basename(path)} 읽는 중 (${i + 1}/${paths.length})` });
    try {
      let ex = await readOne(path, signal);
      // 같은 공문을 다른 날 다시 넣으면 처음 넣은 날을 기준일로 다시 뽑는다(시행일을 못 읽은 공문만): 오늘 기준으로 뽑아 "1. 8.(금)까지" 가
      // 한 해 뒤로 가고 기한 지남에서 빠졌다. 문서를 다시 읽는 일은 잠금 밖에서 한다
      if (!ex.sent_date) {
        const was = (await load()).items.find((x) => inboxId(x.path) === inboxId(path) && sameLetter(x, ex));
        const day = was?.added_at ? todayIso(new Date(was.added_at)) : undefined;
        if (day && day !== todayIso()) ex = await readOne(path, signal, day);
      }
      items.push(await mutate(async () => {
        const { items: list, broken } = await load();
        const here = inboxId(path);
        // 같은 공문(문서번호·제목·보낸 곳·요청 기한이 모두 같음)을 다른 파일(HWPX·PDF 사본)로 또 넣으면 새 줄을 만들지 않고 있는 줄을 그대로 둔다:
        // 두 줄이 생겨 기한 배지·접수대장에 두 번 셌다
        // 문서번호가 없으면 읽은 글 지문이 같은 줄(같은 공문을 "공문 (1).txt" 로 다시 받음: 두 줄이 생겨 효과 집계에 두 번 들어갔다)
        const dues = (r: Array<{ due?: string }>) => r.map((q) => q.due ?? '').sort().join(',');
        const twin = list.find((x) => inboxId(x.path) !== here && (ex.doc_number
          ? x.doc_number === ex.doc_number && (x.title ?? '') === (ex.title ?? '') && (x.sender ?? '') === (ex.sender ?? '') && dues(x.requests) === dues(ex.requests)
          : !x.doc_number && x.fp === ex.fp));
        if (twin) return view(twin);
        // 같은 경로의 같은 공문(문서번호, 없으면 지문)일 때만 뽑은 값을 갱신하고 사람이 정한 끝냄·메모·기한을 이어받는다.
        // 같은 이름으로 새 공문을 받아 덮어쓴 파일(Downloads\공문.hwpx)은 다른 공문이다: 이어받으면 새 공문의 기한이 끝냄 목록에 숨었고,
        // 앞 줄을 바꿔 넣으면 앞 공문의 끝냄·메모·접수일이 목록과 접수대장에서 사라졌다 → 앞 줄은 두고 새 줄을 다른 id 로 더한다
        const prev = list.find((x) => inboxId(x.path) === here && sameLetter(x, ex));
        const id = prev?.id ?? newId(list, path, ex.doc_number || ex.fp);
        const next = withDue({
          id, path, name: basename(path).normalize('NFC'), added_at: prev?.added_at ?? new Date().toISOString(),
          ...ex,
          status: prev?.status ?? 'todo',
          ...(prev?.note ? { note: prev.note } : {}),
          ...(prev?.manual_due !== undefined ? { manual_due: prev.manual_due } : {}),
        });
        await save(prev ? list.map((x) => (x.id === id ? next : x)) : [...list, next], broken);
        if (!prev) added++;
        return view(next);
      }));
    } catch (err) {
      if (signal?.aborted) throw err;
      failed.push({ path, error: errorText(err) });
    }
  }
  return { items, failed, added };
}

/** broken: 목록 파일이 깨져 옆으로 옮기고 새로 시작했다 (화면이 되살리기를 안내하고, 안내 닫기는 inboxDismissBroken) */
export async function inboxList(): Promise<{ items: InboxItem[]; broken?: InboxBroken; holidays: InboxHoliday[] }> {
  const { items, broken } = await serial(load);
  // 근무일 셈의 쉬는 날: 화면이 기한 배지·급한 공문 수를 이것으로 센다 (주말만 보면 설·추석 연휴 앞의 기한이 급하지 않게 보였다)
  const year = Number(todayIso().slice(0, 4));
  const holidays = holidaysBetween(year - 1, year + 2, getSettings().org.holidays ?? []);
  return { items: items.sort(order).map(view), ...(broken ? { broken } : {}), holidays };
}

/** 깨진 목록 안내 닫기 (되살리지 않고 이대로 씀): 표지 없이 다시 쓴다. 옮겨 둔 깨진 파일은 그대로 둔다 */
export function inboxDismissBroken(): Promise<boolean> {
  return mutate(async () => {
    const { items, broken } = await load();
    if (!broken) return false;
    await save(items);
    return true;
  });
}

/** 상태·메모·기한 고치기 — due: null 이면 뽑은 기한으로, '' 이면 기한 없음 */
export function inboxUpdate(p: { id: string; status?: 'todo' | 'done'; due?: string | null; note?: string }): Promise<InboxItem> {
  if (typeof p.due === 'string' && p.due !== '' && !isIsoDate(p.due)) throw new Error('기한은 2026-10-23처럼 연-월-일로 넣으세요.');
  return mutate(async () => {
    const { items: list, broken } = await load();
    const cur = list.find((x) => x.id === p.id);
    if (!cur) throw new Error('목록에 없는 공문입니다. 받은 공문 화면을 다시 열어 목록을 확인하세요.');
    const next: Stored = { ...cur, ...(p.status ? { status: p.status } : {}) };
    if (p.due === null) delete next.manual_due;
    else if (typeof p.due === 'string') next.manual_due = p.due;
    if (typeof p.note === 'string') {
      const note = headOf(p.note.trim(), 2000);
      if (note) next.note = note;
      else delete next.note;
    }
    const done = withDue(next);
    await save(list.map((x) => (x.id === p.id ? done : x)), broken);
    return view(done);
  });
}

export function inboxRemove(id: string): Promise<boolean> {
  return mutate(async () => {
    const { items: list, broken } = await load();
    const next = list.filter((x) => x.id !== id);
    if (next.length === list.length) return false;
    await save(next, broken);
    return true;
  });
}
