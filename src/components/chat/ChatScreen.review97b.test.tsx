/** 97차 2회 접근성: AI 대화 목록에서 키보드로 휴지통을 누르면 줄이 "이 대화를 지울까요?"로 바뀌며 누른 단추가 사라져
 *  초점이 본문(body)으로 빠졌다. 확인 단추까지 Tab 으로 화면 처음부터 다시 가야 했고, 취소해도·지워도 초점은 본문이었다.
 *  묻는 줄이 뜨면 취소로, 취소하면 휴지통으로, 지우면 그 자리에 온 대화(없으면 새 대화)로 옮긴다 */
import { hasDom, focusName } from "../../test/dom";
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("../../state/app", () => ({ useApp: () => ({ ready: true, workIntent: null, askAbout: () => {}, ai: { configured: true }, go: () => {}, openSettings: () => {} }) }));
const NOW = Date.now();
const CHATS = ["회신 초안", "예산 정리", "민원 답변"].map((title, i) => ({ id: `c${i}`, title, updatedAt: NOW - i * 1000, paths: [] }));
vi.mock("../../state/chats", () => ({
  useChats: () => {
    const [chats, setChats] = useState(CHATS);
    return { chats, chatId: "c0", runningId: null, title: null, turns: [], paths: [], busy: false, elsewhere: false,
      newChat: () => {}, openChat: () => {}, rename: () => {}, remove: (id: string) => setChats((c) => c.filter((x) => x.id !== id)), setPaths: () => {}, send: () => {}, stop: () => {} };
  },
}));
vi.mock("../../lib/rpc", () => ({ rpc: vi.fn(async () => ({ scenarios: [] })), errorText: String, isAbort: () => false }));
vi.mock("../agent/AgentComposer", () => ({ AgentComposer: () => null }));
vi.mock("../agent/AgentRun", () => ({ AgentRun: () => null }));
const { ChatScreen } = await import("./ChatScreen");

let root: Root | null = null;
afterEach(() => { act(() => root?.unmount()); root = null; document.body.innerHTML = ""; });
const show = async () => {
  root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () => root!.render(<ChatScreen active />));
};
const press = async (label: string) => {
  const b = document.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!;
  b.focus();
  await act(async () => b.click());
};

describe.skipIf(!hasDom)("대화 지우기의 초점", () => {
  it("휴지통을 누르면 묻는 줄의 취소로, 취소하면 다시 휴지통으로", async () => {
    await show();
    await press("예산 정리 지우기");
    expect(document.body.textContent).toContain("이 대화를 지울까요?");
    expect(focusName()).toBe("취소");
    await press("취소");
    expect(focusName()).toBe("예산 정리 지우기");
  });

  it("지우면 그 자리에 온 대화 → 마지막이면 앞 대화 → 다 지우면 새 대화", async () => {
    await show();
    await press("예산 정리 지우기");
    await press("지우기");
    expect(focusName()).toBe("민원 답변 지우기");
    await press("민원 답변 지우기");
    await press("지우기");
    expect(focusName()).toBe("회신 초안 지우기");
    await press("회신 초안 지우기");
    await press("지우기");
    expect(focusName()).toBe("새 대화");
  });
});
