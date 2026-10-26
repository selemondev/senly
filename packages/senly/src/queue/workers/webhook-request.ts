import { lookup } from "node:dns/promises";

import { validateWebhookDestinationUrl } from "@senly/webhooks";

const resolveWebhookHostname = async (hostname: string) =>
	(await lookup(hostname, { all: true, verbatim: true })).map(
		(record) => record.address,
	);

export const validateWebhookDestination = (url: string) =>
	validateWebhookDestinationUrl(url, {
		resolveHostname: resolveWebhookHostname,
	});

export const postWebhook = (
	url: string,
	init: { headers: HeadersInit; body: string },
): Promise<Response> =>
	fetch(url, {
		method: "POST",
		headers: init.headers,
		body: init.body,
		redirect: "manual",
		signal: AbortSignal.timeout(10_000),
	});

export const webhookFailureMessage = (
	response: Response,
	responseSummary: string,
): string =>
	response.status >= 300 && response.status < 400
		? `HTTP ${response.status}: redirect to ${response.headers.get("location") ?? "no Location header"} not followed; register the final webhook URL`
		: `HTTP ${response.status}: ${responseSummary}`;
