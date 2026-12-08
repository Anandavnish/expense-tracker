// web/src/components/layoutContext.ts
import { useOutletContext } from 'react-router-dom';

export interface LayoutOutletContext {
  onOpenAddTransaction: (defaultAccountId?: string) => void;
}

export const useLayoutContext = () => useOutletContext<LayoutOutletContext>();
