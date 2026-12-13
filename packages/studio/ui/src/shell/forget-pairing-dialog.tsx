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
import type { ReactElement } from "react";
import { useRef } from "react";

export const ForgetPairingDialog = ({
	open,
	onOpenChange,
	onConfirm,
	finalFocus,
}: {
	open: boolean;
	onOpenChange: (open: boolean) => void;
	onConfirm: () => void;
	finalFocus: () => boolean;
}): ReactElement => {
	const cancel = useRef<HTMLButtonElement>(null);
	return (
		<AlertDialog open={open} onOpenChange={onOpenChange}>
			<AlertDialogContent
				className="domain-write"
				initialFocus={cancel}
				finalFocus={finalFocus}
			>
				<AlertDialogHeader>
					<AlertDialogTitle>Forget pairing?</AlertDialogTitle>
					<AlertDialogDescription>
						You'll need the connector's pairing link to reconnect.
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
};
