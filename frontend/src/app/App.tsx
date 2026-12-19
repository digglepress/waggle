import { Suspense, useEffect, useState } from 'react';
import { Outlet, ScrollRestoration, useBlocker, useLoaderData, useLocation, useMatches, useRouteLoaderData } from 'react-router-dom';

import type { Bootstrap } from '@/lib/api/contracts';
import { PendingForms } from '@/lib/hooks';
import { documentTitle, screenTitle } from '@/lib/routes';
import { useUiStore } from '@/stores/ui';
import { BumbleCDTheme } from '@/theme/BumbleCDTheme';
import { AppFrame, LoadingState, BumbleCDBox } from '@/ui';

export function App() {
  const [pending] = useState(() => new Set<symbol>());
  useBlocker(({ currentLocation, nextLocation }) =>
    pending.size > 0 && currentLocation.pathname !== nextLocation.pathname &&
    !window.confirm('Discard unsaved changes?'),
  );
  const bootstrap = useLoaderData<Bootstrap>();
  const scheme = useUiStore((state) => state.scheme);
  useEffect(() => {
    document.title = bootstrap.breadcrumbs.length
      ? documentTitle(bootstrap.breadcrumbs)
      : screenTitle(bootstrap.screen) + ' · BumbleCD';
  }, [bootstrap]);

  return (
    <BumbleCDTheme scheme={scheme}>
      <PendingForms.Provider value={pending}><Outlet /></PendingForms.Provider>
      <ScrollRestoration />
    </BumbleCDTheme>
  );
}

export function Workspace() {
  const bootstrap = useRouteLoaderData<Bootstrap>('root')!;
  const { scheme, navigationOpen, toggleNavigation, closeNavigation, toggleScheme } = useUiStore();
  const { pathname } = useLocation();
  const group = useMatches().find((match) => typeof match.handle === 'string')?.handle;
  return (
    <AppFrame
      bootstrap={bootstrap}
      path={typeof group === 'string' ? group : pathname}
      scheme={scheme}
      navigationOpen={navigationOpen}
      onToggleNavigation={toggleNavigation}
      onCloseNavigation={closeNavigation}
      onToggleScheme={toggleScheme}
      breadcrumbs={bootstrap.breadcrumbs}
      tabs={bootstrap.tabs}
      messages={bootstrap.messages}
    >
      <BumbleCDBox key={pathname}>
        <Suspense fallback={<LoadingState label="Loading page" />}>
          <Outlet />
        </Suspense>
      </BumbleCDBox>
    </AppFrame>
  );
}
