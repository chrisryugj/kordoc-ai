/** 97차: AI 연결의 주소·모델 이름·키는 다른 곳에서 복사해 붙여 넣는 값이라 끝에 빈칸이 딸려 오기 쉽다.
 *  그대로 저장하면 "http://10.0.0.5:8000/v1 " 뒤에 "/chat/completions" 가 붙어 없는 주소(/v1%20/…)를 부르고,
 *  "gemma4 " 는 서버에 없는 모델이다. 칸에서는 끝 빈칸이 보이지 않아 "주소·키·모델 이름을 확인하세요"를 봐도 고칠 곳을 모른다 */
import { hasDom } from "../../test/dom";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

const slot = { base_url: "", api_key: "", model: "", vision_model: "" };
const ai = {
  provider: "openai", allow_subscription: false, redact_before_cloud: true, timeout_ms: 120000,
  openai: { ...slot, base_url: "http://10.0.0.5:8000/v1", model: "gemma4" },
  local: { ...slot }, gemini: { ...slot }, anthropic: { ...slot },
  embedded: { model_path: "", context_size: 4096, gpu: "auto" },
};
const app = {
  settings: { ai, privacy: { offline: false }, policy: { locked: [] } },
  ai: { configured: true, provider: "openai", model: "gemma4" },
  uiMode: "full", toast: () => {},
  saveSettings: vi.fn(async (_patch: { ai: typeof ai }) => app.settings),
};
vi.mock("../../state/app", () => ({ useApp: () => app }));
const rpc = vi.fn(async (method: string, _params: Record<string, unknown>) => (method === "ai_list_models" ? { models: ["gemma4"] } : {}));
vi.mock("../../lib/rpc", () => ({ rpc, errorText: (e: unknown) => String(e), isAbort: () => false }));
const stub = () => () => null;
vi.mock("./EmbeddedModels", () => ({ EmbeddedModels: stub() }));
vi.mock("./LocalServerPanel", () => ({ LocalServerPanel: stub() }));
vi.mock("./SubscriptionPanel", () => ({ SubscriptionPanel: stub(), subSlot: () => "claude_code" }));
const { AiSection } = await import("./AiSection");
const { tidyAi } = await import("./ai-tidy");

let root: Root | null = null;
afterEach(() => { act(() => root?.unmount()); root = null; document.body.innerHTML = ""; app.saveSettings.mockClear(); rpc.mockClear(); });

const show = async () => {
  root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () => root!.render(<AiSection />));
};
/** 칸에 글을 넣는다 (React 가 받는 input 이벤트로) */
const type = async (el: HTMLInputElement, value: string) => {
  const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
  await act(async () => { set.call(el, value); el.dispatchEvent(new Event("input", { bubbles: true })); });
};
const button = (text: string) => [...document.querySelectorAll("button")].find((b) => b.textContent?.trim() === text)!;
const inputs = () => [...document.querySelectorAll<HTMLInputElement>("input.kd-input")];

describe("붙여 넣은 값의 앞뒤 빈칸", () => {
  it("주소·모델·키의 앞뒤 빈칸을 떼고, 가운데 글자와 다른 칸은 그대로 둔다", () => {
    const out = tidyAi({ provider: "openai", timeout_ms: 1000, openai: { base_url: " http://10.0.0.5:8000/v1\t", api_key: " sk-가온 ", model: "gemma4 ", vision_model: "" }, embedded: { model_path: "C:/모델/가온 모델.gguf ", context_size: 4096 } });
    expect(out.openai).toEqual({ base_url: "http://10.0.0.5:8000/v1", api_key: "sk-가온", model: "gemma4", vision_model: "" });
    // 파일 경로는 손대지 않는다
    expect(out.embedded).toEqual({ model_path: "C:/모델/가온 모델.gguf ", context_size: 4096 });
    expect(out.provider).toBe("openai");
  });
});

describe.skipIf(!hasDom)("AI 연결: 끝에 빈칸이 딸려 온 주소·모델", () => {
  it("저장할 때 빈칸을 떼어 보낸다", async () => {
    await show();
    const [url, , model] = inputs();
    expect(url.value).toBe("http://10.0.0.5:8000/v1");
    await type(url, " http://10.0.0.9:8000/v1 ");
    await type(model, "gemma4:12b ");
    await act(async () => { button("저장").click(); });
    expect(app.saveSettings).toHaveBeenCalledTimes(1);
    const sent = app.saveSettings.mock.calls[0][0].ai;
    expect(sent.openai.base_url).toBe("http://10.0.0.9:8000/v1");
    expect(sent.openai.model).toBe("gemma4:12b");
  });

  it("끝 빈칸만 붙인 값은 저장한 값과 같아, 저장한 뒤 칸에서도 빈칸이 떨어지고 「저장 안 함」이 남지 않는다", async () => {
    await show();
    const [url] = inputs();
    await type(url, "http://10.0.0.5:8000/v1 ");
    expect(document.body.textContent).toContain("저장 안 함");
    await act(async () => { button("저장").click(); });
    expect(inputs()[0].value).toBe("http://10.0.0.5:8000/v1");
    expect(document.body.textContent).not.toContain("저장 안 함");
  });

  it("모델 불러오기도 빈칸을 뗀 주소로 묻고, 받은 목록을 그 칸에 보인다", async () => {
    await show();
    await type(inputs()[0], "http://10.0.0.5:8000/v1 ");
    await act(async () => { button("불러오기").click(); });
    expect(rpc).toHaveBeenCalledWith("ai_list_models", { base_url: "http://10.0.0.5:8000/v1" });
    expect(document.querySelector("select[aria-label='모델']")).not.toBeNull();
  });
});
