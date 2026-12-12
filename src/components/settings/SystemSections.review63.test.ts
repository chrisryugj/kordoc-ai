/** 63차 리뷰 L6: 엔진 점검 결과에 worker_compare·preview_session 같은 영어 단계 이름과 "5197B" 가 보였다.
 *  엔진(core/system selftest)의 모든 단계 이름에 화면 이름이 있는지, 단계 설명에 영어 단위가 없는지 본다 */
import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";

vi.mock("../../state/app", () => ({ useApp: () => ({}) }));
vi.mock("../../lib/rpc", () => ({ rpc: vi.fn(), errorText: String, isAbort: () => false }));
const { STEP_LABEL } = await import("./SystemSections");
const engine = readFileSync(new URL("../../../node-sidecar/src/core/system/index.ts", import.meta.url), "utf8");

describe("엔진 점검 단계 이름", () => {
  it("엔진의 모든 단계에 한국어 화면 이름이 있다", () => {
    const names = [...engine.matchAll(/step\(steps, '([a-z_]+)'/g)].map((m) => m[1]);
    expect(names.length).toBeGreaterThan(5);
    for (const n of names) expect(STEP_LABEL[n], n).toMatch(/[가-힣]/);
  });

  it("단계 설명에 바이트 수를 영어 단위(B)로 적지 않는다", () => {
    expect(engine).not.toMatch(/byteLength\}B`/);
  });
});
