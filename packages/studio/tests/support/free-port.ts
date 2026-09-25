/**
 * Boots a test connector on port 0, an ephemeral port the OS picks, rather
 * than probing the eleven-port studio range. That range is shared by every
 * suite in this package and by any connector a developer is running, so a
 * probe races a sibling for the port (EADDRINUSE) or lands on a port whose
 * keep-alive sockets `fetch` still has pooled (ECONNRESET on the first
 * request). `startStudioConnector` reports the port it actually bound.
 */
export const bootOnFreePort = async <T>(
	start: (port: number) => Promise<T>,
): Promise<T> => start(0);
