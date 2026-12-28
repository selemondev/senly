import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { getAdapterOperations } from "@/core/db/hooks";
import { DEFAULT_VERSION } from "@/core/utils/version";
import { databasePaymentRegistry } from "@/test-support/database-payment-registry";
import type { TestDatabase } from "@/test-support/pg-harness";
import {
	createTestDatabase,
	integrationUnavailableReason,
} from "@/test-support/pg-harness";

const describeIntegration = integrationUnavailableReason()
	? describe.skip
	: describe;

const CUSTOMER = "00000000-0000-4000-8000-000000000001";

const refusal = {
	errorCode: "PAYMENT_PROVIDER_NOT_SUPPORTED",
	statusCode: 400,
	message: "Provider STRIPE is not supported",
};

describeIntegration("provider ids on write", () => {
	let database: TestDatabase;
	const registry = databasePaymentRegistry();
	const operations = () => getAdapterOperations(database.adapter, registry);

	beforeAll(async () => {
		database = await createTestDatabase(DEFAULT_VERSION, registry);
	}, 120_000);

	afterAll(async () => {
		await database?.teardown();
	}, 120_000);

	beforeEach(async () => {
		await database.reset();
		await database.pool.query(
			`insert into customers (id, first_name, email, updated_at)
			 values ($1, 'Test', 'ada@example.com', now())`,
			[CUSTOMER],
		);
	}, 60_000);

	const storedProviders = async (): Promise<string[]> => {
		const { rows } = await database.pool.query<{ payment_provider: string }>(
			"select payment_provider from payment_methods",
		);
		return rows.map((row) => row.payment_provider);
	};

	it("stores a catalogue provider id as written", async () => {
		await operations().create("payment_methods", {
			customer_id: CUSTOMER,
			payer_type: "phone",
			payer_identifier: "254700000000",
			payment_provider: "DARAJA",
		});

		expect(await storedProviders()).toEqual(["DARAJA"]);
	});

	it("refuses to create a row for a provider outside the catalogue", async () => {
		await expect(
			operations().create("payment_methods", {
				customer_id: CUSTOMER,
				payer_type: "phone",
				payer_identifier: "254700000000",
				payment_provider: "STRIPE",
			}),
		).rejects.toMatchObject(refusal);

		expect(await storedProviders()).toEqual([]);
	});

	it("refuses to move a row to a provider outside the catalogue", async () => {
		const ops = operations();
		const method = await ops.create("payment_methods", {
			customer_id: CUSTOMER,
			payer_type: "phone",
			payer_identifier: "254700000000",
			payment_provider: "DARAJA",
		});

		await expect(
			ops.update("payment_methods", [{ field: "id", value: method.id }], {
				payment_provider: "STRIPE",
			}),
		).rejects.toMatchObject(refusal);

		expect(await storedProviders()).toEqual(["DARAJA"]);
	});
});
