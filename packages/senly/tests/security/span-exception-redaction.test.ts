import { describe, expect, test } from "vitest";

import type { SenlySpan, SenlyTracer } from "@/core/tracing";
import { createTracing } from "@/core/tracing";

const recordingTracer = () => {
	const exported: string[] = [];
	const span: SenlySpan = {
		setAttribute: () => span,
		setStatus: (status) => {
			exported.push(status.message ?? "");
			return span;
		},
		recordException: (exception) => {
			exported.push(
				typeof exception === "string"
					? exception
					: `${exception.message}\n${exception.stack ?? ""}`,
			);
		},
		updateName: () => span,
		end: () => {},
	};
	// SAFETY: startActiveSpan hands the callback one span and returns its result, which is the OpenTelemetry contract.
	const tracer = {
		startActiveSpan: (
			_name: string,
			_options: unknown,
			fn: (s: SenlySpan) => unknown,
		) => fn(span),
	} as SenlyTracer;
	return { tracer, exported };
};

describe("span exception export", () => {
	test("a failed span exports the error without the payer's phone number or the bearer token", async () => {
		const { tracer, exported } = recordingTracer();
		const tracing = await createTracing({ tracer });

		await tracing
			.run("payment pushStk", {}, async () => {
				throw new Error(
					"STK push to 254712345678 failed: Authorization Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.c2lnbmF0dXJl was rejected",
				);
			})
			.catch(() => {});

		const telemetry = exported.join("\n");
		expect(telemetry).toContain("STK push");
		expect(telemetry).not.toContain("254712345678");
		expect(telemetry).not.toContain("eyJhbGciOiJIUzI1NiJ9");
	});
});
