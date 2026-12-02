import type { InjectionKey, Ref } from "vue";

export interface HoverCardDelays {
	delay: Ref<number>;
	closeDelay: Ref<number>;
}

export const OPEN_DELAY = 600;
export const CLOSE_DELAY = 300;

export const hoverCardDelaysKey: InjectionKey<HoverCardDelays> =
	Symbol("HoverCardDelays");
