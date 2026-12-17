import * as z from "zod";

import fixtureJson from "./fixtures/nile-recorded.json";

export const SECRET_TRON_API_KEY = "tron-key-conformance-7f3e2d1c";
export const SECRET_TRON_PATH = "tron-path-secret-9a8b7c6d";

const recordedCallSchema = z.object({
	method: z.enum(["GET", "POST"]),
	path: z.string(),
	body: z.json().nullable(),
	status: z.number(),
	response: z.json(),
});

export type RecordedTronCall = z.infer<typeof recordedCallSchema>;

const fixtureSchema = z.object({
	captured: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
	host: z.string(),
	merchant: z.string(),
	tokensOnlyAccount: z.string(),
	unactivated: z.string(),
	pendingTxId: z.string(),
	head: z.string(),
	calls: z.array(recordedCallSchema),
});

export const NILE_RECORDED = fixtureSchema.parse(fixtureJson);

export type TronFault =
	| "none"
	| "unreachable"
	| "lost_response"
	| "hang"
	| "server_error"
	| "unknown_code"
	| "unreadable"
	| "rate_limited"
	| "forbidden"
	| "computing_resources";

type FetchFn = (
	input: string | URL | Request,
	init?: RequestInit,
) => Promise<Response>;

const callKey = (
	method: string,
	path: string,
	body: RecordedTronCall["body"],
): string => `${method} ${path} ${JSON.stringify(body)}`;

const json = (value: z.infer<typeof z.json>, status: number, headers = {}) =>
	new Response(JSON.stringify(value), {
		status,
		headers: { "content-type": "application/json", ...headers },
	});

export const tronReplay = (
	base: string,
	extra: readonly RecordedTronCall[] = [],
) => {
	const responses = new Map<string, RecordedTronCall>();
	for (const call of [...extra, ...NILE_RECORDED.calls]) {
		const key = callKey(call.method, call.path, call.body);
		if (!responses.has(key)) responses.set(key, call);
	}
	let fault: TronFault = "none";
	let requests = 0;
	const unmatched: string[] = [];
	const apiKeys: (string | null)[] = [];

	const fetchFn: FetchFn = async (input, init) => {
		requests += 1;
		apiKeys.push(new Headers(init?.headers).get("TRON-PRO-API-KEY"));
		switch (fault) {
			case "unreachable":
			case "lost_response":
				throw new TypeError(`fetch failed for ${base} ${SECRET_TRON_API_KEY}`);
			case "hang": {
				const signal = init?.signal;
				if (signal?.aborted) return Promise.reject(signal.reason);
				const { promise, reject } = Promise.withResolvers<Response>();
				signal?.addEventListener("abort", () => reject(signal.reason), {
					once: true,
				});
				return promise;
			}
			case "server_error":
			case "unknown_code":
				return json({ Error: `internal error at ${base}` }, 500);
			case "unreadable":
				return new Response(`<html>${SECRET_TRON_API_KEY}</html>`, {
					status: 200,
				});
			case "rate_limited":
				return json(
					{
						success: false,
						error: "The key exceeds the frequency limit",
						statusCode: 429,
					},
					429,
					{ "retry-after": "1" },
				);
			case "forbidden":
				return json({ Error: "forbidden" }, 403);
			case "computing_resources":
				return json(
					{
						Error:
							"class org.tron.core.exception.TronException : lack of computing resources",
					},
					200,
				);
			case "none":
				break;
		}
		const url = String(input);
		if (!url.startsWith(base)) {
			unmatched.push(url);
			return new Response("unknown host", { status: 503 });
		}
		const body =
			init?.body === undefined || init.body === null
				? null
				: z.json().parse(JSON.parse(String(init.body)));
		const key = callKey(init?.method ?? "GET", url.slice(base.length), body);
		const recorded = responses.get(key);
		if (recorded === undefined) {
			unmatched.push(key);
			return new Response("no recorded response", { status: 503 });
		}
		return json(recorded.response, recorded.status);
	};

	return {
		fetchFn,
		setFault: (next: TronFault) => {
			fault = next;
		},
		requests: () => requests,
		unmatched,
		apiKeys,
	};
};
