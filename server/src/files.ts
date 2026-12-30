import { chmodSync, mkdirSync } from 'node:fs';
import { readFile, rename, rm, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';

/** Where the sources (with their passwords), favorites and saved lists are: only this user can read them. */
export const dataDir = process.env.IPERTV_DATA_DIR ?? join(process.env.XDG_DATA_HOME ?? join(homedir(), '.local/share'), 'ipertv');
mkdirSync(dataDir, { recursive: true, mode: 0o700 });
chmodSync(dataDir, 0o700);

const pathOf = (name: string) => join(dataDir, `${name}.json`);

export async function readJSON<T>(name: string): Promise<T | undefined> {
	try {
		return JSON.parse(await readFile(pathOf(name), 'utf8')) as T;
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== 'ENOENT') console.warn(`${name}.json can't be read: ignored`);
		return undefined;
	}
}

/** One write after the other, each through a second file: a power cut never leaves half a file. */
let writing: Promise<unknown> = Promise.resolve();
export function writeJSON(name: string, value: unknown): Promise<void> {
	const text = JSON.stringify(value);
	const done = writing.then(async () => {
		await writeFile(`${pathOf(name)}.new`, text, { mode: 0o600 });
		await rename(`${pathOf(name)}.new`, pathOf(name));
	});
	writing = done.catch((error) => console.error(`can't save ${name}: ${error.message}`));
	return done;
}

export const removeFile = (name: string) => rm(pathOf(name), { force: true });
