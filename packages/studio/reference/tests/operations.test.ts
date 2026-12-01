import { describe, expect, it } from "vitest";

import type { OpenApiDocument } from "../src/lib/connector.ts";
import { buildReferenceModel } from "../src/lib/operations.ts";

const base: OpenApiDocument = {
	openapi: "3.1.0",
	info: { title: "Acme Payments API", version: "2026-11-26" },
	tags: [{ name: "Webhook Events" }, { name: "Webhooks" }],
	paths: {
		"/webhook-endpoints": {
			post: {
				operationId: "createWebhookEndpoint",
				summary: "Create a webhook endpoint",
				tags: ["Webhooks"],
			},
		},
	},
};

describe("buildReferenceModel webhooks", () => {
	it("lists webhook events after every endpoint group, in their own group", () => {
		const model = buildReferenceModel({
			...base,
			webhooks: {
				"invoice.paid": {
					post: {
						operationId: "webhook_invoice_paid",
						summary: "invoice.paid",
						tags: ["Webhook Events"],
					},
				},
			},
		});

		expect(model.groups.map((group) => group.name)).toEqual([
			"Webhooks",
			"Webhook Events",
		]);
		expect(model.byId["webhook-invoice-paid"]).toMatchObject({
			kind: "webhook",
			path: "invoice.paid",
			method: "post",
			title: "invoice.paid",
		});
		expect(model.endpointCount).toBe(1);
		expect(model.webhookCount).toBe(1);
	});

	it("keeps a document without webhooks to its endpoints", () => {
		const model = buildReferenceModel(base);

		expect(model.groups.map((group) => group.name)).toEqual(["Webhooks"]);
		expect(model.webhookCount).toBe(0);
		expect(
			model.operations.every((operation) => operation.kind === "endpoint"),
		).toBe(true);
	});
});
