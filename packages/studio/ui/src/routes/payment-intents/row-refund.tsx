import { toast } from "@senly/ui/react/toast";
import { useEffect, useState } from "react";
import type { ReactElement } from "react";

import type { RefundFull } from "../../../../src/lanes/domain/contract";
import { usePaymentIntent } from "../../lib/queries";
import { useDomainClient } from "../customers/client";
import { RefundCreateSheet, RefundTransferSheet } from "../refunds/write";

export const RowRefund = ({
	paymentIntentId,
	onDone,
}: {
	paymentIntentId: string;
	onDone: () => void;
}): ReactElement | null => {
	const client = useDomainClient();
	const detail = usePaymentIntent(client, paymentIntentId);
	const [open, setOpen] = useState(true);
	const [recorded, setRecorded] = useState<RefundFull | null>(null);

	const data = detail.data;
	const blocked =
		data === undefined || data.refundTarget === null
			? null
			: data.refundTarget.mode === "none"
				? "This network does not take refunds."
				: data.refundTarget.refundable === 0
					? "This payment is fully refunded."
					: null;

	useEffect(() => {
		if (detail.error !== null) onDone();
	}, [detail.error, onDone]);

	useEffect(() => {
		if (blocked === null) return;
		toast.error({ title: "Refund not available", description: blocked });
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
				onOpenChange={setOpen}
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
