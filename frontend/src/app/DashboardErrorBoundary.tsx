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
        <main role="alert">
          <h1>Waggle couldn’t load this page</h1>
          <p>Reload the page to try again.</p>
          <a href={window.location.href}>Reload page</a>
        </main>
      );
    }
    return this.props.children;
  }
}
