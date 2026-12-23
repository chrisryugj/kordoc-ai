import { describe, expect, it, vi } from "vitest";
import { traceKeys, wipeTraces } from "./wipe";

vi.mock("./rpc", () => ({
  rpc: async () => ({ removed: 2, skipped: 1 }),
  isTauri: true,
  invokeCmd: async () => { throw Error("편집기 저장소 오류"); },
}));

it("일부 저장소를 지우지 못해도 다른 항목을 처리하고 실패 수를 알린다", async () => {
  const keys = ["kordoc-chats", "kordoc-recent", "kordoc-theme"];
  const removeItem = vi.fn((key: string) => { if (key === keys[0]) throw Error("권한 없음"); });
  vi.stubGlobal("localStorage", { length: 3, key: (i: number) => keys[i], removeItem });
  try {
    expect(await wipeTraces()).toEqual({ removed: 2, skipped: 3 });
    expect(removeItem.mock.calls).toEqual([["kordoc-chats"], ["kordoc-recent"]]);
  } finally { vi.unstubAllGlobals(); }
});

describe("traceKeys", () => {
  it("대화·최근 문서만 고르고 화면 설정·내 지시문은 남긴다", () => {
    const keys = ["kordoc-chats", "kordoc-chat:abc", "kordoc-recent", "kordoc-theme", "kordoc-my-prompts", "kordoc-first-run-done", "kordoc-chat", "kordoc-zoom"];
    expect(traceKeys(keys)).toEqual(["kordoc-chats", "kordoc-chat:abc", "kordoc-recent"]);
    // 깨져서 옮겨 둔 대화 목록에도 대화 제목이 들어 있다
    expect(traceKeys(["kordoc-chats.broken", "kordoc-theme"])).toEqual(["kordoc-chats.broken"]);
  });
});
