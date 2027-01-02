import { ApiError } from "@senly/errors";
import {
	type Currency,
	parseCurrency,
	PayoutStatus,
	RefundStatus,
} from "@senly/shared";
import { uuidv7 } from "uuidv7";

import { runWithTransaction } from "@/core/context";
import { realClock } from "@/core/context/clock";
import {
	generateAccountReference,
	normalizeAccountReference,
} from "@/core/customer-balance/account-reference";
import type { AdapterContext } from "@/core/db/adapters/internal/adapter-context";
import { createTimestampPair } from "@/core/db/adapters/internal/adapter-shared";
import type {
	CustomerCreate,
	CustomerResponse,
} from "@/core/db/adapters/internal/adapter-types";
import {
	customerResponse,
	mapCustomerResponse,
} from "@/core/db/adapters/internal/responses/catalog";
import { getAdapterOperations } from "@/core/db/hooks";
import { addPrefix, stripPrefix } from "@/core/db/utils";
import type {
	CustomerDeleteResponse,
	CustomerListResponse,
	CustomerUpdate,
} from "@/core/schemas";
import type { AdapterList, InternalAdapter } from "@/core/types/context";
import type { Where } from "@/core/types/db/adapter";
import type { DbCustomer, DbCustomerInsert } from "@/core/types/db/schema/db";
import { exactInteger } from "@/core/utils/exact-integer";

import type { ListOrder } from "./pagination";

type CustomersMethodKeys =
	| "createCustomer"
	| "findCustomerById"
	| "findCustomerContactById"
	| "findCustomersByEmail"
	| "findCustomerByExternalId"
	| "findCustomerByAccountReference"
	| "lockCustomer"
	| "ensureInvoiceNumberSequence"
	| "bumpCustomerStateVersion"
	| "findCustomerStateVersion"
	| "findCustomerByPhone"
	| "updateCustomer"
	| "deleteCustomer"
	| "listCustomers"
	| "findCustomersByIds";

const activeCustomerById = (customerId: string): Where[] => [
	{ field: "id", value: customerId },
	{ field: "deleted", value: false },
];

export const createCustomersMethods = (
	ctx: AdapterContext,
): Pick<InternalAdapter, CustomersMethodKeys> => {
	const {
		adapter,
		admitTestClockCustomer,
		create,
		creditNoteNumbers,
		cursorPage,
		findAll,
		findMany,
		findOne,
		increment,
		invoiceNumbers,
		lockCustomer,
		update,
	} = ctx;

	const balancesOf = async (
		customerId: string,
	): Promise<Partial<Record<Currency, number>>> => {
		const rows = await findAll(
			"customer_balances",
			[{ field: "customer_id", value: customerId }],
			{ sortBy: { field: "currency", direction: "asc" } },
		);
		const balances: Partial<Record<Currency, number>> = {};
		for (const row of rows) {
			balances[parseCurrency(row.currency)] = exactInteger(row.balance);
		}
		return balances;
	};

	const balancesByCustomer = async (
		customerIds: readonly string[],
	): Promise<Map<string, Partial<Record<Currency, number>>>> => {
		const unique = [...new Set(customerIds)];
		if (unique.length === 0) return new Map();
		const rows = await findAll(
			"customer_balances",
			[{ field: "customer_id", value: unique, operator: "in" }],
			{ sortBy: { field: "currency", direction: "asc" } },
		);
		const map = new Map<string, Partial<Record<Currency, number>>>();
		for (const row of rows) {
			const entry = map.get(row.customer_id) ?? {};
			entry[parseCurrency(row.currency)] = exactInteger(row.balance);
			map.set(row.customer_id, entry);
		}
		return map;
	};

	const runningMode = ctx.options.runningPaymentMode;

	const withBalances = async (
		customer: Awaited<ReturnType<typeof findOne<"customers">>>,
	) =>
		customer
			? mapCustomerResponse(
					customer,
					await balancesOf(customer.id),
					runningMode,
				)
			: null;

	const withBalancesList = async (customers: readonly DbCustomer[]) => {
		const balances = await balancesByCustomer(
			customers.map((customer) => customer.id),
		);
		return customers.map((customer) =>
			customerResponse(
				customer,
				customer.payment_method_id ?? null,
				balances.get(customer.id) ?? {},
				runningMode,
			),
		);
	};

	return {
		createCustomer: async (
			customer: CustomerCreate,
		): Promise<CustomerResponse> => {
			const id = customer.id ?? uuidv7();
			const timestamps = createTimestampPair();
			const testClockId = customer.test_clock_id ?? null;

			const insert = async () => {
				const result = await create("customers", {
					id,
					email: customer.email.toLowerCase(),
					first_name: customer.first_name,
					last_name: customer.last_name,
					phone_number: customer.phone_number,
					external_id: customer.external_id ?? null,
					time_zone: customer.time_zone ?? null,
					// Trade-off: no retry on a collision, because 32^8 references make one a roughly one-in-a-trillion event per customer and a retry inside a failed Postgres transaction would need a savepoint.
					account_reference: generateAccountReference(),
					metadata: customer.metadata ?? {},
					test_clock_id: testClockId,
					...timestamps,
				});
				return customerResponse(result, null, {}, runningMode);
			};
			if (!testClockId) return insert();
			return runWithTransaction(adapter, async () => {
				await admitTestClockCustomer(testClockId);
				return insert();
			});
		},

		findCustomerById: async (
			customerId: string,
		): Promise<CustomerResponse | null> =>
			withBalances(await findOne("customers", activeCustomerById(customerId))),

		findCustomerContactById: async (customerId: string) => {
			const [customer] = await findMany(
				"customers",
				activeCustomerById(customerId),
				{
					limit: 1,
					select: ["email", "phone_number"],
				},
			);
			return customer
				? { email: customer.email, phone_number: customer.phone_number ?? null }
				: null;
		},

		findCustomersByEmail: async (email: string) =>
			withBalancesList(
				await findAll(
					"customers",
					[
						{ field: "email", value: email.trim().toLowerCase() },
						{ field: "deleted", value: false },
					],
					{ sortBy: { field: "created_at", direction: "asc" } },
				),
			),

		findCustomerByExternalId: async (externalId: string) =>
			withBalances(
				await findOne("customers", [
					{ field: "external_id", value: externalId },
					{ field: "deleted", value: false },
				]),
			),

		findCustomerByAccountReference: async (typed: string) => {
			const reference = normalizeAccountReference(typed);
			return reference === null
				? null
				: withBalances(
						await findOne("customers", [
							{ field: "account_reference", value: reference },
							{ field: "deleted", value: false },
						]),
					);
		},

		lockCustomer,

		ensureInvoiceNumberSequence: async () => {
			await invoiceNumbers.ensureSequence();
			await creditNoteNumbers.ensureSequence();
		},

		bumpCustomerStateVersion: async (customerId: string) => {
			const version = await increment(
				"customers",
				[
					{ field: "id", value: customerId },
					{ field: "deleted", value: false },
				],
				"state_version",
				1,
			);
			if (version === null) {
				throw new ApiError(
					`No customer found with id: '${customerId}'`,
					"CUSTOMER_NOT_FOUND",
					404,
				);
			}
			return version;
		},

		findCustomerStateVersion: async (customerId: string) => {
			const row = await findOne("customers", [
				{ field: "id", value: customerId },
				{ field: "deleted", value: false },
			]);
			return row ? row.state_version : null;
		},

		findCustomerByPhone: async (phoneNumber: string) =>
			withBalances(
				await findOne("customers", [
					{ field: "phone_number", value: phoneNumber },
					{ field: "deleted", value: false },
				]),
			),

		updateCustomer: async (
			customerId: string,
			data: CustomerUpdate,
		): Promise<CustomerResponse> => {
			const patch: Partial<DbCustomerInsert> = {};
			if (data.first_name !== undefined) patch.first_name = data.first_name;
			if (data.last_name !== undefined) patch.last_name = data.last_name;
			if (data.email !== undefined) patch.email = data.email.toLowerCase();
			if (data.phone_number !== undefined)
				patch.phone_number = data.phone_number;
			if (data.external_id !== undefined) patch.external_id = data.external_id;
			if (data.time_zone !== undefined) patch.time_zone = data.time_zone;
			if (data.metadata !== undefined) patch.metadata = data.metadata;

			return runWithTransaction(adapter, async () => {
				if (data.default_payment_method !== undefined) {
					const methodId = stripPrefix(data.default_payment_method);
					const method = await findOne("payment_methods", [
						{ field: "id", value: methodId },
						{ field: "customer_id", value: customerId },
						{ field: "deleted", value: false },
					]);
					if (!method) throw new Error("Payment method not found");

					patch.payment_method_id = methodId;

					await update(
						"payment_methods",
						[
							{ field: "customer_id", value: customerId },
							{ field: "is_default", value: true },
						],
						{ is_default: false },
					);
					await update("payment_methods", [{ field: "id", value: methodId }], {
						is_default: true,
					});
				}

				const response = await update(
					"customers",
					[{ field: "id", value: customerId }],
					patch,
				);
				if (!response) throw new Error("Customer not found");

				return customerResponse(
					response,
					response.payment_method_id ?? null,
					await balancesOf(response.id),
					runningMode,
				);
			});
		},

		deleteCustomer: async (
			customerId: string,
		): Promise<CustomerDeleteResponse> =>
			runWithTransaction(
				adapter,
				async () => {
					const live: Where[] = [
						{ field: "id", value: customerId },
						{ field: "deleted", value: false },
					];
					const locked = await update("customers", live, {
						updated_at: realClock.now(),
					});
					if (!locked) throw new Error("Customer not found");
					const positiveBalances = await findAll(
						"customer_balances",
						[
							{ field: "customer_id", value: customerId },
							{ field: "balance", value: 0, operator: "gt" },
						],
						{ sortBy: { field: "currency", direction: "asc" } },
					);
					const balances = positiveBalances.map((row) => ({
						amount: exactInteger(row.balance),
						currency: row.currency,
					}));
					const byCurrency = (rows: { key: string | number; sum: number }[]) =>
						rows
							.flatMap((row) =>
								row.sum > 0
									? [{ amount: row.sum, currency: String(row.key) }]
									: [],
							)
							.sort((a, b) => a.currency.localeCompare(b.currency));
					const inFlightRefunds = byCurrency(
						await getAdapterOperations(adapter).sumBy(
							"refunds",
							"currency",
							"amount",
							[
								{ field: "customer_id", value: customerId },
								{ field: "from_balance", value: true },
								{
									field: "status",
									value: [
										RefundStatus.PENDING,
										RefundStatus.PROCESSING,
										RefundStatus.FAILED,
									],
									operator: "in",
								},
							],
						),
					);
					const inFlightPayouts = byCurrency(
						await getAdapterOperations(adapter).sumBy(
							"payouts",
							"currency",
							"amount",
							[
								{ field: "customer_id", value: customerId },
								{ field: "from_balance", value: true },
								{
									field: "status",
									value: [PayoutStatus.PENDING, PayoutStatus.PROCESSING],
									operator: "in",
								},
							],
						),
					);
					if (
						balances.length > 0 ||
						inFlightRefunds.length > 0 ||
						inFlightPayouts.length > 0
					) {
						const customer = addPrefix("customers", customerId);
						const list = (amounts: { amount: number; currency: string }[]) =>
							amounts.map((a) => `${a.currency} ${a.amount}`).join(", ");
						throw new ApiError(
							balances.length > 0
								? `Customer '${customer}' holds a balance of ${list(balances)}; refund, pay out or debit it before deleting the customer.`
								: inFlightRefunds.length > 0
									? `Customer '${customer}' has ${list(inFlightRefunds)} of balance in refunds that have not succeeded; wait for them to succeed or cancel them before deleting the customer.`
									: `Customer '${customer}' has ${list(inFlightPayouts)} of balance in payouts that have not finished; wait for them to finish or cancel them before deleting the customer.`,
							"CUSTOMER_HAS_BALANCE",
							409,
							{
								balances,
								in_flight_refunds: inFlightRefunds,
								in_flight_payouts: inFlightPayouts,
							},
						);
					}
					// Soft-delete keeps restrict-FK financial rows intact; the partial uniques are `WHERE deleted = false`, so phone, email and external_id free up.
					const deleted = await update("customers", live, {
						deleted: true,
						deleted_at: realClock.now(),
					});
					if (!deleted) throw new Error("Customer not found");

					return {
						id: addPrefix("customers", customerId),
						object: "customer" as const,
						deleted: true as const,
					};
				},
				{ requireTransaction: true },
			),

		listCustomers: async (
			limit?: number,
			startingAfter?: string,
			endingBefore?: string,
			where?: {
				email?: string;
				phone_number?: string;
				external_id?: string;
				balance_gt?: number;
				currency?: Currency;
				test_clock_id?: string;
			},
			order?: ListOrder,
		): Promise<AdapterList<CustomerListResponse>> => {
			const filters: Where[] = [{ field: "deleted", value: false }];
			if (where?.email)
				filters.push({
					field: "email",
					value: where.email.trim().toLowerCase(),
				});
			if (where?.phone_number)
				filters.push({ field: "phone_number", value: where.phone_number });
			if (where?.external_id)
				filters.push({ field: "external_id", value: where.external_id });
			if (where?.balance_gt !== undefined) {
				filters.push({
					field: "id",
					operator: "in",
					value: {
						model: "customer_balances",
						field: "customer_id",
						where: [
							...(where.currency
								? [{ field: "currency", value: where.currency }]
								: []),
							{ field: "balance", value: where.balance_gt, operator: "gt" },
						],
					},
				});
			}
			if (where?.test_clock_id)
				filters.push({
					field: "test_clock_id",
					value: stripPrefix(where.test_clock_id),
				});
			const { rows: data, hasMore } = await cursorPage("customers", filters, {
				limit,
				startingAfter,
				endingBefore,
				order,
			});

			return {
				object: "list",
				data: await withBalancesList(data),
				has_more: hasMore,
			};
		},

		findCustomersByIds: async (ids: string[]): Promise<CustomerResponse[]> => {
			if (ids.length === 0) return [];

			const customers = await findAll("customers", [
				{ field: "id", operator: "in", value: ids },
			]);

			return withBalancesList(customers);
		},
	};
};
