/**
 * The usage lane's own decisions, pure: the shapes it maps, the reads each
 * surface makes, and which lane code each SDK refusal becomes.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

import {
	DOMAIN_ERROR_STATUS,
	toMeterDomainError,
} from "../src/lanes/domain/errors";
import { toMeterSummary } from "../src/lanes/domain/read";
import type { SdkMeter } from "../src/lanes/domain/read";

const CREATED = 1_700_000_000;
const METER: SdkMeter = {
	id: "mtr_0199a0a0-0000-7000-8000-000000000040",
	name: "API calls",
	slug: "api-calls",
	event_name: "api.call",
	filter: null,
	aggregation: "SUM",
	aggregation_property: "quantity",
	active: true,
	created_at: CREATED,
	updated_at: CREATED + 60,
};

describe("toMeterSummary", () => {
	it("carries the property and status and turns seconds into ISO strings", () => {
		expect(toMeterSummary(METER)).toEqual({
			id: METER.id,
			name: "API calls",
			slug: "api-calls",
			eventName: "api.call",
			aggregation: "SUM",
			aggregationProperty: "quantity",
			active: true,
			createdAt: "2023-11-14T22:13:20.000Z",
		});
	});
});

/** An `ApiError` as a callable rejects with it, one link deep. */
const refusal = (
	statusCode: number,
	errorCode: string,
	message: string,
): Error =>
	Object.assign(new Error(message), {
		name: "ENDPOINT_ERROR",
		cause: Object.assign(new Error(message), { statusCode, errorCode }),
	});

afterEach(() => {
	vi.restoreAllMocks();
});

describe("toMeterDomainError", () => {
	it("re-codes each meter refusal, keeps the api's sentence and answers its status", () => {
		const cases: Array<[number, string, string, number]> = [
			[404, "METER_NOT_FOUND", "unknown_meter", 404],
			[404, "CUSTOMER_NOT_FOUND", "invalid_input", 400],
			[400, "NO_ACTIVE_METER", "invalid_input", 400],
			[400, "VALIDATION_ERROR", "invalid_input", 400],
		];
		for (const [status, sdkCode, laneCode, answered] of cases) {
			const error = toMeterDomainError(
				refusal(status, sdkCode, `sentence for ${sdkCode}`),
			);
			expect(error.code, sdkCode).toBe(laneCode);
			expect(error.message, sdkCode).toBe(`sentence for ${sdkCode}`);
			expect(DOMAIN_ERROR_STATUS[error.code], sdkCode).toBe(answered);
		}
	});
	it("leaves a failure it does not know to the shared translation", () => {
		const log = vi.spyOn(console, "error").mockImplementation(() => {});
		expect(toMeterDomainError(new Error("connection reset")).code).toBe(
			"write_failed",
		);
		expect(log).toHaveBeenCalledWith("studio domain lane: connection reset");
	});
});
