import {
	afterAll,
	beforeAll,
	beforeEach,
	describe,
	expect,
	test,
} from "vitest";

import { stripPrefix } from "@/core/db/utils";
import {
	isUniqueConstraintViolation,
	violatesConstraint,
} from "@/core/idempotency";
import type { TestDatabase } from "@/test-support/pg-harness";
import {
	createTestDatabase,
	integrationUnavailableReason,
} from "@/test-support/pg-harness";

const skip = integrationUnavailableReason();

const caught = async <T>(run: () => Promise<T>): Promise<Error> => {
	try {
		await run();
	} catch (error) {
		if (error instanceof Error) return error;
		throw new Error(`expected an Error, got ${String(error)}`);
	}
	throw new Error("expected the write to fail");
};

describe("violatesConstraint on driver error shapes", () => {
	test("mysql2 duplicate entry names the key with a table prefix", () => {
		const error = Object.assign(
			new Error(
				"Duplicate entry 'cus_1-2026' for key 'invoices.invoices_subscription_period_idx'",
			),
			{ code: "ER_DUP_ENTRY", errno: 1062 },
		);
		const wrapped = new Error("Failed query: insert into `invoices`", {
			cause: error,
		});

		expect(
			violatesConstraint(wrapped, "invoices_subscription_period_idx"),
		).toBe(true);
		expect(violatesConstraint(wrapped, "invoices_number_idx")).toBe(false);
	});

	test("PGlite database errors carry the constraint field under the Drizzle wrapper", () => {
		const error = Object.assign(
			new Error(
				'duplicate key value violates unique constraint "refunds_in_flight_idx"',
			),
			{ code: "23505", constraint: "refunds_in_flight_idx" },
		);
		const wrapped = new Error('Failed query: insert into "refunds"', {
			cause: error,
		});

		expect(violatesConstraint(wrapped, "refunds_in_flight_idx")).toBe(true);
		expect(violatesConstraint(wrapped, "refunds_idempotency_key_idx")).toBe(
			false,
		);
	});
});

describe.skipIf(skip !== null)(
	"violatesConstraint on Drizzle errors (real PostgreSQL)",
	() => {
		let kit: TestDatabase;

		beforeAll(async () => {
			kit = await createTestDatabase();
		}, 120_000);

		afterAll(async () => {
			await kit?.teardown();
		});

		beforeEach(async () => {
			await kit.reset();
		});

		test("finds a unique constraint name that only the driver cause carries", async () => {
			await kit.internalAdapter.createCustomer({
				email: "wanjiru@example.com",
				first_name: "Wanjiru",
				phone_number: "+254700000001",
			});
			const error = await caught(() =>
				kit.internalAdapter.createCustomer({
					email: "wanjiru.k@example.com",
					first_name: "Wanjiru",
					phone_number: "+254700000001",
				}),
			);

			expect(error.message).not.toContain("customer_phone_number_idx");
			expect(isUniqueConstraintViolation(error)).toBe(true);
			expect(violatesConstraint(error, "customer_phone_number_idx")).toBe(true);
			expect(violatesConstraint(error, "customers_pkey")).toBe(false);
		});

		test("finds a foreign key constraint name that only the driver cause carries", async () => {
			const customer = await kit.internalAdapter.createCustomer({
				email: "otieno@example.com",
				first_name: "Otieno",
				phone_number: "+254700000003",
			});
			await kit.pool.query(
				"insert into invoices (currency, id, number, customer_id, updated_at) values ('KES', gen_random_uuid(), 'INV-FK-1', $1, now())",
				[stripPrefix(customer.id)],
			);
			const error = await caught(() =>
				kit.adapter.delete({
					model: "customers",
					where: [{ field: "id", value: stripPrefix(customer.id) }],
				}),
			);

			expect(error.message).not.toContain(
				"invoices_customer_id_customers_id_fk_0",
			);
			expect(
				violatesConstraint(error, "invoices_customer_id_customers_id_fk_0"),
			).toBe(true);
			expect(isUniqueConstraintViolation(error)).toBe(false);
		});
	},
);
