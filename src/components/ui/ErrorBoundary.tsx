import { Component, type ReactNode } from "react";
import { AlertTriangle, RotateCcw, Copy, Check } from "lucide-react";
import { Button } from "./Button";

interface Props {
  children: ReactNode;
  /** 숨은 화면의 오류 안내는 보이지 않는다. 화면마다 하나씩 감싸므로, 이것이 없으면 한 화면이 죽었을 때
   *  그 안내가 다른 화면 위에도 겹쳐 뜬다 (화면은 스스로 숨지만 안내는 화면 대신 그려진다) */
  hidden?: boolean;
}

interface State {
  hasError: boolean;
  error: Error | null;
  copied: boolean;
}

export class ErrorBoundary extends Component<Props, State> {
  constructor(props: Props) {
    super(props);
    this.state = { hasError: false, error: null, copied: false };
  }

  static getDerivedStateFromError(error: Error): Partial<State> {
    return { hasError: true, error };
  }

  componentDidCatch(_error: Error, info: React.ErrorInfo) {
    // 컴포넌트 스택 캡처 (에러 리포트용)
    if (info.componentStack) {
      this.setState((prev) => ({
        ...prev,
        error: prev.error
          ? Object.assign(prev.error, { componentStack: info.componentStack })
          : prev.error,
      }));
    }
  }

  handleReset = () => {
    this.setState({ hasError: false, error: null, copied: false });
  };

  handleCopyError = async () => {
    if (!this.state.error) return;
    try {
      const err = this.state.error;
      const parts = [err.message];
      if (err.stack) parts.push('\n--- Stack ---\n' + err.stack);
      if ((err as Error & { componentStack?: string }).componentStack) {
        parts.push('\n--- Component ---\n' + (err as Error & { componentStack?: string }).componentStack);
      }
      await navigator.clipboard.writeText(parts.join(''));
      this.setState({ copied: true });
      setTimeout(() => this.setState({ copied: false }), 2000);
    } catch {
      // clipboard API 미지원 시 무시
    }
  };

  render() {
    if (this.state.hasError) {
      return (
        <div
          className="flex flex-col items-center justify-center h-full p-8 select-none"
          role="alert"
          hidden={this.props.hidden}
          style={this.props.hidden ? { display: "none" } : undefined}
        >
          <div
            className="w-16 h-16 rounded-full flex items-center justify-center mb-4"
            style={{ backgroundColor: "var(--color-error-subtle)" }}
          >
            <AlertTriangle size={32} style={{ color: "var(--color-error)" }} />
          </div>
          <h2
            className="ts-lg font-bold mb-2"
            style={{ color: "var(--color-text-primary)" }}
          >
            오류가 발생했습니다
          </h2>
          <p
            className="ts-sm mb-2 text-center max-w-md"
            style={{ color: "var(--color-text-muted)" }}
          >
            예상치 못한 오류가 발생했습니다. 아래 단추를 눌러 다시 시도하세요.
          </p>
          <p
            className="ts-2xs mb-4 text-center max-w-md"
            style={{ color: "var(--color-text-muted)" }}
          >
            문제가 반복되면 오류 내용을 복사해 관리자에게 전하세요.
          </p>
          {/* 한국어 문장(앱이 낸 오류)이면 그대로, 아니면(자바스크립트 영어 원문) 뜻만 알리고 원문은 접어 둔다 */}
          {this.state.error && /[가-힣]/.test(this.state.error.message) && (
            <p className="ts-sm mb-3 text-center max-w-md" style={{ color: "var(--color-text-primary)" }}>{this.state.error.message}</p>
          )}
          {this.state.error && (
            <details className="relative max-w-lg w-full mb-4">
              <summary className="ts-2xs mb-2 text-center" style={{ color: "var(--color-text-muted)", cursor: "pointer" }}>관리자에게 전할 오류 내용 보기</summary>
              <pre
                className="ts-2xs text-mono p-3 rounded-lg overflow-auto"
                style={{
                  backgroundColor: "var(--color-bg-tertiary)",
                  color: "var(--color-text-muted)",
                  maxHeight: 120,
                }}
              >
                {this.state.error.message}
              </pre>
              <button
                onClick={this.handleCopyError}
                className="mt-1 p-1 rounded transition-colors"
                style={{ color: "var(--color-text-muted)" }}
                title="오류 내용 복사"
                aria-label="오류 내용 복사"
              >
                {this.state.copied ? <Check size={14} /> : <Copy size={14} />}
              </button>
            </details>
          )}
          {/* 공용 단추: 어두운 화면에서도 초록 위 글자색(accent-ink)과 누름·초점 모양이 맞는다 */}
          <Button onClick={this.handleReset}>
            <RotateCcw size={16} /> 다시 시도
          </Button>
        </div>
      );
    }

    return this.props.children;
  }
}
