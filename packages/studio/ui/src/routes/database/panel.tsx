/**
 * Context, not URL: a folded panel is this window's preference, not part of a shared view.
 * The inert default means a toolbar outside the explorer layout loses the toggle instead of throwing.
 */
import { createContext } from "react";

export type LeftPanel = {
	collapsed: boolean;
	toggle: () => void;
};

export const LeftPanelContext = createContext<LeftPanel>({
	collapsed: false,
	toggle: () => {},
});
