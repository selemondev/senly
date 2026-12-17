<script setup lang="ts">
import type { HTMLAttributes } from "vue";

export type KbdProps = HTMLAttributes;
</script>

<template>
	<kbd data-slot="kbd" class="senly-kbd"><slot /></kbd>
</template>
