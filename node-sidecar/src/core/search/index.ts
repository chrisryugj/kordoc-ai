/** 여러 문서에서 낱말 찾기 (search_files) — 파싱 결과를 (수정 시각·크기)로 캐시
 *
 * 띄어쓰기·영문 대소문자를 가리지 않는다 ("추진계획" 으로 "추진 계획" 도 찾음). 폴더를 주면 안의 문서까지.
 */

import { stat } from 'node:fs/promises';
import { basename } from 'node:path';
import { sendProgress } from '../../infra/progress.js';
import { parseDoc } from '../converter/index.js';
import { outerTables } from '../converter/plain.js';
import { scanPaths } from '../files/index.js';
import { excerptRange } from '../redact/cut.js';

interface Entry { key: string; chunks: Array<{ page?: number; text: string }>; chars: number }

const cache = new Map<string, Entry>();
let cachedChars = 0;
const MAX_CHARS = 80_000_000;
const MAX_ENTRIES = 500;

/** 문서 글 (쪽 조각) — 수정 시각·크기가 같으면 캐시. 버전 찾기(core/versions)도 쓴다 */
export async function textOf(path: string, signal?: AbortSignal): Promise<Entry> {
  const st = await stat(path);
  const key = `${st.mtimeMs}|${st.size}`;
  const hit = cache.get(path);
  if (hit) {
    cache.delete(path);
    if (hit.key === key) {
      cache.set(path, hit);
      return hit;
    }
    cachedChars -= hit.chars;
  }
  const r = await parseDoc(path, { images: false, ocr: 'off', signal });
  const chunks = r.pages?.length ? r.pages.map((pg) => ({ page: pg.pageNumber, text: pg.markdown })) : [{ text: r.markdown }];
  const entry: Entry = { key, chunks, chars: chunks.reduce((n, c) => n + c.text.length, 0) };
  cache.set(path, entry);
  cachedChars += entry.chars;
  while ((cachedChars > MAX_CHARS || cache.size > MAX_ENTRIES) && cache.size > 1) {
    const [oldKey, old] = cache.entries().next().value!;
    cache.delete(oldKey);
    cachedChars -= old.chars;
  }
  return entry;
}

const isSpace = (ch: string) => /\s/.test(ch);

/** 표 칸에 나눠 적은 주민·전화번호: 발췌는 표 줄이 아니라서 칸을 이어 보는 가리기(splitCellHits)를 지난다 → 칸 경계를 빼 한 번호로 적는다 */
const SPLIT_NO = /(?<!\d)(?:0\d{1,2} ?\| ?(?:- ?\| ?)?\d{3,4} ?\| ?(?:- ?\| ?)?\d{4}|\d{6} ?\| ?(?:- ?\| ?)?\d{7})(?!\d)/g;

function excerpt(text: string, start: number, end: number): string {
  const [a, b] = excerptRange(text, start, end, 40);
  const part = text.slice(a, b).replace(/\s+/g, ' ').trim().replace(SPLIT_NO, (m) => m.replace(/ ?\| ?/g, ' '));
  return `${a > 0 ? '…' : ''}${part}${b < text.length ? '…' : ''}`;
}

const ENTITY: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'", nbsp: ' ' };
/** 마크다운 이스케이프(\~ \* \_ …)와 HTML 엔티티를 글자로. 한 번에 훑는다: kordoc 4.26.5~ 가 원문 글자 "&lt;" 를 "\&lt;" 로 내는데
 *  이스케이프를 푼 뒤 엔티티를 풀면 "\<" 가 되어 문서에 있는 "&lt;태그" 를 찾지 못했다. 원문의 "$" 는 "\$" 로 온다("US$5" 로 찾으면 0건이었다) */
const MD_MARKS = /\\([\\`*_{}[\]()#+\-.!|~<>&$])|&(amp|lt|gt|quot|#39|nbsp);/g;
/** 병합 칸 표(HTML)의 칸 글: 엔티티와 "\$" 만 표기다. 그 밖의 역슬래시는 원문 글자라 문단처럼 풀면 "\\서버\폴더"·"AT\&T" 의 역슬래시가 빠진다 */
const HTML_MARKS = /\\(\$)|&(amp|lt|gt|quot|#39|nbsp);/g;
const unmark = (re: RegExp) => (s: string) => s.replace(re, (_m, c: string | undefined, k: string) => c ?? ENTITY[k]);
const plainMarks = (s: string) => outerTables(s, unmark(HTML_MARKS), unmark(MD_MARKS));

/** 찾을 글 → 글자 사이의 빈칸(줄바꿈 포함)을 건너뛰고 영문 대소문자만 가리지 않는 정규식. 빈칸뿐이면 null */
function queryPattern(query: string): RegExp | null {
  const chars = [...query].filter((ch) => !isSpace(ch));
  if (!chars.length) return null;
  return new RegExp(chars.map((ch) => (/[a-z]/i.test(ch) ? `[${ch.toLowerCase()}${ch.toUpperCase()}]` : ch.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&'))).join('\\s*'), 'g');
}

/** 글자 사이 빈칸을 건너뛰며 원문에서 바로 찾아 앞뒤 문맥을 붙인다. 빈칸을 뺀 사본을 글자마다 이어 만들고 글자 자리를 숫자 배열에
 *  두던 때는 글 한 자에 약 57바이트가 쌓여 30MB 한글 CSV 한 파일에 힙이 1GB 를 넘었다(66차) */
export function findHits(chunks: Entry['chunks'], query: string, max: number): Array<{ page?: number; excerpt: string }> {
  const re = queryPattern(query);
  const hits: Array<{ page?: number; excerpt: string }> = [];
  if (!re) return hits;
  for (const c of chunks) {
    // 찾는 글은 마크다운이다: "10:00\~17:00" · "&lt;KTX 이용 안내&gt;" · "R&amp;D" 처럼 적혀 있어, 그대로 찾으면
    // 물결·꺾쇠·& 가 든 낱말은 문서에 있어도 0건이 된다 → 표기를 풀고 찾는다
    const text = plainMarks(c.text);
    re.lastIndex = 0;
    for (let m = re.exec(text); m && hits.length < max; m = re.exec(text)) {
      hits.push({ ...(c.page ? { page: c.page } : {}), excerpt: excerpt(text, m.index, m.index + m[0].length) });
    }
    if (hits.length >= max) break;
  }
  return hits;
}

export async function searchFiles(
  p: { paths: string[]; query: string; max_hits?: number },
  signal: AbortSignal,
): Promise<{ results: Array<{ path: string; hits: Array<{ page?: number; excerpt: string }> }>; searched: number; failed: number; truncated?: boolean }> {
  if (!p.query?.trim()) throw new Error('찾을 낱말을 적으세요.');
  const max = Math.min(Math.max(p.max_hits ?? 20, 1), 200);
  const { files, truncated } = await scanPaths(p.paths);
  const results: Array<{ path: string; hits: Array<{ page?: number; excerpt: string }> }> = [];
  let searched = 0;
  let failed = 0;
  for (const [i, f] of files.entries()) {
    signal.throwIfAborted();
    sendProgress({ current: i + 1, total: files.length, message: `${basename(f.path)} 찾는 중 (${i + 1}/${files.length})` });
    try {
      const hits = findHits((await textOf(f.path, signal)).chunks, p.query, max);
      searched++;
      if (hits.length) results.push({ path: f.path, hits });
    } catch (err) {
      if (signal.aborted) throw err;
      failed++;
    }
  }
  return { results, searched, failed, ...(truncated ? { truncated: true } : {}) };
}
