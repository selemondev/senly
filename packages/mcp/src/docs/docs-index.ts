import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";

export interface IndexedDocEntry {
	readonly slug: string;
	readonly title: string;
	readonly description: string;
	readonly url: string;
	readonly content: string;
}

export interface DocSearchResult {
	readonly slug: string;
	readonly title: string;
	readonly description: string;
	readonly url: string;
	readonly score: number;
	readonly snippet: string;
}

const DOCS_BASE_URL = "https://senly.dev/docs";

const BUILTIN_DOCS_FALLBACK: readonly IndexedDocEntry[] = [
	{
		slug: "subscriptions",
		title: "Subscriptions",
		description:
			"Create, update, pause, cancel, and prorate subscriptions with Senly.",
		url: `${DOCS_BASE_URL}/subscriptions`,
		content:
			"Use billing.subscriptions.create({ customer_id, items }, { idempotencyKey }) to start a subscription. Amounts are always integers in minor units paired with ISO-4217 currency.",
	},
	{
		slug: "checkout",
		title: "Checkout",
		description:
			"Create hosted or embedded checkout sessions for one-time payments and subscriptions.",
		url: `${DOCS_BASE_URL}/checkout`,
		content:
			"Use billing.checkout.sessions.create({ mode, line_items, success_url, cancel_url }, { idempotencyKey }) to start a checkout flow.",
	},
	{
		slug: "webhooks",
		title: "Webhooks",
		description:
			"Verify webhook signatures, inspect delivery attempts, and replay failed events.",
		url: `${DOCS_BASE_URL}/webhooks`,
		content:
			"Senly signs webhook payloads with HMAC-SHA256. Never expose signing secrets to AI agents; use senly_webhooks to inspect deliveries and replay failures safely.",
	},
	{
		slug: "mcp",
		title: "Model Context Protocol (@senly/mcp)",
		description:
			"Zero-secret MCP server for AI coding assistants and operational agents.",
		url: `${DOCS_BASE_URL}/mcp`,
		content:
			"@senly/mcp provides Varlock-compatible env auditing, leak scanning, dynamic OpenAPI discovery, entity diagnostics, double-entry ledger auditing, and read-only redacted SQL.",
	},
];

interface ParsedFrontmatter {
	readonly title: string;
	readonly description: string;
	readonly body: string;
}

const parseFrontmatter = (rawMarkdown: string): ParsedFrontmatter => {
	if (!rawMarkdown.startsWith("---\n") && !rawMarkdown.startsWith("---\r\n")) {
		return { title: "", description: "", body: rawMarkdown };
	}

	const closingIndex = rawMarkdown.indexOf("\n---", 4);
	if (closingIndex === -1) {
		return { title: "", description: "", body: rawMarkdown };
	}

	const frontmatterBlock = rawMarkdown.slice(4, closingIndex);
	const body = rawMarkdown.slice(closingIndex + 4).trim();

	let title = "";
	let description = "";

	for (const line of frontmatterBlock.split(/\r?\n/)) {
		const trimmed = line.trim();
		if (trimmed.startsWith("title:")) {
			title = trimmed
				.slice(6)
				.trim()
				.replace(/^["']|["']$/g, "");
		} else if (trimmed.startsWith("description:")) {
			description = trimmed
				.slice(12)
				.trim()
				.replace(/^["']|["']$/g, "");
		}
	}

	return { title, description, body };
};

const extractSnippet = (
	body: string,
	queryTokens: readonly string[],
): string => {
	const cleanedBody = body
		.replace(/^import\s+.*$/gm, "")
		.replace(/<[^>]+>/g, " ")
		.replace(/\s+/g, " ")
		.trim();

	if (cleanedBody.length <= 240) {
		return cleanedBody;
	}

	const lowered = cleanedBody.toLowerCase();
	let matchPosition = -1;
	for (const token of queryTokens) {
		const idx = lowered.indexOf(token);
		if (idx !== -1) {
			matchPosition = idx;
			break;
		}
	}

	if (matchPosition === -1) {
		return `${cleanedBody.slice(0, 240)}...`;
	}

	const start = Math.max(0, matchPosition - 60);
	const end = Math.min(cleanedBody.length, start + 240);
	const prefix = start > 0 ? "..." : "";
	const suffix = end < cleanedBody.length ? "..." : "";
	return `${prefix}${cleanedBody.slice(start, end)}${suffix}`;
};

const collectMarkdownFiles = (
	currentDirectory: string,
	results: string[],
): void => {
	let directoryEntries: string[];
	try {
		directoryEntries = readdirSync(currentDirectory);
	} catch {
		return;
	}

	for (const entryName of directoryEntries) {
		const fullPath = join(currentDirectory, entryName);
		let entryStats;
		try {
			entryStats = statSync(fullPath);
		} catch {
			continue;
		}
		if (entryStats.isDirectory()) {
			collectMarkdownFiles(fullPath, results);
		} else if (
			entryStats.isFile() &&
			(entryName.endsWith(".mdx") || entryName.endsWith(".md"))
		) {
			results.push(fullPath);
		}
	}
};

export const resolveDocsDirectory = (
	workspaceDirectory: string,
	explicitDocsDirectory?: string,
): string | null => {
	if (
		explicitDocsDirectory !== undefined &&
		existsSync(explicitDocsDirectory)
	) {
		return explicitDocsDirectory;
	}

	const candidates = [
		join(workspaceDirectory, "apps", "docs", "content", "docs"),
		join(workspaceDirectory, "content", "docs"),
		join(workspaceDirectory, "docs"),
	];

	for (const candidate of candidates) {
		if (existsSync(candidate)) {
			return candidate;
		}
	}

	return null;
};

export class DocsIndex {
	private readonly documents: readonly IndexedDocEntry[];
	private readonly documentsBySlug: ReadonlyMap<string, IndexedDocEntry>;
	public readonly sourceDirectory: string | null;

	public constructor(docsDirectory: string | null) {
		this.sourceDirectory = docsDirectory;
		const loadedDocuments: IndexedDocEntry[] = [];

		if (docsDirectory !== null && existsSync(docsDirectory)) {
			const filePaths: string[] = [];
			collectMarkdownFiles(docsDirectory, filePaths);

			for (const filePath of filePaths) {
				let rawContent: string;
				try {
					rawContent = readFileSync(filePath, "utf8");
				} catch {
					continue;
				}
				const relativePath = relative(docsDirectory, filePath)
					.split(sep)
					.join("/");
				const slug = relativePath
					.replace(/\.(mdx|md)$/i, "")
					.replace(/\/index$/i, "");
				const parsed = parseFrontmatter(rawContent);

				loadedDocuments.push({
					slug,
					title: parsed.title || slug,
					description: parsed.description,
					url: slug === "index" ? DOCS_BASE_URL : `${DOCS_BASE_URL}/${slug}`,
					content: parsed.body,
				});
			}
		}

		this.documents =
			loadedDocuments.length > 0 ? loadedDocuments : BUILTIN_DOCS_FALLBACK;
		this.documentsBySlug = new Map(
			this.documents.map((doc) => [doc.slug, doc]),
		);
	}

	public get totalCount(): number {
		return this.documents.length;
	}

	public listDocuments(): ReadonlyArray<{
		readonly slug: string;
		readonly title: string;
		readonly url: string;
	}> {
		return this.documents.map((doc) => ({
			slug: doc.slug,
			title: doc.title,
			url: doc.url,
		}));
	}

	public readDocument(
		rawSlug: string,
		maxCharacters = 12_000,
	): (IndexedDocEntry & { readonly truncated: boolean }) | null {
		const normalizedSlug = rawSlug
			.trim()
			.replace(/^\/+/, "")
			.replace(/^docs\//, "")
			.replace(/\.(mdx|md)$/i, "");

		const doc = this.documentsBySlug.get(normalizedSlug);
		if (doc === undefined) {
			return null;
		}

		const truncated = doc.content.length > maxCharacters;
		return {
			...doc,
			content: truncated
				? `${doc.content.slice(0, maxCharacters)}\n\n[Truncated]`
				: doc.content,
			truncated,
		};
	}

	public search(query: string, limit = 8): readonly DocSearchResult[] {
		const normalizedQuery = query.trim().toLowerCase();
		const queryTokens = normalizedQuery.split(/\s+/).filter(Boolean);
		if (queryTokens.length === 0) {
			return this.documents.slice(0, limit).map((doc) => ({
				slug: doc.slug,
				title: doc.title,
				description: doc.description,
				url: doc.url,
				score: 1,
				snippet: extractSnippet(doc.content, []),
			}));
		}

		const scored: DocSearchResult[] = [];
		for (const doc of this.documents) {
			const slugLower = doc.slug.toLowerCase();
			const titleLower = doc.title.toLowerCase();
			const descLower = doc.description.toLowerCase();
			const contentLower = doc.content.toLowerCase();

			let score = 0;
			for (const token of queryTokens) {
				if (slugLower === token || slugLower.endsWith(`/${token}`)) {
					score += 12;
				} else if (slugLower.includes(token)) {
					score += 6;
				}
				if (titleLower.includes(token)) {
					score += 8;
				}
				if (descLower.includes(token)) {
					score += 4;
				}
				if (contentLower.includes(token)) {
					score += 2;
				}
			}

			if (score > 0) {
				scored.push({
					slug: doc.slug,
					title: doc.title,
					description: doc.description,
					url: doc.url,
					score,
					snippet: extractSnippet(doc.content, queryTokens),
				});
			}
		}

		return scored
			.sort((left, right) => right.score - left.score)
			.slice(0, Math.max(1, Math.min(limit, 25)));
	}
}
