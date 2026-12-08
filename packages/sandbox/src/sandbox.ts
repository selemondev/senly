import * as z from "zod";

import {
	type CallbackQueue,
	type CallbackRecord,
	createCallbackQueue,
	type Deliver,
} from "./callbacks";
import { createIds, darajaTimestamp, type Ids } from "./ids";
import {
	type PendingPrompt,
	type Prompt,
	type PromptView,
	settlePrompt,
	stkCallbackBody,
	viewPrompt,
	WHOLE_SHILLING,
} from "./prompt";
import {
	createDarajaEcosystem,
	type DarajaEcosystem,
} from "./rails/daraja-ecosystem";
import {
	createEvmSandboxRail,
	type EvmSandboxRail,
} from "./rails/evm";
import {
	createSolanaSandboxRail,
	type SolanaSandboxRail,
} from "./rails/solana";
import {
	createTronSandboxRail,
	type TronSandboxRail,
} from "./rails/tron";
import {
	behaviourForPhone,
	behaviourForScenario,
	type StkBehaviour,
	type StkResultName,
	STK_RESULTS,
	TEST_PHONE_NUMBERS,
} from "./scenarios";

export const SANDBOX_SHORTCODE = "174379";

export const SANDBOX_PASSKEY =
	"bfb279f9aa9bdbcf158e97dd71a467cd2e0c893059b10f78e6b72ada1ed2c919";

export const SCENARIO_HEADER = "x-sandbox-scenario";

const TOKEN_LIFETIME_SECONDS = 3599;
const REQUEST_LOG_LIMIT = 1000;
const DEFAULT_CALLBACK_DELAY_MS = 3000;
const DEFAULT_RETRY_DELAYS_MS = [2000, 10_000, 30_000] as const;

export interface SandboxOptions {
	/** Clock the sandbox reads; inject one to move time in tests. */
	now?: () => Date;
	/** Sends callback requests; defaults to the global `fetch`. */
	deliver?: Deliver;
	/** Source of randomness for ids and receipts; defaults to `Math.random`. */
	random?: () => number;
	/** Wait before a number outside the test table is paid. Default 3000; 0 settles at once. */
	callbackDelayMs?: number;
	/** Waits between callback retries after a non-2xx answer or network error. Default 2s, 10s, 30s. */
	callbackRetryDelaysMs?: readonly number[];
	/** Passkey every STK Password is checked against. Defaults to Safaricom's public sandbox passkey. */
	passkey?: string;
}

/** One request the sandbox answered, with why it failed when it did. */
export interface RequestLogEntry {
	at: string;
	method: string;
	path: string;
	status: number;
	errorCode: string | null;
	reason: string | null;
}

export interface Sandbox {
	/** Answers one request; the same handler serves in-process calls and the HTTP server. */
	fetch(request: Request): Promise<Response>;
	/** Resolves once every queued callback is delivered or has used up its retries. */
	callbacksSettled(): Promise<void>;
	/** Forgets prompts, callbacks, transfers and the request log; issued tokens stay valid. */
	reset(): void;
	/** Stops timers and pending retries. */
	close(): void;
	/** In-memory EVM JSON-RPC rail (mounted at /evm and /sandbox/evm/*). */
	readonly evm: EvmSandboxRail;
	/** In-memory Solana JSON-RPC rail (mounted at /solana and /sandbox/solana/*). */
	readonly solana: SolanaSandboxRail;
	/** In-memory TRON TronGrid rail (mounted at /tron/* and /sandbox/tron/*). */
	readonly tron: TronSandboxRail;
	/** In-memory Daraja C2B, B2C, reversal, status, balance, and wallet ledger rail. */
	readonly daraja: DarajaEcosystem;
}

interface Reply {
	status: number;
	body: object | null;
	reason: string | null;
}

type JsonBody = { kind: "json"; value: unknown } | { kind: "invalid" };

interface RouteInput {
	request: Request;
	url: URL;
	params: readonly string[];
	body: JsonBody;
}

interface Route {
	method: "GET" | "POST";
	path: readonly string[];
	auth: "basic" | "bearer" | "none";
	handle: (input: RouteInput) => Reply | Promise<Reply>;
}

const ok = <Body extends object>(body: Body): Reply => ({
	status: 200,
	body,
	reason: null,
});

const darajaFieldSchema = z.union([z.string(), z.number()]).transform(String);

const stkPushSchema = z.object({
	BusinessShortCode: darajaFieldSchema,
	Password: z.string(),
	Timestamp: darajaFieldSchema,
	TransactionType: z.enum(["CustomerPayBillOnline", "CustomerBuyGoodsOnline"]),
	Amount: darajaFieldSchema,
	PartyA: darajaFieldSchema,
	PartyB: darajaFieldSchema,
	PhoneNumber: darajaFieldSchema,
	CallBackURL: z.string(),
	AccountReference: darajaFieldSchema,
	TransactionDesc: darajaFieldSchema,
});

type StkPushInput = z.output<typeof stkPushSchema>;

const stkQuerySchema = z.object({
	BusinessShortCode: darajaFieldSchema,
	Password: z.string(),
	Timestamp: darajaFieldSchema,
	CheckoutRequestID: z.string(),
});

const SHORTCODE = /^\d{5,10}$/;
const MSISDN = /^254[17]\d{8}$/;
const TIMESTAMP = /^\d{14}$/;

const isWebUrl = (value: string) =>
	URL.canParse(value) && /^https?:$/.test(new URL(value).protocol);

const STK_PUSH_RULES: readonly {
	field: keyof StkPushInput;
	valid: (input: StkPushInput) => boolean;
}[] = [
	{
		field: "BusinessShortCode",
		valid: (input) => SHORTCODE.test(input.BusinessShortCode),
	},
	{ field: "Timestamp", valid: (input) => TIMESTAMP.test(input.Timestamp) },
	{
		field: "Amount",
		valid: (input) => {
			const amount = Number(input.Amount);
			return Number.isSafeInteger(amount) && amount >= 1;
		},
	},
	{ field: "PartyA", valid: (input) => MSISDN.test(input.PartyA) },
	{ field: "PartyB", valid: (input) => SHORTCODE.test(input.PartyB) },
	{ field: "PhoneNumber", valid: (input) => MSISDN.test(input.PhoneNumber) },
	{ field: "CallBackURL", valid: (input) => isWebUrl(input.CallBackURL) },
];

const CONTROL_RESULTS = new Map<string, StkResultName>([
	["approve", "success"],
	["cancel", "cancelled"],
	["wrong-pin", "wrong_pin"],
	["timeout", "no_response"],
]);

const delayOf = (behaviour: StkBehaviour, defaultDelayMs: number): number => {
	switch (behaviour.timing.kind) {
		case "immediate":
			return 0;
		case "default":
			return defaultDelayMs;
		case "after":
			return behaviour.timing.ms;
		case "customer":
			return behaviour.timing.timeoutMs;
	}
};

const matchPath = (
	pattern: readonly string[],
	segments: readonly string[],
): string[] | null => {
	if (pattern.length !== segments.length) return null;
	const params: string[] = [];
	for (const [index, part] of pattern.entries()) {
		const segment = segments[index] ?? "";
		if (part.startsWith(":")) params.push(decodeURIComponent(segment));
		else if (part !== segment) return null;
	}
	return params;
};

const readBody = async (request: Request): Promise<JsonBody> => {
	if (request.method === "GET" || request.method === "HEAD") {
		return { kind: "json", value: null };
	}
	const text = await request.text();
	if (text.trim() === "") return { kind: "json", value: null };
	try {
		return { kind: "json", value: JSON.parse(text) };
	} catch {
		return { kind: "invalid" };
	}
};

const basicCredentials = (header: string | null): boolean => {
	const encoded = /^Basic\s+(\S+)$/i.exec(header ?? "")?.[1];
	if (encoded === undefined) return false;
	try {
		const [key, ...secret] = atob(encoded).split(":");
		return (key ?? "") !== "" && secret.join(":") !== "";
	} catch {
		return false;
	}
};

export const createSandbox = (options: SandboxOptions = {}): Sandbox => {
	const now = options.now ?? (() => new Date());
	const ids: Ids = createIds(options.random ?? Math.random);
	const passkey = options.passkey ?? SANDBOX_PASSKEY;
	const defaultDelayMs = options.callbackDelayMs ?? DEFAULT_CALLBACK_DELAY_MS;
	const callbacks: CallbackQueue = createCallbackQueue({
		deliver: options.deliver ?? ((request) => fetch(request)),
		now,
		retryDelaysMs: options.callbackRetryDelaysMs ?? DEFAULT_RETRY_DELAYS_MS,
	});
	const tokens = new Map<string, number>();
	const prompts = new Map<string, Prompt>();
	const timers = new Map<string, ReturnType<typeof setTimeout>>();
	let requestLog: RequestLogEntry[] = [];
	const evm = createEvmSandboxRail({ now });
	const solana = createSolanaSandboxRail({ now });
	const tron = createTronSandboxRail({ now });
	const daraja = createDarajaEcosystem({
		now,
		callbacks,
		defaultShortCode: SANDBOX_SHORTCODE,
		deliverValidation:
			options.deliver !== undefined
				? async (validationUrl, payload) => {
						try {
							const response = await options.deliver!(
								new Request(validationUrl, {
									method: "POST",
									headers: { "content-type": "application/json" },
									body: JSON.stringify(payload),
								}),
							);
							if (!response.ok) {
								return { ok: false, accepted: false };
							}
							const json = (await response.json()) as {
								ResultCode?: number | string;
							};
							const accepted =
								json.ResultCode === undefined ||
								json.ResultCode === 0 ||
								String(json.ResultCode).trim() === "0";
							return { ok: true, accepted };
						} catch {
							return { ok: false, accepted: false };
						}
					}
				: undefined,
	});

	const darajaError = (
		status: number,
		errorCode: string,
		errorMessage: string,
		reason: string,
		requestId: string = ids.requestId(),
	): Reply => ({
		status,
		body: { requestId, errorCode, errorMessage },
		reason,
	});

	const invalidField = (field: string, reason: string) =>
		darajaError(400, "400.002.02", `Bad Request - Invalid ${field}`, reason);

	const sandboxError = (status: number, message: string): Reply => ({
		status,
		body: { error: message },
		reason: message,
	});

	const settle = (prompt: PendingPrompt, result: StkResultName, at: Date) => {
		clearTimeout(timers.get(prompt.checkoutRequestId));
		timers.delete(prompt.checkoutRequestId);
		const settled = settlePrompt(prompt, result, at, ids.receipt(at));
		prompts.set(settled.checkoutRequestId, settled);
		const body = stkCallbackBody(settled, darajaTimestamp(at));
		const { checkoutRequestId, callbackUrl } = settled;
		if (settled.delivery === "never") {
			callbacks.drop(checkoutRequestId, callbackUrl, body);
			return settled;
		}
		callbacks.send(checkoutRequestId, callbackUrl, body);
		if (settled.delivery === "twice") {
			callbacks.send(checkoutRequestId, callbackUrl, body);
		}
		return settled;
	};

	const settleDue = () => {
		const current = now().getTime();
		for (const prompt of prompts.values()) {
			if (
				prompt.status === "pending" &&
				prompt.settlesAt.getTime() <= current
			) {
				settle(prompt, prompt.settlesWith, prompt.settlesAt);
			}
		}
	};

	const schedule = (prompt: PendingPrompt) => {
		const timer = setTimeout(
			() => {
				timers.delete(prompt.checkoutRequestId);
				settleDue();
				const latest = prompts.get(prompt.checkoutRequestId);
				if (latest?.status === "pending") schedule(latest);
			},
			Math.max(0, prompt.settlesAt.getTime() - now().getTime()),
		);
		timers.set(prompt.checkoutRequestId, timer);
	};

	const passwordFor = (shortcode: string, timestamp: string) =>
		btoa(`${shortcode}${passkey}${timestamp}`);

	const parseDaraja = <Schema extends z.ZodType>(
		schema: Schema,
		body: JsonBody,
	): { input: z.output<Schema> } | { reply: Reply } => {
		if (body.kind === "invalid") {
			return {
				reply: darajaError(
					400,
					"400.002.05",
					"Invalid Request Payload",
					"The body is not valid JSON.",
				),
			};
		}
		const parsed = schema.safeParse(body.value ?? {});
		if (parsed.success) return { input: parsed.data };
		const issue = parsed.error.issues[0];
		const field = String(issue?.path[0] ?? "Request Payload");
		return {
			reply: invalidField(field, `${field}: ${issue?.message ?? "invalid"}`),
		};
	};

	const wrongPassword = (
		shortcode: string,
		password: string,
		timestamp: string,
	) =>
		password === passwordFor(shortcode, timestamp)
			? null
			: darajaError(
					500,
					"500.001.1001",
					"Wrong credentials",
					"Password is not base64(BusinessShortCode + passkey + Timestamp) for the sandbox passkey.",
				);

	const stkPush = ({ request, body }: RouteInput): Reply => {
		const parsed = parseDaraja(stkPushSchema, body);
		if ("reply" in parsed) return parsed.reply;
		const input = parsed.input;
		const broken = STK_PUSH_RULES.find((rule) => !rule.valid(input));
		if (broken) {
			return invalidField(
				broken.field,
				`${broken.field} ${JSON.stringify(input[broken.field])} is not accepted by Daraja.`,
			);
		}
		const refused = wrongPassword(
			input.BusinessShortCode,
			input.Password,
			input.Timestamp,
		);
		if (refused) return refused;
		const requested = request.headers.get(SCENARIO_HEADER)?.trim();
		const behaviour =
			requested === undefined || requested === ""
				? behaviourForPhone(input.PhoneNumber)
				: behaviourForScenario(requested);
		if (behaviour === undefined) {
			return invalidField(
				"X-Sandbox-Scenario",
				`Unknown scenario ${JSON.stringify(requested)}; use one of ${TEST_PHONE_NUMBERS.map((entry) => entry.scenario).join(", ")}.`,
			);
		}
		const createdAt = now();
		let checkoutRequestId = ids.checkoutRequestId(createdAt, input.PhoneNumber);
		while (prompts.has(checkoutRequestId)) {
			checkoutRequestId = ids.checkoutRequestId(createdAt, input.PhoneNumber);
		}
		const prompt: PendingPrompt = {
			status: "pending",
			checkoutRequestId,
			merchantRequestId: ids.merchantRequestId(),
			businessShortCode: input.BusinessShortCode,
			phone: input.PhoneNumber,
			amount: {
				minorUnits: Number(input.Amount) * WHOLE_SHILLING,
				currency: "KES",
			},
			callbackUrl: input.CallBackURL,
			accountReference: input.AccountReference,
			transactionDesc: input.TransactionDesc,
			scenario: behaviour.scenario,
			delivery: behaviour.delivery,
			createdAt,
			settlesWith: behaviour.result,
			settlesAt: new Date(
				createdAt.getTime() + delayOf(behaviour, defaultDelayMs),
			),
		};
		prompts.set(checkoutRequestId, prompt);
		if (prompt.settlesAt.getTime() <= createdAt.getTime()) {
			settle(prompt, prompt.settlesWith, createdAt);
		} else {
			schedule(prompt);
		}
		return ok({
			MerchantRequestID: prompt.merchantRequestId,
			CheckoutRequestID: checkoutRequestId,
			ResponseCode: "0",
			ResponseDescription: "Success. Request accepted for processing",
			CustomerMessage: "Success. Request accepted for processing",
		});
	};

	const stkQuery = ({ body }: RouteInput): Reply => {
		const parsed = parseDaraja(stkQuerySchema, body);
		if ("reply" in parsed) return parsed.reply;
		const input = parsed.input;
		const refused = wrongPassword(
			input.BusinessShortCode,
			input.Password,
			input.Timestamp,
		);
		if (refused) return refused;
		const prompt = prompts.get(input.CheckoutRequestID);
		if (prompt === undefined) {
			return invalidField(
				"CheckoutRequestID",
				`No STK push has CheckoutRequestID ${input.CheckoutRequestID}.`,
			);
		}
		if (prompt.status === "pending") {
			return darajaError(
				500,
				"500.001.1001",
				"",
				"The prompt is still pending.",
				prompt.checkoutRequestId,
			);
		}
		const result = STK_RESULTS[prompt.result];
		return ok({
			ResponseCode: "0",
			ResponseDescription:
				"The service request has been accepted successsfully",
			MerchantRequestID: prompt.merchantRequestId,
			CheckoutRequestID: prompt.checkoutRequestId,
			ResultCode: String(result.code),
			ResultDesc: result.description,
		});
	};

	const issueToken = ({ url }: RouteInput): Reply => {
		if (url.searchParams.get("grant_type") !== "client_credentials") {
			return darajaError(
				400,
				"400.008.02",
				"Invalid grant type passed",
				"grant_type must be client_credentials.",
			);
		}
		const token = ids.accessToken();
		tokens.set(token, now().getTime() + TOKEN_LIFETIME_SECONDS * 1000);
		return ok({
			access_token: token,
			expires_in: String(TOKEN_LIFETIME_SECONDS),
		});
	};

	const resolveByControl = ({ params }: RouteInput): Reply => {
		const [checkoutRequestId = "", action = ""] = params;
		const result = CONTROL_RESULTS.get(action);
		if (result === undefined) {
			return sandboxError(
				404,
				`Unknown action ${action}; use approve, cancel, wrong-pin or timeout.`,
			);
		}
		const prompt = prompts.get(checkoutRequestId);
		if (prompt === undefined) {
			return sandboxError(
				404,
				`No prompt has CheckoutRequestID ${checkoutRequestId}.`,
			);
		}
		if (prompt.status !== "pending") {
			return sandboxError(409, `The prompt is already ${prompt.status}.`);
		}
		return ok(viewPrompt(settle(prompt, result, now())));
	};

	const promptViews = (): PromptView[] => {
		const views: PromptView[] = [];
		for (const prompt of prompts.values()) {
			if (prompt.status === "pending") views.push(viewPrompt(prompt));
		}
		return views;
	};

	const reset = () => {
		for (const timer of timers.values()) clearTimeout(timer);
		timers.clear();
		prompts.clear();
		callbacks.reset();
		requestLog = [];
		evm.reset();
		solana.reset();
		tron.reset();
		daraja.reset();
	};

	const routes: readonly Route[] = [
		{
			method: "GET",
			path: ["oauth", "v1", "generate"],
			auth: "basic",
			handle: issueToken,
		},
		{
			method: "POST",
			path: ["mpesa", "stkpush", "v1", "processrequest"],
			auth: "bearer",
			handle: stkPush,
		},
		{
			method: "POST",
			path: ["mpesa", "stkpushquery", "v1", "query"],
			auth: "bearer",
			handle: stkQuery,
		},
		{
			method: "POST",
			path: ["mpesa", "c2b", "v1", "registerurl"],
			auth: "bearer",
			handle: ({ body }) =>
				body.kind === "json" && typeof body.value === "object" && body.value !== null
					? daraja.registerC2BUrls(body.value as Record<string, unknown>)
					: sandboxError(400, "Expected JSON object."),
		},
		{
			method: "POST",
			path: ["mpesa", "c2b", "v2", "registerurl"],
			auth: "bearer",
			handle: ({ body }) =>
				body.kind === "json" && typeof body.value === "object" && body.value !== null
					? daraja.registerC2BUrls(body.value as Record<string, unknown>)
					: sandboxError(400, "Expected JSON object."),
		},
		{
			method: "POST",
			path: ["mpesa", "c2b", "v1", "simulate"],
			auth: "bearer",
			handle: ({ body }) =>
				body.kind === "json" && typeof body.value === "object" && body.value !== null
					? daraja.simulateC2B(body.value as Record<string, unknown>)
					: sandboxError(400, "Expected JSON object."),
		},
		{
			method: "POST",
			path: ["sandbox", "c2b", "simulate"],
			auth: "none",
			handle: ({ body }) =>
				body.kind === "json" && typeof body.value === "object" && body.value !== null
					? daraja.simulateC2B(body.value as Record<string, unknown>)
					: sandboxError(400, "Expected JSON object."),
		},
		{
			method: "GET",
			path: ["sandbox", "c2b", "registrations"],
			auth: "none",
			handle: () => ok({ registrations: daraja.listC2BRegistrations() }),
		},
		{
			method: "POST",
			path: ["mpesa", "b2c", "v1", "paymentrequest"],
			auth: "bearer",
			handle: ({ body }) =>
				body.kind === "json" && typeof body.value === "object" && body.value !== null
					? daraja.initiateB2C(body.value as Record<string, unknown>)
					: sandboxError(400, "Expected JSON object."),
		},
		{
			method: "POST",
			path: ["mpesa", "b2c", "v3", "paymentrequest"],
			auth: "bearer",
			handle: ({ body }) =>
				body.kind === "json" && typeof body.value === "object" && body.value !== null
					? daraja.initiateB2C(body.value as Record<string, unknown>)
					: sandboxError(400, "Expected JSON object."),
		},
		{
			method: "POST",
			path: ["mpesa", "reversal", "v1", "request"],
			auth: "bearer",
			handle: ({ body }) =>
				body.kind === "json" && typeof body.value === "object" && body.value !== null
					? daraja.requestReversal(body.value as Record<string, unknown>)
					: sandboxError(400, "Expected JSON object."),
		},
		{
			method: "POST",
			path: ["mpesa", "transactionstatus", "v1", "query"],
			auth: "bearer",
			handle: ({ body }) =>
				body.kind === "json" && typeof body.value === "object" && body.value !== null
					? daraja.queryTransactionStatus(body.value as Record<string, unknown>)
					: sandboxError(400, "Expected JSON object."),
		},
		{
			method: "POST",
			path: ["mpesa", "accountbalance", "v1", "query"],
			auth: "bearer",
			handle: ({ body }) =>
				body.kind === "json" && typeof body.value === "object" && body.value !== null
					? daraja.queryAccountBalance(body.value as Record<string, unknown>)
					: sandboxError(400, "Expected JSON object."),
		},
		{
			method: "GET",
			path: ["sandbox", "wallets"],
			auth: "none",
			handle: () => ok({ wallets: daraja.listWallets() }),
		},
		{
			method: "POST",
			path: ["sandbox", "wallets", "fund"],
			auth: "none",
			handle: ({ body }) => {
				if (body.kind !== "json" || typeof body.value !== "object" || body.value === null) {
					return sandboxError(400, "Expected JSON object with accountId and amountMinorUnits.");
				}
				const payload = body.value as Record<string, unknown>;
				try {
					const wallet = daraja.fundWallet(
						String(payload.accountId ?? ""),
						Number(payload.amountMinorUnits),
						payload.kind === "shortcode" ? "shortcode" : "customer",
					);
					return ok(wallet);
				} catch (error) {
					return sandboxError(
						400,
						error instanceof Error ? error.message : String(error),
					);
				}
			},
		},
		{
			method: "GET",
			path: ["sandbox", "ledger"],
			auth: "none",
			handle: () => ok({ entries: daraja.listLedger() }),
		},
		{
			method: "GET",
			path: ["sandbox", "prompts"],
			auth: "none",
			handle: () => ok({ prompts: promptViews() }),
		},
		{
			method: "GET",
			path: ["sandbox", "prompts", ":checkoutRequestId"],
			auth: "none",
			handle: ({ params }) => {
				const prompt = prompts.get(params[0] ?? "");
				return prompt === undefined
					? sandboxError(404, `No prompt has CheckoutRequestID ${params[0]}.`)
					: ok(viewPrompt(prompt));
			},
		},
		{
			method: "POST",
			path: ["sandbox", "prompts", ":checkoutRequestId", ":action"],
			auth: "none",
			handle: resolveByControl,
		},
		{
			method: "GET",
			path: ["sandbox", "callbacks"],
			auth: "none",
			handle: () =>
				ok({ callbacks: callbacks.list() satisfies readonly CallbackRecord[] }),
		},
		{
			method: "GET",
			path: ["sandbox", "requests"],
			auth: "none",
			handle: () => ok({ requests: requestLog }),
		},
		{
			method: "GET",
			path: ["sandbox", "test-phone-numbers"],
			auth: "none",
			handle: () => ok({ testPhoneNumbers: TEST_PHONE_NUMBERS }),
		},
		{
			method: "POST",
			path: ["sandbox", "reset"],
			auth: "none",
			handle: () => {
				reset();
				return { status: 204, body: null, reason: null };
			},
		},
		{
			method: "POST",
			path: ["evm"],
			auth: "none",
			handle: ({ body }) =>
				body.kind === "invalid"
					? sandboxError(400, "Invalid JSON-RPC payload.")
					: ok(evm.handleRpc(body.value)),
		},
		{
			method: "GET",
			path: ["sandbox", "evm", "transfers"],
			auth: "none",
			handle: () => ok(evm.getState()),
		},
		{
			method: "POST",
			path: ["sandbox", "evm", "transfer"],
			auth: "none",
			handle: ({ body }) => {
				if (body.kind !== "json" || typeof body.value !== "object" || body.value === null) {
					return sandboxError(400, "Expected JSON object with to and amountBaseUnits.");
				}
				const payload = body.value as Record<string, unknown>;
				try {
					const transfer = evm.recordTransfer({
						to: String(payload.to ?? ""),
						amountBaseUnits: payload.amountBaseUnits as string | number,
						from: typeof payload.from === "string" ? payload.from : undefined,
						tokenAddress:
							typeof payload.tokenAddress === "string"
								? payload.tokenAddress
								: undefined,
						finalized:
							typeof payload.finalized === "boolean"
								? payload.finalized
								: undefined,
					});
					return ok(transfer);
				} catch (error) {
					return sandboxError(
						400,
						error instanceof Error ? error.message : String(error),
					);
				}
			},
		},
		{
			method: "POST",
			path: ["sandbox", "evm", "advance-blocks"],
			auth: "none",
			handle: ({ body }) => {
				const payload =
					body.kind === "json" && typeof body.value === "object" && body.value !== null
						? (body.value as Record<string, unknown>)
						: {};
				return ok(
					evm.advanceBlocks(
						typeof payload.count === "number" ? payload.count : 1,
						typeof payload.finalize === "boolean" ? payload.finalize : true,
					),
				);
			},
		},
		{
			method: "POST",
			path: ["solana"],
			auth: "none",
			handle: ({ body }) =>
				body.kind === "invalid"
					? sandboxError(400, "Invalid JSON-RPC payload.")
					: ok(solana.handleRpc(body.value)),
		},
		{
			method: "GET",
			path: ["sandbox", "solana", "transfers"],
			auth: "none",
			handle: () => ok(solana.getState()),
		},
		{
			method: "POST",
			path: ["sandbox", "solana", "transfer"],
			auth: "none",
			handle: ({ body }) => {
				if (body.kind !== "json" || typeof body.value !== "object" || body.value === null) {
					return sandboxError(400, "Expected JSON object with to and amountBaseUnits.");
				}
				const payload = body.value as Record<string, unknown>;
				try {
					const transfer = solana.recordTransfer({
						to: String(payload.to ?? ""),
						amountBaseUnits: payload.amountBaseUnits as string | number,
						from: typeof payload.from === "string" ? payload.from : undefined,
						mint: typeof payload.mint === "string" ? payload.mint : undefined,
						reference:
							typeof payload.reference === "string"
								? payload.reference
								: undefined,
						finalized:
							typeof payload.finalized === "boolean"
								? payload.finalized
								: undefined,
					});
					return ok(transfer);
				} catch (error) {
					return sandboxError(
						400,
						error instanceof Error ? error.message : String(error),
					);
				}
			},
		},
		{
			method: "POST",
			path: ["sandbox", "solana", "advance-slots"],
			auth: "none",
			handle: ({ body }) => {
				const payload =
					body.kind === "json" && typeof body.value === "object" && body.value !== null
						? (body.value as Record<string, unknown>)
						: {};
				return ok(
					solana.advanceSlots(
						typeof payload.count === "number" ? payload.count : 1,
						typeof payload.finalize === "boolean" ? payload.finalize : true,
					),
				);
			},
		},
		{
			method: "GET",
			path: ["sandbox", "tron", "transfers"],
			auth: "none",
			handle: () => ok(tron.getState()),
		},
		{
			method: "POST",
			path: ["sandbox", "tron", "transfer"],
			auth: "none",
			handle: ({ body }) => {
				if (body.kind !== "json" || typeof body.value !== "object" || body.value === null) {
					return sandboxError(400, "Expected JSON object with to and amountBaseUnits.");
				}
				const payload = body.value as Record<string, unknown>;
				try {
					const transfer = tron.recordTransfer({
						to: String(payload.to ?? ""),
						amountBaseUnits: payload.amountBaseUnits as string | number,
						from: typeof payload.from === "string" ? payload.from : undefined,
						contract:
							typeof payload.contract === "string"
								? payload.contract
								: undefined,
						finalized:
							typeof payload.finalized === "boolean"
								? payload.finalized
								: undefined,
					});
					return ok(transfer);
				} catch (error) {
					return sandboxError(
						400,
						error instanceof Error ? error.message : String(error),
					);
				}
			},
		},
		{
			method: "POST",
			path: ["sandbox", "tron", "advance-blocks"],
			auth: "none",
			handle: ({ body }) => {
				const payload =
					body.kind === "json" && typeof body.value === "object" && body.value !== null
						? (body.value as Record<string, unknown>)
						: {};
				return ok(
					tron.advanceBlocks(
						typeof payload.count === "number" ? payload.count : 1,
						typeof payload.finalize === "boolean" ? payload.finalize : true,
					),
				);
			},
		},
	];

	const unauthorized = (route: Route, request: Request): Reply | null => {
		const header = request.headers.get("authorization");
		if (route.auth === "basic") {
			return basicCredentials(header)
				? null
				: darajaError(
						400,
						"400.008.01",
						"Invalid Authentication passed",
						"Send Authorization: Basic base64(consumerKey:consumerSecret).",
					);
		}
		if (route.auth === "none") return null;
		const token = /^Bearer\s+(\S+)$/i.exec(header ?? "")?.[1];
		const expiresAt = token === undefined ? undefined : tokens.get(token);
		return expiresAt !== undefined && expiresAt > now().getTime()
			? null
			: darajaError(
					404,
					"404.001.03",
					"Invalid Access Token",
					token === undefined
						? "Send Authorization: Bearer <access_token> from /oauth/v1/generate."
						: "The access token is unknown or expired.",
				);
	};

	const answer = async (request: Request, url: URL): Promise<Reply> => {
		if (url.pathname.startsWith("/tron/")) {
			const subPath = url.pathname.slice("/tron".length);
			const parsedBody = await readBody(request);
			const tronReply = tron.handleRequest(
				request.method,
				subPath,
				parsedBody.kind === "json" ? parsedBody.value : null,
			);
			return {
				status: tronReply.status,
				body: tronReply.body,
				reason: null,
			};
		}
		const segments = url.pathname.split("/").filter((part) => part !== "");
		for (const route of routes) {
			if (route.method !== request.method) continue;
			const params = matchPath(route.path, segments);
			if (params === null) continue;
			const refused = unauthorized(route, request);
			if (refused) return refused;
			return route.handle({
				request,
				url,
				params,
				body: await readBody(request),
			});
		}
		return darajaError(
			404,
			"404.001.01",
			"Resource not found",
			`No ${request.method} ${url.pathname} on the sandbox.`,
		);
	};

	return {
		fetch: async (request) => {
			settleDue();
			const url = new URL(request.url);
			const reply = await answer(request, url);
			if (url.pathname !== "/sandbox/requests") {
				requestLog.push({
					at: now().toISOString(),
					method: request.method,
					path: url.pathname,
					status: reply.status,
					errorCode:
						reply.body !== null && "errorCode" in reply.body
							? String(reply.body.errorCode)
							: null,
					reason: reply.reason,
				});
				if (requestLog.length > REQUEST_LOG_LIMIT) requestLog.shift();
			}
			return reply.body === null
				? new Response(null, { status: reply.status })
				: Response.json(reply.body, { status: reply.status });
		},
		callbacksSettled: () => callbacks.idle(),
		reset,
		close: () => {
			for (const timer of timers.values()) clearTimeout(timer);
			timers.clear();
			callbacks.reset();
		},
		evm,
		solana,
		tron,
		daraja,
	};
};
