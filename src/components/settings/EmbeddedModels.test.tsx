/** 51차 리뷰 UI-4: "가진 모델 파일 가져오기"는 수 GB 를 복사하는 동안 진행·멈추기가 없고 단추가 열려 있어,
 *  기다리다 또 누르면 같은 임시 파일에 겹쳐 써 "찾을 수 없습니다"로 끝났다. 도는 동안 단추를 막고, 엔진 진행 알림을 보이고, 멈출 수 있어야 한다 */
import { hasDom } from "../../test/dom";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Progress } from "../../lib/rpc";

vi.mock("../../state/app", () => ({ useApp: () => ({ settings: { privacy: { offline: false } }, toast: () => {} }) }));
vi.mock("../../lib/native", () => ({ FILTERS: { gguf: [] }, pickFiles: async () => ["/USB/가온-모델.gguf"] }));
// 가져오기는 진짜 모듈(화면 밖 상태)로, 받기만 흉내
vi.mock("../../lib/model-download", async (orig) => ({ ...(await orig<typeof import("../../lib/model-download")>()), downloadModel: async () => ({ path: "" }), stopModelDownload: () => {}, useModelDownload: () => null }));
/** 엔진 흉내: llm_import 는 끝내기 전까지 기다리고, 받은 진행 알림 함수·멈춤 신호를 남긴다 */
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

const onChange = vi.fn();
const show = async () => {
  root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () => root!.render(<EmbeddedModels modelPath="" contextSize={4096} gpu="auto" onChange={onChange} saved />));
};
const importBtn = () => [...document.querySelectorAll("button")].find((b) => b.textContent?.includes("가진 모델 파일 가져오기"))!;
const stopBtn = () => [...document.querySelectorAll("button")].find((b) => b.textContent?.includes("멈추기"));

describe.skipIf(!hasDom)("가진 모델 파일 가져오기", () => {
  it("도는 동안 단추를 막고(두 번째 누름은 받지 않음) 엔진 진행 알림을 보인다", async () => {
    await show();
    await act(async () => importBtn().click());
    expect(imports.length).toBe(1);
    expect(importBtn().disabled).toBe(true);
    await act(async () => importBtn().click());
    expect(imports.length).toBe(1);
    expect(document.body.textContent).toContain("가져오는 중");
    await act(async () => imports[0].onProgress?.({ current: 1, total: 4, message: "가져오는 중 1.0GB / 4.0GB" }));
    expect(document.body.textContent).toContain("가져오는 중 1.0GB / 4.0GB (25%)");
    await act(async () => imports[0].done({ path: "/앱/models/llm/가온-모델.gguf" }));
    expect(onChange).toHaveBeenCalledWith({ model_path: "/앱/models/llm/가온-모델.gguf" });
    expect(importBtn().disabled).toBe(false);
  });

  it("멈추기를 누르면 엔진에 멈춤을 보내고 단추가 다시 열린다", async () => {
    await show();
    await act(async () => importBtn().click());
    expect(stopBtn()).toBeTruthy();
    await act(async () => stopBtn()!.click());
    expect(imports[0].signal?.aborted).toBe(true);
    expect(importBtn().disabled).toBe(false);
    expect(document.body.textContent).toContain("멈췄습니다");
  });
});
