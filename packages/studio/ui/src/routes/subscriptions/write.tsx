import { Alert, AlertDescription } from "@senly/ui/react/alert";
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
	FieldError,
	FieldLabel,
} from "@senly/ui/react/field";
import {
	InputGroup,
	InputGroupAddon,
	InputGroupInput,
	InputGroupText,
} from "@senly/ui/react/input-group";
import { RadioGroup, RadioGroupItem } from "@senly/ui/react/radio-group";
import { toast } from "@senly/ui/react/toast";
import { TriangleAlert } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import type { ChangeEvent, ReactElement, ReactNode, RefObject } from "react";
import * as z from "zod";

import { subscriptionPauseInputSchema } from "../../../../src/lanes/domain/contract";
import type {
	SubscriptionFull,
	SubscriptionPauseInput,
} from "../../../../src/lanes/domain/contract";
import { verdictErrors } from "../../components/field-errors";
import { useFieldErrors } from "../../components/use-field-errors";
import { WriteForm } from "../../components/write-form";
import { isStaleSubscriptionWrite } from "../../lib/domain-errors";
import { formatMoney } from "../../lib/domain-format";
import {
	useCancelSubscription,
	useCancelSubscriptionChange,
	useKeepSubscription,
	usePauseSubscription,
	useResumeSubscription,
	useSetSubscriptionBillingThreshold,
} from "../../lib/queries";
import { useDomainClient } from "../customers/client";
import { majorText, toMinorUnits } from "../prices/price-form";

type DialogProps = {
	subscription: Pick<SubscriptionFull, "id">;
	landing: RefObject<HTMLElement | null>;
	open: boolean;
	onOpenChange: (open: boolean) => void;
};

type Pending = { isPending: boolean };

const ActionDialog = ({
	landing,
	moved,
	open,
	onOpenChange,
	title,
	description,
	children,
	confirm,
	variant,
	mutation,
	onConfirm,
}: Omit<DialogProps, "subscription"> & {
	moved: RefObject<boolean>;
	title: string;
	description?: string;
	children?: ReactNode;
	confirm: string;
	variant: "default" | "destructive" | "success" | "pause";
	mutation: Pending;
	onConfirm: () => void;
}): ReactElement => {
	const closeRef = useRef<HTMLButtonElement>(null);
	return (
		<AlertDialog open={open} onOpenChange={onOpenChange}>
			<AlertDialogContent
				className="domain-write"
				initialFocus={variant === "destructive" ? closeRef : undefined}
				finalFocus={() => (moved.current ? landing.current : true)}
			>
				<WriteForm submit={onConfirm} explicit>
					<div className="domain-write__scroll">
						<AlertDialogHeader>
							<AlertDialogTitle>{title}</AlertDialogTitle>
							{description && (
								<AlertDialogDescription aria-live="polite">
									{description}
								</AlertDialogDescription>
							)}
						</AlertDialogHeader>
						{children}
					</div>
					<AlertDialogFooter>
						<AlertDialogClose
							ref={closeRef}
							render={<Button variant="outline" size="sm" />}
						>
							Cancel
						</AlertDialogClose>
						<Button
							variant={variant === "destructive" ? "destructive" : "default"}
							data-action-tone={
								variant === "pause" || variant === "success"
									? variant
									: undefined
							}
							size="sm"
							pending={mutation.isPending}
							type="submit"
						>
							{confirm}
						</Button>
					</AlertDialogFooter>
				</WriteForm>
			</AlertDialogContent>
		</AlertDialog>
	);
};

const useLanding = (open: boolean, onOpenChange: (open: boolean) => void) => {
	const moved = useRef(false);
	useEffect(() => {
		if (open) moved.current = false;
	}, [open]);
	return {
		moved,
		landed: () => {
			moved.current = true;
			onOpenChange(false);
		},
		failed: (error: Error) => {
			if (!isStaleSubscriptionWrite(error)) return;
			moved.current = true;
			onOpenChange(false);
		},
	};
};

const Check = ({
	checked,
	disabled,
	onCheckedChange,
	children,
}: {
	checked: boolean;
	disabled: boolean;
	onCheckedChange: (checked: boolean) => void;
	children: string;
}): ReactElement => (
	<label className="price-sheet__check">
		<Checkbox
			checked={checked}
			disabled={disabled}
			onCheckedChange={onCheckedChange}
		/>
		{children}
	</label>
);

const CREDIT_LABEL = "Credit unused time to the latest unpaid invoice";
const REFUND_LABEL = "Refund unused paid time to payment provider";

const cancelWhenSchema = z.enum(["period_end", "now"]);
type CancelWhen = z.infer<typeof cancelWhenSchema>;

export const SubscriptionCancelDialog = ({
	subscription,
	immediateOnly,
	landing,
	open,
	onOpenChange,
}: DialogProps & { immediateOnly: boolean }): ReactElement => {
	const client = useDomainClient();
	const cancel = useCancelSubscription(client, subscription.id);
	const { moved, landed, failed } = useLanding(open, onOpenChange);
	const [when, setWhen] = useState<CancelWhen>("period_end");
	const [credit, setCredit] = useState(false);
	const [refund, setRefund] = useState(false);
	const whenLabel = useId();

	useEffect(() => {
		if (!open) return;
		setWhen("period_end");
		setCredit(false);
		setRefund(false);
	}, [open]);

	const now = immediateOnly || when === "now";

	const submit = (): void => {
		cancel.mutate(
			{
				atPeriodEnd: !now,
				prorate: now && credit,
				refund: now && credit && refund,
			},
			{
				onSuccess: (result) => {
					if (!now) {
						toast.success({
							title: "Subscription set to cancel at period end",
							description: subscription.id,
						});
					} else {
						toast.success({
							title: "Subscription canceled",
							description:
								[
									result.refund
										? `Refunded ${formatMoney(result.refund.amount, result.refund.currency)}`
										: null,
									result.credit
										? `Credited to ${result.credit.invoiceNumber ?? result.credit.invoiceId}`
										: null,
								]
									.filter((part) => part !== null)
									.join(". ") || subscription.id,
						});
					}
					landed();
				},
				onError: failed,
			},
		);
	};

	return (
		<ActionDialog
			landing={landing}
			moved={moved}
			open={open}
			onOpenChange={onOpenChange}
			title={
				immediateOnly ? "Cancel subscription now?" : "Cancel subscription?"
			}
			description={
				now
					? "The subscription ends now. This can't be undone."
					: "You can undo the cancellation until the billing period ends."
			}
			confirm={now ? "Cancel now" : "Cancel at period end"}
			variant="destructive"
			mutation={cancel}
			onConfirm={submit}
		>
			{immediateOnly ? null : (
				<div className="domain-write__choice">
					<span id={whenLabel} className="domain-write__choice-label">
						Ends
					</span>
					<RadioGroup
						aria-labelledby={whenLabel}
						value={when}
						disabled={cancel.isPending}
						onValueChange={(next: unknown) => {
							const parsed = cancelWhenSchema.safeParse(next);
							if (parsed.success) setWhen(parsed.data);
						}}
					>
						<label className="price-sheet__check">
							<RadioGroupItem value="period_end" />
							At period end
						</label>
						<label className="price-sheet__check">
							<RadioGroupItem value="now" />
							Now
						</label>
					</RadioGroup>
				</div>
			)}
			{now ? (
				<Check
					checked={credit}
					disabled={cancel.isPending}
					onCheckedChange={setCredit}
				>
					{CREDIT_LABEL}
				</Check>
			) : null}
			{now && credit ? (
				<Check
					checked={refund}
					disabled={cancel.isPending}
					onCheckedChange={setRefund}
				>
					{REFUND_LABEL}
				</Check>
			) : null}
		</ActionDialog>
	);
};

export const SubscriptionKeepDialog = ({
	subscription,
	landing,
	open,
	onOpenChange,
}: DialogProps): ReactElement => {
	const client = useDomainClient();
	const keep = useKeepSubscription(client, subscription.id);
	const { moved, landed, failed } = useLanding(open, onOpenChange);

	const submit = (): void => {
		keep.mutate(undefined, {
			onSuccess: () => {
				toast.success({
					title: "Scheduled cancel removed",
					description: subscription.id,
				});
				landed();
			},
			onError: failed,
		});
	};

	return (
		<ActionDialog
			landing={landing}
			moved={moved}
			open={open}
			onOpenChange={onOpenChange}
			title="Keep subscription?"
			description="The subscription will renew at the end of this billing period."
			confirm="Keep subscription"
			variant="success"
			mutation={keep}
			onConfirm={submit}
		/>
	);
};

export const SubscriptionCancelChangeDialog = ({
	subscription,
	scheduleId,
	landing,
	open,
	onOpenChange,
}: DialogProps & { scheduleId: string }): ReactElement => {
	const client = useDomainClient();
	const cancelChange = useCancelSubscriptionChange(client, subscription.id);
	const { moved, landed, failed } = useLanding(open, onOpenChange);

	const submit = (): void => {
		cancelChange.mutate(
			{ scheduleId },
			{
				onSuccess: () => {
					toast.success({
						title: "Scheduled change canceled",
						description: subscription.id,
					});
					landed();
				},
				onError: failed,
			},
		);
	};

	return (
		<ActionDialog
			landing={landing}
			moved={moved}
			open={open}
			onOpenChange={onOpenChange}
			title="Cancel scheduled change?"
			description="The subscription renews with its current items and prices."
			confirm="Cancel change"
			variant="destructive"
			mutation={cancelChange}
			onConfirm={submit}
		/>
	);
};

type PauseInvoices = SubscriptionPauseInput["invoices"];

const PAUSE_OPTIONS: {
	value: PauseInvoices;
	label: string;
	warning: string | null;
}[] = [
	{ value: "draft", label: "Hold open invoices until resumed", warning: null },
	{
		value: "void",
		label: "Void open invoices",
		warning: "Voiding can't be undone.",
	},
	{
		value: "uncollectible",
		label: "Mark open invoices uncollectible",
		warning: "Marking uncollectible can't be undone.",
	},
];

export const SubscriptionPauseDialog = ({
	subscription,
	landing,
	open,
	onOpenChange,
}: DialogProps): ReactElement => {
	const client = useDomainClient();
	const pause = usePauseSubscription(client, subscription.id);
	const { moved, landed, failed } = useLanding(open, onOpenChange);
	const [invoices, setInvoices] = useState<PauseInvoices>("draft");
	const invoicesLabel = useId();
	const warningId = useId();

	useEffect(() => {
		if (open) setInvoices("draft");
	}, [open]);

	const warning =
		PAUSE_OPTIONS.find((option) => option.value === invoices)?.warning ?? null;

	const submit = (): void => {
		pause.mutate(
			{ invoices },
			{
				onSuccess: () => {
					toast.success({
						title: "Subscription paused",
						description: subscription.id,
					});
					landed();
				},
				onError: failed,
			},
		);
	};

	return (
		<ActionDialog
			landing={landing}
			moved={moved}
			open={open}
			onOpenChange={onOpenChange}
			title="Pause subscription?"
			description="It won't resume automatically."
			confirm={
				invoices === "void"
					? "Pause and void invoices"
					: invoices === "uncollectible"
						? "Pause and mark uncollectible"
						: "Pause subscription"
			}
			variant={invoices === "draft" ? "pause" : "destructive"}
			mutation={pause}
			onConfirm={submit}
		>
			<div className="domain-write__choice">
				<span id={invoicesLabel} className="domain-write__choice-label">
					Invoices while paused
				</span>
				<RadioGroup
					aria-labelledby={invoicesLabel}
					aria-describedby={warning === null ? undefined : warningId}
					value={invoices}
					disabled={pause.isPending}
					onValueChange={(next: unknown) => {
						const parsed =
							subscriptionPauseInputSchema.shape.invoices.safeParse(next);
						if (parsed.success) setInvoices(parsed.data);
					}}
				>
					{PAUSE_OPTIONS.map((option) => (
						<label key={option.value} className="price-sheet__check">
							<RadioGroupItem value={option.value} />
							{option.label}
						</label>
					))}
				</RadioGroup>
			</div>
			{warning === null ? null : (
				<Alert id={warningId} variant="warning" role="note">
					<TriangleAlert aria-hidden="true" />
					<AlertDescription>{warning}</AlertDescription>
				</Alert>
			)}
		</ActionDialog>
	);
};

export const SubscriptionResumeDialog = ({
	subscription,
	landing,
	open,
	onOpenChange,
}: DialogProps): ReactElement => {
	const client = useDomainClient();
	const resume = useResumeSubscription(client, subscription.id);
	const { moved, landed, failed } = useLanding(open, onOpenChange);
	const [billRestOfPeriod, setBillRestOfPeriod] = useState(false);

	useEffect(() => {
		if (open) setBillRestOfPeriod(false);
	}, [open]);

	const submit = (): void => {
		resume.mutate(
			{ billRestOfPeriod },
			{
				onSuccess: () => {
					toast.success({
						title: "Subscription resumed",
						description: subscription.id,
					});
					landed();
				},
				onError: failed,
			},
		);
	};

	return (
		<ActionDialog
			landing={landing}
			moved={moved}
			open={open}
			onOpenChange={onOpenChange}
			title="Resume subscription?"

			confirm="Resume subscription"
			variant="success"
			mutation={resume}
			onConfirm={submit}
		>
			<Check
				checked={billRestOfPeriod}
				disabled={resume.isPending}
				onCheckedChange={setBillRestOfPeriod}
			>
				Add the rest of this period to the next invoice
			</Check>
		</ActionDialog>
	);
};

const thresholdVerdict = (
	amount: string,
):
	| { state: "invalid"; errors: string }
	| { state: "ready"; amountGte: number | null } => {
	const text = amount.trim();
	const amountGte = text === "" ? null : toMinorUnits(text);
	if (
		amountGte === 0 ||
		(amountGte !== null && amountGte > 2_147_483_647) ||
		(text !== "" && amountGte === null)
	) {
		return {
			state: "invalid",
			errors: "Enter an amount from 0.01 to 21,474,836.47, such as 1,000.00.",
		};
	}
	return { state: "ready", amountGte };
};

export const SubscriptionThresholdDialog = ({
	subscription,
	landing,
	open,
	onOpenChange,
}: DialogProps & { subscription: SubscriptionFull }): ReactElement => {
	const client = useDomainClient();
	const save = useSetSubscriptionBillingThreshold(client, subscription.id);
	const { moved, landed, failed } = useLanding(open, onOpenChange);
	const amountId = useId();
	const current = subscription.billingThresholdAmountGte;
	const currency = subscription.plan?.currency ?? null;
	const [amount, setAmount] = useState("");
	const [error, setError] = useFieldErrors(
		amount,
		(next) =>
			verdictErrors<string | undefined>(thresholdVerdict(next), undefined),
		undefined,
	);

	useEffect(() => {
		if (!open) return;
		setAmount(current === null ? "" : majorText(current));
		setError(undefined);
	}, [open, current, setError]);

	const submit = (): void => {
		const verdict = thresholdVerdict(amount);
		if (verdict.state === "invalid") {
			setError(verdict.errors);
			return;
		}
		const { amountGte } = verdict;
		setError(undefined);
		save.mutate(
			{ amountGte },
			{
				onSuccess: () => {
					toast.success({
						title:
							amountGte === null
								? "Billing threshold removed"
								: "Billing threshold saved",
						description: subscription.id,
					});
					landed();
				},
				onError: failed,
			},
		);
	};

	return (
		<ActionDialog
			landing={landing}
			moved={moved}
			open={open}
			onOpenChange={onOpenChange}
			title="Billing threshold"
			description="Usage gets a separate invoice when it reaches this amount. Leave it blank to remove the threshold."
			confirm="Save threshold"
			variant="default"
			mutation={save}
			onConfirm={submit}
		>
			<Field name="amountGte" invalid={error !== undefined}>
				<FieldLabel htmlFor={amountId}>Amount</FieldLabel>
				<InputGroup>
					<FieldControl
						render={<InputGroupInput />}
						id={amountId}
						inputMode="decimal"
						value={amount}
						placeholder="1,000.00"
						disabled={save.isPending}
						autoComplete="off"
						spellCheck={false}
						onChange={(event: ChangeEvent<HTMLInputElement>) =>
							setAmount(event.target.value)
						}
					/>
					{currency === null ? null : (
						<InputGroupAddon>
							<InputGroupText>{currency}</InputGroupText>
						</InputGroupAddon>
					)}
				</InputGroup>
				<FieldError match={error !== undefined}>{error}</FieldError>
			</Field>
		</ActionDialog>
	);
};
