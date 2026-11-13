import { describe, expect, it } from "vitest";

import { stripDataIds, stripWhereIds } from "@/core/db/utils";

const UUID = "0198a3f0-7c2e-7b1a-9d4e-5f6a7b8c9d0e";

describe("stripDataIds", () => {
	it("keeps the prefix on a string column that holds caller text", () => {
		const data = { external_id: `cus_${UUID}`, email: "a@example.com" };
		expect(stripDataIds("customers", data)).toEqual(data);
	});

	it("strips the prefix from the primary key and from uuid foreign keys", () => {
		expect(
			stripDataIds("subscriptions", {
				id: `sub_${UUID}`,
				customer_id: `cus_${UUID}`,
			}),
		).toEqual({ id: UUID, customer_id: UUID });
	});

	it("strips the prefix from numeric invoice line item ids and their references", () => {
		expect(stripDataIds("invoice_line_items", { id: "il_12" })).toEqual({
			id: "12",
		});
	});

	it("strips the text columns that hold Senly ids", () => {
		expect(
			stripDataIds("events", {
				object_id: `in_${UUID}`,
				request_id: `in_${UUID}`,
			}),
		).toEqual({ object_id: UUID, request_id: `in_${UUID}` });
		expect(stripDataIds("audit_logs", { object_id: `cus_${UUID}` })).toEqual({
			object_id: UUID,
		});
		expect(stripDataIds("ledger_entries", { source_id: `pi_${UUID}` })).toEqual(
			{ source_id: UUID },
		);
	});

	it("strips the payment method id held in a customers text column", () => {
		expect(
			stripDataIds("customers", { payment_method_id: `pm_${UUID}` }),
		).toEqual({ payment_method_id: UUID });
	});

	it("falls back to the *_id rule for models outside the canonical schema", () => {
		expect(
			stripDataIds("plugin_table", {
				id: `cus_${UUID}`,
				owner_id: `cus_${UUID}`,
				label: `cus_${UUID}`,
			}),
		).toEqual({ id: UUID, owner_id: UUID, label: `cus_${UUID}` });
	});
});

describe("stripWhereIds", () => {
	it("strips filters on the text columns that hold Senly ids", () => {
		expect(
			stripWhereIds("events", [
				{ field: "object_id", value: `in_${UUID}`, operator: "eq" },
			]),
		).toEqual([{ field: "object_id", value: UUID, operator: "eq" }]);
	});

	it("strips id and foreign key filters and keeps string column filters", () => {
		expect(
			stripWhereIds("customers", [
				{ field: "id", value: `cus_${UUID}`, operator: "eq" },
				{ field: "external_id", value: `cus_${UUID}`, operator: "eq" },
				{ field: "test_clock_id", value: [`clock_${UUID}`], operator: "in" },
			]),
		).toEqual([
			{ field: "id", value: UUID, operator: "eq" },
			{ field: "external_id", value: `cus_${UUID}`, operator: "eq" },
			{ field: "test_clock_id", value: [UUID], operator: "in" },
		]);
	});

	it("keeps an empty in-list empty", () => {
		expect(
			stripWhereIds("customers", [{ field: "id", value: [], operator: "in" }]),
		).toEqual([{ field: "id", value: [], operator: "in" }]);
	});

	it("strips *_id filters on a model outside the canonical schema", () => {
		expect(
			stripWhereIds("plugin_widgets", [
				{ field: "owner_id", value: `cus_${UUID}`, operator: "eq" },
			]),
		).toEqual([{ field: "owner_id", value: UUID, operator: "eq" }]);
	});
});
