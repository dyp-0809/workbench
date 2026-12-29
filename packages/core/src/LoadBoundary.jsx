import { Component } from 'react';

export class LoadBoundary extends Component {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  render() {
    if (!this.state.failed) return this.props.children;
    return <div role="alert">内容加载失败，请保存其他修改后<a href={window.location.href}>刷新页面</a>。</div>;
  }
}
