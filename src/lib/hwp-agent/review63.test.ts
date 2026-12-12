/** 63차 리뷰 M2: 한 차례 도구 호출 수 상한 · 대화 저장은 차례 끝에 한 번 */

import { describe, it, expect, vi } from "vitest";
import { runAgent, type AgentEvent } from "./loop";
import type { AgentSkill } from "./types";

const step = vi.hoisted(() => vi.fn());
vi.mock("../rpc", () => ({ rpc: step }));

const find = (i: number) => ({ id: `c${i}`, name: "search_documents", input: { query: `낱말${i}` } });

describe("M2: 엔진이 뺀 호출(dropped)", () => {
  it("엔진이 25개만 넘기고 나머지를 dropped 로 세면, 25개만 하고 모델에는 나눠 부르라는 결과 하나, 활동 줄도 하나 더", async () => {
    step.mockReset()
      .mockResolvedValueOnce({ text: "찾겠습니다", redacted: 0, calls: Array.from({ length: 25 }, (_, i) => find(i)), dropped: 2975 })
      .mockResolvedValue({ text: "끝났습니다", redacted: 0, calls: [] });
    let executed = 0;
    const skill = { systemPrompt: "", tools: [], executeTool: async () => { executed++; return { output: "찾음", summary: "찾음" }; } } as unknown as AgentSkill;
    const events: AgentEvent[] = [];
    const onTool = vi.fn();
    const onStepEnd = vi.fn();
    await runAgent({ skill, events, request: "찾아 줘", signal: new AbortController().signal, hooks: { onText: vi.fn(), onTool, onStepEnd } });
    expect(executed).toBe(25);
    expect(onTool).toHaveBeenCalledTimes(26);
    expect(onTool).toHaveBeenLastCalledWith(expect.objectContaining({ summary: "한 번에 3000개를 불러 2975개는 하지 않음", isError: true }));
    const tool = events.find((e) => e.role === "tool") as Extract<AgentEvent, { role: "tool" }>;
    expect(tool.results).toHaveLength(26);
    expect(tool.results.at(-1)!.output).toMatch(/앞 25개만 했습니다\. 나머지 2975개는 하지 않았습니다\. .*나눠 부르세요/);
    // 저장 자리는 도구마다가 아니라 차례 끝에 한 번
    expect(onStepEnd).toHaveBeenCalledTimes(1);
  });
});
