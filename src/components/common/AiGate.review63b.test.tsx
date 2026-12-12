/** 63차 남은 것: 기관 배포 설정이 AI 연결을 고정했는데(틀린 값이라 AI 끔으로 고정한 것 포함) 화면이 "설정 › AI 연결에서 고르세요"라고 했다.
 *  고를 수 없는 칸이라 엔진이 준 담당자 안내를 보이고, 설정 화면은 가장 조이는 값으로 고정했다고 알린다 */
import { hasDom } from "../../test/dom";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

const ADMIN = "기관 배포 설정이 정한 AI 연결 값이 잘못되어 AI를 끈 상태로 두었습니다. 정보화 담당자에게 알려 기관 배포 설정(정책 파일)을 고치게 하세요.";
const app = {
  ai: { provider: "none", configured: false, is_cloud: false, supports_vision: false, offline: false, embedded_loaded: false, error: ADMIN },
  settings: { policy: { source: "/정책/policy.json", locked: ["ai.provider"], problems: ['locked.ai.provider: 모르는 값 "embeded"'], failsafe: ["ai.provider"] } },
  openSettings: () => {}, ready: true, engine: { status: "ready", error: "", restart: () => {} },
  setLeaveGuard: () => {}, settingsIntent: null, uiMode: "full", setUiMode: () => {}, toast: () => {},
};
vi.mock("../../state/app", () => ({ useApp: () => app }));
const stub = (id: string, title: string) => async () => {
  const { Section } = await import("./Field");
  return () => <Section id={id} title={title}><span /></Section>;
};
vi.mock("../settings/OrgSection", async () => ({ OrgSection: await stub("set-org", "내 기관 정보")() }));
vi.mock("../settings/OrgDocsSection", async () => ({ OrgDocsSection: await stub("set-orgdocs", "우리 기관 문서 모음")() }));
vi.mock("../settings/AiSection", async () => ({ AiSection: await stub("set-ai", "AI 연결")() }));
vi.mock("../settings/SecuritySection", async () => ({ SecuritySection: await stub("set-sec", "보안")() }));
vi.mock("../settings/LawSection", async () => ({ LawSection: await stub("set-law", "법령 확인")() }));
vi.mock("../settings/SystemSections", async () => ({
  EngineSection: await stub("set-engine", "엔진과 모델")(),
  StorageSection: await stub("set-store", "저장과 연결")(),
  AboutSection: await stub("set-about", "화면과 정보")(),
}));
const { AiGate } = await import("./AiGate");
const { SettingsScreen } = await import("../settings/SettingsScreen");

let root: Root | null = null;
afterEach(() => { act(() => root?.unmount()); root = null; document.body.innerHTML = ""; });
const show = (node: React.ReactNode) => {
  root = createRoot(document.body.appendChild(document.createElement("div")));
  act(() => root!.render(node));
  return document.body.textContent ?? "";
};

describe.skipIf(!hasDom)("기관이 고정한 AI 연결", () => {
  it("AI 를 쓰는 화면은 설정에서 고르라고 하지 않고 담당자 안내를 보인다", () => {
    const text = show(<AiGate><p>대화</p></AiGate>);
    expect(text).toContain(ADMIN);
    expect(text).not.toContain("설정 › AI 연결에서");
  });

  it("설정 화면은 틀린 값 대신 가장 조이는 값으로 고정했다고 알린다", () => {
    if (hasDom) Element.prototype.scrollTo = () => {};
    const text = show(<SettingsScreen active />);
    // 64차: 실제로 고정한 칸만 적는다
    expect(text).toContain("가장 조이는 값(AI 끔)으로 고정했고");
    expect(text).toContain("정보화 담당자에게 알려 정책 파일을 고치게 하세요");
    expect(text).toContain('locked.ai.provider: 모르는 값 "embeded"');
  });
});
