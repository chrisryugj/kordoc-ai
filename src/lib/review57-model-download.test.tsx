/** 57차 리뷰 M5: 카드 창에서 시작한 모델 받기를 본창이 몰랐다(진행 알림은 시작한 창에만 간다). 본창 설정은 받기 단추가 열려 있어
 *  또 누르면 엔진이 "이미 받는 중"으로 거절했고 멈출 길도 없었다. 보고 있는 동안 엔진에 받는 중인 것을 묻고, 멈추기는 id 로 엔진에.
 *  카드 창은 이 창에서 시작한 받기가 도는지 알아 닫기 전에 묻는다(downloadingHere) */
import { hasDom } from "../test/dom";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

/** 엔진 흉내: 받는 중 목록과 받은 호출 */
let engine: Array<{ id: string; current: number; total: number; message: string }> = [];
const sent: Array<{ m: string; p: unknown; signal?: AbortSignal }> = [];
vi.mock("./rpc", () => ({
  rpc: (m: string, p: unknown, o: { signal?: AbortSignal } = {}) => {
    sent.push({ m, p, signal: o.signal });
    if (m === "llm_downloads") return Promise.resolve(engine);
    if (m === "llm_download_stop") { engine = []; return Promise.resolve(true); }
    return new Promise((_ok, no) => o.signal?.addEventListener("abort", () => no(Object.assign(new Error("취소했습니다"), { name: "AbortError" }))));
  },
}));
const { downloadModel, downloadingHere, stopModelDownload, useModelDownload } = await import("./model-download");

function Show() {
  const d = useModelDownload();
  return <p>{d ? `${d.id}: ${d.p?.message ?? "받는 중"}` : "없음"}</p>;
}

let root: Root | null = null;
afterEach(() => { act(() => root?.unmount()); root = null; document.body.innerHTML = ""; sent.length = 0; engine = []; });
const show = async () => {
  root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () => root!.render(<Show />));
};

describe.skipIf(!hasDom)("다른 창에서 시작한 받기", () => {
  it("본창이 엔진에 물어 진행을 보이고, 멈추기는 id 로 엔진에 보낸다", async () => {
    engine = [{ id: "gemma3-4b", current: 1, total: 4, message: "Gemma 3 4B 받는 중 1.0GB / 4.0GB" }];
    await show();
    expect(document.body.textContent).toBe("gemma3-4b: Gemma 3 4B 받는 중 1.0GB / 4.0GB");
    // 같은 모델을 또 받으면 엔진에 보내지 않고 알린다
    await expect(downloadModel("gemma3-4b")).rejects.toThrow("다른 창에서 이 모델을 받는 중입니다");
    expect(sent.some((s) => s.m === "llm_download")).toBe(false);
    await act(async () => { await stopModelDownload(); });
    expect(sent.find((s) => s.m === "llm_download_stop")?.p).toEqual({ id: "gemma3-4b" });
    expect(document.body.textContent).toBe("없음");
  });

  it("카드 창: 이 창에서 시작한 받기가 도는지 알고, 멈추면 취소와 id 멈춤을 함께 보낸다", async () => {
    expect(downloadingHere()).toBe(false);
    const run = downloadModel("qwen3-4b-2507").catch((e: Error) => e);
    expect(downloadingHere()).toBe(true);
    await stopModelDownload();
    expect(sent.find((s) => s.m === "llm_download")?.signal?.aborted).toBe(true);
    expect(sent.find((s) => s.m === "llm_download_stop")?.p).toEqual({ id: "qwen3-4b-2507" });
    expect((await run as Error).name).toBe("AbortError");
    expect(downloadingHere()).toBe(false);
  });
});
