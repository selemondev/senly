import { describe, expect, it } from "vitest";
import * as z from "zod";

import { createEndpointTree, createPaymentEndpoint } from "@/core/api";
import { createPaymentMiddleware } from "@/core/api/middlewares/middleware";
import {
	collectPluginGraph,
	pluginIdToNamespace,
} from "@/core/plugins/collect";
import { defineSenlyErrors, SenlyPluginError } from "@/core/plugins/errors";
import { EndpointRegistry } from "@/core/plugins/registries";
import type { PluginNamespacesFromPlugins } from "@/core/plugins/types";
import { defineSenlyEvents, defineSenlyPlugin } from "@/core/plugins/types";
import { validatePluginGraph } from "@/core/plugins/validate";
import type { RateLimiters } from "@/core/types/redis";
import { partialFake } from "@/test-support/partial-fake";

const passthrough = createPaymentMiddleware(async () => ({}));
const rateLimiters = partialFake<RateLimiters>({
	read: passthrough,
	create: passthrough,
	update: passthrough,
	delete: passthrough,
});
describe("pluginIdToNamespace", () => {
	it("camelizes package-style ids", () => {
		expect(pluginIdToNamespace("better-auth")).toBe("betterAuth");
		expect(pluginIdToNamespace("@senly/xero")).toBe("xero");
		expect(pluginIdToNamespace("my_plugin.name")).toBe("myPluginName");
	});
});

describe("validatePluginGraph", () => {
	const table = (modelName: string) => ({ modelName });

	it("accepts a well-formed graph", () => {
		const graph = collectPluginGraph([
			defineSenlyPlugin({
				id: "better-auth",
				schema: { tables: { links: table("customer_auth_links") } },
				events: defineSenlyEvents({
					linked: { name: "better_auth.customer_linked", webhook: true },
				}),
			}),
		]);

		expect(() =>
			validatePluginGraph(graph, new Set(["customers"])),
		).not.toThrow();
	});

	it("reserves email and SMS for native alerts", () => {
		const usageAlert = () => {};
		for (const id of ["email", "sms"]) {
			const graph = collectPluginGraph([{ id, usageAlert }]);
			expect(() => validatePluginGraph(graph, new Set())).toThrow();
		}
		const valid = collectPluginGraph([{ id: "email" }, { id: "sms" }]);
		expect(() => validatePluginGraph(valid, new Set())).not.toThrow();
	});

	it("checks the storage limit only for plugin IDs recorded with deliveries", () => {
		const id = "x".repeat(256);
		const graph = collectPluginGraph([{ id, hooks: { onInvoicePaid() {} } }]);
		expect(() => validatePluginGraph(graph, new Set())).toThrow(/255/);
		const benefits = { onBenefitGranted() {}, onBenefitRevoked() {} };
		const recorded = collectPluginGraph([
			{ id, hooks: benefits, benefitHookDelivery: "event" },
		]);
		expect(() => validatePluginGraph(recorded, new Set())).toThrow(/255/);
		const alerts = collectPluginGraph([{ id, usageAlert() {} }]);
		expect(() => validatePluginGraph(alerts, new Set())).toThrow(/255/);
		const valid = collectPluginGraph([
			{ id, hooks: { ...benefits, onCustomerResolved() {} } },
			{ id: "x".repeat(255), usageAlert() {} },
		]);
		expect(() => validatePluginGraph(valid, new Set())).not.toThrow();
	});

	it("reports every diagnostic at once", () => {
		const graph = collectPluginGraph([
			defineSenlyPlugin({
				id: "one",
				schema: { tables: { customers: table("customers") } },
			}),
			defineSenlyPlugin({ id: "one" }),
			defineSenlyPlugin({ id: "Bad Id!" }),
		]);

		let message = "";
		try {
			validatePluginGraph(graph, new Set(["customers"]));
		} catch (error) {
			message = error instanceof Error ? error.message : String(error);
		}

		expect(message).toContain("4 error(s)");
		expect(message).toContain("conflicts with a core table");
		expect(message).toContain("Duplicate plugin id");
		expect(message).toContain("Invalid plugin id");
	});

	it("rejects reserved namespaces and cross-plugin event collisions", () => {
		const graph = collectPluginGraph([
			defineSenlyPlugin({ id: "customers" }),
			defineSenlyPlugin({
				id: "a",
				events: defineSenlyEvents({ e: { name: "shared.event" } }),
			}),
			defineSenlyPlugin({
				id: "b",
				events: defineSenlyEvents({ e: { name: "shared.event" } }),
			}),
		]);

		let message = "";
		try {
			validatePluginGraph(graph, new Set());
		} catch (error) {
			message = error instanceof Error ? error.message : String(error);
		}

		expect(message).toContain("Namespace 'customers' conflicts");
		expect(message).toContain("already belongs to plugin 'a'");
	});

	it("reserves every core endpoint namespace", () => {
		const namespaceKeys = Object.keys(createEndpointTree(rateLimiters));
		const graph = collectPluginGraph(
			namespaceKeys.map((namespace) =>
				defineSenlyPlugin({
					id: namespace.replace(
						/[A-Z]/g,
						(letter) => `-${letter.toLowerCase()}`,
					),
				}),
			),
		);

		let message = "";
		try {
			validatePluginGraph(graph, new Set());
		} catch (error) {
			message = error instanceof Error ? error.message : String(error);
		}

		for (const namespace of namespaceKeys) {
			expect(message).toContain(`Namespace '${namespace}' conflicts`);
		}
	});
});

describe("defineSenlyErrors", () => {
	it("produces plugin error factories with overrides", () => {
		const errors = defineSenlyErrors("xero", {
			invoiceNotSynced: {
				code: "XERO_INVOICE_NOT_SYNCED",
				message: "The invoice has not been synced to Xero.",
				statusCode: 404,
			},
		});

		const error = errors.invoiceNotSynced();
		expect(error).toBeInstanceOf(SenlyPluginError);
		expect(error.pluginId).toBe("xero");
		expect(error.code).toBe("XERO_INVOICE_NOT_SYNCED");
		expect(error.statusCode).toBe(404);

		const overridden = errors.invoiceNotSynced({ statusCode: 410 });
		expect(overridden.statusCode).toBe(410);
	});
});

describe("EndpointRegistry", () => {
	it("registers and requires plugin server endpoints by namespace", () => {
		const registry = new EndpointRegistry();
		const endpoints = { resolveCustomer: async () => ({ id: "cus_1" }) };

		registry.register("betterAuth", endpoints);

		expect(registry.has("betterAuth")).toBe(true);
		expect(registry.require<typeof endpoints>("betterAuth")).toBe(endpoints);
		expect(registry.get("missing")).toBeNull();
		expect(() => registry.register("betterAuth", endpoints)).toThrow(
			"already registered",
		);
		expect(() => registry.require("missing")).toThrow("missing");
	});
});

describe("SDK namespace inference", () => {
	it("maps plugins with endpoints to typed namespaces", () => {
		const plugin = defineSenlyPlugin({
			id: "better-auth",
			endpoints: () => ({
				getSession: createPaymentEndpoint(
					"/better-auth/session",
					{ method: "POST", body: z.object({ token: z.string() }) },
					async () => ({ subjectId: "sub_1" }),
				),
			}),
		});

		type Namespaces = PluginNamespacesFromPlugins<[typeof plugin]>;
		type Session = Awaited<ReturnType<Namespaces["betterAuth"]["getSession"]>>;

		const check: Session = { subjectId: "sub_1" };
		expect(check.subjectId).toBe("sub_1");

		const bare = defineSenlyPlugin({ id: "bare" });
		type BareNamespaces = PluginNamespacesFromPlugins<[typeof bare]>;
		const none: keyof BareNamespaces extends never ? true : false = true;
		expect(none).toBe(true);
	});
});
