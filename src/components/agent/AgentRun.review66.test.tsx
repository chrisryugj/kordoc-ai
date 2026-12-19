/** 66차: 지난 요청의 단계는 "한 일 n단계" 한 줄로 접고(누르면 펼침), 지금 요청은 펼쳐 둔다 */
import { hasDom } from "../../test/dom";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it } from "vitest";
import { AgentRun } from "./AgentRun";

const turn = (request: string, n: number, errs = 0) => ({
  request, state: "done" as const, text: "끝냈습니다", files: [], ms: 1000, saved: 0,
  steps: Array.from({ length: n }, (_, i) => ({ tool: "read_document", summary: `읽음 ${i + 1}`, isError: i < errs })),
});

describe.skipIf(!hasDom)("요청별 단계 접기", () => {
  it("지난 요청은 접고 마지막 요청은 펼친다", async () => {
    const box = document.body.appendChild(document.createElement("div"));
    const root = createRoot(box);
    await act(async () => root.render(<AgentRun turns={[turn("첫 요청", 3, 1), turn("둘째 요청", 2)] as never} onSend={() => {}} busy={false} />));
    const [first, second] = [...box.querySelectorAll("section.kd-job")];
    expect(first.querySelector("details.kd-tl-fold summary")?.textContent).toBe("한 일 3단계 · 못 한 것 1 (눌러서 보기)");
    expect(first.querySelector("details")?.open).toBe(false);
    expect(second.querySelector("details")).toBeNull();
    expect(second.querySelectorAll("li.kd-tl-item")).toHaveLength(2);
    act(() => root.unmount());
    box.remove();
  });
});
