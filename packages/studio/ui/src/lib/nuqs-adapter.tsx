import { useLocation, useRouter, useRouterState } from "@tanstack/react-router";
import { unstable_createAdapterProvider } from "nuqs/adapters/custom";
import type { unstable_AdapterOptions as AdapterOptions } from "nuqs/adapters/custom";
import { startTransition, useCallback, useMemo } from "react";

/**
 * nuqs ships a TanStack Router adapter, and it mangles URLs on the explorer.
 * Its `updateUrl` navigates with `to: pathname + "?" + query`, but `to` is a
 * path: router-core only splits a query string out of `href`, never out of
 * `to` (`buildLocation`, `@tanstack/router-core/dist/esm/router.js:254-330`).
 * So the whole string becomes the pathname and the router appends its own
 * `stringifySearch` on top.
 *
 * Which routes it breaks follows from that. `/database/customers?schema=…`
 * still matches `/database/$table` — the query string is swallowed as the
 * `$table` param — so the destination route resolves, its `validateSearch`
 * supplies defaults, and those get appended as a second query string:
 * `?…&view=structure?schema=public&limit=50&offset=0&view=data`. Note the
 * `limit=50`, the route's default rather than the 25 on screen, which is how
 * you can tell the tail came from route resolution. `validateSearch` then
 * catches the toggle straight back to `data`, so the control looks dead.
 * `/customers?q=…` matches no route once the query is glued on, the appended
 * search comes out empty, and the browser re-splits the pathname correctly —
 * which is why a harness aimed at that route passes while the explorer fails
 * in a real browser. Verified both ways against nuqs 2.10.1 and
 * router-core 1.171.27 by swapping this adapter for the stock one.
 *
 * This adapter hands the router a search *object* instead, which is the only
 * shape TanStack treats as search. Reads come from the router's parsed search,
 * so repeated params (`?filter=a&filter=b`) survive the round trip that
 * `URLSearchParams` would otherwise flatten.
 */
const searchEntries = (search: URLSearchParams): Record<string, unknown> => {
	const object: Record<string, unknown> = {};
	for (const key of new Set(search.keys())) {
		const values = search.getAll(key);
		object[key] = values.length > 1 ? values : values[0];
	}
	return object;
};

const useStudioNuqsAdapter = (watchKeys: string[]) => {
	const pathname = useLocation({ select: (state) => state.pathname });
	const search = useRouterState({
		select: (state) =>
			Object.fromEntries(
				Object.entries(state.location.search).filter(([key]) =>
					watchKeys.includes(key),
				),
			),
		structuralSharing: true,
	});
	const { navigate } = useRouter();

	return {
		searchParams: useMemo(
			() =>
				new URLSearchParams(
					Object.entries(search).flatMap(([key, value]) =>
						Array.isArray(value)
							? value.map((item) => [key, String(item)] as [string, string])
							: [[key, String(value)] as [string, string]],
					),
				),
			[search],
		),
		updateUrl: useCallback(
			(next: URLSearchParams, options: AdapterOptions) => {
				startTransition(() => {
					void navigate({
						to: pathname,
						search: searchEntries(next),
						replace: options.history === "replace",
						resetScroll: options.scroll,
						hash: (previous: string | undefined) => previous ?? "",
						state: (previous) => previous,
					});
				});
			},
			[navigate, pathname],
		),
		rateLimitFactor: 1,
	};
};

export const NuqsAdapter = unstable_createAdapterProvider(useStudioNuqsAdapter);
