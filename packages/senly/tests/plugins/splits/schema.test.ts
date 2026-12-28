import { buildSchema, generateSQL } from "@senly/schema/engine";
import { describe, expect, it } from "vitest";

import { senlyTables } from "@/core/db/schema";
import { pluginSchemasToSchemaPlugins } from "@/core/plugins/schema-bridge";
import { splitsErrors } from "@/core/plugins/splits/errors";
import { splitsEvents } from "@/core/plugins/splits/events";
import { splitsTables } from "@/core/plugins/splits/schema";
import {
	resolveSplitsOptions,
	SPLIT_ERROR_CODES,
} from "@/core/plugins/splits/types";

describe("splits schema, options, errors, and events", () => {
	it("generates portable PostgreSQL and MySQL DDL for all split tables", () => {
		const plugins = pluginSchemasToSchemaPlugins([
			{ id: "splits", schema: { tables: splitsTables } },
		]);
		const schema = buildSchema({ tables: senlyTables, plugins });

		const guarded = schema.tables
			.filter(
				(t) =>
					t.name.startsWith("split_") &&
					t.foreignKeys.some(
						(k) =>
							k.references.table === "currencies" &&
							k.columns[0]?.name === "currency",
					),
			)
			.map((t) => t.name)
			.sort();
		expect(guarded).toEqual([
			"split_ledger_entries",
			"split_payouts",
			"split_refund_receipts",
			"split_rules",
		]);
		for (const dialect of ["postgres", "mysql"] as const) {
			const { sql } = generateSQL({ dialect, schema });
			const joined = sql.join("\n");
			expect(joined).toContain("split_recipients");
			expect(joined).toContain("split_rules");
			expect(joined).toContain("split_ledger_entries");
			expect(joined).toContain("split_payouts");
			expect(joined).toContain("explicit_amount");
			expect(joined).toContain("split_refund_receipts");
			expect(joined).toContain("split_outbox");
		}
	});

	it("exposes every declared SPLIT_ERROR_CODES entry as a SenlyPluginError", () => {
		const codes = Object.values(splitsErrors).map((factory) => factory().code);
		expect(codes.sort()).toEqual([...SPLIT_ERROR_CODES].sort());
	});

	it("declares all seven split webhook events with webhook: true", () => {
		const names = Object.values(splitsEvents).map((event) => ({
			name: event.name,
			webhook: event.webhook,
		}));
		expect(names).toEqual([
			{ name: "split.allocated", webhook: true },
			{ name: "split.payout.created", webhook: true },
			{ name: "split.payout.succeeded", webhook: true },
			{ name: "split.payout.failed", webhook: true },
			{ name: "split.payout.review_required", webhook: true },
			{ name: "split.refund_offset", webhook: true },
			{ name: "split.balance_negative", webhook: true },
		]);
	});

	it("resolves defaults and rejects minimumPayout below KES 10 (1000 minor units) or duplicate currencies", () => {
		const defaults = resolveSplitsOptions();
		expect(defaults).toEqual({
			defaultMode: "instant",
			defaultBase: "pre_tax",
			defaultRefundPolicy: "carry_negative",
			defaultReleaseDelayHours: 0,
			minimumPayout: [{ amount: 1000, currency: "KES" }],
			maxAmount: [],
			dailyLimit: [],
			payoutFee: [{ amount: 0, currency: "KES" }],
		});

		expect(() =>
			resolveSplitsOptions({
				minimumPayout: [{ amount: 900, currency: "KES" }],
			}),
		).toThrow();
		expect(() =>
			resolveSplitsOptions({
				maxAmount: [
					{ amount: 10_000, currency: "KES" },
					{ amount: 20_000, currency: "KES" },
				],
			}),
		).toThrow();
		expect(() =>
			resolveSplitsOptions({ defaultReleaseDelayHours: -1 }),
		).toThrow();
		expect(() => resolveSplitsOptions({ minimumPayout: [] })).toThrow();
		expect(() =>
			resolveSplitsOptions({
				minimumPayout: [{ amount: 500, currency: "USD" }],
			}),
		).toThrow();
		expect(() =>
			resolveSplitsOptions({
				maxAmount: [{ amount: 1000, currency: "USD" }],
			}),
		).toThrow();
	});
});
