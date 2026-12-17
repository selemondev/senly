import { RuleTester } from "oxlint/plugins-dev";

import { createCurrencyBoundaryRule } from "./currency-boundary.ts";

const tester = new RuleTester({
	languageOptions: { parserOptions: { lang: "ts" } },
});
const rule = createCurrencyBoundaryRule(
	new Map([["packages/senly/src/legacy/kes.ts", 1]]),
);
const core = "packages/senly/src/payments/charge.ts";
const shared = "packages/shared/src/money.ts";
const conversionName = { messageId: "conversionName" };
const conversionFunction = { messageId: "conversionFunction" };
const currencyLiteral = { messageId: "currencyLiteral" };
const assetAmountNumber = { messageId: "assetAmountNumber" };
const reportingValueImport = { messageId: "reportingValueImport" };

tester.run("senly/currency-boundary", rule, {
	valid: [
		{ filename: core, code: "const currency = invoice.currency;" },
		{ filename: core, code: "const label = `KES ${amount}`;" },
		{ filename: core, code: 'const method = "GET";' },
		{ filename: core, code: "const rateLimit = 10; const migrate = () => 1;" },
		{
			filename: core,
			code: "const generate = (value: Money): Money => value;",
		},
		{ filename: core, code: "const baseUnits: bigint = 100n;" },
		{ filename: core, code: "interface Attempt { asset_amount: string }" },
		{ filename: "packages/senly/src/legacy/kes.ts", code: 'const c = "KES";' },
		{
			filename: "packages/senly/src/providers/daraja/index.ts",
			code: 'const KES = { unit: "KES" }; const other = Currency.KES;',
		},
		{
			filename: "packages/shared/src/currency.ts",
			code: "export const CURRENCY_EXPONENTS = { KES: 2 } as const; const k = 'KES';",
		},
		{
			filename: "packages/senly/src/generated/drizzle/pg/tables/prices.ts",
			code: 'const currency = "KES";',
		},
		{ filename: "packages/cli/src/index.ts", code: 'const c = "KES";' },
		{
			filename: "packages/senly/src/api/routes/reporting/index.ts",
			code: 'import { setReportingValue } from "@/core/reporting/reporting-values";',
		},
		{
			filename: "packages/senly/src/api/routes/invoices/reporting.ts",
			code: 'import { setReportingValue } from "../../../reporting/reporting-values";',
		},
		{
			filename: "packages/senly/src/plugins/link.ts",
			code: 'import { setReportingValue } from "../reporting/reporting-values";',
		},
		{
			filename: "packages/senly/src/plugins/types.ts",
			code: 'import type { ReportingValue } from "../reporting/reporting-values";',
		},
		{
			filename: "packages/senly/src/db/adapters/internal/responses/billing.ts",
			code: 'import { findReportingValue } from "@/core/reporting/reporting-values";',
		},
		{
			filename: "packages/senly/src/reporting/reporting-values.ts",
			code: "const rate = (value: Money): string => String(value.amount);",
		},
		{
			filename: "packages/senly/tests/reporting/reporting-values.test.ts",
			code: 'import { setReportingValue } from "@/core/reporting/reporting-values";',
		},
	],
	invalid: [
		{ filename: core, code: "const fx = 130;", errors: [conversionName] },
		{
			filename: core,
			code: "const exchangeRate = 130;",
			errors: [conversionName],
		},
		{
			filename: shared,
			code: "interface Plan { fixedRate: number }",
			errors: [conversionName],
		},
		{
			filename: core,
			code: "function convertMoney(value: number) { return value; }",
			errors: [conversionName],
		},
		{
			filename: core,
			code: "const toKes = (amount: number) => amount;",
			errors: [conversionName],
		},
		{
			filename: "packages/errors/src/codes.ts",
			code: 'const name = "SENLY_FX_USD_KES";',
			errors: [conversionName],
		},
		{
			filename: core,
			code: "const applyRate = <C extends string>(value: Money<C>, factor: number) => value;",
			errors: [conversionFunction],
		},
		{
			filename: core,
			code: "function exchange(value: number): Money { return value; }",
			errors: [conversionFunction],
		},
		{
			filename: core,
			code: "interface Port { convert(value: readonly Money[]): number }",
			errors: [conversionFunction],
		},
		{ filename: core, code: 'const c = "KES";', errors: [currencyLiteral] },
		{
			filename: core,
			code: "type Pair = { currency: 'KES' };",
			errors: [currencyLiteral],
		},
		{ filename: core, code: "const c = `KES`;", errors: [currencyLiteral] },
		{
			filename: core,
			code: "const c = Currency.KES;",
			errors: [currencyLiteral],
		},
		{
			filename: "packages/senly/src/legacy/kes.ts",
			code: 'const a = "KES"; const b = "KES";',
			errors: [currencyLiteral, currencyLiteral],
		},
		{
			filename: core,
			code: "let baseUnits: number = 0;",
			errors: [assetAmountNumber],
		},
		{
			filename: core,
			code: "interface Attempt { asset_amount: number }",
			errors: [assetAmountNumber],
		},
		{
			filename: core,
			code: "const send = (requestedBaseUnits: number) => requestedBaseUnits;",
			errors: [assetAmountNumber],
		},
		{
			filename: core,
			code: "class Charge { assetAmount: number = 0 }",
			errors: [assetAmountNumber],
		},
		{
			filename: core,
			code: 'import { findReportingValue } from "@/core/reporting/reporting-values";',
			errors: [reportingValueImport],
		},
		{
			filename: "packages/senly/src/ledger/accrual.ts",
			code: 'import { findReportingValue } from "../reporting/reporting-values";',
			errors: [reportingValueImport],
		},
		{
			filename: "packages/senly/src/documents/invoice-document.ts",
			code: 'import type { ReportingValue } from "@/core/reporting/reporting-values";',
			errors: [reportingValueImport],
		},
		{
			filename: "packages/senly/src/emails/writers.ts",
			code: 'const reporting = await import("../reporting/reporting-values");',
			errors: [reportingValueImport],
		},
		{
			filename: "packages/senly/src/reports/revenue.ts",
			code: 'export { findReportingValue } from "@/core/reporting/reporting-values";',
			errors: [reportingValueImport],
		},
		{
			filename: "packages/senly/src/api/routes/invoices/documents.ts",
			code: 'import { findReportingValue } from "@/core/reporting/reporting-values";',
			errors: [reportingValueImport],
		},
		{
			filename: "packages/senly/src/plugins/lifecycle.ts",
			code: 'import { setReportingValue } from "../reporting/reporting-values";',
			errors: [reportingValueImport],
		},
		{
			filename: core,
			code: 'const reporting = require("../reporting/reporting-values");',
			errors: [reportingValueImport],
		},
		{
			filename: core,
			code: 'const reporting = require("@/core/reporting/reporting-values");',
			errors: [reportingValueImport],
		},
		{
			filename: core,
			code: 'import { findReportingValue } from "@/core/payments/../reporting/reporting-values";',
			errors: [reportingValueImport],
		},
		{
			filename: core,
			code: 'export * from "../reporting";',
			errors: [reportingValueImport],
		},
		{
			filename: "packages/senly/src/db/adapters/internal/responses/delivery.ts",
			code: 'import { findReportingValue } from "@/core/reporting/reporting-values";',
			errors: [reportingValueImport],
		},
		{
			filename: "packages/senly/src/reporting/reporting-values.ts",
			code: "const exchangeRate = 130;",
			errors: [conversionName],
		},
		{
			filename: "packages/senly/src/reporting/reporting-values.ts",
			code: "const convert = (value: Money): Money => value;",
			errors: [conversionFunction],
		},
		{
			filename:
				"packages/senly/src/schemas/versions/2026-11-26/api/price.schema.ts",
			code: 'const currency = "KES";',
			errors: [currencyLiteral],
		},
		{
			filename: "packages/studio/src/lanes/domain/contract.ts",
			code: 'export const DEFAULT = "KES";',
			errors: [currencyLiteral],
		},
		{
			filename: "packages/studio/ui/src/routes/discounts/write.tsx",
			code: 'const label = "Amount off (USD)";',
			errors: [currencyLiteral],
		},
	],
});
