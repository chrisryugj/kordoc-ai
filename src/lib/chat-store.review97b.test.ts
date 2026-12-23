/** 97차 2회: AI 대화 목록(kordoc-chats)이 깨지면(JSON 아님·배열 아님·줄 꼴 틀림) 대화 목록이 비어 보이고,
 *  그 뒤 모든 대화가 저장되지 않았다("대화를 저장하지 못했습니다 … 요청을 줄이거나 저장 공간을 확보하세요": 그렇게 해도 그대로다).
 *  목록에 줄이 없어 지울 수도 없으니 앱을 다시 깔 때까지 대화가 하나도 남지 않고, 남아 있는 본문은 저장소만 차지했다.
 *  깨진 목록은 옮겨 두고(kordoc-chats.broken), 살릴 수 있는 줄과 남아 있는 본문으로 목록을 다시 세워 이어 쓴다 */
import { beforeEach, describe, expect, it } from "vitest";
import { deleteChat, loadChat, loadChats, renameChat, saveChat } from "./chat-store";

const mem = new Map<string, string>();
let cap = Infinity;
Object.defineProperty(globalThis, "localStorage", {
  configurable: true,
  value: {
    get length() { return mem.size; },
    key: (i: number) => [...mem.keys()][i] ?? null,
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

const turn = (request: string, startedAt: number) => ({ request, steps: [], text: "답", files: [], saved: 0, state: "done" as const, startedAt });
const body = (request: string, at: number) => ({ paths: [], turns: [turn(request, at)], events: [] });
/** 대화 둘을 저장해 둔 PC */
const seed = () => {
  saveChat({ id: "a", title: "회신 초안", createdAt: 100, updatedAt: 100 }, body("회신 초안 써 줘", 100));
  saveChat({ id: "b", title: "예산 정리", createdAt: 200, updatedAt: 200 }, body("예산을 표로 정리해 줘", 200));
};

describe("깨진 대화 목록", () => {
  beforeEach(() => { mem.clear(); cap = Infinity; });

  it.each([
    ["JSON 아님(잘림)", '[{"id":"a","title":"회신'],
    ["배열 아님", '{"a":{"id":"a"}}'],
    ["빈 글", ""],
  ])("%s: 깨진 목록을 옮겨 두고 본문으로 목록을 다시 세워, 새 대화도 저장된다", (_name, raw) => {
    seed();
    mem.set("kordoc-chats", raw);
    // 앞 대화가 목록에 다시 보인다 (제목은 첫 요청으로, 차례는 요청 시각으로)
    expect(loadChats().map((c) => [c.id, c.title])).toEqual([["b", "예산을 표로 정리해 줘"], ["a", "회신 초안 써 줘"]]);
    expect(saveChat({ id: "c", title: "민원 답변", createdAt: 300, updatedAt: 300 }, body("민원 답변 써 줘", 300))).toBe(true);
    expect(loadChats().map((c) => c.id)).toEqual(["c", "b", "a"]);
    expect(loadChat("c")!.turns[0].request).toBe("민원 답변 써 줘");
    expect(mem.get("kordoc-chats.broken")).toBe(raw);
    // 다음에 읽을 때는 고친 목록이다
    expect(JSON.parse(mem.get("kordoc-chats")!).length).toBe(3);
  });

  it("줄 꼴이 틀린 목록: 쓸 수 있는 줄은 그대로 두고 틀린 줄만 고치거나 버린다", () => {
    seed();
    mem.set("kordoc-chats", JSON.stringify([{ id: "b", title: "내가 바꾼 이름", createdAt: 200, updatedAt: 200, from: "card" }, null, { id: 7, title: "번호" }, { id: "a", title: { x: 1 }, updatedAt: "어제" }]));
    const list = loadChats();
    expect(list.map((c) => [c.id, c.title, c.updatedAt])).toEqual([["b", "내가 바꾼 이름", 200], ["a", "회신 초안 써 줘", 100]]);
    expect(list[0].from).toBe("card");
    expect(saveChat({ id: "c", title: "민원 답변", createdAt: 300, updatedAt: 300 }, body("민원 답변 써 줘", 300))).toBe(true);
    expect(loadChats().map((c) => c.id)).toEqual(["c", "b", "a"]);
  });

  it("깨진 목록에서도 이름 바꾸기·지우기가 다른 대화를 목록에서 떨어뜨리지 않는다", () => {
    seed();
    mem.set("kordoc-chats", "[");
    renameChat("a", "회신");
    expect(loadChats().map((c) => [c.id, c.title])).toEqual([["b", "예산을 표로 정리해 줘"], ["a", "회신"]]);
    mem.set("kordoc-chats", "[");
    deleteChat("b");
    expect(loadChats().map((c) => c.id)).toEqual(["a"]);
    expect(loadChat("b")).toBeNull();
  });

  it("읽지 못하는 본문은 목록에 넣지 않고 지우지도 않는다", () => {
    seed();
    mem.set("kordoc-chat:x", "{잘린 본문");
    mem.set("kordoc-chats", "[");
    expect(loadChats().map((c) => c.id)).toEqual(["b", "a"]);
    expect(mem.get("kordoc-chat:x")).toBe("{잘린 본문");
  });
});

describe("저장 공간이 찼을 때", () => {
  beforeEach(() => { mem.clear(); cap = Infinity; });

  it("오래된 대화를 지우면 다시 저장된다 (안내의 할 일)", () => {
    const big = (at: number) => ({ paths: [], turns: [{ ...turn("일", at), text: "가".repeat(3_000) }], events: [] });
    saveChat({ id: "a", title: "가", createdAt: 1, updatedAt: 1 }, big(1));
    saveChat({ id: "b", title: "나", createdAt: 2, updatedAt: 2 }, big(2));
    cap = 8_000;
    expect(saveChat({ id: "c", title: "다", createdAt: 3, updatedAt: 3 }, big(3))).toBe(false);
    deleteChat("a");
    expect(saveChat({ id: "c", title: "다", createdAt: 3, updatedAt: 3 }, big(3))).toBe(true);
    expect(loadChats().map((c) => c.id)).toEqual(["c", "b"]);
  });
});
