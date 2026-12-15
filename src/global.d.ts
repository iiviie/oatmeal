import { OatmealBridge } from '@shared/types';

declare global {
  interface Window {
    oatmeal: OatmealBridge;
  }
}

export {};
