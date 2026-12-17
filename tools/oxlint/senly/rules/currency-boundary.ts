import { readFileSync } from "node:fs";
import { posix } from "node:path";
import { fileURLToPath } from "node:url";

import type { ESTree } from "@oxlint/plugins";
import { defineRule } from "@oxlint/plugins";

import { CURRENCY_EXPONENTS } from "../../../../packages/shared/src/currency.ts";
import { moduleRequestVisitor } from "./provider-import-boundary.ts";

const BASELINE_FILE = fileURLToPath(
	new URL("../currency-literal-baseline.json", import.meta.url),
);

const SOURCE_FILE =
	/(?:^|\/)(packages\/(?:senly|shared|errors|studio|studio\/ui)\/src\/.+)$/;
const LITERAL_ALLOWLIST: readonly RegExp[] = [
	/^packages\/senly\/src\/providers\//,
	/^packages\/shared\/src\/(?:currency|constants)\.ts$/,
	/^packages\/senly\/src\/schema-registry\//,
	/^packages\/senly\/src\/generated\/drizzle\//,
];
const CURRENCY_CODES: ReadonlySet<unknown> = new Set(
	Object.keys(CURRENCY_EXPONENTS),
);
const EMBEDDED_CURRENCY_CODE = new RegExp(
	`\\b(?:${Object.keys(CURRENCY_EXPONENTS).join("|")})\\b`,
);
const CURRENCY_NAMES = Object.keys(CURRENCY_EXPONENTS).map(
	(code) => code[0] + code.slice(1).toLowerCase(),
);
const CONVERSION_NAME = new RegExp(
	[
		"^fx(?:Rates?)?$",
		"^(?:exchange|fixed|conversion)_?rates?$",
		"^convert(?:Money|Currency|Amount)$",
		`^to(?:${CURRENCY_NAMES.join("|")})$`,
		"^SENLY_FX_",
	].join("|"),
	"i",
);
const CONVERSION_FUNCTION =
	/^(?:rate|convert|exchange)|[a-z_](?:Rate|Convert|Exchange)/;
const ASSET_AMOUNT_NAME =
	/^(?:base_?units|asset_?amount)$|(?:BaseUnits|AssetAmount)$/i;
const MONEY_TYPE = /\bMoney\b/;
const FX_VARIABLE = /^SENLY_FX_/;
const MODULE_SUFFIX = /(?:\/index)?(?:\.[cm]?[jt]sx?)?\/?$/;
const REPORTING_VALUE_MODULE = /^packages\/senly\/src\/reporting(?:\/|$)/;
const REPORTING_RATE_FIELD = /^rate$/i;
const REPORTING_VALUE_IMPORTERS: readonly RegExp[] = [
	/^packages\/senly\/src\/reporting\//,
	/^packages\/senly\/src\/api\/routes\/reporting\//,
	/^packages\/senly\/src\/api\/routes\/[^/]+\/reporting\.ts$/,
	/^packages\/senly\/src\/plugins\/(?:link|types)\.ts$/,
	/^packages\/senly\/src\/db\/adapters\/internal\/responses\/(?!delivery\.ts$)/,
];

export type CurrencyLiteralBaseline = ReadonlyMap<string, number>;

export const loadCurrencyLiteralBaseline = (): CurrencyLiteralBaseline => {
	// SAFETY: the baseline file is checked in and maps source files to their allowed currency literal count.
	const counts = JSON.parse(readFileSync(BASELINE_FILE, "utf8")) as Readonly<
		Record<string, number>
	>;
	return new Map(Object.entries(counts));
};

export const currencySourceFile = (filename: string): string | null =>
	SOURCE_FILE.exec(filename.replaceAll("\\", "/"))?.[1] ?? null;

export const literalAllowlisted = (file: string): boolean =>
	LITERAL_ALLOWLIST.some((pattern) => pattern.test(file));

export const reportingValueImportAllowed = (file: string): boolean =>
	REPORTING_VALUE_IMPORTERS.some((pattern) => pattern.test(file));

export const reportingRateAllowlisted = (file: string): boolean =>
	REPORTING_VALUE_MODULE.test(file);

const resolveImportedSourceFile = (
	importer: string,
	specifier: string,
): string | null => {
	const clean = specifier.split(/[?#]/, 1)[0] ?? "";
	const raw = clean.startsWith("@/core/")
		? `packages/senly/src/${clean.slice("@/core/".length)}`
		: clean.startsWith("@/test-support/")
			? null
			: clean.startsWith("@/") && importer.startsWith("packages/senly/src/")
				? `packages/senly/src/${clean.slice("@/".length)}`
				: clean.startsWith(".")
					? posix.join(posix.dirname(importer), clean)
					: null;
	if (raw === null) return null;
	const resolved = posix.normalize(raw);
	if (resolved.startsWith("..")) return null;
	return resolved.replace(MODULE_SUFFIX, "");
};

const isReportingValueImport = (
	importer: string,
	specifier: string,
): boolean => {
	if (
		specifier === "@senly/core/reporting" ||
		specifier.startsWith("@senly/core/reporting/")
	) {
		return true;
	}
	const target = resolveImportedSourceFile(importer, specifier);
	return target !== null && REPORTING_VALUE_MODULE.test(target);
};

type CurrencyLiteralNode =
	| { type: "Literal"; value: unknown }
	| {
			type: "TemplateLiteral";
			expressions: readonly unknown[];
			quasis: readonly { value: { cooked: string | null } }[];
	  };

export const isCurrencyLiteral = (
	node: CurrencyLiteralNode,
	embedded = false,
): boolean => {
	if (node.type === "Literal") {
		if (CURRENCY_CODES.has(node.value)) return true;
		return (
			embedded &&
			node.value !== null &&
			node.value !== undefined &&
			EMBEDDED_CURRENCY_CODE.test(String(node.value))
		);
	}
	if (
		node.expressions.length === 0 &&
		CURRENCY_CODES.has(node.quasis[0]?.value.cooked)
	) {
		return true;
	}
	return (
		embedded &&
		node.quasis.some(
			(quasi) =>
				quasi.value.cooked !== null &&
				EMBEDDED_CURRENCY_CODE.test(quasi.value.cooked),
		)
	);
};

export const strictCurrencyLiterals = (file: string): boolean =>
	file.startsWith("packages/studio/");

type CurrencyMemberNode = {
	computed: boolean;
	object: { type: string; name?: string };
	property: { type: string; name?: string };
};

export const isCurrencyMember = (node: CurrencyMemberNode): boolean =>
	!node.computed &&
	node.object.type === "Identifier" &&
	node.object.name === "Currency" &&
	node.property.type === "Identifier" &&
	CURRENCY_CODES.has(node.property.name);

type FunctionNode =
	| ESTree.Function
	| ESTree.ArrowFunctionExpression
	| ESTree.TSMethodSignature;

const keyName = (key: ESTree.Node): string | null =>
	key.type === "Identifier" ? key.name : null;

const functionName = (node: FunctionNode): string | null => {
	if (node.type === "TSMethodSignature") return keyName(node.key);
	if (node.type !== "ArrowFunctionExpression" && node.id !== null) {
		return node.id.name;
	}
	const parent = node.parent;
	if (parent.type === "VariableDeclarator") return keyName(parent.id);
	if (
		parent.type === "Property" ||
		parent.type === "MethodDefinition" ||
		parent.type === "PropertyDefinition"
	) {
		return parent.computed ? null : keyName(parent.key);
	}
	return null;
};

const isNumberAnnotation = (
	annotation: ESTree.TSTypeAnnotation | null | undefined,
): boolean => annotation?.typeAnnotation.type === "TSNumberKeyword";

export const createCurrencyBoundaryRule = (baseline: CurrencyLiteralBaseline) =>
	defineRule({
		meta: {
			type: "problem",
			docs: {
				description:
					"Keep money in its own currency: no rate or conversion names, no currency literals in core, no asset amounts typed number.",
			},
			messages: {
				conversionName:
					"`{{name}}` names a currency rate or conversion. Money is never converted between currencies.",
				conversionFunction:
					"`{{name}}` takes or returns Money under a rate, convert or exchange name. Money is never converted between currencies.",
				currencyLiteral:
					"`{{file}}` has {{count}} currency literals; the currency literal baseline allows {{allowed}}. Take the currency from the object, the input or its parent.",
				assetAmountNumber:
					"`{{name}}` is an asset amount typed `number`. Asset amounts are bigint or decimal strings.",
				reportingValueImport:
					"`{{file}}` imports the reporting-value module (`{{specifier}}`). Only the reporting route, the plugin context, and object serialisers may import it.",
			},
		},
		createOnce(context) {
			let file: string | null = null;
			let literals: ESTree.Node[] = [];

			const namesMoney = (node: ESTree.Node | null | undefined): boolean =>
				node !== null &&
				node !== undefined &&
				MONEY_TYPE.test(context.sourceCode.getText(node));

			const checkFunction = (node: FunctionNode) => {
				const name = functionName(node);
				if (name === null || !CONVERSION_FUNCTION.test(name)) return;
				if (
					file !== null &&
					reportingRateAllowlisted(file) &&
					REPORTING_RATE_FIELD.test(name)
				) {
					return;
				}
				const typed =
					node.params.some((param) => namesMoney(param)) ||
					namesMoney(node.returnType);
				if (typed) {
					context.report({
						node,
						messageId: "conversionFunction",
						data: { name },
					});
				}
			};

			const checkAssetAmount = (
				node: ESTree.Node,
				key: ESTree.Node,
				annotation: ESTree.TSTypeAnnotation | null | undefined,
			) => {
				const name = keyName(key);
				if (name === null || !ASSET_AMOUNT_NAME.test(name)) return;
				if (isNumberAnnotation(annotation)) {
					context.report({
						node,
						messageId: "assetAmountNumber",
						data: { name },
					});
				}
			};

			const checkReportingSpecifier = (
				node: ESTree.Node,
				specifier: string,
			) => {
				if (file === null || reportingValueImportAllowed(file)) return;
				if (isReportingValueImport(file, specifier)) {
					context.report({
						node,
						messageId: "reportingValueImport",
						data: { file, specifier },
					});
				}
			};

			const importVisitor = moduleRequestVisitor(({ node, specifier }) => {
				checkReportingSpecifier(node, specifier);
			});

			return {
				before() {
					file = currencySourceFile(context.filename);
					literals = [];
					return file !== null;
				},
				...importVisitor,
				CallExpression(node) {
					if (
						node.callee.type !== "Identifier" ||
						node.callee.name !== "require" ||
						node.arguments.length === 0
					) {
						return;
					}
					const first = node.arguments[0];
					if (
						first !== undefined &&
						first.type === "Literal" &&
						(first.raw.startsWith('"') || first.raw.startsWith("'"))
					) {
						checkReportingSpecifier(node, String(first.value));
					} else if (
						first !== undefined &&
						first.type === "TemplateLiteral" &&
						first.expressions.length === 0 &&
						first.quasis[0]?.value.cooked !== null &&
						first.quasis[0]?.value.cooked !== undefined
					) {
						checkReportingSpecifier(node, first.quasis[0].value.cooked);
					}
				},
				Identifier(node) {
					if (CONVERSION_NAME.test(node.name)) {
						context.report({
							node,
							messageId: "conversionName",
							data: { name: node.name },
						});
					}
					checkAssetAmount(node, node, node.typeAnnotation);
				},
				Literal(node) {
					if (FX_VARIABLE.test(String(node.value))) {
						context.report({
							node,
							messageId: "conversionName",
							data: { name: String(node.value) },
						});
					}
					if (
						isCurrencyLiteral(
							node,
							file !== null && strictCurrencyLiterals(file),
						)
					) {
						literals.push(node);
					}
				},
				TemplateLiteral(node) {
					if (
						isCurrencyLiteral(
							node,
							file !== null && strictCurrencyLiterals(file),
						)
					) {
						literals.push(node);
					}
				},
				JSXText(node) {
					if (
						file !== null &&
						strictCurrencyLiterals(file) &&
						EMBEDDED_CURRENCY_CODE.test(node.value)
					) {
						literals.push(node);
					}
				},
				MemberExpression(node) {
					if (isCurrencyMember(node)) literals.push(node);
				},
				TSPropertySignature(node) {
					checkAssetAmount(node, node.key, node.typeAnnotation);
				},
				PropertyDefinition(node) {
					checkAssetAmount(node, node.key, node.typeAnnotation);
				},
				FunctionDeclaration: checkFunction,
				FunctionExpression: checkFunction,
				ArrowFunctionExpression: checkFunction,
				TSDeclareFunction: checkFunction,
				TSMethodSignature: checkFunction,
				"Program:exit"() {
					if (file === null || literalAllowlisted(file)) return;
					const allowed = baseline.get(file) ?? 0;
					if (literals.length <= allowed) return;
					for (const node of literals) {
						context.report({
							node,
							messageId: "currencyLiteral",
							data: {
								file,
								count: String(literals.length),
								allowed: String(allowed),
							},
						});
					}
				},
			};
		},
	});
