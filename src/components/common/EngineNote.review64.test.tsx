/** 64차 리뷰: 엔진 멈춤 안내의 마침표 빠짐("멈췄습니다 다시 켜도")·할 일 문장 겹침("다시 설치하세요. … 다시 설치하세요.") */
import { describe, expect, it, vi } from "vitest";

vi.mock("../../state/app", () => ({ useApp: () => ({}) }));

const { engineNoteText } = await import("./EngineNote");

describe("엔진 멈춤 안내 글", () => {
  it("까닭 문장 끝에 마침표가 없으면 붙인 뒤 할 일을 잇는다", () => {
    expect(engineNoteText("문서 엔진이 멈췄습니다")).toBe("문서 엔진이 멈췄습니다. 다시 켜도 안 되면 앱을 끝냈다 다시 켜고, 계속되면 앱을 다시 설치하세요.");
    expect(engineNoteText("알 수 없는 오류")).toBe("문서 엔진이 멈췄습니다: 알 수 없는 오류. 다시 켜도 안 되면 앱을 끝냈다 다시 켜고, 계속되면 앱을 다시 설치하세요.");
    expect(engineNoteText("")).toBe("문서 엔진이 멈췄습니다. 다시 켜도 안 되면 앱을 끝냈다 다시 켜고, 계속되면 앱을 다시 설치하세요.");
  });

  it("까닭에 할 일이 이미 있으면 할 일을 또 붙이지 않는다", () => {
    for (const e of [
      "문서 엔진이 켜졌지만 응답이 맞지 않습니다. 앱을 다시 켜고, 계속되면 앱을 다시 설치하세요.",
      "문서 엔진 실행 파일(Node)이 없습니다. 앱을 다시 설치하세요.",
      "문서 엔진을 켜지 못했습니다. 백신 프로그램이 막았는지 확인하고, 계속되면 앱을 다시 설치하세요(오류 번호 5).",
    ]) {
      const t = engineNoteText(e);
      expect(t).toBe(e);
      expect(t.split("다시 설치").length - 1).toBe(1);
    }
  });
});
