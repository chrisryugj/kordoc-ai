/** 화면 부품 시험용 DOM. jsdom 은 엔진(node-sidecar) 개발 의존에만 있어 거기서 빌려 온다:
 *  화면 의존만 깐 곳(CI 화면 일)에는 없으니 DOM 시험은 hasDom 으로 건너뛴다.
 *  react-dom 이 불릴 때 DOM 이 있는지 보므로, 시험 파일에서 이 파일을 react-dom·부품보다 먼저 불러온다 */
import { createRequire } from "node:module";
import { join } from "node:path";

type Win = Window & typeof globalThis;

function makeWindow(): Win | null {
  try {
    const { JSDOM } = createRequire(join(__dirname, "..", "..", "node-sidecar", "package.json"))("jsdom") as {
      JSDOM: new (html: string, o: object) => { window: Win };
    };
    return new JSDOM("<!doctype html><html><body></body></html>", { pretendToBeVisual: true, url: "http://localhost/" }).window;
  } catch {
    return null;
  }
}

const win = makeWindow();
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
