import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';

import { App } from '@/app/App';
import { bootstrapSchema } from '@/lib/api/contracts';
import '@/theme/styles';

const root = document.getElementById('waggle-root');
const bootstrap = document.getElementById('waggle-bootstrap');
if (root && bootstrap?.textContent) {
  const data = bootstrapSchema.parse(JSON.parse(bootstrap.textContent));
  createRoot(root).render(<StrictMode><App bootstrap={data} /></StrictMode>);
}
