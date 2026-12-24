/** kordoc 양식 채우기(fillHwpx)를 부르는 한 곳: 큰 표가 든 서식은 작업자 스레드에서 채운다
 *
 * fillHwpx 는 부를 때마다 표의 칸마다 그 표의 모든 칸을 다시 훑는다(isRightmost, 넣는 값 수와 상관없이 칸 수의 제곱).
 * 6열 표 실측(맥북, 호출 하나가 엔진 스레드를 멈춘 시간): 칸 9천 개 0.2초 · 1만 5천 개 0.6초 · 2만 1천 개 1.1초 · 3만 개 2.1초 · 12만 개 약 40초.
 * 엔진 스레드에서 돌면 그동안 진행 알림·멈추기·다른 창의 호출이 모두 멎고, 2만 행 표 서식으로 명부 여러 장을 만들면 장마다 그만큼 멎는다.
 *
 * 작업자는 하나를 띄워 두고 차례로 쓴다(띄우는 데 설치본 묶음으로 1.4초): 양식 채우기 한 번이 kordoc 채우기를 두세 번, 명부 여러 장은
 * 장마다 부른다. 마지막 답 뒤 holdMs 쉬면 끝내 메모리를 놓는다. 풀린 XML 30MB 부터는 호출 하나가 10초·1GB 를 넘어, 들고 있지 않고
 * 답마다 끝낸다(띄우는 1.4초보다 채운 뒤 확인하는 읽기와 겹치는 메모리가 크다). 멈춤 신호가 오면 채우던 작업자를 끝낸다(kordoc 채우기는 도중에 멈출 수 없다).
 */

import JSZip from 'jszip';
import { isMainThread } from 'node:worker_threads';
import { fillHwpx } from 'kordoc';
import { entryText, HEAVY_XML_BYTES, zipXmlBytes } from '../files/zip-read.js';
import { registerJob, runJob, type JobHandle } from '../../infra/worker.js';
import { logger } from '../../infra/logger.js';

type Values = Parameters<typeof fillHwpx>[1];
type Filled = Awaited<ReturnType<typeof fillHwpx>>;

const JOB = 'hwpx-fill';

/** 작업자로 보내는 기준 (시험이 낮춰 두 길을 견준다)
 *  - cells: 한 표의 칸 수(표가 여럿이면 칸 수 제곱의 합으로 견준다). 2만 개부터 호출 하나가 1초를 넘는다: 작업자를 띄우는 1.4초보다 길어지는 자리
 *  - minXml: 풀린 XML 이 이보다 작으면 칸을 세지 않는다(칸 하나가 XML 로 300바이트는 넘어 2만 칸이면 6MB 다. ZIP 목록만 보고 끝낸다)
 *  - holdMs: 마지막 답 뒤 작업자를 들고 있는 시간 */
export const FILL_TUNING = { cells: 20_000, minXml: 4 * 1024 * 1024, holdMs: 10_000 };

/** 구역 XML 의 표마다 칸 수를 세어 제곱의 합 (칸 안의 표는 따로 센다) */
export function tableLoad(xml: string): number {
  const re = /<(\/?)hp:(tbl|tc)[\s>/]/g;
  const open: number[] = [];
  let load = 0;
  for (let m = re.exec(xml); m; m = re.exec(xml)) {
    if (m[2] === 'tc') { if (!m[1] && open.length) open[open.length - 1]++; }
    else if (!m[1]) open.push(0);
    else { const n = open.pop() ?? 0; load += n * n; }
  }
  // 닫히지 않은 표(깨진 XML)도 센 만큼은 더한다
  for (const n of open) load += n * n;
  return load;
}

/** 같은 서식 바이트는 한 번만 센다 (명부 여러 장은 같은 서식으로 장마다 부른다) */
const heavyOf = new WeakMap<ArrayBuffer, Promise<boolean>>();
/** 엔진 스레드에서 바로 · 작업자(들고 있다 다시 쓴다) · 작업자(답마다 끝낸다) */
type Where = 'here' | 'held' | 'once';

async function countCells(buf: ArrayBuffer): Promise<boolean> {
  try {
    const zip = await JSZip.loadAsync(buf);
    let load = 0;
    for (const name of Object.keys(zip.files)) {
      if (!/^Contents\/section\d+\.xml$/i.test(name)) continue;
      load += tableLoad((await entryText(zip, name)) ?? '');
      if (load >= FILL_TUNING.cells ** 2) return true;
    }
    return false;
  } catch {
    // 못 읽는 묶음은 kordoc 이 제 오류로 알린다
    return false;
  }
}

/** 이 서식의 채우기를 어디서 하나: 풀린 XML 30MB 부터는 늘 작업자(읽기를 작업자로 보내는 기준과 같다), 그 아래는 표의 칸 수가 문턱을 넘을 때만 */
async function whereFor(buf: ArrayBuffer): Promise<Where> {
  const xml = zipXmlBytes(new Uint8Array(buf));
  if (xml >= HEAVY_XML_BYTES) return 'once';
  if (xml < FILL_TUNING.minXml) return 'here';
  let p = heavyOf.get(buf);
  if (!p) heavyOf.set(buf, p = countCells(buf));
  return (await p) ? 'held' : 'here';
}

// ── 작업자 쪽: 받은 차례대로 하나씩 채운다 ──

type Req = { id: number; buf: ArrayBuffer; values: Values; blocked?: string[] };
type Reply = { id: number; ok: true; value: Filled } | { id: number; ok: false; error: string; code?: string };

registerJob(JOB, async (_data: unknown, port) => {
  for (;;) {
    const req = (await port.next()) as Req | 'next' | 'close' | undefined;
    if (req === 'close') return;
    if (!req || req === 'next') continue;
    try {
      port.send({ id: req.id, ok: true, value: await fillHwpx(req.buf, req.values, req.blocked ? new Set(req.blocked) : undefined) } satisfies Reply);
    } catch (err) {
      port.send({ id: req.id, ok: false, error: err instanceof Error ? err.message : String(err), code: (err as { code?: string })?.code } satisfies Reply);
    }
  }
});

// ── 주 스레드 쪽: 작업자 하나에 한 번에 하나씩 보낸다 (멈춘 요청이 줄에 있으면 빼고, 채우는 중이면 작업자를 끝낸다) ──

interface Task { req: Req; once: boolean; resolve: (v: Filled) => void; reject: (e: unknown) => void }
let job: JobHandle<unknown> | null = null;
let running: Task | null = null;
const queue: Task[] = [];
let idleTimer: NodeJS.Timeout | undefined;
let seq = 0;

const NOT_STARTED = '양식을 채울 작업을 시작하지 못했습니다. 메모리가 부족했을 수 있습니다. 다른 프로그램을 닫고 다시 해 보세요.';

function endWorker() {
  const j = job;
  job = null;
  clearTimeout(idleTimer);
  // 같은 스레드에서 도는 잡(시험)은 닫으라는 말로 끝난다
  j?.next('close');
  j?.stop();
}

function worker(): JobHandle<unknown> {
  if (job) return job;
  const mine = runJob<unknown>(JOB, null, {
    onMessage: (m: Reply) => {
      const t = running;
      if (job !== mine || !t || t.req.id !== m.id) return;
      running = null;
      // 아주 큰 서식은 답마다 작업자를 끝내 메모리를 놓는다 (줄에 선 것은 새 작업자로)
      if (t.once) endWorker();
      if (m.ok) t.resolve(m.value);
      else t.reject(Object.assign(new Error(m.error), m.code ? { code: m.code } : {}));
      pump();
    },
  });
  job = mine;
  // 작업자가 죽으면(메모리 부족 등: runJob 이 할 일을 적은 한국어 오류로 준다) 채우던 요청을 그 까닭으로 실패시키고, 줄에 선 것은 새 작업자로
  const died = (err: unknown) => {
    if (job !== mine) return;
    job = null;
    const t = running;
    running = null;
    t?.reject(err);
    pump();
  };
  mine.result.then(() => died(new Error('양식을 채우던 작업이 도중에 멈췄습니다. 다시 해 보세요.')), died);
  return mine;
}

function pump() {
  clearTimeout(idleTimer);
  if (running) return;
  const next = queue.shift();
  if (!next) {
    if (job) {
      idleTimer = setTimeout(() => { if (!running && !queue.length) endWorker(); }, FILL_TUNING.holdMs);
      idleTimer.unref?.();
    }
    return;
  }
  running = next;
  try {
    worker().next(next.req);
  } catch (err) {
    // 작업자를 띄우지 못했거나(스레드를 만들 수 없음) 메모리가 모자라 서식을 복사해 보내지 못했다. 던지게 두면 running 이 남아
    // 뒤의 채우기가 모두 엔진을 다시 켤 때까지 끝나지 않았다: 이 요청만 실패로 알리고 줄에 선 것은 새 작업자로
    logger.error(`[fill] 채우기 작업자에 넘기지 못함: ${err}`);
    running = null;
    endWorker();
    next.reject(new Error(NOT_STARTED));
    pump();
  }
}

function inWorker(buf: ArrayBuffer, values: Values, once: boolean, blocked?: Set<string>, signal?: AbortSignal): Promise<Filled> {
  return new Promise<Filled>((resolve, reject) => {
    const off = () => signal?.removeEventListener('abort', onAbort);
    const task: Task = {
      req: { id: ++seq, buf, values, ...(blocked ? { blocked: [...blocked] } : {}) },
      once,
      resolve: (v) => { off(); resolve(v); },
      reject: (e) => { off(); reject(e); },
    };
    const onAbort = () => {
      const why = signal!.reason ?? new DOMException('작업을 취소했습니다', 'AbortError');
      const at = queue.indexOf(task);
      if (at >= 0) queue.splice(at, 1);
      else if (running === task) {
        // 채우는 중이면 작업자째 끝낸다: 그대로 두면 멈춘 뒤에도 끝까지 돌고(2만 행 표는 호출 하나에 40초·2GB) 다음 채우기가 그 뒤에 줄 선다
        running = null;
        endWorker();
      } else return;
      task.reject(why);
      pump();
    };
    if (signal?.aborted) { reject(signal.reason ?? new DOMException('작업을 취소했습니다', 'AbortError')); return; }
    signal?.addEventListener('abort', onAbort, { once: true });
    queue.push(task);
    pump();
  });
}

/** kordoc 채우기. 큰 표가 든 서식은 작업자에서, 그 밖은 엔진 스레드에서 바로 (결과는 같다) */
export async function fillRaw(buf: ArrayBuffer, values: Values, blocked?: Set<string>, signal?: AbortSignal): Promise<Filled> {
  const at = isMainThread ? await whereFor(buf) : 'here';
  if (at === 'here') return fillHwpx(buf, values, blocked);
  return inWorker(buf, values, at === 'once', blocked, signal);
}
