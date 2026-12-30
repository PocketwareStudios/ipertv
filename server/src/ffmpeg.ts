import { execFile } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';

export const FFMPEG = process.env.IPERTV_FFMPEG ?? 'ffmpeg';

const run = (args: string[], timeout = 15000) =>
	new Promise<{ ok: boolean; text: string }>((resolve) => {
		execFile(FFMPEG, ['-hide_banner', '-nostdin', ...args], { timeout, maxBuffer: 32 << 20 }, (error, stdout, stderr) =>
			resolve({ ok: !error, text: stdout + stderr })
		);
	});

export interface Encoder {
	name: string;
	/** Before the input. */
	input: string[];
	/** The end of the filter chain. */
	upload: string;
	output: string[];
}

export interface Tools {
	version: string;
	/** For video that browsers can't play. */
	encoder: Encoder;
	/** Reads faster than it plays, but not without a limit (ffmpeg 5.1+). */
	readrate: boolean;
	burst: boolean;
}

/** Also part of the try-out: some chips encode, but not at a given rate. */
export const BITRATE = ['-b:v', '6M', '-maxrate', '8M', '-bufsize', '12M'];

/** Hardware first: converting HD video with the processor alone is too much for many small boxes. */
function encoders(): Encoder[] {
	const cards = existsSync('/dev/dri') ? readdirSync('/dev/dri').filter((n) => n.startsWith('renderD')).sort() : [];
	return [
		// Recent small Intel chips (N95, N100...) only encode in the "low power" way, which has to be asked for.
		...cards.flatMap((card) =>
			[[], ['-low_power', '1']].map((output) => ({
				name: 'h264_vaapi',
				input: ['-vaapi_device', `/dev/dri/${card}`, '-hwaccel', 'vaapi', '-hwaccel_device', `/dev/dri/${card}`],
				upload: 'format=nv12,hwupload',
				output
			}))
		),
		{ name: 'h264_nvenc', input: [], upload: 'format=yuv420p', output: [] },
		{ name: 'h264_videotoolbox', input: ['-hwaccel', 'videotoolbox'], upload: 'format=yuv420p', output: [] },
		{ name: 'h264_v4l2m2m', input: [], upload: 'format=yuv420p', output: [] }
	];
}

const SOFTWARE: Encoder = { name: 'libx264', input: [], upload: 'format=yuv420p', output: ['-preset', 'veryfast', '-tune', 'zerolatency'] };

/** Finds out what this computer's ffmpeg can do, by trying. Throws without ffmpeg. */
export async function inspect(): Promise<Tools> {
	const { ok, text } = await run(['-version']);
	if (!ok) throw new Error(`ffmpeg doesn't run (${FFMPEG}). Install it, e.g. "sudo apt install ffmpeg".`);
	const help = (await run(['-h', 'full'])).text;
	let encoder = SOFTWARE;
	for (const candidate of encoders()) {
		const input = candidate.input.filter((_, i, all) => !['-hwaccel', '-hwaccel_device'].includes(all[i]) && !['-hwaccel', '-hwaccel_device'].includes(all[i - 1]));
		const test = await run([...input, '-f', 'lavfi', '-i', 'testsrc2=s=1280x720:r=25:d=0.4', '-vf', candidate.upload, '-c:v', candidate.name, ...candidate.output, ...BITRATE, '-f', 'null', '-']);
		if (test.ok) {
			encoder = candidate;
			break;
		}
	}
	return { version: /version (\S+)/.exec(text)?.[1] ?? '?', encoder, readrate: /^\s*-readrate\s/m.test(help), burst: /readrate_initial_burst/.test(help) };
}

export interface Track {
	/** ffmpeg's number for the stream. */
	index: number;
	name: string;
}

export interface Input {
	video?: { index: number; codec: string; playable: boolean };
	audio: Track[];
	/** Seconds; 0 when live. */
	duration: number;
}

/** Reads what ffmpeg says of its input, once it has said it all. */
export function readInput(log: string): Input | undefined {
	const end = log.search(/^(Stream mapping:|Output #0)/m);
	if (end === -1) return undefined;
	const text = log.slice(0, end);
	const input: Input = { audio: [], duration: 0 };
	const length = /Duration: (\d+):(\d+):([\d.]+)/.exec(text);
	if (length) input.duration = Number(length[1]) * 3600 + Number(length[2]) * 60 + Number(length[3]);

	// A channel in several qualities has a "program" for each, and lists the same sounds in all of them.
	let program = '';
	let best = { size: 0, program: '' };
	const sounds: (Track & { program: string })[] = [];
	for (const line of text.split('\n')) {
		program = /^\s*Program (\d+)/.exec(line)?.[1] ?? program;
		if (/^\s*No Program/.test(line)) program = '';
		const [, index, language, kind, rest] = /Stream #0:(\d+)(?:\[[^\]]*\])?(?:\((\w+)\))?: (Video|Audio): (.*)/.exec(line) ?? [];
		if (!index) continue;
		if (kind === 'Audio') {
			sounds.push({ index: Number(index), name: soundName(language, rest), program });
			continue;
		}
		if (/attached pic/.test(rest)) continue;
		const [, w, h] = /, (\d{2,5})x(\d{2,5})/.exec(rest) ?? [];
		const size = Number(w ?? 1) * Number(h ?? 1);
		// ffmpeg takes the biggest one, too.
		if (size <= best.size) continue;
		best = { size, program };
		const codec = /^\w+/.exec(rest)?.[0] ?? '';
		// 10-bit and 4:2:2 H.264 are for studios: browsers don't play them.
		input.video = { index: Number(index), codec, playable: codec === 'h264' && !/yuv4(22|44)|p10|High 10/.test(rest) };
	}
	const own = sounds.filter((t) => t.program === best.program);
	const names = new Set<string>();
	for (const { index, name } of own.length ? own : sounds) {
		if (!names.has(name)) input.audio.push({ index, name });
		names.add(name);
	}
	return input;
}

const LANGUAGES = new Intl.DisplayNames(['en'], { type: 'language', fallback: 'none' });
/** The older codes that broadcasters still use. */
const OLD: Record<string, string> = { fre: 'fra', ger: 'deu', dut: 'nld', chi: 'zho', gre: 'ell', cze: 'ces', rum: 'ron', per: 'fas', alb: 'sqi', arm: 'hye', baq: 'eus', geo: 'kat', ice: 'isl', mac: 'mkd', may: 'msa', slo: 'slk', wel: 'cym' };

function soundName(language: string | undefined, rest: string): string {
	const code = language && language !== 'und' ? (OLD[language] ?? language) : '';
	let name = code;
	try {
		name = (code && LANGUAGES.of(code)) || code;
	} catch {
		// not a language code: shown as it is
	}
	const described = /visual impaired|descriptions/.test(rest) ? 'described' : '';
	return [name, described, /\d Hz, ([^,(]+)/.exec(rest)?.[1].trim()].filter(Boolean).join(' · ') || 'Sound';
}

/** Why it didn't work, for people. ffmpeg's own words may hold the stream's address, and so the password. */
export function reason(log: string): string {
	if (/\b(401|403)\b|Unauthorized|Forbidden/i.test(log)) return 'The provider refused it. Is the membership in use on another device?';
	if (/\b404\b|Not Found/i.test(log)) return 'The provider no longer has this stream.';
	if (/\b(5\d\d)\b Server|Server returned 5|5XX/i.test(log)) return "The provider's server has a problem.";
	if (/timed out|Connection refused|No route|resolve|Network is unreachable/i.test(log)) return "The provider doesn't answer.";
	return 'The stream did not start.';
}
