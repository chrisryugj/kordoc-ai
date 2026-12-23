/** 큰 문서 알림: 무거운 일을 시작할 때 문서마다 한 번, 엔진 호출의 공용 길(rpc)에서 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const calls: Array<{ method: string; params: Record<string, unknown> }> = [];
let heavy = new Set<string>();
let weighFails = false;
let slowWeigh: Promise<unknown> | null = null;
vi.mock("./mock-sidecar", () => ({
  mockCall: async (method: string, params: Record<string, unknown>) => {
    calls.push({ method, params });
    if (method === "doc_weight") {
      if (weighFails) throw new Error("문서 엔진이 멈췄습니다");
      if (slowWeigh) { const p = slowWeigh; slowWeigh = null; return p; }
      return { heavy: heavy.has(String(params.path)) };
    }
    return {};
  },
}));

import { callRaw, rpc } from "./rpc";
import { forgetHeavyDocs, heavyDocText, onHeavyDoc } from "./heavy-doc";
import { BANNED_TERMS } from "./terms";

const BIG = "/문서/2만 행 명부.hwpx";
const SMALL = "/문서/한 쪽 공문.hwpx";
const tick = () => new Promise((r) => setTimeout(r, 0));
const weighed = () => calls.filter((c) => c.method === "doc_weight").map((c) => c.params.path);

describe("큰 문서 알림", () => {
  let told: string[] = [];
  let off = () => {};
  beforeEach(() => {
    calls.length = 0;
    told = [];
    heavy = new Set([BIG]);
    weighFails = false;
    slowWeigh = null;
    forgetHeavyDocs();
    off = onHeavyDoc((m) => told.push(m));
  });
  afterEach(() => off());

  it("큰 문서로 무거운 일을 시작하면 한 번 알리고, 일은 기다리지 않고 그대로 시작한다", async () => {
    await rpc("precheck", { path: BIG });
    await tick();
    expect(calls.map((c) => c.method).sort()).toEqual(["doc_weight", "precheck"]);
    expect(told).toEqual([heavyDocText(BIG)]);
    expect(told[0]).toBe("2만 행 명부.hwpx: 이 문서는 표나 글이 아주 많아 처리에 메모리를 많이 씁니다. 다른 프로그램을 닫고 진행하세요.");
  });

  it("같은 문서에는 되풀이해 알리지 않는다 (다른 기능으로 시작해도, 엔진에 다시 묻지도 않는다)", async () => {
    await rpc("doc_info", { path: BIG });
    await tick();
    await rpc("lint", { path: BIG, numbers: true });
    await rpc("find_pages", { path: BIG, texts: ["가"] });
    await rpc("preview_open", { path: BIG });
    await tick();
    expect(told.length).toBe(1);
    expect(weighed()).toEqual([BIG]);
  });

  it("양식 채우기·눌러 고치기처럼 계약 밖 호출(callRaw, input_path)도 같은 길에서 알린다", async () => {
    await callRaw("form_schema", { input_path: BIG, include_doc: true });
    await callRaw("edit_open", { input_path: BIG });
    await tick();
    expect(told).toEqual([heavyDocText(BIG)]);
  });

  it("보통 문서는 알리지 않고, 그 문서가 뒤에 커지면 그때 알린다", async () => {
    await rpc("precheck", { path: SMALL });
    await tick();
    expect(told).toEqual([]);
    heavy.add(SMALL);
    await rpc("precheck", { path: SMALL });
    await tick();
    expect(told).toEqual([heavyDocText(SMALL)]);
  });

  it("문서를 통째로 읽지 않는 호출과 경로 없는 호출에는 묻지 않는다", async () => {
    await rpc("reveal_file", { path: BIG });
    await rpc("lint", { text: "붙여 넣은 글" });
    await rpc("preview_open", { data_b64: "AAAA" });
    await tick();
    expect(weighed()).toEqual([]);
    expect(told).toEqual([]);
  });

  it("표지를 묻다 실패해도 일은 그대로 되고, 다음 시작 때 다시 묻는다", async () => {
    weighFails = true;
    await expect(rpc("precheck", { path: BIG })).resolves.toEqual({});
    await tick();
    expect(told).toEqual([]);
    weighFails = false;
    await rpc("precheck", { path: BIG });
    await tick();
    expect(told.length).toBe(1);
  });

  it("알림을 보일 곳이 없으면(뗀 뒤) 엔진에 묻지 않는다", async () => {
    off();
    await rpc("precheck", { path: BIG });
    await tick();
    expect(weighed()).toEqual([]);
  });

  it("표지 답이 늦어도(네트워크 드라이브·바쁜 엔진) 원래 호출은 기다리지 않고 바로 가고 끝난다", async () => {
    let answer: (v: unknown) => void = () => {};
    slowWeigh = new Promise((r) => { answer = r; });
    await expect(rpc("precheck", { path: BIG })).resolves.toEqual({});
    await rpc("lint", { path: BIG });
    await tick();
    // 표지는 아직 안 왔다: 일 둘은 이미 끝났고, 같은 문서를 묻는 중에는 다시 묻지 않는다
    expect(calls.map((c) => c.method)).toEqual(["doc_weight", "precheck", "lint"]);
    expect(told).toEqual([]);
    answer({ heavy: true });
    await tick();
    expect(told).toEqual([heavyDocText(BIG)]);
  });

  it("여러 문서를 잇달아 시작하면 문서마다 한 번씩만 묻고, 큰 문서만 알린다 (보통 문서는 기억에 남기지 않는다)", async () => {
    const many = Array.from({ length: 600 }, (_, i) => `/문서/묶음/공문 ${i}.hwpx`);
    heavy = new Set([many[7], many[300]]);
    for (const p of many) await rpc("template_add", { path: p });
    await tick();
    expect(weighed().length).toBe(600);
    expect(told).toEqual([heavyDocText(many[7]), heavyDocText(many[300])]);
    // 폴더·그림·PDF 경로도 문서 엔진이 아니라고 답할 뿐이다 (알리지 않는다)
    await rpc("doc_info", { path: "/문서/스캔.pdf" });
    await rpc("doc_info", { path: "/문서/사진.png" });
    await tick();
    expect(told.length).toBe(2);
    // 큰 문서 둘만 기억한다: 다시 시작하면 그 둘은 묻지 않고 나머지는 다시 본다(그사이 한글에서 고쳐 커질 수 있다)
    calls.length = 0;
    for (const p of many) await rpc("template_add", { path: p });
    await tick();
    expect(weighed().length).toBe(598);
    expect(told.length).toBe(2);
  });

  it("안내 종류로 알린다 (실패가 아니다. 60자 넘는 문장이라 Toast 가 글 길이만큼 오래 보인다)", async () => {
    const kinds: string[] = [];
    off();
    off = onHeavyDoc((_m, type) => kinds.push(type));
    await rpc("precheck", { path: BIG });
    await tick();
    expect(kinds).toEqual(["info"]);
    expect(heavyDocText(BIG).length).toBeGreaterThan(60);
  });

  it("알림 글은 화면 말 사전을 지킨다", () => {
    for (const t of BANNED_TERMS) expect(t.word.test(heavyDocText(BIG))).toBe(false);
  });
});
