import type { Ref } from "vue";
import { inject } from "vue";
import type { InjectionKey } from "vue";

export interface SidebarContext {
	open: Readonly<Ref<boolean>>;
	setOpen: (open: boolean) => void;
	toggle: () => void;
}

export const sidebarKey: InjectionKey<SidebarContext> = Symbol("senly-sidebar");

export function useSidebar(): SidebarContext {
	const context = inject(sidebarKey, null);
	if (!context) {
		throw new Error("useSidebar must be used within a <SidebarProvider>");
	}
	return context;
}
