import { toast } from "@senly/ui/toast";
import { HotkeysProvider } from "@tanstack/react-hotkeys";
import {
	MutationCache,
	QueryClient,
	QueryClientProvider,
} from "@tanstack/react-query";
import { RouterProvider } from "@tanstack/react-router";
import { MotionConfig } from "motion/react";
import { useMemo } from "react";

import { explainDomainError } from "./lib/domain-errors";
import { createStudioRouter } from "./router";
import { ActionRegistryProvider } from "./shell/action-registry";
import { SessionProvider } from "./shell/session";

const queryClient = new QueryClient({
	// A failed write toasts because the dialog that raised it is closing.
	// `meta.surface: "inline"` opts out for screens that show the error themselves.
	mutationCache: new MutationCache({
		onError: (error, _variables, _context, mutation) => {
			if (mutation.meta?.surface === "inline") return;
			const copy = explainDomainError(error);
			toast({ title: copy.title, description: copy.body });
		},
	}),
	defaultOptions: {
		queries: {
			staleTime: 5_000,
			refetchOnWindowFocus: true,
			retry: 1,
		},
		// Retrying a write could create a duplicate record.
		mutations: { retry: false },
	},
});

export const StudioApp = () => {
	const router = useMemo(createStudioRouter, []);

	return (
		<QueryClientProvider client={queryClient}>
			{/* Honour the OS reduced-motion setting; `user` keeps opacity, which carries state. */}
			<MotionConfig reducedMotion="user">
				{/* Studio shortcuts are single-purpose, so they always beat the browser default. */}
				<HotkeysProvider defaultOptions={{ hotkey: { preventDefault: true } }}>
					<SessionProvider>
						<ActionRegistryProvider>
							<RouterProvider router={router} />
						</ActionRegistryProvider>
					</SessionProvider>
				</HotkeysProvider>
			</MotionConfig>
		</QueryClientProvider>
	);
};
