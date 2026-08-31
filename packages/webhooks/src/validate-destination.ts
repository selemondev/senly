import { WebhookDeliveryError } from "@senly/errors";

const BLOCKED_HOSTNAMES = new Set(["localhost", "127.0.0.1", "::1", "0.0.0.0"]);

export type HostnameResolver = (hostname: string) => Promise<readonly string[]>;

export interface WebhookDestinationValidationOptions {
	/** Must return every resolved address. Validation rejects the destination when any address is blocked. */
	resolveHostname?: HostnameResolver;
}

const isIPv4Address = (address: string) => {
	const octets = address.split(".");
	return (
		octets.length === 4 &&
		octets.every(
			(octet) => /^\d{1,3}$/.test(octet) && Number.parseInt(octet, 10) <= 255,
		)
	);
};

const normalizeIpv6Address = (address: string): string | null => {
	try {
		const hostname = new URL(`http://[${address}]`).hostname.toLowerCase();
		return hostname.startsWith("[") && hostname.endsWith("]")
			? hostname.slice(1, -1)
			: null;
	} catch {
		return null;
	}
};

const getIpFamily = (address: string) => {
	if (isIPv4Address(address)) return 4;
	if (normalizeIpv6Address(address)) return 6;
	return 0;
};

const isIPv4Private = (address: string) => {
	const [a, b] = address.split(".").map(Number);
	if (a === undefined || b === undefined) return false;

	return (
		a === 10 ||
		a === 127 ||
		a === 0 ||
		(a === 169 && b === 254) ||
		(a === 172 && b >= 16 && b <= 31) ||
		(a === 192 && b === 168)
	);
};

const isIPv6Private = (address: string) => {
	const normalized = normalizeIpv6Address(address);
	if (!normalized) return false;

	const firstHextet = Number.parseInt(normalized.split(":", 1)[0] ?? "", 16);
	return (
		normalized === "::1" ||
		normalized === "::" ||
		normalized.startsWith("::ffff:") ||
		normalized.startsWith("fc") ||
		normalized.startsWith("fd") ||
		(firstHextet & 0xffc0) === 0xfe80
	);
};

const assertAllowedIp = (address: string) => {
	const family = getIpFamily(address);
	if (family === 0) {
		throw new WebhookDeliveryError(
			`Webhook destination resolved to an invalid IP address: ${address}`,
			false,
		);
	}

	if (family === 4 && isIPv4Private(address)) {
		throw new WebhookDeliveryError(
			`Webhook destination resolved to a blocked private IPv4 address: ${address}`,
			false,
		);
	}

	if (family === 6 && isIPv6Private(address)) {
		throw new WebhookDeliveryError(
			`Webhook destination resolved to a blocked private IPv6 address: ${address}`,
			false,
		);
	}
};

export const validateWebhookDestinationUrl = async (
	rawUrl: string,
	options: WebhookDestinationValidationOptions = {},
): Promise<void> => {
	let url: URL;

	try {
		url = new URL(rawUrl);
	} catch {
		throw new WebhookDeliveryError("Invalid webhook destination URL", false);
	}

	if (url.protocol !== "https:") {
		throw new WebhookDeliveryError(
			"Webhook destination URL must use HTTPS",
			false,
		);
	}

	if (url.username || url.password) {
		throw new WebhookDeliveryError(
			"Webhook destination URL must not contain embedded credentials",
			false,
		);
	}

	const parsedHostname = url.hostname.toLowerCase();
	const unwrappedHostname =
		parsedHostname.startsWith("[") && parsedHostname.endsWith("]")
			? parsedHostname.slice(1, -1)
			: parsedHostname;
	const hostname = unwrappedHostname.endsWith(".")
		? unwrappedHostname.slice(0, -1)
		: unwrappedHostname;

	if (
		BLOCKED_HOSTNAMES.has(hostname) ||
		hostname.endsWith(".localhost") ||
		hostname.endsWith(".local")
	) {
		throw new WebhookDeliveryError(
			`Webhook destination hostname is blocked: ${hostname}`,
			false,
		);
	}

	if (getIpFamily(hostname) !== 0) {
		assertAllowedIp(hostname);
		return;
	}

	if (!options.resolveHostname) {
		throw new WebhookDeliveryError(
			`A hostname resolver is required to validate webhook destination: ${hostname}`,
			false,
		);
	}

	let addresses: readonly string[];
	try {
		addresses = await options.resolveHostname(hostname);
	} catch {
		throw new WebhookDeliveryError(
			`Failed to resolve webhook destination hostname: ${hostname}`,
			true,
		);
	}

	if (addresses.length === 0) {
		throw new WebhookDeliveryError(
			`Webhook destination hostname resolved to no addresses: ${hostname}`,
			true,
		);
	}

	for (const address of addresses) {
		assertAllowedIp(address);
	}
};
