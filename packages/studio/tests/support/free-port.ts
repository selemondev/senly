/**
 * Shared boot helper for the connector suites.
 *
 * Test connectors bind port 0 — an ephemeral port the OS picks — rather than
 * drawing from the eleven-port studio range. That range is shared by every
 * suite in this package AND by any connector a developer is running, so
 * probing it produced two flakes: a sibling taking the probed port between
 * the probe and the `listen` (EADDRINUSE), and a new server landing on a
 * port whose keep-alive sockets `fetch` still had pooled, which surfaces as
 * an unrelated "other side closed"/ECONNRESET on the first request.
 *
 * `startStudioConnector` reports the port it actually bound, so callers read
 * the URL off the returned connector exactly as they did before. Suites that
 * specifically exercise the studio range (the port picker's own tests) do
 * not use this helper.
 */
export const bootOnFreePort = async <T>(
	start: (port: number) => Promise<T>,
): Promise<T> => start(0);
