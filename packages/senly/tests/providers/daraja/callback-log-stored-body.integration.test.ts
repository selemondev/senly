import { setDefaultTimeout } from "bun:test";
import { createHash, randomUUID } from "node:crypto";

import { ApiError, EndpointError } from "@senly/errors";
import { Currency, PaymentIntentStatus } from "@senly/shared";
import { APIError } from "better-call";
import {
	afterAll,
	afterEach,
	beforeAll,
	beforeEach,
	describe,
	expect,
	test,
	vi,
} from "vitest";

import { receiveDarajaCallback } from "@/core/api/routes/payment-intents/index";
import { receiveDarajaC2BConfirmation } from "@/core/api/routes/providers/daraja-c2b";
import { stripPrefix } from "@/core/db/utils";
import { recordStkAttemptPrompt } from "@/core/payments/attempts/attempt-rounds";
import { signCallbackToken } from "@/core/providers/daraja/callback-token";
import { createRuntimeEvents } from "@/core/runtime/events";
import type {
	PaymentContext,
	PaymentRequestContext,
} from "@/core/types/context";
import type { InternalQueues } from "@/core/types/queues.interface";
import { DEFAULT_VERSION } from "@/core/utils/version";
import { createPaybillRegistry } from "@/test-support/daraja";
import { stubDarajaCollectEnv } from "@/test-support/daraja-env";
import type { DirectEndpoint } from "@/test-support/direct-endpoint";
import { partialFake } from "@/test-support/partial-fake";
import type { TestDatabase } from "@/test-support/pg-harness";
import {
	createTestDatabase,
	integrationUnavailableReason,
} from "@/test-support/pg-harness";

const SAFARICOM_IP = "196.201.214.200";
const MAX_STORED_BODY_BYTES = 65_536;
const PAYER_PHONE = "254700000001";
const CHECKOUT_REQUEST_ID = "ws_CO_191220191020363925";
const MERCHANT_REQUEST_ID = "29115-34620561-1";
const TOKEN_SECRET = "callback-log-token-secret-0123456789";

const sha256 = (text: string) =>
	createHash("sha256").update(text).digest("hex");

const stkSuccess = (
	phone: number | string,
	extra: { Padding?: string } = {},
) => ({
	Body: {
		stkCallback: {
			MerchantRequestID: MERCHANT_REQUEST_ID,
			CheckoutRequestID: CHECKOUT_REQUEST_ID,
			ResultCode: 0,
			ResultDesc: "The service request is processed successfully.",
			CallbackMetadata: {
				Item: [
					{ Name: "Amount", Value: 1 },
					{ Name: "MpesaReceiptNumber", Value: "NLJ7RT61SV" },
					{ Name: "TransactionDate", Value: 20191219102115 },
					{ Name: "PhoneNumber", Value: phone },
				],
			},
		},
	},
	...extra,
});

type JsonValue =
	| string
	| number
	| boolean
	| null
	| readonly JsonValue[]
	| { readonly [key: string]: JsonValue | undefined };

type PaybillConfirmationOverrides = Partial<{
	TransactionType: string;
	TransID: string;
	TransTime: string;
	TransAmount: string;
	BusinessShortCode: string;
	BillRefNumber: string;
	InvoiceNumber: string;
	OrgAccountBalance: string;
	ThirdPartyTransID: string;
	MSISDN: string;
	FirstName: string;
	MiddleName: string;
	LastName: string;
}>;

const paybillConfirmation = (overrides: PaybillConfirmationOverrides = {}) => ({
	TransactionType: "Pay Bill",
	TransID: "RKTQDM7W6S",
	TransTime: "20191122063845",
	TransAmount: "10",
	BusinessShortCode: "600000",
	BillRefNumber: "INV-000123",
	InvoiceNumber: "",
	OrgAccountBalance: "49197.00",
	ThirdPartyTransID: "",
	MSISDN: PAYER_PHONE,
	FirstName: "Wanjiru",
	MiddleName: "Njeri",
	LastName: "Kamau",
	...overrides,
});

type StoredCallback = {
	route: string;
	kind: string;
	source_ip: string | null;
	headers: Record<string, string>;
	token_present: boolean;
	body: unknown;
	body_bytes: number;
	body_sha256: string | null;
	body_truncated: boolean;
	http_status: number | null;
	response_body: unknown;
	outcome: string;
	outcome_code: string | null;
	provider_code: string | null;
};

// STRUCTURAL: maps any thrown error from an endpoint call to its HTTP status code.
const statusOf = (error: unknown) => {
	const cause = error instanceof EndpointError ? error.cause : error;
	if (cause instanceof ApiError) return Number(cause.statusCode);
	if (cause instanceof APIError) return cause.statusCode;
	return 500;
};

describe.skipIf(integrationUnavailableReason() !== null)(
	"provider_callbacks rows written from real Daraja bodies (real PostgreSQL)",
	() => {
		setDefaultTimeout(120_000);
		let kit: TestDatabase;
		let context: PaymentContext;

		beforeAll(async () => {
			kit = await createTestDatabase();
			context = partialFake<PaymentRequestContext>({
				options: {
					version: DEFAULT_VERSION,
					trustedIpHeaders: ["x-real-ip"],
					redis: { get: async () => null, set: async () => {} },
				},
				secret: "callback-log-secret-0123456789abcdef",
				version: DEFAULT_VERSION,
				appName: "test",
				baseURL: "https://merchant.example.com",
				tunnelURL: "",
				adapter: kit.adapter,
				internalAdapter: kit.internalAdapter,
				paymentRegistry: createPaybillRegistry("600000"),
				internalQueues: partialFake<InternalQueues>({
					payment: {
						add: async (name: string) => ({ id: name }),
						getJob: async () => undefined,
					},
				}),
				runtimeEvents: createRuntimeEvents(),
				plugins: [],
				pluginEvents: {},
				requestId: "req_callback_log",
				logger: {
					info: () => {},
					warn: () => {},
					error: () => {},
					logWarning: () => {},
				},
			});
		}, 180_000);

		afterAll(async () => {
			await kit?.teardown();
		});

		beforeEach(async () => {
			await kit.reset();
			vi.stubEnv("DARAJA_CALLBACK_TOKEN_SECRET", "");
			stubDarajaCollectEnv();
		}, 120_000);

		afterEach(() => {
			vi.unstubAllEnvs();
		});

		const seedProcessingStk = async () => {
			const customer = await kit.internalAdapter.createCustomer({
				email: `callback-log-${randomUUID()}@example.com`,
				first_name: "Wanjiru",
				phone_number: `+${PAYER_PHONE}`,
			});
			const intent = await kit.internalAdapter.createPaymentIntent({
				amount: 100,
				currency: Currency.KES,
				phone_number: `+${PAYER_PHONE}`,
				customer_id: customer.id,
				provider: "DARAJA",
			});
			await kit.pool.query(
				"update payment_intents set status = 'PROCESSING' where id = $1",
				[stripPrefix(intent.id)],
			);
			await recordStkAttemptPrompt(
				{
					adapter: kit.adapter,
					internalAdapter: kit.internalAdapter,
					paymentRegistry: undefined,
				},
				{ ...intent, status: PaymentIntentStatus.PROCESSING },
				undefined,
				{
					checkoutRequestId: CHECKOUT_REQUEST_ID,
					merchantRequestId: MERCHANT_REQUEST_ID,
					phoneNumber: `+${PAYER_PHONE}`,
					superseded: false,
				},
			);
			return intent;
		};

		const postStk = async (
			body: JsonValue,
			query = "",
			headers: Record<string, string> = {},
		) => {
			try {
				// SAFETY: DirectEndpoint invokes the better-call endpoint directly in tests.
				await (receiveDarajaCallback() as DirectEndpoint)({
					context,
					request: new Request(
						`https://merchant.example.com/payment_intents/callback${query}`,
						{
							method: "POST",
							headers: {
								"x-real-ip": SAFARICOM_IP,
								"content-type": "application/json",
								"user-agent": "Safaricom-Daraja/1.0",
								...headers,
							},
							body: JSON.stringify(body),
						},
					),
				});
				return 200;
			} catch (error) {
				return statusOf(error);
			}
		};

		const postPaybill = async (body: JsonValue, query = "") => {
			try {
				// SAFETY: DirectEndpoint invokes the better-call endpoint directly in tests.
				await (receiveDarajaC2BConfirmation() as DirectEndpoint)({
					context,
					request: new Request(
						`https://merchant.example.com/providers/daraja/c2b/confirmation${query}`,
						{
							method: "POST",
							headers: {
								"x-real-ip": SAFARICOM_IP,
								"content-type": "application/json",
								"user-agent": "Safaricom-Daraja/1.0",
							},
							body: JSON.stringify(body),
						},
					),
				});
				return 200;
			} catch (error) {
				return statusOf(error);
			}
		};

		const storedRows = async () => {
			const { rows } = await kit.pool.query<StoredCallback>(
				"select * from provider_callbacks order by created_at, id",
			);
			return rows;
		};

		const onlyRow = async () => {
			const rows = await storedRows();
			expect(rows).toHaveLength(1);
			return rows[0]!;
		};

		const maskedStk = (extra: { Padding?: string } = {}) =>
			stkSuccess("****001", extra);

		const columnsHolding = (row: StoredCallback, needles: string[]) => {
			const holding: string[] = [];
			for (const [column, value] of Object.entries(row)) {
				const text = JSON.stringify(value ?? null);
				for (const needle of needles) {
					if (text.includes(needle)) holding.push(`${column} holds ${needle}`);
				}
			}
			return holding;
		};

		test("a real STK success body is stored with the payer phone cut to its last three digits", async () => {
			await seedProcessingStk();
			const posted = stkSuccess(Number(PAYER_PHONE));

			const status = await postStk(posted);
			const row = await onlyRow();

			expect(status).toBe(200);
			expect({
				kind: row.kind,
				body: row.body,
				body_truncated: row.body_truncated,
				body_bytes: row.body_bytes,
				body_sha256: row.body_sha256,
				http_status: row.http_status,
				provider_code: row.provider_code,
			}).toEqual({
				kind: "stk",
				body: maskedStk(),
				body_truncated: false,
				body_bytes: Buffer.byteLength(JSON.stringify(posted)),
				body_sha256: sha256(JSON.stringify(maskedStk())),
				http_status: 200,
				provider_code: "0",
			});
			expect(columnsHolding(row, [PAYER_PHONE])).toEqual([]);
		});

		test("a transaction status Result on the STK path keeps its kind and its result code", async () => {
			const status = await postStk({
				Result: {
					ResultType: 0,
					ResultCode: 2001,
					ResultDesc: "The initiator information is invalid.",
					OriginatorConversationID: "oc_never_issued_1",
					ConversationID: "AG_20261124_never_issued_1",
					TransactionID: "QKSTATUS01",
				},
			});
			const row = await onlyRow();

			expect({
				status,
				kind: row.kind,
				provider_code: row.provider_code,
			}).toEqual({
				status: 200,
				kind: "transaction_status",
				provider_code: "2001",
			});
		});

		test("a Result that fails on the STK path is logged as transaction_status, not stk", async () => {
			const status = await postStk({ Result: { ResultCode: 0 } });
			const row = await onlyRow();

			expect({ failed: status >= 400, kind: row.kind }).toEqual({
				failed: true,
				kind: "transaction_status",
			});
		});

		test("a real paybill confirmation body is stored with the MSISDN cut to its last three digits and every payer name redacted", async () => {
			const posted = paybillConfirmation();

			const status = await postPaybill(posted);
			const row = await onlyRow();

			expect(status).toBe(200);
			expect({
				kind: row.kind,
				body: row.body,
				body_truncated: row.body_truncated,
				body_sha256: row.body_sha256,
			}).toEqual({
				kind: "c2b_confirmation",
				body: {
					...posted,
					MSISDN: "****001",
					FirstName: "[redacted]",
					MiddleName: "[redacted]",
					LastName: "[redacted]",
				},
				body_truncated: false,
				body_sha256: sha256(
					JSON.stringify({
						...posted,
						MSISDN: "****001",
						FirstName: "[redacted]",
						MiddleName: "[redacted]",
						LastName: "[redacted]",
					}),
				),
			});
			expect(
				columnsHolding(row, [PAYER_PHONE, "Wanjiru", "Njeri", "Kamau"]),
			).toEqual([]);
		});

		test("a paybill MSISDN that Safaricom sends as a hash is redacted instead of cut", async () => {
			const hashed = sha256(PAYER_PHONE);

			await postPaybill(paybillConfirmation({ MSISDN: hashed }));
			const row = await onlyRow();

			expect(row.body).toMatchObject({ MSISDN: "[redacted]" });
			expect(columnsHolding(row, [hashed])).toEqual([]);
		});

		test("a callback of exactly 65,536 bytes is stored whole and one byte more is refused with 413 and no row", async () => {
			await seedProcessingStk();
			const bareLength = Buffer.byteLength(
				JSON.stringify(stkSuccess(Number(PAYER_PHONE), { Padding: "" })),
			);
			const atLimit = "x".repeat(MAX_STORED_BODY_BYTES - bareLength);

			const stored = await postStk(
				stkSuccess(Number(PAYER_PHONE), { Padding: atLimit }),
			);
			const refused = await postStk(
				stkSuccess(Number(PAYER_PHONE), { Padding: `${atLimit}x` }),
			);
			const rows = await storedRows();

			expect({
				stored,
				refused,
				rows: rows.map((row) => ({
					body: row.body,
					body_bytes: row.body_bytes,
					truncated: row.body_truncated,
				})),
			}).toEqual({
				stored: 200,
				refused: 413,
				rows: [
					{
						body: maskedStk({ Padding: atLimit }),
						body_bytes: MAX_STORED_BODY_BYTES,
						truncated: false,
					},
				],
			});
		});

		test("the 65,536-byte limit counts bytes, not characters", async () => {
			await seedProcessingStk();
			const padding = "é".repeat(MAX_STORED_BODY_BYTES / 2 + 100);
			const posted = stkSuccess(Number(PAYER_PHONE), { Padding: padding });

			const status = await postStk(posted);

			expect(JSON.stringify(posted).length).toBeLessThan(MAX_STORED_BODY_BYTES);
			expect(status).toBe(413);
			expect(await storedRows()).toEqual([]);
		});

		test("the callback token is not stored in any column of the row, whether the callback is accepted or refused", async () => {
			vi.stubEnv("DARAJA_CALLBACK_TOKEN_SECRET", TOKEN_SECRET);
			const intent = await seedProcessingStk();
			const token = signCallbackToken(intent.id, TOKEN_SECRET, new Date());
			const signature = token.slice(token.lastIndexOf(".") + 1);
			const forged = `${token.slice(0, token.lastIndexOf("."))}.${"0".repeat(64)}`;
			const credentials = { authorization: "Bearer callback-credential-value" };

			const accepted = await postStk(
				stkSuccess(Number(PAYER_PHONE)),
				`?t=${token}`,
				credentials,
			);
			const refused = await postStk(
				stkSuccess(Number(PAYER_PHONE)),
				`?t=${forged}`,
				credentials,
			);
			const paybill = await postPaybill(paybillConfirmation(), `?t=${token}`);
			const rows = await storedRows();

			expect({ accepted, refused, paybill }).toEqual({
				accepted: 200,
				refused: 403,
				paybill: 200,
			});
			expect(
				rows.map((row) => ({
					route: row.route,
					token_present: row.token_present,
					headers: row.headers,
					outcome: row.outcome,
				})),
			).toEqual([
				{
					route: "/payment_intents/callback",
					token_present: true,
					headers: {
						"content-type": "application/json",
						"user-agent": "Safaricom-Daraja/1.0",
					},
					outcome: expect.any(String),
				},
				{
					route: "/payment_intents/callback",
					token_present: true,
					headers: {
						"content-type": "application/json",
						"user-agent": "Safaricom-Daraja/1.0",
					},
					outcome: "refused",
				},
				{
					route: "/providers/daraja/c2b/confirmation",
					token_present: true,
					headers: {
						"content-type": "application/json",
						"user-agent": "Safaricom-Daraja/1.0",
					},
					outcome: expect.any(String),
				},
			]);
			const leaks = rows.flatMap((row) =>
				columnsHolding(row, [
					token,
					forged,
					signature,
					TOKEN_SECRET,
					"callback-credential-value",
				]),
			);
			expect(leaks).toEqual([]);
		});

		test("a refused callback keeps no body and records that the token was present", async () => {
			vi.stubEnv("DARAJA_CALLBACK_TOKEN_SECRET", TOKEN_SECRET);
			await seedProcessingStk();
			const forged = `pi_forged.${Math.floor(Date.now() / 1000) + 600}.${"0".repeat(64)}`;

			const status = await postStk(
				stkSuccess(Number(PAYER_PHONE)),
				`?t=${forged}`,
			);
			const row = await onlyRow();

			expect(status).toBe(403);
			expect({
				body: row.body,
				body_sha256: row.body_sha256,
				body_truncated: row.body_truncated,
				token_present: row.token_present,
				outcome_code: row.outcome_code,
			}).toEqual({
				body: null,
				body_sha256: null,
				body_truncated: false,
				token_present: true,
				outcome_code: "DARAJA_CALLBACK_TOKEN_INVALID",
			});
		});
	},
);
