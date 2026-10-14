import type { JobRunsSearch } from "./search";

const SEARCH_WORDS_MAX = 5;
const EDGE_PUNCTUATION = /^[("'[]+|[)"'\].,;:!?]+$/g;
const PLAIN_WORD = /^\p{L}{3,}$/u;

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

export const jobNameSearchWords = (name: string): string =>
	name
		.split(/[\s:]+/)
		.filter((word) => word !== "" && !word.includes("<"))
		.join(" ");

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

export const failureRate = (failed: number, total: number): number | null =>
	total === 0 ? null : failed / total;

const PERCENT = new Intl.NumberFormat("en-US", {
	style: "percent",
	maximumFractionDigits: 1,
});

export const formatRate = (rate: number | null): string =>
	rate === null ? "—" : PERCENT.format(rate);

const COUNT = new Intl.NumberFormat("en-US");

export const failureCount = (count: number): string =>
	count === 1 ? "1 failure" : `${COUNT.format(count)} failures`;
