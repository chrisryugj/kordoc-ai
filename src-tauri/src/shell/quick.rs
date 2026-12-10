//! 창 없이 돌기: 본창을 띄웠는지·빠른 동작이 도는지 기록하고, 우클릭으로 켜진 앱을 끌지 정한다

use super::*;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::time::Duration;

use tauri::AppHandle;

// ── 창 없이 돌기 ──

/// 창을 한 번이라도 띄웠는가 (트레이·Dock·우클릭 화면 동작 포함)
pub(super) static SHOWN: AtomicBool = AtomicBool::new(false);
/// 창을 띄우기 전에 빠른 동작이 먼저 왔다 (꺼진 앱이 빠른 동작으로 켜짐) → 끝나면 앱을 끈다
static COLD_QUICK: AtomicBool = AtomicBool::new(false);
/// 우클릭·주소 동작이 들어올 때마다 오른다: 끄기 타이머는 그사이 새 동작이 왔으면 끄지 않는다
pub(super) static QUICK_GEN: AtomicU64 = AtomicU64::new(0);

/// 창이 보이거나 초점을 받았다 (창 상태 플러그인·OS 가 직접 띄운 경우까지)
pub fn mark_shown() {
    SHOWN.store(true, Ordering::SeqCst);
}

/// 주 창 열기. 창을 여는 곳은 모두 이것을 쓴다 (빠른 동작 뒤 끄기 판단)
pub fn show_main(app: &AppHandle) {
    use tauri::Manager;
    SHOWN.store(true, Ordering::SeqCst);
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.unminimize();
        let _ = w.show();
        let _ = w.set_focus();
    }
}

/// 첫 실행이 빠른 동작으로 시작했다 (창을 띄우지 않는다)
pub fn mark_cold_quick() {
    if !SHOWN.load(Ordering::SeqCst) {
        COLD_QUICK.store(true, Ordering::SeqCst);
    }
}

pub fn cold_quick() -> bool {
    COLD_QUICK.load(Ordering::SeqCst)
}

/// 꺼진 앱이 문서 카드로 켜졌다 (본창을 띄우지 않는다)
pub fn cold_card() -> bool {
    CARD_COLD.load(Ordering::SeqCst)
}

/// 화면: 빠른 동작이 실패했거나 결과를 창으로 보여야 할 때
#[tauri::command]
pub fn shell_show(app: AppHandle) {
    show_main(&app);
}

/// 숨은 본창에서 빠른 동작이 돌고 있다 (들어온 때부터 화면이 shell_quick_done 을 부를 때까지)
pub(super) static QUICK_BUSY: AtomicBool = AtomicBool::new(false);
/// 첫 인스턴스가 자기 실행 인자를 묶음에 넣었다 (setup 끝). 그 전에는 묶음을 넘기지 않는다:
/// 꺼진 앱에서 여러 파일을 우클릭하면 둘째 프로세스의 파일이 먼저 들어오고, 첫 인스턴스 자신의 파일은 창을 만든 뒤에야 들어온다.
/// 기다리지 않으면 "하나로 합치기"가 파일 하나짜리 둘로 갈린다
pub(super) static PRIMED: AtomicBool = AtomicBool::new(false);

pub fn mark_primed() {
    PRIMED.store(true, Ordering::SeqCst);
}

/// 꺼져 있던 앱이 우클릭(빠른 동작·카드)으로 켜졌을 때 끄는 규칙은 하나다:
/// 본창을 한 번도 안 띄웠고, 카드 창이 하나도 없고, 숨은 본창에서 도는 빠른 동작도, 엔진에 걸려 있는 일도 없을 때만 끈다.
/// (카드에서 "PDF로 저장"을 시키고 카드를 닫으면 도는 일이 같이 죽었고, 빠른 동작이 끝나면 열려 있는 카드가 같이 닫혔다)
pub(super) fn exit_if_idle(app: &AppHandle) {
    use tauri::Manager;
    if SHOWN.load(Ordering::SeqCst) || QUICK_BUSY.load(Ordering::SeqCst) {
        return;
    }
    if !COLD_QUICK.load(Ordering::SeqCst) && !CARD_COLD.load(Ordering::SeqCst) {
        return;
    }
    if app.webview_windows().keys().any(|l| l.starts_with("card-")) {
        return;
    }
    // 탐색기가 보낸 다음 파일을 모으는 중이다 (카드·여러 파일 열기는 아직 창이 없다): 지금 끄면 그 파일들이 사라진다
    if app.try_state::<ShellCollector>().map(|c| c.gathering()).unwrap_or(false) {
        return;
    }
    // 엔진이 아직 일하는 중이면(카드에서 시킨 변환, 막 넘어온 다음 묶음) 끝난 뒤 다시 본다. 지금 끄면 반쯤 된 결과만 남는다
    let busy = app.try_state::<std::sync::Arc<crate::sidecar::manager::SidecarManager>>().map(|m| m.busy()).unwrap_or(false);
    if busy {
        let app = app.clone();
        let gen = QUICK_GEN.load(Ordering::SeqCst);
        tauri::async_runtime::spawn(async move {
            tokio::time::sleep(Duration::from_secs(2)).await;
            // 그사이 새 우클릭 동작이 왔으면 그 동작이 끝날 때 다시 본다
            if QUICK_GEN.load(Ordering::SeqCst) == gen {
                exit_if_idle(&app);
            }
        });
        return;
    }
    app.exit(0);
}

/// 화면: 빠른 동작을 다 마쳤다. 꺼진 앱이 우클릭으로 켜졌고 그 사이 창을 열지 않았으면 끈다 (알림이 뜰 틈을 두고)
#[tauri::command]
pub fn shell_quick_done(app: AppHandle, collector: tauri::State<'_, ShellCollector>) {
    // 모으는 중인 다음 빠른 동작이 있으면 아직 일이 남았다 (그 동작이 끝나면 화면이 다시 부른다).
    // 카드 동작만 모으는 중이면 풀어 준다: 안 풀면 그 카드를 닫아도 앱이 숨은 채 남는다
    if !collector.gathering_quick() {
        QUICK_BUSY.store(false, Ordering::SeqCst);
    }
    let gen = QUICK_GEN.load(Ordering::SeqCst);
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(Duration::from_millis(1500)).await;
        // 그사이 새 우클릭 동작이 왔으면 그대로 둔다
        if QUICK_GEN.load(Ordering::SeqCst) == gen {
            exit_if_idle(&app);
        }
    });
}
