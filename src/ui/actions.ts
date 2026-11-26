import { createContext, useContext } from "react";

export interface Actions {
  checkIn(): void;
  logTrade(): void;
  pickFiles(): void;
  handleFiles(files: File[]): Promise<void>;
  toast(msg: string): void;
}

export const ActionsCtx = createContext<Actions | null>(null);

export function useActions(): Actions {
  const a = useContext(ActionsCtx);
  if (!a) throw new Error("useActions outside ActionsCtx");
  return a;
}

/** Hash navigation. */
export const go = (hash: string) => { if (location.hash !== hash) location.hash = hash; };
