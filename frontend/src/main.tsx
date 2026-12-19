import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { RouterProvider } from 'react-router-dom';

import { DashboardErrorBoundary } from '@/app/DashboardErrorBoundary';
import { createRouter } from '@/app/router';
import { bootstrapSchema } from '@/lib/api/contracts';
import { useUiStore } from '@/stores/ui';
import '@/theme/styles';

const root = document.getElementById('bumblecd-root');
const bootstrap = document.getElementById('bumblecd-bootstrap');
if (root && bootstrap?.textContent) {
  const data = bootstrapSchema.safeParse(JSON.parse(bootstrap.textContent));
  if (data.success) {
    if (data.data.screen === 'login' || data.data.screen === 'setup') {
      try {
        if (!localStorage.getItem('bumblecd_theme')) useUiStore.getState().setScheme('light');
      } catch { /* The browser may restrict storage. */ }
    }
    const router = createRouter(data.data);
    createRoot(root).render(
      <StrictMode>
        <DashboardErrorBoundary>
          <RouterProvider router={router} />
        </DashboardErrorBoundary>
      </StrictMode>,
    );
  } else {
    root.textContent = 'BumbleCD could not load your session. Reload this page to try again.';
  }
}
