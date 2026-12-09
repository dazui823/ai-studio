import { Component, type ErrorInfo, type ReactNode } from 'react'

interface Props {
  children: ReactNode
}

interface State {
  error: Error | null
}

export default class ErrorBoundary extends Component<Props, State> {
  state: State = { error: null }

  static getDerivedStateFromError(error: Error): State {
    return { error }
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    void window.appApi.reportError('render', {
      message: error.message,
      stack: `${error.stack ?? ''}\n${info.componentStack ?? ''}`
    })
  }

  render() {
    if (this.state.error) {
      return (
        <div className="error-boundary">
          <div className="plan-title">页面出了点问题</div>
          <div className="plan-row">{this.state.error.message}</div>
          <div className="project-meta">详细信息已写入日志，可重启应用继续。</div>
        </div>
      )
    }
    return this.props.children
  }
}
