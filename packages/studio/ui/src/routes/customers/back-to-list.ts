import { useLocation, useRouter } from "@tanstack/react-router";
import type { MouseEvent } from "react";

export type BackToListClick = Pick<
	MouseEvent,
	"defaultPrevented" | "button" | "metaKey" | "ctrlKey" | "shiftKey" | "altKey"
>;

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

/** Walks history back so the list keeps its scroll and filters instead of reopening at page one. */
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
