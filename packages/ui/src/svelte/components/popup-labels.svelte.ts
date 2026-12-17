import { createContext } from "svelte";

export class PopupLabels {
	titleId = $state<string | undefined>();
	descriptionId = $state<string | undefined>();
}

export const [getPopupLabels, setPopupLabels] = createContext<PopupLabels>();
