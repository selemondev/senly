import { describe, expect, test } from "vitest";

import {
	CounterStrategy,
	DeltaStrategy,
	GaugeStrategy,
	Ingestion,
	memoryStore,
} from "../src/index";
import { fakeBilling } from "./fake-billing";

const mulberry32 = (seed: number) => {
	let state = seed >>> 0;
	return () => {
		state = (state + 0x6d2b79f5) >>> 0;
		let t = Math.imul(state ^ (state >>> 15), 1 | state);
		t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
};

const totalFor = (
	fake: ReturnType<typeof fakeBilling>,
	property: string,
): number =>
	fake
		.events()
		.reduce((sum, event) => sum + Number(event.properties[property] ?? 0), 0);

const SCALES = [
	1e-6,
	1e-5,
	1e-3,
	0.1,
	0.3,
	1 / 3,
	1 / 7,
	1,
	3,
	10,
	1 / 1_000_000,
	0.0000007,
] as const;

describe("chaos & fuzz: IEEE 754 fractional carry, checkpoints, and split keys", () => {
	test("fuzzes 200 randomized CounterStrategy sessions with idle bursts and mid-stream restarts without phantom units or drift", async () => {
		const rand = mulberry32(0xc0ffee01);
		for (let trial = 0; trial < 200; trial += 1) {
			const scale = SCALES[Math.floor(rand() * SCALES.length)]!;
			const store = memoryStore();
			const fake = fakeBilling();
			const open = () => {
				const ingestion = Ingestion({ billing: fake.billing, store });
				const client = ingestion
					.strategy(
						new CounterStrategy({
							property: "units",
							scale,
							interval: 0,
						}),
					)
					.ingest("fuzz.counter")
					.client({ externalCustomerId: `cus_${trial}`, device: "dev" });
				return { ingestion, client };
			};

			let session = open();
			let reg = 0;
			let at = 1_700_000_000_000;
			await session.client.record(reg, { at });

			const steps = 15 + Math.floor(rand() * 20);
			for (let step = 0; step < steps; step += 1) {
				at += 60_000;
				const mode = rand();
				if (mode < 0.45) {
					const before = totalFor(fake, "units");
					const idleTicks = 1 + Math.floor(rand() * 8);
					for (let k = 0; k < idleTicks; k += 1) {
						await session.client.record(reg, { at });
						at += 60_000;
					}
					expect(totalFor(fake, "units")).toBe(before);
				} else if (mode < 0.85) {
					const delta =
						rand() < 0.4
							? Math.floor((1 - 1e-6) / scale)
							: Math.floor(rand() * (10 / scale)) + 1;
					const safeDelta = Math.max(0, Math.min(delta, 10_000_000));
					reg += safeDelta;
					await session.client.record(reg, { at });
				} else {
					await session.ingestion.close();
					session = open();
				}
			}

			await session.ingestion.close();
			const exactUnits = reg * scale;
			const billed = totalFor(fake, "units");
			expect(billed).toBeGreaterThanOrEqual(Math.floor(exactUnits) - 1);
			expect(billed).toBeLessThanOrEqual(Math.ceil(exactUnits) + 1);
		}
	});

	test("fuzzes 150 randomized GaugeStrategy sessions with zero-rate idle bursts", async () => {
		const rand = mulberry32(0xc0ffee02);
		for (let trial = 0; trial < 150; trial += 1) {
			const scale = SCALES[Math.floor(rand() * SCALES.length)]!;
			const store = memoryStore();
			const fake = fakeBilling();
			const ingestion = Ingestion({ billing: fake.billing, store });
			const client = ingestion
				.strategy(
					new GaugeStrategy({
						property: "wh",
						per: "second",
						scale,
						interval: 0,
					}),
				)
				.ingest("fuzz.gauge")
				.client({ externalCustomerId: `cus_g_${trial}`, device: "dev" });

			let at = 1_700_000_000_000;
			let exactArea = 0;
			let currentRate = 0;
			await client.record(0, { at });

			for (let step = 0; step < 20; step += 1) {
				const dtSec = 1 + Math.floor(rand() * 4);
				at += dtSec * 1000;
				const before = totalFor(fake, "wh");
				const nextRate =
					rand() < 0.5
						? 0
						: rand() < 0.5
							? (1 - 1e-6) / scale
							: (rand() * 5) / scale;
				exactArea += ((currentRate + nextRate) / 2) * dtSec;
				await client.record(nextRate, { at });
				if (currentRate === 0 && nextRate === 0) {
					expect(totalFor(fake, "wh")).toBe(before);
				}
				currentRate = nextRate;
			}
			await ingestion.close();
			const expectedUnits = exactArea * scale;
			expect(totalFor(fake, "wh")).toBeGreaterThanOrEqual(
				Math.floor(expectedUnits) - 1,
			);
			expect(totalFor(fake, "wh")).toBeLessThanOrEqual(
				Math.ceil(expectedUnits) + 1,
			);
		}
	});

	test("fuzzes 300 adversarial split-reading ID pairs including colon collisions and replay storms", async () => {
		const rand = mulberry32(0xc0ffee03);
		const prefixes = [
			"order",
			"a:b",
			"dev:1:2",
			"a".repeat(64),
			"x".repeat(90),
			"reading::0",
		];

		for (let trial = 0; trial < 300; trial += 1) {
			const fake = fakeBilling();
			const ingestion = Ingestion({ billing: fake.billing });
			const device = prefixes[Math.floor(rand() * prefixes.length)]!;
			const client = ingestion
				.strategy(new DeltaStrategy({ property: "bytes", scale: 1 }))
				.ingest("fuzz.delta")
				.client({ externalCustomerId: `cus_d_${trial}`, device });

			const baseId = prefixes[Math.floor(rand() * prefixes.length)]!;
			const bigVal = 2_147_483_648 + Math.floor(rand() * 2_000_000_000);
			const smallVal = 1 + Math.floor(rand() * 1_000_000_000);
			const collisionId = `${baseId}:1`;
			const at = 1_700_000_000_000;

			const pair: Array<[string, number]> =
				rand() < 0.5
					? [
							[baseId, bigVal],
							[collisionId, smallVal],
						]
					: [
							[collisionId, smallVal],
							[baseId, bigVal],
						];

			for (const [id, val] of pair) {
				await client.record(val, { id, at });
			}
			await ingestion.flush();
			expect(totalFor(fake, "bytes")).toBe(bigVal + smallVal);

			for (const [id, val] of pair) {
				await client.record(val, { id, at });
			}
			await ingestion.close();
			expect(totalFor(fake, "bytes")).toBe(bigVal + smallVal);
		}
	});
});
