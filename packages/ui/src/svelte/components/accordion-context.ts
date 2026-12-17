import { createContext } from "svelte";

export interface AccordionItemIds {
	trigger: string;
	content: string;
	readonly disabled: boolean;
}

export interface AccordionRootState {
	readonly disabled: boolean;
}

export const [getAccordionItemIds, setAccordionItemIds] =
	createContext<AccordionItemIds>();

export const [getAccordionRoot, setAccordionRoot] =
	createContext<AccordionRootState>();
