import { useLocation, useRouter } from "@tanstack/react-router";
import type { MouseEvent } from "react";

export type BackToListClick = Pick<
	MouseEvent,
	"defaultPrevented" | "button" | "metaKey" | "ctrlKey" | "shiftKey" | "altKey"
>;

/**
 * Whether a back-link click should walk history back instead of following the
 * link: only a plain primary click, from the list, with an entry to return to.
 */
export const shouldGoBackToList = (
	event: BackToListClick,
	from: string | undefined,
	canGoBack: boolean,
): boolean =>
	!event.defaultPrevented &&
	event.button === 0 &&
	!event.metaKey &&
	!event.ctrlKey &&
	!event.shiftKey &&
	!event.altKey &&
	from === "list" &&
	canGoBack;

/**
 * The back link's onClick: returns the reader to the exact filtered page they
 * opened the detail from, keeping the list's scroll and search, rather than
 * pushing a fresh copy of its first page.
 */
export const useBackToList = (): ((event: MouseEvent) => void) => {
	const router = useRouter();
	const location = useLocation();
	return (event) => {
		if (
			!shouldGoBackToList(
				event,
				location.state.from,
				router.history.canGoBack(),
			)
		) {
			return;
		}
		event.preventDefault();
		router.history.back();
	};
};
