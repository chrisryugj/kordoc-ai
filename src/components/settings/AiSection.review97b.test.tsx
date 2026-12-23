/** 97차 2회 검증: 1회차의 "빈칸뿐인 키 칸은 넣지 않은 것"이 저장된 키를 지우거나, 지우기를 막지 않는지.
 *  저장한 뒤 칸을 다듬은 값으로 맞출 때 저장을 기다리는 사이 다른 칸에 넣은 글을 덮지 않는지 */
import { hasDom } from "../../test/dom";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

const slot = { base_url: "", api_key: "", model: "", vision_model: "" };
const ai = {
  provider: "openai", allow_subscription: false, redact_before_cloud: true, timeout_ms: 120000,
  openai: { ...slot, base_url: "http://10.0.0.5:8000/v1", model: "gemma4", api_key: "sk-…1234" },
  local: { ...slot }, gemini: { ...slot }, anthropic: { ...slot },
  embedded: { model_path: "", context_size: 4096, gpu: "auto" },
};
let release: (() => void) | null = null;
const app = {
  settings: { ai, privacy: { offline: false }, policy: { locked: [] } },
  ai: { configured: true, provider: "openai", model: "gemma4" },
  uiMode: "full", toast: () => {},
  saveSettings: vi.fn(async (_patch: { ai: typeof ai }) => { if (release === null) return app.settings; await new Promise<void>((r) => { release = r; }); return app.settings; }),
};
vi.mock("../../state/app", () => ({ useApp: () => app }));
vi.mock("../../lib/rpc", () => ({ rpc: vi.fn(async () => ({})), errorText: String, isAbort: () => false }));
const stub = () => () => null;
vi.mock("./EmbeddedModels", () => ({ EmbeddedModels: stub() }));
vi.mock("./LocalServerPanel", () => ({ LocalServerPanel: stub() }));
vi.mock("./SubscriptionPanel", () => ({ SubscriptionPanel: stub(), subSlot: () => "claude_code" }));
const { AiSection } = await import("./AiSection");

let root: Root | null = null;
afterEach(() => { act(() => root?.unmount()); root = null; document.body.innerHTML = ""; app.saveSettings.mockClear(); release = null; });
const show = async () => {
  root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () => root!.render(<AiSection />));
};
const type = async (el: HTMLInputElement, value: string) => {
  const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
  await act(async () => { set.call(el, value); el.dispatchEvent(new Event("input", { bubbles: true })); });
};
const button = (text: string) => [...document.querySelectorAll("button")].find((b) => b.textContent?.trim() === text)!;
const inputs = () => [...document.querySelectorAll<HTMLInputElement>("input.kd-input")];
const sent = () => app.saveSettings.mock.calls[0][0].ai.openai;

describe.skipIf(!hasDom)("AI 연결의 키 칸", () => {
  it("빈칸만 넣고 저장하면 저장된 키를 그대로 둔다 (가린 값을 다시 보내 엔진이 버린다)", async () => {
    await show();
    await type(inputs()[1], "   ");
    await act(async () => { button("저장").click(); });
    expect(sent().api_key).toBe("sk-…1234");
    expect(inputs()[1].value).toBe("");
    expect(document.body.textContent).not.toContain("저장 안 함");
  });

  it("저장된 키 지우기를 누르고 저장하면 빈 값을 보낸다 (그 뒤 빈칸을 넣어도)", async () => {
    await show();
    await act(async () => { button("저장된 키 지우기").click(); });
    await type(inputs()[1], "  ");
    await act(async () => { button("저장").click(); });
    expect(sent().api_key).toBe("");
  });

  it("새 키의 앞뒤 빈칸은 떼고 보낸다", async () => {
    await show();
    await type(inputs()[1], " sk-new-가온 \n");
    await act(async () => { button("저장").click(); });
    expect(sent().api_key).toBe("sk-new-가온");
  });

  it("저장을 기다리는 사이 다른 칸에 넣은 글은 남는다", async () => {
    release = () => {};
    await show();
    await type(inputs()[0], "http://10.0.0.5:8000/v1 ");
    await act(async () => { button("저장").click(); });
    await type(inputs()[2], "gemma4:12b");
    await act(async () => { release!(); await new Promise((r) => setTimeout(r, 5)); });
    expect(inputs()[0].value).toBe("http://10.0.0.5:8000/v1");
    expect(inputs()[2].value).toBe("gemma4:12b");
  });
});
