import {
	createRootRoute,
	createRoute,
	createRouter,
} from "@tanstack/react-router";

import { OverviewPage } from "./routes/overview";
import { RootLayout } from "./shell/root-layout";

const rootRoute = createRootRoute({ component: RootLayout });

const overviewRoute = createRoute({
	getParentRoute: () => rootRoute,
	path: "/",
	component: OverviewPage,
});

// Code-based routes, not file-based: the route set is small, every page is
// eagerly loaded for instant navigation, and the tree stays greppable.
const routeTree = rootRoute.addChildren([overviewRoute]);

export const createStudioRouter = () => createRouter({ routeTree });

declare module "@tanstack/react-router" {
	interface Register {
		router: ReturnType<typeof createStudioRouter>;
	}
}
