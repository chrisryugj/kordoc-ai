/** 56차 리뷰 H1 화면: 엑셀·워드·발표 문서는 열면 바로 글 보기인데, 마크다운 전체를 react-markdown 이 주 스레드에서 그렸다.
 *  표 칸 수의 제곱으로 느려져 1,000행×12열 3.3초, 5,000행 147초, 40,000행은 끝나지 않았다.
 *  → 그릴 양에 상한을 두고 넘으면 앞부분만 그리며 남은 행과 할 일을 알린다. 상한 아래 문서는 그대로 */
import { hasDom } from "../../test/dom";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("../../lib/native", () => ({ openExternal: async () => {} }));
const { MarkdownViewer } = await import("./MarkdownViewer");

let root: Root | null = null;
afterEach(() => { act(() => root?.unmount()); root = null; document.body.innerHTML = ""; });

const table = (rows: number) => [
  "| 성명 | 부서 | 연락처 | 주소 | 비고 | 가 | 나 | 다 | 라 | 마 | 바 | 사 |",
  "| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |",
  ...Array.from({ length: rows }, (_, r) => `| 김가온${r} | 총무과 | 031-000-${String(r).padStart(4, "0")} | 가온시 | - | 1 | 2 | 3 | 4 | 5 | 6 | 7 |`),
].join("\n");

async function show(markdown: string) {
  root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () => root!.render(<MarkdownViewer markdown={markdown} fillHeight />));
}

describe.skipIf(!hasDom)("글 보기 그릴 양 상한", () => {
  it("1,000행 표는 앞부분만 그리고 나머지 행 수와 할 일을 알린다", async () => {
    await show(`# 명부\n\n${table(1000)}`);
    const rows = document.querySelectorAll(".markdown-body tr").length;
    expect(rows).toBeGreaterThan(100);
    expect(rows).toBeLessThan(400);
    const note = document.querySelector(".kd-note")?.textContent ?? "";
    expect(note).toContain(`나머지 ${(1001 - rows).toLocaleString("ko-KR")}행`);
    expect(note).toMatch(/표 뽑기/);
    expect(note).toMatch(/다른 형식으로 저장/);
  }, 20_000);

  it("상한 아래 문서는 안내 없이 모두 그린다", async () => {
    await show(`# 명부\n\n${table(50)}\n\n끝 문단`);
    expect(document.querySelectorAll(".markdown-body tr").length).toBe(51);
    expect(document.querySelector(".kd-note")).toBeNull();
    expect(document.body.textContent).toContain("끝 문단");
  });
});
