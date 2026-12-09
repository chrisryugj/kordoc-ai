/** 51차 리뷰 UI-9: AI 가 꺼져 있으면 AI 없이 되는 예제를 위로 올리는데, 번호는 예제마다 붙은 것이라 ①③④⑥②⑤ 로 보였다.
 *  번호는 보이는 차례대로 ①부터 */
import { hasDom } from "../../test/dom";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

const app = { ready: true, ai: { configured: false }, startCreate: () => {}, startBatch: () => {}, openDocs: () => {}, toast: () => {} };
vi.mock("../../state/app", () => ({ useApp: () => app }));
const ids = ["precheck", "reply", "collect", "redact", "summary", "versions"];
vi.mock("../../lib/rpc", () => ({
  rpc: async () => ({ dir: "/예제", note: "", scenarios: ids.map((id) => ({ id, title: `${id} 예제`, description: "", files: [`/예제/${id}.hwpx`] })) }),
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
