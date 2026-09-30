import { isIPv4, isIPv6 } from "node:net";

import { isDevelopment } from "@senly/std-env";

import type { SenlyOptions } from "@/core/types/init";

const DEFAULT_DEVELOPMENT_TRUSTED_IP_HEADERS = [
	"cf-connecting-ip",
	"x-senly-client-ip",
] as const;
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

/** The eight 16-bit groups of a valid IPv6 address, with `::` and an IPv4 tail expanded. */
const expandIPv6 = (address: string): number[] => {
	let text = address.toLowerCase();
	const ipv4Tail = /(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(text);
	if (ipv4Tail) {
		const [a = 0, b = 0, c = 0, d = 0] = ipv4Tail.slice(1).map(Number);
		const high = ((a << 8) | b).toString(16);
		const low = ((c << 8) | d).toString(16);
		text = `${text.slice(0, ipv4Tail.index)}${high}:${low}`;
	}

	const [head = "", tail] = text.split("::");
	const headGroups = head ? head.split(":") : [];
	const tailGroups = tail ? tail.split(":") : [];
	const zeros = Array.from(
		{ length: 8 - headGroups.length - tailGroups.length },
		() => "0",
	);
	return [...headGroups, ...zeros, ...tailGroups].map((group) =>
		Number.parseInt(group, 16),
	);
};

/**
 * The identity a client is rate limited under, or null for anything that is not an IP.
 * IPv6 clients are counted by their /64, because a host rotates privacy addresses
 * inside the prefix it was given; IPv4-mapped IPv6 counts as the IPv4 address.
 */
export const toRateLimitClientId = (ip: string): string | null => {
	if (isIPv4(ip)) {
		return ip;
	}

	const address = ip.split("%")[0] ?? "";
	if (!isIPv6(address)) {
		return null;
	}

	const groups = expandIPv6(address);
	const isIPv4Mapped =
		groups.slice(0, 5).every((group) => group === 0) && groups[5] === 0xffff;
	if (isIPv4Mapped) {
		const [high = 0, low = 0] = groups.slice(6);
		return `${high >> 8}.${high & 0xff}.${low >> 8}.${low & 0xff}`;
	}

	return `${groups
		.slice(0, 4)
		.map((group) => group.toString(16))
		.join(":")}::/64`;
};
