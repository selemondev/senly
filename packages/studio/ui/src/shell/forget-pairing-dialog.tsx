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
import type { ReactElement } from "react";

/**
 * Forgetting drops the session token, and getting back needs the connector's
 * printed link: one Enter in the palette must not do that unasked. Focus
 * opens on Cancel, the least destructive choice.
 */
export const ForgetPairingDialog = ({
	open,
	onOpenChange,
	onConfirm,
	finalFocus,
}: {
	open: boolean;
	onOpenChange: (open: boolean) => void;
	onConfirm: () => void;
	/** Where focus lands on close: `false` once it has placed focus itself. */
	finalFocus: () => boolean;
}): ReactElement => (
	<AlertDialog open={open} onOpenChange={onOpenChange}>
		<AlertDialogContent finalFocus={finalFocus}>
			<AlertDialogHeader>
				<AlertDialogTitle>Forget this pairing?</AlertDialogTitle>
				<AlertDialogDescription>
					Studio will need the connector's pairing link again to reconnect.
				</AlertDialogDescription>
			</AlertDialogHeader>
			<AlertDialogFooter>
				<AlertDialogClose render={<Button variant="outline" size="sm" />}>
					Cancel
				</AlertDialogClose>
				<Button
					variant="destructive"
					size="sm"
					onClick={() => {
						onOpenChange(false);
						onConfirm();
					}}
				>
					Forget pairing
				</Button>
			</AlertDialogFooter>
		</AlertDialogContent>
	</AlertDialog>
);
