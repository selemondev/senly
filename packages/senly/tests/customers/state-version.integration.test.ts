import {
	afterAll,
	beforeAll,
	beforeEach,
	describe,
	expect,
	test,
} from "vitest";

import { stripPrefix } from "@/core/db/utils";
import type { TestDatabase } from "@/test-support/pg-harness";
import {
	createTestDatabase,
	integrationUnavailableReason,
} from "@/test-support/pg-harness";

const skip = integrationUnavailableReason();

describe.skipIf(skip !== null)(
	"customers.state_version (real PostgreSQL)",
	() => {
		let kit: TestDatabase;
		let seq = 0;

		beforeAll(async () => {
			kit = await createTestDatabase();
		}, 120_000);

		afterAll(async () => {
			await kit?.teardown();
		});

		beforeEach(async () => {
			await kit.reset();
		});

		type CustomerSeedInput = {
			email: string;
			first_name: string;
			external_id?: string;
		};
		const seedCustomer = (externalId?: string) => {
			seq += 1;
			const input: CustomerSeedInput = {
				email: `state-${Date.now()}-${seq}@example.com`,
				first_name: "Wanjiru",
			};
			if (externalId) input.external_id = externalId;
			return kit.internalAdapter.createCustomer(input);
		};

		test("bump returns 1 then 2", async () => {
			const customer = await seedCustomer();

			expect(
				await kit.internalAdapter.findCustomerStateVersion(customer.id),
			).toBe(0);
			expect(
				await kit.internalAdapter.bumpCustomerStateVersion(customer.id),
			).toBe(1);
			expect(
				await kit.internalAdapter.bumpCustomerStateVersion(customer.id),
			).toBe(2);
			expect(
				await kit.internalAdapter.findCustomerStateVersion(customer.id),
			).toBe(2);
		});

		test("bump leaves customers.updated_at unchanged", async () => {
			const customer = await seedCustomer();
			const updatedAt = async () =>
				(
					await kit.pool.query<{ updated_at: Date }>(
						`select "updated_at" from "customers" where "id" = $1`,
						[stripPrefix(customer.id)],
					)
				).rows[0]?.updated_at.getTime();
			const before = await updatedAt();

			await kit.internalAdapter.bumpCustomerStateVersion(customer.id);

			expect(await updatedAt()).toBe(before);
		});

		test("bump on a deleted customer throws CUSTOMER_NOT_FOUND", async () => {
			const customer = await seedCustomer();
			await kit.internalAdapter.deleteCustomer(customer.id);

			await expect(
				kit.internalAdapter.bumpCustomerStateVersion(customer.id),
			).rejects.toMatchObject({
				errorCode: "CUSTOMER_NOT_FOUND",
				statusCode: 404,
			});
			expect(
				await kit.internalAdapter.findCustomerStateVersion(customer.id),
			).toBeNull();
		});

		test("customer responses never include state_version", async () => {
			const customer = await seedCustomer();
			await kit.internalAdapter.bumpCustomerStateVersion(customer.id);

			const found = await kit.internalAdapter.findCustomerById(customer.id);

			expect(found).not.toBeNull();
			expect(found).not.toHaveProperty("state_version");
			expect(customer).not.toHaveProperty("state_version");
		});

		test('findCustomerByExternalId finds "auth0|123" and ignores deleted customers', async () => {
			const deleted = await seedCustomer("auth0|123");
			await kit.internalAdapter.deleteCustomer(deleted.id);

			expect(
				await kit.internalAdapter.findCustomerByExternalId("auth0|123"),
			).toBeNull();

			const live = await seedCustomer("auth0|123");
			const found =
				await kit.internalAdapter.findCustomerByExternalId("auth0|123");

			expect(found?.id).toBe(live.id);
			expect(found?.external_id).toBe("auth0|123");
		});
	},
);
