use std::sync::Arc;
use tauri::State;

use crate::error::AppError;
use crate::sidecar::manager::{SidecarManager, SidecarStatus};

use super::rpc_methods::ALLOWED_METHODS;

#[tauri::command]
pub async fn sidecar_status(
    manager: State<'_, Arc<SidecarManager>>,
) -> Result<SidecarStatus, AppError> {
    Ok(manager.status().await)
}

/// 화이트리스트 기반 RPC 호출 — settings.rs에서도 이 함수를 경유
#[tauri::command]
pub async fn sidecar_call(
    method: String,
    params: Option<serde_json::Value>,
    manager: State<'_, Arc<SidecarManager>>,
) -> Result<serde_json::Value, AppError> {
    if !ALLOWED_METHODS.contains(&method.as_str()) {
        return Err(AppError::JsonRpc(format!("Disallowed method: {}", method)));
    }

    manager.call(&method, params).await?.extract_result()
}

/// 켜짐을 확인한 엔진의 세대 (sidecar:restarted 이벤트가 싣는 값과 같다). 화면이 다시 켜짐 한 번에 여러 길로 온 알림을 하나로 묶는다
#[tauri::command]
pub fn sidecar_generation(manager: State<'_, Arc<SidecarManager>>) -> u64 {
    manager.ready_generation()
}

#[tauri::command]
pub async fn sidecar_start(manager: State<'_, Arc<SidecarManager>>) -> Result<(), AppError> {
    manager.restart_if_crashed().await
}
