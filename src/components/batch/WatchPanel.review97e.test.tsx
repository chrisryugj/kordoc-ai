/** 97차 5회(k21): 폴더 지켜보기의 "담을 폴더" 글이 엔진이 실제로 쓰는 곳과 달랐다.
 *  엔진(core/watch startWatcher)은 설정의 저장 위치가 기본값(문서\KorDoc AI 결과)이면 지켜볼 폴더 안 "변환 결과" 에 담는데,
 *  화면은 저장 위치가 비어 있지 않으면 늘 "KorDoc AI 결과 (설정의 저장 폴더)" 라고 적었고, 지켜보는 폴더 줄에도 담는 곳이 없었다.
 *  기본 설정 그대로인 사람은 결과를 엉뚱한 폴더에서 찾는다 */
import { hasDom } from "../../test/dom";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

const app = { ready: true, settings: { convert: { output_dir: "/Users/hong/Documents/KorDoc AI 결과" } }, noteWatches: () => {} };
vi.mock("../../state/app", () => ({ useApp: () => app }));
const eng = { list: [] as unknown[] };
vi.mock("../../lib/mock-sidecar", () => ({ mockCommand: () => null, mockCall: (method: string) => Promise.resolve(method === "watch_list" ? eng.list : {}) }));
vi.mock("../../lib/native", () => ({ pickFolder: async () => null }));
const { WatchPanel } = await import("./WatchPanel");

let root: Root | null = null;
afterEach(() => { act(() => root?.unmount()); root = null; document.body.innerHTML = ""; eng.list = []; });
async function show() {
  root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () => root!.render(<WatchPanel active onCount={() => {}} />));
  await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
}
const field = (label: string) => [...document.querySelectorAll(".kd-field")].find((el) => el.querySelector(".kd-label")?.textContent === label)?.querySelector(".kd-path")?.textContent ?? "";

describe.skipIf(!hasDom)("폴더 지켜보기의 담을 폴더", () => {
  it("고르지 않았을 때 설정의 저장 폴더에 담는다고 잘라 말하지 않는다 (기본 저장 위치면 지켜볼 폴더 안 변환 결과)", async () => {
    await show();
    const text = field("담을 폴더");
    expect(text).toContain("변환 결과");
    expect(text).not.toMatch(/KorDoc AI 결과 \(설정의 저장 폴더\)$/);
  });

  it("지켜보는 폴더 줄에 엔진이 알려 준 담는 곳을 보인다", async () => {
    eng.list = [{ id: "w1", dir: "/공유/받은문서", out_dir: "/공유/받은문서/변환 결과", format: "md", processed: 3, started_at: "2026-12-24T01:00:00Z" }];
    await show();
    const row = document.querySelector(".kd-row")!;
    expect(row.textContent).toContain("담는 곳: 변환 결과");
    expect(row.querySelector("[title='/공유/받은문서/변환 결과']")).not.toBeNull();
  });
});
