/** 58차 리뷰: 편집기 AI 루프 (한 차례 순번 바꾸기 여럿) */

import { describe, it, expect, vi } from "vitest";
import { runAgent, stoppedText, type AgentEvent } from "./loop";
import { createHwpSkill, renumbers } from "./tools";
import type { AgentBridge } from "./bridge";
import type { AgentSkill } from "./types";
import { EditorTimeoutError } from "../hwp-editor";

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

describe("L3: 편집기 시간 초과·멈추기", () => {
  const plain = (executeTool: AgentSkill["executeTool"]): AgentSkill => ({ systemPrompt: "", tools: [], executeTool } as unknown as AgentSkill);
  const all = (id: string) => ({ id, name: "replace_text", input: { find: "광진", replace: "광진구", all: true } });

  it("시간 초과면 루프를 끊고 적용됐을 수 있다고 알린다 (실패로 돌려 모델이 다시 하면 두 번 들어갔다)", async () => {
    const run = vi.fn(async () => { throw new EditorTimeoutError("agent"); });
    step.mockReset().mockResolvedValue({ text: "", redacted: 0, calls: [all("1"), { id: "2", name: "read_document", input: {} }] });
    const events: AgentEvent[] = [];
    const h = hooks();
    const r = await runAgent({ skill: plain(run), events, request: "광진을 광진구로", signal: new AbortController().signal, hooks: h });
    expect(step).toHaveBeenCalledTimes(1);
    expect(run).toHaveBeenCalledTimes(1);
    expect(r.cut).toBe(true);
    expect(r.text).toMatch(/적용됐을 수 있으니 문서를 확인/);
    expect(h.onTool).toHaveBeenCalledWith(expect.objectContaining({ summary: "시간 초과 · 적용됐을 수 있음" }));
    // 호출마다 결과가 있고 답 차례로 끝난다 (다음 요청에서 짝이 맞게)
    const tool = events.find((e) => e.role === "tool") as Extract<AgentEvent, { role: "tool" }>;
    expect(tool.results.map((x) => x.id)).toEqual(["1", "2"]);
    expect(events.at(-1)).toMatchObject({ role: "assistant", calls: [] });
  });

  it("읽기 도구의 시간 초과는 종전대로 실패로 돌려 모델이 다시 읽게 한다 (문서가 바뀌지 않았다)", async () => {
    const run = vi.fn().mockRejectedValueOnce(new EditorTimeoutError("agent")).mockResolvedValue({ output: "글", summary: "읽음" });
    step.mockReset()
      .mockResolvedValueOnce({ text: "", redacted: 0, calls: [{ id: "1", name: "read_document", input: {} }] })
      .mockResolvedValueOnce({ text: "", redacted: 0, calls: [{ id: "2", name: "read_document", input: { from: 0 } }] })
      .mockResolvedValue({ text: "끝", redacted: 0, calls: [] });
    const r = await runAgent({ skill: plain(run), events: [], request: "읽어", signal: new AbortController().signal, hooks: hooks() });
    expect(run).toHaveBeenCalledTimes(2);
    expect(r).toMatchObject({ text: "끝" });
    expect(r.cut).toBeUndefined();
  });

  it("멈추기는 답이 없는 도구 호출을 기다리지 않는다", async () => {
    const ac = new AbortController();
    const run = vi.fn(() => { setTimeout(() => ac.abort(), 0); return new Promise<never>(() => {}); });
    step.mockReset().mockResolvedValue({ text: "", redacted: 0, calls: [all("1")] });
    const events: AgentEvent[] = [];
    const err = await runAgent({ skill: plain(run), events, request: "바꿔", signal: ac.signal, hooks: hooks() }).catch((e) => e);
    expect(err).toMatchObject({ name: "AbortError" });
    expect(stoppedText(err)).toMatch(/적용됐을 수 있으니/);
    expect(events.at(-1)).toMatchObject({ role: "assistant", text: expect.stringMatching(/replace_text 는 적용됐을 수 있습니다/) });
  });

  it("던진 오류로 끝난 모두 바꾸기는 다시 하지 않고, 연산이 거절한 것은 다시 할 수 있다", async () => {
    const run = vi.fn()
      .mockRejectedValueOnce(new Error("편집기 오류"))
      .mockResolvedValueOnce({ output: "찾지 못함", summary: "x", isError: true })
      .mockResolvedValue({ output: "{\"replaced\":2}", summary: "바꿈", mutated: true });
    step.mockReset()
      .mockResolvedValueOnce({ text: "", redacted: 0, calls: [all("1")] })
      .mockResolvedValueOnce({ text: "", redacted: 0, calls: [all("2")] })
      .mockResolvedValueOnce({ text: "", redacted: 0, calls: [{ id: "3", name: "replace_text", input: { find: "가", replace: "나", all: true } }] })
      .mockResolvedValueOnce({ text: "", redacted: 0, calls: [{ id: "4", name: "replace_text", input: { find: "가", replace: "나", all: true } }] })
      .mockResolvedValue({ text: "끝", redacted: 0, calls: [] });
    await runAgent({ skill: plain(run), events: [], request: "바꿔", signal: new AbortController().signal, hooks: hooks() });
    expect(run.mock.calls.map(([c]) => c.id)).toEqual(["1", "3", "4"]);
  });
});

describe("L4: 활동 줄은 찾을 글·바꿀 글의 앞 몇 자만", () => {
  it("긴 찾을 글·바꿀 글은 잘라 보인다", async () => {
    const bridge = new Proxy({} as AgentBridge, { get: (_t, m: string) => async () => (m === "find" ? { count: 1, matches: [] } : { replaced: 1 }) });
    const { skill } = createHwpSkill({ bridge });
    const long = "가온시 디지털 행정 혁신 추진계획의 세부 과제와 일정을 아래와 같이 정리한다".repeat(20);
    const f = await skill.executeTool({ id: "1", name: "find_text", input: { text: long } });
    const r = await skill.executeTool({ id: "2", name: "replace_text", input: { find: long, replace: `${long} 수정` } });
    expect(f.summary.length).toBeLessThan(40);
    expect(r.summary.length).toBeLessThan(60);
    expect(r.summary).toBe('"가온시 디지털 행정 혁신…" → "가온시 디지털 행정 혁신…" · 1곳');
    expect((await skill.executeTool({ id: "3", name: "replace_text", input: { find: "금번", replace: "이번" } })).summary).toBe('"금번" → "이번" · 1곳');
  });
});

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
