/** 97차 5회 폴더 지켜보기: 결과 자리에 있던 사용자의 파일(미리 있던 같은 이름 파일·검토 의견을 덧붙인 결과)을 덮기 전에 남긴 백업을
 *  "최근 처리" 줄이 다른 저장 길과 같은 글(backupNotice)로 알린다 */
import { hasDom } from "../../test/dom";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

const app = { ready: true, settings: { convert: { output_dir: "" } }, noteWatches: () => {} };
vi.mock("../../state/app", () => ({ useApp: () => app }));
const eng = { notify: null as null | ((p: Record<string, unknown>) => void) };
vi.mock("../../lib/rpc", () => ({
  rpc: async () => [],
  errorText: (e: unknown) => String(e),
  onNotify: (_m: string, fn: (p: Record<string, unknown>) => void) => { eng.notify = fn; return () => {}; },
}));
vi.mock("../../lib/native", () => ({ pickFolder: async () => null }));
const { WatchPanel } = await import("./WatchPanel");
const { backupNotice } = await import("../../lib/format");

let root: Root | null = null;
afterEach(() => { act(() => root?.unmount()); root = null; document.body.innerHTML = ""; });

describe.skipIf(!hasDom)("지켜보기 최근 처리", () => {
  it("덮기 전에 남긴 백업을 그 줄에 알리고, 백업이 없던 줄에는 적지 않는다", async () => {
    root = createRoot(document.body.appendChild(document.createElement("div")));
    await act(async () => root!.render(<WatchPanel active onCount={() => {}} />));
    await act(async () => {
      eng.notify!({ id: "w1", path: "/받은/협조.hwpx", ok: true, output_path: "/받은/변환 결과/협조_hwpx.md" });
      eng.notify!({ id: "w1", path: "/받은/공문.hwpx", ok: true, output_path: "/받은/변환 결과/공문_hwpx.md", backup_path: "/받은/변환 결과/공문_hwpx.md.bak" });
    });
    const rows = [...document.querySelectorAll("#watch-ev-t ~ ul li")].map((li) => li.textContent ?? "");
    expect(rows).toHaveLength(2);
    expect(rows[0]).toContain("공문.hwpx");
    expect(rows[0]).toContain(backupNotice("/받은/변환 결과/공문_hwpx.md.bak", "/받은/변환 결과/공문_hwpx.md"));
    expect(rows[0]).toContain("공문_hwpx.md.bak 이름으로 남겼습니다");
    expect(rows[1]).not.toContain("남겼습니다");
  });
});
