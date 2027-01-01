/**
 * 사이드카 호출 헬퍼 — 계약 타입(rpc-contract.ts)으로 묶인 rpc() 하나.
 *
 * - onProgress·onToken·signal 중 하나라도 주면 params 에 고유 `__stream` 을 붙이고
 *   Tauri 이벤트 `sidecar:notify` 를 그 stream 으로 걸러 콜백한다.
 * - signal 을 끊으면 `cancel { stream }` 을 보내고 AbortError 로 끝낸다.
 * - Tauri 밖(브라우저 미리보기)에서는 mock-sidecar 가 계약 모양의 가짜 응답을 준다.
 */

import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import type { RpcMethod, RpcParams, RpcResult } from "./contract";
import { claimEngineRestart } from "./engine-restarts";
import { heavyStart } from "./heavy-doc";

export const isTauri = typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

export interface Progress {
  current: number;
  total: number;
  message: string;
  /** 일괄 작업에서 방금 끝난 한 파일의 결과 (엔진이 실어 보낼 때만). 멈춰도 끝난 파일을 화면이 안다 */
  item?: unknown;
}

export interface RpcOptions {
  onProgress?: (p: Progress) => void;
  onToken?: (text: string) => void;
  /** 지금까지 받은 토큰 글을 통째로 바꿀 글 (`ai_replace`: AI 초안이 고쳐 쓰기 전에 다듬은 첫 초안을 보낸다) */
  onReplace?: (text: string) => void;
  signal?: AbortSignal;
  /** 끊은 뒤에 엔진이 끝내 보낸 결과 (엔진에 잡힌 것을 돌려줄 때: 끊긴 미리보기 열기가 끝나면 그 문서를 닫는다) */
  onLate?: (result: unknown) => void;
}

export interface Notify {
  method: string;
  params: Record<string, unknown>;
}

type NotifyHandler = (n: Notify) => void;

const streamHandlers = new Map<string, NotifyHandler>();
const globalHandlers = new Set<NotifyHandler>();
let notifyReady: Promise<void> | null = null;

function dispatchNotify(n: Notify) {
  const stream = n.params?.stream;
  if (typeof stream === "string") streamHandlers.get(stream)?.(n);
  globalHandlers.forEach((h) => h(n));
}

function ensureNotifyListener(): Promise<void> {
  if (!notifyReady) {
    notifyReady = isTauri
      ? listen<Notify>("sidecar:notify", (e) => dispatchNotify(e.payload)).then(() => undefined)
      : Promise.resolve();
  }
  return notifyReady;
}

let mockModule: Promise<typeof import("./mock-sidecar")> | null = null;
export function loadMock() {
  if (!mockModule) mockModule = import("./mock-sidecar");
  return mockModule;
}

/** 엔진 프로세스가 죽었을 때 Rust 가 내는 오류 (지금 판의 한국어 문장 + 옛 판의 영어). 그냥 "closed" 가 든 오류는 아니다 */
const DEAD = /프로세스 종료|Sidecar not started|Sidecar process closed|Write failed|Flush failed/i;
/** 엔진이 죽어서 실패한 호출인가 (그 일 때문이 아니라 엔진 때문) */
export const isEngineDead = (e: unknown): boolean => DEAD.test(String(e));

/** 엔진이 죽었다 켜진 뒤 한 번 더 보내도 되는 메서드: 읽기만 한다. 저장·인쇄·목록 추가·AI 호출은 두 번 하면 안 되니 다시 보내지 않는다 */
const RETRY_SAFE = new Set([
  "ping", "system_info", "get_settings", "list_files", "scan_paths", "read_batch_manifest", "detect_mcp_env", "models_status",
  "doc_info", "render_pages", "preview_open", "preview_close", "read_file_b64", "preview_bytes", "pdf_page_count", "lint", "validate_hwpx", "gongmun_meta",
  "template_library", "template_fields", "org_autofill", "inbox_list", "watch_list", "list_printers", "search_files", "values_scan", "collect_fields",
  "ai_status", "llm_catalog", "llm_list", "usage_report", "security_status", "editor_server", "form_schema",
]);
const retrySafe = (method: string, params: Record<string, unknown>) =>
  RETRY_SAFE.has(method) || (method === "convert" && params.save === false) || ((method === "redact" || method === "values_replace") && params.dry_run === true);

async function sidecarInvoke(method: string, params: Record<string, unknown>): Promise<unknown> {
  // 아주 큰 문서로 무거운 일을 시작하면 한 번 알린다 (일은 기다리지 않는다). 엔진 호출(rpc·callRaw)이 모두 여기를 지나므로 알리는 자리는 여기 하나
  heavyStart(method, params, (path) => sidecarInvoke("doc_weight", { path }));
  if (!isTauri) return (await loadMock()).mockCall(method, params, dispatchNotify);
  try {
    return await invoke("sidecar_call", { method, params });
  } catch (e) {
    // 엔진이 죽었으면 한 번 다시 켜고, 읽기만 하는 호출이면 한 번 더 시도.
    // 켜진 뒤 곧 또 죽는 엔진이면 상태 확인 주기(useSidecar)와 같은 셈으로 멈춘다: 다시 건 폴더 지켜보기의 목록 읽기가 다시 켜기를 끝없이 불렀다
    if (!DEAD.test(String(e)) || !retrySafe(method, params) || !claimEngineRestart()) throw e;
    await invoke("sidecar_start");
    await new Promise((r) => setTimeout(r, 1200));
    // 엔진 메모리에만 있던 것(폴더 지켜보기)을 다시 걸 곳에 알린다 (받는 쪽은 그 자리에서 기억한 목록을 집는다: 다시 보내기 전에 알려야 빈 목록이 기억을 덮기 전이다)
    window.dispatchEvent(new Event("kordoc:engine-restarted"));
    return invoke("sidecar_call", { method, params });
  }
}

/** 옛 판 Rust 가 내던 영어 오류 → 할 일을 적은 한국어 */
const ENGINE_HINTS: Array<[RegExp, string]> = [
  [/Failed to spawn sidecar/i, "문서 엔진을 켜지 못했습니다. 앱을 다시 켜 보고, 계속되면 앱을 다시 설치하세요."],
  [/Timeout after \d+s/i, "작업이 너무 오래 걸려 멈췄습니다. 잠시 뒤 다시 하거나 쪽 범위·파일 수를 줄여 보세요."],
  [/Sidecar not started|Sidecar process closed|Write failed|Flush failed/i, "문서 엔진이 멈췄습니다. 잠시 뒤 다시 하고, 계속되면 앱을 다시 켜세요."],
  // 옛 엔진·kordoc 이 내는 개발자용 안내 ("… 설치: npm install pdfjs-dist"). 화면에 npm 을 보이지 않는다 (엔진 core/errors.ts MISSING_PART 와 같은 문장)
  [/MISSING_DEPENDENCY|\bnpm (install|i)\b|Cannot find (module|package)|ERR_MODULE_NOT_FOUND/i, "문서를 읽는 데 필요한 부품이 없습니다. 설정 맨 아래 '모든 기능 화면으로'를 누른 뒤 엔진과 모델의 엔진 점검을 눌러 보고, 계속되면 앱을 다시 설치하세요."],
];

/** Rust·사이드카 오류 문자열에서 사람이 읽을 문장만 */
export function errorText(e: unknown): string {
  const raw = e instanceof Error ? e.message : String(e);
  const text = raw
    .replace(/^Error:\s*/, "")
    .replace(/^(JSON-RPC error|Sidecar error|IO error|JSON error|Tauri error):\s*/i, "")
    .trim();
  return ENGINE_HINTS.find(([re]) => re.test(text))?.[1] ?? text;
}

export function isAbort(e: unknown): boolean {
  return e instanceof Error && e.name === "AbortError";
}

function abortError(): Error {
  const err = new Error("취소했습니다");
  err.name = "AbortError";
  return err;
}

let seq = 0;

export async function rpc<M extends RpcMethod>(method: M, params: RpcParams<M>, opts: RpcOptions = {}): Promise<RpcResult<M>> {
  const { onProgress, onToken, onReplace, signal } = opts;
  if (signal?.aborted) throw abortError();
  const payload: Record<string, unknown> = { ...(params as Record<string, unknown>) };
  let stream: string | undefined;

  if (onProgress || onToken || onReplace || signal) {
    await ensureNotifyListener();
    // 알림 구독을 기다리는 사이 취소됐으면 보내지 않는다 (보내고 나면 이미 취소된 신호라 cancel 이 엔진에 안 간다)
    if (signal?.aborted) throw abortError();
    stream = `kd-${Date.now().toString(36)}-${++seq}`;
    payload.__stream = stream;
    streamHandlers.set(stream, (n) => {
      if (n.method === "progress" && onProgress) {
        onProgress({ current: Number(n.params.current ?? 0), total: Number(n.params.total ?? 0), message: String(n.params.message ?? ""), ...(n.params.item ? { item: n.params.item } : {}) });
      } else if (n.method === "ai_token" && onToken) {
        onToken(String(n.params.text ?? ""));
      } else if (n.method === "ai_replace" && onReplace) {
        onReplace(String(n.params.text ?? ""));
      }
    });
  }

  let onAbort: (() => void) | undefined;
  let call: Promise<unknown> | undefined;
  try {
    call = sidecarInvoke(method, payload);
    if (!signal) return (await call) as RpcResult<M>;
    // 취소 뒤 늦게 오는 오류는 버리고, 결과는 onLate 로 (엔진이 cancel 을 받기 전에 끝냈으면 결과가 그대로 온다)
    call.then((r) => { if (signal.aborted) opts.onLate?.(r); }, () => undefined);
    const aborted = new Promise<never>((_, reject) => {
      onAbort = () => {
        void sidecarInvoke("cancel", { stream }).catch(() => undefined);
        reject(abortError());
      };
      signal.addEventListener("abort", onAbort, { once: true });
    });
    return (await Promise.race([call, aborted])) as RpcResult<M>;
  } finally {
    const handler = stream ? streamHandlers.get(stream) : undefined;
    if (stream && handler && signal?.aborted && call) {
      // 멈춘 뒤에도 엔진이 그때 하던 파일을 끝내 알리면(끝난 파일 item) 엔진 응답이 올 때까지는 받는다: 끊으면 만든 파일의 줄이
      // "대기"로 남았고 다시 하면 "(2)" 이름으로 또 만들었다. 그 밖의 알림(진행 글·AI 글자)은 받지 않는다
      const id = stream;
      streamHandlers.set(id, (n) => { if (n.method === "progress" && n.params.item) handler(n); });
      const drop = () => { streamHandlers.delete(id); };
      call.then(drop, drop);
    } else if (stream) streamHandlers.delete(stream);
    if (onAbort) signal?.removeEventListener("abort", onAbort);
  }
}

/** 계약 표에 없는 v1 모양 메서드 (FillWizard·DocEditor 의 form_*·edit_*·render_preview) */
export function callRaw(method: string, params?: Record<string, unknown>, opts?: RpcOptions): Promise<unknown> {
  // 멈춤 신호를 주면 rpc 길로: 멈출 때 엔진에 cancel 을 보낸다 (양식 채우기 미리보기)
  if (opts?.signal) return rpc(method as RpcMethod, (params ?? {}) as RpcParams<RpcMethod>, opts);
  return sidecarInvoke(method, params ?? {});
}

/** stream 과 무관한 알림 구독 (예: watch_event) */
export function onNotify(method: string, handler: (params: Record<string, unknown>) => void): () => void {
  const h: NotifyHandler = (n) => { if (n.method === method) handler(n.params); };
  globalHandlers.add(h);
  void ensureNotifyListener();
  return () => { globalHandlers.delete(h); };
}

/** 사이드카를 거치지 않는 Tauri 명령 (shell_menu_* 등) */
export async function invokeCmd<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  if (!isTauri) return (await loadMock()).mockCommand(cmd, args ?? {}) as T;
  return invoke<T>(cmd, args);
}

/** Tauri 이벤트 구독 — 브라우저 미리보기에서는 아무것도 하지 않는다 */
export function listenEvent<T>(name: string, handler: (payload: T) => void): () => void {
  if (!isTauri) return () => undefined;
  let off: (() => void) | null = null;
  let disposed = false;
  void listen<T>(name, (e) => handler(e.payload)).then((fn) => {
    if (disposed) fn();
    else off = fn;
  });
  return () => {
    disposed = true;
    off?.();
  };
}
