import { isDevelopment } from "@senly/std-env";

import type { SenlyOptions } from "@/core/types/init";

const DEFAULT_DEVELOPMENT_TRUSTED_IP_HEADERS = ["x-senly-client-ip"] as const;
const DEFAULT_PRODUCTION_TRUSTED_IP_HEADERS: readonly string[] = [];

/** The headers trusted to carry the client IP: the configured ones, else the environment default. */
export const resolveTrustedIpHeaders = (
	options?: Pick<SenlyOptions, "trustedIpHeaders">,
): readonly string[] =>
	options?.trustedIpHeaders ??
	(isDevelopment()
		? DEFAULT_DEVELOPMENT_TRUSTED_IP_HEADERS
		: DEFAULT_PRODUCTION_TRUSTED_IP_HEADERS);

/**
 * Resolve the client IP from the configured trusted headers, or null when none
 * of them carries one.
 */
export const getTrustedRequestIp = (
	headers: Headers,
	options?: Pick<SenlyOptions, "trustedIpHeaders">,
): string | null => {
	for (const headerName of resolveTrustedIpHeaders(options)) {
		const normalizedHeaderName = headerName.trim().toLowerCase();

		if (!normalizedHeaderName) {
			continue;
		}

		const headerValue = headers.get(normalizedHeaderName)?.trim();
		if (!headerValue) {
			continue;
		}

		if (normalizedHeaderName === "x-forwarded-for") {
			// Take the RIGHTMOST entry: proxies append the peer address they saw,
			// so the last entry is the one written by our own edge proxy. The
			// leftmost entries are client-supplied and spoofable — trusting them
			// would let anyone forge a Daraja callback source IP.
			const lastIp = headerValue
				.split(",")
				.map((part) => part.trim())
				.filter(Boolean)
				.at(-1);
			if (lastIp) {
				return lastIp;
			}

			continue;
		}

		return headerValue;
	}

	return null;
};
