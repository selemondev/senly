import { lookup } from "node:dns/promises";
import {
	Agent as HttpAgent,
	type IncomingMessage,
	request as httpRequest,
} from "node:http";
import { Agent as HttpsAgent, request as httpsRequest } from "node:https";
import { isIP, isIPv6, type LookupFunction } from "node:net";

import { WebhookDeliveryError } from "@senly/errors";
import {
	assertAllowedWebhookAddress,
	type HostnameResolver,
	resolveAllowedWebhookAddresses,
	validateWebhookDestinationUrl,
} from "@senly/webhooks";

const resolveWebhookHostname: HostnameResolver = async (hostname) =>
	(await lookup(hostname, { all: true, verbatim: true })).map(
		(record) => record.address,
	);

export const validateWebhookDestination = (
	url: string,
	resolveHostname: HostnameResolver = resolveWebhookHostname,
) => validateWebhookDestinationUrl(url, { resolveHostname });

// The connection resolves the hostname again; a DNS server can answer differently than it did
// during validation, so the socket only connects to addresses that pass the same checks.
const pinnedLookup =
	(resolveHostname: HostnameResolver): LookupFunction =>
	(hostname, options, callback) => {
		resolveAllowedWebhookAddresses(hostname, resolveHostname).then(
			(addresses) => {
				const records = addresses.map((address) => ({
					address,
					family: isIPv6(address) ? 6 : 4,
				}));
				if (options.all) {
					callback(null, records);
					return;
				}
				const [first] = records;
				callback(null, first?.address ?? "", first?.family);
			},
			(error: Error) => callback(error, ""),
		);
	};

// Dedicated pools keep pinned connections apart from sockets other code opened with plain DNS.
const httpAgent = new HttpAgent({ keepAlive: true, timeout: 5_000 });
const httpsAgent = new HttpsAgent({ keepAlive: true, timeout: 5_000 });

const NULL_BODY_STATUSES = new Set([204, 205, 304]);
// The worker stores at most 4096 characters of the body.
const MAX_RESPONSE_BODY_BYTES = 64 * 1024;

export const readWebhookResponse = async (
	message: IncomingMessage,
): Promise<Response> => {
	const status = message.statusCode ?? 0;
	// `Response` only accepts 200-599; Node's parser accepts any three-digit code.
	if (status < 200 || status > 599) {
		message.destroy();
		throw new WebhookDeliveryError(
			`Webhook endpoint answered with an invalid status: HTTP ${status}`,
			true,
		);
	}

	const chunks: Uint8Array[] = [];
	let size = 0;
	for await (const chunk of message) {
		chunks.push(chunk);
		size += chunk.length;
		if (size >= MAX_RESPONSE_BODY_BYTES) {
			message.destroy();
			break;
		}
	}
	const body = Buffer.concat(chunks).subarray(0, MAX_RESPONSE_BODY_BYTES);

	const headers = new Headers();
	for (let index = 0; index < message.rawHeaders.length; index += 2) {
		headers.append(
			message.rawHeaders[index] ?? "",
			message.rawHeaders[index + 1] ?? "",
		);
	}
	return new Response(NULL_BODY_STATUSES.has(status) ? null : body, {
		status,
		statusText: message.statusMessage,
		headers,
	});
};

/** POSTs without following redirects and gives up after 10 s. */
export const postWebhook = async (
	url: string,
	init: { headers: HeadersInit; body: string },
	resolveHostname: HostnameResolver = resolveWebhookHostname,
): Promise<Response> => {
	const { promise, resolve, reject } = Promise.withResolvers<Response>();
	const { protocol, hostname } = new URL(url);
	const host = hostname.replace(/^\[(.*)\]$/, "$1");
	// Sockets skip `lookup` for IP-literal hosts, so those are checked here.
	if (isIP(host) !== 0) assertAllowedWebhookAddress(host);
	const plainHttp = protocol === "http:";
	const request = (plainHttp ? httpRequest : httpsRequest)(
		url,
		{
			method: "POST",
			headers: {
				...Object.fromEntries(new Headers(init.headers)),
				"content-length": String(Buffer.byteLength(init.body)),
			},
			agent: plainHttp ? httpAgent : httpsAgent,
			lookup: pinnedLookup(resolveHostname),
			signal: AbortSignal.timeout(10_000),
		},
		(message) => {
			readWebhookResponse(message).then(resolve, reject);
		},
	);
	request.on("error", reject);
	request.end(init.body);
	return promise;
};

export const webhookFailureMessage = (
	response: Response,
	responseSummary: string,
): string =>
	response.status >= 300 && response.status < 400
		? `HTTP ${response.status}: redirect to ${response.headers.get("location") ?? "no Location header"} not followed; register the final webhook URL`
		: `HTTP ${response.status}: ${responseSummary}`;
