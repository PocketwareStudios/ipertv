import { Readable } from 'node:stream';
import { createGunzip } from 'node:zlib';
import type { Programme } from '../../src/lib/types.ts';

const HOUR = 3600_000;

/** XMLTV time: `20261225143000 +0100` (seconds and offset optional; UTC without one). */
export function xmltvDate(value: string | undefined): number {
	const m = /^(\d{4})(\d\d)(\d\d)(\d\d)(\d\d)(\d\d)?\s*(?:([+-])(\d\d):?(\d\d))?/.exec(value ?? '');
	if (!m) return NaN;
	const [y, mo, d, h, mi, s] = m.slice(1, 7).map((n) => Number(n ?? 0));
	const shift = m[7] ? (m[7] === '+' ? -1 : 1) * (Number(m[8]) * 60 + Number(m[9])) * 60_000 : 0;
	return Date.UTC(y, mo - 1, d, h, mi, s) + shift;
}

const NAMED: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

export function unescapeXML(text: string): string {
	return text
		.split(/<!\[CDATA\[([\s\S]*?)\]\]>/)
		.map((part, i) =>
			i % 2 // inside CDATA
				? part
				: part.replace(/&(?:#x([\da-f]+)|#(\d+)|(\w+));/gi, (all, hex, dec, name) => {
						if (name) return NAMED[name.toLowerCase()] ?? all;
						const code = parseInt(hex ?? dec, hex ? 16 : 10);
						return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '';
					})
		)
		.join('')
		.trim();
}

/** "FR: One  HD" and "one hd" are the same channel. */
export const normalized = (name: string) =>
	name
		.toLowerCase()
		.replace(/^[a-z]{2,3}\s*[:|]\s*/, '')
		.replace(/[^\p{L}\p{M}\p{N}+]/gu, '');

const attribute = (tag: string, name: string) => {
	const m = new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`).exec(tag);
	return m ? unescapeXML(m[1] ?? m[2]) : undefined;
};
const element = (xml: string, name: string) => {
	const m = new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`).exec(xml);
	return m ? unescapeXML(m[1]) : '';
};

/** Programmes by channel, from a few hours ago to three days ahead. Guides are often over 100 MB: read as they arrive. */
export class Guide {
	#programmes = new Map<string, Programme[]>();
	#names = new Map<string, string>();
	#from = Date.now() - 6 * HOUR;
	#to = Date.now() + 72 * HOUR;

	get channels() {
		return this.#programmes.size;
	}

	async load(url: string, userAgent?: string) {
		const response = await fetch(url, { headers: userAgent ? { 'User-Agent': userAgent } : {}, signal: AbortSignal.timeout(300_000) });
		if (!response.ok || !response.body) throw new Error(`The guide's server answered with error ${response.status}.`);
		await this.read(Readable.fromWeb(response.body as any));
	}

	/** Zipped or not. */
	async read(stream: Readable) {
		let decoder: TextDecoder | undefined;
		let rest = '';
		const take = (bytes: Buffer) => {
			if (!decoder) {
				const encoding = /encoding=["']([\w-]+)["']/.exec(bytes.subarray(0, 200).toString('latin1'))?.[1];
				try {
					decoder = new TextDecoder(encoding ?? 'utf-8');
				} catch {
					decoder = new TextDecoder();
				}
			}
			rest = this.#parse(rest + decoder.decode(bytes, { stream: true }));
			if (rest.length > 4 << 20) throw new Error('The guide is not a valid XMLTV file.');
		};
		const chunks = stream[Symbol.asyncIterator]();
		// Two bytes tell whether it's zipped, whatever its name or headers say.
		let head = Buffer.alloc(0);
		let done = false;
		while (head.length < 2 && !done) {
			const next = await chunks.next();
			done = !!next.done;
			if (!done) head = Buffer.concat([head, next.value as Buffer]);
		}
		const all = async function* () {
			yield head;
			for (let next = await chunks.next(); !next.done; next = await chunks.next()) yield next.value as Buffer;
		};
		if (head[0] === 0x1f && head[1] === 0x8b) {
			const source = Readable.from(all());
			const zip = createGunzip();
			source.on('error', (error) => zip.destroy(error)).pipe(zip);
			for await (const bytes of zip) take(bytes);
		} else for await (const bytes of all()) take(bytes);
	}

	/** Reads the finished elements, and returns what's left. */
	#parse(xml: string): string {
		let end = 0;
		for (const m of xml.matchAll(/<(channel|programme)(\s[^>]*)>([\s\S]*?)<\/\1>/g)) {
			end = m.index + m[0].length;
			const [, kind, attributes, body] = m;
			if (kind === 'channel') {
				const id = attribute(attributes, 'id')?.toLowerCase();
				if (id) for (const [, name] of body.matchAll(/<display-name[^>]*>([\s\S]*?)<\/display-name>/g)) this.#names.set(normalized(unescapeXML(name)), id);
				continue;
			}
			const id = attribute(attributes, 'channel')?.toLowerCase();
			const start = xmltvDate(attribute(attributes, 'start'));
			const stop = xmltvDate(attribute(attributes, 'stop')) || start + HOUR;
			if (!id || !(stop > this.#from && start < this.#to && stop > start)) continue;
			if (!this.#programmes.has(id)) this.#programmes.set(id, []);
			this.#programmes.get(id)!.push({ start, stop, title: element(body, 'title'), desc: element(body, 'desc') || undefined });
		}
		return xml.slice(end);
	}

	/** What a portal has of a channel. */
	add(channel: { epgId?: string; streamId?: string; name: string }, programmes: Programme[]) {
		const list = programmes.filter((p) => p.stop > this.#from && p.start < this.#to);
		if (!list.length) return;
		const id = channel.epgId?.toLowerCase() ?? `#${channel.streamId}`;
		this.#programmes.set(id, list);
		this.#names.set(normalized(channel.name), id);
	}

	finish() {
		for (const list of this.#programmes.values()) list.sort((a, b) => a.start - b.start);
	}

	/** The channel's programmes that aren't over: by guide id, else by name. */
	upcoming(channel: { epgId?: string; name: string }, now = Date.now()): Programme[] {
		const list = this.#programmes.get(channel.epgId?.toLowerCase() ?? '') ?? this.#programmes.get(this.#names.get(normalized(channel.name)) ?? '') ?? [];
		return list.filter((p) => p.stop > now);
	}
}
