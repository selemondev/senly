import { Button } from "@senly/ui/button";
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
import { useNavigate } from "@tanstack/react-router";
import { useId, useRef, useState } from "react";
import type { ChangeEvent, ReactElement } from "react";

import { benefitTypeSchema } from "../../../../src/lanes/domain/contract";
import type { BenefitDetail } from "../../../../src/lanes/domain/contract";
import { ProductPicker } from "../../components/catalog-pickers";
import {
	GithubRepositoryPicker,
	repositoryFieldState,
	splitRepositoryKey,
} from "../../components/github-repository-picker";
import { ACTIVE_METERS, MeterPicker } from "../../components/meter-picker";
import { SheetError } from "../../components/sheet-error";
import { useResetOnOpen } from "../../components/use-reset-on-open";
import { keepNumberText } from "../../lib/number-text";
import {
	useAttachBenefitProduct,
	useCreateBenefit,
	useDeleteBenefit,
	useGithubRepositories,
	useMeterList,
	useUpdateBenefit,
} from "../../lib/queries";
import { useDomainClient } from "../customers/client";
import {
	ConfirmDeleteDialog,
	DiscardGuard,
	MetadataEditor,
	useInvalidFocus,
} from "../customers/write";
import {
	BENEFIT_FIELDS,
	BENEFIT_TYPE_HINTS,
	benefitEditForm,
	benefitSlugRefusal,
	benefitUpdatePatch,
	createFormDirty,
	editFormDirty,
	emptyBenefitForm,
	GITHUB_PERMISSION_LABELS,
	validateBenefitCreate,
	visibleFields,
	withBenefitName,
	withBenefitSlug,
} from "./benefit-form";
import type {
	BenefitEditForm,
	BenefitField,
	BenefitFormErrors,
	BenefitFormValues,
} from "./benefit-form";
import { BENEFIT_TYPE_LABELS } from "./state";

type Benefit = BenefitDetail["benefit"];

type Patch = (patch: Partial<BenefitFormValues>) => void;

const FIELD_ORDER: readonly string[] = [
	"name",
	"slug",
	"description",
	"note",
	"meterSlug",
	"units",
	"prefix",
	"limitActivations",
	"expiresDays",
	"flag",
	"guildId",
	"roleId",
	"repository",
	"permission",
	"channelId",
	"limitKey",
	"limitValue",
	"form",
];

const NO_PERMISSION = "none";

const PERMISSION_ITEMS: Record<string, string> = {
	[NO_PERMISSION]: "Not set",
	...GITHUB_PERMISSION_LABELS,
};

const FORM_LABELS: Partial<Record<BenefitField, string>> = {
	units: "Units per customer",
	expiresDays: "Expires after (days)",
};

const TextBox = ({
	name,
	label,
	value,
	error,
	disabled,
	placeholder,
	description,
	mono = false,
	numeric = false,
	readOnly = false,
	onChange,
}: {
	name: string;
	label: string;
	value: string;
	error?: string | undefined;
	disabled: boolean;
	placeholder?: string;
	description?: string;
	mono?: boolean;
	numeric?: boolean;
	readOnly?: boolean;
	onChange?: (value: string) => void;
}): ReactElement => (
	<Field name={name} invalid={error !== undefined}>
		<FieldLabel>{label}</FieldLabel>
		<FieldControl
			value={value}
			placeholder={placeholder}
			disabled={disabled}
			readOnly={readOnly}
			inputMode={numeric ? "numeric" : undefined}
			autoComplete="off"
			spellCheck={false}
			translate={mono ? "no" : undefined}
			onChange={(event: ChangeEvent<HTMLInputElement>) =>
				onChange?.(numeric ? keepNumberText(event.target) : event.target.value)
			}
		/>
		{description === undefined ? null : (
			<FieldDescription>{description}</FieldDescription>
		)}
		<FieldError match={error !== undefined}>{error}</FieldError>
	</Field>
);

const LongText = ({
	name,
	label,
	value,
	error,
	disabled,
	onChange,
	onSubmit,
}: {
	name: string;
	label: string;
	value: string;
	error: string | undefined;
	disabled: boolean;
	onChange: (value: string) => void;
	onSubmit: () => void;
}): ReactElement => {
	const id = useId();
	return (
		<Field
			name={name}
			className="customer-sheet__grid--full"
			invalid={error !== undefined}
		>
			<FieldLabel htmlFor={id}>{label}</FieldLabel>
			<Textarea
				id={id}
				name={name}
				rows={3}
				value={value}
				disabled={disabled}
				aria-invalid={error !== undefined}
				onChange={(event) => onChange(event.target.value)}
				onKeyDown={(event) => {
					if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
						onSubmit();
					}
				}}
			/>
			<FieldError match={error !== undefined}>{error}</FieldError>
		</Field>
	);
};

const CreditsMeterField = ({
	value,
	error,
	disabled,
	onChange,
}: {
	value: string;
	error: string | undefined;
	disabled: boolean;
	onChange: (slug: string) => void;
}): ReactElement => {
	const client = useDomainClient();
	const meters = useMeterList(client, ACTIVE_METERS);
	const current = meters.data?.data.find((meter) => meter.slug === value);
	const unlisted =
		value !== "" && meters.data !== undefined && current === undefined;
	return (
		<Field name="meter" invalid={error !== undefined}>
			<FieldLabel>Meter</FieldLabel>
			<MeterPicker
				name="meterSlug"
				value={current?.id ?? null}
				invalid={error !== undefined}
				disabled={disabled}
				onValueChange={(meter) => onChange(meter?.slug ?? "")}
			/>
			{unlisted ? (
				<FieldDescription>
					Uses <span translate="no">{value}</span>, a meter that is no longer
					active.
				</FieldDescription>
			) : null}
			<FieldError match={error !== undefined}>{error}</FieldError>
		</Field>
	);
};

const GithubRepositoryField = ({
	owner,
	repository,
	error,
	disabled,
	onChange,
}: {
	owner: string;
	repository: string;
	error: string | undefined;
	disabled: boolean;
	onChange: (patch: { owner: string; repository: string }) => void;
}): ReactElement => {
	const client = useDomainClient();
	const repositories = useGithubRepositories(client);
	const { value, note, seat } = repositoryFieldState({
		owner,
		repository,
		rows: repositories.data?.data,
		failed: repositories.error !== null,
	});
	return (
		<Field name="repository" invalid={error !== undefined}>
			<FieldLabel>{BENEFIT_FIELDS.repository.label}</FieldLabel>
			<GithubRepositoryPicker
				name="repository"
				value={value}
				invalid={error !== undefined}
				disabled={disabled}
				onValueChange={(key) => onChange(splitRepositoryKey(key))}
			/>
			{note?.kind === "unlisted" ? (
				<FieldDescription>
					Uses <span translate="no">{note.key}</span>, a repository the GitHub
					credential can no longer administer.
				</FieldDescription>
			) : null}
			{note?.kind === "stored" ? (
				<FieldDescription>
					Uses <span translate="no">{note.key}</span>.
				</FieldDescription>
			) : null}
			{seat === null ? null : <FieldDescription>{seat}</FieldDescription>}
			<FieldError match={error !== undefined}>{error}</FieldError>
		</Field>
	);
};

const PropertyFields = ({
	values,
	errors,
	disabled,
	onChange,
	onSubmit,
}: {
	values: BenefitFormValues;
	errors: BenefitFormErrors;
	disabled: boolean;
	onChange: Patch;
	onSubmit: () => void;
}): ReactElement | null => {
	const visible = visibleFields(values.type);
	if (visible.size === 0) return null;
	const box = (
		field: BenefitField,
		options: { mono?: boolean; numeric?: boolean; placeholder?: string } = {},
	): ReactElement => (
		<TextBox
			name={field}
			label={FORM_LABELS[field] ?? BENEFIT_FIELDS[field].label}
			value={values[field]}
			error={errors[field]}
			disabled={disabled}
			{...options}
			onChange={(text) => {
				const patch: Partial<BenefitFormValues> = {};
				patch[field] = text;
				onChange(patch);
			}}
		/>
	);
	return (
		<div className="customer-sheet__section">
			<h3 className="customer-sheet__section-title">Properties</h3>
			<div className="customer-sheet__grid">
				{visible.has("note") ? (
					<LongText
						name="note"
						label={BENEFIT_FIELDS.note.label}
						value={values.note}
						error={errors.note}
						disabled={disabled}
						onChange={(note) => onChange({ note })}
						onSubmit={onSubmit}
					/>
				) : null}
				{visible.has("meterSlug") ? (
					<CreditsMeterField
						value={values.meterSlug}
						error={errors.meterSlug}
						disabled={disabled}
						onChange={(meterSlug) => onChange({ meterSlug })}
					/>
				) : null}
				{visible.has("units") ? box("units", { numeric: true }) : null}
				{visible.has("prefix")
					? box("prefix", { mono: true, placeholder: "PRO" })
					: null}
				{visible.has("limitActivations")
					? box("limitActivations", { numeric: true, placeholder: "Unlimited" })
					: null}
				{visible.has("expiresDays")
					? box("expiresDays", { numeric: true, placeholder: "Never" })
					: null}
				{visible.has("flag")
					? box("flag", { mono: true, placeholder: "advanced-reports" })
					: null}
				{visible.has("guildId") ? box("guildId", { mono: true }) : null}
				{visible.has("roleId")
					? box("roleId", { mono: true, placeholder: "None" })
					: null}
				{visible.has("repository") ? (
					<GithubRepositoryField
						owner={values.owner}
						repository={values.repository}
						error={errors.repository ?? errors.owner}
						disabled={disabled}
						onChange={onChange}
					/>
				) : null}
				{visible.has("permission") ? (
					<Field name="permission" invalid={errors.permission !== undefined}>
						<FieldLabel>{BENEFIT_FIELDS.permission.label}</FieldLabel>
						<Select
							items={PERMISSION_ITEMS}
							value={
								values.permission === "" ? NO_PERMISSION : values.permission
							}
							disabled={disabled}
							onValueChange={(next: unknown) => {
								if (typeof next !== "string") return;
								onChange({ permission: next === NO_PERMISSION ? "" : next });
							}}
						>
							<SelectTrigger aria-label={BENEFIT_FIELDS.permission.label}>
								<SelectValue />
							</SelectTrigger>
							<SelectContent>
								{Object.entries(PERMISSION_ITEMS).map(([value, label]) => (
									<SelectItem key={value} value={value}>
										{label}
									</SelectItem>
								))}
							</SelectContent>
						</Select>
						<FieldError match={errors.permission !== undefined}>
							{errors.permission}
						</FieldError>
					</Field>
				) : null}
				{visible.has("channelId") ? box("channelId", { mono: true }) : null}
				{visible.has("limitKey")
					? box("limitKey", { mono: true, placeholder: "seats" })
					: null}
				{visible.has("limitValue")
					? box("limitValue", { numeric: true, placeholder: "5" })
					: null}
			</div>
		</div>
	);
};

const MetadataSection = ({
	values,
	errors,
	disabled,
	onChange,
}: {
	values: BenefitFormValues;
	errors: BenefitFormErrors;
	disabled: boolean;
	onChange: Patch;
}): ReactElement => (
	<div className="customer-sheet__section">
		<h3 className="customer-sheet__section-title">Metadata</h3>
		<MetadataEditor
			rows={values.metadata}
			errors={errors}
			disabled={disabled}
			onMetadata={(metadata) => onChange({ metadata })}
		/>
	</div>
);

const FormError = ({
	message,
}: {
	message: string | undefined;
}): ReactElement | null =>
	message === undefined ? null : (
		<Field name="form" invalid>
			<FieldError match>{message}</FieldError>
		</Field>
	);

export const BenefitCreateSheet = ({
	open,
	onOpenChange,
}: {
	open: boolean;
	onOpenChange: (open: boolean) => void;
}): ReactElement => {
	const client = useDomainClient();
	const navigate = useNavigate();
	const create = useCreateBenefit(client, open ? "inline" : "toast");
	const [values, setValues] = useState<BenefitFormValues>(emptyBenefitForm);
	const [errors, setErrors] = useState<BenefitFormErrors>({});
	const [discarding, setDiscarding] = useState(false);
	const [body, focusInvalid] = useInvalidFocus(FIELD_ORDER);
	const { reset } = create;
	useResetOnOpen(open, create);

	const pending = create.isPending;
	const slugRefusal = benefitSlugRefusal(create.error);

	const change: Patch = (patch) =>
		setValues((current) => ({ ...current, ...patch }));

	const submit = (): void => {
		if (pending) return;
		const verdict = validateBenefitCreate(values);
		if (verdict.state === "invalid") {
			setErrors(verdict.errors);
			focusInvalid(verdict.errors, values.metadata);
			return;
		}
		setErrors({});
		create.mutate(verdict.input, {
			onSuccess: (detail) => {
				toast.success({
					title: "Benefit created",
					description: detail.benefit.name,
				});
				setValues(emptyBenefitForm());
				onOpenChange(false);
				void navigate({
					to: "/benefits/$id",
					params: { id: detail.benefit.id },
				});
			},
		});
	};

	const discard = (): void => {
		setDiscarding(false);
		setValues(emptyBenefitForm());
		setErrors({});
		onOpenChange(false);
	};

	const close = (next: boolean): void => {
		if (next || pending) {
			onOpenChange(next);
			return;
		}
		if (createFormDirty(values)) {
			setDiscarding(true);
			return;
		}
		setErrors({});
		onOpenChange(false);
	};

	return (
		<Sheet open={open} onOpenChange={close}>
			<SheetContent side="right" className="customer-sheet">
				<SheetHeader>
					<SheetTitle>Create benefit</SheetTitle>
					<SheetDescription>
						Creates a benefit that products can include. Its type and slug can't
						change later.
					</SheetDescription>
				</SheetHeader>
				<div className="customer-sheet__body" ref={body}>
					<div className="customer-sheet__section">
						<h3 className="customer-sheet__section-title">Benefit</h3>
						<div className="customer-sheet__grid">
							<Field name="type">
								<FieldLabel>Type</FieldLabel>
								<Select
									items={BENEFIT_TYPE_LABELS}
									value={values.type}
									disabled={pending}
									onValueChange={(next: unknown) => {
										const type = benefitTypeSchema.safeParse(next);
										if (type.success) change({ type: type.data });
									}}
								>
									<SelectTrigger aria-label="Type">
										<SelectValue />
									</SelectTrigger>
									<SelectContent>
										{benefitTypeSchema.options.map((type) => (
											<SelectItem key={type} value={type}>
												<span className="price-sheet__option">
													<span>{BENEFIT_TYPE_LABELS[type]}</span>
													<span className="price-sheet__option-hint">
														{BENEFIT_TYPE_HINTS[type]}
													</span>
												</span>
											</SelectItem>
										))}
									</SelectContent>
								</Select>
								<FieldDescription>
									{BENEFIT_TYPE_HINTS[values.type]}
								</FieldDescription>
							</Field>
							<TextBox
								name="name"
								label="Name"
								value={values.name}
								error={errors.name}
								disabled={pending}
								onChange={(name) => {
									if (slugRefusal !== undefined && !values.slugEdited) reset();
									setValues((current) => withBenefitName(current, name));
								}}
							/>
							<TextBox
								name="slug"
								label="Slug"
								mono
								description="Follows the name until edited."
								value={values.slug}
								error={errors.slug ?? slugRefusal}
								disabled={pending}
								onChange={(slug) => {
									if (slugRefusal !== undefined) reset();
									setValues((current) => withBenefitSlug(current, slug));
								}}
							/>
							<LongText
								name="description"
								label="Description"
								value={values.description}
								error={errors.description}
								disabled={pending}
								onChange={(description) => change({ description })}
								onSubmit={submit}
							/>
						</div>
					</div>
					<PropertyFields
						values={values}
						errors={errors}
						disabled={pending}
						onChange={change}
						onSubmit={submit}
					/>
					<MetadataSection
						values={values}
						errors={errors}
						disabled={pending}
						onChange={change}
					/>
					<FormError message={errors.form} />
					<SheetError error={slugRefusal === undefined ? create.error : null} />
				</div>
				<SheetFooter>
					<SheetClose render={<Button variant="outline" size="sm" />}>
						Cancel
					</SheetClose>
					<Button size="sm" pending={pending} onClick={submit}>
						Create benefit
					</Button>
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

export const BenefitEditSheet = ({
	benefit,
	open,
	onOpenChange,
}: {
	benefit: Benefit;
	open: boolean;
	onOpenChange: (open: boolean) => void;
}): ReactElement => {
	const client = useDomainClient();
	const update = useUpdateBenefit(
		client,
		benefit.id,
		open ? "inline" : "toast",
	);
	const [form, setForm] = useState<BenefitEditForm>(() =>
		benefitEditForm(benefit),
	);
	const [errors, setErrors] = useState<BenefitFormErrors>({});
	const [discarding, setDiscarding] = useState(false);
	const [seeded, setSeeded] = useState(open);
	const [body, focusInvalid] = useInvalidFocus(FIELD_ORDER);
	useResetOnOpen(open, update);

	if (seeded !== open) {
		setSeeded(open);
		if (open && !update.isPending) {
			setForm(benefitEditForm(benefit));
			setErrors({});
		}
	}

	const pending = update.isPending;
	const { values } = form;

	const change: Patch = (patch) =>
		setForm((current) => ({
			...current,
			values: { ...current.values, ...patch },
		}));

	const submit = (): void => {
		if (pending) return;
		const verdict = benefitUpdatePatch(form);
		if (verdict.state === "invalid") {
			setErrors(verdict.errors);
			focusInvalid(verdict.errors, values.metadata);
			return;
		}
		setErrors({});
		if (verdict.state === "unchanged") {
			onOpenChange(false);
			return;
		}
		update.mutate(verdict.input, {
			onSuccess: (detail) => {
				toast.success({
					title: "Benefit updated",
					description: detail.benefit.name,
				});
				onOpenChange(false);
			},
		});
	};

	const discard = (): void => {
		setDiscarding(false);
		setForm(benefitEditForm(benefit));
		setErrors({});
		onOpenChange(false);
	};

	const close = (next: boolean): void => {
		if (next || pending) {
			onOpenChange(next);
			return;
		}
		if (editFormDirty(form)) {
			setDiscarding(true);
			return;
		}
		setErrors({});
		onOpenChange(false);
	};

	return (
		<Sheet open={open} onOpenChange={close}>
			<SheetContent side="right" className="customer-sheet">
				<SheetHeader>
					<SheetTitle>Edit benefit</SheetTitle>
					<SheetDescription>
						The type and slug stay as created.
					</SheetDescription>
				</SheetHeader>
				<div className="customer-sheet__body" ref={body}>
					<div className="customer-sheet__section">
						<h3 className="customer-sheet__section-title">Benefit</h3>
						<div className="customer-sheet__grid">
							<TextBox
								name="type"
								label="Type"
								value={BENEFIT_TYPE_LABELS[benefit.type]}
								disabled={pending}
								readOnly
							/>
							<TextBox
								name="slug"
								label="Slug"
								mono
								value={benefit.slug}
								disabled={pending}
								readOnly
							/>
							<TextBox
								name="name"
								label="Name"
								value={values.name}
								error={errors.name}
								disabled={pending}
								onChange={(name) => change({ name })}
							/>
							<LongText
								name="description"
								label="Description"
								value={values.description}
								error={errors.description}
								disabled={pending}
								onChange={(description) => change({ description })}
								onSubmit={submit}
							/>
						</div>
					</div>
					<PropertyFields
						values={values}
						errors={errors}
						disabled={pending}
						onChange={change}
						onSubmit={submit}
					/>
					<MetadataSection
						values={values}
						errors={errors}
						disabled={pending}
						onChange={change}
					/>
					<FormError message={errors.form} />
					<SheetError error={update.error} />
				</div>
				<SheetFooter>
					<SheetClose render={<Button variant="outline" size="sm" />}>
						Cancel
					</SheetClose>
					<Button size="sm" pending={pending} onClick={submit}>
						Save benefit
					</Button>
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

const PICK_PRODUCT = "Pick a product.";

export const BenefitAttachProductSheet = ({
	benefit,
	attached,
	open,
	onOpenChange,
}: {
	benefit: Pick<Benefit, "id" | "name">;
	attached: readonly string[];
	open: boolean;
	onOpenChange: (open: boolean) => void;
}): ReactElement => {
	const client = useDomainClient();
	const attach = useAttachBenefitProduct(client, open ? "inline" : "toast");
	const [productId, setProductId] = useState<string | null>(null);
	const [error, setError] = useState<string | undefined>(undefined);
	const [discarding, setDiscarding] = useState(false);
	const body = useRef<HTMLDivElement>(null);
	useResetOnOpen(open, attach);

	const pending = attach.isPending;

	const clear = (): void => {
		setProductId(null);
		setError(undefined);
	};

	const submit = (): void => {
		if (pending) return;
		if (productId === null) {
			setError(PICK_PRODUCT);
			body.current?.querySelector<HTMLElement>('[name="product"]')?.focus();
			return;
		}
		setError(undefined);
		attach.mutate(
			{ benefitId: benefit.id, productId },
			{
				onSuccess: (detail) => {
					const product = detail.products.find((row) => row.id === productId);
					toast.success({
						title: "Benefit attached",
						description:
							product === undefined
								? benefit.name
								: `${benefit.name} · ${product.name}`,
					});
					clear();
					onOpenChange(false);
				},
			},
		);
	};

	const discard = (): void => {
		setDiscarding(false);
		clear();
		onOpenChange(false);
	};

	const close = (next: boolean): void => {
		if (next || pending) {
			onOpenChange(next);
			return;
		}
		if (productId !== null) {
			setDiscarding(true);
			return;
		}
		clear();
		onOpenChange(false);
	};

	return (
		<Sheet open={open} onOpenChange={close}>
			<SheetContent side="right" className="customer-sheet">
				<SheetHeader>
					<SheetTitle>Attach to product</SheetTitle>
					<SheetDescription>
						{`Customers who buy the chosen product receive ${benefit.name}.`}
					</SheetDescription>
				</SheetHeader>
				<div className="customer-sheet__body" ref={body}>
					<div className="customer-sheet__section">
						<Field name="product" invalid={error !== undefined}>
							<FieldLabel>Product</FieldLabel>
							<ProductPicker
								name="product"
								exclude={{
									ids: attached,
									none: "Every matching product already includes this benefit.",
								}}
								value={productId === null ? [] : [productId]}
								invalid={error !== undefined}
								disabled={pending}
								onValueChange={(ids) => {
									setProductId(ids.at(-1) ?? null);
									setError(undefined);
								}}
							/>
							<FieldError match={error !== undefined}>{error}</FieldError>
						</Field>
					</div>
					<SheetError error={attach.error} />
				</div>
				<SheetFooter>
					<SheetClose render={<Button variant="outline" size="sm" />}>
						Cancel
					</SheetClose>
					<Button size="sm" pending={pending} onClick={submit}>
						Attach benefit
					</Button>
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

export const BenefitDeleteDialog = ({
	benefit,
	open,
	onOpenChange,
	onDeleted,
}: {
	benefit: Pick<Benefit, "id" | "name" | "slug">;
	open: boolean;
	onOpenChange: (open: boolean) => void;
	onDeleted: () => void;
}): ReactElement => {
	const client = useDomainClient();
	const remove = useDeleteBenefit(client);

	const submit = (): void => {
		remove.mutate(benefit.id, {
			onSuccess: () => {
				toast.success({ title: "Benefit deleted", description: benefit.name });
				onOpenChange(false);
				onDeleted();
			},
		});
	};

	return (
		<ConfirmDeleteDialog
			open={open}
			onOpenChange={onOpenChange}
			title="Delete this benefit?"
			description={`Deleting ${benefit.name} removes it from every list except Deleted. This can't be undone.`}
			target={benefit.slug}
			action="Delete benefit"
			pending={remove.isPending}
			onDelete={submit}
		/>
	);
};
