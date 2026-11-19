import { describe, expect, it } from "vitest";

import type { RegisteredSchemaVersion } from "@/core/schemas/registry";
import { SCHEMA_VERSION_REGISTRY } from "@/core/schemas/registry";
import {
	describeBreakingChanges,
	findBreakingChanges,
	readResponseSnapshot,
	type ResponseSnapshot,
	snapshotResponseSchemas,
} from "@/core/schemas/response-snapshot";

const registeredVersions = Object.keys(
	SCHEMA_VERSION_REGISTRY,
) as RegisteredSchemaVersion[];

const invoice = (
	properties: ResponseSnapshot,
	required: string[],
): ResponseSnapshot => ({
	invoiceResponseSchema: { type: "object", properties, required },
});

const amountPaid = { type: "integer" };
const status = { type: "string", enum: ["draft", "open", "paid"] };

describe("response schema snapshots", () => {
	it.each(registeredVersions)(
		"%s keeps every response field of its committed snapshot",
		(version) => {
			const committed = readResponseSnapshot(version);
			expect(committed, `no snapshot for ${version}`).not.toBeNull();
			expect(
				describeBreakingChanges(
					version,
					findBreakingChanges(
						committed ?? {},
						snapshotResponseSchemas(version),
					),
				),
			).toEqual([]);
		},
	);

	it.each(registeredVersions)(
		"%s matches its committed snapshot; run `bun run schemas:snapshot` in packages/senly after adding a field",
		(version) => {
			expect(snapshotResponseSchemas(version)).toEqual(
				readResponseSnapshot(version),
			);
		},
	);
});

describe("findBreakingChanges", () => {
	const before = invoice({ amount_paid: amountPaid, status }, [
		"amount_paid",
		"status",
	]);

	it("names the version, schema and field of a removed field", () => {
		expect(
			describeBreakingChanges(
				"2026-08-27",
				findBreakingChanges(before, invoice({ status }, ["status"])),
			),
		).toEqual(["2026-08-27 invoiceResponseSchema.amount_paid: field removed"]);
	});

	it("refuses a field that changes from integer to string", () => {
		expect(
			findBreakingChanges(
				before,
				invoice({ amount_paid: { type: "string" }, status }, [
					"amount_paid",
					"status",
				]),
			),
		).toEqual([
			{
				schema: "invoiceResponseSchema",
				path: "amount_paid",
				change: "type changed from integer to string",
			},
		]);
	});

	it("refuses a field that becomes nullable or stops being always present", () => {
		expect(
			findBreakingChanges(
				before,
				invoice(
					{
						amount_paid: { anyOf: [amountPaid, { type: "null" }] },
						status,
					},
					["amount_paid"],
				),
			).map((change) => `${change.path}: ${change.change}`),
		).toEqual([
			"amount_paid: type changed from integer to integer | null",
			"status: field is no longer always present",
		]);
	});

	it("refuses a removed enum value and accepts an added one", () => {
		expect(
			findBreakingChanges(
				before,
				invoice(
					{
						amount_paid: amountPaid,
						status: { type: "string", enum: ["draft", "paid", "void"] },
					},
					["amount_paid", "status"],
				),
			).map((change) => change.change),
		).toEqual(['enum value removed: "open"']);
	});

	it("accepts an added optional field", () => {
		expect(
			findBreakingChanges(
				before,
				invoice(
					{
						amount_paid: amountPaid,
						status,
						amount_remaining: { type: "integer" },
					},
					["amount_paid", "status"],
				),
			),
		).toEqual([]);
	});

	it("follows fields inside arrays of objects", () => {
		const lines = (line: ResponseSnapshot): ResponseSnapshot =>
			invoice(
				{
					lines: { type: "array", items: { type: "object", properties: line } },
				},
				["lines"],
			);
		expect(
			describeBreakingChanges(
				"2026-08-27",
				findBreakingChanges(
					lines({ amount: { type: "integer" }, price_id: { type: "string" } }),
					lines({ amount: { type: "integer" } }),
				),
			),
		).toEqual([
			"2026-08-27 invoiceResponseSchema.lines[].price_id: field removed",
		]);
	});
});
