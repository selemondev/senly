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
import {
	Field,
	FieldControl,
	FieldDescription,
	FieldError,
	FieldLabel,
} from "@senly/ui/field";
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
import { LoaderCircle, Plus, X } from "lucide-react";
import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import type { ChangeEvent, ReactElement, RefObject } from "react";

import type { CheckoutSessionSummary } from "../../../../src/lanes/domain/contract";
import {
	CustomerSelect,
	LinePricePicker,
} from "../../components/catalog-pickers";
import { isStaleCheckoutSessionWrite } from "../../lib/domain-errors";
import {
	useCreateCheckoutSession,
	useExpireCheckoutSession,
} from "../../lib/queries";
import { useDomainClient } from "../customers/client";
import { writeClipboard } from "../customers/copy";
import { DiscardGuard } from "../customers/write";
import { focusFirstInvalid, NumberField } from "../invoices/write";
import { SubmitButton } from "../prices/write";
import {
	checkoutCreateDirty,
	emptyCheckoutForm,
	removeFocusIndex,
	validateCheckoutCreate,
	withLineAdded,
	withLineRemoved,
} from "./write-form";
import type {
	CheckoutFormErrors,
	CheckoutFormValues,
	CheckoutLineValues,
} from "./write-form";

/** A path or address box: typed as text, never spell-checked or translated. */
const TextField = ({
	name,
	label,
	value,
	error,
	hint,
	placeholder,
	disabled,
	onChange,
}: {
	name: string;
	label: string;
	value: string;
	error: string | undefined;
	hint?: string;
	placeholder?: string;
	disabled: boolean;
	onChange: (value: string) => void;
}): ReactElement => (
	<Field name={name} invalid={error !== undefined}>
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
		{hint === undefined ? null : <FieldDescription>{hint}</FieldDescription>}
		<FieldError match={error !== undefined}>{error}</FieldError>
	</Field>
);

/** Every box an invalid submit can flag, in reading order, with its message. */
const invalidBoxes = (
	lines: readonly CheckoutLineValues[],
	errors: CheckoutFormErrors,
): [name: string, error: string | undefined][] => [
	["customer", errors.customer],
	...lines.flatMap((_, index): [string, string | undefined][] => [
		[`price-${index}`, errors.lines?.[index]?.price],
		[`quantity-${index}`, errors.lines?.[index]?.quantity],
	]),
	["successPath", errors.successPath],
	["cancelPath", errors.cancelPath],
	["linkBaseUrl", errors.linkBaseUrl],
];

/**
 * The toast's action runs after the sheet has closed and the page has moved
 * to the new session, so the copy reports its outcome in a toast of its own.
 */
const copyLink = async (linkUrl: string): Promise<void> => {
	if (await writeClipboard(linkUrl)) {
		toast({ title: "Link copied" });
		return;
	}
	toast({
		title: "Couldn't copy the link",
		description: "Open the session and use Copy beside the link.",
	});
};

/**
 * Always a payment-mode session. A failed write leaves the sheet open with
 * the typed values intact; the toast the mutation cache raises explains it.
 */
export const CheckoutSessionCreateSheet = ({
	open,
	onOpenChange,
}: {
	open: boolean;
	onOpenChange: (open: boolean) => void;
}): ReactElement => {
	const client = useDomainClient();
	const navigate = useNavigate();
	const create = useCreateCheckoutSession(client);
	const [values, setValues] = useState<CheckoutFormValues>(emptyCheckoutForm);
	const [errors, setErrors] = useState<CheckoutFormErrors>({});
	const [discarding, setDiscarding] = useState(false);
	const body = useRef<HTMLDivElement>(null);
	const addLine = useRef<HTMLButtonElement>(null);
	const linesTitle = useId();
	// Removing a row unmounts the focused button; set here, applied once the
	// rows below have moved up.
	const focusAfterRemove = useRef<number | "add" | null>(null);
	useLayoutEffect(() => {
		const target = focusAfterRemove.current;
		if (target === null) return;
		focusAfterRemove.current = null;
		const button =
			target === "add"
				? addLine.current
				: body.current?.querySelectorAll<HTMLButtonElement>(
						"[data-line-remove]",
					)[target];
		button?.focus();
	}, [values.lines]);

	// Same form, same key: a double submit replays one create. Any edit mints a
	// new key, so the SDK never compares an edited body with the previous
	// attempt's request hash.
	const [idempotencyKey, setIdempotencyKey] = useState(() =>
		crypto.randomUUID(),
	);
	useEffect(() => {
		if (open) setIdempotencyKey(crypto.randomUUID());
	}, [open]);
	const change = (
		next: (current: CheckoutFormValues) => CheckoutFormValues,
	): void => {
		setValues(next);
		setIdempotencyKey(crypto.randomUUID());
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
		focusAfterRemove.current =
			removeFocusIndex(values.lines.length - 1, index) ?? "add";
		change((current) => withLineRemoved(current, id));
		// Line errors are positional, so the rows below move up with theirs.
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
		if (create.isPending) return;
		const verdict = validateCheckoutCreate(values, idempotencyKey);
		if (verdict.state === "invalid") {
			setErrors(verdict.errors);
			const boxes = invalidBoxes(values.lines, verdict.errors);
			focusFirstInvalid(
				body,
				boxes.map(([name]) => name),
				Object.fromEntries(boxes),
			);
			return;
		}
		setErrors({});
		create.mutate(verdict.input, {
			onSuccess: (session: CheckoutSessionSummary) => {
				const { linkUrl } = session;
				toast({
					title: "Checkout session created",
					description: session.id,
					actionProps:
						linkUrl === null
							? undefined
							: {
									children: "Copy link",
									onClick: () => void copyLink(linkUrl),
								},
				});
				setValues(emptyCheckoutForm());
				onOpenChange(false);
				void navigate({
					to: "/checkout-sessions/$id",
					params: { id: session.id },
				});
			},
		});
	};

	const discard = (): void => {
		setDiscarding(false);
		setValues(emptyCheckoutForm());
		setErrors({});
		onOpenChange(false);
	};

	const close = (next: boolean): void => {
		if (next) {
			onOpenChange(true);
			return;
		}
		if (checkoutCreateDirty(values)) {
			setDiscarding(true);
			return;
		}
		onOpenChange(false);
	};

	const pending = create.isPending;
	const onlyLine = values.lines.length === 1;

	return (
		<Sheet open={open} onOpenChange={close}>
			<SheetContent side="right" className="customer-sheet">
				<SheetHeader>
					<SheetTitle>Create checkout session</SheetTitle>
					<SheetDescription>
						Creates a one-time payment session for a customer.
					</SheetDescription>
				</SheetHeader>
				<div className="customer-sheet__body" ref={body}>
					<div className="customer-sheet__section">
						<Field name="customer" invalid={errors.customer !== undefined}>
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
						{/* Rows are keyed by id: keyed by index, removing a row would
						    re-key every row below it and take the reader's focus. */}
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
											size="icon-sm"
											aria-label={`Remove line item ${index + 1}`}
											data-line-remove
											disabled={pending || onlyLine}
											onClick={() => removeLine(line.id, index)}
										>
											<X size={13} aria-hidden="true" />
										</Button>
									</div>
									<Field
										name={`price-${index}`}
										invalid={lineErrors?.price !== undefined}
									>
										<FieldLabel>Price</FieldLabel>
										<LinePricePicker
											name={`price-${index}`}
											priceType="ONE_TIME"
											priceId={line.priceId}
											disabled={pending}
											onPick={(pick) =>
												changeLine(line.id, { priceId: pick?.price.id ?? null })
											}
										/>
										<FieldError match={lineErrors?.price !== undefined}>
											{lineErrors?.price}
										</FieldError>
									</Field>
									<NumberField
										name={`quantity-${index}`}
										label="Quantity"
										inputMode="numeric"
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
							disabled={pending}
							onClick={() => change(withLineAdded)}
						>
							<Plus size={13} aria-hidden="true" data-icon="inline-start" />
							Add line item
						</Button>
					</div>
					<div className="customer-sheet__section">
						<h3 className="customer-sheet__section-title">Links</h3>
						<div className="customer-sheet__grid">
							<TextField
								name="successPath"
								label="Success path"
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
				</div>
				<SheetFooter>
					<SheetClose render={<Button variant="outline" size="sm" />}>
						Cancel
					</SheetClose>
					<SubmitButton pending={pending} onClick={submit}>
						Create session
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

/** Expire is final, so it is confirmed. */
export const CheckoutSessionExpireDialog = ({
	session,
	landing,
	open,
	onOpenChange,
}: {
	session: CheckoutSessionSummary;
	/** Where focus lands once the status moved: the button that opened it is gone. */
	landing: RefObject<HTMLElement | null>;
	open: boolean;
	onOpenChange: (open: boolean) => void;
}): ReactElement => {
	const client = useDomainClient();
	const expire = useExpireCheckoutSession(client, session.id);
	const moved = useRef(false);
	const opener = useRef<Element | null>(null);

	// A layout effect, so it reads the focus from before the dialog moves it in.
	useLayoutEffect(() => {
		if (!open) return;
		moved.current = false;
		opener.current = document.activeElement;
	}, [open]);

	// Opened from the palette, focus was on the palette (now gone) or on the
	// page body, so there is nothing to return to; the heading takes it.
	const returnFocus = (): HTMLElement | null | true => {
		const back = opener.current;
		const returnable =
			back instanceof HTMLElement && back.isConnected && back !== document.body;
		return moved.current || !returnable ? landing.current : true;
	};

	const submit = (): void => {
		expire.mutate(undefined, {
			onSuccess: () => {
				toast({ title: "Checkout session expired", description: session.id });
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
			<AlertDialogContent className="domain-write" finalFocus={returnFocus}>
				<AlertDialogHeader>
					<AlertDialogTitle>Expire this session?</AlertDialogTitle>
					<AlertDialogDescription>
						Its checkout link stops working. This can't be undone.
					</AlertDialogDescription>
				</AlertDialogHeader>
				<AlertDialogFooter>
					<AlertDialogClose render={<Button variant="outline" size="sm" />}>
						Cancel
					</AlertDialogClose>
					<Button
						variant="destructive"
						size="sm"
						disabled={expire.isPending}
						aria-busy={expire.isPending}
						onClick={submit}
					>
						{expire.isPending ? (
							<LoaderCircle
								className="domain-spin"
								aria-hidden="true"
								data-icon="inline-start"
							/>
						) : null}
						Expire session
					</Button>
				</AlertDialogFooter>
			</AlertDialogContent>
		</AlertDialog>
	);
};
