/** 97차 k26: 모달 안에서 누르기 시작해 바깥에서 뗀 끌기(경로 글을 끌어 고르다 상자 밖에서 놓음)도 바깥 누르기로 보고 창을 닫았다.
 *  화면 엔진은 누른 곳과 뗀 곳이 다르면 둘을 함께 품은 요소(배경 판)에 click 을 낸다. AI 도구 연결 창에서 설정 파일 경로를 끌어 고르면
 *  창이 닫혀 고른 도구·연 갈래가 처음으로 돌아갔다 → 누르기와 떼기가 모두 바깥일 때만 닫는다 (합치기 차례 창과 같게) */
import { hasDom } from "../../test/dom";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Modal } from "./Modal";

let root: Root | null = null;
afterEach(() => { act(() => root?.unmount()); root = null; document.body.innerHTML = ""; });

const open = (onClose: () => void) => {
  root = createRoot(document.body.appendChild(document.createElement("div")));
  act(() => root!.render(<Modal isOpen onClose={onClose} title="AI 도구 연결"><code id="path">C:\가온시\설정.json</code></Modal>));
  const box = document.querySelector<HTMLElement>('[role="dialog"]')!;
  return { backdrop: box.parentElement!, text: document.getElementById("path")! };
};
const fire = (el: Element, type: string) => act(() => { el.dispatchEvent(new MouseEvent(type, { bubbles: true })); });

describe.skipIf(!hasDom)("모달 바깥 누르기", () => {
  it("안에서 누르기 시작해 바깥에서 뗀 끌기는 닫지 않는다", () => {
    const onClose = vi.fn();
    const { backdrop, text } = open(onClose);
    fire(text, "mousedown");
    // 떼는 곳이 배경 판이면 click 은 배경 판에 난다
    fire(backdrop, "mouseup");
    fire(backdrop, "click");
    expect(onClose).not.toHaveBeenCalled();
  });

  it("바깥을 눌렀다 떼면 닫는다", () => {
    const onClose = vi.fn();
    const { backdrop } = open(onClose);
    fire(backdrop, "mousedown");
    fire(backdrop, "mouseup");
    fire(backdrop, "click");
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
