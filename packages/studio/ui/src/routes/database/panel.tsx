/**
 * The left panel's collapsed state is owned by the explorer layout but toggled
 * from the table toolbar, one route deeper — so it travels through a context
 * rather than the URL: a pane you folded away is a preference of this window,
 * not part of the view a shared link has to reproduce.
 *
 * The default value is a real (inert) panel instead of `null`, so a toolbar
 * rendered without the explorer layout above it costs the toggle, not a throw.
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
