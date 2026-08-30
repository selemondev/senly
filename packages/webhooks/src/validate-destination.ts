import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import { WebhookDeliveryError } from "@senly/errors";

const BLOCKED_HOSTNAMES = new Set(["localhost", "127.0.0.1", "::1", "0.0.0.0"]);

const isIPv4Private = (address: string) => {
	const parts = address.split(".").map(Number);
	if (parts.length !== 4 || parts.some(Number.isNaN)) return false;

	const a = parts[0];
	const b = parts[1];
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
	const normalized = new URL(`http://[${address}]`).hostname
		.slice(1, -1)
		.toLowerCase();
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
	const family = isIP(address);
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

export const validateWebhookDestinationUrl = async (rawUrl: string) => {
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

	if (isIP(hostname)) {
		assertAllowedIp(hostname);
		return;
	}

	let records: { address: string; family: number }[];
	try {
		records = (await lookup(hostname, {
			all: true,
			verbatim: true,
		})) as { address: string; family: number }[];
	} catch {
		throw new WebhookDeliveryError(
			`Failed to resolve webhook destination hostname: ${hostname}`,
			true,
		);
	}

	if (!records.length) {
		throw new WebhookDeliveryError(
			`Webhook destination hostname resolved to no addresses: ${hostname}`,
			true,
		);
	}

	for (const record of records) {
		assertAllowedIp(record.address);
	}
};
