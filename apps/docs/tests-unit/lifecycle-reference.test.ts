import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

import { findPath } from "fumadocs-core/page-tree";
import { loader, type VirtualFile } from "fumadocs-core/source";
import { describe, expect, it } from "vitest";

import { lifecycles } from "../../../packages/machines/src/registry";
import {
	buildLifecycleReference,
	code,
	describeMove,
	describeRefusal,
} from "../scripts/lifecycle-reference";

const CONTENT_DIR = fileURLToPath(new URL("../content", import.meta.url));
const reference = buildLifecycleReference();
const fileAt = (path: string) => reference.find((file) => file.path === path);
const entries = Object.entries(lifecycles).map(([key, lifecycle]) => ({
	slug: key.replaceAll("_", "-"),
	lifecycle,
}));

function pageOf(slug: string): string {
	const page = fileAt(`docs/lifecycles/${slug}.mdx`);
	expect(page, slug).toBeDefined();
	return page?.content ?? "";
}

function rowOf(page: string, status: string): string {
	const row = page
		.split("\n")
		.find((line) => line.startsWith(`| ${code(status)} |`));
	expect(row, status).toBeDefined();
	return row ?? "";
}

function siteSource() {
	const generated = new Set(reference.map((file) => file.path));
	const handWritten = readdirSync(CONTENT_DIR, {
		recursive: true,
		encoding: "utf8",
	})
		.map((path) => relative(CONTENT_DIR, join(CONTENT_DIR, path)))
		.filter((path) => !generated.has(path))
		.flatMap((path): VirtualFile[] => {
			if (path.endsWith(".mdx")) return [{ type: "page", path, data: {} }];
			if (path.endsWith("meta.json")) {
				const data = JSON.parse(readFileSync(join(CONTENT_DIR, path), "utf8"));
				return [{ type: "meta", path, data }];
			}
			return [];
		});
	const files: VirtualFile[] = [
		...handWritten,
		...reference.map((file): VirtualFile =>
			file.path.endsWith(".json")
				? { type: "meta", path: file.path, data: JSON.parse(file.content) }
				: { type: "page", path: file.path, data: {} },
		),
	];
	return loader({ baseUrl: "/", source: { files } });
}

describe("lifecycle reference", () => {
	it("generates one titled page for every registry lifecycle", () => {
		expect(entries.length).toBeGreaterThan(0);
		for (const { slug, lifecycle } of entries) {
			const label = lifecycle.name;
			expect(pageOf(slug), slug).toContain(
				`title: ${JSON.stringify(`${label.charAt(0).toUpperCase()}${label.slice(1)} statuses`)}`,
			);
		}
		expect(reference).toHaveLength(entries.length + 2);
	});

	it("lists every status and every move from graph() in the status row", () => {
		for (const { slug, lifecycle } of entries) {
			const page = pageOf(slug);
			const graph = lifecycle.graph();
			expect(page, slug).toContain(`starts as ${code(graph.initial)}`);
			for (const state of graph.states) {
				const row = rowOf(page, state.status);
				expect(row, state.status).toContain(state.final ? "| Yes |" : "| No |");
				for (const edge of state.on) {
					expect(row, `${state.status} ${edge.event}`).toContain(
						describeMove(edge),
					);
				}
				if (state.on.length === 0) expect(row).toMatch(/\| None \|$/);
			}
		}
	});

	it("names a guard in plain words on its move", () => {
		const row = rowOf(pageOf("refund"), "PROCESSING");
		expect(row).toContain(
			`${code("CANCELED")} on cancel, only when reversal claimed by another refund`,
		);
		expect(row).not.toContain("reversalClaimedByAnotherRefund");
	});

	it("lists every refusal code with its HTTP status and refused moves", () => {
		for (const { slug, lifecycle } of entries) {
			const page = pageOf(slug);
			const lines = page.split("\n");
			for (const refusal of lifecycle.refusals()) {
				const row = lines.find((line) =>
					line.startsWith(
						`| ${code(refusal.code)} | ${code(refusal.httpStatus)} |`,
					),
				);
				expect(row, refusal.code).toBeDefined();
				const moves = (row ?? "").split(" | ")[2]?.split("<br />") ?? [];
				const event = refusal.event.replaceAll("_", " ").toLowerCase();
				expect(
					moves.some(
						(move) =>
							move.includes(` from ${code(refusal.status)}`) &&
							move.toLowerCase().includes(event),
					),
					`${refusal.event} from ${refusal.status}`,
				).toBe(true);
			}
			expect(page).toContain(
				`| ${code("INVALID_STATUS_TRANSITION")} | ${code(409)} | Any other move the current status does not allow |`,
			);
		}
	});

	it("groups refused moves by status and names the guard that would allow one", () => {
		const row = pageOf("refund")
			.split("\n")
			.find((line) =>
				line.startsWith(`| ${code("REFUND_ALREADY_PROCESSING")} |`),
			);
		expect(row).toBe(
			`| ${code("REFUND_ALREADY_PROCESSING")} | ${code(409)} | ${describeRefusal(["PROCESS", "RETRY"], "PROCESSING", null)}<br />${describeRefusal(["CANCEL"], "PROCESSING", "reversalClaimedByAnotherRefund")} |`,
		);
		expect(describeRefusal(["PROCESS", "RETRY"], "PROCESSING", null)).toBe(
			`Process or retry from ${code("PROCESSING")}`,
		);
		expect(
			describeRefusal(
				["CANCEL"],
				"PROCESSING",
				"reversalClaimedByAnotherRefund",
			),
		).toBe(
			`Cancel from ${code("PROCESSING")}, unless reversal claimed by another refund`,
		);
	});

	it("links every lifecycle page from the index in registry order", () => {
		const index = fileAt("docs/lifecycles/index.mdx")?.content ?? "";
		const links = [
			...index.matchAll(/\]\(\/docs\/lifecycles\/([a-z-]+)\)/g),
		].map((match) => match[1]);
		expect(links).toEqual(entries.map((entry) => entry.slug));
		const meta = JSON.parse(fileAt("docs/lifecycles/meta.json")?.content ?? "");
		expect(meta.pages).toEqual(entries.map((entry) => entry.slug));
	});

	it("resolves the index and every lifecycle page in the docs page tree", () => {
		const source = siteSource();
		const tree = source.getPageTree();
		for (const url of [
			"/docs/lifecycles",
			...entries.map((entry) => `/docs/lifecycles/${entry.slug}`),
		]) {
			expect(
				source.getPages().some((page) => page.url === url),
				url,
			).toBe(true);
			expect(
				findPath(
					tree.children,
					(node) => node.type === "page" && node.url === url,
				),
				url,
			).not.toBeNull();
		}
	});
});
