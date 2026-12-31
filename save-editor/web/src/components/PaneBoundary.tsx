/**
 * 面板级错误边界：某一侧（地图 / 3D）渲染抛错时，只让那一侧显示错误，
 * 不要把整棵 React 树卸载掉 —— 否则用户看到的就是「整个页面变灰/空白」。
 */
import { Component, type ErrorInfo, type ReactNode } from 'react';

interface Props {
  name: string;
  children: ReactNode;
  /** 出错时给用户的下一步建议 */
  hint?: string;
}

interface State {
  error: Error | null;
}

export class PaneBoundary extends Component<Props, State> {
  state: State = { error: null };

  static getDerivedStateFromError(error: Error): State {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    // 留在控制台里，方便用户直接复制给我们
    console.error(`[${this.props.name}] 渲染失败`, error, info.componentStack);
  }

  render(): ReactNode {
    const { error } = this.state;
    if (!error) return this.props.children;
    return (
      <div className="pane-crash">
        <div className="pane-crash-title">{this.props.name} 出错了</div>
        <div className="mono pane-crash-msg">{error.message || String(error)}</div>
        {this.props.hint ? <div className="hint">{this.props.hint}</div> : null}
        <div className="pane-crash-actions">
          <button className="tiny primary" onClick={() => this.setState({ error: null })}>
            重试
          </button>
          <button className="tiny" onClick={() => location.reload()}>
            刷新页面
          </button>
        </div>
      </div>
    );
  }
}
