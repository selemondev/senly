import { describe, expect, it } from "vitest";

import {
	ApiError,
	EndpointError,
	isApiError,
	SenlyError,
	TestClockNotFoundError,
} from "../src/index.js";

describe("isApiError", () => {
	it("recognises ApiError and its subclasses", () => {
		expect(
			isApiError(new ApiError("No customer", "CUSTOMER_NOT_FOUND", 404)),
		).toBe(true);
		expect(isApiError(new TestClockNotFoundError("clock_1"))).toBe(true);
	});

	it("recognises an ApiError built by another copy of the package", () => {
		const foreign = Object.assign(new Error("No customer"), {
			name: "API_ERROR",
			errorCode: "CUSTOMER_NOT_FOUND",
			statusCode: 404,
		});

		expect(isApiError(foreign)).toBe(true);
	});

	it("rejects errors that carry no API code and status", () => {
		const wrapped = new EndpointError(
			new ApiError("No customer", "CUSTOMER_NOT_FOUND", 404),
			{},
		);

		expect(isApiError(wrapped)).toBe(false);
		expect(isApiError(new SenlyError("Database is required."))).toBe(false);
		expect(isApiError(new Error("boom"))).toBe(false);
		expect(
			isApiError({ errorCode: "CUSTOMER_NOT_FOUND", statusCode: 404 }),
		).toBe(false);
		expect(isApiError(undefined)).toBe(false);
	});
});
