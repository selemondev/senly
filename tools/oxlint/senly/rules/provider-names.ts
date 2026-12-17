import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { defineRule } from "@oxlint/plugins";

export const DARAJA_TERMS = [
	"daraja",
	"mpesa",
	"m-pesa",
	"stk",
	"c2b",
	"b2c",
	"shortcode",
	"shortcodes",
	"resultcode",
] as const;

export const CHAIN_TERMS = [
	"evm",
	"ethereum",
	"arbitrum",
	"optimism",
	"polygon",
	"tron",
	"solana",
	"sepolia",
	"amoy",
	"nile",
	"devnet",
	"usdc",
	"usdt",
	"viem",
	"tronweb",
	"trongrid",
	"wagmi",
	"eip155",
] as const;

export const STUDIO_PROVIDER_TERMS = ["safaricom"] as const;

export type TermList = "daraja" | "chain" | "studio";

export interface TermHit {
	list: TermList;
	term: string;
	word: string;
	index: number;
}

export type ProviderNamesBaseline = ReadonlyMap<string, ReadonlySet<string>>;

const BASELINE_FILE = fileURLToPath(
	new URL("../provider-names-baseline.json", import.meta.url),
);

export const SOURCE_ROOTS = [
	"packages/senly/src",
	"packages/shared/src",
	"packages/errors/src",
	"packages/email/src",
	"packages/studio/src",
	"packages/studio/ui/src",
] as const;

const SOURCE_FILE =
	/(?:^|\/)(packages\/(?:senly|shared|errors|email|studio|studio\/ui)\/src)\/(.+\.tsx?)$/;

const LOCKED_PATHS = [
	"packages/senly/src/schema-registry/versions/",
	"packages/senly/src/generated/drizzle/",
];

const LIST_HOMES: Readonly<Record<TermList, readonly string[]>> = {
	daraja: [
		"packages/senly/src/providers/daraja/",
		"packages/errors/src/providers/daraja/",
		"packages/senly/src/providers/catalog.ts",
		"packages/senly/src/providers/published-provider.ts",
	],
	chain: [
		"packages/senly/src/providers/stablecoins/",
		"packages/senly/src/providers/catalog.ts",
	],
	studio: [],
};

const TERMS = new Map<string, { list: TermList; term: string }>(
	[
		...DARAJA_TERMS.map((term) => ["daraja", term] as const),
		...CHAIN_TERMS.map((term) => ["chain", term] as const),
		...STUDIO_PROVIDER_TERMS.map((term) => ["studio", term] as const),
	].map(([list, term]) => {
		const key = term.replaceAll("-", "");
		return [key, { list, term: key }] as const;
	}),
);

const LONGEST_TERM = Math.max(...[...TERMS.keys()].map((key) => key.length));

const PREFIX_TERMS = ["stk", "daraja", "mpesa"];

const termFor = (joined: string) => {
	const exact = TERMS.get(joined === "resultcodes" ? "resultcode" : joined);
	if (exact !== undefined) return exact;
	const prefix = PREFIX_TERMS.find((term) => joined.startsWith(term));
	return prefix === undefined ? undefined : TERMS.get(prefix);
};

const WORD = /[A-Za-z0-9]+(?:[-_][A-Za-z0-9]+)*/g;
const PIECE = /[A-Z]+(?![a-z])|[A-Z]?[a-z]+|[0-9]+/g;
const HEX_LITERAL = /^0x[0-9a-fA-F]+$/;

export const providerTermsIn = (text: string): TermHit[] => {
	const hits: TermHit[] = [];
	for (const match of text.matchAll(WORD)) {
		const word = match[0];
		if (HEX_LITERAL.test(word)) continue;
		const pieces = word
			.split(/[-_]/)
			.flatMap((part) => part.match(PIECE) ?? [])
			.map((piece) => piece.toLowerCase());
		const found = new Set<string>();
		for (let start = 0; start < pieces.length; start += 1) {
			let joined = "";
			for (let end = start; end < pieces.length; end += 1) {
				joined += pieces[end];
				const entry = termFor(joined);
				if (entry !== undefined && !found.has(entry.term)) {
					found.add(entry.term);
					hits.push({ ...entry, word, index: match.index });
				}
				if (joined.length > LONGEST_TERM) break;
			}
		}
	}
	return hits;
};

export const providerNamesFile = (filename: string): string | null => {
	const match = SOURCE_FILE.exec(filename.replaceAll("\\", "/"));
	return match === null ? null : `${match[1]}/${match[2]}`;
};

export const listApplies = (file: string, list: TermList): boolean =>
	(list !== "studio" || file.startsWith("packages/studio/")) &&
	!LOCKED_PATHS.some((path) => file.startsWith(path)) &&
	!LIST_HOMES[list].some((path) => file.startsWith(path));

export const fileTerms = (file: string, text: string): TermHit[] =>
	providerTermsIn(text).filter((hit) => listApplies(file, hit.list));

export const loadProviderNamesBaseline = (): ProviderNamesBaseline => {
	// SAFETY: the baseline file is checked in and maps source files to the provider terms they still hold.
	const entries = JSON.parse(readFileSync(BASELINE_FILE, "utf8")) as Readonly<
		Record<string, readonly string[]>
	>;
	return new Map(
		Object.entries(entries).map(([file, terms]) => [file, new Set(terms)]),
	);
};

export const createProviderNamesRule = (baseline: ProviderNamesBaseline) =>
	defineRule({
		meta: {
			type: "problem",
			docs: {
				description:
					"Keep provider names inside their provider module so core code never names a payment provider.",
			},
			messages: {
				providerName:
					"`{{word}}` holds the {{list}} provider term `{{term}}`. Core code never names a provider: move this into the provider module or read the name from the adapter.",
			},
		},
		createOnce(context) {
			let file: string | null = null;
			return {
				before() {
					file = providerNamesFile(context.filename);
					return file !== null;
				},
				Program() {
					if (file === null) return;
					const allowed = baseline.get(file);
					const text = context.sourceCode.text;
					for (const hit of fileTerms(file, text)) {
						if (allowed?.has(hit.term)) continue;
						context.report({
							loc: {
								start: context.sourceCode.getLocFromIndex(hit.index),
								end: context.sourceCode.getLocFromIndex(
									hit.index + hit.word.length,
								),
							},
							messageId: "providerName",
							data: { word: hit.word, list: hit.list, term: hit.term },
						});
					}
				},
			};
		},
	});
