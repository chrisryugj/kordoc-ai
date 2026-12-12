/** 63차 의심: 빠른 AI 설정이 기관이 고정한 내장 AI 모델 경로·AI 프로그램 주소를 보지 않았다.
 *  모델 경로가 고정이면 받지 않고 그 파일로 켜고, 주소가 고정이면 이 PC 에서 찾은 다른 주소로 켜지 않는다 */
import { hasDom } from "../../test/dom";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

const saveSettings = vi.fn(async () => ({}));
const app = {
  ready: true, saveSettings, openSettings: () => {},
  settings: {
    privacy: { offline: false },
    ai: { provider: "none", embedded: { model_path: "/기관/모델.gguf", context_size: 4096, gpu: "auto" }, local: { base_url: "http://10.0.0.5:11434/v1", api_key: "", model: "" } },
    policy: { source: "/정책/policy.json", locked: ["ai.embedded.model_path", "ai.local.base_url"] },
  },
};
vi.mock("../../state/app", () => ({ useApp: () => app }));
const download = vi.hoisted(() => vi.fn(async () => ({ path: "/받음/qwen.gguf" })));
vi.mock("../../lib/model-download", () => ({ useModelDownload: () => null, downloadModel: download, stopModelDownload: () => {} }));
vi.mock("../../lib/rpc", () => ({
  rpc: vi.fn(async (m: string) => (m === "ai_local_servers" ? { servers: [{ base_url: "http://127.0.0.1:11434/v1", models: ["qwen3"] }] }
    : m === "llm_catalog" ? [{ id: "q", file: "q.gguf", recommended: true, size_gb: 3, ram_gb: 8 }] : [])),
  errorText: String, isAbort: () => false,
}));
const { AiQuickSetup } = await import("./AiQuickSetup");

let root: Root | null = null;
afterEach(() => { act(() => root?.unmount()); root = null; document.body.innerHTML = ""; });

describe.skipIf(!hasDom)("빠른 AI 설정과 기관 고정값", () => {
  it("모델 경로가 고정이면 받지 않고 켜고, 주소가 고정이면 찾은 AI 프로그램 단추를 숨긴다", async () => {
    root = createRoot(document.body.appendChild(document.createElement("div")));
    await act(async () => root!.render(<AiQuickSetup />));
    await act(async () => { await new Promise((r) => setTimeout(r, 10)); });
    const labels = [...document.querySelectorAll("button")].map((b) => b.textContent);
    expect(labels).not.toContain("켜 둔 AI 프로그램 쓰기");
    expect(labels).not.toContain("내장 AI 받기");
    const on = [...document.querySelectorAll("button")].find((b) => b.textContent === "내장 AI 켜기")!;
    await act(async () => on.click());
    expect(download).not.toHaveBeenCalled();
    expect(saveSettings).toHaveBeenCalledWith({ ai: { provider: "embedded" } });
  });
});
