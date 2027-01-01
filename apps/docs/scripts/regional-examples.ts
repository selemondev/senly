import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { formatMoney, money } from "@senly/shared";

import { landingLabels } from "../src/lib/landing-prices";
import {
	type Example,
	type ExampleGroup,
	exampleVersion,
	exampleFor,
	examplePath,
	exampleRoutes,
	examples,
} from "../src/lib/regional-examples";

const base = exampleFor("US");
const alternate = exampleFor("DE");

function replacements(plan: Example) {
	const other = plan.currency === base.currency ? alternate : base;
	const display = (amount: number) => formatMoney(money(amount, plan.currency));
	return new Map([
		["USD 15.00", display(plan.amount)],
		["USD 30.00", display(plan.amount * 2)],
		["USD 7.50", display(plan.amount / 2)],
		["EUR 28.00", formatMoney(money(other.amount * 2, other.currency))],
		["EUR 7.00", formatMoney(money(other.amount / 2, other.currency))],
		["USD 5.00", display(500)],
		["USD 10.00", display(plan.amount - 500)],
		["USD 0.40", display(40)],
		["USD 15.40", display(plan.amount + 40)],
		["EUR 14.00", formatMoney(money(other.amount, other.currency))],
		["EUR 4.00", formatMoney(money(400, other.currency))],
		["USD", plan.currency],
		["EUR", other.currency],
		["1500", String(plan.amount)],
		["3000", String(plan.amount * 2)],
		["1400", String(other.amount)],
	]);
}

const prices = [...replacements(base).keys()]
	.filter((key) => key.includes(" "))
	.join("|")
	.replaceAll(".", "\\.");
const token = String.raw`\x60|> ?|children\\?":\\?" ?`;
const currencyCode = String.raw`(?<=${token}|"|&quot;|\{ )(?:USD|EUR)\b(?! [0-9])|\bEUR(?=:\s*\{\s*unit_amount:)`;
const minorUnits = String.raw`(?<=${token}|unit_amount: |money\()(?:1500|3000|1400)\b`;
const priceUnits = new RegExp(
	String.raw`(?<=${token}|unit_amount"?: )(?:1200|150000)\b`,
	"g",
);
const slots = new RegExp(
	String.raw`\b(?:${prices})\b|${currencyCode}|${minorUnits}`,
	"g",
);

export function localizeExample(source: string, example: Example) {
	const values = replacements(example);
	return source.replace(slots, (match) => values.get(match) ?? match);
}

const apiValue =
	/(?<=&quot;|(?<!:)\\")\b(?:USD|KES)\b(?=&quot;|\\+")|(?<=code-property\)">|code-property\)\\?"\},\\?"children\\?":\\?")\b(?:KES|USD)\b/g;

function apiExample(
	source: string,
	topic: string,
	primary: string,
	other: string,
) {
	const alternateKey = [
		"api/customer-portal",
		"api/customers",
		"api/checkout-sessions",
	].includes(topic);
	const fields = source.startsWith("# ") ? /(?<=")(?:USD|KES)(?=")/g : apiValue;
	return source.replace(fields, (code) =>
		code === "KES" && alternateKey ? other : primary,
	);
}

function regionalExample(
	source: string,
	topic: string,
	group: ExampleGroup,
	example: Example,
): string {
	const primary = example.currency;
	const other = primary === "USD" ? "EUR" : "USD";
	const nonDollar = primary === "USD" ? alternate : example;
	const code = /\b(?:USD|KES|EUR)\b/g;
	switch (group) {
		case "plan":
			return localizeExample(source, example).replace(
				/\b(USD|EUR)(?= plan\b)/g,
				(value) => (value === "USD" ? primary : other),
			);
		case "price":
			return source.replace(
				/USD (?:15|30)\.00/g,
				(value) => replacements(example).get(value) ?? value,
			);
		case "primary":
			return source.replace(/\bKES\b/g, primary);
		case "preview":
		case "dollar":
			return source.replace(/\b(?:USD 15\.00|USD|EUR)\b/g, (value) => {
				if (value === "USD 15.00")
					return formatMoney(money(example.amount, primary));
				return value === "USD" ? primary : other;
			});
		case "pair":
			return source.replace(code, (value) =>
				value === "KES" ? primary : other,
			);
		case "stablecoin":
			return source
				.replace(
					/\bKES 1,500(?= a month)|\bUSD 11\.50(?= option)|\b(?:KES|EUR)\b/g,
					(value) => {
						if (value.length === 3) return nonDollar.currency;
						const price = value.startsWith("USD") ? base : nonDollar;
						return formatMoney(money(price.amount, price.currency));
					},
				)
				.replace(/(exampleCurrency\\?":\\?")USD/g, `$1${primary}`);
		case "provider": {
			if (topic === "payments/stripe") {
				if (primary !== "EUR" && primary !== "GBP") return source;
				return source.replace(/\bUSD(?= 20\b|, and Senly saves)/g, primary);
			}
			const price = primary === "NGN" || primary === "KES" ? example : base;
			return source.replace(
				/KES 1,500|\b150000\b|\bKES\b(?! allow|,)/g,
				(value) => {
					if (value === "150000") return String(price.amount);
					if (value === "KES") return price.currency;
					return formatMoney(money(price.amount, price.currency));
				},
			);
		}
		case "api": {
			const content = apiExample(source, topic, primary, other);
			return topic === "api/prices"
				? content.replace(priceUnits, String(example.amount))
				: content;
		}
		case "mixed":
			switch (topic) {
				case "concepts/architecture":
					return source.replace(code, (value) =>
						value === "USD" ? primary : other,
					);
				case "configuration":
					return source.replace(
						/\bKES\b|(?<=(?<!:)(?<!:\\)"|&quot;)USD(?=\\*"|&quot;)/g,
						(value) => (value === "KES" ? primary : other),
					);
				case "payments/refunds":
					return source.replace(/\bKES\b(?! 10 for shillings)/g, primary);
				case "test-clocks":
					return source.replace(
						/\bKES(?= subscription, set| 1,000, check)/g,
						primary,
					);
				default:
					throw new Error(`Missing example rule for ${topic}`);
			}
	}
}

function checkPlan(file: string, source: string) {
	const literals = new Set(source.match(slots));
	const required = ["USD 15.00", "1500", "USD", "EUR 14.00", "EUR"];
	if (file.includes("/money"))
		required.push(
			"USD 30.00",
			"3000",
			"USD 5.00",
			"USD 10.00",
			"USD 0.40",
			"USD 15.40",
			"EUR 4.00",
		);
	if (
		file.includes("/basic-usage") ||
		file.includes("/catalog") ||
		file.includes("/money")
	)
		required.push("1400");
	for (const value of required)
		if (!literals.has(value)) throw new Error(`Missing ${value} in ${file}`);
}

const fixedText =
	/(Take USD, EUR and GBP card payments|\b(?:USD|EUR|KES)\b(?=\\+"\\?"\}\](?:,|(?:\n|\\n)[a-f\d]+:)\[[^\]]*?"children\\?":\\?" \|))/g;

const currencyArticle =
	/\b([Aa])n? (?=(?:\x60|<code[^>]*>|\\?",\[[^\]]{1,110}?"children\\?":\\?")?(USD|KES|NGN|EUR|INR|GBP)\b)/g;

export function renderExample(
	source: string,
	topic: string,
	group: ExampleGroup,
	example: Example,
) {
	return source
		.split(fixedText)
		.map((part, index) =>
			index % 2 === 1
				? part
				: regionalExample(part, topic, group, example).replace(
						currencyArticle,
						(_, article, code) =>
							article + (["EUR", "INR", "NGN"].includes(code) ? "n " : " "),
					),
		)
		.join("");
}

export function renderHome(source: string, example: Example) {
	const labels = landingLabels(example.currency);
	const values = new Map([
		["USD 20", labels.plan],
		["USD 16", labels.discounted],
		["USD 4", labels.credits],
		["USD 2.4", labels.email],
		[">Card</span>", ">" + labels.payment + "</span>"],
	]);
	return source
		.replace(/(exampleCurrency\\?":\\?")USD/g, `$1${example.currency}`)
		.replace(
			/\bUSD (?:20|16|4|2\.4)(?![\d.])|>Card<\/span>/g,
			(value) => values.get(value) ?? value,
		);
}

export function generateExamples(root: string) {
	const read = (file: string) => readFileSync(join(root, file), "utf8");
	const save = (
		currency: Example["currency"],
		path: string,
		content: string,
	) => {
		const target = join(root, examplePath(currency, path));
		mkdirSync(dirname(target), { recursive: true });
		writeFileSync(target, content);
	};
	const routes = exampleRoutes();
	for (const [path, { topic, group, file }] of routes) {
		if (group === "export") continue;
		const source = read(file);
		if (
			["basic-usage", "concepts", "concepts/money", "catalog"].includes(topic)
		)
			checkPlan(file, source);
		for (const example of examples) {
			save(
				example.currency,
				path,
				group === "home"
					? renderHome(source, example)
					: renderExample(source, topic, group, example),
			);
		}
	}

	const index = read(`docs/${exampleVersion}/llms.txt`);
	const pages = [...index.matchAll(/^- \[.*?\]\(([^)]+)\)/gm)].map(
		([, href]) => new URL(href ?? "").pathname,
	);
	for (const example of examples) {
		const full = pages
			.map((path) =>
				read(routes.has(path) ? examplePath(example.currency, path) : path),
			)
			.join("\n\n");
		save(example.currency, "/llms-full.txt", full);
		save(example.currency, `/docs/${exampleVersion}/llms-full.txt`, full);
	}
}
if (import.meta.main) generateExamples("dist/public");
