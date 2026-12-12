/** 63차 리뷰 M2: 활동 줄은 최근 줄만 그리고 앞은 접는다 */

import { describe, it, expect } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { AgentRun } from "./AgentRun";
import type { AgentTurn } from "../../hooks/useWorkAgent";

const turn = (n: number): AgentTurn => ({
  request: "찾아 줘",
  steps: Array.from({ length: n }, (_, i) => ({ tool: "search_documents", summary: `찾음 ${i + 1}`, isError: false })),
  text: "",
  files: [],
  saved: 0,
  state: "running",
  startedAt: 0,
});

describe("M2: 활동 줄 상한", () => {
  it("600줄이면 최근 30줄과 접은 줄 하나만 그린다", () => {
    const html = renderToStaticMarkup(<AgentRun turns={[turn(600)]} onSend={() => {}} busy />);
    expect(html.match(/<li/g)).toHaveLength(30 + 1 + 1); // 접은 줄 · 최근 30줄 · 지금 하는 일
    expect(html).toContain("앞 570줄 접음");
    expect(html).toContain("찾음 600");
    expect(html).not.toContain("찾음 570<");
  });

  it("30줄 이하면 접지 않는다", () => {
    const html = renderToStaticMarkup(<AgentRun turns={[turn(5)]} onSend={() => {}} busy />);
    expect(html).not.toContain("접음");
    expect(html.match(/<li/g)).toHaveLength(5 + 1);
  });
});
