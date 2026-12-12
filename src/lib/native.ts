/** 파일 고르기·저장 대화상자·끌어다 놓기·시스템 알림 (브라우저 미리보기에서는 목으로) */

import { open, save } from "@tauri-apps/plugin-dialog";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { isPermissionGranted, requestPermission, sendNotification } from "@tauri-apps/plugin-notification";
import { invokeCmd, isTauri, loadMock } from "./rpc";
import { isExternalHref } from "./links";
import { appliedZoom } from "./zoom";

const IS_MAC = /Mac/i.test(navigator.userAgent);

/** 글 보기·바꾸기·미리보기가 읽는 형식. BMP 는 엔진이 문서로 읽지 못해(그림 도구만 받는다) 넣지 않는다(64차) */
export const DOC_EXTENSIONS = [
  "hwp", "hwpx", "hml", "pdf", "xls", "xlsx", "docx", "pptx",
  "png", "jpg", "jpeg", "gif", "webp", "tif", "tiff", "md", "txt", "csv",
];
/** 그림 도구(크기 바꾸기·그림을 한글로)가 받는 그림 */
export const PICTURE_EXTENSIONS = ["png", "jpg", "jpeg", "gif", "webp", "bmp", "tif", "tiff"];

export interface FileFilter {
  name: string;
  extensions: string[];
}

export const FILTERS: Record<string, FileFilter[]> = {
  // 여러 파일 화면은 그림 도구도 이 고르기를 쓴다: BMP 는 두 번째 거르기(그림)로만
  docs: [{ name: "문서", extensions: DOC_EXTENSIONS }, { name: "그림 (크기 바꾸기·한글로 바꾸기)", extensions: PICTURE_EXTENSIONS }],
  hangul: [{ name: "한글 문서", extensions: ["hwp", "hwpx"] }],
  hwpx: [{ name: "HWPX 문서", extensions: ["hwpx"] }],
  roster: [{ name: "명부 (엑셀·CSV)", extensions: ["xlsx", "xls", "csv"] }],
  image: [{ name: "그림", extensions: ["png", "jpg", "jpeg"] }],
  gguf: [{ name: "AI 모델 (GGUF)", extensions: ["gguf"] }],
  pdf: [{ name: "PDF", extensions: ["pdf"] }],
  receipt: [{ name: "영수증 (그림·PDF)", extensions: ["png", "jpg", "jpeg", "webp", "tif", "tiff", "pdf"] }],
};

/** title: 파일 창 제목 — 무엇을 고르는지 (없으면 운영체제 기본 "열기"라 무엇을 골라야 하는지 몰랐다) */
export async function pickFiles(opts: { multiple?: boolean; filters?: FileFilter[]; title?: string } = {}): Promise<string[]> {
  const multiple = opts.multiple ?? true;
  const filters = opts.filters ?? FILTERS.docs;
  if (!isTauri) return (await loadMock()).mockPickFiles(multiple, filters);
  const picked = await open({ multiple, filters, ...(opts.title ? { title: opts.title } : {}) });
  if (!picked) return [];
  return Array.isArray(picked) ? picked : [picked];
}

export async function pickFolder(): Promise<string | null> {
  if (!isTauri) return (await loadMock()).mockPickFolder();
  const picked = await open({ directory: true, multiple: false });
  if (!picked) return null;
  return Array.isArray(picked) ? picked[0] ?? null : picked;
}

/** 저장 창 — 고른 경로와, 저장 창이 그 이름에 덮어쓰기까지 물어 확인했는지(overwrite: 엔진에 그대로 넘긴다) */
export async function pickSavePath(defaultPath: string, filters?: FileFilter[]): Promise<{ path: string; overwrite: boolean } | null> {
  if (!isTauri) return { path: defaultPath.includes("/") ? defaultPath : `/Users/kim/Documents/${defaultPath}`, overwrite: true };
  // 맥 우클릭·끌어 놓기로 연 문서는 이름이 자소 분리(NFD)라, 그대로 제안하면 윈도에서 저장한 이름이 깨진다
  const cut = Math.max(defaultPath.lastIndexOf("/"), defaultPath.lastIndexOf("\\")) + 1;
  const picked = await save({ defaultPath: defaultPath.slice(0, cut) + defaultPath.slice(cut).normalize("NFC"), filters });
  if (!picked) return null;
  // 저장 창이 확장자를 안 붙여 주거나 다른 확장자(회신.pdf)를 친 그대로 돌려줄 때, 내용과 이름이 어긋나지 않게 고른 형식의 확장자를 붙인다.
  // 그러면 창이 덮어쓰기를 물은 것은 다른 이름(회신.pdf)이다 → 덮어쓰지 않는다 (같은 이름이 있으면 엔진이 (2) 를 붙이거나 알린다)
  const exts = (filters ?? []).flatMap((f) => f.extensions);
  return exts.length && !exts.some((e) => picked.toLowerCase().endsWith(`.${e.toLowerCase()}`))
    ? { path: `${picked}.${exts[0]}`, overwrite: false }
    : { path: picked, overwrite: true };
}

/** 창이 가려져 있을 때만 시스템 알림 (보이는 동안은 화면 안 알림으로 충분) */
/** 보냈으면 true (창을 보고 있거나 권한이 없거나 실패하면 false: 하루 한 번 알림이 못 보낸 날을 보낸 날로 적지 않게) */
export async function notifySystem(title: string, body: string): Promise<boolean> {
  if (!isTauri) return false;
  try {
    if (await getCurrentWindow().isFocused()) return false;
    if (!(await isPermissionGranted())) return false;
    sendNotification({ title, body });
    return true;
  } catch {
    return false; /* 알림 실패는 무시 */
  }
}

/** 창 없이 돈 일(우클릭 빠른 동작)의 알림. 권한이 없으면 한 번 묻고, 못 보냈으면 false (그러면 화면이 창을 열어 알린다) */
export async function notifyQuick(title: string, body: string): Promise<boolean> {
  if (!isTauri) return false;
  try {
    // 윈도는 권한 물음이 늘 허용으로 돌아온다 → 알림을 꺼 둔 PC 인지는 따로 본다
    if (!(await invokeCmd<boolean>("shell_toast_ok").catch(() => true))) return false;
    let ok = await isPermissionGranted();
    if (!ok) ok = (await requestPermission()) === "granted";
    if (!ok) return false;
    sendNotification({ title, body });
    return true;
  } catch {
    return false;
  }
}

export interface DropCallbacks {
  /** x·y 는 창 안 CSS 픽셀 */
  onHover: (x: number, y: number) => void;
  onLeave: () => void;
  onDrop: (paths: string[], x: number, y: number) => void;
}

/** 창 전체 끌어다 놓기 감시. 해제 함수를 돌려준다 */
export function watchFileDrop(cb: DropCallbacks): () => void {
  if (isTauri) {
    let off: (() => void) | null = null;
    let disposed = false;
    // 끌어 놓기 자리 → CSS 화소. Windows(WebView2)는 물리 화소라 devicePixelRatio(화면 배율·앱 배율 포함)로 나눈다.
    // 맥(WKWebView)은 이미 포인트로 준다: devicePixelRatio 로 나누면 Retina 에서 절반 자리를 짚어 다른 놓는 칸에 들어갔다. 앱 배율만 나눈다
    const dpr = () => (IS_MAC ? appliedZoom() : window.devicePixelRatio || 1);
    void getCurrentWindow().onDragDropEvent((event) => {
      const p = event.payload;
      if (p.type === "leave") { cb.onLeave(); return; }
      const x = p.position.x / dpr();
      const y = p.position.y / dpr();
      if (p.type === "drop") cb.onDrop(p.paths, x, y);
      else cb.onHover(x, y);
    }).then((fn) => { if (disposed) fn(); else off = fn; });
    return () => { disposed = true; off?.(); };
  }

  // 브라우저 미리보기: 실제 경로를 모르므로 목 폴더 아래 같은 이름으로 만든다
  const over = (e: DragEvent) => { e.preventDefault(); cb.onHover(e.clientX, e.clientY); };
  const leave = (e: DragEvent) => { if (!e.relatedTarget) cb.onLeave(); };
  const drop = (e: DragEvent) => {
    e.preventDefault();
    const names = Array.from(e.dataTransfer?.files ?? []).map((f) => f.name);
    cb.onLeave();
    if (names.length) cb.onDrop(names.map((n) => `/Users/kim/Documents/${n}`), e.clientX, e.clientY);
  };
  window.addEventListener("dragover", over);
  window.addEventListener("dragleave", leave);
  window.addEventListener("drop", drop);
  return () => {
    window.removeEventListener("dragover", over);
    window.removeEventListener("dragleave", leave);
    window.removeEventListener("drop", drop);
  };
}

/** 바이트 ↔ base64 (편집기 내보내기·불러오기) */
export function bytesToB64(buf: ArrayBuffer): string {
  const bytes = new Uint8Array(buf);
  // 내장 인코딩이 있으면 그것으로: 저장·30초 복구 사본마다 도는데 25MB 문서가 1.1초 → 4ms (화면이 멈칫하지 않게)
  const fast = (bytes as unknown as { toBase64?: () => string }).toBase64;
  if (fast) return fast.call(bytes);
  let bin = "";
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK) bin += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  return btoa(bin);
}

export function b64ToBuffer(b64: string): ArrayBuffer {
  const fast = (Uint8Array as unknown as { fromBase64?: (s: string) => Uint8Array }).fromBase64;
  if (fast) { const u = fast(b64); return u.byteOffset === 0 && u.byteLength === u.buffer.byteLength ? (u.buffer as ArrayBuffer) : u.slice().buffer; }
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out.buffer;
}

/** 문서·AI 답 속 링크는 앱 창을 넘기지 않고 기본 브라우저로 (http·https·mailto 만) */
export async function openExternal(href: string | undefined) {
  if (!isExternalHref(href)) return;
  if (!isTauri) { window.open(href, "_blank", "noopener"); return; }
  const { open: openUrl } = await import("@tauri-apps/plugin-shell");
  await openUrl(href).catch(() => {});
}
