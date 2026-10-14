import { Button } from "@senly/ui/button";
import {
	Combobox,
	ComboboxContent,
	ComboboxEmpty,
	ComboboxInput,
	ComboboxItem,
	ComboboxList,
} from "@senly/ui/combobox";
import { keepPreviousData, skipToken, useQuery } from "@tanstack/react-query";
import { useState } from "react";
import type { ReactElement } from "react";

import { DOMAIN_LIST_LIMIT_MAX } from "../../../../src/lanes/domain/contract";
import type { BenefitListQueryInput } from "../../../../src/lanes/domain/contract";
import {
	retryTransportOnly,
	studioQueryKeys,
	useBenefit,
	useBenefitList,
} from "../../lib/queries";
import { searchComboboxInput, useSearchTerm } from "../../lib/search-term";
import { useDomainClient } from "../customers/client";
import { BENEFIT_STATE_LABELS, benefitTypeLabel } from "./state";

const PICKER_LIMIT = 10;
/** The benefit search's cap; a longer term is an invalid query. */
const SEARCH_MAX_LENGTH = 100;

const SEARCHING = "Searching benefits…";
const FAILED = "Couldn't load benefits.";
const ALL_EXCLUDED = "Every matching benefit is already attached.";

const foundSentence = (count: number, hasMore: boolean): string => {
	if (hasMore) return `Showing the first ${count} benefits. Type to narrow.`;
	return count === 1 ? "1 benefit found." : `${count} benefits found.`;
};

/** Blank while the lookup runs so a reload doesn't flash the id; the id itself if no benefit is found. */
export const benefitPickerLabel = (
	id: string,
	known: string | undefined,
	lookup: { name: string | undefined; pending: boolean } | null,
): string => {
	if (known !== undefined) return known;
	if (lookup === null) return id;
	if (lookup.name !== undefined) return lookup.name;
	return lookup.pending ? "" : id;
};

/**
 * Searches live benefits by name or slug; `includeDeleted` also offers deleted ones, labelled as deleted.
 * `exclude` leaves out ids the caller already holds, such as benefits already attached to a product.
 */
export const BenefitPicker = ({
	name,
	label,
	placeholder,
	value,
	invalid,
	disabled,
	className,
	exclude,
	includeDeleted = false,
	onValueChange,
}: {
	name: string;
	label: string;
	placeholder: string;
	value: string | null;
	invalid: boolean;
	disabled: boolean;
	className?: string;
	exclude?: ReadonlyArray<string>;
	includeDeleted?: boolean;
	onValueChange: (id: string | null, label: string | null) => void;
}): ReactElement => {
	const client = useDomainClient();
	const [applied, setApplied] = useState("");
	const search = useSearchTerm(applied, setApplied);
	const settled = applied.trim();
	const [open, setOpen] = useState(false);
	const [labels, setLabels] = useState<Readonly<Record<string, string>>>({});
	const excluded = new Set(exclude ?? []);
	// Asks for enough rows that a full page survives the exclusion.
	const query: BenefitListQueryInput = {
		limit: Math.min(DOMAIN_LIST_LIMIT_MAX, PICKER_LIMIT + excluded.size),
		search: settled === "" ? undefined : settled,
	};
	const results = useBenefitList(client, query);
	const deletedQuery: BenefitListQueryInput = { ...query, state: "deleted" };
	const deleted = useQuery({
		queryKey: studioQueryKeys.domain.benefits(client.id, deletedQuery),
		queryFn: includeDeleted
			? ({ signal }) => client.listBenefits(deletedQuery, signal)
			: skipToken,
		placeholderData: keepPreviousData,
		staleTime: 5_000,
		retry: retryTransportOnly,
	});
	const matches = [
		...(results.data?.data ?? []),
		...(includeDeleted ? (deleted.data?.data ?? []) : []),
	];
	const unclaimed = matches.filter((benefit) => !excluded.has(benefit.id));
	const options = unclaimed.slice(0, PICKER_LIMIT).map((benefit) => ({
		id: benefit.id,
		label: benefit.name,
		hint:
			benefit.state === "deleted"
				? `${benefitTypeLabel(benefit.type)} · ${BENEFIT_STATE_LABELS.deleted}`
				: benefitTypeLabel(benefit.type),
	}));
	const hasMore =
		unclaimed.length > PICKER_LIMIT ||
		(results.data?.hasMore ?? false) ||
		(includeDeleted && (deleted.data?.hasMore ?? false));
	const isFetching =
		results.isFetching || (includeDeleted && deleted.isFetching);
	const error = results.error ?? (includeDeleted ? deleted.error : null);
	const byId = new Map(options.map((option) => [option.id, option]));
	const searchSettled =
		!isFetching &&
		results.data !== undefined &&
		(!includeDeleted || deleted.data !== undefined);
	const none =
		matches.length > 0
			? ALL_EXCLUDED
			: settled === ""
				? "No benefits yet."
				: `No benefit name or slug matches "${settled}".`;
	const knownLabel = (id: string): string | undefined =>
		byId.get(id)?.label ?? labels[id];
	// Gated on picks only, not the search results, so typing a new search
	// does not toggle the lookup on and off.
	const unpicked = value !== null && labels[value] === undefined;
	const lookup = useBenefit(client, value ?? "", unpicked);

	return (
		<div
			className={
				className === undefined
					? "catalog-picker"
					: `catalog-picker ${className}`
			}
		>
			{error === null ? null : (
				<div className="price-sheet__notice" role="status">
					<span>{FAILED}</span>
					<Button
						variant="outline"
						size="sm"
						onClick={() => {
							if (results.error !== null) void results.refetch();
							if (includeDeleted && deleted.error !== null) {
								void deleted.refetch();
							}
						}}
					>
						Retry
					</Button>
				</div>
			)}
			<Combobox
				items={options.map((option) => option.id)}
				value={value}
				disabled={disabled}
				filter={null}
				// Base UI re-fills the input from this whenever `items` changes
				// identity, which it does every render, so a lookup that lands
				// later still reaches the box.
				itemToStringLabel={(id: string) =>
					benefitPickerLabel(
						id,
						knownLabel(id),
						id === value
							? {
									name: lookup.data?.benefit.name,
									pending: lookup.isPending,
								}
							: null,
					)
				}
				onOpenChange={(next: boolean) => setOpen(next)}
				onInputValueChange={(next: string, details: { reason: string }) => {
					searchComboboxInput(search, next, details.reason);
				}}
				onValueChange={(id: string | null) => {
					const option = id === null ? undefined : byId.get(id);
					if (id !== null && option !== undefined) {
						setLabels((known) => ({ ...known, [id]: option.label }));
					}
					onValueChange(id, id === null ? null : (knownLabel(id) ?? null));
				}}
			>
				<ComboboxInput
					name={name}
					aria-label={label}
					aria-invalid={invalid || undefined}
					placeholder={placeholder}
					autoComplete="off"
					spellCheck={false}
					maxLength={SEARCH_MAX_LENGTH}
					onKeyDown={(event) => {
						if (event.key === "Enter") search.submit();
					}}
				/>
				<ComboboxContent aria-busy={isFetching}>
					<ComboboxEmpty>{isFetching ? SEARCHING : none}</ComboboxEmpty>
					<ComboboxList>
						{(id: string) => {
							const option = byId.get(id);
							return (
								<ComboboxItem key={id} value={id}>
									<span className="price-sheet__option">
										<span>{option?.label ?? id}</span>
										{option === undefined ? null : (
											<span className="price-sheet__option-hint">
												{option.hint}
											</span>
										)}
									</span>
								</ComboboxItem>
							);
						}}
					</ComboboxList>
				</ComboboxContent>
			</Combobox>
			{/* Always rendered so a screen reader is already listening when the text changes. */}
			<p className="studio-visually-hidden" role="status">
				{open && searchSettled
					? options.length === 0
						? none
						: foundSentence(options.length, hasMore)
					: ""}
			</p>
		</div>
	);
};
