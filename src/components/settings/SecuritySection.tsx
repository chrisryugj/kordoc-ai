/**
 * 라. 보안 — 폐쇄망 모드, AI 처리 위치, 자동 마스킹, 이번 엔진 실행에서 허용한 외부 요청 수,
 * 최근 통신 기록, 사용 통계 전송 없음, 데이터 위치. 직접 눌러 확인하는 화면이라 있는 그대로 보여 준다.
 */

import { useCallback, useEffect, useState } from "react";
import { CheckCircle2, Eraser, FolderOpen, RefreshCw, ShieldAlert, ShieldCheck } from "lucide-react";
import { Modal } from "../ui/Modal";
import { wipeTraces } from "../../lib/wipe";
import { canQuit } from "../../lib/quit";
import type { SecurityStatus } from "../../lib/contract";
import { useApp } from "../../state/app";
import { useSectionMark } from "./marks";
import { rpc, errorText } from "../../lib/rpc";
import { num } from "../../lib/format";
import { RECENT_OFF, recentOff, writePref } from "../../lib/recent";
import { Button } from "../ui/Button";
import { Section, Switch } from "../common/Field";
import { ErrorLine } from "../common/Status";
import { lockProps, useLocked } from "./PolicyLock";

const WHERE: Record<string, string> = {
  embedded: "이 PC에서 · 내장 AI", local: "이 PC에서 · 켜 둔 AI 프로그램", openai: "기관 AI 서버", gemini: "외부 AI · Google API 키", anthropic: "외부 AI · Anthropic API 키",
  "claude-code": "외부 AI · 구독 계정 (Claude Code, Anthropic 서버)", codex: "외부 AI · 구독 계정 (Codex, OpenAI 서버)", "gemini-cli": "외부 AI · 구독 계정 (Antigravity CLI, Google 서버)", none: "AI를 쓰지 않음",
};

function clock(iso: string) {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleTimeString("ko-KR", { hour: "2-digit", minute: "2-digit", second: "2-digit" });
}

export function SecuritySection({ active }: { active: boolean }) {
  const mark = useSectionMark("set-sec");
  const { settings, saveSettings, uiMode, clearRecent } = useApp();
  const [keepRecent, setKeepRecent] = useState(() => !recentOff());
  const [st, setSt] = useState<SecurityStatus | null>(null);
  const [error, setError] = useState("");
  const [checkedAt, setCheckedAt] = useState(0);
  const lk = useLocked();
  const [wipeAsk, setWipeAsk] = useState(false);
  const [wiping, setWiping] = useState(false);
  const [wipeError, setWipeError] = useState("");

  const wipe = async () => {
    setWiping(true);
    setWipeError("");
    try {
      // 저장 안 한 편집기 문서·채운 값이 있으면 끄기 전과 같이 먼저 묻는다 (복구 사본까지 지우고 다시 불러와 그대로 사라졌다)
      if (!(await canQuit())) { setWiping(false); return; }
      const { skipped } = await wipeTraces();
      if (skipped) {
        setWipeError(`작업 흔적 ${num(skipped)}건을 지우지 못했습니다. 진행 중인 작업을 마치고 저장소 접근 권한을 확인한 뒤 다시 지우세요.`);
        setWiping(false);
        return;
      }
      // 화면에 떠 있는 대화·최근 목록·열린 문서도 비운다
      window.location.reload();
    } catch (e) {
      setWipeError(`지우지 못했습니다: ${errorText(e)}`);
      setWiping(false);
    }
  };

  const refresh = useCallback(async () => {
    try { setSt(await rpc("security_status", {})); setError(""); setCheckedAt(Date.now()); }
    catch (e) { setError(errorText(e)); }
  }, []);
  useEffect(() => { if (active) void refresh(); }, [active, refresh, settings?.privacy.offline, settings?.ai.provider]);

  const zero = st?.external_sent === 0;

  return (
    <Section id="set-sec" mark={mark} title="보안" sub="문서 처리 위치와 외부 연결 허용 여부를 확인합니다."
      aside={<Button variant="secondary" size="sm" onClick={() => void refresh()}><RefreshCw size={13} /> 다시 확인</Button>}>
      <ErrorLine message={error} />
      {st && (
        <div className="flex flex-col gap-5">
          <div className="kd-sec-hero" data-ok={zero}>
            {zero ? <CheckCircle2 size={28} /> : <ShieldAlert size={28} />}
            <div className="min-w-0">
              <p className="kd-sec-big">이번 엔진 실행에서 허용한 외부 요청 <b className="kd-num">{num(st.external_sent)}건</b></p>
              <p className="kd-small kd-muted">연결을 허용한 횟수입니다. 실제 전송 여부는 확인할 수 없습니다. 확인 시각 {checkedAt ? new Date(checkedAt).toLocaleTimeString("ko-KR") : ""}</p>
            </div>
          </div>

          <dl className="kd-dl kd-dl-wide">
            <div><dt>폐쇄망 모드</dt><dd>{st.offline ? <span className="kd-status" data-tone="ok"><ShieldCheck size={14} /> 켜짐: 인터넷으로 나가는 연결을 모두 막습니다</span> : "꺼짐: 외부 AI·법령 확인·모델 받기를 허용합니다"}</dd></div>
            <div><dt>AI 처리 위치</dt><dd>{WHERE[st.ai_provider] ?? st.ai_provider}{st.ai_is_cloud ? " · 문서 내용이 인터넷으로 나갑니다" : ""}</dd></div>
            <div><dt>보내기 전 자동 가림</dt><dd>{st.ai_is_cloud ? (st.redact_before_cloud ? "켜짐: 개인정보를 가린 뒤 보냅니다" : "꺼짐: 원문이 그대로 나갑니다") : `${st.redact_before_cloud ? "켜짐" : "꺼짐"} (지금은 외부 AI를 쓰지 않아 해당 없음)`}</dd></div>
            <div><dt>연결한 AI 도구</dt><dd>문서 글을 가리지 않은 원문으로 줍니다. 기관 정책으로 자동 가림을 잠그면 가려서 줍니다.</dd></div>
            <div><dt>사용 통계 전송</dt><dd>없음: 사용 기록·통계를 어디에도 보내지 않습니다</dd></div>
            <div><dt>데이터 위치</dt><dd className="flex flex-wrap items-center gap-2"><span className="kd-path">{st.data_dir}</span><button type="button" className="kd-link kd-small" onClick={() => void rpc("open_folder", { path: st.data_dir }).catch(() => undefined)}><FolderOpen size={12} className="inline -mt-0.5" /> 열기</button></dd></div>
          </dl>

          <Switch {...lockProps("폐쇄망 모드", lk("privacy.offline"))} desc="켜면 외부 AI·법령 확인·모델 받기를 막고 기관 안 주소와 이 PC로만 연결합니다."
            checked={settings?.privacy.offline ?? false} onChange={(v) => void saveSettings({ privacy: { offline: v } })} />

          {/* 쉬운 화면은 위 요약(허용한 외부 요청 N건)만, 주소 표는 접어 둔다 (127.0.0.1 같은 주소는 처음 쓰는 사람에게 뜻이 없다) */}
          <details className="kd-advanced" open={uiMode === "full"}>
            <summary className="kd-label mb-2">최근 통신 기록 ({num(st.recent.length)}건)</summary>
            {st.recent.length === 0 ? <p className="kd-small kd-muted">이번 엔진 실행에서 기록한 연결 요청이 없습니다.</p> : (
              <table className="kd-table">
                <thead><tr><th>시각</th><th>주소</th><th>외부 주소</th><th>연결 정책</th></tr></thead>
                <tbody>
                  {st.recent.map((r, i) => (
                    <tr key={i}>
                      <td className="kd-num kd-small">{clock(r.at)}</td>
                      <td className="kd-small" style={{ wordBreak: "break-all" }}>{r.host}</td>
                      <td className="kd-small">{r.external ? "예 (인터넷)" : "아니요"}</td>
                      <td>{r.allowed ? <span className="kd-badge" data-tone={r.external ? "warn" : "ok"}>허용</span> : <span className="kd-badge" data-tone="err">막음</span>}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </details>
        </div>
      )}
      <div className="mt-5">
        <Switch label="최근 문서 기록 남기기" desc="여럿이 같이 쓰는 PC에서 끄면 연 문서를 홈의 최근 문서에 적지 않고, 지금까지 적은 목록도 지웁니다."
          checked={keepRecent} onChange={(v) => { writePref(RECENT_OFF, !v); setKeepRecent(v); if (!v) clearRecent(); }} />
      </div>
      <div className="flex flex-wrap items-center gap-3 mt-5">
        <div className="min-w-0 flex-1">
          <h3 className="kd-label">이 PC의 작업 흔적</h3>
          <p className="kd-small kd-muted">AI 대화, 최근 문서, 만든 파일의 경로 기록, 복구·작업 사본, 임시 파일, 편집기 자동 저장을 지웁니다. 공용 PC를 쓰거나 PC를 반납하기 전에 씁니다.</p>
        </div>
        <Button variant="secondary" size="sm" onClick={() => setWipeAsk(true)}><Eraser size={13} /> 모두 지우기</Button>
      </div>
      <Modal isOpen={wipeAsk} onClose={() => { if (!wiping) setWipeAsk(false); }} title="작업 흔적 모두 지우기" size="sm"
        footer={<div className="flex justify-end gap-2"><Button variant="secondary" disabled={wiping} onClick={() => setWipeAsk(false)}>취소</Button><Button variant="danger" disabled={wiping} onClick={() => void wipe()}>{wiping ? "지우는 중" : "지우기"}</Button></div>}>
        <div className="kd-text flex flex-col gap-2">
          <ErrorLine message={wipeError} />
          <p>이 PC에 남은 AI 대화, 최근 문서 목록, 앱이 저장하거나 만든 파일의 경로 기록, 저장하지 않은 문서의 복구 사본, 새로 쓰기 작업 사본, 임시 파일, 편집기 자동 저장을 지웁니다. 지우면 되돌리지 못합니다.</p>
          <p>열려 있는 문서와 대화는 닫힙니다. 저장하지 않은 문서는 먼저 저장하세요.</p>
          <p className="kd-small kd-muted">설정(기관 정보·AI 키), 서식·문체, 내 지시문, 받은 공문 목록, 저장한 결과 파일은 남깁니다.</p>
        </div>
      </Modal>
    </Section>
  );
}
