/** 풀린 본문이 아주 큰 문서(2만 행 표 등)는 일 하나에 메모리 2GB 안팎을 쓴다: 무거운 일을 시작할 때 한 번 알린다 (막지 않는다)
 *
 *  알리는 자리는 여기 하나다. 모든 엔진 호출이 지나는 `lib/rpc` 의 `sidecarInvoke` 가 `heavyStart` 를 부르고, 기능 화면은 따로 묻지 않는다.
 *  표지는 엔진의 `doc_weight`(문서를 읽지 않고 파일 끝의 목록만 본다)가 준다. 알린 문서는 앱을 끌 때까지 다시 알리지 않는다 */

import { baseName } from "./format";

/** 문서 하나를 통째로 읽는 일 (2만 행 표 문서 실측: 읽기 1.8GB · 결재 전 점검과 표기 검사 2.6GB · 표 뽑기 2.2GB · 서식함 넣기와 쪽 찾기 2.1GB · 서식 뽑기 2.0GB) */
const HEAVY_STARTS = new Set([
  "doc_info", "convert", "precheck", "lint", "tables_extract", "template_add", "template_analyze", "find_pages", "style_extract",
  "preview_open", "split_hangul", "form_schema", "edit_open",
]);

export const heavyDocText = (path: string) =>
  `${baseName(path)}: 이 문서는 표나 글이 아주 많아 처리에 메모리를 많이 씁니다. 다른 프로그램을 닫고 진행하세요.`;

/** 알림 종류는 안내: 실패가 아니라 미리 알리는 말이다(오류 종류로 두면 빨간 표시라 일이 실패한 것으로 보인다). 긴 안내는 Toast 가 글 길이만큼 오래 보인다 */
export const HEAVY_DOC_TOAST = "info" as const;
type Tell = (message: string, type: typeof HEAVY_DOC_TOAST) => void;
let tell: Tell | null = null;
/** 이미 알렸거나 지금 묻는 중인 문서 */
const told = new Set<string>();

/** 알림을 보일 곳(앱의 알림 띠)을 건다. 돌려준 함수로 뗀다 */
export function onHeavyDoc(fn: Tell): () => void {
  tell = fn;
  return () => { if (tell === fn) tell = null; };
}

/** 엔진 호출이 시작될 때: 무거운 일이고 그 문서가 아주 크면 한 번 알린다. 기다리지 않는다(일은 그대로 시작한다) */
export function heavyStart(method: string, params: Record<string, unknown>, weigh: (path: string) => Promise<unknown>): void {
  // 양식 채우기·눌러 고치기는 경로를 input_path 로 보낸다
  const path = params.path ?? params.input_path;
  if (!tell || !HEAVY_STARTS.has(method) || typeof path !== "string" || !path || told.has(path)) return;
  told.add(path);
  void weigh(path).then(
    (w) => {
      // 큰 문서가 아니면 다음에 다시 본다 (그사이 한글에서 고쳐 커질 수 있다)
      if ((w as { heavy?: unknown } | null)?.heavy === true) tell?.(heavyDocText(path), HEAVY_DOC_TOAST);
      else told.delete(path);
    },
    () => { told.delete(path); },
  );
}

/** 시험용: 알린 문서 기억을 비운다 */
export function forgetHeavyDocs(): void {
  told.clear();
}
