import { createContext } from "svelte";

export const [, setTooltipProvider, hasTooltipProvider] = createContext<true>();

export const [getTooltipOpen, setTooltipOpen] = createContext<() => boolean>();
