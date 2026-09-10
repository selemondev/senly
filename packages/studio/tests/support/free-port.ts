/**
 * Shared boot guard for the connector suites.
 *
 * `pickFreePort` probes a port, closes the probe, and hands the number back:
 * between those two steps a sibling test file running in parallel can take
 * the same port, and the losing `listen` reports EADDRINUSE. Every suite in
 * this package draws from the same eleven-port range, so retrying is what
 * makes a parallel run deterministic.
 */
import { pickFreePort } from "../../src/server/ports";

const ATTEMPTS = 5;

export const bootOnFreePort = async <T>(
	start: (port: number) => Promise<T>,
): Promise<T> => {
	for (let attempt = 1; ; attempt++) {
		try {
			return await start(await pickFreePort());
		} catch (error) {
			const code =
				error instanceof Object && "code" in error ? error.code : null;
			if (attempt === ATTEMPTS || code !== "EADDRINUSE") throw error;
		}
	}
};
