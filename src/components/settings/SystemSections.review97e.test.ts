/** 97차 5회(k21): 설정 "덮어쓰기 전 백업 위치" 의 설명이 한글 편집기 저장·문서 수합만 적었다.
 *  97차에 저장 창에서 고른 있는 파일을 덮는 길(다른 이름으로 저장·PDF로 저장·합본·서식 채우기)도 같은 백업 규칙(core/files/backup.ts)을 거쳐
 *  이 폴더에 .bak 을 남기게 되었는데, 설명만 보면 그 백업이 어디로 가는지 알 수 없다 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const screen = readFileSync(new URL("./SystemSections.tsx", import.meta.url), "utf8");
const engine = readFileSync(new URL("../../../node-sidecar/src/core/files/backup.ts", import.meta.url), "utf8");

describe("덮어쓰기 전 백업 위치 설명", () => {
  it("저장 창에서 고른 파일에 저장할 때도 여기에 남긴다고 적는다", () => {
    // 엔진: 저장 창에서 고른 파일을 덮는 두 길이 설정한 백업 폴더(backup_dir)를 같이 쓴다
    expect(engine).toMatch(/export async function writeFileBacked/);
    expect(engine).toMatch(/export async function overwriteBacked/);
    const hint = /덮어쓰기 전 백업 위치[^\n]*hint="([^"]+)"/.exec(screen)?.[1] ?? "";
    expect(hint).toContain("한글 편집기 저장");
    expect(hint).toContain("문서 수합");
    expect(hint).toContain("저장 창에서 고른 파일");
  });
});
