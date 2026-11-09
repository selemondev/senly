import type {
	LifecycleEdge,
	LifecycleGraph,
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
}

const REFERENCE_DIR = "docs/lifecycles";
const REFERENCE_URL = "/docs/lifecycles";

// `<wbr />` after each underscore lets long statuses wrap in a 390px table, at the cost of markup in the MDX source.
export const code = (value: string) =>
	`<code>${value.replaceAll("_", "_<wbr />")}</code>`;

const words = (identifier: string) =>
	identifier
		.replaceAll(/([a-z0-9])([A-Z])/g, "$1 $2")
		.replaceAll("_", " ")
		.toLowerCase();

const sentence = (value: string) =>
	`${value.charAt(0).toUpperCase()}${value.slice(1)}`;

const list = (values: string[], conjunction = "and") =>
	values.length <= 1
		? (values[0] ?? "")
		: `${values.slice(0, -1).join(", ")} ${conjunction} ${values.at(-1)}`;

function lifecycleResources(): LifecycleResource[] {
	return Object.entries(lifecycles).map(([key, lifecycle]) => ({
		slug: key.replaceAll("_", "-"),
		label: lifecycle.name,
		graph: lifecycle.graph(),
	}));
}

export function describeMove(edge: LifecycleEdge<string, string>): string {
	if (edge.description !== null) {
		return `${code(edge.target)} when ${edge.description}`;
	}
	const move = `${code(edge.target)} on ${words(edge.event)}`;
	return edge.guard === null ? move : `${move}, only when ${words(edge.guard)}`;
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
	const start = `Every ${resource.label} starts as ${list(resource.graph.createdIn.map(code), "or")}.`;
	if (ends.length === 0) return `${start} No status is final.`;
	return `${start} ${list(ends)} ${ends.length === 1 ? "is" : "are"} final.`;
}

function statusRows(resource: LifecycleResource): string[][] {
	return resource.graph.states.map((state) => [
		code(state.status),
		state.final ? "Yes" : "No",
		state.on.length === 0 ? "None" : state.on.map(describeMove).join("<br />"),
	]);
}

function resourcePage(resource: LifecycleResource): LifecycleReferenceFile {
	const label = sentence(resource.label);
	const content = [
		frontmatter(
			`${label} statuses`,
			`${label} statuses and the moves allowed from each`,
		),
		lede(resource),
		"## Status moves",
		"Each row names a status, says whether it is final and lists each status it moves to and when.",
		table(["Status", "Final", "Moves to"], statusRows(resource)),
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
			`Statuses and allowed moves per resource: ${list(
				resources.map((resource) => resource.label),
			)}`,
		),
		"Each page lists one resource's statuses and the moves allowed from each status.",
		table(
			["Resource", "Starts as", "Final statuses"],
			resources.map((resource) => {
				const ends = finalStatuses(resource);
				return [
					`[${sentence(resource.label)}](${REFERENCE_URL}/${resource.slug})`,
					list(resource.graph.createdIn.map(code), "or"),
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
