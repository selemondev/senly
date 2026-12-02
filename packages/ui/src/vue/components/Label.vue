<script setup lang="ts">
import type { LabelHTMLAttributes } from "vue";

export type LabelProps = LabelHTMLAttributes;
</script>

<template>
	<label data-slot="label" class="senly-label"><slot /></label>
</template>
