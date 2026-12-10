import { create } from 'zustand';
import { persist } from 'zustand/middleware';

type UiState = {
  navigationOpen: boolean;
  scheme: 'light' | 'dark';
  toggleNavigation: () => void;
  closeNavigation: () => void;
  toggleScheme: () => void;
};

function initialScheme(): 'light' | 'dark' {
  try {
    const saved = localStorage.getItem('waggle_theme');
    if (saved === 'light' || saved === 'dark') return saved;
  } catch {
    /* Storage may be unavailable. */
  }
  return 'dark';
}

export const useUiStore = create<UiState>()(persist((set) => ({
  navigationOpen: false,
  scheme: initialScheme(),
  toggleNavigation: () => set((state) => ({ navigationOpen: !state.navigationOpen })),
  closeNavigation: () => set({ navigationOpen: false }),
  toggleScheme: () => set((state) => ({ scheme: state.scheme === 'dark' ? 'light' : 'dark' })),
}), {
  name: 'waggle-ui-preferences',
  partialize: ({ scheme }) => ({ scheme }),
}));
