import { HotkeysProvider } from "@tanstack/react-hotkeys";
import {
	MutationCache,
	QueryClient,
	QueryClientProvider,
} from "@tanstack/react-query";
import { RouterProvider } from "@tanstack/react-router";
import { MotionConfig } from "motion/react";
import { useMemo } from "react";

import { toastDomainError } from "./lib/domain-errors";
import { createStudioRouter } from "./router";
import { ActionRegistryProvider } from "./shell/action-registry";
import { SessionProvider } from "./shell/session";

const queryClient = new QueryClient({
	mutationCache: new MutationCache({
		onError: (error, _variables, _context, mutation) => {
			const { surface, shown } = mutation.meta ?? {};
			if (surface === "caller") return;
			if (surface === "inline" && shown?.current !== false) return;
			toastDomainError(error);
		},
	}),
	defaultOptions: {
		queries: {
			staleTime: 5_000,
			refetchOnWindowFocus: true,
			retry: 1,
		},
		mutations: { retry: false },
	},
});

export const StudioApp = () => {
	const router = useMemo(createStudioRouter, []);

	return (
		<QueryClientProvider client={queryClient}>
			<MotionConfig reducedMotion="user">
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
