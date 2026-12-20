import { WebhookDeliveryError } from "@senly/errors";

const BLOCKED_HOSTNAMES = new Set(["localhost", "127.0.0.1", "::1", "0.0.0.0"]);

export type HostnameResolver = (hostname: string) => Promise<readonly string[]>;

export interface WebhookDestinationValidationOptions {
	/** Resolves a hostname to every address it maps to. */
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

const parseIPv4 = (address: string) =>
	address
		.split(".")
		.reduce((value, octet) => (value << 8n) | BigInt(octet), 0n);

const parseIPv6 = (normalized: string) => {
	const [head = "", tail] = normalized.split("::");
	const headHextets = head ? head.split(":") : [];
	const tailHextets = tail ? tail.split(":") : [];
	const hextets =
		tail === undefined
			? headHextets
			: [
					...headHextets,
					...Array<string>(8 - headHextets.length - tailHextets.length).fill(
						"0",
					),
					...tailHextets,
				];
	return hextets.reduce(
		(value, hextet) => (value << 16n) | BigInt(Number.parseInt(hextet, 16)),
		0n,
	);
};

type Cidr = readonly [base: bigint, prefixLength: number];

const ipv4Cidr = (base: string, prefixLength: number): Cidr => [
	parseIPv4(base),
	prefixLength,
];

const ipv6Cidr = (base: string, prefixLength: number): Cidr => [
	parseIPv6(base),
	prefixLength,
];

const BLOCKED_IPV4_RANGES: readonly Cidr[] = [
	ipv4Cidr("0.0.0.0", 8),
	ipv4Cidr("10.0.0.0", 8),
	ipv4Cidr("100.64.0.0", 10),
	ipv4Cidr("127.0.0.0", 8),
	ipv4Cidr("169.254.0.0", 16),
	ipv4Cidr("172.16.0.0", 12),
	ipv4Cidr("192.0.0.0", 24),
	ipv4Cidr("192.0.2.0", 24),
	ipv4Cidr("192.88.99.0", 24),
	ipv4Cidr("192.168.0.0", 16),
	ipv4Cidr("168.63.129.16", 32),
	ipv4Cidr("198.18.0.0", 15),
	ipv4Cidr("198.51.100.0", 24),
	ipv4Cidr("203.0.113.0", 24),
	ipv4Cidr("224.0.0.0", 4),
	ipv4Cidr("240.0.0.0", 4),
];

const IPV4_EMBEDDING_IPV6_RANGES: readonly Cidr[] = [
	ipv6Cidr("::ffff:0:0", 96),
	ipv6Cidr("::ffff:0:0:0", 96),
	ipv6Cidr("64:ff9b::", 96),
];

const BLOCKED_IPV6_RANGES: readonly Cidr[] = [
	ipv6Cidr("::", 96),
	ipv6Cidr("64:ff9b:1::", 48),
	ipv6Cidr("100::", 64),
	ipv6Cidr("2001::", 23),
	ipv6Cidr("2001:db8::", 32),
	ipv6Cidr("2002::", 16),
	ipv6Cidr("3fff::", 20),
	ipv6Cidr("fc00::", 7),
	ipv6Cidr("fe80::", 10),
	ipv6Cidr("fec0::", 10),
	ipv6Cidr("ff00::", 8),
];

const inRanges = (
	value: bigint,
	bits: number,
	ranges: readonly Cidr[],
): boolean =>
	ranges.some(
		([base, prefixLength]) =>
			value >> BigInt(bits - prefixLength) ===
			base >> BigInt(bits - prefixLength),
	);

const isIPv4Private = (address: string) =>
	inRanges(parseIPv4(address), 32, BLOCKED_IPV4_RANGES);

const isIPv6Private = (address: string) => {
	const normalized = normalizeIpv6Address(address);
	if (!normalized) return false;
	const value = parseIPv6(normalized);
	if (inRanges(value, 128, IPV4_EMBEDDING_IPV6_RANGES)) {
		return inRanges(value & 0xffff_ffffn, 32, BLOCKED_IPV4_RANGES);
	}
	return inRanges(value, 128, BLOCKED_IPV6_RANGES);
};

export const assertAllowedWebhookAddress = (address: string): void => {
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

export const resolveAllowedWebhookAddresses = async (
	hostname: string,
	resolveHostname: HostnameResolver,
): Promise<readonly string[]> => {
	let addresses: readonly string[];
	try {
		addresses = await resolveHostname(hostname);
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
		assertAllowedWebhookAddress(address);
	}
	return addresses;
};

const unwrapHostname = (url: URL): string => {
	const parsedHostname = url.hostname.toLowerCase();
	return parsedHostname.startsWith("[") && parsedHostname.endsWith("]")
		? parsedHostname.slice(1, -1)
		: parsedHostname;
};

const destinationHostname = (url: URL): string =>
	unwrapHostname(url).replace(/\.+$/, "");

const hasMalformedHostnameDots = (rawHostname: string): boolean =>
	rawHostname.startsWith(".") || rawHostname.includes("..");

const isLocalHostname = (hostname: string) =>
	BLOCKED_HOSTNAMES.has(hostname) ||
	hostname.endsWith(".localhost") ||
	hostname.endsWith(".local");

const isBlockedIpLiteral = (hostname: string) => {
	const family = getIpFamily(hostname);
	if (family === 4) return isIPv4Private(hostname);
	if (family === 6) return isIPv6Private(hostname);
	return false;
};

/** Returns why a webhook URL breaks the destination rules, without resolving its hostname. */
export const findWebhookUrlProblem = (rawUrl: string): string | undefined => {
	let url: URL;
	try {
		url = new URL(rawUrl);
	} catch {
		return "URL is not a valid URL.";
	}

	if (url.protocol !== "https:") return "URL must use HTTPS.";
	if (url.username || url.password) {
		return "URL must not include a username or password.";
	}

	const rawHostname = unwrapHostname(url);
	const hostname = destinationHostname(url);
	if (isBlockedIpLiteral(hostname)) {
		return `URL host ${hostname} is a private or reserved IP address. Use a public HTTPS host.`;
	}
	if (isLocalHostname(hostname)) {
		return `URL host ${hostname} is a local address. Use a public HTTPS host.`;
	}
	if (!hostname || hasMalformedHostnameDots(rawHostname)) {
		return "URL is not a valid URL.";
	}
	return undefined;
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

	const rawHostname = unwrapHostname(url);
	const hostname = destinationHostname(url);

	if (isLocalHostname(hostname)) {
		throw new WebhookDeliveryError(
			`Webhook destination hostname is blocked: ${hostname}`,
			false,
		);
	}

	if (!hostname || hasMalformedHostnameDots(rawHostname)) {
		throw new WebhookDeliveryError("Invalid webhook destination URL", false);
	}

	if (getIpFamily(hostname) !== 0) {
		assertAllowedWebhookAddress(hostname);
		return;
	}

	if (!options.resolveHostname) {
		throw new WebhookDeliveryError(
			`A hostname resolver is required to validate webhook destination: ${hostname}`,
			false,
		);
	}

	await resolveAllowedWebhookAddresses(hostname, options.resolveHostname);
};
