<script lang="ts">
	import {
		AlertDialog,
		AlertDialogContent,
		AlertDialogDescription,
		AlertDialogFooter,
		AlertDialogHeader,
		AlertDialogTitle,
	} from "@senly/ui/svelte/alert-dialog";
	import { Button } from "@senly/ui/svelte/button";

	let {
		label,
		target,
		description,
		dismiss,
		disabled = false,
		busy = false,
		onConfirm,
	}: {
		label: string;
		target: string;
		description: string;
		dismiss: string;
		disabled?: boolean;
		busy?: boolean;
		onConfirm: () => void;
	} = $props();

	let open = $state(false);
	let trigger = $state<HTMLButtonElement | null>(null);
	let safeAction = $state<HTMLButtonElement | null>(null);

	function confirm() {
		if (!open || disabled) return;
		open = false;
		onConfirm();
	}
</script>

<Button
	bind:ref={trigger}
	size="sm"
	variant="destructive-outline"
	aria-haspopup="dialog"
	{disabled}
	aria-busy={busy || undefined}
	onclick={() => open = true}
>
	{label}
</Button>
<AlertDialog bind:open>
	<AlertDialogContent
		onOpenAutoFocus={(event) => {
			event.preventDefault();
			safeAction?.focus();
		}}
		onCloseAutoFocus={(event) => {
			event.preventDefault();
			trigger?.focus();
		}}
	>
		<AlertDialogHeader>
			<AlertDialogTitle>{label} · {target}</AlertDialogTitle>
			<AlertDialogDescription>{description}</AlertDialogDescription>
		</AlertDialogHeader>
		<AlertDialogFooter>
			<Button size="sm" variant="outline" bind:ref={safeAction} onclick={() => open = false}>
				{dismiss}
			</Button>
			<Button size="sm" variant="destructive" {disabled} onclick={confirm}>
				{label}
			</Button>
		</AlertDialogFooter>
	</AlertDialogContent>
</AlertDialog>
