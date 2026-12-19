/** 66차: 켜 둔 AI 프로그램 갈래에서 Ollama 클라우드 모델(이름 끝 cloud)을 고른 채로도
 *  "문서가 PC 밖으로 나가지 않습니다. 폐쇄망 모드에서도 됩니다." 를 보였다(글은 ollama.com 으로 간다) */
import { hasDom } from "../../test/dom";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("../../state/app", () => ({ useApp: () => ({ settings: { privacy: { offline: false } } }) }));
vi.mock("../../lib/rpc", () => ({
  errorText: (e: unknown) => String(e),
  isAbort: () => false,
  rpc: async (method: string) => {
    if (method === "ai_local_servers") return { servers: [] };
    if (method === "ai_list_models") return { models: [] };
    throw new Error(method);
  },
}));
const { LocalServerPanel } = await import("./LocalServerPanel");

let root: Root | null = null;
afterEach(() => { act(() => root?.unmount()); root = null; document.body.innerHTML = ""; });

const show = async (model: string) => {
  root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () => root!.render(
    <LocalServerPanel value={{ base_url: "http://127.0.0.1:11434/v1", api_key: "", model }} onChange={() => {}} keyInput="" onKey={() => {}} masked="" />,
  ));
};

describe.skipIf(!hasDom)("켜 둔 AI 프로그램: 클라우드 모델 안내", () => {
  it("클라우드 모델이면 밖으로 나간다고 알리고 이 PC 안이라는 말은 없다", async () => {
    await show("gpt-oss:120b-cloud");
    const text = document.body.textContent ?? "";
    expect(text).toContain("인터넷(ollama.com)으로 나갑니다");
    expect(text).not.toContain("PC 밖으로 나가지 않습니다");
  });

  it("이 PC 에서 도는 모델은 그대로 이 PC 안이라고 알린다", async () => {
    await show("gemma4");
    const text = document.body.textContent ?? "";
    expect(text).toContain("PC 밖으로 나가지 않습니다");
    expect(text).not.toContain("ollama.com");
  });
});
