/** 66차: 차례 목록(합본 PDF·하나로 합치기·그림을 한글 문서로)이 2,000줄을 다 그리고 진행 알림마다 모든 줄을 다시 그렸다 */
import { hasDom } from "../../test/dom";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it, vi } from "vitest";

vi.mock("./file-menu", () => ({ useFileMenu: () => ({ open: () => {} }) }));
const { OrderList } = await import("./OrderList");

describe.skipIf(!hasDom)("차례 목록 나눠 그리기", () => {
  it("100줄만 그리고 더 보기로 늘리며, 순서 바꾸기는 전체 목록에서 한다", async () => {
    const items = Array.from({ length: 2000 }, (_, i) => `/가온/${i}.pdf`);
    const onChange = vi.fn();
    const box = document.body.appendChild(document.createElement("div"));
    const root = createRoot(box);
    await act(async () => root.render(<OrderList items={items} onChange={onChange} />));
    expect(box.querySelectorAll(".kd-order-row")).toHaveLength(100);
    const more = [...box.querySelectorAll("button")].find((b) => b.textContent?.includes("더 보기"))!;
    expect(more.textContent).toContain("1,900개");
    await act(async () => more.click());
    expect(box.querySelectorAll(".kd-order-row")).toHaveLength(200);
    // 셋째 줄 "위로": 전체 목록에서 2번째와 자리를 바꾼다
    await act(async () => box.querySelector<HTMLButtonElement>('button[aria-label="2.pdf 위로"]')!.click());
    const next = onChange.mock.calls[0][0] as string[];
    expect(next).toHaveLength(2000);
    expect(next.slice(0, 3)).toEqual(["/가온/0.pdf", "/가온/2.pdf", "/가온/1.pdf"]);
    act(() => root.unmount());
    box.remove();
  });
});
