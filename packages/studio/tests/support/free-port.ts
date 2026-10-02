/** Boots on port 0 because the shared studio range races sibling suites (EADDRINUSE) and pooled keep-alive sockets (ECONNRESET). */
export const bootOnFreePort = async <T>(
	start: (port: number) => Promise<T>,
): Promise<T> => start(0);
