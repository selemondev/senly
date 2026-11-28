import { Currency, Price, Product } from "@senly/shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { describeProviders } from "@/core/providers/catalog";
import { DARAJA_PROVIDER_ID } from "@/core/providers/daraja/provider-id";
import { EVM_PROVIDER_ID } from "@/core/providers/stablecoins/evm/settings";
import { EVM_LOCAL_NETWORK_ID as LOCAL_NETWORK_ID } from "@/core/providers/stablecoins/registry";
import type { BuyerPaymentOption } from "@/core/schemas";
import type { JsonValue } from "@/core/utils/metadata";
import type { TestDatabase } from "@/test-support/pg-harness";
import { createTestDatabase } from "@/test-support/pg-harness";
import type { TestClockApp } from "@/test-support/test-clock-harness";
import {
	createTestClockApp,
	testClockUnavailable,
} from "@/test-support/test-clock-harness";

const skip = testClockUnavailable();
const START = new Date("2030-01-01T00:00:00Z");
const RECEIVING_ADDRESS = "0x8ba1f109551bD432803012645Ac136ddd64DBA72";

const SLUG_VARIABLES = [
	...new Set(
		describeProviders().flatMap((provider) =>
			provider.networks.flatMap((network) =>
				network.variables.filter((name) => name.startsWith("SENLY_")),
			),
		),
	),
];

const UNSET: Record<string, undefined> = Object.fromEntries(
	SLUG_VARIABLES.map((name) => [name, undefined]),
);

const LOCAL_CHAIN_SET = {
	...UNSET,
	SENLY_EVM_LOCAL_ADDRESS: RECEIVING_ADDRESS,
	SENLY_EVM_LOCAL_RPC_URLS: "http://127.0.0.1:8545",
};

const MPESA_ONLY_KES: BuyerPaymentOption[] = [
	{
		type: "mobile_money",
		currency: Currency.KES,
		networks: [{ id: "mpesa", name: "M-PESA", pay_with_reference: true }],
	},
];

type Session = {
	id: string;
	currency: string;
	alternate_currencies: string[];
	public_token: string;
};

type PaymentOptions = {
	object: "payment_options";
	currency: string;
	amount_subtotal: number;
	amount_discount: number;
	amount_tax: number;
	amount_total: number;
	line_items: Array<{
		description: string;
		quantity: number;
		unit_amount: number;
		amount: number;
	}>;
	options: BuyerPaymentOption[];
};

type SchemaColumn = {
	table_name: string;
	column_name: string;
	data_type: string;
	is_nullable: string;
};

describe.skipIf(skip !== null)(
	"unsetting every SENLY_<SLUG>_* variable on a running instance",
	() => {
		let database: TestDatabase;
		let app: TestClockApp;
		let seq = 0;

		const readSchema = async () => {
			const columns = await database.pool.query<SchemaColumn>(
				`select table_name, column_name, data_type, is_nullable
				   from information_schema.columns
				  where table_schema = current_schema()
				  order by table_name, column_name`,
			);
			const indexes = await database.pool.query<{ indexdef: string }>(
				`select indexdef from pg_indexes
				  where schemaname = current_schema()
				  order by indexname`,
			);
			const migrations = await database.pool.query<{ id: string }>(
				"select id::text as id from senly_migrations order by id",
			);
			return {
				columns: columns.rows,
				indexes: indexes.rows.map((row) => row.indexdef),
				migrations: migrations.rows.map((row) => row.id),
			};
		};

		const created = async <T extends { id: string }>(
			path: string,
			body: JsonValue,
		): Promise<T> => {
			const res = await app.request<T>("POST", path, body);
			expect(
				[200, 201],
				`${path}: ${res.status} ${JSON.stringify(res.json)}`,
			).toContain(res.status);
			return res.json;
		};

		const openSession = async (usdAmount: number | null) => {
			seq += 1;
			const clock = await app.clock(`slug variables ${seq}`, START);
			const customer = await app.customer(
				clock.id,
				`25471400${String(seq).padStart(4, "0")}`,
			);
			const product = await created<{ id: string }>("/products", {
				name: `Pro Plan ${seq}`,
				type: Product.SERVICE,
			});
			const price = await created<{ id: string }>("/prices", {
				product_id: product.id,
				currency: Currency.KES,
				unit_amount: 100_000,
				type: Price.ONE_TIME,
				...(usdAmount !== null && {
					currency_options: { USD: { unit_amount: usdAmount } },
				}),
			});
			return created<Session>("/checkout/sessions", {
				mode: "PAYMENT",
				customer_id: customer.id,
				line_items: [{ price_id: price.id, quantity: 1 }],
				success_url: "/thanks",
				cancel_url: "/cancel",
				checkout: { base_url: "https://shop.example.co.ke" },
			});
		};

		const paymentOptions = async (session: Session) => {
			const res = await app.request<PaymentOptions>(
				"GET",
				`/checkout/sessions/public/${session.public_token}/payment_options`,
			);
			expect(res.status, JSON.stringify(res.json)).toBe(200);
			return res.json;
		};

		beforeAll(async () => {
			database = await createTestDatabase();
			app = await createTestClockApp({
				binding: "pool",
				database,
				env: LOCAL_CHAIN_SET,
			});
		}, 120_000);

		afterAll(async () => {
			await app?.teardown();
			await database?.teardown();
		}, 120_000);

		it("shows a KES-only price the M-PESA-only KES checkout while a stablecoin network is active", async () => {
			expect(app.context.paymentRegistry.ids()).toContain(EVM_PROVIDER_ID);

			const session = await openSession(null);
			expect(session.currency).toBe(Currency.KES);
			expect(session.alternate_currencies).toEqual([]);

			const options = await paymentOptions(session);
			expect(options).toMatchObject({
				currency: Currency.KES,
				amount_subtotal: 100_000,
				amount_discount: 0,
				amount_total: 100_000,
			});
			expect(options.options).toEqual(MPESA_ONLY_KES);
		}, 120_000);

		it("returns to M-PESA-only checkout after a restart with every variable unset, with the schema and migrations unchanged", async () => {
			const liveOptions = () =>
				app.context.paymentRegistry.router().options({
					currency: Currency.KES,
					alternateCurrencies: [Currency.USD],
					testClock: false,
				});
			expect(
				liveOptions().filter((option) => option.type === "stablecoin"),
			).toEqual([
				expect.objectContaining({
					network: LOCAL_NETWORK_ID,
					currency: Currency.USD,
				}),
			]);

			const withUsd = await openSession(775);
			expect(withUsd.alternate_currencies).toEqual([Currency.USD]);
			const switched = await app.request<Session>(
				"POST",
				`/checkout/sessions/public/${withUsd.public_token}/currency`,
				{ currency: Currency.USD },
			);
			expect(switched.status, JSON.stringify(switched.json)).toBe(200);
			const pay = await app.request<{ payment_attempt: { id: string } }>(
				"POST",
				`/checkout/sessions/public/${withUsd.public_token}/pay`,
				{
					selection: {
						type: "stablecoin",
						network: LOCAL_NETWORK_ID,
						asset: "USDC",
						channel: "manual",
					},
				},
			);
			expect(pay.status, JSON.stringify(pay.json)).toBe(202);
			const attempts = await database.pool.query<{
				provider: string;
				network: string;
			}>("select provider, network from payment_attempts");
			expect(attempts.rows).toContainEqual({
				provider: EVM_PROVIDER_ID,
				network: LOCAL_NETWORK_ID,
			});

			const kesOnlyBefore = await paymentOptions(await openSession(null));
			const schemaBefore = await readSchema();

			await app.teardown();
			app = await createTestClockApp({ binding: "pool", database, env: UNSET });

			expect(app.context.paymentRegistry.ids()).toEqual([DARAJA_PROVIDER_ID]);
			expect(await readSchema()).toEqual(schemaBefore);
			expect(
				liveOptions().map(({ type, network, currency }) => ({
					type,
					network,
					currency,
				})),
			).toEqual([
				{ type: "mobile_money", network: "mpesa", currency: Currency.KES },
			]);

			const kesOnlyAfter = await paymentOptions(await openSession(null));
			expect(kesOnlyAfter.options).toEqual(MPESA_ONLY_KES);
			expect(kesOnlyAfter.options).toEqual(kesOnlyBefore.options);
		}, 180_000);
	},
);
