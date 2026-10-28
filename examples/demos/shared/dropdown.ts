/**
 * The chooser's dropdown: shadcn's select, written out by hand. A trigger that
 * names what it picks and what is picked, and a listbox under it. The list is
 * a real listbox rather than a native `<select>` because one of its options
 * may be off for a reason, and a native popup has nowhere to say the reason.
 *
 * The keyboard is the one the role promises: the arrows, Home and End move,
 * Enter and Space pick, Escape and Tab close, and a letter jumps to the next
 * option that starts with it.
 */
import { Check, ChevronDown } from 'lucide';
import { icon } from './icons';

export interface DropdownOption {
	value: string;
	label: string;
	/** Why this one cannot be picked right now, or null when it can. */
	off?: string | null;
}

export interface Dropdown {
	/** Replace the options and say which is picked. */
	set(options: DropdownOption[], value: string): void;
	close(): void;
}

let lists = 0;

export function dropdown(
	root: HTMLElement,
	label: string,
	onPick: (value: string) => void
): Dropdown {
	const id = `pick-list-${++lists}`;
	const trigger = document.createElement('button');
	trigger.type = 'button';
	trigger.className = 'pick-trigger';
	trigger.setAttribute('aria-haspopup', 'listbox');
	trigger.setAttribute('aria-expanded', 'false');
	trigger.setAttribute('aria-controls', id);
	const name = document.createElement('span');
	name.className = 'pick-label';
	name.textContent = label;
	const shown = document.createElement('span');
	shown.className = 'pick-value';
	trigger.append(name, shown, icon(ChevronDown));

	const menu = document.createElement('div');
	menu.className = 'pick-menu';
	menu.id = id;
	menu.setAttribute('role', 'listbox');
	menu.setAttribute('aria-label', label);
	menu.tabIndex = -1;
	menu.hidden = true;
	root.append(trigger, menu);

	let picked = '';
	const items = () => [...menu.querySelectorAll<HTMLElement>('.pick-option')];
	const isOpen = () => !menu.hidden;

	const outside = (event: PointerEvent) => {
		if (!root.contains(event.target as Node)) close();
	};
	function open() {
		if (isOpen()) return;
		menu.hidden = false;
		trigger.setAttribute('aria-expanded', 'true');
		addEventListener('pointerdown', outside, true);
		const all = items();
		(all.find((item) => item.dataset.value === picked) ?? all[0])?.focus();
	}
	function close(refocus = false) {
		if (!isOpen()) return;
		menu.hidden = true;
		trigger.setAttribute('aria-expanded', 'false');
		removeEventListener('pointerdown', outside, true);
		if (refocus) trigger.focus();
	}
	function pick(item: HTMLElement) {
		if (item.getAttribute('aria-disabled') === 'true') return;
		close(true);
		if (item.dataset.value !== picked) onPick(item.dataset.value!);
	}

	trigger.addEventListener('click', () => (isOpen() ? close() : open()));
	trigger.addEventListener('keydown', (event) => {
		if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
			event.preventDefault();
			open();
		}
	});
	menu.addEventListener('click', (event) => {
		const item = (event.target as Element).closest<HTMLElement>('.pick-option');
		if (item) pick(item);
	});
	menu.addEventListener('keydown', (event) => {
		const all = items();
		const at = all.indexOf(document.activeElement as HTMLElement);
		const go = (to: number) => {
			event.preventDefault();
			all[Math.min(all.length - 1, Math.max(0, to))]?.focus();
		};
		if (event.key === 'ArrowDown') go(at + 1);
		else if (event.key === 'ArrowUp') go(at - 1);
		else if (event.key === 'Home') go(0);
		else if (event.key === 'End') go(all.length - 1);
		else if (event.key === 'Enter' || event.key === ' ') {
			event.preventDefault();
			if (at >= 0) pick(all[at]);
		} else if (event.key === 'Escape') {
			event.preventDefault();
			close(true);
		} else if (event.key === 'Tab') close();
		else if (event.key.length === 1 && !event.metaKey && !event.ctrlKey && !event.altKey) {
			// The next option down that starts with the letter, wrapping past the end.
			const letter = event.key.toLowerCase();
			const from = [...all.slice(at + 1), ...all.slice(0, at + 1)];
			const starts = (item: HTMLElement) =>
				item.dataset.label!.replace(/^\W+/, '').toLowerCase().startsWith(letter);
			from.find(starts)?.focus();
		}
	});

	return {
		set(options, value) {
			picked = value;
			shown.textContent = options.find((option) => option.value === value)?.label ?? '';
			menu.replaceChildren(
				...options.map((option) => {
					const item = document.createElement('div');
					item.className = 'pick-option';
					item.setAttribute('role', 'option');
					item.setAttribute('aria-selected', String(option.value === value));
					item.tabIndex = -1;
					item.dataset.value = option.value;
					item.dataset.label = option.label;
					const text = document.createElement('span');
					text.className = 'pick-option-label';
					text.textContent = option.label;
					item.append(icon(Check), text);
					if (option.off) {
						item.setAttribute('aria-disabled', 'true');
						const why = document.createElement('span');
						why.className = 'pick-option-why';
						why.textContent = option.off;
						item.append(why);
					}
					return item;
				})
			);
		},
		close
	};
}
