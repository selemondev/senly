import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { getAdapterOperations } from "@/core/db/hooks";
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

	beforeAll(async () => {
		database = await createTestDatabase();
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
			"select payment_provider from payment_intents",
		);
		return rows.map((row) => row.payment_provider);
	};

	it("stores a catalogue provider id as written", async () => {
		await getAdapterOperations(database.adapter).create("payment_intents", {
			currency: "KES",
			customer_id: CUSTOMER,
			amount: 1_000,
			phone_number: "254700000000",
			payment_provider: "DARAJA",
		});

		expect(await storedProviders()).toEqual(["DARAJA"]);
	});

	it("refuses to create a row for a provider outside the catalogue", async () => {
		await expect(
			getAdapterOperations(database.adapter).create("payment_intents", {
				currency: "KES",
				customer_id: CUSTOMER,
				amount: 1_000,
				phone_number: "254700000000",
				payment_provider: "STRIPE",
			}),
		).rejects.toMatchObject(refusal);

		expect(await storedProviders()).toEqual([]);
	});

	it("refuses to move a row to a provider outside the catalogue", async () => {
		const ops = getAdapterOperations(database.adapter);
		const intent = await ops.create("payment_intents", {
			currency: "KES",
			customer_id: CUSTOMER,
			amount: 1_000,
			phone_number: "254700000000",
			payment_provider: "DARAJA",
		});

		await expect(
			ops.update("payment_intents", [{ field: "id", value: intent.id }], {
				payment_provider: "STRIPE",
			}),
		).rejects.toMatchObject(refusal);

		expect(await storedProviders()).toEqual(["DARAJA"]);
	});
});
