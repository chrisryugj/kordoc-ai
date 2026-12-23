/** 51차 리뷰 UI-9: AI 가 꺼져 있으면 AI 없이 되는 예제를 위로 올리는데, 번호는 예제마다 붙은 것이라 ①③④⑥②⑤ 로 보였다.
 *  번호는 보이는 차례대로 ①부터 */
import { hasDom } from "../../test/dom";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

const app = { ready: true, ai: { configured: false }, startCreate: () => {}, startBatch: () => {}, openDocs: () => {}, toast: () => {} };
vi.mock("../../state/app", () => ({ useApp: () => app }));
const ids = ["precheck", "reply", "collect", "redact", "summary", "versions"];
const more: { backups?: string[] } = {};
vi.mock("../../lib/rpc", () => ({
  rpc: async () => ({ dir: "/예제", note: "", scenarios: ids.map((id) => ({ id, title: `${id} 예제`, description: "", files: [`/예제/${id}.hwpx`] })), ...more }),
}));
vi.mock("../agent/VersionsDialog", () => ({ VersionsDialog: () => null }));
const { HomeSamples } = await import("./HomeSamples");

let root: Root | null = null;
afterEach(() => { act(() => root?.unmount()); root = null; document.body.innerHTML = ""; });

const shown = async () => {
  root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () => root!.render(<HomeSamples />));
  return [...document.querySelectorAll(".kd-row")].map((r) => `${r.querySelector(".kd-sample-n")?.textContent} ${r.querySelector(".kd-row-title")?.firstChild?.textContent}`);
};

describe.skipIf(!hasDom)("홈 예제 번호", () => {
  it("AI 가 꺼져 있으면 AI 없이 되는 예제가 위로 오고 번호는 보이는 차례대로 ①부터", async () => {
    app.ai.configured = false;
    expect(await shown()).toEqual(["① precheck 예제", "② collect 예제", "③ redact 예제", "④ versions 예제", "⑤ reply 예제", "⑥ summary 예제"]);
  });

  it("AI 가 켜져 있으면 원래 차례 그대로", async () => {
    app.ai.configured = true;
    expect(await shown()).toEqual(["① precheck 예제", "② reply 예제", "③ collect 예제", "④ redact 예제", "⑤ summary 예제", "⑥ versions 예제"]);
  });
});

/** 97차 6회: 예제 판이 바뀌며 사용자가 고쳐 저장한 예제를 .bak 으로 남겼는데 화면 어디에도 알림이 없었다 */
describe.skipIf(!hasDom)("홈 예제: 새 판으로 바꾸며 남긴 백업", () => {
  it("남긴 백업이 있으면 몇 개를 어떤 이름으로 남겼는지 알린다", async () => {
    more.backups = ["/예제/2-결재전점검_연습.hwpx.bak", "/예제/취합/교육수요조사서_총무과.hwpx.bak"];
    await shown();
    expect(document.querySelector("[data-sample-backups]")?.textContent).toContain("고쳐 저장한 예제 2개는 예제 폴더에 2-결재전점검_연습.hwpx.bak 외 1개 이름으로 남겼습니다.");
  });

  it("없으면 알림도 없다", async () => {
    delete more.backups;
    await shown();
    expect(document.querySelector("[data-sample-backups]")).toBeNull();
  });
});
