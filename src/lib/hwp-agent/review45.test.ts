/** 45차 리뷰: 편집기 AI 루프·문맥 (같은 모두 바꾸기 되풀이 · 각주 넣기 뒤 번호 · 누름틀 많은 문서의 문맥) */

import { describe, it, expect, vi } from "vitest";
import { runAgent, type AgentEvent } from "./loop";
import { createHwpSkill } from "./tools";
import type { AgentBridge } from "./bridge";

const step = vi.hoisted(() => vi.fn());
vi.mock("../rpc", () => ({ rpc: step }));

function fakeBridge(over: Partial<Record<keyof AgentBridge, unknown>> = {}) {
  const calls: Array<[string, unknown]> = [];
  const bridge = new Proxy({} as AgentBridge, {
    get: (_t, name: string) => async (arg: unknown) => {
      calls.push([name, arg]);
      const v = over[name as keyof AgentBridge];
      return typeof v === "function" ? (v as (a: unknown) => unknown)(arg) : v ?? {};
    },
  });
  return { bridge, calls };
}
const hooks = { onText: vi.fn(), onTool: vi.fn() };
const all = (id: string) => ({ id, name: "replace_text", input: { find: "광진", replace: "광진구", all: true } });

describe("45차: 루프", () => {
  it("같은 모두 바꾸기는 한 요청에서 한 번만 (차례마다·찾기와 번갈아 보내 \"광진구구구\" 가 됐다)", async () => {
    let n = 0;
    const { bridge, calls } = fakeBridge({ replace: () => ({ replaced: 3 + n++ }), find: () => ({ count: 3, matches: [] }) });
    const { skill } = createHwpSkill({ bridge });
    step.mockReset()
      .mockResolvedValueOnce({ text: "", redacted: 0, calls: [all("1")] })
      .mockResolvedValueOnce({ text: "", redacted: 0, calls: [{ id: "2", name: "find_text", input: { text: "광진" } }] })
      .mockResolvedValueOnce({ text: "", redacted: 0, calls: [all("3")] })
      .mockResolvedValueOnce({ text: "", redacted: 0, calls: [all("4")] })
      .mockResolvedValue({ text: "끝", redacted: 0, calls: [] });
    const events: AgentEvent[] = [];
    await runAgent({ skill, events, request: "광진을 광진구로", signal: new AbortController().signal, hooks });
    expect(calls.filter(([m]) => m === "replace")).toHaveLength(1);
    const refused = events.flatMap((e) => (e.role === "tool" ? e.results : [])).filter((r) => r.isError);
    expect(refused[0].output).toMatch(/이미 했습니다/);
  });

  it("각주 넣기 뒤 같은 차례의 다른 자리 호출은 미룬다 (표 번호가 밀려 첫째 표가 채워졌다)", async () => {
    const { bridge, calls } = fakeBridge({ insertFootnote: { id: "0.0", number: 1 }, fillCells: { filled: 1 } });
    const { skill } = createHwpSkill({ bridge });
    step.mockReset()
      .mockResolvedValueOnce({ text: "", redacted: 0, calls: [
        { id: "1", name: "insert_footnote", input: { id: "0.0", after: "가", text: "근거" } },
        { id: "2", name: "fill_cells", input: { table: "0.0.3", cells: [{ row: 0, col: 0, text: "둘째 표" }] } },
      ] })
      .mockResolvedValue({ text: "끝", redacted: 0, calls: [] });
    await runAgent({ skill, events: [], request: "각주 달고 표 채워", signal: new AbortController().signal, hooks });
    expect(calls.map(([m]) => m)).not.toContain("fillCells");
  });
});

describe("45차: 문맥", () => {
  it("누름틀이 많으면 앞 40개만 싣고 나머지는 list_fields 로", async () => {
    const fields = Array.from({ length: 879 }, (_, i) => ({ name: `항목${i}`, value: "" }));
    const { bridge } = fakeBridge({ outline: { total: 0, from: 0, blocks: [] }, styles: [], fields });
    const h = createHwpSkill({ bridge });
    await h.refreshContext();
    const ctx = h.skill.buildContext!();
    expect(ctx).toContain("누름틀 879개 가운데 앞 40개만");
    expect(ctx).toContain("항목39");
    expect(ctx).not.toContain("항목40");
  });
});
