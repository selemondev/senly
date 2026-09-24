import { createRootRoute } from "@tanstack/react-router";

import { RootLayout } from "./shell/root-layout";

export const rootRoute = createRootRoute({
	component: RootLayout,
});
