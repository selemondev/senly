import { isIPv4, isIPv6 } from "node:net";

import * as z from "zod";

import {
	callbackReceivedAt,
	replayedCallbackSourceIp,
} from "@/core/providers/daraja/callback-replay";
import {
	isSimulatorRequest,
	SIMULATOR_SOURCE_IP,
} from "@/core/providers/daraja/simulator/deliver";
import {
	isDevelopmentEnvironment,
	providerEnvironment,
} from "@/core/providers/load";
import type { SenlyOptions } from "@/core/types/init";

type TrustedIpOptions = Pick<
	SenlyOptions,
	"trustedIpHeaders" | "plugins" | "trustSocketAddress"
>;

const TUNNEL_TRUSTED_IP_HEADERS = ["cf-connecting-ip"] as const;
const NO_TRUSTED_IP_HEADERS: readonly string[] = [];

export const resolveTrustedIpHeaders = (
	options?: TrustedIpOptions,
): readonly string[] =>
	options?.trustedIpHeaders ??
	(isDevelopmentEnvironment(providerEnvironment()) &&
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

const socketAddresses = new WeakMap<Request, string>();

const IPV4_MAPPED_PREFIX = "::ffff:";

const normalizeSocketAddress = (address: string): string | null => {
	const trimmed = address.trim();
	if (trimmed.toLowerCase().startsWith(IPV4_MAPPED_PREFIX)) {
		const mapped = trimmed.slice(IPV4_MAPPED_PREFIX.length);
		if (isIPv4(mapped)) return mapped;
	}
	return isIPv4(trimmed) || isIPv6(trimmed.split("%")[0] ?? "")
		? trimmed
		: null;
};

const directRemoteAddressSchema = z.object({ remoteAddress: z.string() });
const requestIpAddressSchema = z.object({ address: z.string() });
const incomingSocketAddressSchema = z.object({
	incoming: z.object({
		socket: z.object({
			remoteAddress: z.string(),
		}),
	}),
});

const readConnectionAddress = (
	request: Request,
	connection: unknown,
): string | null => {
	const direct = directRemoteAddressSchema.safeParse(connection);
	if (direct.success) return direct.data.remoteAddress;
	if (
		connection instanceof Object &&
		"requestIP" in connection &&
		connection.requestIP instanceof Function
	) {
		const parsed = requestIpAddressSchema.safeParse(
			connection.requestIP.call(connection, request),
		);
		return parsed.success ? parsed.data.address : null;
	}
	const incoming = incomingSocketAddressSchema.safeParse(connection);
	return incoming.success ? incoming.data.incoming.socket.remoteAddress : null;
};

// STRUCTURAL: accepts runtime-specific connection handles from Bun, Node, or Deno servers.
export const rememberSocketAddress = (
	original: Request,
	bounded: Request,
	connection: unknown,
): void => {
	const address = readConnectionAddress(original, connection);
	const normalized = address ? normalizeSocketAddress(address) : null;
	if (normalized) socketAddresses.set(bounded, normalized);
};

export const getTrustedSocketAddress = (
	request: Request,
	options?: TrustedIpOptions,
): string | null =>
	options?.trustSocketAddress === true
		? (socketAddresses.get(request) ?? null)
		: null;

export const getCallbackReceivedAt = (request: Request | undefined): Date =>
	callbackReceivedAt(request);

export const isReplayedCallbackRequest = (request: Request): boolean =>
	replayedCallbackSourceIp(request) !== null;

export const getCallbackSourceIp = (
	request: Request | undefined,
	options?: TrustedIpOptions,
): string | null => {
	if (!request) return null;
	if (isSimulatorRequest(request)) return SIMULATOR_SOURCE_IP;
	return (
		replayedCallbackSourceIp(request) ??
		getTrustedRequestIp(request.headers, options) ??
		getTrustedSocketAddress(request, options)
	);
};

export const getAuditIpAddress = (
	request: Request | undefined,
	options?: TrustedIpOptions,
): string | undefined => getCallbackSourceIp(request, options) ?? undefined;

export const clientIpSourceProblem = (
	options: TrustedIpOptions & Pick<SenlyOptions, "rateLimit">,
): string | null =>
	options.rateLimit?.enabled === false ||
	resolveTrustedIpHeaders(options).length > 0 ||
	options.trustSocketAddress === true
		? null
		: "No client IP source is configured, so every caller would share one rate-limit bucket and a single client could exhaust it for all buyers. Set trustedIpHeaders to the header the proxy writes the client IP to, or set trustSocketAddress to true when the server is reached without a proxy.";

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

export const getRateLimitClientId = (
	request: Request,
	options?: TrustedIpOptions,
): string | null => {
	const trustedIp = getTrustedRequestIp(request.headers, options);
	const socketAddress = getTrustedSocketAddress(request, options);
	return (
		(trustedIp ? toRateLimitClientId(trustedIp) : null) ??
		(socketAddress ? toRateLimitClientId(socketAddress) : null)
	);
};
