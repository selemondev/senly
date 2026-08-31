import type { ButtonHTMLAttributes } from "react";
import { forwardRef } from "react";

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {}

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(
	function Button({ type = "button", ...props }, ref) {
		return <button ref={ref} type={type} {...props} />;
	},
);
