const two = (n: number) => String(n).padStart(2, '0');

export function clock(ms: number): string {
	const d = new Date(ms);
	return `${two(d.getHours())}:${two(d.getMinutes())}`;
}

const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

export function day(ms: number, now = Date.now()): string {
	const date = new Date(ms).toDateString();
	if (date === new Date(now).toDateString()) return 'Today';
	const tomorrow = new Date(now);
	tomorrow.setDate(tomorrow.getDate() + 1);
	if (date === tomorrow.toDateString()) return 'Tomorrow';
	return DAYS[new Date(ms).getDay()];
}

export function duration(seconds: number): string {
	const s = Math.max(0, Math.round(seconds));
	const h = Math.floor(s / 3600);
	return `${h ? `${h}:${two(Math.floor((s % 3600) / 60))}` : Math.floor(s / 60)}:${two(s % 60)}`;
}

/** Buttons never wrap or truncate: a long title would push the layout apart. */
export function shorten(value: string, max: number): string {
	const chars = [...value];
	return chars.length > max ? `${chars.slice(0, max - 1).join('').trimEnd()}…` : value;
}
