/** 상태 부품 — 글로도 알리는 상태 줄, 알림 상자, 비어 있음, 작업 진행, 저장한 파일 */

import { useEffect, useRef, useState, type ReactNode, type Ref, type RefObject } from "react";
import { AlertTriangle, CheckCircle2, CircleAlert, ExternalLink, Eye, FolderOpen, Info, Loader2, Square, XCircle } from "lucide-react";
import { Button } from "../ui/Button";
import type { Progress } from "../../lib/rpc";
import { rpc, errorText } from "../../lib/rpc";
import { baseName } from "../../lib/format";
import { useApp } from "../../state/app";
import { useFileMenu } from "./file-menu";

type Tone = "ok" | "warn" | "err" | "busy" | "info" | "muted";

export function StatusLine({ tone, children }: { tone: Tone; children: ReactNode }) {
  const icon = tone === "ok" ? <CheckCircle2 size={14} />
    : tone === "warn" ? <AlertTriangle size={14} />
    : tone === "err" ? <XCircle size={14} />
    : tone === "busy" ? <Loader2 size={14} className="kd-spin" />
    : <Info size={14} />;
  return <span className="kd-status" data-tone={tone}>{icon}<span>{children}</span></span>;
}

export function Note({ tone = "info", children, ref }: { tone?: "info" | "warn" | "err" | "ok"; children: ReactNode; ref?: Ref<HTMLDivElement> }) {
  const icon = tone === "warn" ? <AlertTriangle size={15} /> : tone === "err" ? <CircleAlert size={15} /> : tone === "ok" ? <CheckCircle2 size={15} /> : <Info size={15} />;
  // 경고도 화면 읽기 프로그램에 알린다 (결과 옆에 늦게 뜨는 경고가 읽히지 않으면 눈으로만 알 수 있다)
  return <div ref={ref} tabIndex={ref ? -1 : undefined} className="kd-note" data-tone={tone} role={tone === "err" ? "alert" : tone === "warn" ? "status" : undefined}>{icon}<div className="min-w-0 flex-1">{children}</div></div>;
}

export function Empty({ icon, title, children, action }: { icon?: ReactNode; title: string; children?: ReactNode; action?: ReactNode }) {
  return (
    <div className="kd-empty">
      {icon && <div className="kd-empty-icon" aria-hidden="true">{icon}</div>}
      <p className="kd-empty-title">{title}</p>
      {children && <p>{children}</p>}
      {action && <div className="mt-2 flex flex-wrap justify-center gap-2">{action}</div>}
    </div>
  );
}

/** 초점이 갈 곳을 잃었으면(누른 시작 단추가 진행 표시로 바뀌어 사라졌거나 막힘) 이 자리로 받는다.
 *  다른 칸에 둔 초점은 빼앗지 않고, 화면을 굴리지 않는다(저절로 도는 일의 진행 표시가 긴 화면을 끌어내리지 않게) */
function useTakeLostFocus(ref: RefObject<HTMLElement | null>, shown: unknown = true) {
  useEffect(() => {
    if (!shown) return;
    const a = document.activeElement;
    if (!a || a === document.body || (a instanceof HTMLButtonElement && a.disabled)) ref.current?.focus({ preventScroll: true });
  }, [ref, shown]);
}

/** 진행 중 표시 + 멈추기 */
export function Working({ label, progress, onCancel }: { label: string; progress?: Progress | null; onCancel?: () => void }) {
  const pct = progress && progress.total > 0 ? Math.round((progress.current / progress.total) * 100) : null;
  const box = useRef<HTMLDivElement>(null);
  useTakeLostFocus(box);
  // 화면 읽기 프로그램에는 단계가 바뀔 때만 읽힌다(숫자만 다른 글은 같은 단계): 진행 글 전체를 알림 자리에 두면 퍼센트·건수가 바뀔 때마다 읽었다
  const text = progress?.message || label;
  const stage = text.replace(/[\d.,/%()]+/g, "").trim();
  const [said, setSaid] = useState({ stage, text });
  if (said.stage !== stage) setSaid({ stage, text });
  return (
    <div ref={box} tabIndex={-1} className="flex flex-col gap-2">
      <span className="sr-only" aria-live="polite">{said.text}</span>
      <div className="flex items-center justify-between gap-3">
        <StatusLine tone="busy">{progress?.message || label}{pct != null ? ` (${pct}%)` : ""}</StatusLine>
        {onCancel && (
          <Button variant="ghost" size="sm" onClick={onCancel}>
            <Square size={12} /> 멈추기
          </Button>
        )}
      </div>
      <div className="kd-progress" data-indeterminate={pct == null} role="progressbar" aria-label={label} aria-valuenow={pct ?? undefined} aria-valuemin={0} aria-valuemax={100}>
        <div style={pct != null ? { width: `${pct}%` } : undefined} />
      </div>
    </div>
  );
}

export function ErrorLine({ message }: { message: string }) {
  // 일이 실패·멈춰 진행 표시가 사라지면 잃은 초점은 이 알림으로
  const box = useRef<HTMLDivElement>(null);
  useTakeLostFocus(box, message);
  if (!message) return null;
  return <Note ref={box} tone={message === "멈췄습니다" ? "info" : "err"}>{message}</Note>;
}

/** 저장한 파일 한 줄 — 파일 열기·폴더에서 보기 */
/** 저장한 파일 카드. 사본을 만든 도구는 모두 이 모양으로: 무엇을 했는지 · 파일 이름 · 앱 안에서 보기(view) · 열기 · 폴더 · 바뀐 내용(children) */
export function SavedFile({ path, label = "저장했습니다", folder, view, children }: {
  path: string; label?: string; folder?: boolean;
  /** 앱 안에서 사본을 보는 단추 (문서 화면에 열고 점검 결과까지) */
  view?: { label: string; onClick: () => void; tip?: string };
  children?: ReactNode;
}) {
  const { toast } = useApp();
  const menu = useFileMenu();
  // 파일을 옮겼거나 지웠으면 열리지 않는다 → 아무 일도 안 일어나는 것처럼 보이지 않게 알린다
  const fail = (e: unknown) => toast(errorText(e), "error");
  // 다 됐다는 것을 화면 읽기 프로그램이 읽게 status 자리로, 진행 표시가 사라져 잃은 초점은 이 카드로
  const card = useRef<HTMLDivElement>(null);
  useTakeLostFocus(card);
  return (
    <div ref={card} tabIndex={-1} role="status" className="kd-note" data-tone="ok" onContextMenu={(e) => menu.open(e, path, { folder })}>
      <CheckCircle2 size={15} />
      <div className="min-w-0 flex-1">
        <div className="font-semibold">{label}</div>
        <div className="kd-path mt-0.5" title={path}>{folder ? path : baseName(path)}</div>
        <div className="mt-2 flex flex-wrap gap-1.5">
          {view && <Button size="sm" onClick={view.onClick} data-tip={view.tip}><Eye size={13} /> {view.label}</Button>}
          {!folder && (
            <Button variant="secondary" size="sm" onClick={() => void rpc("open_file", { path }).catch(fail)} data-tip="이 PC의 기본 프로그램(한글 등)으로 엽니다">
              <ExternalLink size={13} /> 열기
            </Button>
          )}
          <Button variant="secondary" size="sm" onClick={() => void (folder ? rpc("open_folder", { path }) : rpc("reveal_file", { path })).catch(fail)}>
            <FolderOpen size={13} /> 폴더에서 보기
          </Button>
        </div>
        {children && <div className="mt-2">{children}</div>}
      </div>
    </div>
  );
}
