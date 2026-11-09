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
			const lede =
				page.split("\n").find((line) => line.startsWith("Every ")) ?? "";
			expect(lede, slug).toContain(`starts as ${code(graph.initial)}`);
			for (const status of graph.createdIn) {
				expect(lede, `${slug} ${status}`).toContain(code(status));
			}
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

	it("words each move from its description", () => {
		const row = rowOf(pageOf("refund"), "PROCESSING");
		expect(row).toContain(
			`${code("SUCCEEDED")} when M-PESA confirms the reversal`,
		);
		expect(row).toContain(
			`${code("CANCELED")} when the caller cancels the refund after M-PESA reports another refund already reversed the payment`,
		);
		expect(row).not.toContain("reversalClaimedByAnotherRefund");
		expect(row).not.toContain("REFUND_SUCCEEDED");
	});

	it("names every status a new record starts in", () => {
		expect(pageOf("subscription")).toContain(
			`Every subscription starts as ${code("INCOMPLETE")}, ${code("TRIALING")} or ${code("ACTIVE")}.`,
		);
		expect(pageOf("invoice")).toContain(
			`Every invoice starts as ${code("DRAFT")}.`,
		);
	});

	it("falls back to the event and guard in plain words without a description", () => {
		expect(
			describeMove({
				event: "CANCEL",
				target: "CANCELED",
				guard: "reversalClaimedByAnotherRefund",
				description: null,
			}),
		).toBe(
			`${code("CANCELED")} on cancel, only when reversal claimed by another refund`,
		);
	});

	it("lists no refusal codes", () => {
		for (const { slug } of entries) {
			const page = pageOf(slug);
			expect(page, slug).not.toContain("## Refusal codes");
			expect(page, slug).not.toContain("INVALID_STATUS_TRANSITION");
		}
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
