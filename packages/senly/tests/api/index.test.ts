import { APIError } from "better-call";
import { describe, expect, test } from "vitest";

import { createPaymentEndpoint } from "@/core/api";
import { customerCreateSchema } from "@/core/schemas";

describe("versioned endpoint validation", () => {
	test("rejects invalid current-version request bodies before handlers run", async () => {
		const endpoint = createPaymentEndpoint(
			"/customers",
			{
				method: "POST",
				body: customerCreateSchema,
			},
			async () => {
				throw new Error("handler should not run for invalid input");
			},
		);

		let error: unknown;
		try {
			await endpoint({
				// Intentionally invalid body — the test asserts validation rejects it
				// at runtime; the cast only bypasses the compile-time shape check.
				body: { name: "Acme" } as never,
				context: {
					options: {
						version: "2026-08-27",
					},
				} as any,
				asResponse: true,
			});
		} catch (caught) {
			error = caught;
		}

		expect(error).toBeInstanceOf(APIError);
		expect((error as APIError).statusCode).toBe(400);
		expect((error as APIError).body?.code).toBe("VALIDATION_ERROR");
	});
});
