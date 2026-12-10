/** 내장 AI 모델 관리 — 추천 목록·받기(이어받기)·가져오기(폐쇄망 반입)·지우기
 *
 * 추천 목록 주소는 Hugging Face 커밋 고정 주소다(2026-10-10 HEAD 로 존재·크기 확인, 크기·sha256 은 x-linked-size·x-linked-etag 값).
 * 받기는 앱 모델 폴더에 `.part` 로 받다가 크기·GGUF 머리·sha256 을 확인한 뒤 이름을 바꾼다. 취소하면 `.part` 를 남겨 다음에 이어 받는다.
 */

import { createHash, randomUUID } from 'node:crypto';
import { createReadStream, createWriteStream, existsSync, statSync } from 'node:fs';
import { copyFile, mkdir, open, readdir, rm, stat, statfs } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { get as httpGet, type IncomingMessage } from 'node:http';
import { get as httpsGet } from 'node:https';
import { pipeline } from 'node:stream/promises';
import type { LlmCatalogItem } from '../../types/rpc-contract.js';
import { dataDir, getSettings } from '../../infra/config.js';
import { unloadEmbedded } from '../../infra/llm/embedded.js';
import { checkGguf, ggufProblem } from '../../infra/llm/gguf.js';
import { assertAllowed } from '../../infra/net-guard.js';
import { sendProgress } from '../../infra/progress.js';
import { LOCKED, renameRetry, rmRetry } from '../../infra/rename.js';
import { listLocalLlmModels } from '../system/index.js';
import { safeName, uniquePath } from './output.js';
import { HANDWRITING_REC, handwritingPath, handwritingReady } from '../ocr/models.js';

export interface CatalogEntry {
  id: string;
  name: string;
  file: string;
  /** 바이트 */
  size: number;
  sha256?: string;
  ram_gb: number;
  url: string;
  license: string;
  description: string;
  recommended?: boolean;
}

const HF = 'https://huggingface.co';

export const CATALOG: CatalogEntry[] = [
  {
    id: 'gemma3-4b',
    name: 'Gemma 3 4B',
    file: 'gemma-3-4b-it-Q4_K_M.gguf',
    size: 2489894016,
    sha256: '04a43a22e8d2003deda5acc262f68ec1005fa76c735a9962a8c77042a74a7d19',
    ram_gb: 8,
    url: `${HF}/unsloth/gemma-3-4b-it-GGUF/resolve/5a3566e716d80f709ed7b79817eaf7733d2a1fce/gemma-3-4b-it-Q4_K_M.gguf`,
    license: 'Gemma 이용 약관',
    recommended: true,
    description: '기본 추천. 구글 Gemma 3 소형 모델로 행정안전부 AI 공통기반 지원 모델(Gemma) 계열입니다. 가볍고 한국어 문장이 자연스럽습니다. 상업적 이용은 되지만 Gemma 이용 약관의 금지 용도 정책을 따라야 합니다.',
  },
  {
    id: 'qwen3-4b-2507',
    name: 'Qwen3 4B Instruct 2507',
    file: 'Qwen3-4B-Instruct-2507-Q4_K_M.gguf',
    size: 2497281120,
    sha256: '3605803b982cb64aead44f6c1b2ae36e3acdb41d8e46c8a94c6533bc4c67e597',
    ram_gb: 8,
    url: `${HF}/unsloth/Qwen3-4B-Instruct-2507-GGUF/resolve/a06e946bb6b655725eafa393f4a9745d460374c9/Qwen3-4B-Instruct-2507-Q4_K_M.gguf`,
    license: 'Apache-2.0',
    description: '가볍고 빨라 요약·문서 대화·초안에 알맞고, 양식 채우기·표 추출에서 정해진 답 꼴(JSON)을 잘 지킵니다. 메모리 8GB 이상 PC에서 쓸 수 있습니다.',
  },
  {
    id: 'gemma4-e4b',
    name: 'Gemma 4 E4B',
    file: 'gemma-4-E4B-it-Q4_K_M.gguf',
    size: 4977171584,
    sha256: '85a896a047553e842f25297ee5b031d64ff30147d9c4af17b1e4b394cd1fab87',
    ram_gb: 16,
    url: `${HF}/unsloth/gemma-4-E4B-it-GGUF/resolve/bfc15c382204943c3a8fff0c750b94ae2364d7a3/gemma-4-E4B-it-Q4_K_M.gguf`,
    license: 'Apache-2.0',
    description: '한국어 문장이 자연스러워 초안·고쳐 쓰기·보고서에 알맞습니다. 파일이 크고 느린 편이라 메모리 16GB 이상 PC에 맞습니다.',
  },
  // 비상업(NC) 라이선스 모델은 추천 목록에 넣지 않는다(업무용은 별도 계약). 사용자가 가진 파일은 "가져오기"로 쓸 수 있다
];

export function llmDir(): string {
  return join(dataDir(), 'models', 'llm');
}

const gb = (n: number) => `${(n / 1024 ** 3).toFixed(1)}GB`;

export function catalog(): LlmCatalogItem[] {
  return CATALOG.map(({ size, sha256: _sha, ...c }) => {
    // 받다 만 조각(.part)은 모델 목록(llm_list)에 안 보여 수 GB 가 남아도 화면에서 몰랐다 → 크기를 알려 지울 수 있게
    const part = join(llmDir(), `${c.file}.part`);
    const partSize = existsSync(part) ? statSync(part).size : 0;
    return {
      ...c,
      size_gb: Math.round((size / 1024 ** 3) * 10) / 10,
      downloaded: existsSync(join(llmDir(), c.file)) && statSync(join(llmDir(), c.file)).size === size,
      ...(partSize ? { part: { path: part, size: partSize } } : {}),
    };
  });
}

/** 앱 모델 폴더의 .gguf + 설정에 지정된 폴더 밖 모델 */
export function listModels(): Array<{ path: string; name: string; size: number }> {
  const list = listLocalLlmModels();
  const configured = getSettings().ai.embedded.model_path;
  if (configured && existsSync(configured) && !list.some((m) => resolve(m.path) === resolve(configured))) {
    list.push({ path: configured, name: basename(configured), size: statSync(configured).size });
  }
  return list;
}

async function isGguf(path: string): Promise<boolean> {
  const fh = await open(path, 'r');
  try {
    const buf = Buffer.alloc(4);
    await fh.read(buf, 0, 4, 0);
    return buf.toString('latin1') === 'GGUF';
  } finally {
    await fh.close();
  }
}

async function sha256Of(path: string, signal: AbortSignal): Promise<string> {
  const h = createHash('sha256');
  await pipeline(createReadStream(path), async function* (src) { for await (const c of src) h.update(c as Buffer); }, { signal });
  return h.digest('hex');
}

/** 넘겨주기(redirect)를 한 단계씩 따라가며 매번 폐쇄망 관문을 지난다.
 *  node:http(s) 를 쓰는 이유: 내장 fetch 로 Hugging Face CDN 을 받으면 1.7MB/s, https.get 은 29MB/s (2026-10 Node 26 실측) */
async function getFollow(url: string, headers: Record<string, string>, signal: AbortSignal): Promise<IncomingMessage> {
  let cur = url;
  for (let hop = 0; hop < 8; hop++) {
    await assertAllowed(cur);
    const res = await new Promise<IncomingMessage>((ok, fail) => {
      const req = (cur.startsWith('https:') ? httpsGet : httpGet)(cur, { headers, signal }, ok);
      req.on('error', fail);
    });
    const loc = res.headers.location;
    if (res.statusCode && res.statusCode >= 300 && res.statusCode < 400 && loc) {
      res.resume();
      cur = new URL(loc, cur).toString();
      continue;
    }
    return res;
  }
  throw new Error('모델 주소가 너무 여러 번 넘겨집니다. 잠시 후 다시 시도하세요.');
}

/** 받기가 끊긴 까닭 → 할 일을 적은 한국어 (네트워크 오류가 아니면 null).
 *  받기 오류는 AI 오류 표(toAiError)와 따로 둔다: 그 표의 문장은 AI 서버·긴 문서 이야기라 모델 받기에는 엉뚱했고
 *  ("기관 AI 서버나 Ollama…", "더 짧은 문서로…"), 받다 끊긴 것("aborted")·인증서 오류는 영어 원문이 그대로 떴다 */
export function downloadFailure(err: unknown, what: { subject: string; host: string; resume: boolean; elsewhere: string }): Error | null {
  const e = err as NodeJS.ErrnoException | undefined;
  const code = String(e?.code ?? '');
  const msg = e instanceof Error ? e.message : String(err);
  const head = `${what.subject}을 받지 못했습니다.`;
  const again = `연결을 확인한 뒤 다시 받기를 누르세요.${what.resume ? ' 받은 데까지는 남아 있어 이어서 받습니다.' : ''}`;
  // 기관 보안 장비(TLS 검사)는 자기 인증서로 바꿔 내보내 Node 가 믿지 못한다
  if (/CERT|SELF_SIGNED|UNABLE_TO_(GET|VERIFY|DECRYPT)|^ERR_SSL_|^ERR_TLS_|^EPROTO$/.test(code) || /certificate/i.test(msg)) {
    return new Error(`${head} 기관 보안 장비(TLS 검사)가 쓰는 인증서를 이 앱이 믿지 못해 모델 서버(${what.host})에 연결하지 못했습니다. 정보통신 담당자에게 ${what.host} 를 검사 예외로 해 달라고 하거나, ${what.elsewhere}`);
  }
  if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') {
    return new Error(`${head} 모델 서버(${what.host}) 주소를 찾지 못했습니다. 인터넷 연결(기관 프록시·방화벽 포함)을 확인한 뒤 다시 받기를 누르세요.${what.resume ? ' 받은 데까지는 남아 있어 이어서 받습니다.' : ''}`);
  }
  if (code === 'ETIMEDOUT' || code === 'UND_ERR_CONNECT_TIMEOUT') {
    return new Error(`${head} 모델 서버(${what.host})가 답하지 않습니다. ${again}`);
  }
  if (/^(ECONNRESET|ECONNREFUSED|ECONNABORTED|EPIPE|EHOSTUNREACH|ENETUNREACH|ENETDOWN|ERR_STREAM_PREMATURE_CLOSE|UND_ERR_SOCKET)$/.test(code) || /^aborted$|socket hang up|other side closed/i.test(msg)) {
    return new Error(`${head} 받는 도중 연결이 끊겼습니다. ${again}`);
  }
  return null;
}

/** 바꿔 넣기·지우기(renameRetry·rmRetry 로 잠깐 쉬었다 다시 한 뒤)가 잠긴 파일에 끝내 막히면 모델에 맞는 할 일로.
 *  (그냥 두면 문서 저장 안내 "한글·엑셀에서 열려 있어…" 가 떴다) */
async function lockedAs(op: Promise<void>, hint: string): Promise<void> {
  try {
    await op;
  } catch (err) {
    if (LOCKED.test((err as NodeJS.ErrnoException).code ?? '')) throw new Error(hint);
    throw err;
  }
}

/** 받는 동안 이만큼 바이트가 오지 않으면 끊고 이어 받기를 안내한다 (멈춘 연결은 끝없이 "받는 중"으로 남았다) */
export const STALL_MS = 60_000;

/** 받기 멈춤 감시: 바이트가 올 때마다 시계를 다시 맞추고, ms 동안 없으면 signal 을 끊는다 (응답 머리를 기다리는 동안 포함) */
function stallGuard(ms: number) {
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), ms);
  return {
    signal: ac.signal,
    watch: async function* (source: AsyncIterable<Buffer>) {
      for await (const c of source) { timer.refresh(); yield c; }
    },
    stop: () => clearTimeout(timer),
    message: (subject: string, resume: boolean) =>
      `${subject}을 받지 못했습니다. ${Math.round(ms / 1000)}초 동안 받은 것이 없어 끊었습니다. 연결을 확인한 뒤 다시 받기를 누르세요.${resume ? ' 받은 데까지는 남아 있어 이어서 받습니다.' : ''}`,
  };
}

/** 흘러가는 바이트를 세며 0.3초마다 진행률 알림 (seen: 같은 진행을 받는 중 조회에도 남김) */
function counter(start: number, total: number, label: (got: number) => string, seen?: (got: number, message: string) => void) {
  return async function* (source: AsyncIterable<Buffer>) {
    let got = start;
    let last = 0;
    for await (const chunk of source) {
      got += chunk.length;
      const now = Date.now();
      if (now - last > 300) {
        last = now;
        const message = label(got);
        seen?.(got, message);
        sendProgress({ current: got, total, message });
      }
      yield chunk;
    }
  };
}

/** 받는 중인 모델(id → 진행·멈추기). 진행 알림은 받기를 시작한 창에만 가서, 카드 창에서 시작한 받기를 본창이 몰랐다:
 *  받는 중 조회(llm_downloads)와 id 로 멈추기(llm_download_stop)로 어느 창이든 같은 받기를 보고 멈춘다 */
interface Running { current: number; total: number; message: string; stop: AbortController }
const inflight = new Map<string, Running>();

export function runningDownloads(): Array<{ id: string; current: number; total: number; message: string }> {
  return [...inflight].map(([id, r]) => ({ id, current: r.current, total: r.total, message: r.message }));
}

/** id 로 받기를 멈춘다 (받은 조각은 남김). 그 받기가 없으면 false */
export function stopDownload(id: string): boolean {
  const r = inflight.get(id);
  if (!r) return false;
  r.stop.abort();
  return true;
}

/** 모델 받기 — 이어받기(Range), 진행률 알림, 취소 시 .part 보존. stallMs 는 시험용 */
export async function downloadModel(item: CatalogEntry, signal: AbortSignal, stallMs = STALL_MS): Promise<string> {
  if (getSettings().privacy.offline) {
    throw new Error('폐쇄망 모드에서는 모델을 받을 수 없습니다. 인터넷이 되는 PC에서 받은 .gguf 파일을 "가져오기"로 넣으세요.');
  }
  const dir = llmDir();
  await mkdir(dir, { recursive: true });
  const dest = join(dir, item.file);
  if (existsSync(dest) && statSync(dest).size === item.size) return dest;
  if (inflight.has(item.id)) throw new Error('이 모델을 이미 받는 중입니다.');
  const running: Running = { current: 0, total: item.size, message: `${item.name} 받는 중`, stop: new AbortController() };
  inflight.set(item.id, running);
  // 이 호출의 멈춤(부른 창의 취소) + 다른 창의 id 로 멈추기
  const run = AbortSignal.any([signal, running.stop.signal]);
  try {
    const part = `${dest}.part`;
    let start = existsSync(part) ? statSync(part).size : 0;
    if (start > item.size) { await rm(part); start = 0; }
    const free = await statfs(dir).then((s) => s.bavail * s.bsize).catch(() => undefined);
    const need = item.size - start + 200 * 1024 ** 2;
    if (free !== undefined && free < need) throw new Error(`디스크 공간이 부족합니다 (필요 ${gb(need)}, 남은 ${gb(free)}). 공간을 비운 뒤 다시 시도하세요.`);

    if (start < item.size) {
      const stall = stallGuard(stallMs);
      const sig = AbortSignal.any([run, stall.signal]);
      running.current = start;
      try {
        const res = await getFollow(item.url, start ? { range: `bytes=${start}-` } : {}, sig);
        if (res.statusCode === 200) start = 0; // 서버가 이어받기를 모르면 처음부터
        else if (res.statusCode === 206 && start && !String(res.headers['content-range'] ?? '').startsWith(`bytes ${start}-`)) {
          // 다른 자리부터 보낸 206(일부 프록시): 이어 붙이면 해시 검사에서 수 GB 를 통째로 버린다 → 이번 응답은 버리고 처음부터 다시
          res.resume();
          await rm(part);
          throw new Error('이어받기 자리가 맞지 않아 받던 조각을 지웠습니다. 다시 받기를 누르면 처음부터 받습니다.');
        } else if (res.statusCode !== 206) {
          res.resume();
          throw new Error(`모델을 받지 못했습니다 (${res.statusCode}). 인터넷 연결을 확인하고 다시 시도하세요.`);
        }
        const label = (got: number) => `${item.name} 받는 중 ${gb(got)} / ${gb(item.size)}`;
        const seen = (got: number, message: string) => { running.current = got; running.message = message; };
        await pipeline(res, stall.watch, counter(start, item.size, label, seen), createWriteStream(part, { flags: start ? 'a' : 'w' }), { signal: sig });
      } catch (err) {
        if (run.aborted) throw err;
        if (stall.signal.aborted) throw new Error(stall.message('모델', true));
        throw downloadFailure(err, { subject: '모델', host: new URL(item.url).host, resume: true, elsewhere: '인터넷이 되는 다른 PC에서 받은 .gguf 파일을 "가진 모델 파일 가져오기"로 넣으세요.' }) ?? err;
      } finally {
        stall.stop();
      }
    }

    const size = statSync(part).size;
    if (size !== item.size) {
      if (size > item.size) await rm(part);
      throw new Error(`받은 파일 크기가 맞지 않습니다 (${size}/${item.size}). 다시 받으세요.`);
    }
    if (!(await isGguf(part))) {
      await rm(part);
      throw new Error('받은 파일이 GGUF 모델이 아닙니다. 다시 받으세요.');
    }
    if (item.sha256) {
      Object.assign(running, { current: item.size, message: '받은 파일을 확인하는 중' });
      sendProgress({ current: item.size, total: item.size, message: running.message });
      if ((await sha256Of(part, run)) !== item.sha256) {
        await rm(part);
        throw new Error('받은 파일이 손상되었습니다(검사값 불일치). 다시 받으세요.');
      }
    }
    await lockedAs(renameRetry(part, dest), '받은 모델을 모델 폴더에 넣지 못했습니다. 백신 검사 등 다른 프로그램이 파일을 쓰고 있을 수 있으니 잠시 뒤 다시 받기를 누르세요. 받은 파일은 남아 있어 확인만 하고 넣습니다.');
    sendProgress({ current: item.size, total: item.size, message: `${item.name} 받기 완료` });
    return dest;
  } catch (err) {
    // 다른 창에서 멈춘 것: 받기를 시작한 창에는 'Request cancelled' 대신 할 일을
    if (!signal.aborted && running.stop.signal.aborted) throw new Error('받기를 멈췄습니다. 다시 받기를 누르면 받은 데까지 이어서 받습니다.');
    throw err;
  } finally {
    inflight.delete(item.id);
  }
}

/** 그 번호의 프로세스가 아직 있나 (권한이 없어 못 물어도 있는 것) */
const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch (e) { return (e as NodeJS.ErrnoException).code === 'EPERM'; } };

/** 가져오는 중인 모델 이름(앱 모델 폴더 안, 소문자). 같은 이름을 또 가져오면 거절한다: 예전에는 두 가져오기가 임시 파일 하나를
 *  같이 써서, 하나는 먼저 끝난 쪽이 옮겨 간 임시 파일을 못 찾아 "찾을 수 없습니다"(실제로는 모델이 들어가 있음)로 끝났고 하나를 멈추면 다른 것도 실패했다 */
const importing = new Set<string>();

/** 폐쇄망 반입: 가진 GGUF 파일을 앱 모델 폴더로 복사 (확장자가 없어도 GGUF 머리면 받는다).
 *  머리를 읽어 텐서 자료가 파일 안에 다 있는지 보고(덜 복사된 파일), 추천 목록과 이름이 같으면 크기·검사값까지 맞춰 본다 */
export async function importModel(src: string, signal: AbortSignal): Promise<string> {
  const st = await stat(src).catch(() => null);
  if (!st?.isFile()) throw new Error('모델 파일을 찾을 수 없습니다.');
  const problem = ggufProblem(await checkGguf(src));
  if (problem) throw new Error(problem);
  const dir = llmDir();
  if (resolve(dirname(src)) === resolve(dir)) return src;
  await mkdir(dir, { recursive: true });
  let name = safeName(basename(src));
  if (!name.toLowerCase().endsWith('.gguf')) name += '.gguf';
  let dest = join(dir, name);
  if (existsSync(dest) && statSync(dest).size === st.size) return dest;
  const item = CATALOG.find((c) => c.file.toLowerCase() === name.toLowerCase());
  if (item && st.size !== item.size) {
    throw new Error(`추천 목록의 ${item.name} 파일(${gb(item.size)})과 크기가 다릅니다(이 파일 ${gb(st.size)}). 덜 복사되었으면 원본 PC에서 다시 복사하고, 다른 판이면 파일 이름을 바꿔 가져오세요.`);
  }
  const key = name.toLowerCase();
  if (importing.has(key)) throw new Error('같은 이름의 모델 파일을 가져오는 중입니다. 그 가져오기가 끝나면 목록에서 고르세요.');
  importing.add(key);
  try {
    // 받기처럼 복사하기 전에 남은 공간을 본다 (모자라면 수 GB 를 복사하다 디스크가 차서 실패했다)
    const free = await statfs(dir).then((s) => s.bavail * s.bsize).catch(() => undefined);
    const need = st.size + 200 * 1024 ** 2;
    if (free !== undefined && free < need) throw new Error(`디스크 공간이 부족합니다 (필요 ${gb(need)}, 남은 ${gb(free)}). 공간을 비운 뒤 다시 가져오세요.`);
    dest = uniquePath(dest);
    // 받기의 이어받기 파일(이름.gguf.part)과 다른 이름: 같으면 가져오기가 실패할 때 멈춰 둔 받기를 지웠고, 받는 중이면 둘이 한 파일에 썼다.
    // 호출마다 다른 이름(pid 만 붙이면 같은 엔진의 두 가져오기가 한 임시 파일을 같이 썼다)
    const part = `${dest}.import-${process.pid}-${randomUUID().slice(0, 8)}.tmp`;
    // 엔진이 가져오기 도중 꺼져 남은 임시 파일(목록에 안 보이고 화면에서 못 지운다)은 그 엔진이 더 없을 때 치운다
    for (const f of await readdir(dir).catch(() => [] as string[])) {
      const m = /\.import-(\d+)(?:-[0-9a-f]+)?\.tmp$/.exec(f);
      if (m && !alive(Number(m[1]))) await rm(join(dir, f), { force: true }).catch(() => {});
    }
    sendProgress({ current: 0, total: st.size, message: `${basename(src)} 가져오는 중 (${gb(st.size)})` });
    try {
      signal.throwIfAborted();
      if (st.size < 64 * 1024 ** 2) {
        await copyFile(src, part);
      } else {
        await pipeline(createReadStream(src), counter(0, st.size, (got) => `가져오는 중 ${gb(got)} / ${gb(st.size)}`), createWriteStream(part), { signal });
      }
      if (item?.sha256) {
        sendProgress({ current: st.size, total: st.size, message: '가져온 파일을 확인하는 중' });
        if ((await sha256Of(part, signal)) !== item.sha256) {
          throw new Error(`추천 목록의 ${item.name} 파일과 내용이 다릅니다(검사값 불일치). 복사하다 손상되었을 수 있으니 원본 PC에서 다시 복사하고, 다른 판이면 파일 이름을 바꿔 가져오세요.`);
        }
      }
      // 멈춤은 바꿔 넣기 전에 본다: 64MB 아래는 copyFile 이 신호를 보지 않아 멈춰도 모델이 들어갔다
      signal.throwIfAborted();
      await lockedAs(renameRetry(part, dest), '가져온 모델을 모델 폴더에 넣지 못했습니다. 백신 검사 등 다른 프로그램이 파일을 쓰고 있을 수 있으니 잠시 뒤 다시 가져오세요.');
    } catch (err) {
      await rm(part, { force: true });
      throw err;
    }
    return dest;
  } finally {
    importing.delete(key);
  }
}

const mb = (n: number) => `${(n / 1024 ** 2).toFixed(1)}MB`;
let handwritingBusy = false;

/** 엔진이 손글씨 모델을 받다 꺼져 남은 임시 조각(이름.part-<pid>-<난수>: 목록·화면에 안 보여 지울 길이 없다)을 그 엔진이 더 없을 때 치운다.
 *  엔진을 켤 때(main.ts)와 받기 전에 부른다. 지운 수 */
export async function sweepHandwritingLeftovers(): Promise<number> {
  const dest = handwritingPath();
  const prefix = `${basename(dest)}.part-`;
  let n = 0;
  for (const f of await readdir(dirname(dest)).catch(() => [] as string[])) {
    const m = f.startsWith(prefix) ? /^(\d+)-[0-9a-f]+$/.exec(f.slice(prefix.length)) : null;
    if (!m || alive(Number(m[1]))) continue;
    await rm(join(dirname(dest), f), { force: true }).then(() => { n++; }, () => undefined);
  }
  return n;
}

/** 손글씨 다시 읽기 모델(약 15MB) 받기. kordoc 이 스스로 받지 않게 막은 대신(core/ocr/models.ts gatedOcr) 여기서 받는다:
 *  넘겨주기마다 관문(assertAllowed)·통신 기록을 지나고, 검사값이 맞을 때만 모델 캐시에 넣는다. src·stallMs 는 시험용(가짜 서버) */
export async function downloadHandwritingModel(signal: AbortSignal, src: { url: string; sha256: string } = HANDWRITING_REC, stallMs = STALL_MS): Promise<string> {
  const dest = handwritingPath();
  if (getSettings().privacy.offline) {
    throw new Error(`폐쇄망 모드에서는 손글씨 모델을 받을 수 없습니다. 인터넷이 되는 PC에서 받은 ${HANDWRITING_REC.file} 파일을 이 PC의 ${dirname(dest)} 폴더에 복사하세요.`);
  }
  if (await handwritingReady()) return dest;
  if (handwritingBusy) throw new Error('손글씨 모델을 이미 받는 중입니다. 다 받은 뒤 다시 확인하세요.');
  handwritingBusy = true;
  const part = `${dest}.part-${process.pid}-${randomUUID().slice(0, 8)}`;
  try {
    await mkdir(dirname(dest), { recursive: true });
    await sweepHandwritingLeftovers();
    let total = HANDWRITING_REC.size_mb * 1024 ** 2;
    const stall = stallGuard(stallMs);
    const sig = AbortSignal.any([signal, stall.signal]);
    try {
      const res = await getFollow(src.url, {}, sig);
      if (res.statusCode !== 200) {
        res.resume();
        throw new Error(`손글씨 모델을 받지 못했습니다 (${res.statusCode}). 인터넷 연결을 확인하고 다시 시도하세요.`);
      }
      total = Number(res.headers['content-length']) || total;
      // 엉뚱한 큰 응답을 끝없이 받지 않게 (모델은 약 15MB)
      const cap = async function* (source: AsyncIterable<Buffer>) {
        let n = 0;
        for await (const c of source) {
          n += c.length;
          if (n > 64 * 1024 ** 2) throw new Error('받는 파일이 손글씨 모델보다 훨씬 큽니다. 잠시 후 다시 받으세요.');
          yield c;
        }
      };
      await pipeline(res, stall.watch, counter(0, total, (got) => `손글씨 모델 받는 중 ${mb(got)} / ${mb(total)}`), cap, createWriteStream(part), { signal: sig });
    } catch (err) {
      // 이름 풀기·연결 실패·받다 끊김·인증서 오류는 운영체제 영어 대신 할 일로. 폐쇄망 차단·멈춤은 그대로
      if (signal.aborted) throw err;
      if (stall.signal.aborted) throw new Error(stall.message('손글씨 모델', false));
      throw downloadFailure(err, {
        subject: '손글씨 모델', host: new URL(src.url).host, resume: false,
        elsewhere: `인터넷이 되는 다른 PC에서 받은 ${HANDWRITING_REC.file} 파일을 이 PC의 ${dirname(dest)} 폴더에 복사하세요.`,
      }) ?? err;
    } finally {
      stall.stop();
    }
    if ((await sha256Of(part, signal)) !== src.sha256) throw new Error('받은 손글씨 모델이 손상되었습니다(검사값 불일치). 다시 받으세요.');
    await lockedAs(renameRetry(part, dest), '받은 손글씨 모델을 넣지 못했습니다. 글자 읽기나 백신 검사가 모델 파일을 쓰고 있을 수 있으니 잠시 뒤 다시 받으세요.');
    sendProgress({ current: total, total, message: '손글씨 모델 받기 완료' });
    return dest;
  } catch (err) {
    await rm(part, { force: true });
    throw err;
  } finally {
    handwritingBusy = false;
  }
}

/** 앱 모델 폴더 안의 .gguf(또는 받다 만 .part)만 지운다 */
export async function deleteModel(path: string): Promise<boolean> {
  const dir = resolve(llmDir());
  const target = resolve(path);
  const rel = relative(dir, target);
  if (!rel || rel.startsWith('..') || isAbsolute(rel) || rel !== basename(rel)) {
    throw new Error('앱 모델 폴더 안의 모델만 지울 수 있습니다.');
  }
  if (!/\.gguf(\.part)?$/i.test(target)) throw new Error('.gguf 모델 파일만 지울 수 있습니다.');
  // 받는 중인 모델의 조각·파일은 지우지 않는다 (지우면 받던 것이 이름 없는 파일에 계속 쓰이다 바꿔 넣기에서 실패한다)
  const busy = CATALOG.find((c) => inflight.has(c.id) && [c.file, `${c.file}.part`].some((f) => resolve(dir, f) === target));
  if (busy) throw new Error(`${busy.name} 모델을 받는 중이라 지울 수 없습니다. 멈추기를 누른 뒤 지우세요.`);
  if (!existsSync(target)) return false;
  const configured = getSettings().ai.embedded.model_path;
  if (configured && resolve(configured) === target) await unloadEmbedded();
  await lockedAs(rmRetry(target), '모델 파일을 다른 프로그램(백신 검사·내장 AI 등)이 쓰고 있어 지우지 못했습니다. 잠시 뒤 다시 지우고, 계속되면 앱을 다시 켠 뒤 지우세요.');
  return true;
}
