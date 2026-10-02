import { useCallback, useEffect, useState } from "react";

// Routes live in the hash so one link carries pairing and the operation, and cold-loads on any static host.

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

export const useRoute = () => {
	const [route, setRoute] = useState<ReferenceRoute>(() =>
		readRoute(window.location.hash),
	);

	useEffect(() => {
		const onHashChange = () => {
			setRoute(readRoute(window.location.hash));
		};
		window.addEventListener("hashchange", onHashChange);
		// Pairing capture rewrites the hash with `replaceState`, which fires no `hashchange`, so read once on mount.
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
