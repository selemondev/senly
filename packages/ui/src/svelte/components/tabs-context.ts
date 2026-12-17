import { createContext } from "svelte";

export interface TabsListSettings {
	activateOnFocus: boolean;
	loopFocus: boolean;
}

export const [getTabsListSettings, setTabsListSettings] =
	createContext<TabsListSettings>();

export interface TabEntry {
	readonly value: string;
	readonly disabled: boolean;
}

export interface TabsRegistry {
	register: (entry: TabEntry) => () => void;
	selected: () => string;
}

export const [getTabsRegistry, setTabsRegistry] = createContext<TabsRegistry>();
