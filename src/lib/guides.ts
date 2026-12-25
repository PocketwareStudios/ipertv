/** Public playlists can declare a hundred guides, hundreds of megabytes in all: this many are loaded. */
export const MAX_GUIDES = 5;

const code = (value: string) => (value === 'gb' ? 'uk' : value);

/** The country codes a channel names: its `tvg-country` ("CA", "FR;BE"), else the end of its id ("CBCTDT.ca@SD"). */
export function countriesOf(country: string | undefined, id: string | undefined): string[] {
	const named = (country ?? '').toLowerCase().split(/[^a-z]+/).filter((c) => c.length === 2);
	const suffix = /\.([a-z]{2})\d*(?:@.*)?$/i.exec(id ?? '')?.[1].toLowerCase();
	return (named.length ? named : suffix ? [suffix] : []).map(code);
}

/** The words of a guide's path, without the numbers that end them: "/epg/epg_ripper_CA1.xml.gz" → epg, epg, ripper, ca. */
function words(url: string): string[] {
	const path = url.toLowerCase().replace(/^https?:\/\/[^/]*/, '').replace(/[?#].*$/, '').replace(/(\.(xml|gz|php))+$/, '');
	return path.split(/[^a-z0-9]+/).map((w) => code(w.replace(/\d+$/, ''))).filter(Boolean);
}

/**
 * All the guides when there are few. Otherwise one for each of the countries with the most channels,
 * then their other guides; or the first few when no guide names one of these countries.
 */
export function chooseGuides(urls: string[], countries: Map<string, number>): string[] {
	if (urls.length <= MAX_GUIDES) return urls;
	const guides = urls.map((url) => ({ url, words: words(url) }));
	const ranked = [...countries].sort((a, b) => b[1] - a[1]).map(([country]) =>
		// The plainest name first: "CA1" is the country's guide, "RAKUTEN_CA1" a single service's.
		guides.filter((g) => g.words.includes(country)).sort((a, b) => a.words.length - b.words.length)
	);
	const chosen = new Set<string>();
	for (let round = 0; round < Math.max(0, ...ranked.map((r) => r.length)); round++) {
		for (const list of ranked) if (list[round] && chosen.size < MAX_GUIDES) chosen.add(list[round].url);
	}
	if (chosen.size) return [...chosen];
	// "ALL_SOURCES" and the like hold every other guide: far too big to take by default.
	return guides.filter((g) => !g.words.includes('all')).slice(0, MAX_GUIDES).map((g) => g.url);
}
