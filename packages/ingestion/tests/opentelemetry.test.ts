import {
	BasicTracerProvider,
	SimpleSpanProcessor,
} from "@opentelemetry/sdk-trace-base";
import { expect, test } from "vitest";

import { Ingestion } from "../src/index";
import { SenlyTraceExporter } from "../src/opentelemetry";
import { fakeBilling } from "./fake-billing";

test("sends each span with a customer attribute as a meter event and skips the rest", async () => {
	const fake = fakeBilling();
	const ingestion = Ingestion({ billing: fake.billing });
	const provider = new BasicTracerProvider({
		spanProcessors: [
			new SimpleSpanProcessor(new SenlyTraceExporter({ ingestion })),
		],
	});
	const tracer = provider.getTracer("agent");

	const root = tracer.startSpan("agent_run", {
		attributes: {
			externalCustomerId: "user_123",
			steps: 4,
			"gen_ai.model": "gpt-4.1",
		},
	});
	tracer.startSpan("health_check").end();
	root.end();
	await provider.forceFlush();
	await ingestion.close();

	const [event] = fake.events();
	expect(fake.events()).toHaveLength(1);
	expect(event).toMatchObject({
		external_customer_id: "user_123",
		event_name: "agent_run",
		properties: {
			steps: 4,
			"gen_ai.model": "gpt-4.1",
			strategy: "opentelemetry",
		},
	});
	expect(event?.idempotency_key).toBe(
		`${root.spanContext().traceId}:${root.spanContext().spanId}`,
	);
	expect(event?.properties).not.toHaveProperty("externalCustomerId");
});
