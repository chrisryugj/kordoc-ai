/** 97차 2회: 1회차가 첫 실행 마법사의 "빈칸뿐인 API 키는 넣지 않은 것"으로 저장하게 했는데, 준비됐는지 보는 곳은 빈칸도 키로 쳤다.
 *  키 칸에 빈칸만 들어가면(암호 칸이라 점으로만 보인다) 마지막 단계가 "AI 바로 쓸 수 있음"이라 하고, 저장한 뒤에도
 *  키를 넣을 설정 화면으로 데려가지 않아 AI 가 왜 안 되는지 알 길이 없다 */
import { hasDom } from "../../test/dom";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

const settings = {
  privacy: { offline: false },
  org: { name: "", dept: "", position: "", person: "", phone: "", fax: "", email: "", address: "", homepage: "", approval_line: [], agency: "", seal_image: "", doc_number_prefix: "" },
  ai: {
    provider: "none", allow_subscription: false, openai: { base_url: "", api_key: "", model: "", vision_model: "" },
    local: { base_url: "http://127.0.0.1:11434/v1", api_key: "", model: "" }, gemini: { api_key: "", model: "" }, anthropic: { api_key: "", model: "" },
    embedded: { model_path: "", context_size: 4096, gpu: "auto" },
  },
  policy: { locked: [] },
};
const openSettings = vi.fn();
const app = {
  settings, saveSettings: vi.fn(async (_patch: { ai?: Record<string, { api_key?: string }> }) => settings),
  setFirstRun: () => {}, openSettings, ready: true, uiMode: "easy", setUiMode: () => {}, toast: () => {},
};
vi.mock("../../state/app", () => ({ useApp: () => app }));
vi.mock("../../lib/rpc", () => ({ rpc: vi.fn(async () => ({ servers: [] })), invokeCmd: vi.fn(async () => null), errorText: String, isAbort: () => false }));
const { FirstRunWizard } = await import("./FirstRunWizard");

let root: Root | null = null;
afterEach(() => { act(() => root?.unmount()); root = null; document.body.innerHTML = ""; app.saveSettings.mockClear(); openSettings.mockClear(); });
const type = async (el: HTMLInputElement, value: string) => {
  const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
  await act(async () => { set.call(el, value); el.dispatchEvent(new Event("input", { bubbles: true })); });
};
const press = async (text: string) => {
  const b = [...document.querySelectorAll("button")].find((x) => x.textContent?.trim().startsWith(text))!;
  await act(async () => { b.click(); await new Promise((r) => setTimeout(r, 5)); });
};

describe.skipIf(!hasDom)("첫 실행 마법사: 빈칸뿐인 API 키", () => {
  it("넣지 않은 것으로 보고 준비 안 됨으로 알리며, 저장한 뒤 AI 연결 설정으로 데려간다", async () => {
    root = createRoot(document.body.appendChild(document.createElement("div")));
    await act(async () => root!.render(<FirstRunWizard />));
    await press("다음");
    await press("외부 AI");
    await type(document.querySelector<HTMLInputElement>('input[type="password"]')!, "   ");
    await press("다음");
    expect(document.body.textContent).toContain("AI는 아직 준비 안 됨");
    const finish = [...document.querySelectorAll<HTMLButtonElement>(".kd-wizard-foot button")].at(-1)!;
    await act(async () => { finish.click(); await new Promise((r) => setTimeout(r, 5)); });
    const sent = app.saveSettings.mock.calls[0][0].ai!;
    expect(sent.anthropic?.api_key ?? sent.gemini?.api_key ?? "").toBe("");
    expect(openSettings).toHaveBeenCalledWith("set-ai");
  });
});
