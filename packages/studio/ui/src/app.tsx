import { HotkeysProvider } from "@tanstack/react-hotkeys";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { RouterProvider } from "@tanstack/react-router";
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
			{/* Studio shortcuts are single-purpose, so they always swallow the
			    browser default rather than racing it. */}
			<HotkeysProvider defaultOptions={{ hotkey: { preventDefault: true } }}>
				<SessionProvider>
					<ActionRegistryProvider>
						<RouterProvider router={router} />
					</ActionRegistryProvider>
				</SessionProvider>
			</HotkeysProvider>
		</QueryClientProvider>
	);
};
