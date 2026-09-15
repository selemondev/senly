import { createRootRoute } from "@tanstack/react-router";

import { NuqsAdapter } from "./lib/nuqs-adapter";
import { RootLayout } from "./shell/root-layout";

/**
 * `nuqs` owns the search params a single control types or toggles — it does
 * the throttling, the replace-vs-push choice and the clear-on-default that
 * every one of those controls used to hand-roll. Route-level validation stays
 * with TanStack Router, which is still the source of truth for what a URL
 * means; the adapter just lets a control write one key without rebuilding the
 * whole search object.
 */
export const rootRoute = createRootRoute({
	component: () => (
		<NuqsAdapter>
			<RootLayout />
		</NuqsAdapter>
	),
});
