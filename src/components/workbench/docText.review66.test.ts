/** 66차: 큰 엑셀을 열자마자 글로 바꾸고(시트 수를 쪽 수로 보아 "쪽 적은 문서"로 봄) 그 글을 앱이 켜진 내내 들고 있었다 */
import { describe, expect, it, vi } from "vitest";

const calls = vi.hoisted(() => [] as string[]);
vi.mock("../../lib/rpc", () => ({ rpc: vi.fn(async (_m: string, p: { path: string }) => { calls.push(p.path); return { content: p.path.includes("big") ? "가".repeat(1_000_001) : "글" }; }) }));
const { docText, pagedDoc } = await import("./docText");

const info = (o: Record<string, unknown>) => ({ path: "", name: "", format: "hwpx", size: 10, page_count: 2, has_layout: true, warnings: [], encrypted: false, ...o }) as never;
const doc = (path: string) => ({ path, name: path, format: "hwpx" }) as never;

describe("문서 글", () => {
  it("쪽 수는 조판 정보가 있는 문서에서만 쪽으로 본다(엑셀 시트 수는 아니다)", () => {
    expect(pagedDoc(info({}))).toBe(true);
    expect(pagedDoc(info({ format: "xlsx", page_count: 3, has_layout: false }))).toBe(false);
  });

  it("아주 긴 글은 담지 않고, 담는 글 수에 상한이 있다", async () => {
    await docText(doc("/big.xlsx"), info({ size: 1 }));
    await docText(doc("/big.xlsx"), info({ size: 1 }));
    expect(calls.filter((c) => c === "/big.xlsx")).toHaveLength(2);
    for (let i = 0; i < 10; i++) await docText(doc(`/작은${i}.hwpx`), info({}));
    await docText(doc("/작은0.hwpx"), info({}));
    // 앞 것은 밀려나 다시 뽑는다
    expect(calls.filter((c) => c === "/작은0.hwpx")).toHaveLength(2);
    await docText(doc("/작은9.hwpx"), info({}));
    expect(calls.filter((c) => c === "/작은9.hwpx")).toHaveLength(1);
  });
});
