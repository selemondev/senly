import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import type { ESTree } from "@oxlint/plugins";
import { defineRule } from "@oxlint/plugins";

import { CURRENCY_EXPONENTS } from "../../../../packages/shared/src/currency.ts";

const BASELINE_FILE = fileURLToPath(
	new URL("../currency-literal-baseline.json", import.meta.url),
);

const SOURCE_FILE = /(?:^|\/)(packages\/(?:senly|shared|errors)\/src\/.+)$/;
const LITERAL_ALLOWLIST: readonly RegExp[] = [
	/^packages\/senly\/src\/providers\//,
	/^packages\/shared\/src\/(?:currency|constants)\.ts$/,
	/^packages\/senly\/src\/schemas\/versions\/2026-08-27\//,
	/^packages\/senly\/src\/schema-registry\//,
	/^packages\/senly\/src\/generated\/drizzle\//,
];
const CURRENCY_CODES: ReadonlySet<unknown> = new Set(
	Object.keys(CURRENCY_EXPONENTS),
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

type CurrencyLiteralNode =
	| { type: "Literal"; value: unknown }
	| {
			type: "TemplateLiteral";
			expressions: readonly unknown[];
			quasis: readonly { value: { cooked: string | null } }[];
	  };

export const isCurrencyLiteral = (node: CurrencyLiteralNode): boolean => {
	if (node.type === "Literal") return CURRENCY_CODES.has(node.value);
	return (
		node.expressions.length === 0 &&
		CURRENCY_CODES.has(node.quasis[0]?.value.cooked)
	);
};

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

			return {
				before() {
					file = currencySourceFile(context.filename);
					literals = [];
					return file !== null;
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
					if (isCurrencyLiteral(node)) literals.push(node);
				},
				TemplateLiteral(node) {
					if (isCurrencyLiteral(node)) literals.push(node);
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
