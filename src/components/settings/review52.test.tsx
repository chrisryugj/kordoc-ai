/** 52차 리뷰 M3(화면): "가진 모델 파일 가져오기"를 화면의 작업(useTask)에 두어, 가져오는 동안 설정 갈래를 옮겼다 돌아오면
 *  진행·멈추기가 사라지고 단추가 다시 풀렸다(또 누르면 같은 파일을 겹쳐 가져옴). 가져오기는 화면 밖(lib/model-download)에 둔다 */
import { hasDom } from "../../test/dom";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Progress } from "../../lib/rpc";

vi.mock("../../state/app", () => ({ useApp: () => ({ settings: { privacy: { offline: false } }, toast: () => {} }) }));
vi.mock("../../lib/native", () => ({ FILTERS: { gguf: [] }, pickFiles: async () => ["/USB/가온-모델.gguf"] }));
/** 엔진 흉내: llm_import 는 끝내기 전까지 기다린다 */
const imports: Array<{ onProgress?: (p: Progress) => void; signal?: AbortSignal; done: (v: { path: string }) => void }> = [];
vi.mock("../../lib/rpc", () => ({
  errorText: (e: unknown) => (e instanceof Error ? e.message : String(e)),
  isAbort: (e: unknown) => e instanceof Error && e.name === "AbortError",
  rpc: (method: string, _p: unknown, o: { onProgress?: (p: Progress) => void; signal?: AbortSignal } = {}) => {
    if (method === "llm_catalog" || method === "llm_list") return Promise.resolve([]);
    if (method !== "llm_import") return Promise.reject(new Error(method));
    return new Promise((done, no) => {
      imports.push({ onProgress: o.onProgress, signal: o.signal, done });
      o.signal?.addEventListener("abort", () => no(Object.assign(new Error("멈췄습니다"), { name: "AbortError" })));
    });
  },
}));
const { EmbeddedModels } = await import("./EmbeddedModels");

let root: Root | null = null;
afterEach(() => { act(() => root?.unmount()); root = null; document.body.innerHTML = ""; imports.length = 0; });

const show = async () => {
  root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () => root!.render(<EmbeddedModels modelPath="" contextSize={4096} gpu="auto" onChange={() => {}} saved />));
};
const importBtn = () => [...document.querySelectorAll("button")].find((b) => b.textContent?.includes("가진 모델 파일 가져오기"))!;
const stopBtn = () => [...document.querySelectorAll("button")].find((b) => b.textContent?.includes("멈추기"));

describe.skipIf(!hasDom)("52차: 가져오는 동안 설정 갈래를 옮겼다 돌아오면", () => {
  it("단추가 막힌 채로 진행이 보이고, 다시 눌러도 두 번째 가져오기를 보내지 않으며, 멈출 수 있다", async () => {
    await show();
    await act(async () => importBtn().click());
    await act(async () => imports[0].onProgress?.({ current: 1, total: 4, message: "가져오는 중 1.0GB / 4.0GB" }));
    // 갈래를 옮김(칸이 내려감) → 돌아옴(새로 그림)
    act(() => root!.unmount());
    root = null;
    document.body.innerHTML = "";
    await show();
    expect(importBtn().disabled).toBe(true);
    expect(document.body.textContent).toContain("가져오는 중 1.0GB / 4.0GB (25%)");
    await act(async () => importBtn().click());
    expect(imports.length).toBe(1);
    expect(imports[0].signal?.aborted).toBe(false);
    await act(async () => stopBtn()!.click());
    expect(imports[0].signal?.aborted).toBe(true);
    expect(importBtn().disabled).toBe(false);
  });
});
