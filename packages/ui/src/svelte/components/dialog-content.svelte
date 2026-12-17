<script lang="ts">
	import type { Dialog, WithoutChild } from "bits-ui";

	import ModalContent from "./modal-content.svelte";

	type Props = WithoutChild<Dialog.ContentProps> & { showClose?: boolean };

	let { showClose = true, ref = $bindable(null), ...rest }: Props = $props();
</script>

<ModalContent {...rest} part="dialog" block="dialog" {showClose} bind:ref />
