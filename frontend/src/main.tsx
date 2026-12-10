import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';

import { DashboardErrorBoundary } from '@/app/DashboardErrorBoundary';
import { App } from '@/app/App';
import { bootstrapSchema } from '@/lib/api/contracts';
import '@/theme/styles';

const root = document.getElementById('waggle-root');
const bootstrap = document.getElementById('waggle-bootstrap');
if (root && bootstrap?.textContent) {
  const data = bootstrapSchema.safeParse(JSON.parse(bootstrap.textContent));
  if (data.success) {
    createRoot(root).render(
      <StrictMode><DashboardErrorBoundary><App bootstrap={data.data} /></DashboardErrorBoundary></StrictMode>,
    );
  }
}
