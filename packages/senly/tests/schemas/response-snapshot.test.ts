import { EventsEnum } from "@senly/shared";
import { describe, expect, it } from "vitest";

import type { RegisteredSchemaVersion } from "@/core/schemas/registry";
import { SCHEMA_VERSION_REGISTRY } from "@/core/schemas/registry";
import {
	describeBreakingChanges,
	findBreakingChanges,
	type JsonValue,
	readResponseSnapshot,
	type ResponseSnapshot,
	snapshotResponseSchemas,
} from "@/core/schemas/response-snapshot";

// SAFETY: SCHEMA_VERSION_REGISTRY keys are the RegisteredSchemaVersion union.
const registeredVersions = Object.keys(
	SCHEMA_VERSION_REGISTRY,
) as RegisteredSchemaVersion[];

type JsonObject = { [key: string]: JsonValue };

const isJsonObject = (value: JsonValue | undefined): value is JsonObject =>
	value instanceof Object && !Array.isArray(value);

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

	it.each(registeredVersions)(
		"%s describes the data of every event type",
		(version) => {
			const events = snapshotResponseSchemas(version).eventDataResponseSchema;
			const described =
				isJsonObject(events) && isJsonObject(events.properties)
					? Object.keys(events.properties)
					: [];
			expect(
				Object.values(EventsEnum).filter((type) => !described.includes(type)),
			).toEqual([]);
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
				"2026-11-26",
				findBreakingChanges(before, invoice({ status }, ["status"])),
			),
		).toEqual(["2026-11-26 invoiceResponseSchema.amount_paid: field removed"]);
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

	it("refuses a changed or added pattern and accepts an unchanged one", () => {
		const customer = (id: JsonValue, email: JsonValue): ResponseSnapshot => ({
			customerResponseSchema: {
				type: "object",
				properties: { id, email },
				required: ["id", "email"],
			},
		});
		const nullableEmail = (format: string): JsonValue => ({
			anyOf: [{ type: "string", format }, { type: "null" }],
		});
		const id = { type: "string", pattern: "^cus_" };
		const original = customer(id, nullableEmail("email"));
		expect(
			describeBreakingChanges(
				"2026-11-26",
				findBreakingChanges(
					original,
					customer(
						{ type: "string", pattern: "^cust_" },
						nullableEmail("email"),
					),
				),
			),
		).toEqual([
			"2026-11-26 customerResponseSchema.id: pattern changed from ^cus_ to ^cust_",
		]);
		expect(
			findBreakingChanges(
				customer({ type: "string" }, nullableEmail("email")),
				original,
			).map((change) => `${change.path}: ${change.change}`),
		).toEqual(["id: pattern changed from none to ^cus_"]);
		expect(
			findBreakingChanges(original, customer(id, nullableEmail("uri"))).map(
				(change) => `${change.path}: ${change.change}`,
			),
		).toEqual(["email: format changed from email to uri"]);
		expect(
			findBreakingChanges(original, customer(id, nullableEmail("email"))),
		).toEqual([]);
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
				"2026-11-26",
				findBreakingChanges(
					lines({ amount: { type: "integer" }, price_id: { type: "string" } }),
					lines({ amount: { type: "integer" } }),
				),
			),
		).toEqual([
			"2026-11-26 invoiceResponseSchema.lines[].price_id: field removed",
		]);
	});

	it("compares each branch of a union by its type tag", () => {
		const threshold = (unit: string, value: ResponseSnapshot) => ({
			type: "object",
			properties: { type: { type: "string", const: unit }, ...value },
			required: ["type", ...Object.keys(value)],
		});
		const alerts = (percent: ResponseSnapshot): ResponseSnapshot => ({
			usageAlertResponseSchema: {
				type: "object",
				properties: {
					thresholds: {
						type: "array",
						items: {
							oneOf: [
								threshold("PERCENT", percent),
								threshold("UNITS", { value: { type: "integer" } }),
							],
						},
					},
				},
				required: ["thresholds"],
			},
		});
		expect(
			describeBreakingChanges(
				"2026-11-26",
				findBreakingChanges(alerts({ value: { type: "number" } }), alerts({})),
			),
		).toEqual([
			'2026-11-26 usageAlertResponseSchema.thresholds[]<type="PERCENT">.value: field removed',
		]);
	});

	it("follows fields inside a nullable object and inside record values", () => {
		const refund = (reference: ResponseSnapshot): ResponseSnapshot =>
			invoice(
				{
					refund: {
						anyOf: [
							{ type: "object", properties: reference, required: [] },
							{ type: "null" },
						],
					},
					external_references: {
						type: "object",
						additionalProperties: {
							type: "object",
							properties: reference,
							required: [],
						},
					},
				},
				["refund", "external_references"],
			);
		expect(
			findBreakingChanges(refund({ id: { type: "string" } }), refund({})).map(
				(change) => `${change.path}: ${change.change}`,
			),
		).toEqual([
			"refund.id: field removed",
			"external_references.*.id: field removed",
		]);
	});

	it("refuses a removed response schema, an untyped field and an enum that becomes free text", () => {
		expect(
			findBreakingChanges(
				{
					...before,
					payoutResponseSchema: { type: "object", properties: {} },
				},
				invoice({ amount_paid: {}, status: { type: "string" } }, [
					"amount_paid",
					"status",
				]),
			).map((change) => `${change.schema}.${change.path}: ${change.change}`),
		).toEqual([
			"invoiceResponseSchema.amount_paid: type changed from integer to any value",
			"invoiceResponseSchema.status: enum is no longer limited to its values",
			"payoutResponseSchema.: response schema removed",
		]);
	});

	it("accepts narrowing a number to an integer and free text to one value", () => {
		expect(
			findBreakingChanges(
				invoice(
					{ amount_paid: { type: "number" }, status: { type: "string" } },
					["amount_paid", "status"],
				),
				invoice(
					{
						amount_paid: { type: "integer" },
						status: { type: "string", const: "paid" },
					},
					["amount_paid", "status"],
				),
			),
		).toEqual([]);
	});
});

describe("snapshotResponseSchemas", () => {
	it("keeps a response field named description and covers the customer state response", () => {
		const snapshot = snapshotResponseSchemas("2026-11-26");
		const product = snapshot.productResponseSchema;
		expect({
			productDescription:
				isJsonObject(product) &&
				isJsonObject(product.properties) &&
				"description" in product.properties,
			customerState: "customerStateSchema" in snapshot,
		}).toEqual({ productDescription: true, customerState: true });
	});
});
