/** 폴더 지켜보기 — 받은 문서 폴더에 새 파일이 들어오면 자동으로 글로 바꾼다 (watch_*) */

import { useCallback, useEffect, useState } from "react";
import { Eye, FolderOpen, Square } from "lucide-react";
import { useApp } from "../../state/app";
import { rpc, errorText, onNotify } from "../../lib/rpc";
import { pickFolder } from "../../lib/native";
import { backupNotice, baseName, num } from "../../lib/format";
import { Button } from "../ui/Button";
import { Field, Seg } from "../common/Field";
import { ErrorLine, Note, StatusLine } from "../common/Status";

const FORMAT_LABEL: Record<string, string> = { md: "제목·표 살린 글", html: "웹 페이지", txt: "글자만" };

type Watch = { id: string; dir: string; out_dir: string; format: string; processed: number; started_at: string };
type Event = { id: string; path: string; ok: boolean; output_path?: string; backup_path?: string; error?: string; at: number };

export function WatchPanel({ active, onCount }: { active: boolean; onCount: (n: number) => void }) {
  const { ready, settings, noteWatches } = useApp();
  /** 담을 폴더를 고르지 않았을 때 엔진이 쓰는 곳: 설정에서 바꾼 저장 폴더, 기본 저장 위치 그대로거나 비었으면 지켜볼 폴더 안 "변환 결과"
   *  (core/watch startWatcher). 화면은 저장 위치가 기본값인지 알 수 없어 한쪽으로 잘라 말하지 않는다: 기본값인데 "설정의 저장 폴더"라고 적어
   *  결과를 엉뚱한 폴더에서 찾게 했다. 바꾼 저장 폴더가 지켜볼 폴더의 위이거나 다른 지켜보기와 겹칠 때도 엔진은 "변환 결과" 로 돌린다. 실제로 담는 곳은 지켜보는 폴더 줄에 엔진이 알려 준 대로 보인다 */
  const defaultOut = settings?.convert.output_dir ? "지켜볼 폴더 안 “변환 결과” (설정에서 저장 위치를 바꿨으면 대개 그 폴더. 시작하면 아래 담는 곳에 보입니다)" : "지켜볼 폴더 안 “변환 결과”";
  const [list, setList] = useState<Watch[]>([]);
  const [events, setEvents] = useState<Event[]>([]);
  const [dir, setDir] = useState("");
  const [outDir, setOutDir] = useState("");
  const [format, setFormat] = useState<"md" | "html" | "txt">("md");
  const [error, setError] = useState("");

  /** 엔진에 걸려 있는 목록을 읽는다. remember: 앱이 이 목록을 기억해 둔다 (엔진이 다시 켜지면 그 목록으로 다시 건다) */
  const refresh = useCallback(async (remember = true) => {
    try {
      const now = await rpc("watch_list", {});
      setList(now);
      if (remember || now.length) noteWatches(now);
    } catch (e) { setError(errorText(e)); }
  }, [noteWatches]);

  // 엔진이 (다시) 준비됐을 때의 첫 읽기는 기억을 덮지 않는다: 막 다시 켜진 엔진의 빈 목록이 기억한 목록을 지우면 다시 걸 것이 없어진다
  useEffect(() => { if (ready) void refresh(false); }, [ready, refresh]);
  useEffect(() => {
    const on = () => void refresh();
    window.addEventListener("kordoc:watches", on);
    return () => window.removeEventListener("kordoc:watches", on);
  }, [refresh]);
  useEffect(() => onCount(list.length), [list.length, onCount]);
  useEffect(() => onNotify("watch_event", (p) => {
    setEvents((prev) => [{ id: String(p.id), path: String(p.path), ok: !!p.ok, output_path: p.output_path as string | undefined, backup_path: p.backup_path as string | undefined, error: p.error as string | undefined, at: Date.now() }, ...prev].slice(0, 50));
    void refresh();
  }), [refresh]);

  const [starting, setStarting] = useState(false);
  const start = async () => {
    if (starting) return;
    setStarting(true);
    setError("");
    try {
      await rpc("watch_start", { dir, format, ...(outDir ? { out_dir: outDir } : {}) });
      setDir("");
      void refresh();
    } catch (e) { setError(errorText(e)); } finally { setStarting(false); }
  };
  const stop = async (id: string) => {
    try { await rpc("watch_stop", { id }); void refresh(); } catch (e) { setError(errorText(e)); }
  };

  if (!active) return null;
  return (
    <div className="flex flex-col gap-5">
      <p className="kd-text">받은 문서가 쌓이는 폴더를 고르면, 새 문서가 들어올 때마다 글 파일로 바꿔 둡니다. 앱 창을 닫아도 알림 영역에서 계속 지켜봅니다.</p>
      <div className="kd-panel flex flex-col gap-3 p-4">
        <Field label="지켜볼 폴더">
          <div className="kd-inset flex items-center gap-2 px-3 py-2">
            <FolderOpen size={14} className="kd-muted flex-none" />
            <span className="kd-path flex-1" title={dir || undefined}>{dir ? baseName(dir) : "아직 고르지 않았습니다"}</span>
            <button type="button" className="kd-link kd-small flex-none" onClick={() => void pickFolder().then((d) => d && setDir(d))}>고르기</button>
          </div>
        </Field>
        <div className="flex flex-wrap items-end gap-4">
          <Field label="바꿀 형식"><Seg label="바꿀 형식" value={format} onChange={setFormat} options={[{ value: "md", label: "제목·표 살린 글" }, { value: "html", label: "웹 페이지" }, { value: "txt", label: "글자만" }]} /></Field>
          <Field label="담을 폴더">
            <div className="flex items-center gap-2">
              <span className="kd-path" title={outDir || undefined}>{outDir ? baseName(outDir) : defaultOut}</span>
              <button type="button" className="kd-link kd-small" onClick={() => void pickFolder().then((d) => d && setOutDir(d))}>바꾸기</button>
            </div>
          </Field>
        </div>
        <div><Button disabled={!dir || starting} onClick={() => void start()}><Eye size={14} /> 지켜보기 시작</Button></div>
        <ErrorLine message={error} />
      </div>

      <section aria-labelledby="watch-list-t">
        <h3 id="watch-list-t" className="kd-h3 mb-2">지켜보는 폴더 {list.length}</h3>
        {list.length === 0 ? <p className="kd-small kd-muted">아직 없습니다.</p> : (
          <div className="kd-rows">
            {list.map((w) => (
              <div key={w.id} className="kd-row">
                <span className="kd-row-main">
                  <span className="kd-row-title block" title={w.dir}>{baseName(w.dir)}</span>
                  <span className="kd-row-desc block kd-num">{FORMAT_LABEL[w.format] ?? w.format}로 바꿈 · 지금까지 {num(w.processed)}개</span>
                  <span className="kd-row-desc block" title={w.out_dir}>담는 곳: {baseName(w.out_dir)} 폴더</span>
                </span>
                <span className="kd-row-aside"><Button variant="secondary" size="sm" onClick={() => void stop(w.id)}><Square size={12} /> 그만 보기</Button></span>
              </div>
            ))}
          </div>
        )}
      </section>

      <section aria-labelledby="watch-ev-t">
        <h3 id="watch-ev-t" className="kd-h3 mb-2">최근 처리</h3>
        {events.length === 0 ? <p className="kd-small kd-muted">새 문서가 들어오면 여기에 남습니다.</p> : (
          <ul className="kd-rows">
            {events.map((ev, i) => (
              <li key={i} className="kd-row">
                <StatusLine tone={ev.ok ? "ok" : "err"}>{ev.ok ? "바꿈" : "실패"}</StatusLine>
                <span className="kd-row-main">
                  <span className="kd-row-title block">{baseName(ev.path)}</span>
                  {ev.error && <span className="kd-row-desc block">{ev.error}</span>}
                  {/* 결과 자리에 있던 파일이 앱이 만든 판이 아니어서(미리 있던 파일·직접 고친 결과) 남긴 백업: 다른 저장 길과 같은 글로 */}
                  {ev.backup_path && ev.output_path && <span className="kd-row-desc block">{backupNotice(ev.backup_path, ev.output_path)}</span>}
                </span>
                <span className="kd-small kd-muted kd-num">{new Date(ev.at).toLocaleTimeString("ko-KR", { hour: "2-digit", minute: "2-digit" })}</span>
              </li>
            ))}
          </ul>
        )}
        {list.length > 0 && <div className="mt-3"><Note tone="info">지켜보기는 앱을 완전히 끄면 멈춥니다. 다시 켜면 이 화면에서 다시 시작하세요.</Note></div>}
      </section>
    </div>
  );
}
