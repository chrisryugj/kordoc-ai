/** 97차: 첫 실행 마법사에 붙여 넣은 기관 AI 서버 주소·모델 끝의 빈칸이 그대로 저장돼 연결이 안 됐다
 *  ("…/v1 " 뒤에 "/chat/completions" 가 붙어 없는 주소가 된다. 칸에서는 끝 빈칸이 보이지 않는다) */
import { hasDom } from "../../test/dom";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

const settings = {
  privacy: { offline: false },
  org: { name: "", dept: "", position: "", person: "", phone: "", fax: "", email: "", address: "", homepage: "", approval_line: [], agency: "", seal_image: "", doc_number_prefix: "" },
  ai: {
    provider: "openai", openai: { base_url: "", api_key: "", model: "", vision_model: "" },
    local: { base_url: "http://127.0.0.1:11434/v1", api_key: "", model: "" }, gemini: { api_key: "", model: "" }, anthropic: { api_key: "", model: "" },
    embedded: { model_path: "", context_size: 4096, gpu: "auto" },
  },
  policy: { locked: [] },
};
const app = {
  settings, saveSettings: vi.fn(async (_patch: { ai?: { openai?: { base_url: string; model: string } } }) => settings),
  setFirstRun: () => {}, openSettings: () => {}, ready: true, uiMode: "easy", setUiMode: () => {}, toast: () => {},
};
vi.mock("../../state/app", () => ({ useApp: () => app }));
vi.mock("../../lib/rpc", () => ({ rpc: vi.fn(async () => ({ servers: [] })), invokeCmd: vi.fn(async () => null), errorText: String, isAbort: () => false }));
const { FirstRunWizard } = await import("./FirstRunWizard");

let root: Root | null = null;
afterEach(() => { act(() => root?.unmount()); root = null; document.body.innerHTML = ""; });

const type = async (el: HTMLInputElement, value: string) => {
  const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
  await act(async () => { set.call(el, value); el.dispatchEvent(new Event("input", { bubbles: true })); });
};
const button = (text: string) => [...document.querySelectorAll("button")].find((b) => b.textContent?.trim() === text)!;

describe.skipIf(!hasDom)("첫 실행 마법사: 붙여 넣은 주소·모델 끝의 빈칸", () => {
  it("빈칸을 떼고 저장한다", async () => {
    root = createRoot(document.body.appendChild(document.createElement("div")));
    await act(async () => root!.render(<FirstRunWizard />));
    await act(async () => button("다음").click());
    const url = [...document.querySelectorAll("input")].find((i) => i.placeholder.includes("ai.기관"))!;
    await type(url, "https://ai.gaon.example/v1 ");
    const model = [...document.querySelectorAll("input")].find((i) => i.placeholder.includes("모델 이름"))!;
    await type(model, " gaon-llm ");
    await act(async () => button("나중에 하기").click());
    expect(app.saveSettings).toHaveBeenCalledTimes(1);
    const sent = app.saveSettings.mock.calls[0][0].ai?.openai;
    expect(sent?.base_url).toBe("https://ai.gaon.example/v1");
    expect(sent?.model).toBe("gaon-llm");
  });
});
