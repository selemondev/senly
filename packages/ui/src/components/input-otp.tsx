"use client";

import type {
	ClipboardEvent,
	ComponentPropsWithoutRef,
	KeyboardEvent,
} from "react";
import { forwardRef, useMemo, useRef } from "react";

import { cn } from "../lib/utils";

type InputOTPProps = Omit<ComponentPropsWithoutRef<"div">, "onChange"> & {
	length?: number;
	value: string;
	onChange: (value: string) => void;
	inputMode?: "numeric" | "text";
	disabled?: boolean;
};

const InputOTP = forwardRef<HTMLDivElement, InputOTPProps>(function InputOTP(
	{
		length = 6,
		value,
		onChange,
		inputMode = "numeric",
		disabled,
		className,
		...props
	},
	ref,
) {
	const slots = useRef<(HTMLInputElement | null)[]>([]);
	const chars = useMemo(
		() => Array.from({ length }, (_, i) => value[i] ?? ""),
		[value, length],
	);

	const setChar = (index: number, raw: string) => {
		const next = chars.slice();
		next[index] = raw.slice(-1);
		onChange(next.join("").slice(0, length));
		if (raw && index < length - 1) slots.current[index + 1]?.focus();
	};

	const onKeyDown = (index: number, event: KeyboardEvent<HTMLInputElement>) => {
		if (event.key === "Backspace" && !chars[index] && index > 0) {
			slots.current[index - 1]?.focus();
		} else if (event.key === "ArrowLeft" && index > 0) {
			slots.current[index - 1]?.focus();
		} else if (event.key === "ArrowRight" && index < length - 1) {
			slots.current[index + 1]?.focus();
		}
	};

	const onPaste = (event: ClipboardEvent<HTMLInputElement>) => {
		event.preventDefault();
		const text = event.clipboardData
			.getData("text")
			.replace(/\s/g, "")
			.slice(0, length);
		onChange(text);
		slots.current[Math.min(text.length, length - 1)]?.focus();
	};

	return (
		<div
			ref={ref}
			data-slot="input-otp"
			className={cn("senly-otp", className)}
			{...props}
		>
			{chars.map((char, index) => (
				<input
					key={index}
					ref={(el) => {
						slots.current[index] = el;
					}}
					value={char}
					inputMode={inputMode}
					maxLength={1}
					disabled={disabled}
					autoComplete={index === 0 ? "one-time-code" : "off"}
					data-slot="input-otp-slot"
					className="senly-otp__slot"
					aria-label={`Digit ${index + 1}`}
					onChange={(event) => setChar(index, event.target.value)}
					onKeyDown={(event) => onKeyDown(index, event)}
					onPaste={onPaste}
					onFocus={(event) => event.target.select()}
				/>
			))}
		</div>
	);
});

export type { InputOTPProps };
export { InputOTP };
