import { createContext } from "svelte";

export interface SidebarContextValue {
	readonly open: boolean;
	setOpen: (open: boolean) => void;
	toggle: () => void;
}

const [getSidebar, setSidebar, hasSidebar] =
	createContext<SidebarContextValue>();

export { hasSidebar, setSidebar };

export function useSidebar(): SidebarContextValue {
	if (!hasSidebar()) {
		throw new Error("useSidebar must be used within a <SidebarProvider>");
	}
	return getSidebar();
}
