import {
	AlertDialog,
	AlertDialogClose,
	AlertDialogContent,
	AlertDialogDescription,
	AlertDialogFooter,
	AlertDialogHeader,
	AlertDialogTitle,
} from "@senly/ui/react/alert-dialog";
import { Button } from "@senly/ui/react/button";
import { Checkbox } from "@senly/ui/react/checkbox";
import {
	Field,
	FieldControl,
	FieldDescription,
	FieldError,
	FieldLabel,
} from "@senly/ui/react/field";
import {
	InputGroup,
	InputGroupAddon,
	InputGroupInput,
	InputGroupText,
} from "@senly/ui/react/input-group";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@senly/ui/react/select";
import {
	Sheet,
	SheetClose,
	SheetContent,
	SheetDescription,
	SheetFooter,
	SheetHeader,
	SheetTitle,
} from "@senly/ui/react/sheet";
import { Textarea } from "@senly/ui/react/textarea";
import { toast } from "@senly/ui/react/toast";
import { useNavigate } from "@tanstack/react-router";
import { Plus, X } from "lucide-react";
import { useId, useMemo, useState } from "react";
import type { ChangeEvent, ReactElement, ReactNode, RefObject } from "react";

import type {
	ProductFull,
	ProductSummary,
} from "../../../../src/lanes/domain/contract";
import { verdictErrors } from "../../components/field-errors";
import { SheetError } from "../../components/sheet-error";
import { useWriteDialog } from "../../components/use-write-dialog";
import { keepNumberText } from "../../lib/number-text";
import {
	useArchiveProduct,
	useCreatePrice,
	useCreateProduct,
	useDeleteProduct,
	useProviderReport,
	useUpdateProduct,
} from "../../lib/queries";
import { useDomainClient } from "../customers/client";
import {
	ConfirmDeleteDialog,
	DiscardGuard,
	MetadataEditor,
	useInvalidFocus,
} from "../customers/write";
import type { ForgetRowError } from "../customers/write";
import { emptyPriceForm } from "../prices/price-form";
import type { PriceFormErrors, PriceFormValues } from "../prices/price-form";
import { PriceFormFields, priceFieldOrder } from "../prices/write";
import type { PartialPrice } from "../prices/write";
import {
	createFormDirty,
	deleteConfirmationTarget,
	editFormDirty,
	emptyProductForm,
	firstPriceFailure,
	PACKAGE_DIMENSIONS,
	productCreatePlan,
	productFormFrom,
	productUpdatePatch,
} from "./write-form";
import type { ProductFormErrors, ProductFormValues } from "./write-form";

declare module "@tanstack/react-router" {
	interface HistoryState {
		pricePartial?: PartialPrice;
	}
}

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
	required = false,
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
	required?: boolean;
	onChange: (value: string) => void;
}): ReactElement => (
	<Field name={name} invalid={error !== undefined} required={required}>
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
				onChange(
					inputMode === undefined
						? event.target.value
						: keepNumberText(event.target),
				)
			}
		/>
		<FieldError match={error !== undefined}>{error}</FieldError>
	</Field>
);

const VatRateField = ({
	value,
	error,
	disabled,
	locked,
	onChange,
}: {
	value: string;
	error: string | undefined;
	disabled: boolean;
	locked: boolean;
	onChange: (value: string) => void;
}): ReactElement => (
	<Field name="tax" invalid={error !== undefined}>
		<FieldLabel>VAT rate</FieldLabel>
		<InputGroup>
			<FieldControl
				render={<InputGroupInput />}
				inputMode="decimal"
				value={value}
				placeholder={locked ? "None" : "16"}
				readOnly={locked}
				disabled={!locked && disabled}
				autoComplete="off"
				spellCheck={false}
				onChange={(event: ChangeEvent<HTMLInputElement>) =>
					onChange(keepNumberText(event.target))
				}
			/>
			<InputGroupAddon align="inline-end">
				<InputGroupText>%</InputGroupText>
			</InputGroupAddon>
		</InputGroup>
		<FieldDescription>
			{locked
				? "Set when the product is created."
				: "Applied to every price of this product."}
		</FieldDescription>
		<FieldError match={error !== undefined}>{error}</FieldError>
	</Field>
);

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
						<X aria-hidden="true" />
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
			<Plus aria-hidden="true" data-icon="inline-start" />
			Add feature
		</Button>
		{error === undefined ? null : (
			<Field name="marketingFeatures" invalid>
				<FieldError match>{error}</FieldError>
			</Field>
		)}
	</div>
);

const ProductSheetBody = ({
	bodyRef,
	values,
	errors,
	failure,
	disabled,
	taxLocked,
	pricing,
	onChange,
	onSubmit,
	onErrors,
}: {
	bodyRef: RefObject<HTMLDivElement | null>;
	values: ProductFormValues;
	errors: ProductFormErrors;
	failure: Error | null;
	disabled: boolean;
	taxLocked: boolean;
	pricing?: ReactNode;
	onChange: Patch;
	onSubmit: () => void;
	onErrors: ForgetRowError;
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
						required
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
					<VatRateField
						value={values.tax}
						error={taxLocked ? undefined : errors.tax}
						disabled={disabled}
						locked={taxLocked}
						onChange={(tax) => onChange({ tax })}
					/>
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
					onErrors={onErrors}
				/>
			</div>
			<SheetError error={failure} />
		</div>
	);
};

export const ProductCreateDialog = ({
	open,
	onOpenChange,
}: {
	open: boolean;
	onOpenChange: (open: boolean) => void;
}): ReactElement => {
	const client = useDomainClient();
	const report = useProviderReport(client);
	const currencies = useMemo(
		() => report.data?.currencies ?? [],
		[report.data],
	);
	const defaultCurrency = currencies[0] ?? "";
	const emptyPriceTrace = useMemo(
		() => JSON.stringify(emptyPriceForm(defaultCurrency)),
		[defaultCurrency],
	);
	const navigate = useNavigate();
	const create = useCreateProduct(client, open ? "inline" : "toast");
	const createPrice = useCreatePrice(client, "inline");
	const [values, setValues] = useState<ProductFormValues>(emptyProductForm);
	const [price, setPrice] = useState<PriceFormValues | null>(null);
	const draft = useMemo(() => ({ values, price }), [values, price]);
	const dialog = useWriteDialog({
		open,
		onOpenChange,
		dirty:
			createFormDirty(values) ||
			(price !== null && JSON.stringify(price) !== emptyPriceTrace),
		values: draft,
		check: (next): { product: ProductFormErrors; price: PriceFormErrors } => {
			const plan = productCreatePlan(next.values, next.price ?? undefined);
			return plan.kind === "invalid"
				? { product: plan.errors, price: plan.priceErrors }
				: { product: {}, price: {} };
		},
		noErrors: { product: {}, price: {} },
		resetRequests: () => {
			create.reset();
			createPrice.reset();
		},
		clearForm: () => {
			setValues(emptyProductForm());
			setPrice(null);
		},
	});
	const { setErrors, pending } = dialog;
	const { product: errors, price: priceErrors } = dialog.errors;
	const [body, focusInvalid] = useInvalidFocus([
		...FIELD_ORDER,
		...(price === null ? [] : priceFieldOrder(price.tiers)),
	]);

	const land = (product: ProductSummary, pricePartial?: PartialPrice): void =>
		dialog.succeeded(() => {
			void navigate({
				to: "/products/$id",
				params: { id: product.id },
				state: pricePartial === undefined ? {} : { pricePartial },
			});
		});

	const landCreated = (product: ProductSummary): void => {
		toast.success({ title: "Product created", description: product.name });
		land(product);
	};

	const submit = (): void => {
		if (pending) return;
		const plan = productCreatePlan(values, price ?? undefined);
		if (plan.kind === "invalid") {
			setErrors({ product: plan.errors, price: plan.priceErrors });
			focusInvalid({ ...plan.priceErrors, ...plan.errors }, values.metadata);
			return;
		}
		setErrors({ product: {}, price: {} });
		dialog.submitted();
		if (plan.kind === "single") {
			create.mutate(plan.input, {
				onSuccess: landCreated,
				onError: () => dialog.failed(),
			});
			return;
		}
		create.mutate(plan.product, {
			onSuccess: (product) => {
				createPrice.mutate(
					{ ...plan.price, product_id: product.id },
					{
						onSuccess: (result) => {
							if ("partial" in result) land(product, result.partial);
							else landCreated(product);
						},
						onError: (error) => {
							toast.warning({
								title: "Product created without its price",
								description: firstPriceFailure(error),
							});
							land(product);
						},
					},
				);
			},
			onError: () => dialog.failed(),
		});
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
							setPrice(next ? emptyPriceForm(defaultCurrency) : null);
							setErrors((current) => ({ ...current, price: {} }));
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
					currencies={currencies}
					onChange={(patch) =>
						setPrice((current) =>
							current === null ? current : { ...current, ...patch },
						)
					}
					onErrors={(shift) =>
						setErrors((current) => ({
							...current,
							price: shift(current.price),
						}))
					}
				/>
			)}
		</>
	);

	return (
		<Sheet {...dialog.sheet}>
			<SheetContent side="right" className="customer-sheet">
				<SheetHeader>
					<SheetTitle>Create product</SheetTitle>
					<SheetDescription>
						Creates a product on this instance, with its first price if you add
						one.
					</SheetDescription>
				</SheetHeader>
				<ProductSheetBody
					bodyRef={body}
					values={values}
					errors={errors}
					failure={create.error}
					disabled={pending}
					taxLocked={false}
					pricing={pricing}
					onChange={(patch) =>
						setValues((current) => ({ ...current, ...patch }))
					}
					onSubmit={submit}
					onErrors={(forget) =>
						setErrors((current) => ({
							...current,
							product: forget(current.product),
						}))
					}
				/>
				<SheetFooter>
					<SheetClose render={<Button variant="outline" size="sm" />}>
						Cancel
					</SheetClose>
					<Button size="sm" pending={pending} onClick={submit}>
						Create product
					</Button>
				</SheetFooter>
				<DiscardGuard {...dialog.discardGuard} />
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
	defaultPriceOptions: readonly DefaultPriceOption[];
	open: boolean;
	onOpenChange: (open: boolean) => void;
}): ReactElement => {
	const client = useDomainClient();
	const update = useUpdateProduct(
		client,
		product.id,
		open ? "inline" : "toast",
	);
	const defaultPriceId = product.defaultPrice?.id ?? null;
	const [form, setForm] = useState<EditForm>(() => editFormFor(product));
	const [chosenDefault, setChosenDefault] = useState(defaultPriceId);
	const reseed = (): void => {
		setForm(editFormFor(product));
		setChosenDefault(defaultPriceId);
	};
	const checked = useMemo(
		() => ({ form, defaultPriceId, chosenDefault }),
		[form, defaultPriceId, chosenDefault],
	);
	const dialog = useWriteDialog({
		open,
		onOpenChange,
		dirty: editFormDirty(
			form.shown,
			form.values,
			defaultPriceId,
			chosenDefault,
		),
		values: checked,
		check: (next) =>
			verdictErrors(
				productUpdatePatch(
					next.form.shown,
					next.form.values,
					next.defaultPriceId,
					next.chosenDefault,
				),
				{},
			),
		noErrors: {},
		resetRequests: update.reset,
		seed: reseed,
		clearForm: reseed,
	});
	const { errors, setErrors, pending } = dialog;
	const [body, focusInvalid] = useInvalidFocus(FIELD_ORDER);

	const submit = (): void => {
		if (pending) return;
		const verdict = productUpdatePatch(
			form.shown,
			form.values,
			defaultPriceId,
			chosenDefault,
		);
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
		dialog.submitted();
		update.mutate(verdict.input, {
			onSuccess: (saved) => {
				toast.success({ title: "Product updated", description: saved.name });
				dialog.succeeded();
			},
			onError: () => dialog.failed(),
		});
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
					disabled={pending || defaultPriceOptions.length === 0}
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
		<Sheet {...dialog.sheet}>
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
					failure={update.error}
					disabled={pending}
					taxLocked
					pricing={pricing}
					onChange={(patch) =>
						setForm((current) => ({
							...current,
							values: { ...current.values, ...patch },
						}))
					}
					onSubmit={submit}
					onErrors={setErrors}
				/>
				<SheetFooter>
					<SheetClose render={<Button variant="outline" size="sm" />}>
						Cancel
					</SheetClose>
					<Button
						size="sm"
						disabled={!dialog.dirty}
						pending={pending}
						onClick={submit}
					>
						Save product
					</Button>
				</SheetFooter>
				<DiscardGuard {...dialog.discardGuard} />
			</SheetContent>
		</Sheet>
	);
};

export const ProductArchiveDialog = ({
	product,
	priceCount,
	open,
	onOpenChange,
}: {
	product: ProductSummary;
	priceCount: number;
	open: boolean;
	onOpenChange: (open: boolean) => void;
}): ReactElement => {
	const client = useDomainClient();
	const archive = useArchiveProduct(client, product.id);

	const submit = (): void => {
		archive.mutate(undefined, {
			onSuccess: () => {
				toast.success({ title: "Product archived", description: product.name });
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
							? "It has no active prices. Existing subscriptions keep renewing."
							: priceCount === 1
								? "Its price stops selling in new checkouts, subscriptions and payment links. Existing subscriptions keep renewing."
								: `Its ${priceCount} prices stop selling in new checkouts, subscriptions and payment links. Existing subscriptions keep renewing.`}
					</AlertDialogDescription>
				</AlertDialogHeader>
				<AlertDialogFooter>
					<AlertDialogClose render={<Button variant="outline" size="sm" />}>
						Cancel
					</AlertDialogClose>
					<Button
						variant="default"
						size="sm"
						pending={archive.isPending}
						onClick={submit}
					>
						Archive product
					</Button>
				</AlertDialogFooter>
			</AlertDialogContent>
		</AlertDialog>
	);
};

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

	const submit = (): void => {
		remove.mutate(product.id, {
			onSuccess: () => {
				toast.success({ title: "Product deleted", description: product.name });
				onOpenChange(false);
				onDeleted();
			},
		});
	};

	return (
		<ConfirmDeleteDialog
			open={open}
			onOpenChange={onOpenChange}
			title="Delete this product?"
			description={`Deleting ${product.name} marks it deleted on this instance and removes it from the product list.`}
			target={deleteConfirmationTarget(product)}
			action="Delete product"
			pending={remove.isPending}
			onDelete={submit}
		/>
	);
};
