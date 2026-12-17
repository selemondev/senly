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
import { Skeleton } from "@senly/ui/react/skeleton";
import { toast } from "@senly/ui/react/toast";
import { RotateCw } from "lucide-react";
import { useState } from "react";
import type { ReactElement } from "react";

import type { DeliverySummary } from "../../../../src/lanes/domain/contract";
import { JsonCode } from "../../components/json-code";
import { jsonText } from "../../lib/detail-copy";
import { explainDomainError } from "../../lib/domain-errors";
import { formatDateTime } from "../../lib/domain-format";
import { deliveryStatusLabel } from "../../lib/domain-labels";
import { useDelivery, useRetryDelivery } from "../../lib/queries";
import { useConnection } from "../../shell/connection";
import { useDomainClient } from "../customers/client";
import { canRetryDelivery, RETRY_WARNING } from "../webhook-deliveries/retry";

export const ResendDeliveryDialog = ({
	delivery,
	onClose,
}: {
	delivery: DeliverySummary | null;
	onClose: () => void;
}): ReactElement => {
	const client = useDomainClient();
	const retry = useRetryDelivery(client);

	const submit = (): void => {
		if (delivery === null) return;
		retry.mutate(delivery.id, {
			onSuccess: (summary) => {
				const status = `Status ${deliveryStatusLabel(summary.status)}`;
				toast.success({
					title: "Delivery retried",
					description:
						summary.nextRetryAt === null
							? status
							: `${status} · next retry ${formatDateTime(summary.nextRetryAt)}`,
				});
				onClose();
			},
		});
	};

	return (
		<AlertDialog
			open={delivery !== null}
			onOpenChange={(open) => {
				if (!open) onClose();
			}}
		>
			<AlertDialogContent className="domain-write">
				<AlertDialogHeader>
					<AlertDialogTitle>Retry delivery?</AlertDialogTitle>
					<AlertDialogDescription>{RETRY_WARNING}</AlertDialogDescription>
				</AlertDialogHeader>
				<AlertDialogFooter>
					<AlertDialogClose render={<Button variant="outline" size="sm" />}>
						Cancel
					</AlertDialogClose>
					<Button
						data-action-tone="info"
						variant="default"
						size="sm"
						pending={retry.isPending}
						onClick={submit}
					>
						Retry delivery
					</Button>
				</AlertDialogFooter>
			</AlertDialogContent>
		</AlertDialog>
	);
};

export const ResendDeliveryButton = ({
	delivery,
}: {
	delivery: DeliverySummary;
}): ReactElement | null => {
	const { handshake } = useConnection();
	const [open, setOpen] = useState(false);
	if (!canRetryDelivery(delivery.status)) return null;

	return (
		<>
			<Button
				data-action-tone="info"
				variant="ghost"
				size="xs"
				disabled={handshake.readOnly}
				title={handshake.readOnly ? "Read-only connection" : undefined}
				onClick={() => setOpen(true)}
			>
				<RotateCw aria-hidden="true" data-icon="inline-start" />
				Resend
			</Button>
			<ResendDeliveryDialog
				delivery={open ? delivery : null}
				onClose={() => setOpen(false)}
			/>
		</>
	);
};

export const DeliveryResponse = ({ id }: { id: string }): ReactElement => {
	const client = useDomainClient();
	const detail = useDelivery(client, id);
	if (detail.error !== null) {
		return (
			<p className="domain-note" role="alert">
				{explainDomainError(detail.error).body}
			</p>
		);
	}
	if (detail.data === undefined) return <Skeleton className="domain-line" />;
	const { responseBody, error } = detail.data.delivery;
	const text = jsonText(responseBody) ?? jsonText(error);
	if (text === null) {
		return <p className="domain-note">No response body was recorded.</p>;
	}
	return (
		<pre className="domain-json">
			<JsonCode value={text} />
		</pre>
	);
};
