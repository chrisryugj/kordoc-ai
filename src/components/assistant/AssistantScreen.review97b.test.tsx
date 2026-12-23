/** 97차 2회: 글 다듬기의 "복사"는 복사에 실패해도(클립보드를 다른 프로그램이 쥐고 있거나 권한이 막힘) 아무 알림이 없었다.
 *  단추를 눌렀는데 아무 일도 없어 복사된 줄 알고 붙여 넣으면 앞서 복사한 다른 글이 들어간다. 문서 요약의 복사는 알린다 */
import { hasDom } from "../../test/dom";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

const toast = vi.fn();
const app = {
  docs: [], dragTarget: null, assistantIntent: { nonce: 1, value: { paths: [], tab: "rewrite", text: "참석 여부를 알려주시기 바랍니다." } },
  ai: { configured: true, provider: "openai", is_cloud: false }, settings: { ai: { redact_before_cloud: true } },
  registerDrop: () => () => {}, toast, openSettings: () => {}, openDocs: () => {}, startCreate: () => {}, go: () => {},
};
vi.mock("../../state/app", () => ({ useApp: () => app }));
vi.mock("../common/file-menu", () => ({ useFileMenu: () => ({ open: () => {} }) }));
vi.mock("../../lib/rpc", () => ({ rpc: vi.fn(async () => ({ text: "참석 여부를 알려 주시기 바랍니다.", redacted: 0 })), errorText: String, isAbort: () => false }));
vi.mock("../../lib/native", () => ({ pickFiles: vi.fn(async () => []) }));
const { AssistantScreen } = await import("./AssistantScreen");

let root: Root | null = null;
afterEach(() => { act(() => root?.unmount()); root = null; document.body.innerHTML = ""; toast.mockClear(); });
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 10)); });
const press = async (text: string) => {
  await act(async () => [...document.querySelectorAll(".kd-rewrite button")].find((b) => b.textContent?.trim() === text)!.dispatchEvent(new MouseEvent("click", { bubbles: true })));
  await settle();
};
const clipboard = (writeText: (t: string) => Promise<void>) => Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });

describe.skipIf(!hasDom)("글 다듬기: 다듬은 글 복사", () => {
  const rewritten = async () => {
    root = createRoot(document.body.appendChild(document.createElement("div")));
    await act(async () => root!.render(<AssistantScreen active />));
    await press("다듬기");
    expect(document.body.textContent).toContain("알려 주시기 바랍니다.");
  };

  it("복사하지 못하면 알린다", async () => {
    clipboard(() => Promise.reject(new Error("NotAllowedError")));
    await rewritten();
    await press("복사");
    expect(toast).toHaveBeenCalledWith("복사하지 못했습니다. 글을 직접 골라 복사하세요.", "error");
  });

  it("복사했으면 그렇게 알린다", async () => {
    const copied: string[] = [];
    clipboard(async (t) => { copied.push(t); });
    await rewritten();
    await press("복사");
    expect(copied).toEqual(["참석 여부를 알려 주시기 바랍니다."]);
    expect(toast).toHaveBeenCalledWith("복사했습니다", "success");
  });
});
