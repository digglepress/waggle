import { Component } from 'react';
import type { ReactNode } from 'react';

export class DashboardErrorBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  render() {
    if (this.state.failed) {
      return (
        <main className="wg-content" role="alert">
          <div className="wg-page">
            <section className="wg-state" data-tone="danger">
              <h1 className="wg-state-title">BumbleCD could not load this page</h1>
              <p className="wg-state-description">Reload the page to restore the control plane interface.</p>
              <div className="wg-state-actions">
                <a className="wg-foot-link" href={window.location.href}>Reload page</a>
              </div>
            </section>
          </div>
        </main>
      );
    }
    return this.props.children;
  }
}
