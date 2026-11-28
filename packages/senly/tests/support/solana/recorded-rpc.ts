import * as z from "zod";

const requestSchema = z.looseObject({
	method: z.string(),
	params: z.array(z.json()).optional(),
});

export const recordedCallSchema = z.object({
	method: z.string(),
	params: z.array(z.json()),
	status: z.number(),
	body: z.json(),
});

export type RecordedCall = z.infer<typeof recordedCallSchema>;

type FetchFn = (
	input: string | URL | Request,
	init?: RequestInit,
) => Promise<Response>;

const readRequest = (init: RequestInit | undefined) => {
	const parsed = requestSchema.parse(JSON.parse(String(init?.body ?? "{}")));
	return { method: parsed.method, params: parsed.params ?? [] };
};

const callKey = (method: string, params: RecordedCall["params"]) =>
	`${method}|${JSON.stringify(params)}`;

export const recordingFetch = (rpcUrl: string) => {
	const calls: RecordedCall[] = [];
	const fetchFn: FetchFn = async (_input, init) => {
		const request = readRequest(init);
		const response = await fetch(rpcUrl, init);
		const body = z.json().parse(await response.json());
		calls.push({ ...request, status: response.status, body });
		return new Response(JSON.stringify(body), {
			status: response.status,
			headers: { "content-type": "application/json" },
		});
	};
	return { fetchFn, calls };
};

export const replayFetch = (recorded: readonly RecordedCall[]) => {
	const queues = new Map<string, RecordedCall[]>();
	for (const call of recorded) {
		const key = callKey(call.method, call.params);
		queues.set(key, [...(queues.get(key) ?? []), call]);
	}
	const unmatched: string[] = [];
	const fetchFn: FetchFn = async (_input, init) => {
		const request = readRequest(init);
		const key = callKey(request.method, request.params);
		const queue = queues.get(key) ?? [];
		const next = queue.length > 1 ? queue.shift() : queue[0];
		if (next === undefined) {
			unmatched.push(key);
			return new Response("no recorded response", { status: 503 });
		}
		return new Response(JSON.stringify(next.body), {
			status: next.status,
			headers: { "content-type": "application/json" },
		});
	};
	return { fetchFn, unmatched };
};
