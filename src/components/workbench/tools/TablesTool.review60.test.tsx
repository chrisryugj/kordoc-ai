/** 60차 리뷰 L11: 표 뽑기 미리보기 표에 이름이 없고(화면 읽기는 "표"만 읽음), 넘치는 표 상자를 키보드로 넘길 수 없었고,
 *  표가 수백 개면 미리보기를 모두 그렸다 → 표마다 caption, 넘치는 상자는 Tab 으로 가는 이름 붙은 영역, 미리보기는 앞 10개와 "나머지는 저장한 파일에서" */
import { hasDom } from "../../../test/dom";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

const tables = Array.from({ length: 13 }, (_, i) => ({ index: i + 1, page: i + 1, kind: "data", rows: 30, cols: 20, preview: [["성명", "부서"], ["가온이", "총무과"]] }));
let output = "/가온/명부_표.xlsx";
vi.mock("../../../lib/rpc", () => ({
  rpc: vi.fn(async () => ({ tables, output_path: output })),
  errorText: (e: unknown) => String(e),
  isAbort: () => false,
}));
vi.mock("../../../state/app", () => ({ useApp: () => ({ openDocs: () => {}, toast: () => {} }) }));
vi.mock("../../common/file-menu", () => ({ useFileMenu: () => ({ open: () => {} }) }));
const { TablesTool } = await import("./TablesTool");

let root: Root | null = null;
afterEach(() => { act(() => root?.unmount()); root = null; document.body.innerHTML = ""; });

async function run() {
  root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () => root!.render(<TablesTool doc={{ path: "/가온/명부.hwpx", name: "명부.hwpx" } as never} info={{ format: "hwpx", page_count: 1 } as never} />));
  await act(async () => [...document.querySelectorAll("button")].find((b) => b.textContent?.includes("표 뽑기"))!.click());
  await act(async () => { await new Promise((r) => setTimeout(r, 10)); });
}

describe.skipIf(!hasDom)("표 뽑기 미리보기", () => {
  it("표마다 이름(caption), 넘치는 상자는 Tab 으로 가는 이름 붙은 영역", async () => {
    await run();
    const shown = [...document.querySelectorAll<HTMLTableElement>("table.kd-table-mini")];
    expect(shown.length).toBeGreaterThan(0);
    for (const t of shown) {
      expect(t.caption?.textContent).toMatch(/^표 \d+ \(\d+쪽\) 미리보기/);
      const box = t.parentElement!;
      expect(box.tabIndex).toBe(0);
      expect(box.getAttribute("role")).toBe("region");
      expect(box.getAttribute("aria-label")).toBe(t.caption?.textContent);
    }
  });

  it("미리보기는 앞 10개까지, 나머지는 저장한 파일 종류로 안내", async () => {
    await run();
    expect(document.querySelectorAll("table.kd-table-mini").length).toBe(10);
    expect(document.body.textContent).toContain("나머지 표 3개는 저장한 엑셀 파일에서 보세요.");
    act(() => root?.unmount());
    root = null;
    document.body.innerHTML = "";
    output = "/가온/명부_표.csv";
    await run();
    expect(document.body.textContent).toContain("나머지 표 3개는 저장한 CSV 파일에서 보세요.");
  });
});
