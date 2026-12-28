import { commonHeaders } from "@/core/api/constant";
import { requestIdMiddleware } from "@/core/api/middlewares/request-id";
import { versionMiddleware } from "@/core/api/middlewares/version";
import { openapi } from "@/core/api/utils/openapi";
import { errorResponseOpenApi } from "@/core/api/utils/openapi-responses";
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
} from "@/core/schemas";
import type { RateLimiters } from "@/core/types/redis";

import { createPaymentEndpoint } from "../..";

export const listLedgerEntries = (rateLimiter: RateLimiters) =>
	createPaymentEndpoint(
		"/ledger/entries",
		{
			method: "GET",
			operationId: "listLedgerEntries",
			use: [versionMiddleware, requestIdMiddleware, rateLimiter.read],
			query: ledgerEntryListRequestSchema,
			metadata: {
				// SAFETY: $Infer is a compile-time phantom type marker read by better-call.
				$Infer: { query: {} as LedgerEntryListRequest },
				openapi: openapi({
					summary: "List ledger entries",
					description:
						"Double-entry ledger legs, newest first. Every money movement posts a balanced group of legs that share an entry_group_id. Amounts are minor units of each entry's currency.",
					tags: ["Ledger"],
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
					},
				}),
			},
		},
		async (ctx) => {
			const { limit, starting_after, ending_before, ...filter } = ctx.query;
			return ctx.json(
				await listLedgerEntryPage(
					ctx.context.adapter,
					filter,
					{
						limit,
						starting_after,
						ending_before,
					},
					ctx.context.options.version,
				),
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
				// SAFETY: $Infer is a compile-time phantom type marker read by better-call.
				$Infer: { query: {} as LedgerEntryExportRequest },
				openapi: openapi({
					summary: "Export ledger entries as CSV",
					description:
						"Every ledger entry that matches the filters, oldest first, as a CSV file with a header row. Amounts are minor units of each entry's currency; created_at is ISO 8601 UTC.",
					tags: ["Ledger"],
					responses: {
						"200": {
							description: "CSV file of ledger entries",
							headers: { ...commonHeaders },
							content: { "text/csv": { schema: { type: "string" } } },
						},
					},
				}),
			},
		},
		async (ctx) =>
			new Response(
				await ledgerEntriesCsv(
					ctx.context.adapter,
					ctx.query,
					ctx.context.options.version,
				),
				{
					status: 200,
					headers: {
						"Content-Type": "text/csv; charset=utf-8",
						"Content-Disposition": 'attachment; filename="ledger-entries.csv"',
					},
				},
			),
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
				// SAFETY: $Infer is a compile-time phantom type marker read by better-call.
				$Infer: { query: {} as LedgerFindingListRequest },
				openapi: openapi({
					summary: "List ledger findings",
					description:
						"Unresolved findings from the ledger check that runs every 5 minutes, newest first. Each finding names the broken invariant and carries its evidence. A finding leaves the list once a later check no longer reports it. A new finding sends one ledger.finding_detected webhook event.",
					tags: ["Ledger"],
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
				// SAFETY: $Infer is a compile-time phantom type marker read by better-call.
				$Infer: { query: {} as LedgerBalanceRequest },
				openapi: openapi({
					summary: "Retrieve ledger balances",
					description:
						"The debit total, the credit total and the net amount of every ledger account and currency for a range of entry creation times. net is credit minus debit. Amounts are minor units of each row's currency.",
					tags: ["Ledger"],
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
						"400": errorResponseOpenApi(
							400,
							"created_gte is not earlier than created_lt",
							["VALIDATION_ERROR"],
						),
					},
				}),
			},
		},
		async (ctx) =>
			ctx.json(
				await buildLedgerBalances(
					ctx.context.adapter,
					ctx.query,
					ctx.context.options.version,
				),
				{
					status: 200,
				},
			),
	);
