/// <reference path="../styles.d.ts" />
import "../components/pagination.css";
import type { ComponentProps } from "svelte";

import type PaginationLinkComponent from "./components/pagination-link.svelte";

export { default as Pagination } from "./components/pagination.svelte";
export { default as PaginationContent } from "./components/pagination-content.svelte";
export { default as PaginationEllipsis } from "./components/pagination-ellipsis.svelte";
export { default as PaginationItem } from "./components/pagination-item.svelte";
export { default as PaginationLink } from "./components/pagination-link.svelte";
export { default as PaginationNext } from "./components/pagination-next.svelte";
export { default as PaginationPrevious } from "./components/pagination-previous.svelte";

export type PaginationLinkProps = ComponentProps<
	typeof PaginationLinkComponent
>;
