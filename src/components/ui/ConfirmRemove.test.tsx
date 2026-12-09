/** 51차 리뷰 UI-6: 지우기 확인 줄에서 취소(또는 Esc)하면 확인 줄이 사라지며 초점이 본문으로 빠졌다. 연 단추로 돌아가야 한다 */
import { hasDom, focusName } from "../../test/dom";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import { ConfirmRemove } from "./ConfirmRemove";

let root: Root | null = null;
afterEach(() => { act(() => root?.unmount()); root = null; document.body.innerHTML = ""; });

const show = () => {
  const box = document.body.appendChild(document.createElement("div"));
  root = createRoot(box);
  act(() => root!.render(
    <div className="kd-block-head">
      <h2>최근 문서</h2>
      <ConfirmRemove ask="최근 문서 목록을 모두 지울까요?" verb="목록 지우기" onConfirm={() => {}}>
        {(open) => <button type="button" onClick={open}>최근 목록 지우기</button>}
      </ConfirmRemove>
      <button type="button">다음 단추</button>
    </div>,
  ));
};
const byText = (t: string) => [...document.querySelectorAll("button")].find((b) => b.textContent === t)!;
const open = () => { const b = byText("최근 목록 지우기"); b.focus(); act(() => b.click()); };

describe.skipIf(!hasDom)("지우기 확인 줄을 닫은 뒤 초점", () => {
  it("취소를 누르면 연 단추로 돌아온다", () => {
    show();
    open();
    expect(focusName()).toBe("취소");
    act(() => byText("취소").click());
    expect(focusName()).toBe("최근 목록 지우기");
  });

  it("Esc 로 닫아도 연 단추로 돌아온다", () => {
    show();
    open();
    act(() => { document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); });
    expect(document.querySelector(".kd-confirm")).toBeNull();
    expect(focusName()).toBe("최근 목록 지우기");
  });
});
