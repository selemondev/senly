import type { WideEvent } from "evlog";
import { describe, expect, it } from "vitest";

import { createEnricher, createRuntimeEnricher } from "../src/enrichers.js";

const event = (fields: Partial<WideEvent> = {}): WideEvent => ({
	environment: "test",
	level: "info",
	service: "logger-tests",
	timestamp: "2026-08-28T00:00:00.000Z",
	...fields,
});

describe("createRuntimeEnricher", () => {
	it("merges runtime metadata without removing existing runtime fields", () => {
		const enrich = createRuntimeEnricher({
			environment: "production",
			service: "payments",
			version: "1.2.3",
		});

		expect(
			enrich(
				event({
					runtime: {
						baseURL: "https://example.test",
						environment: "development",
					},
				}),
			),
		).toEqual(
			event({
				runtime: {
					baseURL: "https://example.test",
					environment: "production",
					service: "payments",
					version: "1.2.3",
				},
			}),
		);
	});

	it("replaces invalid runtime metadata with the normalized object", () => {
		const enrich = createRuntimeEnricher({ service: "payments" });

		expect(enrich(event({ runtime: "invalid" }))).toEqual(
			event({ runtime: { service: "payments" } }),
		);
	});
});

describe("createEnricher", () => {
	it("returns the declared enricher unchanged", () => {
		const enricher = async (entry: WideEvent) => ({
			...entry,
			enriched: true,
		});

		expect(createEnricher(enricher)).toBe(enricher);
	});
});
