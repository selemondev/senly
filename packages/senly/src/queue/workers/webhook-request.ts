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

const httpAgent = new HttpAgent({ keepAlive: true, timeout: 5_000 });
const httpsAgent = new HttpsAgent({ keepAlive: true, timeout: 5_000 });

const NULL_BODY_STATUSES = new Set([204, 205, 304]);
const MAX_RESPONSE_BODY_BYTES = 64 * 1024;
export const WEBHOOK_RESPONSE_BODY_STORED_CHARS = 4096;

export const storedWebhookResponseBody = (answer: string): string | null =>
	answer === "" ? null : answer.slice(0, WEBHOOK_RESPONSE_BODY_STORED_CHARS);

export const readWebhookResponse = async (
	message: IncomingMessage,
): Promise<Response> => {
	const status = message.statusCode ?? 0;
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

export const postWebhook = async (
	url: string,
	init: { headers: HeadersInit; body: string; timeoutMs?: number },
	resolveHostname: HostnameResolver = resolveWebhookHostname,
): Promise<Response> => {
	const { promise, resolve, reject } = Promise.withResolvers<Response>();
	const { protocol, hostname } = new URL(url);
	const host = hostname.replace(/^\[(.*)\]$/, "$1");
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
			signal: AbortSignal.timeout(init.timeoutMs ?? 10_000),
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

const DELAY_SECONDS = /^\d+$/;
const HTTP_DATE = /^(Mon|Tue|Wed|Thu|Fri|Sat|Sun)[a-z]*, /;
const ASCTIME_DATE = /^(Mon|Tue|Wed|Thu|Fri|Sat|Sun) [A-Z][a-z]{2} /;

export const parseRetryAfter = (
	header: string | null,
	now: Date,
	maxRetryAfterSeconds = 86_400,
): number | null => {
	if (header === null) return null;
	const value = header.trim();
	if (value === "") return null;
	const capMs = maxRetryAfterSeconds * 1000;
	if (DELAY_SECONDS.test(value)) return Math.min(Number(value) * 1000, capMs);
	if (!HTTP_DATE.test(value) && !ASCTIME_DATE.test(value)) return null;
	const at = Date.parse(value);
	if (Number.isNaN(at)) return null;
	return Math.min(Math.max(at - now.getTime(), 0), capMs);
};

export const webhookThrottleMessage = (
	status: number,
	until: Date,
	retryAfterMs: number | null,
): string =>
	`HTTP ${status}: throttled until ${until.toISOString().slice(11, 16)} UTC (${
		retryAfterMs === null
			? "no Retry-After"
			: `Retry-After ${Math.round(retryAfterMs / 1000)} s`
	})`;
