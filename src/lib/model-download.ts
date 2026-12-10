/** 내장 AI 모델 받기(수 GB) — 받는 중인 것과 진행을 화면 밖에 둔다.
 *  설정에서 다른 갈래를 골랐다 돌아오거나 홈 AI 켜기 판과 설정을 오가면 진행 표시가 사라지고, "받기"를 또 누르면 엔진이 "이미 받는 중"으로
 *  거절했다. 다른 창(카드 창)에서 시작한 받기는 진행 알림이 이 창에 오지 않아, 보고 있는 동안 엔진에 받는 중인 것을 묻고(llm_downloads)
 *  멈추기는 id 로 엔진에 보낸다(llm_download_stop) */

import { useSyncExternalStore } from "react";
import { rpc, type Progress } from "./rpc";
import { markWork } from "./quit";

export interface ModelDownload { id: string; p: Progress | null }

let cur: (ModelDownload & { ctrl: AbortController; done: Promise<{ path: string }> }) | null = null;
/** 다른 창에서 시작해 엔진이 받는 중인 것 (보는 곳이 있을 때만 묻는다) */
let remote: ModelDownload | null = null;
const subs = new Set<() => void>();
const emit = () => subs.forEach((f) => f());

/** 받기 — 같은 모델을 이미 받는 중이면 그 받기를 기다린다. 한 번에 하나만 */
export function downloadModel(id: string): Promise<{ path: string }> {
  if (cur?.id === id) return cur.done;
  if (cur) return Promise.reject(new Error("다른 모델을 받는 중입니다. 그 받기가 끝나거나 멈춘 뒤 다시 하세요."));
  if (remote) return Promise.reject(new Error(remote.id === id ? "다른 창에서 이 모델을 받는 중입니다. 다 받은 뒤 다시 누르세요." : "다른 모델을 받는 중입니다. 그 받기가 끝나거나 멈춘 뒤 다시 하세요."));
  const ctrl = new AbortController();
  const mine = () => cur?.ctrl === ctrl;
  const unmark = markWork("AI 모델 받기");
  const done = rpc("llm_download", { id }, { signal: ctrl.signal, onProgress: (p) => { if (mine()) { cur = { ...cur!, p }; emit(); } } })
    .finally(() => { unmark(); if (mine()) { cur = null; remote = null; emit(); } });
  cur = { id, p: null, ctrl, done };
  emit();
  return done;
}

/** 이 창에서 시작한 받기가 도는 중인가 (카드 창을 닫기 전에 묻는다) */
export function downloadingHere(): boolean {
  return !!cur;
}

/** 멈추기: 엔진은 받은 조각(.part)을 남겨 두어 다음 받기가 거기서 이어 받는다.
 *  이 창에서 시작한 것은 취소를 보내고, 다른 창에서 시작한 것은 id 로 엔진에 멈추라고 한다. 엔진이 멈춤을 받으면 끝난다 */
export async function stopModelDownload(): Promise<void> {
  const d = cur ?? remote;
  if (!d) return;
  // 이 창의 받기는 취소도 보내지만, 곧 닫힐 카드 창이 엔진이 멈춘 것을 확인하고 닫도록 id 로도 멈춘다
  cur?.ctrl.abort();
  await rpc("llm_download_stop", { id: d.id }).then(() => poll(), () => undefined);
}

/** 엔진에 받는 중인 것을 묻는다 (이 창의 받기가 도는 동안은 그 진행 알림을 쓴다) */
async function poll(): Promise<void> {
  if (cur) return;
  const list = await rpc("llm_downloads", {}).catch(() => null);
  if (!Array.isArray(list) || cur) return;
  const r = list[0];
  const next = r ? { id: r.id, p: { current: r.current, total: r.total, message: r.message } } : null;
  if (JSON.stringify(next) === JSON.stringify(remote)) return;
  remote = next;
  emit();
}

const watchers = new Set<() => void>();
let timer: ReturnType<typeof setInterval> | undefined;

/** 구독 함수는 하나로 둔다: 그릴 때마다 새 함수면 React 가 그릴 때마다 다시 구독해 묻기를 다시 시작한다 */
function watch(f: () => void): () => void {
  subs.add(f);
  watchers.add(f);
  if (watchers.size === 1) { void poll(); timer = setInterval(() => void poll(), 1500); }
  return () => {
    subs.delete(f);
    watchers.delete(f);
    if (!watchers.size) { clearInterval(timer); timer = undefined; }
  };
}
const snapshot = () => cur ?? remote;

export function useModelDownload(): ModelDownload | null {
  return useSyncExternalStore(watch, snapshot);
}

/** 가진 모델 파일 가져오기(수 GB 복사)도 화면 밖에 둔다. 화면의 작업(useTask)에 두었을 때는 설정 갈래를 옮겼다 돌아오면
 *  진행·멈추기가 사라지고 단추가 다시 풀려 같은 파일을 또 가져올 수 있었다. 갈래를 옮길 때 끊지 않는 것은 받기와 같다(사용자가 맡긴 복사가 말없이 멈추지 않게) */
export interface ModelImport { path: string; p: Progress | null }

let imp: (ModelImport & { ctrl: AbortController }) | null = null;

export function importModelFile(path: string): Promise<{ path: string }> {
  if (imp) return Promise.reject(new Error("모델 파일을 가져오는 중입니다. 그 가져오기가 끝나거나 멈춘 뒤 다시 하세요."));
  const ctrl = new AbortController();
  const mine = () => imp?.ctrl === ctrl;
  const unmark = markWork("AI 모델 파일 가져오기");
  const done = rpc("llm_import", { path }, { signal: ctrl.signal, onProgress: (p) => { if (mine()) { imp = { ...imp!, p }; emit(); } } })
    .finally(() => { unmark(); if (mine()) { imp = null; emit(); } });
  imp = { path, p: null, ctrl };
  emit();
  return done;
}

/** 멈추기: 엔진은 임시 파일을 지우고 모델을 넣지 않는다 */
export function stopModelImport(): void {
  imp?.ctrl.abort();
}

export function useModelImport(): ModelImport | null {
  return useSyncExternalStore((f) => { subs.add(f); return () => { subs.delete(f); }; }, () => imp);
}
