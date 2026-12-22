import fs from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import path from 'node:path';

export async function resolve(specifier, context, nextResolve) {
	if (specifier === 'server-only') {
		return { url: 'data:text/javascript,export default {};', shortCircuit: true };
	}
	if (specifier === 'next/headers') {
		return {
			url: 'data:text/javascript,export const cookies = async () => ({ get: () => (globalThis.__testCookieValue ? { value: globalThis.__testCookieValue } : undefined) });',
			shortCircuit: true,
		};
	}

	if (specifier === 'next/server') {
		return nextResolve('next/server.js', context);
	}

	let cleanSpecifier = specifier;
	let query = '';
	const qIndex = specifier.indexOf('?');
	if (qIndex !== -1) {
		cleanSpecifier = specifier.slice(0, qIndex);
		query = specifier.slice(qIndex);
	}

	if (cleanSpecifier.startsWith('@/')) {
		const resolvedPath = path.resolve(process.cwd(), 'src', cleanSpecifier.slice(2));
		const extensions = ['.ts', '.tsx', '/index.ts', ''];
		for (const ext of extensions) {
			const full = resolvedPath + ext;
			if (fs.existsSync(full) && fs.statSync(full).isFile()) {
				return { url: new URL(`file://${full}${query}`).href, shortCircuit: true };
			}
		}
	}
	return nextResolve(specifier, context);
}

export async function load(url, context, nextLoad) {
	const parsedUrl = new URL(url);
	const pathname = parsedUrl.pathname;

	if (pathname.endsWith('.json')) {
		const content = fs.readFileSync(pathname, 'utf8');
		return {
			format: 'json',
			source: content,
			shortCircuit: true,
		};
	}
	if (pathname.endsWith('.ts') || pathname.endsWith('.tsx')) {
		const content = fs.readFileSync(pathname, 'utf8');
		return {
			format: 'module',
			source: stripTypeScriptTypes(content, { mode: 'transform' }),
			shortCircuit: true,
		};
	}
	return nextLoad(url, context);
}
