"use client";

import { usePathname, useRouter } from "fumadocs-core/framework";
import {
	type SearchResultRecord,
	useDocsSearch,
	useHighlightQuery,
} from "fumadocs-core/search/client";
import { flexsearchStaticClient } from "fumadocs-core/search/client/flexsearch-static";
import {
	SearchDialog,
	SearchDialogClose,
	SearchDialogContent,
	SearchDialogFooter,
	SearchDialogHeader,
	SearchDialogIcon,
	SearchDialogInput,
	SearchDialogList,
	SearchDialogListItem,
	SearchDialogOverlay,
	type SearchItemType,
	useSearch,
} from "fumadocs-ui/components/dialog/search";
import type { SharedProps } from "fumadocs-ui/contexts/search";
import {
	BookOpen,
	Braces,
	CircleAlert,
	Clock,
	Hash,
	Layers,
	type LucideIcon,
	PanelsTopLeft,
	SquareTerminal,
	TextQuote,
} from "lucide-react";
import {
	type ReactNode,
	useCallback,
	useEffect,
	useMemo,
	useState,
} from "react";
import { z } from "zod";

import { docsVersion, topicPath, versionPath } from "../../lib/versions";

type ScopeId = "all" | "guides" | "api" | "errors" | "cli" | "studio";

type Scope = {
	id: ScopeId;
	label: string;
	hint: string;
	placeholder: string;
	prefix?: string;
	icon: LucideIcon;
};

const ALL_SCOPE: Scope = {
	id: "all",
	label: "All",
	hint: "Every page in the docs",
	placeholder: "Search guides, API, errors and CLI",
	icon: Layers,
};

const GUIDES_SCOPE: Scope = {
	id: "guides",
	label: "Guides",
	hint: "Concepts and how-to guides",
	placeholder: "Search guides",
	icon: BookOpen,
};

const SCOPES: readonly Scope[] = [
	ALL_SCOPE,
	GUIDES_SCOPE,
	{
		id: "api",
		label: "API",
		hint: "HTTP endpoints and their parameters",
		placeholder: "Search API endpoints",
		prefix: "/docs/api",
		icon: Braces,
	},
	{
		id: "errors",
		label: "Errors",
		hint: "Error codes and how to fix them",
		placeholder: "Search error codes",
		prefix: "/docs/errors",
		icon: CircleAlert,
	},
	{
		id: "cli",
		label: "CLI",
		hint: "CLI commands and flags",
		placeholder: "Search CLI commands",
		prefix: "/docs/cli",
		icon: SquareTerminal,
	},
	{
		id: "studio",
		label: "Studio",
		hint: "Studio screens",
		placeholder: "Search Studio pages",
		prefix: "/docs/studio",
		icon: PanelsTopLeft,
	},
];

const SUGGESTED: readonly { title: string; parent: string; url: string }[] = [
	{ title: "Quickstart", parent: "Get started", url: "/docs" },
	{
		title: "Subscriptions",
		parent: "Bill subscriptions",
		url: "/docs/subscriptions",
	},
	{
		title: "Checkout Sessions",
		parent: "Accept payments",
		url: "/docs/checkout",
	},
	{ title: "Webhooks", parent: "Guides", url: "/docs/webhooks" },
	{ title: "API Reference", parent: "Reference", url: "/docs/api" },
	{ title: "Error codes", parent: "Reference", url: "/docs/errors" },
];

const RECENT_KEY = "senly:docs-search:recent";
const RECENT_LIMIT = 5;
const CHILD_LIMIT = 3;

const recentSchema = z.array(
	z.object({
		title: z.string(),
		parent: z.string().optional(),
		url: z.string(),
	}),
);

type Recent = z.infer<typeof recentSchema>[number];

function readRecent(key: string): Recent[] {
	if (typeof window === "undefined") return [];
	try {
		const parsed = recentSchema.safeParse(
			JSON.parse(localStorage.getItem(key) ?? "[]"),
		);
		return parsed.success ? parsed.data : [];
	} catch {
		return [];
	}
}

function writeRecent(key: string, items: Recent[]) {
	try {
		localStorage.setItem(key, JSON.stringify(items));
	} catch {
		return;
	}
}

function scopeFor(url: string): Scope {
	const path = topicPath(url.split("#")[0] ?? url);
	return (
		SCOPES.find(
			({ prefix }) =>
				prefix !== undefined &&
				(path === prefix || path.startsWith(`${prefix}/`)),
		) ?? GUIDES_SCOPE
	);
}

function plainText(markdown: string): string {
	return markdown
		.replaceAll("`", "")
		.replaceAll(/\*\*|__/g, "")
		.replaceAll(/[-:]{3,}/g, "")
		.replaceAll(/\s*\|\s*/g, " ")
		.replaceAll(/\s{2,}/g, " ")
		.replace(/^>\s*/, "")
		.trim();
}

function excerpt(text: string, term: string): string {
	const plain = plainText(text);
	const at = plain
		.toLowerCase()
		.indexOf(term.trim().toLowerCase().split(/\s+/)[0] ?? "");
	if (at <= 40) return plain;
	return `…${plain.slice(at - 32)}`;
}

function titleRank(title: string, search: string): number {
	const text = title.toLowerCase();
	if (text === search) return 0;
	if (text.startsWith(search)) return 1;
	if (text.includes(search)) return 2;
	return 3;
}

type Block = {
	page: SearchResultRecord;
	children: SearchResultRecord[];
	scope: ScopeId;
};

function groupResults(records: readonly SearchResultRecord[]): Block[] {
	const blocks: Block[] = [];
	for (const record of records) {
		if (record.type === "page") {
			blocks.push({
				page: record,
				children: [],
				scope: scopeFor(record.url).id,
			});
			continue;
		}
		const block = blocks.at(-1);
		if (block === undefined || block.children.length >= CHILD_LIMIT) continue;
		block.children.push({
			...record,
			breadcrumbs: [plainText(block.page.content)],
		});
	}
	return blocks;
}

function rankBlocks(blocks: Block[], search: string): Block[] {
	const term = search.trim().toLowerCase();
	return blocks
		.map((block, order) => ({
			block,
			order,
			rank: titleRank(plainText(block.page.content), term),
			reference: block.scope === "api" || block.scope === "errors" ? 1 : 0,
			length: block.page.content.length,
		}))
		.sort(
			(a, b) =>
				a.rank - b.rank ||
				a.reference - b.reference ||
				a.length - b.length ||
				a.order - b.order,
		)
		.map(({ block }) => block);
}

function Highlighted({ children }: { children: string }) {
	const { query } = useSearch();
	const highlight = useHighlightQuery(query);
	return <span ref={highlight}>{children}</span>;
}

function Row({
	icon: Icon,
	parent,
	title,
	group,
	action,
	variant = "page",
}: {
	icon: LucideIcon;
	parent?: ReactNode;
	title: ReactNode;
	group?: string;
	action?: ReactNode;
	variant?: "page" | "child" | "text";
}) {
	return (
		<>
			{group ? (
				<span data-result-group="">
					<span>{group}</span>
					{action}
				</span>
			) : null}
			<span data-result-row="" data-variant={variant}>
				<Icon aria-hidden="true" data-result-icon="" />
				<span data-result-text="">
					{parent ? <span data-result-parent="">{parent}</span> : null}
					<span data-result-title="">{title}</span>
				</span>
			</span>
		</>
	);
}

function ResultItem({
	item,
	onClick,
}: {
	item: SearchItemType;
	onClick: () => void;
}) {
	const { query } = useSearch();
	if (item.type === "action") {
		return (
			<SearchDialogListItem
				key={item.id}
				item={item}
				onClick={onClick}
				data-result=""
			/>
		);
	}
	const scope = scopeFor(item.url);
	const text = plainText(String(item.content));
	if (item.type === "page") {
		return (
			<SearchDialogListItem item={item} onClick={onClick} data-result="">
				<Row
					icon={scope.icon}
					parent={item.breadcrumbs?.at(-1)}
					title={<Highlighted>{text}</Highlighted>}
				/>
			</SearchDialogListItem>
		);
	}
	return (
		<SearchDialogListItem item={item} onClick={onClick} data-result="">
			<Row
				icon={item.type === "heading" ? Hash : TextQuote}
				variant={item.type === "heading" ? "child" : "text"}
				title={
					<Highlighted>
						{item.type === "text" ? excerpt(text, query) : text}
					</Highlighted>
				}
			/>
		</SearchDialogListItem>
	);
}

function Keycap({ children, label }: { children: ReactNode; label?: string }) {
	return (
		<kbd data-keycap="" aria-label={label}>
			{children}
		</kbd>
	);
}

export function SenlySearchDialogPanel(props: SharedProps) {
	const version = docsVersion(usePathname());
	return (
		<ScopedSearch key={version ?? "default"} version={version} {...props} />
	);
}
function ScopedSearch({
	version,
	...props
}: SharedProps & { version?: string }) {
	const router = useRouter();
	const key = version ? `${RECENT_KEY}:${version}` : RECENT_KEY;
	const searchClient = useMemo(
		() =>
			flexsearchStaticClient({
				from: version ? `/api/search-${version}` : "/api/search",
			}),
		[version],
	);
	const { search, setSearch, query } = useDocsSearch({
		client: searchClient,
	});
	const [scope, setScope] = useState<ScopeId>("all");

	useEffect(() => {
		if (props.open) void searchClient.search("");
	}, [props.open, searchClient]);
	const [recent, setRecent] = useState<Recent[]>(() => readRecent(key));

	const blocks = useMemo(
		() =>
			query.data === "empty" || query.data === undefined
				? null
				: rankBlocks(groupResults(query.data), search),
		[query.data, search],
	);

	const counts = useMemo(() => {
		const result = new Map<ScopeId, number>();
		for (const block of blocks ?? []) {
			result.set(block.scope, (result.get(block.scope) ?? 0) + 1);
		}
		result.set("all", blocks?.length ?? 0);
		return result;
	}, [blocks]);

	const items = useMemo(() => {
		if (blocks === null) return null;
		return blocks
			.filter((block) => scope === "all" || block.scope === scope)
			.flatMap((block) => [block.page, ...block.children]);
	}, [blocks, scope]);

	const clearRecent = useCallback(() => {
		writeRecent(key, []);
		setRecent([]);
	}, [key]);

	const defaultItems = useMemo<SearchItemType[]>(() => {
		const go = (url: string) => () => router.push(url);
		const recentItems: SearchItemType[] = recent.map((entry, index) => ({
			id: `recent-${entry.url}`,
			type: "action",
			onSelect: go(entry.url),
			node: (
				<Row
					icon={Clock}
					parent={entry.parent}
					title={entry.title}
					group={index === 0 ? "Recent" : undefined}
					action={
						index === 0 ? (
							<button
								type="button"
								data-result-clear=""
								onClick={(event) => {
									event.stopPropagation();
									clearRecent();
								}}
							>
								Clear
							</button>
						) : undefined
					}
				/>
			),
		}));
		const unvisited = SUGGESTED.flatMap((item) => {
			const url = version ? versionPath(item.url, version) : item.url;
			return recent.some((entry) => entry.url === url)
				? []
				: [{ ...item, url }];
		});
		const suggested: SearchItemType[] = unvisited.map((entry, index) => ({
			id: `suggested-${entry.url}`,
			type: "action",
			onSelect: go(entry.url),
			node: (
				<Row
					icon={scopeFor(entry.url).icon}
					parent={entry.parent}
					title={entry.title}
					group={index === 0 ? "Popular" : undefined}
				/>
			),
		}));
		return [...recentItems, ...suggested];
	}, [recent, router, clearRecent, version]);

	const remember = useCallback(
		(item: SearchItemType) => {
			if (item.type === "action") return;
			const entry: Recent = {
				title: plainText(String(item.content)),
				parent:
					String(
						(item.type === "page"
							? item.breadcrumbs?.at(-1)
							: item.breadcrumbs?.[0]) ?? "",
					) || undefined,
				url: item.url,
			};
			const next = [
				entry,
				...readRecent(key).filter(({ url }) => url !== entry.url),
			].slice(0, RECENT_LIMIT);
			writeRecent(key, next);
			setRecent(next);
		},
		[key],
	);

	const activeScope = SCOPES.find(({ id }) => id === scope) ?? ALL_SCOPE;
	const term = search.trim();

	return (
		<SearchDialog
			search={search}
			onSearchChange={setSearch}
			isLoading={query.isLoading}
			onSelect={remember}
			{...props}
		>
			<SearchDialogOverlay data-senly-search-overlay="" />
			<SearchDialogContent data-senly-search="">
				<SearchDialogHeader data-search-header="">
					<SearchDialogIcon />
					<SearchDialogInput placeholder={activeScope.placeholder} />
					<SearchDialogClose aria-label="Close search">
						<Keycap>Esc</Keycap>
					</SearchDialogClose>
				</SearchDialogHeader>
				<div data-search-scopes="" role="group" aria-label="Search in">
					{SCOPES.map(({ id, label, hint, icon: Icon }) => {
						const count = counts.get(id) ?? 0;
						const ready = term !== "" && blocks !== null;
						return (
							<button
								key={id}
								type="button"
								title={hint}
								aria-pressed={scope === id}
								disabled={ready && id !== "all" && count === 0}
								onClick={() => setScope(id)}
							>
								<Icon aria-hidden="true" />
								{label}
								{ready ? <span data-scope-count="">{count}</span> : null}
							</button>
						);
					})}
				</div>
				{term && items === null && query.isLoading ? (
					<p data-search-loading="" role="status">
						Searching…
					</p>
				) : null}
				<SearchDialogList
					items={term ? (items ?? (query.isLoading ? null : [])) : undefined}
					defaultItems={defaultItems}
					Item={ResultItem}
					Empty={() => (
						<div data-search-empty="" role="status">
							<p>
								No results for <strong>“{term}”</strong>
								{scope === "all" ? null : ` in ${activeScope.label}`}
							</p>
							{scope === "all" ? (
								<p>
									Check the spelling, or search for an API method or error code.
								</p>
							) : (
								<button type="button" onClick={() => setScope("all")}>
									Search all sections
								</button>
							)}
						</div>
					)}
				/>
				<SearchDialogFooter data-search-footer="">
					<span>
						<Keycap label="Up">↑</Keycap>
						<Keycap label="Down">↓</Keycap>
						Navigate
					</span>
					<span>
						<Keycap label="Enter">↵</Keycap>
						Open
					</span>
				</SearchDialogFooter>
			</SearchDialogContent>
		</SearchDialog>
	);
}
