import type { StringOrNumber } from "reka-ui";
import { createContext } from "reka-ui";

export interface TabEntry {
	value: () => StringOrNumber;
	disabled: () => boolean;
}

export interface TabsRegistry {
	register: (entry: TabEntry) => () => void;
}

export interface TabsListContext {
	activateOnFocus: () => boolean;
}

export const [injectTabsRegistry, provideTabsRegistry] =
	createContext<TabsRegistry>("Tabs");

export const [injectTabsListContext, provideTabsListContext] =
	createContext<TabsListContext>("TabsList");
