import { MAX_CHECKOUT_SESSION_LINE_ITEMS } from "@senly/core/schemas";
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
import { useCopy } from "@senly/ui/react/copy-button";
import {
	Field,
	FieldControl,
	FieldDescription,
	FieldError,
	FieldLabel,
} from "@senly/ui/react/field";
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
import { Plus, X } from "lucide-react";
import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import type { ChangeEvent, ReactElement, RefObject } from "react";

import type { CheckoutSessionSummary } from "../../../../src/lanes/domain/contract";
import {
	CustomerSelect,
	LinePricePicker,
} from "../../components/catalog-pickers";
import { verdictErrors } from "../../components/field-errors";
import { SheetError } from "../../components/sheet-error";
import { useWriteDialog } from "../../components/use-write-dialog";
import { WriteForm } from "../../components/write-form";
import { isStaleCheckoutSessionWrite } from "../../lib/domain-errors";
import {
	useCreateCheckoutSession,
	useExpireCheckoutSession,
} from "../../lib/queries";
import { useDomainClient } from "../customers/client";
import { DiscardGuard } from "../customers/write";
import { StepperField } from "../invoices/write";
import {
	checkoutCreateDirty,
	emptyCheckoutForm,
	removeFocusIndex,
	validateCheckoutCreate,
	withLineAdded,
	withLineRemoved,
} from "./write-form";
import type { CheckoutFormValues, CheckoutLineValues } from "./write-form";

const TextField = ({
	name,
	label,
	value,
	error,
	hint,
	placeholder,
	disabled,
	required = false,
	onChange,
}: {
	name: string;
	label: string;
	value: string;
	error: string | undefined;
	hint?: string;
	placeholder?: string;
	disabled: boolean;
	required?: boolean;
	onChange: (value: string) => void;
}): ReactElement => (
	<Field name={name} invalid={error !== undefined} required={required}>
		<FieldLabel>{label}</FieldLabel>
		<FieldControl
			value={value}
			placeholder={placeholder}
			disabled={disabled}
			autoComplete="off"
			spellCheck={false}
			translate="no"
			onChange={(event: ChangeEvent<HTMLInputElement>) =>
				onChange(event.target.value)
			}
		/>
		{hint === undefined || error !== undefined ? null : (
			<FieldDescription>{hint}</FieldDescription>
		)}
		<FieldError match={error !== undefined}>{error}</FieldError>
	</Field>
);

export const CheckoutSessionCreateSheet = ({
	open,
	onOpenChange,
}: {
	open: boolean;
	onOpenChange: (open: boolean) => void;
}): ReactElement => {
	const client = useDomainClient();
	const navigate = useNavigate();
	const create = useCreateCheckoutSession(client, open ? "inline" : "toast");
	const copy = useCopy();
	const [values, setValues] = useState<CheckoutFormValues>(emptyCheckoutForm);
	const dialog = useWriteDialog({
		open,
		onOpenChange,
		dirty: checkoutCreateDirty(values),
		values,
		check: (next) => verdictErrors(validateCheckoutCreate(next), {}),
		noErrors: {},
		resetRequests: create.reset,
		clearForm: () => setValues(emptyCheckoutForm()),
	});
	const { errors, setErrors, pending } = dialog;
	const body = useRef<HTMLDivElement>(null);
	const addLine = useRef<HTMLButtonElement>(null);
	const linesTitle = useId();
	const focusAfterChange = useRef<number | "add" | "price" | null>(null);
	useLayoutEffect(() => {
		const target = focusAfterChange.current;
		if (target === null) return;
		focusAfterChange.current = null;
		if (target === "price") {
			body.current
				?.querySelectorAll<HTMLInputElement>(
					'.checkout-sheet__line [data-slot="combobox-input"]',
				)
				[values.lines.length - 1]?.focus();
			return;
		}
		const button =
			target === "add"
				? addLine.current
				: body.current?.querySelectorAll<HTMLButtonElement>(
						"[data-line-remove]",
					)[target];
		button?.focus();
	}, [values.lines]);

	const change = (
		next: (current: CheckoutFormValues) => CheckoutFormValues,
	): void => {
		setValues(next);
		dialog.edited();
	};
	const changeLine = (
		id: string,
		patch: Partial<Omit<CheckoutLineValues, "id">>,
	): void =>
		change((current) => ({
			...current,
			lines: current.lines.map((line) =>
				line.id === id ? { ...line, ...patch } : line,
			),
		}));
	const removeLine = (id: string, index: number): void => {
		focusAfterChange.current =
			removeFocusIndex(values.lines.length - 1, index) ?? "add";
		change((current) => withLineRemoved(current, id));
		setErrors((current) =>
			current.lines === undefined
				? current
				: {
						...current,
						lines: current.lines.filter((_, at) => at !== index),
					},
		);
	};

	const submit = (): void => {
		if (pending) return;
		const verdict = validateCheckoutCreate(values);
		if (verdict.state === "invalid") {
			setErrors(verdict.errors);
			return;
		}
		setErrors({});
		if (!dialog.submitted()) return;
		create.mutate(
			{ ...verdict.input, idempotencyKey: dialog.idempotencyKey },
			{
				onSuccess: (session: CheckoutSessionSummary) => {
					const { linkUrl } = session;
					toast.success({
						title: "Checkout session created",
						description: session.id,
						action:
							linkUrl === null
								? undefined
								: {
										label: "Copy link",
										onClick: () =>
											copy({ text: linkUrl, subject: "checkout link" }),
									},
					});
					dialog.succeeded(() => {
						void navigate({
							to: "/checkout-sessions/$id",
							params: { id: session.id },
						});
					});
				},
				onError: () => dialog.failed(),
			},
		);
	};

	const onlyLine = values.lines.length === 1;
	const picked = values.lines.filter((line) => line.priceId !== null);

	return (
		<Sheet {...dialog.sheet}>
			<SheetContent side="right" className="customer-sheet">
				<SheetHeader>
					<SheetTitle>Create checkout session</SheetTitle>
					<SheetDescription>
						Creates a one-time payment session for a customer.
					</SheetDescription>
				</SheetHeader>
				<WriteForm submit={submit} explicit>
					<div className="customer-sheet__body" ref={body}>
						<div className="customer-sheet__section">
							<Field
								name="customer"
								invalid={errors.customer !== undefined}
								required
							>
								<FieldLabel>Customer</FieldLabel>
								<CustomerSelect
									name="customer"
									label="Customer"
									placeholder="Search by name, email or phone"
									value={values.customerId}
									invalid={errors.customer !== undefined}
									disabled={pending}
									onValueChange={(customerId) =>
										change((current) => ({ ...current, customerId }))
									}
								/>
								<FieldError match={errors.customer !== undefined}>
									{errors.customer}
								</FieldError>
							</Field>
						</div>
						<div
							className="customer-sheet__section"
							role="group"
							aria-labelledby={linesTitle}
						>
							<h3 id={linesTitle} className="customer-sheet__section-title">
								Line items
							</h3>
							{values.lines.map((line, index) => {
								const lineErrors = errors.lines?.[index];
								return (
									<div
										key={line.id}
										className="checkout-sheet__line"
										role="group"
										aria-label={`Line item ${index + 1}`}
									>
										<div className="checkout-sheet__line-head">
											<span className="checkout-sheet__line-title">
												{`Line item ${index + 1}`}
											</span>
											<Button
												variant="ghost"
												size="icon"
												aria-label={`Remove line item ${index + 1}`}
												data-line-remove
												disabled={pending || onlyLine}
												onClick={() => removeLine(line.id, index)}
											>
												<X aria-hidden="true" />
											</Button>
										</div>
										<Field
											name={`price-${index}`}
											invalid={lineErrors?.price !== undefined}
											required
										>
											<FieldLabel>Price</FieldLabel>
											<LinePricePicker
												name={`price-${index}`}
												priceType="ONE_TIME"
												currency={
													picked.find((item) => item.id !== line.id)
														?.currency ?? undefined
												}
												priceId={line.priceId}
												disabled={pending}
												onPick={(pick) =>
													changeLine(line.id, {
														priceId: pick?.price.id ?? null,
														currency: pick?.price.currency ?? null,
													})
												}
											/>
											<FieldError match={lineErrors?.price !== undefined}>
												{lineErrors?.price}
											</FieldError>
										</Field>
										<StepperField
											name={`quantity-${index}`}
											label="Quantity"
											required
											min={1}
											value={line.quantity}
											error={lineErrors?.quantity}
											disabled={pending}
											onChange={(quantity) => changeLine(line.id, { quantity })}
										/>
									</div>
								);
							})}
							<Button
								ref={addLine}
								variant="outline"
								size="sm"
								className="customer-sheet__meta-add"
								disabled={
									pending ||
									values.lines.length >= MAX_CHECKOUT_SESSION_LINE_ITEMS
								}
								onClick={() => {
									focusAfterChange.current = "price";
									change(withLineAdded);
								}}
							>
								<Plus aria-hidden="true" data-icon="inline-start" />
								Add line item
							</Button>
						</div>
						<div className="customer-sheet__section">
							<h3 className="customer-sheet__section-title">Links</h3>
							<div className="customer-sheet__grid">
								<TextField
									name="successPath"
									label="Success path"
									required
									value={values.successPath}
									error={errors.successPath}
									disabled={pending}
									onChange={(successPath) =>
										change((current) => ({ ...current, successPath }))
									}
								/>
								<TextField
									name="cancelPath"
									label="Cancel path"
									required
									value={values.cancelPath}
									error={errors.cancelPath}
									disabled={pending}
									onChange={(cancelPath) =>
										change((current) => ({ ...current, cancelPath }))
									}
								/>
								<TextField
									name="linkBaseUrl"
									label="Checkout link base URL (optional)"
									value={values.linkBaseUrl}
									error={errors.linkBaseUrl}
									hint="Leave empty for no shareable link."
									placeholder="https://shop.example.com"
									disabled={pending}
									onChange={(linkBaseUrl) =>
										change((current) => ({ ...current, linkBaseUrl }))
									}
								/>
							</div>
						</div>
						<SheetError error={create.error} />
					</div>
					<SheetFooter>
						<SheetClose render={<Button variant="outline" size="sm" />}>
							Cancel
						</SheetClose>
						<Button size="sm" pending={pending} type="submit">
							Create session
						</Button>
					</SheetFooter>
				</WriteForm>
				<DiscardGuard {...dialog.discardGuard} />
			</SheetContent>
		</Sheet>
	);
};

export const CheckoutSessionExpireDialog = ({
	session,
	landing,
	open,
	onOpenChange,
}: {
	session: CheckoutSessionSummary;
	landing: RefObject<HTMLElement | null>;
	open: boolean;
	onOpenChange: (open: boolean) => void;
}): ReactElement => {
	const client = useDomainClient();
	const expire = useExpireCheckoutSession(client, session.id);
	const moved = useRef(false);

	useEffect(() => {
		if (open) moved.current = false;
	}, [open]);

	const submit = (): void => {
		expire.mutate(undefined, {
			onSuccess: () => {
				toast.success({
					title: "Checkout session expired",
					description: session.id,
				});
				moved.current = true;
				onOpenChange(false);
			},
			onError: (error) => {
				if (!isStaleCheckoutSessionWrite(error)) return;
				moved.current = true;
				onOpenChange(false);
			},
		});
	};

	return (
		<AlertDialog open={open} onOpenChange={onOpenChange}>
			<AlertDialogContent
				className="domain-write"
				finalFocus={() => (moved.current ? landing.current : true)}
			>
				<AlertDialogHeader>
					<AlertDialogTitle>Expire session?</AlertDialogTitle>
					<AlertDialogDescription>
						The checkout link stops working. This can't be undone.
					</AlertDialogDescription>
				</AlertDialogHeader>
				<AlertDialogFooter>
					<AlertDialogClose render={<Button variant="outline" size="sm" />}>
						Cancel
					</AlertDialogClose>
					<Button
						variant="destructive"
						size="sm"
						pending={expire.isPending}
						onClick={submit}
					>
						Expire session
					</Button>
				</AlertDialogFooter>
			</AlertDialogContent>
		</AlertDialog>
	);
};
