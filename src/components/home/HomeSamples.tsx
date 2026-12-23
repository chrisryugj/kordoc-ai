/** 예제로 해 보기 — 서무 업무 시연 흐름을 예제 문서 묶음(samples_list)으로 한 번에 */

import { useEffect, useState } from "react";
import { FlaskConical } from "lucide-react";
import { useApp } from "../../state/app";
import { rpc } from "../../lib/rpc";
import { baseName } from "../../lib/format";
import type { RpcResult } from "../../lib/contract";
import { Button } from "../ui/Button";
import { VersionsDialog } from "../agent/VersionsDialog";

type Samples = RpcResult<"samples_list">;
type Scenario = Samples["scenarios"][number];

/** 번호는 보이는 차례대로 (AI 가 꺼져 순서가 바뀌어도 ①부터 이어지게: 예제마다 번호를 붙이면 ①③④⑥②⑤ 로 보였다) */
const MARK = ["①", "②", "③", "④", "⑤", "⑥", "⑦", "⑧", "⑨"];
/** AI 가 있어야 하는 예제 (꺼져 있으면 "AI 필요" 표시, AI 없이 되는 예제를 위로) */
const NEEDS_AI = new Set<Scenario["id"]>(["reply", "summary"]);

/** 예제 시나리오 하나 시작 — 홈 예제 목록과 첫 실행 "예제로 연습"이 같이 쓴다 */
export function useStartSample() {
  const { ai, startCreate, startBatch, openDocs, toast } = useApp();
  /** aiOn: 부른 쪽이 AI 상태를 더 잘 알 때(첫 실행 마법사가 방금 저장한 AI). 없으면 지금 화면의 AI 상태 */
  return (s: Scenario, aiOn: boolean = !!ai?.configured) => {
    if (!s.files.length) { toast("예제 파일을 찾지 못했습니다. 앱을 다시 설치해 보세요.", "error"); return; }
    // AI 가 꺼져 있으면 회신은 서식함 기안문으로 (막다른 "AI가 연결되지 않았습니다" 화면 대신)
    if (s.id === "reply" && !aiOn) { toast("AI가 꺼져 있어 서식함의 기안문으로 회신을 씁니다. AI를 켜면 초안까지 씁니다.", "info"); startCreate({ route: "library" }); }
    else if (s.id === "reply") startCreate({ route: "ai", kind: "reply", references: [s.files[0]] });
    else if (s.id === "collect") startBatch({ paths: s.files, task: "collect" });
    else if (s.id === "precheck") openDocs([s.files[0]], { tool: "review", run: "precheck" });
    else if (s.id === "redact") openDocs([s.files[0]], { tool: "redact", run: "redact" });
    else openDocs([s.files[0]], { tool: "ai", run: "summarize" });
  };
}

export function HomeSamples({ collapsed = false }: { collapsed?: boolean }) {
  const { ready, ai, engine, toast } = useApp();
  const aiOff = !ai?.configured;
  const [samples, setSamples] = useState<Samples | null>(null);
  const start = useStartSample();
  // 최종본 찾기는 AI 없이 창에서 (판 계보·앞 판과 비교)
  const [ver, setVer] = useState<string | null>(null);

  useEffect(() => {
    if (!ready) return;
    rpc("samples_list", {}).then(setSamples).catch(() => setSamples(null));
  }, [ready]);

  // AI 가 꺼져 있으면 AI 없이 되는 예제를 위로
  const scenarios = samples ? (aiOff ? [...samples.scenarios].sort((a, b) => Number(NEEDS_AI.has(a.id)) - Number(NEEDS_AI.has(b.id))) : samples.scenarios) : [];
  const body = (
    <>
      {!samples ? (
        <p className="kd-text kd-muted py-3">{ready ? "예제 문서 묶음을 찾지 못했습니다. 앱을 다시 설치해 보세요."
          // 멈춘 까닭과 다시 켜기는 홈 맨 위 안내(EngineNote)에
          : engine.status === "error" ? "문서 엔진이 멈춰 예제를 보이지 못했습니다. 맨 위 안내에서 다시 켜세요." : "문서 엔진을 켜는 중입니다."}</p>
      ) : (
        <>
          <div className="kd-rows">
            {scenarios.map((s, i) => (
              <div key={s.id} className="kd-row">
                <span className="kd-sample-n" aria-hidden="true">{MARK[i]}</span>
                <span className="kd-row-main">
                  <span className="kd-row-title block">{s.title}{NEEDS_AI.has(s.id) && aiOff && <span className="kd-badge ml-1.5" data-tone="warn">AI 필요</span>}</span>
                  <span className="kd-row-desc block">{s.description}</span>
                </span>
                <span className="kd-row-aside">
                  <Button variant="secondary" size="sm" onClick={() => (s.id === "versions" ? setVer(s.files[0] ?? null) : start(s))}>해 보기</Button>
                </span>
              </div>
            ))}
          </div>
          {samples.note && <p className="kd-small kd-muted mt-2">{samples.note}</p>}
          {/* 예제를 새 판으로 바꾸며 남긴 백업: 고쳐 저장한 예제가 .bak 으로 옮겨졌는데 어디에도 보이지 않았다 */}
          {samples.backups?.length ? (
            <p className="kd-small kd-muted mt-2" data-sample-backups>
              예제 문서를 새 판으로 바꿨습니다. 고쳐 저장한 예제 {samples.backups.length}개는 예제 폴더에 {baseName(samples.backups[0])}{samples.backups.length > 1 ? ` 외 ${samples.backups.length - 1}개` : ""} 이름으로 남겼습니다.{" "}
              <button type="button" className="kd-link" onClick={() => void rpc("reveal_file", { path: samples.backups![0] }).catch(() => toast("예제 폴더를 열지 못했습니다. 파일 탐색기에서 직접 여세요.", "error"))}>폴더에서 보기</button>
            </p>
          ) : null}
          <VersionsDialog path={ver} onClose={() => setVer(null)} />
        </>
      )}
    </>
  );
  // 문서를 한 번 연 뒤에도 예제는 접어서 남긴다 (AI 가 필요한 예제를 먼저 눌러 본 사람이 AI 없이 되는 예제로 돌아갈 길이 사라졌다)
  if (collapsed) {
    return (
      <details className="kd-home-block">
        <summary className="kd-h2 flex items-center gap-2"><FlaskConical size={16} className="kd-muted" /> 예제로 해 보기{samples ? ` (${samples.scenarios.length})` : ""}</summary>
        {body}
      </details>
    );
  }
  return (
    <section className="kd-home-block" aria-labelledby="samples-t">
      <div className="kd-block-head">
        <h2 id="samples-t" className="kd-h2 flex items-center gap-2"><FlaskConical size={16} className="kd-muted" /> 예제로 해 보기</h2>
      </div>
      {body}
    </section>
  );
}
