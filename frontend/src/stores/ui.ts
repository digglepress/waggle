import { create } from 'zustand';
import { persist } from 'zustand/middleware';

type UiState = {
  navigationOpen: boolean;
  scheme: 'light' | 'dark';
  toggleNavigation: () => void;
  toggleScheme: () => void;
};

export const useUiStore = create<UiState>()(persist((set) => ({
  navigationOpen: false,
  scheme: 'dark',
  toggleNavigation: () => set((state) => ({ navigationOpen: !state.navigationOpen })),
  toggleScheme: () => set((state) => ({ scheme: state.scheme === 'dark' ? 'light' : 'dark' })),
}), {
  name: 'waggle-ui-preferences',
  partialize: ({ scheme }) => ({ scheme }),
}));
