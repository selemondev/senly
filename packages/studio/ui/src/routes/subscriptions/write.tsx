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
import { RadioGroup, RadioGroupItem } from "@senly/ui/radio-group";
import { toast } from "@senly/ui/toast";
import { LoaderCircle, TriangleAlert } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import type { ReactElement, ReactNode, RefObject } from "react";

import type {
	SubscriptionFull,
	SubscriptionPauseInput,
} from "../../../../src/lanes/domain/contract";
import { isStaleSubscriptionWrite } from "../../lib/domain-errors";
import {
	useCancelSubscription,
	useKeepSubscription,
	usePauseSubscription,
	useResumeSubscription,
} from "../../lib/queries";
import { useDomainClient } from "../customers/client";

type DialogProps = {
	subscription: SubscriptionFull;
	/** Where focus lands once the status moved: the button that opened it is gone. */
	landing: RefObject<HTMLElement | null>;
	open: boolean;
	onOpenChange: (open: boolean) => void;
};

type Pending = { isPending: boolean };

/**
 * The shell every status action shares: a confirm that says what happens,
 * the dialog's own choices, and one button naming the consequence. Focus
 * returns to the trigger on a plain close, and to `landing` once the write
 * landed or found the subscription moved on, because the trigger is gone.
 */
const ActionDialog = ({
	landing,
	moved,
	open,
	onOpenChange,
	title,
	description,
	children,
	confirm,
	destructive,
	mutation,
	onConfirm,
}: Omit<DialogProps, "subscription"> & {
	moved: RefObject<boolean>;
	title: string;
	description: string;
	children?: ReactNode;
	confirm: string;
	destructive: boolean;
	mutation: Pending;
	onConfirm: () => void;
}): ReactElement => {
	const closeRef = useRef<HTMLButtonElement>(null);
	return (
		<AlertDialog open={open} onOpenChange={onOpenChange}>
			<AlertDialogContent
				className="domain-write"
				// An irreversible confirm opens on Close, not on a choice that writes money.
				initialFocus={destructive ? closeRef : undefined}
				finalFocus={() => (moved.current ? landing.current : true)}
			>
				<AlertDialogHeader>
					<AlertDialogTitle>{title}</AlertDialogTitle>
					<AlertDialogDescription>{description}</AlertDialogDescription>
				</AlertDialogHeader>
				{children}
				<AlertDialogFooter>
					{/* "Close", not "Cancel": beside "Cancel subscription" the usual
					    label reads as the action itself. */}
					<AlertDialogClose
						ref={closeRef}
						render={<Button variant="outline" size="sm" />}
					>
						Close
					</AlertDialogClose>
					<Button
						variant={destructive ? "destructive" : "default"}
						size="sm"
						disabled={mutation.isPending}
						// Focus stays on the button while the write runs, and after a
						// refusal that keeps the dialog open.
						focusableWhenDisabled
						aria-busy={mutation.isPending}
						onClick={onConfirm}
					>
						{mutation.isPending ? (
							<LoaderCircle
								className="domain-spin"
								aria-hidden="true"
								data-icon="inline-start"
							/>
						) : null}
						{confirm}
					</Button>
				</AlertDialogFooter>
			</AlertDialogContent>
		</AlertDialog>
	);
};

/**
 * Whether focus should land on the page heading when the dialog closes, and
 * the callbacks that set it: after a write that landed, and after one that
 * found the subscription moved on (the page reloads into its new actions).
 * Any other failure leaves the dialog open with its choices; the shared
 * toast explains it.
 */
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

/** A checkbox and its label as one hit area. */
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

type CancelWhen = "period_end" | "now";

const isCancelWhen = (value: unknown): value is CancelWhen =>
	value === "period_end" || value === "now";

/**
 * Cancel. `immediateOnly` is Cancel now, for the statuses a period-end
 * cancel would never end. The credit is unticked on every open: it writes
 * a line onto the customer's latest unpaid invoice.
 */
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
	const whenLabel = useId();

	useEffect(() => {
		if (!open) return;
		setWhen("period_end");
		setCredit(false);
	}, [open]);

	const now = immediateOnly || when === "now";

	const submit = (): void => {
		cancel.mutate(
			{ atPeriodEnd: !now, prorate: now && credit },
			{
				onSuccess: (result) => {
					if (!now) {
						toast({
							title: "Subscription set to cancel at period end",
							description: subscription.id,
						});
					} else {
						// Only the answer's credit may say money was credited.
						toast({
							title: "Subscription canceled",
							description:
								result.credit === null
									? subscription.id
									: `Credited to ${result.credit.invoiceNumber ?? result.credit.invoiceId}`,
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
				immediateOnly
					? "Cancel this subscription now?"
					: "Cancel this subscription?"
			}
			description={
				immediateOnly
					? "It ends straight away, and that can't be undone."
					: "At period end, it runs to the end of the current period and can be kept until then. Now ends it straight away, and that can't be undone."
			}
			confirm={now ? "Cancel now" : "Cancel at period end"}
			destructive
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
							if (isCancelWhen(next)) setWhen(next);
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
		</ActionDialog>
	);
};

/** Keep: clears a scheduled cancel. */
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
				toast({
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
			title="Keep this subscription?"
			description="Removes the scheduled cancel, so it no longer ends when the current period ends."
			confirm="Keep subscription"
			destructive={false}
			mutation={keep}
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

const isPauseInvoices = (value: unknown): value is PauseInvoices =>
	PAUSE_OPTIONS.some((option) => option.value === value);

/** Pause. No resume date: nothing in the SDK acts on one. */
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
					toast({ title: "Subscription paused", description: subscription.id });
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
			title="Pause this subscription?"
			description="It stays paused until it is resumed; nothing resumes it on its own."
			confirm={
				invoices === "void"
					? "Pause and void invoices"
					: invoices === "uncollectible"
						? "Pause and mark uncollectible"
						: "Pause subscription"
			}
			destructive={invoices !== "draft"}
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
						if (isPauseInvoices(next)) setInvoices(next);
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
				<p id={warningId} className="price-sheet__notice">
					<TriangleAlert size={13} aria-hidden="true" />
					{warning}
				</p>
			)}
		</ActionDialog>
	);
};

/** Resume. Never invoices straight away: that could charge the customer. */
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
					toast({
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
			title="Resume this subscription?"
			description="It becomes active again."
			confirm="Resume subscription"
			destructive={false}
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
