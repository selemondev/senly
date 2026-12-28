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
	Dialog,
	DialogClose,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "@senly/ui/react/dialog";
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
	phoneNetworks,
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
import { WriteForm } from "../../components/write-form";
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

type CreateValues = {
	testClock: boolean;
	customerId: string | null;
	network: string;
	phone: string;
};

type CreateErrors = {
	customer?: string;
	network?: string;
	phone?: string;
};

const validateCreate = (
	values: CreateValues,
	network: ReturnType<typeof phoneNetworks>[number] | undefined,
):
	| { state: "invalid"; errors: CreateErrors }
	| { state: "ready"; input: PaymentMethodCreateInput } => {
	const errors: CreateErrors = {};
	if (values.customerId === null) errors.customer = PICK_CUSTOMER;
	if (network === undefined)
		return { state: "invalid", errors: { network: "Choose a network" } };
	const parsed = paymentMethodCreateInputSchema.safeParse({
		customer_id: values.customerId,
		phone_number: values.phone.trim(),
		type: "mobile_money",
		provider: network.provider,
		network: network.slug,
	});
	if (parsed.success) return { state: "ready", input: parsed.data };
	for (const issue of parsed.error.issues) {
		if (issue.path[0] === "customer_id") errors.customer ??= PICK_CUSTOMER;
		if (issue.path[0] === "network") errors.network = asSentence(issue.message);
		if (issue.path[0] === "phone_number")
			errors.phone = asSentence(issue.message);
	}
	return { state: "invalid", errors };
};

const CustomerField = ({
	value,
	error,
	disabled,
	onChange,
}: {
	value: string | null;
	error: string | undefined;
	disabled: boolean;
	onChange: (id: string | null, testClock: boolean) => void;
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
			onValueChange={(id, _label, customer) =>
				onChange(id, !!customer?.testClock)
			}
		/>
		<FieldError match={error !== undefined}>{error}</FieldError>
	</Field>
);

export const PaymentMethodCreateSheet = ({
	open,
	onOpenChange,
	customerId,
	testClock = false,
}: {
	open: boolean;
	onOpenChange: (open: boolean) => void;
	customerId?: string;
	testClock?: boolean;
}): ReactElement => {
	const client = useDomainClient();
	const navigate = useNavigate();
	const report = useProviderReport(client);
	const fresh = (): CreateValues => ({
		customerId: customerId ?? null,
		testClock,
		network: "",
		phone: "",
	});
	const [values, setValues] = useState<CreateValues>(fresh);
	const available =
		report.data &&
		!report.isError &&
		phoneNetworks(report.data).length +
			phoneNetworks(report.data, true).length >
			0;
	const networks = useMemo(
		() =>
			report.data === undefined || report.isError
				? []
				: phoneNetworks(report.data, values.testClock).map((network) => ({
						...network,
						key: JSON.stringify([network.provider, network.slug]),
						logo: networkLogo(network),
					})),
		[report.data, report.isError, values.testClock],
	);
	const selectedNetwork =
		values.network === ""
			? networks[0]
			: networks.find((network) => network.key === values.network);

	const create = useCreatePaymentMethod(client, open ? "inline" : "toast");
	const locked = customerId !== undefined;
	const dialog = useWriteDialog({
		open,
		onOpenChange,
		dirty:
			values.phone !== "" ||
			(values.network !== "" && values.network !== networks[0]?.key) ||
			(!locked && values.customerId !== null),
		values,
		check: (next) => verdictErrors(validateCreate(next, selectedNetwork), {}),
		noErrors: {},
		resetRequests: create.reset,
		seed: () => setValues(fresh()),
		clearForm: () => setValues(fresh()),
	});
	const { errors, setErrors, pending } = dialog;

	const [seededCustomer, setSeededCustomer] = useState(customerId);
	if (seededCustomer !== customerId) {
		setSeededCustomer(customerId);
		setValues(fresh());
	}

	const submit = (): void => {
		if (pending) return;
		const verdict = validateCreate(values, selectedNetwork);
		if (verdict.state === "invalid") {
			setErrors(verdict.errors);
			return;
		}
		setErrors({});
		if (!dialog.submitted()) return;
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

	const phoneRefusal = duplicatePhoneRefusal(create.error);
	const phoneError = errors.phone ?? phoneRefusal;

	return (
		<Sheet {...dialog.sheet}>
			<SheetContent side="right" className="customer-sheet">
				<SheetHeader>
					<SheetTitle>Add payment method</SheetTitle>
				</SheetHeader>
				{!available ? (
					<div className="customer-sheet__body">
						{report.isError ? (
							<SheetError error={report.error} />
						) : (
							<SheetDescription>
								{report.isPending
									? "Loading payment networks…"
									: "No active mobile money network accepts saved phone numbers."}
							</SheetDescription>
						)}
					</div>
				) : (
					<WriteForm submit={submit} explicit>
						<div className="customer-sheet__body">
							<div className="customer-sheet__section">
								<CustomerField
									value={values.customerId}
									error={errors.customer}
									disabled={pending || locked}
									onChange={(id, onClock) =>
										setValues((current) => ({
											...current,
											customerId: id,
											testClock: onClock,
											network: "",
										}))
									}
								/>
								{!networks.length ? (
									<SheetDescription role="status">
										{values.customerId
											? "No payment network accepts saved phone numbers for this customer."
											: "Select a test clock customer to see available networks."}
									</SheetDescription>
								) : (
									<>
										<Field
											name="network"
											invalid={errors.network !== undefined}
											required
										>
											<FieldLabel>Network</FieldLabel>
											<Select
												value={selectedNetwork?.key ?? null}
												disabled={pending}
												onValueChange={(next) => {
													if (next !== null) {
														setValues((current) => ({
															...current,
															network: next,
														}));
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
													{networks.map((network) => (
														<SelectItem key={network.key} value={network.key}>
															<NetworkOption
																name={network.name}
																logo={network.logo}
															/>
														</SelectItem>
													))}
												</SelectContent>
											</Select>
											<FieldError match={errors.network !== undefined}>
												{errors.network}
											</FieldError>
										</Field>
										<Field
											name="phone_number"
											invalid={phoneError !== undefined}
											required
										>
											<FieldLabel>Phone number</FieldLabel>
											<FieldControl
												type="tel"
												inputMode="tel"
												value={values.phone}
												placeholder="+14155550123"
												disabled={pending}
												autoComplete="off"
												spellCheck={false}
												translate="no"
												onChange={(event: ChangeEvent<HTMLInputElement>) => {
													const phone = normalizePhoneInput(event.target.value);
													if (phoneRefusal !== undefined)
														dialog.dismissFailure();
													setValues((current) => ({ ...current, phone }));
												}}
											/>
											{phoneError === undefined ? (
												<FieldDescription>
													Include the country code.
												</FieldDescription>
											) : null}
											<FieldError match={phoneError !== undefined}>
												{phoneError}
											</FieldError>
										</Field>
									</>
								)}
							</div>
							<SheetError
								error={phoneRefusal === undefined ? create.error : null}
							/>
						</div>
						<SheetFooter>
							<SheetClose render={<Button variant="outline" size="sm" />}>
								Cancel
							</SheetClose>
							<Button
								size="sm"
								pending={pending}
								type="submit"
								disabled={!networks.length}
							>
								Add payment method
							</Button>
						</SheetFooter>
					</WriteForm>
				)}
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

	const submit = (): void => {
		if (pending) return;
		if (customerId === null) {
			setError(PICK_CUSTOMER);
			return;
		}
		setError(undefined);
		if (!dialog.submitted()) return;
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
		<Dialog {...dialog.sheet}>
			<DialogContent className="domain-write">
				<DialogHeader>
					<DialogTitle>Attach to customer</DialogTitle>
					<DialogDescription>
						{`Attaches ${paymentMethod.phoneNumber} to the chosen customer.`}
					</DialogDescription>
				</DialogHeader>
				<WriteForm submit={submit} explicit>
					<div className="domain-write__body">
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
					<DialogFooter>
						<DialogClose render={<Button variant="outline" size="sm" />}>
							Cancel
						</DialogClose>
						<Button size="sm" pending={pending} type="submit">
							Attach payment method
						</Button>
					</DialogFooter>
				</WriteForm>
				<DiscardGuard {...dialog.discardGuard} />
			</DialogContent>
		</Dialog>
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
	const shown = metadataRows(paymentMethod.metadata).filter(
		(row) => row.key !== "network",
	);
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

	const submit = (): void => {
		if (pending) return;
		if (verdict.state === "invalid") {
			setErrors(verdict.errors);
			return;
		}
		if (verdict.state === "unchanged") {
			onOpenChange(false);
			return;
		}
		setErrors({});
		if (!dialog.submitted()) return;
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
						The phone number and provider stay unchanged.
					</SheetDescription>
				</SheetHeader>
				<WriteForm submit={submit} explicit>
					<div className="customer-sheet__body">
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
							type="submit"
						>
							Save payment method
						</Button>
					</SheetFooter>
				</WriteForm>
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
					<AlertDialogTitle>Detach payment method?</AlertDialogTitle>
					<AlertDialogDescription>
						{state === "default"
							? `${unlinked} The customer will have no default payment method.`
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
