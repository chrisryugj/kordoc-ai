/** 57차 리뷰 M4: 추천 모델을 받은 뒤에는 앱에서 지울 길이 없었고(가져온 모델만 지우기), 받다 만 조각(.gguf.part, 수 GB)은
 *  목록에 안 보여 크기도 모르고 지울 수도 없었다. 추천 줄에도 지우기, 받다 만 조각은 크기와 "조각 지우기" */
import { hasDom } from "../../test/dom";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { LlmCatalogItem } from "../../lib/contract";

vi.mock("../../state/app", () => ({ useApp: () => ({ settings: { privacy: { offline: false } }, toast: () => {} }) }));
vi.mock("../../lib/native", () => ({ FILTERS: { gguf: [] }, pickFiles: async () => [] }));
vi.mock("../../lib/model-download", async (orig) => ({ ...(await orig<typeof import("../../lib/model-download")>()), downloadModel: async () => ({ path: "" }), stopModelDownload: () => {}, useModelDownload: () => null }));

const DIR = "/앱/models/llm";
const item = (over: Partial<LlmCatalogItem>): LlmCatalogItem => ({
  id: "m", name: "모델", file: "m.gguf", size_gb: 2.3, ram_gb: 8, url: "", license: "MIT", description: "", downloaded: false, ...over,
});
let catalog: LlmCatalogItem[] = [];
let files: Array<{ path: string; name: string; size: number }> = [];
const deleted: string[] = [];
vi.mock("../../lib/rpc", () => ({
  errorText: (e: unknown) => (e instanceof Error ? e.message : String(e)),
  isAbort: () => false,
  rpc: async (method: string, p: { path?: string }) => {
    if (method === "llm_catalog") return catalog;
    if (method === "llm_list") return files;
    if (method === "llm_delete") { deleted.push(p.path!); return true; }
    throw new Error(method);
  },
}));
const { EmbeddedModels } = await import("./EmbeddedModels");

let root: Root | null = null;
afterEach(() => { act(() => root?.unmount()); root = null; document.body.innerHTML = ""; deleted.length = 0; });

const onChange = vi.fn();
const show = async (modelPath = "") => {
  root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () => root!.render(<EmbeddedModels modelPath={modelPath} contextSize={4096} gpu="auto" onChange={onChange} saved />));
};
const button = (text: string) => [...document.querySelectorAll("button")].find((b) => b.textContent?.trim() === text || b.getAttribute("aria-label") === text);

describe.skipIf(!hasDom)("추천 모델 지우기 · 받다 만 조각", () => {
  it("받은 추천 모델에도 지우기가 있고, 쓰던 모델을 지우면 고른 모델을 비운다", async () => {
    catalog = [item({ id: "g", name: "Gemma 3 4B", file: "g.gguf", downloaded: true })];
    files = [{ path: `${DIR}/g.gguf`, name: "g.gguf", size: 2_400_000_000 }];
    await show(`${DIR}/g.gguf`);
    const trash = button("Gemma 3 4B 지우기");
    expect(trash).toBeTruthy();
    await act(async () => trash!.click());
    await act(async () => button("지우기")!.click());
    expect(deleted).toEqual([`${DIR}/g.gguf`]);
    expect(onChange).toHaveBeenCalledWith({ model_path: "" });
  });

  it("받다 만 조각은 크기를 보이고, 받기는 이어 받기로, 조각 지우기로 지운다", async () => {
    catalog = [item({ id: "q", name: "Qwen3", file: "q.gguf", part: { path: `${DIR}/q.gguf.part`, size: 1.5 * 1024 ** 3 } })];
    files = [];
    await show();
    expect(document.body.textContent).toMatch(/받다 만 조각 1\.5\s?GB/);
    expect(button("이어 받기")).toBeTruthy();
    await act(async () => button("조각 지우기")!.click());
    await act(async () => button("지우기")!.click());
    expect(deleted).toEqual([`${DIR}/q.gguf.part`]);
  });
});
