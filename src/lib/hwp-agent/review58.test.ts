/** 58차 리뷰: 편집기 AI 루프 (한 차례 순번 바꾸기 여럿) */

import { describe, it, expect, vi } from "vitest";
import { runAgent, type AgentEvent } from "./loop";
import { createHwpSkill, renumbers } from "./tools";
import type { AgentBridge } from "./bridge";

const step = vi.hoisted(() => vi.fn());
vi.mock("../rpc", () => ({ rpc: step }));

const hooks = () => ({ onText: vi.fn(), onTool: vi.fn() });

/** 문단 글 목록 위의 찾아 바꾸기 (연산 replace 처럼 문서 차례로 n 번째 하나) */
function paragraphs(texts: string[]) {
  const hits = (find: string) => texts.flatMap((t, p) => [...t.matchAll(new RegExp(find, "g"))].map((m) => ({ p, at: m.index })));
  const replace = async (a: Record<string, unknown>) => {
    const find = String(a.find);
    const h = hits(find)[Number(a.occurrence) - 1];
    if (!h) return { error: "없음" };
    texts[h.p] = texts[h.p].slice(0, h.at) + String(a.replace) + texts[h.p].slice(h.at + find.length);
    return { replaced: 1 };
  };
  const bridge = new Proxy({} as AgentBridge, { get: (_t, name: string) => (name === "replace" ? replace : async () => ({})) });
  return { bridge, texts };
}
const rep = (id: string, find: string, replace: string, occurrence?: number) => ({ id, name: "replace_text", input: { find, replace, ...(occurrence ? { occurrence } : {}) } });

describe("L2: 도구 정의 밖 인자는 연산에 넘기지 않는다", () => {
  it("read_document 의 count·maxChars 는 빼고 from 만 (연산이 앱용 인자를 그대로 먹었다)", async () => {
    const got: unknown[] = [];
    const bridge = new Proxy({} as AgentBridge, { get: () => async (a: unknown) => { got.push(a); return { total: 1, from: 0, blocks: [] }; } });
    const { skill } = createHwpSkill({ bridge });
    await skill.executeTool({ id: "1", name: "read_document", input: { from: 3, count: 1e9, maxChars: 1e9 } });
    await skill.executeTool({ id: "2", name: "replace_text", input: { find: "가", replace: "나", occurrence: 1, all: false, reason: "x" } });
    expect(got).toEqual([{ from: 3 }, { find: "가", replace: "나", occurrence: 1, all: false }]);
  });
});

describe("M1: 한 차례에 순번(occurrence) 바꾸기를 여럿 보내면", () => {
  it("앞 바꾸기 뒤 순번이 바뀌었을 수 있는 호출은 하지 않고 다시 찾게 한다 (②·④ 를 바꾸라 했는데 ②·⑤ 가 바뀌었다)", async () => {
    const doc = paragraphs(["①번 가온시", "②번 가온시", "③번 가온시", "④번 가온시", "⑤번 가온시"]);
    const { skill } = createHwpSkill({ bridge: doc.bridge });
    step.mockReset()
      .mockResolvedValueOnce({ text: "", redacted: 0, calls: [rep("1", "가온시", "나온시", 2), rep("2", "가온시", "나온시", 4)] })
      .mockResolvedValueOnce({ text: "", redacted: 0, calls: [rep("3", "가온시", "나온시", 3)] })
      .mockResolvedValue({ text: "끝", redacted: 0, calls: [] });
    const events: AgentEvent[] = [];
    await runAgent({ skill, events, request: "②번과 ④번의 가온시를 나온시로", signal: new AbortController().signal, hooks: hooks() });
    expect(doc.texts).toEqual(["①번 가온시", "②번 나온시", "③번 가온시", "④번 나온시", "⑤번 가온시"]);
    const refused = events.flatMap((e) => (e.role === "tool" ? e.results : [])).filter((r) => r.isError);
    expect(refused).toHaveLength(1);
    expect(refused[0].output).toMatch(/순번\(occurrence\)이 달라졌을 수 있어/);
  });

  it("바뀐 글자가 뒤 찾을 글에 없으면 그대로 한다 (서로 다른 표기 지적 여럿)", async () => {
    const doc = paragraphs(["금번 2026.10.5 행사", "금번 2026.10.5 회의"]);
    const { skill } = createHwpSkill({ bridge: doc.bridge });
    step.mockReset()
      .mockResolvedValueOnce({ text: "", redacted: 0, calls: [rep("1", "금번", "이번", 1), rep("2", "2026.10.5", "2026. 10. 5.", 2)] })
      .mockResolvedValue({ text: "끝", redacted: 0, calls: [] });
    await runAgent({ skill, events: [], request: "고쳐", signal: new AbortController().signal, hooks: hooks() });
    expect(doc.texts).toEqual(["이번 2026.10.5 행사", "금번 2026. 10. 5. 회의"]);
  });

  it("renumbers: 같은 앞뒤를 뺀 바뀐 글자로 가린다", () => {
    const r = (find: string, replace: string, occurrence?: number, all?: boolean) => ({ id: "x", name: "replace_text", input: { find, replace, ...(occurrence ? { occurrence } : {}), ...(all ? { all } : {}) } });
    expect(renumbers(r("가온시", "나온시"), r("가온시", "나온시", 4))).toBe(true);
    expect(renumbers(r("가온시", "나온시"), r("온시", "x", 2))).toBe(false); // 바뀐 것은 가→나 뿐
    expect(renumbers(r("신청인: ", "신청인 : "), r("인 ", "x", 1))).toBe(true); // 넣은 빈칸
    expect(renumbers(r("가온시", "나온시"), r("가온시", "나온시"))).toBe(false); // 순번 없는 호출은 연산이 여럿이면 거절한다
    expect(renumbers(r("가온시", "나온시"), r("가온시", "나온시", 2, true))).toBe(false);
    expect(renumbers({ id: "y", name: "fill_cells", input: {} }, r("금번", "이번", 1))).toBe(true);
    expect(renumbers({ id: "y", name: "format_text", input: {} }, r("금번", "이번", 1))).toBe(false);
  });
});
