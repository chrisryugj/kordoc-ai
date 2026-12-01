/** 우클릭 빠른 동작: 하나로 합치기·나누기가 실패했을 때 갈 화면, 그림 동작 */

import { describe, it, expect, vi } from "vitest";

const rpc = vi.hoisted(() => vi.fn());
vi.mock("./rpc", async (orig) => ({ ...(await orig<typeof import("./rpc")>()), rpc }));

import { quickFallback, runQuick } from "./quick-actions";

describe("quickFallback", () => {
  it("한글 문서끼리면 서무 도구, 섞이거나 PDF·폴더면 PDF 작업", () => {
    expect(quickFallback("join", ["C:\\a.hwp", "C:\\b.HWPX"])).toEqual({ screen: "batch", task: "merge" });
    expect(quickFallback("split", ["C:\\a.hwpx"])).toEqual({ screen: "batch", task: "split" });
    expect(quickFallback("join", ["C:\\a.hwp", "C:\\b.pdf"])).toEqual({ screen: "pdf" });
    expect(quickFallback("split", ["C:\\a.pdf"])).toEqual({ screen: "pdf" });
    expect(quickFallback("join", ["C:\\받은 문서"])).toEqual({ screen: "pdf" });
    expect(quickFallback("join", ["C:\\보고서hwp", "C:\\b.hwp"])).toEqual({ screen: "pdf" });
  });
  it("그 밖의 동작은 정해 둔 곳", () => {
    expect(quickFallback("inbox", ["C:\\a.pdf"])).toEqual({ screen: "inbox" });
    expect(quickFallback("hwpmerge", ["C:\\a.pdf"])).toEqual({ screen: "batch", task: "merge" });
    expect(quickFallback("imghwpx", ["C:\\a.jpg"])).toEqual({ screen: "batch", task: "imghwpx" });
    expect(quickFallback("imgshrink", ["C:\\a.jpg"])).toEqual({ screen: "batch", task: "imgshrink" });
  });
});

describe("그림 빠른 동작", () => {
  const file = (name: string, format: string) => ({ path: `C:\\사진\\${name}`, name, format, size: 1 });
  const env = { signal: new AbortController().signal, keep: [], outDir: "" };

  it("그림을 한글 문서 하나로: 이름 차례로, 그림이 아닌 파일은 빼고, 결과 이름은 첫 그림_외N건_그림", async () => {
    rpc.mockReset().mockImplementation(async (method: string, params: { paths?: string[]; output_path?: string }) => {
      if (method === "scan_paths") return { files: [file("10_뒤.jpg", "image"), file("2_앞.png", "image"), file("메모.txt", "txt")] };
      if (method === "images_to_hwpx") return { output_path: `${(params as { output_dir?: string }).output_dir}\\2_앞_외1건_그림.hwpx`, count: params.paths!.length, failed: [] };
      throw new Error(method);
    });
    const r = await runQuick("imghwpx", ["C:\\사진\\10_뒤.jpg", "C:\\사진\\2_앞.png", "C:\\사진\\메모.txt"], env);
    const call = rpc.mock.calls.find(([m]) => m === "images_to_hwpx")!;
    expect(call[1].paths).toEqual(["C:\\사진\\2_앞.png", "C:\\사진\\10_뒤.jpg"]);
    expect(call[1].output_dir).toBe("C:\\사진");
    expect(r).toMatchObject({ ok: 2, failed: [], message: "2_앞_외1건_그림.hwpx (그림 2장). 그림이 아닌 파일 1개는 뺐습니다" });
  });

  it("그림을 PDF 하나로: 합본 PDF(bundle_pdf) 경로로 간다", async () => {
    rpc.mockReset().mockImplementation(async (method: string, params: { output_path?: string }) => {
      if (method === "scan_paths") return { files: [file("a.jpg", "image"), file("b.jpg", "image")] };
      if (method === "bundle_pdf") return { output_path: params.output_path, page_count: 2, failed: [] };
      throw new Error(method);
    });
    const r = await runQuick("imgpdf", ["C:\\사진\\a.jpg", "C:\\사진\\b.jpg"], env);
    expect(rpc.mock.calls.some(([m]) => m === "bundle_pdf")).toBe(true);
    expect(r.message).toBe("a_외1건_합본.pdf (2쪽)");
  });
});
