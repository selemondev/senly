/// <reference path="../styles.d.ts" />
import "./calendar.css";
import "../components/button.css";
import "../components/calendar.css";
import "../components/date-range-picker.css";
import type { ComponentProps } from "svelte";

import type DateRangePickerComponent from "./components/date-range-picker.svelte";

export type { DateRange } from "./components/calendar-utils.js";
export { default as DateRangePicker } from "./components/date-range-picker.svelte";
export type {
	DateRangeField,
	DateRangePreset,
} from "./components/date-range-picker.svelte";

export type DateRangePickerProps = ComponentProps<
	typeof DateRangePickerComponent
>;
