import { ApiError } from "@senly/errors";
import { describe, expect, it } from "vitest";

import { ProviderEventRecordStatus } from "../../src/provider_event_record/provider_event_record.machine.js";
import {
	canTransitionProviderEventRecord,
	providerEventRecordLifecycle,
	transitionProviderEventRecord,
} from "../../src/provider_event_record/provider_event_record.transition.machine.js";

describe("providerEventRecordLifecycle", () => {
	it("moves a processing record to processed or ignored", () => {
		expect(
			transitionProviderEventRecord(ProviderEventRecordStatus.PROCESSING, {
				type: "PROCESS",
			}),
		).toBe(ProviderEventRecordStatus.PROCESSED);
		expect(
			transitionProviderEventRecord(ProviderEventRecordStatus.PROCESSING, {
				type: "IGNORE",
			}),
		).toBe(ProviderEventRecordStatus.IGNORED);
	});

	it("never reopens a processed or ignored record", () => {
		for (const status of [
			ProviderEventRecordStatus.PROCESSED,
			ProviderEventRecordStatus.IGNORED,
		]) {
			expect(
				canTransitionProviderEventRecord(status, { type: "PROCESS" }),
			).toBe(false);
			expect(canTransitionProviderEventRecord(status, { type: "IGNORE" })).toBe(
				false,
			);
		}
		expect(() =>
			transitionProviderEventRecord(ProviderEventRecordStatus.IGNORED, {
				type: "PROCESS",
			}),
		).toThrow(ApiError);
	});

	it("lists processing as the only source of both events", () => {
		expect(providerEventRecordLifecycle.sources({ type: "PROCESS" })).toEqual([
			ProviderEventRecordStatus.PROCESSING,
		]);
		expect(providerEventRecordLifecycle.sources({ type: "IGNORE" })).toEqual([
			ProviderEventRecordStatus.PROCESSING,
		]);
	});

	it("has a state for every written status", () => {
		expect(providerEventRecordLifecycle.statuses).toEqual(
			Object.values(ProviderEventRecordStatus),
		);
	});

	it("shows rows created already processed beside rows created processing", () => {
		const graph = providerEventRecordLifecycle.graph();
		expect(graph.initial).toBe(ProviderEventRecordStatus.PROCESSING);
		expect(graph.createdIn).toEqual([
			ProviderEventRecordStatus.PROCESSING,
			ProviderEventRecordStatus.PROCESSED,
		]);
		expect(graph.createdIn).not.toContain(ProviderEventRecordStatus.IGNORED);
	});
});
