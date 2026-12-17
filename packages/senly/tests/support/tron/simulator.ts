import * as z from "zod";

import {
	NILE_RECORDED,
	type RecordedTronCall,
	SECRET_TRON_API_KEY,
	SECRET_TRON_PATH,
	type TronFault,
} from "./recorded-http";

type FetchFn = (
	input: string | URL | Request,
	init?: RequestInit,
) => Promise<Response>;

type JsonValue = RecordedTronCall["response"];

interface SourceState {
	fault: TronFault;
	laggingAt: bigint | null;
}

const callKey = (method: string, path: string, body: JsonValue | null) =>
	`${method} ${path} ${JSON.stringify(body)}`;

const json = (value: JsonValue, status = 200, headers = {}) =>
	Response.json(value, { status, headers });

const EMPTY_INDEX = { success: true, data: [], meta: { page_size: 0 } };

const blockNumberOf = (body: JsonValue | null): bigint | null => {
	const parsed = z.object({ id_or_num: z.string() }).safeParse(body);
	return parsed.success ? BigInt(parsed.data.id_or_num) : null;
};

const infoBlockOf = (response: JsonValue): bigint | null => {
	const parsed = z.object({ blockNumber: z.number() }).safeParse(response);
	return parsed.success ? BigInt(parsed.data.blockNumber) : null;
};

const outOfEnergyInfo = (txId: string, blockNumber: number) => ({
	id: txId,
	fee: 27_255_900,
	blockNumber,
	blockTimeStamp: 1_795_861_809_000,
	contractResult: [""],
	contract_address: "41eca9bc828a3005b9a3b909f2cc5c2a54794de05f",
	receipt: {
		energy_fee: 27_255_900,
		energy_usage_total: 64_895,
		net_usage: 345,
		result: "OUT_OF_ENERGY",
	},
	result: "FAILED",
});

const deadPort = async (): Promise<number> => {
	const probe = Bun.serve({ port: 0, fetch: () => new Response(null) });
	const port = probe.port;
	await probe.stop(true);
	if (port === undefined) throw new Error("no free port for the dead source");
	return port;
};

export const startTronSimulator = async (
	input: {
		readonly sources?: 1 | 2;
		readonly extra?: readonly RecordedTronCall[];
	} = {},
) => {
	const scripted = new Map<string, RecordedTronCall>();
	const recorded = new Map<string, RecordedTronCall>();
	for (const call of NILE_RECORDED.calls) {
		const key = callKey(call.method, call.path, call.body);
		if (!recorded.has(key)) recorded.set(key, call);
	}
	const script = (call: RecordedTronCall) => {
		scripted.set(callKey(call.method, call.path, call.body), call);
	};
	for (const call of input.extra ?? []) script(call);

	const states: SourceState[] = Array.from(
		{ length: input.sources ?? 2 },
		() => ({ fault: "none", laggingAt: null }),
	);
	let prunedBelow: bigint | null = null;
	let requests = 0;
	const hosts: string[] = [];
	const unmatched: string[] = [];
	const apiKeys: (string | null)[] = [];

	const faultResponse = (
		state: SourceState,
		request: Request,
	): Response | Promise<Response> | null => {
		switch (state.fault) {
			case "hang": {
				const { promise, resolve } = Promise.withResolvers<Response>();
				request.signal.addEventListener(
					"abort",
					() => resolve(new Response(null, { status: 499 })),
					{ once: true },
				);
				return promise;
			}
			case "server_error":
			case "unknown_code":
				return json({ Error: "internal error" }, 500);
			case "unreadable":
				return new Response("<html>gateway</html>", { status: 200 });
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
				return json({
					Error:
						"class org.tron.core.exception.TronException : lack of computing resources",
				});
			case "unreachable":
			case "lost_response":
			case "none":
				return null;
		}
	};

	const hidden = (
		state: SourceState,
		path: string,
		body: JsonValue | null,
		response: JsonValue,
	): JsonValue | null => {
		if (path.startsWith("/v1/")) {
			return state.laggingAt === null ? null : EMPTY_INDEX;
		}
		const number = path.endsWith("/getblock")
			? blockNumberOf(body)
			: path === "/walletsolidity/gettransactioninfobyid"
				? infoBlockOf(response)
				: null;
		if (number === null) return null;
		const lagging =
			path.startsWith("/walletsolidity/") &&
			state.laggingAt !== null &&
			number > state.laggingAt;
		const pruned = prunedBelow !== null && number < prunedBelow;
		return lagging || pruned ? {} : null;
	};

	const server = Bun.serve({
		port: 0,
		hostname: "127.0.0.1",
		fetch: async (request) => {
			const url = new URL(request.url);
			const match = /^\/s(\d+)\/([^/]+)(\/.*)$/.exec(url.pathname);
			const state = match === null ? undefined : states[Number(match[1])];
			if (
				match === null ||
				state === undefined ||
				match[2] !== SECRET_TRON_PATH
			) {
				return new Response("unknown source", { status: 404 });
			}
			apiKeys.push(request.headers.get("TRON-PRO-API-KEY"));
			const faulted = faultResponse(state, request);
			if (faulted !== null) return faulted;
			const path = `${match[3]}${url.search}`;
			const text = await request.text();
			const body = text === "" ? null : z.json().parse(JSON.parse(text));
			const lookup = (at: string) => {
				const key = callKey(request.method, at, body);
				return scripted.get(key) ?? recorded.get(key);
			};
			const call =
				lookup(path) ??
				(path.startsWith("/wallet/")
					? lookup(path.replace("/wallet/", "/walletsolidity/"))
					: undefined);
			if (call === undefined) {
				unmatched.push(callKey(request.method, path, body));
				return new Response("no recorded response", { status: 503 });
			}
			return json(
				hidden(state, path, body, call.response) ?? call.response,
				call.status,
			);
		},
	});
	const deadBase = `http://127.0.0.1:${await deadPort()}`;
	const base = `http://127.0.0.1:${server.port}`;
	const sourceUrl = (source: number) =>
		`${base}/s${source}/${SECRET_TRON_PATH}`;

	const fetchFn: FetchFn = async (input, init) => {
		requests += 1;
		const url = new URL(String(input));
		hosts.push(url.host);
		const source = Number(/^\/s(\d+)\//.exec(url.pathname)?.[1] ?? -1);
		const fault = states[source]?.fault;
		const target =
			fault === "unreachable" || fault === "lost_response"
				? `${deadBase}${url.pathname}${url.search}`
				: url.toString();
		return fetch(target, init);
	};

	return {
		fetchFn,
		sources: states.map((_, index) => ({
			url: sourceUrl(index),
			apiKey: index === 0 ? SECRET_TRON_API_KEY : null,
		})),
		optionValues: [SECRET_TRON_API_KEY, SECRET_TRON_PATH, sourceUrl(0)],
		setFault: (fault: TronFault, source?: number) => {
			for (const [index, state] of states.entries()) {
				if (source === undefined || source === index) state.fault = fault;
			}
		},
		lag: (source: number, height: bigint | null) => {
			const state = states[source];
			if (state === undefined) throw new Error(`no source ${source}`);
			state.laggingAt = height;
		},
		prune: (below: bigint | null) => {
			prunedBelow = below;
		},
		revert: (txId: string, blockNumber: number) => {
			for (const path of [
				"/walletsolidity/gettransactioninfobyid",
				"/wallet/gettransactioninfobyid",
			]) {
				script({
					method: "POST",
					path,
					body: { value: txId },
					status: 200,
					response: outOfEnergyInfo(txId, blockNumber),
				});
			}
		},
		script,
		requests: () => requests,
		hosts,
		unmatched,
		apiKeys,
		stop: () => server.stop(true),
	};
};

export type TronSimulator = Awaited<ReturnType<typeof startTronSimulator>>;
