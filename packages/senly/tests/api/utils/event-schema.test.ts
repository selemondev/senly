import { ApiError } from "@senly/errors";
import { describe, expect, it } from "vitest";

import { getErrorMeta } from "@/core/api/utils/event-schema";

const UNEXPECTED = {
	message: "An unexpected error occurred",
	code: "INTERNAL_SERVER_ERROR",
	statusCode: 500,
};

describe("getErrorMeta", () => {
	it("keeps an ApiError's own message and code", () => {
		expect(
			getErrorMeta(
				new ApiError("Discount not found", "DISCOUNT_NOT_FOUND", 404),
			),
		).toEqual({
			name: "API_ERROR",
			message: "Discount not found",
			code: "DISCOUNT_NOT_FOUND",
			statusCode: 404,
		});
	});

	it("replaces a query error's SQL and params with the SQL state, table and constraint", () => {
		const driver = Object.assign(
			new Error('new row for relation "customers" violates check constraint'),
			{
				code: "23514",
				table: "customers",
				constraint: "customers_email_check",
				detail: "Failing row contains (ada@example.com).",
			},
		);
		const query = new Error(
			"Failed query: insert into customers (email) values ($1)\nparams: ada@example.com",
			{ cause: driver },
		);

		const meta = getErrorMeta(query);

		expect(meta).toEqual({
			name: "Error",
			...UNEXPECTED,
			sqlState: "23514",
			table: "customers",
			constraint: "customers_email_check",
		});
		expect(JSON.stringify(meta)).not.toContain("ada@example.com");
	});

	it("reads no SQL state from a Node system error code", () => {
		const pipe = Object.assign(new Error("write EPIPE 10.0.0.5:5432"), {
			code: "EPIPE",
			syscall: "write",
		});

		expect(getErrorMeta(pipe)).toEqual({ name: "Error", ...UNEXPECTED });
	});

	it("replaces a thrown string", () => {
		expect(getErrorMeta("card 4242424242424242 declined")).toEqual({
			name: "Error",
			...UNEXPECTED,
		});
	});

	it("stops at a cause chain that loops", () => {
		const first = new Error("first");
		const second = new Error("second", { cause: first });
		Object.assign(first, { cause: second });

		expect(getErrorMeta(first)).toEqual({ name: "Error", ...UNEXPECTED });
	});
});
