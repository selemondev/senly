<script lang="ts">
	import type { Dialog, WithoutChild } from "bits-ui";

	import type { ModalSide } from "./modal-content.svelte";
	import ModalContent from "./modal-content.svelte";

	type Props = WithoutChild<Dialog.ContentProps> & {
		side?: ModalSide;
		showClose?: boolean;
	};

	let {
		side = "right",
		showClose = true,
		ref = $bindable(null),
		...rest
	}: Props = $props();
</script>

<ModalContent {...rest} part="sheet" block="sheet" {side} {showClose} bind:ref />
