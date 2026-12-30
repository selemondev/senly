import {
	existsSync,
	readdirSync,
	readFileSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

type FoundLink = {
	page: string;
	link: string;
	kind: "wiki" | "relative" | "url";
};
type DeadLink = { page: string; link: string; reason: string };

const CONCURRENCY = 8;
const TIMEOUT_MS = 20_000;
const ATTEMPTS = 3;
const SKIPPED_HOSTS = new Set([
	"localhost",
	"127.0.0.1",
	"0.0.0.0",
	"example.com",
]);
const SKIPPED_SUFFIXES = [
	".example.com",
	".example",
	".invalid",
	".test",
	".localhost",
];

export const stripCode = (markdown: string): string =>
	markdown
		.replace(/^(```|~~~)[^\n]*\n[\s\S]*?^\1[^\n]*$/gm, "")
		.replace(/`[^`\n]*`/g, "");

const trimUrl = (url: string): string =>
	url.replace(/[.,;:!?'"*_]+$/, "").replace(/\)+$/, "");

export const extractLinks = (page: string, markdown: string): FoundLink[] => {
	const text = stripCode(markdown);
	const links: FoundLink[] = [];

	for (const match of text.matchAll(/\[\[([^\]]+)\]\]/g)) {
		const inner = match[1] ?? "";
		const target = inner.includes("|")
			? inner.slice(inner.lastIndexOf("|") + 1)
			: inner;
		links.push({ page, link: target.trim(), kind: "wiki" });
	}

	for (const match of text.matchAll(
		/\]\(\s*<?([^)\s>]+)>?(?:\s+"[^"]*")?\s*\)/g,
	)) {
		const target = match[1] ?? "";
		if (/^https?:\/\//i.test(target)) {
			links.push({ page, link: trimUrl(target), kind: "url" });
		} else if (
			!/^[a-z][a-z0-9+.-]*:/i.test(target) &&
			!target.startsWith("#")
		) {
			links.push({ page, link: target, kind: "relative" });
		}
	}

	const withoutMarkdownLinks = text.replace(/\]\([^)]*\)/g, "]");
	for (const match of withoutMarkdownLinks.matchAll(
		/https?:\/\/[^\s<>"'\])]+/gi,
	)) {
		links.push({ page, link: trimUrl(match[0]), kind: "url" });
	}
	return links;
};

export const isCheckableUrl = (link: string): boolean => {
	if (/[<>{}$]/.test(link) || link.includes("...") || link.includes("…"))
		return false;
	try {
		const { hostname } = new URL(link);
		if (SKIPPED_HOSTS.has(hostname)) return false;
		return !SKIPPED_SUFFIXES.some((suffix) => hostname.endsWith(suffix));
	} catch {
		return false;
	}
};

const markdownFiles = (root: string): string[] => {
	if (!existsSync(root)) return [];
	const found: string[] = [];
	const walk = (directory: string): void => {
		for (const name of readdirSync(directory)) {
			if (name === "node_modules" || name === ".git" || name === ".next")
				continue;
			const path = join(directory, name);
			if (statSync(path).isDirectory()) walk(path);
			else if (/\.mdx?$/.test(name)) found.push(path);
		}
	};
	walk(root);
	return found;
};

const pageExists = (path: string): boolean =>
	[
		path,
		`${path}.md`,
		`${path}.mdx`,
		join(path, "index.md"),
		join(path, "index.mdx"),
	].some((candidate) => existsSync(candidate) && statSync(candidate).isFile());

const checkWikiLink = (root: string, target: string): string | null => {
	const slug = target.replace(/#.*$/, "").trim().replaceAll(" ", "-");
	return pageExists(join(root, slug)) ? null : `No wiki page named "${slug}".`;
};

const checkRelativeLink = (
	root: string,
	file: string,
	target: string,
): string | null => {
	const path = decodeURIComponent(target.replace(/[?#].*$/, ""));
	if (path === "") return null;
	const base = path.startsWith("/") ? root : dirname(file);
	return pageExists(resolve(base, path.replace(/^\//, "")))
		? null
		: `No file at "${path}".`;
};

const request = async (
	url: string,
	method: "HEAD" | "GET",
	headers: Record<string, string>,
): Promise<Response> => {
	const response = await fetch(url, {
		method,
		headers,
		redirect: "follow",
		signal: AbortSignal.timeout(TIMEOUT_MS),
	});
	await response.body?.cancel();
	return response;
};

export const probe = async (
	url: string,
	headers: Record<string, string>,
): Promise<string | null> => {
	let reason = "";
	for (let attempt = 1; attempt <= ATTEMPTS; attempt += 1) {
		try {
			let response = await request(url, "HEAD", headers);
			if ([403, 405, 501, 404].includes(response.status)) {
				response = await request(url, "GET", headers);
			}
			const { status } = response;
			if (
				status === 403 &&
				response.headers.get("cf-mitigated") === "challenge"
			) {
				console.warn(
					`Deferred ${url}: Cloudflare requested a browser check (HTTP 403).`,
				);
				return null;
			}
			const retryAfter = response.headers.get("retry-after");
			if (
				status === 503 &&
				retryAfter !== null &&
				/^\d+$/.test(retryAfter) &&
				Number(retryAfter) * 1_000 > TIMEOUT_MS
			) {
				console.warn(
					`Deferred ${url}: HTTP 503, retry after ${retryAfter} seconds.`,
				);
				return null;
			}
			if (status < 400 || status === 401 || status === 429) return null;
			reason = `HTTP ${status}`;
			if (status < 500) return reason;
		} catch (error) {
			reason = error instanceof Error ? error.message : String(error);
		}
		if (attempt < ATTEMPTS) await sleep(attempt * 2_000);
	}
	return reason;
};

type GithubContext = {
	repository: string;
	isPrivate: boolean;
	token: string | undefined;
};

const checkUrl = async (
	url: string,
	github: GithubContext,
): Promise<string | null> => {
	const parsed = new URL(url);
	const ownRepo = `https://github.com/${github.repository}`.toLowerCase();
	const isOwnGithubPage =
		parsed.hostname === "github.com" &&
		`${parsed.origin}${parsed.pathname}`.toLowerCase().startsWith(ownRepo);

	if (isOwnGithubPage && github.isPrivate) {
		const issue = /\/(?:issues|pull)\/(\d+)\/?$/.exec(parsed.pathname);
		if (issue === null || github.token === undefined) return null;
		const { status } = await request(
			`https://api.github.com/repos/${github.repository}/issues/${issue[1]}`,
			"GET",
			{
				authorization: `Bearer ${github.token}`,
				accept: "application/vnd.github+json",
				"user-agent": "senly-link-check",
			},
		);
		return status === 404 ? "Issue or pull request not found." : null;
	}
	return probe(url, { "user-agent": "senly-link-check", accept: "*/*" });
};

const runPool = async <T>(
	items: T[],
	work: (item: T) => Promise<void>,
): Promise<void> => {
	const queue = items.values();
	const worker = async (): Promise<void> => {
		for (const item of queue) await work(item);
	};
	await Promise.all(
		Array.from({ length: Math.min(CONCURRENCY, items.length) }, worker),
	);
};

const formatReport = (dead: DeadLink[]): string => {
	const rows = dead.map(
		(entry) => `| ${entry.page} | ${entry.link} | ${entry.reason} |`,
	);
	return [
		`${dead.length} dead ${dead.length === 1 ? "link" : "links"}`,
		"",
		"| Page | Link | Problem |",
		"| --- | --- | --- |",
		...rows,
		"",
	].join("\n");
};

const main = async (): Promise<void> => {
	const roots = process.argv
		.slice(2)
		.filter((entry) => !entry.startsWith("--"));
	if (roots.length === 0) {
		console.error("Usage: check-links.ts <directory>... [--report <file>]");
		process.exit(2);
	}
	const reportIndex = process.argv.indexOf("--report");
	const reportPath =
		reportIndex === -1 ? undefined : process.argv[reportIndex + 1];
	const github: GithubContext = {
		repository: process.env.GITHUB_REPOSITORY ?? "selemondev/senly",
		isPrivate: process.env.REPOSITORY_PRIVATE === "true",
		token: process.env.GITHUB_TOKEN,
	};

	const dead: DeadLink[] = [];
	const urls = new Map<string, string[]>();
	let pageCount = 0;

	for (const root of roots) {
		const absolute = resolve(root);
		for (const file of markdownFiles(absolute)) {
			pageCount += 1;
			const page = `${relative(dirname(absolute), file)}`;
			for (const found of extractLinks(page, readFileSync(file, "utf8"))) {
				if (found.kind === "wiki") {
					const reason = checkWikiLink(absolute, found.link);
					if (reason) dead.push({ page, link: `[[${found.link}]]`, reason });
				} else if (found.kind === "relative") {
					const reason = checkRelativeLink(absolute, file, found.link);
					if (reason) dead.push({ page, link: found.link, reason });
				} else if (isCheckableUrl(found.link)) {
					const pages = urls.get(found.link) ?? [];
					if (!pages.includes(page)) pages.push(page);
					urls.set(found.link, pages);
				}
			}
		}
	}

	await runPool([...urls.entries()], async ([url, pages]) => {
		const reason = await checkUrl(url, github);
		if (reason)
			for (const page of pages) dead.push({ page, link: url, reason });
	});

	dead.sort(
		(a, b) => a.page.localeCompare(b.page) || a.link.localeCompare(b.link),
	);
	console.log(`Checked ${pageCount} pages and ${urls.size} external links.`);
	if (dead.length === 0) return;

	const report = formatReport(dead);
	console.error(report);
	if (reportPath) writeFileSync(reportPath, report);
	process.exit(1);
};

if (import.meta.main) await main();
