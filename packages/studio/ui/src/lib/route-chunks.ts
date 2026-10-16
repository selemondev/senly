import { lazyRouteComponent } from "@tanstack/react-router";

const failedImports = new WeakSet<object>();

if (typeof window !== "undefined") {
	window.addEventListener("vite:preloadError", (event) => {
		failedImports.add(event.payload);
	});
}

export const failedImport = (error: Error): Error | null => {
	if (failedImports.has(error)) return error;
	return error.cause instanceof Error && failedImports.has(error.cause)
		? error.cause
		: null;
};

export const lazyRoute = <T extends Record<string, unknown>, K extends keyof T>(
	importer: () => Promise<T>,
	exportName: K,
) =>
	lazyRouteComponent(
		() =>
			importer().catch((error: Error) => {
				if (!failedImports.has(error)) throw error;
				throw new Error("Studio could not load the code for this page.", {
					cause: error,
				});
			}),
		exportName,
	);
