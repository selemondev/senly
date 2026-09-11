import { useLocation, useRouter, useRouterState } from "@tanstack/react-router";
import { unstable_createAdapterProvider } from "nuqs/adapters/custom";
import type { unstable_AdapterOptions as AdapterOptions } from "nuqs/adapters/custom";
import { startTransition, useCallback, useMemo } from "react";

/**
 * nuqs ships a TanStack Router adapter, and it mangles URLs on the explorer:
 * its `updateUrl` navigates to `pathname + "?" + query`, and router-core never
 * splits that `?` back out of `to`. It keeps the whole string as the pathname
 * and then appends `stringifySearch` of the destination route's resolved
 * search, so a write produced a URL with two query strings —
 * `?view=structure?schema=public&view=data` — and `validateSearch` caught the
 * toggle straight back to its default.
 *
 * It only bites where that resolved search is non-empty. The customers route
 * resolves to `{}` and writes the mangled pathname verbatim, which the browser
 * re-splits correctly, so a harness aimed there passes while the explorer
 * fails in a real browser — worth knowing before anyone tries to reproduce it.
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
