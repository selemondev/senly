import { DatabaseSync } from "node:sqlite";

import OpenAI from "openai";
import { expect, test } from "vitest";

import {
	Ingestion,
	memoryStore,
	type IngestionStore,
	type MeterEventSink,
} from "../src/index";
import { LLMStrategy, type Fetch } from "../src/strategies/llm/index";
import { fakeBilling } from "./fake-billing";
import { checkpointStore } from "./fixtures/checkpoint-store";

const request = { model: "example", input: "Hi", background: true } as const;
const id = "resp_one";
function response(status: string, output = 7) {
	return {
		id,
		object: "response",
		output: [],
		background: true,
		status,
		usage:
			status === "completed"
				? { input_tokens: 5, output_tokens: output, total_tokens: 5 + output }
				: null,
	};
}
function worker(
	store: IngestionStore,
	billing: MeterEventSink,
	fetch: Fetch = async (_url, init) =>
		Response.json(response(init?.method === "GET" ? "completed" : "queued")),
) {
	const errors: string[] = [];
	const ingestion = Ingestion({
		billing,
		store,
		flushInterval: 60_000,
		onError: (e) => errors.push(e.code),
	});
	const sdk = new OpenAI({
		apiKey: "test",
		fetch,
		project: "p1",
		organization: "org1",
	});
	const client = (
		externalCustomerId = "alice",
		device = "one",
		eventName = "tokens",
	) =>
		ingestion
			.strategy(new LLMStrategy(sdk))
			.ingest(eventName)
			.client({ externalCustomerId, device });
	return { ingestion, errors, client };
}

test("only the original account, customer, device and event recover a queued response after restart", async () => {
	const db = new DatabaseSync(":memory:");
	try {
		const sink = fakeBilling();
		const first = worker(checkpointStore(db), sink.billing);
		await first.client().responses.create(request);
		await first.ingestion.close();
		const next = worker(checkpointStore(db), sink.billing);
		const client = next.client();
		for (const other of [
			next.client("bob"),
			next.client("alice", "two"),
			next.client("alice", "one", "other"),
			client.withOptions({ project: "p2" }),
			client.withOptions({ organization: "org2" }),
			client.withOptions({ baseURL: "https://example.invalid/api" }),
		])
			await other.responses.retrieve(id);
		await next.ingestion.flush();
		expect(sink.calls).toHaveLength(0);
		await client.responses.retrieve(id);
		await next.ingestion.close();
		expect(sink.events()).toMatchObject([
			{
				external_customer_id: "alice",
				event_name: "tokens",
				properties: { model: "example", device: "one", total_tokens: 12 },
			},
		]);
		expect([...first.errors, ...next.errors]).toEqual([]);
	} finally {
		db.close();
	}
});

test("racing workers bill once and later lookups skip acknowledged usage", async () => {
	const store = memoryStore();
	const sink = fakeBilling();
	const creator = worker(store, sink.billing);
	await creator.client().responses.create(request);
	const peers = Array.from({ length: 8 }, () => worker(store, sink.billing));
	await Promise.all(peers.map((peer) => peer.client().responses.retrieve(id)));
	await Promise.all(peers.map((peer) => peer.ingestion.close()));
	const sent = sink.calls.length;
	await creator.client().responses.retrieve(id);
	await creator.ingestion.close();
	expect(sink.total("total_tokens")).toBe(12);
	expect(sink.calls).toHaveLength(sent);
	expect(peers.flatMap((peer) => peer.errors)).toEqual([]);
});

test("a lost billing reply replays the same key, properties and timestamp after restart", async () => {
	const store = memoryStore();
	const sink = fakeBilling();
	const first = worker(store, {
		meterEvents: {
			async batch(input) {
				await sink.billing.meterEvents.batch(input);
				throw new Error("reply lost");
			},
		},
	});
	await first.client().responses.create(request);
	await first.client().responses.retrieve(id);
	await first.ingestion.close();
	const retry = worker(store, sink.billing, async () =>
		Response.json({ ...response("completed", 19), model: "different" }),
	);
	await retry.client().responses.retrieve(id);
	await retry.ingestion.close();
	expect(sink.calls).toHaveLength(2);
	expect(sink.calls[1]).toEqual(sink.calls[0]);
	expect(sink.total("total_tokens")).toBe(12);
	expect(retry.errors).toEqual([]);
});

test("an unavailable store never retries generation or transfers the response to another customer", async () => {
	const sink = fakeBilling();
	const values = memoryStore();
	let offline = true;
	let posts = 0;
	const app = worker(
		{
			...values,
			async get(key) {
				if (offline) throw new Error("offline");
				return values.get(key);
			},
		},
		sink.billing,
		async (_, init) => {
			if (init?.method === "POST") posts++;
			return Response.json(
				response(init?.method === "POST" ? "queued" : "in_progress"),
			);
		},
	);
	await app.client().responses.create(request);
	offline = false;
	await app.client("bob").responses.retrieve(id);
	await app.client().responses.retrieve(id);
	await app.ingestion.close();
	const next = worker(values, sink.billing);
	await next.client().responses.retrieve(id);
	await next.ingestion.close();
	expect(posts).toBe(1);
	expect(app.errors).toEqual(["STORE_FAILED"]);
	expect(sink.events()).toMatchObject([
		{ external_customer_id: "alice", properties: { total_tokens: 12 } },
	]);
});

test("a corrupt background checkpoint blocks billing and reports a conflict", async () => {
	const store = memoryStore();
	const sink = fakeBilling();
	const first = worker(store, sink.billing);
	await first.client().responses.create(request);
	await first.ingestion.close();
	const later = worker(
		{
			...store,
			async get(key) {
				const entry = await store.get(key);
				return entry && { ...entry, value: "{}" };
			},
		},
		sink.billing,
	);
	await later.client().responses.retrieve(id);
	await later.ingestion.close();
	expect(later.errors).toEqual(["CHECKPOINT_CONFLICT"]);
	expect(sink.calls).toHaveLength(0);
});

test("streamed registration survives a disconnect and a later cancellation with usage", async () => {
	const store = memoryStore();
	const sink = fakeBilling();
	const initial = worker(
		store,
		sink.billing,
		async () =>
			new Response(
				"data: " +
					JSON.stringify({
						type: "response.created",
						response: response("in_progress"),
					}) +
					"\n\n",
				{ headers: { "content-type": "text/event-stream" } },
			),
	);
	const stream = await initial
		.client()
		.responses.create({ ...request, stream: true })
		.asResponse();
	await stream.text();
	await initial.ingestion.close();
	const next = worker(store, sink.billing, async () =>
		Response.json({ ...response("completed"), status: "cancelled" }),
	);
	await next.client().responses.cancel(id);
	await next.ingestion.close();
	expect(sink.total("total_tokens")).toBe(12);
	expect([...initial.errors, ...next.errors]).toEqual([]);
});

test("a background response that finishes in the initial POST is recorded once across retries", async () => {
	const store = memoryStore();
	const sink = fakeBilling();
	for (let run = 0; run < 2; run++) {
		const app = worker(store, sink.billing, async () =>
			Response.json(response("completed")),
		);
		await app.client().responses.create(request);
		await app.ingestion.close();
	}
	expect(sink.calls).toHaveLength(1);
	expect(sink.total("total_tokens")).toBe(12);
});
