//! 웹뷰 저장소 지우기 (설정 › 보안 › 작업 흔적 모두 지우기)
//!
//! 내장 편집기는 고치던 문서를 자동 저장(IndexedDB)에 두는데, 옛 판은 켤 때마다 다른 포트로 떠서
//! 그 출처의 저장소를 앱이 다시 열 수 없었다. 웹뷰 프로필의 IndexedDB·캐시를 모든 출처에서 지운다.
//! 본창은 IndexedDB 를 쓰지 않고(설정·대화는 localStorage) 화면 설정이 지워지지 않게 localStorage 는 건드리지 않는다.

#[tauri::command]
pub async fn wipe_web_storage(window: tauri::WebviewWindow) -> Result<(), String> {
    #[cfg(any(windows, target_os = "macos"))]
    let (tx, rx) = tokio::sync::mpsc::channel(1);
    #[cfg(windows)]
    {
        use webview2_com::ClearBrowsingDataCompletedHandler;
        use webview2_com::Microsoft::Web::WebView2::Win32::{
            ICoreWebView2Profile2, ICoreWebView2_13, COREWEBVIEW2_BROWSING_DATA_KINDS,
            COREWEBVIEW2_BROWSING_DATA_KINDS_CACHE_STORAGE,
            COREWEBVIEW2_BROWSING_DATA_KINDS_DISK_CACHE,
            COREWEBVIEW2_BROWSING_DATA_KINDS_INDEXED_DB,
        };
        use windows_core::Interface;

        let kinds = COREWEBVIEW2_BROWSING_DATA_KINDS(
            COREWEBVIEW2_BROWSING_DATA_KINDS_INDEXED_DB.0
                | COREWEBVIEW2_BROWSING_DATA_KINDS_CACHE_STORAGE.0
                | COREWEBVIEW2_BROWSING_DATA_KINDS_DISK_CACHE.0,
        );
        window
            .with_webview(move |wv| unsafe {
                let done = (|| -> windows_core::Result<()> {
                    let core = wv.controller().CoreWebView2()?;
                    let profile = core
                        .cast::<ICoreWebView2_13>()?
                        .Profile()?
                        .cast::<ICoreWebView2Profile2>()?;
                    let complete = tx.clone();
                    let handler =
                        ClearBrowsingDataCompletedHandler::create(Box::new(move |result| {
                            let _ = complete.try_send(result.map_err(|e| e.to_string()));
                            Ok(())
                        }));
                    profile.ClearBrowsingData(kinds, &handler)
                })();
                if let Err(e) = done {
                    let _ = tx.try_send(Err(e.to_string()));
                }
            })
            .map_err(|e| e.to_string())?;
    }
    // macOS: 기본 저장소(WKWebsiteDataStore)의 IndexedDB·캐시를 모든 출처에서 (localStorage 는 그대로 — Windows 와 같다)
    #[cfg(target_os = "macos")]
    {
        window
            .with_webview(move |wv| unsafe {
                use objc2_foundation::{NSDate, NSSet, NSString};
                use objc2_web_kit::{
                    WKWebView, WKWebsiteDataTypeDiskCache, WKWebsiteDataTypeFetchCache,
                    WKWebsiteDataTypeIndexedDBDatabases,
                };
                let view: &WKWebView = &*(wv.inner() as *const WKWebView);
                let store = view.configuration().websiteDataStore();
                let kinds: [&NSString; 3] = [
                    WKWebsiteDataTypeIndexedDBDatabases,
                    WKWebsiteDataTypeFetchCache,
                    WKWebsiteDataTypeDiskCache,
                ];
                let types = NSSet::from_slice(&kinds);
                let done = block2::RcBlock::new(move || {
                    let _ = tx.try_send(Ok(()));
                });
                store.removeDataOfTypes_modifiedSince_completionHandler(
                    &types,
                    &NSDate::distantPast(),
                    &done,
                );
            })
            .map_err(|e| e.to_string())?;
    }
    #[cfg(not(any(windows, target_os = "macos")))]
    {
        let _ = window;
        Err("이 환경에서는 웹뷰 저장소 삭제를 확인할 수 없습니다".to_owned())
    }
    #[cfg(any(windows, target_os = "macos"))]
    wait_for_clear(rx).await
}

#[cfg(any(windows, target_os = "macos", test))]
async fn wait_for_clear(
    mut rx: tokio::sync::mpsc::Receiver<Result<(), String>>,
) -> Result<(), String> {
    tokio::time::timeout(std::time::Duration::from_secs(30), rx.recv())
        .await
        .map_err(|_| "웹뷰 저장소 삭제 응답 시간 초과".to_owned())?
        .ok_or_else(|| "웹뷰 저장소 삭제 완료를 확인할 수 없습니다".to_owned())?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn reports_completion_and_errors_only_after_the_callback() {
        let (tx, rx) = tokio::sync::mpsc::channel(1);
        let mut task = tokio::spawn(wait_for_clear(rx));
        assert!(
            tokio::time::timeout(std::time::Duration::from_millis(20), &mut task)
                .await
                .is_err()
        );
        tx.try_send(Err("failed".to_owned())).unwrap();
        assert_eq!(task.await.unwrap(), Err("failed".to_owned()));

        let (tx, rx) = tokio::sync::mpsc::channel(1);
        tx.try_send(Ok(())).unwrap();
        assert!(wait_for_clear(rx).await.is_ok());
        let (tx, rx) = tokio::sync::mpsc::channel(1);
        drop(tx);
        assert!(wait_for_clear(rx).await.is_err());
    }
}
