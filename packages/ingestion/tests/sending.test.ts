import { createHash } from "node:crypto";
import { Readable } from "node:stream";

import { describe, expect, test } from "vitest";

import {
	DeltaStrategy,
	DeltaTimeStrategy,
	Ingestion,
	type IngestionError,
	StreamStrategy,
} from "../src/index";
import { fakeBilling } from "./fake-billing";

const wifi = (
	fake: ReturnType<typeof fakeBilling>,
	errors: IngestionError[] = [],
) => {
	const ingestion = Ingestion({
		billing: fake.billing,
		onError: (error) => errors.push(error),
	});
	const pipeline = ingestion
		.strategy(new DeltaStrategy({ property: "bytes" }))
		.ingest("wifi.bytes");
	return { ingestion, pipeline };
};

describe("sending", () => {
	test.each([
		[
			"split reading first",
			[
				{ value: 3_000_000_000, id: "order" },
				{ value: 852_516_353, id: "order:1" },
			],
		],
		[
			"colon reading first",
			[
				{ value: 852_516_353, id: "order:1" },
				{ value: 3_000_000_000, id: "order" },
			],
		],
	] as const)(
		"bills both a split reading and a reading named like its second part exactly once (%s)",
		async (_, readings) => {
			const fake = fakeBilling();
			const errors: IngestionError[] = [];
			const at = Date.now();
			for (let replay = 0; replay < 2; replay++) {
				const { ingestion, pipeline } = wifi(fake, errors);
				const client = pipeline.client({
					externalCustomerId: "cafe_9",
					device: "dev",
				});
				for (const reading of readings) {
					await client.record(reading.value, { id: reading.id, at });
				}
				await ingestion.close();
			}
			expect(errors).toEqual([]);
			expect(fake.total("bytes")).toBe(3_852_516_353);
		},
	);

	test("preserves the boundary between device and reading IDs containing colons", async () => {
		const fake = fakeBilling();
		const errors: IngestionError[] = [];
		const { ingestion, pipeline } = wifi(fake, errors);
		const client = (device: string) =>
			pipeline.client({ externalCustomerId: "cafe_9", device });
		await client("org:pod").record(5, { id: "201" });
		await client("org").record(7, { id: "pod:201" });
		await ingestion.close();
		expect(errors).toEqual([]);
		expect(fake.total("bytes")).toBe(12);
	});

	test("separates a hashed long-key split chunk from a reading named like that hash", async () => {
		const fake = fakeBilling();
		const errors: IngestionError[] = [];
		const at = Date.now();
		const longDevice = "a".repeat(200);
		const longId = "b".repeat(100);
		const hashedDevice = createHash("sha256")
			.update(`${longDevice}:${longId}`)
			.digest("hex");
		for (let replay = 0; replay < 2; replay++) {
			const { ingestion, pipeline } = wifi(fake, errors);
			await pipeline
				.client({ externalCustomerId: "cafe_9", device: longDevice })
				.record(3_000_000_000, { id: longId, at });
			await pipeline
				.client({ externalCustomerId: "cafe_9", device: hashedDevice })
				.record(852_516_353, { id: "1", at });
			await ingestion.close();
		}
		expect(errors).toEqual([]);
		expect(fake.total("bytes")).toBe(3_852_516_353);
	});
	test("sends at most 100 events per batch call", async () => {
		const fake = fakeBilling();
		const { ingestion, pipeline } = wifi(fake);
		const hotspot = pipeline.client({
			externalCustomerId: "cafe_9",
			device: "ap-1",
		});
		const sent = Promise.all(
			Array.from({ length: 250 }, (_, index) =>
				hotspot.record(10, { id: `session-${index}` }),
			),
		);
		await ingestion.close();
		await sent;

		expect(fake.calls.map((call) => call.length)).toEqual([100, 100, 50]);
		expect(fake.total("bytes")).toBe(2500);
	});

	test("records the rest of a batch when Senly refuses one event", async () => {
		const fake = fakeBilling();
		fake.fail({
			status: 409,
			when: (event) => event.external_customer_id === "capped",
		});
		const errors: IngestionError[] = [];
		const { ingestion, pipeline } = wifi(fake, errors);
		const sent = Promise.all([
			pipeline.client({ externalCustomerId: "cafe_9" }).record(10, { id: "a" }),
			pipeline.client({ externalCustomerId: "capped" }).record(20, { id: "b" }),
			pipeline.client({ externalCustomerId: "cafe_9" }).record(30, { id: "c" }),
		]);
		await ingestion.close();
		await sent;

		expect(fake.events().map((event) => event.idempotency_key)).toEqual([
			"default:a",
			"default:c",
		]);
		expect(errors.map((error) => error.code)).toEqual(["EVENT_REJECTED"]);
		expect(errors[0]?.events[0]?.external_customer_id).toBe("capped");
	});

	test("retries the same events after Senly is unavailable", async () => {
		const fake = fakeBilling();
		fake.fail({ status: 503, when: () => true });
		const errors: IngestionError[] = [];
		const { ingestion, pipeline } = wifi(fake, errors);
		const sent = pipeline
			.client({ externalCustomerId: "cafe_9" })
			.record(10, { id: "a" });
		await ingestion.flush();
		fake.heal();
		await ingestion.close();
		await sent;

		expect(errors.map((error) => error.code)).toEqual(["SEND_FAILED"]);
		expect(fake.calls.map((call) => call[0]?.idempotency_key)).toEqual([
			"default:a",
			"default:a",
		]);
		expect(fake.total("bytes")).toBe(10);
	});

	test("a resent reading id is billed once", async () => {
		const fake = fakeBilling();
		const { ingestion, pipeline } = wifi(fake);
		const hotspot = pipeline.client({
			externalCustomerId: "cafe_9",
			device: "ap-1",
		});
		const sent = Promise.all([
			hotspot.record(512, { id: "session-1" }),
			hotspot.record(512, { id: "session-1" }),
		]);
		await ingestion.close();
		await sent;

		expect(fake.total("bytes")).toBe(512);
	});

	test("pays back a rounded-up unit instead of billing it again", async () => {
		const fake = fakeBilling();
		const { ingestion, pipeline } = wifi(fake);
		const hotspot = pipeline.client({
			externalCustomerId: "cafe_9",
			device: "ap-1",
		});
		for (let index = 0; index < 1000; index += 1) {
			await hotspot.record(0.9999991);
		}
		await ingestion.close();

		expect(fake.total("bytes")).toBe(999);
	});

	test("refuses a reading too large for one emission and keeps the carry", async () => {
		const fake = fakeBilling();
		const errors: IngestionError[] = [];
		const { ingestion, pipeline } = wifi(fake, errors);
		const hotspot = pipeline.client({
			externalCustomerId: "cafe_9",
			device: "ap-1",
		});
		await hotspot.record(0.5);
		await hotspot.record(1e18);
		await hotspot.record(0.5);
		await ingestion.close();

		expect(fake.total("bytes")).toBe(1);
		expect(errors.map((error) => error.code)).toEqual(["INVALID_READING"]);
	});
});

test("DeltaTimeStrategy sends the elapsed clock units", async () => {
	const fake = fakeBilling();
	const ingestion = Ingestion({ billing: fake.billing });
	let clock = 1000;
	const start = ingestion
		.strategy(new DeltaTimeStrategy(() => clock))
		.ingest("charger.session")
		.client({ externalCustomerId: "driver_5" });
	const stop = start();
	clock = 2250.4;
	expect(stop()).toBeCloseTo(1250.4);
	await ingestion.close();

	expect(fake.events()[0]?.properties).toMatchObject({ delta_time: 1250 });
});

test("StreamStrategy sends the bytes read when the stream ends", async () => {
	const fake = fakeBilling();
	const ingestion = Ingestion({ billing: fake.billing });
	const stream = ingestion
		.strategy(new StreamStrategy(Readable.from([Buffer.alloc(1024), "héllo"])))
		.ingest("file.streamed")
		.client({ externalCustomerId: "user_1" });
	let read = 0;
	for await (const chunk of stream) read += Buffer.byteLength(chunk);
	await ingestion.close();

	expect(read).toBe(1030);
	expect(fake.events()[0]?.properties).toMatchObject({ bytes: 1030 });
});

test("DeltaTimeStrategy bills a timer once when stop() is called twice", async () => {
	const fake = fakeBilling();
	const ingestion = Ingestion({ billing: fake.billing });
	let clock = 1000;
	const stop = ingestion
		.strategy(new DeltaTimeStrategy(() => clock))
		.ingest("charger.session")
		.client({ externalCustomerId: "driver_5" })();
	clock = 1500;
	expect(stop()).toBe(500);
	clock = 2000;
	expect(stop()).toBe(500);
	await ingestion.close();

	expect(fake.total("delta_time")).toBe(500);
});

test.each([
	["NaN", Number.NaN],
	["Infinity", Number.POSITIVE_INFINITY],
	["1e18", 1e18],
])(
	"DeltaTimeStrategy refuses a clock that reads %s and bills nothing",
	async (_name, end) => {
		const fake = fakeBilling();
		const errors: IngestionError[] = [];
		const ingestion = Ingestion({
			billing: fake.billing,
			onError: (error) => errors.push(error),
		});
		let clock = 0;
		const stop = ingestion
			.strategy(new DeltaTimeStrategy(() => clock))
			.ingest("charger.session")
			.client({ externalCustomerId: "driver_5" })();
		clock = end;
		stop();
		await ingestion.close();

		expect(fake.events()).toHaveLength(0);
		expect(errors.map((error) => error.code)).toEqual(["INVALID_READING"]);
	},
);
