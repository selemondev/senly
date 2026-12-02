import { createContext } from "svelte";

export class HoverCardDelays {
	open = $state(600);
	close = $state(300);
}

export const [getHoverCardDelays, setHoverCardDelays] =
	createContext<HoverCardDelays>();
