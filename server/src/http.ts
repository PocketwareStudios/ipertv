import { timingSafeEqual } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { isIP } from 'node:net';
import { UserError } from './library.ts';

export interface Answer {
	status?: number;
	type: string;
	body: string | Buffer;
	/** Files whose name changes with their content. */
	keep?: boolean;
}

export interface Routes {
	get(path: string, query: URLSearchParams, client: string, agent: string): Answer | undefined | Promise<Answer | undefined>;
	post(path: string, body: Record<string, unknown>, query: URLSearchParams): Promise<unknown>;
}

export const json = (value: unknown, status = 200): Answer => ({ status, type: 'application/json', body: JSON.stringify(value) });

/** This computer or its home network. */
export function isPrivate(address: string): boolean {
	const ip = address.replace(/^::ffff:/i, '');
	if (isIP(ip) === 4) {
		const [a, b] = ip.split('.').map(Number);
		return a === 127 || a === 10 || (a === 172 && b >= 16 && b < 32) || (a === 192 && b === 168) || (a === 169 && b === 254);
	}
	return ip === '::1' || /^f[cd]|^fe[89ab]/i.test(ip);
}

const same = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

async function bodyOf(request: IncomingMessage): Promise<Record<string, unknown>> {
	let text = '';
	for await (const chunk of request.setEncoding('utf8')) {
		text += chunk;
		if (text.length > 64 << 10) throw new UserError('Too long.');
	}
	const value = JSON.parse(text || '{}');
	if (!value || typeof value !== 'object') throw new UserError('Not an object.');
	return value;
}

/** Answers the home network only, and only below the secret `/code/`. */
export function serve(port: number, code: string, routes: Routes): Promise<Server> {
	const server = createServer(async (request, response) => {
		const send = (answer: Answer) => {
			response.writeHead(answer.status ?? 200, {
				'Content-Type': answer.type,
				'Content-Length': Buffer.byteLength(answer.body),
				'Cache-Control': answer.keep ? 'private, max-age=31536000, immutable' : 'no-store',
				'X-Content-Type-Options': 'nosniff',
				'Referrer-Policy': 'no-referrer',
				'X-Frame-Options': 'DENY'
			});
			response.end(request.method === 'HEAD' ? undefined : answer.body);
		};
		try {
			await answerTo(request, response, send);
		} catch (error) {
			if (error instanceof UserError || error instanceof SyntaxError) return send(json({ error: error.message }, 400));
			console.error('request failed:', error);
			if (!response.headersSent) send(json({ error: 'The server had a problem.' }, 500));
		}
	});

	async function answerTo(request: IncomingMessage, response: ServerResponse, send: (answer: Answer) => void) {
		const url = new URL(request.url ?? '/', 'http://localhost');
		const [, given, ...rest] = url.pathname.split('/');
		if (!same(given ?? '', code)) return send({ status: 404, type: 'text/plain', body: 'Not found' });
		if (url.pathname === `/${code}`) return void response.writeHead(302, { Location: `/${code}/` }).end();
		const path = rest.join('/');
		if (request.method === 'GET' || request.method === 'HEAD') {
			const client = (request.socket.remoteAddress ?? '').replace(/^::ffff:/i, '');
			return send((await routes.get(path, url.searchParams, client, request.headers['user-agent'] ?? '')) ?? { status: 404, type: 'text/plain', body: 'Not found' });
		}
		// Other websites can't send this type without asking first.
		if (request.method !== 'POST' || !request.headers['content-type']?.startsWith('application/json')) return send(json({ error: 'Not allowed.' }, 405));
		send(json((await routes.post(path, await bodyOf(request), url.searchParams)) ?? {}));
	}

	server.on('connection', (socket) => {
		if (!isPrivate(socket.remoteAddress ?? '')) socket.destroy();
	});
	server.maxConnections = 200;
	return new Promise((resolve, reject) => server.once('error', reject).listen(port, () => resolve(server)));
}
