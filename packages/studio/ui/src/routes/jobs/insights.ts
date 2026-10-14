import type { JobRunsSearch } from "./search";

const SEARCH_WORDS_MAX = 5;
const EDGE_PUNCTUATION = /^[("'[]+|[)"'\].,;:!?]+$/g;
const PLAIN_WORD = /^\p{L}{3,}$/u;

/**
 * The first distinct plain words of a masked error message. Runs keeps a job only when every free-text word
 * matches, so masked ids and numbers (`<id>`, `<n>`) and short words stay out, and a `field:value` token never forms.
 */
export const messageSearchWords = (message: string): string =>
	[
		...new Set(
			message
				.split(/\s+/)
				.map((token) => token.replace(EDGE_PUNCTUATION, ""))
				.filter((word) => PLAIN_WORD.test(word)),
		),
	]
		.slice(0, SEARCH_WORDS_MAX)
		.join(" ");

/**
 * A job name's segments as free-text words (`payment:initiate:DARAJA` → `payment initiate DARAJA`): kept whole,
 * `payment:…` would read as a field filter. Masked segments (`evt_<id>`) stay out.
 */
export const jobNameSearchWords = (name: string): string =>
	name
		.split(/[\s:]+/)
		.filter((word) => word !== "" && !word.includes("<"))
		.join(" ");

/** Failed runs since `from`, narrowed to one queue and to free-text words when there are any. */
export const failedRunsSearch = (
	queue: string | undefined,
	words: string,
	from: string,
): JobRunsSearch => {
	const search: JobRunsSearch = { state: "failed", from };
	if (queue !== undefined) search.queue = queue;
	if (words !== "") search.q = words;
	return search;
};

/** Runs for an error group since `from`: its words when the message has any, else its job name when the group has one. */
export const errorGroupRunsSearch = (
	group: {
		message: string;
		queues: readonly string[];
		names: readonly string[];
	},
	from: string,
): JobRunsSearch => {
	const words = messageSearchWords(group.message);
	const name = group.names.length === 1 ? group.names[0] : undefined;
	return failedRunsSearch(
		group.queues.length === 1 ? group.queues[0] : undefined,
		words === "" && name !== undefined ? jobNameSearchWords(name) : words,
		from,
	);
};

/** 0–1, or `null` when nothing finished. */
export const failureRate = (failed: number, total: number): number | null =>
	total === 0 ? null : failed / total;

const PERCENT = new Intl.NumberFormat("en-US", {
	style: "percent",
	maximumFractionDigits: 1,
});

export const formatRate = (rate: number | null): string =>
	rate === null ? "—" : PERCENT.format(rate);

const COUNT = new Intl.NumberFormat("en-US");

/** `1 failure`, `1,204 failures`. */
export const failureCount = (count: number): string =>
	count === 1 ? "1 failure" : `${COUNT.format(count)} failures`;
