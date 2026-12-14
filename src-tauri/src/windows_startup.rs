use std::{io, ptr};
use windows_sys::Win32::{
    Foundation::{CloseHandle, HANDLE, WAIT_ABANDONED, WAIT_OBJECT_0, WAIT_TIMEOUT},
    System::Threading::{CreateMutexW, ReleaseMutex, WaitForSingleObject},
};

/// 시작 잠금을 기다리는 상한. 앞 실행이 켜다 멈추면(웹뷰 초기화가 끝나지 않음 등) 끝없이 기다려 뒤 실행이 보이지 않는 채 남았다
pub(crate) const STARTUP_WAIT_MS: u32 = 30_000;

/// Explorer는 선택한 파일마다 앱을 시작한다. Tauri의 Windows 단일 인스턴스 플러그인은
/// 첫 프로세스가 자체 뮤텍스를 만든 뒤 메시지 수신 창을 만들기 전에 둘째가 들어오면
/// 둘째도 앱을 켠다. 별도 잠금으로 플러그인의 초기화 구간을 한 프로세스씩 통과시킨다.
/// 상한 안에 못 쥐면 TimedOut: 부르는 쪽은 잠금 없이 켠다(플러그인이 앞 실행 창을 찾아 넘기거나 스스로 켠다)
pub(crate) fn lock(app_id: &str) -> io::Result<StartupLock> {
    StartupLock::acquire(&format!(r"Local\{app_id}-startup"), STARTUP_WAIT_MS)
}

/// 앞 실행이 있으면 플러그인보다 먼저 같은 창(`<id>-sic`/`<id>-siw`)에 플러그인이 받는 꼴(single_forward::payload,
/// 옛 판 앱도 받는다)로 작업 폴더·인자를 보낸다. 플러그인은 10초 한 번만 보내 앞 실행이 바쁘면 인자를 버렸다: 받을 때까지 다시 보낸다(single_forward).
/// 앞 실행이 없거나 기다리는 사이 끝났으면 NoInstance (이 실행이 켜진다), 보낼 수 있는 창이 관리자 권한으로 켠 앱 것뿐이면 바로 GaveUp
pub(crate) fn forward_to_running(app_id: &str) -> crate::single_forward::Outcome {
    use crate::single_forward::{payload, reply, run, GIVE_UP, SEND_TIMEOUT_MS};
    use windows_sys::Win32::{
        Foundation::{GetLastError, SetLastError},
        System::{DataExchange::COPYDATASTRUCT, Threading::{OpenMutexW, SYNCHRONIZATION_SYNCHRONIZE}},
        UI::WindowsAndMessaging::{AllowSetForegroundWindow, FindWindowExW, GetWindowThreadProcessId, SendMessageTimeoutW, SMTO_NORMAL, WM_COPYDATA},
    };
    let wide = |s: String| s.encode_utf16().chain(Some(0)).collect::<Vec<u16>>();
    let (mutex, class, window) = (wide(format!("{app_id}-sim")), wide(format!("{app_id}-sic")), wide(format!("{app_id}-siw")));
    let mut parts = vec![std::env::current_dir().unwrap_or_default().to_string_lossy().into_owned()];
    parts.extend(std::env::args_os().map(|a| a.to_string_lossy().into_owned()));
    let (kind, data) = payload(&parts);
    let alive = || {
        let h = unsafe { OpenMutexW(SYNCHRONIZATION_SYNCHRONIZE, 0, mutex.as_ptr()) };
        if h.is_null() {
            return false;
        }
        unsafe { CloseHandle(h) };
        true
    };
    let find = |after: Option<isize>| {
        let h = unsafe { FindWindowExW(ptr::null_mut(), after.unwrap_or(0) as _, class.as_ptr(), window.as_ptr()) };
        (!h.is_null()).then_some(h as isize)
    };
    let send = |hwnd: isize| {
        let hwnd = hwnd as windows_sys::Win32::Foundation::HWND;
        let mut pid = 0u32;
        unsafe { GetWindowThreadProcessId(hwnd, &mut pid) };
        if pid != 0 {
            unsafe { AllowSetForegroundWindow(pid) };
        }
        let cds = COPYDATASTRUCT { dwData: kind, cbData: data.len() as u32, lpData: data.as_ptr() as *mut _ };
        // 오류 번호를 비우고 보낸다: 앞의 AllowSetForegroundWindow 도 접근 거부(5)를 남길 수 있다
        unsafe {
            SetLastError(0);
            let result = SendMessageTimeoutW(hwnd, WM_COPYDATA, 0, &cds as *const _ as isize, SMTO_NORMAL, SEND_TIMEOUT_MS, ptr::null_mut());
            reply(result, GetLastError())
        }
    };
    run(GIVE_UP, alive, find, send, std::thread::sleep, std::time::Instant::now)
}

pub(crate) struct StartupLock(HANDLE);

impl StartupLock {
    fn acquire(name: &str, wait_ms: u32) -> io::Result<Self> {
        let name: Vec<u16> = name.encode_utf16().chain(Some(0)).collect();
        let handle = unsafe { CreateMutexW(ptr::null(), 0, name.as_ptr()) };
        if handle.is_null() {
            return Err(io::Error::last_os_error());
        }
        let error = match unsafe { WaitForSingleObject(handle, wait_ms) } {
            WAIT_OBJECT_0 | WAIT_ABANDONED => return Ok(Self(handle)),
            WAIT_TIMEOUT => io::Error::from(io::ErrorKind::TimedOut),
            _ => io::Error::last_os_error(),
        };
        unsafe { CloseHandle(handle) };
        Err(error)
    }
}

impl Drop for StartupLock {
    fn drop(&mut self) {
        // Windows 뮤텍스는 획득한 스레드에서 놓고, 마지막 핸들이 닫히면 사라진다.
        unsafe {
            ReleaseMutex(self.0);
            CloseHandle(self.0);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn second_launch_waits_for_the_first_startup() {
        let name = format!(r"Local\com.kordoc-ai.test-startup-{}", std::process::id());
        let first = StartupLock::acquire(&name, 0).expect("첫 앱의 잠금");
        std::thread::scope(|scope| {
            let waiting = scope.spawn(|| StartupLock::acquire(&name, 0).err().map(|e| e.kind()));
            assert_eq!(waiting.join().unwrap(), Some(io::ErrorKind::TimedOut));
            drop(first);
            let next = scope.spawn(|| StartupLock::acquire(&name, 0).map(drop));
            next.join().unwrap().expect("첫 앱이 잠금을 놓으면 다음 앱이 지나간다");
        });
    }
}
