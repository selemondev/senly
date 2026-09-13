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
	// A failed write has nowhere on the page to live — the dialog that raised
	// it is closing, and the row it belonged to may be gone — so its one
	// surface is a toast, declared here rather than copied into every hook.
	// Reads keep their in-page `DomainErrorPanel`, which is a different
	// situation: a read that failed still owns the screen. The toast manager
	// is a module singleton, so this reaches the `<Toaster />` the shell
	// already mounts.
	//
	// `meta.surface: "inline"` opts a mutation out: the SQL console's run is
	// a mutation only in TanStack's sense, its failure is the screen's main
	// content, and `explainDomainError` would describe it in the wrong
	// lane's words.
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
		// A retried write is a second customer.
		mutations: { retry: false },
	},
});

export const StudioApp = () => {
	const router = useMemo(createStudioRouter, []);

	return (
		<QueryClientProvider client={queryClient}>
			{/* The nav icons animate, so the tree honours the OS setting:
			    `user` reduces transform motion and leaves opacity alone,
			    which is the part carrying state rather than delight. */}
			<MotionConfig reducedMotion="user">
				{/* Studio shortcuts are single-purpose, so they always swallow
				    the browser default rather than racing it. */}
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
