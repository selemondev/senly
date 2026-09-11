import { HotkeysProvider } from "@tanstack/react-hotkeys";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { RouterProvider } from "@tanstack/react-router";
import { MotionConfig } from "motion/react";
import { useMemo } from "react";

import { createStudioRouter } from "./router";
import { ActionRegistryProvider } from "./shell/action-registry";
import { SessionProvider } from "./shell/session";

const queryClient = new QueryClient({
	defaultOptions: {
		queries: {
			staleTime: 5_000,
			refetchOnWindowFocus: true,
			retry: 1,
		},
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
