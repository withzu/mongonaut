import * as React from 'react';

import { cn } from '@/lib/utils';

export const passwordManagerIgnoreProps = {
	'autoComplete': 'off',
	'data-1p-ignore': true,
	'data-lpignore': 'true',
	'data-bwignore': 'true',
	'data-form-type': 'other',
} as const;

function Input({ className, type, autoComplete, ...props }: React.ComponentProps<'input'>) {
	const autofill =
		autoComplete && autoComplete !== 'off' ? { autoComplete } : passwordManagerIgnoreProps;

	return (
		<input
			type={type}
			data-slot="input"
			className={cn(
				'focus-field file:text-foreground placeholder:text-muted-foreground border-control-border bg-control text-foreground flex h-(--mgn-height-control) w-full min-w-0 rounded-md border px-2 text-base file:inline-flex file:h-6 file:border-0 file:bg-transparent file:text-sm md:text-sm',
				'disabled:border-field-disabled-border disabled:bg-field-disabled disabled:text-disabled-foreground disabled:pointer-events-none',
				className,
			)}
			{...autofill}
			{...props}
		/>
	);
}

export { Input };
