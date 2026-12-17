import { createContext, useContext } from 'react';

interface TipsCtx { enabled: boolean; setEnabled: (val: boolean) => void }

export const TipsContext = createContext<TipsCtx>({ enabled: true, setEnabled: () => {} });

export function useTips() { return useContext(TipsContext); }
