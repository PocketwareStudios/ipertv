import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

test('the TV guide is asked for again when the network was not ready', async () => {
	const data = (process.env.IPERTV_DATA_DIR = mkdtempSync(join(tmpdir(), 'ipertv-guide-')));
	const { Library } = await import('../server/src/library.ts');
	const time = (at: number) => new Date(at).toISOString().replace(/\D/g, '').slice(0, 14) + ' +0000';
	let asked = 0;
	const provider = createServer((request, response) => {
		if (request.url === '/list.m3u') return response.end('#EXTM3U\n#EXTINF:-1 tvg-id="one",One\nhttp://127.0.0.1/one.m3u8\n');
		if (++asked === 1) return request.socket.destroy();
		const now = Date.now();
		response.end(`<tv><channel id="one"><display-name>One</display-name></channel><programme start="${time(now - 60_000)}" stop="${time(now + 3600_000)}" channel="one"><title>News</title></programme></tv>`);
	});
	await new Promise<void>((resolve) => provider.listen(0, '127.0.0.1', resolve));
	const base = `http://127.0.0.1:${(provider.address() as { port: number }).port}`;
	try {
		const library = new Library();
		await library.add({ kind: 'm3u', type: 'm3u', name: 'Test', url: `${base}/list.m3u`, epgUrl: `${base}/guide.xml` });
		for (const end = Date.now() + 12_000; !library.shelf()?.guideAt && Date.now() < end; ) await new Promise((resolve) => setTimeout(resolve, 100));
		assert.equal(asked, 2);
		assert.ok(library.shelf()!.guideAt > 0);
	} finally {
		provider.closeAllConnections();
		provider.close();
		rmSync(data, { recursive: true, force: true });
	}
});
