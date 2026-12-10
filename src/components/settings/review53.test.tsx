/** 53차 리뷰 C3: 깨진 settings.json 을 옆으로 옮기고 기본값으로 열었으면 설정 화면이 옮긴 파일과 되살리는 방법을 알린다
 *  (예전에는 알림 없이 기본값으로 열려 첫 실행처럼 빈 기관 정보·AI 없음으로 보였다) */
import { hasDom } from "../../test/dom";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

const app = {
  settings: {} as Record<string, unknown>, ready: true, engine: { status: "ready", error: "", restart: () => {} },
  setLeaveGuard: () => {}, settingsIntent: null, uiMode: "full", setUiMode: () => {}, toast: () => {},
  saveSettings: vi.fn(async () => null),
};
vi.mock("../../state/app", () => ({ useApp: () => app }));
const rpc = vi.fn(async () => ({}));
vi.mock("../../lib/rpc", () => ({ rpc, errorText: (e: unknown) => String(e) }));
// 구획 안 내용은 이 시험과 상관없다
const stub = () => () => null;
vi.mock("./OrgSection", () => ({ OrgSection: stub() }));
vi.mock("./OrgDocsSection", () => ({ OrgDocsSection: stub() }));
vi.mock("./AiSection", () => ({ AiSection: stub() }));
vi.mock("./SecuritySection", () => ({ SecuritySection: stub() }));
vi.mock("./LawSection", () => ({ LawSection: stub() }));
vi.mock("./SystemSections", () => ({ EngineSection: stub(), StorageSection: stub(), AboutSection: stub() }));
const { SettingsScreen } = await import("./SettingsScreen");

let root: Root | null = null;
beforeAll(() => { if (hasDom) Element.prototype.scrollTo = () => {}; });
afterEach(() => { act(() => root?.unmount()); root = null; document.body.innerHTML = ""; });
const render = () => {
  root = createRoot(document.body.appendChild(document.createElement("div")));
  act(() => root!.render(<SettingsScreen active />));
  return document.body.textContent ?? "";
};

describe.skipIf(!hasDom)("깨진 설정 파일 안내", () => {
  it("옮긴 파일·틀린 곳·지킨 폐쇄망 모드와 되살리는 방법을 보인다", () => {
    app.settings = { broken: { file: "/가온/settings.json.broken-2026-12-10T00-00-00-000Z", at: "4번째 줄 29번째 칸 근처", offline: true } };
    const text = render();
    expect(text).toContain("/가온/settings.json.broken-2026-12-10T00-00-00-000Z");
    expect(text).toContain("설정 파일이 깨져 기본값으로 열었습니다(4번째 줄 29번째 칸 근처).");
    expect(text).toContain("폐쇄망 모드는 깨진 파일에서 찾아 그대로 켰습니다.");
    expect(text).toMatch(/되살리려면 .*settings\.json 으로 바꿔 같은 폴더에 둔 다음 앱을 다시 켜세요\./);
  });
  it("빈 파일이면 되살릴 내용이 없다고, 다시 넣으라고 알린다", () => {
    app.settings = { broken: { file: "/가온/settings.json.broken-1", empty: true } };
    const text = render();
    expect(text).toContain("설정 파일이 비어 있어 기본값으로 열었습니다. 되살릴 내용이 없으니 기관 정보·AI 연결을 다시 넣고 저장하세요.");
    expect(text).not.toContain("되살리려면");
  });
  it("안내 닫기는 엔진에 안내를 닫는다고 알린 뒤 설정을 다시 받는다 (내부 저장으로는 닫히지 않으므로)", async () => {
    app.settings = { broken: { file: "/가온/settings.json.broken-1", offline: true } };
    render();
    const close = [...document.querySelectorAll("button")].find((b) => b.textContent === "안내 닫기")!;
    await act(async () => { close.click(); });
    expect(rpc).toHaveBeenCalledWith("update_settings", { settings: {}, dismiss_broken: true });
    expect(app.saveSettings).toHaveBeenCalledWith({});
  });
  it("표지가 없으면 안내도 없다", () => {
    app.settings = {};
    expect(render()).not.toContain("설정 파일이 깨져");
  });
});
