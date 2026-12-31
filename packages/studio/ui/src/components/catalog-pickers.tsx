import { Badge } from "@senly/ui/react/badge";
import { Button } from "@senly/ui/react/button";
import { Checkbox } from "@senly/ui/react/checkbox";
import {
	Combobox,
	ComboboxContent,
	ComboboxEmpty,
	ComboboxInput,
	ComboboxItem,
	ComboboxList,
} from "@senly/ui/react/combobox";
import { RadioGroup, RadioGroupItem } from "@senly/ui/react/radio-group";
import { X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { ReactElement, RefObject } from "react";

import { DOMAIN_LIST_LIMIT_MAX } from "../../../src/lanes/domain/contract";
import type {
	CustomerListRow,
	CustomerSummary,
	PriceSummary,
	PriceType,
	ProductListQueryInput,
} from "../../../src/lanes/domain/contract";
import { shortId } from "../lib/domain-format";
import {
	useCustomer,
	useCustomerList,
	usePrice,
	usePriceList,
	useProductList,
} from "../lib/queries";
import { searchComboboxInput, useSearchTerm } from "../lib/search-term";
import type { SearchTermActions } from "../lib/search-term";
import { useDomainClient } from "../routes/customers/client";
import { customerName } from "../routes/customers/format";
import type { PickedPrice } from "../routes/invoices/write-form";
import { formatBilling, formatPriceAmount } from "../routes/products/detail";

const PICKER_LIMIT = 10;
const SEARCH_MAX_LENGTH = 100;

export type CatalogPickerProps = {
	name: string;
	value: readonly string[];
	invalid: boolean;
	disabled: boolean;
	onValueChange: (ids: string[]) => void;
};

type Labels = Readonly<Record<string, string>>;

type PickerOption = { id: string; label: string; hint: string | null };

type Wording = {
	label: string;
	placeholder: string;
	searching: string;
	failed: string;
	none: (term: string) => string;
	found: (count: number, hasMore: boolean) => string;
	chosen: string;
};

const PRODUCT_WORDING: Wording = {
	label: "Search products",
	placeholder: "Search products by name",
	searching: "Searching products…",
	failed: "Couldn't load products.",
	none: (term) =>
		term === "" ? "No products yet." : `No product name contains "${term}".`,
	found: (count, hasMore) => {
		if (hasMore) return `Showing the first ${count} products. Type to narrow.`;
		return count === 1 ? "1 product found." : `${count} products found.`;
	},
	chosen: "Chosen products",
};

const LINE_PRODUCT_NONE = (term: string): string =>
	term === ""
		? "No active products yet."
		: `No active product name contains "${term}".`;

export const lineProductQuery = (term: string): ProductListQueryInput => {
	const query: ProductListQueryInput = {
		limit: PICKER_LIMIT,
		active: true,
	};
	if (term !== "") query.search = term;
	return query;
};

const CUSTOMER_WORDING: Wording = {
	label: "Search customers",
	placeholder: "Search by name, email or phone",
	searching: "Searching customers…",
	failed: "Couldn't load customers.",
	none: (term) =>
		term === "" ? "No customers yet." : `No customer matches "${term}".`,
	found: (count, hasMore) => {
		if (hasMore) {
			return `Showing the first ${count} customers. Type to narrow.`;
		}
		return count === 1 ? "1 customer found." : `${count} customers found.`;
	},
	chosen: "Chosen customers",
};

const Announcer = ({ text }: { text: string }): ReactElement => (
	<p className="studio-visually-hidden" role="status">
		{text}
	</p>
);

const LoadFailed = ({
	message,
	onRetry,
}: {
	message: string;
	onRetry: () => void;
}): ReactElement => (
	<div className="price-sheet__notice" role="status">
		<span>{message}</span>
		<Button
			data-action-tone="info"
			variant="outline"
			size="sm"
			onClick={onRetry}
		>
			Retry
		</Button>
	</div>
);

const ChosenChips = ({
	ids,
	labels,
	listLabel,
	disabled,
	returnFocus,
	onRemove,
}: {
	ids: readonly string[];
	labels: Labels;
	listLabel: string;
	disabled: boolean;
	returnFocus: RefObject<HTMLInputElement | null>;
	onRemove: (id: string) => void;
}): ReactElement | null =>
	ids.length === 0 ? null : (
		<ul className="catalog-picker__chips" aria-label={listLabel}>
			{ids.map((id) => {
				const known = labels[id];
				const label = known ?? shortId(id);
				return (
					<li key={id} className="catalog-picker__chip">
						<Badge
							variant="outline"
							className="catalog-picker__chip-badge"
							title={known === undefined ? id : `${known} · ${id}`}
						>
							<span
								className="catalog-picker__chip-label"
								translate={known === undefined ? "no" : undefined}
							>
								{label}
							</span>
						</Badge>
						<Button
							variant="ghost"
							size="icon-xs"
							className="catalog-picker__chip-remove"
							aria-label={`Remove ${label}`}
							disabled={disabled}
							onClick={() => {
								onRemove(id);
								returnFocus.current?.focus();
							}}
						>
							<X aria-hidden="true" />
						</Button>
					</li>
				);
			})}
		</ul>
	);

type Found = {
	options: readonly PickerOption[] | undefined;
	hasMore: boolean;
	fetching: boolean;
	failed: boolean;
	retry: () => void;
};

const MultiSearch = ({
	name,
	value,
	invalid,
	disabled,
	onValueChange,
	wording,
	term,
	found,
	search,
}: CatalogPickerProps & {
	wording: Wording;
	term: string;
	found: Found;
	search: SearchTermActions;
}): ReactElement => {
	const input = useRef<HTMLInputElement>(null);
	const [open, setOpen] = useState(false);
	const [labels, setLabels] = useState<Labels>({});
	const options = found.options ?? [];
	const byId = new Map(options.map((option) => [option.id, option]));
	const settled = !found.fetching && found.options !== undefined;

	const choose = (ids: string[]): void => {
		const learned: Record<string, string> = {};
		for (const id of ids) {
			const option = byId.get(id);
			if (option !== undefined) learned[id] = option.label;
		}
		setLabels((known) => ({ ...known, ...learned }));
		onValueChange(ids);
	};

	return (
		<div className="catalog-picker">
			{found.failed ? (
				<LoadFailed message={wording.failed} onRetry={found.retry} />
			) : null}
			<Combobox
				multiple
				items={options.map((option) => option.id)}
				value={[...value]}
				disabled={disabled}
				filter={null}
				itemToStringLabel={(id: string) =>
					byId.get(id)?.label ?? labels[id] ?? id
				}
				onOpenChange={(next: boolean) => setOpen(next)}
				onInputValueChange={(next: string) => search.change(next)}
				onValueChange={(next: string[]) => choose(next)}
			>
				<ComboboxInput
					ref={input}
					name={name}
					aria-label={wording.label}
					aria-invalid={invalid || undefined}
					placeholder={wording.placeholder}
					autoComplete="off"
					spellCheck={false}
					maxLength={SEARCH_MAX_LENGTH}
					onKeyDown={(event) => {
						if (event.key === "Enter") search.submit();
					}}
				/>
				<ComboboxContent aria-busy={found.fetching}>
					<ComboboxEmpty>
						{found.fetching ? wording.searching : wording.none(term)}
					</ComboboxEmpty>
					<ComboboxList>
						{(id: string) => {
							const option = byId.get(id);
							return (
								<ComboboxItem key={id} value={id}>
									<span className="price-sheet__option">
										<span>{option?.label ?? id}</span>
										{option?.hint === null || option === undefined ? null : (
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
			<ChosenChips
				ids={value}
				labels={labels}
				listLabel={wording.chosen}
				disabled={disabled}
				returnFocus={input}
				onRemove={(id) => onValueChange(value.filter((kept) => kept !== id))}
			/>
			<Announcer
				text={
					open && settled
						? options.length === 0
							? wording.none(term)
							: wording.found(options.length, found.hasMore)
						: ""
				}
			/>
		</div>
	);
};

export const ProductPicker = ({
	exclude,
	...props
}: CatalogPickerProps & {
	exclude?: { ids: readonly string[]; none: string };
}): ReactElement => {
	const client = useDomainClient();
	const [applied, setApplied] = useState("");
	const search = useSearchTerm(applied, setApplied);
	const settled = applied.trim();
	const excluded = new Set(exclude?.ids ?? []);
	const results = useProductList(client, {
		limit: Math.min(DOMAIN_LIST_LIMIT_MAX, PICKER_LIMIT + excluded.size),
		search: settled === "" ? undefined : settled,
	});
	const rows = results.data?.data;
	const kept = rows?.filter((product) => !excluded.has(product.id));
	const allExcludedNone = exclude?.none;
	const wording =
		allExcludedNone !== undefined &&
		rows !== undefined &&
		rows.length > 0 &&
		kept?.length === 0
			? { ...PRODUCT_WORDING, none: () => allExcludedNone }
			: PRODUCT_WORDING;
	return (
		<MultiSearch
			{...props}
			wording={wording}
			term={settled}
			search={search}
			found={{
				options: kept?.slice(0, PICKER_LIMIT).map((product) => ({
					id: product.id,
					label: product.name,
					hint: product.active ? null : "Archived",
				})),
				hasMore:
					(results.data?.hasMore ?? false) ||
					(kept !== undefined && kept.length > PICKER_LIMIT),
				fetching: results.isFetching,
				failed: results.error !== null,
				retry: () => {
					void results.refetch();
				},
			}}
		/>
	);
};

const customerOption = (customer: CustomerSummary): PickerOption => {
	const label = customerName(customer);
	const contact = customer.email ?? customer.phoneNumber;
	return {
		id: customer.id,
		label,
		hint: contact === null || contact === label ? null : contact,
	};
};

export const NEEDS_EXTERNAL_ID = "Needs an external ID";

type CustomerChoice = PickerOption & { disabled: boolean };

export const usageCustomerOption = (
	customer: CustomerSummary,
): CustomerChoice =>
	customer.externalId === null
		? { ...customerOption(customer), hint: NEEDS_EXTERNAL_ID, disabled: true }
		: { ...customerOption(customer), disabled: false };

const anyCustomerOption = (customer: CustomerSummary): CustomerChoice => ({
	...customerOption(customer),
	disabled: false,
});

export const CustomerPicker = (props: CatalogPickerProps): ReactElement => {
	const client = useDomainClient();
	const [applied, setApplied] = useState("");
	const search = useSearchTerm(applied, setApplied);
	const settled = applied.trim();
	const results = useCustomerList(client, {
		limit: PICKER_LIMIT,
		search: settled === "" ? undefined : settled,
	});
	return (
		<MultiSearch
			{...props}
			wording={CUSTOMER_WORDING}
			term={settled}
			search={search}
			found={{
				options: results.data?.data.map(customerOption),
				hasMore: results.data?.hasMore ?? false,
				fetching: results.isFetching,
				failed: results.error !== null,
				retry: () => {
					void results.refetch();
				},
			}}
		/>
	);
};

export type CustomerLookup = {
	customer: CustomerSummary | undefined;
	pending: boolean;
};

export const customerSelectLabel = (
	id: string,
	known: string | undefined,
	lookup: CustomerLookup | null,
): string => {
	if (known !== undefined) return known;
	if (lookup === null) return id;
	if (lookup.customer !== undefined) return customerName(lookup.customer);
	return lookup.pending ? "" : id;
};

export const CustomerSelect = ({
	name,
	label,
	placeholder,
	value,
	invalid,
	disabled,
	className,
	requireExternalId,
	onValueChange,
	onInputValueChange,
}: {
	name: string;
	label: string;
	placeholder: string;
	value: string | null;
	invalid: boolean;
	disabled: boolean;
	className?: string;
	requireExternalId?: boolean;
	onValueChange: (
		id: string | null,
		label: string | null,
		customer: CustomerListRow | null,
	) => void;
	onInputValueChange?: (text: string) => void;
}): ReactElement => {
	const client = useDomainClient();
	const [applied, setApplied] = useState("");
	const search = useSearchTerm(applied, setApplied);
	const settled = applied.trim();
	const [open, setOpen] = useState(false);
	const [labels, setLabels] = useState<Labels>({});
	const results = useCustomerList(client, {
		limit: PICKER_LIMIT,
		search: settled === "" ? undefined : settled,
	});
	const options =
		results.data?.data.map(
			requireExternalId === true ? usageCustomerOption : anyCustomerOption,
		) ?? [];
	const byId = new Map(options.map((option) => [option.id, option]));
	const searchSettled = !results.isFetching && results.data !== undefined;
	const knownLabel = (id: string): string | undefined =>
		byId.get(id)?.label ?? labels[id];
	const unpicked = value !== null && labels[value] === undefined;
	const lookup = useCustomer(client, value ?? "", unpicked);

	return (
		<div
			className={
				className === undefined
					? "catalog-picker"
					: `catalog-picker ${className}`
			}
		>
			{results.error === null ? null : (
				<LoadFailed
					message={CUSTOMER_WORDING.failed}
					onRetry={() => {
						void results.refetch();
					}}
				/>
			)}
			<Combobox
				items={options.map((option) => option.id)}
				value={value}
				disabled={disabled}
				filter={null}
				itemToStringLabel={(id: string) =>
					customerSelectLabel(
						id,
						knownLabel(id),
						id === value
							? {
									customer: lookup.data?.customer,
									pending: lookup.isPending,
								}
							: null,
					)
				}
				onOpenChange={(next: boolean) => setOpen(next)}
				onInputValueChange={(next: string, details: { reason: string }) => {
					searchComboboxInput(search, next, details.reason);
					onInputValueChange?.(next);
				}}
				onValueChange={(id: string | null) => {
					const option = id === null ? undefined : byId.get(id);
					if (id !== null && option !== undefined) {
						setLabels((known) => ({ ...known, [id]: option.label }));
					}
					onValueChange(
						id,
						id === null ? null : (knownLabel(id) ?? null),
						results.data?.data.find((customer) => customer.id === id) ?? null,
					);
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
				<ComboboxContent aria-busy={results.isFetching}>
					<ComboboxEmpty>
						{results.isFetching
							? CUSTOMER_WORDING.searching
							: CUSTOMER_WORDING.none(settled)}
					</ComboboxEmpty>
					<ComboboxList>
						{(id: string) => {
							const option = byId.get(id);
							return (
								<ComboboxItem key={id} value={id} disabled={option?.disabled}>
									<span className="price-sheet__option">
										<span>{option?.label ?? id}</span>
										{option === undefined || option.hint === null ? null : (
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
			<Announcer
				text={
					open && searchSettled
						? options.length === 0
							? CUSTOMER_WORDING.none(settled)
							: CUSTOMER_WORDING.found(
									options.length,
									results.data?.hasMore ?? false,
								)
						: ""
				}
			/>
		</div>
	);
};

const priceLabel = (price: PriceSummary): string =>
	`${formatPriceAmount(price)} · ${formatBilling(price)}`;

const priceCountSentence = (
	count: number,
	hasMore: boolean,
	product: string,
): string => {
	if (count === 0) return `${product} has no active prices.`;
	if (hasMore) return `Showing the first ${count} active prices of ${product}.`;
	return count === 1
		? `1 active price for ${product}.`
		: `${count} active prices for ${product}.`;
};

const PriceChecklist = ({
	product,
	value,
	disabled,
	onToggle,
	onAnnounce,
}: {
	product: { id: string; name: string };
	value: readonly string[];
	disabled: boolean;
	onToggle: (price: PriceSummary, checked: boolean) => void;
	onAnnounce: (text: string) => void;
}): ReactElement => {
	const client = useDomainClient();
	const prices = usePriceList(client, {
		product: product.id,
		status: "active",
		limit: DOMAIN_LIST_LIMIT_MAX,
	});
	const rows = prices.isPlaceholderData ? undefined : prices.data?.data;
	const hasMore = rows === undefined ? false : (prices.data?.hasMore ?? false);
	const settled = !prices.isFetching && rows !== undefined;
	const count = rows?.length ?? 0;

	useEffect(() => {
		if (settled) onAnnounce(priceCountSentence(count, hasMore, product.name));
	}, [settled, count, hasMore, product.name, onAnnounce]);

	if (prices.error !== null) {
		return (
			<LoadFailed
				message={`Couldn't load the prices of ${product.name}.`}
				onRetry={() => {
					void prices.refetch();
				}}
			/>
		);
	}
	if (rows === undefined) {
		return (
			<p className="price-sheet__notice" aria-busy="true">
				Loading prices…
			</p>
		);
	}
	if (rows.length === 0) {
		return (
			<p className="price-sheet__notice">
				{priceCountSentence(0, false, product.name)}
			</p>
		);
	}
	return (
		<div
			className="catalog-picker__checklist"
			role="group"
			aria-label={`Active prices of ${product.name}`}
			aria-busy={prices.isFetching}
		>
			{rows.map((price) => (
				<label key={price.id} className="price-sheet__check">
					<Checkbox
						checked={value.includes(price.id)}
						disabled={disabled}
						onCheckedChange={(checked: boolean) => onToggle(price, checked)}
					/>
					<span className="catalog-picker__check-label">
						{priceLabel(price)}
					</span>
				</label>
			))}
			{hasMore ? (
				<p className="price-sheet__notice">
					{priceCountSentence(rows.length, true, product.name)}
				</p>
			) : null}
		</div>
	);
};

export const PricePicker = ({
	name,
	value,
	invalid,
	disabled,
	onValueChange,
}: CatalogPickerProps): ReactElement => {
	const client = useDomainClient();
	const input = useRef<HTMLInputElement>(null);
	const [applied, setApplied] = useState("");
	const search = useSearchTerm(applied, setApplied);
	const settled = applied.trim();
	const [open, setOpen] = useState(false);
	const [product, setProduct] = useState<{ id: string; name: string } | null>(
		null,
	);
	const [labels, setLabels] = useState<Labels>({});
	const [pricesAnnouncement, setPricesAnnouncement] = useState("");

	const results = useProductList(client, {
		limit: PICKER_LIMIT,
		search: settled === "" ? undefined : settled,
	});
	const products = results.data?.data ?? [];
	const names = new Map(products.map((row) => [row.id, row.name]));
	const searchSettled = !results.isFetching && results.data !== undefined;

	const toggle = (price: PriceSummary, checked: boolean): void => {
		if (!checked) {
			onValueChange(value.filter((id) => id !== price.id));
			return;
		}
		if (value.includes(price.id)) return;
		const productName =
			product !== null && product.id === price.productId
				? product.name
				: shortId(price.productId);
		setLabels((known) => ({
			...known,
			[price.id]: `${productName} · ${priceLabel(price)}`,
		}));
		onValueChange([...value, price.id]);
	};

	let announcement = "";
	if (open && searchSettled) {
		announcement =
			products.length === 0
				? PRODUCT_WORDING.none(settled)
				: PRODUCT_WORDING.found(
						products.length,
						results.data?.hasMore ?? false,
					);
	} else if (!open && product !== null) {
		announcement = pricesAnnouncement;
	}

	return (
		<div className="catalog-picker">
			{results.error === null ? null : (
				<LoadFailed
					message={PRODUCT_WORDING.failed}
					onRetry={() => {
						void results.refetch();
					}}
				/>
			)}
			<Combobox
				items={products.map((row) => row.id)}
				value={product?.id ?? null}
				disabled={disabled}
				filter={null}
				itemToStringLabel={(id: string) =>
					names.get(id) ??
					(product !== null && product.id === id ? product.name : id)
				}
				onOpenChange={(next: boolean) => setOpen(next)}
				onInputValueChange={(next: string) => search.change(next)}
				onValueChange={(id: string | null) => {
					setPricesAnnouncement("");
					setProduct(id === null ? null : { id, name: names.get(id) ?? id });
				}}
			>
				<ComboboxInput
					ref={input}
					name={name}
					aria-label="Product whose prices to choose"
					aria-invalid={invalid || undefined}
					placeholder="Search products by name"
					autoComplete="off"
					spellCheck={false}
					maxLength={SEARCH_MAX_LENGTH}
					onKeyDown={(event) => {
						if (event.key === "Enter") search.submit();
					}}
				/>
				<ComboboxContent aria-busy={results.isFetching}>
					<ComboboxEmpty>
						{results.isFetching
							? PRODUCT_WORDING.searching
							: PRODUCT_WORDING.none(settled)}
					</ComboboxEmpty>
					<ComboboxList>
						{(id: string) => (
							<ComboboxItem key={id} value={id}>
								{names.get(id) ?? id}
							</ComboboxItem>
						)}
					</ComboboxList>
				</ComboboxContent>
			</Combobox>
			{product === null ? null : (
				<PriceChecklist
					key={product.id}
					product={product}
					value={value}
					disabled={disabled}
					onToggle={toggle}
					onAnnounce={setPricesAnnouncement}
				/>
			)}
			<ChosenChips
				ids={value}
				labels={labels}
				listLabel="Chosen prices"
				disabled={disabled}
				returnFocus={input}
				onRemove={(id) => onValueChange(value.filter((kept) => kept !== id))}
			/>
			<Announcer text={announcement} />
		</div>
	);
};

const LinePriceChoices = ({
	product,
	value,
	priceType,
	currency,
	disabled,
	onChoose,
	onAnnounce,
}: {
	product: { id: string; name: string };
	value: string | null;
	priceType: PriceType | undefined;
	currency?: string;
	disabled: boolean;
	onChoose: (price: PriceSummary) => void;
	onAnnounce: (text: string) => void;
}): ReactElement => {
	const client = useDomainClient();
	const prices = usePriceList(client, {
		product: product.id,
		status: "active",
		type: priceType,
		limit: DOMAIN_LIST_LIMIT_MAX,
	});
	const rows = prices.isPlaceholderData
		? undefined
		: prices.data?.data.filter(
				(price) =>
					price.unitAmount !== null &&
					(currency === undefined || price.currency === currency),
			);
	const settled = !prices.isFetching && rows !== undefined;
	const count = rows?.length ?? 0;
	const sentence =
		count === 0
			? `${product.name} has no active ${priceType === "ONE_TIME" ? "one-time " : ""}price with a single unit amount${currency ? ` in ${currency}` : ""}.`
			: count === 1
				? `1 price for ${product.name}.`
				: `${count} prices for ${product.name}.`;

	useEffect(() => {
		if (settled) onAnnounce(sentence);
	}, [settled, sentence, onAnnounce]);

	if (prices.error !== null) {
		return (
			<LoadFailed
				message={`Couldn't load the prices of ${product.name}.`}
				onRetry={() => {
					void prices.refetch();
				}}
			/>
		);
	}
	if (rows === undefined) {
		return (
			<p className="price-sheet__notice" aria-busy="true">
				Loading prices…
			</p>
		);
	}
	if (rows.length === 0) {
		return <p className="price-sheet__notice">{sentence}</p>;
	}
	return (
		<RadioGroup
			className="catalog-picker__checklist"
			aria-label={`Prices of ${product.name}`}
			value={value}
			disabled={disabled}
			onValueChange={(next) => {
				const price = rows.find((row) => row.id === next);
				if (price !== undefined) onChoose(price);
			}}
		>
			{rows.map((price) => (
				<label key={price.id} className="price-sheet__check">
					<RadioGroupItem value={price.id} />
					<span className="catalog-picker__check-label">
						{priceLabel(price)}
					</span>
				</label>
			))}
		</RadioGroup>
	);
};

const LinkedPrice = ({ priceId }: { priceId: string }): ReactElement => {
	const client = useDomainClient();
	const detail = usePrice(client, priceId);
	if (detail.data === undefined) {
		return <span translate="no">{`Linked to ${shortId(priceId)}`}</span>;
	}
	const { price, product } = detail.data;
	return (
		<span>
			{product === null
				? `Linked to ${priceLabel(price)}`
				: `Linked to ${product.name} · ${priceLabel(price)}`}
		</span>
	);
};

export const LinePricePicker = ({
	name,
	priceId,
	priceType,
	currency,
	disabled,
	onPick,
}: {
	name: string;
	priceId: string | null;
	priceType?: PriceType;
	currency?: string;
	disabled: boolean;
	onPick: (pick: PickedPrice | null) => void;
}): ReactElement => {
	const client = useDomainClient();
	const [applied, setApplied] = useState("");
	const search = useSearchTerm(applied, setApplied);
	const settled = applied.trim();
	const [open, setOpen] = useState(false);
	const [product, setProduct] = useState<{ id: string; name: string } | null>(
		null,
	);
	const [linkedLabel, setLinkedLabel] = useState<string | null>(null);
	const [pricesAnnouncement, setPricesAnnouncement] = useState("");

	const results = useProductList(client, lineProductQuery(settled));
	const products = results.data?.data ?? [];
	const names = new Map(products.map((row) => [row.id, row.name]));
	const searchSettled = !results.isFetching && results.data !== undefined;

	let announcement = "";
	if (open && searchSettled) {
		announcement =
			products.length === 0
				? LINE_PRODUCT_NONE(settled)
				: PRODUCT_WORDING.found(
						products.length,
						results.data?.hasMore ?? false,
					);
	} else if (!open && product !== null) {
		announcement = pricesAnnouncement;
	}

	return (
		<div className="catalog-picker">
			{results.error === null ? null : (
				<LoadFailed
					message={PRODUCT_WORDING.failed}
					onRetry={() => {
						void results.refetch();
					}}
				/>
			)}
			<Combobox
				items={products.map((row) => row.id)}
				value={product?.id ?? null}
				disabled={disabled}
				filter={null}
				itemToStringLabel={(id: string) =>
					names.get(id) ?? (product?.id === id ? product.name : id)
				}
				onOpenChange={(next: boolean) => setOpen(next)}
				onInputValueChange={(next: string, details: { reason: string }) =>
					searchComboboxInput(search, next, details.reason)
				}
				onValueChange={(id: string | null) => {
					if (priceId !== null && id !== product?.id) {
						setLinkedLabel(null);
						onPick(null);
					}
					setPricesAnnouncement("");
					setProduct(id === null ? null : { id, name: names.get(id) ?? id });
				}}
			>
				<ComboboxInput
					name={name}
					placeholder="Search products by name"
					autoComplete="off"
					spellCheck={false}
					maxLength={SEARCH_MAX_LENGTH}
					onKeyDown={(event) => {
						if (event.key === "Enter") search.submit();
					}}
				/>
				<ComboboxContent aria-busy={results.isFetching}>
					<ComboboxEmpty>
						{results.isFetching
							? PRODUCT_WORDING.searching
							: LINE_PRODUCT_NONE(settled)}
					</ComboboxEmpty>
					<ComboboxList>
						{(id: string) => (
							<ComboboxItem key={id} value={id}>
								{names.get(id) ?? id}
							</ComboboxItem>
						)}
					</ComboboxList>
				</ComboboxContent>
			</Combobox>
			{product === null ? null : (
				<LinePriceChoices
					key={product.id}
					product={product}
					value={priceId}
					priceType={priceType}
					currency={currency}
					disabled={disabled}
					onChoose={(price) => {
						setLinkedLabel(`${product.name} · ${priceLabel(price)}`);
						onPick({ price, productName: product.name });
					}}
					onAnnounce={setPricesAnnouncement}
				/>
			)}
			{priceId === null ? null : (
				<div className="price-sheet__notice">
					{linkedLabel === null ? (
						<LinkedPrice priceId={priceId} />
					) : (
						<span>{`Linked to ${linkedLabel}`}</span>
					)}
					<Button
						variant="outline"
						size="sm"
						disabled={disabled}
						onClick={() => {
							setLinkedLabel(null);
							onPick(null);
						}}
					>
						Unlink price
					</Button>
				</div>
			)}
			<Announcer text={announcement} />
		</div>
	);
};
