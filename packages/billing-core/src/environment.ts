export type CheckoutEnvironment = {
	handheld: boolean;
};

export type MatchMedia = (query: string) => { matches: boolean };

export const HANDHELD_MEDIA_QUERY = "(hover: none) and (pointer: coarse)";

/** Whether the page runs on a handheld device, from its input capabilities; false without `matchMedia`. */
export function readEnvironment(matchMedia?: MatchMedia): CheckoutEnvironment {
	return {
		handheld: matchMedia ? matchMedia(HANDHELD_MEDIA_QUERY).matches : false,
	};
}
