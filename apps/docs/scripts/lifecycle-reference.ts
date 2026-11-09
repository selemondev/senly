import {
	type LifecycleGraph,
	type LifecycleRefusal,
	UNMAPPED_REFUSAL,
} from "../../../packages/machines/src/lifecycle";
import { lifecycles } from "../../../packages/machines/src/registry";

export interface LifecycleReferenceFile {
	path: string;
	content: string;
}

interface LifecycleResource {
	slug: string;
	label: string;
	graph: LifecycleGraph<string, string>;
	refusals: readonly LifecycleRefusal<string, string>[];
}

const REFERENCE_DIR = "docs/lifecycles";
const REFERENCE_URL = "/docs/lifecycles";

// `<wbr />` after each underscore lets long codes wrap in a 390px table, at the cost of markup in the MDX source.
export const code = (value: string | number) =>
	`<code>${String(value).replaceAll("_", "_<wbr />")}</code>`;

const words = (identifier: string) =>
	identifier
		.replaceAll(/([a-z0-9])([A-Z])/g, "$1 $2")
		.replaceAll("_", " ")
		.toLowerCase();

const sentence = (value: string) =>
	`${value.charAt(0).toUpperCase()}${value.slice(1)}`;

const list = (values: string[], conjunction: "and" | "or") =>
	values.length <= 1
		? (values[0] ?? "")
		: `${values.slice(0, -1).join(", ")} ${conjunction} ${values.at(-1)}`;

function lifecycleResources(): LifecycleResource[] {
	return Object.entries(lifecycles).map(([key, lifecycle]) => ({
		slug: key.replaceAll("_", "-"),
		label: lifecycle.name,
		graph: lifecycle.graph(),
		refusals: lifecycle.refusals(),
	}));
}

export function describeMove(edge: {
	event: string;
	target: string;
	guard: string | null;
}): string {
	const move = `${code(edge.target)} on ${words(edge.event)}`;
	return edge.guard === null ? move : `${move}, only when ${words(edge.guard)}`;
}

export function describeRefusal(
	events: string[],
	status: string,
	guard: string | null,
): string {
	const move = `${sentence(list(events.map(words), "or"))} from ${code(status)}`;
	return guard === null ? move : `${move}, unless ${words(guard)}`;
}

function frontmatter(title: string, description: string): string {
	return `---\ntitle: ${JSON.stringify(title)}\ndescription: ${JSON.stringify(description)}\n---`;
}

function table(header: string[], rows: string[][]): string {
	return [
		`| ${header.join(" | ")} |`,
		`| ${header.map(() => "---").join(" | ")} |`,
		...rows.map((row) => `| ${row.join(" | ")} |`),
	].join("\n");
}

function finalStatuses(resource: LifecycleResource): string[] {
	return resource.graph.states
		.filter((state) => state.final)
		.map((state) => code(state.status));
}

function lede(resource: LifecycleResource): string {
	const ends = finalStatuses(resource);
	const start = `Every ${resource.label} starts as ${code(resource.graph.initial)}.`;
	if (ends.length === 0) return `${start} No status is final.`;
	return `${start} ${list(ends, "and")} ${ends.length === 1 ? "is" : "are"} final.`;
}

function statusRows(resource: LifecycleResource): string[][] {
	return resource.graph.states.map((state) => [
		code(state.status),
		state.final ? "Yes" : "No",
		state.on.length === 0 ? "None" : state.on.map(describeMove).join("<br />"),
	]);
}

interface RefusalRow {
	code: string;
	httpStatus: number;
	moves: Map<
		string,
		{ status: string; guard: string | null; events: string[] }
	>;
}

function refusalRows(resource: LifecycleResource): string[][] {
	const rows = new Map<string, RefusalRow>();
	for (const refusal of resource.refusals) {
		const rowKey = `${refusal.code}:${refusal.httpStatus}`;
		const row = rows.get(rowKey) ?? {
			code: refusal.code,
			httpStatus: refusal.httpStatus,
			moves: new Map(),
		};
		const guard =
			resource.graph.states
				.find((state) => state.status === refusal.status)
				?.on.find((edge) => edge.event === refusal.event)?.guard ?? null;
		const moveKey = `${refusal.status}:${guard}`;
		const move = row.moves.get(moveKey) ?? {
			status: refusal.status,
			guard,
			events: [],
		};
		move.events.push(refusal.event);
		row.moves.set(moveKey, move);
		rows.set(rowKey, row);
	}
	return [
		...[...rows.values()].map((row) => [
			code(row.code),
			code(row.httpStatus),
			[...row.moves.values()]
				.map((move) => describeRefusal(move.events, move.status, move.guard))
				.join("<br />"),
		]),
		[
			code(UNMAPPED_REFUSAL.code),
			code(UNMAPPED_REFUSAL.httpStatus),
			"Any other move the current status does not allow",
		],
	];
}

function resourcePage(resource: LifecycleResource): LifecycleReferenceFile {
	const label = sentence(resource.label);
	const content = [
		frontmatter(
			`${label} statuses`,
			`${label} statuses, the moves allowed from each and the codes for refused moves`,
		),
		lede(resource),
		"## Status moves",
		"Each row lists one status, the statuses it moves to and the action behind each move.",
		table(["Status", "Final", "Moves to"], statusRows(resource)),
		"## Refusal codes",
		"A refused move fails with one of these codes and leaves the status unchanged.",
		table(["Code", "HTTP status", "Refused move"], refusalRows(resource)),
	].join("\n\n");
	return {
		path: `${REFERENCE_DIR}/${resource.slug}.mdx`,
		content: `${content}\n`,
	};
}

function indexPage(resources: LifecycleResource[]): LifecycleReferenceFile {
	const content = [
		frontmatter(
			"Status lifecycles",
			`Statuses, allowed moves and refusal codes per resource: ${list(
				resources.map((resource) => resource.label),
				"and",
			)}`,
		),
		"Each page lists one resource's statuses, the moves allowed from each status and the error codes for refused moves.",
		table(
			["Resource", "Starts as", "Final statuses"],
			resources.map((resource) => {
				const ends = finalStatuses(resource);
				return [
					`[${sentence(resource.label)}](${REFERENCE_URL}/${resource.slug})`,
					code(resource.graph.initial),
					ends.length === 0 ? "None" : ends.join(", "),
				];
			}),
		),
	].join("\n\n");
	return { path: `${REFERENCE_DIR}/index.mdx`, content: `${content}\n` };
}

function sidebar(resources: LifecycleResource[]): LifecycleReferenceFile {
	const meta = {
		title: "Status lifecycles",
		pages: resources.map((resource) => resource.slug),
	};
	return {
		path: `${REFERENCE_DIR}/meta.json`,
		content: `${JSON.stringify(meta, null, "\t")}\n`,
	};
}

export function buildLifecycleReference(): LifecycleReferenceFile[] {
	const resources = lifecycleResources();
	return [
		indexPage(resources),
		sidebar(resources),
		...resources.map(resourcePage),
	];
}
