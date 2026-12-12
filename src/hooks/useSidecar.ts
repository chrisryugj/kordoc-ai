import { useState, useEffect, useCallback } from "react";
import { invokeCmd, isTauri, listenEvent } from "../lib/rpc";
import { claimEngineRestart, noteEngineDown, noteEngineReady, resetEngineRestarts } from "../lib/engine-restarts";

/** Rust SidecarStatus 직렬화: Stopped→"stopped", Ready→"ready", Error(msg)→{"error":"msg"} */
export type SidecarStatus = "stopped" | "starting" | "ready" | "error";

/** Rust 오류는 이미 한국어 문장이다. 상태 표시용 짧은 값("프로세스 종료됨")만 문장으로 */
function translateError(msg: string): string {
  if (msg.includes("프로세스 종료됨")) return "문서 엔진이 멈췄습니다";
  return msg;
}

/** 엔진 상태 감시: 3초마다(켜는 중이면 0.2초마다) 확인하고, 멈추면 스스로 다시 켠다. 켜진 뒤 1분을 못 넘기고 또 멈추면 세 번까지, 갈수록 늦게
 *  (셈은 lib/engine-restarts: 죽은 엔진에 보낸 읽기 호출의 다시 켜기와 함께 센다) */
export function useSidecar() {
  const [status, setStatus] = useState<SidecarStatus>(isTauri ? "starting" : "ready");
  const [errorMessage, setErrorMessage] = useState("");

  useEffect(() => {
    if (!isTauri) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;

    const check = async () => {
      if (cancelled) return;
      /** 켜는 중(또는 아직 답 없음)이면 0.2초 뒤 다시 본다: 엔진이 0.3초에 켜져도 3초 주기를 기다려 화면·빠른 동작·카드 창이 늦게 준비됐다 */
      let soon = true;
      try {
        const s = await invokeCmd<SidecarStatus | { error: string }>("sidecar_status");
        if (cancelled) return;
        soon = s === "starting" || s === "stopped";
        if (typeof s === "object" && s !== null && "error" in s) {
          noteEngineDown();
          setStatus("error");
          setErrorMessage(translateError(s.error || "알 수 없는 오류"));
          if (claimEngineRestart()) {
            try { await invokeCmd("sidecar_start"); if (!cancelled) setStatus("starting"); soon = true; } catch { /* 다음 확인에서 다시 */ }
          }
        } else {
          setStatus(s);
          if (s === "ready") { noteEngineReady(); setErrorMessage(""); }
        }
      } catch {
        /* 아직 준비 전 */
      }
      if (!cancelled) timer = setTimeout(check, soon ? 200 : 3000);
    };
    void check();

    const off = listenEvent<string>("sidecar:error", (payload) => {
      setStatus("error");
      setErrorMessage(translateError(payload || "문서 엔진을 시작하지 못했습니다"));
    });
    return () => { cancelled = true; if (timer) clearTimeout(timer); off(); };
  }, []);

  const restart = useCallback(() => {
    resetEngineRestarts();
    // 사용자가 누른 다시 켜기는 앞 오류 글을 비운다: 또 멈추면 그 결과를 새로 알린다 (EngineNote 는 오류 글이 남은 켜는 중에 안내를 그대로 둔다)
    setErrorMessage("");
    setStatus("starting");
    invokeCmd("sidecar_start").catch((e) => { setStatus("error"); setErrorMessage(translateError(String(e))); });
  }, []);

  return { status, errorMessage, restart };
}
