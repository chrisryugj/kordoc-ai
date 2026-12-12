/** 63차 의심: 기관이 AI 서버 주소를 이 PC 주소(127.0.0.1)로 고정하면 첫 실행 마법사의 주소 칸이 잠긴 빈칸이었다
 *  (이 PC 주소는 기본값으로 보고 비우던 규칙이 고정값에도 걸림) */
import { hasDom } from "../../test/dom";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

const settings = {
  privacy: { offline: false },
  org: { name: "", dept: "", position: "", person: "", phone: "", fax: "", email: "", address: "", homepage: "", approval_line: [], agency: "", seal_image: "", doc_number_prefix: "" },
  ai: {
    provider: "openai", openai: { base_url: "http://127.0.0.1:8088/v1", api_key: "", model: "gaon-llm", vision_model: "" },
    local: { base_url: "http://127.0.0.1:11434/v1", api_key: "", model: "" }, gemini: { api_key: "", model: "" }, anthropic: { api_key: "", model: "" },
    embedded: { model_path: "", context_size: 4096, gpu: "auto" },
  },
  policy: { source: "/정책/policy.json", locked: ["ai.provider", "ai.openai.base_url"] },
};
const app = { settings, saveSettings: vi.fn(async () => settings), setFirstRun: () => {}, openSettings: () => {}, ready: true, uiMode: "easy", setUiMode: () => {}, toast: () => {} };
vi.mock("../../state/app", () => ({ useApp: () => app }));
vi.mock("../../lib/rpc", () => ({ rpc: vi.fn(async () => ({ servers: [] })), invokeCmd: vi.fn(async () => null), errorText: String, isAbort: () => false }));
const { FirstRunWizard } = await import("./FirstRunWizard");

let root: Root | null = null;
afterEach(() => { act(() => root?.unmount()); root = null; document.body.innerHTML = ""; });

describe.skipIf(!hasDom)("첫 실행 마법사 AI 연결", () => {
  it("기관이 고정한 이 PC 주소는 비우지 않고 잠긴 칸에 보인다", async () => {
    root = createRoot(document.body.appendChild(document.createElement("div")));
    await act(async () => root!.render(<FirstRunWizard />));
    const next = [...document.querySelectorAll("button")].find((b) => b.textContent === "다음")!;
    await act(async () => next.click());
    const url = [...document.querySelectorAll("input")].find((i) => i.value.includes("8088") || i.placeholder.includes("ai.기관"));
    expect(url?.value).toBe("http://127.0.0.1:8088/v1");
    expect(url?.disabled).toBe(true);
  });
});
