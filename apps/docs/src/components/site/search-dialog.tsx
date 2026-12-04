"use client";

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
import { FileText, Hash, X } from "lucide-react";
import { type ReactNode, useMemo } from "react";

const REFERENCE_PREFIXES = ["/docs/api", "/docs/errors"];

function titleRank(title: string, search: string): number {
	const text = title.toLowerCase();
	if (text === search) return 0;
	if (text.startsWith(search)) return 1;
	if (text.includes(search)) return 2;
	return 3;
}

function plainText(markdown: string): string {
	return markdown.replaceAll("`", "");
}

function rankResults(
	records: readonly SearchResultRecord[],
	search: string,
): SearchResultRecord[] {
	const term = search.trim().toLowerCase();
	const blocks: { page: SearchResultRecord; headings: SearchResultRecord[] }[] =
		[];
	for (const record of records) {
		if (record.type === "page") {
			blocks.push({ page: record, headings: [] });
			continue;
		}
		const block = blocks.at(-1);
		if (record.type !== "heading" || block === undefined) continue;
		block.headings.push({
			...record,
			breadcrumbs: [plainText(block.page.content)],
		});
	}
	return blocks
		.map((block, order) => ({
			block,
			order,
			rank: titleRank(plainText(block.page.content), term),
			reference: REFERENCE_PREFIXES.some((prefix) =>
				block.page.url.startsWith(prefix),
			)
				? 1
				: 0,
			length: block.page.content.length,
		}))
		.sort(
			(a, b) =>
				a.rank - b.rank ||
				a.reference - b.reference ||
				a.length - b.length ||
				a.order - b.order,
		)
		.flatMap(({ block }) => [block.page, ...block.headings]);
}

function ResultText({ parent, title }: { parent?: ReactNode; title: string }) {
	const { query } = useSearch();
	const highlight = useHighlightQuery(query);
	return (
		<span ref={highlight} data-result-text="">
			{parent ? <span data-result-parent="">{parent}</span> : null}
			<span data-result-title="">{title}</span>
		</span>
	);
}

function ResultItem({
	item,
	onClick,
}: {
	item: SearchItemType;
	onClick: () => void;
}) {
	if (item.type === "action") {
		return <SearchDialogListItem key={item.id} item={item} onClick={onClick} />;
	}
	const Icon = item.type === "page" ? FileText : Hash;
	return (
		<SearchDialogListItem
			key={item.id}
			item={item}
			onClick={onClick}
			data-result=""
		>
			<Icon aria-hidden="true" data-result-icon="" />
			<ResultText
				parent={item.breadcrumbs?.at(-1)}
				title={plainText(String(item.content))}
			/>
		</SearchDialogListItem>
	);
}

export function SenlySearchDialog(props: SharedProps) {
	const { search, setSearch, query } = useDocsSearch({
		client: flexsearchStaticClient({}),
	});
	const items = useMemo(
		() => (query.data === "empty" ? null : rankResults(query.data, search)),
		[query.data, search],
	);
	return (
		<SearchDialog
			search={search}
			onSearchChange={setSearch}
			isLoading={query.isLoading}
			{...props}
		>
			<SearchDialogOverlay data-senly-search-overlay="" />
			<SearchDialogContent data-senly-search="">
				<SearchDialogHeader>
					<SearchDialogIcon />
					<SearchDialogInput placeholder="Search documentation" />
					<SearchDialogClose aria-label="Close search">
						<X aria-hidden="true" />
					</SearchDialogClose>
				</SearchDialogHeader>
				<SearchDialogList items={items} Item={ResultItem} />
			</SearchDialogContent>
		</SearchDialog>
	);
}
