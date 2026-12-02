import { createContext, useId } from "reka-ui";
import { onScopeDispose } from "vue";

export type ToolbarOrientation = "horizontal" | "vertical";

export interface ToolbarContext {
	orientation: () => ToolbarOrientation;
	register: (id: string, focusable: () => boolean) => () => void;
	focus: (id: string) => void;
	isTabStop: (id: string) => boolean;
}

export interface ToolbarDisabledContext {
	disabled: () => boolean;
}

export const [injectToolbarContext, provideToolbarContext] =
	createContext<ToolbarContext>("Toolbar");

export const [injectToolbarDisabled, provideToolbarDisabled] =
	createContext<ToolbarDisabledContext>(["Toolbar", "ToolbarGroup"]);

export function useToolbarItem(focusable: () => boolean) {
	const toolbar = injectToolbarContext();
	const id = useId(undefined, "senly-toolbar-item");
	onScopeDispose(toolbar.register(id, focusable));
	return {
		orientation: toolbar.orientation,
		tabindex: () => (toolbar.isTabStop(id) ? 0 : -1),
		onFocus: () => toolbar.focus(id),
	};
}
