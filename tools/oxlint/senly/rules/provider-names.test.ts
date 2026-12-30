import { RuleTester } from "oxlint/plugins-dev";

import { createProviderNamesRule } from "./provider-names.ts";

const tester = new RuleTester({
	languageOptions: { parserOptions: { lang: "ts" } },
});
const rule = createProviderNamesRule(
	new Map([["packages/senly/src/payments/legacy.ts", new Set(["stk"])]]),
);
const core = "packages/senly/src/payments/charge.ts";
const named = (word: string, list: string, term: string) => ({
	messageId: "providerName" as const,
	data: { word, list, term },
});

tester.run("senly/provider-names", rule, {
	valid: [
		{
			filename: core,
			code: "type StripEmptyObjects<T> = T; const striped = true;",
		},
		{
			filename: core,
			code: "const amount = toBaseUnits(base, asset.unit);",
		},
		{
			filename: core,
			code: 'const stock = "STOCK"; const electron = "tronic";',
		},
		{
			filename: "packages/provider/src/daraja/client.ts",
			code: 'export const stkPush = (shortCode: string) => "M-PESA";',
		},
		{
			filename: "packages/provider/src/stablecoins/evm.ts",
			code: 'import { createPublicClient } from "viem"; const optimismUsdc = "0x0b2C639c533813f4Aa9D7837CAf62653d097Ff85";',
		},
		{
			filename: "packages/provider/src/catalog.ts",
			code: 'const key = "daraja"; const chain = "solana";',
		},
		{
			filename:
				"packages/senly/src/schema-registry/versions/2026-08-27/tables/payments.ts",
			code: 'const account = "MPESA_CLEARING";',
		},
		{
			filename: "packages/senly/src/generated/drizzle/pg/schema.ts",
			code: 'export const darajaCallbackLogs = pgTable("daraja_callback_logs", {});',
		},
		{
			filename: "packages/senly/src/payments/legacy.ts",
			code: 'const previous = "stk";',
		},
		{
			filename: "packages/senly/tests/payments/charge.test.ts",
			code: 'const provider = "DARAJA";',
		},
		{
			filename: "packages/email/src/index.ts",
			code: 'export const subject = "Payment received";',
		},
	],
	invalid: [
		{
			filename: core,
			code: 'const key = "BACHS_API_KEY"; const receipt = stripeCharge(); const label = "Flutterwave";',
			errors: [
				named("BACHS_API_KEY", "bachs", "bachs"),
				named("stripeCharge", "stripe", "stripe"),
				named("Flutterwave", "flutterwave", "flutterwave"),
			],
		},
		{
			filename: "packages/senly/src/payments/legacy.ts",
			code: 'const previous = "stk"; const next = stkSend();',
			errors: [named("stkSend", "daraja", "stk")],
		},
		{
			filename: core,
			code: "const result = paystackRefund();",
			errors: [named("paystackRefund", "paystack", "paystack")],
		},
		{
			filename: "packages/errors/src/providers/daraja/codes.ts",
			code: 'const code = "DARAJA_TIMEOUT";',
			errors: [named("DARAJA_TIMEOUT", "daraja", "daraja")],
		},
		{
			filename: "packages/senly/src/providers/catalog.ts",
			code: 'const key = "daraja"; const network = "solana";',
			errors: [
				named("daraja", "daraja", "daraja"),
				named("solana", "chain", "solana"),
			],
		},
		{
			filename: core,
			code: 'const flow = "stk";',
			errors: [named("stk", "daraja", "stk")],
		},
		{
			filename: core,
			code: 'const provider = "DARAJA";',
			errors: [named("DARAJA", "daraja", "daraja")],
		},
		{
			filename: core,
			code: "const label = `Paid by M-PESA ${receipt}`;",
			errors: [named("M-PESA", "daraja", "mpesa")],
		},
		{
			filename: core,
			code: "export const isDarajaAdapter = (id: string) => id.length > 0;",
			errors: [named("isDarajaAdapter", "daraja", "daraja")],
		},
		{
			filename: core,
			code: "const ack = { BusinessShortCode: 1, ResultCode: 0 };",
			errors: [
				named("BusinessShortCode", "daraja", "shortcode"),
				named("ResultCode", "daraja", "resultcode"),
			],
		},
		{
			filename: core,
			code: "const resultCodes = 1;",
			errors: [named("resultCodes", "daraja", "resultcode")],
		},
		{
			filename: core,
			code: "const stkpush = 1; const STKs = 2;",
			errors: [
				named("stkpush", "daraja", "stk"),
				named("STKs", "daraja", "stk"),
			],
		},
		{
			filename: core,
			code: "const darajaclient = 1; const mpesaexpress = 2;",
			errors: [
				named("darajaclient", "daraja", "daraja"),
				named("mpesaexpress", "daraja", "mpesa"),
			],
		},
		{
			filename: core,
			code: "const routes = [C2BValidation, b2cPayment, STKPush];",
			errors: [
				named("C2BValidation", "daraja", "c2b"),
				named("b2cPayment", "daraja", "b2c"),
				named("STKPush", "daraja", "stk"),
			],
		},
		{
			filename: core,
			code: "// Retries the STK prompt.\nconst prompt = 1;",
			errors: [named("STK", "daraja", "stk")],
		},
		{
			filename: core,
			code: 'import { getAddress } from "viem";',
			errors: [named("viem", "chain", "viem")],
		},
		{
			filename: core,
			code: 'import { address } from "@solana/kit"; const token = "USDC";',
			errors: [
				named("solana", "chain", "solana"),
				named("USDC", "chain", "usdc"),
			],
		},
		{
			filename: "packages/senly/src/providers/daraja/chain.ts",
			code: 'const network = "tron";',
			errors: [named("tron", "chain", "tron")],
		},
		{
			filename: "packages/senly/src/providers/stablecoins/base.ts",
			code: 'const mobile = "mpesa";',
			errors: [named("mpesa", "daraja", "mpesa")],
		},
		{
			filename: "packages/senly/src/payments/legacy.ts",
			code: 'const previous = "stk"; const provider = "DARAJA";',
			errors: [named("DARAJA", "daraja", "daraja")],
		},
		{
			filename: "packages/errors/src/codes.ts",
			code: 'export const CODE = "DARAJA_TIMEOUT";',
			errors: [named("DARAJA_TIMEOUT", "daraja", "daraja")],
		},
		{
			filename: "packages/shared/src/constants.ts",
			code: "export const methods = { mpesa: 1 };",
			errors: [named("mpesa", "daraja", "mpesa")],
		},
		{
			filename: "packages/email/src/index.ts",
			code: 'export const label = "Paid via M-PESA";',
			errors: [named("M-PESA", "daraja", "mpesa")],
		},
		{
			filename: "packages/email/src/resend-adapter/index.ts",
			code: 'export const network = "solana";',
			errors: [named("solana", "chain", "solana")],
		},
		{
			filename:
				"packages/senly/src/schemas/versions/2026-11-26/api/payment-intent.schema.ts",
			code: 'const provider = z.literal("DARAJA");',
			errors: [named("DARAJA", "daraja", "daraja")],
		},
		{
			filename: "packages/studio/src/lanes/domain/read.ts",
			code: 'const provider = "DARAJA"; const asset = "USDC";',
			errors: [
				named("DARAJA", "daraja", "daraja"),
				named("USDC", "chain", "usdc"),
			],
		},
		{
			filename: "packages/studio/ui/src/routes/receipts/detail.tsx",
			code: 'const note = "Waiting for Safaricom on polygon";',
			errors: [
				named("Safaricom", "studio", "safaricom"),
				named("polygon", "chain", "polygon"),
			],
		},
	],
});
