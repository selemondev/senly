import {
	commonHeaders,
	endingBeforeDescription,
	startingAfterDescription,
} from "@/core/api/constant";
import { requestIdMiddleware } from "@/core/api/middlewares/request-id";
import { versionMiddleware } from "@/core/api/middlewares/version";
import { openapi } from "@/core/api/utils/openapi";
import {
	errorSchema,
	internalErrorResponse,
	rateLimitResponse,
} from "@/core/api/utils/openapi-responses";
import { buildLedgerBalances } from "@/core/ledger/balances";
import { ledgerEntriesCsv, listLedgerEntryPage } from "@/core/ledger/entries";
import type {
	LedgerBalanceRequest,
	LedgerEntryExportRequest,
	LedgerEntryListRequest,
	LedgerFindingListRequest,
} from "@/core/schemas";
import {
	ledgerBalanceRequestSchema,
	ledgerEntryExportRequestSchema,
	ledgerEntryListRequestSchema,
	ledgerFindingListRequestSchema,
	PUBLISHED_CURRENCIES,
	PUBLISHED_LEDGER_ACCOUNTS,
} from "@/core/schemas";
import type { RateLimiters } from "@/core/types/redis";

import { createPaymentEndpoint } from "../..";

const filterParameters = [
	{
		name: "account",
		in: "query",
		required: false,
		schema: {
			type: "string",
			enum: [...PUBLISHED_LEDGER_ACCOUNTS],
		},
		description: "Only entries posted to this ledger account.",
	},
	{
		name: "created_gte",
		in: "query",
		required: false,
		schema: { type: "integer" },
		description: "Only entries created at or after this unix time.",
	},
	{
		name: "created_lt",
		in: "query",
		required: false,
		schema: { type: "integer" },
		description: "Only entries created before this unix time.",
	},
	{
		name: "source_type",
		in: "query",
		required: false,
		schema: { type: "string", maxLength: 50 },
		description:
			"Only entries posted for this kind of record: payment_intent, refund, customer_balance_transaction, invoice, invoice_void, revenue_recognition or credit_note.",
	},
	{
		name: "source_id",
		in: "query",
		required: false,
		schema: { type: "string", maxLength: 255 },
		description:
			"Only entries posted for this record. Requires source_type. A payment intent or refund id may carry its pi_ or ref_ prefix.",
	},
];

export const listLedgerEntries = (rateLimiter: RateLimiters) =>
	createPaymentEndpoint(
		"/ledger/entries",
		{
			method: "GET",
			operationId: "listLedgerEntries",
			use: [versionMiddleware, requestIdMiddleware, rateLimiter.read],
			query: ledgerEntryListRequestSchema,
			metadata: {
				$Infer: { query: {} as LedgerEntryListRequest },
				openapi: openapi({
					summary: "List ledger entries",
					description:
						"Double-entry ledger legs, newest first. Every money movement posts a balanced group of legs that share an entry_group_id. Amounts are minor units of each entry's currency.",
					tags: ["Ledger"],
					parameters: [
						...filterParameters,
						{
							name: "limit",
							in: "query",
							required: false,
							schema: {
								type: "integer",
								minimum: 1,
								maximum: 100,
								default: 10,
							},
							description: "Number of entries to return. Between 1 and 100.",
						},
						{
							name: "starting_after",
							in: "query",
							required: false,
							schema: { type: "string" },
							description: startingAfterDescription,
						},
						{
							name: "ending_before",
							in: "query",
							required: false,
							schema: { type: "string" },
							description: endingBeforeDescription,
						},
					],
					responses: {
						"200": {
							description: "Ledger entries listed",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: { $ref: "#/components/schemas/LedgerEntryList" },
								},
							},
						},
						"400": {
							description: "Invalid query parameters",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema(
										"invalid_request_error",
										["VALIDATION_ERROR", "INVALID_CURSOR"],
										{ includeParam: true },
									),
								},
							},
						},
						"429": rateLimitResponse,
						"500": internalErrorResponse,
					},
				}),
			},
		},
		async (ctx) => {
			const { limit, starting_after, ending_before, ...filter } = ctx.query;
			return ctx.json(
				await listLedgerEntryPage(ctx.context.adapter, filter, {
					limit,
					starting_after,
					ending_before,
				}),
				{ status: 200 },
			);
		},
	);

export const exportLedgerEntries = (rateLimiter: RateLimiters) =>
	createPaymentEndpoint(
		"/ledger/entries/export",
		{
			method: "GET",
			operationId: "exportLedgerEntries",
			use: [versionMiddleware, requestIdMiddleware, rateLimiter.read],
			query: ledgerEntryExportRequestSchema,
			metadata: {
				$Infer: { query: {} as LedgerEntryExportRequest },
				openapi: openapi({
					summary: "Export ledger entries as CSV",
					description:
						"Every ledger entry that matches the filters, oldest first, as a CSV file with a header row. Amounts are minor units of each entry's currency; created_at is ISO 8601 UTC.",
					tags: ["Ledger"],
					parameters: filterParameters,
					responses: {
						"200": {
							description: "CSV file of ledger entries",
							headers: { ...commonHeaders },
							content: { "text/csv": { schema: { type: "string" } } },
						},
						"400": {
							description: "Invalid query parameters",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema(
										"invalid_request_error",
										["VALIDATION_ERROR"],
										{ includeParam: true },
									),
								},
							},
						},
						"429": rateLimitResponse,
						"500": internalErrorResponse,
					},
				}),
			},
		},
		async (ctx) =>
			new Response(ledgerEntriesCsv(ctx.context.adapter, ctx.query), {
				status: 200,
				headers: {
					"Content-Type": "text/csv; charset=utf-8",
					"Content-Disposition": 'attachment; filename="ledger-entries.csv"',
				},
			}),
	);

export const listLedgerFindings = (rateLimiter: RateLimiters) =>
	createPaymentEndpoint(
		"/ledger/findings",
		{
			method: "GET",
			operationId: "listLedgerFindings",
			use: [versionMiddleware, requestIdMiddleware, rateLimiter.read],
			query: ledgerFindingListRequestSchema,
			metadata: {
				$Infer: { query: {} as LedgerFindingListRequest },
				openapi: openapi({
					summary: "List ledger findings",
					description:
						"Unresolved findings from the ledger check that runs every 5 minutes, newest first. Each finding names the broken invariant and carries its evidence. A finding leaves the list once a later check no longer reports it. A new finding sends one ledger.finding_detected webhook event.",
					tags: ["Ledger"],
					parameters: [
						{
							name: "limit",
							in: "query",
							required: false,
							schema: {
								type: "integer",
								minimum: 1,
								maximum: 100,
								default: 10,
							},
							description: "Number of findings to return. Between 1 and 100.",
						},
						{
							name: "starting_after",
							in: "query",
							required: false,
							schema: { type: "string" },
							description: startingAfterDescription,
						},
						{
							name: "ending_before",
							in: "query",
							required: false,
							schema: { type: "string" },
							description: endingBeforeDescription,
						},
					],
					responses: {
						"200": {
							description: "Ledger findings listed",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: { $ref: "#/components/schemas/LedgerFindingList" },
								},
							},
						},
						"400": {
							description: "Invalid query parameters",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema(
										"invalid_request_error",
										["VALIDATION_ERROR", "INVALID_CURSOR"],
										{ includeParam: true },
									),
								},
							},
						},
						"429": rateLimitResponse,
						"500": internalErrorResponse,
					},
				}),
			},
		},
		async (ctx) => {
			const { limit, starting_after, ending_before } = ctx.query;
			return ctx.json(
				await ctx.context.internalAdapter.listLedgerFindings(
					limit,
					starting_after,
					ending_before,
				),
				{ status: 200 },
			);
		},
	);

export const retrieveLedgerBalances = (rateLimiter: RateLimiters) =>
	createPaymentEndpoint(
		"/ledger/balances",
		{
			method: "GET",
			operationId: "retrieveLedgerBalances",
			use: [versionMiddleware, requestIdMiddleware, rateLimiter.read],
			query: ledgerBalanceRequestSchema,
			metadata: {
				$Infer: { query: {} as LedgerBalanceRequest },
				openapi: openapi({
					summary: "Retrieve ledger balances",
					description:
						"The debit total, the credit total and the net amount of every ledger account and currency for a range of entry creation times. net is credit minus debit. Amounts are minor units of each row's currency.",
					tags: ["Ledger"],
					parameters: [
						{
							name: "created_gte",
							in: "query",
							required: false,
							schema: { type: "integer" },
							description:
								"Only entries created at or after this unix time. Defaults to the first entry.",
						},
						{
							name: "created_lt",
							in: "query",
							required: false,
							schema: { type: "integer" },
							description:
								"Only entries created before this unix time. Defaults to now.",
						},
						{
							name: "currency",
							in: "query",
							required: false,
							schema: {
								type: "string",
								enum: [...PUBLISHED_CURRENCIES],
							},
							description: "Filter balances to a single currency.",
						},
					],
					responses: {
						"200": {
							description: "Ledger balances retrieved",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: { $ref: "#/components/schemas/LedgerBalanceReport" },
								},
							},
						},
						"400": {
							description: "created_gte is not earlier than created_lt",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema(
										"invalid_request_error",
										["VALIDATION_ERROR"],
										{ includeParam: true },
									),
								},
							},
						},
						"429": rateLimitResponse,
						"500": internalErrorResponse,
					},
				}),
			},
		},
		async (ctx) =>
			ctx.json(await buildLedgerBalances(ctx.context.adapter, ctx.query), {
				status: 200,
			}),
	);
