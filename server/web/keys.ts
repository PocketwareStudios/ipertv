const CONTROLS = 'button:not(:disabled), input, select, summary';

/** The channel that plays, else the first one. */
export function focusFirst(root: ParentNode, any = false) {
	const target = root.querySelector<HTMLElement>('li.on .row') ?? root.querySelector<HTMLElement>('.row') ?? (any ? root.querySelector<HTMLElement>(CONTROLS) : null);
	if (target) focus(target);
}

function focus(target: HTMLElement) {
	target.focus({ preventScroll: true });
	target.scrollIntoView({ block: 'center' });
}

/** Moves to the nearest control in the direction of an arrow key. */
export function move(root: HTMLElement, key: string) {
	const current = document.activeElement;
	if (!current || !root.contains(current)) return focusFirst(root, true);
	const from = current.getBoundingClientRect();
	const vertical = key === 'ArrowUp' || key === 'ArrowDown';
	const forward = key === 'ArrowDown' || key === 'ArrowRight';
	let best: HTMLElement | undefined;
	let least = Infinity;
	for (const control of root.querySelectorAll<HTMLElement>(CONTROLS)) {
		const to = control.getBoundingClientRect();
		if (control === current || !to.width) continue;
		const ahead = vertical ? (forward ? to.top - from.bottom : from.top - to.bottom) : forward ? to.left - from.right : from.left - to.right;
		if (ahead < -2) continue;
		const aside = vertical ? Math.max(0, to.left - from.right, from.left - to.right) : Math.max(0, to.top - from.bottom, from.top - to.bottom);
		// Left and right stay on their line.
		if (!vertical && aside > 0) continue;
		// The next line first, then what is closest on it.
		const distance = ahead + aside / 20 + Math.abs(vertical ? to.left - from.left : to.top - from.top) / 100;
		if (distance < least) [best, least] = [control, distance];
	}
	if (best) focus(best);
}
