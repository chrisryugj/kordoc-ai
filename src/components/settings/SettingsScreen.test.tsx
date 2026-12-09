/** 51차 리뷰 UI-8: 설정 목차를 누르면 구획까지 화면이 움직이지만 초점은 목차에 남아, 키보드로는 Tab 이 다시 목차 다음 칸으로 갔다.
 *  누른 구획 제목으로 초점이 가야 한다 */
import { hasDom } from "../../test/dom";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

const app = {
  settings: {}, ready: true, engine: { status: "ready", error: "", restart: () => {} },
  setLeaveGuard: () => {}, settingsIntent: null, uiMode: "full", setUiMode: () => {}, toast: () => {},
};
vi.mock("../../state/app", () => ({ useApp: () => app }));
// 구획 안 내용은 이 시험과 상관없다: 제목만 같은 자리에 그린다
const stub = (id: string, title: string) => async () => {
  const { Section } = await import("../common/Field");
  return () => <Section id={id} title={title}><button type="button">{title} 안 단추</button></Section>;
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
beforeAll(() => { if (hasDom) Element.prototype.scrollTo = () => {}; });
afterEach(() => { act(() => root?.unmount()); root = null; document.body.innerHTML = ""; });

describe.skipIf(!hasDom)("설정 목차", () => {
  it("목차의 구획을 누르면 그 구획 제목으로 초점이 간다", () => {
    root = createRoot(document.body.appendChild(document.createElement("div")));
    act(() => root!.render(<SettingsScreen active />));
    const item = [...document.querySelectorAll<HTMLButtonElement>(".kd-index-item")].find((b) => b.textContent?.includes("AI 연결"))!;
    item.focus();
    act(() => item.click());
    expect(document.activeElement?.id).toBe("set-ai-t");
    expect(document.activeElement?.closest("#set-ai")).not.toBeNull();
  });
});
