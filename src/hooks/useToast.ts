import { useState, useCallback, useRef } from "react";
import type { ToastData, ToastType } from "../components/ui/Toast";

export function useToast() {
  const [toasts, setToasts] = useState<ToastData[]>([]);
  const idCounter = useRef(0);

  // 저절로 닫기는 알림 쪽(Toast)이 한다: 마우스·초점이 올라가 있는 동안은 기다리고, 오류는 더 오래 둔다
  const showToast = useCallback((message: string, type: ToastType = "info") => {
    const id = `toast-${++idCounter.current}`;
    // 다섯 개까지. 자리가 모자라면 오류가 아닌 알림부터 버린다: 오래된 것부터 버리면 12초 떠 있어야 할 오류가
    // 뒤에 온 결과 알림 다섯 개에 밀려 읽기 전에 사라졌다. 오류뿐이면 가장 오래된 오류
    setToasts((prev) => {
      const kept = [...prev];
      while (kept.length > 4) {
        const at = kept.findIndex((t) => t.type !== "error");
        kept.splice(at < 0 ? 0 : at, 1);
      }
      return [...kept, { id, message, type }];
    });
    return id;
  }, []);

  const dismissToast = useCallback((id: string) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  return { toasts, showToast, dismissToast };
}
