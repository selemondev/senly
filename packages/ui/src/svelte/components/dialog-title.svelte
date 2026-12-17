<script lang="ts">
	import type { Dialog, WithoutChild } from "bits-ui";

	import ModalTitle from "./modal-title.svelte";

	let {
		ref = $bindable(null),
		children,
		...rest
	}: WithoutChild<Dialog.TitleProps> = $props();
</script>

<ModalTitle {...rest} part="dialog-title" base="senly-dialog__title" bind:ref
	>{@render children?.()}</ModalTitle
>
