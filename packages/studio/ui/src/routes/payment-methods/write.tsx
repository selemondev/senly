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
import {
	Field,
	FieldControl,
	FieldDescription,
	FieldError,
	FieldLabel,
} from "@senly/ui/react/field";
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
import { toast } from "@senly/ui/react/toast";
import { useNavigate } from "@tanstack/react-router";
import { useEffect, useMemo, useRef, useState } from "react";
import type { ChangeEvent, ReactElement, RefObject } from "react";

import {
	paymentMethodCreateInputSchema,
	paymentMethodUpdateInputSchema,
} from "../../../../src/lanes/domain/contract";
import type {
	PaymentMethodCreateInput,
	PaymentMethodDetail,
	PaymentMethodSummary,
	PaymentMethodUpdateInput,
} from "../../../../src/lanes/domain/contract";
import { CustomerSelect } from "../../components/catalog-pickers";
import { verdictErrors } from "../../components/field-errors";
import { NetworkLogo, networkLogo } from "../../components/network-logo";
import { SheetError } from "../../components/sheet-error";
import { useWriteDialog } from "../../components/use-write-dialog";
import { DomainLaneError } from "../../lib/domain-client";
import {
	useAttachPaymentMethod,
	useCreatePaymentMethod,
	useDeletePaymentMethod,
	useDetachPaymentMethod,
	useProviderReport,
	useUpdatePaymentMethod,
} from "../../lib/queries";
import { useDomainClient } from "../customers/client";
import {
	ConfirmDeleteDialog,
	DiscardGuard,
	MetadataEditor,
	normalizePhoneInput,
	useInvalidFocus,
} from "../customers/write";
import type { MetadataErrors } from "../customers/write";
import { metadataPatch, metadataRows } from "../customers/write-form";
import type { MetadataRow } from "../customers/write-form";

const PICK_CUSTOMER = "Choose a customer";

const asSentence = (message: string): string =>
	/[.!?]$/.test(message) ? message : `${message}.`;

const NetworkOption = ({
	name,
	logo,
}: {
	name: string;
	logo: ReturnType<typeof networkLogo>;
}): ReactElement => (
	<span className="network-option">
		{logo === null ? (
			<span className="network-option__blank" aria-hidden="true" />
		) : (
			<NetworkLogo logo={logo} />
		)}
		<span className="network-option__name">{name}</span>
	</span>
);

const duplicatePhoneRefusal = (error: Error | null): string | undefined =>
	error instanceof DomainLaneError &&
	error.code === "invalid_input" &&
	/phone number|identifier/i.test(error.message)
		? asSentence(error.message)
		: undefined;

type PaymentMethodKind = "mobile_money" | "stablecoin";

const METHOD_TYPE_ITEMS: Record<PaymentMethodKind, string> = {
	mobile_money: "Mobile money",
	stablecoin: "Stablecoin",
};

const isMethodKind = (value: unknown): value is PaymentMethodKind =>
	value === "mobile_money" || value === "stablecoin";

type CreateValues = {
	customerId: string | null;
	type: PaymentMethodKind;
	network: string;
	identifier: string;
};
type CreateErrors = {
	customer?: string;
	network?: string;
	identifier?: string;
};

const validateCreate = (
	values: CreateValues,
):
	| { state: "invalid"; errors: CreateErrors }
	| { state: "ready"; input: PaymentMethodCreateInput } => {
	const errors: CreateErrors = {};
	if (values.customerId === null) errors.customer = PICK_CUSTOMER;
	const network = values.network.trim();
	if (network === "") errors.network = "Choose or enter a payment network.";
	const identifier = values.identifier.trim();
	if (identifier === "") {
		errors.identifier =
			values.type === "mobile_money"
				? "Enter an E.164 phone number."
				: "Enter a wallet address or payer identifier.";
	}
	if (Object.keys(errors).length > 0) {
		return { state: "invalid", errors };
	}
	const payload =
		values.type === "mobile_money"
			? {
					customer_id: values.customerId ?? undefined,
					type: "mobile_money" as const,
					network,
					phone_number: identifier,
				}
			: {
					customer_id: values.customerId ?? undefined,
					type: "stablecoin" as const,
					network,
					payer_identifier: identifier,
				};
	const parsed = paymentMethodCreateInputSchema.safeParse(payload);
	if (parsed.success) {
		return { state: "ready", input: parsed.data };
	}
	for (const issue of parsed.error.issues) {
		if (issue.path[0] === "customer_id") errors.customer ??= issue.message;
		if (issue.path[0] === "network")
			errors.network ??= asSentence(issue.message);
		if (
			issue.path[0] === "phone_number" ||
			issue.path[0] === "payer_identifier"
		) {
			errors.identifier ??= asSentence(issue.message);
		}
	}
	return { state: "invalid", errors };
};

const IdentifierField = ({
	type,
	value,
	error,
	disabled,
	onChange,
}: {
	type: PaymentMethodKind;
	value: string;
	error: string | undefined;
	disabled: boolean;
	onChange: (value: string) => void;
}): ReactElement => (
	<Field name="identifier" invalid={error !== undefined} required>
		<FieldLabel>
			{type === "mobile_money" ? "Phone number" : "Payer address"}
		</FieldLabel>
		<FieldControl
			type={type === "mobile_money" ? "tel" : "text"}
			inputMode={type === "mobile_money" ? "tel" : "text"}
			value={value}
			placeholder={type === "mobile_money" ? "+14155552671" : "0x…"}
			disabled={disabled}
			autoComplete="off"
			spellCheck={false}
			translate="no"
			onChange={(event: ChangeEvent<HTMLInputElement>) =>
				onChange(
					type === "mobile_money"
						? normalizePhoneInput(event.target.value)
						: event.target.value,
				)
			}
		/>
		{error === undefined ? (
			<FieldDescription>
				{type === "mobile_money"
					? "International E.164 format, starting with +."
					: "Wallet address or network account identifier."}
			</FieldDescription>
		) : null}
		<FieldError match={error !== undefined}>{error}</FieldError>
	</Field>
);

const CustomerField = ({
	value,
	error,
	disabled,
	onChange,
}: {
	value: string | null;
	error: string | undefined;
	disabled: boolean;
	onChange: (id: string | null) => void;
}): ReactElement => (
	<Field name="customer" invalid={error !== undefined} required>
		<FieldLabel>Customer</FieldLabel>
		<CustomerSelect
			name="customer"
			label="Customer"
			placeholder="Search by name, email or phone"
			value={value}
			invalid={error !== undefined}
			disabled={disabled}
			onValueChange={onChange}
		/>
		<FieldError match={error !== undefined}>{error}</FieldError>
	</Field>
);

export const PaymentMethodCreateSheet = ({
	open,
	onOpenChange,
	customerId,
}: {
	open: boolean;
	onOpenChange: (open: boolean) => void;
	customerId?: string;
}): ReactElement => {
	const client = useDomainClient();
	const navigate = useNavigate();
	const report = useProviderReport(client);
	const networks = useMemo(
		() =>
			(report.data?.providers ?? []).flatMap((provider) =>
				provider.networks.map((network) => ({
					slug: network.slug,
					name: network.name,
					rail: network.rail,
					logo: networkLogo(network),
				})),
			),
		[report.data],
	);
	const create = useCreatePaymentMethod(client, open ? "inline" : "toast");
	const fresh = (): CreateValues => ({
		customerId: customerId ?? null,
		type: "mobile_money",
		network: "",
		identifier: "",
	});
	const [values, setValues] = useState<CreateValues>(fresh);
	const typedNetworks = networks.filter(
		(network) => network.rail === values.type,
	);
	const activeNetwork =
		typedNetworks.length === 0 ||
		typedNetworks.some((network) => network.slug === values.network)
			? values.network
			: (typedNetworks[0]?.slug ?? "");
	const selectedNetwork = typedNetworks.find(
		(network) => network.slug === activeNetwork,
	);
	const effectiveValues = { ...values, network: activeNetwork };
	const locked = customerId !== undefined;
	const dialog = useWriteDialog({
		open,
		onOpenChange,
		dirty: values.identifier !== "" || (!locked && values.customerId !== null),
		values: effectiveValues,
		check: (next) => verdictErrors(validateCreate(next), {}),
		noErrors: {},
		resetRequests: create.reset,
		seed: () => setValues(fresh()),
		clearForm: () => setValues(fresh()),
	});
	const { errors, setErrors, pending } = dialog;
	const body = useRef<HTMLDivElement>(null);

	const [seededCustomer, setSeededCustomer] = useState(customerId);
	if (seededCustomer !== customerId) {
		setSeededCustomer(customerId);
		setValues((current) => ({ ...current, customerId: customerId ?? null }));
	}

	const submit = (): void => {
		if (pending) return;
		const verdict = validateCreate(effectiveValues);
		if (verdict.state === "invalid") {
			setErrors(verdict.errors);
			const invalid =
				verdict.errors.customer !== undefined
					? "customer"
					: verdict.errors.network !== undefined
						? "network"
						: "identifier";
			body.current?.querySelector<HTMLElement>(`[name="${invalid}"]`)?.focus();
			return;
		}
		setErrors({});
		dialog.submitted();
		create.mutate(verdict.input, {
			onSuccess: (detail) => {
				const { paymentMethod } = detail;
				toast.success({
					title: "Payment method added",
					description: paymentMethod.phoneNumber,
				});
				dialog.succeeded(
					locked
						? undefined
						: () => {
								void navigate({
									to: "/payment-methods/$id",
									params: { id: paymentMethod.id },
								});
							},
				);
			},
			onError: () => dialog.failed(),
		});
	};

	const identifierRefusal = duplicatePhoneRefusal(create.error);

	return (
		<Sheet {...dialog.sheet}>
			<SheetContent side="right" className="customer-sheet">
				<SheetHeader>
					<SheetTitle>Add payment method</SheetTitle>
					<SheetDescription>
						Adds a payment method by type and network for the customer.
					</SheetDescription>
				</SheetHeader>
				<div className="customer-sheet__body" ref={body}>
					<div className="customer-sheet__section">
						<CustomerField
							value={values.customerId}
							error={errors.customer}
							disabled={pending || locked}
							onChange={(id) =>
								setValues((current) => ({ ...current, customerId: id }))
							}
						/>
						<Field name="type">
							<FieldLabel>Type</FieldLabel>
							<Select
								items={METHOD_TYPE_ITEMS}
								value={values.type}
								disabled={pending}
								onValueChange={(next) => {
									if (isMethodKind(next)) {
										setValues((current) => ({
											...current,
											type: next,
											network: "",
											identifier: "",
										}));
									}
								}}
							>
								<SelectTrigger aria-label="Payment method type">
									<SelectValue />
								</SelectTrigger>
								<SelectContent>
									<SelectItem value="mobile_money">Mobile money</SelectItem>
									<SelectItem value="stablecoin">Stablecoin</SelectItem>
								</SelectContent>
							</Select>
						</Field>
						<Field
							name="network"
							invalid={errors.network !== undefined}
							required
						>
							<FieldLabel>Network</FieldLabel>
							{typedNetworks.length > 0 ? (
								<Select
									value={activeNetwork}
									disabled={pending}
									onValueChange={(next) => {
										if (next !== null) {
											setValues((current) => ({ ...current, network: next }));
										}
									}}
								>
									<SelectTrigger aria-label="Payment network">
										<SelectValue>
											{selectedNetwork === undefined ? null : (
												<NetworkOption
													name={selectedNetwork.name}
													logo={selectedNetwork.logo}
												/>
											)}
										</SelectValue>
									</SelectTrigger>
									<SelectContent>
										{typedNetworks.map((network) => (
											<SelectItem key={network.slug} value={network.slug}>
												<NetworkOption
													name={network.name}
													logo={network.logo}
												/>
											</SelectItem>
										))}
									</SelectContent>
								</Select>
							) : (
								<FieldControl
									name="network"
									value={activeNetwork}
									placeholder="Network slug"
									disabled={pending}
									autoComplete="off"
									spellCheck={false}
									onChange={(event: ChangeEvent<HTMLInputElement>) =>
										setValues((current) => ({
											...current,
											network: event.target.value,
										}))
									}
								/>
							)}
							<FieldError match={errors.network !== undefined}>
								{errors.network}
							</FieldError>
						</Field>
						<IdentifierField
							type={values.type}
							value={values.identifier}
							error={errors.identifier ?? identifierRefusal}
							disabled={pending}
							onChange={(identifier) => {
								if (identifierRefusal !== undefined) dialog.dismissFailure();
								setValues((current) => ({ ...current, identifier }));
							}}
						/>
					</div>
					<SheetError
						error={identifierRefusal === undefined ? create.error : null}
					/>
				</div>
				<SheetFooter>
					<SheetClose render={<Button variant="outline" size="sm" />}>
						Cancel
					</SheetClose>
					<Button size="sm" pending={pending} onClick={submit}>
						Add payment method
					</Button>
				</SheetFooter>
				<DiscardGuard {...dialog.discardGuard} />
			</SheetContent>
		</Sheet>
	);
};

export const PaymentMethodAttachSheet = ({
	paymentMethod,
	open,
	onOpenChange,
}: {
	paymentMethod: PaymentMethodSummary;
	open: boolean;
	onOpenChange: (open: boolean) => void;
}): ReactElement => {
	const client = useDomainClient();
	const attach = useAttachPaymentMethod(
		client,
		paymentMethod.id,
		open ? "inline" : "toast",
	);
	const [customerId, setCustomerId] = useState<string | null>(null);
	const dialog = useWriteDialog({
		open,
		onOpenChange,
		dirty: customerId !== null,
		values: customerId,
		check: (next): string | undefined =>
			next === null ? PICK_CUSTOMER : undefined,
		noErrors: undefined,
		resetRequests: attach.reset,
		clearForm: () => setCustomerId(null),
	});
	const { errors: error, setErrors: setError, pending } = dialog;
	const body = useRef<HTMLDivElement>(null);

	const submit = (): void => {
		if (pending) return;
		if (customerId === null) {
			setError(PICK_CUSTOMER);
			body.current?.querySelector<HTMLElement>('[name="customer"]')?.focus();
			return;
		}
		setError(undefined);
		dialog.submitted();
		attach.mutate(
			{ customer_id: customerId },
			{
				onSuccess: (detail) => {
					const { phoneNumber, customerName } = detail.paymentMethod;
					toast.success({
						title: "Payment method attached",
						description:
							customerName === null
								? phoneNumber
								: `${phoneNumber} · ${customerName}`,
					});
					dialog.succeeded();
				},
				onError: () => dialog.failed(),
			},
		);
	};

	return (
		<Sheet {...dialog.sheet}>
			<SheetContent side="right" className="customer-sheet">
				<SheetHeader>
					<SheetTitle>Attach to customer</SheetTitle>
					<SheetDescription>
						{`Attaches ${paymentMethod.phoneNumber} to the chosen customer.`}
					</SheetDescription>
				</SheetHeader>
				<div className="customer-sheet__body" ref={body}>
					<div className="customer-sheet__section">
						<CustomerField
							value={customerId}
							error={error}
							disabled={pending}
							onChange={setCustomerId}
						/>
					</div>
					<SheetError error={attach.error} />
				</div>
				<SheetFooter>
					<SheetClose render={<Button variant="outline" size="sm" />}>
						Cancel
					</SheetClose>
					<Button size="sm" pending={pending} onClick={submit}>
						Attach payment method
					</Button>
				</SheetFooter>
				<DiscardGuard {...dialog.discardGuard} />
			</SheetContent>
		</Sheet>
	);
};

type MetadataForm = { shown: MetadataRow[]; values: MetadataRow[] };
type PaymentMethodMetadataSource = Pick<
	PaymentMethodDetail["paymentMethod"],
	"metadata"
>;

const metadataFormFor = (
	paymentMethod: PaymentMethodMetadataSource,
): MetadataForm => {
	const shown = metadataRows(paymentMethod.metadata);
	return { shown, values: shown };
};

const metadataVerdict = (
	form: MetadataForm,
):
	| { state: "invalid"; errors: MetadataErrors }
	| { state: "unchanged" }
	| { state: "ready"; input: PaymentMethodUpdateInput } => {
	const patch = metadataPatch(form.shown, form.values);
	if (patch.state === "invalid") {
		return { state: "invalid", errors: { metadataRows: patch.rows } };
	}
	if (patch.state === "unchanged") return { state: "unchanged" };
	const parsed = paymentMethodUpdateInputSchema.safeParse({
		metadata: patch.map,
	});
	if (!parsed.success) {
		return {
			state: "invalid",
			errors: {
				metadata: parsed.error.issues[0]?.message ?? "Check the metadata",
			},
		};
	}
	return { state: "ready", input: parsed.data };
};

export const PaymentMethodMetadataSheet = ({
	paymentMethod,
	open,
	onOpenChange,
}: {
	paymentMethod: PaymentMethodSummary & PaymentMethodMetadataSource;
	open: boolean;
	onOpenChange: (open: boolean) => void;
}): ReactElement => {
	const client = useDomainClient();
	const update = useUpdatePaymentMethod(
		client,
		paymentMethod.id,
		open ? "inline" : "toast",
	);
	const [form, setForm] = useState<MetadataForm>(() =>
		metadataFormFor(paymentMethod),
	);
	const verdict = metadataVerdict(form);
	const reseed = (): void => setForm(metadataFormFor(paymentMethod));
	const dialog = useWriteDialog({
		open,
		onOpenChange,
		dirty: verdict.state !== "unchanged",
		values: form,
		check: (next) => verdictErrors(metadataVerdict(next), {}),
		noErrors: {},
		resetRequests: update.reset,
		seed: reseed,
		clearForm: reseed,
	});
	const { errors, setErrors, pending } = dialog;
	const [body, focusInvalid] = useInvalidFocus([]);

	const submit = (): void => {
		if (pending) return;
		if (verdict.state === "invalid") {
			setErrors(verdict.errors);
			focusInvalid(verdict.errors, form.values);
			return;
		}
		if (verdict.state === "unchanged") {
			onOpenChange(false);
			return;
		}
		setErrors({});
		dialog.submitted();
		update.mutate(verdict.input, {
			onSuccess: (detail) => {
				toast.success({
					title: "Payment method updated",
					description: detail.paymentMethod.phoneNumber,
				});
				dialog.succeeded();
			},
			onError: () => dialog.failed(),
		});
	};

	return (
		<Sheet {...dialog.sheet}>
			<SheetContent side="right" className="customer-sheet">
				<SheetHeader>
					<SheetTitle>Edit metadata</SheetTitle>
					<SheetDescription>
						The phone number and provider stay as created.
					</SheetDescription>
				</SheetHeader>
				<div className="customer-sheet__body" ref={body}>
					<div className="customer-sheet__section">
						<h3 className="customer-sheet__section-title">Metadata</h3>
						<MetadataEditor
							rows={form.values}
							errors={errors}
							disabled={pending}
							onMetadata={(rows) =>
								setForm((current) => ({ ...current, values: rows }))
							}
							onErrors={setErrors}
						/>
					</div>
					<SheetError error={update.error} />
				</div>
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
						Save payment method
					</Button>
				</SheetFooter>
				<DiscardGuard {...dialog.discardGuard} />
			</SheetContent>
		</Sheet>
	);
};

export const PaymentMethodDeleteDialog = ({
	paymentMethod,
	open,
	onOpenChange,
	onDeleted,
}: {
	paymentMethod: PaymentMethodSummary;
	open: boolean;
	onOpenChange: (open: boolean) => void;
	onDeleted: () => void;
}): ReactElement => {
	const client = useDomainClient();
	const remove = useDeletePaymentMethod(client);

	const submit = (): void => {
		remove.mutate(paymentMethod.id, {
			onSuccess: () => {
				toast.success({
					title: "Payment method deleted",
					description: paymentMethod.phoneNumber,
				});
				onOpenChange(false);
				onDeleted();
			},
		});
	};

	return (
		<ConfirmDeleteDialog
			open={open}
			onOpenChange={onOpenChange}
			title="Delete this payment method?"
			description={`Deleting ${paymentMethod.phoneNumber} removes it from every list except Deleted. This can't be undone.`}
			target={paymentMethod.phoneNumber}
			action="Delete payment method"
			pending={remove.isPending}
			onDelete={submit}
		/>
	);
};

export const PaymentMethodDetachDialog = ({
	paymentMethod,
	landing,
	open,
	onOpenChange,
}: {
	paymentMethod: PaymentMethodSummary;
	landing: RefObject<HTMLElement | null>;
	open: boolean;
	onOpenChange: (open: boolean) => void;
}): ReactElement => {
	const client = useDomainClient();
	const detach = useDetachPaymentMethod(client, paymentMethod.id);
	const moved = useRef(false);
	const cancel = useRef<HTMLButtonElement>(null);

	useEffect(() => {
		if (open) moved.current = false;
	}, [open]);

	const { phoneNumber, customerName, state } = paymentMethod;
	const from = customerName === null ? "its customer" : customerName;
	const unlinked = `${phoneNumber} is unlinked from ${from} and can be attached again later.`;

	const submit = (): void => {
		detach.mutate(undefined, {
			onSuccess: () => {
				toast.success({
					title: "Payment method detached",
					description:
						customerName === null
							? phoneNumber
							: `${phoneNumber} · ${customerName}`,
				});
				moved.current = true;
				onOpenChange(false);
			},
		});
	};

	return (
		<AlertDialog open={open} onOpenChange={onOpenChange}>
			<AlertDialogContent
				className="domain-write"
				initialFocus={cancel}
				finalFocus={() => (moved.current ? landing.current : true)}
			>
				<AlertDialogHeader>
					<AlertDialogTitle>Detach this payment method?</AlertDialogTitle>
					<AlertDialogDescription>
						{state === "default"
							? `${unlinked} The customer is left with no default payment method.`
							: unlinked}
					</AlertDialogDescription>
				</AlertDialogHeader>
				<AlertDialogFooter>
					<AlertDialogClose
						ref={cancel}
						render={<Button variant="outline" size="sm" />}
					>
						Cancel
					</AlertDialogClose>
					<Button
						variant="destructive"
						size="sm"
						pending={detach.isPending}
						onClick={submit}
					>
						Detach payment method
					</Button>
				</AlertDialogFooter>
			</AlertDialogContent>
		</AlertDialog>
	);
};
