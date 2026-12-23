/** 97차 k30: 알림은 다섯 개까지만 두고 새 알림이 오면 가장 오래된 것부터 버렸다.
 *  오류 알림(12초, 할 일이 적힌 문장)이 떠 있을 때 빠른 동작 결과 알림 다섯 개가 이어 오면 오류가 읽기도 전에 사라졌다.
 *  → 자리가 모자라면 오류가 아닌 알림부터 버린다(오류뿐이면 가장 오래된 오류) */
import { hasDom } from "../test/dom";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import { useToast } from "./useToast";

let root: Root | null = null;
afterEach(() => { act(() => root?.unmount()); root = null; document.body.innerHTML = ""; });

let api!: ReturnType<typeof useToast>;
function Probe() { api = useToast(); return null; }
const mount = () => {
  root = createRoot(document.body.appendChild(document.createElement("div")));
  act(() => root!.render(<Probe />));
};
const shown = () => api.toasts.map((t) => t.message);

describe.skipIf(!hasDom)("알림 자리", () => {
  it("오류 알림은 뒤에 온 다른 알림 다섯 개에 밀려 사라지지 않는다", () => {
    mount();
    act(() => { api.showToast("저장하지 못했습니다. 저장 위치를 바꾸세요.", "error"); });
    for (let i = 1; i <= 5; i++) act(() => { api.showToast(`${i}번 파일을 바꿨습니다`, "success"); });
    expect(shown()).toEqual(["저장하지 못했습니다. 저장 위치를 바꾸세요.", "2번 파일을 바꿨습니다", "3번 파일을 바꿨습니다", "4번 파일을 바꿨습니다", "5번 파일을 바꿨습니다"]);
  });

  it("오류가 아닌 알림은 종전처럼 오래된 것부터 빠진다", () => {
    mount();
    for (let i = 1; i <= 7; i++) act(() => { api.showToast(`${i}번`, "info"); });
    expect(shown()).toEqual(["3번", "4번", "5번", "6번", "7번"]);
  });

  it("오류뿐이면 가장 오래된 오류가 빠지고 새 알림은 늘 보인다", () => {
    mount();
    for (let i = 1; i <= 5; i++) act(() => { api.showToast(`오류 ${i}`, "error"); });
    act(() => { api.showToast("끝났습니다", "success"); });
    expect(shown()).toEqual(["오류 2", "오류 3", "오류 4", "오류 5", "끝났습니다"]);
  });
});
