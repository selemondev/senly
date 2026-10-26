import { isIPv4, isIPv6 } from "node:net";

import { isDevelopment } from "@senly/std-env";

import {
	isSimulatorRequest,
	SIMULATOR_SOURCE_IP,
} from "@/core/providers/daraja/simulator/deliver";
import type { SenlyOptions } from "@/core/types/init";

type TrustedIpOptions = Pick<SenlyOptions, "trustedIpHeaders" | "plugins">;

// Cloudflare overwrites cf-connecting-ip at its edge, so only a request that came through the dev tunnel carries a real one.
const TUNNEL_TRUSTED_IP_HEADERS = ["cf-connecting-ip"] as const;
const NO_TRUSTED_IP_HEADERS: readonly string[] = [];

export const resolveTrustedIpHeaders = (
	options?: TrustedIpOptions,
): readonly string[] =>
	options?.trustedIpHeaders ??
	(isDevelopment() &&
	(options?.plugins ?? []).some((plugin) => plugin.id === "tunnel")
		? TUNNEL_TRUSTED_IP_HEADERS
		: NO_TRUSTED_IP_HEADERS);

export const getTrustedRequestIp = (
	headers: Headers,
	options?: TrustedIpOptions,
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
			// Take the rightmost entry, written by our own edge proxy; the leftmost ones are spoofable
			// and would let anyone forge a Daraja callback source IP.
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

/** Source IP of a provider callback; only the in-process test clock simulator skips the header check. */
export const getCallbackSourceIp = (
	request: Request | undefined,
	options?: TrustedIpOptions,
): string | null => {
	if (!request) return null;
	if (isSimulatorRequest(request)) return SIMULATOR_SOURCE_IP;
	return getTrustedRequestIp(request.headers, options);
};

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

/** IPv6 counts by /64 because hosts rotate privacy addresses inside their prefix; null for non-IPs. */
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
