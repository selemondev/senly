import { toast } from "@senly/ui/react/toast";
import { useEffect, useState } from "react";
import type { ReactElement } from "react";

import type { RefundFull } from "../../../../src/lanes/domain/contract";
import { usePaymentIntent } from "../../lib/queries";
import { useDomainClient } from "../customers/client";
import {
	RefundCreateSheet,
	refundDisabledReason,
	RefundTransferSheet,
} from "../refunds/write";

export const RowRefund = ({
	paymentIntentId,
	open,
	onOpenChange,
	onDone,
}: {
	paymentIntentId: string;
	open: boolean;
	onOpenChange: (open: boolean) => void;
	onDone: () => void;
}): ReactElement | null => {
	const client = useDomainClient();
	const detail = usePaymentIntent(client, paymentIntentId);
	const [recorded, setRecorded] = useState<RefundFull | null>(null);

	const data = detail.data;
	const blocked = open && data ? refundDisabledReason(data.refundTarget) : null;

	useEffect(() => {
		if (open && detail.error !== null) onDone();
	}, [open, detail.error, onDone]);

	useEffect(() => {
		if (blocked === null) return;
		toast.error({ title: "Refund not available", description: `${blocked}.` });
		onDone();
	}, [blocked, onDone]);

	if (data === undefined || blocked !== null) return null;
	const { intent, refunds } = data;
	const target = data.refundTarget ?? {
		mode: "provider" as const,
		network: null,
		networkName: null,
		payer: null,
		step: 1,
		refundable: intent.amount,
	};

	return (
		<>
			<RefundCreateSheet
				paymentIntentId={intent.id}
				currency={intent.currency}
				target={target}
				existingRefunds={refunds}
				open={open}
				onOpenChange={onOpenChange}
				onRecorded={setRecorded}
			/>
			{recorded === null ? null : (
				<RefundTransferSheet
					refund={recorded}
					step
					open
					onOpenChange={(next) => {
						if (!next) setRecorded(null);
					}}
				/>
			)}
		</>
	);
};
