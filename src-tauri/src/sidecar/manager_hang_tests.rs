//! 61차 M: 멈춤 감시가 엔진을 다시 켜면 기다리던 호출이 모두 "엔진이 멈췄습니다(프로세스 종료)"로 끝나, 화면(src/lib/rpc.ts)이
//! 엔진을 멈추게 한 그 읽기 호출을 새 엔진에 다시 보냈고 새 엔진도 같은 자리에서 멈췄다(실제 감시 간격이면 2분 넘게 한 번 더 기다린 뒤 또 죽인다).
//! ping 에는 답하고 doc_info 를 받으면 주 스레드가 멈추는 가짜 엔진으로 본다. 판정은 시간이 아니라 결과 글자.

use super::*;
#[cfg(not(windows))]
use crate::sidecar::hung::{ENGINE_HUNG, ENGINE_KILLER};

const STUCK: &str = "/x/멈추는 문서.hwpx";

fn doc_info(stream: &str) -> Option<serde_json::Value> {
    Some(serde_json::json!({ "path": STUCK, "__stream": stream }))
}

#[cfg(unix)]
#[test]
fn watchdog_does_not_resend_the_call_that_hung_the_engine() {
    let _env = FAKE_ENGINE_ENV.lock().unwrap_or_else(|e| e.into_inner());
    let node = std::process::Command::new("which").arg("node").output().map(|o| String::from_utf8_lossy(&o.stdout).trim().to_string()).unwrap_or_default();
    if node.is_empty() {
        println!("node 가 없어 건너뜀");
        return;
    }
    std::env::set_var("KORDOC_NODE_PATH", &node);
    let dir = std::env::temp_dir().join(format!("kordoc-hang-engine-{}", std::process::id()));
    std::fs::create_dir_all(dir.join("dist")).unwrap();
    std::fs::create_dir_all(dir.join("node_modules")).unwrap();
    // ping·list_files 에는 답하고, doc_info 를 받으면 주 스레드가 멈춘다 (CPU 를 쓰지 않게 Atomics.wait)
    std::fs::write(
        dir.join("dist").join("main.js"),
        r#"let buf = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (d) => {
  buf += d;
  for (let i = buf.indexOf('\n'); i >= 0; i = buf.indexOf('\n')) {
    const line = buf.slice(0, i);
    buf = buf.slice(i + 1);
    let req;
    try { req = JSON.parse(line); } catch { continue; }
    if (req.method === 'ping') process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: req.id, result: 'pong' }) + '\n');
    if (req.method === 'list_files') process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: req.id, result: [] }) + '\n');
    if (req.method === 'doc_info') Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0);
  }
});
process.stdin.on('end', () => process.exit(0));
"#,
    )
    .unwrap();
    std::env::set_var("KORDOC_SIDECAR_DIR", &dir);
    let wait = Duration::from_millis(600);

    tauri::async_runtime::block_on(async {
        let mgr = SidecarManager::new();
        mgr.start().await.expect("가짜 엔진 켜기");
        let first_gen = mgr.ready_generation();

        // 1) 읽기 호출이 엔진을 멈춘다. 감시가 다시 켜면 그 호출은 화면이 다시 보내지 않는 오류로, 멈춘 뒤에 보낸 호출은 다시 보내도 되는 오류로
        let m = Arc::clone(&mgr);
        let first = tokio::spawn(async move { m.call("doc_info", doc_info("kd-a")).await });
        tokio::time::sleep(Duration::from_millis(300)).await;
        // 2초 안에 켠 엔진은 그대로 쓰는 묶기를 건너뛴다 (실제 감시는 2분 넘게 기다린 뒤에 켠다)
        *mgr.last_start.lock().unwrap() = None;
        let m = Arc::clone(&mgr);
        let watch = tokio::spawn(async move { m.restart_if_hung(wait).await });
        tokio::time::sleep(Duration::from_millis(150)).await;
        let m = Arc::clone(&mgr);
        let later = tokio::spawn(async move { m.call("list_files", Some(serde_json::json!({ "dir": "/x" }))).await });
        assert!(watch.await.unwrap(), "멈춘 엔진을 다시 켜지 않았다");
        let err = first.await.unwrap().err().map(|e| e.to_string()).unwrap_or_default();
        assert_eq!(err, ENGINE_HUNG, "엔진을 멈추게 한 호출이 화면이 다시 보내는 오류로 끝났다");
        let err = later.await.unwrap().err().map(|e| e.to_string()).unwrap_or_default();
        assert_eq!(err, ENGINE_STOPPED, "멈춘 뒤에 보낸 호출은 화면이 다시 보내도 된다");
        assert!(mgr.ready_generation() > first_gen);

        // 2) 사용자가 같은 문서로 한 번 더 한다: 또 멈추면 같은 오류
        let m = Arc::clone(&mgr);
        let second = tokio::spawn(async move { m.call("doc_info", doc_info("kd-b")).await });
        tokio::time::sleep(Duration::from_millis(300)).await;
        *mgr.last_start.lock().unwrap() = None;
        assert!(mgr.restart_if_hung(wait).await);
        let err = second.await.unwrap().err().map(|e| e.to_string()).unwrap_or_default();
        assert_eq!(err, ENGINE_HUNG);

        // 3) 잇달아 두 번 엔진을 멈추게 한 요청은 엔진에 보내지 않고 바로 막는다 (엔진은 그대로 답한다)
        let t = Instant::now();
        let err = mgr.call("doc_info", doc_info("kd-c")).await.err().map(|e| e.to_string()).unwrap_or_default();
        assert_eq!(err, ENGINE_KILLER);
        assert!(t.elapsed() < Duration::from_secs(1));
        assert!(!mgr.busy());
        assert!(mgr.answers_ping(Duration::from_secs(2)).await, "막은 요청이 엔진에 갔다");
        // 다른 요청은 그대로 간다
        let ok = mgr.call("list_files", Some(serde_json::json!({ "dir": "/x" }))).await.expect("목록 읽기");
        assert!(ok.result.is_some());
        mgr.stop().await;
    });
    let _ = std::fs::remove_dir_all(&dir);
}

/// 97차 k17: 매개변수 없는 호출(받은 공문 목록·설정 읽기)이 잇달아 엔진을 멈추게 해 막히면 "이 문서를 처리하다 … 한글에서 열어 다른 이름으로
/// 저장한 뒤 그 파일로 해 보거나" 라고 알렸다: 지목한 문서가 없어 할 수 없는 안내다. 막힌 호출은 엔진에 가지 않으므로 엔진 없이 본다
// Windows 시험 실행 파일에는 설치본의 매니페스트(공용 컨트롤 6)가 없다: call 을 부르면 창 코드까지 링크돼 시험 전체가
// STATUS_ENTRYPOINT_NOT_FOUND 로 켜지지 않는다(5회차부터 Windows Rust 시험이 통째로 안 돌았다). 문장 고르기는 hung.rs 의 시험이 Windows 에서도 본다
#[cfg(not(windows))]
#[test]
fn blocked_call_without_a_document_is_not_told_to_resave_the_document() {
    tauri::async_runtime::block_on(async {
        let mgr = SidecarManager::new();
        for (method, params) in [("inbox_list", None), ("get_settings", Some(serde_json::json!({ "__stream": "kd-9" })))] {
            let fp = fingerprint(method, params.as_ref());
            for id in [901, 902] {
                mgr.hang.sent(id, fp);
                std::thread::sleep(Duration::from_millis(2));
                mgr.hang.blame(Instant::now());
                assert_eq!(mgr.hang.finished(id, fp, false), Ended::Hung);
            }
            let err = mgr.call(method, params).await.err().map(|e| e.to_string()).unwrap_or_default();
            assert!(err.contains("잇달아 멈춰") && err.contains("앱을 다시 켠 뒤"), "{method}: {err}");
            assert!(!err.contains("이 문서") && !err.contains("그 파일"), "{method}: {err}");
        }
        // 문서를 지목한 호출은 예전 문장 그대로
        let params = doc_info("kd-a");
        let fp = fingerprint("doc_info", params.as_ref());
        for id in [903, 904] {
            mgr.hang.sent(id, fp);
            std::thread::sleep(Duration::from_millis(2));
            mgr.hang.blame(Instant::now());
            mgr.hang.finished(id, fp, false);
        }
        assert_eq!(mgr.call("doc_info", params).await.err().map(|e| e.to_string()).unwrap_or_default(), ENGINE_KILLER);
    });
}

/// 97차 k17: 엔진이 입력(stdin)을 닫았는데 프로세스는 살아 있으면 쓰기 스레드만 끝난다. 상태는 Ready 그대로라 다시 켜지 않아 그 뒤 모든 호출이
/// 바로 "엔진이 멈췄습니다"로 실패했고(화면이 다시 켜기를 불러도 Ready 라 그대로), 쓰다 실패한 줄의 호출은 응답 상한(30분~6시간)까지 매달렸다.
/// close_input 을 받으면 입력만 닫고(fd 0 을 직접 닫는다: Node 의 process.stdin.destroy() 는 fd 를 닫지 않아 쓰기가 실패하지 않는다) 30초 살아 있는
/// 가짜 엔진으로 본다
#[cfg(unix)]
#[test]
fn engine_that_closed_its_input_is_restarted_and_its_calls_end() {
    let _env = FAKE_ENGINE_ENV.lock().unwrap_or_else(|e| e.into_inner());
    let node = std::process::Command::new("which").arg("node").output().map(|o| String::from_utf8_lossy(&o.stdout).trim().to_string()).unwrap_or_default();
    if node.is_empty() {
        println!("node 가 없어 건너뜀");
        return;
    }
    std::env::set_var("KORDOC_NODE_PATH", &node);
    let dir = std::env::temp_dir().join(format!("kordoc-deaf-engine-{}", std::process::id()));
    std::fs::create_dir_all(dir.join("dist")).unwrap();
    std::fs::create_dir_all(dir.join("node_modules")).unwrap();
    std::fs::write(
        dir.join("dist").join("main.js"),
        r#"const send = (id, result) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, result }) + '\n');
let buf = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (d) => {
  buf += d;
  for (let i = buf.indexOf('\n'); i >= 0; i = buf.indexOf('\n')) {
    const line = buf.slice(0, i);
    buf = buf.slice(i + 1);
    let req;
    try { req = JSON.parse(line); } catch { continue; }
    if (req.method === 'ping') send(req.id, 'pong');
    if (req.method === 'list_files') send(req.id, []);
    if (req.method === 'close_input') { send(req.id, true); require('fs').closeSync(0); }
  }
});
setTimeout(() => process.exit(0), 30000);
"#,
    )
    .unwrap();
    std::env::set_var("KORDOC_SIDECAR_DIR", &dir);
    let soon = Duration::from_secs(5);

    tauri::async_runtime::block_on(async {
        let mgr = SidecarManager::new();
        mgr.start().await.expect("가짜 엔진 켜기");
        let first_gen = mgr.ready_generation();
        mgr.call("close_input", None).await.expect("입력 닫기");
        tokio::time::sleep(Duration::from_millis(300)).await;
        // 이 호출의 줄을 쓰다 쓰기 스레드가 끝난다 (엔진은 살아 있고 답은 오지 않는다)
        let m = Arc::clone(&mgr);
        let lost = tokio::spawn(async move { m.call("doc_info", doc_info("kd-a")).await });
        tokio::time::sleep(Duration::from_millis(300)).await;
        // 그 뒤의 호출은 바로 화면이 다시 켜는 오류로
        let later = timeout(soon, mgr.call("list_files", Some(serde_json::json!({ "dir": "/x" })))).await.expect("입력이 닫힌 엔진에 보낸 호출이 끝나지 않았다");
        assert_eq!(later.err().map(|e| e.to_string()).unwrap_or_default(), ENGINE_STOPPED);
        // 쓰다 실패한 줄의 호출도 매달리지 않고 끝난다
        let err = timeout(soon, lost).await.expect("입력이 닫힌 엔진에 보낸 호출이 끝나지 않았다").unwrap().err().map(|e| e.to_string()).unwrap_or_default();
        assert_eq!(err, ENGINE_STOPPED);
        // 상태가 Ready 로 남지 않아 화면의 다시 켜기가 먹는다
        let t = Instant::now();
        while mgr.status().await == SidecarStatus::Ready && t.elapsed() < soon {
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
        assert!(matches!(mgr.status().await, SidecarStatus::Error(_)), "입력이 닫힌 엔진이 Ready 로 남았다");
        mgr.restart_if_crashed().await.expect("다시 켜기");
        assert!(mgr.ready_generation() > first_gen);
        let ok = mgr.call("list_files", Some(serde_json::json!({ "dir": "/x" }))).await.expect("다시 켠 엔진의 목록 읽기");
        assert!(ok.result.is_some());
        mgr.stop().await;
    });
    let _ = std::fs::remove_dir_all(&dir);
}
