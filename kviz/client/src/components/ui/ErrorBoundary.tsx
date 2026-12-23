import { Component } from 'react';
import type { ReactNode, ErrorInfo } from 'react';

interface Props { children: ReactNode; name?: string }
interface State { error: Error | null }

export class ErrorBoundary extends Component<Props, State> {
  constructor(props: Props) { super(props); this.state = { error: null }; }
  static getDerivedStateFromError(e: Error): State { return { error: e }; }
  componentDidCatch(e: Error, info: ErrorInfo) {
    console.error(`[ErrorBoundary${this.props.name ? ':' + this.props.name : ''}]`, e, info.componentStack);
    // Auto-reload once on chunk load failure (after deploy, stale chunk URL)
    const isChunk = e.name === 'ChunkLoadError' || /Loading chunk|failed to fetch dynamically imported module/i.test(e.message);
    if (isChunk) {
      const key = 'sw-chunk-reload';
      if (!sessionStorage.getItem(key)) {
        sessionStorage.setItem(key, '1');
        window.location.reload();
      }
    }
  }
  render() {
    if (!this.state.error) return this.props.children;
    return (
      <div style={{ padding: 24, textAlign: 'center', color: 'var(--text-2)', fontFamily: 'var(--font,sans-serif)' }}>
        <div style={{ marginBottom: 12, fontSize: 14 }}>Не удалось показать блок</div>
        <button
          onClick={() => this.setState({ error: null })}
          style={{ padding: '8px 20px', borderRadius: 8, border: '1px solid var(--border)', background: 'var(--surface)', cursor: 'pointer', fontSize: 13, fontFamily: 'inherit' }}
        >
          Обновить
        </button>
      </div>
    );
  }
}
