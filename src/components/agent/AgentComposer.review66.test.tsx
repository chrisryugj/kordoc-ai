/** 66차: 작업 AI 가 일하는 중 입력 칸에서 Esc 를 누르면 멈춘다 (일하지 않을 때 Esc 는 아무것도 하지 않는다) */
import { hasDom } from "../../test/dom";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it, vi } from "vitest";

vi.mock("../../state/app", () => ({ useApp: () => ({ ai: { configured: true, provider: "openai", is_cloud: false }, registerDrop: () => () => {}, dragTarget: null, toast: vi.fn(), openSettings: vi.fn() }) }));
vi.mock("../common/file-menu", () => ({ useFileMenu: () => ({ open: () => {} }) }));
const { AgentComposer } = await import("./AgentComposer");

describe.skipIf(!hasDom)("Esc 로 멈추기", () => {
  it.each([[true, 1], [false, 0]])("일하는 중=%s 이면 멈추기 %i번", async (busy, times) => {
    const onStop = vi.fn();
    const box = document.body.appendChild(document.createElement("div"));
    const root = createRoot(box);
    await act(async () => root.render(<AgentComposer paths={[]} onPaths={() => {}} onSend={() => {}} onStop={onStop} busy={busy} />));
    const ta = box.querySelector("textarea")!;
    await act(async () => { ta.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); });
    expect(onStop).toHaveBeenCalledTimes(times);
    act(() => root.unmount());
    box.remove();
  });
});
