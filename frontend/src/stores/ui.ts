import { create } from 'zustand';

type Scheme = 'light' | 'dark';

type UiState = {
  navigationOpen: boolean;
  scheme: Scheme;
  toggleNavigation: () => void;
  closeNavigation: () => void;
  toggleScheme: () => void;
  setScheme: (scheme: Scheme) => void;
};

function initialScheme(): Scheme {
  try {
    const saved = localStorage.getItem('bumblecd_theme');
    if (saved === 'light' || saved === 'dark') return saved;
  } catch {
    /* Storage may be unavailable. */
  }
  return 'dark';
}

function persistScheme(scheme: Scheme) {
  try {
    localStorage.setItem('bumblecd_theme', scheme);
  } catch {
    /* Storage may be unavailable. */
  }
  if (typeof document !== 'undefined') {
    document.documentElement.dataset.theme = scheme;
    document.documentElement.style.colorScheme = scheme;
  }
}

export const useUiStore = create<UiState>()((set) => ({
  navigationOpen: false,
  scheme: initialScheme(),
  toggleNavigation: () => set((state) => ({ navigationOpen: !state.navigationOpen })),
  closeNavigation: () => set({ navigationOpen: false }),
  setScheme: (scheme) => {
    persistScheme(scheme);
    set({ scheme });
  },
  toggleScheme: () => set((state) => {
    const next: Scheme = state.scheme === 'dark' ? 'light' : 'dark';
    persistScheme(next);
    return { scheme: next };
  }),
}));
