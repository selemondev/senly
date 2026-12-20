import { EndpointError } from "@senly/errors";
import { describe, expect, test } from "vitest";

import { createPersistenceApiError } from "@/core/api/error-response";

const driverError = (fields: { code?: string; errno?: number }) =>
	Object.assign(new Error("value out of range"), fields);

const inRequest = (cause: unknown) =>
	new EndpointError(cause, { requestId: "req_1", body: {} });

const answered = (thrown: Error) => {
	const error = createPersistenceApiError(thrown);
	return error ? `${error.statusCode} ${error.errorCode}` : null;
};

describe("a value too large or too long for its column", () => {
	test.each([
		["PostgreSQL numeric out of range", { code: "22003" }],
		["PostgreSQL value too long", { code: "22001" }],
		["PostgreSQL invalid character encoding", { code: "22021" }],
		["PostgreSQL unsupported Unicode escape sequence", { code: "22P05" }],
		["MySQL data too long", { code: "ER_DATA_TOO_LONG", errno: 1406 }],
		["MySQL out of range", { code: "ER_WARN_DATA_OUT_OF_RANGE", errno: 1264 }],
		["MySQL data out of range", { errno: 1690 }],
	])("%s answers 400 when the request carried the value", (_name, fields) => {
		expect(answered(inRequest(driverError(fields)))).toBe(
			"400 DATABASE_CONSTRAINT_VIOLATION",
		);
	});

	test.each([
		["PostgreSQL numeric out of range", { code: "22003" }],
		["MySQL data too long", { errno: 1406 }],
	])("%s stays unmapped outside a request", (_name, fields) => {
		expect(answered(driverError(fields))).toBeNull();
	});
});
