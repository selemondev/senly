import { buildSchema, generateSQL } from "@senly/schema/engine";
import { describe, expect, it } from "vitest";

import { senlyTables } from "@/core/db/schema";
import {
	betterAuth,
	cloudflare,
	discord,
	github,
	slack,
	splits,
	TELEGRAM_ERROR_CODES,
	telegram,
	WHATSAPP_ERROR_CODES,
	whatsapp,
} from "@/core/plugins/builtin";
import { collectPluginGraph } from "@/core/plugins/collect";
import { pluginSchemasToSchemaPlugins } from "@/core/plugins/schema-bridge";
import { validatePluginGraph } from "@/core/plugins/validate";

describe("builtin plugins barrel", () => {
	it("exposes every plugin as a factory function", () => {
		for (const factory of [
			betterAuth,
			cloudflare,
			discord,
			github,
			slack,
			splits,
			telegram,
			whatsapp,
		]) {
			expect(factory).toBeInstanceOf(Function);
		}
	});

	it("builds a cloudflare tunnel plugin instance", () => {
		const plugin = cloudflare({});
		expect(plugin.id).toBe("tunnel");
		expect(plugin.init).toBeInstanceOf(Function);
		expect(plugin.endpoints).toBeInstanceOf(Function);
	});

	it("builds a splits plugin instance", () => {
		const plugin = splits();
		expect(plugin.id).toBe("splits");
		expect(plugin.version).toBe("1.0.0");
		expect(plugin.endpoints).toBeInstanceOf(Function);
		expect(plugin.jobs).toBeInstanceOf(Function);
		expect(plugin.hooks?.onPaymentSucceeded).toBeInstanceOf(Function);
		expect(plugin.hooks?.onRefundSucceeded).toBeInstanceOf(Function);
	});

	it("builds whatsapp and telegram plugin instances and validates them together with splits", () => {
		const wa = whatsapp();
		const tg = telegram();
		const sp = splits();

		expect(wa.id).toBe("whatsapp");
		expect(wa.namespace).toBe("whatsapp");
		expect(WHATSAPP_ERROR_CODES.length).toBe(10);
		expect(wa.hooks?.onInvoiceFinalized).toBeInstanceOf(Function);
		expect(wa.hooks?.onInvoicePaid).toBeInstanceOf(Function);
		expect(wa.hooks?.onInvoiceVoided).toBeInstanceOf(Function);
		expect(wa.hooks?.onRefundSucceeded).toBeInstanceOf(Function);

		expect(tg.id).toBe("telegram");
		expect(tg.namespace).toBe("telegram");
		expect(TELEGRAM_ERROR_CODES).toHaveLength(11);
		expect(TELEGRAM_ERROR_CODES).toContain("TELEGRAM_GRANT_INACTIVE");
		expect(tg.hooks?.onBenefitGranted).toBeInstanceOf(Function);
		expect(tg.hooks?.onBenefitRevoked).toBeInstanceOf(Function);

		const graph = collectPluginGraph([sp, wa, tg]);
		expect(() =>
			validatePluginGraph(
				graph,
				new Set(["customers", "invoices", "payments", "benefits"]),
			),
		).not.toThrow();

		const schemaPlugins = pluginSchemasToSchemaPlugins([sp, wa, tg]);
		const schema = buildSchema({ tables: senlyTables, plugins: schemaPlugins });
		for (const dialect of ["postgres", "mysql"] as const) {
			const { sql } = generateSQL({ dialect, schema });
			const joined = sql.join("\n");
			expect(joined).toContain("whatsapp_customer_links");
			expect(joined).toContain("telegram_channel_grants");
			expect(joined).toContain("split_recipients");
		}
	});
});
