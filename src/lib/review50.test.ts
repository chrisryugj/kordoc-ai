/** 50차 리뷰 L3: 엔진이 다시 켜진 뒤 표 다시 받기가 한 번 실패하면 다시 시도하지 않아, HWPX 는 바깥 고친 판을 묻지 않고 덮고
 *  HWP 는 "잠시 뒤 다시 저장하세요" 가 끝없이 났다. 저장이 그 거절을 받으면 표를 다시 받아(editor_open expect_mtime_ms) 한 번 더 */

import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";

vi.mock("./rpc", () => ({ errorText: (e: unknown) => (e instanceof Error ? e.message : String(e)) }));
const { writeWithToken } = await import("./editor-write");

// 엔진 문장 (node-sidecar core/hwp-save 의 EDITOR_REOPEN_NEEDED·EDITOR_RECHECK_NEEDED·CHANGED_OUTSIDE 앞머리)
const REOPEN = "편집기 엔진이 다시 시작돼 이 문서의 저장 보정 정보가 없어졌습니다. 잠시 뒤 다시 저장하세요.";
const RECHECK = "편집기 엔진이 다시 시작돼 이 문서를 연 뒤 다른 프로그램에서 고쳤는지 확인하지 못해 저장하지 않았습니다. 다시 저장하세요.";
const OUTSIDE = "편집기로 연 뒤 다른 프로그램에서 고쳐 저장한 파일입니다.";

/** 엔진 흉내: 아는 표만 받고, 새 표는 바깥 고침이 있으면 묻는다 */
function engine(o: { live: Set<string>; outside?: boolean; reopenFails?: boolean }) {
  const calls: string[] = [];
  let n = 0;
  return {
    calls,
    write: async (token: string | undefined, force: boolean) => {
      calls.push(`write ${token}${force ? " force" : ""}`);
      if (token && !o.live.has(token)) throw new Error(o.outside === undefined ? REOPEN : RECHECK);
      if (o.outside && !force) throw new Error(OUTSIDE);
      return { path: "/문서/보고.hwp" };
    },
    reopen: async () => {
      calls.push("reopen");
      if (o.reopenFails) throw new Error("파일을 읽지 못했습니다");
      const t = `새표${++n}`;
      o.live.add(t);
      return t;
    },
  };
}

describe("L3 표가 없어진 세션의 저장", () => {
  it("HWP: 옛 표로 거절되면 표를 다시 받아 한 번 더 저장한다 (끝없는 '잠시 뒤 다시 저장하세요' 없이)", async () => {
    const e = engine({ live: new Set() });
    const confirm = vi.fn(async () => {});
    await expect(writeWithToken({ token: "옛표", write: e.write, reopen: e.reopen, confirm })).resolves.toEqual({ path: "/문서/보고.hwp" });
    expect(e.calls).toEqual(["write 옛표", "reopen", "write 새표1"]);
    expect(confirm).not.toHaveBeenCalled();
  });

  it("HWPX: 다시 받은 표가 바깥 고침을 알리면 묻고, 덮어쓰기를 고르면 새 표로 덮는다", async () => {
    const e = engine({ live: new Set(), outside: true });
    const confirm = vi.fn(async () => {});
    await writeWithToken({ token: "옛표", write: e.write, reopen: e.reopen, confirm });
    expect(confirm).toHaveBeenCalledOnce();
    expect(e.calls).toEqual(["write 옛표", "reopen", "write 새표1", "write 새표1 force"]);
  });

  it("묻기에서 취소하면 덮지 않는다", async () => {
    const e = engine({ live: new Set(), outside: true });
    const confirm = async () => { throw new Error("저장하지 않았습니다."); };
    await expect(writeWithToken({ token: "옛표", write: e.write, reopen: e.reopen, confirm })).rejects.toThrow("저장하지 않았습니다.");
    expect(e.calls.some((c) => c.endsWith("force"))).toBe(false);
  });

  it("표를 다시 받지 못하면 엔진 문장을 그대로 알리고, 다음 저장 때 또 다시 받는다", async () => {
    const live = new Set<string>();
    const e = engine({ live, reopenFails: true });
    const confirm = async () => {};
    await expect(writeWithToken({ token: "옛표", write: e.write, reopen: e.reopen, confirm })).rejects.toThrow(REOPEN);
    const e2 = engine({ live });
    await expect(writeWithToken({ token: "옛표", write: e2.write, reopen: e2.reopen, confirm })).resolves.toBeTruthy();
  });

  it("공문 만들기 저장(saveTo)이 이 길로 저장하고, 다시 받을 때 앱이 알던 해시와 수정 시각을 넘긴다", () => {
    const src = readFileSync(new URL("../components/create/session.tsx", import.meta.url), "utf-8");
    const save = src.slice(src.indexOf("const saveTo = useCallback"), src.indexOf("const suggestedName"));
    expect(save).toContain("writeWithToken(");
    expect(save).toMatch(/reopen: async \(\) => \{[^}]*rpc\("editor_open", \{ path: session\.path, \.\.\.\(session\.diskSha \? \{ expect_sha256: session\.diskSha \} : \{\}\), \.\.\.\(session\.diskMtime !== undefined \? \{ expect_mtime_ms: session\.diskMtime \}/);
  });
});
