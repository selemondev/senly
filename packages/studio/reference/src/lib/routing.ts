import { useCallback, useEffect, useState } from "react";

/**
 * Deep links live in the hash rather than the path, for two reasons: the hash
 * is where pairing already arrives, so one link can carry both
 * (`#token=…&port=…&op=CreateCustomer`), and a hash link cold-loads correctly
 * from any static host without a history-fallback rule.
 *
 * The hash is parsed as `URLSearchParams`, which is what pairing uses, so the
 * two concerns share one format instead of fighting over the fragment.
 */

const OPERATION_PARAM = "op";
const VERSION_PARAM = "version";

export type ReferenceRoute = {
	operationId: string | null;
	version: string | null;
};

export const readRoute = (hash: string): ReferenceRoute => {
	const params = new URLSearchParams(hash.replace(/^#/, ""));
	const operationId = params.get(OPERATION_PARAM);
	const version = params.get(VERSION_PARAM);
	return {
		operationId:
			operationId === null || operationId === "" ? null : operationId,
		version: version === null || version === "" ? null : version,
	};
};

export const routeHref = (route: ReferenceRoute): string => {
	const params = new URLSearchParams();
	if (route.version !== null) params.set(VERSION_PARAM, route.version);
	if (route.operationId !== null)
		params.set(OPERATION_PARAM, route.operationId);
	const encoded = params.toString();
	return encoded === "" ? "#" : `#${encoded}`;
};

/**
 * Reads the route from the live hash and keeps it in sync with back/forward
 * navigation, so an operation link is a real history entry.
 */
export const useRoute = () => {
	const [route, setRoute] = useState<ReferenceRoute>(() =>
		readRoute(window.location.hash),
	);

	useEffect(() => {
		const onHashChange = () => {
			setRoute(readRoute(window.location.hash));
		};
		window.addEventListener("hashchange", onHashChange);
		// Pairing capture rewrites the hash before React mounts, and a
		// `replaceState` fires no `hashchange`; re-read once on mount so the
		// deep link that survived the strip is not lost.
		onHashChange();
		return () => {
			window.removeEventListener("hashchange", onHashChange);
		};
	}, []);

	const navigate = useCallback((next: ReferenceRoute) => {
		const href = routeHref(next);
		if (href === (window.location.hash === "" ? "#" : window.location.hash)) {
			setRoute(next);
			return;
		}
		window.location.hash = href.slice(1);
	}, []);

	return { route, navigate };
};
