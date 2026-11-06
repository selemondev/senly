import {
	API_ERROR_GUIDANCE,
	ApiError,
	EndpointError,
	guidanceForErrorCode,
} from "@senly/errors";
import type { DatabaseDriverError } from "@senly/errors/types";
import type {
	EndpointContext,
	EndpointOptions,
	Status,
	StrictEndpoint,
} from "better-call";
import {
	APIError,
	createEndpoint,
	createRouter,
	generator,
	getHTML,
} from "better-call";
import * as z from "zod";

import { realClock } from "../context/clock";
import { runWithEndpointContext } from "../context/endpoint-context";
import type { ApiErrorEnvelope } from "../errors";
import { isSenlyPluginError } from "../plugins/runtime";
import { createRateLimiters } from "../redis/rate-limit";
import type { PaymentContext, PaymentRequestContext } from "../types/context";
import type { Awaitable } from "../types/helper";
import type { SenlyOptions } from "../types/init";
import type { RateLimiters } from "../types/redis";
import {
	getSchemaNameForValue,
	resolveResponseSchemaForVersion,
	resolveSchemaValueForVersion,
} from "../utils/schemas";
import type { ApiVersion } from "../utils/version";
import {
	createPaymentMiddleware,
	optionsMiddleware,
} from "./middlewares/middleware";
import { requestIdFor, withRequestIdHeader } from "./middlewares/request-id";
import { toPaymentEndpoints } from "./payment-endpoints";
import {
	approveAgentOrder,
	createAgentAuthorizationPolicy,
	createAgentIdentity,
	createAgentOrder,
	createAgentOrderCheckoutSession,
	createAgentQuote,
	listAgentAuthorizationPolicies,
	listAgentIdentities,
	listAgentOrderApprovals,
	listAgentOrders,
	listAgentQuotes,
	rejectAgentOrder,
	retrieveAgentAuthorizationPolicy,
	retrieveAgentIdentity,
	retrieveAgentOrder,
	retrieveAgentQuote,
	updateAgentAuthorizationPolicy,
	updateAgentIdentity,
} from "./routes/agents";
import {
	attachProductBenefit,
	createBenefit,
	deleteBenefit,
	deleteBenefitFile,
	detachProductBenefit,
	listBenefitFiles,
	listBenefits,
	listProductBenefits,
	retrieveBenefit,
	updateBenefit,
	uploadBenefitFile,
} from "./routes/benefits";
import {
	retrieveBenefitPortal,
	retrieveBenefitPortalFileDownload,
} from "./routes/benefits-portal";
import {
	createCheckoutSession,
	expireCheckoutSession,
	listCheckoutSessionLineItems,
	listCheckoutSessions,
	payCheckoutSessionByPublicToken,
	retrieveCheckoutSession,
	retrieveCheckoutSessionByPublicToken,
} from "./routes/checkout-sessions";
import {
	createCustomer,
	deleteCustomer,
	listCustomers,
	retrieveCustomer,
	retrieveCustomerState,
	retrieveCustomerStateByExternalId,
	updateCustomer,
} from "./routes/customers";
import {
	createDiscount,
	deleteDiscount,
	listDiscounts,
	retrieveDiscount,
	updateDiscount,
} from "./routes/discounts";
import { listEvents, retrieveEvent, streamEvents } from "./routes/events";
import {
	createInvoiceItem,
	deleteInvoiceItem,
	listInvoiceItems,
	retrieveInvoiceItem,
	updateInvoiceItem,
} from "./routes/invoice-items";
import {
	createInvoice,
	finalizeInvoice,
	listInvoices,
	markUncollectible,
	payInvoice,
	retrieveInvoice,
	updateInvoice,
	voidInvoice,
} from "./routes/invoices";
import {
	deactivateLicenseKeyActivation,
	listLicenseKeyActivations,
	listLicenseKeys,
	retrieveLicenseKey,
	updateLicenseKey,
	validateLicenseKey,
} from "./routes/license-keys";
import { streamLogs } from "./routes/logs";
import {
	createMeter,
	createMeterEvent,
	getMeterUsage,
	listMeterEvents,
	listMeters,
	retrieveMeter,
	retrieveMeterEvent,
	updateMeter,
} from "./routes/meters";
import {
	initiatePaymentByToken,
	retrievePaymentByToken,
	retrievePaymentStatusByToken,
} from "./routes/pay";
import {
	cancelPaymentIntent,
	confirmPaymentIntent,
	createPaymentIntent,
	listPaymentIntents,
	receiveDarajaCallback,
	retrievePaymentIntent,
	updatePaymentIntent,
} from "./routes/payment-intents";
import {
	attachPaymentMethod,
	createPaymentMethod,
	deletePaymentMethod,
	detachPaymentMethod,
	listPaymentMethods,
	retrievePaymentMethod,
	updatePaymentMethod,
} from "./routes/payment-methods";
import {
	createPriceTiers,
	deletePriceTiers,
	listPriceTiers,
	replacePriceTiers,
} from "./routes/price-tiers";
import {
	archivePrice,
	createPrice,
	listPrices,
	retrievePrice,
	updatePrice,
} from "./routes/prices";
import {
	createProduct,
	deleteProduct,
	listProducts,
	retrieveProduct,
	updateProduct,
} from "./routes/products";
import {
	receiveDarajaC2BConfirmation,
	receiveDarajaC2BValidation,
} from "./routes/providers/daraja-c2b";
import {
	cancelRefund,
	createRefund,
	listRefunds,
	processRefund,
	retrieveRefund,
} from "./routes/refunds";
import {
	createSubscriptionItem,
	deleteSubscriptionItem,
	listSubscriptionItems,
	retrieveSubscriptionItem,
	updateSubscriptionItem,
} from "./routes/subscription-items";
import {
	assignSubscriptionSeat,
	listSubscriptionSeats,
	revokeSubscriptionSeat,
} from "./routes/subscription-seats";
import {
	cancelSubscription,
	createSubscription,
	listSubscriptions,
	pauseSubscription,
	resumeSubscription,
	retrieveSubscription,
	updateSubscription,
} from "./routes/subscriptions";
import {
	advanceTestClock,
	createTestClock,
	deleteTestClock,
	listTestClocks,
	queueTestClockOutcomes,
	retrieveTestClock,
	simulateTestClockPaybill,
} from "./routes/test-clocks";
import {
	createUsageRecord,
	listUsageRecords,
	retrieveUsageRecord,
} from "./routes/usage-records";
import {
	listWebhookDeliveries,
	replayWebhookDelivery,
	retrieveWebhookDelivery,
} from "./routes/webhook-deliveries";
import {
	createWebhookEndpoint,
	deleteWebhookEndpoint,
	listWebhookEndpoints,
	retrieveWebhookEndpoint,
	updateWebhookEndpoint,
} from "./routes/webhooks";
import { apiErrorType } from "./utils/error-type";
import {
	type InputLocation,
	readValidationErrors,
	rejectRouterValidation,
	validationErrorsSchema,
	validationFailure,
} from "./utils/validation-errors";

const createEndpointWithOptions = createEndpoint.create({
	use: [optionsMiddleware],
});

const isRecord = (value: unknown): value is Record<string, unknown> => {
	return typeof value === "object" && value !== null;
};

const extractDatabaseDriverError = (
	cause: unknown,
): DatabaseDriverError | null => {
	let currentError = cause as DatabaseDriverError | undefined;

	while (currentError) {
		if (currentError.code || currentError.constraint || currentError.detail) {
			return currentError;
		}

		currentError = currentError.cause as DatabaseDriverError | undefined;
	}

	return null;
};

const extractConstraintField = (
	databaseError: DatabaseDriverError,
): string | undefined => {
	const detailMatch = databaseError.detail?.match(/Key \(([^)]+)\)=/);

	if (detailMatch?.[1]) {
		return detailMatch[1];
	}

	return databaseError.column;
};

const normalizeRequestFieldName = (
	field: string,
	body?: Record<string, unknown>,
): string => {
	if (field === "email" && body && "email" in body) {
		return "email";
	}

	return field;
};

const formatResourceName = (table?: string): string => {
	if (!table) return "Resource";

	const singularName = table.endsWith("s") ? table.slice(0, -1) : table;

	return singularName
		.replace(/_/g, " ")
		.replace(/\b\w/g, (character) => character.toUpperCase());
};

const formatErrorCodePrefix = (resource: string): string => {
	return resource.toUpperCase().replace(/\s+/g, "_");
};

const getEndpointErrorDetails = (cause: unknown) => {
	if (cause instanceof EndpointError) {
		return {
			originalError: cause.cause,
			requestContext: cause.requestContext,
		};
	}

	return {
		originalError: cause,
		requestContext: undefined,
	};
};

const formatFieldName = (field: string): string => {
	return field.replace(/_/g, " ");
};

const createPersistenceApiError = (cause: unknown): ApiError | null => {
	const { originalError, requestContext } = getEndpointErrorDetails(cause);
	const databaseError = extractDatabaseDriverError(originalError);

	if (!databaseError) {
		return null;
	}

	const rawField = extractConstraintField(databaseError);

	const field = rawField
		? normalizeRequestFieldName(rawField, requestContext?.body)
		: undefined;
	const requestId = requestContext?.requestId;
	const withDriverCause = (error: ApiError) =>
		Object.defineProperty(error, "cause", {
			value: databaseError,
			enumerable: false,
			writable: true,
			configurable: true,
		});

	const resource = formatResourceName(databaseError.table);
	const errorCodePrefix = formatErrorCodePrefix(resource);

	if (databaseError.code === "23505") {
		return withDriverCause(
			new ApiError(
				field
					? `${resource} with this ${formatFieldName(field)} already exists`
					: `${resource} already exists`,
				`${errorCodePrefix}_ALREADY_EXISTS`,
				409,
				field ? { field } : undefined,
				requestId,
			),
		);
	}

	if (databaseError.code === "23514") {
		return withDriverCause(
			new ApiError(
				field
					? `Invalid value for '${field}'`
					: "The request violates a database constraint",
				"DATABASE_CONSTRAINT_VIOLATION",
				400,
				field ? { field } : undefined,
				requestId,
			),
		);
	}

	if (databaseError.code === "23502") {
		const missingField = databaseError.column;

		return withDriverCause(
			new ApiError(
				missingField
					? `Missing required field '${missingField}'`
					: "A required field is missing",
				"REQUIRED_FIELD_MISSING",
				400,
				missingField ? { field: missingField } : undefined,
				requestId,
			),
		);
	}

	return null;
};

const logPersistenceRefusal = (
	logger: PaymentContext["logger"],
	request: Request,
	requestId: string,
	refusal: ApiError,
) => {
	const driver = refusal.cause as DatabaseDriverError;
	try {
		logger.warn(
			`Postgres refused the write with ${driver.code}; answered ${refusal.statusCode} ${refusal.errorCode}.`,
			{
				request_id: requestId,
				route: `${request.method} ${new URL(request.url).pathname}`,
				outcome: "failed",
				error: { code: refusal.errorCode, statusCode: refusal.statusCode },
				details: {
					sql_state: driver.code,
					table: driver.table,
					constraint: driver.constraint,
					column: driver.column,
					key: extractConstraintField(driver),
				},
			},
		);
	} catch {
		// A failing logger costs this line, never the 4xx envelope.
	}
};

const responseHeaders = (
	status: number,
	headers: Record<string, string> | undefined,
	waitSeconds: number | undefined,
): Record<string, string> | undefined => {
	if (
		status !== 503 ||
		waitSeconds === undefined ||
		Object.keys(headers ?? {}).some(
			(key) => key.toLowerCase() === "retry-after",
		)
	) {
		return headers;
	}
	return {
		...headers,
		"Retry-After": String(Math.max(1, Math.ceil(waitSeconds))),
	};
};

const serializeApiError = (apiError: ApiError, requestId: string): Response => {
	const status = apiError.statusCode ?? 500;
	const { param, location, errors, ...context } = apiError.context ?? {};
	const validationErrors = validationErrorsSchema.safeParse(errors);
	const guidance =
		apiError.guidance ?? guidanceForErrorCode(apiError.errorCode);
	return Response.json(
		{
			error: {
				type: apiErrorType(status, context.type),
				code: apiError.errorCode,
				status,
				message: apiError.message,
				...(typeof param === "string" && { param }),
				...(typeof location === "string" && { location }),
				...(validationErrors.success && { errors: validationErrors.data }),
				request_id: apiError.requestId ?? requestId,
				timestamp: apiError.timestamp ?? realClock.now().getTime(),
				...(Object.keys(context).length > 0 && { context }),
				...guidance,
			},
		} satisfies ApiErrorEnvelope,
		{
			status,
			headers: responseHeaders(
				status,
				apiError.headers,
				guidance?.agent.wait_seconds,
			),
		},
	);
};

const parseValidationError = (error: APIError) => {
	if (
		String(error.status) !== "VALIDATION_ERROR" &&
		error.body?.code !== "VALIDATION_ERROR"
	) {
		return null;
	}
	const errors = readValidationErrors(error.body, error.message);
	const [first] = errors;
	return {
		param: first?.param ?? "body",
		location: first?.location ?? "body",
		message: first?.message ?? "The request is not valid.",
		errors,
	};
};

export const toCallError = (thrown: unknown): unknown => {
	const persistenceError = createPersistenceApiError(thrown);
	if (persistenceError) return persistenceError;

	const error = thrown instanceof EndpointError ? thrown.cause : thrown;
	if (!(error instanceof APIError)) return error;

	const validation = parseValidationError(error);
	if (validation) {
		return new ApiError(validation.message, "VALIDATION_ERROR", 400, {
			param: validation.param,
			location: validation.location,
			errors: validation.errors,
		});
	}
	return new ApiError(
		error.body?.message ?? error.message,
		String(error.body?.code ?? error.status),
		// SAFETY: better-call derives `statusCode` from the same HTTP status table `Status` lists.
		error.statusCode as Status,
	);
};

const parseVersionedInput = (
	location: InputLocation,
	schema: z.ZodTypeAny,
	value: unknown,
) => {
	const result = schema.safeParse(value, { reportInput: true });

	if (result.success) {
		return result.data;
	}

	throw validationFailure(location, result.error.issues, true);
};

type VersionedInput = { body?: unknown; query?: unknown };

const parseVersionedInputs = (
	options: EndpointOptions,
	version: ApiVersion,
	input: { body: unknown; query: unknown },
): VersionedInput => {
	const parsed: VersionedInput = {};

	if (options.body) {
		const bodySchema = resolveSchemaValueForVersion(version, options.body);
		if ("safeParse" in (bodySchema as object)) {
			parsed.body = parseVersionedInput(
				"body",
				bodySchema as z.ZodTypeAny,
				input.body,
			);
		}
	}

	if (options.query) {
		const querySchema = resolveSchemaValueForVersion(version, options.query);
		if ("safeParse" in (querySchema as object)) {
			parsed.query = parseVersionedInput(
				"query",
				querySchema as z.ZodTypeAny,
				input.query,
			);
		}
	}

	return parsed;
};

const hasVersionedInputs = (options: EndpointOptions) =>
	Boolean(
		getSchemaNameForValue(options.body) || getSchemaNameForValue(options.query),
	);

const buildVersionedValidationMiddleware = (options: EndpointOptions) => {
	if (!hasVersionedInputs(options)) {
		return null;
	}

	return createPaymentMiddleware(async (ctx) => {
		parseVersionedInputs(options, ctx.context.options.version!, ctx);
		return {};
	});
};

const buildRuntimeEndpointOptions = <Opts extends EndpointOptions>(
	options: Opts,
): Opts => {
	const versionedValidationMiddleware =
		buildVersionedValidationMiddleware(options);
	if (!versionedValidationMiddleware) {
		return options;
	}

	const bodySchemaName = getSchemaNameForValue(options.body);
	const querySchemaName = getSchemaNameForValue(options.query);

	return {
		...options,
		body: bodySchemaName ? z.any() : options.body,
		query: querySchemaName ? z.any() : options.query,
		metadata: {
			...options.metadata,
			senly: {
				...(bodySchemaName && { bodySchemaName }),
				...(querySchemaName && { querySchemaName }),
			},
		},
		use: [...(options.use || []), versionedValidationMiddleware],
	};
};

export const createEndpointTree = (rateLimiters: RateLimiters) => {
	return {
		agents: {
			identities: {
				create: createAgentIdentity(rateLimiters),
				retrieve: retrieveAgentIdentity(rateLimiters),
				update: updateAgentIdentity(rateLimiters),
				list: listAgentIdentities(rateLimiters),
			},
			policies: {
				create: createAgentAuthorizationPolicy(rateLimiters),
				retrieve: retrieveAgentAuthorizationPolicy(rateLimiters),
				update: updateAgentAuthorizationPolicy(rateLimiters),
				list: listAgentAuthorizationPolicies(rateLimiters),
			},
			quotes: {
				create: createAgentQuote(rateLimiters),
				retrieve: retrieveAgentQuote(rateLimiters),
				list: listAgentQuotes(rateLimiters),
			},
			orders: {
				create: createAgentOrder(rateLimiters),
				retrieve: retrieveAgentOrder(rateLimiters),
				list: listAgentOrders(rateLimiters),
				approve: approveAgentOrder(rateLimiters),
				reject: rejectAgentOrder(rateLimiters),
				listApprovals: listAgentOrderApprovals(rateLimiters),
				createCheckoutSession: createAgentOrderCheckoutSession(rateLimiters),
			},
		},
		customers: {
			create: createCustomer(rateLimiters),
			retrieve: retrieveCustomer(rateLimiters),
			update: updateCustomer(rateLimiters),
			delete: deleteCustomer(rateLimiters),
			list: listCustomers(rateLimiters),
			state: retrieveCustomerState(rateLimiters),
			stateByExternalId: retrieveCustomerStateByExternalId(rateLimiters),
		},
		checkout: {
			sessions: {
				create: createCheckoutSession(rateLimiters),
				retrieve: retrieveCheckoutSession(rateLimiters),
				retrieveByPublicToken:
					retrieveCheckoutSessionByPublicToken(rateLimiters),
				payByPublicToken: payCheckoutSessionByPublicToken(rateLimiters),
				list: listCheckoutSessions(rateLimiters),
				expire: expireCheckoutSession(rateLimiters),
				listLineItems: listCheckoutSessionLineItems(rateLimiters),
			},
		},
		products: {
			create: createProduct(rateLimiters),
			retrieve: retrieveProduct(rateLimiters),
			update: updateProduct(rateLimiters),
			delete: deleteProduct(rateLimiters),
			list: listProducts(rateLimiters),
			benefits: {
				attach: attachProductBenefit(rateLimiters),
				detach: detachProductBenefit(rateLimiters),
				list: listProductBenefits(rateLimiters),
			},
		},
		benefits: {
			create: createBenefit(rateLimiters),
			retrieve: retrieveBenefit(rateLimiters),
			update: updateBenefit(rateLimiters),
			delete: deleteBenefit(rateLimiters),
			list: listBenefits(rateLimiters),
			files: {
				upload: uploadBenefitFile(rateLimiters),
				list: listBenefitFiles(rateLimiters),
				delete: deleteBenefitFile(rateLimiters),
			},
		},
		benefitsPortal: {
			retrieve: retrieveBenefitPortal(rateLimiters),
			fileDownload: retrieveBenefitPortalFileDownload(rateLimiters),
		},
		licenseKeys: {
			validate: validateLicenseKey(rateLimiters),
			retrieve: retrieveLicenseKey(rateLimiters),
			list: listLicenseKeys(rateLimiters),
			update: updateLicenseKey(rateLimiters),
			listActivations: listLicenseKeyActivations(rateLimiters),
			deactivateActivation: deactivateLicenseKeyActivation(rateLimiters),
		},
		discounts: {
			create: createDiscount(rateLimiters),
			retrieve: retrieveDiscount(rateLimiters),
			update: updateDiscount(rateLimiters),
			delete: deleteDiscount(rateLimiters),
			list: listDiscounts(rateLimiters),
		},
		subscriptions: {
			create: createSubscription(rateLimiters),
			retrieve: retrieveSubscription(rateLimiters),
			update: updateSubscription(rateLimiters),
			cancel: cancelSubscription(rateLimiters),
			pause: pauseSubscription(rateLimiters),
			resume: resumeSubscription(rateLimiters),
			list: listSubscriptions(rateLimiters),
		},
		subscriptionItems: {
			create: createSubscriptionItem(rateLimiters),
			retrieve: retrieveSubscriptionItem(rateLimiters),
			update: updateSubscriptionItem(rateLimiters),
			delete: deleteSubscriptionItem(rateLimiters),
			list: listSubscriptionItems(rateLimiters),
			seats: {
				assign: assignSubscriptionSeat(rateLimiters),
				revoke: revokeSubscriptionSeat(rateLimiters),
				list: listSubscriptionSeats(rateLimiters),
			},
		},
		prices: {
			create: createPrice(rateLimiters),
			retrieve: retrievePrice(rateLimiters),
			update: updatePrice(rateLimiters),
			archive: archivePrice(rateLimiters),
			list: listPrices(rateLimiters),
			tiers: {
				create: createPriceTiers(rateLimiters),
				replace: replacePriceTiers(rateLimiters),
				list: listPriceTiers(rateLimiters),
				delete: deletePriceTiers(rateLimiters),
			},
		},
		paymentMethods: {
			create: createPaymentMethod(rateLimiters),
			retrieve: retrievePaymentMethod(rateLimiters),
			update: updatePaymentMethod(rateLimiters),
			attach: attachPaymentMethod(rateLimiters),
			detach: detachPaymentMethod(rateLimiters),
			delete: deletePaymentMethod(rateLimiters),
			list: listPaymentMethods(rateLimiters),
		},
		invoices: {
			create: createInvoice(rateLimiters),
			retrieve: retrieveInvoice(rateLimiters),
			update: updateInvoice(rateLimiters),
			finalize: finalizeInvoice(rateLimiters),
			pay: payInvoice(rateLimiters),
			void: voidInvoice(rateLimiters),
			markUncollectible: markUncollectible(rateLimiters),
			list: listInvoices(rateLimiters),
		},
		invoiceItems: {
			create: createInvoiceItem(rateLimiters),
			retrieve: retrieveInvoiceItem(rateLimiters),
			update: updateInvoiceItem(rateLimiters),
			delete: deleteInvoiceItem(rateLimiters),
			list: listInvoiceItems(rateLimiters),
		},
		pay: {
			retrieve: retrievePaymentByToken(rateLimiters),
			status: retrievePaymentStatusByToken(rateLimiters),
			initiate: initiatePaymentByToken(rateLimiters),
		},
		paymentIntents: {
			create: createPaymentIntent(rateLimiters),
			retrieve: retrievePaymentIntent(rateLimiters),
			update: updatePaymentIntent(rateLimiters),
			list: listPaymentIntents(rateLimiters),
			confirm: confirmPaymentIntent(rateLimiters),
			cancel: cancelPaymentIntent(rateLimiters),
			callback: receiveDarajaCallback(),
		},
		refunds: {
			create: createRefund(rateLimiters),
			retrieve: retrieveRefund(rateLimiters),
			list: listRefunds(rateLimiters),
			process: processRefund(rateLimiters),
			cancel: cancelRefund(rateLimiters),
		},
		providers: {
			daraja: {
				c2b: {
					validation: receiveDarajaC2BValidation(),
					confirmation: receiveDarajaC2BConfirmation(),
				},
			},
		},
		webhooks: {
			create: createWebhookEndpoint(rateLimiters),
			retrieve: retrieveWebhookEndpoint(rateLimiters),
			update: updateWebhookEndpoint(rateLimiters),
			delete: deleteWebhookEndpoint(rateLimiters),
			list: listWebhookEndpoints(rateLimiters),
		},
		webhookDeliveries: {
			retrieve: retrieveWebhookDelivery(rateLimiters),
			list: listWebhookDeliveries(rateLimiters),
			replay: replayWebhookDelivery(rateLimiters),
		},
		events: {
			retrieve: retrieveEvent(rateLimiters),
			list: listEvents(rateLimiters),
			stream: streamEvents(rateLimiters),
		},
		logs: {
			stream: streamLogs(rateLimiters),
		},
		usageRecords: {
			create: createUsageRecord(rateLimiters),
			retrieve: retrieveUsageRecord(rateLimiters),
			list: listUsageRecords(rateLimiters),
		},
		meters: {
			create: createMeter(rateLimiters),
			retrieve: retrieveMeter(rateLimiters),
			update: updateMeter(rateLimiters),
			list: listMeters(rateLimiters),
			usage: getMeterUsage(rateLimiters),
		},
		meterEvents: {
			create: createMeterEvent(rateLimiters),
			retrieve: retrieveMeterEvent(rateLimiters),
			list: listMeterEvents(rateLimiters),
		},
		testClocks: {
			create: createTestClock(rateLimiters),
			list: listTestClocks(rateLimiters),
			retrieve: retrieveTestClock(rateLimiters),
			delete: deleteTestClock(rateLimiters),
			advance: advanceTestClock(rateLimiters),
			queueOutcomes: queueTestClockOutcomes(rateLimiters),
			simulatePaybill: simulateTestClockPaybill(rateLimiters),
		},
	} as const;
};

export type SenlyEndpointTree = ReturnType<typeof createEndpointTree>;

const flattenEndpoints = (
	obj: Record<string, unknown>,
	prefix = "",
): Record<string, unknown> => {
	const result: Record<string, unknown> = {};

	for (const [key, value] of Object.entries(obj)) {
		const flatKey = prefix ? `${prefix}.${key}` : key;

		if (typeof value === "object" && value !== null && !("path" in value)) {
			Object.assign(
				result,
				flattenEndpoints(value as Record<string, unknown>, flatKey),
			);
		} else {
			result[flatKey] = value;
		}
	}

	return result;
};

export const getEndpoints = <O extends SenlyOptions>(
	ctx: Awaitable<PaymentContext<O>>,
	rateLimiters: RateLimiters,
) => {
	const endpoints = createEndpointTree(rateLimiters);
	const api = toPaymentEndpoints(
		endpoints,
		ctx as unknown as Awaitable<PaymentContext>,
	);

	return { api: api as typeof endpoints, flat: flattenEndpoints(endpoints) };
};

export const getRouterEndpoints = <O extends SenlyOptions>(
	ctx: PaymentContext<O>,
): Record<string, unknown> =>
	flattenEndpoints({
		...createEndpointTree(createRateLimiters(ctx.options)),
		...ctx.pluginNamespaces,
	});

const REFERENCE_PAGE = {
	title: "Senly API",
	description: "Senly API Description",
	theme: "dark",
};

const createReferenceEndpoint = (flat: Record<string, unknown>) => {
	const documented = Object.fromEntries(
		Object.entries(flat).filter(([, endpoint]) => {
			const options =
				typeof endpoint === "function" && "options" in endpoint
					? endpoint.options
					: null;
			return !(
				isRecord(options) &&
				isRecord(options.metadata) &&
				options.metadata.hideFromReference === true
			);
		}),
	) as Parameters<typeof generator>[0];

	return createEndpoint(
		"/reference",
		{ method: "GET" },
		async () =>
			new Response(getHTML(await generator(documented), REFERENCE_PAGE), {
				headers: { "Content-Type": "text/html" },
			}),
	);
};

export const router = <O extends SenlyOptions>(ctx: PaymentContext<O>) => {
	const flat = getRouterEndpoints(ctx);
	flat.openapi = createReferenceEndpoint(flat);
	const basePath = new URL(ctx.baseURL).pathname;

	return createRouter(flat as Parameters<typeof createRouter>[0], {
		routerContext: ctx,
		openapi: { disabled: true },
		basePath,
		routerMiddleware: [],
		allowedMediaTypes: ["application/json", "text/event-stream"],
		onResponse: (response, request) =>
			withRequestIdHeader(response, requestIdFor(request)),
		onError: (thrown, request) => {
			const requestId = requestIdFor(request);
			const persistenceError = createPersistenceApiError(thrown);

			if (persistenceError) {
				logPersistenceRefusal(ctx.logger, request, requestId, persistenceError);
				return serializeApiError(persistenceError, requestId);
			}

			const error = thrown instanceof EndpointError ? thrown.cause : thrown;

			if (error instanceof APIError) {
				const validation = parseValidationError(error);
				if (validation) {
					return Response.json(
						{
							error: {
								type: "invalid_request_error",
								code: "VALIDATION_ERROR",
								status: 400,
								message: validation.message,
								param: validation.param,
								location: validation.location,
								errors: validation.errors,
								request_id: requestId,
								timestamp: realClock.now().getTime(),
								...API_ERROR_GUIDANCE.VALIDATION_ERROR,
							},
						} satisfies ApiErrorEnvelope,
						{ status: 400 },
					);
				}
				// better-call raises BAD_REQUEST only when the JSON body fails to parse.
				const invalidJson = error.body?.code === "BAD_REQUEST";
				const code = invalidJson
					? "INVALID_JSON"
					: String(error.body?.code ?? error.status);
				const guidance = guidanceForErrorCode(code);
				return Response.json(
					{
						error: {
							type: apiErrorType(error.statusCode),
							code,
							status: error.statusCode,
							message: invalidJson
								? "The request body is not valid JSON."
								: (error.body?.message ?? error.message),
							request_id: requestId,
							timestamp: realClock.now().getTime(),
							...guidance,
						},
					} satisfies ApiErrorEnvelope,
					{ status: error.statusCode },
				);
			}

			if (error instanceof ApiError || (error as Error)?.name === "API_ERROR") {
				return serializeApiError(error as ApiError, requestId);
			}
			if (isSenlyPluginError(error)) {
				return Response.json(
					{
						error: {
							type: "plugin_error",
							code: error.code,
							status: error.statusCode,
							message: error.message,
							plugin_id: error.pluginId,
							request_id: requestId,
							timestamp: realClock.now().getTime(),
						},
					} satisfies ApiErrorEnvelope,
					{ status: error.statusCode },
				);
			}
			try {
				ctx.logger.error(
					error instanceof Error ? error : new Error(String(error)),
					{
						request_id: requestId,
						route: `${request.method} ${new URL(request.url).pathname}`,
					},
				);
			} catch {
				// A failing logger must not replace the 500 envelope with a thrown error.
			}
			return Response.json(
				{
					error: {
						type: "api_error",
						code: "INTERNAL_SERVER_ERROR",
						status: 500,
						message: "An unexpected error occurred",
						request_id: requestId,
						timestamp: realClock.now().getTime(),
						...API_ERROR_GUIDANCE.INTERNAL_SERVER_ERROR,
					},
				} satisfies ApiErrorEnvelope,
				{ status: 500 },
			);
		},
	});
};

type EndpointHandler<
	Path extends string,
	Options extends EndpointOptions,
	R,
> = (
	context: EndpointContext<Path, Options, PaymentRequestContext>,
) => Promise<R>;

type PaymentEndpointOptions = EndpointOptions & { params?: z.ZodTypeAny };

type WithListURL<R> = R extends { object: "list" } ? R & { url: string } : R;

export function createPaymentEndpoint<
	Path extends string,
	Options extends PaymentEndpointOptions,
	R,
>(
	path: Path,
	options: Options,
	handler: EndpointHandler<Path, Options, R>,
): StrictEndpoint<Path, Options, WithListURL<R>>;

export function createPaymentEndpoint<
	Path extends string,
	Opts extends PaymentEndpointOptions,
	R,
>(path: Path, options: Opts, handler: EndpointHandler<Path, Opts, R>) {
	const runtimeOptions = {
		...buildRuntimeEndpointOptions(options),
		onValidationError: rejectRouterValidation,
	};
	const versioned = hasVersionedInputs(options);
	const runHandler = async (
		ctx: EndpointContext<Path, Opts, PaymentRequestContext>,
	) => {
		if (versioned) {
			const parsed = parseVersionedInputs(
				options,
				ctx.context.options!.version!,
				ctx,
			);
			const runtimeCtx: { body: unknown; query: unknown } = ctx;
			if ("body" in parsed) runtimeCtx.body = parsed.body;
			if ("query" in parsed) runtimeCtx.query = parsed.query;
		}

		try {
			if (options.params) {
				const paramsSchema = resolveSchemaValueForVersion(
					ctx.context.options!.version!,
					options.params,
				);
				const runtimeParams: { params: unknown } = ctx;
				runtimeParams.params = parseVersionedInput(
					"path",
					paramsSchema as z.ZodTypeAny,
					ctx.params,
				);
			}

			const result = await runWithEndpointContext(
				ctx as unknown as Parameters<typeof runWithEndpointContext>[0],
				() => handler(ctx),
			);

			if (result instanceof Response) {
				return result;
			}

			const payload =
				isRecord(result) && result._flag === "json" && "body" in result
					? result.body
					: result;
			if (isRecord(payload) && payload.object === "list") {
				const basePath = (
					URL.canParse(ctx.context.baseURL)
						? new URL(ctx.context.baseURL).pathname
						: (ctx.context.options?.basePath ?? "")
				).replace(/\/$/, "");
				const params: Record<string, unknown> = isRecord(ctx.params)
					? ctx.params
					: {};
				payload.url = `${basePath}${ctx.path.replace(
					/:(\w+)/g,
					(segment, name: string) =>
						typeof params[name] === "string"
							? encodeURIComponent(params[name])
							: segment,
				)}`;
			}

			const responseSchema = resolveResponseSchemaForVersion(
				ctx.context.options!.version!,
				options,
			);

			if (responseSchema && "parse" in (responseSchema as object)) {
				return (responseSchema as z.ZodTypeAny).parse(payload);
			}

			return result;
		} catch (error) {
			throw new EndpointError(error, {
				path: ctx.path,
				method: ctx.request?.method,
				body: isRecord(ctx.body) ? ctx.body : undefined,
				requestId: ctx.context.requestId,
			});
		}
	};

	return createEndpointWithOptions(path, runtimeOptions, runHandler);
}

export type PaymentEndpoint<
	Path extends string,
	Opts extends EndpointOptions,
	R,
> = ReturnType<typeof createPaymentEndpoint<Path, Opts, R>>;
export type PaymentMiddleware = ReturnType<typeof createPaymentMiddleware>;
