import { beforeEach, describe, expect, it } from "vitest";
import { chatIdOf, deleteChat, loadChat, loadChats, saveChat } from "./chat-store";

const mem = new Map<string, string>();
/** 저장소 크기 상한 (글자 수): 넘으면 실제 저장소처럼 쓰기가 던진다 */
let cap = Infinity;
Object.defineProperty(globalThis, "localStorage", {
  configurable: true,
  value: {
    getItem: (k: string) => mem.get(k) ?? null,
    setItem: (k: string, v: string) => {
      let size = String(v).length;
      for (const [key, val] of mem) if (key !== k) size += val.length;
      if (size > cap) throw new Error("QuotaExceededError");
      mem.set(k, String(v));
    },
    removeItem: (k: string) => void mem.delete(k),
  },
});

const turn = (startedAt: number) => ({ request: "일", steps: [], text: "", files: [], saved: 0, state: "running" as const, startedAt });

describe("chat-store", () => {
  beforeEach(() => mem.clear());

  it("본문 키에서 대화 id", () => {
    expect(chatIdOf("kordoc-chat:abc")).toBe("abc");
    expect(chatIdOf("kordoc-chats")).toBeNull();
    expect(chatIdOf(null)).toBeNull();
  });

  it("앱이 꺼질 때 돌던 요청은 멈춤, 이 창이 뜬 뒤 다른 창에서 시작한 요청은 그대로", () => {
    saveChat({ id: "a", title: "가", createdAt: 1, updatedAt: 1 }, { paths: [], turns: [turn(100), turn(200)], events: [] });
    expect(loadChat("a")!.turns.map((t) => t.state)).toEqual(["stopped", "stopped"]);
    expect(loadChat("a", 150)!.turns.map((t) => t.state)).toEqual(["stopped", "running"]);
  });

  it("지우면 목록과 본문이 함께 빠진다", () => {
    saveChat({ id: "a", title: "가", createdAt: 1, updatedAt: 1 }, { paths: [], turns: [], events: [] });
    deleteChat("a");
    expect(loadChats()).toEqual([]);
    expect(loadChat("a")).toBeNull();
  });

  it("저장소가 가득 차면 오래된 대화와 목록을 보존하고 실패를 알린다", () => {
    const big = (startedAt: number) => ({ ...turn(startedAt), text: "가".repeat(3_000) });
    expect(saveChat({ id: "a", title: "가", createdAt: 1, updatedAt: 1 }, { paths: [], turns: [big(1)], events: [] })).toBe(true);
    expect(saveChat({ id: "b", title: "나", createdAt: 2, updatedAt: 2 }, { paths: [], turns: [big(2)], events: [] })).toBe(true);
    cap = 8_000;
    try {
      expect(saveChat({ id: "c", title: "다", createdAt: 3, updatedAt: 3 }, { paths: [], turns: [big(3)], events: [] })).toBe(false);
    } finally { cap = Infinity; }
    expect(loadChats().map((c) => c.id)).toEqual(["b", "a"]);
    expect(loadChat("a")).not.toBeNull();
    expect(loadChat("c")).toBeNull();
  });

  it("목록을 읽지 못하면 깨진 목록을 옮겨 두고 저장한다 (읽지 못하는 다른 본문은 건드리지 않는다)", () => {
    // 97차 2회: 예전에는 아무것도 쓰지 않고 실패했다. 그러면 그 뒤 어떤 대화도 저장되지 않는다 (chat-store.review97b)
    mem.set("kordoc-chats", "[");
    mem.set("kordoc-chat:z", "이전 대화");
    expect(saveChat({ id: "a", title: "가", createdAt: 1, updatedAt: 2 }, { paths: [], turns: [turn(1)], events: [] })).toBe(true);
    expect(mem.get("kordoc-chats.broken")).toBe("[");
    expect(mem.get("kordoc-chat:z")).toBe("이전 대화");
    expect(loadChats().map((c) => c.id)).toEqual(["a"]);
  });

  it("한 요청만으로 크기를 넘겨도 기존 네 대화와 목록을 지우지 않는다", () => {
    const save = (id: string, request: string) => saveChat({ id, title: id, createdAt: 1, updatedAt: 1 }, { paths: [], turns: [{ ...turn(1), request }], events: [] });
    for (const id of ["a", "b", "c", "d"]) save(id, "글");
    const before = new Map(mem);
    expect(save("e", "글".repeat(5_000_001))).toBe(false);
    expect(mem).toEqual(before);
    // 본문은 들어가나 목록 갱신이 안 되는 경우도 이전 본문을 보존한다
    cap = [...mem.values()].reduce((n, s) => n + s.length, 0);
    try {
      expect(saveChat({ id: "b", title: "긴 이름", createdAt: 1, updatedAt: 2 }, { paths: [], turns: [{ ...turn(1), request: "값" }], events: [] })).toBe(false);
      expect(mem).toEqual(before);
    } finally { cap = Infinity; }
  });
});

describe("대화 크기 상한 (fitBody)", () => {
  const turn = (i: number, text = "답") => ({ request: `요청 ${i}`, steps: [], text, files: [], saved: 0, state: "done" as const, startedAt: i });
  it("요청은 최근 MAX_TURNS 개만, 아주 긴 답은 앞부분만", async () => {
    const { fitBody, MAX_TURNS } = await import("./chat-store");
    const body = { paths: [], events: [], turns: Array.from({ length: MAX_TURNS + 15 }, (_, i) => turn(i, i === MAX_TURNS + 14 ? "가".repeat(30_000) : "답")) };
    const out = fitBody(body);
    expect(out.turns.length).toBe(MAX_TURNS);
    expect(out.turns[0].request).toBe("요청 15");
    expect(out.turns.at(-1)!.text.length).toBeLessThan(21_000);
  });
  it("전체가 너무 크면 오래된 요청부터 덜어 내되 마지막 요청은 남긴다", async () => {
    const { fitBody } = await import("./chat-store");
    const body = { paths: [], events: [], turns: Array.from({ length: 50 }, (_, i) => turn(i, "나".repeat(19_000))) };
    const out = fitBody(body);
    expect(JSON.stringify(out).length).toBeLessThanOrEqual(600_000);
    expect(out.turns.at(-1)!.request).toBe("요청 49");
  });
  it("큰 문서를 읽은 도구 결과는 저장본에서만 줄이고, 화면에 보이는 요청은 그대로 둔다", async () => {
    const { fitBody } = await import("./chat-store");
    const big = "문".repeat(500_000);
    const events = [
      { role: "user" as const, text: "이 문서 요약해 줘", context: "붙인 문서 목록" },
      { role: "assistant" as const, text: "", calls: [{ id: "1", name: "read_document", input: {} }] },
      { role: "tool" as const, results: [{ id: "1", name: "read_document", output: big }] },
      { role: "assistant" as const, text: "요약입니다", calls: [] },
    ];
    const body = { paths: [], events, turns: Array.from({ length: 30 }, (_, i) => turn(i, "다".repeat(5_000))) };
    const out = fitBody(body);
    expect(out.turns).toHaveLength(30);
    expect(JSON.stringify(out).length).toBeLessThan(600_000);
    const kept = out.events.find((e) => e.role === "tool");
    expect(kept && "results" in kept && kept.results[0].output.length).toBeLessThan(4_100);
    // 도는 중인 대화(메모리)는 건드리지 않는다
    expect(events[2].results![0].output.length).toBe(500_000);
    expect(events[0].context).toBe("붙인 문서 목록");
  });
});
