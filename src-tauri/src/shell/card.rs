//! 문서 카드 창: 띄우기, 닫기 전에 묻기, 완전 종료 때 카드마다 묻기, 카드에서 본창으로 넘기기

use super::*;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use tauri::{AppHandle, Emitter};

/// 문서 카드로 여는 동작 (본창을 띄우지 않고 작은 창)
pub fn is_card(a: &str) -> bool {
    a == "ask" || a == "versions" || a == "receipt"
}

/// 카드 창이 본창보다 먼저 떴다 (꺼진 앱이 카드로 켜짐) → 마지막 카드를 닫으면 앱을 끈다
pub(super) static CARD_COLD: AtomicBool = AtomicBool::new(false);
static CARD_SEQ: AtomicU64 = AtomicU64::new(0);

/// 문서 카드 창 — 화면은 같은 index.html 을 ?card=<동작·경로 JSON> 으로 연다 (src/card).
/// hold: 링크로 온 카드라 일(영수증 읽기·다른 판 찾기)을 사용자가 누를 때 시작한다
pub fn open_card(app: &AppHandle, action: &str, paths: &[String], hold: bool) {
    if !SHOWN.load(Ordering::SeqCst) {
        CARD_COLD.store(true, Ordering::SeqCst);
    }
    let label = format!("card-{}", CARD_SEQ.fetch_add(1, Ordering::SeqCst));
    build_card(app.clone(), label, action.to_string(), paths.to_vec(), hold, 0);
}

/// 카드 창 설정: 본창 설정(tauri.conf)을 그대로 복제해 크기·주소·제목만 바꾼다.
/// 웹뷰 옵션이 본창과 하나라도 다르면 WebView2 가 같은 데이터 폴더의 다른 설정 환경으로 보고
/// 0x8007139F("올바른 상태가 아님")로 거부한다 (실측: 2.2.0 설치본에서 카드가 한 번도 안 뜨고 본창으로 넘어감)
fn card_config(app: &AppHandle, label: &str, action: &str, paths: &[String], hold: bool) -> tauri::utils::config::WindowConfig {
    let q = serde_json::json!({ "action": action, "paths": paths, "hold": hold }).to_string();
    let first = paths
        .first()
        .and_then(|p| std::path::Path::new(p).file_name())
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_default();
    let more = if paths.len() > 1 { format!(" 외 {}개", paths.len() - 1) } else { String::new() };
    let mut c = app.config().app.windows.first().cloned().unwrap_or_default();
    c.label = label.to_string();
    c.url = tauri::WebviewUrl::App(format!("index.html?card={}", urlencoding::encode(&q)).into());
    c.title = format!("KorDoc AI · {}{}", first, more);
    // 영수증 카드는 고칠 수 있는 표를 보여서 넓게
    let wide = action == "receipt";
    c.width = if wide { 860.0 } else { 520.0 };
    c.height = if wide { 760.0 } else { 720.0 };
    c.min_width = Some(420.0);
    c.min_height = Some(520.0);
    c.center = true;
    c.focus = true;
    c.visible = true;
    c
}

/// 카드 창 만들기. 웹뷰가 막 뜨는 중이면 잠깐 뒤 다시(최대 4번), 끝내 못 띄우면 본창의 같은 일로 (앱에서 열기)
fn build_card(app: AppHandle, label: String, action: String, paths: Vec<String>, hold: bool, attempt: u64) {
    use tauri::WebviewWindowBuilder;
    let cfg = card_config(&app, &label, &action, &paths, hold);
    match WebviewWindowBuilder::from_config(&app, &cfg).and_then(|b| b.build()) {
        Ok(w) => {
            // 작은 노트북(FHD 150%·1366x768)에서는 카드가 작업 영역보다 커서 가운데 맞추면 제목 줄이 화면 위로 나가 끌 수도 닫을 수도 없었다
            crate::fit_to_work_area(&w);
            let _ = w.set_focus();
        }
        Err(e) if attempt < 4 => {
            tracing::warn!("문서 카드 창 다시 시도 {}: {}", attempt + 1, e);
            tauri::async_runtime::spawn(async move {
                tokio::time::sleep(Duration::from_millis(400 * (attempt + 1))).await;
                build_card(app, label, action, paths, hold, attempt + 1);
            });
        }
        Err(e) => {
            tracing::error!("문서 카드 창을 띄우지 못함: {}", e);
            deliver(&app, "open-files", paths.into());
            show_main(&app);
        }
    }
}

/// 완전 종료가 카드 창들의 답을 기다리기 시작한 때(초, 0 = 아님). 본창은 이미 물었고 끄라고 했다.
/// 시각을 둔 까닭: 카드가 물음을 받지 못해(막 뜬 창·멈춘 웹뷰) 답이 없으면 깃발이 남아, 한참 뒤 그 카드를 닫을 때 묻지 않고 앱이 꺼졌다
static QUIT_AFTER_CARDS_AT: AtomicU64 = AtomicU64::new(0);
/// 카드 답을 기다리는 시간. 넘으면 완전 종료는 없던 일로 본다 (다시 누르면 처음부터 묻는다)
const QUIT_CARDS_WAIT_SECS: u64 = 120;

fn now_secs() -> u64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0)
}

/// 완전 종료가 아직 카드 답을 기다리는 중인가 (시각이 지났으면 깃발을 내린다)
fn quit_after_cards() -> bool {
    let at = QUIT_AFTER_CARDS_AT.load(Ordering::SeqCst);
    if at == 0 {
        return false;
    }
    // 물음을 받았다고 답한 카드(묻는 상자를 띄움)가 있으면 시간이 지나도 기다린다: 사용자가 상자 앞에서 2분 넘게 고민한 뒤
    // 「닫기」를 골랐는데 완전 종료가 없던 일이 되어 앱이 남았다. 시간은 물음을 받지 못한 카드에만 건다
    let asking = CARD_CLOSING.lock().unwrap_or_else(|e| e.into_inner()).iter().any(|(_, _, asking)| *asking);
    if asking || now_secs().saturating_sub(at) < QUIT_CARDS_WAIT_SECS {
        return true;
    }
    QUIT_AFTER_CARDS_AT.store(0, Ordering::SeqCst);
    false
}

/// 완전 종료(트레이·⌘Q): 카드 창이 있으면 카드마다 저장 안 한 것을 먼저 묻는다(본창 묻기는 본창 화면의 가드만 돌아,
/// 영수증 카드에서 고치던 표·도는 AI 카드가 말없이 사라졌다). 카드가 다 닫히면 card_closed 가 끄고, 하나라도 남기로 하면 그만둔다.
/// true 면 카드가 없어 지금 꺼도 된다
pub fn quit_asks_cards(app: &AppHandle) -> bool {
    use tauri::Manager;
    let cards: Vec<String> = app.webview_windows().keys().filter(|l| l.starts_with("card-")).cloned().collect();
    if cards.is_empty() {
        return true;
    }
    QUIT_AFTER_CARDS_AT.store(now_secs(), Ordering::SeqCst);
    for label in cards {
        if card_close_requested(app, &label) {
            if let Some(w) = app.get_webview_window(&label) {
                let _ = w.destroy();
            }
        }
    }
    false
}

/// 완전 종료가 카드의 답을 기다리는 중이고, 물음을 받았다고 답한(묻는 상자를 띄운) 카드가 아직 있는가.
/// 그동안 또 누른 완전 종료가 묻는 카드를 두고 끄지 않게. 물음을 받았다는 답이 없는 카드(멈춘 창)는 기다리지 않는다
pub fn quit_waiting_cards(app: &AppHandle) -> bool {
    use tauri::Manager;
    if !quit_after_cards() {
        return false;
    }
    let windows = app.webview_windows();
    CARD_CLOSING.lock().unwrap_or_else(|e| e.into_inner()).iter().any(|(l, _, asking)| *asking && windows.contains_key(l))
}

/// 카드 창이 닫혔다: 완전 종료가 카드를 기다리던 중이면 마지막 카드가 닫힐 때 끈다.
/// 아니면 앱이 우클릭으로 켜졌고 본창을 한 번도 안 띄웠고 남은 카드도 도는 빠른 동작도 없을 때 끈다
pub fn card_closed(app: &AppHandle) {
    use tauri::Manager;
    if quit_after_cards() {
        if !app.webview_windows().keys().any(|l| l.starts_with("card-")) {
            app.exit(0);
        }
        return;
    }
    exit_if_idle(app);
}

/// 닫기를 물어 둔 카드 창: (창 이름, 물은 때, 화면이 물음을 받았다고 답했는가)
type Closing = Vec<(String, Instant, bool)>;
static CARD_CLOSING: Mutex<Closing> = Mutex::new(Vec::new());
/// 카드 화면이 닫기 물음을 받았다는 답을 기다리는 시간. 답 없이 그 안에 X 를 또 누르면 화면이 멈춘 것으로 보고 닫는다
const CARD_CLOSE_WAIT: Duration = Duration::from_secs(10);

#[derive(Debug, PartialEq)]
enum CloseStep {
    /// 카드 화면에 묻는다 (card-close-requested)
    Ask,
    /// 화면이 묻는 중이다 (상자가 떠 있을 수 있다): 닫지 않고 창만 앞으로
    Wait,
    /// 그대로 닫는다
    Close,
}

/// 카드 창 X 를 누른 때 할 일. 처음이면 묻고, 화면이 받았으면 기다리고, 받았다는 답 없이 곧 또 누르면 닫는다
fn card_close_step(closing: &mut Closing, label: &str, now: Instant) -> CloseStep {
    match closing.iter().position(|(l, _, _)| l == label) {
        Some(i) if closing[i].2 => CloseStep::Wait,
        Some(i) if now.saturating_duration_since(closing[i].1) < CARD_CLOSE_WAIT => {
            closing.remove(i);
            CloseStep::Close
        }
        Some(i) => {
            closing[i].1 = now;
            CloseStep::Ask
        }
        None => {
            closing.push((label.to_string(), now, false));
            CloseStep::Ask
        }
    }
}

/// 카드 화면의 답 (asking: 물음을 받았다 · close: 닫아도 된다 · 그 밖: 사용자가 취소). true 면 창을 닫는다
fn card_close_answer(closing: &mut Closing, label: &str, answer: &str) -> bool {
    if answer == "asking" {
        if let Some(c) = closing.iter_mut().find(|(l, _, _)| l == label) {
            c.2 = true;
        }
        return false;
    }
    let was_asking = closing.iter().any(|(l, _, asking)| l == label && *asking);
    closing.retain(|(l, _, _)| l != label);
    // 완전 종료 중 묻는 상자 앞에서 2분 넘게 있다가 "닫기": 기록을 지우면 창이 닫힐 때(card_closed) quit_after_cards 가 묻는 카드 없음 +
    // 시간 지남으로 깃발을 내려 마지막 카드가 닫혀도 앱이 남았다 → 창을 닫기 전에 기다리기 시작한 때를 지금으로
    if answer == "close" && was_asking {
        let _ = QUIT_AFTER_CARDS_AT.fetch_update(Ordering::SeqCst, Ordering::SeqCst, |at| (at != 0).then(now_secs));
    }
    answer == "close"
}

/// 카드 창 X(맥 ⌘W): 닫지 않고 그 창에 먼저 묻는다(영수증 카드에서 고치던 표가 말없이 사라지지 않게). 화면이 card_close 로 답한다.
/// true 면 그대로 닫는다
pub fn card_close_requested(app: &AppHandle, label: &str) -> bool {
    use tauri::Manager;
    match card_close_step(&mut CARD_CLOSING.lock().unwrap_or_else(|e| e.into_inner()), label, Instant::now()) {
        CloseStep::Close => return true,
        CloseStep::Wait => {
            if let Some(w) = app.get_webview_window(label) {
                let _ = w.set_focus();
            }
        }
        // 그 카드 창에만 (다른 카드가 같이 닫히지 않게)
        CloseStep::Ask => {
            let _ = app.emit_to(label, "card-close-requested", ());
        }
    }
    false
}

/// 카드 화면: 닫기 물음의 답 (src/card/CardApp.tsx)
#[tauri::command]
pub fn card_close(window: tauri::WebviewWindow, answer: String) {
    let label = window.label().to_string();
    if !label.starts_with("card-") {
        return;
    }
    if card_close_answer(&mut CARD_CLOSING.lock().unwrap_or_else(|e| e.into_inner()), &label, &answer) {
        let _ = window.destroy();
    } else if answer != "asking" && QUIT_AFTER_CARDS_AT.swap(0, Ordering::SeqCst) != 0 {
        // 완전 종료 중에 카드가 남기로 했다: 끄지 않고, 다음 완전 종료도 처음부터 다시 묻게
        crate::reset_quit_clock();
    }
}

/// 카드 → 본창: "앱에서 이어서"·비교·편집기 등 본창의 동작으로 넘긴다 (우클릭 동작과 같은 길)
#[tauri::command]
pub fn card_handoff(app: AppHandle, action: String, paths: Vec<String>) -> Result<(), String> {
    use tauri::Manager;
    if !is_action(&action) || (is_card(&action) && action != "receipt") {
        return Err(format!("모르는 동작입니다: {}", action));
    }
    // 영수증 카드의 "본창에서 열기": 모으기를 거치면 다시 카드가 뜨니 본창(서무 도구)으로 바로
    if action == "receipt" {
        send_to_main(&app, &action, &paths);
        show_main(&app);
        return Ok(());
    }
    app.state::<ShellCollector>().push(&app, &action, paths);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn card_close_asks_the_card_first() {
        let t0 = Instant::now();
        let s = Duration::from_secs;
        let mut c: Closing = Vec::new();
        // 처음 X: 묻는다. 화면이 받았다고 답하면(상자가 떠 있을 수 있다) 또 눌러도 닫지 않는다
        assert_eq!(card_close_step(&mut c, "card-0", t0), CloseStep::Ask);
        assert!(!card_close_answer(&mut c, "card-0", "asking"));
        assert_eq!(card_close_step(&mut c, "card-0", t0 + s(1)), CloseStep::Wait);
        assert_eq!(card_close_step(&mut c, "card-0", t0 + s(60)), CloseStep::Wait);
        // 사용자가 취소: 다음 X 는 다시 묻는다. 닫아도 된다는 답이면 닫는다
        assert!(!card_close_answer(&mut c, "card-0", "stay"));
        assert_eq!(card_close_step(&mut c, "card-0", t0 + s(61)), CloseStep::Ask);
        assert!(card_close_answer(&mut c, "card-0", "close"));
        assert!(c.is_empty());
        // 화면이 답하지 않는다(멈춤·아직 안 뜸): 10초 안에 또 누르면 닫고, 오래 지난 물음이면 다시 묻는다
        assert_eq!(card_close_step(&mut c, "card-1", t0), CloseStep::Ask);
        assert_eq!(card_close_step(&mut c, "card-2", t0), CloseStep::Ask);
        assert_eq!(card_close_step(&mut c, "card-1", t0 + s(2)), CloseStep::Close);
        assert_eq!(card_close_step(&mut c, "card-2", t0 + s(30)), CloseStep::Ask);
        // 다른 카드의 답은 이 카드에 안 닿는다
        assert!(!card_close_answer(&mut c, "card-9", "asking"));
        assert_eq!(card_close_step(&mut c, "card-2", t0 + s(31)), CloseStep::Close);
    }

    /// 55차 리뷰 낮음2: 완전 종료 중 카드가 묻는 상자를 2분(QUIT_CARDS_WAIT_SECS) 넘게 띄운 뒤 사용자가 "닫기"를 고른다.
    /// card_close 는 물음 기록을 먼저 지우고 창을 닫아, 닫힘의 card_closed 가 보는 quit_after_cards 가 "묻는 카드 없음 + 2분 지남"으로
    /// 깃발을 내렸다: 마지막 카드가 닫혀도 앱이 꺼지지 않았다
    #[test]
    fn long_ask_then_close_still_quits() {
        let label = "card-r55-quit";
        QUIT_AFTER_CARDS_AT.store(now_secs() - (QUIT_CARDS_WAIT_SECS + 10), Ordering::SeqCst);
        CARD_CLOSING.lock().unwrap().push((label.to_string(), Instant::now(), true));
        // 상자가 떠 있는 동안은 기다린다
        let waiting = quit_after_cards();
        // "닫기": card_close 와 같은 차례로 기록을 지운 뒤(창 destroy → card_closed) quit_after_cards 를 본다
        let close = card_close_answer(&mut CARD_CLOSING.lock().unwrap(), label, "close");
        let still_quitting = quit_after_cards();
        QUIT_AFTER_CARDS_AT.store(0, Ordering::SeqCst);
        assert!(waiting && close);
        assert!(still_quitting, "2분 넘게 고민한 뒤 닫기를 골랐는데 완전 종료가 없던 일이 됐다");
    }
}
