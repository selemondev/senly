import { describe, expect, test } from "vitest";

import type { SenlySpan, SenlySpanOptions, SenlyTracer } from "@/core/tracing";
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
				exception instanceof Error
					? `${exception.message}\n${exception.stack ?? ""}`
					: exception,
			);
		},
		updateName: () => span,
		end: () => {},
	};
	const tracer: SenlyTracer = {
		// STRUCTURAL: mirrors SenlyTracer.startActiveSpan generic callback constraint.
		startActiveSpan<F extends (s: SenlySpan) => unknown>(
			_name: string,
			_options: SenlySpanOptions,
			fn: F,
		): ReturnType<F> {
			// SAFETY: calling the caller's callback fn with span produces ReturnType<F>.
			return fn(span) as ReturnType<F>;
		},
	};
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
