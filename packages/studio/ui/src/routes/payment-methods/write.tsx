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
import { Field, FieldControl, FieldError, FieldLabel } from "@senly/ui/field";
import {
	InputGroup,
	InputGroupAddon,
	InputGroupInput,
	InputGroupText,
} from "@senly/ui/input-group";
import {
	Sheet,
	SheetClose,
	SheetContent,
	SheetDescription,
	SheetFooter,
	SheetHeader,
	SheetTitle,
} from "@senly/ui/sheet";
import { toast } from "@senly/ui/toast";
import { useNavigate } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import type { ChangeEvent, ReactElement, RefObject } from "react";

import {
	paymentMethodCreateInputSchema,
	paymentMethodUpdateInputSchema,
} from "../../../../src/lanes/domain/contract";
import type {
	PaymentMethodCreateInput,
	PaymentMethodSummary,
} from "../../../../src/lanes/domain/contract";
import { CustomerSelect } from "../../components/catalog-pickers";
import { SheetError } from "../../components/sheet-error";
import { useResetOnOpen } from "../../components/use-reset-on-open";
import { DomainLaneError } from "../../lib/domain-client";
import {
	useAttachPaymentMethod,
	useCreatePaymentMethod,
	useDeletePaymentMethod,
	useDetachPaymentMethod,
	useUpdatePaymentMethod,
} from "../../lib/queries";
import { useDomainClient } from "../customers/client";
import {
	ConfirmDeleteDialog,
	DiscardGuard,
	MetadataEditor,
	PHONE_PREFIX,
	phoneValue,
	useInvalidFocus,
} from "../customers/write";
import type { MetadataErrors } from "../customers/write";
import { metadataPatch, metadataRows } from "../customers/write-form";
import type { MetadataRow } from "../customers/write-form";

const PICK_CUSTOMER = "Pick a customer.";

const asSentence = (message: string): string =>
	/[.!?]$/.test(message) ? message : `${message}.`;

const duplicatePhoneRefusal = (error: Error | null): string | undefined =>
	error instanceof DomainLaneError &&
	error.code === "invalid_input" &&
	/phone number/i.test(error.message)
		? asSentence(error.message)
		: undefined;

type CreateValues = { customerId: string | null; phoneNumber: string };
type CreateErrors = { customer?: string; phone?: string };

const validateCreate = (
	values: CreateValues,
):
	| { state: "invalid"; errors: CreateErrors }
	| { state: "ready"; input: PaymentMethodCreateInput } => {
	const parsed = paymentMethodCreateInputSchema.safeParse({
		customer_id: values.customerId ?? undefined,
		phone_number: values.phoneNumber,
	});
	if (parsed.success) {
		return {
			state: "ready",
			input: {
				customer_id: parsed.data.customer_id,
				phone_number: parsed.data.phone_number,
			},
		};
	}
	const errors: CreateErrors =
		values.customerId === null ? { customer: PICK_CUSTOMER } : {};
	for (const issue of parsed.error.issues) {
		if (issue.path[0] === "customer_id") errors.customer ??= issue.message;
		if (issue.path[0] === "phone_number") {
			errors.phone ??= asSentence(issue.message);
		}
	}
	return { state: "invalid", errors };
};

const PhoneNumberField = ({
	value,
	error,
	disabled,
	onChange,
}: {
	value: string;
	error: string | undefined;
	disabled: boolean;
	onChange: (value: string) => void;
}): ReactElement => {
	const digits = value.startsWith(PHONE_PREFIX)
		? value.slice(PHONE_PREFIX.length)
		: value;
	return (
		<Field name="phone_number" invalid={error !== undefined}>
			<FieldLabel>Phone number</FieldLabel>
			<InputGroup>
				<FieldControl
					render={<InputGroupInput />}
					type="tel"
					inputMode="numeric"
					value={digits}
					placeholder="712345678"
					disabled={disabled}
					autoComplete="off"
					spellCheck={false}
					translate="no"
					onChange={(event: ChangeEvent<HTMLInputElement>) =>
						onChange(phoneValue(event.target.value))
					}
				/>
				<InputGroupAddon>
					<InputGroupText>{PHONE_PREFIX}</InputGroupText>
				</InputGroupAddon>
			</InputGroup>
			<FieldError match={error !== undefined}>{error}</FieldError>
		</Field>
	);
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
	onChange: (id: string | null) => void;
}): ReactElement => (
	<Field name="customer" invalid={error !== undefined}>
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
	const create = useCreatePaymentMethod(client, open ? "inline" : "toast");
	const fresh = (): CreateValues => ({
		customerId: customerId ?? null,
		phoneNumber: "",
	});
	const [values, setValues] = useState<CreateValues>(fresh);
	const [errors, setErrors] = useState<CreateErrors>({});
	const [discarding, setDiscarding] = useState(false);
	const body = useRef<HTMLDivElement>(null);
	const { reset } = create;
	useResetOnOpen(open, create);

	const [seededCustomer, setSeededCustomer] = useState(customerId);
	if (seededCustomer !== customerId) {
		setSeededCustomer(customerId);
		setValues((current) => ({ ...current, customerId: customerId ?? null }));
	}

	const pending = create.isPending;
	const locked = customerId !== undefined;
	const dirty =
		values.phoneNumber !== "" || (!locked && values.customerId !== null);

	const submit = (): void => {
		if (pending) return;
		const verdict = validateCreate(values);
		if (verdict.state === "invalid") {
			setErrors(verdict.errors);
			const invalid =
				verdict.errors.customer === undefined ? "phone_number" : "customer";
			body.current?.querySelector<HTMLElement>(`[name="${invalid}"]`)?.focus();
			return;
		}
		setErrors({});
		create.mutate(verdict.input, {
			onSuccess: (detail) => {
				const { paymentMethod } = detail;
				toast.success({
					title: "Payment method added",
					description: paymentMethod.phoneNumber,
				});
				setValues(fresh());
				onOpenChange(false);
				if (!locked) {
					void navigate({
						to: "/payment-methods/$id",
						params: { id: paymentMethod.id },
					});
				}
			},
		});
	};

	const phoneRefusal = duplicatePhoneRefusal(create.error);

	const discard = (): void => {
		setDiscarding(false);
		setValues(fresh());
		setErrors({});
		onOpenChange(false);
	};

	const close = (next: boolean): void => {
		if (next || pending) {
			onOpenChange(next);
			return;
		}
		if (dirty) {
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
					<SheetTitle>Add payment method</SheetTitle>
					<SheetDescription>
						Adds an M-Pesa number that the customer pays with.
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
						<PhoneNumberField
							value={values.phoneNumber}
							error={errors.phone ?? phoneRefusal}
							disabled={pending}
							onChange={(phoneNumber) => {
								if (phoneRefusal !== undefined) reset();
								setValues((current) => ({ ...current, phoneNumber }));
							}}
						/>
					</div>
					<SheetError
						error={phoneRefusal === undefined ? create.error : null}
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
				<DiscardGuard
					open={discarding}
					onOpenChange={setDiscarding}
					onDiscard={discard}
				/>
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
	const [error, setError] = useState<string | undefined>(undefined);
	const [discarding, setDiscarding] = useState(false);
	const body = useRef<HTMLDivElement>(null);
	useResetOnOpen(open, attach);

	const pending = attach.isPending;

	const clear = (): void => {
		setCustomerId(null);
		setError(undefined);
	};

	const submit = (): void => {
		if (pending) return;
		if (customerId === null) {
			setError(PICK_CUSTOMER);
			body.current?.querySelector<HTMLElement>('[name="customer"]')?.focus();
			return;
		}
		setError(undefined);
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
		if (customerId !== null) {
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
				<DiscardGuard
					open={discarding}
					onOpenChange={setDiscarding}
					onDiscard={discard}
				/>
			</SheetContent>
		</Sheet>
	);
};

type MetadataForm = { shown: MetadataRow[]; values: MetadataRow[] };

const metadataFormFor = (metadata: unknown): MetadataForm => {
	const shown = metadataRows(metadata);
	return { shown, values: shown };
};

export const PaymentMethodMetadataSheet = ({
	paymentMethod,
	open,
	onOpenChange,
}: {
	paymentMethod: PaymentMethodSummary & { metadata: unknown };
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
		metadataFormFor(paymentMethod.metadata),
	);
	const [errors, setErrors] = useState<MetadataErrors>({});
	const [discarding, setDiscarding] = useState(false);
	const [seeded, setSeeded] = useState(open);
	const [body, focusInvalid] = useInvalidFocus([]);
	useResetOnOpen(open, update);

	if (seeded !== open) {
		setSeeded(open);
		if (open && !update.isPending) {
			setForm(metadataFormFor(paymentMethod.metadata));
			setErrors({});
		}
	}

	const patch = metadataPatch(form.shown, form.values);

	const submit = (): void => {
		if (update.isPending) return;
		if (patch.state === "invalid") {
			const invalid = { metadataRows: patch.rows };
			setErrors(invalid);
			focusInvalid(invalid, form.values);
			return;
		}
		if (patch.state === "unchanged") {
			onOpenChange(false);
			return;
		}
		const parsed = paymentMethodUpdateInputSchema.safeParse({
			metadata: patch.map,
		});
		if (!parsed.success) {
			const invalid = {
				metadata: parsed.error.issues[0]?.message ?? "Check the metadata",
			};
			setErrors(invalid);
			focusInvalid(invalid, form.values);
			return;
		}
		setErrors({});
		update.mutate(parsed.data, {
			onSuccess: (detail) => {
				toast.success({
					title: "Payment method updated",
					description: detail.paymentMethod.phoneNumber,
				});
				onOpenChange(false);
			},
		});
	};

	const discard = (): void => {
		setDiscarding(false);
		setForm(metadataFormFor(paymentMethod.metadata));
		setErrors({});
		onOpenChange(false);
	};

	const close = (next: boolean): void => {
		if (next || update.isPending) {
			onOpenChange(next);
			return;
		}
		if (patch.state !== "unchanged") {
			setDiscarding(true);
			return;
		}
		onOpenChange(false);
	};

	return (
		<Sheet open={open} onOpenChange={close}>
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
							disabled={update.isPending}
							onMetadata={(rows) =>
								setForm((current) => ({ ...current, values: rows }))
							}
						/>
					</div>
					<SheetError error={update.error} />
				</div>
				<SheetFooter>
					<SheetClose render={<Button variant="outline" size="sm" />}>
						Cancel
					</SheetClose>
					<Button size="sm" pending={update.isPending} onClick={submit}>
						Save payment method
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
