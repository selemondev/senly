"use client";

import {
	type CustomerPortalPlanChange,
	type CustomerPortalLabels,
	defaultCustomerPortalLabels,
	planChangeTiming,
	portalPlanActionLabel,
} from "@senly/billing-core";
import { Button } from "@senly/ui/react/button";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
	DialogTrigger,
} from "@senly/ui/react/dialog";
import { useState } from "react";

export function PortalPlanChange({
	current,
	period,
	options,
	onConfirm,
	pending = false,
	error,
	labels = defaultCustomerPortalLabels,
}: {
	current: string;
	period: string;
	options: readonly CustomerPortalPlanChange[];
	onConfirm: (priceId: string) => Promise<boolean>;
	pending?: boolean;
	error?: string | null;
	labels?: CustomerPortalLabels;
}) {
	const [open, setOpen] = useState(false);
	const [selected, select] = useState<CustomerPortalPlanChange>();
	const choice = options.find(
		(option) =>
			option.priceId === selected?.priceId &&
			option.amount === selected.amount &&
			option.effectiveOn === selected.effectiveOn,
	);
	if (!options.length) return null;
	return (
		<Dialog
			open={open}
			onOpenChange={(value) => {
				if (pending) return;
				setOpen(value);
				if (value) select(undefined);
			}}
		>
			<DialogTrigger render={<Button size="sm" disabled={pending} />}>
				{labels.changePlan}
			</DialogTrigger>
			<DialogContent>
				<DialogHeader>
					<DialogTitle>
						{choice
							? portalPlanActionLabel(labels, choice.kind) +
								" to " +
								choice.name
							: labels.changePlan}
					</DialogTitle>
					<DialogDescription>
						{choice ? planChangeTiming(choice) : "Current plan · " + current}
					</DialogDescription>
				</DialogHeader>
				{choice ? (
					<div className="senly-customer-portal__summary-row">
						<span>{choice.name}</span>
						<strong>
							{choice.amount} {period}
						</strong>
					</div>
				) : (
					<ul className="senly-customer-portal__plans">
						{options.map((option) => (
							<li
								className="senly-customer-portal__summary-row"
								key={option.priceId}
							>
								<div className="senly-customer-portal__plan-row-main">
									<strong className="senly-customer-portal__plan-row-name">
										{option.name}
									</strong>
									<div className="senly-customer-portal__plan-row-description">
										{option.amount} {period}
									</div>
								</div>
								<Button
									size="sm"
									aria-label={
										portalPlanActionLabel(labels, option.kind) +
										" to " +
										option.name
									}
									onClick={() => select(option)}
								>
									{portalPlanActionLabel(labels, option.kind)}
								</Button>
							</li>
						))}
					</ul>
				)}
				{error && <p role="alert">{error}</p>}
				{choice && (
					<DialogFooter>
						<Button
							variant="outline"
							disabled={pending}
							onClick={() => select(undefined)}
						>
							Back
						</Button>
						<Button
							disabled={pending}
							aria-busy={pending}
							onClick={async () => {
								if (await onConfirm(choice.priceId)) setOpen(false);
							}}
						>
							Confirm {portalPlanActionLabel(labels, choice.kind).toLowerCase()}
						</Button>
					</DialogFooter>
				)}
			</DialogContent>
		</Dialog>
	);
}
