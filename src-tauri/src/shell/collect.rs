//! 들어온 파일 묶기: 우클릭·주소·Finder 로 온 파일을 동작별로 모아 카드 창이나 본창 화면으로 넘긴다

use super::*;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use tauri::{AppHandle, Emitter};

// ── 들어온 파일 묶기 ──

#[derive(Default)]
pub struct ShellCollector {
    queue: Mutex<Vec<(String, String)>>,
    /// 이번 묶음에서 링크(주소)로 온 문서 카드 파일: 카드는 띄우기만 하고 일은 사용자가 누를 때 시작한다
    held: Mutex<Vec<String>>,
    /// 이번 묶음의 첫 도착·마지막 도착 (묶는 중이면 Some)
    timing: Mutex<Option<(Instant, Instant)>>,
    inbox: Mutex<Inbox>,
}

/// 마지막 파일이 온 뒤 이만큼 더 오지 않으면 한 묶음으로 넘긴다 (탐색기는 파일마다 프로그램을 따로 띄워 수십 개면 0.4초를 넘긴다)
const GATHER_QUIET: Duration = Duration::from_millis(400);
/// 아무리 계속 와도 첫 도착 뒤 이만큼이면 넘긴다
const GATHER_MAX: Duration = Duration::from_secs(4);

/// Tauri 이벤트는 화면이 구독하기 전에 나가면 그대로 사라진다. 앱이 꺼져 있다 우클릭·더블클릭·kordoc:// 로
/// 켜지면 첫 동작이 화면보다 먼저 와서 없어졌다 → 화면이 shell_take_pending 을 부를 때까지 여기 모아 둔다
#[derive(Default)]
struct Inbox {
    ready: bool,
    pending: Vec<Delivery>,
    /// 쌓기 시작한 때 (화면이 가져가면 None)
    since: Option<Instant>,
}

/// 화면이 쌓인 동작을 이만큼 가져가지 않으면 창을 띄운다: 빠른 동작으로 켜진 앱은 창 없이 돌아, 화면이 못 떴거나 멈추면
/// 동작도 창도 없이 알림 영역에만 남았다. 느린 PC 의 첫 화면 띄우기(WebView2 처음 켜기)보다 넉넉히
const SCREEN_TAKE_LIMIT: Duration = Duration::from_secs(20);

/// 화면으로 보낼 이벤트 하나 (이름·내용은 실시간 이벤트와 같다: deep-link 는 주소, open-files 는 경로 목록)
#[derive(Clone, Debug, PartialEq, serde::Serialize)]
pub struct Delivery {
    event: &'static str,
    payload: serde_json::Value,
}

impl ShellCollector {
    /// 주소(링크)로 온 동작. 웹·메일·문서 속 링크일 수 있어 문서 카드는 띄우기만 하고 일(영수증 읽기·다른 판 찾기)은 누를 때 시작한다
    pub fn push_link(&self, app: &AppHandle, action: &str, paths: Vec<String>) {
        self.push_from(app, action, paths, true);
    }

    pub fn push(&self, app: &AppHandle, action: &str, paths: Vec<String>) {
        self.push_from(app, action, paths, false);
    }

    fn push_from(&self, app: &AppHandle, action: &str, paths: Vec<String>, link: bool) {
        // 빈 경로(kordoc://pdf?path= 같은 주소)는 버린다: 받으면 화면이 처리할 것이 없어 끝났다는 신호도 오지 않고 숨은 앱이 남는다
        let paths: Vec<String> = paths.into_iter().filter(|p| !p.trim().is_empty()).collect();
        if paths.is_empty() {
            return;
        }
        // 새 동작이 오면 앞 빠른 동작 뒤의 끄기를 미룬다. 꺼진 앱이 빠른 동작으로 켜졌으면 창 타이머보다 먼저 표시
        QUICK_GEN.fetch_add(1, Ordering::SeqCst);
        if is_quick(action) {
            mark_cold_quick();
            QUICK_BUSY.store(true, Ordering::SeqCst);
        }
        {
            let mut q = self.queue.lock().unwrap_or_else(|e| e.into_inner());
            // 표시는 묶음과 같은 잠금 안에서 (넘기는 쪽이 묶음과 표시를 따로 가져가면 다음 묶음의 카드가 표시 없이 뜰 수 있다)
            if link && is_card(action) {
                self.held.lock().unwrap_or_else(|e| e.into_inner()).extend(paths.iter().cloned());
            }
            q.extend(paths.into_iter().map(|p| (action.to_string(), p)));
        }
        let now = Instant::now();
        let mut timing = self.timing.lock().unwrap_or_else(|e| e.into_inner());
        if let Some((_, last)) = timing.as_mut() {
            *last = now;
            return;
        }
        *timing = Some((now, now));
        let app = app.clone();
        tauri::async_runtime::spawn(async move {
            use tauri::Manager;
            let me = app.state::<ShellCollector>();
            let began = Instant::now();
            loop {
                // 첫 인스턴스가 자기 파일을 넣기 전이면 기다린다 (넣으면 마지막 도착 시각이 그때로 밀린다). 30초는 안전판
                if !PRIMED.load(Ordering::SeqCst) && began.elapsed() < Duration::from_secs(30) {
                    tokio::time::sleep(Duration::from_millis(50)).await;
                    continue;
                }
                let wait = {
                    let t = me.timing.lock().unwrap_or_else(|e| e.into_inner());
                    let (first, last) = t.unwrap_or((Instant::now(), Instant::now()));
                    let q = me.queue.lock().unwrap_or_else(|e| e.into_inner());
                    // 여럿을 골랐다고 드러났거나, 묶어야 뜻이 있는 동작(합치기·비교)이면 넉넉히 기다린다
                    let many = q.len() > 1 || q.iter().any(|(a, _)| batchy(a));
                    gather_wait(first, last, Instant::now(), many)
                };
                match wait {
                    Some(d) => tokio::time::sleep(d).await,
                    None => break,
                }
            }
            let (items, held) = {
                let mut t = me.timing.lock().unwrap_or_else(|e| e.into_inner());
                *t = None;
                let mut q = me.queue.lock().unwrap_or_else(|e| e.into_inner());
                let held = std::mem::take(&mut *me.held.lock().unwrap_or_else(|e| e.into_inner()));
                (std::mem::take(&mut *q), held)
            };
            flush(&app, items, &held);
        });
    }

    /// 빠른 동작을 아직 묶는 중인가
    /** 묶는 중이거나 넘기지 않은 묶음이 있다 */
    pub fn gathering(&self) -> bool {
        self.timing.lock().unwrap_or_else(|e| e.into_inner()).is_some() || !self.queue.lock().unwrap_or_else(|e| e.into_inner()).is_empty()
    }

    pub(super) fn gathering_quick(&self) -> bool {
        self.timing.lock().unwrap_or_else(|e| e.into_inner()).is_some() && self.queue.lock().unwrap_or_else(|e| e.into_inner()).iter().any(|(a, _)| is_quick(a))
    }

    /// 화면이 준비 전이면 쌓고 None, 준비됐으면 그대로 돌려준다 (보내기는 부른 쪽)
    fn hold(&self, d: Delivery) -> Option<Delivery> {
        let mut inbox = self.inbox.lock().unwrap_or_else(|e| e.into_inner());
        if inbox.ready {
            return Some(d);
        }
        inbox.pending.push(d);
        inbox.since.get_or_insert_with(Instant::now);
        None
    }

    /// 화면이 구독을 마친 뒤 한 번 부른다: 쌓인 것을 넘기고, 그 뒤로는 바로 보낸다
    fn take_pending(&self) -> Vec<Delivery> {
        let mut inbox = self.inbox.lock().unwrap_or_else(|e| e.into_inner());
        inbox.ready = true;
        inbox.since = None;
        std::mem::take(&mut inbox.pending)
    }

    /// 화면이 쌓인 동작을 limit 넘게 가져가지 않았나
    fn stale(&self, limit: Duration) -> bool {
        let inbox = self.inbox.lock().unwrap_or_else(|e| e.into_inner());
        !inbox.ready && !inbox.pending.is_empty() && inbox.since.is_some_and(|t| t.elapsed() >= limit)
    }

    /// 본창 화면을 다시 불러온다(새로 고침): 새 화면이 구독을 마치고 shell_take_pending 을 부를 때까지 다시 쌓는다.
    /// 그대로 보내면 옛 화면은 사라졌고 새 화면은 아직 구독 전이라 그사이 온 우클릭 동작이 없어졌다
    pub fn screen_reloading(&self) {
        self.inbox.lock().unwrap_or_else(|e| e.into_inner()).ready = false;
    }
}

/// 여러 개를 골랐다고 드러난 뒤(둘째 파일이 온 뒤)의 기다림: 보안 프로그램이 프로그램 실행을 늦추는 PC 에서
/// 수십 개가 0.4초 넘는 틈을 두고 오면 "하나로 합치기"가 두 묶음으로 갈려 반쪽 합본 둘이 생겼다
const GATHER_QUIET_MANY: Duration = Duration::from_millis(1200);
/// 여럿일 때는 사실상 조용해질 때까지 기다린다: 탐색기의 실행은 반드시 끝나고, 도착이 이어지는 중에 끊으면 묶음이 갈린다
/// (보안 프로그램이 느린 PC 에서 100개 넘게 고르면 15초를 넘겼다). 5분은 끝없이 기다리지 않게 하는 안전판
const GATHER_MAX_MANY: Duration = Duration::from_secs(300);

/// 파일을 묶어야 뜻이 있는 동작 — 파일 하나만 먼저 와도 짝을 기다린다
fn batchy(action: &str) -> bool {
    // 영수증: 10장을 골라도 보안 프로그램이 실행 간격을 0.4초 넘게 벌리면 첫 장만 카드·지출조서 하나로 갈렸다
    // 그림 합치기·여러 파일 열기·수합·그림 크기도 고른 파일 전부가 한 일이다: 사진 10장이 "사진1_합본"(1쪽)과 나머지로 갈렸다
    matches!(action, "join" | "xlsxmerge" | "pdfmerge" | "hwpmerge" | "compare" | "receipt" | "imgpdf" | "imghwpx" | "imgresize" | "collect" | "tools")
}

/// 묶음을 더 기다릴 시간 (None 이면 지금 넘긴다): 마지막 도착 뒤 조용한 시간, 첫 도착 뒤 최대 시간까지.
/// 파일 하나일 때는 짧게(카드·동작이 바로 뜨게), 둘 이상이면 넉넉히
fn gather_wait(first: Instant, last: Instant, now: Instant, many: bool) -> Option<Duration> {
    let (quiet, max) = if many { (GATHER_QUIET_MANY, GATHER_MAX_MANY) } else { (GATHER_QUIET, GATHER_MAX) };
    let until = (last + quiet).min(first + max);
    (until > now).then(|| until - now)
}

/// 화면으로 이벤트 보내기. 화면이 아직 구독 전이면 쌓아 두고 shell_take_pending 으로 넘긴다
pub fn deliver(app: &AppHandle, event: &'static str, payload: serde_json::Value) {
    use tauri::Manager;
    match app.state::<ShellCollector>().hold(Delivery { event, payload }) {
        Some(d) => {
            let _ = app.emit(d.event, d.payload);
        }
        // 화면이 끝내 가져가지 않으면(화면이 못 떴거나 멈춤) 창 없는 앱으로 남는다: 시간 상한 뒤에도 쌓여 있으면 창을 띄운다
        None => {
            let app = app.clone();
            tauri::async_runtime::spawn(async move {
                tokio::time::sleep(SCREEN_TAKE_LIMIT).await;
                if app.state::<ShellCollector>().stale(SCREEN_TAKE_LIMIT) {
                    tracing::warn!("화면이 {}초 동안 우클릭 동작을 가져가지 않아 창을 띄웁니다", SCREEN_TAKE_LIMIT.as_secs());
                    show_main(&app);
                }
            });
        }
    }
}

/// 화면(useDeepLink)이 deep-link·open-files 구독을 마친 뒤 한 번 부른다
#[tauri::command]
pub fn shell_take_pending(collector: tauri::State<'_, ShellCollector>) -> Vec<Delivery> {
    collector.take_pending()
}

/// 한 묶음이 모두 빠른 동작인가 (그러면 창을 띄우지 않는다)
fn all_quick(items: &[(String, String)]) -> bool {
    !items.is_empty() && items.iter().all(|(a, _)| is_quick(a))
}

/// 문서 카드 동작을 동작마다 창 하나로: (동작, 파일, 일을 누를 때 시작할지). 같은 파일은 한 번만
/// (macOS 는 같은 주소가 두 길로 올 수 있었다), 링크로 온 파일(held)이 섞였으면 누를 때 시작
fn card_groups(cards: &[(String, String)], held: &[String]) -> Vec<(&'static str, Vec<String>, bool)> {
    let mut out = Vec::new();
    for action in ["ask", "versions", "receipt"] {
        let mut paths: Vec<String> = Vec::new();
        for (_, p) in cards.iter().filter(|(a, _)| a == action) {
            if !paths.contains(p) {
                paths.push(p.clone());
            }
        }
        if !paths.is_empty() {
            let hold = paths.iter().any(|p| held.contains(p));
            out.push((action, paths, hold));
        }
    }
    out
}

fn flush(app: &AppHandle, items: Vec<(String, String)>, held: &[String]) {
    // 문서 카드 동작은 묶음마다 작은 창 하나 (본창은 띄우지 않는다)
    let (cards, items): (Vec<_>, Vec<_>) = items.into_iter().partition(|(a, _)| is_card(a));
    for (action, paths, hold) in card_groups(&cards, held) {
        open_card(app, action, &paths, hold);
    }
    if items.is_empty() {
        return;
    }
    let quick_only = all_quick(&items);
    // 동작별로 묶되 들어온 순서 유지
    let mut groups: Vec<(String, Vec<String>)> = Vec::new();
    for (action, path) in items {
        match groups.iter_mut().find(|(a, _)| *a == action) {
            Some((_, v)) => {
                if !v.contains(&path) {
                    v.push(path)
                }
            }
            None => groups.push((action, vec![path])),
        }
    }
    for (action, paths) in groups {
        send_to_main(app, &action, &paths);
    }
    // 빠른 동작뿐이면 창을 띄우지 않는다 (화면이 숨은 채 돌리고 알림만). 꺼진 앱이 이것으로 켜졌으면 표시해 둔다
    if quick_only {
        mark_cold_quick();
    } else {
        show_main(app);
    }
}

/// 본창 화면으로 동작 하나 넘기기: 열기는 open-files, 파일 하나는 kordoc://<동작>?path=, 여럿은 묶음 목록 파일
pub(super) fn send_to_main(app: &AppHandle, action: &str, paths: &[String]) {
    if action == "open" {
        deliver(app, "open-files", paths.to_vec().into());
    } else if paths.len() == 1 {
        let url = format!("kordoc://{}?path={}", action, urlencoding::encode(&paths[0]));
        deliver(app, "deep-link", url.into());
    } else {
        match write_manifest(action, paths) {
            Ok(m) => {
                let url = format!("kordoc://batch?manifest={}", urlencoding::encode(&m.to_string_lossy()));
                deliver(app, "deep-link", url.into());
            }
            Err(e) => {
                // 화면이 받을 것이 없으니 끝났다는 신호도 오지 않는다: 숨은 채 남지 않게 창을 띄운다
                tracing::error!("batch manifest 쓰기 실패: {}", e);
                QUICK_BUSY.store(false, Ordering::SeqCst);
                show_main(app);
            }
        }
    }
}

/// 사이드카 read_batch_manifest 가 읽는 형식: 임시 폴더의 kordoc-batch-<ms>.json
pub(super) fn write_manifest(action: &str, files: &[String]) -> std::io::Result<PathBuf> {
    let ms = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);
    // 한 번에 묶음이 둘 넘어가면 같은 밀리초에 써진다 → 순번을 붙여 이름이 겹치지 않게 (겹치면 앞 동작이 사라지고 뒤 동작이 두 번 돈다).
    // 이름은 엔진이 받는 꼴(kordoc-batch-<숫자>.json) 그대로
    static SEQ: AtomicU64 = AtomicU64::new(0);
    let path = std::env::temp_dir().join(format!("kordoc-batch-{}{:03}.json", ms, SEQ.fetch_add(1, Ordering::SeqCst) % 1000));
    let body = serde_json::json!({ "action": action, "files": files, "created_at": ms.to_string() });
    std::fs::write(&path, serde_json::to_vec_pretty(&body)?)?;
    Ok(path)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn holds_events_until_screen_takes_them() {
        let c = ShellCollector::default();
        let link = |u: &str| Delivery { event: "deep-link", payload: u.into() };
        let files = Delivery { event: "open-files", payload: serde_json::json!(["C:\\a.hwp"]) };
        // 화면 구독 전(꺼진 앱이 우클릭으로 켜진 직후): 보내지 않고 쌓는다
        assert_eq!(c.hold(link("kordoc://convert?path=a")), None);
        assert_eq!(c.hold(files.clone()), None);
        // 화면이 한 번 받아 간다: 들어온 순서대로, 실시간 이벤트와 같은 모양
        let taken = c.take_pending();
        assert_eq!(taken, vec![link("kordoc://convert?path=a"), files]);
        assert_eq!(
            serde_json::to_value(&taken[0]).unwrap(),
            serde_json::json!({ "event": "deep-link", "payload": "kordoc://convert?path=a" })
        );
        // 그 뒤로는 바로 보낸다 (다시 받아 가도 빈 목록)
        assert_eq!(c.hold(link("kordoc://pdf?path=b")), Some(link("kordoc://pdf?path=b")));
        assert!(c.take_pending().is_empty());
    }

    #[test]
    fn untaken_events_count_as_stale_until_the_screen_takes_them() {
        // 빠른 동작으로 켜진 앱은 창이 없다: 화면이 쌓인 동작을 끝내 가져가지 않으면(화면이 못 떴거나 멈춤) 시간 상한 뒤 창을 띄운다
        let c = ShellCollector::default();
        let link = |u: &str| Delivery { event: "deep-link", payload: u.into() };
        assert!(!c.stale(Duration::ZERO), "쌓인 것이 없으면 창을 띄우지 않는다");
        assert_eq!(c.hold(link("kordoc://pdf?path=a")), None);
        assert!(c.stale(Duration::ZERO));
        assert!(!c.stale(Duration::from_secs(3600)), "상한 전에는 기다린다");
        // 화면이 받아 가면 끝
        assert_eq!(c.take_pending().len(), 1);
        assert!(!c.stale(Duration::ZERO));
        // 다시 불러오는 동안 쌓인 것은 새로 센다
        c.screen_reloading();
        assert_eq!(c.hold(link("kordoc://pdf?path=b")), None);
        assert!(c.stale(Duration::ZERO));
        assert!(SCREEN_TAKE_LIMIT >= Duration::from_secs(10));
    }

    #[test]
    fn holds_events_while_the_screen_reloads() {
        // 화면을 다시 불러오는 사이 온 동작: 옛 화면은 사라졌고 새 화면은 구독 전이다. 새 화면이 받아 갈 때까지 쌓는다
        let c = ShellCollector::default();
        let link = |u: &str| Delivery { event: "deep-link", payload: u.into() };
        assert!(c.take_pending().is_empty());
        assert_eq!(c.hold(link("kordoc://pdf?path=a")), Some(link("kordoc://pdf?path=a")));
        c.screen_reloading();
        assert_eq!(c.hold(link("kordoc://convert?path=b")), None);
        assert_eq!(c.take_pending(), vec![link("kordoc://convert?path=b")]);
        assert_eq!(c.hold(link("kordoc://pdf?path=c")), Some(link("kordoc://pdf?path=c")));
        // 다시 불러오기를 알리는 곳이 본창 화면 불러오기다 (lib.rs on_page_load)
        let lib = include_str!("../lib.rs");
        let hook = lib.find(".on_page_load(").expect("on_page_load");
        assert!(lib[hook..hook + 400].contains("screen_reloading()") && lib[hook..hook + 400].contains("PageLoadEvent::Started"));
    }

    #[test]
    fn gathers_until_arrivals_stop() {
        let t0 = Instant::now();
        let ms = Duration::from_millis;
        // 파일 하나: 마지막 도착 뒤 0.4초 기다린다 (카드·동작이 바로 뜨게)
        assert_eq!(gather_wait(t0, t0, t0, false), Some(ms(400)));
        assert_eq!(gather_wait(t0, t0 + ms(300), t0 + ms(500), false), Some(ms(200)));
        assert_eq!(gather_wait(t0, t0 + ms(300), t0 + ms(700), false), None);
        // 끝없이 와도 첫 도착 뒤 4초에는 넘긴다
        assert_eq!(gather_wait(t0, t0 + ms(3900), t0 + ms(3950), false), Some(ms(50)));
        assert_eq!(gather_wait(t0, t0 + ms(3990), t0 + ms(4000), false), None);
        // 둘 이상(여러 개 고름): 틈이 1.2초까지 벌어져도 한 묶음. 도착이 이어지는 동안은 끊지 않는다 (15초를 넘겨도)
        assert_eq!(gather_wait(t0, t0 + ms(300), t0 + ms(700), true), Some(ms(800)));
        assert_eq!(gather_wait(t0, t0 + ms(300), t0 + ms(1500), true), None);
        assert_eq!(gather_wait(t0, t0 + ms(4500), t0 + ms(5000), true), Some(ms(700)));
        assert_eq!(gather_wait(t0, t0 + ms(19_500), t0 + ms(20_000), true), Some(ms(700)));
        // 안전판: 5분
        assert_eq!(gather_wait(t0, t0 + ms(299_900), t0 + ms(300_000), true), None);
    }

    #[test]
    fn pairing_actions_wait_for_their_partner() {
        // 합치기·비교는 파일 하나만 먼저 와도 넉넉히 기다린다 (꺼진 앱에서 두 파일을 고르면 하나씩 따로 온다)
        for a in ["join", "xlsxmerge", "compare", "pdfmerge", "hwpmerge", "receipt", "imgpdf", "imghwpx", "imgresize", "collect", "tools"] {
            assert!(batchy(a), "{a}");
            assert!(is_action(a), "{a}");
        }
        for a in ["pdf", "redact", "ask", "open"] {
            assert!(!batchy(a), "{a}");
        }
    }

    #[test]
    fn manifest_names_never_collide() {
        let a = write_manifest("join", &["a".into(), "b".into()]).unwrap();
        let b = write_manifest("pdf", &["c".into(), "d".into()]).unwrap();
        assert_ne!(a, b);
        for p in [&a, &b] {
            let name = p.file_name().unwrap().to_string_lossy().to_string();
            assert!(name.starts_with("kordoc-batch-") && name.ends_with(".json"));
            assert!(name["kordoc-batch-".len()..name.len() - 5].chars().all(|c| c.is_ascii_digit()), "{name}");
            let _ = std::fs::remove_file(p);
        }
    }

    #[test]
    fn window_stays_hidden_only_for_quick_batches() {
        let it = |a: &str| (a.to_string(), "C:\\a.pdf".to_string());
        assert!(all_quick(&[it("pdfmerge"), it("pdfmerge"), it("shrink")]));
        // 화면 동작이 하나라도 섞이면 창을 연다 (열기·쪽 정리·요약 …)
        assert!(!all_quick(&[it("pdfmerge"), it("pdfwork")]));
        assert!(!all_quick(&[it("open")]));
        assert!(!all_quick(&[]));
    }

    #[test]
    fn card_windows_dedupe_and_hold_link_files() {
        let it = |a: &str, p: &str| (a.to_string(), p.to_string());
        // macOS 는 같은 주소가 두 길로 와서 카드가 [p, p] 로 떴다: 같은 파일은 한 번만
        let cards = [it("versions", "/a.hwpx"), it("versions", "/a.hwpx"), it("receipt", "/r.png"), it("receipt", "/s.png")];
        let g = card_groups(&cards, &[]);
        assert_eq!(g, vec![("versions", vec!["/a.hwpx".to_string()], false), ("receipt", vec!["/r.png".to_string(), "/s.png".to_string()], false)]);
        // 링크로 온 파일이 섞인 카드는 일을 누를 때 시작한다
        let g = card_groups(&cards, &["/s.png".to_string()]);
        assert_eq!((g[0].2, g[1].2), (false, true));
    }
}
