import { createContext } from "react";

export type LeftPanel = {
	collapsed: boolean;
	toggle: () => void;
};

export const LeftPanelContext = createContext<LeftPanel>({
	collapsed: false,
	toggle: () => {},
});
