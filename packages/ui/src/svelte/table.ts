/// <reference path="../styles.d.ts" />
import "../components/table.css";
import type { ComponentProps } from "svelte";

import type TableComponent from "./components/table.svelte";

export { default as Table } from "./components/table.svelte";
export { default as TableBody } from "./components/table-body.svelte";
export { default as TableCaption } from "./components/table-caption.svelte";
export { default as TableCell } from "./components/table-cell.svelte";
export { default as TableFooter } from "./components/table-footer.svelte";
export { default as TableHead } from "./components/table-head.svelte";
export { default as TableHeader } from "./components/table-header.svelte";
export { default as TableRow } from "./components/table-row.svelte";

export type TableProps = ComponentProps<typeof TableComponent>;
