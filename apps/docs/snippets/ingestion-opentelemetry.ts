import { trace } from "@opentelemetry/api";
import { BatchSpanProcessor } from "@opentelemetry/sdk-trace-base";
import { NodeTracerProvider } from "@opentelemetry/sdk-trace-node";
import { Ingestion } from "@senlys/ingestion";
import { SenlyTraceExporter } from "@senlys/ingestion/opentelemetry";

import { billing } from "./billing";

const ingestion = Ingestion({ billing });

const provider = new NodeTracerProvider({
	spanProcessors: [
		new BatchSpanProcessor(new SenlyTraceExporter({ ingestion })),
	],
});
provider.register();

const tracer = trace.getTracer("agents");

export function runAgent(userId: string, steps: number) {
	return tracer.startActiveSpan("agent.run", async (span) => {
		span.setAttribute("externalCustomerId", userId);
		span.setAttribute("steps", steps);
		span.end();
	});
}
