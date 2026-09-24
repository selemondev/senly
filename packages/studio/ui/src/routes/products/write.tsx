import {
	AlertDialog,
	AlertDialogClose,
	AlertDialogContent,
	AlertDialogDescription,
	AlertDialogFooter,
	AlertDialogHeader,
	AlertDialogTitle,
} from "@senly/ui/alert-dialog";
import { Button } from "@senly/ui/button";
import { Checkbox } from "@senly/ui/checkbox";
import {
	Field,
	FieldControl,
	FieldDescription,
	FieldError,
	FieldLabel,
} from "@senly/ui/field";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@senly/ui/select";
import {
	Sheet,
	SheetClose,
	SheetContent,
	SheetDescription,
	SheetFooter,
	SheetHeader,
	SheetTitle,
} from "@senly/ui/sheet";
import { Textarea } from "@senly/ui/textarea";
import { toast } from "@senly/ui/toast";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import type { UseMutationResult } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import type { HistoryState } from "@tanstack/react-router";
import { LoaderCircle, Plus, X } from "lucide-react";
import { useId, useState } from "react";
import type { ChangeEvent, ReactElement, ReactNode, RefObject } from "react";

import type {
	PriceCreateInputDraft,
	PriceCreateResult,
	ProductFull,
	ProductSummary,
} from "../../../../src/lanes/domain/contract";
import type { DomainClient } from "../../lib/domain-client";
import { explainDomainError } from "../../lib/domain-errors";
import {
	studioQueryKeys,
	useArchiveProduct,
	useCreateProduct,
	useDeleteProduct,
	useUpdateProduct,
} from "../../lib/queries";
import { useDomainClient } from "../customers/client";
import {
	DiscardGuard,
	MetadataEditor,
	useInvalidFocus,
} from "../customers/write";
import { confirmationMatches } from "../customers/write-form";
import { emptyPriceForm } from "../prices/price-form";
import type { PriceFormErrors, PriceFormValues } from "../prices/price-form";
import { PriceFormFields, priceFieldOrder } from "../prices/write";
import type { PartialPrice } from "../prices/write";
import {
	createFormDirty,
	deleteConfirmationTarget,
	editFormDirty,
	emptyProductForm,
	PACKAGE_DIMENSIONS,
	productCreatePlan,
	productFormFrom,
	productUpdatePatch,
} from "./write-form";
import type { ProductFormErrors, ProductFormValues } from "./write-form";

declare module "@tanstack/react-router" {
	/**
	 * What a product create tells the page it lands on when the first price
	 * did not finish: why it failed, or which later step did not happen.
	 */
	interface HistoryState {
		priceError?: string;
		pricePartial?: PartialPrice;
	}
}

/**
 * Reading order of the boxes an invalid submit can land in, which is also the
 * order it walks them in. The dimension boxes are named by path, so the focus
 * walk finds `errors.packageDimensions.height` the way it finds `errors.name`.
 */
const FIELD_ORDER: readonly string[] = [
	"name",
	"description",
	...PACKAGE_DIMENSIONS.map((dimension) => `packageDimensions.${dimension}`),
	"url",
	"tax",
];

const DIMENSION_LABELS: Record<(typeof PACKAGE_DIMENSIONS)[number], string> = {
	height: "Height",
	length: "Length",
	weight: "Weight",
	width: "Width",
};

const TYPE_ITEMS: Record<ProductFormValues["type"], string> = {
	service: "Service",
	good: "Good",
};

/** One entry of the edit sheet's "Default price" select. */
export type DefaultPriceOption = { id: string; label: string };

type Patch = (patch: Partial<ProductFormValues>) => void;

const TextField = ({
	name,
	label,
	value,
	error,
	disabled,
	type = "text",
	inputMode,
	placeholder,
	onChange,
}: {
	name: string;
	label: string;
	value: string;
	error: string | undefined;
	disabled: boolean;
	type?: string;
	inputMode?: "decimal";
	placeholder?: string;
	onChange: (value: string) => void;
}): ReactElement => (
	<Field name={name} invalid={error !== undefined}>
		<FieldLabel>{label}</FieldLabel>
		<FieldControl
			type={type}
			inputMode={inputMode}
			value={value}
			placeholder={placeholder}
			disabled={disabled}
			autoComplete="off"
			spellCheck={false}
			onChange={(event: ChangeEvent<HTMLInputElement>) =>
				onChange(event.target.value)
			}
		/>
		<FieldError match={error !== undefined}>{error}</FieldError>
	</Field>
);

/**
 * Features are a list the reader builds, one line each. Rows are keyed by
 * position: the form holds plain strings, and a feature has no identity of
 * its own beyond where it sits.
 */
const FeaturesEditor = ({
	features,
	error,
	disabled,
	onChange,
}: {
	features: string[];
	error: string | undefined;
	disabled: boolean;
	onChange: (features: string[]) => void;
}): ReactElement => (
	<div className="customer-sheet__meta">
		{features.map((feature, index) => {
			const named =
				feature.trim() === "" ? `feature ${index + 1}` : feature.trim();
			return (
				<div key={index} className="product-sheet__feature-row">
					<Field name={`marketingFeatures.${index}`}>
						<FieldControl
							value={feature}
							aria-label={`Marketing feature ${index + 1}`}
							disabled={disabled}
							autoComplete="off"
							onChange={(event: ChangeEvent<HTMLInputElement>) =>
								onChange(
									features.map((current, at) =>
										at === index ? event.target.value : current,
									),
								)
							}
						/>
					</Field>
					<Button
						variant="ghost"
						size="icon"
						aria-label={`Remove marketing feature ${named}`}
						disabled={disabled}
						onClick={() => onChange(features.filter((_, at) => at !== index))}
					>
						<X size={13} aria-hidden="true" />
					</Button>
				</div>
			);
		})}
		<Button
			variant="outline"
			size="sm"
			className="customer-sheet__meta-add"
			disabled={disabled}
			onClick={() => onChange([...features, ""])}
		>
			<Plus size={13} aria-hidden="true" data-icon="inline-start" />
			Add feature
		</Button>
		{error === undefined ? null : (
			<Field name="marketingFeatures" invalid>
				<FieldError match>{error}</FieldError>
			</Field>
		)}
	</div>
);

/**
 * Both sheets hold the same form in the same sections, because a product is
 * the same object whichever call writes it. The two differences are the
 * edit's: tax is read-only (the update schema has no `tax`), and a Pricing
 * section chooses the default price, passed in as `pricing`.
 */
const ProductSheetBody = ({
	bodyRef,
	values,
	errors,
	disabled,
	taxLocked,
	pricing,
	onChange,
	onSubmit,
}: {
	bodyRef: RefObject<HTMLDivElement | null>;
	values: ProductFormValues;
	errors: ProductFormErrors;
	disabled: boolean;
	taxLocked: boolean;
	pricing?: ReactNode;
	onChange: Patch;
	onSubmit: () => void;
}): ReactElement => {
	const descriptionId = useId();
	return (
		<div className="customer-sheet__body" ref={bodyRef}>
			<div className="customer-sheet__section">
				<h3 className="customer-sheet__section-title">Product</h3>
				<div className="customer-sheet__grid">
					<TextField
						name="name"
						label="Name"
						value={values.name}
						error={errors.name}
						disabled={disabled}
						onChange={(name) => onChange({ name })}
					/>
					<Field name="description" invalid={errors.description !== undefined}>
						<FieldLabel htmlFor={descriptionId}>Description</FieldLabel>
						<Textarea
							id={descriptionId}
							name="description"
							rows={3}
							value={values.description}
							disabled={disabled}
							aria-invalid={errors.description !== undefined}
							onChange={(event) =>
								onChange({ description: event.target.value })
							}
							onKeyDown={(event) => {
								if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
									onSubmit();
								}
							}}
						/>
						<FieldError match={errors.description !== undefined}>
							{errors.description}
						</FieldError>
					</Field>
					<Field name="type" invalid={errors.type !== undefined}>
						<FieldLabel>Type</FieldLabel>
						<Select
							items={TYPE_ITEMS}
							value={values.type}
							disabled={disabled}
							onValueChange={(next: unknown) =>
								onChange({ type: next === "good" ? "good" : "service" })
							}
						>
							<SelectTrigger aria-label="Type">
								<SelectValue />
							</SelectTrigger>
							<SelectContent>
								<SelectItem value="service">Service</SelectItem>
								<SelectItem value="good">Good</SelectItem>
							</SelectContent>
						</Select>
						<FieldError match={errors.type !== undefined}>
							{errors.type}
						</FieldError>
					</Field>
				</div>
			</div>

			{values.type === "good" ? (
				<div className="customer-sheet__section">
					<h3 className="customer-sheet__section-title">Shipping</h3>
					<div className="customer-sheet__grid">
						<label className="product-sheet__check">
							<Checkbox
								checked={values.shippable}
								disabled={disabled}
								onCheckedChange={(next: boolean) =>
									onChange({ shippable: next })
								}
							/>
							Shippable
						</label>
						{PACKAGE_DIMENSIONS.map((dimension) => (
							<TextField
								key={dimension}
								name={`packageDimensions.${dimension}`}
								label={DIMENSION_LABELS[dimension]}
								inputMode="decimal"
								value={values.packageDimensions[dimension]}
								error={errors.packageDimensions?.[dimension]}
								disabled={disabled}
								onChange={(value) =>
									onChange({
										packageDimensions: {
											...values.packageDimensions,
											[dimension]: value,
										},
									})
								}
							/>
						))}
					</div>
				</div>
			) : null}

			<div className="customer-sheet__section">
				<h3 className="customer-sheet__section-title">Details</h3>
				<div className="customer-sheet__grid">
					<TextField
						name="url"
						label="URL"
						type="url"
						placeholder="https://…"
						value={values.url}
						error={errors.url}
						disabled={disabled}
						onChange={(url) => onChange({ url })}
					/>
					{taxLocked ? (
						<Field name="tax">
							<FieldLabel>Tax</FieldLabel>
							<FieldControl
								value={values.tax}
								placeholder="None"
								readOnly
								autoComplete="off"
							/>
							<FieldDescription>
								Tax is set when the product is created.
							</FieldDescription>
						</Field>
					) : (
						<TextField
							name="tax"
							label="Tax"
							inputMode="decimal"
							value={values.tax}
							error={errors.tax}
							disabled={disabled}
							onChange={(tax) => onChange({ tax })}
						/>
					)}
				</div>
			</div>

			<div className="customer-sheet__section">
				<h3 className="customer-sheet__section-title">Marketing features</h3>
				<FeaturesEditor
					features={values.marketingFeatures}
					error={errors.marketingFeatures}
					disabled={disabled}
					onChange={(marketingFeatures) => onChange({ marketingFeatures })}
				/>
			</div>

			{pricing}

			<div className="customer-sheet__section">
				<h3 className="customer-sheet__section-title">Metadata</h3>
				<MetadataEditor
					rows={values.metadata}
					errors={errors}
					disabled={disabled}
					onMetadata={(metadata) => onChange({ metadata })}
				/>
			</div>
		</div>
	);
};

/** The submit button's pending state: a spinner beside the label it keeps. */
const SubmitButton = ({
	pending,
	onClick,
	children,
}: {
	pending: boolean;
	onClick: () => void;
	children: string;
}): ReactElement => (
	<Button size="sm" disabled={pending} aria-busy={pending} onClick={onClick}>
		{pending ? (
			<LoaderCircle
				className="domain-spin"
				aria-hidden="true"
				data-icon="inline-start"
			/>
		) : null}
		{children}
	</Button>
);

/**
 * A product create's first price, when it is a second call. It opts out of
 * the shared failure toast: the product exists by then, so its page opens
 * with an alert saying the price did not, and a toast would say it twice
 * and less precisely. Settled either way, the lane changed: the product's
 * list row and detail must be read again.
 */
const useCreateFirstPrice = (
	client: DomainClient,
): UseMutationResult<PriceCreateResult, Error, PriceCreateInputDraft> => {
	const queryClient = useQueryClient();
	return useMutation({
		mutationFn: (input: PriceCreateInputDraft) => client.createPrice(input),
		meta: { surface: "inline" },
		onSettled: () =>
			queryClient.invalidateQueries({
				queryKey: studioQueryKeys.domain.all(client.id),
			}),
	});
};

const EMPTY_PRICE = JSON.stringify(emptyPriceForm());

/**
 * A failed write leaves the sheet open with the typed values intact — the
 * toast the mutation cache raises explains it, and closing would throw away
 * work the reader would only have to retype. Once the product exists, the
 * sheet closes whatever its first price did: the product's page says what
 * became of the price.
 */
export const ProductCreateDialog = ({
	open,
	onOpenChange,
}: {
	open: boolean;
	onOpenChange: (open: boolean) => void;
}): ReactElement => {
	const client = useDomainClient();
	const navigate = useNavigate();
	const create = useCreateProduct(client);
	const createPrice = useCreateFirstPrice(client);
	const [values, setValues] = useState<ProductFormValues>(emptyProductForm);
	const [price, setPrice] = useState<PriceFormValues | null>(null);
	const [errors, setErrors] = useState<ProductFormErrors>({});
	const [priceErrors, setPriceErrors] = useState<PriceFormErrors>({});
	const [discarding, setDiscarding] = useState(false);
	// The price boxes sit between the product's and its metadata, and no
	// error key is shared, so one walk over both reads the sheet in order.
	const [body, focusInvalid] = useInvalidFocus([
		...FIELD_ORDER,
		...(price === null ? [] : priceFieldOrder(price.tiers)),
	]);
	const pending = create.isPending || createPrice.isPending;

	const reset = (): void => {
		setValues(emptyProductForm());
		setPrice(null);
		setErrors({});
		setPriceErrors({});
	};

	const land = (
		product: ProductSummary,
		state: Pick<HistoryState, "priceError" | "pricePartial">,
	): void => {
		toast({ title: "Product created", description: product.name });
		reset();
		onOpenChange(false);
		// The reader created this product to do something with it — add
		// its prices first of all — so its own screen is where to land.
		void navigate({
			to: "/products/$id",
			params: { id: product.id },
			state,
		});
	};

	const submit = (): void => {
		if (pending) return;
		const plan = productCreatePlan(values, price ?? undefined);
		if (plan.kind === "invalid") {
			setErrors(plan.errors);
			setPriceErrors(plan.priceErrors);
			focusInvalid({ ...plan.priceErrors, ...plan.errors }, values.metadata);
			return;
		}
		setErrors({});
		setPriceErrors({});
		if (plan.kind === "single") {
			create.mutate(plan.input, {
				onSuccess: (product) => land(product, {}),
			});
			return;
		}
		create.mutate(plan.product, {
			onSuccess: (product) => {
				createPrice.mutate(
					{ ...plan.price, product_id: product.id },
					{
						onSuccess: (result) =>
							land(
								product,
								"partial" in result ? { pricePartial: result.partial } : {},
							),
						onError: (error) =>
							land(product, {
								priceError: explainDomainError(error).body,
							}),
					},
				);
			},
		});
	};

	const discard = (): void => {
		setDiscarding(false);
		reset();
		onOpenChange(false);
	};

	const close = (next: boolean): void => {
		if (next) {
			onOpenChange(true);
			return;
		}
		if (
			createFormDirty(values) ||
			(price !== null && JSON.stringify(price) !== EMPTY_PRICE)
		) {
			setDiscarding(true);
			return;
		}
		onOpenChange(false);
	};

	const pricing = (
		<>
			<div className="customer-sheet__section">
				<h3 className="customer-sheet__section-title">Pricing</h3>
				<label className="product-sheet__check">
					<Checkbox
						checked={price !== null}
						disabled={pending}
						onCheckedChange={(next: boolean) => {
							setPrice(next ? emptyPriceForm() : null);
							setPriceErrors({});
						}}
					/>
					Add a first price
				</label>
			</div>
			{price === null ? null : (
				<PriceFormFields
					values={price}
					errors={priceErrors}
					disabled={pending}
					lifecycle={false}
					metadata={false}
					onChange={(patch) =>
						setPrice((current) =>
							current === null ? current : { ...current, ...patch },
						)
					}
				/>
			)}
		</>
	);

	return (
		<Sheet open={open} onOpenChange={close}>
			<SheetContent side="right" className="customer-sheet">
				<SheetHeader>
					<SheetTitle>New product</SheetTitle>
					<SheetDescription>
						Creates a product on this instance, with its first price if you add
						one.
					</SheetDescription>
				</SheetHeader>
				<ProductSheetBody
					bodyRef={body}
					values={values}
					errors={errors}
					disabled={pending}
					taxLocked={false}
					pricing={pricing}
					onChange={(patch) =>
						setValues((current) => ({ ...current, ...patch }))
					}
					onSubmit={submit}
				/>
				<SheetFooter>
					<SheetClose render={<Button variant="outline" size="sm" />}>
						Cancel
					</SheetClose>
					<SubmitButton pending={pending} onClick={submit}>
						Create product
					</SubmitButton>
				</SheetFooter>
				<DiscardGuard
					open={discarding}
					onOpenChange={setDiscarding}
					onDiscard={discard}
				/>
			</SheetContent>
		</Sheet>
	);
};

type EditForm = { shown: ProductFormValues; values: ProductFormValues };

const editFormFor = (product: ProductFull): EditForm => {
	const shown = productFormFrom(product);
	return { shown, values: shown };
};

export const ProductEditDialog = ({
	product,
	defaultPriceOptions,
	open,
	onOpenChange,
}: {
	product: ProductFull;
	/** The prices the default can be moved to: the product's active ones. */
	defaultPriceOptions: readonly DefaultPriceOption[];
	open: boolean;
	onOpenChange: (open: boolean) => void;
}): ReactElement => {
	const client = useDomainClient();
	const update = useUpdateProduct(client, product.id);
	const defaultPriceId = product.defaultPrice?.id ?? null;
	const [form, setForm] = useState<EditForm>(() => editFormFor(product));
	const [chosenDefault, setChosenDefault] = useState(defaultPriceId);
	const [errors, setErrors] = useState<ProductFormErrors>({});
	const [discarding, setDiscarding] = useState(false);
	const [seeded, setSeeded] = useState(open);
	const [body, focusInvalid] = useInvalidFocus(FIELD_ORDER);

	// The sheet outlives one editing session, so opening it again re-reads the
	// product: metadata is assigned rather than merged, and a stale map would
	// send keys the product no longer has.
	if (seeded !== open) {
		setSeeded(open);
		if (open) {
			setForm(editFormFor(product));
			setChosenDefault(defaultPriceId);
			setErrors({});
		}
	}

	const submit = (): void => {
		if (update.isPending) return;
		const verdict = productUpdatePatch(
			form.shown,
			form.values,
			defaultPriceId,
			chosenDefault,
		);
		// Nothing changed is not a request: the callable refuses an empty body.
		if (verdict.state === "unchanged") {
			onOpenChange(false);
			return;
		}
		if (verdict.state === "invalid") {
			setErrors(verdict.errors);
			focusInvalid(verdict.errors, form.values.metadata);
			return;
		}
		setErrors({});
		update.mutate(verdict.input, {
			onSuccess: (saved) => {
				toast({ title: "Product updated", description: saved.name });
				onOpenChange(false);
			},
		});
	};

	const discard = (): void => {
		setDiscarding(false);
		setForm(editFormFor(product));
		setChosenDefault(defaultPriceId);
		setErrors({});
		onOpenChange(false);
	};

	const close = (next: boolean): void => {
		if (next) {
			onOpenChange(true);
			return;
		}
		if (editFormDirty(form.shown, form.values, defaultPriceId, chosenDefault)) {
			setDiscarding(true);
			return;
		}
		onOpenChange(false);
	};

	const pricing = (
		<div className="customer-sheet__section">
			<h3 className="customer-sheet__section-title">Pricing</h3>
			<Field name="defaultPrice" invalid={errors.defaultPrice !== undefined}>
				<FieldLabel>Default price</FieldLabel>
				<Select
					items={Object.fromEntries(
						defaultPriceOptions.map((option) => [option.id, option.label]),
					)}
					value={chosenDefault}
					disabled={update.isPending || defaultPriceOptions.length === 0}
					onValueChange={(next: unknown) =>
						setChosenDefault(typeof next === "string" ? next : null)
					}
				>
					<SelectTrigger aria-label="Default price">
						<SelectValue placeholder="No default price" />
					</SelectTrigger>
					<SelectContent>
						{defaultPriceOptions.map((option) => (
							<SelectItem key={option.id} value={option.id}>
								{option.label}
							</SelectItem>
						))}
					</SelectContent>
				</Select>
				{defaultPriceOptions.length === 0 ? (
					<FieldDescription>
						This product has no active price to make the default.
					</FieldDescription>
				) : null}
				<FieldError match={errors.defaultPrice !== undefined}>
					{errors.defaultPrice}
				</FieldError>
			</Field>
		</div>
	);

	return (
		<Sheet open={open} onOpenChange={close}>
			<SheetContent side="right" className="customer-sheet">
				<SheetHeader>
					<SheetTitle>Edit product</SheetTitle>
					<SheetDescription>
						Only the fields you change are sent.
					</SheetDescription>
				</SheetHeader>
				<ProductSheetBody
					bodyRef={body}
					values={form.values}
					errors={errors}
					disabled={update.isPending}
					taxLocked
					pricing={pricing}
					onChange={(patch) =>
						setForm((current) => ({
							...current,
							values: { ...current.values, ...patch },
						}))
					}
					onSubmit={submit}
				/>
				<SheetFooter>
					<SheetClose render={<Button variant="outline" size="sm" />}>
						Cancel
					</SheetClose>
					<SubmitButton pending={update.isPending} onClick={submit}>
						Save changes
					</SubmitButton>
				</SheetFooter>
				<DiscardGuard
					open={discarding}
					onOpenChange={setDiscarding}
					onDiscard={discard}
				/>
			</SheetContent>
		</Sheet>
	);
};

/**
 * Archive cascades: the SDK deactivates every price on the product, and
 * unarchiving does not bring them back, so the confirmation says so before
 * the reader commits.
 */
export const ProductArchiveDialog = ({
	product,
	priceCount,
	open,
	onOpenChange,
}: {
	product: ProductSummary;
	/** The product's prices that are not archived — the ones archive touches. */
	priceCount: number;
	open: boolean;
	onOpenChange: (open: boolean) => void;
}): ReactElement => {
	const client = useDomainClient();
	const archive = useArchiveProduct(client, product.id);

	const submit = (): void => {
		archive.mutate(undefined, {
			onSuccess: () => {
				toast({ title: "Product archived", description: product.name });
				onOpenChange(false);
			},
		});
	};

	return (
		<AlertDialog open={open} onOpenChange={onOpenChange}>
			<AlertDialogContent className="domain-write">
				<AlertDialogHeader>
					<AlertDialogTitle>Archive this product?</AlertDialogTitle>
					<AlertDialogDescription>
						{priceCount === 0
							? "Archiving hides this product from new checkouts. Existing subscriptions keep running."
							: priceCount === 1
								? "Archiving hides this product from new checkouts and deactivates its price. Existing subscriptions keep running."
								: `Archiving hides this product from new checkouts and deactivates all ${priceCount} of its prices. Existing subscriptions keep running.`}
					</AlertDialogDescription>
				</AlertDialogHeader>
				<AlertDialogFooter>
					<AlertDialogClose render={<Button variant="outline" size="sm" />}>
						Cancel
					</AlertDialogClose>
					<Button
						variant="destructive"
						size="sm"
						disabled={archive.isPending}
						aria-busy={archive.isPending}
						onClick={submit}
					>
						{archive.isPending ? (
							<LoaderCircle
								className="domain-spin"
								aria-hidden="true"
								data-icon="inline-start"
							/>
						) : null}
						Archive product
					</Button>
				</AlertDialogFooter>
			</AlertDialogContent>
		</AlertDialog>
	);
};

/**
 * Delete has no undo here, so it is gated on transcription: the reader types
 * the product's name before the button becomes pressable. Trimmed and
 * case-folded — deliberate, not fussy.
 */
export const ProductDeleteDialog = ({
	product,
	open,
	onOpenChange,
	onDeleted,
}: {
	product: ProductSummary;
	open: boolean;
	onOpenChange: (open: boolean) => void;
	onDeleted: () => void;
}): ReactElement => {
	const client = useDomainClient();
	const remove = useDeleteProduct(client);
	const [typed, setTyped] = useState("");
	const target = deleteConfirmationTarget(product);
	const confirmed = confirmationMatches(typed, target);

	const submit = (): void => {
		remove.mutate(product.id, {
			onSuccess: () => {
				toast({ title: "Product deleted", description: product.name });
				onOpenChange(false);
				onDeleted();
			},
		});
	};

	return (
		<AlertDialog open={open} onOpenChange={onOpenChange}>
			<AlertDialogContent className="domain-write">
				<AlertDialogHeader>
					<AlertDialogTitle>Delete this product?</AlertDialogTitle>
					<AlertDialogDescription>
						{`Deleting ${product.name} marks it deleted on this instance and removes it from the product list.`}
					</AlertDialogDescription>
				</AlertDialogHeader>
				<Field name="confirmation">
					<FieldLabel>{`Type ${target} to confirm`}</FieldLabel>
					<FieldControl
						value={typed}
						disabled={remove.isPending}
						autoComplete="off"
						spellCheck={false}
						onChange={(event: ChangeEvent<HTMLInputElement>) =>
							setTyped(event.target.value)
						}
					/>
				</Field>
				<AlertDialogFooter>
					<AlertDialogClose render={<Button variant="outline" size="sm" />}>
						Cancel
					</AlertDialogClose>
					<Button
						variant="destructive"
						size="sm"
						disabled={!confirmed || remove.isPending}
						aria-busy={remove.isPending}
						onClick={submit}
					>
						{remove.isPending ? (
							<LoaderCircle
								className="domain-spin"
								aria-hidden="true"
								data-icon="inline-start"
							/>
						) : null}
						Delete product
					</Button>
				</AlertDialogFooter>
			</AlertDialogContent>
		</AlertDialog>
	);
};
