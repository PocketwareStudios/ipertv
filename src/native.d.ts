// Attributes the svelte-appkit hosts take (its NativeStyle) that its element types only offer through `class`.
declare module 'svelte/elements' {
	interface NativeStyleAttributes {
		/** `false`: drawn by the attributes below alone, without the system's bezel. */
		bezel?: boolean;
		padding?: number | string;
		size?: number;
		weight?: 'regular' | 'medium' | 'semibold' | 'bold';
		color?: string;
		background?: string;
		hoverBackground?: string;
		/** The same: svelte-check lowercases the attributes of HTML elements. */
		hoverbackground?: string;
		radius?: number;
	}
	interface HTMLButtonAttributes extends NativeStyleAttributes {}
}

export {};
