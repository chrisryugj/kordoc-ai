/** 51차 리뷰 UI-7: 결재선 앞으로·뒤로·빼기를 누르면 줄이 새로 그려져(key 가 이름-자리) 초점이 본문으로 빠졌다.
 *  옮긴 줄의 같은 단추(막혔으면 반대쪽), 뺀 자리의 다음 줄로 초점이 가야 한다 */
import { hasDom, focusName } from "../../test/dom";
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import { ApprovalLine } from "./OrgSection";

let root: Root | null = null;
afterEach(() => { act(() => root?.unmount()); root = null; document.body.innerHTML = ""; });

function Host({ start }: { start: string[] }) {
  const [v, setV] = useState(start);
  return <ApprovalLine value={v} onChange={setV} />;
}

const show = (start: string[]) => {
  const box = document.body.appendChild(document.createElement("div"));
  root = createRoot(box);
  act(() => root!.render(<Host start={start} />));
};
const btn = (label: string) => [...document.querySelectorAll("button")].find((b) => b.getAttribute("aria-label") === label)!;
const order = () => [...document.querySelectorAll(".kd-approval-item")].map((li) => li.textContent);
const press = (label: string) => { const b = btn(label); b.focus(); act(() => b.click()); };

describe.skipIf(!hasDom)("결재선 순서 바꾸기 뒤 초점", () => {
  it("뒤로·앞으로를 누르면 옮긴 줄의 같은 단추에 초점이 남는다", () => {
    show(["팀장", "과장", "국장"]);
    press("팀장 뒤로");
    expect(order()[0]).toContain("과장");
    expect(focusName()).toBe("팀장 뒤로");
    press("국장 앞으로");
    expect(order()).toEqual(["1과장", "2국장", "3팀장"]);
    expect(focusName()).toBe("국장 앞으로");
  });

  it("맨 끝으로 옮겨 같은 단추가 막히면 반대쪽 단추로 간다", () => {
    show(["팀장", "과장"]);
    press("팀장 뒤로");
    expect(order()).toEqual(["1과장", "2팀장"]);
    expect(focusName()).toBe("팀장 앞으로");
  });

  it("빼면 그 자리에 온 줄의 빼기로, 마지막 줄을 빼면 앞 줄로, 다 빼면 직위 칸으로", () => {
    show(["팀장", "과장", "국장"]);
    press("과장 빼기");
    expect(focusName()).toBe("국장 빼기");
    press("국장 빼기");
    expect(focusName()).toBe("팀장 빼기");
    press("팀장 빼기");
    expect(focusName()).toBe("결재 직위 더하기");
  });

  it("같은 직위가 둘이어도 옮긴 줄을 따라간다", () => {
    show(["과장", "팀장", "과장"]);
    press("팀장 뒤로");
    expect(order()).toEqual(["1과장", "2과장", "3팀장"]);
    expect(focusName()).toBe("팀장 앞으로");
  });
});
