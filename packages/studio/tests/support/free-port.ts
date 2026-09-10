/**
 * Shared boot guard for the connector suites.
 *
 * Two hazards, one helper:
 *
 * 1. `pickFreePort` probes a port, closes the probe, and hands the number
 *    back: between those two steps a sibling test file running in parallel
 *    can take the same port, and the losing `listen` reports EADDRINUSE.
 *    Every suite in this package draws from the same eleven-port range, so
 *    retrying is what makes a parallel run deterministic.
 * 2. A port freed by an earlier connector in THIS process can be handed
 *    straight back, but `fetch`'s keep-alive pool still holds sockets for
 *    that origin and offers one to the new server — which surfaces as an
 *    unrelated "other side closed" failure. Never reusing a port inside a
 *    process keeps every connector on its own origin, and so on fresh
 *    sockets.
 */
import {
	PORT_RANGE_MAX,
	PORT_RANGE_MIN,
	pickFreePort,
} from "../../src/server/ports";

/** Ports this process has already bound a connector to. */
const claimed = new Set<number>();

/**
 * The next port this process has not used yet. `pickFreePort` always returns
 * the lowest free port, so asking it repeatedly would keep offering the same
 * number; the preferred-port argument is what walks the range.
 */
const nextCandidate = (): number | null => {
	for (let port = PORT_RANGE_MIN; port <= PORT_RANGE_MAX; port++) {
		if (!claimed.has(port)) return port;
	}
	return null;
};

export const bootOnFreePort = async <T>(
	start: (port: number) => Promise<T>,
): Promise<T> => {
	for (;;) {
		const candidate = nextCandidate();
		if (candidate === null) {
			throw new Error(
				`this process has used every studio port ${PORT_RANGE_MIN}-${PORT_RANGE_MAX}; a suite is booting more connectors than the range allows.`,
			);
		}
		// Claim before binding: a port that loses the race to a sibling file
		// must not be offered again inside this process either.
		claimed.add(candidate);
		try {
			return await start(await pickFreePort(candidate));
		} catch (error) {
			const code =
				error instanceof Object && "code" in error ? error.code : null;
			if (code !== "EADDRINUSE") throw error;
		}
	}
};
