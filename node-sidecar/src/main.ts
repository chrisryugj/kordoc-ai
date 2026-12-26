/**
 * KorDoc AI — Node.js Sidecar
 * JSON-RPC 2.0 server over stdin/stdout
 */

import { dirname } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { setFlagsFromString } from 'node:v8';
import { isMainThread } from 'node:worker_threads';
import { RpcRouter } from './rpc/router.js';
import { RPC_ERRORS, type JsonRpcRequest, type JsonRpcResponse } from './rpc/protocol.js';
import { registerAllMethods } from './rpc/methods/index.js';
import { logger, setLogLevel } from './infra/logger.js';
import { requestContext } from './infra/progress.js';
import { followAppPolicy, getSettings, noteAppPolicy } from './infra/config.js';
import { hasSecretKey } from './infra/secret-box.js';
import { flushUsage } from './infra/usage.js';
import { syncOfflineEnv } from './infra/net-guard.js';
import { APP_VERSION, seedBundledModels } from './core/system/index.js';
import { runMcpServer } from './mcp/server.js';
import { setWorkerEntry } from './infra/worker.js';
import { sweepStaleTempDirs } from './infra/llm/subscription/program.js';
import { sweepAgyLeftovers } from './infra/llm/gemini-cli.js';
import { sweepWorkDir } from './core/pdf-pages/index.js';
import { sweepRedactLeftovers } from './core/redact/index.js';
import { sweepHandwritingLeftovers } from './core/ai/models.js';
import { removeMcpConfig } from './core/mcp-setup/index.js';
import { enableChildLedger, sweepOrphanChildren } from './infra/child-ledger.js';

// stdout 은 JSON-RPC 전용이다: 의존 패키지가 console.log·info·debug 로 쓰는 글(내장 AI 의 info·debug 로그 등)은 stderr(로그)로 돌린다.
// 앱은 JSON 이 아닌 줄을 버리지만, 응답처럼 생긴 줄은 그 id 의 호출 답으로 읽는다. 작업자 스레드의 console 도 엔진 stdout 으로
// 나가므로 작업자에서도 돌린다 (이 파일이 작업자 입구다)
console.log = console.info = console.debug = (...a: unknown[]) => console.error(...a);

// Node 24 는 환경(작업자 스레드·프로세스)을 끝낼 때 스레드 사이 깨우기 핸들을 먼저 닫고, 그 뒤에야 "깨우지 말라"는 표시를 내린다
// (src/env.cc RunCleanup: ClosePerEnvHandles → CleanupHandles. 상류 nodejs/node#67417 이 아직 열려 있다). 그 틈에 V8 이 배열 버퍼
// 청소 스레드에서 네이티브 모듈이 만든 Buffer(sharp 결과 등)를 놓으면 닫히는 핸들을 깨우고, Windows 의 libuv 는 그것을 단언으로 잡아
// 엔진이 통째로 죽는다("Assertion failed: !(handle->flags & UV_HANDLE_CLOSING), file src\win\async.c, line 94", 종료 코드 0xC0000409:
// 설치본 스모크에서 OCR 작업자를 끝낼 무렵 한 번). 배열 버퍼 청소를 그 환경의 스레드에서 하게 해 다른 스레드가 깨울 일을 없앤다.
// V8 은 이 값을 청소할 때마다 읽고, 프로세스 전체 값이라 뒤에 띄우는 작업자에도 걸린다
if (isMainThread) setFlagsFromString('--no-concurrent-array-buffer-sweeping');

// 글자 읽기 실행기(onnxruntime)의 맥판은 기본으로 사용 통계를 Microsoft 로 보내고, 프로세스의 실제 환경 변수로만 끌 수 있다. kordoc 이 글자를 읽기
// 전에 넣는 값은 작업자 스레드에서는 사본에만 적혀 네이티브 모듈에는 효과가 없다: 큰 스캔 PDF 를 먼저 읽으면 통계 저장소와 기기 번호 파일이 생겼다.
// 그래서 엔진이 켜질 때 넣는다 (Windows 판은 스스로 보내지 않는다)
if (isMainThread) process.env.ORT_DISABLE_TELEMETRY = '1';

/** 짝 없는 서로게이트(글을 글자 중간에서 자른 확장 한자·이모지)를 U+FFFD 로 — Rust(serde_json)가 그 응답을 버려 호출이 시간 초과까지 멈춘다 */
type Wf = string & { toWellFormed(): string; isWellFormed(): boolean };
const wellFormed = (_k: string, v: unknown): unknown => {
  if (typeof v === 'string') return (v as Wf).toWellFormed();
  // 객체 열쇠도: 문서 글(칸 이름)을 열쇠로 쓰는 답(칸 채우기·항목 뽑기)은 문서에 든 반쪽 글자가 열쇠에 실린다
  if (v && typeof v === 'object' && !Array.isArray(v)) {
    for (const k in v) {
      if (!(k as Wf).isWellFormed()) return Object.fromEntries(Object.entries(v).map(([key, x]) => [(key as Wf).toWellFormed(), x]));
    }
  }
  return v;
};

/** 응답 한 줄. 결과를 JSON 으로 못 바꾸면(큰 정수·자기를 품은 객체, V8 글 길이 한도 약 512MB 를 넘는 결과) 같은 id 의 오류 응답으로 바꾼다:
 *  던지게 두면 응답이 나가지 않아 앱 쪽 호출이 응답 상한(30분~6시간)까지 매달렸다 */
function responseLine(response: JsonRpcResponse): string {
  try {
    return JSON.stringify(response, wellFormed);
  } catch (err) {
    logger.error(`[rpc] id=${response.id} 응답을 JSON 으로 바꾸지 못함: ${err}`);
    const message = err instanceof RangeError
      ? '결과가 너무 커서 앱으로 보내지 못했습니다. 파일 수나 쪽 범위를 줄여 다시 시도하세요.'
      : '결과를 앱으로 보내지 못했습니다. 다시 시도하고, 같은 문서에서 계속되면 한글에서 열어 다른 이름으로 저장한 뒤 그 파일로 해 보세요.';
    return JSON.stringify({ jsonrpc: '2.0', id: response.id, error: { code: RPC_ERRORS.INTERNAL_ERROR, message } });
  }
}

/** stdout에 JSON-RPC 응답 쓰기 */
function writeResponse(response: JsonRpcResponse): void {
  // 줄바꿈은 따로 쓴다: 이어 붙이면 큰 응답(편집기 열기 96MB 문서의 128MB 줄)을 쓰기 전에 한 벌 더 만든다
  process.stdout.write(responseLine(response));
  process.stdout.write('\n');
}

function sendError(id: number | string | null, code: number, message: string): void {
  writeResponse({ jsonrpc: '2.0', id, error: { code, message } });
}

function sendResult(id: number | string | null, result: unknown): void {
  writeResponse({ jsonrpc: '2.0', id, result });
}

/** 처리 안 된 거절을 이만큼 기다려도 아무도 받지 않으면 실패로 본다 (먼저 만든 Promise 를 나중에 await 하는 코드는 곧 받는다) */
const LOST_GRACE_MS = 2000;
/** 아직 아무도 받지 않은 거절 */
const lostRejections = new Set<Promise<unknown>>();
/** 요청을 오류로 끝내는 길 (주 스레드의 라우터가 선 뒤) */
let failRequest: ((key: number | string, err: Error) => boolean) | undefined;

// 프로세스 안정성: 미처리 에러 로깅 (사일런트 크래시 방지).
// 처리 안 된 거절(콜백 안의 async 함수가 던짐 등)에 기대던 요청은 끝나지 않는다: 로그만 남기면 응답이 나가지 않아 앱 쪽 호출이
// 응답 상한(30분~6시간)까지 매달렸다. 유예 뒤에도 받지 않은 거절이면 그 요청(이 처리기는 거절된 Promise 의 요청 문맥에서 돈다)을
// 오류로 끝내고, 작업자 스레드는 처리 안 된 예외처럼 그 스레드를 끝낸다(runJob 이 "도중에 멈췄습니다"로 알린다)
process.on('unhandledRejection', (reason, promise) => {
  logger.error(`[main] unhandledRejection: ${reason}`);
  const key = requestContext.getStore()?.key;
  if (isMainThread && key === undefined) return;
  lostRejections.add(promise);
  setTimeout(() => {
    if (!lostRejections.delete(promise)) return;
    if (!isMainThread) {
      logger.error(`[worker] 받지 않은 거절로 작업자를 끝냄: ${reason}`);
      process.exit(1);
    }
    if (failRequest?.(key!, new Error('작업 도중 오류가 나서 끝내지 못했습니다. 다시 시도하세요. 같은 문서에서 계속되면 한글에서 열어 다른 이름으로 저장한 뒤 그 파일로 해 보세요.'))) {
      logger.error(`[rpc] id=${key} 받지 않은 거절로 요청을 오류로 끝냄: ${reason}`);
    }
  }, LOST_GRACE_MS).unref();
});
process.on('rejectionHandled', (promise) => { lostRejections.delete(promise); });
process.on('uncaughtException', (err) => {
  logger.error(`[main] uncaughtException: ${err.message}`);
  process.exit(1);
});

/** 메인 서버 루프 */
async function main(): Promise<void> {
  // 제거 프로그램이 앱 파일을 지우기 전에 부른다 (windows/hooks.nsh·kordoc-hooks.wxs): 이 설치를 가리키는 다른 AI 프로그램의 MCP 등록만 지우고 끝낸다
  if (process.argv.includes('--mcp-remove')) {
    const removed = await removeMcpConfig().catch(() => [] as string[]);
    logger.info(`[main] MCP 등록 지움: ${removed.join(', ') || '없음'}`);
    flushUsage();
    process.exit(0);
  }
  // MCP 서버로 뜨면 현재 폴더는 AI 프로그램이 정한 작업 폴더다(받은 압축 파일을 푼 폴더일 수 있다). 이름만으로 프로그램·DLL 을
  // 찾는 길이 그 폴더를 먼저 보지 않게, 앱이 엔진을 띄울 때처럼 엔진 폴더로 옮긴다. 도구는 절대 경로만 받으므로 뜻이 달라지지 않는다
  if (process.argv.includes('--mcp')) {
    try { process.chdir(dirname(fileURLToPath(import.meta.url))); } catch { /* 옮기지 못해도 계속 */ }
  }
  // 앱이 넘긴 설정 암호화 키를 먼저 꺼내 환경에서 지운다. API 키를 한 번도 저장하지 않은 PC 에서는 이 키를 읽을 일이 없어
  // 환경에 그대로 남았고, 엔진이 띄우는 다른 프로그램(문서 변환 도구·인쇄용 브라우저)이 물려받았다
  hasSecretKey();
  // 환경 변수로 준 기관 정책 자리: 앱 엔진은 앱 데이터에 적고, MCP 엔진(변수를 받지 못함)은 그것을 따른다
  if (process.argv.includes('--mcp')) followAppPolicy(); else noteAppPolicy();
  // 설정 로드 + 로그 레벨 적용
  try {
    const settings = getSettings();
    setLogLevel(settings.general.log_level);
    syncOfflineEnv();
  } catch {
    // 설정 파일 없어도 기본값으로 계속
    logger.warn('[main] settings load failed, using defaults');
  }

  try { seedBundledModels(); } catch (err) { logger.warn(`[main] OCR 모델 시드 실패: ${err}`); }
  // 지난 실행에서 못 지운 구독 프로그램 임시 폴더·Antigravity CLI 대화 기록(보낸 문서 전문). 앱 엔진만:
  // MCP 엔진은 바깥 AI 프로그램이 켤 때마다 따로 뜨고 자기 실행 목록이 비어 있어, 앱 엔진이 지금 쓰는 대화·임시 폴더를 지웠다
  if (!process.argv.includes('--mcp')) {
    void sweepStaleTempDirs().then((n) => { if (n) logger.info(`[main] 남은 구독 프로그램 임시 폴더 ${n}개를 지웠습니다`); });
    void sweepAgyLeftovers().catch(() => {});
    // 엔진이 꺼지며 남은 가리기 작업 사본 (임시 폴더, 예전 판은 결과 폴더의 숨은 .kordoc-redact-*)
    void sweepRedactLeftovers().then((n) => { if (n) logger.info(`[main] 남은 가리기 작업 사본 ${n}개를 지웠습니다`); }).catch(() => {});
    // 앞 엔진이 손글씨 모델을 받다 꺼져 남긴 임시 조각 (그 엔진이 더 없을 때만)
    void sweepHandwritingLeftovers().then((n) => { if (n) logger.info(`[main] 받다 만 손글씨 모델 조각 ${n}개를 지웠습니다`); }).catch(() => {});
    // 앞 엔진이 SIGKILL 로 끝나며(멈춤 감시의 다시 켜기) 남긴 자식(kordoc CLI·구독 프로그램): 고아로 일을 끝까지 했다.
    // 장부는 이 줄에서 바로 읽는다(이 엔진이 자식을 띄워 제 장부를 적기 전에)
    void sweepOrphanChildren().then((n) => { if (n) logger.info(`[main] 앞 엔진이 남긴 자식 프로세스 ${n}개를 껐습니다`); }).catch(() => {});
  }
  // 띄우는 자식을 장부에 적는다 (MCP 엔진도: 바깥 AI 프로그램이 그 엔진을 죽이면 다음 앱 엔진이 남은 자식을 끈다)
  enableChildLedger();

  const router = new RpcRouter();
  registerAllMethods(router);
  failRequest = (key, err) => router.failRequest(key, err);

  // 바깥 AI 에이전트용 MCP 서버로 뜬 경우 (install_mcp_config 가 등록한 명령: 동봉 Node + 이 번들 + --mcp)
  if (process.argv.includes('--mcp')) { runMcpServer(router, APP_VERSION); return; }

  // PDF 작업용으로 바꿔 둔 임시 PDF(문서 사본) 가운데 하루 지난 것. 앱의 엔진만 치운다:
  // MCP 서버로 뜬 프로세스가 치우면, 앱이 PDF 작업 화면에 올려 둔 원본이 그 사이에 지워진다
  sweepWorkDir();

  logger.info(`[main] KorDoc sidecar started (methods: ${router.listMethods().join(', ')})`);

  const rl = createInterface({ input: process.stdin, terminal: false });

  rl.on('line', async (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;

    // JSON 파싱
    let request: JsonRpcRequest;
    try {
      request = JSON.parse(trimmed);
    } catch {
      sendError(null, RPC_ERRORS.PARSE_ERROR, 'Invalid JSON');
      return;
    }

    // 기본 검증
    if (request.jsonrpc !== '2.0' || !request.method) {
      sendError(request.id ?? null, RPC_ERRORS.INVALID_REQUEST, 'Invalid JSON-RPC 2.0 request');
      return;
    }

    const { id, method, params } = request;
    const reqId = id ?? null;
    const startTime = Date.now();

    logger.info(`[rpc.recv] id=${reqId} method=${method}`);

    const { result, error } = await router.dispatch(method, params ?? {}, id);

    const elapsed = Date.now() - startTime;

    if (error) {
      logger.warn(`[rpc.err] id=${reqId} method=${method} ${elapsed}ms: ${error.message}`);
      sendError(reqId, error.code, error.message);
    } else {
      logger.info(`[rpc.ok] id=${reqId} method=${method} ${elapsed}ms`);
      sendResult(reqId, result);
    }
  });

  // Graceful shutdown
  const shutdown = () => {
    logger.info('[main] shutting down');
    rl.close();
    flushUsage();
    process.exit(0);
  };

  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);

  // stdin 닫히면 종료 (효과 집계는 기록 2초 뒤에 저장한다: 미뤄 둔 것을 먼저 쓴다).
  // 앱이 끄는 길(멈추고 끄기·완전 종료)이다: 돌던 요청을 멈추고 잠깐 기다려 각자 반쯤 만든 결과·작업 사본을 치우게 한 뒤 끝낸다
  // (그냥 끝내면 가리기 일괄의 빈 "_가림" 파일이 결과 폴더에 남았다). 앱은 3초 뒤 엔진을 죽이므로 2초까지만 기다린다.
  // 남은 kordoc CLI 자식은 exit 때 트리째 끝낸다(core/kordoc-cli)
  rl.on('close', () => {
    const n = router.abortAll();
    logger.info(`[main] stdin closed, exiting${n ? ` (돌던 요청 ${n}개 멈춤)` : ''}`);
    void router.settled(2000).finally(() => {
      flushUsage();
      process.exit(0);
    });
  });
}

// 무거운 작업은 이 파일을 작업자 스레드로 한 번 더 띄워 돌린다 (infra/worker). 작업자에서는 JSON-RPC 서버를 열지 않는다
setWorkerEntry(new URL(import.meta.url));
if (isMainThread) {
  main().catch((err) => {
    logger.error(`[main] fatal: ${err}`);
    process.exit(1);
  });
}
