/** 63차 남은 것: 기관 배포 설정의 고정(locked) 아래 모르는 키(보안 칸과 철자가 먼 것)는 정책 오류로 설정 화면에 보인다.
 *  보안 칸과 철자가 가까운 키는 엔진이 가장 조이는 값으로 고정하고, 화면은 그렇다고 알린다 */
import { hasDom } from "../../test/dom";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

const app = {
  ai: { provider: "none", configured: false, is_cloud: false, supports_vision: false, offline: false, embedded_loaded: false },
  settings: { policy: { source: "/정책/policy.json", locked: ["ai.provider"], problems: [] as string[], failsafe: undefined as string[] | undefined } },
  openSettings: () => {}, ready: true, engine: { status: "ready", error: "", restart: () => {} },
  setLeaveGuard: () => {}, settingsIntent: null, uiMode: "full", setUiMode: () => {}, toast: () => {},
};
vi.mock("../../state/app", () => ({ useApp: () => app }));
const stub = (id: string, title: string) => async () => {
  const { Section } = await import("../common/Field");
  return () => <Section id={id} title={title}><span /></Section>;
};
vi.mock("./OrgSection", async () => ({ OrgSection: await stub("set-org", "내 기관 정보")() }));
vi.mock("./OrgDocsSection", async () => ({ OrgDocsSection: await stub("set-orgdocs", "우리 기관 문서 모음")() }));
vi.mock("./AiSection", async () => ({ AiSection: await stub("set-ai", "AI 연결")() }));
vi.mock("./SecuritySection", async () => ({ SecuritySection: await stub("set-sec", "보안")() }));
vi.mock("./LawSection", async () => ({ LawSection: await stub("set-law", "법령 확인")() }));
vi.mock("./SystemSections", async () => ({
  EngineSection: await stub("set-engine", "엔진과 모델")(),
  StorageSection: await stub("set-store", "저장과 연결")(),
  AboutSection: await stub("set-about", "화면과 정보")(),
}));
const { SettingsScreen } = await import("./SettingsScreen");

let root: Root | null = null;
afterEach(() => { act(() => root?.unmount()); root = null; document.body.innerHTML = ""; });
const show = () => {
  if (hasDom) Element.prototype.scrollTo = () => {};
  root = createRoot(document.body.appendChild(document.createElement("div")));
  act(() => root!.render(<SettingsScreen active />));
  return document.body.textContent ?? "";
};

describe.skipIf(!hasDom)("기관 배포 설정의 모르는 키", () => {
  it("보안 칸과 먼 키는 정책 오류로 보이고 담당자에게 알리라고 한다", () => {
    app.settings.policy.problems = ["locked.ai.colour: 없는 항목(철자를 확인하세요)"];
    app.settings.policy.failsafe = undefined;
    const text = show();
    expect(text).toContain("기관 배포 설정의 값 1개는 틀려서 쓰지 않았습니다");
    expect(text).toContain("locked.ai.colour: 없는 항목(철자를 확인하세요)");
    expect(text).toContain("정보화 담당자에게 알려 정책 파일을 고치게 하세요");
  });

  it("보안 칸과 철자가 가까운 키는 가장 조이는 값으로 고정했다고 알린다", () => {
    app.settings.policy.problems = ['locked.ai.provder: 없는 항목. "ai.provider" 칸과 철자가 가까워 그 칸으로 보고 가장 조이는 값(AI 끔)으로 고정함'];
    app.settings.policy.failsafe = ["ai.provider"];
    const text = show();
    expect(text).toContain("가장 조이는 값(AI 끔)으로 고정했고");
    expect(text).toContain("locked.ai.provder");
  });

  it("64차: 안내는 실제로 고정한 칸만 적는다", () => {
    app.settings.policy.problems = ['locked.privacy.ofline: 없는 항목. "privacy.offline" 칸과 철자가 가까워 그 칸으로 보고 가장 조이는 값(폐쇄망 모드 켬)으로 고정함'];
    app.settings.policy.failsafe = ["privacy.offline"];
    let text = show();
    expect(text).toContain("가장 조이는 값(폐쇄망 모드 켬)으로 고정했고");
    expect(text).not.toContain("AI 끔");
    act(() => root?.unmount());
    document.body.innerHTML = "";
    app.settings.policy.problems = ['Locked: 없는 항목. "locked" 와 철자가 가까워 고정 묶음으로 보고 가장 조이는 값으로 고정함'];
    app.settings.policy.failsafe = ["ai.provider", "privacy.offline", "ai.allow_subscription", "ai.redact_before_cloud"];
    text = show();
    expect(text).toContain("가장 조이는 값(AI 끔·폐쇄망 모드 켬·구독 계정 연결 막음·보내기 전 가리기 켬)으로 고정했고");
  });
});
