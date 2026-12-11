/** 화면 부품 시험용 DOM. react-dom 이 불릴 때 DOM 을 확인하므로 이 파일을 먼저 불러온다.
 *  DOM 준비가 실패하면 시험도 실패해야 한다. */
import { createRequire } from "node:module";

type Win = Window & typeof globalThis;

const { JSDOM } = createRequire(import.meta.url)("jsdom") as {
  JSDOM: new (html: string, o: object) => { window: Win };
};
const win = new JSDOM("<!doctype html><html><body></body></html>", { pretendToBeVisual: true, url: "http://localhost/" }).window;
if (win) {
  const g = globalThis as Record<string, unknown>;
  // Node 에 이미 있는 것(navigator 등)은 두고 DOM 쪽 이름만 더한다. window·document 와 이벤트 만들기는 jsdom 것으로
  // (Node 의 Event 로 만든 이벤트는 jsdom 요소가 받지 않는다)
  for (const k of Object.getOwnPropertyNames(win)) {
    if (k in g || k === "undefined") continue;
    try { g[k] = (win as unknown as Record<string, unknown>)[k]; } catch { /* 읽기 전용은 둔다 */ }
  }
  g.window = win;
  g.document = win.document;
  for (const k of ["Event", "KeyboardEvent", "MouseEvent", "FocusEvent", "CustomEvent"]) g[k] = (win as unknown as Record<string, unknown>)[k];
  g.IS_REACT_ACT_ENVIRONMENT = true;
}

export const hasDom = !!win;

/** 지금 초점이 간 곳을 사람이 읽을 이름으로 (본문으로 빠졌으면 "body") */
export function focusName(): string {
  const a = document.activeElement;
  if (!a || a === document.body) return "body";
  return (a.getAttribute("aria-label") || a.textContent || a.tagName).trim();
}
