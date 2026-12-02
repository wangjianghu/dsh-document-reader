// Client regression suite — component-level tests in jsdom.
// Run from the vendor build dir:   cd /tmp/dsh-vendor-build && node <plugin>/tools/client-test.mjs
// NOTE: react-dom must be required AFTER jsdom globals are installed (see smoke-test.mjs).
import * as fs from 'node:fs';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';

const require = createRequire(pathToFileURL(process.cwd() + '/'));
const { JSDOM } = require('jsdom');

const dom = new JSDOM('<!doctype html><html><body><div id="host"></div></body></html>', { pretendToBeVisual: true, url: 'http://localhost/' });
global.window = dom.window;
global.document = dom.window.document;
global.localStorage = dom.window.localStorage;
global.requestAnimationFrame = (cb) => setTimeout(cb, 0);
global.AbortController = dom.window.AbortController;
global.DOMParser = dom.window.DOMParser;
global.NodeFilter = dom.window.NodeFilter;
global.getComputedStyle = dom.window.getComputedStyle.bind(dom.window);
// jsdom lacks scrollIntoView; stub it for search-focus code paths
dom.window.Element.prototype.scrollIntoView = dom.window.Element.prototype.scrollIntoView || (() => {});
if (typeof global.URL.createObjectURL !== 'function') global.URL = dom.window.URL;
if (typeof global.TextDecoder === 'undefined') global.TextDecoder = dom.window.TextDecoder;

// react-dom AFTER jsdom globals (load-order trap, see smoke-test.mjs)
const React = require('react');
const { createRoot } = require('react-dom/client');
const { act } = require('react-dom/test-utils');

process.on('unhandledRejection', (e) => { console.log('UNHANDLED:', (e?.stack || String(e)).split('\n').slice(0, 3).join(' | ')); });
// ---------- tiny runner ----------
const results = [];
const check = (name, cond, detail = '') => {
	results.push({ name, ok: !!cond });
	console.log(`${cond ? 'PASS' : 'FAIL'}: ${name}${cond ? '' : ` — ${detail}`}`);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// v1.0.71: a React duplicate-key warning is a FAILURE, not noise — a duplicated key
// can duplicate or drop a row (v1.0.70 printed seven of them per run unnoticed).
const dupKeyWarnings = [];
const origConsoleError = console.error;
console.error = (...a) => { const s = a.map(String).join(' '); if (/Encountered two children with the same key/.test(s)) dupKeyWarnings.push(String(a[1] ?? '?')); else origConsoleError(...a); };
// v1.0.71: how the renderer numbers every ordered list item, versus the number
// written in the source line — 0 = "source numbers track the numbers CSS draws".
const numberingMismatch = (doc) => {
		if (!RealMarkdownIt) return 0;
		const real = new RealMarkdownIt({ html: false, linkify: false, typographer: false, breaks: true });
		const lines = doc.split('\n');
		const stack = [];
		let bad = 0;
		for (const t of real.parse(doc, {})) {
			if (t.type === 'ordered_list_open') stack.push(Number(t.attrGet('start') ?? 1));
			else if (t.type === 'ordered_list_close') stack.pop();
			else if (t.type === 'list_item_open' && stack.length > 0) {
				const src = Number((/^\s*(\d{1,9})[.)]/.exec(lines[t.map[0]] ?? '') ?? [])[1]);
				if (src !== stack[stack.length - 1]) bad += 1;
				stack[stack.length - 1] += 1;
			}
		}
		return bad;
	};

// ---------- mock file system ----------
const encoder = new TextEncoder();
const files = new Map(); // path -> { status, body }  (body: string | ArrayBuffer)
const routeHandlers = new Map(); // suffix -> async (url, opts) => Response-like | null
const respond = (status, body, extra = {}) => ({ status, ok: status < 400, arrayBuffer: async () => (body instanceof ArrayBuffer ? body : encoder.encode(String(body)).buffer), text: async () => String(body ?? ''), json: async () => { try { return JSON.parse(String(body ?? '{}')); } catch { return {}; } }, ...extra });
global.fetch = async (url, opts = {}) => {
	url = String(url);
	for (const [suffix, handler] of routeHandlers) {
		if (url.includes(suffix)) {
			const out = await handler(url, opts);
			if (out) return out;
		}
	}
	if (url.includes('/file/')) {
		const path = decodeURIComponent(url.slice(url.indexOf('/file/') + '/file/'.length));
		const entry = files.get(path);
		if (!entry) return respond(404, JSON.stringify({ error: 'not found' }));
		if (opts.method === 'HEAD') return respond(entry.status ?? 200, '');
		return respond(entry.status ?? 200, entry.body);
	}
	return respond(200, '{}');
};
dom.window.fetch = global.fetch;

// ---------- plugin setup ----------
let capturedFactory;
global.window.__ModuleLoader__ = { load: (m) => { capturedFactory = m.factory; } };
const source = fs.readFileSync(new URL('../client.js', import.meta.url), 'utf8');
// `navigator` is shadowed explicitly: Node ≥21 exposes a non-writable global
// navigator without the Clipboard API, so the bundle's bare `navigator` must
// be pinned to jsdom's (where the test can mock `clipboard`).
new Function('window', 'document', 'localStorage', 'requestAnimationFrame', 'navigator', source)(
	global.window, global.document, global.localStorage, global.requestAnimationFrame, dom.window.navigator);

// Real markdown-it (from the vsix extract) powers parse/renderer.render for
// the WYSIWYG line-level groups; `render` stays mocked so existing block
// assertions keep their exact html expectations.
let RealMarkdownIt = null;
try {
	// createRequire's require wants a plain path (URL objects throw "Invalid URL")
	const realMdPath = decodeURIComponent(new URL('../vsix-extract/extension/dist/node_modules/markdown-it/dist/index.cjs.js', import.meta.url).pathname);
	RealMarkdownIt = require(realMdPath);
} catch {
	// v2.0.0: outside the development tree (CI, the published repository) the VSIX extract is not there —
	// take markdown-it from the environment the suite runs in (CI installs it next to jsdom and react)
	try { RealMarkdownIt = require('markdown-it'); } catch { /* optional */ }
}

const fakeVendor = {
	MarkdownIt: class MarkdownIt {
		constructor(opts) {
			if (RealMarkdownIt) {
				this._real = new RealMarkdownIt(opts);
				this.renderer = this._real.renderer;
				this.options = this._real.options;
				this.parse = (src, env) => this._real.parse(src, env);
				this.block = this._real.block; this.inline = this._real.inline; this.core = this._real.core; this.utils = this._real.utils; // v1.0.90: the plugin registers rules on all three rulers
			} else {
				this.renderer = { rules: {}, render: () => '' };
			}
		}
		render(text, env) {
			if (globalThis.__DR_REAL_RENDER__ && this._real) return this._real.render(text, env); // v1.0.90 scenes: the real pipeline, rules included
			if (env?.outline) {
				let off = 0;
				for (const line of text.split('\n')) {
					const m = /^(#{1,6})\s+(.*)$/.exec(line);
					if (m) env.outline.push({ level: m[1].length, text: m[2].trim(), id: `ln-${off}` });
					off += line.length + 1;
				}
			}
			return text.split('\n').map((line) => (line.startsWith('# ')
				? `<h1>${line.slice(2)}</h1>` : `<p>${line}</p>`)).join('');
		}
	},
	JSZip: require('jszip'),
	loadDocx: () => ({ renderAsync: async () => {} }),
};
// v1.0.80: the right sidebar's two optional services. apply(ctx) runs at load
// time (further down), so these fakes must exist BEFORE it — the plugin takes
// both through ctx.get() and skips the right-tab feature when they are absent.
const registeredRightTabs = []; // every sidebarRightTabs.register(definition)
const liveRightTabs = []; // { definition } of the registrations whose withdraw has not been called (v1.0.89: the type is re-registered whenever settings are saved)
const fakeSidebarRightTabs = { register: (definition) => { registeredRightTabs.push(definition); const live = { definition }; liveRightTabs.push(live); return () => { const at = liveRightTabs.indexOf(live); if (at >= 0) liveRightTabs.splice(at, 1); }; } };
const rightbarCalls = []; // every sidebarRight navigation call: { method, args }
const recordRightbar = (method) => (...args) => { rightbarCalls.push({ method, args }); };
const fakeSidebarRight = { openResourceIn: recordRightbar('openResourceIn'), openResource: recordRightbar('openResource'), openTab: recordRightbar('openTab') };
const registeredSlotOptions = []; // every slots.register(options, Component): v1.0.80 checks the right tab's slot key
const layoutCalls = []; // every layout.selectPanel(id): "open in the reader panel" must activate it
const componentRefs = {};
// the shipped version is read from the bundle source, so a bump needs no edit here
const CLIENT_VERSION = /const CLIENT_VERSION = '([^']+)'/.exec(source)?.[1];
// v1.0.131: the repository the settings footer links to — pinned as literals (independent review W1):
// read back from the bundle source, the footer checks would pass with any address
const REPO = 'https://github.com/wangjianghu/dsh-document-reader';
const registeredLocales = {};
const registeredShortcuts = [];
const registeredSources = [];
const fakeInputTriggers = { registerSource: (s) => { registeredSources.push(s); return () => {}; } };
// v1.0.81: the official context menu (optional service). It is OFF for the ctx applied
// at load time: that apply() must take the "service absent" road, so every scene before
// the context-menu block keeps the reader's own menu. The context-menu scenes switch it
// on and apply() a ctx of their own. `uiWorkspace` (v1.0.82) is always there — the
// "related sessions" rows click through it.
let contextMenusOn = false;
const registeredMenus = []; // every contextMenus.register(contribution)
const menuOpens = []; // every contextMenus.open(target, point)
const fakeContextMenus = {
	register: (contribution) => { registeredMenus.push(contribution); return () => {}; },
	open: (target, point) => { menuOpens.push({ target, point }); },
};
const openedSessions = []; // every uiWorkspace.openSession(id)
const fakeUiWorkspace = { openSession: (id) => { openedSessions.push(id); } };
// v1.0.84: the action-card body registry (optional service — an experimental package the
// desktop profile does not assemble). It is OFF for the ctx applied at load time, for the
// same reason as the context menu; the card scenes switch it on / apply() a ctx of their own.
let actionCardsOn = false;
const registeredCardBodies = []; // every actionCards.register(descriptor)
const fakeActionCards = { register: (descriptor) => { registeredCardBodies.push(descriptor); return () => {}; } };
const services = {
	inputTriggers: fakeInputTriggers, sidebarRightTabs: fakeSidebarRightTabs, sidebarRight: fakeSidebarRight, uiWorkspace: fakeUiWorkspace,
};
const ctx = {
	effect: (fn) => { try { fn(); } catch {} return () => {}; },
	get: (name) => services[name] ?? (name === 'contextMenus' && contextMenusOn ? fakeContextMenus : undefined) ?? (name === 'actionCards' && actionCardsOn ? fakeActionCards : undefined),
	shortcuts: { register: (c) => { registeredShortcuts.push(c); return () => {}; } },
	logger: { warn: () => {} },
	locale: { register: (ns, locale, dict) => { registeredLocales[locale] = dict; return () => {}; }, bind: () => (key) => key },
	slots: {
		inject: (name, cb) => { try { cb(); } catch (e) { console.error('inject failed', name, e.message); } },
		register: (options, Component) => { componentRefs[options.name] = Component; if (options.key) componentRefs[`${options.name}#${options.key}`] = Component; registeredSlotOptions.push(options); return () => {}; }, // keyed alias: two command cards share one slot
	},
	layout: { selectPanel: (id) => { layoutCalls.push(id); } },
};
const requireStub = (spec) => { if (spec === 'react') return React; throw new Error('unexpected require: ' + spec); };
const fakeKatex = { css: '.katex{font:normal 1.2em KaTeX_Main,Times New Roman,serif}@font-face{font-family:KaTeX_Main;src:url(fonts/KaTeX_Main-Regular.woff2) format("woff2")}', katex: { renderToString: (tex, opts = {}) => { if (/\bad\b/u.test(tex)) throw new Error('KaTeX parse error: ad'); return `<span class="katex fake-katex" data-display="${opts.displayMode ? '1' : '0'}">${tex.replace(/</gu, '&lt;')}</span>`; } } }; // v1.0.110: stands in for the KaTeX chunk (the real one is 286 KiB of KaTeX)
requireStub.async = async (spec) => (String(spec).includes('katex') ? fakeKatex : fakeVendor);
capturedFactory(requireStub).apply(ctx);

const Panel = componentRefs['main'];
const pureSeam = window.__drPure; // v1.0.129: the FIRST module instance's helpers — later scenes evaluate the bundle again and re-point window.__drPure
if (!Panel) { console.error('main panel not registered'); process.exit(1); }
global.IS_REACT_ACT_ENVIRONMENT = true;
const root = createRoot(document.getElementById('host'));
await act(async () => { root.render(React.createElement(Panel)); });
const rootEl = document.getElementById('host');

const typeIntoPath = async (value) => {
	const input = rootEl.querySelector('.dr-path');
	const setter = Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value').set;
	await act(async () => {
		setter.call(input, value);
		input.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
	});
	await act(async () => {
		input.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
	});
	await act(async () => { await sleep(60); });
};
const openFile = async (path, body, extra = {}) => {
	files.set(path, { status: 200, body, ...extra });
	await typeIntoPath(path);
	await act(async () => { await sleep(40); });
};
const btnByTitle = (title) => [...rootEl.querySelectorAll('.dr-btn')].find((b) => b.getAttribute('title') === title || b.getAttribute('aria-label') === title);
const searchInput = () => rootEl.querySelector('.dr-viewbar input[type="search"]');
const setSearch = async (value) => {
	const el = searchInput();
	const setter = Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value').set;
	await act(async () => {
		setter.call(el, value);
		el.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
	});
};
const pressEnter = async (shift = false) => {
	await act(async () => {
		searchInput().dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Enter', shiftKey: shift, bubbles: true }));
	});
	await act(async () => { await sleep(20); });
};

// ---------- 1. markdown basics ----------
files.set('/tmp/r1.md', { status: 200, body: '# Title One\n\nhello world hello' });
await typeIntoPath('/tmp/r1.md');
await act(async () => { await sleep(80); });
const art1 = rootEl.querySelector('.dr-md');
check('md: renders heading', !!art1?.querySelector('h1'));
check('md: title bar shows filename', rootEl.querySelector('.dr-rename-name')?.textContent === 'r1.md');

// ---------- 2. scroll position save + restore ----------
{
	const scroll = rootEl.querySelector('.dr-scroll');
	await act(async () => {
		scroll.scrollTop = 500;
		scroll.dispatchEvent(new dom.window.Event('scroll', { bubbles: true }));
	});
	await act(async () => { await sleep(380); });
	const saved = JSON.parse(localStorage.getItem('dsh-doc-reader:pos:/tmp/r1.md') ?? 'null');
	check('scroll: persisted after 300ms debounce', saved && saved.scrollTop === 500 && saved.kind === 'markdown', JSON.stringify(saved));
	await openFile('/tmp/r1.md', '# Title One\n\nhello world hello');
	await act(async () => { await sleep(40); });
	check('scroll: restored on reopen', rootEl.querySelector('.dr-scroll')?.scrollTop === 500, `got ${rootEl.querySelector('.dr-scroll')?.scrollTop}`);
}

// ---------- 3. font size persistence ----------
{
	const plus = btnByTitle('panel.fontBigger');
	await act(async () => { plus.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
	await act(async () => { await sleep(20); });
	const saved = JSON.parse(localStorage.getItem('dsh-doc-reader:pos:/tmp/r1.md') ?? 'null');
	check('font: persisted with position', saved?.fontSize === (saved?.fontSize ?? 0) && typeof saved?.fontSize === 'number', JSON.stringify(saved));
}

// ---------- 4. DOM search: highlight + navigate ----------
{
	await setSearch('hello');
	await pressEnter();
	const marks = rootEl.querySelectorAll('mark.dr-mark');
	check('search: highlights matches', marks.length === 2, `got ${marks.length}`);
	check('search: count badge shows n/m', rootEl.querySelector('.dr-count')?.textContent === '1/2', rootEl.querySelector('.dr-count')?.textContent);
	const next = btnByTitle('panel.searchNext');
	await act(async () => { next.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
	check('search: navigate moves active', rootEl.querySelectorAll('mark.dr-mark.active').length === 1 && marks[1].classList.contains('active'));
}

// ---------- 5. text view chunking (>512KB) ----------
{
	const big = ('line of text content\n').repeat(30000); // 21B x 30000 = 630KB > 512KB
	await openFile('/tmp/big.log', big);
	await act(async () => { await sleep(60); });
	const chunks = rootEl.querySelectorAll('.dr-text > div');
	check('text: >512KB chunked', chunks.length > 3, `got ${chunks.length}`);
	check('text: chunk content intact', rootEl.querySelector('.dr-text')?.textContent?.length > 500000);
}

// ---------- 6. giant markdown degrades to plain ----------
{
	const huge = `# big\n${'para text\n'.repeat(600000)}`; // >4MB
	await openFile('/tmp/huge.md', huge);
	await act(async () => { await sleep(120); });
	const pre = rootEl.querySelector('.dr-text');
	const badge = [...rootEl.querySelectorAll('.dr-badge')].some((b) => b.textContent === 'panel.mdPlainMode');
	check('md: >4MB degrades to plain pre', !!pre);
	check('md: plain-mode badge shown', badge);
}

// ---------- 7. edit mode: enter, search, layout, save ----------
{
	files.set('/tmp/edit.txt', { status: 200, body: 'alpha beta\ngamma delta\n' });
	await typeIntoPath('/tmp/edit.txt');
	await act(async () => { await sleep(80); });
	const editBtn = btnByTitle('panel.editDocument');
	await act(async () => { editBtn.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
	await act(async () => { await sleep(20); });
	const area = rootEl.querySelector('.dr-editor');
	check('edit: textarea mounted', !!area);
	// layout: search input before flex spacer before exit-edit button
	const bar = [...rootEl.querySelector('.dr-viewbar').children];
	const searchIdx = bar.findIndex((el) => el.tagName === 'INPUT');
	const exitIdx = bar.findIndex((el) => el.tagName === 'BUTTON' && (el.getAttribute('aria-label') || el.getAttribute('title')) === 'panel.exitEdit');
	check('edit: exit/save pushed right', searchIdx >= 0 && exitIdx > searchIdx && bar.slice(searchIdx + 1, exitIdx).some((el) => el.tagName === 'SPAN' && !!el.style.flex && !el.className));
	// search in editor
	await setSearch('beta');
	await pressEnter();
	check('edit-search: selection on match', area.selectionStart === 6 && area.selectionEnd === 10, `sel ${area.selectionStart}-${area.selectionEnd}`);
	// modify + save
	const setter = Object.getOwnPropertyDescriptor(dom.window.HTMLTextAreaElement.prototype, 'value').set;
	await act(async () => {
		setter.call(area, 'alpha beta CHANGED');
		area.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
	});
	await act(async () => { await sleep(20); });
	let savedBody = null;
	routeHandlers.set('/save', async (url, opts) => {
		if (opts.method !== 'POST') return null;
		savedBody = JSON.parse(opts.body);
		return respond(200, JSON.stringify({ ok: true }));
	});
	const saveBtn = btnByTitle('panel.save');
	check('edit: save enabled when dirty', saveBtn && !saveBtn.disabled);
	await act(async () => { saveBtn.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
	await act(async () => { await sleep(40); });
	check('edit: save posts content', savedBody?.content === 'alpha beta CHANGED' && savedBody?.baseContent === 'alpha beta\ngamma delta\n', JSON.stringify(savedBody && { base: savedBody.baseContent, content: savedBody.content }));
	routeHandlers.delete('/save');
}

// ---------- 7b. edit mode shows live outline from the draft ----------
{
	// v1.0.90: the WYSIWYG editor is the default — this scene wants the source editor
	localStorage.setItem('dsh-doc-reader:settings', JSON.stringify({ mdWysiwyg: false }));
	localStorage.removeItem('dsh-doc-reader:session');
	for (const k of Object.keys(localStorage)) if (k.startsWith('dsh-doc-reader:draft:')) localStorage.removeItem(k);
	await act(async () => { root.render(React.createElement(Panel, { key: 'outline-source' })); });
	files.set('/tmp/outline.md', { status: 200, body: '# Alpha\n\nbody\n## Beta\nmore' });
	await typeIntoPath('/tmp/outline.md');
	await act(async () => { await sleep(80); });
	const editBtn = btnByTitle('panel.editDocument');
	await act(async () => { editBtn.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
	await act(async () => { await sleep(20); });
	// through the debounce window the preview outline must stay mounted (no flicker)
	const earlyAside = rootEl.querySelector('aside');
	check('edit-outline: sidebar stays through debounce', !!earlyAside
		&& [...(earlyAside?.querySelectorAll('button') ?? [])].some((b) => b.getAttribute('title') === 'Alpha'));
	await act(async () => { await sleep(350); }); // debounce 300ms
	const aside = rootEl.querySelector('aside');
	const betaBtn = [...(aside?.querySelectorAll('button') ?? [])].find((b) => b.getAttribute('title') === 'Beta');
	check('edit-outline: items appear while editing', !!betaBtn);
	if (betaBtn) {
		await act(async () => { betaBtn.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
		const area = rootEl.querySelector('.dr-editor');
		check('edit-outline: jump puts caret at heading start', area.selectionStart === 14, `sel=${area.selectionStart}`);
	}
	// exit edit to restore preview outline path
	const exitBtn = btnByTitle('panel.exitEdit');
	await act(async () => { exitBtn.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
	await act(async () => { await sleep(30); });
}

// ---------- 8. rename: escape then enter still commits ----------
{
	files.set('/tmp/rename.md', { status: 200, body: 'x' });
	await typeIntoPath('/tmp/rename.md');
	await act(async () => { await sleep(60); });
	const titleBtn = rootEl.querySelector('.dr-rename-btn');
	await act(async () => { titleBtn.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
	await act(async () => { await sleep(10); });
	let input = rootEl.querySelector('.dr-rename-input');
	await act(async () => {
		input.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
	});
	await act(async () => { await sleep(10); });
	const titleBtn2 = rootEl.querySelector('.dr-rename-btn'); // re-query: old node was detached
	await act(async () => { titleBtn2.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
	await act(async () => { await sleep(10); });
	input = rootEl.querySelector('.dr-rename-input');
	check('rename: input reopens after escape', !!input);
	const setter = Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value').set;
	await act(async () => {
		setter.call(input, 'renamed-target');
		input.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
	});
	let renameBody = null;
	routeHandlers.set('/rename', async (url, opts) => {
		if (opts.method !== 'POST') return null;
		renameBody = JSON.parse(opts.body);
		return respond(200, JSON.stringify({ ok: true, path: '/tmp/renamed-target.md' }));
	});
	await act(async () => {
		input.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
	});
	await act(async () => { await sleep(40); });
	check('rename: commits after prior escape (cancelledRef reset)', renameBody?.name === 'renamed-target', JSON.stringify(renameBody));
	routeHandlers.delete('/rename');
	files.set('/tmp/renamed-target.md', { status: 200, body: 'x' });
}

// ---------- 9. epub pipeline ----------
{
	const JSZip = require('jszip');
	const zip = new JSZip();
	zip.file('mimetype', 'application/epub+zip');
	zip.file('META-INF/container.xml', '<?xml version="1.0"?><container xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/content.opf"/></rootfiles></container>');
	zip.file('OEBPS/content.opf', '<?xml version="1.0"?><package xmlns="http://www.idpf.org/2007/opf" version="3.0"><manifest>'
		+ '<item id="c1" href="ch1.xhtml" media-type="application/xhtml+xml"/><item id="c2" href="ch2.xhtml" media-type="application/xhtml+xml"/>'
		+ '<item id="img" href="pic.png" media-type="image/png"/></manifest>'
		+ '<spine><itemref idref="c1"/><itemref idref="c2"/></spine></package>');
	zip.file('OEBPS/ch1.xhtml', '<?xml version="1.0"?><html xmlns="http://www.w3.org/1999/xhtml"><body><h1>第一章</h1><p>epub content</p><img src="pic.png"/><img data-src="pic.png"/><script>alert(1)</script><p onclick="evil()">x</p></body></html>');
	zip.file('OEBPS/ch2.xhtml', '<?xml version="1.0"?><html xmlns="http://www.w3.org/1999/xhtml"><body><p>第二章 body</p></body></html>');
	zip.file('OEBPS/pic.png', Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c626001000000ffff03000006000557bfabd40000000049454e44ae426082', 'hex'));
	await openFile('/tmp/book.epub', await zip.generateAsync({ type: 'arraybuffer' }));
	await act(async () => { await sleep(150); });
	const eart = rootEl.querySelector('.dr-md');
	check('epub: chapter renders', !!eart?.textContent?.includes('第一章'));
	check('epub: script stripped', !eart?.querySelector('script'));
	check('epub: onclick stripped', !eart?.querySelector('[onclick]'));
	console.log('EPUBDBG img:', rootEl.querySelector('.dr-md img')?.outerHTML?.slice(0,120));
	check('epub: image -> blob url', (eart?.querySelector('img')?.getAttribute('src') || '').startsWith('blob:'));
	check('epub: data-src image normalized to blob', [...(eart?.querySelectorAll('img') ?? [])].every((im) => (im.getAttribute('src') || '').startsWith('blob:')));
	const next = btnByTitle('panel.nextPage');
	await act(async () => { next.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
	await act(async () => { await sleep(150); });
	check('epub: chapter navigation', rootEl.querySelector('.dr-md')?.textContent?.includes('第二章'));
}

	// gbk-encoded epub chapter decodes via sniffing
	{
		const JSZip = require('jszip');
		const zip2 = new JSZip();
		zip2.file('mimetype', 'application/epub+zip');
		zip2.file('META-INF/container.xml', '<?xml version="1.0"?><container xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="b.opf"/></rootfiles></container>');
		zip2.file('b.opf', '<?xml version="1.0"?><package xmlns="http://www.idpf.org/2007/opf" version="2.0"><manifest><item id="c" href="c.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="c"/></spine></package>');
		const gbkBody = new Uint8Array([0x3c, 0x68, 0x74, 0x6d, 0x6c, 0x3e, 0x3c, 0x62, 0x6f, 0x64, 0x79, 0x3e, 0x3c, 0x70, 0x3e, 0xd6, 0xd0, 0xce, 0xc4, 0xc4, 0xda, 0xc8, 0xdd, 0x3c, 0x2f, 0x70, 0x3e, 0x3c, 0x2f, 0x62, 0x6f, 0x64, 0x79, 0x3e, 0x3c, 0x2f, 0x68, 0x74, 0x6d, 0x6c, 0x3e]); // <html><body><p>中文内容</p></body></html> in GBK
		zip2.file('c.xhtml', gbkBody);
		files.set('/tmp/gbk-book.epub', { status: 200, body: await zip2.generateAsync({ type: 'arraybuffer' }) });
		await typeIntoPath('/tmp/gbk-book.epub');
		await act(async () => { await sleep(150); });
			check('epub: gbk chapter decoded', rootEl.querySelector('.dr-md')?.textContent?.includes('中文内容'), rootEl.querySelector('.dr-md')?.textContent?.slice(0, 40));
	}

// ---------- 10. html view: sanitize + image rewrite ----------
{
	files.set('/tmp/img/pic.jpg', { status: 200, body: 'jpegbytes' });
	await openFile('/tmp/page.html', '<html><body><h2>Local page</h2><img src="img/pic.jpg"/><a href="javascript:evil()">bad</a><a href="java&#9;script:evil()">tab</a><video src="https://evil/x.mp4" poster="https://evil/p.jpg"></video><script>evil()</script></body></html>');
	await act(async () => { await sleep(80); });
	const hart = rootEl.querySelector('.dr-md');
	check('html: renders sanitized', !!hart?.querySelector('h2'));
	check('html: script removed', !hart?.querySelector('script'));
	check('html: relative image rewritten to file route', (hart?.querySelector('img')?.getAttribute('src') || '').includes('/doc-reader/'));
	const badLink = hart?.querySelector('a');
	check('html: javascript: href stripped', badLink && !badLink.getAttribute('href'));
	const links = hart?.querySelectorAll('a') ?? [];
	check('html: tab-variant javascript: stripped', [...links].every((a) => !/^\s*java/i.test(a.getAttribute('href') || '')));
	check('html: video element removed', !hart?.querySelector('video'));
}

// ---------- 11. handoff: kind filter ----------
{
	const Handoff = componentRefs['sidebar.right.tab.document.actions'];
	const mount = async (p) => {
		const host = document.createElement('div');
		document.body.appendChild(host);
		const r2 = createRoot(host);
		await act(async () => { r2.render(React.createElement(Handoff, { absolutePath: p })); });
		return host;
	};
	const good = await mount('/tmp/x.pdf');
	const bad = await mount('/tmp/x.exe');
	check('handoff: button for supported kind', !!good.querySelector('button'));
	check('handoff: hidden for unsupported kind', bad.childElementCount === 0);
}

// ---------- 14. GBK decode ----------
{
	const GBK_BYTES = new Uint8Array([0xC4, 0xE3, 0xBA, 0xC3, 0x0A]).buffer;
	await openFile('/tmp/gbk2.log', GBK_BYTES);
	await act(async () => { await sleep(60); });
	check('gbk: decoded', rootEl.querySelector('.dr-text')?.textContent?.includes('你好'), JSON.stringify(rootEl.querySelector('.dr-text')?.textContent?.slice(0, 20)));
}


// ---------- 12. open race: slow first probe loses ----------
{
	let resolveSlow;
	files.set('/tmp/slow.md', { status: 200, body: '# slow' });
	files.set('/tmp/fast.md', { status: 200, body: '# fast' });
	const origFetch = global.fetch;
	global.fetch = async (url, opts = {}) => {
		if (String(url).includes(encodeURIComponent('/tmp/slow.md'))) {
			await new Promise((r) => { resolveSlow = r; });
			return origFetch(url, opts);
		}
		return origFetch(url, opts);
	};
	dom.window.fetch = global.fetch;
	await typeIntoPath('/tmp/slow.md'); // input chain completes; the probe stays hung
	await typeIntoPath('/tmp/fast.md');
	await act(async () => { await sleep(40); });
	resolveSlow();
	await act(async () => { await sleep(200); }); // let the late slow-chain finish so later scenes are not disturbed
	check('race: last open wins', rootEl.querySelector('.dr-rename-name')?.textContent === 'fast.md', rootEl.querySelector('.dr-rename-name')?.textContent);
	global.fetch = origFetch;
	dom.window.fetch = origFetch;
}

// ---------- 13. recent list updates + dead entry pruning ----------
{
	const before = JSON.parse(localStorage.getItem('dsh-doc-reader:recent') ?? '[]');
	check('recent: opens recorded', before.some((e) => e.path === '/tmp/fast.md'));
}

// ---------- 15. language switch ----------
{
	// version marker: distinguishes a stale cached bundle from a code bug
	check('version: panel root carries client version', rootEl.querySelector('.dr-panel')?.getAttribute('data-doc-reader-version') === CLIENT_VERSION,
		rootEl.querySelector('.dr-panel')?.getAttribute('data-doc-reader-version') ?? 'missing');
	const gear = btnByTitle('panel.settings');
	await act(async () => { gear.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
	check('version: settings dialog shows client version', rootEl.querySelector('[data-doc-reader-client-version]')?.textContent === `v${CLIENT_VERSION}`);
	check('version: blank-row hover pill matches one text line box (1em x line-height)', /.dr-ww-blank\{min-height:calc\(1em\*var\(--dr-line-height,1\.7\)\)/.test(fs.readFileSync(new URL('../client.js', import.meta.url), 'utf8')));
	const select = rootEl.querySelector('select');
	const setSelect = Object.getOwnPropertyDescriptor(dom.window.HTMLSelectElement.prototype, 'value').set;
	await act(async () => {
		setSelect.call(select, 'zh-tw');
		select.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
	});
	const saveBtn = [...rootEl.querySelectorAll('button')].find((b) => (b.getAttribute('aria-label') || b.getAttribute('title')) === 'panel.save');
	await act(async () => { saveBtn.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
	await act(async () => { await sleep(30); });
	const logo = rootEl.querySelector('.dr-logo')?.textContent ?? '';
	check('lang: panel switches to zh-tw', logo.includes('筆記閱讀器'), logo);
	// switch back to auto (UI is in zh-tw now, so button titles are Traditional Chinese)
	const gear2 = [...rootEl.querySelectorAll('button')].find((b) => ['title', 'aria-label'].some((a) => b.getAttribute(a) === '設定' || b.getAttribute(a) === 'panel.settings'));
	await act(async () => { gear2.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
	const sel2 = rootEl.querySelector('select');
	await act(async () => {
		setSelect.call(sel2, 'auto');
		sel2.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
	});
	const save2 = [...rootEl.querySelectorAll('button')].find((b) => b.getAttribute('title') === '儲存');
	await act(async () => { save2.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
	await act(async () => { await sleep(30); });
	check('lang: back to follow-DSH', (rootEl.querySelector('.dr-logo')?.textContent ?? '').includes('panel.title'));
}


// ---------- 16. AI/DSH integration: active report ----------
{
	let activePosts = [];
	routeHandlers.set('/active', async (url, opts) => {
		if (opts.method === 'POST') { try { activePosts.push(JSON.parse(opts.body)); } catch { /* ignore */ } }
		return respond(200, JSON.stringify({ ok: true }));
	});
	files.set('/tmp/ai.md', { status: 200, body: '# Alpha\n\nhello world\n' });
	await typeIntoPath('/tmp/ai.md');
	await act(async () => { await sleep(80); });
	check('ai-active: opening reports the document', activePosts.some((e) => e.path === '/tmp/ai.md'));
}

// ---------- 17. AI/DSH integration: tool-view card bridges to the reader ----------
{
	const ToolView = componentRefs['tool.call.toolview'];
	check('ai-toolcard: component registered', typeof ToolView === 'function');
	await act(async () => {
		root.render(React.createElement(ToolView, { call: { name: 'doc_reader', arguments: { action: 'read', path: '/tmp/ai.md' }, result: '# Alpha\nhello world preview' } }));
	});
	let card = rootEl.querySelector('[data-doc-reader-tool]');
	check('ai-toolcard: renders for doc_reader', !!card && card.textContent.includes('read') && card.textContent.includes('hello world preview'));
	check('ai-toolcard: shows the file name', card.textContent.includes('ai.md'));
	await act(async () => {
		root.render(React.createElement(ToolView, { call: { name: 'other_tool', arguments: {}, result: 'x' } }));
	});
	check('ai-toolcard: ignores other tools', !rootEl.querySelector('[data-doc-reader-tool]'));
	await act(async () => {
		root.render(React.createElement(ToolView, { call: { name: 'doc_reader', arguments: { action: 'read', path: '/tmp/ai.md' }, result: 'x' } }));
	});
	const openBtn = rootEl.querySelector('[data-doc-reader-tool] button');
	check('ai-toolcard: open-in-reader button present', !!openBtn);
	await act(async () => { openBtn.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
		// scene isolation: the reader now restores its last session on mount,
		// including auto edit mode and stashed unsaved drafts (v1.0.23) — drop
		// them so every scene starts from the file content it just staged
		localStorage.removeItem('dsh-doc-reader:session');
		for (const k of Object.keys(localStorage)) if (k.startsWith('dsh-doc-reader:draft:')) localStorage.removeItem(k);
	await act(async () => { root.render(React.createElement(Panel)); }); // panel consumes the handoff
	await act(async () => { await sleep(180); });
	check('ai-toolcard: click opens the document in the reader', rootEl.querySelector('.dr-rename-name')?.textContent === 'ai.md', rootEl.querySelector('.dr-rename-name')?.textContent);
}

// ---------- 18. AI/DSH integration: SSE external change + conflict bar ----------
{
	const instances = [];
	class FakeEventSource {
		constructor(url) { this.url = String(url); this.onmessage = null; instances.push(this); }
		close() { this.closed = true; }
	}
	global.EventSource = FakeEventSource;
	files.set('/tmp/watch.md', { status: 200, body: '# Watched\n\nfirst version\n' });
	await typeIntoPath('/tmp/watch.md');
	await act(async () => { await sleep(120); });
	const live = instances.find((i) => !i.closed && i.url.includes(encodeURIComponent('/tmp/watch.md')));
	check('ai-sse: subscribes to the open document', !!live, instances.map((i) => i.url).join(' | '));
	// non-editing: change event auto-reloads
	files.set('/tmp/watch.md', { status: 200, body: '# Watched\n\nsecond version\n' });
	await act(async () => { live.onmessage({ data: JSON.stringify({ type: 'change', path: '/tmp/watch.md' }) }); });
	await act(async () => { await sleep(150); });
	check('ai-sse: external change auto-reloads', rootEl.textContent.includes('second version'), rootEl.textContent.slice(0, 80));
	// editing: change event shows the conflict bar instead
	const editBtn = btnByTitle('panel.editDocument');
	await act(async () => { editBtn.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
	await act(async () => { await sleep(50); });
	files.set('/tmp/watch.md', { status: 200, body: '# Watched\n\nthird version\n' });
	await act(async () => { live.onmessage({ data: JSON.stringify({ type: 'change', path: '/tmp/watch.md' }) }); });
	await act(async () => { await sleep(80); });
	const bar = rootEl.querySelector('.dr-external');
	check('ai-sse: editing shows conflict bar', !!bar && bar.textContent.includes('panel.externalChanged'));
	const reloadBtn = [...rootEl.querySelectorAll('.dr-external button')].find((b) => b.getAttribute('title') === undefined || b.textContent.includes('panel.reloadNow'));
	check('ai-sse: conflict bar has reload action', !!reloadBtn);
	await act(async () => { reloadBtn.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
	await act(async () => { await sleep(150); });
	check('ai-sse: reload-from-disk loads new content', rootEl.textContent.includes('third version') && !rootEl.querySelector('.dr-external'), rootEl.textContent.slice(0, 80));
	// /doc open broadcast reaches the panel
	await act(async () => { live.onmessage({ data: JSON.stringify({ type: 'open', path: '/tmp/ai.md' }) }); });
	await act(async () => { await sleep(150); });
	check('ai-sse: open broadcast switches document', rootEl.querySelector('.dr-rename-name')?.textContent === 'ai.md', rootEl.querySelector('.dr-rename-name')?.textContent);
	delete global.EventSource;
}

// ---------- 19. plugins.row.config settings row ----------
{
	let configState = { ctxInjectEnabled: true, ctxOutlineCount: 30, autoReloadEnabled: true, toolEnabled: true, commandEnabled: true };
	const configPosts = [];
	routeHandlers.set('/config', async (url, opts) => {
		if (opts.method === 'POST') {
			const patch = JSON.parse(opts.body);
			configPosts.push(patch);
			Object.assign(configState, patch);
		}
		return respond(200, JSON.stringify(configState));
	});
	const RowConfig = componentRefs['plugins.row.config'];
	check('ai-rowconfig: component registered', typeof RowConfig === 'function');
	await act(async () => { root.render(React.createElement(RowConfig)); });
	await act(async () => { await sleep(60); });
	const switches = [...rootEl.querySelectorAll('[data-doc-reader-config] [role="switch"]')];
	check('ai-rowconfig: five switches rendered', switches.length === 5, String(switches.length));
	check('ai-rowconfig: the four read-side switches default on, the write switch defaults OFF', switches.slice(0, 4).every((s) => s.getAttribute('aria-checked') === 'true') && switches[4].getAttribute('aria-checked') === 'false');
	await act(async () => { switches[0].dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
	await act(async () => { await sleep(80); });
	check('ai-rowconfig: toggle posts config', configPosts.some((p) => p.ctxInjectEnabled === false));
	check('ai-rowconfig: switch reflects state', rootEl.querySelectorAll('[data-doc-reader-config] [role="switch"]')[0].getAttribute('aria-checked') === 'false');
	const numberInput = rootEl.querySelector('[data-doc-reader-config] input[type="number"]');
	check('ai-rowconfig: outline count input', !!numberInput && numberInput.value === '30');
	// v1.0.77: the opt-in write switch and the confirmation policy select
	const confirmSel = rootEl.querySelector('[data-doc-reader-note-confirm] select');
	check('note-ui: confirmation policy select defaults to "first"', !!confirmSel && confirmSel.value === 'first' && [...confirmSel.options].map((o) => o.value).join(',') === 'always,first,never', confirmSel?.value);
	const setSelect = Object.getOwnPropertyDescriptor(dom.window.HTMLSelectElement.prototype, 'value').set;
	await act(async () => { setSelect.call(confirmSel, 'never'); confirmSel.dispatchEvent(new dom.window.Event('change', { bubbles: true })); });
	await act(async () => { await sleep(80); });
	check('note-ui: changing the policy posts noteWriteConfirm', configPosts.some((p) => p.noteWriteConfirm === 'never'), JSON.stringify(configPosts.slice(-2)));
	await act(async () => { switches[4].dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
	await act(async () => { await sleep(80); });
	check('note-ui: the write switch posts noteToolEnabled=true only on an explicit click', configPosts.filter((p) => 'noteToolEnabled' in p).length === 1 && configPosts.some((p) => p.noteToolEnabled === true), JSON.stringify(configPosts.filter((p) => 'noteToolEnabled' in p)));
	check('note-ui: the write switch reflects the host answer', rootEl.querySelectorAll('[data-doc-reader-config] [role="switch"]')[4].getAttribute('aria-checked') === 'true');
	// restore the panel for a clean tree
		// scene isolation: the reader now restores its last session on mount,
		// including auto edit mode and stashed unsaved drafts (v1.0.23) — drop
		// them so every scene starts from the file content it just staged
		localStorage.removeItem('dsh-doc-reader:session');
		for (const k of Object.keys(localStorage)) if (k.startsWith('dsh-doc-reader:draft:')) localStorage.removeItem(k);
	await act(async () => { root.render(React.createElement(Panel)); });
	await act(async () => { await sleep(60); });
}


// ---------- 20. recent row hover: Finder icon + instant tooltip ----------
{
	localStorage.setItem('dsh-doc-reader:recent', JSON.stringify([
		{ path: '/tmp/tooltip.md', kind: 'markdown', at: Date.now() },
	]));
	files.set('/tmp/tooltip.md', { status: 200, body: '# Tip' });
		// scene isolation: the reader now restores its last session on mount,
		// including auto edit mode and stashed unsaved drafts (v1.0.23) — drop
		// them so every scene starts from the file content it just staged
		localStorage.removeItem('dsh-doc-reader:session');
		for (const k of Object.keys(localStorage)) if (k.startsWith('dsh-doc-reader:draft:')) localStorage.removeItem(k);
	await act(async () => { root.render(React.createElement(Panel)); });
	await act(async () => { await sleep(120); });
	// v1.0.25: recent files moved behind the sidebar's clock popover — open it first
	const recentBtn = [...rootEl.querySelectorAll('button')].find((b) => b.getAttribute('aria-label') === 'panel.recent');
	await act(async () => { recentBtn.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
	await act(async () => { await sleep(30); });
	const revealBtn = rootEl.querySelector('.dr-row-actions button[data-action="reveal"]');
	check('hover: reveal button uses folder svg (no more ⌘ text)', !!revealBtn && revealBtn.querySelector('svg') !== null && !revealBtn.textContent.includes('⌘'));
	// tooltip must appear on the SAME tick as hover — no setTimeout
	const before = document.querySelectorAll('.dr-tip').length;
	await act(async () => { revealBtn.dispatchEvent(new dom.window.MouseEvent('mouseover', { bubbles: true })); });
	const tip = document.querySelector('.dr-tip');
	check('hover: tooltip appears immediately on mouseover', before === 0 && !!tip && tip.textContent === 'panel.revealInFinder', tip?.textContent);
	// moving onto the button's own svg glyph must NOT hide it (relatedTarget inside the button)
	const svg = revealBtn.querySelector('svg');
	await act(async () => { revealBtn.dispatchEvent(new dom.window.MouseEvent('mouseout', { bubbles: true, relatedTarget: svg })); });
	check('hover: keeps showing over own glyph', !!document.querySelector('.dr-tip'));
	// leaving the button entirely hides it
	await act(async () => { revealBtn.dispatchEvent(new dom.window.MouseEvent('mouseout', { bubbles: true, relatedTarget: document.body })); });
	check('hover: tooltip hides on mouseout', !document.querySelector('.dr-tip'));
	localStorage.removeItem('dsh-doc-reader:recent');
		// scene isolation: the reader now restores its last session on mount,
		// including auto edit mode and stashed unsaved drafts (v1.0.23) — drop
		// them so every scene starts from the file content it just staged
		localStorage.removeItem('dsh-doc-reader:session');
		for (const k of Object.keys(localStorage)) if (k.startsWith('dsh-doc-reader:draft:')) localStorage.removeItem(k);
	await act(async () => { root.render(React.createElement(Panel)); });
	await act(async () => { await sleep(60); });
}


// ---------- 21. quote bridge + selection → chat ----------
{
	// the dock-bridge component must exist and capture inputActions from props
	const Bridge = componentRefs['conversation.composer.dock'];
	check('bridge: dock component registered', typeof Bridge === 'function');
	const captured = [];
	const fakeActions = { insertQuote: (text) => { captured.push(text); return true; } };
	// keep the bridge mounted on its own root: rendering the Panel on `root`
	// would unmount it and drop the captured actions again
	const bridgeHost = document.createElement('div');
	document.body.appendChild(bridgeHost);
	const bridgeRoot = createRoot(bridgeHost);
	await act(async () => { bridgeRoot.render(React.createElement(Bridge, { inputActions: fakeActions, sessionId: 's1' })); });
	await act(async () => { await sleep(30); });
	// bridge now holds actions; open a doc and select text via the DOM
	files.set('/tmp/quote.md', { status: 200, body: '# QuoteDoc\n\nalpha selection target\n' });
		// scene isolation: the reader now restores its last session on mount,
		// including auto edit mode and stashed unsaved drafts (v1.0.23) — drop
		// them so every scene starts from the file content it just staged
		localStorage.removeItem('dsh-doc-reader:session');
		for (const k of Object.keys(localStorage)) if (k.startsWith('dsh-doc-reader:draft:')) localStorage.removeItem(k);
	await act(async () => { root.render(React.createElement(Panel)); });
	await typeIntoPath('/tmp/quote.md');
	await act(async () => { await sleep(120); });
	const sel = document.getSelection();
	const range = document.createRange();
	// pick the DEEPEST leaf carrying the text: ancestors match textContent too and
	// would select the whole panel
	const textNode = [...rootEl.querySelectorAll('.dr-content *')]
		.filter((el) => el.textContent.includes('alpha selection target') && el.children.length === 0).pop();
	check('bridge: selectable text rendered', !!textNode);
	if (textNode) {
		range.selectNodeContents(textNode);
		sel.removeAllRanges();
		sel.addRange(range);
		document.dispatchEvent(new dom.window.Event('selectionchange'));
		await act(async () => { await sleep(220); });
		const bar = rootEl.querySelector('[data-doc-reader-selbar]');
		check('selbar: action bar appears on selection', !!bar && bar.querySelectorAll('button').length === 4);
		// instant tooltip below a bar button
		const copyBtn = bar.querySelector('[data-selbar-action="copy"]');
		await act(async () => { copyBtn.dispatchEvent(new dom.window.MouseEvent('mouseover', { bubbles: true })); });
		const barTip = document.querySelector('.dr-tip--below');
		check('selbar: instant tooltip on hover', !!barTip && barTip.textContent === 'panel.menuCopy', barTip?.textContent);
		check('selbar: tooltip at body level (no panel stacking occlusion)', !!barTip && barTip.parentElement === document.body);
		await act(async () => { copyBtn.dispatchEvent(new dom.window.MouseEvent('mouseout', { bubbles: true, relatedTarget: document.body })); });
		check('selbar: tooltip hides on leave', !document.querySelector('.dr-tip--below'));
		const btn = bar.querySelector('[data-selbar-action="quote"]');
		await act(async () => { btn.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
		await act(async () => { await sleep(60); });
		check('bridge: click quotes blockquote into composer', captured.length === 1 && captured[0].includes('> 《quote.md》') && captured[0].includes('> alpha selection target'), JSON.stringify(captured).slice(0, 120));
		check('bridge: selection cleared after quoting', document.getSelection().isCollapsed);
		// bar search routes into the viewbar, bar translate opens the dialog
		range.selectNodeContents(textNode);
		sel.removeAllRanges();
		sel.addRange(range);
		document.dispatchEvent(new dom.window.Event('selectionchange'));
		await act(async () => { await sleep(220); });
		const bar2 = rootEl.querySelector('[data-doc-reader-selbar]');
		let translated = null;
		routeHandlers.set('/translate', async (url, opts) => { translated = JSON.parse(opts.body); return respond(200, JSON.stringify({ ok: true, text: '选区条翻译' })); });
		await act(async () => { bar2.querySelector('[data-selbar-action="translate"]').dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
		await act(async () => { await sleep(80); });
		check('selbar: translate action opens dialog', !!rootEl.querySelector('[data-doc-reader-translate]') && translated?.text?.includes('alpha selection target'));
		const closeT = [...rootEl.querySelectorAll('button')].find((b) => (b.getAttribute('aria-label') || b.getAttribute('title')) === 'panel.close');
		await act(async () => { closeT.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
		routeHandlers.delete('/translate');
		sel.removeAllRanges();
	}
	await act(async () => { bridgeRoot.unmount(); });
	bridgeHost.remove();
}

// ---------- 22. content context menu ----------
{
	files.set('/tmp/menu.md', { status: 200, body: '# MenuDoc\n\nmenu target words here\n' });
	await typeIntoPath('/tmp/menu.md');
	await act(async () => { await sleep(120); });
	const content = rootEl.querySelector('.dr-content');
	check('menu: content area present', !!content);
	await act(async () => { content.dispatchEvent(new dom.window.MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 30, clientY: 30 })); });
	const menu = rootEl.querySelector('[data-doc-reader-menu]');
	check('menu: opens on contextmenu', !!menu);
	check('menu: reveal entry always present', menu.textContent.includes('panel.revealInFinder'));
	check('menu: selection entries absent without selection', !menu.textContent.includes('panel.quoteToChat'));
	await act(async () => { rootEl.dispatchEvent(new dom.window.MouseEvent('mousedown', { bubbles: true })); });
	await act(async () => { await sleep(30); });
	check('menu: closes on outside click', !rootEl.querySelector('[data-doc-reader-menu]'));
	// with a selection the action rows appear
	const sel = document.getSelection();
	const range = document.createRange();
	const node = [...rootEl.querySelectorAll('.dr-content *')]
		.filter((el) => el.textContent.includes('menu target words') && el.children.length === 0).pop();
	range.selectNodeContents(node);
	sel.removeAllRanges();
	sel.addRange(range);
	await act(async () => { content.dispatchEvent(new dom.window.MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 40, clientY: 40 })); });
	const menu2 = rootEl.querySelector('[data-doc-reader-menu]');
	check('menu: selection rows appear', !!menu2 && menu2.textContent.includes('panel.quoteToChat') && menu2.textContent.includes('panel.menuSearchInDoc'));
	// "search in document" fills the viewbar search input
	const searchBtn = [...menu2.querySelectorAll('button')].find((b) => b.textContent.includes('panel.menuSearchInDoc'));
	await act(async () => { searchBtn.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
	await act(async () => { await sleep(60); });
	const searchInput = rootEl.querySelector('.dr-viewbar input[type="search"], .dr-viewbar input[type="text"]');
	check('menu: search-in-doc fills the search box', !!searchInput && searchInput.value === 'menu target words here', searchInput?.value);
	sel.removeAllRanges();
}

// ---------- 23. @doc input-trigger source ----------
{
	const src = registeredSources.find((s) => s && s.name === 'doc-reader');
	check('atdoc: source registered', !!src && src.trigger === '@');
	localStorage.setItem('dsh-doc-reader:recent', JSON.stringify([
		{ path: '/tmp/at-one.md', kind: 'markdown', at: Date.now() },
		{ path: '/tmp/at-two.pdf', kind: 'pdf', at: Date.now() - 1000 },
	]));
	let rows = await src.candidates({}, { query: '' });
	check('atdoc: lists recent documents', rows.length === 2 && rows[0].name === 'at-one.md' && rows[0].section === 'panel.atDocs');
	rows = await src.candidates({}, { query: 'two' });
	check('atdoc: filters by query', rows.length === 1 && rows[0].name === 'at-two.pdf');
	const pick = src.onPick({ candidate: rows[0] });
	check('atdoc: pick returns atomic insert', pick?.insert?.source === 'doc-reader' && pick.insert.ref === '/tmp/at-two.pdf' && pick.insert.clipboardText === '/tmp/at-two.pdf');
	check('atdoc: codec serializes to the plain path', await src.codec.serialize('/tmp/at-two.pdf') === '/tmp/at-two.pdf');
	check('atdoc: openReference opens the reader', src.openReference({}, { ref: '/tmp/quote.md' }) === true);
	// consume the parked open request now: leaving it pending would 404 on the
	// next Panel remount and leak an error flash into later scenes
		// scene isolation: the reader now restores its last session on mount,
		// including auto edit mode and stashed unsaved drafts (v1.0.23) — drop
		// them so every scene starts from the file content it just staged
		localStorage.removeItem('dsh-doc-reader:session');
		for (const k of Object.keys(localStorage)) if (k.startsWith('dsh-doc-reader:draft:')) localStorage.removeItem(k);
	await act(async () => { root.render(React.createElement(Panel)); });
	await act(async () => { await sleep(150); });
	check('atdoc: pending open consumed', rootEl.querySelector('.dr-rename-name')?.textContent === 'quote.md', rootEl.querySelector('.dr-rename-name')?.textContent);
	check('atdoc: openReference rejects unknown kinds', src.openReference({}, { ref: '/tmp/nope.exe' }) === false);
	localStorage.removeItem('dsh-doc-reader:recent');
}


// ---------- 24. global shortcut + office view ----------
{
	// shortcut registration and run() → focus the path input
	const cmd = registeredShortcuts.find((c) => c && c.id === 'doc-reader.open');
	check('shortcut: command registered', !!cmd && cmd.defaults['desktop:macos'].code === 'KeyO');
	const resolution = cmd.resolve({});
	check('shortcut: resolves handled', resolution.status === 'handled');
	await act(async () => { resolution.run(); });
	await act(async () => { await sleep(90); });
	check('shortcut: run focuses the path input', document.activeElement === rootEl.querySelector('.dr-path'));

	// office view: conversion failure shows a clear error
	routeHandlers.set('/convert', async (url) => respond(502, JSON.stringify({ error: '文档转换引擎不可用' })));
	files.set('/tmp/deck.pptx', { status: 200, body: 'PK' });
	await typeIntoPath('/tmp/deck.pptx');
	await act(async () => { await sleep(150); });
	check('office: conversion failure surfaces error', rootEl.textContent.includes('文档转换引擎不可用'), rootEl.textContent.slice(0, 90));

	// office view: success hands the cached pdf path to the renderer
	let convertRequested = '';
	routeHandlers.set('/convert', async (url) => {
		convertRequested = decodeURIComponent(url.split('path=')[1] ?? '');
		return respond(200, JSON.stringify({ ok: true, pdfPath: '/tmp/conv-cache/deadbeef.pdf' }));
	});
	files.set('/tmp/sheet.xlsx', { status: 200, body: 'PK' });
	await typeIntoPath('/tmp/sheet.xlsx');
	await act(async () => { await sleep(150); });
	check('office: requests host conversion for the xlsx', convertRequested === '/tmp/sheet.xlsx', convertRequested);
	routeHandlers.delete('/convert');
}


// ---------- 25. EPUB chapter CSS scoping + whole-book search ----------
{
	const ZipLib = require('jszip');
	const zip = new ZipLib();
	zip.file('META-INF/container.xml', '<?xml version="1.0"?><container><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>');
	zip.file('OEBPS/content.opf', '<?xml version="1.0"?><package xmlns="http://www.idpf.org/2007/opf" version="2.0"><manifest>'
		+ '<item id="css" href="style.css" media-type="text/css"/>'
		+ '<item id="c1" href="c1.xhtml" media-type="application/xhtml+xml"/>'
		+ '<item id="c2" href="c2.xhtml" media-type="application/xhtml+xml"/>'
		+ '<item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/></manifest>'
		+ '<spine toc="ncx"><itemref idref="c1"/><itemref idref="c2"/></spine></package>');
	zip.file('OEBPS/style.css', 'body { margin: 0 } p { text-indent: 1em } @import url("evil.css"); .chapter { font-weight: bold } @media print { p { color: red } }');
	zip.file('OEBPS/toc.ncx', '<?xml version="1.0"?><ncx><navMap>'
		+ '<navPoint><navLabel><text>Chapter One</text></navLabel><content src="c1.xhtml"/></navPoint>'
		+ '<navPoint><navLabel><text>Chapter Two</text></navLabel><content src="c2.xhtml"/></navPoint></navMap></ncx>');
	zip.file('OEBPS/c1.xhtml', '<html><head><link rel="stylesheet" href="style.css"/></head><body><p class="chapter">第一章 alpha text</p></body></html>');
	zip.file('OEBPS/c2.xhtml', '<html><head><link rel="stylesheet" type="text/css" href="style.css"/></head><body><p>第二章 bravo needle words</p></body></html>');
	const buf = await zip.generateAsync({ type: 'arraybuffer' });
	files.set('/tmp/book.epub', { status: 200, body: buf });
	await typeIntoPath('/tmp/book.epub');
	await act(async () => { await sleep(250); });
	// chapter CSS loaded, scoped to the container, @import dropped
	const styleEl = rootEl.querySelector('.dr-epub-ch > style');
	const cssText = styleEl?.textContent ?? '';
	check('epub-css: stylesheet injected', !!styleEl && cssText.includes('text-indent'));
	check('epub-css: selectors scoped', cssText.includes('.dr-epub-ch p') && cssText.includes('.dr-epub-ch .chapter'));
	check('epub-css: body mapped to scope', /\.dr-epub-ch\s*\{/.test(cssText));
	check('epub-css: @import dropped, @media kept', !cssText.includes('@import') && cssText.includes('@media'));
	// whole-book search: chapter 1 has no hit → Enter hops to chapter 2 and highlights
	const input = searchInput();
	const setter = Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value').set;
	await act(async () => {
		setter.call(input, 'needle');
		input.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
	});
	await act(async () => {
		input.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
	});
	await act(async () => { await sleep(300); });
	
	// jsdom renders the chapter-hop chain slowly — poll for the article
	for (let w = 0; w < 25 && !rootEl.querySelector('.dr-epub-ch'); w++) await act(async () => { await sleep(100); });
	check('epub-search: hopped to the chapter with the hit', rootEl.textContent.includes('bravo needle words') && rootEl.textContent.includes('2/2'), rootEl.querySelector('.dr-badge')?.textContent ?? rootEl.textContent.slice(0, 60));
	check('epub-search: match highlighted', !!rootEl.querySelector('.dr-epub-ch mark.dr-mark'));
	check('epub-search: jump status flashed', rootEl.textContent.includes('panel.searchJumped'));
}

// ---------- 26. selection translate ----------
{
	files.set('/tmp/tr.md', { status: 200, body: '# TrDoc\n\nsome english paragraph to translate\n' });
	await typeIntoPath('/tmp/tr.md');
	await act(async () => { await sleep(120); });
	const content = rootEl.querySelector('.dr-content');
	const sel = document.getSelection();
	const range = document.createRange();
	const node = [...rootEl.querySelectorAll('.dr-content *')].filter((el) => el.textContent.includes('some english') && el.children.length === 0).pop();
	range.selectNodeContents(node);
	sel.removeAllRanges();
	sel.addRange(range);
	await act(async () => { content.dispatchEvent(new dom.window.MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 20, clientY: 20 })); });
	const menu = rootEl.querySelector('[data-doc-reader-menu]');
	check('translate: menu entry with selection', !!menu && menu.textContent.includes('panel.translate'));
	let posted = null;
	routeHandlers.set('/translate', async (url, opts) => { posted = JSON.parse(opts.body); return respond(200, JSON.stringify({ ok: true, text: '某段英文的中文翻译' })); });
	const btn = [...menu.querySelectorAll('button')].find((b) => b.textContent.includes('panel.translate'));
	await act(async () => { btn.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
	await act(async () => { await sleep(80); });
	check('translate: posts selection + default target', posted?.text?.includes('some english') && posted?.targetLanguage === 'zh-Hans', JSON.stringify(posted));
	check('translate: overlay shows result', !!rootEl.querySelector('[data-doc-reader-translate]') && rootEl.querySelector('[data-doc-reader-translate]').textContent.includes('某段英文的中文翻译'));
	check('translate: overlay shows the source selection', rootEl.querySelector('[data-doc-reader-translate-source]')?.textContent.includes('some english paragraph'));
	const closeBtn = [...rootEl.querySelectorAll('button')].find((b) => (b.getAttribute('aria-label') || b.getAttribute('title')) === 'panel.close');
	await act(async () => { closeBtn.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
	check('translate: overlay closes', !rootEl.querySelector('[data-doc-reader-translate]'));
	routeHandlers.set('/translate', async () => respond(503, JSON.stringify({ error: '翻译服务不可用(experimental-translator 未挂载)' })));
	range.selectNodeContents(node);
	sel.removeAllRanges();
	sel.addRange(range);
	await act(async () => { content.dispatchEvent(new dom.window.MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 25, clientY: 25 })); });
	const btn2 = [...rootEl.querySelectorAll('[data-doc-reader-menu] button')].find((b) => b.textContent.includes('panel.translate'));
	await act(async () => { btn2.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
	await act(async () => { await sleep(80); });
	// settings expose the engine switch
	const gear = btnByTitle('panel.settings');
	await act(async () => { gear.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
	const selects = [...rootEl.querySelectorAll('select')];
	const engineSel = selects.find((s) => [...s.options].some((o) => o.value === 'dsh'));
	check('translate: engine select in settings', !!engineSel && [...engineSel.options].some((o) => o.value === 'google'));
	check('translate: translateTarget label localized',
		(registeredLocales.zh?.['panel.translateTarget'] === '翻译目标语言')
		&& (registeredLocales['zh-tw']?.['panel.translateTarget'] === '翻譯目標語言')
		&& (registeredLocales.en?.['panel.translateTarget'] === 'Translate into'),
		JSON.stringify(registeredLocales.zh?.['panel.translateTarget']));
	await act(async () => { [...rootEl.querySelectorAll('button')].find((b) => (b.getAttribute('aria-label') || b.getAttribute('title')) === 'panel.cancel')?.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
	check('translate: failure surfaces in overlay', rootEl.textContent.includes('翻译服务不可用'));
	// retry: flip the mock to success and press the retry button
	routeHandlers.set('/translate', async (url, opts) => respond(200, JSON.stringify({ ok: true, text: '重试后的译文' })));
	const retryBtn = rootEl.querySelector('[data-doc-reader-translate-retry]');
	check('translate: retry button on error', !!retryBtn);
	await act(async () => { retryBtn.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
	await act(async () => { await sleep(80); });
	check('translate: retry refetches', rootEl.querySelector('[data-doc-reader-translate]')?.textContent.includes('重试后的译文'));
	// copy feedback: button text flips to 已复制
	const copyBtn = rootEl.querySelector('[data-doc-reader-translate-copy]');
	check('translate: copy button present', !!copyBtn);
	await act(async () => { copyBtn.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
	check('translate: copy feedback shows', copyBtn.textContent.trim() === 'panel.copied', copyBtn.textContent);
	await act(async () => { await sleep(1700); });
	check('translate: copy feedback resets', copyBtn.textContent.trim() === 'panel.translateCopy', copyBtn.textContent);
	routeHandlers.delete('/translate');
	sel.removeAllRanges();
	const closeBtn2 = [...rootEl.querySelectorAll('button')].find((b) => (b.getAttribute('aria-label') || b.getAttribute('title')) === 'panel.close');
	if (closeBtn2) await act(async () => { closeBtn2.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
}

// ---------- 26. toolbar: copy-path button + instant tooltips ----------
{
	// fresh panel, no file open → the copy-path button must render disabled
	// (plain re-render keeps the previous scene's open file: unmount first)
	await act(async () => { root.render(React.createElement('div')); });
		// scene isolation: the reader now restores its last session on mount,
		// including auto edit mode and stashed unsaved drafts (v1.0.23) — drop
		// them so every scene starts from the file content it just staged
		localStorage.removeItem('dsh-doc-reader:session');
		for (const k of Object.keys(localStorage)) if (k.startsWith('dsh-doc-reader:draft:')) localStorage.removeItem(k);
	await act(async () => { root.render(React.createElement(Panel)); });
	await act(async () => { await sleep(80); });
	let copyBtn = rootEl.querySelector('[data-doc-reader-copy-path]');
	check('toolbar: copy-path button present', !!copyBtn);
	check('toolbar: copy-path disabled with no file open', copyBtn?.disabled === true);
	// open a file → enabled, and placed between the path input and the sidebar toggle
	files.set('/tmp/copypath.md', { status: 200, body: '# CopyMe\n' });
	await typeIntoPath('/tmp/copypath.md');
	await act(async () => { await sleep(120); });
	copyBtn = rootEl.querySelector('[data-doc-reader-copy-path]');
	check('toolbar: copy-path enabled with file open', copyBtn?.disabled === false);
	const toolbarKids = [...rootEl.querySelector('.dr-toolbar').children];
	check('toolbar: copy button sits after path input, before toggle',
		toolbarKids.indexOf(rootEl.querySelector('.dr-path')) < toolbarKids.indexOf(copyBtn)
		&& toolbarKids.indexOf(copyBtn) < toolbarKids.findIndex((el) => el.getAttribute('aria-label') === 'panel.toggleSide'),
		toolbarKids.map((el) => el.className || el.tagName).join('|'));
	// instant tooltips replace the delayed native one: aria-label kept, title gone
	const sideBtn = [...rootEl.querySelectorAll('.dr-toolbar .dr-btn')].find((b) => b.getAttribute('aria-label') === 'panel.toggleSide');
	const gearBtn = [...rootEl.querySelectorAll('.dr-toolbar .dr-btn')].find((b) => b.getAttribute('aria-label') === 'panel.settings');
	check('toolbar: instant-tip buttons drop native title',
		[copyBtn, sideBtn, gearBtn].every((b) => b && b.getAttribute('title') === null && !!b.getAttribute('aria-label')));
	// hover → dark side-anchored bubble at document.body (platform sidebar-toggle
	// pattern): right-side icons anchor LEFT of the button, rename anchors RIGHT
	const tipL = () => document.querySelector('.dr-tip--side-l');
	const tipR = () => document.querySelector('.dr-tip--side-r');
	const pathInputEl = rootEl.querySelector('.dr-path');
	check('toolbar: path input mounted (hint slot anchor)', !!pathInputEl);
	await act(async () => { copyBtn.dispatchEvent(new dom.window.MouseEvent('mouseover', { bubbles: true })); });
	check('toolbar: copy-path bubble on hover (side-left)', tipL()?.textContent === 'panel.copyPath', tipL()?.textContent);
	// dedupe: re-fired mouseover (cursor crossing the button's own svg glyph)
	// must NOT destroy and recreate the tooltip element (DOM churn = flicker)
	const tipElBefore = document.querySelector('.dr-tip--side-l');
	await act(async () => { copyBtn.dispatchEvent(new dom.window.MouseEvent('mouseover', { bubbles: true })); });
	await act(async () => { copyBtn.dispatchEvent(new dom.window.MouseEvent('mouseover', { bubbles: true })); });
	check('toolbar: repeated hover reuses the same tooltip element', document.querySelector('.dr-tip--side-l') === tipElBefore);
	check('toolbar: bubble at body level', !!tipL() && tipL().parentElement === document.body);
	await act(async () => { copyBtn.dispatchEvent(new dom.window.MouseEvent('mouseout', { bubbles: true, relatedTarget: document.body })); });
	check('toolbar: bubble clears on leave', !document.querySelector('.dr-tip'));
	await act(async () => { sideBtn.dispatchEvent(new dom.window.MouseEvent('mouseover', { bubbles: true })); });
	check('toolbar: sidebar toggle bubble on hover', tipL()?.textContent === 'panel.toggleSide', tipL()?.textContent);
	await act(async () => { sideBtn.dispatchEvent(new dom.window.MouseEvent('mouseout', { bubbles: true, relatedTarget: document.body })); });
	await act(async () => { gearBtn.dispatchEvent(new dom.window.MouseEvent('mouseover', { bubbles: true })); });
	check('toolbar: settings bubble on hover', tipL()?.textContent === 'panel.settings', tipL()?.textContent);
	await act(async () => { gearBtn.dispatchEvent(new dom.window.MouseEvent('mouseout', { bubbles: true, relatedTarget: document.body })); });
	// rename (left end of the toolbar) anchors its bubble to the RIGHT
	const renameBtn = rootEl.querySelector('.dr-rename-btn');
	await act(async () => { renameBtn.dispatchEvent(new dom.window.MouseEvent('mouseover', { bubbles: true })); });
	check('toolbar: rename bubble anchors right', tipR()?.textContent === 'panel.renameFile', tipR()?.textContent);
	await act(async () => { renameBtn.dispatchEvent(new dom.window.MouseEvent('mouseout', { bubbles: true, relatedTarget: document.body })); });
	// focusing the path input must NOT suppress the explanation (the bubble no
	// longer covers the input, so there is nothing to protect)
	const pathInput = rootEl.querySelector('.dr-path');
	await act(async () => { pathInput.focus(); });
	await act(async () => { gearBtn.dispatchEvent(new dom.window.MouseEvent('mouseover', { bubbles: true })); });
	check('toolbar: hint shows while path input focused', tipL()?.textContent === 'panel.settings', tipL()?.textContent);
	await act(async () => { gearBtn.dispatchEvent(new dom.window.MouseEvent('mouseout', { bubbles: true, relatedTarget: document.body })); });
	await act(async () => { pathInput.blur(); });
	check('toolbar: no chip element remains', !rootEl.querySelector('[data-doc-reader-bar-hint]'));
	// REAL-GEOMETRY placement check: jsdom rects are all-zero by default, which
	// hides x-position bugs (the live bug: one icon's bubble hugged the button
	// while the others used the fixed slot). Give the toolbar realistic rects and
	// assert all three icons produce the IDENTICAL slot x = input right border.
	const elProto = dom.window.Element.prototype;
	const realGBCR = elProto.getBoundingClientRect;
	const rect = (l, t, w, hgt) => ({ left: l, right: l + w, top: t, bottom: t + hgt, width: w, height: hgt, x: l, y: t, toJSON: () => {} });
	elProto.getBoundingClientRect = function () {
		const label = this.getAttribute?.('aria-label');
		if (this.classList?.contains('dr-path')) return rect(760, 8, 400, 30);
		if (this.classList?.contains('dr-rename-btn')) return rect(786, 8, 114, 28);
		if (label === 'panel.copyPath') return rect(1168, 8, 28, 28);
		if (label === 'panel.toggleSide') return rect(1204, 8, 28, 28);
		if (label === 'panel.settings') return rect(1240, 8, 28, 28);
		return realGBCR.call(this);
	};
	const slotXs = [];
	for (const b of [copyBtn, sideBtn, gearBtn]) {
		await act(async () => { b.dispatchEvent(new dom.window.MouseEvent('mouseover', { bubbles: true })); });
		const t = document.querySelector('.dr-tip--side-l');
		slotXs.push(t?.style.left ?? 'missing');
		await act(async () => { b.dispatchEvent(new dom.window.MouseEvent('mouseout', { bubbles: true, relatedTarget: document.body })); });
	}
	// product requirement (confirmed): ALL three bubbles share ONE fixed slot —
	// right border exactly on the input's right border (1160px), identical for
	// every icon, never degrading to per-button hugging (1160/1196/1232)
	check('toolbar: all three bubbles fixed at the input right border (1160px)',
		slotXs.length === 3 && slotXs.every((v) => v === '1160px'), slotXs.join(','));
	await act(async () => { renameBtn.dispatchEvent(new dom.window.MouseEvent('mouseover', { bubbles: true })); });
	check('toolbar: rename bubble sits 8px right of the button (908px)',
		document.querySelector('.dr-tip--side-r')?.style.left === '908px', document.querySelector('.dr-tip--side-r')?.style.left);
	await act(async () => { renameBtn.dispatchEvent(new dom.window.MouseEvent('mouseout', { bubbles: true, relatedTarget: document.body })); });
	// clamp-path regression: the on-screen clamp must never move a side-l
	// bubble's RIGHT edge off the slot line. Mock a 160px bubble and a viewport
	// only 80px wider than the slot (old code subtracted the width and pulled
	// long labels off the line — the live misalignment).
	const htmlProto = dom.window.HTMLElement.prototype;
	const realOW = Object.getOwnPropertyDescriptor(htmlProto, 'offsetWidth');
	Object.defineProperty(htmlProto, 'offsetWidth', { get() { return this.classList?.contains('dr-tip') ? 160 : 0; }, configurable: true });
	const realIW = dom.window.innerWidth;
	Object.defineProperty(dom.window, 'innerWidth', { value: 1240, configurable: true });
	const clampedXs = [];
	for (const b of [copyBtn, sideBtn, gearBtn]) {
		await act(async () => { b.dispatchEvent(new dom.window.MouseEvent('mouseover', { bubbles: true })); });
		const t = document.querySelector('.dr-tip--side-l');
		clampedXs.push(t?.style.left ?? 'missing');
		await act(async () => { b.dispatchEvent(new dom.window.MouseEvent('mouseout', { bubbles: true, relatedTarget: document.body })); });
	}
	check('toolbar: slot alignment holds when the viewport barely fits (w=160, vw=1240)',
		clampedXs.length === 3 && clampedXs.every((v) => v === '1160px'), clampedXs.join(','));
	Object.defineProperty(dom.window, 'innerWidth', { value: realIW, configurable: true });
	if (realOW) Object.defineProperty(htmlProto, 'offsetWidth', realOW);
	elProto.getBoundingClientRect = realGBCR;
	// click → copies the OPEN path (not the input draft) and flashes feedback
	const nav = dom.window.navigator;
	const origClipboard = nav.clipboard;
	const copiedTexts = [];
	nav.clipboard = { writeText: async (t) => { copiedTexts.push(t); } };
	const setter = Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value').set;
	await act(async () => {
		const pathInput = rootEl.querySelector('.dr-path');
		setter.call(pathInput, '/tmp/not-open-yet.md'); // simulate an edited, un-entered draft
		pathInput.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
	});
	await act(async () => { copyBtn.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
	await act(async () => { await sleep(30); });
	check('toolbar: click copies the open file path', copiedTexts.length === 1 && copiedTexts[0] === '/tmp/copypath.md', JSON.stringify(copiedTexts));
	check('toolbar: copy flashes feedback', rootEl.textContent.includes('panel.copied'));
	nav.clipboard = origClipboard;
	// locale dicts carry the new key in all three languages
	check('image: default position centers via flex auto margins (source CSS)',
		(() => { const css = fs.readFileSync(new URL('../client.js', import.meta.url), 'utf8'); return /.dr-image-host\{display:flex;min-height:100%/.test(css) && !/.dr-image-host\{[^}]*flex-start/.test(css) && /.dr-image-stage\{[^}]*margin:auto/.test(css); })(),
		'image host/stage CSS changed');
	check('toolbar: copyPath string localized',
		registeredLocales.en?.['panel.copyPath'] === 'Copy file path'
		&& registeredLocales.zh?.['panel.copyPath'] === '复制文件路径'
		&& registeredLocales['zh-tw']?.['panel.copyPath'] === '複製文件路徑',
		JSON.stringify(registeredLocales.zh?.['panel.copyPath']));
}

// ---------- 27. image view: transform anchoring ----------
{
	// the <img> keeps NATURAL layout size; the visual scale/rotate must anchor
	// at its top-left (plus a display-unit translate for 90/180/270) — origin
	// center drew the picture around the layout box center, thousands of px
	// right of the stage (the "empty stage, image off-screen" bug).
	files.set('/tmp/big.png', { status: 200, body: Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c626001000000ffff03000006000557bfabd40000000049454e44ae426082', 'hex') });
	await typeIntoPath('/tmp/big.png');
	await act(async () => { await sleep(80); });
	const img = rootEl.querySelector('.dr-image-stage img');
	check('image: view renders img', !!img);
	await act(async () => {
		Object.defineProperty(img, 'naturalWidth', { value: 2560, configurable: true });
		Object.defineProperty(img, 'naturalHeight', { value: 1088, configurable: true });
		img.dispatchEvent(new dom.window.Event('load', { bubbles: false }));
	});
	await act(async () => { await sleep(40); });
	// jsdom has no layout → scroll clientWidth is 0 → fit-window clamps to 0.1
	check('image: transform anchored top-left (scale only)', img?.style.transform === 'scale(0.1)', img?.style.transform);
	const rotR = btnByTitle('panel.rotateRight');
	await act(async () => { rotR.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
	await act(async () => { await sleep(20); });
	check('image: 90° keeps visual inside the swapped stage',
		img?.style.transform === 'translate(108.8px, 0px) rotate(90deg) scale(0.1)', img?.style.transform);
	check('image: css transform-origin stays top-left',
		(() => { const css = fs.readFileSync(new URL('../client.js', import.meta.url), 'utf8'); return /\.dr-image-stage img\{[^}]*transform-origin:0 0/.test(css); })());
	files.delete('/tmp/big.png');
}

// ---------- 28. WYSIWYG markdown editor (block hybrid) ----------
{
	const md = [
		'# Title',
		'',
		'first paragraph',
		'',
		'```',
		'code line',
		'',
		'blank INSIDE fence stays one block',
		'```',
		'',
		'| a | b |',
		'|---|---|',
		'| 1 | 2 |',
		'',
		'tail paragraph',
	].join('\n');
	files.set('/tmp/ww.md', { status: 200, body: md });
	localStorage.setItem('dsh-doc-reader:settings', JSON.stringify({ mdWysiwyg: true }));
		// scene isolation: the reader now restores its last session on mount,
		// including auto edit mode and stashed unsaved drafts (v1.0.23) — drop
		// them so every scene starts from the file content it just staged
		localStorage.removeItem('dsh-doc-reader:session');
		for (const k of Object.keys(localStorage)) if (k.startsWith('dsh-doc-reader:draft:')) localStorage.removeItem(k);
	await act(async () => { root.render(React.createElement(Panel, { key: 'ww-on' })); }); // remount (new key): settings are read at mount
	await typeIntoPath('/tmp/ww.md');
	await act(async () => { await sleep(80); });
	const editBtn = btnByTitle('panel.editDocument');
	await act(async () => { editBtn.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
	await act(async () => { await sleep(30); });

	const blocks = [...rootEl.querySelectorAll('.dr-ww-block')].filter((b) => !b.classList.contains('dr-ww-empty'));
	// blank-line segmentation: heading / para / fence(one block incl. internal blank) / table / tail = 5
	check('ww: blank-line segmentation keeps fenced code whole', blocks.length === 5, `got ${blocks.length}`);
	check('ww: rendered blocks show markdown-it html', blocks[0]?.querySelector('h1')?.textContent === 'Title');
	check('ww: table block rendered with its text', (blocks[3]?.textContent ?? '').includes('| 1 | 2 |'));
	check('ww: no textarea before activation', !rootEl.querySelector('.dr-ww-edit'));

	// activate the tail block, edit it, verify splice + losslessness elsewhere
	await act(async () => { blocks[4].dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
	await act(async () => { await sleep(20); });
	const area = rootEl.querySelector('.dr-ww-edit');
	check('ww: clicking a block mounts its textarea', !!area && area.value === 'tail paragraph');
	const setter = Object.getOwnPropertyDescriptor(dom.window.HTMLTextAreaElement.prototype, 'value').set;
	await act(async () => {
		setter.call(area, 'tail paragraph EDITED\n\nnew block typed here');
		area.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
	});
	await act(async () => { await sleep(20); });
	let savedBody = null;
	routeHandlers.set('/save', async (url, opts) => {
		if (opts.method !== 'POST') return null;
		savedBody = JSON.parse(opts.body);
		return respond(200, JSON.stringify({ ok: true }));
	});
	const saveBtn = btnByTitle('panel.save');
	await act(async () => { saveBtn.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
	await act(async () => { await sleep(40); });
	const expected = md.replace('tail paragraph', 'tail paragraph EDITED\n\nnew block typed here');
	check('ww: save is byte-exact splice (no reformat anywhere)', savedBody?.content === expected,
		JSON.stringify({ got: savedBody && savedBody.content, want: expected }));
	routeHandlers.delete('/save');

	// re-render after save: edited block re-segments only on next activation
	// activate the heading block via outline jump (focusAt path)
	await act(async () => { await sleep(350); }); // outline debounce
	const aside = rootEl.querySelector('aside');
	const titleBtn = [...(aside?.querySelectorAll('button') ?? [])].find((b) => b.getAttribute('title') === 'Title');
	check('ww: draft outline live while editing', !!titleBtn);
	if (titleBtn) {
		await act(async () => { titleBtn.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
		await act(async () => { await sleep(20); });
		const area2 = rootEl.querySelector('.dr-ww-edit');
		check('ww: outline jump activates the heading block with caret at offset 0',
			!!area2 && area2.value === '# Title\n' && area2.selectionStart === 0,
			`val=${area2 && JSON.stringify(area2.value)} sel=${area2 && area2.selectionStart}`);
	}

	// ww search selects inside the owning block
	const searchInput = rootEl.querySelector('.dr-viewbar input[type="search"]');
	await act(async () => {
		const iset = Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value').set;
		iset.call(searchInput, 'blank INSIDE');
		searchInput.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
	});
	await act(async () => {
		searchInput.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
	});
	await act(async () => { await sleep(20); });
	const area3 = rootEl.querySelector('.dr-ww-edit');
	check('ww: search activates fence block and selects match',
		!!area3 && area3.value.includes('blank INSIDE fence') && area3.value.includes('code line')
		&& area3.selectionEnd - area3.selectionStart === 'blank INSIDE'.length,
		`val=${area3 && JSON.stringify(area3.value.slice(0, 40))} sel=${area3 && area3.selectionStart}-${area3 && area3.selectionEnd}`);

	// links inside rendered blocks do not navigate while editing
	check('ww: link guard present in source', (() => {
		const css = fs.readFileSync(new URL('../client.js', import.meta.url), 'utf8');
		return /closest\?\.\('a\[href\]'\)/.test(css);
	})());

	// exit edit; setting off restores source editor
	const exitBtn = btnByTitle('panel.exitEdit');
	dom.window.confirm = () => true;
	await act(async () => { exitBtn.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
	localStorage.setItem('dsh-doc-reader:settings', JSON.stringify({ mdWysiwyg: false }));
		// scene isolation: the reader now restores its last session on mount,
		// including auto edit mode and stashed unsaved drafts (v1.0.23) — drop
		// them so every scene starts from the file content it just staged
		localStorage.removeItem('dsh-doc-reader:session');
		for (const k of Object.keys(localStorage)) if (k.startsWith('dsh-doc-reader:draft:')) localStorage.removeItem(k);
	await act(async () => { root.render(React.createElement(Panel, { key: 'ww-off' })); });
	await typeIntoPath('/tmp/ww.md');
	await act(async () => { await sleep(80); });
	const editBtn2 = btnByTitle('panel.editDocument');
	await act(async () => { editBtn2.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
	await act(async () => { await sleep(20); });
	check('ww: setting off falls back to source textarea', !!rootEl.querySelector('.dr-editor') && !rootEl.querySelector('.dr-ww-block'));
	files.delete('/tmp/ww.md');
}

// ---------- 29. WYSIWYG: loose lists, Enter continuation, undo ----------
{
	const md = ['# 标题', '', '- 甲', '', '- 乙', '', '- 丙', '', '正文', ''].join('\n');
	files.set('/tmp/ww2.md', { status: 200, body: md });
	localStorage.setItem('dsh-doc-reader:settings', JSON.stringify({ mdWysiwyg: true }));
		// scene isolation: the reader now restores its last session on mount,
		// including auto edit mode and stashed unsaved drafts (v1.0.23) — drop
		// them so every scene starts from the file content it just staged
		localStorage.removeItem('dsh-doc-reader:session');
		for (const k of Object.keys(localStorage)) if (k.startsWith('dsh-doc-reader:draft:')) localStorage.removeItem(k);
	await act(async () => { root.render(React.createElement(Panel, { key: 'ww2' })); });
	await typeIntoPath('/tmp/ww2.md');
	await act(async () => { await sleep(80); });
	const editBtn = btnByTitle('panel.editDocument');
	await act(async () => { editBtn.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
	await act(async () => { await sleep(30); });
	// loose list: the blank lines between items must NOT split the list (it
	// renders as ONE <ul>; since v1.0.35 its items are line-level edit units)
	const blocks = [...rootEl.querySelectorAll('.dr-ww-block')].filter((b) => !b.classList.contains('dr-ww-empty'));
	check('ww2: heading and paragraph stay blocks', blocks.length === 2, `got ${blocks.length}`);
	const ul = rootEl.querySelector('.dr-ww ul');
	check('ww2: loose list renders one ul with three items', !!ul && ul.children.length === 3, `li=${ul && ul.children.length}`);
	check('ww2: list contains all three items', !!ul && (ul.textContent ?? '').includes('甲') && ul.textContent.includes('丙'));

	// activate the middle item; Enter continues the marker as a fresh unit
	await act(async () => { ul.children[1].dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
	await act(async () => { await sleep(20); });
	const area = rootEl.querySelector('.dr-ww-edit');
	// v1.0.50: the active item's textarea holds the CONTENT only; the marker
	// renders as its own fixed-width span (structural alignment)
	check('ww2: list item activates with its content', !!area && area.value === '乙' && rootEl.querySelector('.dr-ww-item-marker')?.textContent === '-',
		JSON.stringify(area && area.value) + ' mk=' + JSON.stringify(rootEl.querySelector('.dr-ww-item-marker')?.textContent));
	check('ww2: active item has no measured-margin overlay', !!area && parseFloat(area.style.marginLeft || '0') === 0, JSON.stringify(area && area.style.marginLeft));
	if (area) {
		await act(async () => { area.setSelectionRange(1, 1); }); // end of the content '乙'
		await act(async () => { area.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })); });
		await act(async () => { await sleep(20); });
		const after = rootEl.querySelector('.dr-ww-edit');
		const ulSplit = rootEl.querySelector('.dr-ww ul');
		check('ww2: Enter continues list marker', !!after && after.value === '' && rootEl.querySelector('.dr-ww-item-marker')?.textContent === '-' && !!ulSplit && ulSplit.children.length === 4,
			`val=${JSON.stringify(after && after.value)} mk=${JSON.stringify(rootEl.querySelector('.dr-ww-item-marker')?.textContent)} li=${ulSplit && ulSplit.children.length}`);
		// Enter on the empty item exits: the marker line disappears, the list
		// stays one (loose) ul, no blank-line run is left behind
		await act(async () => { after.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })); });
		await act(async () => { await sleep(20); });
		const ulNow = rootEl.querySelector('.dr-ww ul');
		check('ww2: Enter on empty item removes it cleanly', !!ulNow && ulNow.children.length === 3, `li=${ulNow && ulNow.children.length}`);
		// whole-document undo restores the pre-edit text
		await act(async () => { rootEl.querySelector('.dr-ww-edit')?.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'z', ctrlKey: true, bubbles: true, cancelable: true })); });
		await act(async () => { await sleep(20); });
		const ulBack = rootEl.querySelector('.dr-ww ul');
		check('ww2: ctrl+z undoes across edits', !!ulBack && ulBack.children.length === 3 && (ulBack.textContent ?? '').includes('乙'),
			`li=${ulBack && ulBack.children.length} text=${ulBack && ulBack.textContent}`);
	}
	files.delete('/tmp/ww2.md');
	localStorage.setItem('dsh-doc-reader:settings', JSON.stringify({ mdWysiwyg: false }));
}

// ---------- 30. WYSIWYG adversarial edge cases (regression for the 2026-11-18 review) ----------
{
	const enterWW = async (body) => {
		files.set('/tmp/ww3.md', { status: 200, body });
		localStorage.setItem('dsh-doc-reader:settings', JSON.stringify({ mdWysiwyg: true }));
		// scene isolation: the reader now restores its last session on mount,
		// including auto edit mode and stashed unsaved drafts (v1.0.23) — drop
		// them so every scene starts from the file content it just staged
		localStorage.removeItem('dsh-doc-reader:session');
		for (const k of Object.keys(localStorage)) if (k.startsWith('dsh-doc-reader:draft:')) localStorage.removeItem(k);
		await act(async () => { root.render(React.createElement('div')); }); // unmount first: its cleanup stashes session + draft
		localStorage.removeItem('dsh-doc-reader:session');
		for (const k of Object.keys(localStorage)) if (k.startsWith('dsh-doc-reader:draft:')) localStorage.removeItem(k);
		await act(async () => { root.render(React.createElement(Panel, { key: 'ww3-' + Math.random() })); });
		await typeIntoPath('/tmp/ww3.md');
		await act(async () => { await sleep(80); });
		await act(async () => { btnByTitle('panel.editDocument').dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
		await act(async () => { await sleep(30); });
		return [...rootEl.querySelectorAll('.dr-ww-block')].filter((b) => !b.classList.contains('dr-ww-empty'));
	};
	const editArea = () => rootEl.querySelector('.dr-ww-edit');
	const setVal = Object.getOwnPropertyDescriptor(dom.window.HTMLTextAreaElement.prototype, 'value').set;
	const type = async (text) => {
		const a = editArea();
		await act(async () => { setVal.call(a, text); a.dispatchEvent(new dom.window.Event('input', { bubbles: true })); });
		await act(async () => { await sleep(15); });
		return editArea();
	};

	// ~~~ fences, unclosed fence, blank-only doc, CRLF
	let b = await enterWW('~~~' + '\n' + 'fenced with blank' + '\n\n' + 'inside tildes' + '\n' + '~~~' + '\n\n' + 'after');
	check('ww3: tildes fence kept whole', b.length === 2 && b[0].textContent.includes('inside tildes'));
	b = await enterWW('# h' + '\n\n' + '```' + '\n' + 'never closed' + '\n\n' + 'still fence');
	check('ww3: unclosed fence swallows to EOF', b.length === 2 && b[1].textContent.includes('still fence'));
	b = await enterWW('\n\n\n');
	check('ww3: blank-only doc shows clickable blank rows', b.length === 0 && rootEl.querySelectorAll('.dr-ww-blank').length === 3, `blanks=${rootEl.querySelectorAll('.dr-ww-blank').length}`);
	b = await enterWW('# crlf doc' + '\r\n\r\n' + 'para one' + '\r\n\r\n' + 'para two');
	check('ww3: CRLF splits into blocks', b.length === 3, `got ${b.length}`);

	// ordered list increment + Shift+Enter passes through. Since v1.0.35 the
	// tight list is item-level: Enter commits the item (it renders at once)
	// and activates the fresh "2. " unit.
	b = await enterWW('1. one' + '\n\n' + 'tail');
	const oneLi = rootEl.querySelector('.dr-ww li[data-ww-unit]');
	await act(async () => { oneLi.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
	await act(async () => { await sleep(20); });
	let a = await type('one'); // v1.0.50: the item editor holds the CONTENT only
	a.setSelectionRange(3, 3);
	await act(async () => { a.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })); });
	await act(async () => { await sleep(20); });
	check('ww3: ordered list increments (item-level split)', editArea().value === '' && rootEl.querySelector('.dr-ww-item-marker')?.textContent === '2.' && rootEl.querySelectorAll('.dr-ww li').length === 2,
		`val=${JSON.stringify(editArea() && editArea().value)} mk=${JSON.stringify(rootEl.querySelector('.dr-ww-item-marker')?.textContent)} li=${rootEl.querySelectorAll('.dr-ww li').length}`);
	a = editArea();
	a.setSelectionRange(0, 0);
	await act(async () => { a.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Enter', shiftKey: true, bubbles: true, cancelable: true })); });
	await act(async () => { await sleep(20); });
	// Shift+Enter: native behavior (no marker continuation) — no crash, value has no new "3. "
	check('ww3: shift+enter adds no marker', !editArea().value.includes('3. '), JSON.stringify(editArea().value));

	// undo: empty-stack no-op, redo restores, new edit clears redo
	// (block texts carry their trailing newline — whole-block replacement
	// must include it, otherwise the blank line merges the blocks)
	b = await enterWW('first edit\n\nsecond');
	await act(async () => { b[0].dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
	await act(async () => { await sleep(20); });
	a = await type('first edit');
	await act(async () => { a.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'z', ctrlKey: true, bubbles: true, cancelable: true })); });
	await act(async () => { await sleep(20); });
	const afterUndo = editArea().value;
	await act(async () => { editArea().dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'z', metaKey: true, shiftKey: true, bubbles: true, cancelable: true })); });
	await act(async () => { await sleep(20); });
	check('ww3: redo restores undone edit', editArea().value === 'first edit', 'afterUndo=' + JSON.stringify(afterUndo) + ' afterRedo=' + JSON.stringify(editArea().value));
	await act(async () => { editArea().dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'z', ctrlKey: true, bubbles: true, cancelable: true })); });
	await act(async () => { await sleep(20); });
	const back = editArea().value;
	await act(async () => { await sleep(850); }); // exit the 800ms undo-coalescing window: this edit must clear the redo stack
	a = await type(back + 'X');
	await act(async () => { a.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'z', metaKey: true, shiftKey: true, bubbles: true, cancelable: true })); });
	await act(async () => { await sleep(20); });
	check('ww3: new edit clears the redo stack (redo cannot rewind past it)', editArea().value === back + 'X', JSON.stringify(editArea().value));

	// same-block search hits advance the caret without reactivation
	b = await enterWW('alpha beta alpha');
	await act(async () => { b[0].dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
	await act(async () => { await sleep(20); });
	const searchInput = rootEl.querySelector('.dr-viewbar input[type="search"]');
	await act(async () => {
		const iset = Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value').set;
		iset.call(searchInput, 'alpha');
		searchInput.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
	});
	await act(async () => { searchInput.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); });
	await act(async () => { await sleep(20); });
	const first = editArea();
	const sel1 = first && first.selectionStart;
	const nextBtn = [...rootEl.querySelectorAll('button')].find((x) => (x.getAttribute('aria-label') || x.getAttribute('title')) === 'panel.searchNext');
	await act(async () => { nextBtn.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
	await act(async () => { await sleep(20); });
	check('ww3: second match in same block moves the caret', !!first && first.selectionStart === 11, `sel1=${sel1} sel2=${first && first.selectionStart}`);

	files.delete('/tmp/ww3.md');
	localStorage.setItem('dsh-doc-reader:settings', JSON.stringify({ mdWysiwyg: false }));
}

// ---------- 31. WYSIWYG performance budget (jsdom, generous margins) ----------
{
	const paras = [];
	for (let i = 0; i < 1500; i++) paras.push(`段落 ${i} 的内容,用于压测块渲染与打字路径。`);
	const big = paras.join('\n\n');
	check('ww-perf: corpus is 1500 blocks', big.length > 30000);
	files.set('/tmp/wwperf.md', { status: 200, body: big });
	localStorage.setItem('dsh-doc-reader:settings', JSON.stringify({ mdWysiwyg: true }));
	const t0 = Date.now();
		// scene isolation: the reader now restores its last session on mount,
		// including auto edit mode and stashed unsaved drafts (v1.0.23) — drop
		// them so every scene starts from the file content it just staged
		localStorage.removeItem('dsh-doc-reader:session');
		for (const k of Object.keys(localStorage)) if (k.startsWith('dsh-doc-reader:draft:')) localStorage.removeItem(k);
	await act(async () => { root.render(React.createElement(Panel, { key: 'wwperf' })); });
	await typeIntoPath('/tmp/wwperf.md');
	await act(async () => { await sleep(150); });
	await act(async () => { btnByTitle('panel.editDocument').dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
	await act(async () => { await sleep(150); });
	const renderMs = Date.now() - t0;
	const blocks = [...rootEl.querySelectorAll('.dr-ww-block')].filter((x) => !x.classList.contains('dr-ww-empty'));
	check('ww-perf: 1500 blocks rendered', blocks.length === 1500, `got ${blocks.length}`);
	await act(async () => { blocks[700].dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
	await act(async () => { await sleep(30); });
	const area = rootEl.querySelector('.dr-ww-edit');
	check('ww-perf: middle block activates', !!area);
	const setVal = Object.getOwnPropertyDescriptor(dom.window.HTMLTextAreaElement.prototype, 'value').set;
	const t1 = Date.now();
	for (let k = 1; k <= 30; k++) {
		await act(async () => {
			setVal.call(area, `段落 700 的内容,用于压测块渲染与打字路径。编辑第 ${k} 次`);
			area.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
		});
	}
	const typeMs = Date.now() - t1;
	check('ww-perf: initial render under 20s (jsdom)', renderMs < 20000, `${renderMs}ms`);
	check('ww-perf: 30 keystrokes under 15s (jsdom)', typeMs < 15000, `${typeMs}ms`);
	// Enter (the split path: full re-segmentation + pane re-render) must stay
	// snappy on a large document — v1.0.41 regression clock
	const t2 = Date.now();
	for (let k = 0; k < 5; k++) {
		const ta = rootEl.querySelector('.dr-ww-edit');
		ta.setSelectionRange(ta.value.length, ta.value.length);
		await act(async () => { ta.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })); });
		await act(async () => { await sleep(10); });
	}
	const enterMs = Date.now() - t2;
	check('ww-perf: 5 Enters under 5s (jsdom)', enterMs < 5000, `${enterMs}ms`);
	console.info(`perf: render=${renderMs}ms type30=${typeMs}ms enter5=${enterMs}ms`);
	files.delete('/tmp/wwperf.md');
	localStorage.setItem('dsh-doc-reader:settings', JSON.stringify({ mdWysiwyg: false }));
}

// ---------- 32. WYSIWYG multi-level list rules (ported from composer-lists) ----------
{
	const enterWW = async (body) => {
		files.set('/tmp/ww4.md', { status: 200, body });
		localStorage.setItem('dsh-doc-reader:settings', JSON.stringify({ mdWysiwyg: true }));
		// scene isolation: the reader now restores its last session on mount,
		// including auto edit mode and stashed unsaved drafts (v1.0.23) — drop
		// them so every scene starts from the file content it just staged
		localStorage.removeItem('dsh-doc-reader:session');
		for (const k of Object.keys(localStorage)) if (k.startsWith('dsh-doc-reader:draft:')) localStorage.removeItem(k);
		await act(async () => { root.render(React.createElement(Panel, { key: 'ww4-' + Math.random() })); });
		await typeIntoPath('/tmp/ww4.md');
		await act(async () => { await sleep(80); });
		await act(async () => { btnByTitle('panel.editDocument').dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
		await act(async () => { await sleep(30); });
		const blocks = [...rootEl.querySelectorAll('.dr-ww-block')].filter((b) => !b.classList.contains('dr-ww-empty'));
		if (blocks[0]) await act(async () => { blocks[0].dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
		await act(async () => { await sleep(20); });
		return blocks;
	};
	const area = () => rootEl.querySelector('.dr-ww-edit');
	const setVal = Object.getOwnPropertyDescriptor(dom.window.HTMLTextAreaElement.prototype, 'value').set;
	const type = async (text) => {
		const a = area();
		await act(async () => { setVal.call(a, text); a.dispatchEvent(new dom.window.Event('input', { bubbles: true })); });
		await act(async () => { await sleep(15); });
		return area();
	};
	const key = async (k, opts = {}) => {
		await act(async () => { area().dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...opts })); });
		await act(async () => { await sleep(15); });
		return area();
	};

	// letter-style ordered continuation: a. -> b.
	await enterWW('a. first');
	await act(async () => { area().setSelectionRange(8, 8); }); // 'a. first' is 8 chars
	await key('Enter');
	check('ww4: letter style continues to b. (instant split)', area().value === 'b. ' && rootEl.querySelector('.dr-ww')?.textContent.includes('a. first'), JSON.stringify(area() && area().value));

	// circled style continuation: ① -> ②
	await type('① one');
	await act(async () => { area().setSelectionRange(5, 5); });
	await key('Enter');
	check('ww4: circled style continues (instant split)', area().value === '② ', JSON.stringify(area() && area().value));

	// Tab indents a list line one level and restyles the bullet
	await type('- item');
	await key('Tab');
	check('ww4: Tab indents and restyles bullet', area().value === '    * item', JSON.stringify(area() && area().value));
	// Shift+Tab outdents back
	await key('Tab', { shiftKey: true });
	check('ww4: Shift+Tab outdents back', area().value === '- item', JSON.stringify(area() && area().value));

	// Backspace right after a marker deletes just the marker
	await type('- abc');
	await act(async () => { area().setSelectionRange(2, 2); });
	await key('Backspace');
	check('ww4: Backspace at marker end deletes marker', area().value === 'abc', JSON.stringify(area() && area().value));

	// Backspace on a nested marker promotes one level (restyled marker + renumber)
	await type('1. a' + '\n' + '    1. b');
	await act(async () => { area().setSelectionRange(11, 11); });
	await key('Backspace');
	check('ww4: nested marker backspace promotes', area().value === '1. a' + '\n' + '2. b', JSON.stringify(area() && area().value));

	// Enter renumbering: inserting a middle item renumbers the tail (fresh doc:
	// earlier sub-tests leave their lines behind as separate units now — unmount
	// first and drop the stashed draft so the file content really loads)
	await act(async () => { root.render(React.createElement('div')); });
	localStorage.removeItem('dsh-doc-reader:draft:/tmp/ww4.md');
	await enterWW('1. a\n2. c');
	// the fresh doc is a CommonMark list: activate its first item explicitly
	await act(async () => { rootEl.querySelector('.dr-ww [data-ww-unit]')?.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
	await act(async () => { await sleep(20); });
	await act(async () => { area().setSelectionRange(1, 1); }); // end of the content 'a'
	await key('Enter');
	check('ww4: middle insert renumbers tail (instant split)', area().value === '' && rootEl.querySelector('.dr-ww-item-marker')?.textContent === '2.' && rootEl.querySelectorAll('.dr-ww ol li, .dr-ww ul li').length === 3 && [...rootEl.querySelectorAll('.dr-ww li')].some((li) => li.textContent.trim() === 'c'), `val=${JSON.stringify(area() && area().value)} mk=${JSON.stringify(rootEl.querySelector('.dr-ww-item-marker')?.textContent)} lis=${[...rootEl.querySelectorAll('.dr-ww li')].map((x) => x.textContent.trim()).join('|')}`);

	files.delete('/tmp/ww4.md');
	localStorage.setItem('dsh-doc-reader:settings', JSON.stringify({ mdWysiwyg: false }));
}

// ---------- 33. caret stays after the inserted marker (regression: double compensation) ----------
{
	const enterWW = async (body) => {
		files.set('/tmp/dbg.md', { status: 200, body });
		localStorage.setItem('dsh-doc-reader:settings', JSON.stringify({ mdWysiwyg: true }));
		// scene isolation: the reader now restores its last session on mount,
		// including auto edit mode and stashed unsaved drafts (v1.0.23) — drop
		// them so every scene starts from the file content it just staged
		localStorage.removeItem('dsh-doc-reader:session');
		for (const k of Object.keys(localStorage)) if (k.startsWith('dsh-doc-reader:draft:')) localStorage.removeItem(k);
		await act(async () => { root.render(React.createElement(Panel, { key: 'dbg-' + Math.random() })); });
		await typeIntoPath('/tmp/dbg.md');
		await act(async () => { await sleep(80); });
		await act(async () => { btnByTitle('panel.editDocument').dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
		await act(async () => { await sleep(30); });
		const blocks = [...rootEl.querySelectorAll('.dr-ww-block')].filter((b) => !b.classList.contains('dr-ww-empty'));
		if (blocks[0]) await act(async () => { blocks[0].dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
		await act(async () => { await sleep(20); });
		return () => rootEl.querySelector('.dr-ww-edit');
	};
	const setVal = Object.getOwnPropertyDescriptor(dom.window.HTMLTextAreaElement.prototype, 'value').set;
	const area = await enterWW('第一行文字\n\n第二行文字(上一行末尾按过回车,应各自成段)');
	// user types "1. " at the start of line 1; line 2 is its own para unit now,
	// so only the FIRST unit's text is rewritten (rewriting the whole doc here
	// would duplicate line 2 into the active unit)
	await act(async () => {
		setVal.call(area(), '1. 第一行文字');
		area().dispatchEvent(new dom.window.Event('input', { bubbles: true }));
	});
	await act(async () => { await sleep(20); });
	area().setSelectionRange(8, 8); // end of "1. 第一行文字"
	await act(async () => { area().dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })); });
	await act(async () => { await sleep(30); });
	const a2 = rootEl.querySelector('.dr-ww-edit');
	check('ww-caret: Enter splits with the next marker, caret right after it',
		a2 && a2.value === '' && a2.selectionStart === 0 && rootEl.querySelector('.dr-ww-item-marker')?.textContent === '2.'
			&& rootEl.querySelector('.dr-ww')?.textContent.includes('第一行文字')
			&& rootEl.querySelector('.dr-ww')?.textContent.includes('第二行文字'),
		`val=${JSON.stringify(a2 && a2.value)} sel=${a2 && a2.selectionStart} mk=${JSON.stringify(rootEl.querySelector('.dr-ww-item-marker')?.textContent)}`);
	files.delete('/tmp/dbg.md');
	localStorage.setItem('dsh-doc-reader:settings', JSON.stringify({ mdWysiwyg: false }));
}

// ---------- 34. ported gestures: list toggle, bold, arrow hop, two-stage home ----------
{
	const enterWW = async (body) => {
		files.set('/tmp/ww5.md', { status: 200, body });
		localStorage.setItem('dsh-doc-reader:settings', JSON.stringify({ mdWysiwyg: true }));
		// scene isolation: the reader now restores its last session on mount,
		// including auto edit mode and stashed unsaved drafts (v1.0.23) — drop
		// them so every scene starts from the file content it just staged
		localStorage.removeItem('dsh-doc-reader:session');
		for (const k of Object.keys(localStorage)) if (k.startsWith('dsh-doc-reader:draft:')) localStorage.removeItem(k);
		await act(async () => { root.render(React.createElement(Panel, { key: 'ww5-' + Math.random() })); });
		await typeIntoPath('/tmp/ww5.md');
		await act(async () => { await sleep(80); });
		await act(async () => { btnByTitle('panel.editDocument').dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
		await act(async () => { await sleep(30); });
		const blocks = [...rootEl.querySelectorAll('.dr-ww-block')].filter((b) => !b.classList.contains('dr-ww-empty'));
		if (blocks[0]) await act(async () => { blocks[0].dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
		await act(async () => { await sleep(20); });
		return () => rootEl.querySelector('.dr-ww-edit');
	};
	const setVal = Object.getOwnPropertyDescriptor(dom.window.HTMLTextAreaElement.prototype, 'value').set;
	const area = await enterWW('alpha');
	const type = async (text) => {
		const a = area();
		await act(async () => { setVal.call(a, text); a.dispatchEvent(new dom.window.Event('input', { bubbles: true })); });
		await act(async () => { await sleep(15); });
		return area();
	};
	const key = async (k, opts = {}) => {
		await act(async () => { area().dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...opts })); });
		await act(async () => { await sleep(15); });
		return area();
	};

	// Cmd+Shift+8 converts a plain line to a bullet
	await type('plain line');
	await key('8', { metaKey: true, shiftKey: true });
	check('ww5: cmd+shift+8 makes a bullet', area().value === '- plain line', JSON.stringify(area() && area().value));
	// again converts to ordered via 7
	await key('7', { metaKey: true, shiftKey: true });
	check('ww5: cmd+shift+7 makes ordered', area().value === '1. plain line', JSON.stringify(area() && area().value));
	// again (all ordered) removes the marker
	await key('7', { metaKey: true, shiftKey: true });
	check('ww5: repeated toggle strips the marker', area().value === 'plain line', JSON.stringify(area() && area().value));

	// Cmd+Shift+B wraps / unwraps **
	await type('some words');
	const v = area();
	v.setSelectionRange(5, 10); // "words"
	await key('b', { metaKey: true, shiftKey: true });
	check('ww5: bold wraps selection', area().value === 'some **words**', JSON.stringify(area() && area().value));
	v.setSelectionRange(5, 15); // the whole **words** run
	await key('b', { metaKey: true, shiftKey: true });
	check('ww5: bold unwraps', area().value === 'some words', JSON.stringify(area() && area().value));

	// arrow hop over the marker
	await type('- item one');
	v.setSelectionRange(2, 2); // right after "- "
	await key('ArrowLeft');
	check('ww5: left from marker end reaches line start', area().selectionStart === 0, `sel=${area().selectionStart}`);
	await key('ArrowRight');
	check('ww5: right from line start reaches past marker', area().selectionStart === 2, `sel=${area().selectionStart}`);

	// two-stage home: from mid-line lands after the marker first
	v.setSelectionRange(9, 9);
	await key('Home');
	check('ww5: home lands after the marker first', area().selectionStart === 2, `sel=${area().selectionStart}`);
	await key('Home');
	// second press is NATIVE (jsdom has no default action, so the caret stays)
	check('ww5: second home goes native (no further interception)', area().selectionStart === 2, `sel=${area().selectionStart}`);

	files.delete('/tmp/ww5.md');
	localStorage.setItem('dsh-doc-reader:settings', JSON.stringify({ mdWysiwyg: false }));
}

// ---------- 35. generated markers stay CommonMark-valid (deep Tab cycle) ----------
{
	files.set('/tmp/ww6.md', { status: 200, body: 'item' });
	localStorage.setItem('dsh-doc-reader:settings', JSON.stringify({ mdWysiwyg: true }));
		// scene isolation: the reader now restores its last session on mount,
		// including auto edit mode and stashed unsaved drafts (v1.0.23) — drop
		// them so every scene starts from the file content it just staged
		localStorage.removeItem('dsh-doc-reader:session');
		for (const k of Object.keys(localStorage)) if (k.startsWith('dsh-doc-reader:draft:')) localStorage.removeItem(k);
	await act(async () => { root.render(React.createElement(Panel, { key: 'ww6' })); });
	await typeIntoPath('/tmp/ww6.md');
	await act(async () => { await sleep(80); });
	await act(async () => { btnByTitle('panel.editDocument').dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
	await act(async () => { await sleep(30); });
	const blocks = [...rootEl.querySelectorAll('.dr-ww-block')].filter((b) => !b.classList.contains('dr-ww-empty'));
	await act(async () => { blocks[0].dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
	await act(async () => { await sleep(20); });
	const setVal = Object.getOwnPropertyDescriptor(dom.window.HTMLTextAreaElement.prototype, 'value').set;
	// start from a level-0 bullet and Tab three times: markers must cycle -/*/+ then -
	const type = async (text) => {
		await act(async () => { setVal.call(rootEl.querySelector('.dr-ww-edit'), text); rootEl.querySelector('.dr-ww-edit').dispatchEvent(new dom.window.Event('input', { bubbles: true })); });
		await act(async () => { await sleep(15); });
	};
	await type('- item');
	for (let i = 0; i < 3; i++) {
		await act(async () => { rootEl.querySelector('.dr-ww-edit').dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true })); });
		await act(async () => { await sleep(15); });
	}
	const v = rootEl.querySelector('.dr-ww-edit').value;
	check('ww6: deep Tab cycles CommonMark markers only', v === ' '.repeat(12) + '- item', JSON.stringify(v));
	// every generated line parses as a markdown list item in the preview pipeline
	const lines = v.split('\n');
	check('ww6: marker is md-valid on every level', /^\s*[-*+]\s/.test(lines[0]));
	files.delete('/tmp/ww6.md');
	localStorage.setItem('dsh-doc-reader:settings', JSON.stringify({ mdWysiwyg: false }));
}

// ---------- 36. configurable per-level marker styles ----------
{
	files.set('/tmp/ww7.md', { status: 200, body: 'item' });
	localStorage.setItem('dsh-doc-reader:settings', JSON.stringify({ mdWysiwyg: true, mdListBullets: ['-', '+', '*', '-', '*', '+'], mdListOrdered: [')', '.', '.', '.', '.', '.'] }));
		// scene isolation: the reader now restores its last session on mount,
		// including auto edit mode and stashed unsaved drafts (v1.0.23) — drop
		// them so every scene starts from the file content it just staged
		localStorage.removeItem('dsh-doc-reader:session');
		for (const k of Object.keys(localStorage)) if (k.startsWith('dsh-doc-reader:draft:')) localStorage.removeItem(k);
	await act(async () => { root.render(React.createElement(Panel, { key: 'ww7' })); });
	await typeIntoPath('/tmp/ww7.md');
	await act(async () => { await sleep(80); });
	await act(async () => { btnByTitle('panel.editDocument').dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
	await act(async () => { await sleep(30); });
	const blocks = [...rootEl.querySelectorAll('.dr-ww-block')].filter((b) => !b.classList.contains('dr-ww-empty'));
	await act(async () => { blocks[0].dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
	await act(async () => { await sleep(20); });
	const setVal = Object.getOwnPropertyDescriptor(dom.window.HTMLTextAreaElement.prototype, 'value').set;
	const area = () => rootEl.querySelector('.dr-ww-edit');
	await act(async () => { setVal.call(area(), 'item'); area().dispatchEvent(new dom.window.Event('input', { bubbles: true })); });
	await act(async () => { await sleep(15); });
	// ordered toggle uses the configured level-1 suffix: "1)"
	await act(async () => { area().dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: '7', metaKey: true, shiftKey: true, bubbles: true, cancelable: true })); });
	await act(async () => { await sleep(15); });
	check('ww7: ordered toggle honors configured suffix', area().value === '1) item', JSON.stringify(area() && area().value));
	// ordered item Tab converts to the level-2 ordered style: "1."
	await act(async () => { area().dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true })); });
	await act(async () => { await sleep(15); });
	check('ww7: ordered item Tab converts to level style', area().value === '    1. item', JSON.stringify(area() && area().value));
	// a BULLET item Tab uses the configured level-2 bullet: "+"
	const setVal2 = Object.getOwnPropertyDescriptor(dom.window.HTMLTextAreaElement.prototype, 'value').set;
	await act(async () => { setVal2.call(area(), '- item'); area().dispatchEvent(new dom.window.Event('input', { bubbles: true })); });
	await act(async () => { await sleep(15); });
	await act(async () => { area().dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true })); });
	await act(async () => { await sleep(15); });
	check('ww7: bullet indent uses configured level bullet', area().value === '    + item', JSON.stringify(area() && area().value));
	files.delete('/tmp/ww7.md');
	localStorage.setItem('dsh-doc-reader:settings', JSON.stringify({ mdWysiwyg: false }));
}

// ---------- 37. v1.0.35 line-level units: list items + quote rows ----------
{
	const enterWW = async (body) => {
		files.set('/tmp/ww9.md', { status: 200, body });
		localStorage.setItem('dsh-doc-reader:settings', JSON.stringify({ mdWysiwyg: true }));
		// unmount first (its cleanup stashes session + draft), THEN clear both
		await act(async () => { root.render(React.createElement('div')); });
		localStorage.removeItem('dsh-doc-reader:session');
		for (const k of Object.keys(localStorage)) if (k.startsWith('dsh-doc-reader:draft:')) localStorage.removeItem(k);
		await act(async () => { root.render(React.createElement(Panel, { key: 'ww9-' + Math.random() })); });
		await typeIntoPath('/tmp/ww9.md');
		await act(async () => { await sleep(80); });
		await act(async () => { btnByTitle('panel.editDocument').dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
		await act(async () => { await sleep(30); });
	};
	const setVal = Object.getOwnPropertyDescriptor(dom.window.HTMLTextAreaElement.prototype, 'value').set;
	const area = () => rootEl.querySelector('.dr-ww-edit');
	const countUlLis = () => [...rootEl.querySelectorAll('.dr-ww ul')].reduce((n, u) => n + u.children.length, 0);
	const key = async (k, opts = {}) => {
		await act(async () => { area().dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...opts })); });
		await act(async () => { await sleep(20); });
	};

	const md = [
		'# H',
		'',
		'- one',
		'- two',
		'  - two-a',
		'  - two-b',
		'- three',
		'',
		'> quote one',
		'> quote **bold** two',
		'>',
		'> after blank',
		'',
		'1. first',
		'2. second',
		'',
		'tail',
	].join('\n');
	await enterWW(md);
	const ul = rootEl.querySelector('.dr-ww ul');
	check('ww9: tight list renders one real nested ul', !!ul && ul.querySelectorAll('li').length === 5);
	const lis = [...rootEl.querySelectorAll('li[data-ww-unit]')];
	check('ww9: every list item is an edit unit (incl nested)', lis.length === 7, `got ${lis.length}`); // 5 + 2 ordered
	check('ww9: no textarea before activation', !area());
	const bq = rootEl.querySelector('.dr-ww blockquote');
	check('ww9: quote renders one blockquote with rows', !!bq && bq.querySelectorAll('.dr-ww-row').length === 4);

	// click nested item two-b: only that item shows source
	const twoB = lis.find((li) => (li.textContent ?? '').trim() === 'two-b');
	await act(async () => { twoB.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
	await act(async () => { await sleep(20); });
	check('ww9: nested item activates with content only', area() && area().value === 'two-b' && rootEl.querySelector('.dr-ww-item-marker')?.textContent === '-',
		JSON.stringify(area() && area().value) + ' mk=' + JSON.stringify(rootEl.querySelector('.dr-ww-item-marker')?.textContent));
	// v1.0.50: alignment is STRUCTURAL — the marker is its own fixed-width
	// span sitting before the editor, and the textarea carries no measured
	// margin at all (both font-measurement engines returned 0 in the real
	// webview across v1.0.48/49, sliding the text right)
	check('ww9: marker span precedes the editor, no measured margin',
		parseFloat(area().style.marginLeft || '0') === 0 && !!rootEl.querySelector('li.dr-ww-item-active .dr-ww-item-marker') && area().previousElementSibling?.classList?.contains('dr-ww-item-marker'),
		`ml=${area().style.marginLeft}`);
	// v1.0.55: the active li STAYS display:list-item (an ol counts it —
	// display:flex dropped it and every sibling below numbered one low) and
	// the flex row lives in the inner wrapper
	check('ww9: active li keeps list-item display with inner flex row',
		rootEl.querySelector('li.dr-ww-item-active')?.style.display === 'list-item' && !!rootEl.querySelector('li.dr-ww-item-active > .dr-ww-item-row') && !!rootEl.querySelector('li.dr-ww-item-active > .dr-ww-item-row > .dr-ww-item-marker'),
		`disp=${rootEl.querySelector('li.dr-ww-item-active')?.style.display} row=${!!rootEl.querySelector('.dr-ww-item-row')}`);
	const activeLi = rootEl.querySelector('li.dr-ww-item-active');
	check('ww9: active li hosts the editor and hides its css marker', !!activeLi && activeLi.querySelector('textarea') === area());
	check('ww9: siblings stay rendered', ul.querySelectorAll('li').length === 5 && ul.textContent.includes('two-a'));
	// v1.0.35: the item's own line wraps in .dr-ww-line with nested lists as
	// SIBLINGS — hover and active pills both cover one line, never the subtree
	{
		const twoLi = [...rootEl.querySelectorAll('li[data-ww-unit]')].find((li) => (li.querySelector('.dr-ww-line')?.textContent ?? '').trim() === 'two');
		check('ww9: item own line box beside its nested list', !!twoLi && !!twoLi.querySelector(':scope > .dr-ww-line') && !!twoLi.querySelector(':scope > ul')
			&& !twoLi.querySelector('.dr-ww-line ul'), `twoLi=${!!twoLi}`);
	}

	// vertical hops between units keep the column
	await act(async () => { area().setSelectionRange(5, 5); }); // end of the content 'two-b'
	await key('ArrowUp');
	check('ww9: ArrowUp activates previous item', area() && area().value === 'two-a', JSON.stringify(area() && area().value));
	await key('ArrowDown');
	check('ww9: ArrowDown returns', area() && area().value === 'two-b', JSON.stringify(area() && area().value));

	// Enter at line end: the item renders at once, a fresh marker unit activates
	await act(async () => { area().setSelectionRange(5, 5); }); // end of 'two-b'
	await key('Enter');
	check('ww9: Enter splits to a fresh marker unit', area() && area().value === '' && rootEl.querySelector('.dr-ww-item-marker')?.textContent === '-',
		JSON.stringify(area() && area().value) + ' mk=' + JSON.stringify(rootEl.querySelector('.dr-ww-item-marker')?.textContent));
	check('ww9: split item renders immediately', countUlLis() === 6 && ul.textContent.includes('two-b'), `lis=${countUlLis()}`);
	// Enter on the empty unit removes it (blank line splits the list, no stray marker)
	await key('Enter');
	check('ww9: Enter on empty item removes it', countUlLis() === 5, `lis=${countUlLis()}`);

	// quote rows: click the bold row — source with marker, others rendered
	const rows = [...rootEl.querySelectorAll('.dr-ww-row')];
	const boldRow = rows.find((r) => (r.textContent ?? '').includes('bold'));
	await act(async () => { boldRow.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
	await act(async () => { await sleep(20); });
	check('ww9: quote row activates with marker source', area() && area().value === '> quote **bold** two', JSON.stringify(area() && area().value));
	check('ww9: other rows stay rendered', bq.textContent.includes('quote one') && bq.querySelectorAll('.dr-ww-row').length === 4);
	// Enter mid-row splits with the marker continued on the new row
	await act(async () => { area().setSelectionRange(8, 8); }); // after '> quote '
	await key('Enter');
	check('ww9: quote Enter continues marker', area() && area().value === '> **bold** two', JSON.stringify(area() && area().value));
	check('ww9: quote row count grew', bq.querySelectorAll('.dr-ww-row').length === 5, `rows=${bq.querySelectorAll('.dr-ww-row').length}`);

	// ordered items are units too
	const second = [...rootEl.querySelectorAll('li[data-ww-unit]')].find((li) => (li.textContent ?? '').trim() === 'second');
	await act(async () => { second.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
	await act(async () => { await sleep(20); });
	check('ww9: ordered item activates', area() && area().value === 'second' && rootEl.querySelector('.dr-ww-item-marker')?.textContent === '2.',
		JSON.stringify(area() && area().value) + ' mk=' + JSON.stringify(rootEl.querySelector('.dr-ww-item-marker')?.textContent));
	// regression (v1.0.35 fix): continuation must number from the whole list —
	// renumbering on the unit text alone restarted counters and turned "3. "
	// back into "2. " after 1./2. were already present
	await act(async () => { area().setSelectionRange(6, 6); }); // end of 'second'
	await key('Enter');
	check('ww9: ordered continuation numbers from the list', area() && area().value === '' && rootEl.querySelector('.dr-ww-item-marker')?.textContent === '3.',
		JSON.stringify(area() && area().value) + ' mk=' + JSON.stringify(rootEl.querySelector('.dr-ww-item-marker')?.textContent));
	check('ww9: ordered split renders previous item', rootEl.querySelectorAll('.dr-ww ol li').length === 3, `oli=${rootEl.querySelectorAll('.dr-ww ol li').length}`);

	// v1.0.35: a drag-selection must not activate a unit (multi-line copy stands)
	{
		const target = [...rootEl.querySelectorAll('li[data-ww-unit]')].find((li) => (li.textContent ?? '').trim() === 'first');
		const textNode = target?.querySelector('.dr-ww-run')?.firstChild;
		check('ww9: setup — rendered text node present', !!textNode && textNode.nodeType === 3);
		dom.window.getSelection().setBaseAndExtent(textNode, 0, textNode, 3);
		await act(async () => { target.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
		await act(async () => { await sleep(20); });
		check('ww9: click concluding a selection does not activate', !rootEl.querySelector('.dr-ww-edit') || rootEl.querySelector('.dr-ww-edit')?.value !== 'first', 'activated anyway');
		dom.window.getSelection().removeAllRanges();
		await act(async () => { target.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
		await act(async () => { await sleep(20); });
		check('ww9: plain click after clearing selection activates', area() && area().value === 'first', JSON.stringify(area() && area().value));
	}
	// ⌘A staging: full unit selection + ⌘A again → whole-document selection
	{
		const a = area();
		a.setSelectionRange(0, a.value.length); // simulate the first ⌘A's result
		await act(async () => { a.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'a', metaKey: true, bubbles: true, cancelable: true })); });
		await act(async () => { await sleep(20); });
		check('ww9: ⌘A twice deactivates the unit for whole-doc selection', !rootEl.querySelector('.dr-ww-edit'), 'textarea still mounted');
		// v1.0.45: the whole-document select is SOFT — the article is tinted
		// and no giant DOM Range is built (it froze the webview on large docs)
		check('ww9: whole-document selection is SOFT (tint, no DOM range)', rootEl.querySelector('.dr-ww.dr-ww-selecting') != null && String(dom.window.getSelection()) === '', `tint=${!!rootEl.querySelector('.dr-ww-selecting')} sel=${JSON.stringify(String(dom.window.getSelection()).slice(0, 20))}`);
	}
	{ // partial selection + ⌘A stays native (no expansion)
		const again = [...rootEl.querySelectorAll('[data-ww-unit]')].find((el) => (el.textContent ?? '').trim() === 'tail');
		check('ww9: setup — tail unit rendered', !!again);
		dom.window.getSelection().removeAllRanges();
		await act(async () => { again.dispatchEvent(new dom.window.MouseEvent('mousedown', { bubbles: true })); });
		await act(async () => { again.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
		await act(async () => { await sleep(20); });
		const a2 = area();
		a2.setSelectionRange(1, 2);
		await act(async () => { a2.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'a', metaKey: true, bubbles: true, cancelable: true })); });
		await act(async () => { await sleep(20); });
		check('ww9: partial-selection ⌘A keeps the unit (native select)', !!rootEl.querySelector('.dr-ww-edit'), 'unit lost');
	}
	// cut over a rendered cross-unit selection → clipboard + source splice
	{
		const lineText = (li) => (li.querySelector(':scope > .dr-ww-line')?.textContent ?? '').trim();
		const oneEl = [...rootEl.querySelectorAll('li[data-ww-unit]')].find((li) => lineText(li) === 'one');
		const twoEl = [...rootEl.querySelectorAll('li[data-ww-unit]')].find((li) => lineText(li) === 'two');
		const n1 = oneEl?.querySelector('.dr-ww-run')?.firstChild;
		const n2 = twoEl?.querySelector('.dr-ww-run')?.firstChild;
		check('ww9: setup — cut source nodes present', !!n1 && !!n2, `one=${!!oneEl} two=${!!twoEl} run1=${!!oneEl?.querySelector('.dr-ww-run')} text=${oneEl?.textContent ?? ''}`);
		// dragging over rendered content blurs the unit textarea in real usage
		// (blur FIRST: it can clear the document selection in jsdom)
		try { dom.window.document.activeElement?.blur?.(); } catch { /* jsdom */ }
		dom.window.getSelection().setBaseAndExtent(n1, 0, n2, (n2.nodeValue ?? '').length);
		await act(async () => { dom.window.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'x', metaKey: true, bubbles: true, cancelable: true })); });
		await act(async () => { await sleep(30); });
		const linesNow = [...rootEl.querySelectorAll('li[data-ww-unit]')].map((li) => (li.querySelector(':scope > .dr-ww-line')?.textContent ?? '').trim());
		// the selection spanned one→two only: those units leave the source; the
		// nested two-a/two-b sat OUTSIDE the range and must survive
		check('ww9: cut removes exactly the selected units',
			!linesNow.includes('one') && !linesNow.includes('two') && linesNow.includes('three') && linesNow.includes('two-a'),
			linesNow.join('|'));
	}
	// whole-document selection + Backspace empties the draft
	{
		const t = [...rootEl.querySelectorAll('[data-ww-unit]')].find((el) => (el.textContent ?? '').trim() === 'tail');
		dom.window.getSelection().removeAllRanges();
		await act(async () => { t.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
		await act(async () => { await sleep(20); });
		const a3 = area();
		a3.setSelectionRange(0, a3.value.length);
		await act(async () => { a3.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'a', metaKey: true, bubbles: true, cancelable: true })); });
		await act(async () => { await sleep(20); });
		await act(async () => { dom.window.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Backspace', bubbles: true, cancelable: true })); });
		await act(async () => { await sleep(30); });
		check('ww9: Backspace over the whole-document selection empties the draft', rootEl.querySelectorAll('[data-ww-unit]').length === 1 && (rootEl.querySelector('.dr-ww')?.textContent ?? '').trim() === '', `units=${rootEl.querySelectorAll('[data-ww-unit]').length}`);
		check('ww9: after delete-all the caret sits on the empty first line (v1.0.43)', (() => { const ta = rootEl.querySelector('.dr-ww-edit'); return !!ta && ta.value === '' && dom.window.document.activeElement === ta; })(), `ta=${!!rootEl.querySelector('.dr-ww-edit')}`);
	}

	// degraded group (heading glued to a tight list) falls back whole-block
	await enterWW('- a\n- b\n# glued');
	check('ww9: degraded list falls back to whole block', !!rootEl.querySelector('.dr-ww-block[data-ww-group]') && !rootEl.querySelector('li[data-ww-unit]'));

	// byte-exact save after an item-level edit (v1.0.50: the editor holds the
	// CONTENT — the marker prefix is re-attached on commit, save stays raw)
	await enterWW('- keep\n- edit me');
	const editLi = [...rootEl.querySelectorAll('li[data-ww-unit]')].find((li) => (li.textContent ?? '').trim() === 'edit me');
	await act(async () => { editLi.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
	await act(async () => { await sleep(20); });
	await act(async () => { setVal.call(area(), 'edited'); area().dispatchEvent(new dom.window.Event('input', { bubbles: true })); });
	await act(async () => { await sleep(20); });
	let savedBody = null;
	routeHandlers.set('/save', async (url, opts) => {
		if (opts.method !== 'POST') return null;
		savedBody = JSON.parse(opts.body);
		return respond(200, JSON.stringify({ ok: true }));
	});
	await act(async () => { btnByTitle('panel.save').dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
	await act(async () => { await sleep(40); });
	check('ww9: item edit saves byte-exact splice', savedBody?.content === '- keep\n- edited', JSON.stringify(savedBody && savedBody.content));
	routeHandlers.delete('/save');
	files.delete('/tmp/ww9.md');
	localStorage.setItem('dsh-doc-reader:settings', JSON.stringify({ mdWysiwyg: false }));
}

	// ---------- 33. v1.0.23: edit-mode selection bar + session restore on re-entry ----------
	{
		// A. edit-mode selection bar over the source textarea
		files.set('/tmp/editsel.md', { status: 200, body: 'alpha beta gamma\n' });
		await act(async () => { root.render(React.createElement('div')); }); // unmount first: cleanup stashes session + draft
		localStorage.removeItem('dsh-doc-reader:session');
		for (const k of Object.keys(localStorage)) if (k.startsWith('dsh-doc-reader:draft:')) localStorage.removeItem(k);
		await act(async () => { root.render(React.createElement(Panel, { key: 'editsel' })); });
		await typeIntoPath('/tmp/editsel.md');
		await act(async () => { await sleep(120); });
		await act(async () => { btnByTitle('panel.editDocument').dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
		await act(async () => { await sleep(30); });
		const area = rootEl.querySelector('.dr-editor');
		check('editsel: editor textarea mounted', !!area);
		// jsdom never fires selectionchange itself: select inside the textarea, then poke the listener
		if (area) {
			area.focus();
			area.setSelectionRange(0, 5); // "alpha"
			await act(async () => { document.dispatchEvent(new dom.window.Event('selectionchange')); });
			await act(async () => { await sleep(220); });
			const bar = rootEl.querySelector('[data-doc-reader-selbar]');
			check('editsel: selection bar appears in edit mode', !!bar && bar.querySelectorAll('button').length === 11); // v1.0.75: + the inline AI edit action; v1.0.90: + six format buttons
			// bar actions must read the TEXTAREA selection, not window.getSelection()
			if (bar) {
				let translated = null;
				routeHandlers.set('/translate', async (url, opts) => { translated = JSON.parse(opts.body); return respond(200, JSON.stringify({ ok: true, text: '编辑态翻译' })); });
				await act(async () => { bar.querySelector('[data-selbar-action="translate"]').dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
				await act(async () => { await sleep(80); });
				check('editsel: translate reads the textarea selection', translated?.text === 'alpha', JSON.stringify(translated && translated.text));
				const closeT = [...rootEl.querySelectorAll('button')].find((b) => (b.getAttribute('aria-label') || b.getAttribute('title')) === 'panel.close');
				await act(async () => { closeT.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
				routeHandlers.delete('/translate');
			}
			// collapsed caret: the bar must go away
			area.setSelectionRange(0, 0);
			await act(async () => { document.dispatchEvent(new dom.window.Event('selectionchange')); });
			await act(async () => { await sleep(220); });
			check('editsel: bar hides when the selection collapses', !rootEl.querySelector('[data-doc-reader-selbar]'));
		}
		// B. session restore: leave an unsaved edit, exit the plugin, come back
		const setArea = Object.getOwnPropertyDescriptor(dom.window.HTMLTextAreaElement.prototype, 'value').set;
		await act(async () => { setArea.call(area, 'alpha beta DELTA\n'); area.dispatchEvent(new dom.window.Event('input', { bubbles: true })); });
		await act(async () => { await sleep(20); });
		await act(async () => { root.render(React.createElement('div')); }); // "exit the plugin"
		const savedSession = JSON.parse(localStorage.getItem('dsh-doc-reader:session') ?? 'null');
		check('session: unmount saves the live state', savedSession?.path === '/tmp/editsel.md' && savedSession?.editing === true, JSON.stringify(savedSession));
		check('session: unsaved draft stashed', localStorage.getItem('dsh-doc-reader:draft:/tmp/editsel.md')?.includes('DELTA') === true);
		await act(async () => { root.render(React.createElement(Panel, { key: 'editsel-back' })); }); // "re-enter"
		await act(async () => { await sleep(250); }); // auto-open probe + fetch + auto-edit
		const area2 = rootEl.querySelector('.dr-editor');
		check('session: last document reopened', rootEl.querySelector('.dr-path')?.value === '/tmp/editsel.md');
		check('session: edit mode restored', !!area2);
		check('session: unsaved draft restored', area2?.value === 'alpha beta DELTA\n', JSON.stringify(area2 && area2.value));
		// C. leaving edit on purpose: next re-entry starts in reading mode
		dom.window.confirm = () => true; // discard the dirty draft
		await act(async () => { btnByTitle('panel.exitEdit').dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
		await act(async () => { await sleep(30); });
		check('session: exit edit returns to reading mode', !rootEl.querySelector('.dr-editor'));
		await act(async () => { root.render(React.createElement('div')); });
		await act(async () => { root.render(React.createElement(Panel, { key: 'editsel-read' })); });
		await act(async () => { await sleep(250); });
		check('session: re-entry after read-mode exit stays read mode', rootEl.querySelector('.dr-path')?.value === '/tmp/editsel.md' && !rootEl.querySelector('.dr-editor'));
		files.delete('/tmp/editsel.md');
	}

// ---------- 37. hardening: suffix continuation, cfg sanitize, num clamp, gesture perf ----------
{
	const enterWW = async (body, settings = {}, filePath = '/tmp/ww8.md') => {
		files.set(filePath, { status: 200, body });
		localStorage.setItem('dsh-doc-reader:settings', JSON.stringify({ mdWysiwyg: true, ...settings }));
		await act(async () => { root.render(React.createElement(Panel, { key: 'ww8-' + Math.random() })); });
		await act(async () => { root.render(React.createElement(Panel, { key: 'ww8-' + Math.random() })); });
		// AFTER remount: the unmounting panel stashes its session + draft during
		// render — clear the session and every draft so no earlier scenario on
		// any path leaks into this one through restore
		localStorage.removeItem('dsh-doc-reader:session');
		for (const k of Object.keys(localStorage)) if (k.startsWith('dsh-doc-reader:draft:')) localStorage.removeItem(k);
		await typeIntoPath(filePath);
		for (let w = 0; w < 100 && !btnByTitle('panel.editDocument') && !btnByTitle('panel.exitEdit'); w++) await act(async () => { await sleep(100); }); // big docs render slower
		// session restore (v1.0.23) can remount straight into edit mode on the
		// same path: exit first so the edit toggle below is reachable
		const exitBtn = btnByTitle('panel.exitEdit');
		if (exitBtn) { await act(async () => { exitBtn.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); }); await act(async () => { await sleep(30); }); }
		const editBtn = btnByTitle('panel.editDocument');
		if (!editBtn) return () => null; // render never settled: skip this scenario gracefully
		await act(async () => { editBtn.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); }); // enter edit mode (was missing: blocks never rendered)
		await act(async () => { await sleep(30); });
		// v1.0.35: tight lists render item-level <li data-ww-unit>, not .dr-ww-block
		const unit = rootEl.querySelector('.dr-ww-block:not(.dr-ww-empty)') ?? rootEl.querySelector('.dr-ww [data-ww-unit]');
		if (unit) await act(async () => { unit.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
		await act(async () => { await sleep(20); });
		return () => rootEl.querySelector('.dr-ww-edit');
	};
	const setVal = Object.getOwnPropertyDescriptor(dom.window.HTMLTextAreaElement.prototype, 'value').set;
	const type = async (text) => {
		const a = rootEl.querySelector('.dr-ww-edit');
		await act(async () => { setVal.call(a, text); a.dispatchEvent(new dom.window.Event('input', { bubbles: true })); });
		await act(async () => { await sleep(15); });
		return rootEl.querySelector('.dr-ww-edit');
	};
	const key = async (k, opts = {}) => {
		await act(async () => { rootEl.querySelector('.dr-ww-edit').dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...opts })); });
		await act(async () => { await sleep(15); });
		return rootEl.querySelector('.dr-ww-edit');
	};

	// paren-suffix continuation: 1) -> 2)  (guarded: a crashed scene would take
	// down every scenario after it — degrade to FAIL lines instead)
	const area = await enterWW('1) one');
	if (area && area()) {
		await act(async () => { rootEl.querySelector('.dr-ww-edit').setSelectionRange(6, 6); });
		await key('Enter');
		check('ww8: paren suffix continues 2)', rootEl.querySelector('.dr-ww-edit').value === '' && rootEl.querySelector('.dr-ww-item-marker')?.textContent === '2)' && rootEl.querySelectorAll('.dr-ww li').length === 2,
			`val=${JSON.stringify(rootEl.querySelector('.dr-ww-edit')?.value)} mk=${JSON.stringify(rootEl.querySelector('.dr-ww-item-marker')?.textContent)} lis=${[...rootEl.querySelectorAll('.dr-ww li')].map((x) => x.textContent.trim()).join('|')}`);

		// absurd hand-written number is clamped, not exploded (single-line doc:
		// stays one plain unit, so the continuation lands in the same textarea)
		const areaB = await enterWW('99999999999999. big', {}, '/tmp/ww8b.md');
		if (areaB && areaB()) {
			await act(async () => { rootEl.querySelector('.dr-ww-edit').setSelectionRange(18, 18); });
			await key('Enter');
			const v = rootEl.querySelector('.dr-ww-edit').value;
			check('ww8: absurd number clamped on continuation', !/\n\d{6,}/.test(v), JSON.stringify(v));
		} else check('ww8: absurd number scenario ran', false, 'editor never became ready');
	} else check('ww8: suffix continuation scenario ran', false, 'editor never became ready');

	// tampered settings fall back to valid defaults (no invalid markers generated)
	const area2 = await enterWW('plain', { mdListBullets: ['x', '(', '+', '-', '*', '+'], mdListOrdered: ['(', '.', '.', '.', '.', '.'] });
	if (area2 && area2()) {
		await key('8', { metaKey: true, shiftKey: true });
		check('ww8: tampered bullet cfg falls back to -', rootEl.querySelector('.dr-ww-edit').value === '- plain', JSON.stringify(rootEl.querySelector('.dr-ww-edit') && rootEl.querySelector('.dr-ww-edit').value));
		await key('7', { metaKey: true, shiftKey: true });
		check('ww8: tampered ordered cfg falls back to 1.', rootEl.querySelector('.dr-ww-edit').value === '1. plain', JSON.stringify(rootEl.querySelector('.dr-ww-edit') && rootEl.querySelector('.dr-ww-edit').value));
	} else check('ww8: cfg fallback scenario ran', false, 'editor never became ready');

	// gesture perf: 4000-item list, Enter in the middle stays within budget
	const big = Array.from({ length: 4000 }, (_, i) => `${i % 80 + 1}. item ${i}`).join('\n');
	const area3 = await enterWW(big);
	if (area3()) {
	const t0 = Date.now();
	const a3 = rootEl.querySelector('.dr-ww-edit');
	await act(async () => { a3.setSelectionRange(2000, 2000); });
	await act(async () => { a3.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })); });
	await act(async () => { await sleep(30); });
	const ms = Date.now() - t0;
	check('ww8: Enter on a 4000-item list under 8s (jsdom)', ms < 8000, `${ms}ms`);
	} else check('ww8: Enter perf scenario ran', false, 'editor never became ready');

	files.delete('/tmp/ww8.md');
	files.delete('/tmp/ww8b.md');
	localStorage.setItem('dsh-doc-reader:settings', JSON.stringify({ mdWysiwyg: false }));
}

	// ---------- notes dir setting (v1.0.31: ⚙ panel owns the notes root) ----------
{
	await act(async () => { root.render(React.createElement('div')); });
	localStorage.removeItem('dsh-doc-reader:session');
	for (const k of Object.keys(localStorage)) if (k.startsWith('dsh-doc-reader:draft:')) localStorage.removeItem(k);
	localStorage.removeItem('dsh-doc-reader:notes-root');
		localStorage.removeItem('dsh-doc-reader:notes-expanded');
	let cfgState = { notesDir: '/tmp/default-notes' };
	const cfgPosts = [];
	routeHandlers.set('/config', async (url, opts) => {
		if (opts?.method === 'POST') {
			const body = JSON.parse(opts.body);
			cfgPosts.push(body);
			if (typeof body.notesDir === 'string') cfgState.notesDir = body.notesDir || '/tmp/default-notes';
			return respond(200, JSON.stringify(cfgState));
		}
		return respond(200, JSON.stringify(cfgState));
	});
	routeHandlers.set('/list', async (url) => {
		const dir = url.includes('path=') ? decodeURIComponent(url.split('path=')[1]) : cfgState.notesDir;
		return respond(200, JSON.stringify({ path: dir, entries: [
			{ path: `${dir}/子目录`, name: '子目录', directory: true, size: null },
			{ path: `${dir}/根笔记.md`, name: '根笔记.md', directory: false, size: 1 },
		], truncated: false }));
	});
	await act(async () => { root.render(React.createElement(Panel, { key: 'notesdir' })); });
	await act(async () => { await sleep(150); });
	check('notesdir: tree lists the configured root', rootEl.querySelector('.dr-side-scroll')?.textContent.includes('根笔记.md'));
	const gear2 = [...rootEl.querySelectorAll('button')].find((b) => b.getAttribute('aria-label') === 'panel.settings');
	await act(async () => { gear2.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
	await act(async () => { await sleep(30); });
	const dirInput = rootEl.querySelector('[data-doc-reader-notes-dir]');
	check('notesdir: settings offers the notes path field', !!dirInput && dirInput.value === '/tmp/default-notes', dirInput?.value);
	// directory picker: 选择… → navigate → 选择此目录 → autofill
	const pickBtn = () => rootEl.querySelector('button[aria-label="panel.chooseDirBtn"]');
	check('notesdir: picker icon lives inside the input row', !!pickBtn() && !!pickBtn().closest('div').querySelector('[data-doc-reader-notes-dir]'));
	await act(async () => { pickBtn().dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
	await act(async () => { await sleep(60); });
	check('notesdir: picker opens with navigation', !!rootEl.querySelector('.dr-crumbs'));
	await act(async () => { [...rootEl.querySelectorAll('[role="dialog"] .dr-row')].find((r) => r.textContent.includes('子目录')).dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
	await act(async () => { await sleep(40); });
	await act(async () => { [...rootEl.querySelectorAll('button')].find((b) => b.textContent.includes('panel.pickThisDir')).dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
	await act(async () => { await sleep(30); });
	check('notesdir: picked dir autofills the input', rootEl.querySelector('[data-doc-reader-notes-dir]')?.value === '/tmp/default-notes/子目录', rootEl.querySelector('[data-doc-reader-notes-dir]')?.value);
	await act(async () => { [...rootEl.querySelectorAll('button')].find((b) => (b.getAttribute('aria-label') || b.getAttribute('title')) === 'panel.save').dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
	await act(async () => { await sleep(120); });
	check('notesdir: save posts the picked root', cfgPosts.some((c) => c.notesDir === '/tmp/default-notes/子目录'));
	check('notesdir: sidebar follows the new root', JSON.parse(localStorage.getItem('dsh-doc-reader:notes-root') ?? 'null') === '/tmp/default-notes/子目录');
	routeHandlers.delete('/config');
	routeHandlers.delete('/list');
	localStorage.removeItem('dsh-doc-reader:notes-root');
		localStorage.removeItem('dsh-doc-reader:notes-expanded');
}

	// ---------- 34. browse overlay (creation UI lives in the notes sidebar since v1.0.31) ----------
{
	await act(async () => { root.render(React.createElement('div')); });
	localStorage.removeItem('dsh-doc-reader:session');
	for (const k of Object.keys(localStorage)) if (k.startsWith('dsh-doc-reader:draft:')) localStorage.removeItem(k);
	localStorage.removeItem('dsh-doc-reader:last-browse');
	let listedDir = '';
	routeHandlers.set('/list', async (url) => {
		listedDir = url.includes('path=') ? decodeURIComponent(url.split('path=')[1]) : '/tmp/cr';
		return respond(200, JSON.stringify({ path: listedDir, entries: [
			{ path: `${listedDir}/子目录`, name: '子目录', directory: true, size: null },
			{ path: `${listedDir}/已有.md`, name: '已有.md', directory: false, size: 12 },
		], truncated: false }));
	});
	files.set('/tmp/cr/已有.md', { status: 200, body: '# hello' });
	files.set('/tmp/cr/子目录/已有.md', { status: 200, body: '# hello' });
	await act(async () => { root.render(React.createElement(Panel, { key: 'browse' })); });
	const btnByLabel = (label) => [...rootEl.querySelectorAll('button')].find((b) => b.getAttribute('aria-label') === label);
	await act(async () => { btnByLabel('panel.browse').dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
	await act(async () => { await sleep(60); });
	check('browse: overlay opens with listing', !!rootEl.querySelector('.dr-crumbs') && rootEl.querySelector('[role="dialog"]')?.textContent.includes('已有.md'));
	check('browse: no create buttons in the overlay', !btnByLabel('panel.createMd') && !btnByLabel('panel.createTxt') && !btnByLabel('panel.createDir'));
	await act(async () => { [...rootEl.querySelectorAll('[role="dialog"] .dr-row')].find((r) => r.textContent.includes('子目录')).dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
	await act(async () => { await sleep(40); });
	check('browse: folder row navigates', listedDir === '/tmp/cr/子目录', listedDir);
	check('browse: last dir remembered', JSON.parse(localStorage.getItem('dsh-doc-reader:last-browse') ?? 'null') === '/tmp/cr/子目录');
	await act(async () => { [...rootEl.querySelectorAll('[role="dialog"] .dr-row')].find((r) => r.textContent.includes('已有.md')).dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
	await act(async () => { await sleep(120); });
	check('browse: file row opens in the reader', rootEl.querySelector('.dr-path')?.value === '/tmp/cr/子目录/已有.md' && !rootEl.querySelector('.dr-crumbs'));
	routeHandlers.delete('/list');
	files.delete('/tmp/cr/已有.md');
	files.delete('/tmp/cr/子目录/已有.md');
}

	// ---------- 38. v1.0.25: notes sidebar (tree, header actions, popovers) ----------
	{
		await act(async () => { root.render(React.createElement('div')); });
		localStorage.removeItem('dsh-doc-reader:session');
		for (const k of Object.keys(localStorage)) if (k.startsWith('dsh-doc-reader:draft:')) localStorage.removeItem(k);
		localStorage.removeItem('dsh-doc-reader:notes-root');
		localStorage.removeItem('dsh-doc-reader:notes-expanded');
		localStorage.removeItem('dsh-doc-reader:recent');
		const treeDirs = new Map(); // dir -> entries (mutable: create mutations land here)
		treeDirs.set('/tmp/notes', [
			{ path: '/tmp/notes/工作', name: '工作', directory: true, size: 0 },
			{ path: '/tmp/notes/旧资料.pdf', name: '旧资料.pdf', directory: false, size: 9 }, // filtered: not a note
		]);
		treeDirs.set('/tmp/notes/工作', [
			{ path: '/tmp/notes/工作/周报.md', name: '周报.md', directory: false, size: 3, birth: 1699999999999 },
		]);
		const notesCreated = [];
		routeHandlers.set('/config', async () => respond(200, JSON.stringify({ notesDir: '/tmp/notes' })));
		routeHandlers.set('/list', async (url) => {
			const dir = url.includes('path=') ? decodeURIComponent(url.split('path=')[1]) : '/tmp/notes';
			return respond(200, JSON.stringify({ path: dir, entries: treeDirs.get(dir) ?? [], truncated: false }));
		});
		routeHandlers.set('/create', async (url, opts) => {
			const body = JSON.parse(opts.body);
			notesCreated.push(body);
			const made = `${body.dir}/${body.name}${body.type === 'dir' ? '' : '.' + body.type}`;
			if (body.type === 'dir') {
				treeDirs.set(made, []);
				const cur = treeDirs.get(body.dir) ?? []; cur.push({ path: made, name: body.name, directory: true, size: 0 }); treeDirs.set(body.dir, cur);
			}
			else { const cur = treeDirs.get(body.dir) ?? []; cur.push({ path: made, name: `${body.name}.${body.type}`, directory: false, size: 0 }); treeDirs.set(body.dir, cur); }
			return respond(200, JSON.stringify({ ok: true, path: made }));
		});
		files.set('/tmp/notes/工作/周报.md', { status: 200, body: '# 周报' });
		files.set('/tmp/notes/新笔记.md', { status: 200, body: '' });
		await act(async () => { root.render(React.createElement(Panel, { key: 'notes' })); });
		await act(async () => { await sleep(150); });
		const byLabel = (label) => [...rootEl.querySelectorAll('button')].find((b) => b.getAttribute('aria-label') === label);
		const treeRows = () => [...rootEl.querySelectorAll('.dr-side-scroll .dr-row')];
		check('notes: header title present', rootEl.querySelector('[data-notes-head] .dr-side-title')?.textContent === 'panel.notes');
		check('notes: five header action icons (v1.0.96: + today\'s note)', !!byLabel('panel.notesNewFolder') && !!byLabel('panel.newNote') && !!byLabel('panel.browse') && !!byLabel('panel.recent') && !!byLabel('panel.dailyNote'));
		check('notes: browse icon is outline (line) style', byLabel('panel.browse')?.querySelector('svg')?.getAttribute('fill') === 'none');
		// v1.0.35: header title matches the toolbar logo size; a collapse toggle
		// sits left of the title, and when collapsed an expand toggle shows
		// immediately LEFT of the path input in the toolbar
		const sideToggle = rootEl.querySelector('[data-notes-head] .dr-side-toggle');
		check('notes: header carries a collapse toggle left of the title', !!sideToggle && sideToggle.nextElementSibling?.classList.contains('dr-side-title'));
		await act(async () => { sideToggle.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
		await act(async () => { await sleep(30); });
		check('notes: header toggle collapses the sidebar', !rootEl.querySelector('.dr-side'));
		const expandBtn = rootEl.querySelector('[data-doc-reader-side-expand]');
		check('notes: collapsed shows the sidebar-glyph expand toggle at the content top-left',
			!!expandBtn && expandBtn.closest('.dr-content') != null
			&& !!expandBtn.querySelector('svg rect'), // Glyph.sidebar: same icon as the toolbar toggle
			'found=' + !!expandBtn);
		check('notes: expand toggle lives in the content area, not the toolbar', expandBtn?.closest('.dr-toolbar') == null && expandBtn?.closest('.dr-panel') != null);
		await act(async () => { expandBtn.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
		await act(async () => { await sleep(30); });
		check('notes: expand toggle restores the sidebar', !!rootEl.querySelector('.dr-side'));
		check('notes: root lists folders, non-note files filtered', treeRows().some((r) => r.textContent.includes('工作')) && !treeRows().some((r) => r.textContent.includes('旧资料.pdf')));
		// expand the folder → children render; the row click also selects it
		await act(async () => { treeRows().find((r) => r.textContent.includes('工作')).dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
		await act(async () => { await sleep(60); });
		check('notes: expanding a folder lists its notes', treeRows().some((r) => r.textContent.includes('周报.md')));
		check('notes: folder rows use chevron icon + tree-row class', !!treeRows().find((r) => r.textContent.includes('工作'))?.querySelector('.dr-tree-row > span:first-child > svg'));
		await act(async () => { treeRows().find((r) => r.textContent.includes('周报.md')).dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
		await act(async () => { await sleep(120); });
		check('notes: clicking a note opens it', rootEl.querySelector('.dr-path')?.value === '/tmp/notes/工作/周报.md');
		check('notes: the OPEN note row is highlighted', !!treeRows().find((r) => r.textContent.includes('周报.md'))?.classList.contains('dr-tree-sel'));
		// collapsed WITH a document open: the expand toggle heads the viewbar row —
		// inline with the search box (first child), same glyph everywhere
		await act(async () => { rootEl.querySelector('[data-notes-head] .dr-side-toggle').dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
		await act(async () => { await sleep(30); });
		const vbToggle = rootEl.querySelector('.dr-viewbar [data-doc-reader-side-expand]');
		check('notes: with a file open the expand toggle heads the viewbar row',
			!!vbToggle && vbToggle.parentElement?.classList.contains('dr-viewbar') === true && vbToggle.previousElementSibling == null,
			'found=' + !!vbToggle);
		await act(async () => { vbToggle.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
		await act(async () => { await sleep(30); });
		// recent files popover
		await act(async () => { byLabel('panel.recent').dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
		await act(async () => { await sleep(40); });
		check('notes: recent popover lists the opened file', rootEl.querySelector('[data-notes-popover]')?.textContent.includes('周报.md'));
		await act(async () => { byLabel('panel.recent').dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
		// new-note menu → md note in the SELECTED folder (工作)
		await act(async () => { byLabel('panel.newNote').dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
		await act(async () => { await sleep(30); });
		const menuMd = [...rootEl.querySelectorAll('[data-notes-popover] button')].find((b) => b.textContent.includes('panel.createMd'));
		check('notes: new-note menu offers md/txt', !!menuMd && [...rootEl.querySelectorAll('[data-notes-popover] button')].some((b) => b.textContent.includes('panel.createTxt')));
		files.set('/tmp/notes/工作/会议.md', { status: 200, body: '' });
		await act(async () => { menuMd.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
		await act(async () => { await sleep(20); });
		let nInput = rootEl.querySelector('.dr-side-scroll .dr-rename-input');
		check('notes: naming box appears in the tree', !!nInput);
		const nset = Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value').set;
		await act(async () => { nset.call(nInput, '会议'); nInput.dispatchEvent(new dom.window.Event('input', { bubbles: true })); });
		await act(async () => { nInput.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); });
		await act(async () => { await sleep(150); });
		check('notes: note created in the selected folder', notesCreated.some((c) => c.dir === '/tmp/notes/工作' && c.name === '会议' && c.type === 'md'), JSON.stringify(notesCreated));
		check('notes: new note opened straight into edit mode', rootEl.querySelector('.dr-path')?.value === '/tmp/notes/工作/会议.md' && !!rootEl.querySelector('.dr-editor'));
		// 409 conflict: error line shows, naming row stays
		routeHandlers.set('/create', async (url, opts) => {
			const body = JSON.parse(opts.body);
			if (body.name === '冲突') return respond(409, JSON.stringify({ error: 'target exists' }));
			notesCreated.push(body);
			const made = `${body.dir}/${body.name}${body.type === 'dir' ? '' : '.' + body.type}`;
			if (body.type === 'dir') {
				treeDirs.set(made, []);
				const cur = treeDirs.get(body.dir) ?? []; cur.push({ path: made, name: body.name, directory: true, size: 0 }); treeDirs.set(body.dir, cur);
			} else {
				const cur = treeDirs.get(body.dir) ?? []; cur.push({ path: made, name: `${body.name}.${body.type}`, directory: false, size: 0 }); treeDirs.set(body.dir, cur);
			}
			return respond(200, JSON.stringify({ ok: true, path: made }));
		});
		files.set('/tmp/notes/工作/冲突.md', { status: 200, body: '' });
		await act(async () => { byLabel('panel.newNote').dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
		await act(async () => { await sleep(30); });
		await act(async () => { [...rootEl.querySelectorAll('[data-notes-popover] button')].find((b) => b.textContent.includes('panel.createMd')).dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
		await act(async () => { await sleep(20); });
		let cInput = rootEl.querySelector('.dr-side-scroll .dr-rename-input');
		const cset = Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value').set;
		await act(async () => { cset.call(cInput, '冲突'); cInput.dispatchEvent(new dom.window.Event('input', { bubbles: true })); });
		await act(async () => { cInput.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); });
		await act(async () => { await sleep(60); });
		check('notes: 409 keeps the naming row with the error', !!rootEl.querySelector('.dr-side-scroll .dr-rename-input') && rootEl.textContent.includes('target exists'));
		// v1.0.112: a refused RENAME says "rename failed" (it used to say "create failed"), and the Host's one English reason is translated
		await act(async () => { await sleep(20); });
		routeHandlers.set('/rename', async () => respond(403, JSON.stringify({ error: 'unsupported file type' }))); // the open 409 row gives way to the new naming job (the "escape cancels" test below closes this one)
		const renameBtn = treeRows().find((r) => r.textContent.trim() === '工作')?.querySelector('button[aria-label="panel.renameFile"]'); // the tree's rename row is a folder's (a file renames from the title bar)
		await act(async () => { renameBtn?.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
		await act(async () => { await sleep(20); });
		let rIn112 = rootEl.querySelector('.dr-side-scroll .dr-rename-input');
		await act(async () => { cset.call(rIn112, '工作.7'); rIn112.dispatchEvent(new dom.window.Event('input', { bubbles: true })); });
		await act(async () => { rIn112.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); });
		await act(async () => { await sleep(60); });
		check('notes: a refused rename says "rename failed" with the reason in the interface language, the row stays', !!renameBtn && rootEl.textContent.includes('panel.renameFailed: panel.errUnsupportedType') && !rootEl.textContent.includes('panel.createFailed: unsupported'), rootEl.textContent.includes('renameFailed') ? 'ok' : 'missing');
		routeHandlers.delete('/rename');
		// v1.0.96: today's note — one click opens it, or creates it under the notes root and opens it straight into edit mode
		const forgetTreeEntry = (path) => { for (const [d, list] of treeDirs) treeDirs.set(d, list.filter((e) => e.path !== path)); };
		{
			const p2 = (n) => String(n).padStart(2, '0');
			const d0 = new Date();
			const today = `${d0.getFullYear()}-${p2(d0.getMonth() + 1)}-${p2(d0.getDate())}`;
			const settingsBefore = localStorage.getItem('dsh-doc-reader:settings');
			forgetTreeEntry(`/tmp/notes/${today}.md`);
				files.set(`/tmp/notes/${today}.md`, { status: 200, body: '' }); // the created note must be openable
		const made0 = notesCreated.length;
			await act(async () => { byLabel('panel.dailyNote').dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
			await act(async () => { await sleep(150); });
			check('notes: today\'s note is created under the notes root and opened straight into edit mode', notesCreated.length === made0 + 1 && notesCreated[made0].dir === '/tmp/notes' && notesCreated[made0].name === today && notesCreated[made0].type === 'md' && rootEl.querySelector('.dr-path')?.value === `/tmp/notes/${today}.md` && !!rootEl.querySelector('.dr-editor'), JSON.stringify([notesCreated.slice(made0), rootEl.querySelector('.dr-path')?.value]));
			// the folder setting sends it into that folder, created level by level
			localStorage.setItem('dsh-doc-reader:settings', JSON.stringify({ ...JSON.parse(settingsBefore ?? '{}'), dailyDir: '/日记/2026/' }));
		files.set(`/tmp/notes/日记/2026/${today}.md`, { status: 200, body: '' }); // the created note must be openable
			const made1 = notesCreated.length;
			await act(async () => { byLabel('panel.dailyNote').dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
			await act(async () => { await sleep(200); });
			const madeList = notesCreated.slice(made1);
			check('notes: the daily folder setting sends today\'s note there, the folders created level by level', madeList.some((x) => x.dir === '/tmp/notes' && x.name === '日记' && x.type === 'dir') && madeList.some((x) => x.dir === '/tmp/notes/日记' && x.name === '2026' && x.type === 'dir') && madeList.some((x) => x.dir === '/tmp/notes/日记/2026' && x.name === today && x.type === 'md') && rootEl.querySelector('.dr-path')?.value === `/tmp/notes/日记/2026/${today}.md`, JSON.stringify([madeList, rootEl.querySelector('.dr-path')?.value]));
			// v1.0.97: a template gives a new daily note its starting text
			localStorage.setItem('dsh-doc-reader:settings', JSON.stringify({ ...JSON.parse(settingsBefore ?? '{}'), dailyDir: '', templateDir: '模板', dailyTemplate: '日记' }));
			files.set('/tmp/notes/模板/日记.md', { status: 200, body: '# {{title}}\n\n今天：{{date}} {{time}}\n\n- [ ] ' });
			const saveRouteBefore = routeHandlers.get('/save');
			const dailySaves = [];
			routeHandlers.set('/save', async (url, opts) => { if (opts.method !== 'POST') return null; dailySaves.push(JSON.parse(opts.body)); return respond(200, JSON.stringify({ ok: true })); });
			forgetTreeEntry(`/tmp/notes/${today}.md`);
			files.set(`/tmp/notes/${today}.md`, { status: 200, body: '' });
			await act(async () => { byLabel('panel.dailyNote').dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
			await act(async () => { await sleep(200); });
			const tpl = dailySaves[0]?.content ?? ''; const tplLines = tpl.split('\n');
			check('notes: a new daily note starts from the template with {{date}} {{time}} {{title}} replaced, written through the ordinary save', dailySaves.length === 1 && dailySaves[0].path === `/tmp/notes/${today}.md` && dailySaves[0].baseContent === '' && tplLines.length === 5 && tplLines[0] === `# ${today}` && tplLines[1] === '' && new RegExp(`^今天：${today} \\d\\d:\\d\\d$`).test(tplLines[2]) && tplLines[3] === '' && tplLines[4] === '- [ ] ', JSON.stringify(dailySaves));
			// a missing template: said in the status line, the note still opens
			localStorage.setItem('dsh-doc-reader:settings', JSON.stringify({ ...JSON.parse(settingsBefore ?? '{}'), dailyDir: '', templateDir: '模板', dailyTemplate: '没有这个' }));
			forgetTreeEntry(`/tmp/notes/${today}.md`);
			files.set(`/tmp/notes/${today}.md`, { status: 200, body: '' });
			dailySaves.length = 0;
			await act(async () => { byLabel('panel.dailyNote').dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
			await act(async () => { await sleep(200); });
			check('notes: a missing template writes nothing and the note still opens (the status line goes on to the edit hint)', dailySaves.length === 0 && rootEl.querySelector('.dr-path')?.value === `/tmp/notes/${today}.md`, JSON.stringify([rootEl.querySelector('.dr-status')?.textContent, rootEl.querySelector('.dr-path')?.value]));
			routeHandlers.set('/save', saveRouteBefore);
			if (settingsBefore === null) localStorage.removeItem('dsh-doc-reader:settings'); else localStorage.setItem('dsh-doc-reader:settings', settingsBefore);
		}
		await act(async () => { rootEl.querySelector('.dr-side-scroll .dr-rename-input').dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })); });
		await act(async () => { await sleep(20); });
		check('notes: escape cancels the tree naming row', !rootEl.querySelector('.dr-side-scroll .dr-rename-input'));
		// v1.0.113: ⌘-click / ⇧-click select several rows; one ✕ (or Delete) removes them after ONE confirmation
		{
			const clickRowMulti = async (row, init) => { await act(async () => { row?.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true, cancelable: true, ...init })); }); await act(async () => { await sleep(40); }); };
			for (const name of ['甲', '乙', '丙']) { // through the tree's own new-note flow: the listing is read again after each
				files.set(`/tmp/notes/工作/${name}.md`, { status: 200, body: '' });
				await act(async () => { byLabel('panel.newNote').dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
				await act(async () => { await sleep(30); });
				await act(async () => { [...rootEl.querySelectorAll('[data-notes-popover] button')].find((b) => b.textContent.includes('panel.createMd')).dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
				await act(async () => { await sleep(20); });
				const in3 = rootEl.querySelector('.dr-side-scroll .dr-rename-input');
				await act(async () => { cset.call(in3, name); in3.dispatchEvent(new dom.window.Event('input', { bubbles: true })); });
				await act(async () => { in3.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); });
				await act(async () => { await sleep(60); });
			}
			const deletedPaths = [];
			routeHandlers.set('/delete', async (url, opts) => {
				const body = JSON.parse(opts.body);
				deletedPaths.push(body.path);
				for (const [dir, list] of treeDirs) { const at = list.findIndex((e) => e.path === body.path); if (at >= 0) { list.splice(at, 1); treeDirs.set(dir, list); } }
				return respond(200, JSON.stringify({ ok: true, cleaned: 0 }));
			});
			const confirmBefore = dom.window.confirm;
			let confirmMsg = '';
			dom.window.confirm = (m) => { confirmMsg = String(m ?? ''); return true; };
			const rowOf = (name) => treeRows().find((r) => r.textContent.includes(name));
			const selRows = () => treeRows().filter((r) => r.classList.contains('dr-tree-multi'));
			const openBefore = rootEl.querySelector('.dr-path')?.value;
			await clickRowMulti(rowOf('甲.md'), { metaKey: true });
			check('notes (multi): ⌘-click selects a row without opening it', selRows().length === 1 && rowOf('甲.md').classList.contains('dr-tree-multi') && rootEl.querySelector('.dr-path')?.value === openBefore, `${selRows().length} | ${rootEl.querySelector('.dr-path')?.value}`);
			await clickRowMulti(rowOf('丙.md'), { metaKey: true });
			check('notes (multi): … a second ⌘-click adds its row; rows carry their paths', rowOf('甲.md').classList.contains('dr-tree-multi') && rowOf('丙.md').classList.contains('dr-tree-multi') && rowOf('丙.md').getAttribute('data-path') === '/tmp/notes/工作/丙.md', rowOf('丙.md')?.getAttribute('data-path'));
			await clickRowMulti(rowOf('甲.md'), { shiftKey: true });
			const rangePaths = selRows().map((r) => r.getAttribute('data-path'));
			check('notes (multi): ⇧-click takes the rows from the anchor to this one, in the order shown', ['甲', '乙', '丙'].every((n) => rangePaths.includes(`/tmp/notes/工作/${n}.md`)) && rangePaths.length === 3, rangePaths.join(','));
			await clickRowMulti(rowOf('乙.md'), { metaKey: true });
			check('notes (multi): ⌘-click on a selected row unselects it', !rowOf('乙.md').classList.contains('dr-tree-multi') && selRows().length === 2, String(selRows().length));
			await clickRowMulti(rowOf('乙.md'), { shiftKey: true });
			check('notes (multi): … the range is taken again from the new anchor: all three', selRows().length === 3, selRows().map((r) => r.getAttribute('data-path')).join(','));
			const delBtn = [...rowOf('丙.md').querySelectorAll('button')].find((b) => b.getAttribute('aria-label') === 'panel.deleteNote');
			await clickRowMulti(delBtn, {});
			check('notes (multi): the ✕ of a selected row asks ONCE for the whole selection', deletedPaths.length === 3 && confirmMsg.includes('panel.deleteManyConfirm'), `${deletedPaths.length} | ${confirmMsg}`);
			check('notes (multi): … every selected path is deleted, the rows leave the tree, the selection clears, the count is flashed', ['甲', '乙', '丙'].every((n) => deletedPaths.includes(`/tmp/notes/工作/${n}.md`)) && !rowOf('丙.md') && selRows().length === 0 && rootEl.textContent.includes('panel.deletedMany'), `${deletedPaths.join(',')} | sel ${selRows().length}`);
			await clickRowMulti(rowOf('工作'), { metaKey: true });
			check('notes (multi): a folder row can be selected the same way', rowOf('工作').classList.contains('dr-tree-multi') && selRows().length === 1);
			await act(async () => { rowOf('工作').dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })); });
			await act(async () => { await sleep(30); });
			check('notes (multi): Esc clears the selection', selRows().length === 0, String(selRows().length));
			dom.window.confirm = confirmBefore;
			routeHandlers.delete('/delete');
		}
		files.delete('/tmp/notes/工作/冲突.md');
		// header folder icon targets the selected folder; title click resets selection to root
		await act(async () => { rootEl.querySelector('[data-notes-head] .dr-side-title').dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
		await act(async () => { byLabel('panel.notesNewFolder').dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
		await act(async () => { await sleep(20); });
		nInput = rootEl.querySelector('.dr-side-scroll .dr-rename-input');
		await act(async () => { nset.call(nInput, '灵感'); nInput.dispatchEvent(new dom.window.Event('input', { bubbles: true })); });
		await act(async () => { nInput.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); });
		await act(async () => { await sleep(120); });
		check('notes: folder created at root and expanded', notesCreated.some((c) => c.dir === '/tmp/notes' && c.name === '灵感' && c.type === 'dir') && treeRows().some((r) => r.textContent.includes('灵感')));
		// ---- v1.0.27: row hover actions, dates, rename, drag & drop ----
		const workRowEl = () => treeRows().find((r) => r.textContent.includes('工作') && !r.textContent.includes('.md'));
		check('notes: folder row hover actions (note/folder/rename)',
			!!workRowEl()?.querySelector('.dr-row-actions button[aria-label="panel.newNote"]')
			&& !!workRowEl()?.querySelector('.dr-row-actions button[aria-label="panel.notesNewFolder"]')
			&& !!workRowEl()?.querySelector('.dr-row-actions button[aria-label="panel.renameFile"]'));
		const mdRowEl = () => treeRows().find((r) => r.textContent.includes('周报.md'));
		check('notes: note row shows creation date', !!mdRowEl()?.querySelector('small') && (mdRowEl().querySelector('small').textContent.length > 0), mdRowEl()?.querySelector('small')?.textContent);		check('notes: note row hover actions (reveal/delete)', !!mdRowEl()?.querySelector('.dr-row-actions button[aria-label="panel.revealInFinder"]') && !!mdRowEl()?.querySelector('.dr-row-actions button[aria-label="panel.deleteNote"]'));
		// rename the folder via its hover action
		const renames = [];
		routeHandlers.set('/rename', async (url, opts) => {
			const body = JSON.parse(opts.body);
			renames.push(body);
			const from = body.path;
			const to = from.slice(0, from.lastIndexOf('/')) + '/' + body.name.replace(/\.(md|txt)$/u, '') + (from.endsWith('.md') || from.endsWith('.txt') ? from.slice(from.lastIndexOf('.')) : '');
			for (const [dir, entries] of treeDirs) {
				if (dir === from) { treeDirs.set(to, entries); treeDirs.delete(dir); }
				for (const e of entries) {
					if (e.path === from) { e.path = to; e.name = to.slice(to.lastIndexOf('/') + 1); }
					else if (e.path.startsWith(`${from}/`)) e.path = `${to}${e.path.slice(from.length)}`;
				}
			}
			for (const dir of [...treeDirs.keys()]) if (dir.startsWith(`${from}/`)) { const nk = `${to}${dir.slice(from.length)}`; treeDirs.set(nk, treeDirs.get(dir)); treeDirs.delete(dir); }
						return respond(200, JSON.stringify({ ok: true, path: to, wiki: { files: 1, links: 2 } })); // v1.0.102: the Host reports the links that followed
					});
					await act(async () => { workRowEl().querySelector('button[aria-label="panel.renameFile"]').dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
		await act(async () => { await sleep(20); });
		let rInput = rootEl.querySelector('.dr-side-scroll .dr-rename-input');
		check('notes: rename prefills the current name', rInput?.value === '工作', rInput?.value);
		const rset = Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value').set;
		await act(async () => { rset.call(rInput, '工作2'); rInput.dispatchEvent(new dom.window.Event('input', { bubbles: true })); });
		await act(async () => { rInput.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); });
		await act(async () => { await sleep(120); });
				check('notes: folder renamed via /rename', renames.some((r) => r.path === '/tmp/notes/工作' && r.name === '工作2'));
				check('notes: … and the status line says how many links followed the rename (v1.0.102)', rootEl.querySelector('.dr-status')?.textContent.includes('panel.renamed') && rootEl.querySelector('.dr-status')?.textContent.includes('panel.wikiLinksUpdated'), rootEl.querySelector('.dr-status')?.textContent);
		check('notes: tree shows the new name and keeps children', treeRows().some((r) => r.textContent.includes('工作2')) && treeRows().some((r) => r.textContent.includes('周报.md')));
		// drag 周报.md onto 灵感 (folder drop target)
		const moves = [];
		routeHandlers.set('/move', async (url, opts) => {
			const body = JSON.parse(opts.body);
			moves.push(body);
			const name = body.path.slice(body.path.lastIndexOf('/') + 1);
			const fromDir = body.path.slice(0, body.path.lastIndexOf('/'));
			const src = treeDirs.get(fromDir) ?? [];
			treeDirs.set(fromDir, src.filter((e) => e.path !== body.path));
			const dst = treeDirs.get(body.to) ?? [];
			const made = `${body.to}/${name}`;
			dst.splice(Number.isInteger(body.index) ? body.index : dst.length, 0, { path: made, name, directory: body.path.endsWith('.md') || body.path.endsWith('.txt') ? false : !name.includes('.'), size: 0 });
			treeDirs.set(body.to, dst);
			return respond(200, JSON.stringify({ ok: true, path: made }));
		});
		const lingRow = () => treeRows().find((r) => r.textContent.includes('灵感'));
		const fire = (el, type) => el.dispatchEvent(new dom.window.Event(type, { bubbles: true, cancelable: true }));
		await act(async () => { fire(mdRowEl(), 'dragstart'); });
		await act(async () => { fire(lingRow(), 'dragover'); });
		await act(async () => { fire(lingRow(), 'drop'); });
		await act(async () => { await sleep(120); });
		check('notes: drop on a folder posts /move', moves.some((m) => m.path === '/tmp/notes/工作2/周报.md' && m.to === '/tmp/notes/灵感'), JSON.stringify(moves));
		// v1.0.89 (user decision): a same-named entry already in the destination → nothing
		// moves, and the status line names it instead of showing a bare "target exists"
		{
			const moveOk = routeHandlers.get('/move');
			routeHandlers.set('/move', async () => respond(409, JSON.stringify({ error: 'target exists' })));
			const treeBefore = JSON.stringify([...treeDirs.entries()]);
			const flashBefore = rootEl.querySelector('.dr-status')?.textContent ?? '';
			await act(async () => { fire(treeRows().find((r) => r.textContent.includes('会议.md')), 'dragstart'); });
			await act(async () => { fire(lingRow(), 'drop'); });
			await act(async () => { await sleep(80); });
			const flashNow = rootEl.querySelector('.dr-status')?.textContent ?? '';
			check('notes: a drop refused for a duplicate name is reported with the duplicate message (not a bare "target exists") and nothing in the tree changed',
				flashNow !== flashBefore && flashNow.includes('panel.moveDuplicate') && !flashNow.includes('target exists') && !flashNow.includes('panel.opFailed') && JSON.stringify([...treeDirs.entries()]) === treeBefore, flashNow);
			// the suite's t() returns bare keys, so the {name} substitution itself is asserted on the wiring
			check('notes: that message is built from the dragged entry\'s own file name',
				/if \(e\.status === 409\) \{ onFlash\?\.\(t\('panel\.moveDuplicate'\)\.replace\('\{name\}', srcPath\.slice\(srcPath\.lastIndexOf\('\/'\) \+ 1\)\)\); return; \}/.test(source)
				&& registeredLocales.zh['panel.moveDuplicate'].replace('{name}', '会议.md') === '目标文件夹里已有同名的「会议.md」,未移动', registeredLocales.zh['panel.moveDuplicate']);
			check('notes: the duplicate-name message exists in en / zh / zh-tw with the {name} placeholder', ['en', 'zh', 'zh-tw'].every((l) => typeof registeredLocales[l]?.['panel.moveDuplicate'] === 'string' && registeredLocales[l]['panel.moveDuplicate'].includes('{name}')), ['en', 'zh', 'zh-tw'].map((l) => registeredLocales[l]?.['panel.moveDuplicate']).join(' | '));
			routeHandlers.set('/move', moveOk);
		}
		// drag feedback: source row translucent, folder target highlighted, note target gets an insertion line
		await act(async () => { fire(treeRows().find((r) => r.textContent.includes('会议.md')), 'dragstart'); });
		await act(async () => { await sleep(20); });
		check('notes: dragged row renders translucent', !!treeRows().find((r) => r.textContent.includes('会议.md'))?.classList.contains('dr-dragging'));
		const hui2 = () => treeRows().find((r) => r.textContent.includes('灵感'));
		await act(async () => { fire(hui2(), 'dragover'); });
		await act(async () => { await sleep(20); });
		check('notes: folder drop target shows into-highlight', !!hui2()?.classList.contains('dr-drop-hint'));
		await act(async () => { fire(treeRows().find((r) => r.textContent.includes('会议.md')), 'dragover'); });
		await act(async () => { await sleep(20); });
		check('notes: note-position target shows insertion line', !!treeRows().find((r) => r.textContent.includes('会议.md'))?.classList.contains('dr-drop-before'));
		await act(async () => { fire(treeRows().find((r) => r.textContent.includes('工作2')), 'drop'); });
		await act(async () => { await sleep(80); });
		check('notes: translucent state clears after drop', !treeRows().find((r) => r.textContent.includes('会议.md'))?.classList.contains('dr-dragging'));
		// single selection: selecting a folder clears the note highlight and vice versa
		await act(async () => { treeRows().find((r) => r.textContent.includes('工作2')).dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
		await act(async () => { await sleep(30); });
		const selRows = () => treeRows().filter((r) => r.classList.contains('dr-tree-sel'));
		check('notes: exactly one selected node after folder click', selRows().length === 1 && selRows()[0].textContent.includes('工作2'));
		check('notes: moved note renders under the new folder', treeRows().some((r) => r.textContent.includes('周报.md')) && !!treeRows().find((r) => r.textContent.includes('灵感')));
		// 3-level cap: dragging a FOLDER onto a depth-3 folder is rejected client-side
		treeDirs.set('/tmp/notes/灵感', [...(treeDirs.get('/tmp/notes/灵感') ?? []), { path: '/tmp/notes/灵感/L2', name: 'L2', directory: true, size: 0 }]);
		treeDirs.set('/tmp/notes/灵感/L2', [{ path: '/tmp/notes/灵感/L2/L3', name: 'L3', directory: true, size: 0 }]);
		routeHandlers.set('/config', async () => respond(200, JSON.stringify({ notesDir: '/tmp/notes' })));
		localStorage.removeItem('dsh-doc-reader:notes-expanded'); // v1.0.35 persistence must not leak into this remount's click-to-expand sequence
		await act(async () => { root.render(React.createElement(Panel, { key: 'notes3' })); });
		await act(async () => { await sleep(150); });
		const rows3 = () => [...rootEl.querySelectorAll('.dr-side-scroll .dr-row')];
		await act(async () => { rows3().find((r) => r.textContent.includes('灵感')).dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
		await act(async () => { await sleep(60); });
		await act(async () => { rows3().find((r) => r.textContent.includes('L2')).dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
		await act(async () => { await sleep(60); });
		await act(async () => { rows3().find((r) => r.textContent.includes('工作2')).dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
		await act(async () => { await sleep(60); });
		const movesBefore = moves.length;
		const workRow3 = () => rows3().find((r) => r.textContent.includes('工作2'));
		const l3Row = () => rows3().find((r) => r.textContent.includes('L3'));
		await act(async () => { fire(workRow3(), 'dragstart'); });
		await act(async () => { fire(l3Row(), 'dragover'); });
		await act(async () => { fire(l3Row(), 'drop'); });
		await act(async () => { await sleep(60); });
		check('notes: folder drop onto a 3rd-level folder rejected', moves.length === movesBefore, JSON.stringify(moves.slice(movesBefore)));
		// delete with confirmation
		const deletes = [];
		routeHandlers.set('/delete', async (url, opts) => {
			const body = JSON.parse(opts.body);
			if (body.path === '/tmp/notes/工作2') {
				// folder: two-phase (v1.0.35) — phase 1 returns counts, phase 2 removes
				if (body.confirm !== true) return respond(200, JSON.stringify({ ok: false, requireConfirm: true, files: 1, dirs: 0 }));
				deletes.push(body);
				treeDirs.set('/tmp/notes', (treeDirs.get('/tmp/notes') ?? []).filter((e) => e.path !== '/tmp/notes/工作2'));
				treeDirs.delete('/tmp/notes/工作2');
				return respond(200, JSON.stringify({ ok: true, files: 1, dirs: 0 }));
			}
			deletes.push(body);
			const dir = body.path.slice(0, body.path.lastIndexOf('/'));
			treeDirs.set(dir, (treeDirs.get(dir) ?? []).filter((e) => e.path !== body.path));
			return respond(200, JSON.stringify({ ok: true }));
		});
		dom.window.confirm = () => true;
		const huiRow = () => rows3().find((r) => r.textContent.includes('会议.md'));
		check('notes: 会议.md still present before delete', !!huiRow());
		await act(async () => { huiRow().querySelector('button[aria-label="panel.deleteNote"]').dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
		await act(async () => { await sleep(80); });
		check('notes: delete posts /delete and drops the row', deletes.some((d) => d.path === '/tmp/notes/工作2/会议.md') && !rows3().some((r) => r.textContent.includes('会议.md')));
		// folder deletion (v1.0.35): right-click → context menu → confirm dialog
		// quoting the host's counts → confirmed second POST removes the folder
		let confirmMsg = '';
		dom.window.confirm = (m) => { confirmMsg = String(m ?? ''); return true; };
		await act(async () => { rows3().find((r) => r.textContent.includes('工作2')).dispatchEvent(new dom.window.MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 120, clientY: 120 })); });
		await act(async () => { await sleep(20); });
		const fmenu = rootEl.querySelector('[data-notes-folder-menu]');
		check('notes: folder right-click opens the context menu', !!fmenu && fmenu.textContent.includes('panel.deleteFolder'));
		{ // v1.0.35: reveal sits ABOVE delete in the folder menu
			const btns = [...(fmenu?.querySelectorAll('button') ?? [])];
			check('notes: folder menu lists reveal above delete',
				btns.length === 2 && btns[0].textContent === 'panel.revealInFinder' && btns[1].textContent === 'panel.deleteFolder',
				btns.map((b) => b.textContent).join('|'));
		}
		await act(async () => { [...fmenu.querySelectorAll('button')].find((b) => b.textContent === 'panel.deleteFolder').dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
		await act(async () => { await sleep(80); });
		check('notes: folder confirm dialog shown before deletion', confirmMsg.length > 0, JSON.stringify(confirmMsg));
		check('notes: folder removed after confirm', deletes.some((d) => d.path === '/tmp/notes/工作2' && d.confirm === true) && !rows3().some((r) => r.textContent.includes('工作2')), JSON.stringify(deletes));
		check('notes: folder menu closed after delete', !rootEl.querySelector('[data-notes-folder-menu]'));
		routeHandlers.delete('/rename');
		routeHandlers.delete('/move');
		routeHandlers.delete('/delete');
		// empty-root guidance
		treeDirs.set('/tmp/notes2', []);
		routeHandlers.set('/config', async () => respond(200, JSON.stringify({ notesDir: '/tmp/notes2' })));
		localStorage.setItem('dsh-doc-reader:notes-root', JSON.stringify('/tmp/notes2'));
		await act(async () => { root.render(React.createElement(Panel, { key: 'notes2' })); });
		await act(async () => { await sleep(150); });
		check('notes: empty root shows guidance with create buttons', rootEl.querySelector('.dr-side-scroll')?.textContent.includes('panel.notesEmpty') && !![...rootEl.querySelectorAll('.dr-side-scroll .dr-btn')].find((b) => b.textContent.includes('panel.createMd')));
		routeHandlers.delete('/config');
		routeHandlers.delete('/list');
		routeHandlers.delete('/create');
		files.delete('/tmp/notes/工作/周报.md');
		files.delete('/tmp/notes/工作/会议.md');
		files.delete('/tmp/notes/新笔记.md');
		localStorage.removeItem('dsh-doc-reader:notes-root');
		localStorage.removeItem('dsh-doc-reader:notes-expanded');
		localStorage.removeItem('dsh-doc-reader:recent');
	}

	// ---------- 39. WYSIWYG auto-edit must survive the pre-render window ----------
	{
		await act(async () => { root.render(React.createElement('div')); });
		localStorage.removeItem('dsh-doc-reader:session');
		for (const k of Object.keys(localStorage)) if (k.startsWith('dsh-doc-reader:draft:')) localStorage.removeItem(k);
		localStorage.setItem('dsh-doc-reader:settings', JSON.stringify({ mdWysiwyg: true }));
		routeHandlers.set('/config', async () => respond(200, JSON.stringify({ notesDir: '/tmp/cr2' })));
		routeHandlers.set('/list', async () => respond(200, JSON.stringify({ path: '/tmp/cr2', entries: [], truncated: false })));
		routeHandlers.set('/create', async (url, opts) => {
			const body = JSON.parse(opts.body);
			return respond(200, JSON.stringify({ ok: true, path: `/tmp/cr2/${body.name}.${body.type}` }));
		});
		files.set('/tmp/cr2/自动编辑.md', { status: 200, body: '' });
		await act(async () => { root.render(React.createElement(Panel, { key: 'wwauto' })); });
		// create a note from the browse overlay: it opens straight into edit mode,
		// and the editing render can run BEFORE the markdown render promise settles
		const bl = (label) => [...rootEl.querySelectorAll('button')].find((b) => b.getAttribute('aria-label') === label);
		await act(async () => { await sleep(120); }); // notes root resolves from /config
		// empty notes root shows the guidance card — create from there
		await act(async () => { [...rootEl.querySelectorAll('.dr-side-scroll .dr-btn')].find((b) => b.textContent.includes('panel.createMd')).dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
		await act(async () => { await sleep(20); });
		let inp = rootEl.querySelector('.dr-rename-input');
		const vset = Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value').set;
		await act(async () => { vset.call(inp, '自动编辑'); inp.dispatchEvent(new dom.window.Event('input', { bubbles: true })); });
		await act(async () => { inp.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); });
		await act(async () => { await sleep(250); });
		check('wwauto: note opened', rootEl.querySelector('.dr-path')?.value === '/tmp/cr2/自动编辑.md');
		check('wwauto: editor alive through the pre-render window', !!rootEl.querySelector('.dr-editor, .dr-ww-block, .dr-ww-empty'));
		await act(async () => { await sleep(40); }); // v1.0.88: let the mount caret / focusAfterPaint land
		check('wwauto: v1.0.88 — a new note is ready to type: line 1 is the active, focused editor, no click-me pad', !!rootEl.querySelector('.dr-ww-edit') && document.activeElement === rootEl.querySelector('.dr-ww-edit') && !rootEl.querySelector('.dr-ww-empty'), String(document.activeElement?.className));
		check('wwauto: v1.0.88 — the content column starts collapsed for the new note (expand button, no column)', !!rootEl.querySelector('.dr-toc-expand') && !rootEl.querySelector('.dr-content aside') && !rootEl.querySelector('[data-doc-reader-related]'));
		check('wwauto: panel did not crash', !!rootEl.querySelector('.dr-panel'));
		routeHandlers.delete('/list');
		routeHandlers.delete('/create');
		routeHandlers.delete('/config');
		localStorage.removeItem('dsh-doc-reader:notes-root');
		localStorage.removeItem('dsh-doc-reader:notes-expanded');
		files.delete('/tmp/cr2/自动编辑.md');
		localStorage.setItem('dsh-doc-reader:settings', JSON.stringify({ mdWysiwyg: false }));
	}

	// ---------- 40. v1.0.35: notes sidebar remembers expand/collapse state ----------
	{
		await act(async () => { root.render(React.createElement('div')); });
		localStorage.removeItem('dsh-doc-reader:session');
		for (const k of Object.keys(localStorage)) if (k.startsWith('dsh-doc-reader:draft:')) localStorage.removeItem(k);
		localStorage.removeItem('dsh-doc-reader:notes-root');
		localStorage.removeItem('dsh-doc-reader:notes-expanded');
		localStorage.removeItem('dsh-doc-reader:recent');
		const tree = new Map([
			['/tmp/nx', [
				{ path: '/tmp/nx/甲', name: '甲', directory: true, size: 0 },
				{ path: '/tmp/nx/乙', name: '乙', directory: true, size: 0 },
			]],
			['/tmp/nx/甲', [{ path: '/tmp/nx/甲/一.md', name: '一.md', directory: false, size: 1, birth: 1 }]],
			['/tmp/nx/乙', [{ path: '/tmp/nx/乙/二.md', name: '二.md', directory: false, size: 1, birth: 1 }]],
		]);
		routeHandlers.set('/config', async () => respond(200, JSON.stringify({ notesDir: '/tmp/nx' })));
		routeHandlers.set('/list', async (url) => {
			const dir = url.includes('path=') ? decodeURIComponent(url.split('path=')[1]) : '/tmp/nx';
			return respond(200, JSON.stringify({ path: dir, entries: tree.get(dir) ?? [], truncated: false }));
		});
		const rows = () => [...rootEl.querySelectorAll('.dr-side-scroll .dr-row')];
		await act(async () => { root.render(React.createElement(Panel, { key: 'nx1' })); });
		await act(async () => { await sleep(150); });
		check('nx: both folders collapsed initially', !rows().some((r) => r.textContent.includes('一.md')) && !rows().some((r) => r.textContent.includes('二.md')));
		await act(async () => { rows().find((r) => r.textContent.includes('甲')).dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
		await act(async () => { await sleep(60); });
		check('nx: expanding 甲 lists 一.md', rows().some((r) => r.textContent.includes('一.md')));
		check('nx: expanded set persisted to localStorage', (JSON.parse(localStorage.getItem('dsh-doc-reader:notes-expanded') ?? '[]')).includes('/tmp/nx/甲'));
		// remount (panel re-entry): 甲 restored expanded, 乙 stays collapsed
		await act(async () => { root.render(React.createElement(Panel, { key: 'nx2' })); });
		await act(async () => { await sleep(150); });
		check('nx: remount restores 甲 expanded', rows().some((r) => r.textContent.includes('一.md')), JSON.stringify(localStorage.getItem('dsh-doc-reader:notes-expanded')));
		check('nx: remount keeps 乙 collapsed', !rows().some((r) => r.textContent.includes('二.md')));
		// collapse 甲, remount again → collapsed state persists too
		await act(async () => { rows().find((r) => r.textContent.includes('甲')).dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
		await act(async () => { await sleep(40); });
		await act(async () => { root.render(React.createElement(Panel, { key: 'nx3' })); });
		await act(async () => { await sleep(150); });
		check('nx: collapsed state also persists', !rows().some((r) => r.textContent.includes('一.md')));
		routeHandlers.delete('/config');
		routeHandlers.delete('/list');
		localStorage.removeItem('dsh-doc-reader:notes-root');
		localStorage.removeItem('dsh-doc-reader:notes-expanded');
		localStorage.removeItem('dsh-doc-reader:recent');
	}

	// ---------- 41. v1.0.35: image paste into md (storage plan A: ./assets) ----------
	{
		await act(async () => { root.render(React.createElement('div')); });
		localStorage.removeItem('dsh-doc-reader:session');
		for (const k of Object.keys(localStorage)) if (k.startsWith('dsh-doc-reader:draft:')) localStorage.removeItem(k);
		localStorage.setItem('dsh-doc-reader:settings', JSON.stringify({ mdWysiwyg: false }));
		const uploads = [];
		const listCalls = [];
		routeHandlers.set('/config', async () => respond(200, JSON.stringify({ notesDir: '/tmp' })));
		routeHandlers.set('/list', async (url) => {
			const dir = url.includes('path=') ? decodeURIComponent(url.split('path=')[1]) : '/tmp/notes';
			listCalls.push(dir);
			const entries = dir === '/tmp'
				? [{ path: '/tmp/assets', name: 'assets', directory: true, size: 0 }]
				: dir === '/tmp/assets'
					? [{ path: '/tmp/assets/shot-20261120-220101.png', name: 'shot-20261120-220101.png', directory: false, size: 3 }]
					: [];
			return respond(200, JSON.stringify({ path: dir, entries, truncated: false }));
		});
		routeHandlers.set('/upload', async (url, opts) => {
			const body = JSON.parse(opts.body);
			uploads.push(body);
			return respond(200, JSON.stringify({ ok: true, path: `${body.dir}/assets/shot-20261120-220101.png` }));
		});
		files.set('/tmp/imgnote.md', { status: 200, body: 'hello world' });
		await act(async () => { root.render(React.createElement(Panel, { key: 'imgins' })); });
		await typeIntoPath('/tmp/imgnote.md');
		await act(async () => { await sleep(80); });
		await act(async () => { btnByTitle('panel.editDocument').dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
		await act(async () => { await sleep(30); });
		const area = rootEl.querySelector('.dr-editor');
		check('img: source editor open', !!area && area.value === 'hello world');
		area.setSelectionRange(5, 5);
		const fakeFile = { name: 'shot.png', type: 'image/png', size: 3, arrayBuffer: async () => new Uint8Array([1, 2, 3]).buffer };
		const paste = new dom.window.Event('paste', { bubbles: true, cancelable: true });
		Object.defineProperty(paste, 'clipboardData', { value: { items: [{ kind: 'file', type: 'image/png', getAsFile: () => fakeFile }] } });
		await act(async () => { area.dispatchEvent(paste); });
		await act(async () => { await sleep(60); });
		check('img: upload posted with dir + base64', uploads.length === 1 && uploads[0].dir === '/tmp' && uploads[0].name === 'shot.png' && uploads[0].data === btoa('\u0001\u0002\u0003'), JSON.stringify(uploads));
		check('img: markdown inserted at the caret (blank-line separated block)', rootEl.querySelector('.dr-editor')?.value === 'hello\n\n![shot](assets/shot-20261120-220101.png)\n\n world', JSON.stringify(rootEl.querySelector('.dr-editor')?.value));
		const paste2 = new dom.window.Event('paste', { bubbles: true, cancelable: true });
		Object.defineProperty(paste2, 'clipboardData', { value: { items: [{ kind: 'file', type: 'text/plain', getAsFile: () => null }] } });
		await act(async () => { area.dispatchEvent(paste2); });
		await act(async () => { await sleep(30); });
		check('img: non-image paste does not upload', uploads.length === 1);
		// webp compression fallback: a >256KB image with a throwing decoder must
		// not break the upload — original bytes go through under the original name
		globalThis.createImageBitmap = () => Promise.reject(new Error('decode failed'));
		try {
			const bigBytes = new Uint8Array(300 * 1024);
			const bigFile = { name: 'big.png', type: 'image/png', size: bigBytes.length, arrayBuffer: async () => bigBytes.buffer };
			area.setSelectionRange(0, 0);
			const paste4 = new dom.window.Event('paste', { bubbles: true, cancelable: true });
			Object.defineProperty(paste4, 'clipboardData', { value: { items: [{ kind: 'file', type: 'image/png', getAsFile: () => bigFile }] } });
			await act(async () => { area.dispatchEvent(paste4); });
			await act(async () => { await sleep(80); });
			{ let bin = ''; for (let i = 0; i < bigBytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bigBytes.subarray(i, i + 0x8000));
				check('img: broken image decoder falls back to the original upload', uploads.length === 2 && uploads[1].name === 'big.png' && uploads[1].data === btoa(bin), `n=${uploads.length} name=${uploads[1]?.name} len=${uploads[1]?.data?.length}`); }
		} finally {
			delete globalThis.createImageBitmap;
		}

		// WYSIWYG: paste with NO active unit appends the image at the document end
		await act(async () => { root.render(React.createElement('div')); });
		localStorage.setItem('dsh-doc-reader:settings', JSON.stringify({ mdWysiwyg: true }));
		await act(async () => { root.render(React.createElement(Panel, { key: 'imgins-ww' })); });
		await typeIntoPath('/tmp/imgnote.md');
		await act(async () => { await sleep(80); });
		// session restore may have re-entered edit mode already (button = exitEdit)
		if (!btnByTitle('panel.exitEdit')) {
			await act(async () => { btnByTitle('panel.editDocument').dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
		}
		await act(async () => { await sleep(30); });
		const wwArticle = rootEl.querySelector('.dr-ww');
		check('img: wysiwyg pane mounted', !!wwArticle);
		const paste3 = new dom.window.Event('paste', { bubbles: true, cancelable: true });
		Object.defineProperty(paste3, 'clipboardData', { value: { items: [{ kind: 'file', type: 'image/png', getAsFile: () => fakeFile }] } });
		await act(async () => { wwArticle.dispatchEvent(paste3); });
		await act(async () => { await sleep(60); });
		check('img: wysiwyg paste uploads once more', uploads.length === 3, `n=${uploads.length}`);
		check('img: upload broadcasts fs-change so the tree refreshes assets', (() => {
			// the sidebar subscribes on mount; /list is mocked — count calls for /tmp/assets
			return listCalls.filter((d) => d === '/tmp' || d === '/tmp/assets').length > 0;
		})());
		check('img: wysiwyg appends the reference at the end',
			rootEl.querySelector('.dr-ww')?.textContent.includes('shot-20261120-220101.png') || (() => {
				// the appended paragraph renders as an image: the file src carries the name
				const src = rootEl.querySelector('.dr-ww img')?.getAttribute('src') ?? '';
				return decodeURIComponent(src).includes('shot-20261120-220101.png');
			})(), 'no-img');
		// v1.0.35: image files are VISIBLE inside assets/ in the notes tree
		{
			const sideRows = () => [...rootEl.querySelectorAll('.dr-side-scroll .dr-row')];
			const assetRow = sideRows().find((r) => r.textContent.includes('assets'));
			check('img: assets folder listed in the tree', !!assetRow);
			await act(async () => { assetRow.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
			await act(async () => { await sleep(60); });
			check('img: image file visible inside assets', sideRows().some((r) => r.textContent.includes('shot-20261120-220101.png')), sideRows().map((r) => r.textContent.trim()).join('|'));
		}
		// v1.0.35: pasting INTO an active paragraph renders the image blocks at
		// once (split machinery) and keeps editing the remainder
		{
			const para = [...rootEl.querySelectorAll('[data-ww-unit]')].find((el) => (el.textContent ?? '').trim() === 'world');
			check('img: setup — remainder paragraph rendered', !!para, [...rootEl.querySelectorAll('[data-ww-unit]')].map((el) => el.textContent).join('|'));
			const occ0 = (hay) => String(hay ?? '').split('assets/shot-20261120-220101.png').length - 1;
			const imgsBefore = occ0(rootEl.querySelector('.dr-ww')?.textContent);
			const uploadsBefore = uploads.length;
			dom.window.getSelection().removeAllRanges();
			await act(async () => { para.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
			await act(async () => { await sleep(20); });
			const ta = rootEl.querySelector('.dr-ww-edit');
			ta.setSelectionRange(1, 1);
			const paste5 = new dom.window.Event('paste', { bubbles: true, cancelable: true });
			Object.defineProperty(paste5, 'clipboardData', { value: { items: [{ kind: 'file', type: 'image/png', getAsFile: () => fakeFile }] } });
			await act(async () => { ta.dispatchEvent(paste5); });
			await act(async () => { await sleep(60); });
			{ // the mock renderer emits refs as literal text, so count occurrences:
				// the NEW reference must exist in the pane and have LEFT the active
				// unit (its textarea keeps only the old appended ref + remainder)
				const occ = (hay) => String(hay ?? '').split('assets/shot-20261120-220101.png').length - 1;
				const paneOcc = occ(rootEl.querySelector('.dr-ww')?.textContent);
				const taOcc = occ(rootEl.querySelector('.dr-ww-edit')?.value);
				check('img: in-unit paste adds the rendered reference at once', paneOcc >= imgsBefore + 1, `pane=${paneOcc} before=${imgsBefore}`);
				check('img: the new reference left the active unit (renders, not source)', taOcc === 0, `ta=${taOcc}`);
				check('img: unit paste does not double-fire the article handler', uploads.length === uploadsBefore + 1, `uploads=${uploads.length} before=${uploadsBefore}`);
			}
		}
		files.delete('/tmp/imgnote.md');
		routeHandlers.delete('/upload');
		routeHandlers.delete('/list');
		routeHandlers.delete('/config');
		localStorage.setItem('dsh-doc-reader:settings', JSON.stringify({ mdWysiwyg: false }));
	}

	// ---------- 42. v1.0.35 regression: Enter at the end of the LAST line ----------
	{
		await act(async () => { root.render(React.createElement('div')); });
		localStorage.removeItem('dsh-doc-reader:session');
		for (const k of Object.keys(localStorage)) if (k.startsWith('dsh-doc-reader:draft:')) localStorage.removeItem(k);
		localStorage.setItem('dsh-doc-reader:settings', JSON.stringify({ mdWysiwyg: true }));
		files.set('/tmp/lastline.md', { status: 200, body: '![image](assets/x.png)\n' });
		await act(async () => { root.render(React.createElement(Panel, { key: 'lastline' })); });
		await typeIntoPath('/tmp/lastline.md');
		await act(async () => { await sleep(80); });
		await act(async () => { btnByTitle('panel.editDocument').dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
		await act(async () => { await sleep(30); });
		const row = rootEl.querySelector('.dr-ww [data-ww-unit]');
		await act(async () => { row.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
		await act(async () => { await sleep(20); });
		const ta = rootEl.querySelector('.dr-ww-edit');
		check('lastline: image line activates', ta && ta.value === '![image](assets/x.png)', JSON.stringify(ta && ta.value));
		ta.setSelectionRange(ta.value.length, ta.value.length);
		await act(async () => { ta.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })); });
		await act(async () => { await sleep(30); });
		const ta2 = rootEl.querySelector('.dr-ww-edit');
		check('lastline: Enter opens a new empty line (virtual gap unit)', !!ta2 && ta2.value === '', JSON.stringify(ta2 && ta2.value));
		check('lastline: the image line renders above', (rootEl.querySelector('.dr-ww')?.textContent ?? '').includes('assets/x.png'));
		// consecutive Enters on the virtual line keep working (regression: the
		// second Enter's setActive(same-index) bailed out and showed nothing)
		for (let n = 0; n < 3; n++) {
			const t = rootEl.querySelector('.dr-ww-edit');
			t.setSelectionRange(0, 0);
			await act(async () => { t.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })); });
			await act(async () => { await sleep(20); });
		}
		check('lastline: three more Enters keep the empty line editable', (rootEl.querySelector('.dr-ww-edit')?.value ?? 'x') === '');
		// v1.0.41: the active virtual row OWNS its line (no duplicate blank below
		// it), so 4 Enters show as 3 blank rows + the active row = 4 lines
		check('lastline: consecutive Enters stack VISIBLE blank lines', rootEl.querySelectorAll('.dr-ww-blank').length === 3, `blanks=${rootEl.querySelectorAll('.dr-ww-blank').length}`);
		const setV = Object.getOwnPropertyDescriptor(dom.window.HTMLTextAreaElement.prototype, 'value').set;
		// v1.0.39: the active row's key includes the unit start, so every
		// Enter remounts the editor — query the LIVE textarea, not a stale ref
		const taLive = rootEl.querySelector('.dr-ww-edit');
		await act(async () => { setV.call(taLive, 'after'); taLive.dispatchEvent(new dom.window.Event('input', { bubbles: true })); });
		await act(async () => { await sleep(20); });
		let saved2 = null;
		routeHandlers.set('/save', async (url, opts) => { saved2 = JSON.parse(opts.body); return respond(200, JSON.stringify({ ok: true })); });
		await act(async () => { btnByTitle('panel.save').dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
		await act(async () => { await sleep(40); });
		check('lastline: typing on the virtual line splices the doc (blanks preserved)', saved2?.content === '![image](assets/x.png)\n\n\n\nafter\n', JSON.stringify(saved2 && saved2.content));
		routeHandlers.delete('/save');
		files.delete('/tmp/lastline.md');
		localStorage.setItem('dsh-doc-reader:settings', JSON.stringify({ mdWysiwyg: false }));
	}

	// ---------- 43. v1.0.36 regression: blank lines — delete stack + click to activate ----------
	{
		await act(async () => { root.render(React.createElement('div')); });
		localStorage.removeItem('dsh-doc-reader:session');
		for (const k of Object.keys(localStorage)) if (k.startsWith('dsh-doc-reader:draft:')) localStorage.removeItem(k);
		localStorage.setItem('dsh-doc-reader:settings', JSON.stringify({ mdWysiwyg: true }));
		let saved3 = null;
		routeHandlers.set('/save', async (url, opts) => { saved3 = JSON.parse(opts.body); return respond(200, JSON.stringify({ ok: true })); });
		files.set('/tmp/blankedit.md', { status: 200, body: 'first\n\n\n\nlast\n' });
		await act(async () => { root.render(React.createElement(Panel, { key: 'blankedit' })); });
		await typeIntoPath('/tmp/blankedit.md');
		await act(async () => { await sleep(80); });
		await act(async () => { btnByTitle('panel.editDocument').dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
		await act(async () => { await sleep(30); });
		const lastRow = [...rootEl.querySelectorAll('.dr-ww [data-ww-unit]')].pop();
		await act(async () => { lastRow.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
		await act(async () => { await sleep(20); });
		let ta3 = rootEl.querySelector('.dr-ww-edit');
		check('blankedit: last line activates', ta3 && ta3.value === 'last', JSON.stringify(ta3 && ta3.value));
		// consecutive Backspace: each press eats exactly ONE blank line, then
		// joins the soft lines (regression: an empty virtual textarea made
		// Backspace a silent browser no-op)
		const expectAfterBackspace = [
			['first\n\n\nlast\n', 'blankedit: 1st Backspace eats one blank line'],
			['first\n\nlast\n', 'blankedit: 2nd Backspace eats another blank line'],
			['first\nlast\n', 'blankedit: 3rd Backspace merges the paragraph break'],
			['firstlast\n', 'blankedit: 4th Backspace joins the soft lines'],
		];
		for (const [want, label] of expectAfterBackspace) {
			const t = rootEl.querySelector('.dr-ww-edit');
			t.setSelectionRange(0, 0);
			await act(async () => { t.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Backspace', bubbles: true, cancelable: true })); });
			await act(async () => { await sleep(20); });
			await act(async () => { btnByTitle('panel.save').dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
			await act(async () => { await sleep(30); });
			check(label, saved3?.content === want, `saved=${JSON.stringify(saved3 && saved3.content)}`);
		}
		// Delete (forward) at the end of a para line eats the following blank
		files.set('/tmp/blankedit.md', { status: 200, body: 'one\n\n\ntwo\n' });
		await act(async () => { root.render(React.createElement(Panel, { key: 'blankedit2' })); });
		await typeIntoPath('/tmp/blankedit.md');
		await act(async () => { await sleep(80); });
		await act(async () => { btnByTitle('panel.editDocument').dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
		await act(async () => { await sleep(30); });
		const oneRow = rootEl.querySelector('.dr-ww [data-ww-unit]');
		await act(async () => { oneRow.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
		await act(async () => { await sleep(20); });
		const ta4 = rootEl.querySelector('.dr-ww-edit');
		check('blankedit: first line activates', ta4 && ta4.value === 'one', JSON.stringify(ta4 && ta4.value));
		ta4.setSelectionRange(ta4.value.length, ta4.value.length);
		await act(async () => { ta4.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Delete', bubbles: true, cancelable: true })); });
		await act(async () => { await sleep(20); });
		await act(async () => { btnByTitle('panel.save').dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
		await act(async () => { await sleep(30); });
		check('blankedit: Delete at line end eats the blank below', saved3?.content === 'one\n\ntwo\n', `saved=${JSON.stringify(saved3 && saved3.content)}`);
		// clicking a VISIBLE blank row activates the virtual line there
		// (regression: the row's handler called an undefined activateGap)
		const blanks = rootEl.querySelectorAll('.dr-ww-blank');
		check('blankedit: blank rows render after the merge', blanks.length === 1, `blanks=${blanks.length}`);
		await act(async () => { blanks[0].dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
		await act(async () => { await sleep(20); });
		const ta5 = rootEl.querySelector('.dr-ww-edit');
		check('blankedit: clicking a blank row activates the empty line', ta5 && ta5.value === '', JSON.stringify(ta5 && ta5.value));
		const setV3 = Object.getOwnPropertyDescriptor(dom.window.HTMLTextAreaElement.prototype, 'value').set;
		await act(async () => { setV3.call(ta5, 'mid'); ta5.dispatchEvent(new dom.window.Event('input', { bubbles: true })); });
		await act(async () => { await sleep(20); });
		await act(async () => { btnByTitle('panel.save').dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
		await act(async () => { await sleep(30); });
		check('blankedit: typing on the clicked blank splices mid-document', saved3?.content === 'one\nmid\ntwo\n', `saved=${JSON.stringify(saved3 && saved3.content)}`);
		routeHandlers.delete('/save');
		files.delete('/tmp/blankedit.md');
		localStorage.setItem('dsh-doc-reader:settings', JSON.stringify({ mdWysiwyg: false }));
	}

	// ---------- 44. v1.0.38 regression: blank-row click robustness + width parity ----------
	{
		await act(async () => { root.render(React.createElement('div')); });
		localStorage.removeItem('dsh-doc-reader:session');
		for (const k of Object.keys(localStorage)) if (k.startsWith('dsh-doc-reader:draft:')) localStorage.removeItem(k);
		localStorage.setItem('dsh-doc-reader:settings', JSON.stringify({ mdWysiwyg: true }));
		files.set('/tmp/blankclick.md', { status: 200, body: 'aa\n\n\nbb\n' });
		await act(async () => { root.render(React.createElement(Panel, { key: 'blankclick' })); });
		await typeIntoPath('/tmp/blankclick.md');
		await act(async () => { await sleep(80); });
		await act(async () => { btnByTitle('panel.editDocument').dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
		await act(async () => { await sleep(30); });
		const blanks4 = [...rootEl.querySelectorAll('.dr-ww-blank')];
		check('blankclick: two blank rows between paragraphs', blanks4.length === 2, `n=${blanks4.length}`);
		check('blankclick: blank row repeats the text-row box geometry (width parity)', /\.dr-ww-blank\{min-height:calc\(1em\*var\(--dr-line-height,1\.7\)\);padding:0 6px;margin:0 -6px/.test(fs.readFileSync(new URL('../client.js', import.meta.url), 'utf8')));
		// drag-tail: a click that moved >5px from its mousedown keeps the
		// selection and does NOT activate (the article's mousedown anchors it)
		await act(async () => { blanks4[0].dispatchEvent(new dom.window.MouseEvent('mousedown', { bubbles: true, clientX: 10, clientY: 10 })); });
		await act(async () => { blanks4[0].dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true, clientX: 40, clientY: 40 })); });
		await act(async () => { await sleep(20); });
		check('blankclick: drag-tail click does not activate', !rootEl.querySelector('.dr-ww-edit'), 'textarea mounted');
		// stale DOM selection: used to silently block activation (the old
		// guard refused whenever getSelection().toString() was non-empty)
		const rowA = rootEl.querySelector('.dr-ww [data-ww-unit]');
		const sel4 = dom.window.getSelection();
		const range4 = dom.window.document.createRange();
		range4.selectNodeContents(rowA);
		sel4.removeAllRanges();
		sel4.addRange(range4);
		check('blankclick: selection staged', String(sel4) === 'aa', JSON.stringify(String(sel4)));
		await act(async () => { rootEl.querySelectorAll('.dr-ww-blank')[1].dispatchEvent(new dom.window.MouseEvent('mousedown', { bubbles: true })); });
		await act(async () => { rootEl.querySelectorAll('.dr-ww-blank')[1].dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
		await act(async () => { await sleep(20); });
		const ta6 = rootEl.querySelector('.dr-ww-edit');
		check('blankclick: stale selection no longer blocks blank activation', ta6 && ta6.value === '', JSON.stringify(ta6 && ta6.value));
		check('blankclick: taking over clears the stale selection', String(sel4) === '', JSON.stringify(String(sel4)));
		files.delete('/tmp/blankclick.md');
		localStorage.setItem('dsh-doc-reader:settings', JSON.stringify({ mdWysiwyg: false }));
	}

	// ---------- 45. v1.0.39 regression: empty note — Enter/Backspace round-trip + blank-hop focus ----------
	{
		await act(async () => { root.render(React.createElement('div')); });
		localStorage.removeItem('dsh-doc-reader:session');
		for (const k of Object.keys(localStorage)) if (k.startsWith('dsh-doc-reader:draft:')) localStorage.removeItem(k);
		localStorage.setItem('dsh-doc-reader:settings', JSON.stringify({ mdWysiwyg: true }));
		let saved5 = null;
		routeHandlers.set('/save', async (url, opts) => { saved5 = JSON.parse(opts.body); return respond(200, JSON.stringify({ ok: true })); });
		// regression 1: a brand-new 0-byte note — the clickEmpty virtual unit
		// used to be a bare {start,end} seg (no unit kind) that fell into the
		// fallback plain editor whose commit glued trailing newlines back on:
		// deleting a blank line RESTORED it
		files.set('/tmp/emptynote.md', { status: 200, body: '' });
		await act(async () => { root.render(React.createElement(Panel, { key: 'emptynote' })); });
		await typeIntoPath('/tmp/emptynote.md');
		await act(async () => { await sleep(80); });
		await act(async () => { btnByTitle('panel.editDocument').dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
		await act(async () => { await sleep(30); });
		const emptyPad = rootEl.querySelector('.dr-ww-empty');
		// v1.0.88: an empty document opens with the caret on its first line — there is no pad to click first
		check('emptynote: an empty doc opens with the caret on line 1 (no click-me pad)', !emptyPad, 'pad still rendered');
		await act(async () => { await sleep(20); });
		const ta7 = rootEl.querySelector('.dr-ww-edit');
		check('emptynote: the para virtual unit is active and FOCUSED on open (typing works at once)', ta7 && ta7.value === '' && document.activeElement === ta7, JSON.stringify({ ta: !!ta7, active: document.activeElement?.className }));
		for (let n = 0; n < 3; n++) {
			const t = rootEl.querySelector('.dr-ww-edit');
			t.setSelectionRange(t.value.length, t.value.length);
			await act(async () => { t.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })); });
			await act(async () => { await sleep(20); });
		}
		await act(async () => { btnByTitle('panel.save').dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
		await act(async () => { await sleep(30); });
		check('emptynote: three Enters stack three blank lines', saved5?.content === '\n\n\n', `saved=${JSON.stringify(saved5 && saved5.content)}`);
		for (let n = 0; n < 3; n++) {
			const t = rootEl.querySelector('.dr-ww-edit');
			t.setSelectionRange(0, 0);
			await act(async () => { t.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Backspace', bubbles: true, cancelable: true })); });
			await act(async () => { await sleep(20); });
		}
		await act(async () => { btnByTitle('panel.save').dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
		await act(async () => { await sleep(30); });
		check('emptynote: three Backspaces unwind them all (delete never re-adds)', saved5?.content === '', `saved=${JSON.stringify(saved5 && saved5.content)}`);
		// regression 2: hopping between blank rows of an all-blank document —
		// every virtual unit sits at index 0, so React reused the editor and
		// the mount-only focus never ran: the caret was silently lost
		files.set('/tmp/emptynote.md', { status: 200, body: '\n\n\n\n\n' });
		await act(async () => { root.render(React.createElement(Panel, { key: 'emptynote2' })); });
		await typeIntoPath('/tmp/emptynote.md');
		await act(async () => { await sleep(80); });
		await act(async () => { btnByTitle('panel.editDocument').dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
		await act(async () => { await sleep(30); });
		const hop = async (n) => {
			const b = rootEl.querySelectorAll('.dr-ww-blank')[n];
			await act(async () => { b.dispatchEvent(new dom.window.MouseEvent('mousedown', { bubbles: true })); });
			await act(async () => { b.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
			await act(async () => { await sleep(30); });
		};
		await hop(2);
		const ta8 = rootEl.querySelector('.dr-ww-edit');
		check('emptynote: blank 2 activates', ta8 && ta8.value === '', JSON.stringify(ta8 && ta8.value));
		// v1.0.41: the active virtual row owns its line, so one blank row is
		// retired from the stack — hop by element, not by stale index
		await hop(rootEl.querySelectorAll('.dr-ww-blank').length - 1);
		await hop(1); // back to the SAME unit index (0): the reuse trap
		const ta9 = rootEl.querySelector('.dr-ww-edit');
		check('emptynote: hopping back re-focuses the editor (caret not lost)', ta9 && dom.window.document.activeElement === ta9, `active=${dom.window.document.activeElement?.tagName}`);
		routeHandlers.delete('/save');
		files.delete('/tmp/emptynote.md');
		localStorage.setItem('dsh-doc-reader:settings', JSON.stringify({ mdWysiwyg: false }));
	}

	// ---------- 46. v1.0.40 regression: active-pill width parity + refocus on same-row click ----------
	{
		await act(async () => { root.render(React.createElement('div')); });
		localStorage.removeItem('dsh-doc-reader:session');
		for (const k of Object.keys(localStorage)) if (k.startsWith('dsh-doc-reader:draft:')) localStorage.removeItem(k);
		localStorage.setItem('dsh-doc-reader:settings', JSON.stringify({ mdWysiwyg: true }));
		let saved6 = null;
		routeHandlers.set('/save', async (url, opts) => { saved6 = JSON.parse(opts.body); return respond(200, JSON.stringify({ ok: true })); });
		files.set('/tmp/plan.md', { status: 200, body: '策划' });
		await act(async () => { root.render(React.createElement(Panel, { key: 'plan46' })); });
		await typeIntoPath('/tmp/plan.md');
		await act(async () => { await sleep(80); });
		await act(async () => { btnByTitle('panel.editDocument').dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
		await act(async () => { await sleep(30); });
		// the active pill comes from the textarea :focus background; with the
		// container back to padding 0 6px its calc(100% + 12px) converges onto
		// exactly the hover row's box (measured 1160 vs 1160 in a real browser)
		check('plan: active container keeps the row padding (pill width parity)', /\.dr-ww-para-active\{padding:0 6px\}/.test(fs.readFileSync(new URL('../client.js', import.meta.url), 'utf8')));
		const planRow = rootEl.querySelector('.dr-ww [data-ww-unit]');
		await act(async () => { planRow.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
		await act(async () => { await sleep(20); });
		const ta10 = rootEl.querySelector('.dr-ww-edit');
		check('plan: the line activates', ta10 && ta10.value === '策划', JSON.stringify(ta10 && ta10.value));
		// clicking the ALREADY-active row (its pill padding border) used to
		// strand the caret: the mousedown blurred the textarea and the handler
		// early-returned — Enter then "did nothing"
		await act(async () => { ta10.blur(); });
		check('plan: caret stranded after blur (pre-state)', dom.window.document.activeElement !== ta10);
		const activeHost = rootEl.querySelector('.dr-ww-para-active');
		await act(async () => { activeHost.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
		await act(async () => { await sleep(20); });
		check('plan: clicking the active row refocuses the editor', dom.window.document.activeElement === rootEl.querySelector('.dr-ww-edit'), `active=${dom.window.document.activeElement?.tagName}`);
		// Enter splits the paragraph line at once
		const ta11 = rootEl.querySelector('.dr-ww-edit');
		ta11.setSelectionRange(ta11.value.length, ta11.value.length);
		await act(async () => { ta11.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })); });
		await act(async () => { await sleep(20); });
		const ta12 = rootEl.querySelector('.dr-ww-edit');
		check('plan: Enter opens the next line (split, focused)', ta12 && ta12.value === '' && dom.window.document.activeElement === ta12, `val=${JSON.stringify(ta12 && ta12.value)} active=${dom.window.document.activeElement?.tagName}`);
		await act(async () => { btnByTitle('panel.save').dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
		await act(async () => { await sleep(30); });
		check('plan: Enter persisted the split', saved6?.content === '策划\n', `saved=${JSON.stringify(saved6 && saved6.content)}`);
		routeHandlers.delete('/save');
		files.delete('/tmp/plan.md');
		localStorage.setItem('dsh-doc-reader:settings', JSON.stringify({ mdWysiwyg: false }));
	}

	// ---------- 47. v1.0.41 regression: blank-row click precision, ↑/↓ line hops, ⌘A on empty ----------
	{
		await act(async () => { root.render(React.createElement('div')); });
		localStorage.removeItem('dsh-doc-reader:session');
		for (const k of Object.keys(localStorage)) if (k.startsWith('dsh-doc-reader:draft:')) localStorage.removeItem(k);
		localStorage.setItem('dsh-doc-reader:settings', JSON.stringify({ mdWysiwyg: true }));
		files.set('/tmp/hops.md', { status: 200, body: 'a\n\n\n\nb\n' });
		await act(async () => { root.render(React.createElement(Panel, { key: 'hops47' })); });
		await typeIntoPath('/tmp/hops.md');
		await act(async () => { await sleep(80); });
		await act(async () => { btnByTitle('panel.editDocument').dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
		await act(async () => { await sleep(30); });
		// a(0,2) + blank 2,3,4 + b(5,7): clicking the THIRD blank row activates
		// exactly that row — the active virtual row owns its line, no duplicate
		// blank is emitted below it (the duplicate shifted the stack by one)
		const blanks47 = () => [...rootEl.querySelectorAll('.dr-ww-blank')];
		check('hops: three blank rows staged', blanks47().length === 3, `n=${blanks47().length}`);
		const third = blanks47()[2];
		await act(async () => { third.dispatchEvent(new dom.window.MouseEvent('mousedown', { bubbles: true })); });
		await act(async () => { third.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
		await act(async () => { await sleep(30); });
		const taA = rootEl.querySelector('.dr-ww-edit');
		check('hops: clicking blank row 3 activates THAT row (no duplicate below)', taA && taA.value === '' && blanks47().length === 2, `blanks=${blanks47().length}`);
		const seq = rootEl.querySelector('.dr-ww')?.textContent ?? '';
		check('hops: a and b sandwich the gap', seq.includes('a') && seq.includes('b'));
		// ↑ hops ONE source line at a time: blank → blank → blank → the "a" line
		const press = async (key, el) => {
			el.setSelectionRange(0, 0);
			await act(async () => { el.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })); });
			await act(async () => { await sleep(30); });
		};
		await press('ArrowUp', rootEl.querySelector('.dr-ww-edit'));
		check('hops: ↑ moves onto the blank row above (still blank)', (rootEl.querySelector('.dr-ww-edit')?.value ?? 'x') === '');
		await press('ArrowUp', rootEl.querySelector('.dr-ww-edit'));
		await press('ArrowUp', rootEl.querySelector('.dr-ww-edit'));
		check('hops: three ↑ land on the "a" line', rootEl.querySelector('.dr-ww-edit')?.value === 'a', JSON.stringify(rootEl.querySelector('.dr-ww-edit')?.value));
		await press('ArrowDown', rootEl.querySelector('.dr-ww-edit'));
		check('hops: ↓ steps back onto the blank line', (rootEl.querySelector('.dr-ww-edit')?.value ?? 'x') === '');
		// v1.0.74: ⌘A on an EMPTY unit selects the WHOLE document directly (user report
		// 2026-11-23: nothing could be selected from an empty line). v1.0.41–73 kept it a no-op
		// here because a Delete meant for the empty line then wiped the note — the soft selection
		// is tinted, any click leaves it and ⌘Z restores a deletion (group 22 has the contract).
		const taSel = rootEl.querySelector('.dr-ww-edit');
		await act(async () => { taSel.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'a', metaKey: true, bubbles: true, cancelable: true })); });
		await act(async () => { await sleep(30); });
		check('hops: ⌘A on an empty line selects the whole document (tint, editor left)', !!rootEl.querySelector('.dr-ww.dr-ww-selecting') && !rootEl.querySelector('.dr-ww-edit'), `tint=${!!rootEl.querySelector('.dr-ww-selecting')}`);
		files.delete('/tmp/hops.md');
		localStorage.setItem('dsh-doc-reader:settings', JSON.stringify({ mdWysiwyg: false }));
	}

	// ---------- 48. v1.0.43 viewport windowing on a large document ----------
	{
		await act(async () => { root.render(React.createElement('div')); });
		localStorage.removeItem('dsh-doc-reader:session');
		for (const k of Object.keys(localStorage)) if (k.startsWith('dsh-doc-reader:draft:')) localStorage.removeItem(k);
		localStorage.setItem('dsh-doc-reader:settings', JSON.stringify({ mdWysiwyg: true }));
		const big48 = Array.from({ length: 200 }, (_, n) => `块 ${String(n + 1).padStart(3, '0')}\n`).join('\n');
		files.set('/tmp/win48.md', { status: 200, body: big48 });
		await act(async () => { root.render(React.createElement(Panel, { key: 'win48' })); });
		await typeIntoPath('/tmp/win48.md');
		await act(async () => { await sleep(150); });
		await act(async () => { btnByTitle('panel.editDocument').dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
		await act(async () => { await sleep(80); });
		// no layout in jsdom: everything renders
		check('win48: jsdom renders every row (no layout)', rootEl.querySelectorAll('[data-ww-unit]').length === 200, `n=${rootEl.querySelectorAll('[data-ww-unit]').length}`);
		// fake a real scroller: clientHeight 560, start at the top
		const scroller = rootEl.querySelector('.dr-scroll');
		check('win48: scroller element found', !!scroller);
		Object.defineProperty(scroller, 'clientHeight', { value: 560, configurable: true });
		let scrollTop48 = 0;
		Object.defineProperty(scroller, 'scrollTop', { get: () => scrollTop48, set: (v) => { scrollTop48 = v; }, configurable: true });
		// any re-render runs the layout effect → the window shrinks
		const firstRow = rootEl.querySelector('.dr-ww [data-ww-unit]');
		await act(async () => { firstRow.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
		await act(async () => { await sleep(60); });
		const rendered1 = rootEl.querySelectorAll('[data-ww-unit]').length;
		check('win48: windowing collapses far rows into placeholders', rootEl.querySelectorAll('[data-ww-ph]').length >= 1 && rendered1 < 200, `ph=${rootEl.querySelectorAll('[data-ww-ph]').length} rendered=${rendered1}`);
		// the active row always renders even below the fold: scroll deep and
		// nudge a re-render, the top rows drop out, deep rows stay reachable
		scroller.scrollTop = 2600;
		await act(async () => { scroller.dispatchEvent(new dom.window.Event('scroll')); });
		await act(async () => { await sleep(60); });
		const text48 = rootEl.querySelector('.dr-ww')?.textContent ?? '';
		check('win48: scrolled window drops distant top rows', !text48.includes('块 003') && !text48.includes('块 005'), `text=${text48.slice(0, 80)}`);
		check('win48: scrolled window renders middle rows', /块 0[6-9][0-9]|块 1[0-9][0-9]/.test(text48), 'no middle rows');
		files.delete('/tmp/win48.md');
		localStorage.setItem('dsh-doc-reader:settings', JSON.stringify({ mdWysiwyg: false }));
	}

	// ---------- 49. v1.0.44 regression: select-all freeze + preview/draft consistency ----------
	{
		await act(async () => { root.render(React.createElement('div')); });
		localStorage.removeItem('dsh-doc-reader:session');
		for (const k of Object.keys(localStorage)) if (k.startsWith('dsh-doc-reader:draft:')) localStorage.removeItem(k);
		localStorage.setItem('dsh-doc-reader:settings', JSON.stringify({ mdWysiwyg: true }));
		// large doc + fake layout so windowing is active
		const big49 = Array.from({ length: 200 }, (_, n) => `行 ${String(n + 1).padStart(3, '0')}\n`).join('\n');
		files.set('/tmp/sel49.md', { status: 200, body: big49 });
		await act(async () => { root.render(React.createElement(Panel, { key: 'sel49' })); });
		await typeIntoPath('/tmp/sel49.md');
		await act(async () => { await sleep(150); });
		await act(async () => { btnByTitle('panel.editDocument').dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
		await act(async () => { await sleep(80); });
		const sc49 = rootEl.querySelector('.dr-scroll');
		Object.defineProperty(sc49, 'clientHeight', { value: 560, configurable: true });
		Object.defineProperty(sc49, 'scrollTop', { value: 0, writable: true, configurable: true });
		const r0 = rootEl.querySelector('.dr-ww [data-ww-unit]');
		await act(async () => { r0.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
		await act(async () => { await sleep(60); });
		const windowedCount = rootEl.querySelectorAll('[data-ww-unit]').length;
		check('sel49: windowed before select-all', windowedCount < 200, `n=${windowedCount}`);
		// ⌘A twice → whole-document selection: rows must ALL render and the
		// window must FREEZE (trimming detached the range and froze the app)
		const a49 = rootEl.querySelector('.dr-ww-edit');
		a49.setSelectionRange(0, a49.value.length);
		await act(async () => { a49.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'a', metaKey: true, bubbles: true, cancelable: true })); });
		await act(async () => { await sleep(20); });
		await act(async () => { dom.window.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Backspace', bubbles: true, cancelable: true })); });
		await act(async () => { await sleep(30); });
		const ta49 = rootEl.querySelector('.dr-ww-edit');
		check('sel49: whole-doc delete lands the caret on the first line', ta49 && ta49.value === '' && dom.window.document.activeElement === ta49, 'no caret');
		files.delete('/tmp/sel49.md');
		// preview/draft consistency: edit → save → exit → the preview shows
		// what was saved (the "editor shows text, preview shows nothing"
		// report was a draft/disk divergence — pin the contract)
		files.set('/tmp/prev49.md', { status: 200, body: '1\n2\n3\n4\n' });
		let saved49 = null;
		routeHandlers.set('/save', async (url, opts) => { saved49 = JSON.parse(opts.body); return respond(200, JSON.stringify({ ok: true })); });
		await act(async () => { root.render(React.createElement(Panel, { key: 'prev49' })); });
		await typeIntoPath('/tmp/prev49.md');
		await act(async () => { await sleep(80); });
		await act(async () => { btnByTitle('panel.editDocument').dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
		await act(async () => { await sleep(30); });
		const p49 = rootEl.querySelector('.dr-ww [data-ww-unit]');
		await act(async () => { p49.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
		await act(async () => { await sleep(20); });
		const setV49 = Object.getOwnPropertyDescriptor(dom.window.HTMLTextAreaElement.prototype, 'value').set;
		const live49 = rootEl.querySelector('.dr-ww-edit');
		await act(async () => { setV49.call(live49, 'ONE'); live49.dispatchEvent(new dom.window.Event('input', { bubbles: true })); });
		await act(async () => { await sleep(20); });
		await act(async () => { btnByTitle('panel.save').dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
		await act(async () => { await sleep(40); });
		check('sel49: saved content round-trips', saved49?.content === 'ONE\n2\n3\n4\n', JSON.stringify(saved49 && saved49.content));
		await act(async () => { btnByTitle('panel.exitEdit').dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
		await act(async () => { await sleep(60); });
		const prevText = (rootEl.querySelector('.dr-md')?.textContent ?? '').trim();
		check('sel49: preview shows the saved text after exit', prevText.includes('ONE') && prevText.includes('4'), `preview=${JSON.stringify(prevText.slice(0, 40))}`);
		routeHandlers.delete('/save');
		files.delete('/tmp/prev49.md');
		localStorage.setItem('dsh-doc-reader:settings', JSON.stringify({ mdWysiwyg: false }));
	}

	// ---------- 50. v1.0.45 regression: soft whole-document select ----------
	{
		await act(async () => { root.render(React.createElement('div')); });
		localStorage.removeItem('dsh-doc-reader:session');
		for (const k of Object.keys(localStorage)) if (k.startsWith('dsh-doc-reader:draft:')) localStorage.removeItem(k);
		localStorage.setItem('dsh-doc-reader:settings', JSON.stringify({ mdWysiwyg: true }));
		files.set('/tmp/soft50.md', { status: 200, body: 'aa\n\nbb\n' });
		await act(async () => { root.render(React.createElement(Panel, { key: 'soft50' })); });
		await typeIntoPath('/tmp/soft50.md');
		await act(async () => { await sleep(80); });
		await act(async () => { btnByTitle('panel.editDocument').dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
		await act(async () => { await sleep(30); });
		const r50 = rootEl.querySelector('.dr-ww [data-ww-unit]');
		await act(async () => { r50.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
		await act(async () => { await sleep(20); });
		const a50 = rootEl.querySelector('.dr-ww-edit');
		a50.setSelectionRange(0, a50.value.length);
		await act(async () => { a50.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'a', metaKey: true, bubbles: true, cancelable: true })); });
		await act(async () => { await sleep(20); });
		check('soft50: ⌘A twice enters soft select (tint, no textarea)', !!rootEl.querySelector('.dr-ww.dr-ww-selecting') && !rootEl.querySelector('.dr-ww-edit'), `tint=${!!rootEl.querySelector('.dr-ww-selecting')}`);
		// ⌘C copies the WHOLE model text, not a DOM selection
		const nav50 = dom.window.navigator;
		const copied50 = [];
		nav50.clipboard = { writeText: async (x) => { copied50.push(x); } };
		await act(async () => { dom.window.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'c', metaKey: true, bubbles: true, cancelable: true })); });
		await act(async () => { await sleep(20); });
		check('soft50: ⌘C copies the whole document', copied50[0] === 'aa\n\nbb\n', JSON.stringify(copied50[0]));
		check('soft50: ⌘C keeps the soft selection', !!rootEl.querySelector('.dr-ww-selecting'), 'tint lost');
		// Backspace deletes everything and the caret lands on line 1
		let saved50 = null;
		routeHandlers.set('/save', async (url, opts) => { saved50 = JSON.parse(opts.body); return respond(200, JSON.stringify({ ok: true })); });
		await act(async () => { dom.window.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Backspace', bubbles: true, cancelable: true })); });
		await act(async () => { await sleep(30); });
		await act(async () => { btnByTitle('panel.save').dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
		await act(async () => { await sleep(40); });
		check('soft50: Backspace over soft select empties the document', saved50?.content === '', JSON.stringify(saved50 && saved50.content));
		const ta50 = rootEl.querySelector('.dr-ww-edit');
		check('soft50: caret on the empty first line after delete', ta50 && ta50.value === '' && dom.window.document.activeElement === ta50, 'no caret');
		nav50.clipboard = undefined;
		routeHandlers.delete('/save');
		files.delete('/tmp/soft50.md');
		localStorage.setItem('dsh-doc-reader:settings', JSON.stringify({ mdWysiwyg: false }));
	}

	// ---------- 51. v1.0.46 regression: preview keeps text visible; corrupt typography sanitized ----------
	{
		await act(async () => { root.render(React.createElement('div')); });
		localStorage.removeItem('dsh-doc-reader:session');
		for (const k of Object.keys(localStorage)) if (k.startsWith('dsh-doc-reader:draft:')) localStorage.removeItem(k);
		// a corrupt lineHeight (0) in stored settings: text collapses onto an
		// invisible sliver while images keep their intrinsic size
		localStorage.setItem('dsh-doc-reader:settings', JSON.stringify({ mdWysiwyg: false, lineHeight: 0, fontSize: 0 }));
		files.set('/tmp/prev51.md', { status: 200, body: '可见文本甲\n\n![图](assets/x.png)\n\n可见文本乙\n' });
		await act(async () => { root.render(React.createElement(Panel, { key: 'prev51' })); });
		await typeIntoPath('/tmp/prev51.md');
		await act(async () => { await sleep(120); });
		const stage51 = rootEl.querySelector('.dr-stage');
		const art51 = rootEl.querySelector('.dr-md');
		check('prev51: corrupt lineHeight falls back to a safe value', !!stage51 && stage51.style.getPropertyValue('--dr-line-height') === '1.7', `lh=${stage51?.style.getPropertyValue('--dr-line-height')}`);
		const txt51 = art51?.textContent ?? '';
		check('prev51: preview shows the text', txt51.includes('可见文本甲') && txt51.includes('可见文本乙'), JSON.stringify(txt51.slice(0, 40)));
		check('prev51: preview keeps the image reference', (art51?.textContent ?? '').includes('x.png') || !!art51?.querySelector('img'), 'image ref lost');
		files.delete('/tmp/prev51.md');
		localStorage.setItem('dsh-doc-reader:settings', JSON.stringify({ mdWysiwyg: false }));
	}

	// ---------- 52. v1.0.36–46 end-to-end user journey regression ----------
	{
		await act(async () => { root.render(React.createElement('div')); });
		localStorage.removeItem('dsh-doc-reader:session');
		for (const k of Object.keys(localStorage)) if (k.startsWith('dsh-doc-reader:draft:')) localStorage.removeItem(k);
		localStorage.setItem('dsh-doc-reader:settings', JSON.stringify({ mdWysiwyg: true }));
		let saved52 = null;
		routeHandlers.set('/save', async (url, opts) => { saved52 = JSON.parse(opts.body); return respond(200, JSON.stringify({ ok: true })); });
		const setV52 = Object.getOwnPropertyDescriptor(dom.window.HTMLTextAreaElement.prototype, 'value').set;
		const save52 = async () => {
			await act(async () => { btnByTitle('panel.save').dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
			await act(async () => { await sleep(40); });
		};
		const tap52 = async (el) => {
			await act(async () => { el.dispatchEvent(new dom.window.MouseEvent('mousedown', { bubbles: true })); });
			await act(async () => { el.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
			await act(async () => { await sleep(25); });
		};
		const key52 = async (k, opts = {}) => {
			const ta = rootEl.querySelector('.dr-ww-edit');
			ta?.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...opts }));
			await act(async () => { await sleep(25); });
		};
		const blankAt = (n) => rootEl.querySelectorAll('.dr-ww-blank')[n];

		// (1) fresh note: click the pad → Enter stack → unwind → type → save
		files.set('/tmp/journey52.md', { status: 200, body: '' });
		await act(async () => { root.render(React.createElement(Panel, { key: 'j52' })); });
		await typeIntoPath('/tmp/journey52.md');
		await act(async () => { await sleep(80); });
		await act(async () => { btnByTitle('panel.editDocument').dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
		await act(async () => { await sleep(30); });
		// v1.0.88: the fresh note opens with its first line already active and focused — no pad tap
		check('journey: a fresh note opens ready to type (line 1 active and focused)', !!rootEl.querySelector('.dr-ww-edit') && document.activeElement === rootEl.querySelector('.dr-ww-edit') && !rootEl.querySelector('.dr-ww-empty'), String(document.activeElement?.className));
		for (let n = 0; n < 4; n++) await key52('Enter');
		check('journey: four Enters stack five visible lines (4 blanks + active)', rootEl.querySelectorAll('.dr-ww-blank').length === 4 && !!rootEl.querySelector('.dr-ww-edit'), `blanks=${rootEl.querySelectorAll('.dr-ww-blank').length}`);
		for (let n = 0; n < 4; n++) await key52('Backspace');
		const ta52 = rootEl.querySelector('.dr-ww-edit');
		check('journey: four Backspaces unwind the stack', ta52 && ta52.value === '', JSON.stringify(ta52 && ta52.value));
		const live52 = rootEl.querySelector('.dr-ww-edit');
		await act(async () => { setV52.call(live52, '第一行'); live52.dispatchEvent(new dom.window.Event('input', { bubbles: true })); });
		await act(async () => { await sleep(20); });
		await key52('Enter');
		const second52 = rootEl.querySelector('.dr-ww-edit');
		await act(async () => { setV52.call(second52, '第二行'); second52.dispatchEvent(new dom.window.Event('input', { bubbles: true })); });
		await act(async () => { await sleep(20); });
		await save52();
		check('journey: two lines saved', saved52?.content === '第一行\n第二行', JSON.stringify(saved52 && saved52.content));

		// (2) hop blank rows and back — the caret must survive the round trip
		await key52('Enter');
		await key52('Enter');
		await key52('Enter');
		await tap52(blankAt(1));
		const hopA = rootEl.querySelector('.dr-ww-edit');
		check('journey: blank row activates on click', hopA && hopA.value === '', 'no editor');
		await tap52(blankAt(rootEl.querySelectorAll('.dr-ww-blank').length - 1));
		await tap52(blankAt(0));
		check('journey: round-trip hop keeps focus', dom.window.document.activeElement === rootEl.querySelector('.dr-ww-edit'), 'focus lost');

		// (3) ↑/↓ walks lines (text ↔ blank)
		await key52('ArrowUp'); // blank → blank or text
		if ((rootEl.querySelector('.dr-ww-edit')?.value ?? '') === '') await key52('ArrowUp');
		check('journey: ↑ walks onto a text line', ['第一行', '第二行'].includes(rootEl.querySelector('.dr-ww-edit')?.value ?? ''), rootEl.querySelector('.dr-ww-edit')?.value);
		await key52('ArrowDown');
		check('journey: ↓ returns to the blank', (rootEl.querySelector('.dr-ww-edit')?.value ?? 'x') === '', 'not blank');

		// (4) refocus: blur then click the active row's container
		const host52 = rootEl.querySelector('.dr-ww-para-active');
		await act(async () => { rootEl.querySelector('.dr-ww-edit')?.blur?.(); });
		await tap52(host52);
		check('journey: clicking the active row refocuses', dom.window.document.activeElement === rootEl.querySelector('.dr-ww-edit'), 'focus lost');

		// (5) soft select-all → copy → exit → select-all again → delete → undo
		const nav52 = dom.window.navigator;
		const copied52 = [];
		nav52.clipboard = { writeText: async (x) => { copied52.push(x); } };
		const textRow52 = [...rootEl.querySelectorAll('.dr-ww [data-ww-unit]')].find((el) => (el.textContent ?? '').includes('第二行'));
		await tap52(textRow52); // soft select-all starts from a TEXT unit
		await act(async () => { const a = rootEl.querySelector('.dr-ww-edit'); a.setSelectionRange(0, a.value.length); a.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'a', metaKey: true, bubbles: true, cancelable: true })); });
		await act(async () => { await sleep(20); });
		await act(async () => { dom.window.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'c', metaKey: true, bubbles: true, cancelable: true })); });
		await act(async () => { await sleep(20); });
		check('journey: soft select-all copies the whole document', copied52[0] === '第一行\n第二行\n\n\n', JSON.stringify(copied52[0]));
		await tap52(rootEl.querySelector('.dr-ww')); // exit soft mode (click the article body)
		check('journey: click exits soft select-all', !rootEl.querySelector('.dr-ww-selecting'), 'tint remains');
		await tap52(textRow52); // back on a text unit for the second staging
		await act(async () => { await sleep(850); }); // break the 800ms undo aggregation: delete-all must be its own undo step
		await act(async () => { const a = rootEl.querySelector('.dr-ww-edit'); a.setSelectionRange(0, a.value.length); a.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'a', metaKey: true, bubbles: true, cancelable: true })); });
		await act(async () => { await sleep(20); });
		await act(async () => { dom.window.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Backspace', bubbles: true, cancelable: true })); });
		await act(async () => { await sleep(30); });
		const afterDel = rootEl.querySelector('.dr-ww-edit');
		check('journey: delete-all empties and caret lands on line 1', afterDel && afterDel.value === '' && dom.window.document.activeElement === afterDel, 'caret missing');
		await act(async () => { dom.window.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'z', metaKey: true, bubbles: true, cancelable: true })); });
		await act(async () => { await sleep(30); });
		await save52();
		check('journey: undo restores the document', saved52?.content === '第一行\n第二行\n\n\n', JSON.stringify(saved52 && saved52.content));
		nav52.clipboard = undefined;

		// (6) exit edit → preview shows the saved text
		dom.window.confirm = () => true;
		await act(async () => { btnByTitle('panel.exitEdit').dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
		await act(async () => { await sleep(80); });
		const prev52 = (rootEl.querySelector('.dr-md')?.textContent ?? '');
		check('journey: preview shows the saved text', prev52.includes('第一行') && prev52.includes('第二行'), JSON.stringify(prev52.slice(0, 30)));
		routeHandlers.delete('/save');
		files.delete('/tmp/journey52.md');
		localStorage.setItem('dsh-doc-reader:settings', JSON.stringify({ mdWysiwyg: false }));
	}


// ---------- 53. v1.0.47 audit fixes: CRLF normalization ----------
{
	await act(async () => { root.render(React.createElement('div')); });
	localStorage.removeItem('dsh-doc-reader:session');
	for (const k of Object.keys(localStorage)) if (k.startsWith('dsh-doc-reader:draft:')) localStorage.removeItem(k);
	localStorage.setItem('dsh-doc-reader:settings', JSON.stringify({ mdWysiwyg: true }));
	let saved53 = null;
	routeHandlers.set('/save', async (url, opts) => { saved53 = JSON.parse(opts.body); return respond(200, JSON.stringify({ ok: true })); });
	files.set('/tmp/crlf53.md', { status: 200, body: '甲\r\n\r\n乙\r\n' });
	await act(async () => { root.render(React.createElement(Panel, { key: 'crlf53' })); });
	await typeIntoPath('/tmp/crlf53.md');
	await act(async () => { await sleep(80); });
	await act(async () => { btnByTitle('panel.editDocument').dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
	await act(async () => { await sleep(30); });
	const row53 = rootEl.querySelector('.dr-ww [data-ww-unit]');
	await act(async () => { row53.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
	await act(async () => { await sleep(20); });
	const ta53 = rootEl.querySelector('.dr-ww-edit');
	check('crlf: unit text is LF-normalized (no \\r drift)', ta53 && !ta53.value.includes('\r'), JSON.stringify(ta53?.value));
	const setV53 = Object.getOwnPropertyDescriptor(dom.window.HTMLTextAreaElement.prototype, 'value').set;
	await act(async () => { setV53.call(ta53, '甲X'); ta53.dispatchEvent(new dom.window.Event('input', { bubbles: true })); });
	await act(async () => { await sleep(20); });
	await act(async () => { btnByTitle('panel.save').dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
	await act(async () => { await sleep(40); });
	check('crlf: editing a CRLF line no longer mangles the document — and keeps its line endings (v1.0.91)', saved53?.content === '甲X\r\n\r\n乙\r\n', JSON.stringify(saved53?.content));
	routeHandlers.delete('/save');
	files.delete('/tmp/crlf53.md');
	localStorage.setItem('dsh-doc-reader:settings', JSON.stringify({ mdWysiwyg: false }));
}

// ---------- 54. v1.0.47 audit fixes: stable ids + softAll×jump ----------
{
	await act(async () => { root.render(React.createElement('div')); });
	localStorage.removeItem('dsh-doc-reader:session');
	for (const k of Object.keys(localStorage)) if (k.startsWith('dsh-doc-reader:draft:')) localStorage.removeItem(k);
	localStorage.setItem('dsh-doc-reader:settings', JSON.stringify({ mdWysiwyg: true }));
	const body54 = Array.from({ length: 60 }, (_, n) => `第${n + 1}行`).join('\n\n') + '\n';
	files.set('/tmp/stable54.md', { status: 200, body: body54 });
	await act(async () => { root.render(React.createElement(Panel, { key: 'stable54' })); });
	await typeIntoPath('/tmp/stable54.md');
	await act(async () => { await sleep(120); });
	await act(async () => { btnByTitle('panel.editDocument').dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
	await act(async () => { await sleep(50); });
	// grab a TAIL row's DOM node, then Enter at the head: with index keys the
	// tail re-mounted (innerHTML re-parsed); with stable ids it must survive
	const tailRow = [...rootEl.querySelectorAll('[data-ww-unit]')].find((el) => (el.textContent ?? '') === '第59行');
	check('stable: tail row present before Enter', !!tailRow);
	const headRow = [...rootEl.querySelectorAll('[data-ww-unit]')].find((el) => (el.textContent ?? '') === '第1行');
	await act(async () => { headRow.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
	await act(async () => { await sleep(20); });
	const ta54 = rootEl.querySelector('.dr-ww-edit');
	ta54.setSelectionRange(ta54.value.length, ta54.value.length);
	await act(async () => { ta54.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })); });
	await act(async () => { await sleep(30); });
	check('stable: an untouched tail row survives Enter with its content', [...rootEl.querySelectorAll('[data-ww-unit]')].some((el) => (el.textContent ?? '') === '第59行'), 'tail row lost');
	// softAll × outline/search jump: the jump exits soft mode and Backspace
	// then edits the unit instead of wiping the document
	const j54 = [...rootEl.querySelectorAll('[data-ww-unit]')].find((el) => (el.textContent ?? '') === '第2行');
	await act(async () => { j54.dispatchEvent(new dom.window.MouseEvent('mousedown', { bubbles: true })); });
	await act(async () => { j54.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
	await act(async () => { await sleep(25); });
	const ta54b = rootEl.querySelector('.dr-ww-edit');
	check('stable: a text unit is active', ta54b && ta54b.value === '第2行', JSON.stringify(ta54b?.value));
	await act(async () => { ta54b.setSelectionRange(0, ta54b.value.length); ta54b.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'a', metaKey: true, bubbles: true, cancelable: true })); });
	await act(async () => { await sleep(20); });
	check('stable: soft select-all engaged', !!rootEl.querySelector('.dr-ww-selecting'), 'no tint');
	// simulate the outline jump: activate a unit via the DOM (mouse path, no keydown)
	const j54b = [...rootEl.querySelectorAll('[data-ww-unit]')].find((el) => (el.textContent ?? '') === '第3行');
	await act(async () => { j54b.dispatchEvent(new dom.window.MouseEvent('mousedown', { bubbles: true })); });
	await act(async () => { j54b.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
	await act(async () => { await sleep(25); });
	const ta54c = rootEl.querySelector('.dr-ww-edit');
	check('stable: a unit is active after the jump', ta54c && ta54c.value === '第3行', JSON.stringify(ta54c?.value));
	// native single-char Backspace does not exist in jsdom; the guarantee under
	// test is that the keystroke EDITS (joins a line) instead of wiping the doc
	await act(async () => { ta54c.setSelectionRange(0, 0); ta54c.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Backspace', bubbles: true, cancelable: true })); });
	await act(async () => { await sleep(25); });
	const after54 = rootEl.querySelectorAll('[data-ww-unit]').length;
	check('stable: Backspace after jump edits the unit (no document wipe)', !!rootEl.querySelector('.dr-ww-edit') && after54 > 3, `rows=${after54}`);
	// ordered-list activation must run the marker-alignment effect (v1.0.48:
	// the canvas measurement returned 0 in the real webview and the item
	// text slid right by the marker width; the DOM mirror replaced it)
	files.set('/tmp/ol54.md', { status: 200, body: '1. 甲\n2. 乙\n3. 丙丁卯午\n' });
	await act(async () => { root.render(React.createElement(Panel, { key: 'ol54' })); });
	await typeIntoPath('/tmp/ol54.md');
	await act(async () => { await sleep(80); });
	await act(async () => { btnByTitle('panel.editDocument').dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
	await act(async () => { await sleep(30); });
	const olLis = [...rootEl.querySelectorAll('li[data-ww-unit]')];
	check('ol: ordered items render as line units', olLis.length === 3, `n=${olLis.length}`);
	// v1.0.51: the click→caret mapping takes caretRangeFromPoint's own
	// container/offset (no canvas, no rects — both are dead in the user's
	// webview, and every click used to fall back to the vertical-ratio
	// estimate). jsdom lacks the API: polyfill it to land mid-content and
	// assert the caret follows the click exactly (the fallback would say 0)
	{
		const tn = olLis[2].querySelector('.dr-ww-run')?.firstChild;
		check('ol: setup — item text node present', !!tn && tn.nodeType === 3, `run=${!!olLis[2].querySelector('.dr-ww-run')}`);
		if (tn) {
			dom.window.Document.prototype.caretRangeFromPoint = function () {
				const r = this.createRange();
				r.setStart(tn, 3);
				r.setEnd(tn, 3);
				r.getClientRects = () => [];
				return r;
			};
		}
	}
	await act(async () => { olLis[2].dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true, clientX: 60, clientY: 10 })); });
	await act(async () => { await sleep(25); });
	delete dom.window.Document.prototype.caretRangeFromPoint;
	const taOL54 = rootEl.querySelector('.dr-ww-edit');
	check('ol: caret lands at the clicked character (native hit-test path)', taOL54 && taOL54.selectionStart === 3, `sel=${taOL54 && taOL54.selectionStart}`);
	// v1.0.50: alignment is structural — the marker is its own fixed-width
	// span (v1.0.48/49 measured its glyph width and the measurement engines
	// returned 0 in the real webview, sliding the text right every time)
	check('ol: activation is structural (marker span, no measured offset)',
		taOL54 && taOL54.value === '丙丁卯午' && rootEl.querySelector('li.dr-ww-item-active .dr-ww-item-marker')?.textContent === '3.' && parseFloat(taOL54.style.marginLeft || '0') === 0,
		`val=${JSON.stringify(taOL54?.value)} mk=${JSON.stringify(rootEl.querySelector('.dr-ww-item-marker')?.textContent)} ml=${JSON.stringify(taOL54?.style.marginLeft)}`);
	check('ol: the measurement probe leaves no stray spans', rootEl.querySelectorAll('span[style*="-9999px"]').length === 0, 'probe leaked');
	// v1.0.50: item-mode gestures speak CONTENT coordinates — typing splices
	// the raw line with the marker prefix; Tab re-indents through commitRaw
	{
		const setValOL = Object.getOwnPropertyDescriptor(dom.window.HTMLTextAreaElement.prototype, 'value').set;
		await act(async () => { setValOL.call(taOL54, '丙内容'); taOL54.dispatchEvent(new dom.window.Event('input', { bubbles: true })); });
		await act(async () => { await sleep(15); });
		check('ol: content edit splices the raw line', (rootEl.querySelector('.dr-ww-edit')?.value ?? '') === '丙内容'
			&& (rootEl.querySelector('.dr-ww')?.textContent ?? '').includes('丙内容'),
			`val=${JSON.stringify(rootEl.querySelector('.dr-ww-edit')?.value)}`);
		await act(async () => { rootEl.querySelector('.dr-ww-edit').dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true })); });
		await act(async () => { await sleep(20); });
		check('ol: Tab indents the item (marker restyles, content column kept)',
			rootEl.querySelector('.dr-ww-item-marker')?.textContent === '1.' && (rootEl.querySelector('.dr-ww-edit')?.value ?? '') === '丙内容',
			`mk=${JSON.stringify(rootEl.querySelector('.dr-ww-item-marker')?.textContent)} val=${JSON.stringify(rootEl.querySelector('.dr-ww-edit')?.value)}`);
	}
	files.delete('/tmp/ol54.md');
	files.delete('/tmp/stable54.md');

	// v1.0.54 (the user's actual repro): a paragraph followed DIRECTLY by
	// "1. x" lines with NO blank line — CommonMark lets that list interrupt
	// the paragraph, so those lines must be ITEM units (marker span + content
	// editor). Before the fix the whole block stayed line-level PARA units and
	// each "N. x" rendered as a one-item mini-list: activating swapped a flat
	// raw-text textarea in (marker as plain text, content column off, caret
	// mapped on rendered text lacking the marker — caret landed after "N.")
	files.set('/tmp/int54.md', { status: 200, body: '1\n2\n3\n1. 8\n2. 8\n3. 8\n' });
	await act(async () => { root.render(React.createElement('div')); }); // scene isolation: drop the previous edit-mode session
	localStorage.removeItem('dsh-doc-reader:session');
	for (const k of Object.keys(localStorage)) if (k.startsWith('dsh-doc-reader:draft:')) localStorage.removeItem(k);
	await act(async () => { root.render(React.createElement(Panel, { key: 'int54' })); });
	await typeIntoPath('/tmp/int54.md');
	await act(async () => { await sleep(80); });
	await act(async () => { btnByTitle('panel.editDocument').dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
	await act(async () => { await sleep(30); });
	{
		const itemLis = [...rootEl.querySelectorAll('li[data-ww-unit]')];
		check('int: fused list lines become item units (3 lis)', itemLis.length === 3, `lis=${itemLis.length}`);
		check('int: digit lines stay paragraph rows', [...rootEl.querySelectorAll('.dr-ww-para-line')].some((el) => (el.textContent ?? '').trim() === '2'),
			`paras=${[...rootEl.querySelectorAll('.dr-ww-para-line')].map((x) => x.textContent.trim()).join('|')}`);
		await act(async () => { itemLis[2].dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
		await act(async () => { await sleep(25); });
		const taInt = rootEl.querySelector('.dr-ww-edit');
		check('int: fused item activates with marker span + content only',
			taInt && taInt.value === '8' && rootEl.querySelector('.dr-ww-item-marker')?.textContent === '3.',
			`val=${JSON.stringify(taInt?.value)} mk=${JSON.stringify(rootEl.querySelector('.dr-ww-item-marker')?.textContent)}`);
	}
	files.delete('/tmp/int54.md');
	// a "2. x" line after a paragraph CANNOT interrupt (CommonMark: only 1):
	// it stays paragraph text — the per-line render must not turn it into a
	// one-item mini-list whose text diverges from the source line
	files.set('/tmp/int54b.md', { status: 200, body: 'para\n2. x\n' });
	await act(async () => { root.render(React.createElement('div')); });
	localStorage.removeItem('dsh-doc-reader:session');
	for (const k of Object.keys(localStorage)) if (k.startsWith('dsh-doc-reader:draft:')) localStorage.removeItem(k);
	await act(async () => { root.render(React.createElement(Panel, { key: 'int54b' })); });
	await typeIntoPath('/tmp/int54b.md');
	await act(async () => { await sleep(80); });
	await act(async () => { btnByTitle('panel.editDocument').dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
	await act(async () => { await sleep(30); });
	// the harness mocks render as per-line <p>…</p> (escape kept); the REAL
	// markdown-it strips the backslash escape to "2. x" — both count as pass,
	// the point under test is "no one-item mini-list"
	check('int: non-interrupting "2. x" renders as paragraph text (no mini-list)',
		rootEl.querySelectorAll('.dr-ww ol, .dr-ww ul').length === 0 && [...rootEl.querySelectorAll('.dr-ww-para-line')].some((el) => {
			const t = el.textContent ?? '';
			return t.includes('2. x') || t.includes('2\\. x');
		}),
		`lists=${rootEl.querySelectorAll('.dr-ww ol, .dr-ww ul').length} paras=${[...rootEl.querySelectorAll('.dr-ww-para-line')].map((x) => x.textContent.trim()).join('|')}`);
	files.delete('/tmp/int54b.md');

	// ---- v1.0.55 regression matrix: the interrupt rule trued against real
	// markdown-it (probe-verified ground truth, see README v1.0.54/55) ----
	const intScene = async (body, keyName) => {
		files.set('/tmp/intx.md', { status: 200, body });
		await act(async () => { root.render(React.createElement('div')); });
		localStorage.removeItem('dsh-doc-reader:session');
		for (const k of Object.keys(localStorage)) if (k.startsWith('dsh-doc-reader:draft:')) localStorage.removeItem(k);
		await act(async () => { root.render(React.createElement(Panel, { key: keyName })); });
		await typeIntoPath('/tmp/intx.md');
		await act(async () => { await sleep(80); });
		await act(async () => { btnByTitle('panel.editDocument').dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
		await act(async () => { await sleep(30); });
	};
	const setValInt = Object.getOwnPropertyDescriptor(dom.window.HTMLTextAreaElement.prototype, 'value').set;
	const olN = () => rootEl.querySelectorAll('.dr-ww ol li[data-ww-unit]').length;
	const ulN = () => rootEl.querySelectorAll('.dr-ww ul li[data-ww-unit]').length;
	await intScene('para\n- x\n- y', 'int-bullet');
	check('int: non-empty bullet interrupts the paragraph', ulN() === 2, `uls=${ulN()}`);
	await intScene('para\n1) x', 'int-paren');
	check('int: "1)" paren form interrupts', olN() === 1, `ols=${olN()}`);
	await intScene('para\n1.\n2.', 'int-empty1');
	check('int: EMPTY "1." does NOT interrupt (stays paragraph)', olN() === 0 && ulN() === 0, `ol=${olN()} ul=${ulN()}`);
	await intScene('para\n1. \nnext', 'int-empty1sp');
	check('int: "1. " with no content does NOT interrupt', olN() === 0 && ulN() === 0, `ol=${olN()}`);
	await intScene('para\n1.\tnext', 'int-tab');
	check('int: tab separator counts as content (interrupts)', olN() === 1, `ol=${olN()}`);
	await intScene('a\n1. b\nc\n1. d', 'int-multi');
	check('int: lazy continuation rides the item, next "1." is a new item', olN() === 2, `ols=${olN()}`);
	await intScene('para\n1. x', 'int-eof');
	check('int: interrupt at EOF (no trailing newline)', olN() === 1, `ol=${olN()}`);
	await intScene('# h\n1. x', 'int-struct');
	check('int: a heading followed by a list with no blank line — the heading stays one whole unit AND the list keeps its item (v1.0.113: both used to glue into one raw block that a click swapped in whole, a reader\'s screenshot)', rootEl.querySelectorAll('li[data-ww-unit]').length === 1 && !!rootEl.querySelector('article.dr-ww h1') && !rootEl.querySelector('article.dr-ww textarea'), `lis=${rootEl.querySelectorAll('li[data-ww-unit]').length} h1=${!!rootEl.querySelector('article.dr-ww h1')}`);

	// ---- gestures through the fused-item path ----
	await intScene('1\n1. 8\n2. 8\n3. 8\n', 'int-gest');
	const gli = [...rootEl.querySelectorAll('li[data-ww-unit]')];
	check('int-g: fused file gives 3 item units', gli.length === 3, `lis=${gli.length}`);
	await act(async () => { gli[1].dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
	await act(async () => { await sleep(25); });
	let gta = rootEl.querySelector('.dr-ww-edit');
	check('int-g: item activates with content', !!gta && gta.value === '8' && rootEl.querySelector('.dr-ww-item-marker')?.textContent === '2.',
		`val=${JSON.stringify(gta?.value)} mk=${JSON.stringify(rootEl.querySelector('.dr-ww-item-marker')?.textContent)}`);
	await act(async () => { gta.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: '8', metaKey: true, shiftKey: true, bubbles: true, cancelable: true })); });
	await act(async () => { await sleep(20); });
	check('int-g: ⌘⇧8 turns the ordered item into a bullet (content column kept)',
		rootEl.querySelector('.dr-ww-item-marker')?.textContent === '-' && rootEl.querySelector('.dr-ww-edit')?.value === '8',
		`mk=${JSON.stringify(rootEl.querySelector('.dr-ww-item-marker')?.textContent)} val=${JSON.stringify(rootEl.querySelector('.dr-ww-edit')?.value)}`);
	gta = rootEl.querySelector('.dr-ww-edit');
	await act(async () => { gta.setSelectionRange(0, 0); gta.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Backspace', bubbles: true, cancelable: true })); });
	await act(async () => { await sleep(20); });
	check('int-g: Backspace at content start strips the marker (no crash, editor alive)',
		!!rootEl.querySelector('.dr-ww-edit') && (rootEl.querySelector('.dr-ww')?.textContent ?? '').includes('8'),
		`editor=${!!rootEl.querySelector('.dr-ww-edit')}`);
	await intScene('1\n1. 8\n2. 8\n3. 8\n', 'int-enter');
	const eli = [...rootEl.querySelectorAll('li[data-ww-unit]')];
	await act(async () => { eli[1].dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
	await act(async () => { await sleep(25); });
	const eta = rootEl.querySelector('.dr-ww-edit');
	await act(async () => { eta.setSelectionRange(1, 1); eta.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })); });
	await act(async () => { await sleep(25); });
	check('int-g: Enter in a fused item splits with the next marker',
		rootEl.querySelector('.dr-ww-edit')?.value === '' && rootEl.querySelector('.dr-ww-item-marker')?.textContent === '3.',
		`val=${JSON.stringify(rootEl.querySelector('.dr-ww-edit')?.value)} mk=${JSON.stringify(rootEl.querySelector('.dr-ww-item-marker')?.textContent)}`);
	check('int-g: the split renumbers the tail (4 lis)', rootEl.querySelectorAll('.dr-ww ol li').length === 4, `lis=${rootEl.querySelectorAll('.dr-ww ol li').length}`);
	const mkSpan = rootEl.querySelector('.dr-ww-item-marker');
	await act(async () => { mkSpan?.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
	await act(async () => { await sleep(20); });
	check('int-g: click on the marker span keeps the editor mounted', !!rootEl.querySelector('.dr-ww-edit'), 'editor lost');
	await intScene('1\n1. 8\n2. 8\n', 'int-undo');
	const uli = [...rootEl.querySelectorAll('li[data-ww-unit]')];
	await act(async () => { uli[0].dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
	await act(async () => { await sleep(25); });
	const uta = rootEl.querySelector('.dr-ww-edit');
	await act(async () => { setValInt.call(uta, '8X'); uta.dispatchEvent(new dom.window.Event('input', { bubbles: true })); });
	await act(async () => { await sleep(20); });
	check('int-g: typing splices the raw with the marker prefix', (rootEl.querySelector('.dr-ww')?.textContent ?? '').includes('8X'), 'draft lost the edit');
	await act(async () => { rootEl.querySelector('.dr-ww-edit').dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'z', metaKey: true, bubbles: true, cancelable: true })); });
	await act(async () => { await sleep(20); });
	check('int-g: undo reverts the content edit', (rootEl.querySelector('.dr-ww-edit')?.value ?? '').includes('8') && !(rootEl.querySelector('.dr-ww')?.textContent ?? '').includes('8X'),
		`val=${JSON.stringify(rootEl.querySelector('.dr-ww-edit')?.value)}`);
	// v1.0.56 (audit P1-1): Enter on an item's CONTINUATION line is a soft
	// break inside the item, not a new sibling marker
	await intScene('- first point\n  wrapped text\n', 'int-cont');
	const cli = [...rootEl.querySelectorAll('li[data-ww-unit]')];
	check('int: continuation item renders one li', cli.length === 1, `lis=${cli.length}`);
	// v1.0.72: a multi-line item is ONE ROW PER SOURCE LINE and only the caret's line is
	// the textarea. (v1.0.71: one raw textarea over the whole item — the pill covered the
	// continuation line and the line's leading indent pushed its text to the right.)
	const contRows = [...(cli[0]?.querySelectorAll(':scope > [data-ww-line]') ?? [])];
	check('int: continuation item renders one row per source line', contRows.length === 2 && contRows[1]?.textContent.trim() === 'wrapped text' && !cli[0].querySelector('textarea'), `rows=${contRows.map((r) => JSON.stringify(r.textContent)).join('|')}`);
	const clickRowInt = async (el) => { if (!el) return false; await act(async () => { el.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true, cancelable: true })); }); await act(async () => { await sleep(25); }); return true; };
	await clickRowInt(contRows[1]); // the continuation line itself
	const cta = rootEl.querySelector('.dr-ww-edit');
	check('int: the continuation line edits alone — no marker, no leading indent in its textarea', !!cta && cta.value === 'wrapped text', `val=${JSON.stringify(cta && cta.value)}`);
	check('int: only the clicked line hosts the editor — the item line stays rendered', !!cta && rootEl.querySelectorAll('textarea.dr-ww-edit').length === 1 && !!cta.closest('[data-ww-line="1"]') && !rootEl.querySelector('li[data-ww-unit] [data-ww-line="0"] textarea') && (rootEl.querySelector('li[data-ww-unit] [data-ww-line="0"]')?.textContent ?? '').includes('first point'), `rows=${[...rootEl.querySelectorAll('li[data-ww-unit] > [data-ww-line]')].map((r) => `${r.className}=${JSON.stringify(r.textContent)}`).join('|')}`);
	await act(async () => { cta.setSelectionRange(3, 3); });
	await act(async () => { cta.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })); });
	await act(async () => { await sleep(25); });
	// v1.0.72: the soft break lands the editor on the NEW line ("pped text" at column 0)
	const cta2 = rootEl.querySelector('.dr-ww-edit');
	check('int: Enter on a continuation line soft-breaks (no rogue marker)',
	rootEl.querySelectorAll('.dr-ww ol li, .dr-ww ul li').length === 1 && !!cta2 && cta2.value === 'pped text' && cta2.selectionStart === 0 && cta2.closest('[data-ww-line]')?.dataset.wwLine === '2',
	`lis=${rootEl.querySelectorAll('.dr-ww ol li, .dr-ww ul li').length} val=${JSON.stringify(cta2?.value)} line=${cta2?.closest('[data-ww-line]')?.dataset.wwLine}`);
	// v1.0.56 (audit P2-1): a spaced thematic break does NOT interrupt
	await intScene('para\n- - -\n', 'int-hr');
	check('int: spaced thematic break stays paragraph text (no list)', rootEl.querySelectorAll('li[data-ww-unit]').length === 0,
		`lis=${rootEl.querySelectorAll('li[data-ww-unit]').length}`);
	// v1.0.56 (audit P1-2): rendered-selection Delete splices at marker-aware
	// offsets — cross-item drag-select + Delete removes exactly the selection
	await intScene('- alpha beta\n- gamma delta\n', 'int-sel');
	{
		const sLis = [...rootEl.querySelectorAll('li[data-ww-unit]')];
		const n1 = sLis[0].querySelector('.dr-ww-run')?.firstChild;
		const n2 = sLis[1].querySelector('.dr-ww-run')?.firstChild;
		check('int: setup — selection source nodes present', !!n1 && !!n2, `n1=${!!n1} n2=${!!n2}`);
		if (n1 && n2) {
			// jsdom has no hit-test API: polyfill it — first call (the
			// selection START boundary) lands at n1[0], later calls at n2[0]
			let hitCall = 0;
			dom.window.Document.prototype.caretRangeFromPoint = function () {
				const target = hitCall++ === 0 ? [n1, 0] : [n2, 0];
				const r = this.createRange();
				r.setStart(target[0], target[1]);
				r.setEnd(target[0], target[1]);
				r.getClientRects = () => [{ left: 10, top: 10, height: 20 }];
				return r;
			};
			try { dom.window.document.activeElement?.blur?.(); } catch { /* jsdom */ }
			// jsdom Ranges report no rects — the boundary midpoints come from
			// sel.getRangeAt(0).getClientRects(); stub it for the duration
			const origGCR = dom.window.Range.prototype.getClientRects;
			dom.window.Range.prototype.getClientRects = function () { return [{ left: 10, top: 10, height: 20 }]; };
			dom.window.getSelection().setBaseAndExtent(n1, 0, n2, 0); // select "alpha beta" up to gamma's start
			await act(async () => { dom.window.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Delete', bubbles: true, cancelable: true })); });
			await act(async () => { await sleep(30); });
			dom.window.Range.prototype.getClientRects = origGCR;
			delete dom.window.Document.prototype.caretRangeFromPoint;
			// the unit at the deletion point re-ACTIVATES: read the content from
			// its editor (the active li's textContent includes the marker span)
			const linesNow = [...rootEl.querySelectorAll('li[data-ww-unit]')].map((li) => {
				const ta = li.querySelector('textarea');
				return ta ? ta.value : (li.querySelector('.dr-ww-line')?.textContent ?? '').trim();
			});
			check('int: cross-item Delete removes exactly the selection (marker kept)',
				linesNow.length === 1 && linesNow[0] === 'gamma delta' && rootEl.querySelector('.dr-ww-item-marker')?.textContent === '-',
				`lines=${linesNow.join('|')} mk=${JSON.stringify(rootEl.querySelector('.dr-ww-item-marker')?.textContent)}`);
		}
	}
	files.delete('/tmp/intx.md');
	localStorage.setItem('dsh-doc-reader:settings', JSON.stringify({ mdWysiwyg: false }));
}

// ---------- 54. v1.0.57 regression: blank lines next to NON-para units are deletable ----------
// User report 2026-11-21: a blank line inside a loose list (or after a quote
// row) parked the caret on a virtual unit whose Backspace was a silent no-op
// — joinFrom's structural guard refused any neighbor that was not a para,
// even though an EMPTY side glues no text anywhere and the join only removes
// the blank line's newline.
{
	await act(async () => { root.render(React.createElement('div')); });
	localStorage.removeItem('dsh-doc-reader:session');
	for (const k of Object.keys(localStorage)) if (k.startsWith('dsh-doc-reader:draft:')) localStorage.removeItem(k);
	localStorage.setItem('dsh-doc-reader:settings', JSON.stringify({ mdWysiwyg: true }));
	let saved54 = null;
	routeHandlers.set('/save', async (url, opts) => { saved54 = JSON.parse(opts.body); return respond(200, JSON.stringify({ ok: true })); });
	const scene54 = async (keyName, body) => {
		saved54 = null;
		files.set('/tmp/blank57.md', { status: 200, body });
		await act(async () => { root.render(React.createElement('div')); });
		localStorage.removeItem('dsh-doc-reader:session');
		for (const k of Object.keys(localStorage)) if (k.startsWith('dsh-doc-reader:draft:')) localStorage.removeItem(k);
		await act(async () => { root.render(React.createElement(Panel, { key: keyName })); });
		await typeIntoPath('/tmp/blank57.md');
		await act(async () => { await sleep(80); });
		await act(async () => { btnByTitle('panel.editDocument').dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
		await act(async () => { await sleep(30); });
	};
	const keyOnEdit = async (k) => {
		const t = rootEl.querySelector('.dr-ww-edit');
		t.setSelectionRange(0, 0);
		await act(async () => { t.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true })); });
		await act(async () => { await sleep(25); });
	};
	const saveNow = async () => {
		await act(async () => { btnByTitle('panel.save').dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
		await act(async () => { await sleep(30); });
	};
	const DOC54 = 'para\n\n1. a\n2. b\n   1. x\n   2. y\n\n3. c';
	// 1) blank INSIDE a loose list: ↑ from the last item parks on it, Backspace eats it
	await scene54('blank57-a', DOC54);
	const lastItem = [...rootEl.querySelectorAll('.dr-ww [data-ww-unit]')].pop();
	await act(async () => { lastItem.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
	await act(async () => { await sleep(25); });
	await keyOnEdit('ArrowUp');
	const ta54 = rootEl.querySelector('.dr-ww-edit');
	check('blank57: ArrowUp parks the caret on the in-list blank (virtual)', !!ta54 && ta54.value === '', JSON.stringify(ta54 && ta54.value));
	await keyOnEdit('Backspace');
	await saveNow();
	check('blank57: Backspace on the in-list blank deletes exactly that line', saved54?.content === 'para\n\n1. a\n2. b\n   1. x\n   2. y\n3. c', `saved=${JSON.stringify(saved54 && saved54.content)}`);
	check('blank57: caret lands on the previous item', /y/.test(rootEl.querySelector('.dr-ww-edit')?.value ?? 'x'), JSON.stringify(rootEl.querySelector('.dr-ww-edit')?.value));
	// 2) Delete (forward) is symmetric: caret lands on the next item
	await scene54('blank57-b', DOC54);
	const lastItemB = [...rootEl.querySelectorAll('.dr-ww [data-ww-unit]')].pop();
	await act(async () => { lastItemB.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
	await act(async () => { await sleep(25); });
	await keyOnEdit('ArrowUp');
	await keyOnEdit('Delete');
	await saveNow();
	check('blank57: Delete on the in-list blank deletes exactly that line', saved54?.content === 'para\n\n1. a\n2. b\n   1. x\n   2. y\n3. c', `saved=${JSON.stringify(saved54 && saved54.content)}`);
	check('blank57: caret lands on the next item', /c/.test(rootEl.querySelector('.dr-ww-edit')?.value ?? 'x'), JSON.stringify(rootEl.querySelector('.dr-ww-edit')?.value));
	// 3) blank after a quote row (row neighbor) — same refusal class
	await scene54('blank57-c', '> quoted\n\nafter');
	const blanks54 = rootEl.querySelectorAll('.dr-ww-blank');
	check('blank57: gap blank after the quote renders', blanks54.length === 1, `n=${blanks54.length}`);
	await act(async () => { blanks54[0].dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
	await act(async () => { await sleep(25); });
	await keyOnEdit('Backspace');
	await saveNow();
	check('blank57: Backspace on the blank after a quote row deletes it', saved54?.content === '> quoted\nafter', `saved=${JSON.stringify(saved54 && saved54.content)}`);
	// 4) gap blank between a paragraph and a list (worked before; regression guard)
	await scene54('blank57-d', DOC54);
	const blanksD = rootEl.querySelectorAll('.dr-ww-blank');
	await act(async () => { blanksD[0].dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
	await act(async () => { await sleep(25); });
	await keyOnEdit('Backspace');
	await saveNow();
	check('blank57: gap blank before the list still deletable (para neighbor)', saved54?.content === 'para\n1. a\n2. b\n   1. x\n   2. y\n\n3. c', `saved=${JSON.stringify(saved54 && saved54.content)}`);
	// 5) non-empty para gluing onto an item line is STILL refused (guard kept):
	// 'text' after '1. item' + one blank — joining would turn the paragraph
	// into a lazy item continuation, so Backspace at its start must no-op
	await scene54('blank57-e', '1. item\n\ntext');
	const lastE = [...rootEl.querySelectorAll('.dr-ww [data-ww-unit]')].pop();
	await act(async () => { lastE.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
	await act(async () => { await sleep(25); });
	check('blank57: the paragraph after the item activates', (rootEl.querySelector('.dr-ww-edit')?.value ?? '') === 'text', JSON.stringify(rootEl.querySelector('.dr-ww-edit')?.value));
	await keyOnEdit('Backspace');
	await saveNow();
	check('blank57: Backspace at a para start after an item still refuses (no gluing)', saved54 === null || saved54?.content === '1. item\n\ntext', `saved=${JSON.stringify(saved54 && saved54.content)}`);
	routeHandlers.delete('/save');
	files.delete('/tmp/blank57.md');
	localStorage.setItem('dsh-doc-reader:settings', JSON.stringify({ mdWysiwyg: false }));
}

// ---------- 55. v1.0.58 composer-lists alignment: numbering continuity + shortcut parity ----------
{
	await act(async () => { root.render(React.createElement('div')); });
	localStorage.removeItem('dsh-doc-reader:session');
	for (const k of Object.keys(localStorage)) if (k.startsWith('dsh-doc-reader:draft:')) localStorage.removeItem(k);
	localStorage.setItem('dsh-doc-reader:settings', JSON.stringify({ mdWysiwyg: true }));
	let saved55 = null;
	routeHandlers.set('/save', async (url, opts) => { saved55 = JSON.parse(opts.body); return respond(200, JSON.stringify({ ok: true })); });
	const scene55 = async (keyName, body) => {
		saved55 = null;
		files.set('/tmp/al58.md', { status: 200, body });
		await act(async () => { root.render(React.createElement('div')); });
		localStorage.removeItem('dsh-doc-reader:session');
		for (const k of Object.keys(localStorage)) if (k.startsWith('dsh-doc-reader:draft:')) localStorage.removeItem(k);
		await act(async () => { root.render(React.createElement(Panel, { key: keyName })); });
		await typeIntoPath('/tmp/al58.md');
		await act(async () => { await sleep(80); });
		await act(async () => { btnByTitle('panel.editDocument').dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
		await act(async () => { await sleep(30); });
	};
	const lis55 = () => [...rootEl.querySelectorAll('li[data-ww-unit]')];
	const keyOn55 = async (k, opts = {}) => {
		const t = rootEl.querySelector('.dr-ww-edit');
		await act(async () => { t.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...opts })); });
		await act(async () => { await sleep(25); });
	};
	const saveNow55 = async () => {
		await act(async () => { btnByTitle('panel.save').dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
		await act(async () => { await sleep(30); });
	};

	// 1) Tab on a middle item: it nests AND the following sibling renumbers,
	//    the active marker span draws the NESTED number (source = CSS)
	await scene55('al58-tab', '1. a\n2. b\n3. c\n');
	await act(async () => { lis55()[1].dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
	await act(async () => { await sleep(25); });
	await keyOn55('Tab');
	await saveNow55();
	check('al58: Tab renumbers the following sibling (whole-doc commit)', saved55?.content === '1. a\n    1. b\n2. c\n', `saved=${JSON.stringify(saved55 && saved55.content)}`);
	check('al58: active marker span shows the nested number', rootEl.querySelector('.dr-ww-item-marker')?.textContent === '1.', JSON.stringify(rootEl.querySelector('.dr-ww-item-marker')?.textContent));
	check('al58: 4-space child is an item unit (relative nesting)', lis55().length === 3 && rootEl.querySelectorAll('.dr-ww ol').length === 2, `lis=${lis55().length} ols=${rootEl.querySelectorAll('.dr-ww ol').length}`);

	// 2) Backspace on a nested item promotes it CONTINUING the parent counter
	//    (composer promotePlan; the old single-line force restarted at 1)
	await scene55('al58-promote', '1. a\n    1. b\n    2. c\n');
	await act(async () => { lis55()[2].dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
	await act(async () => { await sleep(25); });
	await keyOn55('Backspace');
	await saveNow55();
	check('al58: promote continues the parent counter', saved55?.content === '1. a\n    1. b\n2. c\n', `saved=${JSON.stringify(saved55 && saved55.content)}`);
	const taP = rootEl.querySelector('.dr-ww-edit');
	check('al58: caret sits at the promoted content start', !!taP && taP.value === 'c' && taP.selectionStart === 0, `val=${JSON.stringify(taP && taP.value)} sel=${taP && taP.selectionStart}`);

	// 3) Backspace strips a level-1 marker: the line becomes a lazy
	//    continuation and the tail renumbers THROUGH it
	await scene55('al58-strip', '1. a\n2. b\n3. c\n');
	await act(async () => { lis55()[1].dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
	await act(async () => { await sleep(25); });
	await keyOn55('Backspace');
	await saveNow55();
	check('al58: strip marker keeps the list counting through the continuation', saved55?.content === '1. a\nb\n2. c\n', `saved=${JSON.stringify(saved55 && saved55.content)}`);

	// 4) Backspace on an EMPTY item clears it to a BLANK line (v1.0.69 Typora
	//    parity); a second Backspace eats the blank and renumbers the tail
	await scene55('al58-empty', '1. a\n2. \n3. c\n');
	await act(async () => { lis55()[1].dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
	await act(async () => { await sleep(25); });
	await keyOn55('Backspace');
	await saveNow55();
	check('al58: empty item blanks in one Backspace (the line survives, loose list keeps counting)', saved55?.content === '1. a\n\n2. c\n', `saved=${JSON.stringify(saved55 && saved55.content)}`);
	const taE = rootEl.querySelector('.dr-ww-edit');
	check('al58: caret parks on the new blank', !!taE && taE.value === '', `val=${JSON.stringify(taE && taE.value)}`);
	await keyOn55('Backspace'); // on the blank: the empty-unit join eats the line
	await saveNow55();
	check('al58: second Backspace removes the line and renumbers the tail', saved55?.content === '1. a\n2. c\n', `saved=${JSON.stringify(saved55 && saved55.content)}`);
	const taE2 = rootEl.querySelector('.dr-ww-edit');
	check('al58: caret joins the previous item end', !!taE2 && taE2.value === 'a' && taE2.selectionStart === 1, `val=${JSON.stringify(taE2 && taE2.value)} sel=${taE2 && taE2.selectionStart}`);

	// 5) Enter on an empty item exits; the loose-list tail renumbers across
	//    the blank (the reader keeps counting — markdown semantics)
	await scene55('al58-exit', '1. a\n2. \n3. c\n');
	await act(async () => { lis55()[1].dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
	await act(async () => { await sleep(25); });
	await keyOn55('Enter');
	await saveNow55();
	check('al58: exit renumbers the tail across the loose blank', saved55?.content === '1. a\n\n2. c\n', `saved=${JSON.stringify(saved55 && saved55.content)}`);

	// 6) ←/→ at a unit's horizontal edges hop to the neighboring source line
	await scene55('al58-hop', '1. a\n2. b\n');
	await act(async () => { lis55()[1].dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
	await act(async () => { await sleep(25); });
	const taH = rootEl.querySelector('.dr-ww-edit');
	await act(async () => { taH.setSelectionRange(0, 0); });
	await keyOn55('ArrowLeft');
	const taH2 = rootEl.querySelector('.dr-ww-edit');
	check('al58: ← at content start hops to the previous line END', !!taH2 && taH2.value === 'a' && taH2.selectionStart === 1, `val=${JSON.stringify(taH2 && taH2.value)} sel=${taH2 && taH2.selectionStart}`);
	await keyOn55('ArrowRight');
	const taH3 = rootEl.querySelector('.dr-ww-edit');
	check('al58: → at content end hops to the next line START', !!taH3 && taH3.value === 'b' && taH3.selectionStart === 0, `val=${JSON.stringify(taH3 && taH3.value)} sel=${taH3 && taH3.selectionStart}`);

	// 7) pasted marker lines renumber (composer after-paste reaction): paste
	//    brings a "4. d" line inside item 2; the whole document converges
	await scene55('al58-paste', '1. a\n2. b\n3. c\n');
	await act(async () => { lis55()[1].dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
	await act(async () => { await sleep(25); });
	const taPa = rootEl.querySelector('.dr-ww-edit');
	await act(async () => { taPa.dispatchEvent(new dom.window.Event('paste', { bubbles: true, cancelable: true })); });
	const setV55 = Object.getOwnPropertyDescriptor(dom.window.HTMLTextAreaElement.prototype, 'value').set;
	await act(async () => { setV55.call(taPa, 'bx\n4. d'); taPa.dispatchEvent(new dom.window.Event('input', { bubbles: true })); });
	await act(async () => { await sleep(60); });
	await saveNow55();
	check('al58: pasted marker lines renumber against the document', saved55?.content === '1. a\n2. bx\n3. d\n4. c\n', `saved=${JSON.stringify(saved55 && saved55.content)}`);

	// 8) v1.0.59 gesture-trail logs: Enter/exit, hop and join each leave a
	// default-visible console trail (the "did nothing" diagnosis channel)
	{
		const trail = [];
		const origLog = console.log;
		console.log = (...a) => { trail.push(a.map(String).join(' ')); };
		try {
			await scene55('al58-log', '1. a\n2. \n3. c\n');
			await act(async () => { lis55()[1].dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
			await act(async () => { await sleep(25); });
			await keyOn55('Enter'); // empty item exit
			await keyOn55('ArrowUp'); // hop onto the loose blank
			await keyOn55('Backspace'); // join eats the blank
		} finally { console.log = origLog; }
		const tags = (re) => trail.some((l) => re.test(l));
		check('al58log: enter + exit trails present', tags(/\[doc-reader\] enter .*item-exit/) && tags(/\[doc-reader\] exit /), trail.filter((l) => l.includes('doc-reader')).slice(0, 4).join(' | '));
		check('al58log: hop + blank trails present', tags(/\[doc-reader\] hop /) && tags(/\[doc-reader\] blank /), trail.filter((l) => l.includes('hop') || l.includes('blank')).join(' | '));
		check('al58log: join trail present with direction', tags(/\[doc-reader\] join .*"dir":-1/), trail.filter((l) => l.includes('join')).join(' | '));
	}
	// 9) v1.0.60: the blank line at the very document start is deletable with
	// Backspace (forward fallback); a non-empty first line still refuses
	{
		await scene55('al58-leadblank', '\n1. a\n2. b\n');
		const blanksLB = rootEl.querySelectorAll('.dr-ww-blank');
		check('al58lb: leading blank renders as a clickable row', blanksLB.length === 1, `n=${blanksLB.length}`);
		await act(async () => { blanksLB[0].dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
		await act(async () => { await sleep(25); });
		await keyOn55('Backspace');
		await saveNow55();
		check('al58lb: Backspace deletes the leading blank (forward fallback)', saved55?.content === '1. a\n2. b\n', `saved=${JSON.stringify(saved55 && saved55.content)}`);
		const taLB = rootEl.querySelector('.dr-ww-edit');
		check('al58lb: caret lands at the (new) first line start', !!taLB && /a/.test(taLB.value) && taLB.selectionStart === 0, `val=${JSON.stringify(taLB && taLB.value)} sel=${taLB && taLB.selectionStart}`);
		// a NON-empty first line keeps the refusal: Backspace at its start must not
		// glue it onto anything (there is nothing before it either)
		await scene55('al58-leadpara', 'para text\nsecond\n');
		const firstUnit = rootEl.querySelector('.dr-ww [data-ww-unit]');
		await act(async () => { firstUnit.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
		await act(async () => { await sleep(25); });
		await keyOn55('Backspace');
		await saveNow55();
		check('al58lb: non-empty first line still refuses Backspace at start', saved55 === null || saved55?.content === 'para text\nsecond\n', `saved=${JSON.stringify(saved55 && saved55.content)}`);
	}
	// 10) v1.0.61 trails: Tab level changes, two-stage ⌘A and the nav
	// observers (End/⌘→/⌘↑/⌘↓) each leave a trace
	{
		const trail2 = [];
		const origLog2 = console.log;
		console.log = (...a) => { trail2.push(a.map(String).join(' ')); };
		try {
			await scene55('al58-nav', '1. a\n2. b\n');
			await act(async () => { lis55()[1].dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
			await act(async () => { await sleep(25); });
			await keyOn55('Tab'); // indent — 'tab' + 'split'
			await keyOn55('a', { metaKey: true }); // first ⌘A — 'selall' unit stage
			await keyOn55('End'); // 'nav' line-end observer
		} finally { console.log = origLog2; }
		const has2 = (re) => trail2.some((l) => re.test(l));
		check('al58nav: tab trail fires with mode', has2(/\[doc-reader\] tab .*"mode":"item"/), trail2.filter((l) => l.includes('] tab')).join(' | '));
		check('al58nav: selall unit stage logged', has2(/\[doc-reader\] selall .*"stage":"unit"/), trail2.filter((l) => l.includes('selall')).join(' | '));
		check('al58nav: nav line-end observer logged', has2(/\[doc-reader\] nav .*"to":"line-end"/), trail2.filter((l) => l.includes('] nav')).join(' | '));
	}
	// 11) v1.0.62 log-driven fixes: ↑ wrap under a leading blank, ⌘↑/⌘↓ doc
	// edges, Tab deepening clamped to the valid nesting window
	{
		// (a) ↑ from the first content line beneath a leading blank hops ONTO it
		// (old: lastIndexOf fromIndex clamp wrapped the target onto the caret's own line)
		await scene55('al62-wrap', '\n1. a\n2. b\n');
		await act(async () => { lis55()[0].dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
		await act(async () => { await sleep(25); });
		await keyOn55('ArrowUp');
		const taW = rootEl.querySelector('.dr-ww-edit');
		check('al62: ↑ lands on the leading blank (no wrap-around loop)', !!taW && taW.value === '', JSON.stringify(taW && taW.value));
		// (b) ⌘↓ / ⌘↑ hop to the document edges (were dead keys on line units)
		await scene55('al62-edge', '1. a\n2. b\n');
		await act(async () => { lis55()[0].dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
		await act(async () => { await sleep(25); });
		await act(async () => { const t0 = rootEl.querySelector('.dr-ww-edit'); t0.setSelectionRange(t0.value.length, t0.value.length); });
		await keyOn55('ArrowDown', { metaKey: true }); // caret at unit end → trailing blank
		const taD = rootEl.querySelector('.dr-ww-edit');
		check('al62: ⌘↓ jumps to the LAST TEXT line (doc end)', !!taD && taD.value === 'b' && taD.selectionStart === 1, `val=${JSON.stringify(taD && taD.value)} sel=${taD && taD.selectionStart}`);
		await keyOn55('ArrowUp', { metaKey: true }); // back up: first unit, caret at content start
		const taU = rootEl.querySelector('.dr-ww-edit');
		check('al62: ⌘↑ jumps back to the first line start', !!taU && taU.value === 'a' && taU.selectionStart === 0, `val=${JSON.stringify(taU && taU.value)} sel=${taU && taU.selectionStart}`);
		// (c) Tab deepening clamps to the valid nesting window
		await scene55('al62-tab1', '1. a\n    1. b\n');
		await act(async () => { lis55()[1].dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
		await act(async () => { await sleep(25); });
		await keyOn55('Tab');
		await saveNow55();
		check('al62: Tab on the deepest FIRST child no-ops (would escape unit status)', saved55 === null, `saved=${JSON.stringify(saved55 && saved55.content)}`);
		await scene55('al62-tab2', '1. a\n    1. b\n    2. c\n');
		await act(async () => { lis55()[2].dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
		await act(async () => { await sleep(25); });
		await keyOn55('Tab');
		await saveNow55();
		check('al62: Tab on the SECOND child nests validly at 8 spaces', saved55?.content === '1. a\n    1. b\n        1. c\n', `saved=${JSON.stringify(saved55 && saved55.content)}`);
		await scene55('al62-tab0', '1. a\n2. b\n');
		await act(async () => { lis55()[0].dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
		await act(async () => { await sleep(25); });
		await keyOn55('Tab');
		await saveNow55();
		check('al62: Tab on the FIRST item no-ops (4-space top item would become a code block)', saved55 === null, `saved=${JSON.stringify(saved55 && saved55.content)}`);
	}
	// 12) v1.0.63: activation trails identify the line (unit/offset/text
	// preview) on every activation path, including the same-unit refocus
	{
		const trail3 = [];
		const origLog3 = console.log;
		console.log = (...a) => { trail3.push(a.map(String).join(' ')); };
		try {
			await scene55('al63-act', '1. a\n2. b\n');
			await act(async () => { lis55()[0].dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
			await act(async () => { await sleep(25); });
			await act(async () => { lis55()[0].dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); }); // same unit again
			await act(async () => { await sleep(25); });
		} finally { console.log = origLog3; }
		const has3 = (re) => trail3.some((l) => re.test(l));
		check('al63: activation identifies the line (unit + text preview)', has3(/\[doc-reader\] activate .*"unit":0.*"text":"1\. a"/), trail3.filter((l) => l.includes('] activate')).slice(0, 2).join(' | '));
		check('al63: same-unit refocus leaves a trace', has3(/\[doc-reader\] activate .*"same":true/), trail3.filter((l) => l.includes('same')).join(' | '));
	}
	// 13) v1.0.64 log-driven fixes: ⌘↑/⌘↓ from any caret position, the
	// Enter-exit loop on deep para marker lines (no mangling, caret parked
	// on the blank), Shift+Tab outdent on escaped deep lines
	{
		const DEEP = '1. a\n2. b\n3. c\n\n            1. x\n            2. y\n';
		await scene55('al64-nav', DEEP);
		const deepU = [...rootEl.querySelectorAll('[data-ww-unit]')].find((u) => (u.textContent ?? '').includes('1. x'));
		await act(async () => { deepU.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
		await act(async () => { await sleep(25); });
		const taN = rootEl.querySelector('.dr-ww-edit');
		await act(async () => { taN.setSelectionRange(5, 5); }); // mid-content caret
		await keyOn55('ArrowUp', { metaKey: true });
		const taN2 = rootEl.querySelector('.dr-ww-edit');
		check('al64: ⌘↑ jumps to the first line from a mid-unit caret', !!taN2 && taN2.value === 'a', JSON.stringify(taN2 && taN2.value));
		await keyOn55('ArrowDown', { metaKey: true });
		const taN3 = rootEl.querySelector('.dr-ww-edit');
		check('al64: ⌘↓ jumps to the last text line end', !!taN3 && /y/.test(taN3.value) && taN3.selectionStart === taN3.value.length, `val=${JSON.stringify(taN3 && taN3.value)} sel=${taN3 && taN3.selectionStart}`);
		// Enter-exit on the deep marker lines: no mangled marker runs
		await scene55('al64-loop', DEEP);
		const deepL = [...rootEl.querySelectorAll('[data-ww-unit]')].find((u) => (u.textContent ?? '').includes('1. x'));
		await act(async () => { deepL.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
		await act(async () => { await sleep(25); });
		const taL = rootEl.querySelector('.dr-ww-edit');
		await act(async () => { taL.setSelectionRange(taL.value.length, taL.value.length); });
		for (let n = 0; n < 4; n++) {
			const t = rootEl.querySelector('.dr-ww-edit');
			await act(async () => { t.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })); });
			await act(async () => { await sleep(20); });
		}
		await saveNow55();
		const mangled = (saved55?.content ?? '').split('\n').some((l) => /\d\.\s{2,}\d\./.test(l));
		check('al64: Enter-exit loop leaves no mangled marker runs', saved55 != null && !mangled, `saved=${JSON.stringify(saved55 && saved55.content)}`);
		// Shift+Tab outdents escaped deep marker lines back toward the list
		await scene55('al64-out', DEEP);
		const deepO = [...rootEl.querySelectorAll('[data-ww-unit]')].find((u) => (u.textContent ?? '').includes('1. x'));
		await act(async () => { deepO.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
		await act(async () => { await sleep(25); });
		await keyOn55('Tab', { shiftKey: true });
		await saveNow55();
		check('al64: Shift+Tab outdents a deep escaped marker line', (saved55?.content ?? '').includes('        1. x'), `saved=${JSON.stringify(saved55 && saved55.content)}`);
	}
			// 14) v1.0.65: blank stacking lands ON the blank (loop broken) and
	// Shift+Tab outdents the caret's continuation line (a deep line GLUED to
	// its parent — no blank — rides inside the item's unit)
	{
		// (a) Enter on the loose-list blank inside the unit stacks blanks
		await scene55('al65-blank', '1. a\n2. b\n\n3. c\n');
		const itemU = lis55()[1]; // the middle item of the loose list
		check('al65: setup — the loose item found', !!itemU, 'unit not found');
		if (itemU) {
			await act(async () => { itemU.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
			await act(async () => { await sleep(25); });
			const taB = rootEl.querySelector('.dr-ww-edit');
			const bAt = taB.value.length; // caret at the content end = the blank line region
			await act(async () => { taB.setSelectionRange(bAt, bAt); });
			await keyOn55('Enter');
			const taB2 = rootEl.querySelector('.dr-ww-edit');
			check('al65: Enter on the blank keeps the caret on a blank (no marker churn)', !!taB2 && taB2.value === '', JSON.stringify(taB2 && taB2.value));
		}
		// (b) Shift+Tab on the deep continuation line inside the item unit
		await scene55('al65-tab', '1. a\n2. b\n        1. x\n');
		const itemT = [...rootEl.querySelectorAll('[data-ww-unit]')].find((u) => (u.textContent ?? '').includes('x'));
		check('al65: setup — the parent unit carries the deep line', !!itemT, 'unit not found');
		if (itemT) {
		const itemIdx = Number(itemT.dataset.wwUnit);
		await act(async () => { itemT.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
		await act(async () => { await sleep(25); });
		// v1.0.72: the deep line is a row of its item unit — click it to edit it (jsdom has
		// no hit-test, so the caret lands at the end of the clicked line)
		const deepRow = rootEl.querySelector(`li[data-ww-unit="${itemIdx}"] > [data-ww-line="1"]`);
		check('al65: setup — the deep line is a row of its item unit', !!deepRow && deepRow.textContent.replace(/\\/g, '').includes('1. x') && !deepRow.querySelector('textarea'), `row=${!!deepRow}`); // (the suite's mock renderer keeps the "1\." escape real markdown-it strips)
		if (deepRow) { await act(async () => { deepRow.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true, cancelable: true })); }); await act(async () => { await sleep(25); }); }
		const taT = rootEl.querySelector('.dr-ww-edit');
		check('al65: the deep line rides inside the unit', !!taT && taT.value === '1. x', JSON.stringify(taT && taT.value)); // v1.0.72: the line alone — its 8-space indent is not shown
			await act(async () => { taT.setSelectionRange(taT.value.indexOf('1. x') + 3, taT.value.indexOf('1. x') + 3); });
			await keyOn55('Tab', { shiftKey: true });
			await saveNow55();
			check('al65: Shift+Tab outdents the caret\'s deep continuation line', (saved55?.content ?? '').includes('\n    1. x'), `saved=${JSON.stringify(saved55 && saved55.content)}`);
		}
	}
		// 15) v1.0.66: a blank no longer glues the NEXT nested item onto its
	// parent unit; whitespace-only separator lines no longer dead-end ↑/↓;
	// Shift+Tab on a plain paragraph OUTdents; row pills share the blank
	// row's one-line height floor (hover/active highlight consistency)
	{
		// (a) blank + 4-space nested marker: two units, not one glued unit
		await scene55('al66-seg', '1. a\n2. b\n\n    1. x\n');
		const nested = lis55().length === 3 ? lis55()[2] : null; // li text carries no marker/space (CSS numbering)
		check('al66: the blank-separated nested line is its own item unit', !!nested && (nested.textContent ?? '') === 'x' && rootEl.querySelectorAll('.dr-ww ol').length === 2, `lis=${lis55().map((u) => u.textContent).join('|')}`);
		const parentU = lis55()[1];
		if (parentU) {
			await act(async () => { parentU.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
			await act(async () => { await sleep(25); });
			const taP = rootEl.querySelector('.dr-ww-edit');
			check('al66: activating the parent no longer swallows the nested row', !!taP && !taP.value.includes('1. x'), JSON.stringify(taP && taP.value));
		}
		// (b) ↑/↓ falls through a whitespace-only separator line
		await scene55('al66-hop', 'top\n  \nbottom\n');
		const topU = [...rootEl.querySelectorAll('[data-ww-unit]')].find((u) => (u.textContent ?? '') === 'top');
		if (topU) {
			await act(async () => { topU.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
			await act(async () => { await sleep(25); });
			await keyOn55('ArrowDown');
			let taH = rootEl.querySelector('.dr-ww-edit');
			check('al66: ↓ falls through the whitespace gap onto the next text', !!taH && taH.value === 'bottom', JSON.stringify(taH && taH.value));
			await keyOn55('ArrowUp');
			taH = rootEl.querySelector('.dr-ww-edit');
			check('al66: ↑ falls back through the gap onto the previous text', !!taH && taH.value === 'top', JSON.stringify(taH && taH.value));
		}
		// (c) Shift+Tab on a plain paragraph cuts one nesting unit of indent
		await scene55('al66-tab', '      six\n');
		const paraT = [...rootEl.querySelectorAll('[data-ww-unit]')].find((u) => (u.textContent ?? '').includes('six'));
		if (paraT) {
			await act(async () => { paraT.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
			await act(async () => { await sleep(25); });
			await keyOn55('Tab', { shiftKey: true });
			await saveNow55();
			check('al66: Shift+Tab cuts one nesting unit from a plain line', (saved55?.content ?? '') === '  six\n', `saved=${JSON.stringify(saved55 && saved55.content)}`);
		}
		// (d) the row pills floor at one full line height, like .dr-ww-blank
		const pillSel = (name) => [...dom.window.document.styleSheets].some((sh) => {
			try { return [...sh.cssRules].some((r) => (r.selectorText ?? '') === name && /min-height:\s*calc\(1em\*var\(--dr-line-height/.test(r.cssText ?? '')); } catch { return false; }
		});
		const pillOk = pillSel('.dr-ww-line') && pillSel('.dr-ww-row') && pillSel('.dr-ww-block');
		check('al66: row pills floor at one full line height (CSS)', pillOk, 'rule not found');
	}
		// 16) v1.0.67: the unit tree stays ALIGNED with markdown-it's tokens
	// around EMPTY items (fuzz findings: misalignment degraded whole groups
	// to whole-block editors, and gestures there GLUED lines together)
	{
		const GLUE67 = /^[ \t]*(?:[-*+]|\d{1,9}[.)])[ \t]+(?:[-*+]|\d{1,9}[.)])[ \t]+\S/;
		// (a) an EMPTY marker line after item content is a SOFT line of the
		// paragraph (empty items never interrupt — probe: markdown-it renders
		// '1. a⏎    1. ⏎…' with the marker as paragraph text, no child li)
		await scene55('al67-empty-marker', '1. a\n    1. \n\n    2. c\n');
		check('al67: empty marker line fabricates no child item', lis55().length === 2, `lis=${lis55().map((u) => u.textContent).join('|')}`);
		check('al67: group renders the real tree (no whole-block fallback)', rootEl.querySelectorAll('.dr-ww ol').length === 2, `ols=${rootEl.querySelectorAll('.dr-ww ol').length}`);
		// (b) a blank after an EMPTY item ends the list — the following
		// indented line is NOT claimed as its child (probe: markdown-it
		// renders it as an indented code block)
		await scene55('al67-empty-blank', '1. \n\n    1. b\n2. c\n');
		check('al67: blank after an empty item breaks the block (no child claim)', lis55().length === 1, `lis=${lis55().map((u) => u.textContent).join('|')}`);
		// (c) nested SIBLINGS survive a blank after a CONTENT item (markdown-it
		// keeps the nested list open across it)
		await scene55('al67-nested-blank', '1. a\n\n    1. b\n    2. c\n');
		check('al67: nested siblings survive the blank', lis55().length === 3 && rootEl.querySelectorAll('.dr-ww ol').length === 2, `lis=${lis55().length} ols=${rootEl.querySelectorAll('.dr-ww ol').length}`);
		// (d) the fuzzer's corruption chain STARTED with a Tab that pushed an item
		// under an EMPTY parent across a blank line. v1.0.71 refuses that Tab (the
		// line would fall out of the list), so the chain cannot start any more; the
		// chain's second half — Delete at the end of a line right before a marker
		// line — is guarded on its own in (e).
		const clickEl67 = async (el) => {
			await act(async () => { el.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
			await act(async () => { await sleep(25); });
		};
		const DOC67 = '7. 8\n\n    3.\n2. \n\n5. \n\n8. 8\n\n    1. 8\n4. x\n4. \n\n';
		await scene55('al67-del', DOC67);
		const tabU = lis55().find((u) => (u.textContent ?? '') === '8\n8');
		check('al67: setup — the item with a nested child found', !!tabU, 'unit not found');
		check('al67: setup — the messy document starts with numbers the renderer would not draw', numberingMismatch(DOC67) > 0, `mismatches=${numberingMismatch(DOC67)}`);
		if (tabU) {
			await act(async () => { tabU.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
			await act(async () => { await sleep(25); });
			const taD = rootEl.querySelector('.dr-ww-edit');
			await act(async () => { taD.setSelectionRange(Math.min(1, taD.value.length), Math.min(1, taD.value.length)); });
			await keyOn55('Tab');
			await saveNow55();
			const refused67 = (saved55?.content ?? DOC67) === DOC67; // no POST = the draft never changed
			check('al67: Tab under an empty parent across a blank is refused (the chain cannot start)', refused67 && lis55().length === 8 && rootEl.querySelector('.dr-ww-item-marker')?.textContent === '8.', `saved=${JSON.stringify(saved55?.content)} lis=${lis55().length} marker=${rootEl.querySelector('.dr-ww-item-marker')?.textContent}`);
			if (refused67) {
			// an unrelated gesture renumbers the WHOLE messy document: afterwards
			// every number in the source equals the number the renderer draws
			await clickEl67(lis55().find((li) => (li.textContent ?? '').trim().startsWith('x')));
			const taX = rootEl.querySelector('.dr-ww-edit');
			await act(async () => { taX.setSelectionRange(taX.value.length, taX.value.length); });
			await keyOn55('Enter');
			await saveNow55();
			const after67 = saved55?.content ?? '';
			check('al67: after an unrelated Enter every ordered item is numbered as the renderer draws it', after67 !== '' && numberingMismatch(after67) === 0, `mismatches=${numberingMismatch(after67)} saved=${JSON.stringify(after67)}`);
			check('al67: after the Enter no line is glued and the new item joined the list', !after67.split('\n').some((l) => GLUE67.test(l)) && lis55().length === 9, `lis=${lis55().length} saved=${JSON.stringify(after67)}`);
			}
		}
		// (e) the text-level guard: when CommonMark keeps the marker INSIDE the
		// paragraph, both neighbors are paragraph units — the unit-kind check
		// alone let a forward join glue "para" and "2. b" into "para2. b"
		await scene55('al67-mk', 'para\n2. b\n3. c\n');
		const mkRow = [...rootEl.querySelectorAll('.dr-ww-para-line[data-ww-unit]')].find((r) => (r.textContent ?? '').trim() === 'para');
		check('al67: setup — the paragraph-embedded markers are paragraph rows', !!mkRow, JSON.stringify([...rootEl.querySelectorAll('[data-ww-unit]')].map((u) => u.textContent?.slice(0, 8))));
		if (mkRow) {
			await clickEl67(mkRow);
			const taM = rootEl.querySelector('.dr-ww-edit');
			await act(async () => { taM.setSelectionRange(taM.value.length, taM.value.length); });
			await keyOn55('Delete');
			await saveNow55();
			check('al67: Delete before a marker the paragraph keeps refuses to glue it', (saved55?.content ?? 'para\n2. b\n3. c\n') === 'para\n2. b\n3. c\n', JSON.stringify(saved55?.content));
		}
	}
		// 17) v1.0.68: consecutive Enters on an empty LAST item stack blank lines
	// (the exit used to collapse the blank and land back on the previous item
	// — a create/exit loop with zero progress); an active PARENT keeps its
	// nested subtree with a one-line editor (the pill used to cover ~6 rows)
	{
		const DEEP68 = '1. 1\n2. 2\n3. 3\n4. 4\n5. 5\n    1. 8\n        1. 8\n            1. 8\n            2. 8\n            3. 9\n            4. \n';
		// (a) the enter churn
		await scene55('al68-churn', DEEP68);
		const items68 = lis55();
		const emptyLast = items68[items68.length - 1];
		check('al68: setup — the deep empty last item found', !!emptyLast && (emptyLast.textContent ?? '') === '', JSON.stringify(emptyLast?.textContent));
		if (emptyLast) {
			await act(async () => { emptyLast.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
			await act(async () => { await sleep(25); });
			for (let n = 0; n < 4; n++) await keyOn55('Enter');
			await saveNow55();
			const tailBlanks = ((saved55?.content ?? '').match(/\n(\n+)$/)?.[1] ?? '').length;
			check('al68: consecutive Enters stack blank lines (loop broken)', tailBlanks >= 3 && !/(?:^|\n)            4\. $/.test(saved55?.content ?? ''), `tailBlanks=${tailBlanks} saved=${JSON.stringify(saved55?.content?.slice(-40))}`);
		}
		// (b) the active parent keeps its subtree and a one-line editor
		await scene55('al68-parent', '1. 1\n2. 2\n3. 3\n4. 4\n5. 5\n    1. 8\n        1. 8\n            1. 8\n');
		const parent68 = lis55().find((u) => u.querySelector('ol') != null);
		check('al68: setup — the parent item found', !!parent68, 'no parent li');
		if (parent68) {
			await act(async () => { parent68.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
			await act(async () => { await sleep(25); });
			const activeLi = rootEl.querySelector('li.dr-ww-item-active');
			const ta68 = rootEl.querySelector('.dr-ww-edit');
			check('al68: active parent keeps its nested subtree rendered', !!activeLi && activeLi.querySelectorAll('ol').length >= 1 && !!activeLi.querySelector('li[data-ww-unit]'), `ols=${activeLi?.querySelectorAll('ol').length}`);
			check('al68: the active editor stays a one-line box', !!ta68 && ta68.getAttribute('rows') === '1' && !ta68.style.height?.startsWith('3'), `rows=${ta68?.getAttribute('rows')} h=${ta68?.style.height}`);
			// v1.0.70: the pill is the item's OWN row (the li also hosts the subtree —
			// a li-wide background highlighted every child); the subs wrapper restores
			// the indent the li's -1.6em retraction took away
			const row68 = activeLi?.querySelector('.dr-ww-item-row');
			const subWrap = activeLi?.querySelector('.dr-ww-sub');
			let rowRule = '';
			let liRule = '';
			for (const sh of dom.window.document.styleSheets) {
				try {
					for (const r of sh.cssRules) {
						if ((r.selectorText ?? '') === '.dr-md li.dr-ww-item-active .dr-ww-item-row') rowRule = r.cssText ?? '';
						if ((r.selectorText ?? '') === '.dr-md li.dr-ww-item-active') liRule = r.cssText ?? '';
					}
				} catch {}
			}
			check('al70: highlight on the row, li unlit, subs indent restored', !!row68 && !!subWrap && subWrap.style?.marginLeft === '1.6em' && /background/.test(rowRule) && !/background/.test(liRule), `row=${!!row68} sub=${!!subWrap} ml=${subWrap?.style?.marginLeft} rowRule=${rowRule.slice(0, 60)} liRule=${liRule.slice(0, 60)}`);
		}
	}
		// 18) v1.0.69: deleting line 1 leaves an EMPTY first line — Backspace on
	// an empty item blanks the line (Typora parity), it no longer vanishes
	{
		await scene55('al69-first', '1. \n2. 6\n3. 6\n');
		await act(async () => { lis55()[0].dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
		await act(async () => { await sleep(25); });
		await keyOn55('Backspace');
		await saveNow55();
		// v1.0.129 (the fourth review): the items keep their numbers — a list keeps the start its source names (Obsidian's reading; markdown-it's <ol start="2">). Until now every commit renumbered every list from 1, which also rewrote notes whose lists were written to start elsewhere ("2. 查看版本 / 3. 记下序列号" under a paragraph became "1. / 2." on an unrelated Enter)
		check('al69: Backspace on the empty first item blanks line 1 — the other items keep their own numbers (v1.0.129: a list keeps its start)', (saved55?.content ?? '').startsWith('\n2. 6\n3. 6\n'), `saved=${JSON.stringify(saved55?.content)}`);
		const ta69 = rootEl.querySelector('.dr-ww-edit');
		check('al69: the caret sits on the empty first line', !!ta69 && ta69.value === '', `val=${JSON.stringify(ta69 && ta69.value)}`);
	}
		// 19) v1.0.71 — the regression + adversarial-review round (2026-11-23).
	// Every check below failed on v1.0.70 (see the version entry in README).
	{
		const GLUE71 = /^[ \t]*(?:[-*+]|\d{1,9}[.)])[ \t]+(?:[-*+]|\d{1,9}[.)])[ \t]+\S/;
		const taSetter = Object.getOwnPropertyDescriptor(dom.window.HTMLTextAreaElement.prototype, 'value').set;
		const typeInto = async (ta, text) => {
			await act(async () => { taSetter.call(ta, text); ta.dispatchEvent(new dom.window.Event('input', { bubbles: true })); });
			await act(async () => { await sleep(25); });
		};
		const paraRows = () => [...rootEl.querySelectorAll('.dr-ww-para-line:not(.dr-ww-blank)')];
		// a missing target must FAIL the following assertion, not crash the suite
		const clickEl = async (el) => {
			if (!el) return false;
			await act(async () => { el.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
			await act(async () => { await sleep(25); });
			return true;
		};
		const ta = () => rootEl.querySelector('.dr-ww-edit');
		check('al71: real markdown-it available (the numbering checks need it)', !!RealMarkdownIt);

		// (a) a blank line INSIDE a loose list must not split or degrade the list
		await scene55('al71-blank', '1. a\n2. b\n\n3. c\n4. d\n');
		await clickEl(lis55()[3]);
		await act(async () => { ta().setSelectionRange(1, 1); });
		await keyOn55('ArrowUp');
		await keyOn55('ArrowUp'); // d → c → the blank line above c
		check('al71: caret parks on the in-list blank', !!ta() && ta().value === '', JSON.stringify(ta()?.value));
		check('al71: the list stays ONE list and every item stays interactive', rootEl.querySelectorAll('.dr-ww ol').length === 1 && lis55().length === 4, `ols=${rootEl.querySelectorAll('.dr-ww ol').length} lis=${lis55().length}`);
		await clickEl(lis55().find((li) => (li.textContent ?? '').trim() === 'c'));
		check('al71: clicking the item below the blank activates THAT item', ta()?.value === 'c', JSON.stringify(ta()?.value));

		// (b) nested siblings across a blank (the v1.0.66/67 shape)
		await scene55('al71-nested', '1. a\n\n    1. b\n\n    2. c\n3. d\n');
		await clickEl(lis55().find((li) => (li.textContent ?? '').trim() === 'c'));
		await act(async () => { ta().setSelectionRange(1, 1); });
		await keyOn55('ArrowUp'); // onto the blank between the nested siblings
		check('al71: nested — caret on the blank between the siblings', ta()?.value === '', JSON.stringify(ta()?.value));
		check('al71: nested — the item below the blank is not rendered as a code block', rootEl.querySelectorAll('.dr-ww pre').length === 0, `pre=${rootEl.querySelectorAll('.dr-ww pre').length}`);
		await clickEl(lis55().find((li) => (li.textContent ?? '').trim() === 'c'));
		check('al71: nested — clicking the item below the blank activates it', ta()?.value === 'c', JSON.stringify(ta()?.value));

		// (c) Backspace-blank keeps the list whole; typing on it never remounts
		//     the textarea (a remount would cancel an IME composition)
		await scene55('al71-bs', '1. a\n2. \n3. c\n');
		await clickEl(lis55()[1]);
		await keyOn55('Backspace');
		await saveNow55();
		check('al71: Backspace-blank keeps both items interactive under the caret', saved55?.content === '1. a\n\n2. c\n' && lis55().length === 2 && ta()?.value === '', `saved=${JSON.stringify(saved55?.content)} lis=${lis55().length}`);
		const taBefore = ta();
		await typeInto(taBefore, 'x');
		check('al71: typing on the blank keeps the SAME textarea (no remount)', ta() === taBefore && ta()?.value === 'x', `same=${ta() === taBefore}`);
		await saveNow55();
		check('al71: the typed text lands on the blank line between the items', saved55?.content === '1. a\nx\n2. c\n', JSON.stringify(saved55?.content));

		// (d) stable identity: a block inserted above must not remount the tail
		const N71 = 30;
		await scene55('al71-ident', Array.from({ length: N71 }, (_, i) => `para line ${i + 1}`).join('\n\n') + '\n');
		let rows71 = paraRows();
		await act(async () => { rows71.forEach((r, i) => { if (i > 0) r.setAttribute('data-tag', String(i)); }); }); // row 0 is the edited one
		await clickEl(rows71[0]);
		await act(async () => { ta().setSelectionRange(ta().value.length, ta().value.length); });
		await keyOn55('Enter');
		await keyOn55('Enter'); // a new blank paragraph: every later block's ordinal shifts
		rows71 = paraRows();
		check(`al71: block insertion above keeps the tail mounted (${N71} paragraph blocks)`, rows71.filter((r) => r.hasAttribute('data-tag')).length === N71 - 1, `survivors=${rows71.filter((r) => r.hasAttribute('data-tag')).length}/${N71 - 1} (v1.0.70: 0)`);

		// (e) degraded group (block over the 64 KB model limit): the caret is BLOCK-relative
		const big71 = `1. ${'alpha '.repeat(6000)}\n2. ${'beta '.repeat(6000)}\n3. gamma\n`;
		await scene55('al71-degraded', 'intro\n\n' + big71 + '\noutro\n');
		check('al71: setup — the oversized block is a non-interactive fallback', rootEl.querySelectorAll('.dr-ww [data-ww-group]').length === 1 && lis55().length === 0, `lis=${lis55().length}`);
		await clickEl(paraRows().find((r) => (r.textContent ?? '').trim() === 'outro'));
		await act(async () => { ta().setSelectionRange(0, 0); });
		await keyOn55('ArrowUp'); // the blank line between the block and the paragraph
		await keyOn55('ArrowUp'); // into the block: its LAST unit
		const at71 = ta() ? ta().value.indexOf('3. gamma') : -1;
		check('al71: hop into a degraded block lands on its LAST unit (not the block start)', at71 > 0 && ta().selectionStart === at71, `caret=${ta()?.selectionStart} expected=${at71} (v1.0.70: 0)`);
		await setSearch('beta');
		await pressEnter();
		check('al71: jump to another unit of the same degraded block selects that text', ta()?.value.slice(ta().selectionStart, ta().selectionEnd) === 'beta', `sel=${JSON.stringify(ta()?.value.slice(ta().selectionStart, ta().selectionEnd))}`);

		// (f) renumbering never touches CODE — fenced, indented, tab-indented
		await scene55('al71-code', 'Intro:\n\n```text\n3. third\n4. fourth\n5. fifth\n```\n\n    9. literal line\n    10. literal line\n\n\tpipe\n\t7. tab literal\n\t9. tab literal\n\n1. one\n2. two\n');
		await clickEl(lis55().find((li) => (li.textContent ?? '').trim() === 'two'));
		await act(async () => { ta().setSelectionRange(ta().value.length, ta().value.length); });
		await keyOn55('Enter');
		await saveNow55();
		const code71 = saved55?.content ?? '';
		check('al71: fenced code lines survive an unrelated Enter byte-identical', code71.includes('```text\n3. third\n4. fourth\n5. fifth\n```'), JSON.stringify(code71));
		check('al71: indented code lines survive', code71.includes('    9. literal line\n    10. literal line'), JSON.stringify(code71));
		check('al71: tab-indented code lines survive', code71.includes('\t7. tab literal\n\t9. tab literal'), JSON.stringify(code71));
		check('al71: the gesture itself still worked (new item appended)', /(^|\n)3\. \n?$/.test(code71), JSON.stringify(code71));

		// (g) code fenced INSIDE a list item
		await scene55('al71-code-in-item', '1. a\n\n    ```txt\n    3. inner\n    4. inner\n    ```\n\n2. b\n3. c\n');
		await clickEl(lis55().find((li) => (li.textContent ?? '').trim() === 'c'));
		await act(async () => { ta().setSelectionRange(ta().value.length, ta().value.length); });
		await keyOn55('Enter');
		await saveNow55();
		check('al71: code fenced inside a list item survives', (saved55?.content ?? '').includes('    3. inner\n    4. inner'), JSON.stringify(saved55?.content));
		check('al71: the list around the inner code block keeps its numbers', (saved55?.content ?? '').includes('\n2. b\n3. c\n') && numberingMismatch(saved55?.content ?? '') === 0, JSON.stringify(saved55?.content));

		// (h) a marker list CommonMark keeps INSIDE a paragraph is paragraph text
		await scene55('al71-para-list', 'Notes:\n2. b\n3. c\n\nother para\n');
		await clickEl(paraRows().find((r) => (r.textContent ?? '').trim() === 'other para'));
		await act(async () => { ta().setSelectionRange(ta().value.length, ta().value.length); });
		await keyOn55('Enter');
		await saveNow55();
		check('al71: paragraph-embedded "2. b / 3. c" stays as typed', (saved55?.content ?? '').startsWith('Notes:\n2. b\n3. c\n'), JSON.stringify(saved55?.content));

		// (i) two blank lines do NOT end a list: the counting continues
		await scene55('al71-2blank', '1. a\n\n\n2. b\n');
		await clickEl(lis55()[1]);
		await act(async () => { ta().setSelectionRange(ta().value.length, ta().value.length); });
		await keyOn55('Enter');
		await saveNow55();
		check('al71: items across two blank lines keep counting (markdown-it: one list)', saved55?.content === '1. a\n\n\n2. b\n3. \n', `saved=${JSON.stringify(saved55?.content)} (v1.0.70 rewrote "2. b" to "1. b")`);

		// (j) Backspace on a LEADING blank keeps the rows in document order
		await scene55('al71-lead', '\n\npara');
		const blanks71 = [...rootEl.querySelectorAll('.dr-ww-blank')];
		check('al71: setup — two leading blank rows', blanks71.length === 2, `blanks=${blanks71.length}`);
		if (blanks71.length >= 2) {
			await clickEl(blanks71[0]); // the FIRST document line
			await keyOn55('Backspace');
			const order71 = [...rootEl.querySelector('.dr-ww').children].map((c) => (c.querySelector('textarea') ? 'TEXTAREA' : (c.textContent ?? '').trim() === 'para' ? 'para' : 'blank'));
			check('al71: the active first line renders ABOVE the paragraph', order71[0] === 'TEXTAREA' && order71.indexOf('TEXTAREA') < order71.indexOf('para'), `order=${JSON.stringify(order71)} (v1.0.70: para first)`);
			await typeInto(ta(), 'X');
			await saveNow55();
			check('al71: typed text goes to document line 1', saved55?.content === 'X\npara', JSON.stringify(saved55?.content));
		}

		// (k) Tab under an EMPTY parent across a blank line is refused (the line
		//     would fall out of the list as a paragraph / code block)
		const docK = '1. a\n2. \n\n3. c\n';
		await scene55('al71-tab-refuse', docK);
		await clickEl(lis55().find((li) => (li.textContent ?? '').trim() === 'c'));
		await act(async () => { ta().setSelectionRange(1, 1); });
		await keyOn55('Tab');
		await saveNow55();
		check('al71: Tab under an empty parent across a blank is a no-op', (saved55?.content ?? docK) === docK && lis55().length === 3 && ta()?.value === 'c', `saved=${JSON.stringify(saved55?.content)} lis=${lis55().length}`);

		// (l) the valid Tab shapes still nest
		for (const [name, doc, want] of [
			['filled item, tight', '1. a\n2. b\n3. c\n', '1. a\n2. b\n    1. c\n'],
			['filled parent + blank', '1. a\n2. b\n\n3. c\n', '1. a\n2. b\n\n    1. c\n'],
			['empty item under an empty parent', '1. a\n2. \n3. \n', '1. a\n2. \n    1. \n'],
		]) {
			await scene55('al71-tab-ok-' + name, doc);
			await clickEl(lis55()[lis55().length - 1]);
			await act(async () => { ta().setSelectionRange(Math.min(1, ta().value.length), Math.min(1, ta().value.length)); });
			await keyOn55('Tab');
			await saveNow55();
			check(`al71: Tab nests — ${name}`, saved55?.content === want && numberingMismatch(want) === 0, `saved=${JSON.stringify(saved55?.content)}`);
		}
		// (m) Tab on a list's FIRST item must never adopt an item of an UNRELATED earlier
		//     list as its parent — the parent search stays inside the item's own block
		for (const [name, doc, target] of [
			['below a heading', '7. old\n8. older\n\n## Head\n\n1. first\n2. second\n', 'first'],
			['below a paragraph', '7. old\n8. older\n\npara text\n\n1. first\n2. second\n', 'first'],
			['while interrupting a paragraph', '1. a\n\npara\n1. b\n2. c\n', 'b'],
		]) {
			await scene55('al71-tab-first-' + name, doc);
			await clickEl(lis55().find((li) => (li.textContent ?? '').trim() === target));
			await act(async () => { ta().setSelectionRange(1, 1); });
			await keyOn55('Tab');
			await saveNow55();
			check(`al71: Tab on a list's first item ${name} is a no-op (no foreign parent)`, (saved55?.content ?? doc) === doc, `saved=${JSON.stringify(saved55?.content)} (v1.0.70 indented the line under the other list and destroyed the item)`);
		}

		// (n) a blank line that received text owns its line ending — no phantom row
		await scene55('al71-phantom', '\n\npara');
		const blanksN = [...rootEl.querySelectorAll('.dr-ww-blank')];
		if (blanksN.length >= 2) {
			await clickEl(blanksN[0]);
			await keyOn55('Backspace');
			await typeInto(ta(), 'X');
			const rowsN = [...rootEl.querySelector('.dr-ww').children];
			check('al71: typing on the first blank leaves no phantom blank row', rowsN.length === 2 && !!rowsN[0].querySelector('textarea') && !rowsN.some((r) => r.classList.contains('dr-ww-blank')), `rows=${rowsN.length} firstHasTextarea=${!!rowsN[0]?.querySelector('textarea')}`);
		}

		// (o) "discard" really discards: nothing survives exit, the DISK text comes back
		dom.window.confirm = () => true;
		await scene55('al71-discard', 'original text\n');
		await clickEl(paraRows()[0]);
		await typeInto(ta(), 'original text + my unsaved edit');
		await act(async () => { btnByTitle('panel.exitEdit').dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
		await act(async () => { await sleep(30); });
		const stashKey = Object.keys(localStorage).find((k) => k.startsWith('dsh-doc-reader:draft:') && k.includes('al58.md'));
		check('al71: no draft stash survives "discard"', stashKey === undefined, `stash=${stashKey ? JSON.stringify(localStorage.getItem(stashKey)) : 'none'}`);
		await act(async () => { btnByTitle('panel.editDocument').dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
		await act(async () => { await sleep(30); });
		await saveNow55();
		check('al71: re-entering edit mode offers the DISK text (a POST here means the discarded draft came back)', saved55 == null, `saved=${JSON.stringify(saved55?.content)}`);

		// (p) ⌘Z keeps the editor mounted and puts the caret back where the step was taken
		await scene55('al71-undo', 'para');
		await clickEl(paraRows()[0]);
		await act(async () => { ta().setSelectionRange(ta().value.length, ta().value.length); });
		await keyOn55('Enter');
		await keyOn55('Enter');
		await typeInto(ta(), 'x');
		await keyOn55('z', { metaKey: true }); // the whole burst is one step → back to "para"
		const taP = ta();
		check('al71: ⌘Z after typing on the last line keeps the editor mounted', !!taP && taP.value === 'para', `mounted=${!!taP} val=${JSON.stringify(taP?.value)} (v1.0.70: no textarea, focus on <body>)`);
		check('al71: ⌘Z puts the caret where the undone step was taken', !!taP && taP.selectionStart === 4, `caret=${taP?.selectionStart}`);

		// (q) an edit made right after an undo is a NEW step, and it clears the redo stack
		await scene55('al71-branch', 'para');
		await clickEl(paraRows()[0]);
		await act(async () => { ta().setSelectionRange(ta().value.length, ta().value.length); });
		await typeInto(ta(), 'paraone');
		await act(async () => { await sleep(1000); }); // leave the 800 ms coalescing window
		await typeInto(ta(), 'paraonetwo');
		await keyOn55('z', { metaKey: true });
		const b1 = ta()?.value;
		await typeInto(ta(), 'paraonethree'); // a new branch, deliberately within 800 ms of the undo
		await keyOn55('z', { metaKey: true });
		const b2 = ta()?.value;
		await keyOn55('z', { metaKey: true });
		const b3 = ta()?.value;
		await keyOn55('z', { metaKey: true, shiftKey: true });
		const b4 = ta()?.value;
		check('al71: an edit right after an undo is its own undo step', b1 === 'paraone' && b2 === 'paraone' && b3 === 'para', JSON.stringify([b1, b2, b3]));
		check('al71: a new edit after an undo clears the stale redo entry', b4 === 'paraone', JSON.stringify(b4));

		// (r) the crash-protection stash follows TYPING (debounced), it is not a one-shot
		await scene55('al71-stash', 'original\n');
		await act(async () => { await sleep(900); }); // v1.0.70's single timer fired here on an UNCHANGED draft
		await clickEl(paraRows()[0]);
		await typeInto(ta(), 'original typed for ten minutes');
		const keyR = 'dsh-doc-reader:draft:/tmp/al58.md';
		check('al71: no synchronous stash write on the keystroke itself', localStorage.getItem(keyR) === null, JSON.stringify(localStorage.getItem(keyR)));
		await act(async () => { await sleep(950); });
		check('al71: the crash-protection stash appears ~800 ms after typing', localStorage.getItem(keyR) !== null, `stash=${JSON.stringify(localStorage.getItem(keyR))}`);

		// (s) a blockquote line directly after a paragraph line is a QUOTE row
		await scene55('al71-quote', 'Intro:\n> quoted line\n> another\n');
		const rowQ = [...rootEl.querySelectorAll('.dr-ww-row[data-ww-unit]')].find((r) => (r.textContent ?? '').trim() === 'quoted line');
		check('al71: setup — "> quoted line" after a paragraph is a quote row', !!rowQ, JSON.stringify([...rootEl.querySelectorAll('[data-ww-unit]')].map((u) => u.textContent?.slice(0, 12))));
		if (rowQ) {
			await clickEl(rowQ);
			await act(async () => { ta().setSelectionRange(ta().value.length, ta().value.length); });
			await keyOn55('Enter');
			await saveNow55();
			check('al71: Enter at the end of a quote row continues the quote', saved55?.content === 'Intro:\n> quoted line\n> \n> another\n', `${JSON.stringify(saved55?.content)} (v1.0.70 split the paragraph)`);
		}

		// (t) a spaced thematic break is a rule, never a list item
		await scene55('al71-hr', 'text above\n\n- - -\n\ntext below\n');
		// (the suite mocks md.render for the block views, so assert on the UNIT KIND, not on <hr>)
		check('al71: "- - -" is not an item unit (a thematic break is a rule)', lis55().length === 0, `lis=${lis55().length} (v1.0.70 made it an item; Enter then appended "- ")`);
		const hrBlock = [...rootEl.querySelectorAll('[data-ww-unit]')].find((u) => !u.closest('li') && (u.textContent ?? '').includes('- - -'));
		check('al71: setup — the rule is an editable block', !!hrBlock, '');
		if (hrBlock) {
			await clickEl(hrBlock);
			await act(async () => { ta().setSelectionRange(ta().value.length, ta().value.length); });
			await keyOn55('Enter');
			await saveNow55();
			check('al71: Enter at the end of the rule appends no stray bullet', !(saved55?.content ?? '').split('\n').some((l) => /^[-*+] $/.test(l)), JSON.stringify(saved55?.content));
		}

		// a list that follows a rule across a blank line keeps its item units
		await scene55('al71-hr-list', 'text\n\n- - -\n\n- item\n');
		check('al71: a list after a rule and a blank keeps its item units', lis55().length === 1 && (lis55()[0]?.textContent ?? '').trim() === 'item', `lis=${JSON.stringify(lis55().map((l) => l.textContent))}`);
		// (u) the IME guard reads the NATIVE event (React 18 synthetic events carry no isComposing)
		await scene55('al71-ime', '第一段\n\nsecond\n');
		await clickEl(paraRows()[0]);
		await act(async () => { ta().setSelectionRange(ta().value.length, ta().value.length); });
		await act(async () => {
			const ev = new dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true });
			Object.defineProperty(ev, 'isComposing', { value: true }); // what a real IME keydown carries
			ta().dispatchEvent(ev);
		});
		await act(async () => { await sleep(25); });
		await saveNow55();
		check('al71: Enter during an IME composition is ignored', (saved55?.content ?? '第一段\n\nsecond\n') === '第一段\n\nsecond\n', `${JSON.stringify(saved55?.content)} (v1.0.70 split the line)`);

		// 20) v1.0.72: a multi-line list item is edited ONE LINE AT A TIME. User report
		// 2026-11-23 (two screenshots + the gesture log): activating "2. 8", whose text
		// wraps onto an indented "1." line, lit BOTH lines and pushed the "1." to the right
		// — v1.0.71 held every line of the item in one raw textarea, continuation indent
		// included. Now each source line is a row; only the caret's line is the textarea,
		// holding that line without its marker / indent.
		{
		const REPORT = '1. 8\n    1. 8\n    2. 8\n        1. 3\n            1. 8\n            2. 8\n                1.\n';
		const rows72 = (u) => [...rootEl.querySelectorAll(`li[data-ww-unit="${u}"] > [data-ww-line]`)];
		const valSet72 = Object.getOwnPropertyDescriptor(dom.window.HTMLTextAreaElement.prototype, 'value').set;
		const inpSet72 = Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value').set;
		const type72 = async (v) => { await act(async () => { valSet72.call(ta(), v); ta().dispatchEvent(new dom.window.Event('input', { bubbles: true })); }); await act(async () => { await sleep(25); }); };
		const sel72 = async (a, b = a) => { await act(async () => { ta().setSelectionRange(a, b); }); };
		const tail72 = (s) => JSON.stringify((s ?? '').split('\n').slice(5));
		const rowLine = () => ta()?.closest('[data-ww-line]')?.dataset.wwLine;
		// the suite's mock renderer keeps the marker escape ("1\.") that real markdown-it strips
		const plain72 = (s) => (s ?? '').replace(/\\/g, '').trim();
		const rowDump = () => rows72(5).map((r) => `${r.className}=${JSON.stringify(r.textContent)}`).join('|');

		// (a) idle: one row per source line; single-line items keep their one box
		await scene55('al72-idle', REPORT);
		check('al72: idle multi-line item = one row per source line (single-line items keep one box)', rows72(5).length === 2 && rows72(5)[0].textContent.trim() === '8' && rows72(5)[1].textContent.trim() === '1.' && rows72(4).length === 0, `rows=${rows72(5).map((r) => JSON.stringify(r.textContent)).join('|')} u4=${rows72(4).length}`);
		check('al72: idle rows render the same text as the whole-run box did', lis55().length === 6 && lis55()[5].textContent === '81.', JSON.stringify(lis55()[5]?.textContent));

		// (b) activating the item line edits THAT line only
		await clickEl(lis55()[5]);
		check('al72: activating the item line edits that line only — the continuation line stays rendered', !!ta() && ta().value === '8' && rootEl.querySelectorAll('textarea.dr-ww-edit').length === 1 && rows72(5).length === 2 && rows72(5)[0].querySelector('textarea') === ta() && !rows72(5)[1].querySelector('textarea') && plain72(rows72(5)[1].textContent) === '1.', `val=${JSON.stringify(ta()?.value)} rows=${rowDump()}`);
		check('al72: the active pill is the edited row — the li itself and the other row carry none', rows72(5)[0].classList.contains('dr-ww-item-row') && !rows72(5)[0].classList.contains('dr-ww-line') && !rows72(5)[1].classList.contains('dr-ww-item-row') && !rootEl.querySelector('li.dr-ww-item-active').classList.contains('dr-ww-line'), rows72(5).map((r) => r.className).join('|'));

		// (c) clicking the continuation row moves the editor to it; its indent is not shown
		await clickEl(rows72(5)[1]);
		check('al72: clicking the continuation row moves the editor to it — the 16-space indent is not shown', !!ta() && ta().value === '1.' && rowLine() === '1' && !rows72(5)[0].querySelector('textarea') && rows72(5)[0].querySelector('.dr-ww-item-marker')?.textContent === '2.' && rows72(5)[0].textContent.includes('8') && rootEl.querySelectorAll('textarea.dr-ww-edit').length === 1, `val=${JSON.stringify(ta()?.value)} rows=${rowDump()}`);

		// (d) Backspace at the visible start of the continuation line joins it onto the line above
		await sel72(0);
		await keyOn55('Backspace');
		await saveNow55();
		check('al72: Backspace at the continuation line start joins it onto the line above (one space: the lower line was indented)', tail72(saved55?.content) === JSON.stringify(['            2. 8 1.', '']) && !!ta() && ta().value === '8 1.' && ta().selectionStart === 2, `saved=${tail72(saved55?.content)} val=${JSON.stringify(ta()?.value)} sel=${ta()?.selectionStart}`);

		// (e) ⌘Z brings the line back and the caret with it
		await keyOn55('z', { metaKey: true });
		check('al72: ⌘Z restores the line and puts the caret back on it', !!ta() && ta().value === '1.' && ta().selectionStart === 0 && rowLine() === '1' && rows72(5).length === 2 && rows72(5)[0].textContent.includes('8'), `val=${JSON.stringify(ta()?.value)} rows=${rowDump()}`);

		// (f) typing on the line keeps the line rows (no raw whole-item textarea mid-word)…
		await sel72(2);
		await type72('1. x');
		check('al72: typing on the continuation line keeps the line rows', !!ta() && ta().value === '1. x' && !ta().value.includes('\n') && rowLine() === '1' && rows72(5).length === 2 && !rows72(5)[0].querySelector('textarea') && !rootEl.querySelector('li[data-ww-unit="5"] ol, li[data-ww-unit="5"] ul'), `val=${JSON.stringify(ta()?.value)} rows=${rowDump()}`); // …and the line, which now PARSES as a nested item, is not drawn a second time as a sub-list
		// …and once left alone the line is a real nested item
		await clickEl(lis55()[4]);
		await saveNow55();
		check('al72: typed content makes the line a real nested item on re-segmentation', tail72(saved55?.content) === JSON.stringify(['            2. 8', '                1. x', '']) && lis55().length === 7 && rootEl.querySelectorAll('.dr-ww ol').length === 5, `saved=${tail72(saved55?.content)} lis=${lis55().length} ols=${rootEl.querySelectorAll('.dr-ww ol').length}`);

		// (g) ↑/↓ move the editor between the lines of the item
		await scene55('al72-arrows', REPORT);
		await clickEl(lis55()[5]);
		await keyOn55('ArrowDown');
		check('al72: ↓ from the item line moves the editor to the continuation line', !!ta() && ta().value === '1.' && rowLine() === '1' && rootEl.querySelectorAll('textarea.dr-ww-edit').length === 1, `val=${JSON.stringify(ta()?.value)} line=${rowLine()}`);
		await keyOn55('ArrowUp');
		check('al72: ↑ returns to the item line', !!ta() && ta().value === '8' && rowLine() === '0', `val=${JSON.stringify(ta()?.value)} line=${rowLine()}`);

		// (h) Shift+Tab on the continuation marker line makes it a sibling item (renumbered)
		await scene55('al72-outdent', REPORT);
		await clickEl(lis55()[5]);
		await clickEl(rootEl.querySelector('li[data-ww-unit="5"] > [data-ww-line="1"]'));
		await keyOn55('Tab', { shiftKey: true });
		await saveNow55();
		check('al72: Shift+Tab on the continuation marker line makes it a sibling item, renumbered', (saved55?.content ?? '').split('\n').includes('            3. ') && lis55().length === 7 && rootEl.querySelector('.dr-ww-item-marker')?.textContent === '3.', `saved=${tail72(saved55?.content)} lis=${lis55().length} mk=${JSON.stringify(rootEl.querySelector('.dr-ww-item-marker')?.textContent)}`);

		// (i) Tab on the deepest continuation marker line: a LOGGED no-op (a block-scoped
		// `lines` once shadowed the unit's lines here and every Tab threw)
		{
		const trail72 = [];
		const origLog72 = console.log;
		console.log = (...a) => { trail72.push(a.map(String).join(' ')); };
		try {
		await scene55('al72-tab', REPORT);
		await clickEl(lis55()[5]);
		await clickEl(rootEl.querySelector('li[data-ww-unit="5"] > [data-ww-line="1"]'));
		await keyOn55('Tab');
		} finally { console.log = origLog72; }
		check('al72: Tab on the deepest continuation marker line is a logged no-op (no exception)', trail72.some((l) => l.includes('"mode":"item-line"') && l.includes('no-valid-parent')) && !!rootEl.querySelector('.dr-ww-edit') && rootEl.querySelector('.dr-ww-edit')?.value === '1.', JSON.stringify(trail72.filter((l) => l.includes('] tab'))));
		}

		// (j) Delete at the end of the item line absorbs the continuation line
		await scene55('al72-del', REPORT);
		await clickEl(lis55()[5]);
		await sel72(1);
		await keyOn55('Delete');
		await saveNow55();
		check('al72: Delete at the end of the item line absorbs the continuation line (one space, no "81." glue)', tail72(saved55?.content) === JSON.stringify(['            2. 8 1.', '']) && !!ta() && ta().value === '8 1.' && ta().selectionStart === 1, `saved=${tail72(saved55?.content)} val=${JSON.stringify(ta()?.value)}`);

		// (k) a multi-line paste on a continuation line commits whole
		await scene55('al72-paste', '1. a\n    b c\n2. d\n');
		await clickEl(lis55()[0]);
		await clickEl(rootEl.querySelector('li[data-ww-unit="0"] > [data-ww-line="1"]'));
		await sel72(1);
		{
		const pasteEv = new dom.window.Event('paste', { bubbles: true, cancelable: true });
		Object.defineProperty(pasteEv, 'clipboardData', { value: { getData: (type) => (type === 'text/plain' ? 'X\nY' : ''), files: [], items: [] } });
		await act(async () => { ta().dispatchEvent(pasteEv); });
		await act(async () => { await sleep(25); });
		}
		await saveNow55();
		check('al72: a multi-line paste on a continuation line commits whole (every pasted line survives)', saved55?.content === '1. a\n    bX\nY c\n2. d\n' && !!ta() && ta().value === 'Y c' && ta().selectionStart === 1, `saved=${JSON.stringify(saved55?.content)} val=${JSON.stringify(ta()?.value)}`);

		// (l) a search hit on the continuation line moves the editor to that line
		await scene55('al72-search', '1. first point\n   wrapped text\n2. next\n');
		await clickEl(lis55()[0]);
		{
		const sInp = rootEl.querySelector('.dr-viewbar input[type=search]');
		await act(async () => { inpSet72.call(sInp, 'wrapped'); sInp.dispatchEvent(new dom.window.Event('input', { bubbles: true })); });
		await act(async () => { sInp.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })); });
		await act(async () => { await sleep(40); });
		}
		check('al72: a search hit on the continuation line moves the editor there and selects the match', !!ta() && ta().value === 'wrapped text' && ta().selectionStart === 0 && ta().selectionEnd === 7 && rowLine() === '1', `val=${JSON.stringify(ta()?.value)} sel=${ta()?.selectionStart}-${ta()?.selectionEnd} line=${rowLine()}`);

		// (m) a rendered selection that STARTS on a continuation line splices from that line
		await scene55('al72-sel', '1. first\n   wrapped\n2. next\n');
		{
		const sLis = [...rootEl.querySelectorAll('li[data-ww-unit]')];
		const n1 = sLis[0]?.querySelector('[data-ww-line="1"] .dr-ww-run')?.firstChild;
		const n2 = sLis[1]?.querySelector('.dr-ww-run')?.firstChild;
		if (n1 && n2) {
		await act(async () => { try { dom.window.document.activeElement?.blur?.(); } catch { /* jsdom */ } dom.window.getSelection().setBaseAndExtent(n1, 0, n2, 0); });
		await act(async () => { dom.window.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Delete', bubbles: true, cancelable: true })); });
		await act(async () => { await sleep(30); });
		await saveNow55();
		}
		check('al72: a rendered selection starting on a continuation line splices from THAT line (not from the item start)', saved55?.content === '1. first\n   next\n', `saved=${JSON.stringify(saved55?.content)} nodes=${!!n1 && !!n2}`);
		}

		// (n) markdown-it parses "2. 81." as an empty item holding a nested "81." list that
		// starts on the SAME source line — the nested item must not claim the parent's unit
		await scene55('al72-dup', '1. a\n2. 81.\n');
		await clickEl(lis55()[1]);
		check('al72: a nested item on its parent\'s own source line does not duplicate the unit', rootEl.querySelectorAll('li[data-ww-unit="1"]').length === 1 && rootEl.querySelectorAll('textarea.dr-ww-edit').length === 1 && ta()?.value === '81.', `lis=${rootEl.querySelectorAll('li[data-ww-unit="1"]').length} tas=${rootEl.querySelectorAll('textarea.dr-ww-edit').length} val=${JSON.stringify(ta()?.value)}`);
		
		// (o) fuzz hit (tools/r66-fuzz.mjs, seed 777): Delete above a marker-like continuation
		// line glued "8" + "7. x" into "87. x" — joined lines keep a word boundary
		await scene55('al72-glue', '1. a\n2. 8\n    7. x\n');
		await clickEl(lis55()[1]);
		await sel72(1);
		await keyOn55('Delete');
		await saveNow55();
		check('al72: joining a marker-like continuation line keeps a word boundary (no "87. x" glue)', saved55?.content === '1. a\n2. 8 7. x\n' && !!ta() && ta().value === '8 7. x' && ta().selectionStart === 1, `saved=${JSON.stringify(saved55?.content)} val=${JSON.stringify(ta()?.value)}`);
		// (p–r) review findings: an item holding anything but its own paragraph keeps the WHOLE-ITEM
		// editor (v1.0.72 first split fences / tables / indented code into text rows)
		for (const [name, body, needle] of [['al72-fence', '1. a\n    ```\n    x\n    ```\n2. d\n', '```\n'], ['al72-table', '1. a\n    | h | k |\n    |---|---|\n    | 1 | 2 |\n2. d\n', '| h | k |']]) {
			await scene55(name, body);
			await clickEl(lis55()[0]);
			check(`${name}: an item with a block inside keeps the whole-item editor (no line rows)`, rows72(0).length === 0 && !!ta() && ta().value.includes(needle) && !ta().closest('[data-ww-line]'), `rows=${rows72(0).length} val=${JSON.stringify(ta()?.value)}`);
		}
		// (s) review finding: joining an EMPTIED continuation line leaves no trailing space
		await scene55('al72-empty-join', '1. a\n    b\n2. d\n');
		await clickEl(lis55()[0]);
		await clickEl(rootEl.querySelector('li[data-ww-unit="0"] > [data-ww-line="1"]'));
		await type72('');
		await sel72(0);
		await keyOn55('Backspace');
		await saveNow55();
		check('al72: Backspace on an emptied continuation line joins without a trailing space', saved55?.content === '1. a\n2. d\n' && !!ta() && ta().value === 'a' && ta().selectionStart === 1, `saved=${JSON.stringify(saved55?.content)} val=${JSON.stringify(ta()?.value)}`);
		// (t) pre-existing, same function: a selection dragged RIGHT-TO-LEFT deleted the wrong range
		// (the units came from anchor/focus, the exact boundaries from the Range's start/end)
		await scene55('al72-backsel', '1. first\n   wrapped\n2. next\n');
		{
			const sLis = [...rootEl.querySelectorAll('li[data-ww-unit]')];
			const n1 = sLis[0]?.querySelector('[data-ww-line="0"] .dr-ww-run')?.firstChild;
			const n2 = sLis[1]?.querySelector('.dr-ww-run')?.firstChild;
			if (n1 && n2) {
				await act(async () => { try { dom.window.document.activeElement?.blur?.(); } catch { /* jsdom */ } dom.window.getSelection().setBaseAndExtent(n2, 2, n1, 3); }); // dragged back from "ne|xt" to "fir|st"
				await act(async () => { dom.window.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Delete', bubbles: true, cancelable: true })); });
				await act(async () => { await sleep(30); });
				await saveNow55();
			}
			check('al72: a selection dragged right-to-left deletes exactly the selection', saved55?.content === '1. firxt\n', `saved=${JSON.stringify(saved55?.content)} nodes=${!!n1 && !!n2}`);
		}
		// 21) v1.0.73: the active row measures exactly like the rendered line box. User report
		// 2026-11-23 (two screenshots): pill heights differed per line and activating a line
		// moved the text below it — a PARENT item's editor had taken over the sub-list's margins
		// (+6px below the row, pill 32px instead of 26px), and every item row was the INTEGER
		// scrollHeight (26px) where the idle line box is 25.5px (+0.5px per activation).
		{
			const DOC73 = '1. 8\n    1. 8\n    2. 8\n        1. 3\n            1. 8\n            2. 8\n                1.\n';
			await scene55('al73-parent', DOC73);
			// jsdom has no layout and does not resolve the stylesheet's `.4em` on the nested list: give the
			// item a box (captureBoxOn skips zero-height elements) and report the sub-list margins the real
			// browser computes (15px font: 6px) while the item is activated
			const origGCS73 = global.getComputedStyle;
			const origGBR73 = dom.window.Element.prototype.getBoundingClientRect;
			global.getComputedStyle = (el, pseudo) => {
				const cs = origGCS73(el, pseudo);
				if (el && (el.tagName === 'OL' || el.tagName === 'UL')) { Object.defineProperty(cs, 'marginBottom', { value: '6px', configurable: true }); Object.defineProperty(cs, 'marginTop', { value: '6px', configurable: true }); }
				return cs;
			};
			dom.window.Element.prototype.getBoundingClientRect = function () {
				const r = origGBR73.call(this);
				return this.matches?.('li[data-ww-unit]') && !(r.height > 0) ? { x: r.x, y: r.y, width: r.width, height: 25.5, top: r.top, right: r.right, bottom: r.bottom, left: r.left, toJSON() { return this; } } : r;
			};
			try { await clickEl(lis55()[0]); } finally { global.getComputedStyle = origGCS73; dom.window.Element.prototype.getBoundingClientRect = origGBR73; } // the top-level item: a nested list stays rendered below its row
			check('al73: a parent item\'s editor takes over the margins of the item\'s own line box only — never the sub-list\'s', !!ta() && ta().style.marginTop === '0px' && ta().style.marginBottom === '0px', `mt=${ta()?.style.marginTop} mb=${ta()?.style.marginBottom} (v1.0.72 and earlier: the sub-list\'s .4em margin-bottom sat on the editor and pushed every row below down by 6px)`);
			await scene55('al73-leaf', DOC73);
			await clickEl(lis55()[4]); // a leaf item: nothing below its row
			check('al73: a leaf item\'s editor keeps zero margins', !!ta() && ta().style.marginTop === '0px' && ta().style.marginBottom === '0px', `mt=${ta()?.style.marginTop} mb=${ta()?.style.marginBottom}`);
			// the row height: N line boxes at the editor's own line-height, not the integer scrollHeight
			await scene55('al73-height', '1. a\n2. b\n');
			await clickEl(lis55()[0]);
			{
				const t73 = ta();
				const setVal73 = Object.getOwnPropertyDescriptor(dom.window.HTMLTextAreaElement.prototype, 'value').set;
				const type73 = async (v) => { await act(async () => { setVal73.call(t73, v); t73.dispatchEvent(new dom.window.Event('input', { bubbles: true })); }); await act(async () => { await sleep(25); }); };
				let stub = 26; // what Chromium reports for one 25.5px line (scrollHeight is an integer)
				Object.defineProperty(t73, 'scrollHeight', { get: () => stub, configurable: true });
				t73.style.lineHeight = '25.5px'; // jsdom has no layout: declare the resolved line-height the real browser computes
				await type73('ax');
				const one = t73.style.height;
				stub = 51; // two line boxes (a wrapped row)
				await type73('axy');
				check('al73: an item row is exactly N line boxes tall (25.5px for one line, 51px for two) — not the rounded scrollHeight', one === '25.5px' && t73.style.height === '51px', `one=${one} two=${t73.style.height} (v1.0.72: 26px / 51px — every activation nudged the rows below by half a pixel)`);
			}
			// the line editor moving to ANOTHER row re-runs the list renderer's closures within one render
			// pass: the nested list below must keep its unit (a per-render "claimed" set dropped it) and
			// its indent wrapper (.dr-ww-sub — the active li is retracted by one marker gutter)
			await scene55('al73-nested', '- a\n  - b\n    1. first\n       wrapped\n        1. c\n- d\n');
			const uFirst73 = [...rootEl.querySelectorAll('li[data-ww-unit]')].find((l) => ((l.querySelector(':scope > .dr-ww-line')?.textContent) ?? '').includes('first')); // the item's OWN line (an enclosing <li> carries its subtree's text too)
			const firstIdx73 = Number(uFirst73?.dataset.wwUnit);
			const nested73 = () => rootEl.querySelector(`li[data-ww-unit="${firstIdx73}"] .dr-ww-sub li[data-ww-unit]`);
			await clickEl(uFirst73); // row 0 of the multi-line parent
			check('al73: the nested list below an active multi-line item keeps its unit and sits in the .dr-ww-sub indent wrapper', !!nested73() && nested73().textContent.trim() === 'c' && rootEl.querySelectorAll('li[data-ww-unit]').length === 5, `lis=${rootEl.querySelectorAll('li[data-ww-unit]').length} nested=${!!nested73()}`);
			await clickEl(rootEl.querySelector(`li[data-ww-unit="${firstIdx73}"] > [data-ww-line="1"]`)); // the caret moves to the continuation row
			check('al73: …also after the caret moved to the continuation row (v1.0.72 dropped the nested unit there)', !!ta() && ta().value === 'wrapped' && !!nested73() && rootEl.querySelectorAll('li[data-ww-unit]').length === 5, `val=${JSON.stringify(ta()?.value)} lis=${rootEl.querySelectorAll('li[data-ww-unit]').length} nested=${!!nested73()}`);
			await clickEl(nested73());
			check('al73: the nested item below a multi-line item is still clickable once the parent was edited row by row', !!ta() && ta().value === 'c', `val=${JSON.stringify(ta()?.value)}`);
		}
		}
			// (h) root cause behind it: a LAZY continuation line closed the enclosing items in the unit
			// segmenter, so a nested item below it lost its unit (markdown-it keeps the items open).
			// Common hand-written shape "1. first / continued /     1. child" included.
			for (const [name, body, want] of [['al73-lazy-child', '1. first\ncontinued\n    1. child\n2. second\n', 3], ['al73-lazy-deep', '- a\n  - b\n    1. first\n   wrapped\n        1. c\n- d\n', 5]]) {
				await scene55(name, body);
				const mdItems = RealMarkdownIt ? new RealMarkdownIt({ html: false, linkify: false, typographer: false, breaks: true }).parse(body, {}).filter((t) => t.type === 'list_item_open').length : want;
				check(`${name}: a nested item after a lazy continuation line is its own unit (as markdown-it nests it)`, lis55().length === want && mdItems === want, `lis=${lis55().length} want=${want} md-it=${mdItems} (v1.0.72: the child was glued onto its parent and could not be clicked)`);
			}
			// …which is what Shift+Tab on a continuation row used to produce: "wrapped" outdented to 3 spaces
			await scene55('al73-shifttab-child', '- a\n  - b\n    1. first\n       wrapped\n        1. c\n- d\n');
			const uFirst74 = [...rootEl.querySelectorAll('li[data-ww-unit]')].find((l) => ((l.querySelector(':scope > .dr-ww-line')?.textContent) ?? '').includes('first'));
			const firstIdx74 = Number(uFirst74?.dataset.wwUnit);
			const nested74 = () => rootEl.querySelector(`li[data-ww-unit="${firstIdx74}"] li[data-ww-unit]`);
			await clickEl(uFirst74);
			await clickEl(rootEl.querySelector(`li[data-ww-unit="${firstIdx74}"] > [data-ww-line="1"]`));
			await keyOn55('Tab', { shiftKey: true });
			await saveNow55();
			check('al73: Shift+Tab on a continuation row keeps the nested item below as its own unit', (saved55?.content ?? '').includes('\n   wrapped\n        1. c\n') && lis55().length === 5 && !!nested74(), `saved=${JSON.stringify(saved55?.content)} lis=${lis55().length} nested=${!!nested74()}`);
			await clickEl(nested74());
			check('al73: …and that nested item is still clickable afterwards', !!ta() && ta().value === 'c', `val=${JSON.stringify(ta()?.value)}`);
		// 22) v1.0.74: ⌘A on an EMPTY unit selects the whole document (user report 2026-11-23: on
		// the empty item line "2. " four presses logged `noop-empty` and selected nothing).
		// v1.0.41 had made it a no-op; the two-stage ⌘A keeps its first stage for non-empty units.
		{
		const tint74 = () => !!rootEl.querySelector('.dr-ww.dr-ww-selecting');
		const taKey74 = async (key) => { await act(async () => { ta().dispatchEvent(new dom.window.KeyboardEvent('keydown', { key, metaKey: true, bubbles: true, cancelable: true })); }); await act(async () => { await sleep(25); }); };
		const winKey74 = async (key, opts = {}) => { await act(async () => { dom.window.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...opts })); }); await act(async () => { await sleep(25); }); };
		// (a) an empty ITEM line: one ⌘A → the whole-document soft selection
		await scene55('al74-item', '1. a\n2. \n');
		await clickEl(lis55()[1]);
		const empty74 = !!ta() && ta().value === '';
		const trail74 = [];
		const origLog74 = console.log;
		console.log = (...a) => { trail74.push(a.map(String).join(' ')); };
		let prevented74 = null;
		try {
		await act(async () => { const ev = new dom.window.KeyboardEvent('keydown', { key: 'a', metaKey: true, bubbles: true, cancelable: true }); ta().dispatchEvent(ev); prevented74 = ev.defaultPrevented; });
		await act(async () => { await sleep(25); });
		} finally { console.log = origLog74; }
		const log74 = JSON.stringify(trail74.filter((l) => l.includes('selall')));
		check('al74: ⌘A on an empty item line goes straight to the whole-document selection', empty74 && prevented74 === true && tint74() && !rootEl.querySelector('.dr-ww-edit') && trail74.some((l) => l.includes('"stage":"expand","empty":true')) && !trail74.some((l) => l.includes('noop-empty')), `empty=${empty74} prevented=${prevented74} tint=${tint74()} log=${log74}`);
		// ⌘C then copies the whole document, the selection stays
		{
		const nav74 = dom.window.navigator;
		const copied74 = [];
		nav74.clipboard = { writeText: async (x) => { copied74.push(x); } };
		try { await winKey74('c', { metaKey: true }); } finally { nav74.clipboard = undefined; }
		check('al74: ⌘C then copies the whole document', copied74[0] === '1. a\n2. \n' && tint74(), JSON.stringify(copied74[0]));
		}
		// (b) a click leaves the soft selection and editing resumes on the clicked line
		await clickEl(lis55()[0]);
		check('al74: a click leaves the whole-document selection', !tint74() && !!ta() && ta().value === 'a', `tint=${tint74()} val=${JSON.stringify(ta()?.value)}`);
		// (c) the trade-off v1.0.41 worried about, now undoable: Delete inside the selection
		// removes everything, ⌘Z brings it back
		await clickEl(lis55()[1]);
		await taKey74('a');
		await winKey74('Backspace');
		await saveNow55();
		const afterDel74 = saved55?.content;
		await winKey74('z', { metaKey: true });
		await saveNow55();
		check('al74: Backspace inside the selection empties the document and ⌘Z restores it', afterDel74 === '' && saved55?.content === '1. a\n2. \n', `afterDelete=${JSON.stringify(afterDel74)} afterUndo=${JSON.stringify(saved55?.content)}`);
		// (d) a non-empty unit keeps the two stages: the first ⌘A selects the unit only
		await scene55('al74-unit', '1. abc\n2. def\n');
		await clickEl(lis55()[0]);
		let preventedUnit = null;
		await act(async () => { const ev = new dom.window.KeyboardEvent('keydown', { key: 'a', metaKey: true, bubbles: true, cancelable: true }); ta().dispatchEvent(ev); preventedUnit = ev.defaultPrevented; });
		await act(async () => { await sleep(25); });
		check('al74: on a non-empty line the first ⌘A still selects that unit only (native, not expanded)', preventedUnit === false && !tint74() && !!ta() && ta().value === 'abc', `prevented=${preventedUnit} tint=${tint74()}`);
		await act(async () => { ta().setSelectionRange(0, 3); ta().dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'a', metaKey: true, bubbles: true, cancelable: true })); });
		await act(async () => { await sleep(25); });
		check('al74: …and the second ⌘A expands to the whole document', tint74() && !rootEl.querySelector('.dr-ww-edit'), `tint=${tint74()}`);
		// (e) an empty paragraph line (a blank row) behaves the same
		await scene55('al74-blank', 'para one\n\npara two\n');
		await clickEl(rootEl.querySelector('.dr-ww-blank'));
		if (ta()) await taKey74('a');
		check('al74: ⌘A on an empty paragraph line selects the whole document too', tint74() && !rootEl.querySelector('.dr-ww-edit'), `tint=${tint74()}`);
		}
		// 23) v1.0.87: a click ON the text of the active line keeps the NATIVE caret. User report
		// 2026-11-24 (log: `caret:hit 125` + `activate {"same":true,"unit":3,"kind":"para","caret":125}`
		// four times): clicking the middle of the active paragraph line's text put the caret at its
		// end. caretRangeFromPoint answers a point over a textarea with its PARENT element, the walk
		// counted the editor's stale child text node, and "not on a text node → end of the text" won.
		{
			const LONG87 = 'x'.repeat(120) + ' END';
			await scene55('al87-para', 'first\n\n' + LONG87 + '\n\nlast\n');
			const click87 = async (target, x, y, wrapper, off) => {
				// what Chromium answers for a point over the editor: the wrapper, offset = the editor's child index
				dom.window.Document.prototype.caretRangeFromPoint = function () { const r = this.createRange(); try { r.setStart(wrapper, off); } catch { /* not inserted */ } return r; };
				try {
					await act(async () => { target.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true, cancelable: true, clientX: x, clientY: y })); });
					await act(async () => { await sleep(25); });
				} finally { delete dom.window.Document.prototype.caretRangeFromPoint; }
			};
			const trail87 = [];
			const origLog87 = console.log;
			console.log = (...a) => { trail87.push(a.map(String).join(' ')); };
			try {
				// (a) the click lands on the editor's own text — the native caret stands
				const row87 = [...rootEl.querySelectorAll('.dr-ww-para-line[data-ww-unit]')][1];
				await clickEl(row87);
				const ta87 = ta();
				ta87.setSelectionRange(5, 5);
				await click87(ta87, 300, 300, ta87.parentElement, 0);
				check('al87: a click on the active line\'s own text leaves the native caret where the browser put it', !!ta87 && ta87.value === LONG87 && ta87.selectionStart === 5 && ta87.selectionEnd === 5, `sel=${ta87 && [ta87.selectionStart, ta87.selectionEnd]} (v1.0.86: ${LONG87.length}, the end)`);
				check('al87: …logged as a native placement, no hit mapping', trail87.some((l) => l.includes('"same":true') && l.includes('"caret":"native"')) && !trail87.some((l) => l.includes('caret:hit ' + LONG87.length)), JSON.stringify(trail87.filter((l) => l.includes('selall') === false && /caret|activate/.test(l)).slice(-3)));
				// (c) a click in the row's PADDING (outside the editor) still refocuses and maps:
				//     left of the editor → start, right of it → end
				ta87.setSelectionRange(7, 7);
				await click87(ta87.parentElement, 21, 300, ta87.parentElement, 0); // the ACTIVE wrapper (the idle row element is gone)
				check('al87: a click in the active row\'s left padding puts the caret at the start', ta87.selectionStart === 0, `sel=${ta87.selectionStart}`);
				await click87(ta87.parentElement, 990, 300, ta87.parentElement, 1);
				check('al87: a click in the active row\'s right padding puts the caret at the end', ta87.selectionStart === LONG87.length, `sel=${ta87.selectionStart} (v1.0.86: 0 — the editor text no longer counted)`);
				// (d) the same for an active list item
				await scene55('al87-item', '1. alpha beta\n2. gamma\n');
				await clickEl(lis55()[0]);
				const taItem87 = ta();
				taItem87.setSelectionRange(3, 3);
				await click87(taItem87, 300, 300, taItem87.parentElement, 1);
				check('al87: a click on the active item\'s own text keeps the native caret too', taItem87.value === 'alpha beta' && taItem87.selectionStart === 3, `sel=${taItem87.selectionStart}`);
			} finally { console.log = origLog87; }
		console.log(trail87.filter((l) => /^(PASS|FAIL): al87/.test(l)).join('\n')); // the checks ran with console.log captured: echo their verdicts
		}
	}
	routeHandlers.delete('/save');
	files.delete('/tmp/al58.md');
	localStorage.setItem('dsh-doc-reader:settings', JSON.stringify({ mdWysiwyg: false }));
}

// ---------- ai: inline AI edit (v1.0.75) ----------
{
	const setArea = Object.getOwnPropertyDescriptor(dom.window.HTMLTextAreaElement.prototype, 'value').set;
	const setSelect = Object.getOwnPropertyDescriptor(dom.window.HTMLSelectElement.prototype, 'value').set;
	const settingsOf = () => JSON.parse(localStorage.getItem('dsh-doc-reader:settings') ?? '{}');
	const freshScene = async (key, path, body, wysiwyg) => {
		await act(async () => { root.render(React.createElement('div')); }); // unmount: cleanup stashes session + draft
		localStorage.removeItem('dsh-doc-reader:session');
		for (const k of Object.keys(localStorage)) if (k.startsWith('dsh-doc-reader:draft:')) localStorage.removeItem(k);
		localStorage.setItem('dsh-doc-reader:settings', JSON.stringify({ mdWysiwyg: !!wysiwyg }));
		files.set(path, { status: 200, body });
		await act(async () => { root.render(React.createElement(Panel, { key })); }); // remount: settings are read at mount
		await typeIntoPath(path);
		await act(async () => { await sleep(120); });
		await act(async () => { btnByTitle('panel.editDocument').dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
		await act(async () => { await sleep(40); });
	};
	const selectIn = async (area, a, b) => {
		area.focus();
		area.setSelectionRange(a, b);
		await act(async () => { document.dispatchEvent(new dom.window.Event('selectionchange')); });
		await act(async () => { await sleep(230); });
	};
	const click = (el) => act(async () => { el.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
	const q = (sel) => rootEl.querySelector(sel);
	const closeDialog = () => click([...rootEl.querySelectorAll('button')].find((b) => (b.getAttribute('aria-label') || b.getAttribute('title')) === 'panel.close'));
	// the overlay caches the model catalog per page load — stage it BEFORE the first dialog opens
	routeHandlers.set('/translate-models', async () => respond(200, JSON.stringify({ providers: [{ name: 'prov-a', models: ['model-x'] }] })));
	let aiReplyText = 'REPLACED';
	const aiPosts = []; // every body the dialog posted, in order
	const mockAi = (text) => { aiReplyText = text; }; // the /ai handler answers with aiReplyText
	const recordAi = async (url, opts) => { aiPosts.push(JSON.parse(opts.body)); return respond(200, JSON.stringify({ ok: true, text: aiReplyText })); };
	routeHandlers.set('/ai', recordAi);
	const lastPost = () => aiPosts[aiPosts.length - 1];
	const openAi = async (area, a, b) => {
		await selectIn(area, a, b);
		await click(q('[data-selbar-action="ai"]'));
		await act(async () => { await sleep(30); });
	};
	// A. source editor
	const SRC = 'first para\n\nsecond para SEARCHTOKEN tail\n\nthird para\n';
	await freshScene('ai-src', '/tmp/ai-src.md', SRC, false);
	const area = q('.dr-editor');
	check('ai: source editor mounted', !!area);
	if (area) {
		const a = SRC.indexOf('SEARCHTOKEN');
		const b = a + 'SEARCHTOKEN'.length;
		await selectIn(area, a, b);
		check('ai: edit mode shows the AI action next to the other four and the six format buttons', q('[data-doc-reader-selbar]')?.querySelectorAll('button').length === 11 && !!q('[data-selbar-action="ai"]'));
		mockAi('REPLACED');
		await click(q('[data-selbar-action="ai"]'));
		await act(async () => { await sleep(30); });
		check('ai: dialog opens with the selection and does not auto-run', q('[data-doc-reader-ai-source]')?.textContent === 'SEARCHTOKEN' && aiPosts.length === 0);
		check('ai: six instruction chips, rewrite pressed by default', rootEl.querySelectorAll('[data-doc-reader-ai-mode]').length === 6 && q('[data-doc-reader-ai-mode="rewrite"]')?.getAttribute('aria-pressed') === 'true');
		check('ai: nothing to apply before a run', !q('[data-doc-reader-ai-replace]') && !q('[data-doc-reader-ai-insert]'));
		await click(q('[data-doc-reader-ai-run]'));
		await act(async () => { await sleep(60); });
		let posted = lastPost();
		check('ai: run posts text + mode + bounded context, no model override by default', posted?.text === 'SEARCHTOKEN' && posted?.mode === 'rewrite' && !('instruction' in posted) && posted?.context?.title === 'ai-src.md' && posted?.context?.before === 'first para\n\nsecond para ' && !('provider' in posted), JSON.stringify(posted));
		check('ai: result is shown with replace / insert actions', q('[data-doc-reader-ai-result]')?.textContent === 'REPLACED' && !!q('[data-doc-reader-ai-replace]') && !!q('[data-doc-reader-ai-insert]'));
		await click(q('[data-doc-reader-ai-replace]'));
		await act(async () => { await sleep(40); });
		check('ai: replace swaps the selection in the draft and closes the dialog', area.value === SRC.replace('SEARCHTOKEN', 'REPLACED') && !q('[data-doc-reader-ai]'), JSON.stringify(area.value));
		check('ai: applied status mentions undo', q('.dr-status')?.textContent.includes('panel.aiApplied'), q('.dr-status')?.textContent);
		const z = new dom.window.KeyboardEvent('keydown', { key: 'z', metaKey: true, bubbles: true, cancelable: true });
		await act(async () => { area.dispatchEvent(z); await sleep(20); }); // typed in the editor: the event bubbles to the window listener
		check('ai: the first ⌘Z after a replacement undoes exactly that edit', z.defaultPrevented === true && area.value === SRC && area.value.slice(area.selectionStart, area.selectionEnd) === 'SEARCHTOKEN', JSON.stringify(area.value));
		const z2 = new dom.window.KeyboardEvent('keydown', { key: 'z', metaKey: true, bubbles: true, cancelable: true });
		await act(async () => { area.dispatchEvent(z2); });
		check('ai: a second ⌘Z is left to the native history', z2.defaultPrevented === false && area.value === SRC);
		// review finding: ⌘Z in ANOTHER field must stay that field's own undo
		{
			await act(async () => { area.setSelectionRange(0, 5); area.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'z', metaKey: true, bubbles: true, cancelable: true })); }); // redo the AI edit is not needed: make a fresh AI replacement
			const zOther = new dom.window.KeyboardEvent('keydown', { key: 'z', metaKey: true, bubbles: true, cancelable: true });
			const pathBox = rootEl.querySelector('.dr-path');
			const beforeOther = area.value;
			await act(async () => { pathBox.dispatchEvent(zOther); await sleep(20); });
			check('review: ⌘Z in another field is not intercepted and leaves the draft alone', zOther.defaultPrevented === false && area.value === beforeOther, JSON.stringify(area.value));
		}
		// custom instruction: required, sent as-is, Enter runs
		await openAi(area, a, b);
		const postsBefore = aiPosts.length;
		await click(q('[data-doc-reader-ai-mode="custom"]'));
		await click(q('[data-doc-reader-ai-run]'));
		check('ai: custom mode refuses to run without an instruction', aiPosts.length === postsBefore && q('[data-doc-reader-ai-error]')?.textContent.includes('panel.aiEmptyInstruction'));
		const instr = q('[data-doc-reader-ai-instruction]');
		await act(async () => { setArea.call(instr, 'make it terse'); instr.dispatchEvent(new dom.window.Event('input', { bubbles: true })); });
		await act(async () => { instr.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })); });
		await act(async () => { await sleep(60); });
		posted = lastPost();
		check('ai: Enter runs the custom instruction', posted?.mode === 'custom' && posted?.instruction === 'make it terse', JSON.stringify(posted));
		// stale guard: the draft moved under the captured range while waiting
		const MOVED = SRC.replace('SEARCHTOKEN', 'OTHERWORD1');
		await act(async () => { setArea.call(area, MOVED); area.dispatchEvent(new dom.window.Event('input', { bubbles: true })); });
		await click(q('[data-doc-reader-ai-replace]'));
		check('ai: a moved selection is refused and nothing is written', !!q('[data-doc-reader-ai-stale]') && area.value === MOVED);
		// insert-after keeps the selection and appends the result behind it
		await closeDialog();
		await act(async () => { setArea.call(area, SRC); area.dispatchEvent(new dom.window.Event('input', { bubbles: true })); });
		mockAi('INSERTED');
		await openAi(area, a, b);
		await click(q('[data-doc-reader-ai-run]'));
		await act(async () => { await sleep(60); });
		await click(q('[data-doc-reader-ai-insert]'));
		await act(async () => { await sleep(40); });
		check('ai: insert-after keeps the selection and appends behind it (Latin words kept apart)', area.value === SRC.replace('SEARCHTOKEN', 'SEARCHTOKEN INSERTED') && !q('[data-doc-reader-ai]'), JSON.stringify(area.value));
		// model picker: defaults to the DSH default model; a choice is persisted and sent
		await openAi(area, a, b);
		await act(async () => { await sleep(40); });
		const picker = q('[data-doc-reader-ai-model]');
		check('ai: model picker defaults to the DSH default model', picker?.value === '' && [...(picker?.options ?? [])].some((o) => o.value === 'prov-a::model-x' && o.textContent === 'prov-a / model-x'));
		await act(async () => { setSelect.call(picker, 'prov-a::model-x'); picker.dispatchEvent(new dom.window.Event('change', { bubbles: true })); });
		check('ai: the model choice is persisted in settings', settingsOf().aiModel === 'prov-a::model-x', localStorage.getItem('dsh-doc-reader:settings'));
		await click(q('[data-doc-reader-ai-run]'));
		await act(async () => { await sleep(60); });
		posted = lastPost();
		check('ai: a chosen model is sent explicitly', posted?.provider === 'prov-a' && posted?.model === 'model-x', JSON.stringify(posted));
		// a Host failure is surfaced with its message
		routeHandlers.set('/ai', async () => respond(502, JSON.stringify({ error: 'AI 编辑服务不可用(DSH LLM 服务缺席)' })));
		await click(q('[data-doc-reader-ai-run]'));
		await act(async () => { await sleep(60); });
		check('ai: a Host failure is surfaced in the dialog', q('[data-doc-reader-ai-error]')?.textContent.includes('DSH LLM') && !q('[data-doc-reader-ai-replace]'));
		await closeDialog();
		routeHandlers.set('/ai', recordAi); // back to the recording handler for the WYSIWYG scene
		check('ai: Escape-free close leaves the draft untouched', area.value === SRC.replace('SEARCHTOKEN', 'SEARCHTOKEN INSERTED'));
	}
	// B. WYSIWYG editor
	const WW = 'intro line\n\npara with TOKEN here\n\noutro\n';
	await freshScene('ai-ww', '/tmp/ai-ww.md', WW, true);
	const blocks = [...rootEl.querySelectorAll('.dr-ww-block')].filter((b) => !b.classList.contains('dr-ww-empty'));
	check('ai-ww: three blocks rendered', blocks.length === 3, `got ${blocks.length}`);
	if (blocks[1]) {
		await click(blocks[1]);
		await act(async () => { await sleep(30); });
		let ta = q('.dr-ww-edit');
		check('ai-ww: clicking the paragraph mounts its editor', !!ta && ta.value === 'para with TOKEN here', ta?.value);
		if (ta) {
			const a = 'para with '.length;
			mockAi('SWAPPED');
			const wwBase = aiPosts.length;
			await openAi(ta, a, a + 5);
			check('ai-ww: AI action available in the WYSIWYG editor', !!q('[data-doc-reader-ai]'));
			await click(q('[data-doc-reader-ai-run]'));
			await act(async () => { await sleep(60); });
			check('ai-ww: the unit selection is sent with document context', aiPosts.length === wwBase + 1 && lastPost()?.text === 'TOKEN' && lastPost()?.context?.before === 'intro line\n\npara with ', JSON.stringify(lastPost()));
			await click(q('[data-doc-reader-ai-replace]'));
			await act(async () => { await sleep(60); });
			ta = q('.dr-ww-edit');
			check('ai-ww: the replacement lands in the active unit', ta?.value === 'para with SWAPPED here' && !q('[data-doc-reader-ai]'), ta?.value);
			let savedBody = null;
			routeHandlers.set('/save', async (url, opts) => { if (opts.method !== 'POST') return null; savedBody = JSON.parse(opts.body); return respond(200, JSON.stringify({ ok: true })); });
			await click(btnByTitle('panel.save'));
			await act(async () => { await sleep(40); });
			check('ai-ww: the saved draft differs from the file only at the selection', savedBody?.content === WW.replace('TOKEN', 'SWAPPED'), JSON.stringify(savedBody?.content));
			routeHandlers.delete('/save');
			// ⌘Z through the WYSIWYG whole-document undo stack (the AI edit is its own step)
			await act(async () => { ta.setSelectionRange(0, 0); ta.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'z', metaKey: true, bubbles: true, cancelable: true })); });
			await act(async () => { await sleep(60); });
			check('ai-ww: ⌘Z restores the pre-AI text through the WYSIWYG undo stack', q('.dr-ww-edit')?.value === 'para with TOKEN here', q('.dr-ww-edit')?.value);
		}
	}
	routeHandlers.delete('/ai');
	routeHandlers.delete('/translate-models');
	routeHandlers.delete('/save');
	files.delete('/tmp/ai-src.md');
	files.delete('/tmp/ai-ww.md');
	localStorage.setItem('dsh-doc-reader:settings', JSON.stringify({ mdWysiwyg: false }));
}

// ---------- note: chat "save as note" action (v1.0.76) ----------
{
	const Action = componentRefs['conversation.chat.assistant-actions'];
	check('note: assistant-actions component registered', typeof Action === 'function');
	const Card = componentRefs['conversation.chat.commandview'];
	check('note: the /note command card reuses the clickable-path card', typeof Card === 'function');
	if (typeof Action === 'function') {
		const host = document.createElement('div');
		document.body.appendChild(host);
		const actionRoot = createRoot(host);
		const notePath = '/tmp/对话摘录/2026-11-24-笔记.md';
		let posted = null;
		routeHandlers.set('/notes/save', async (url, opts) => { posted = JSON.parse(opts.body); return respond(200, JSON.stringify({ ok: true, path: notePath })); });
		await act(async () => { actionRoot.render(React.createElement(Action, { messageId: 'm-7', sessionId: 's-3' })); });
		const btn = host.querySelector('[data-doc-reader-note-action]');
		check('note: renders one icon button with its own stylesheet', !!btn && btn.getAttribute('data-doc-reader-note-action') === 'idle' && btn.getAttribute('aria-label') === 'panel.saveAsNote' && host.querySelectorAll('button').length === 1 && !!host.querySelector('style'), host.innerHTML.slice(0, 120));
		await act(async () => { btn.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
		await act(async () => { await sleep(40); });
		check('note: the click posts kind + session + message (the answer text is read on the Host)', JSON.stringify(posted) === JSON.stringify({ kind: 'answer', sessionId: 's-3', messageId: 'm-7' }), JSON.stringify(posted));
		const savedBtn = host.querySelector('[data-doc-reader-note-action="saved"]');
		check('note: success turns the button into "open the note"', !!savedBtn && savedBtn.getAttribute('data-saved') === '1' && savedBtn.getAttribute('aria-label') === 'panel.noteSavedOpen');
		files.set(notePath, { status: 200, body: '# 来自对话的笔记\n' });
		await act(async () => { savedBtn.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
		await act(async () => { await sleep(120); });
		check('note: a second click opens the saved note in the reader panel', rootEl.querySelector('.dr-rename-name')?.textContent === '2026-11-24-笔记.md', rootEl.querySelector('.dr-rename-name')?.textContent);
		// failure: the Host's reason is shown, then the button recovers
		routeHandlers.set('/notes/save', async () => respond(404, JSON.stringify({ error: 'answer not found in the session log' })));
		await act(async () => { actionRoot.render(React.createElement(Action, { messageId: 'm-8', sessionId: 's-3', key: 'second' })); });
		const btn2 = host.querySelector('[data-doc-reader-note-action]');
		await act(async () => { btn2.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
		await act(async () => { await sleep(40); });
		check('note: a Host failure surfaces its reason on the button', host.querySelector('[data-doc-reader-note-action="failed"]')?.getAttribute('aria-label') === 'panel.noteSaveFailed: answer not found in the session log', host.querySelector('[data-doc-reader-note-action]')?.getAttribute('aria-label'));
		await act(async () => { await sleep(3200); });
		check('note: the button recovers to idle after a failure', host.querySelector('[data-doc-reader-note-action]')?.getAttribute('data-doc-reader-note-action') === 'idle');
		routeHandlers.delete('/notes/save');
		files.delete(notePath);
		await act(async () => { actionRoot.unmount(); });
	}
	// the reader's own ⚙ dialog exposes the same two Host switches
	{
		const cfgPosts = [];
		let cfgState = { noteToolEnabled: false, noteWriteConfirm: 'first' };
		routeHandlers.set('/config', async (url, opts) => {
			if (opts.method === 'POST') { const patch = JSON.parse(opts.body); cfgPosts.push(patch); Object.assign(cfgState, patch); }
			return respond(200, JSON.stringify(cfgState));
		});
		localStorage.removeItem('dsh-doc-reader:session');
		for (const k of Object.keys(localStorage)) if (k.startsWith('dsh-doc-reader:draft:')) localStorage.removeItem(k);
		localStorage.setItem('dsh-doc-reader:settings', JSON.stringify({ mdWysiwyg: false }));
		files.set('/tmp/note-settings.md', { status: 200, body: 'x\n' });
		await act(async () => { root.render(React.createElement('div')); });
		await act(async () => { root.render(React.createElement(Panel, { key: 'note-settings' })); });
		await typeIntoPath('/tmp/note-settings.md');
		await act(async () => { await sleep(120); });
		await act(async () => { btnByTitle('panel.settings').dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
		await act(async () => { await sleep(80); });
		const toolBox = rootEl.querySelector('[data-doc-reader-note-tool]');
		check('note-ui: the ⚙ dialog shows the write switch OFF and hides the policy while off', !!toolBox && toolBox.checked === false && !rootEl.querySelector('[data-doc-reader-note-confirm-panel]'));
	await act(async () => { toolBox.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
	await act(async () => { await sleep(80); });
	const policy = rootEl.querySelector('[data-doc-reader-note-confirm-panel]');
	check('note-ui: switching it on reveals the policy select — and posts nothing yet (the overlay is a draft)', cfgPosts.length === 0 && !!policy && policy.value === 'first', JSON.stringify(cfgPosts));
	const setSel = Object.getOwnPropertyDescriptor(dom.window.HTMLSelectElement.prototype, 'value').set;
	await act(async () => { setSel.call(policy, 'always'); policy.dispatchEvent(new dom.window.Event('change', { bubbles: true })); });
	await act(async () => { await sleep(80); });
	check('note-ui: the policy select is a draft too', cfgPosts.length === 0 && policy.value === 'always', JSON.stringify(cfgPosts));
	await act(async () => { [...rootEl.querySelectorAll('button')].find((b) => (b.getAttribute('aria-label') || b.getAttribute('title')) === 'panel.save')?.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
	await act(async () => { await sleep(120); });
	check('note-ui: Save posts both security switches, in order', cfgPosts.length === 2 && cfgPosts[0].noteToolEnabled === true && cfgPosts[1].noteWriteConfirm === 'always', JSON.stringify(cfgPosts));
	// review finding: Cancel after toggling a security switch must leave the Host as it was
	await act(async () => { btnByTitle('panel.settings').dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
	await act(async () => { await sleep(80); });
	const toolBox2 = rootEl.querySelector('[data-doc-reader-note-tool]');
	check('review: reopening the ⚙ overlay shows what the Host really has (switch ON)', !!toolBox2 && toolBox2.checked === true && rootEl.querySelector('[data-doc-reader-note-confirm-panel]')?.value === 'always', String(toolBox2?.checked));
	await act(async () => { toolBox2.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
	await act(async () => { await sleep(60); });
	check('review: toggling it OFF in the overlay is still only a draft', cfgPosts.length === 2 && toolBox2.checked === false, JSON.stringify(cfgPosts));
	await act(async () => { [...rootEl.querySelectorAll('button')].find((b) => b.getAttribute('title') === 'panel.close' && b.textContent === 'panel.cancel')?.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); }); // the cancel button: title "close", label "cancel"
	await act(async () => { await sleep(60); });
	check('review: Cancel discards the toggled security switch — the Host keeps it ON', cfgPosts.length === 2 && cfgState.noteToolEnabled === true && !rootEl.querySelector('[data-doc-reader-note-tool]'), JSON.stringify(cfgState));
		routeHandlers.delete('/config');
		files.delete('/tmp/note-settings.md');
	}
	// SSE: a `change` for a file the plugin wrote itself refreshes the notes tree
	{
		const instances = [];
		class FakeEventSource {
			constructor(url) { this.url = String(url); this.onmessage = null; instances.push(this); }
			close() { this.closed = true; }
		}
		global.EventSource = FakeEventSource;
		localStorage.removeItem('dsh-doc-reader:session');
		for (const k of Object.keys(localStorage)) if (k.startsWith('dsh-doc-reader:draft:')) localStorage.removeItem(k);
		localStorage.setItem('dsh-doc-reader:settings', JSON.stringify({ mdWysiwyg: false }));
		const rootDir = '/tmp/note-tree-root';
		files.set(`${rootDir}/a.md`, { status: 200, body: 'one\n' });
		files.set('/tmp/note-tree-open.md', { status: 200, body: 'open doc\n' });
		let lists = 0;
		routeHandlers.set('/list', async (url) => { if (url.includes(encodeURIComponent(rootDir))) { lists += 1; return respond(200, JSON.stringify({ path: rootDir, entries: [{ path: `${rootDir}/a.md`, name: 'a.md', directory: false, size: 1 }], truncated: false })); } return null; });
		routeHandlers.set('/config', async () => respond(200, JSON.stringify({ notesDir: rootDir })));
		await act(async () => { root.render(React.createElement('div')); }); // unmount: cleanup stashes session + draft
		await act(async () => { root.render(React.createElement(Panel, { key: 'note-tree' })); }); // remount: settings are read at mount
		await typeIntoPath('/tmp/note-tree-open.md');
		await act(async () => { await sleep(200); });
		const live = instances.find((i) => !i.closed && i.onmessage);
		check('note-tree: the panel subscribes to the event stream', !!live, instances.map((i) => i.url).join(' | '));
		const before = lists;
		if (live) await act(async () => { live.onmessage({ data: JSON.stringify({ type: 'change', path: `${rootDir}/对话摘录/new.md` }) }); });
		await act(async () => { await sleep(200); });
		check('note-tree: a plugin-written note refreshes the notes tree', lists > before, `${before} → ${lists}`);
		check('note-tree: the event does not switch the open document', rootEl.querySelector('.dr-rename-name')?.textContent === 'note-tree-open.md' && !rootEl.querySelector('.dr-external'), rootEl.querySelector('.dr-rename-name')?.textContent);
		routeHandlers.delete('/list');
		routeHandlers.delete('/config');
		files.delete(`${rootDir}/a.md`);
		files.delete('/tmp/note-tree-open.md');
		delete global.EventSource;
	}
}

// ---------- diff: external (AI) changes — diff + three-way merge (v1.0.78) ----------
{
	const D = window.__docReaderDiff;
	check('diff: the test seam exposes diffLines / merge3 / unifiedDiff', !!(D && typeof D.diffLines === 'function' && typeof D.merge3 === 'function' && typeof D.unifiedDiff === 'function'));
	if (D) {
		const show = (d) => d.filter((x) => x.type !== 'same').map((x) => `${x.type}:${x.text}`).join(' ');
		const rebuild = (d, keep) => d.filter((x) => x.type === 'same' || x.type === keep).map((x) => x.text).join('');
		let d = D.diffLines('a\nb\nc\n', 'a\nB\nc\n');
		check('diff: a replaced line is del + add inside its context', show(d) === 'del:b\n add:B\n' && d.length === 4 && d[0].type === 'same' && d[0].text === 'a\n', show(d));
		check('diff: same+del rebuilds a, same+add rebuilds b', rebuild(d, 'del') === 'a\nb\nc\n' && rebuild(d, 'add') === 'a\nB\nc\n');
		check('diff: pure insertion / pure deletion', show(D.diffLines('a\nc\n', 'a\nb\nc\n')) === 'add:b\n' && show(D.diffLines('a\nb\nc\n', 'a\nc\n')) === 'del:b\n');
		check('diff: empty inputs', D.diffLines('', '').length === 0 && show(D.diffLines('', 'x\n')) === 'add:x\n' && show(D.diffLines('x\n', '')) === 'del:x\n');
		check('diff: a last line without its newline', show(D.diffLines('a\nb', 'a\nB')) === 'del:b add:B' && show(D.diffLines('a\nb\n', 'a\nb')) === 'del:b\n add:b');
		d = D.diffLines('a\r\nb\r\nc\r\n', 'a\r\nB\r\nc\r\n');
		check('diff: CRLF terminators ride on their lines', show(d) === 'del:b\r\n add:B\r\n' && rebuild(d, 'add') === 'a\r\nB\r\nc\r\n', show(d));
		check('diff: one line, both sides different / identical', show(D.diffLines('x', 'y')) === 'del:x add:y' && show(D.diffLines('x\ny', 'x\ny')) === '');
		// validity + minimality against a reference LCS on seeded random inputs (reproducible)
		const refEdits = (A, B) => {
			const n = A.length, m = B.length;
			const dp = Array.from({ length: n + 1 }, () => new Int32Array(m + 1));
			for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) dp[i][j] = A[i] === B[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
			return n + m - 2 * dp[0][0];
		};
		let seed = 20261124;
		const rnd = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
		let bad = null;
		let cases = 0;
		for (let t = 0; t < 400 && !bad; t++) {
			const alpha = 1 + Math.floor(rnd() * 4);
			const cut = rnd() < 0.3;
			const A = Array.from({ length: Math.floor(rnd() * 16) }, () => `${Math.floor(rnd() * alpha)}\n`);
			const B = Array.from({ length: Math.floor(rnd() * 16) }, () => `${Math.floor(rnd() * alpha)}\n`);
			if (cut) { if (A.length) A[A.length - 1] = A[A.length - 1].replace('\n', ''); if (B.length) B[B.length - 1] = B[B.length - 1].replace('\n', ''); }
			const a = A.join('');
			const b = B.join('');
			const r = D.diffLines(a, b);
			const got = r.filter((x) => x.type !== 'same').length;
			const opt = refEdits(A, B);
			if (rebuild(r, 'del') !== a || rebuild(r, 'add') !== b || got !== opt) bad = { a, b, got, opt, diff: show(r) };
			cases++;
		}
		check(`diff: ${cases} seeded random pairs rebuild both sides with the LCS-minimal edit count`, !bad, JSON.stringify(bad));
		// size: one change in a long file is instant; beyond the cap the search stops at a coarse, complete block
		const big = Array.from({ length: 6000 }, (_, i) => `line ${i}\n`).join('');
		let t0 = Date.now();
		const one = D.diffLines(big, big.replace('line 3000\n', 'CHANGED\n'));
		check('diff: one changed line in a 6000-line file → 2 changed rows in under a second', one.filter((x) => x.type !== 'same').length === 2 && Date.now() - t0 < 1000, `${Date.now() - t0}ms`);
		const other = Array.from({ length: 5000 }, (_, i) => `other ${i}\n`).join('');
		t0 = Date.now();
		const coarse = D.diffLines(big, other);
		check('diff: beyond 4000 edits the search gives up in under a second with a complete del+add block', coarse.length === 11000 && rebuild(coarse, 'del') === big && rebuild(coarse, 'add') === other && Date.now() - t0 < 1000, `${coarse.length} rows, ${Date.now() - t0}ms`);
		// unified diff text
		d = D.diffLines('a\nb\nc\n', 'a\nB\nc\n');
		check('unified: hunk header, markers and context', D.unifiedDiff(d) === '@@ -1,3 +1,3 @@\n a\n-b\n+B\n c\n', JSON.stringify(D.unifiedDiff(d)));
		check('unified: nothing changed → empty text', D.unifiedDiff(D.diffLines('a\n', 'a\n')) === '' && D.unifiedDiff(D.diffLines('', '')) === '');
		const u = D.unifiedDiff(D.diffLines('a\nb', 'a\nB'));
		check('unified: a missing final newline is marked', u === '@@ -1,2 +1,2 @@\n a\n-b\n\\ No newline at end of file\n+B\n\\ No newline at end of file\n', JSON.stringify(u));
		const two = D.unifiedDiff(D.diffLines('1\n2\n3\n4\n5\n6\n7\n8\n9\n10\n11\n12\n13\n14\n15\n', '1\nX\n3\n4\n5\n6\n7\n8\n9\n10\n11\n12\n13\n14\nY\n'));
		check('unified: far-apart changes form two hunks with three context lines each', two === '@@ -1,5 +1,5 @@\n 1\n-2\n+X\n 3\n 4\n 5\n@@ -12,4 +12,4 @@\n 12\n 13\n 14\n-15\n+Y\n', JSON.stringify(two));
		check('unified: an insertion at the top of an empty file', D.unifiedDiff(D.diffLines('', 'x\n')) === '@@ -0,0 +1 @@\n+x\n', JSON.stringify(D.unifiedDiff(D.diffLines('', 'x\n'))));
		// merge3
		const BASE = 'p1\np2\np3\np4\np5\n';
		const rep = (s, a, b) => s.replace(a, b);
		let m = D.merge3(BASE, rep(BASE, 'p2', 'P2-disk'), rep(BASE, 'p5', 'P5-mine'));
		check('merge3: different paragraphs changed on the two sides → both kept, 0 conflicts', m.text === 'p1\nP2-disk\np3\np4\nP5-mine\n' && m.conflicts === 0, JSON.stringify(m));
		m = D.merge3(BASE, rep(BASE, 'p2', 'P2-disk'), rep(BASE, 'p2', 'P2-mine'));
		check('merge3: the same paragraph changed differently → mine kept, 1 conflict', m.text === rep(BASE, 'p2', 'P2-mine') && m.conflicts === 1, JSON.stringify(m));
		m = D.merge3(BASE, rep(BASE, 'p2', 'P2-disk'), BASE);
		check('merge3: only the disk changed → the disk version, 0 conflicts', m.text === rep(BASE, 'p2', 'P2-disk') && m.conflicts === 0, JSON.stringify(m));
		m = D.merge3(BASE, BASE, rep(BASE, 'p2', 'P2-mine'));
		check('merge3: only I changed → my draft, 0 conflicts', m.text === rep(BASE, 'p2', 'P2-mine') && m.conflicts === 0, JSON.stringify(m));
		m = D.merge3(BASE, BASE, BASE);
		check('merge3: nothing changed anywhere → the base', m.text === BASE && m.conflicts === 0, JSON.stringify(m));
		m = D.merge3('', 'a\n', 'b\n');
		check('merge3: empty base, both sides added text → conflict, mine kept', m.text === 'b\n' && m.conflicts === 1, JSON.stringify(m));
		m = D.merge3('', 'a\n', '');
		check('merge3: empty base, only the disk has text → the disk', m.text === 'a\n' && m.conflicts === 0, JSON.stringify(m));
		m = D.merge3('', '', 'b\n');
		check('merge3: empty base, only I have text → mine', m.text === 'b\n' && m.conflicts === 0, JSON.stringify(m));
		m = D.merge3('', '', '');
		check('merge3: everything empty → empty, 0 conflicts', m.text === '' && m.conflicts === 0, JSON.stringify(m));
		m = D.merge3('a\r\nb\r\nc\r\n', 'a\r\nB2\r\nc\r\n', 'a\r\nb\r\nC2\r\n');
		check('merge3: CRLF text merges back as CRLF (disk changed line 2, mine line 3)', m.text === 'a\r\nB2\r\nC2\r\n' && m.conflicts === 0, JSON.stringify(m));
		m = D.merge3(BASE, rep(BASE, 'p2', 'P2-disk'), rep(BASE, 'p2\n', 'p2\nmine-insert\n'));
		check('merge3: a line I added right after a paragraph the disk rewrote still merges', m.text === 'p1\nP2-disk\nmine-insert\np3\np4\np5\n' && m.conflicts === 0, JSON.stringify(m));
		m = D.merge3(BASE, rep(BASE, 'p2\n', 'p2\ndisk-ins\n'), rep(BASE, 'p2\n', 'p2\nmine-ins\n'));
		check('merge3: both inserted at the same spot → 1 conflict, my insertion kept', m.text === 'p1\np2\nmine-ins\np3\np4\np5\n' && m.conflicts === 1, JSON.stringify(m));
		m = D.merge3(BASE, rep(BASE, 'p3\n', ''), rep(BASE, 'p3', 'P3-mine'));
		check('merge3: the disk deleted a line I rewrote → 1 conflict, my version kept', m.text === rep(BASE, 'p3', 'P3-mine') && m.conflicts === 1, JSON.stringify(m));
		m = D.merge3(BASE, rep(BASE, 'p3\n', ''), BASE);
		check('merge3: the disk deleted a line, I touched nothing → deleted', m.text === 'p1\np2\np4\np5\n' && m.conflicts === 0, JSON.stringify(m));
		m = D.merge3(BASE, rep(BASE, 'p2', 'SAME'), rep(BASE, 'p2', 'SAME'));
		check('merge3: both sides made the identical change → no conflict', m.text === rep(BASE, 'p2', 'SAME') && m.conflicts === 0, JSON.stringify(m));
		m = D.merge3(BASE, rep(rep(BASE, 'p2', 'P2-disk'), 'p4', 'P4-disk'), rep(rep(BASE, 'p2', 'P2-mine'), 'p4', 'P4-mine'));
		check('merge3: two separate overlapping places → mine kept at both, 2 conflicts', m.text === 'p1\nP2-mine\np3\nP4-mine\np5\n' && m.conflicts === 2, JSON.stringify(m));
	}
	// ---- UI: the conflict bar's "View changes" → DiffOverlay ----
	const setArea = Object.getOwnPropertyDescriptor(dom.window.HTMLTextAreaElement.prototype, 'value').set;
	const click = (el) => act(async () => { el.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
	const q = (sel) => rootEl.querySelector(sel);
	const qa = (sel) => [...rootEl.querySelectorAll(sel)];
	const typeIn = async (area, text) => { await act(async () => { setArea.call(area, text); area.dispatchEvent(new dom.window.Event('input', { bubbles: true })); }); };
	const instances = [];
	class FakeEventSource {
		constructor(url) { this.url = String(url); this.onmessage = null; instances.push(this); }
		close() { this.closed = true; }
	}
	global.EventSource = FakeEventSource;
	const scene = async (key, path, body, wysiwyg) => {
		await act(async () => { root.render(React.createElement('div')); }); // unmount: cleanup stashes session + draft
		localStorage.removeItem('dsh-doc-reader:session');
		for (const k of Object.keys(localStorage)) if (k.startsWith('dsh-doc-reader:draft:')) localStorage.removeItem(k);
		localStorage.setItem('dsh-doc-reader:settings', JSON.stringify({ mdWysiwyg: !!wysiwyg }));
		files.set(path, { status: 200, body });
		await act(async () => { root.render(React.createElement(Panel, { key })); }); // remount: settings are read at mount
		await typeIntoPath(path);
		await act(async () => { await sleep(120); });
		await click(btnByTitle('panel.editDocument'));
		await act(async () => { await sleep(40); });
	};
	const diskChange = async (path, body) => { // the file is rewritten on disk and the watcher reports it
		files.set(path, { status: 200, body });
		const live = instances.find((i) => !i.closed && i.onmessage && i.url.includes(encodeURIComponent(path)));
		await act(async () => { live.onmessage({ data: JSON.stringify({ type: 'change', path }) }); });
		await act(async () => { await sleep(60); });
	};
	const openDiff = async () => {
		await click(q('[data-doc-reader-diff-open]'));
		await act(async () => { await sleep(60); });
	};
	const rowsOf = (kind) => qa(`[data-doc-reader-diff-row="${kind}"]`).map((r) => r.textContent.slice(1));
	const SRC = '# Title\n\npara one\n\npara two\n\npara three\n\npara four\n';
	const DISK1 = SRC.replace('para two', 'para two (AI rewrote this)');
	const MINE1 = SRC.replace('para four', 'para four (mine)');
	const MERGED1 = '# Title\n\npara one\n\npara two (AI rewrote this)\n\npara three\n\npara four (mine)\n';
	// A. source editor: non-overlapping changes merge cleanly
	await scene('diff-src', '/tmp/diff-src.md', SRC, false);
	const area = q('.dr-editor');
	check('diff-ui: source editor mounted', !!area);
	if (area) {
		await typeIn(area, MINE1);
		await diskChange('/tmp/diff-src.md', DISK1);
		let bar = q('.dr-external');
		check('diff-ui: the conflict bar offers "View changes" next to reload / keep editing', !!bar && !!bar.querySelector('[data-doc-reader-diff-open]') && bar.textContent.includes('panel.reloadNow') && bar.textContent.includes('panel.keepEditing'), bar?.textContent);
		await openDiff();
		check('diff-ui: the dialog opens with the disk version', q('[data-doc-reader-diff]')?.getAttribute('data-doc-reader-diff') === 'ready', q('[data-doc-reader-diff]')?.outerHTML.slice(0, 160));
		// the body is disk-versus-draft: the disk's rewrite is an added line, and so is the untouched paragraph my draft changed
		check('diff-ui: the disk\'s new lines are listed as added, mine as removed', rowsOf('add').join('|') === 'para two (AI rewrote this)|para four' && rowsOf('del').join('|') === 'para two|para four (mine)', `${rowsOf('add')} / ${rowsOf('del')}`);
		check('diff-ui: the counts name both sides', q('[data-doc-reader-diff-count="del"]')?.textContent === '- 2 panel.diffLegendDel' && q('[data-doc-reader-diff-count="add"]')?.textContent === '+ 2 panel.diffLegendAdd', `${q('[data-doc-reader-diff-count="del"]')?.textContent} / ${q('[data-doc-reader-diff-count="add"]')?.textContent}`);
		check('diff-ui: a long unchanged run collapses into a clickable gap row', q('[data-doc-reader-diff-gap]')?.getAttribute('data-doc-reader-diff-gap') === '1' && qa('[data-doc-reader-diff-row="same"]').length === 6, `${q('[data-doc-reader-diff-gap]')?.outerHTML} / ${qa('[data-doc-reader-diff-row="same"]').length}`);
		await click(q('[data-doc-reader-diff-gap]'));
		check('diff-ui: clicking the gap shows the hidden lines', !q('[data-doc-reader-diff-gap]') && qa('[data-doc-reader-diff-row="same"]').length === 7, String(qa('[data-doc-reader-diff-row="same"]').length));
		check('diff-ui: removed / added rows carry different theme-token colors and backgrounds', /state-error-primary/.test(q('[data-doc-reader-diff-row="del"]')?.getAttribute('style') ?? '') && /file-diff-deleted-bg/.test(q('[data-doc-reader-diff-row="del"]')?.getAttribute('style') ?? '') && /state-success-primary/.test(q('[data-doc-reader-diff-row="add"]')?.getAttribute('style') ?? '') && /file-diff-added-bg/.test(q('[data-doc-reader-diff-row="add"]')?.getAttribute('style') ?? ''), q('[data-doc-reader-diff-row="del"]')?.getAttribute('style'));
		await click(q('[data-doc-reader-diff-merge]'));
		await act(async () => { await sleep(60); });
		check('diff-ui: "Merge both" writes the merged text into the draft and closes bar + dialog', area.value === MERGED1 && !q('.dr-external') && !q('[data-doc-reader-diff]'), JSON.stringify(area.value));
		check('diff-ui: the merged status is flashed', q('.dr-status')?.textContent.includes('panel.diffMerged'), q('.dr-status')?.textContent);
		// saving now goes through in one go: the disk version is the merged draft's baseline
		let saved = null;
		routeHandlers.set('/save', async (url, opts) => { if (opts.method !== 'POST') return null; saved = JSON.parse(opts.body); return respond(200, JSON.stringify({ ok: true })); });
		await click(btnByTitle('panel.save'));
		await act(async () => { await sleep(40); });
		check('diff-ui: the save carries the merged draft on the disk baseline (no 409 round-trip)', saved?.content === MERGED1 && saved?.baseContent === DISK1, JSON.stringify(saved));
		routeHandlers.delete('/save');
		// ⌘Z takes the merge back as one step (the AI-edit undo path)
		const z = new dom.window.KeyboardEvent('keydown', { key: 'z', metaKey: true, bubbles: true, cancelable: true });
		await act(async () => { area.dispatchEvent(z); await sleep(20); }); // typed in the editor (the listener only answers keystrokes from inside it)
		check('diff-ui: ⌘Z restores the pre-merge draft in one step', z.defaultPrevented === true && area.value === MINE1, JSON.stringify(area.value));
	}
	// B. source editor: both sides changed the same paragraph → conflict notice, mine kept
	await scene('diff-conf', '/tmp/diff-conf.md', SRC, false);
	const area2 = q('.dr-editor');
	if (area2) {
		await typeIn(area2, SRC.replace('para one', 'para one (mine)'));
		await diskChange('/tmp/diff-conf.md', SRC.replace('para one', 'para one (AI)'));
		await openDiff();
		check('diff-ui: a conflicting paragraph shows as removed (mine) + added (disk)', rowsOf('del').join('|') === 'para one (mine)' && rowsOf('add').join('|') === 'para one (AI)', `${rowsOf('del')} / ${rowsOf('add')}`);
		await click(q('[data-doc-reader-diff-merge]'));
		await act(async () => { await sleep(60); });
		check('diff-ui: a conflicting merge keeps my paragraph, clears the bar and reports the count', area2.value === SRC.replace('para one', 'para one (mine)') && !q('.dr-external') && q('[data-doc-reader-diff]')?.getAttribute('data-doc-reader-diff') === 'done' && q('[data-doc-reader-diff-merged]')?.getAttribute('data-doc-reader-diff-merged') === '1' && q('[data-doc-reader-diff-merged]')?.textContent.includes('panel.diffMergedConflicts'), JSON.stringify(q('[data-doc-reader-diff-merged]')?.textContent));
		await click(q('[data-doc-reader-diff-done]'));
		await act(async () => { await sleep(30); });
		check('diff-ui: acknowledging the conflict notice closes the dialog', !q('[data-doc-reader-diff]') && area2.value === SRC.replace('para one', 'para one (mine)'));
	}
	// C. keep my draft / use disk version / Esc / backdrop
	await scene('diff-keep', '/tmp/diff-keep.md', SRC, false);
	const area3 = q('.dr-editor');
	if (area3) {
		await typeIn(area3, MINE1);
		await diskChange('/tmp/diff-keep.md', DISK1);
		await openDiff();
		await act(async () => { window.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
		check('diff-ui: Esc closes the dialog and leaves the bar', !q('[data-doc-reader-diff]') && !!q('.dr-external'));
		await openDiff();
		await click(q('[data-doc-reader-diff]').parentElement); // the backdrop
		check('diff-ui: a click on the backdrop closes the dialog and leaves the bar', !q('[data-doc-reader-diff]') && !!q('.dr-external'));
		await openDiff();
		await click(q('[data-doc-reader-diff-mine]'));
		check('diff-ui: "Keep my draft" dismisses the bar and leaves the draft untouched', !q('[data-doc-reader-diff]') && !q('.dr-external') && area3.value === MINE1, JSON.stringify(area3.value));
		// "Use disk version" = reload from disk: the discarded draft must not resurface on the next edit
		await diskChange('/tmp/diff-keep.md', DISK1);
		await openDiff();
		await click(q('[data-doc-reader-diff-disk]'));
		await act(async () => { await sleep(150); });
		check('diff-ui: "Use disk version" reloads the view and leaves edit mode', !q('[data-doc-reader-diff]') && !q('.dr-external') && !q('.dr-editor') && rootEl.textContent.includes('para two (AI rewrote this)'), rootEl.textContent.slice(0, 80));
		check('diff-ui: the discarded draft is not stashed for the next edit', localStorage.getItem('dsh-doc-reader:draft:/tmp/diff-keep.md') === null, localStorage.getItem('dsh-doc-reader:draft:/tmp/diff-keep.md'));
		await click(btnByTitle('panel.editDocument'));
		await act(async () => { await sleep(40); });
		check('diff-ui: the next edit starts from the disk content, not the discarded draft', q('.dr-editor')?.value === DISK1 && !rootEl.textContent.includes('panel.draftRestored'), JSON.stringify(q('.dr-editor')?.value));
	}
	// D. more than 4000 changed lines: no merge, the two full texts stacked
	const BIG_A = Array.from({ length: 4200 }, (_, i) => `mine line ${i}\n`).join('');
	const BIG_B = Array.from({ length: 4200 }, (_, i) => `disk line ${i}\n`).join('');
	const BIG_MINE = BIG_A.replace('mine line 0', 'mine line 0 edited');
	await scene('diff-big', '/tmp/diff-big.md', BIG_A, false);
	if (q('.dr-editor')) {
		await typeIn(q('.dr-editor'), BIG_MINE);
		await diskChange('/tmp/diff-big.md', BIG_B);
		await openDiff();
		await act(async () => { await sleep(200); });
		check('diff-ui: over 4000 changed lines → stacked full texts, a note, and no merge button', q('[data-doc-reader-diff]')?.getAttribute('data-doc-reader-diff') === 'ready' && !!q('[data-doc-reader-diff-toolarge]') && q('[data-doc-reader-diff-toolarge]')?.textContent.includes('panel.diffTooLarge') && !q('[data-doc-reader-diff-merge]') && q('[data-doc-reader-diff-text="mine"]')?.value === BIG_MINE && q('[data-doc-reader-diff-text="disk"]')?.value === BIG_B && !!q('[data-doc-reader-diff-disk]') && !!q('[data-doc-reader-diff-mine]') && !q('[data-doc-reader-diff-body]'), q('[data-doc-reader-diff]')?.outerHTML.slice(0, 200));
	}
	// E. WYSIWYG editor: the same non-overlapping merge
	await scene('diff-ww', '/tmp/diff-ww.md', SRC, true);
	const blocks = qa('.dr-ww-block').filter((b) => !b.classList.contains('dr-ww-empty'));
	check('diff-ww: five blocks rendered', blocks.length === 5, `got ${blocks.length}`);
	if (blocks.length === 5) {
		await click(blocks[4]); // "para four"
		await act(async () => { await sleep(30); });
		let ta = q('.dr-ww-edit');
		check('diff-ww: clicking the paragraph mounts its editor', !!ta && ta.value === 'para four', ta?.value);
		if (ta) {
			await typeIn(ta, 'para four (mine)');
			await diskChange('/tmp/diff-ww.md', DISK1);
			check('diff-ww: the conflict bar shows in the WYSIWYG editor too', !!q('.dr-external') && !!q('[data-doc-reader-diff-open]'));
			await openDiff();
			check('diff-ww: the dialog lists the disk\'s added lines and my removed lines', q('[data-doc-reader-diff]')?.getAttribute('data-doc-reader-diff') === 'ready' && rowsOf('add').join('|') === 'para two (AI rewrote this)|para four' && rowsOf('del').join('|') === 'para two|para four (mine)', `${rowsOf('add')} / ${rowsOf('del')}`);
			await click(q('[data-doc-reader-diff-merge]'));
			await act(async () => { await sleep(80); });
			const text = qa('.dr-ww-block').map((b) => b.textContent).join('|');
			check('diff-ww: "Merge both" lands in the WYSIWYG draft and closes bar + dialog', !q('.dr-external') && !q('[data-doc-reader-diff]') && text.includes('para two (AI rewrote this)') && text.includes('para four (mine)'), text.slice(0, 200));
			let saved = null;
			routeHandlers.set('/save', async (url, opts) => { if (opts.method !== 'POST') return null; saved = JSON.parse(opts.body); return respond(200, JSON.stringify({ ok: true })); });
			await click(btnByTitle('panel.save'));
			await act(async () => { await sleep(40); });
			check('diff-ww: the saved draft is the merged text on the disk baseline', saved?.content === MERGED1 && saved?.baseContent === DISK1, JSON.stringify(saved));
			routeHandlers.delete('/save');
		}
	}
	// F. the file changes AGAIN while the dialog is open → merged against the newest disk version
	const DISK2 = DISK1.replace('para three', 'para three (AI again)');
	const MERGED2 = '# Title\n\npara one\n\npara two (AI rewrote this)\n\npara three (AI again)\n\npara four (mine)\n';
	await scene('diff-newer', '/tmp/diff-newer.md', SRC, false);
	const area6 = q('.dr-editor');
	if (area6) {
		await typeIn(area6, MINE1);
		await diskChange('/tmp/diff-newer.md', DISK1);
		await openDiff();
		check('diff-newer: the dialog shows the disk version current when it opened', rowsOf('add').join('|') === 'para two (AI rewrote this)|para four', rowsOf('add').join('|'));
		files.set('/tmp/diff-newer.md', { status: 200, body: DISK2 }); // a second write lands while the dialog is open
		await click(q('[data-doc-reader-diff-merge]'));
		await act(async () => { await sleep(80); });
		check('diff-newer: "Merge both" re-reads the disk, merges the newest version and says so', area6.value === MERGED2 && !q('.dr-external') && !q('[data-doc-reader-diff]') && q('.dr-status')?.textContent.includes('panel.diffMergedNewer'), `${JSON.stringify(area6.value)} / ${q('.dr-status')?.textContent}`);
	}
	delete global.EventSource;
	routeHandlers.delete('/save');
	['/tmp/diff-src.md', '/tmp/diff-conf.md', '/tmp/diff-keep.md', '/tmp/diff-big.md', '/tmp/diff-ww.md', '/tmp/diff-newer.md'].forEach((p) => files.delete(p));
	localStorage.setItem('dsh-doc-reader:settings', JSON.stringify({ mdWysiwyg: false }));
}

// ---------- dirty: unsaved-edit reporting to the Host (v1.0.79) ----------
{
	const click = (el) => act(async () => { el.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
	const q = (sel) => rootEl.querySelector(sel);
	const setArea = Object.getOwnPropertyDescriptor(dom.window.HTMLTextAreaElement.prototype, 'value').set;
	const typeIn = async (area, text) => { await act(async () => { setArea.call(area, text); area.dispatchEvent(new dom.window.Event('input', { bubbles: true })); }); };
	const resetScene = async () => {
		await act(async () => { root.render(React.createElement('div')); }); // unmount: cleanup stashes session + draft
		localStorage.removeItem('dsh-doc-reader:session');
		for (const k of Object.keys(localStorage)) if (k.startsWith('dsh-doc-reader:draft:')) localStorage.removeItem(k);
		localStorage.setItem('dsh-doc-reader:settings', JSON.stringify({ mdWysiwyg: false }));
	};
	const P = '/tmp/dirty.md';
	await resetScene(); // first: unmounting the previous scene's editor reports IT clean
	const posts = []; // every /active body from here on, in order
	const prevActive = routeHandlers.get('/active');
	routeHandlers.set('/active', async (url, opts) => { if (opts.method === 'POST') { try { posts.push(JSON.parse(opts.body)); } catch { /* ignore */ } } return respond(200, JSON.stringify({ ok: true })); });
	const dirtyPosts = () => posts.filter((p) => p && typeof p.dirty === 'boolean');
	files.set(P, { status: 200, body: 'one\ntwo\nthree\n' });
	await act(async () => { root.render(React.createElement(Panel, { key: 'dirty-a' })); });
	await typeIntoPath(P);
	await act(async () => { await sleep(150); });
	check('dirty: reading only reports the open document, without a dirty flag', posts.length > 0 && dirtyPosts().length === 0 && posts.every((p) => !('dirty' in p)) && posts[posts.length - 1].path === P, JSON.stringify(posts));
	// enter edit mode (clean), then type
	await click(btnByTitle('panel.editDocument'));
	await act(async () => { await sleep(40); });
	check('dirty: entering edit mode reports { path, dirty: false }', dirtyPosts().length === 1 && JSON.stringify(dirtyPosts()[0]) === JSON.stringify({ path: P, dirty: false }), JSON.stringify(dirtyPosts()));
	await typeIn(q('.dr-editor'), 'one\nTWO\nthree\n');
	await act(async () => { await sleep(40); });
	check('dirty: the first edit reports { path, dirty: true } — path and boolean only', dirtyPosts().length === 2 && JSON.stringify(dirtyPosts()[1]) === JSON.stringify({ path: P, dirty: true }), JSON.stringify(dirtyPosts()));
	await typeIn(q('.dr-editor'), 'one\nTWO!\nthree\n');
	await act(async () => { await sleep(40); });
	check('dirty: further edits while already dirty send nothing', dirtyPosts().length === 2, JSON.stringify(dirtyPosts()));
	// a successful save clears the flag
	let saved = null;
	routeHandlers.set('/save', async (url, opts) => { if (opts.method !== 'POST') return null; saved = JSON.parse(opts.body); return respond(200, JSON.stringify({ ok: true })); });
	await click(btnByTitle('panel.save'));
	await act(async () => { await sleep(60); });
	check('dirty: a successful save reports { path, dirty: false }', saved?.content === 'one\nTWO!\nthree\n' && dirtyPosts().length === 3 && JSON.stringify(dirtyPosts()[2]) === JSON.stringify({ path: P, dirty: false }), JSON.stringify(dirtyPosts()));
	routeHandlers.delete('/save');
	// leaving edit mode (clean: no confirm) reports false once more
	await click(btnByTitle('panel.exitEdit'));
	await act(async () => { await sleep(40); });
	check('dirty: leaving edit mode reports { path, dirty: false }', !q('.dr-editor') && dirtyPosts().length === 4 && JSON.stringify(dirtyPosts()[3]) === JSON.stringify({ path: P, dirty: false }), JSON.stringify(dirtyPosts()));
	// a document switched away under a dirty draft is reported clean, the new one not at all
	await click(btnByTitle('panel.editDocument'));
	await act(async () => { await sleep(40); });
	await typeIn(q('.dr-editor'), 'one\nTWO!\nthree\nfour\n');
	await act(async () => { await sleep(40); });
	const beforeSwitch = dirtyPosts().length;
	check('dirty: re-entering and editing reports again (false, true)', beforeSwitch === 6 && dirtyPosts()[4].dirty === false && dirtyPosts()[5].dirty === true, JSON.stringify(dirtyPosts()));
	files.set('/tmp/dirty-2.md', { status: 200, body: 'other\n' });
	await typeIntoPath('/tmp/dirty-2.md');
	await act(async () => { await sleep(120); });
	const switched = dirtyPosts().slice(beforeSwitch);
	check('dirty: switching documents reports the old path clean and nothing for the new one', switched.length === 1 && JSON.stringify(switched[0]) === JSON.stringify({ path: P, dirty: false }) && q('.dr-rename-name')?.textContent === 'dirty-2.md', JSON.stringify(switched));
	// unmounting with a dirty draft
	await click(btnByTitle('panel.editDocument'));
	await act(async () => { await sleep(40); });
	await typeIn(q('.dr-editor'), 'other edited\n');
	await act(async () => { await sleep(40); });
	const beforeUnmount = dirtyPosts().length;
	check('dirty: the second document is reported dirty too', beforeUnmount === beforeSwitch + 3 && dirtyPosts()[beforeUnmount - 1].dirty === true && dirtyPosts()[beforeUnmount - 1].path === '/tmp/dirty-2.md', JSON.stringify(dirtyPosts().slice(-3)));
	await act(async () => { root.render(React.createElement('div')); });
	await act(async () => { await sleep(40); });
	const afterUnmount = dirtyPosts().slice(beforeUnmount);
	check('dirty: unmounting with a dirty draft reports { path, dirty: false } for it', afterUnmount.length === 1 && JSON.stringify(afterUnmount[0]) === JSON.stringify({ path: '/tmp/dirty-2.md', dirty: false }), JSON.stringify(afterUnmount));
	check('dirty: every report carried exactly { path, dirty }', dirtyPosts().every((p) => Object.keys(p).length === 2 && typeof p.path === 'string' && typeof p.dirty === 'boolean'), JSON.stringify(dirtyPosts()));
	// leave a clean reading-mode panel behind and put the earlier /active handler back
	await resetScene();
	await act(async () => { root.render(React.createElement(Panel, { key: 'dirty-end' })); });
	await act(async () => { await sleep(120); });
	routeHandlers.set('/active', prevActive);
	files.delete(P);
	files.delete('/tmp/dirty-2.md');
}

// ---------- rightbar: right-sidebar read-only tab (v1.0.80) ----------
{
	const RT = window.__docReaderRightTab;
	check('rightbar: the address helpers are exposed on the test seam', !!RT && typeof RT.fileAddressFor === 'function' && typeof RT.parseSessionFileAddress === 'function' && typeof RT.rightTabTitle === 'function', String(RT));
	// 1. the tab type and its body: registration shape
	const def = registeredRightTabs[0]; // the FIRST registration (made when the suite loaded the plugin)
	check('rightbar: exactly one tab type is registered, and the one in force is the one loaded with (earlier scenes saved settings, and every save re-registers it, v1.0.89)',
		liveRightTabs.length === 1 && !!def && liveRightTabs[0].definition.id === def.id && liveRightTabs[0].definition.kind === def.kind && JSON.stringify(liveRightTabs[0].definition.patterns) === JSON.stringify(def.patterns), `${liveRightTabs.length} live / ${registeredRightTabs.length} registrations`);
	check('rightbar: tab type id / kind', def?.id === 'dsh-document-reader' && def?.kind === 'doc-reader', `${def?.id} / ${def?.kind}`);
	check('rightbar: only session .epub addresses are claimed', JSON.stringify(def?.patterns) === JSON.stringify(['dsh-resource://file/session/**/*.epub']), JSON.stringify(def?.patterns));
	check('rightbar: no priority / keepMounted / multiple written (the defaults: highest band, unmounted when hidden)', def && !('priority' in def) && !('keepMounted' in def) && !('multiple' in def), Object.keys(def ?? {}).join(','));
	const titled = 'dsh-resource://file/session/sess-1//Users/you/%E6%88%91%E7%9A%84%20%E7%AC%94%E8%AE%B0/%E4%B9%A6%20a.epub';
	check('rightbar: title() is the decoded file name', typeof def?.title === 'function' && def.title(titled) === '书 a.epub', def?.title?.(titled));
	const bodyRegs = registeredSlotOptions.filter((o) => o.name === 'sidebar.right.pane.tab');
	check('rightbar: the body is registered on sidebar.right.pane.tab with key === id', bodyRegs.length === 1 && bodyRegs[0].key === def?.id && typeof componentRefs['sidebar.right.pane.tab'] === 'function', JSON.stringify(bodyRegs));
	check('rightbar: the optional services are NOT named in the plugin inject list', !/inject:\s*\[[^\]]*sidebarRight/.test(source));
	check('rightbar: the manifest loads the right-sidebar package before this client', JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8')).dsh.client.inject.includes('@deepseek-ai/dsh-client-ui-sidebar-right'));
	// 2. address helpers (the official sessionFileAddress grammar, inlined)
	const rel = RT.parseSessionFileAddress('dsh-resource://file/session/sess-1/notes/a%20b.md');
	check('rightbar: session address → workspace-relative path', rel?.sessionId === 'sess-1' && rel?.path === 'notes/a b.md', JSON.stringify(rel));
	const abs = RT.parseSessionFileAddress('dsh-resource://file/session/sess-1//Users/you/Documents/%E6%88%91%E7%9A%84%E7%AC%94%E8%AE%B0/%E4%B9%A6.epub');
	check('rightbar: session address → absolute path (double slash after the session id)', abs?.sessionId === 'sess-1' && abs?.path === '/Users/you/Documents/我的笔记/书.epub', JSON.stringify(abs));
	const spaced = RT.parseSessionFileAddress('dsh-resource://file/session/sess%201/%E6%88%91%E7%9A%84%20%E7%AC%94%E8%AE%B0/%E7%AC%AC%201%20%E7%AB%A0.md');
	check('rightbar: spaces and CJK decode segment by segment (id included)', spaced?.sessionId === 'sess 1' && spaced?.path === '我的 笔记/第 1 章.md', JSON.stringify(spaced));
	const built = RT.fileAddressFor('sess 1', '/Users/you/Documents/我的 笔记/第 1 章.md');
	check('rightbar: fileAddressFor encodes segments, keeps `/`, and leaves the absolute leading slash (→ //)', built === 'dsh-resource://file/session/sess%201//Users/you/Documents/%E6%88%91%E7%9A%84%20%E7%AC%94%E8%AE%B0/%E7%AC%AC%201%20%E7%AB%A0.md', built);
	const relBuilt = RT.fileAddressFor('s-1', 'notes/a b.md');
	check('rightbar: fileAddressFor keeps a relative path relative and round-trips', relBuilt === 'dsh-resource://file/session/s-1/notes/a%20b.md' && JSON.stringify(RT.parseSessionFileAddress(relBuilt)) === JSON.stringify({ sessionId: 's-1', path: 'notes/a b.md' }), relBuilt);
	check('rightbar: backslashes and a leading ./ are normalized like the official encoder', RT.fileAddressFor('s-1', './notes\\a.md') === 'dsh-resource://file/session/s-1/notes/a.md', RT.fileAddressFor('s-1', './notes\\a.md'));
	check('rightbar: other addresses parse to null', ['dsh-resource://file/absolute/tmp/a.epub', 'sidebar://guide', 'dsh-resource://file/session/only-id', 'dsh-resource://file/session/s-1/', '', null, undefined].every((a) => RT.parseSessionFileAddress(a) === null));
	check('rightbar: a malformed escape parses to null instead of throwing', RT.parseSessionFileAddress('dsh-resource://file/session/s-1/a%ZZ.epub') === null);
	// 3. the body: an EPUB read-only in a narrow tab
	const Body = componentRefs['sidebar.right.pane.tab'];
	const JSZip = require('jszip');
	const zip = new JSZip();
	zip.file('mimetype', 'application/epub+zip');
	zip.file('META-INF/container.xml', '<?xml version="1.0"?><container xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/content.opf"/></rootfiles></container>');
	zip.file('OEBPS/content.opf', '<?xml version="1.0"?><package xmlns="http://www.idpf.org/2007/opf" version="3.0"><manifest>'
		+ '<item id="c1" href="ch1.xhtml" media-type="application/xhtml+xml"/><item id="c2" href="ch2.xhtml" media-type="application/xhtml+xml"/>'
		+ '<item id="img" href="pic.png" media-type="image/png"/></manifest>'
		+ '<spine><itemref idref="c1"/><itemref idref="c2"/></spine></package>');
	zip.file('OEBPS/ch1.xhtml', '<?xml version="1.0"?><html xmlns="http://www.w3.org/1999/xhtml"><body><h1>第一章</h1><p>epub content</p><img src="pic.png"/></body></html>');
	zip.file('OEBPS/ch2.xhtml', '<?xml version="1.0"?><html xmlns="http://www.w3.org/1999/xhtml"><body><p>第二章 body</p></body></html>');
	const bookPath = '/tmp/rt-book.epub';
	files.set(bookPath, { status: 200, body: await zip.generateAsync({ type: 'arraybuffer' }) });
	const contentId = RT.fileAddressFor('sess-1', bookPath);
	const tabCalls = []; // every tab.actions.openResource(...) of the fake tab — the right tab's exits must never use it (it drops the kind)
	const tabActions = { openResource: (...args) => { tabCalls.push(args); }, openTab: () => {}, close: () => {}, bindCommands: () => () => {} };
	const makeTabInfo = (address = contentId) => ({
		sidebar: { expanded: true, fullscreen: false },
		panel: { id: 'pane-1', isFloating: false },
		tab: { id: 'tab-1', kind: 'doc-reader', contentId: address, title: 'rt-book.epub', visible: true, navigation: { address, params: undefined, revision: 0 }, signal: new dom.window.AbortController().signal, actions: tabActions },
	});
	const host = document.createElement('div');
	document.body.appendChild(host);
	const rt = createRoot(host);
	const live = (path) => () => ({ status: 'live', value: { absolutePath: path } });
	const renderTab = async (key, props) => {
		await act(async () => { rt.render(React.createElement(Body, { key, useTabInfo: () => makeTabInfo(), useResource: live(bookPath), t: (key2) => key2, ...props })); });
		await act(async () => { await sleep(40); });
	};
	const rtBtn = (key) => host.querySelector(`[data-doc-reader-righttab-action="${key}"]`);
	const stateEl = (state) => host.querySelector(`[data-doc-reader-righttab-state="${state}"]`);
	const statusText = () => host.querySelector('[data-doc-reader-righttab-status]')?.textContent ?? '';
	await renderTab('book');
	check('righttab: root + toolbar render', !!host.querySelector('[data-doc-reader-righttab][data-doc-reader-version]') && host.querySelector('[data-doc-reader-righttab]')?.getAttribute('data-doc-reader-version') === CLIENT_VERSION);
	check('righttab: the toolbar shows the file name', host.querySelector('[data-doc-reader-righttab-file]')?.textContent === 'rt-book.epub', host.querySelector('[data-doc-reader-righttab-file]')?.textContent);
	check('righttab: three icon buttons + the built-in-preview exit, all enabled for a readable file', ['search', 'quote', 'main', 'official'].every((k) => !!rtBtn(k) && !rtBtn(k).disabled) && host.querySelectorAll('[data-doc-reader-righttab-action]').length === 4, [...host.querySelectorAll('[data-doc-reader-righttab-action]')].map((b) => `${b.dataset.docReaderRighttabAction}:${b.disabled}`).join(','));
	// tooltips reuse the panel's useTip (body-level bubble)
	await act(async () => { rtBtn('search').dispatchEvent(new dom.window.MouseEvent('mouseover', { bubbles: true })); });
	check('righttab: hovering a toolbar button shows its tooltip', [...document.querySelectorAll('.dr-tip')].some((tip) => tip.textContent === 'panel.search'));
	await act(async () => { rtBtn('search').dispatchEvent(new dom.window.MouseEvent('mouseout', { bubbles: true, relatedTarget: document.body })); });
	for (let w = 0; w < 30 && !host.querySelector('.dr-epub-ch'); w++) await act(async () => { await sleep(100); });
	check('righttab: the EPUB chapter renders through the shared View', host.querySelector('.dr-epub-ch')?.textContent?.includes('第一章') && !!host.querySelector('.dr-epub-ch img'), host.querySelector('.dr-epub-ch')?.textContent?.slice(0, 40));
	check('righttab: read-only — no edit button, no editor, no outline column', !host.querySelector('[title="panel.editDocument"], [aria-label="panel.editDocument"], .dr-editor, .dr-ww, .dr-toc') && tabCalls.length === 0);
	// search: focus + select the view's own search box (the panel's searchInDoc target)
	const rtSearch = () => host.querySelector('.dr-viewbar input[type="search"]');
	const setRtSearch = async (value) => {
		const el = rtSearch();
		const setter = Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value').set;
		await act(async () => { setter.call(el, value); el.dispatchEvent(new dom.window.Event('input', { bubbles: true })); });
	};
	check('righttab: the view keeps its own search box', !!rtSearch());
	await setRtSearch('epub');
	await act(async () => { rtBtn('search').dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
	check('righttab: the search button focuses and selects that box', document.activeElement === rtSearch() && rtSearch().value === 'epub' && rtSearch().selectionStart === 0 && rtSearch().selectionEnd === 4, `${document.activeElement?.tagName} ${rtSearch()?.selectionStart}-${rtSearch()?.selectionEnd}`);
	// quote: no selection → a hint; a selection → the chat composer through the existing bridge
	await act(async () => { rtBtn('quote').dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
	await act(async () => { await sleep(20); });
	check('righttab: quote without a selection says so', statusText().includes('panel.quoteNoSelection'), statusText());
	const Bridge = componentRefs['conversation.composer.dock'];
	const quoted = [];
	const bridgeHost = document.createElement('div');
	document.body.appendChild(bridgeHost);
	const bridgeRoot = createRoot(bridgeHost);
	await act(async () => { bridgeRoot.render(React.createElement(Bridge, { inputActions: { insertQuote: (text) => { quoted.push(text); return true; } }, sessionId: 'sess-1' })); });
	await act(async () => { await sleep(30); });
	const chapterText = host.querySelector('.dr-epub-ch p');
	const sel = document.getSelection();
	const range = document.createRange();
	range.selectNodeContents(chapterText);
	sel.removeAllRanges();
	sel.addRange(range);
	await act(async () => { rtBtn('quote').dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
	await act(async () => { await sleep(30); });
	check('righttab: quote sends the selection, sourced with the file name, to the chat', quoted.length === 1 && quoted[0] === '> 《rt-book.epub》\n> epub content', JSON.stringify(quoted));
	check('righttab: quote reports the outcome and clears the selection', statusText().includes('panel.quotedToChat') && sel.toString() === '', statusText());
	await act(async () => { bridgeRoot.render(React.createElement('div')); });
	bridgeHost.remove();
	// "open in the reader panel": activate the panel, then hand it the file (same order as the tool / command cards)
	localStorage.removeItem('dsh-doc-reader:session');
	for (const k of Object.keys(localStorage)) if (k.startsWith('dsh-doc-reader:draft:')) localStorage.removeItem(k);
	await act(async () => { root.render(React.createElement(Panel, { key: 'righttab-main' })); });
	await act(async () => { await sleep(120); });
	const layoutBefore = layoutCalls.length;
	await act(async () => { rtBtn('main').dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
	for (let w = 0; w < 20 && rootEl.querySelector('.dr-rename-name')?.textContent !== 'rt-book.epub'; w++) await act(async () => { await sleep(50); });
	check('righttab: "open in the reader panel" activates the panel and opens the same file there', layoutCalls.slice(layoutBefore).join(',') === 'doc-reader' && rootEl.querySelector('.dr-rename-name')?.textContent === 'rt-book.epub', `${layoutCalls.slice(layoutBefore)} / ${rootEl.querySelector('.dr-rename-name')?.textContent}`);
	// "open with the built-in preview": the navigation controller with an explicit kind. The
	// tab's own actions.openResource cannot carry a kind (the installed tab-domain.ts forwards
	// placement + params only), so with it the registry would hand the .epub straight back to
	// this reader tab — it must stay unused. The official tab lands in this tab's pane.
	const layoutExit = layoutCalls.length;
	await act(async () => { rtBtn('official').dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
	check('righttab: the built-in-preview exit opens the address as kind "text" in this tab\'s pane', rightbarCalls.length === 1 && rightbarCalls[0].method === 'openResourceIn' && rightbarCalls[0].args[0] === 'sess-1' && rightbarCalls[0].args[1] === contentId && JSON.stringify(rightbarCalls[0].args[2]) === JSON.stringify({ kind: 'text', paneId: 'pane-1' }), JSON.stringify(rightbarCalls));
	check('righttab: the exit never goes through tab.actions.openResource (which drops the kind)', tabCalls.length === 0, JSON.stringify(tabCalls));
	await act(async () => { await sleep(40); });
	check('righttab: the exit leaves the reader panel alone', layoutCalls.length === layoutExit && rootEl.querySelector('.dr-rename-name')?.textContent === 'rt-book.epub', `${layoutCalls.slice(layoutExit)} / ${rootEl.querySelector('.dr-rename-name')?.textContent}`);
	// from a floating panel the official tab is not steered into a pane
	const floatInfo = makeTabInfo();
	floatInfo.panel = { id: 'float-1', isFloating: true };
	await renderTab('float', { useTabInfo: () => floatInfo });
	await act(async () => { rtBtn('official').dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
	check('righttab: from a floating panel the exit names no pane', rightbarCalls.length === 2 && rightbarCalls[1].args[1] === contentId && JSON.stringify(rightbarCalls[1].args[2]) === JSON.stringify({ kind: 'text' }), JSON.stringify(rightbarCalls[1]));
	// a markdown note: read-only too, and a document link navigates inside the right
	// sidebar (the suite's fake renderer passes inline HTML through, hence the raw <a>)
	files.set('/tmp/rt-note.md', { status: 200, body: '# Note\n\n<a href="./rt-other.md">other</a>\n' });
	files.set('/tmp/rt-other.md', { status: 200, body: 'other' });
	await renderTab('note', { useTabInfo: () => makeTabInfo(RT.fileAddressFor('sess-1', '/tmp/rt-note.md')), useResource: live('/tmp/rt-note.md') });
	await act(async () => { await sleep(120); });
	const link = [...host.querySelectorAll('.dr-md a[href]')].find((a) => a.getAttribute('href') === './rt-other.md');
	check('righttab: markdown renders read-only in the tab (no edit button, links kept)', !!link && !host.querySelector('[aria-label="panel.editDocument"]') && host.querySelector('[data-doc-reader-righttab-file]')?.textContent === 'rt-note.md', `${!!link} ${host.querySelector('[data-doc-reader-righttab-file]')?.textContent} | ${host.querySelector('.dr-md')?.outerHTML?.slice(0, 200)}`);
	if (link) {
		await act(async () => { link.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
		check('righttab: a document link is opened in the same tab by the sidebar (doc-reader kind, replacing the tab)', rightbarCalls.length === 3 && rightbarCalls[2].method === 'openResourceIn' && rightbarCalls[2].args[0] === 'sess-1' && rightbarCalls[2].args[1] === RT.fileAddressFor('sess-1', '/tmp/rt-other.md') && JSON.stringify(rightbarCalls[2].args[2]) === JSON.stringify({ kind: 'doc-reader', replaceTab: 'tab-1' }) && tabCalls.length === 0, JSON.stringify(rightbarCalls[2]));
	}
	// a workspace-relative address the resource model cannot resolve: a notice, never a crash
	const relId = 'dsh-resource://file/session/sess-1/notes/rt-relative.md';
	await renderTab('rel-loading', { useTabInfo: () => makeTabInfo(relId), useResource: () => ({ status: 'loading', value: undefined }) });
	check('righttab: a relative address still resolving shows the loading state', stateEl('loading')?.textContent === 'panel.loading' && rtBtn('main')?.disabled === true, `${stateEl('loading')?.textContent} / ${rtBtn('main')?.disabled}`);
	await renderTab('rel-failed', { useTabInfo: () => makeTabInfo(relId), useResource: () => ({ status: 'failed', value: undefined }) });
	check('righttab: an unresolvable relative address shows the notice and keeps the preview exit', stateEl('unresolved')?.textContent === 'panel.pathUnresolved' && rtBtn('main')?.disabled === true && rtBtn('quote')?.disabled === true && rtBtn('official')?.disabled === false, `${stateEl('unresolved')?.textContent} / ${rtBtn('main')?.disabled}`);
	await renderTab('rel-nohook', { useTabInfo: () => makeTabInfo(relId), useResource: undefined });
	check('righttab: without the resource hook the relative address is still just a notice', stateEl('unresolved')?.textContent === 'panel.pathUnresolved');
	// without the hook, an absolute path comes from the address itself
	await renderTab('abs-nohook', { useTabInfo: () => makeTabInfo(), useResource: undefined });
	for (let w = 0; w < 30 && !host.querySelector('.dr-epub-ch'); w++) await act(async () => { await sleep(100); });
	check('righttab: without the resource hook the absolute path is parsed from the address', host.querySelector('[data-doc-reader-righttab-file]')?.textContent === 'rt-book.epub' && !!host.querySelector('.dr-epub-ch') && !host.querySelector('[data-doc-reader-righttab-state]'), host.querySelector('[data-doc-reader-righttab-file]')?.textContent);
	// nothing to read: a page address / a tab that is not committed yet
	const pageTab = () => ({ sidebar: { expanded: true, fullscreen: false }, panel: { id: 'pane-1', isFloating: false }, tab: { id: 'tab-9', kind: 'doc-reader', navigation: { address: 'sidebar://page/doc-reader', params: undefined, revision: 0 }, actions: tabActions } });
	await renderTab('page', { useTabInfo: pageTab, useResource: () => ({ status: 'none', value: undefined }) });
	check('righttab: an address that names no file shows the empty hint', stateEl('empty')?.textContent === 'panel.rightTabEmpty' && rtBtn('main')?.disabled === true, stateEl('empty')?.textContent);
	await renderTab('uncommitted', { useTabInfo: () => { throw new Error('sidebarRight: tab "x" is not committed'); } });
	check('righttab: a useTabInfo that throws (tab not committed) does not crash the pane', stateEl('empty')?.textContent === 'panel.rightTabEmpty', host.textContent.slice(0, 80));
	// readOnly on the views themselves: not even the "auto-enter edit mode" flag (panel
	// re-entry) nor a stashed draft can start an editor; without the flag nothing changed
	const RtView = RT.View;
	const vHost = document.createElement('div');
	document.body.appendChild(vHost);
	const vRoot = createRoot(vHost);
	files.set('/tmp/rt-auto.md', { status: 200, body: '# Auto\n\nbody text\n' });
	localStorage.setItem('dsh-doc-reader:draft:/tmp/rt-auto.md', JSON.stringify('stashed draft'));
	const viewProps = { path: '/tmp/rt-auto.md', settings: { fontSize: 15, lineHeight: 1.7, mdWysiwyg: false }, t: (k) => k, onStatus: () => {}, onSidebar: () => {}, onOpen: () => {}, autoEdit: true };
	await act(async () => { vRoot.render(React.createElement(RtView, { key: 'ro', ...viewProps, readOnly: true })); });
	await act(async () => { await sleep(150); });
	check('readonly: View with readOnly + autoEdit stays a reader — rendered text, no editor, no edit button, font controls kept', !!vHost.querySelector('article.dr-md h1') && !vHost.querySelector('.dr-editor, [aria-label="panel.editDocument"]') && !!vHost.querySelector('[aria-label="panel.fontBigger"]'), vHost.innerHTML.slice(0, 160));
	await act(async () => { vRoot.render(React.createElement(RtView, { key: 'rw', ...viewProps })); });
	await act(async () => { await sleep(150); });
	check('readonly: without the flag autoEdit still enters edit mode and revives the draft (existing behaviour untouched)', !!vHost.querySelector('.dr-editor') && vHost.querySelector('.dr-editor')?.value === 'stashed draft' && !!vHost.querySelector('[aria-label="panel.exitEdit"]'), vHost.innerHTML.slice(0, 160));
	await act(async () => { vRoot.render(null); });
	vHost.remove();
	localStorage.removeItem('dsh-doc-reader:draft:/tmp/rt-auto.md');
	files.delete('/tmp/rt-auto.md');
	// 4. the preview panel's handoff grows a "read in the right sidebar" button
	const Handoff = componentRefs['sidebar.right.tab.document.actions'];
	const hHost = document.createElement('div');
	document.body.appendChild(hHost);
	const hRoot = createRoot(hHost);
	const outside = '/Users/you/Documents/我的 笔记/书 a.epub';
	files.set(outside, { status: 200, body: 'x' });
	const mountHandoff = async (props) => { await act(async () => { hRoot.render(React.createElement(Handoff, { absolutePath: outside, ...props })); }); };
	const hButtons = () => [...hHost.querySelectorAll('button')];
	await mountHandoff({ sessionId: 'sess-1' });
	check('rightbar: the preview handoff offers both — reader panel and right sidebar', hButtons().length === 2 && !!hHost.querySelector('[data-doc-reader-handoff]') && hButtons()[0]?.getAttribute('aria-label') === 'panel.openInReader' && hButtons()[1]?.getAttribute('aria-label') === 'panel.readInRightbar', hButtons().map((b) => b.getAttribute('aria-label')).join(' | '));
	const rb0 = rightbarCalls.length;
	const layout0 = layoutCalls.length;
	await act(async () => { hButtons()[1].dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
	check('rightbar: it opens the file in that session\'s right sidebar as a doc-reader tab', rightbarCalls.length === rb0 + 1 && rightbarCalls[rb0].method === 'openResourceIn' && rightbarCalls[rb0].args[0] === 'sess-1' && rightbarCalls[rb0].args[1] === 'dsh-resource://file/session/sess-1//Users/you/Documents/%E6%88%91%E7%9A%84%20%E7%AC%94%E8%AE%B0/%E4%B9%A6%20a.epub' && JSON.stringify(rightbarCalls[rb0].args[2]) === JSON.stringify({ kind: 'doc-reader' }), JSON.stringify(rightbarCalls[rb0]));
	await act(async () => { await sleep(80); });
	check('rightbar: and leaves the main panel alone', layoutCalls.length === layout0 && rootEl.querySelector('.dr-rename-name')?.textContent === 'rt-book.epub', `${layoutCalls.slice(layout0)} / ${rootEl.querySelector('.dr-rename-name')?.textContent}`);
	const realOpen = fakeSidebarRight.openResourceIn;
	fakeSidebarRight.openResourceIn = () => { throw new Error('no sidebar'); };
	const layout1 = layoutCalls.length;
	await act(async () => { hButtons()[1].dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
	for (let w = 0; w < 20 && rootEl.querySelector('.dr-rename-name')?.textContent !== '书 a.epub'; w++) await act(async () => { await sleep(50); });
	fakeSidebarRight.openResourceIn = realOpen;
	check('rightbar: when the right sidebar throws, the handoff falls back to the reader panel', layoutCalls.slice(layout1).join(',') === 'doc-reader' && rootEl.querySelector('.dr-rename-name')?.textContent === '书 a.epub', `${layoutCalls.slice(layout1)} / ${rootEl.querySelector('.dr-rename-name')?.textContent}`);
	await mountHandoff({}); // no session id prop: nothing can be targeted
	const rb1 = rightbarCalls.length;
	await act(async () => { hButtons()[1].dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
	check('rightbar: without a session id nothing is sent to the right sidebar (main panel instead)', rightbarCalls.length === rb1, JSON.stringify(rightbarCalls.slice(rb1)));
	await mountHandoff({ absolutePath: '/tmp/x.exe' });
	check('rightbar: an unsupported file still hides the whole handoff', hHost.childElementCount === 0);
	// 5. an older host without the services: every right-tab registration is skipped, nothing throws
	const realGet = ctx.get;
	const realWarn = ctx.logger.warn;
	const realError = console.error;
	const warns = [];
	const errors = [];
	ctx.get = () => undefined;
	ctx.logger.warn = (message) => { warns.push(String(message)); };
	console.error = (...a) => { errors.push(a.map(String).join(' ')); };
	const tabsBefore = registeredRightTabs.length;
	const slotsBefore = registeredSlotOptions.length;
	let applyError = null;
	try { capturedFactory(requireStub).apply(ctx); } catch (e) { applyError = e; }
	const bareHandoff = componentRefs['sidebar.right.tab.document.actions'];
	console.error = realError;
	ctx.get = realGet;
	ctx.logger.warn = realWarn;
	check('rightbar: apply() without the services does not throw', applyError === null, String(applyError?.stack ?? applyError));
	check('rightbar: neither the tab type nor its body is registered without them', registeredRightTabs.length === tabsBefore && registeredSlotOptions.slice(slotsBefore).every((o) => o.name !== 'sidebar.right.pane.tab') && registeredSlotOptions.slice(slotsBefore).length > 5, JSON.stringify(registeredSlotOptions.slice(slotsBefore).map((o) => o.name)));
	check('rightbar: the skip is reported once and nothing else complains', warns.filter((m) => m.includes('sidebarRightTabs unavailable')).length === 1 && !errors.some((m) => m.includes('inject failed')), JSON.stringify({ warns, errors }));
	await act(async () => { hRoot.render(React.createElement(bareHandoff, { absolutePath: outside, sessionId: 'sess-1' })); });
	check('rightbar: without the service the handoff is the single reader-panel button again', hButtons().length === 1 && !hHost.querySelector('[data-doc-reader-handoff]'), String(hButtons().length));
	capturedFactory(requireStub).apply(ctx); // services back: the full build is registered again
	await act(async () => { hRoot.render(React.createElement(componentRefs['sidebar.right.tab.document.actions'], { absolutePath: outside, sessionId: 'sess-1' })); });
	check('rightbar: with the services back the second button returns', hButtons().length === 2 && !!hHost.querySelector('[data-doc-reader-handoff]') && registeredRightTabs.length === tabsBefore + 1);
	// scene cleanup
	await act(async () => { hRoot.render(null); });
	await act(async () => { rt.render(null); });
	hHost.remove();
	host.remove();
	sel.removeAllRanges();
	for (const p of ['/tmp/rt-note.md', '/tmp/rt-other.md']) files.delete(p);
}

// ---------- menus: official context menu (v1.0.81) ----------
{
	const RT = window.__docReaderRightTab; // fileAddressFor: the address the right sidebar is asked for
	// 0. the load-time apply() ran with the service absent: nothing was contributed
	check('menus: without the service no menu contribution is registered', registeredMenus.length === 0, JSON.stringify(registeredMenus.map((c) => c.id)));
	check('menus: the optional services are NOT named in the plugin inject list', !/inject:\s*\[[^\]]*(contextMenus|uiWorkspace)/.test(source));
	check('menus: the manifest loads the context-menu package before this client', JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8')).dsh.client.inject.includes('@deepseek-ai/dsh-client-ui-context-menu'));
	// 1. a second apply() with the service on: its own slot capture and layout log
	const componentRefs2 = {};
	const layoutCalls2 = [];
	const makeCtx = (overrides = {}) => ({
		effect: (fn) => { try { fn(); } catch {} return () => {}; },
		get: (name) => ({ contextMenus: fakeContextMenus, sidebarRight: fakeSidebarRight, inputTriggers: fakeInputTriggers, uiWorkspace: fakeUiWorkspace })[name],
		shortcuts: { register: () => () => {} },
		logger: { warn: () => {} },
		locale: { register: () => () => {}, bind: () => (key) => key },
		slots: {
			inject: (name, cb) => { try { cb(); } catch (e) { console.error('inject failed', name, e.message); } },
			register: (options, Component) => { componentRefs2[options.name] = Component; return () => {}; },
		},
		layout: { selectPanel: (id) => { layoutCalls2.push(id); } },
		...overrides,
	});
	capturedFactory(requireStub).apply(makeCtx());
	const byTarget = (target, from = 0) => registeredMenus.slice(from).filter((c) => c.target === target);
	const shape = (list) => JSON.stringify(list.map((c) => [c.id, c.target, c.order]));
	check('menus: four contributions — file, image, directory (order 50) and the selection kind (order 100)',
		registeredMenus.length === 4 && byTarget('file').length === 1 && byTarget('image').length === 1 && byTarget('directory').length === 1 && byTarget('doc-reader.selection').length === 1
		&& byTarget('file')[0].order === 50 && byTarget('image')[0].order === 50 && byTarget('directory')[0].order === 50
		&& byTarget('doc-reader.selection')[0].id === 'dsh-doc-reader.selection' && byTarget('doc-reader.selection')[0].order === 100,
		shape(registeredMenus));
	const signal = new dom.window.AbortController().signal;
	// 2. file: an absolute path of a supported type → both actions; anything else is disabled
	const fileMenu = byTarget('file')[0];
	const docPath = '/tmp/ctx-menu.md';
	const abs = await fileMenu.resolve({ sessionId: 'sess-1', path: docPath }, signal);
	check('menus: file → "open in reader" + "read in the right sidebar", enabled for an absolute supported file',
		Array.isArray(abs) && abs.map((a) => a.id).join(',') === 'open-in-reader,read-in-rightbar'
		&& abs[0].label === 'panel.openInReader' && abs[1].label === 'panel.readInRightbar'
		&& abs.every((a) => !a.disabled && typeof a.failureLabel === 'string' && typeof a.run === 'function'), JSON.stringify(abs));
	const rel = await fileMenu.resolve({ sessionId: 'sess-1', path: 'notes/todo.md' }, signal);
	check('menus: file → a workspace-relative path disables both', rel.length === 2 && rel.every((a) => a.disabled === true), JSON.stringify(rel.map((a) => a.id)));
	const exe = await fileMenu.resolve({ sessionId: 'sess-1', path: '/tmp/app.exe' }, signal);
	check('menus: file → an unsupported extension disables both', exe.length === 2 && exe.every((a) => a.disabled === true), JSON.stringify(exe.map((a) => a.id)));
	const odd = await fileMenu.resolve(undefined, signal);
	check('menus: file → a value without a path is disabled, not a crash', Array.isArray(odd) && odd.every((a) => a.disabled === true), JSON.stringify(odd));
	// 3. image / directory
	const imageMenu = byTarget('image')[0];
	const localImage = await imageMenu.resolve({ sessionId: 'sess-1', path: '/tmp/pic final.PNG', url: 'file:///tmp/pic%20final.PNG' }, signal);
	check('menus: image → "open in reader" for a local image', localImage.length === 1 && localImage[0].id === 'open-in-reader' && !localImage[0].disabled, JSON.stringify(localImage));
	const remoteImage = await imageMenu.resolve({ sessionId: 'sess-1', url: 'https://example.com/a.png' }, signal);
	check('menus: image → no action for a remote image (url only)', Array.isArray(remoteImage) && remoteImage.length === 0, JSON.stringify(remoteImage));
	const nonImage = await imageMenu.resolve({ sessionId: 'sess-1', path: docPath, url: 'file:///tmp/ctx-menu.md' }, signal);
	check('menus: image → no action when the local file is not an image', nonImage.length === 0, JSON.stringify(nonImage));
	const dirMenu = byTarget('directory')[0];
	const folder = '/Users/you/Documents/我的笔记/想法';
	const dirAbs = await dirMenu.resolve({ sessionId: 'sess-1', path: folder }, signal);
	check('menus: directory → "browse this folder in the reader"', dirAbs.length === 1 && dirAbs[0].id === 'browse-in-reader' && dirAbs[0].label === 'panel.menuBrowseFolder' && !dirAbs[0].disabled && typeof dirAbs[0].failureLabel === 'string', JSON.stringify(dirAbs));
	const dirRel = await dirMenu.resolve({ sessionId: 'sess-1', path: 'notes' }, signal);
	check('menus: directory → a relative folder is disabled', dirRel.length === 1 && dirRel[0].disabled === true, JSON.stringify(dirRel));
	check('menus: the new labels exist in en / zh / zh-tw', ['en', 'zh', 'zh-tw'].every((l) => registeredLocales[l]?.['panel.menuBrowseFolder'] && registeredLocales[l]?.['panel.menuOpenFailed']));
	// 4. the actions reach the panel — the one registered by the apply() that saw the service
	files.set(docPath, { status: 200, body: '# CtxDoc\n\nctx target words here\n\nmore text\n' });
	localStorage.removeItem('dsh-doc-reader:session');
	for (const k of Object.keys(localStorage)) if (k.startsWith('dsh-doc-reader:draft:')) localStorage.removeItem(k);
	await act(async () => { root.render(React.createElement(componentRefs2.main, { key: 'ctx2' })); });
	await act(async () => { await sleep(120); });
	check('menus: the panel of the second apply() mounts empty (v' + CLIENT_VERSION + ')', rootEl.querySelector('.dr-panel')?.getAttribute('data-doc-reader-version') === CLIENT_VERSION && !rootEl.querySelector('.dr-rename-name'), rootEl.querySelector('.dr-rename-name')?.textContent);
	const openName = () => rootEl.querySelector('.dr-rename-name')?.textContent;
	const rb0 = rightbarCalls.length;
	await act(async () => { abs[0].run(); });
	for (let w = 0; w < 20 && openName() !== 'ctx-menu.md'; w++) await act(async () => { await sleep(50); });
	check('menus: "open in reader" activates the panel and opens the file', layoutCalls2.join(',') === 'doc-reader' && openName() === 'ctx-menu.md', `${layoutCalls2.join(',')} / ${openName()}`);
	const l1 = layoutCalls2.length;
	await act(async () => { abs[1].run(); });
	await act(async () => { await sleep(60); });
	check('menus: "read in the right sidebar" opens the file as a doc-reader tab of that session\'s sidebar',
		rightbarCalls.length === rb0 + 1 && rightbarCalls[rb0].method === 'openResourceIn' && rightbarCalls[rb0].args[0] === 'sess-1' && rightbarCalls[rb0].args[1] === RT.fileAddressFor('sess-1', docPath) && JSON.stringify(rightbarCalls[rb0].args[2]) === JSON.stringify({ kind: 'doc-reader' }), JSON.stringify(rightbarCalls[rb0]));
	check('menus: "read in the right sidebar" leaves the main panel alone', layoutCalls2.length === l1 && openName() === 'ctx-menu.md', `${layoutCalls2.slice(l1)} / ${openName()}`);
	const realOpenIn = fakeSidebarRight.openResourceIn;
	fakeSidebarRight.openResourceIn = () => { throw new Error('no sidebar'); };
	const l2 = layoutCalls2.length;
	await act(async () => { abs[1].run(); });
	await act(async () => { await sleep(60); });
	fakeSidebarRight.openResourceIn = realOpenIn;
	check('menus: when the right sidebar throws, "read in the right sidebar" falls back to the reader panel', layoutCalls2.slice(l2).join(',') === 'doc-reader' && openName() === 'ctx-menu.md', `${layoutCalls2.slice(l2)} / ${openName()}`);
	const listCalls = [];
	routeHandlers.set('/list?', async (url) => {
		const listed = decodeURIComponent(url.split('path=')[1] ?? '');
		listCalls.push(listed);
		return respond(200, JSON.stringify({ path: listed, entries: [{ name: 'inside.md', path: `${listed}/inside.md`, directory: false, size: 12 }] }));
	});
	const dialog = () => rootEl.querySelector('[role="dialog"][aria-label="panel.browse"]');
	check('menus: no file browser is open before the folder action', !dialog());
	const l3 = layoutCalls2.length;
	await act(async () => { dirAbs[0].run(); });
	await act(async () => { await sleep(80); });
	check('menus: "browse this folder" activates the panel and opens the file browser AT that folder',
		layoutCalls2.slice(l3).join(',') === 'doc-reader' && !!dialog() && listCalls.at(-1) === folder && [...dialog().querySelectorAll('.dr-crumb')].map((c) => c.textContent).join('›').endsWith('想法') && dialog().textContent.includes('inside.md'),
		`${layoutCalls2.slice(l3)} / ${listCalls.at(-1)} / ${[...(dialog()?.querySelectorAll('.dr-crumb') ?? [])].map((c) => c.textContent).join('›')}`);
	await act(async () => { [...rootEl.querySelectorAll('button')].find((b) => (b.getAttribute('aria-label') || b.getAttribute('title')) === 'panel.close')?.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
	routeHandlers.delete('/list?');
	check('menus: the file browser closes', !dialog());
	// 5. right-click inside the panel → the STANDARD menu carries the selection, the document, the pointer position
	const content = rootEl.querySelector('.dr-content');
	const sel = document.getSelection();
	const range = document.createRange();
	const pick = (needle) => [...rootEl.querySelectorAll('.dr-content *')].filter((el) => el.textContent.includes(needle) && el.children.length === 0).pop();
	range.selectNodeContents(pick('ctx target words'));
	sel.removeAllRanges();
	sel.addRange(range);
	const opens0 = menuOpens.length;
	await act(async () => { content.dispatchEvent(new dom.window.MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 77, clientY: 88 })); });
	check('menus: right-click with a selection opens the standard menu with selection + document + pointer position',
		menuOpens.length === opens0 + 1 && menuOpens[opens0].target?.kind === 'doc-reader.selection' && menuOpens[opens0].target.value?.text === 'ctx target words here' && menuOpens[opens0].target.value?.path === docPath && menuOpens[opens0].target.value?.name === 'ctx-menu.md' && menuOpens[opens0].point?.x === 77 && menuOpens[opens0].point?.y === 88,
		JSON.stringify(menuOpens[opens0]));
	check('menus: and the reader\'s own menu stays closed', !rootEl.querySelector('[data-doc-reader-menu]'));
	sel.removeAllRanges();
	await act(async () => { content.dispatchEvent(new dom.window.MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 10, clientY: 10 })); });
	check('menus: right-click without a selection still opens the standard menu (empty selection, document kept)', menuOpens.length === opens0 + 2 && menuOpens[opens0 + 1].target?.kind === 'doc-reader.selection' && menuOpens[opens0 + 1].target.value?.text === '' && menuOpens[opens0 + 1].target.value?.path === docPath, JSON.stringify(menuOpens[opens0 + 1]));
	const realMenuOpen = fakeContextMenus.open;
	fakeContextMenus.open = () => { throw new Error('menu failed'); };
	await act(async () => { content.dispatchEvent(new dom.window.MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 12, clientY: 12 })); });
	fakeContextMenus.open = realMenuOpen;
	check('menus: when the service cannot open, the reader\'s own menu is shown instead', !!rootEl.querySelector('[data-doc-reader-menu]'));
	await act(async () => { rootEl.dispatchEvent(new dom.window.MouseEvent('mousedown', { bubbles: true })); });
	// 6. the selection kind's actions: the built-in menu's five, in its order
	const selectionMenu = byTarget('doc-reader.selection')[0];
	const value = { text: 'ctx target words here', path: docPath, name: 'ctx-menu.md' };
	const five = await selectionMenu.resolve(value, signal);
	check('menus: selection → quote, copy, search in document, translate, reveal — the built-in menu\'s order and labels',
		five.map((a) => a.id).join(',') === 'quote,copy,search,translate,reveal' && five.map((a) => a.label).join('|') === 'panel.quoteToChat|panel.menuCopy|panel.menuSearchInDoc|panel.translate|panel.revealInFinder' && five.every((a) => typeof a.run === 'function'), JSON.stringify(five));
	const revealOnly = await selectionMenu.resolve({ text: '', path: docPath, name: 'ctx-menu.md' }, signal);
	check('menus: selection → without a selection only "reveal"', revealOnly.map((a) => a.id).join(',') === 'reveal', JSON.stringify(revealOnly.map((a) => a.id)));
	const noDoc = await selectionMenu.resolve({ text: 'abc', path: null, name: '' }, signal);
	check('menus: selection → without a document the four text actions remain', noDoc.map((a) => a.id).join(',') === 'quote,copy,search,translate', JSON.stringify(noDoc.map((a) => a.id)));
	const nothing = await selectionMenu.resolve({ text: '', path: null, name: '' }, signal);
	check('menus: selection → nothing without a selection or a document', nothing.length === 0, JSON.stringify(nothing));
	// 7. run them: "search in document" fills the view's search box
	const searchBox = () => rootEl.querySelector('.dr-viewbar input[type="search"], .dr-viewbar input[type="text"]');
	await act(async () => { five[2].run(); });
	await act(async () => { await sleep(60); });
	check('menus: "search in document" fills the search box with the selection', searchBox()?.value === 'ctx target words here', searchBox()?.value);
	// (the throwing `open` of the next probe is not recorded by the fake)
	check('menus: running an action opens no menu', menuOpens.length === opens0 + 2, String(menuOpens.length - opens0));
	// "translate" opens the overlay on the selection (after the panel is made active)
	let translatePosted = null;
	routeHandlers.set('/translate', async (url, opts) => { translatePosted = JSON.parse(opts.body); return respond(200, JSON.stringify({ ok: true, text: '标准菜单的译文' })); });
	const l4 = layoutCalls2.length;
	await act(async () => { five[3].run(); });
	await act(async () => { await sleep(80); });
	check('menus: "translate" opens the translation overlay on the selection', translatePosted?.text === 'ctx target words here' && rootEl.querySelector('[data-doc-reader-translate]')?.textContent.includes('标准菜单的译文') && layoutCalls2.slice(l4).join(',') === 'doc-reader', JSON.stringify(translatePosted));
	await act(async () => { [...rootEl.querySelectorAll('button')].find((b) => (b.getAttribute('aria-label') || b.getAttribute('title')) === 'panel.close')?.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
	routeHandlers.delete('/translate');
	// "quote": through the existing composer bridge; the outcome is reported in the status bar
	const Bridge2 = componentRefs2['conversation.composer.dock'];
	const quoted2 = [];
	const bHost = document.createElement('div');
	document.body.appendChild(bHost);
	const bRoot = createRoot(bHost);
	await act(async () => { bRoot.render(React.createElement(Bridge2, { inputActions: { insertQuote: (text) => { quoted2.push(text); return true; } }, sessionId: 'sess-1' })); });
	await act(async () => { await sleep(30); });
	await act(async () => { await five[0].run(); });
	await act(async () => { await sleep(40); });
	check('menus: "quote" sends the selection, sourced with the file name, to the chat', quoted2.length === 1 && quoted2[0] === '> 《ctx-menu.md》\n> ctx target words here', JSON.stringify(quoted2));
	check('menus: "quote" reports the outcome in the panel status bar', rootEl.querySelector('.dr-status')?.textContent.includes('panel.quotedToChat'), rootEl.querySelector('.dr-status')?.textContent);
	await act(async () => { bRoot.render(React.createElement('div')); });
	bHost.remove();
	// "copy": the clipboard, and a note in the status bar
	const nav = dom.window.navigator;
	const origClipboard = nav.clipboard;
	const copiedTexts = [];
	nav.clipboard = { writeText: async (t) => { copiedTexts.push(t); } };
	await act(async () => { five[1].run(); });
	await act(async () => { await sleep(30); });
	nav.clipboard = origClipboard;
	check('menus: "copy" copies the bare selection and reports it', copiedTexts.length === 1 && copiedTexts[0] === 'ctx target words here' && rootEl.querySelector('.dr-status')?.textContent.includes('panel.copied'), JSON.stringify(copiedTexts));
	// "reveal": the Host's reveal route
	const reveals = [];
	routeHandlers.set('/reveal', async (url) => { reveals.push(decodeURIComponent(url.split('path=')[1] ?? '')); return respond(200, '{}'); });
	await act(async () => { five[4].run(); });
	await act(async () => { await sleep(20); });
	routeHandlers.delete('/reveal');
	check('menus: "reveal" calls the Host reveal route for the open document', reveals.length === 1 && reveals[0] === docPath, JSON.stringify(reveals));
	// 8. without the service: the load-time panel and its own menu are unchanged. (The new
	//    panel reads the saved session during its first render, i.e. BEFORE the old one's
	//    unmount save runs — and the session was cleared above — so the file is opened again.)
	await act(async () => { root.render(React.createElement(Panel, { key: 'menus-own' })); });
	await openFile(docPath, '# CtxDoc\n\nctx target words here\n\nmore text\n');
	range.selectNodeContents(pick('ctx target words'));
	sel.removeAllRanges();
	sel.addRange(range);
	const opens1 = menuOpens.length;
	check('menus: the load-time panel is back on the document', openName() === 'ctx-menu.md', String(openName()));
	await act(async () => { rootEl.querySelector('.dr-content').dispatchEvent(new dom.window.MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 44, clientY: 44 })); });
	const own = rootEl.querySelector('[data-doc-reader-menu]');
	check('menus: without the service the reader\'s own menu opens and the standard one is never asked', !!own && menuOpens.length === opens1, `${!!own} / ${menuOpens.length - opens1}`);
	check('menus: the own menu keeps its five entries with a selection', !!own && ['panel.quoteToChat', 'panel.menuCopy', 'panel.menuSearchInDoc', 'panel.translate', 'panel.revealInFinder'].every((k) => own.textContent.includes(k)), own?.textContent);
	// (its quote / copy / translate entries run unchanged: scenes 21, 22 and 26)
	const ownSearch = own && [...own.querySelectorAll('button')].find((b) => b.textContent.includes('panel.menuSearchInDoc'));
	await act(async () => { ownSearch?.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
	await act(async () => { await sleep(60); });
	check('menus: the own menu\'s "search in document" still fills the search box', searchBox()?.value === 'ctx target words here', searchBox()?.value);
	sel.removeAllRanges();
	// 9. a registry that rejects the registration (duplicate id after a plugin reload):
	//    apply() neither throws nor loses the panel; each rejection is reported once
	const warns9 = [];
	const refs9 = {};
	let applyError9 = null;
	try {
		capturedFactory(requireStub).apply(makeCtx({
			effect: (fn) => { fn(); return () => {}; },
			logger: { warn: (message) => { warns9.push(String(message)); } },
			get: (name) => (name === 'contextMenus' ? { register: () => { throw new Error('Duplicate menu contribution'); }, open: () => {} } : undefined),
			slots: { inject: (name, cb) => { try { cb(); } catch (e) { console.error('inject failed', name, e.message); } }, register: (options, Component) => { refs9[options.name] = Component; return () => {}; } },
		}));
	} catch (e) { applyError9 = e; }
	check('menus: a rejected registration never throws out of apply(), is reported once per contribution, and keeps the panel', applyError9 === null && warns9.filter((m) => m.includes('menu unavailable')).length === 4 && typeof refs9.main === 'function', JSON.stringify({ applyError9: String(applyError9), warns9 }));
	// 10. a host without the right sidebar: the file menu offers the reader panel only
	const m0 = registeredMenus.length;
	capturedFactory(requireStub).apply(makeCtx({ get: (name) => ({ contextMenus: fakeContextMenus })[name] }));
	const noRight = await byTarget('file', m0)[0].resolve({ sessionId: 'sess-1', path: docPath }, signal);
	check('menus: without the right sidebar the file menu offers the reader panel only', noRight.map((a) => a.id).join(',') === 'open-in-reader', JSON.stringify(noRight));
	// 11. the suite's own ctx honours its switch: on → the contributions, off → none
	contextMenusOn = true;
	const m1 = registeredMenus.length;
	capturedFactory(requireStub).apply(ctx);
	contextMenusOn = false;
	const m2 = registeredMenus.length;
	capturedFactory(requireStub).apply(ctx);
	check('menus: the switchable fake of the suite ctx — on registers the four contributions, off registers none', registeredMenus.length === m1 + 4 && m2 === m1 + 4 && byTarget('doc-reader.selection', m1).length === 1, `${m1} → ${m2} → ${registeredMenus.length}`);
	// scene cleanup
	files.delete(docPath);
}

// ---------- related: related sessions in the content sidebar (v1.0.82) ----------
{
	const RR = window.__docReaderRelated;
	check('related: the helpers are exposed on the test seam', !!RR && typeof RR.insideRoot === 'function' && typeof RR.relativeTime === 'function' && typeof RR.ContentSidebar === 'function', String(RR));
	// the pure helpers
	const root0 = '/tmp/relnotes';
	check('related: insideRoot — the root itself and what lies under root/ (a trailing root slash is ignored); not a sibling prefix, a parent, or a missing value',
		RR.insideRoot(root0, root0) && RR.insideRoot(`${root0}/a/b.md`, root0) && RR.insideRoot(`${root0}/a.md`, `${root0}/`)
		&& !RR.insideRoot('/tmp/relnotes2/a.md', root0) && !RR.insideRoot('/tmp', root0) && !RR.insideRoot(null, root0) && !RR.insideRoot(`${root0}/a.md`, null) && !RR.insideRoot(`${root0}/a.md`, '') && !RR.insideRoot(undefined, undefined));
	const key = (k) => k;
	const num = (k) => (/rel(Minutes|Hours|Days)Ago$/.test(k) ? '{n}' : k); // the placeholder-only forms: the number must be substituted
	const now = Date.now();
	const older = RR.relativeTime(now - 30 * 24 * 60 * 60 * 1000, key);
	check('related: relativeTime — just now / N minutes / N hours / N days, then a calendar date; an unknown time is empty',
		RR.relativeTime(now - 59 * 1000, num) === 'panel.relJustNow' && RR.relativeTime(now - 60 * 1000, num) === '1'
		&& RR.relativeTime(now - 5 * 60 * 1000, num) === '5' && RR.relativeTime(now - 60 * 60 * 1000, num) === '1'
		&& RR.relativeTime(now - 3 * 60 * 60 * 1000, num) === '3' && RR.relativeTime(now - 24 * 60 * 60 * 1000, num) === '1'
		&& RR.relativeTime(now - 6 * 24 * 60 * 60 * 1000, num) === '6'
		&& RR.relativeTime(now - 5 * 60 * 1000, key) === 'panel.relMinutesAgo' && RR.relativeTime(now - 3 * 60 * 60 * 1000, key) === 'panel.relHoursAgo' && RR.relativeTime(now - 2 * 24 * 60 * 60 * 1000, key) === 'panel.relDaysAgo'
		&& !older.includes('panel.') && /\d/.test(older)
		&& RR.relativeTime(new Date(now - 2 * 60 * 1000).toISOString(), num) === '2'
		&& RR.relativeTime(0, key) === '' && RR.relativeTime(undefined, key) === '' && RR.relativeTime('not a date', key) === '', JSON.stringify([older]));
	// the panel: the notes library → the block; elsewhere → none
	routeHandlers.set('/config', async () => respond(200, JSON.stringify({ notesDir: root0 })));
	localStorage.setItem('dsh-doc-reader:notes-root', JSON.stringify(root0));
	const relCalls = []; // every /sessions-for request: { path, signal }
	const pendingReplies = []; // resolve() of the requests the mock holds back
	const relAnswer = { mode: 'ok', sessions: [] }; // ok | hold | 503 | reject
	routeHandlers.set('/sessions-for', async (url, opts) => {
		relCalls.push({ path: decodeURIComponent(url.split('path=')[1] ?? ''), signal: opts.signal });
		if (relAnswer.mode === 'hold') return new Promise((resolve) => { pendingReplies.push(resolve); });
		if (relAnswer.mode === '503') return respond(503, JSON.stringify({ error: '会话检索服务不可用(sessionQuery 未挂载)' }));
		if (relAnswer.mode === 'reject') throw new TypeError('Failed to fetch');
		return respond(200, JSON.stringify({ sessions: relAnswer.sessions }));
	});
	const block = () => rootEl.querySelector('[data-doc-reader-related]');
	const rows = () => [...rootEl.querySelectorAll('[data-doc-reader-related-session]')];
	const stage = async (name, text) => { files.set(`${root0}/${name}`, { status: 200, body: text }); await openFile(`${root0}/${name}`, text); await act(async () => { await sleep(80); }); };
	// loading: the answer is held back
	relAnswer.mode = 'hold';
	localStorage.removeItem('dsh-doc-reader:session'); // no restore of a document an earlier scene deleted (it would flash an error)
	for (const k of Object.keys(localStorage)) if (k.startsWith('dsh-doc-reader:draft:')) localStorage.removeItem(k);
	await act(async () => { root.render(React.createElement(Panel, { key: 'related' })); });
	await stage('week.md', '# Week\n\nsome note body\n');
	check('related: while the request is pending the block shows a loading line', block()?.getAttribute('data-doc-reader-related') === 'loading' && block().textContent.includes('panel.relatedLoading') && relCalls.length === 1 && relCalls[0].path === `${root0}/week.md`, `${block()?.textContent} / ${JSON.stringify(relCalls.map((c) => c.path))}`);
	check('related: the block is the last element of the content sidebar (below the outline)', rootEl.querySelector('aside')?.lastElementChild === block() && !!rootEl.querySelector('aside button[title="Week"]'), rootEl.querySelector('aside')?.getAttribute('aria-label'));
	relAnswer.mode = 'ok';
	const three = [
		{ sessionId: 's-recent', title: '改周会笔记', hits: 3, lastAt: now - 20 * 1000 },
		{ sessionId: 's-untitled', title: '', hits: 1, lastAt: now - 5 * 60 * 1000 },
		{ sessionId: 's-old', title: '读书摘录', hits: 7, lastAt: now - 3 * 60 * 60 * 1000 },
	];
	relAnswer.sessions = three;
	pendingReplies.splice(0).forEach((resolve) => resolve(respond(200, JSON.stringify({ sessions: three }))));
	await act(async () => { await sleep(60); });
	check('related: rows — title (or "Untitled session"), relative time, hit count; newest first',
		block()?.getAttribute('data-doc-reader-related') === 'ready' && rows().map((r) => r.getAttribute('data-doc-reader-related-session')).join(',') === 's-recent,s-untitled,s-old'
		&& rows()[0].textContent.includes('改周会笔记') && rows()[0].textContent.includes('panel.relJustNow') && rows()[0].textContent.includes('panel.relHits')
		&& rows()[1].textContent.includes('panel.untitledSession') && rows()[1].textContent.includes('panel.relMinutesAgo')
		&& rows()[2].textContent.includes('3 panel.relHoursAgo') === false && rows()[2].textContent.includes('panel.relHoursAgo') && rows()[2].textContent.includes('panel.relHits'), rows().map((r) => r.textContent).join(' | '));
	check('related: still exactly one request for this document', relCalls.length === 1, String(relCalls.length));
	const opened0 = openedSessions.length;
	await act(async () => { rows()[1].dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
	check('related: a click opens that session through ctx.uiWorkspace.openSession(sessionId)', openedSessions.length === opened0 + 1 && openedSessions[opened0] === 's-untitled', JSON.stringify(openedSessions));
	check('related: the new labels exist in en / zh / zh-tw', ['en', 'zh', 'zh-tw'].every((l) => registeredLocales[l]?.['panel.relatedSessions'] && registeredLocales[l]?.['panel.relatedEmpty'] && registeredLocales[l]?.['panel.relatedUnavailable'] && registeredLocales[l]?.['panel.untitledSession'] && registeredLocales[l]?.['panel.relMinutesAgo'] && registeredLocales[l]?.['panel.relHits']));
	// outside the library
	files.set('/tmp/rel-other.md', { status: 200, body: '# Other\n\noutside the library\n' });
	await openFile('/tmp/rel-other.md', '# Other\n\noutside the library\n');
	await act(async () => { await sleep(80); });
	check('related: a document outside the library shows no block and asks nothing (its outline column is unchanged)', !block() && relCalls.length === 1 && !!rootEl.querySelector('aside button[title="Other"]'), `${!!block()} / ${relCalls.length}`);
	// a library note without an outline
	await stage('plain.txt', 'plain text, no headings\n');
	check('related: a library note without an outline still gets the sidebar column — for its related sessions only',
		!!block() && rows().length === 3 && rootEl.querySelector('aside')?.getAttribute('aria-label') === 'panel.relatedSessions' && relCalls.length === 2 && relCalls[1].path === `${root0}/plain.txt` && !rootEl.querySelector('aside button[title="plain"]'), `${relCalls.length} / ${rootEl.querySelector('aside')?.getAttribute('aria-label')}`);
	check('related: that column carries the sidebar collapse button', !!block()?.querySelector('button[title="panel.collapseSidebar"]'));
	await act(async () => { block().querySelector('button[title="panel.collapseSidebar"]').dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
	check('related: collapsing the column hides it and leaves the expand button', !block() && !!rootEl.querySelector('.dr-toc-expand'));
	const callsCollapsed = relCalls.length;
	await act(async () => { rootEl.querySelector('.dr-toc-expand').dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
	await act(async () => { await sleep(60); });
	check('related: expanding again brings the block back (one fresh request)', !!block() && rows().length === 3 && relCalls.length === callsCollapsed + 1, `${rows().length} / ${relCalls.length - callsCollapsed}`);
	// switching documents: a new request, the old one aborted, its late answer ignored
	relAnswer.mode = 'hold';
	await stage('hold-a.md', '# A\n\na\n');
	await stage('hold-b.md', '# B\n\nb\n');
	const callA = relCalls.at(-2);
	const callB = relCalls.at(-1);
	check('related: switching documents starts a request for the new path and aborts the old one', callA.path === `${root0}/hold-a.md` && callB.path === `${root0}/hold-b.md` && callA.signal?.aborted === true && callB.signal?.aborted === false && block()?.getAttribute('data-doc-reader-related') === 'loading', JSON.stringify({ a: callA.path, aAborted: callA.signal?.aborted, b: callB.path, bAborted: callB.signal?.aborted }));
	pendingReplies.shift()(respond(200, JSON.stringify({ sessions: [{ sessionId: 'stale', title: 'STALE ROW', hits: 1, lastAt: now }] })));
	await act(async () => { await sleep(40); });
	check('related: the aborted request\'s late answer is ignored', !rootEl.textContent.includes('STALE ROW') && block()?.getAttribute('data-doc-reader-related') === 'loading', rootEl.textContent.includes('STALE ROW') ? 'stale row rendered' : block()?.getAttribute('data-doc-reader-related'));
	relAnswer.mode = 'ok';
	pendingReplies.splice(0).forEach((resolve) => resolve(respond(200, JSON.stringify({ sessions: [] }))));
	await act(async () => { await sleep(60); });
	check('related: an empty answer reads "no session mentions this note"', block()?.getAttribute('data-doc-reader-related') === 'ready' && rows().length === 0 && block().textContent.includes('panel.relatedEmpty'), block()?.textContent);
	// unavailable: 503 / a failed request — one quiet line, never a dialog
	relAnswer.mode = '503';
	await stage('err.md', '# Err\n\ne\n');
	check('related: a 503 is one quiet line — no dialog, no alert, no error flash', block()?.getAttribute('data-doc-reader-related') === 'error' && block().textContent.includes('panel.relatedUnavailable') && !rootEl.querySelector('[role="dialog"], [role="alert"]') && !rootEl.querySelector('.dr-status')?.textContent.includes('panel.error'), `${block()?.textContent} / ${rootEl.querySelector('.dr-status')?.textContent}`);
	relAnswer.mode = 'reject';
	await stage('down.md', '# Down\n\nd\n');
	check('related: a failed request is the same one line', block()?.getAttribute('data-doc-reader-related') === 'error' && block().textContent.includes('panel.relatedUnavailable') && rows().length === 0, block()?.textContent);
	// at most 20 rows; collapsible, expanded by default
	relAnswer.mode = 'ok';
	relAnswer.sessions = Array.from({ length: 25 }, (_, i) => ({ sessionId: `s-${i}`, title: `Session ${i}`, hits: i + 1, lastAt: now - (i + 1) * 60 * 1000 }));
	await stage('many.md', '# Many\n\nm\n');
	const toggle = () => block()?.querySelector('button[aria-expanded]');
	check('related: at most 20 rows, newest first', rows().length === 20 && rows()[0].getAttribute('data-doc-reader-related-session') === 's-0' && rows()[19].getAttribute('data-doc-reader-related-session') === 's-19' && !rootEl.querySelector('[data-doc-reader-related-session="s-20"]') && RR.RELATED_SESSIONS_MAX === 20, rows().map((r) => r.getAttribute('data-doc-reader-related-session')).join(','));
	check('related: the block is expanded by default', toggle()?.getAttribute('aria-expanded') === 'true' && rows().length === 20);
	const callsToggled = relCalls.length;
	await act(async () => { toggle().dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
	check('related: the title row collapses the list; the block itself stays', toggle()?.getAttribute('aria-expanded') === 'false' && rows().length === 0 && !!block());
	await act(async () => { toggle().dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
	check('related: ... and expands it again, without a new request', rows().length === 20 && relCalls.length === callsToggled, `${rows().length} / ${relCalls.length - callsToggled}`);
	// the sidebar on its own: the clicked row's id goes to onOpenSession verbatim. Its `t`
	// keeps the placeholders, so the substituted numbers become visible here
	const opened2 = [];
	const cHost = document.createElement('div');
	document.body.appendChild(cHost);
	const cRoot = createRoot(cHost);
	relAnswer.sessions = three;
	const ph = (k) => ({ 'panel.relHits': '{n} hits', 'panel.relMinutesAgo': '{n} min', 'panel.relHoursAgo': '{n} h', 'panel.relJustNow': 'now' }[k] ?? k);
	await act(async () => { cRoot.render(React.createElement(RR.ContentSidebar, { model: null, t: ph, relatedPath: `${root0}/week.md`, onOpenSession: (id) => opened2.push(id) })); });
	await act(async () => { await sleep(60); });
	const cRows = [...cHost.querySelectorAll('[data-doc-reader-related-session]')];
	await act(async () => { cRows[2].dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
	check('related: ContentSidebar hands the clicked row\'s session id to its onOpenSession', cRows.length === 3 && opened2.length === 1 && opened2[0] === 's-old' && cHost.querySelector('aside')?.getAttribute('aria-label') === 'panel.relatedSessions', JSON.stringify({ cRows: cRows.length, opened2 }));
	check('related: a row shows title, relative time and hit count with the numbers substituted', cRows[0].textContent.includes('改周会笔记') && cRows[0].textContent.includes('now') && cRows[0].textContent.includes('3 hits') && cRows[1].textContent.includes('5 min') && cRows[1].textContent.includes('1 hits') && cRows[2].textContent.includes('3 h') && cRows[2].textContent.includes('7 hits'), cRows.map((r) => r.textContent).join(' | '));
	await act(async () => { cRoot.render(React.createElement(RR.ContentSidebar, { model: null, t: key })); });
	check('related: ContentSidebar without an outline and without a library path renders nothing', cHost.childElementCount === 0, String(cHost.childElementCount));
	await act(async () => { cRoot.render(null); });
	cHost.remove();
	// scene cleanup
	routeHandlers.delete('/sessions-for');
	routeHandlers.delete('/config');
	localStorage.removeItem('dsh-doc-reader:notes-root');
	for (const name of ['week.md', 'plain.txt', 'hold-a.md', 'hold-b.md', 'err.md', 'down.md', 'many.md']) files.delete(`${root0}/${name}`);
	files.delete('/tmp/rel-other.md');
}

// ---------- settings section: the "Notes Reader" page of the standard settings dialog (v1.0.83) ----------
{
	// 0. the load-time apply() registered the page, with the shape the settings shell reads
	const Section = componentRefs['settings.section'];
	const sectionOptions = registeredSlotOptions.filter((o) => o.name === 'settings.section');
	// (earlier scenes re-applied the suite ctx a few times; the load-time apply() is the first of them)
	check('settings-section: the load-time apply() registers a settings.section component (as does every later apply() with the suite ctx)', typeof Section === 'function' && sectionOptions.length >= 1 && sectionOptions.every((o) => o.id === 'dsh-doc-reader'), `${typeof Section} / ${sectionOptions.length}`);
	const so = sectionOptions[0] ?? {};
	const manifest = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
	check('settings-section: registration — id dsh-doc-reader, order 30 (after the official agent-presets page at 20), locale doc-reader, and a label thunk naming the panel',
		so.id === 'dsh-doc-reader' && so.order === 30 && so.locale === 'doc-reader' && typeof so.label === 'function' && so.label() === 'panel.title', JSON.stringify(so));
	check('settings-section: the manifest loads the settings shell before this client; no card package and no optional service name sits in an inject list',
		Array.isArray(manifest.dsh.client.inject) && manifest.dsh.client.inject.includes('@deepseek-ai/dsh-client-ui-settings-general') && !manifest.dsh.client.inject.some((p) => /action-card/.test(p))
		&& !/inject:\s*\[[^\]]*(actionCards|contextMenus|uiWorkspace|sidebarRight|settings)/.test(source), JSON.stringify(manifest.dsh.client.inject));
	// 1. rendered the way the shell does: owner props { close } and t for the declared locale
	const sHost = document.createElement('div');
	document.body.appendChild(sHost);
	const sRoot = createRoot(sHost);
	let closed = 0;
	const settingsBefore = localStorage.getItem('dsh-doc-reader:settings');
	const notesRootBefore = localStorage.getItem('dsh-doc-reader:notes-root');
	localStorage.setItem('dsh-doc-reader:settings', JSON.stringify({ fontSize: 15, lineHeight: 1.7, recentLimit: 20, mdWysiwyg: false, translateEngine: 'bing', lang: 'auto' }));
	localStorage.removeItem('dsh-doc-reader:notes-root');
	const DEFAULT_DIR = '/tmp/default-notes'; // what the Host answers for an empty folder
	const cfgPosts = [];
	let cfgState = { noteToolEnabled: true, noteWriteConfirm: 'first', notesDir: '/tmp/settings-notes' };
	let rejectDir = false; // next folder POST fails
	routeHandlers.set('/config', async (url, opts) => {
		if (opts.method === 'POST') {
			const patch = JSON.parse(opts.body);
			cfgPosts.push(patch);
			if ('notesDir' in patch && rejectDir) { rejectDir = false; return respond(400, JSON.stringify({ error: 'notes folder is not writable' })); }
			Object.assign(cfgState, 'notesDir' in patch && !patch.notesDir.trim() ? { ...patch, notesDir: DEFAULT_DIR } : patch); // '' → the default, as the Host resolves it
		}
		return respond(200, JSON.stringify(cfgState));
	});
	await act(async () => { sRoot.render(React.createElement(Section, { close: () => { closed += 1; }, t: (k) => k })); });
	await act(async () => { await sleep(80); });
	const text = () => sHost.textContent;
	const form = () => sHost.querySelector('[data-doc-reader-settings-form]');
	const stored = () => JSON.parse(localStorage.getItem('dsh-doc-reader:settings') ?? '{}');
	check('settings-section: heading, client version, the "reader reopens" hint, the shared form and the Done button',
		sHost.querySelector('[data-doc-reader-settings-section]')?.getAttribute('aria-label') === 'panel.settings' && text().includes('panel.settingsInstant') && sHost.querySelector('[data-doc-reader-client-version]')?.textContent === `v${CLIENT_VERSION}` && !!form() && !!sHost.querySelector('[data-doc-reader-settings-done]'), text().slice(0, 200));
	check('settings-section: the same controls as the ⚙ overlay — font size, line height, recent limit, PDF / DOCX switches, WYSIWYG, readable line length (v1.0.90), language, right-sidebar takeover (v1.0.89), translation target + engine, notes folder, the two Host switches',
		['panel.setFontSize', 'panel.setLineHeight', 'panel.setRecentLimit', 'panel.setPdfTextLayer', 'panel.setDocxBreakPages', 'panel.setMdWysiwyg', 'panel.setReadableWidth', 'panel.setLanguage', 'panel.setRightTabAll', 'panel.translateTarget', 'panel.translateEngine', 'panel.setNotesDir', 'panel.cfgNoteTool', 'panel.cfgNoteConfirm'].every((k) => text().includes(k))
		&& !!sHost.querySelector('[data-doc-reader-notes-dir]') && !!sHost.querySelector('[data-doc-reader-note-tool]') && !!sHost.querySelector('[data-doc-reader-note-confirm-panel]') && !!sHost.querySelector('[data-doc-reader-right-tab-all]')
		&& form().querySelector('[data-doc-reader-readable]') && form().querySelector('[data-doc-reader-autosave]') && form().querySelector('[data-doc-reader-daily-dir]') && form().querySelector('[data-doc-reader-template-dir]') && form().querySelector('[data-doc-reader-daily-template]') && form().querySelector('[data-doc-reader-link-preview]') && form().querySelector('[data-doc-reader-math]') && form().querySelector('[data-doc-reader-show-chars]') && form().querySelector('[data-doc-reader-side-spacing]') && form().querySelectorAll('input, select').length === 23, `${form()?.querySelectorAll('input, select').length} inputs/selects`); // v1.0.90: + the readable line length switch; v1.0.107: + the hover preview switch; v1.0.121: + the character-count switch and the side-spacing field
	check('settings-section: the folder field starts from the Host config, which is also cached for the reader panel', sHost.querySelector('[data-doc-reader-notes-dir]')?.value === '/tmp/settings-notes' && localStorage.getItem('dsh-doc-reader:notes-root') === JSON.stringify('/tmp/settings-notes'), `${sHost.querySelector('[data-doc-reader-notes-dir]')?.value} / ${localStorage.getItem('dsh-doc-reader:notes-root')}`);
	check('settings-section: brings the reader stylesheet (the panel may never have mounted in this page)', [...sHost.querySelectorAll('style')].some((el) => el.textContent.includes('.dr-btn{')), String(sHost.querySelectorAll('style').length));
	check('settings-section: merely mounting posts nothing and rewrites no setting', cfgPosts.length === 0 && stored().fontSize === 15, JSON.stringify(cfgPosts));
	// v1.0.131: the settings' last line — the GitHub link (mark and name) and the Star prompt
	{ const section = sHost.querySelector('[data-doc-reader-settings-section]'); const foot = sHost.querySelector('[data-doc-reader-settings-foot]'); const done = sHost.querySelector('[data-doc-reader-settings-done]'); const links = foot ? [...foot.querySelectorAll('a')] : []; const order = [...section.querySelectorAll('*')];
		check('settings-section (v1.0.131): the footer under Done is the page\'s last line — the GitHub link (mark and name) and the Star prompt, two links to the repository page in a new tab without the referrer; no control, outside the form, nothing posted',
			!!foot && section.lastElementChild === foot && order.indexOf(foot) > order.indexOf(done) && !form().contains(foot) && links.length === 2
			&& links.every((a) => a.getAttribute('href') === REPO && a.target === '_blank' && /(^|\s)noopener(\s|$)/u.test(a.rel) && /(^|\s)noreferrer(\s|$)/u.test(a.rel))
			&& foot.querySelector('[data-doc-reader-settings-repo]')?.textContent === 'GitHub' && !!foot.querySelector('[data-doc-reader-settings-repo] > svg[aria-hidden="true"]') && foot.querySelector('[data-doc-reader-settings-repo] > svg > path')?.getAttribute('d')?.length === 571 && foot.querySelector('[data-doc-reader-settings-star]')?.textContent === '★ panel.settingsStar'
			&& foot.querySelectorAll('input, select, button, textarea').length === 0 && cfgPosts.length === 0 && stored().fontSize === 15
			&& ['en', 'zh', 'zh-tw'].every((l) => ['panel.settingsStar', 'panel.settingsRepoTip'].every((k) => registeredLocales[l]?.[k])),
			foot?.outerHTML.slice(0, 320)); }
	// 2. a client setting is stored AT ONCE — there is no Save step on this page
	const inputSetter = Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value').set;
	const selectSetter = Object.getOwnPropertyDescriptor(dom.window.HTMLSelectElement.prototype, 'value').set;
	const typeInto = async (el, value) => { await act(async () => { inputSetter.call(el, value); el.dispatchEvent(new dom.window.Event('input', { bubbles: true })); }); await act(async () => { await sleep(10); }); };
	const choose = async (el, value) => { await act(async () => { selectSetter.call(el, value); el.dispatchEvent(new dom.window.Event('change', { bubbles: true })); }); await act(async () => { await sleep(10); }); };
	const rowOf = (label) => [...form().querySelectorAll('div')].find((d) => d.children.length >= 2 && d.children[0]?.textContent === label);
	const numberInput = (label) => rowOf(label)?.querySelector('input[type="number"]');
	await typeInto(numberInput('panel.setFontSize'), '20');
	await typeInto(numberInput('panel.setLineHeight'), '1.9');
	check('settings-section: changing the font size / line height writes localStorage settings immediately', stored().fontSize === 20 && stored().lineHeight === 1.9 && numberInput('panel.setFontSize').value === '20', JSON.stringify(stored()));
	const langSelect = [...form().querySelectorAll('select')].find((s) => [...s.options].some((o) => o.value === 'auto'));
	await choose(langSelect, 'zh-tw');
	check('settings-section: the language setting is stored at once and the page itself follows the reader language', stored().lang === 'zh-tw' && text().includes('筆記存放路徑') && !text().includes('panel.setNotesDir'), text().slice(0, 120));
	await choose(langSelect, 'auto');
	check('settings-section: back on "follow DSH" the page follows the shell translator again', stored().lang === 'auto' && text().includes('panel.setNotesDir'), text().slice(0, 120));
	// v1.0.96: autosave is opt-in, and the folder for today's note is a stored string
	const autoBox = rowOf('panel.setAutosave')?.querySelector('input[type="checkbox"]');
	const dailyField = rowOf('panel.setDailyDir')?.querySelector('input[type="text"]');
	check('settings-section: autosave starts unchecked and the daily folder empty', !!autoBox && autoBox.checked === false && dailyField?.value === '', JSON.stringify([autoBox?.checked, dailyField?.value]));
	await act(async () => { autoBox.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
	await typeInto(dailyField, '日记/2026');
	check('settings-section: both are stored at once', stored().autosave === true && stored().dailyDir === '日记/2026', JSON.stringify(stored()));
	await act(async () => { autoBox.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
	await typeInto(dailyField, '');
	check('settings-section: … and switched back off', stored().autosave === false && stored().dailyDir === '', JSON.stringify(stored()));
	// v1.0.97: the template folder and file
	await typeInto(rowOf('panel.setTemplateDir')?.querySelector('input[type="text"]'), '模板');
	await typeInto(rowOf('panel.setDailyTemplate')?.querySelector('input[type="text"]'), '日记');
	check('settings-section: the template folder and file are stored at once', stored().templateDir === '模板' && stored().dailyTemplate === '日记', JSON.stringify(stored()));
	const wysiwygBox = rowOf('panel.setMdWysiwyg')?.querySelector('input[type="checkbox"]');
	await act(async () => { wysiwygBox.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
	check('settings-section: a checkbox is stored at once (and reveals its sub-controls)', stored().mdWysiwyg === true && text().includes('panel.setListStyles'), JSON.stringify(stored()));
	await act(async () => { wysiwygBox.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
	check('settings-section: ... and switched off again', stored().mdWysiwyg === false && !text().includes('panel.setListStyles'), JSON.stringify(stored()));
	// 3. the two Host switches post to /config right away — the overlay's behavior, unchanged
	const posts0 = cfgPosts.length;
	await act(async () => { sHost.querySelector('[data-doc-reader-note-tool]').dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
	await act(async () => { await sleep(60); });
	check('settings-section: "let the assistant write notes" posts at once; off hides the policy select', cfgPosts.length === posts0 + 1 && cfgPosts[posts0].noteToolEnabled === false && !sHost.querySelector('[data-doc-reader-note-confirm-panel]'), JSON.stringify(cfgPosts.slice(posts0)));
	await act(async () => { sHost.querySelector('[data-doc-reader-note-tool]').dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
	await act(async () => { await sleep(60); });
	const policy = sHost.querySelector('[data-doc-reader-note-confirm-panel]');
	await choose(policy, 'always');
	check('settings-section: the policy select posts its value at once', cfgPosts.some((p) => p.noteWriteConfirm === 'always') && policy.value === 'always', JSON.stringify(cfgPosts.slice(posts0)));
	// 4. the notes folder: applied when the field is left (Enter blurs it) or a folder is picked
	const dirInput = () => sHost.querySelector('[data-doc-reader-notes-dir]');
	const dirStatus = () => sHost.querySelector('[data-doc-reader-settings-notes-dir]');
	const dirPosts = () => cfgPosts.filter((p) => 'notesDir' in p).map((p) => p.notesDir);
	const leaveField = async () => { await act(async () => { dirInput().dispatchEvent(new dom.window.Event('focusout', { bubbles: true })); }); await act(async () => { await sleep(60); }); };
	await typeInto(dirInput(), '/tmp/settings-notes/b');
	check('settings-section: typing in the folder field posts nothing yet', dirPosts().length === 0 && dirInput().value === '/tmp/settings-notes/b', JSON.stringify(dirPosts()));
	await leaveField();
	check('settings-section: leaving the field posts the folder, caches the resolved path and reports it',
		dirPosts().join(',') === '/tmp/settings-notes/b' && localStorage.getItem('dsh-doc-reader:notes-root') === JSON.stringify('/tmp/settings-notes/b') && dirInput().value === '/tmp/settings-notes/b'
		&& dirStatus()?.getAttribute('data-doc-reader-settings-notes-dir') === 'saved' && dirStatus().textContent === 'panel.saved: /tmp/settings-notes/b', `${JSON.stringify(dirPosts())} / ${dirStatus()?.textContent}`);
	await leaveField();
	check('settings-section: leaving an unchanged field posts nothing', dirPosts().length === 1, JSON.stringify(dirPosts()));
	await typeInto(dirInput(), '');
	await act(async () => { dirInput().focus(); }); // as in a browser: the field being typed in is focused
	await act(async () => { dirInput().dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); });
	await act(async () => { await sleep(60); });
	check('settings-section: Enter applies the field too (an empty folder = the Host default) and the field shows what the Host resolved',
		dirPosts().join(',') === '/tmp/settings-notes/b,' && localStorage.getItem('dsh-doc-reader:notes-root') === JSON.stringify(DEFAULT_DIR) && dirInput().value === DEFAULT_DIR && dirStatus()?.getAttribute('data-doc-reader-settings-notes-dir') === 'saved', `${JSON.stringify(dirPosts())} / ${dirInput().value}`);
	const postsBeforeFail = cfgPosts.length;
	rejectDir = true;
	await typeInto(dirInput(), '/tmp/readonly');
	await leaveField();
	check('settings-section: a refused folder shows the Host\'s reason, keeps the last applied folder and leaves the cache alone',
		cfgPosts.length === postsBeforeFail + 1 && dirStatus()?.getAttribute('data-doc-reader-settings-notes-dir') === 'failed' && dirStatus().textContent === 'panel.saveFailed: notes folder is not writable' && localStorage.getItem('dsh-doc-reader:notes-root') === JSON.stringify(DEFAULT_DIR), `${dirStatus()?.textContent} / ${localStorage.getItem('dsh-doc-reader:notes-root')}`);
	// the folder picker: a picked folder is applied at once. It opens AT the field's current
	// text (the refused '/tmp/readonly' is still there), so the pick lands under it
	routeHandlers.set('/list', async (url) => {
		const dir = url.includes('path=') ? decodeURIComponent(url.split('path=')[1]) : cfgState.notesDir;
		return respond(200, JSON.stringify({ path: dir, entries: [{ path: `${dir}/子目录`, name: '子目录', directory: true, size: null }], truncated: false }));
	});
	const picker = () => sHost.querySelector('[role="dialog"][aria-label="panel.browse"]');
	const postsBeforePick = cfgPosts.length;
	await act(async () => { sHost.querySelector('button[aria-label="panel.chooseDirBtn"]').dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
	await act(async () => { await sleep(60); });
	check('settings-section: the folder button opens the shared picker inside the page', !!picker() && picker().closest('[data-doc-reader-settings-section]') === sHost.querySelector('[data-doc-reader-settings-section]') && cfgPosts.length === postsBeforePick, String(!!picker()));
	await act(async () => { [...sHost.querySelectorAll('[role="dialog"] .dr-row')].find((r) => r.textContent.includes('子目录')).dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
	await act(async () => { await sleep(40); });
	await act(async () => { [...sHost.querySelectorAll('button')].find((b) => b.textContent.includes('panel.pickThisDir')).dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
	await act(async () => { await sleep(80); });
	const PICKED = '/tmp/readonly/子目录';
	check('settings-section: picking a folder applies it at once — one post, field and cache follow, picker closed',
		dirPosts().at(-1) === PICKED && cfgPosts.length === postsBeforePick + 1 && dirInput().value === PICKED && localStorage.getItem('dsh-doc-reader:notes-root') === JSON.stringify(PICKED) && !picker(), `${JSON.stringify(dirPosts())} / ${dirInput().value} / ${!!picker()}`);
	routeHandlers.delete('/list');
	// 5. "Done" closes the dialog through the shell's close()
	await act(async () => { sHost.querySelector('[data-doc-reader-settings-done]').dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
	check('settings-section: "Done" calls the shell\'s close()', closed === 1, String(closed));
	await act(async () => { sRoot.render(null); });
	sHost.remove();
	// 6. the ⚙ overlay: the same form, but a draft until Save (its behavior is unchanged)
	routeHandlers.delete('/config');
	localStorage.setItem('dsh-doc-reader:settings', JSON.stringify({ fontSize: 15, mdWysiwyg: false }));
	localStorage.removeItem('dsh-doc-reader:session');
	for (const k of Object.keys(localStorage)) if (k.startsWith('dsh-doc-reader:draft:')) localStorage.removeItem(k);
	await act(async () => { root.render(React.createElement('div')); });
	await act(async () => { root.render(React.createElement(Panel, { key: 'settings-overlay' })); });
	await act(async () => { await sleep(80); });
	await act(async () => { btnByTitle('panel.settings').dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
	const overlay = () => rootEl.querySelector('[role="dialog"][aria-label="panel.settings"]');
	const overlayForm = () => overlay()?.querySelector('[data-doc-reader-settings-form]');
	const overlayChrome = () => overlay()?.querySelector('[data-doc-reader-settings-done], [data-doc-reader-settings-section]');
	// (the cancel button is titled panel.close — its text reads panel.cancel; unchanged)
	check('settings-section: the ⚙ overlay renders the same shared form — Cancel + Save instead of Done, no page chrome', !!overlay() && !!overlayForm() && !overlayChrome() && !!btnByTitle('panel.save') && !!btnByTitle('panel.close') && btnByTitle('panel.close')?.textContent === 'panel.cancel', JSON.stringify({ dialog: !!overlay(), form: !!overlayForm(), chrome: !!overlayChrome(), save: !!btnByTitle('panel.save'), cancel: btnByTitle('panel.close')?.textContent }));
	const overlayFont = [...overlay().querySelectorAll('div')].find((d) => d.children.length >= 2 && d.children[0]?.textContent === 'panel.setFontSize')?.querySelector('input');
	await typeInto(overlayFont, '22');
	check('settings-section: in the overlay an edit is still only a draft (localStorage untouched until Save)', stored().fontSize === 15 && overlayFont.value === '22', JSON.stringify(stored()));
	await act(async () => { btnByTitle('panel.save').dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
	await act(async () => { await sleep(30); });
	check('settings-section: Save applies the draft and closes the overlay', stored().fontSize === 22 && !overlay(), JSON.stringify(stored()));
	// scene cleanup
	if (settingsBefore === null) localStorage.removeItem('dsh-doc-reader:settings'); else localStorage.setItem('dsh-doc-reader:settings', settingsBefore);
	if (notesRootBefore === null) localStorage.removeItem('dsh-doc-reader:notes-root'); else localStorage.setItem('dsh-doc-reader:notes-root', notesRootBefore);
}

// ---------- cards: the "save as note" action card body (v1.0.84) ----------
{
	// 0. the load-time apply() ran with the service absent: no body, no throw, no complaint
	check('cards: without the service the load-time apply() registers no card body', registeredCardBodies.length === 0, JSON.stringify(registeredCardBodies));
	// 1. a second apply() with the service on: its own slot capture, layout log and warnings
	const refsC = {};
	const layoutC = [];
	const warnsC = [];
	const makeCtxC = (overrides = {}) => ({
		effect: (fn) => { try { fn(); } catch {} return () => {}; },
		get: (name) => (name === 'actionCards' ? fakeActionCards : undefined),
		logger: { warn: (message) => { warnsC.push(String(message)); } },
		locale: { register: () => () => {}, bind: () => (key) => key },
		shortcuts: { register: () => () => {} },
		slots: {
			inject: (name, cb) => { try { cb(); } catch (e) { console.error('inject failed', name, e.message); } },
			register: (options, Component) => { refsC[options.name] = Component; return () => {}; },
		},
		layout: { selectPanel: (id) => { layoutC.push(id); } },
		...overrides,
	});
	capturedFactory(requireStub).apply(makeCtxC());
	const registered = registeredCardBodies[0];
	const cardWarns = (list) => list.filter((m) => /card body/.test(m)); // (apply() also notes the absent right-sidebar service in this bare ctx)
	check('cards: with the service apply() registers exactly { action: save_as_note, locale: doc-reader, Body } — and still the panel',
		registeredCardBodies.length === 1 && !!registered && registered.action === 'save_as_note' && registered.locale === 'doc-reader' && typeof registered.Body === 'function' && Object.keys(registered).sort().join(',') === 'Body,action,locale' && typeof refsC.main === 'function' && cardWarns(warnsC).length === 0,
		JSON.stringify({ bodies: registeredCardBodies.map((d) => Object.keys(d)), warns: cardWarns(warnsC) }));
	// the body under fake frame props. A new key = a fresh instance (the frame mounts one body per turn tail)
	const Body = registered.Body;
	const cHost = document.createElement('div');
	document.body.appendChild(cHost);
	const cRoot = createRoot(cHost);
	let mountCount = 0;
	const mountCard = async (props) => {
		mountCount += 1;
		await act(async () => { cRoot.render(React.createElement(Body, { key: String(mountCount), t: (k) => k, ...props })); });
		await act(async () => { await sleep(20); });
	};
	const notePath = '/tmp/card-notes/2026-11-24-周会纪要.md';
	const proposal = { callId: 'call-7', turn: 4, action: 'save_as_note', title: '周会纪要', brief: '把这次的三个结论记进笔记库。', details: { title: '周会纪要', content: '结论一\n结论二\n结论三\n结论四\n结论五\n结论六\n结论七\n结论八' } };
	const savedDecision = { callId: 'call-7', action: 'save_as_note', phase: 'saved', data: { path: notePath } };
	const acts = []; // every act(verb, payload)
	let reply = { status: 'settled', decision: savedDecision }; // a value, or a function returning the answer (or a promise of it)
	const actFake = async (verb, payload) => { acts.push({ verb, payload }); return typeof reply === 'function' ? reply() : reply; };
	const card = () => cHost.querySelector('[data-doc-reader-card]');
	const saveBtn = () => cHost.querySelector('[data-doc-reader-card-save]');
	const openBtn = () => cHost.querySelector('[data-doc-reader-card-open]');
	const content = () => cHost.querySelector('[data-doc-reader-card-content]');
	const toggle = () => cHost.querySelector('[data-doc-reader-card-toggle]');
	const problem = () => cHost.querySelector('[data-doc-reader-card-problem]');
	const click = async (el) => { await act(async () => { el.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); }); await act(async () => { await sleep(20); }); };
	// 2. offered: title, brief, the folded preview, one primary button
	await mountCard({ proposal, decision: undefined, sessionId: 'sess-9', summary: undefined, act: actFake });
	check('cards: an offered card shows the title, the brief, the content preview (clamped, with a toggle), "save as note" and "not now"',
		card()?.getAttribute('data-doc-reader-card') === 'offered' && cHost.querySelector('[data-doc-reader-card-title]')?.textContent === '周会纪要' && cHost.textContent.includes(proposal.brief)
		&& content()?.textContent === proposal.details.content && !!toggle() && toggle().textContent === 'panel.cardShowMore' && toggle().getAttribute('aria-expanded') === 'false' && /-webkit-line-clamp:\s*6/i.test(content().getAttribute('style') ?? '')
		&& !!saveBtn() && saveBtn().textContent === 'panel.saveAsNote' && saveBtn().disabled === false && !openBtn() && !cHost.querySelector('[data-doc-reader-card-saved], [data-doc-reader-card-problem]')
		&& !!cHost.querySelector('[data-doc-reader-card-dismiss]') && cHost.querySelector('[data-doc-reader-card-dismiss]').textContent === 'panel.cardDismiss' && cHost.querySelectorAll('button').length === 3, `${content()?.getAttribute('style')} | ${cHost.textContent}`);
	await click(toggle());
	check('cards: the toggle expands the preview and flips its label', toggle().textContent === 'panel.cardShowLess' && toggle().getAttribute('aria-expanded') === 'true' && !/line-clamp/i.test(content().getAttribute('style') ?? ''), String(content()?.getAttribute('style')));
	await click(toggle());
	check('cards: ... and folds it again', toggle().textContent === 'panel.cardShowMore' && /-webkit-line-clamp:\s*6/i.test(content().getAttribute('style') ?? ''), String(content()?.getAttribute('style')));
	// 3. save: the request disables the button; the settled answer shows the path + "open in reader"
	let release = null;
	reply = () => new Promise((resolve) => { release = () => resolve({ status: 'settled', decision: savedDecision }); });
	const acts0 = acts.length;
	await act(async () => { saveBtn().dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
	check('cards: "save as note" sends act("save") and disables the button while the request runs',
		acts.length === acts0 + 1 && acts[acts0].verb === 'save' && acts[acts0].payload === undefined && card().getAttribute('data-doc-reader-card') === 'saving' && card().getAttribute('aria-busy') === 'true'
		&& saveBtn().disabled === true && saveBtn().textContent === 'panel.saving', JSON.stringify(acts[acts0]));
	await act(async () => { saveBtn().dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
	check('cards: a second click while saving sends nothing', acts.length === acts0 + 1, String(acts.length - acts0));
	await act(async () => { release(); await sleep(20); });
	check('cards: the settled "saved" answer shows "Saved: <path>" and swaps the button for "open in reader"',
		card().getAttribute('data-doc-reader-card') === 'saved' && !saveBtn() && !!openBtn() && openBtn().textContent === 'panel.openInReader' && card().getAttribute('aria-busy') === null
		&& cHost.querySelector('[data-doc-reader-card-saved]')?.textContent === `panel.saved: ${notePath}` && cHost.querySelector('[data-doc-reader-card-saved]')?.getAttribute('role') === 'status', cHost.textContent);
	// "open in reader": the panel of the SAME apply() — each factory call is its own module, with its own handoff queue
	await act(async () => { root.render(React.createElement('div')); });
	localStorage.removeItem('dsh-doc-reader:session');
	for (const k of Object.keys(localStorage)) if (k.startsWith('dsh-doc-reader:draft:')) localStorage.removeItem(k);
	files.set(notePath, { status: 200, body: '# 周会纪要\n\n结论一\n' });
	await act(async () => { root.render(React.createElement(refsC.main, { key: 'cards' })); });
	await act(async () => { await sleep(120); });
	check('cards: the reader panel of that apply() is mounted and empty', !rootEl.querySelector('.dr-rename-name'), rootEl.querySelector('.dr-rename-name')?.textContent);
	const layout0 = layoutC.length;
	await click(openBtn());
	for (let w = 0; w < 20 && rootEl.querySelector('.dr-rename-name')?.textContent !== '2026-11-24-周会纪要.md'; w++) await act(async () => { await sleep(50); });
	check('cards: "open in reader" brings the panel forward and opens the saved note in it', layoutC.slice(layout0).join(',') === 'doc-reader' && rootEl.querySelector('.dr-rename-name')?.textContent === '2026-11-24-周会纪要.md', `${layoutC.slice(layout0)} / ${rootEl.querySelector('.dr-rename-name')?.textContent}`);
	// 4. a recorded decision (the session reopened, the projection caught up): the path shows without any click
	await mountCard({ proposal, decision: savedDecision, sessionId: 'sess-9', summary: null, act: actFake });
	check('cards: a recorded "saved" decision shows the path and the open button at once', card().getAttribute('data-doc-reader-card') === 'saved' && !saveBtn() && !!openBtn() && cHost.querySelector('[data-doc-reader-card-saved]')?.textContent === `panel.saved: ${notePath}`, cHost.textContent);
	// 5. refusals: the reason shows, the button stays for a retry
	const refusals = [
		['a refusal', () => ({ status: 'refused', reason: 'read-only' }), 'read-only'],
		['an unconfirmed outcome', () => ({ status: 'unconfirmed', reason: 'owner unloaded' }), 'owner unloaded'],
		['a lost reply', () => undefined, 'panel.cardNoReply'],
		['act() throwing', () => { throw new TypeError('Failed to fetch'); }, 'panel.cardNoReply'],
	];
	let sent = acts.length;
	for (const [label, answer, expected] of refusals) {
		reply = answer;
		await mountCard({ proposal, decision: undefined, sessionId: 'sess-9', act: actFake });
		await click(saveBtn());
		check(`cards: ${label} — the reason is shown and "save as note" stays for a retry`,
			acts.length === sent + 1 && card().getAttribute('data-doc-reader-card') === 'offered' && !!saveBtn() && saveBtn().disabled === false && saveBtn().textContent === 'panel.saveAsNote'
			&& problem()?.textContent === expected && problem()?.getAttribute('role') === 'alert' && card().getAttribute('aria-busy') === null && !cHost.querySelector('[data-doc-reader-card-saved]'), cHost.textContent);
		sent = acts.length;
	}
	reply = { status: 'settled', decision: savedDecision };
	await click(saveBtn());
	check('cards: a retry that settles clears the reason and shows the saved state', card().getAttribute('data-doc-reader-card') === 'saved' && !problem() && !!openBtn(), cHost.textContent);
	// 6. details this body cannot save: no button at all, one line instead
	for (const [label, details] of [['not an object', 'note text'], ['an array', ['x']], ['content not a string', { title: 't', content: 42 }], ['blank content', { title: 't', content: '  \n ' }]]) {
		await mountCard({ proposal: { ...proposal, details }, decision: undefined, sessionId: 'sess-9', act: actFake });
		check(`cards: details ${label} — no button is rendered, only "card content invalid" (title and brief stay)`,
			card().getAttribute('data-doc-reader-card') === 'invalid' && cHost.querySelectorAll('button').length === 0 && !content() && cHost.querySelector('[data-doc-reader-card-invalid]')?.textContent === 'panel.cardInvalid'
			&& cHost.textContent.includes('周会纪要') && cHost.textContent.includes(proposal.brief), cHost.textContent);
	}
	await mountCard({ proposal: { ...proposal, details: { title: 't', content: ' ' } }, decision: savedDecision, sessionId: 'sess-9', act: actFake });
	check('cards: details this body cannot save offer no button even with a recorded path — the invalid line and the saved note only',
		card().getAttribute('data-doc-reader-card') === 'invalid' && !openBtn() && !saveBtn() && cHost.querySelectorAll('button').length === 0 && cHost.querySelector('[data-doc-reader-card-saved]')?.textContent === `panel.saved: ${notePath}`, cHost.textContent);
	// 7. the frame's own title + folded brief (`summary`) take the summary place; without one the body draws them itself
	await mountCard({ proposal, decision: undefined, sessionId: 'sess-9', act: actFake, summary: React.createElement('div', { 'data-frame-summary': '1' }, 'FRAME SUMMARY') });
	check('cards: a `summary` from the frame is placed as the card\'s summary (no second title)', !!cHost.querySelector('[data-frame-summary]') && !cHost.querySelector('[data-doc-reader-card-title]') && !!saveBtn(), cHost.textContent);
	// 8. the fold: by line count, or by width alone (a CJK grapheme counts double)
	await mountCard({ proposal: { ...proposal, details: { title: 't', content: '一句话。' } }, decision: undefined, sessionId: 'sess-9', act: actFake });
	check('cards: a short content shows the whole preview and no toggle', !!content() && !toggle() && !!saveBtn(), cHost.textContent);
	await mountCard({ proposal: { ...proposal, details: { title: 't', content: '1\n2\n3\n4\n5\n6' } }, decision: undefined, sessionId: 'sess-9', act: actFake });
	check('cards: exactly six short lines fit — no toggle', !!content() && !toggle());
	await mountCard({ proposal: { ...proposal, details: { title: 't', content: 'x'.repeat(300) } }, decision: undefined, sessionId: 'sess-9', act: actFake });
	check('cards: a 300-letter paragraph fits — no toggle', !toggle());
	await mountCard({ proposal: { ...proposal, details: { title: 't', content: '笔记'.repeat(250) } }, decision: undefined, sessionId: 'sess-9', act: actFake });
	check('cards: one long Chinese paragraph folds on width alone', !!toggle() && toggle().textContent === 'panel.cardShowMore');
	// 9. closed cards: any other recorded decision is final for this kind
	for (const [label, decision] of [['dismissed', { callId: 'call-7', action: 'save_as_note', phase: 'dismissed' }], ['replaced', { callId: 'call-7', action: 'save_as_note', phase: 'replaced' }], ['saved without a usable path', { callId: 'call-7', action: 'save_as_note', phase: 'saved', data: {} }]]) {
		await mountCard({ proposal, decision, sessionId: 'sess-9', act: actFake });
		check(`cards: a card ${label} offers nothing more — no save, no open (the preview and its toggle stay)`,
			card().getAttribute('data-doc-reader-card') === 'closed' && !saveBtn() && !openBtn() && !cHost.querySelector('[data-doc-reader-card-saved], [data-doc-reader-card-problem]') && !!content() && !!toggle() && cHost.querySelectorAll('button').length === 1, cHost.textContent);
	}
	// the frame reuses one body per turn tail: another card on the SAME instance starts clean
	reply = () => ({ status: 'refused', reason: 'nope' });
	await mountCard({ key: 'same-instance', proposal: { ...proposal, callId: 'call-9' }, decision: undefined, sessionId: 'sess-9', act: actFake });
	await click(saveBtn());
	check('cards: (precondition) the refusal of call-9 is on record', problem()?.textContent === 'nope', cHost.textContent);
	await mountCard({ key: 'same-instance', proposal: { ...proposal, callId: 'call-10' }, decision: undefined, sessionId: 'sess-9', act: actFake });
	check('cards: a new card (other call id) rendered on the same instance starts clean', card().getAttribute('data-doc-reader-card') === 'offered' && !!saveBtn() && !problem() && !cHost.querySelector('[data-doc-reader-card-saved]'), cHost.textContent);
	// ...and a late answer for a card the turn no longer shows does not land on the new one
	let releaseLate = null;
	reply = () => new Promise((resolve) => { releaseLate = () => resolve({ status: 'settled', decision: { callId: 'call-11', action: 'save_as_note', phase: 'saved', data: { path: '/tmp/card-notes/late.md' } } }); });
	await mountCard({ key: 'late', proposal: { ...proposal, callId: 'call-11' }, decision: undefined, sessionId: 'sess-9', act: actFake });
	await act(async () => { saveBtn().dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
	check('cards: (precondition) call-11 is saving', card().getAttribute('data-doc-reader-card') === 'saving' && saveBtn().disabled === true, cHost.textContent);
	await mountCard({ key: 'late', proposal: { ...proposal, callId: 'call-12' }, decision: undefined, sessionId: 'sess-9', act: actFake });
	check('cards: the new card shows while the old request is still out (its button is enabled)', card().getAttribute('data-doc-reader-card') === 'offered' && !!saveBtn() && saveBtn().disabled === false && card().getAttribute('aria-busy') === null, cHost.textContent);
	await act(async () => { releaseLate(); await sleep(20); });
	check('cards: the late answer of the old card does not land on the new one', card().getAttribute('data-doc-reader-card') === 'offered' && !!saveBtn() && saveBtn().disabled === false && !openBtn() && !cHost.querySelector('[data-doc-reader-card-saved]') && !cHost.textContent.includes('late.md'), cHost.textContent);
	// missing optional props: no crash, keys as labels, a no-op click
	await mountCard({ proposal, decision: undefined, sessionId: 'sess-9', act: actFake, t: undefined });
	check('cards: without a translator the labels fall back to their keys', saveBtn()?.textContent === 'panel.saveAsNote' && toggle()?.textContent === 'panel.cardShowMore', cHost.textContent);
	await mountCard({ proposal, decision: undefined, sessionId: 'sess-9', act: undefined });
	await click(saveBtn());
	check('cards: without act() a click does nothing and breaks nothing', card().getAttribute('data-doc-reader-card') === 'offered' && !!saveBtn() && saveBtn().disabled === false, cHost.textContent);
	// "Not now" is owned by the body (the frame draws it only for kinds without a body)
	{
		const dismissBtn = () => cHost.querySelector('[data-doc-reader-card-dismiss]');
		reply = { status: 'settled', decision: { callId: 'call-7', action: 'save_as_note', phase: 'dismissed' } };
		await mountCard({ proposal, decision: undefined, sessionId: 'sess-9', summary: null, act: actFake });
		const beforeDismiss = acts.length;
		await click(dismissBtn());
		check('cards: "not now" sends act("dismiss") and the settled "dismissed" decision closes the card', acts.length === beforeDismiss + 1 && acts[beforeDismiss].verb === 'dismiss' && card().getAttribute('data-doc-reader-card') === 'closed' && !saveBtn() && !dismissBtn() && !openBtn() && !!content(), JSON.stringify(acts[beforeDismiss]));
		reply = { status: 'refused', reason: 'unavailable' };
		await mountCard({ proposal, decision: undefined, sessionId: 'sess-9', summary: null, act: actFake });
		await click(dismissBtn());
		check('cards: a dismissal that did not happen leaves the card offered with both buttons', card().getAttribute('data-doc-reader-card') === 'offered' && !!saveBtn() && saveBtn().disabled === false && !!dismissBtn() && dismissBtn().disabled === false, cHost.textContent);
		await click(dismissBtn());
		await act(async () => { saveBtn().dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
		check('cards: (precondition restored) the fake still records clicks', acts.slice(-2).map((a) => a.verb).join(',') === 'dismiss,save', JSON.stringify(acts.slice(-2)));
		reply = { status: 'settled', decision: savedDecision };
	}
	check('cards: the new labels exist in en / zh / zh-tw', ['en', 'zh', 'zh-tw'].every((l) => ['panel.cardInvalid', 'panel.cardShowMore', 'panel.cardShowLess', 'panel.cardNoReply', 'panel.cardContent', 'panel.saving'].every((k) => registeredLocales[l]?.[k])), JSON.stringify(registeredLocales.en && Object.keys(registeredLocales.en).filter((k) => /^panel\.(card|saving)/.test(k))));
	await act(async () => { cRoot.render(null); });
	cHost.remove();
	// 10. a host without the service, or with a registry that cannot register: no body, in silence
	const before = registeredCardBodies.length;
	capturedFactory(requireStub).apply(makeCtxC({ get: () => undefined }));
	capturedFactory(requireStub).apply(makeCtxC({ get: (name) => (name === 'actionCards' ? { register: 'not a function' } : undefined) }));
	check('cards: a host without the service (or with a registry that cannot register) gets no body and no complaint', registeredCardBodies.length === before && cardWarns(warnsC).length === 0, JSON.stringify(cardWarns(warnsC)));
	// a registry that rejects the body: reported once, never thrown out of apply()
	const warnsR = [];
	let applyErrorR = null;
	try {
		capturedFactory(requireStub).apply(makeCtxC({
			effect: (fn) => { fn(); return () => {}; },
			logger: { warn: (message) => { warnsR.push(String(message)); } },
			get: (name) => (name === 'actionCards' ? { register: () => { throw new Error('action-cards: a body for "save_as_note" is already registered'); } } : undefined),
		}));
	} catch (e) { applyErrorR = e; }
	check('cards: a rejected registration never throws out of apply(), is reported once, and keeps the panel', applyErrorR === null && warnsR.filter((m) => m.includes('save-as-note card body unavailable')).length === 1 && typeof refsC.main === 'function', JSON.stringify({ applyErrorR: String(applyErrorR), warnsR }));
	// 11. the suite's own ctx honours its switch
	const on0 = registeredCardBodies.length;
	actionCardsOn = true;
	capturedFactory(requireStub).apply(ctx);
	actionCardsOn = false;
	const off0 = registeredCardBodies.length;
	capturedFactory(requireStub).apply(ctx);
	check('cards: the switchable fake of the suite ctx — on registers the body, off registers none', registeredCardBodies.length === on0 + 1 && off0 === on0 + 1, `${on0} → ${off0} → ${registeredCardBodies.length}`);
	// scene cleanup
	files.delete(notePath);
}

// ---------- review fixes: client security review 2026-11-24 (v1.0.85) ----------
{
	// /note: its own command card (the two cards used to share one component that only knew /doc)
	const NoteCard = componentRefs['conversation.chat.commandview#note'];
	const DocCard = componentRefs['conversation.chat.commandview#doc'];
	check('review: /doc and /note each have their own command-card component', typeof NoteCard === 'function' && typeof DocCard === 'function' && NoteCard !== DocCard);
	const cHost2 = document.createElement('div');
	document.body.appendChild(cHost2);
	const cRoot2 = createRoot(cHost2);
	const notePath2 = '/tmp/对话摘录/2026-11-24-周会纪要.md';
	const noteOutcome = { command: { name: 'note', outcome: { kind: 'success', text: `已存为笔记:${notePath2}` } } };
	await act(async () => { cRoot2.render(React.createElement(NoteCard, { key: 'n1', t: (k) => k, ...noteOutcome })); });
	const pathLink = () => [...cHost2.querySelectorAll('span')].find((s) => s.textContent === notePath2);
	check('review: the /note result renders a card whose saved path is clickable', cHost2.textContent.includes('已存为笔记') && !!pathLink(), cHost2.innerHTML.slice(0, 160));
	await act(async () => { cRoot2.render(React.createElement(DocCard, { key: 'd1', t: (k) => k, ...noteOutcome })); });
	check('review: the /doc card ignores a /note result (and the reverse)', cHost2.textContent === '', cHost2.textContent);
	await act(async () => { cRoot2.render(React.createElement(DocCard, { key: 'd2', t: (k) => k, command: { name: 'doc', outcome: { kind: 'success', text: '已在文档阅读器打开:/tmp/a.md' } } })); });
	check('review: the /doc card still renders its own result', cHost2.textContent.includes('/tmp/a.md'), cHost2.textContent);
	await act(async () => { cRoot2.unmount(); });
	// the selection menu's "reveal" follows the same whitelist as "open"
	{
		const selection = registeredMenus.filter((c) => c.target === 'doc-reader.selection').at(-1);
		const resolve = (path) => selection.resolve({ text: '', path, name: 'x' }, new AbortController().signal);
		let acts = await resolve('/etc/hosts');
		check('review: the selection menu offers no "reveal" for a file outside the reader\'s whitelist', Array.isArray(acts) && !acts.some((x) => x.id === 'reveal') && acts.length === 0, JSON.stringify(acts?.map((x) => x.id)));
		acts = await resolve('relative/../etc/hosts');
		check('review: …nor for a relative path', !acts.some((x) => x.id === 'reveal'), JSON.stringify(acts?.map((x) => x.id)));
		acts = await resolve('/tmp/notes/revealable.md');
		check('review: …and still offers it for a document', acts.some((x) => x.id === 'reveal'), JSON.stringify(acts?.map((x) => x.id)));
	}
	// an EPUB must not fetch remote resources when it opens
	{
		localStorage.removeItem('dsh-doc-reader:session');
		for (const k of Object.keys(localStorage)) if (k.startsWith('dsh-doc-reader:draft:')) localStorage.removeItem(k);
		localStorage.setItem('dsh-doc-reader:settings', JSON.stringify({ mdWysiwyg: false }));
		const JSZip = require('jszip');
		const zip = new JSZip();
		zip.file('mimetype', 'application/epub+zip');
		zip.file('META-INF/container.xml', '<?xml version="1.0"?><container xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/content.opf"/></rootfiles></container>');
		zip.file('OEBPS/content.opf', '<?xml version="1.0"?><package xmlns="http://www.idpf.org/2007/opf" version="3.0"><manifest><item id="c1" href="ch1.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="c1"/></spine></package>');
		zip.file('OEBPS/ch1.xhtml', '<?xml version="1.0"?><html xmlns="http://www.w3.org/1999/xhtml"><head><style>p{background:url("https://evil.example/bg.png")} h1{background-image:url(https://evil.example/title.png)}</style></head><body><h1>远程资源</h1><p>正文</p><img src="https://evil.example/pixel.png"/><img src="data:image/gif;base64,R0lGODlhAQABAAAAACw="/></body></html>');
		const remoteBook = '/tmp/remote-book.epub';
		files.set(remoteBook, { status: 200, body: await zip.generateAsync({ type: 'arraybuffer' }) });
		await act(async () => { root.render(React.createElement('div')); });
		await act(async () => { root.render(React.createElement(Panel, { key: 'remote-epub' })); });
		await typeIntoPath(remoteBook);
		for (let w = 0; w < 40 && !rootEl.querySelector('.dr-epub-ch'); w++) await act(async () => { await sleep(100); });
		await act(async () => { await sleep(200); });
		const chapter = rootEl.querySelector('.dr-epub-ch');
		check('review: the EPUB chapter rendered', !!chapter && chapter.textContent.includes('远程资源'), rootEl.textContent.slice(0, 80));
		check('review: remote images and remote CSS urls are dropped when an EPUB opens (no beacon)', !!chapter && !document.documentElement.outerHTML.includes('evil.example') && [...chapter.querySelectorAll('img')].every((img) => !(img.getAttribute('src') ?? '').includes('evil.example')), [...chapter.querySelectorAll('img')].map((i) => i.getAttribute('src')).join(' | '));
		check('review: an inline data image in an EPUB is kept', !!chapter && [...chapter.querySelectorAll('img')].some((img) => (img.getAttribute('src') ?? '').startsWith('data:image/')), [...chapter.querySelectorAll('img')].map((i) => i.getAttribute('src')).join(' | '));
		files.delete(remoteBook);
	}
}

// ---------- review fixes: client stability review 2026-11-24 (v1.0.86) ----------
{
	// a diff dialog (and its conflict bar) belongs to ONE document
	const instances = [];
	class FakeEventSource {
		constructor(url) { this.url = String(url); this.onmessage = null; instances.push(this); }
		close() { this.closed = true; }
	}
	global.EventSource = FakeEventSource;
	localStorage.removeItem('dsh-doc-reader:session');
	for (const k of Object.keys(localStorage)) if (k.startsWith('dsh-doc-reader:draft:')) localStorage.removeItem(k);
	localStorage.setItem('dsh-doc-reader:settings', JSON.stringify({ mdWysiwyg: false }));
	const aPath = '/tmp/rv-diff-a.md';
	const bPath = '/tmp/rv-diff-b.md';
	files.set(aPath, { status: 200, body: '# A\n\npara one\n\npara two\n' });
	files.set(bPath, { status: 200, body: '# B\n\nB content\n' });
	await act(async () => { root.render(React.createElement('div')); });
	await act(async () => { root.render(React.createElement(Panel, { key: 'rv-diff' })); });
	await typeIntoPath(aPath);
	await act(async () => { await sleep(120); });
	await act(async () => { btnByTitle('panel.editDocument').dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
	await act(async () => { await sleep(40); });
	const areaRv = rootEl.querySelector('.dr-editor');
	const setAreaRv = Object.getOwnPropertyDescriptor(dom.window.HTMLTextAreaElement.prototype, 'value').set;
	await act(async () => { setAreaRv.call(areaRv, '# A\n\npara one EDITED\n\npara two\n'); areaRv.dispatchEvent(new dom.window.Event('input', { bubbles: true })); });
	files.set(aPath, { status: 200, body: '# A\n\npara one (on disk)\n\npara two\n' });
	const liveRv = instances.find((i) => !i.closed && i.onmessage);
	await act(async () => { liveRv.onmessage({ data: JSON.stringify({ type: 'change', path: aPath }) }); });
	await act(async () => { await sleep(100); });
	await act(async () => { rootEl.querySelector('[data-doc-reader-diff-open]').dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
	for (let w = 0; w < 20 && rootEl.querySelector('[data-doc-reader-diff]')?.getAttribute('data-doc-reader-diff') !== 'ready'; w++) await act(async () => { await sleep(50); });
	check('review: (precondition) the diff dialog of document A is open', rootEl.querySelector('[data-doc-reader-diff]')?.getAttribute('data-doc-reader-diff') === 'ready' && !!rootEl.querySelector('.dr-external'));
	// the document switches underneath the open dialog (what a chat handoff, /doc or the shortcut does)
	await typeIntoPath(bPath);
	await act(async () => { await sleep(200); });
	check('review: switching documents closes the diff dialog and the conflict bar of the old one', !rootEl.querySelector('[data-doc-reader-diff]') && !rootEl.querySelector('.dr-external') && rootEl.querySelector('.dr-rename-name')?.textContent === 'rv-diff-b.md', rootEl.querySelector('.dr-rename-name')?.textContent);
	check('review: nothing of document A landed in document B', rootEl.textContent.includes('B content') && !rootEl.textContent.includes('para one'));
	// back on A: the conflict is re-offered only by a new change event, never by a stale one
	await typeIntoPath(aPath);
	await act(async () => { await sleep(200); });
	check('review: returning to A shows the disk version without a stale bar or dialog', rootEl.textContent.includes('para one (on disk)') && !rootEl.querySelector('[data-doc-reader-diff]') && !rootEl.querySelector('.dr-external'), rootEl.textContent.slice(0, 80));
	delete global.EventSource;
	files.delete(aPath);
	files.delete(bPath);
	// a switch whose save failed rolls back and says so
	{
		const cfgPostsX = [];
		const cfgStateX = { noteToolEnabled: false, noteWriteConfirm: 'first' };
		routeHandlers.set('/config', async (url, opts) => {
			if (opts.method === 'POST') { cfgPostsX.push(JSON.parse(opts.body)); return respond(500, JSON.stringify({ error: 'boom' })); }
			return respond(200, JSON.stringify(cfgStateX));
		});
		files.set('/tmp/rv-cfg.md', { status: 200, body: 'x\n' });
		await typeIntoPath('/tmp/rv-cfg.md');
		await act(async () => { await sleep(120); });
		await act(async () => { btnByTitle('panel.settings').dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
		await act(async () => { await sleep(80); });
		const box = rootEl.querySelector('[data-doc-reader-note-tool]');
		check('review: (precondition) the write switch is OFF', !!box && box.checked === false);
		await act(async () => { box.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
		await act(async () => { rootEl.querySelector('button[title="panel.save"]')?.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
		await act(async () => { await sleep(200); });
		check('review: a FAILED switch save is reported', cfgPostsX.length === 1 && cfgPostsX[0].noteToolEnabled === true, JSON.stringify(cfgPostsX));
		await act(async () => { btnByTitle('panel.settings').dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
		await act(async () => { await sleep(80); });
		const box2 = rootEl.querySelector('[data-doc-reader-note-tool]');
		check('review: …and reopening shows the switch as the Host really has it (OFF), not the optimistic value', !!box2 && box2.checked === false && !rootEl.querySelector('[data-doc-reader-note-confirm-panel]'), String(box2?.checked));
		await act(async () => { [...rootEl.querySelectorAll('button')].find((b) => b.getAttribute('title') === 'panel.close' && b.textContent === 'panel.cancel')?.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
		routeHandlers.delete('/config');
		files.delete('/tmp/rv-cfg.md');
	}
	// the standard settings page posts at once: a failed post there rolls the switch back and shows why
	{
		const Section = componentRefs['settings.section'];
		const cfgPostsS = [];
		const cfgStateS = { noteToolEnabled: false, noteWriteConfirm: 'first' };
		routeHandlers.set('/config', async (url, opts) => {
			if (opts.method === 'POST') { cfgPostsS.push(JSON.parse(opts.body)); return respond(500, JSON.stringify({ error: 'boom' })); }
			return respond(200, JSON.stringify(cfgStateS));
		});
		const sHost = document.createElement('div');
		document.body.appendChild(sHost);
		const sRoot = createRoot(sHost);
		await act(async () => { sRoot.render(React.createElement(Section, { close: () => {}, t: (k) => k })); });
		await act(async () => { await sleep(80); });
		const sBox = sHost.querySelector('[data-doc-reader-note-tool]');
		await act(async () => { sBox.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
		await act(async () => { await sleep(120); });
		check('review: on the settings page a failed switch save rolls back and shows the failure', sHost.querySelector('[data-doc-reader-note-tool]')?.checked === false && !!sHost.querySelector('[data-doc-reader-host-error]') && cfgPostsS.length === 1, `${sHost.querySelector('[data-doc-reader-note-tool]')?.checked} / ${sHost.textContent.includes('panel.saveFailed')}`);
		await act(async () => { sRoot.unmount(); });
		routeHandlers.delete('/config');
	}
}

// ---------- v1.0.88: a brand-new note opens ready to write — edit mode with the caret in the editor, the content column collapsed ----------
{
	await act(async () => { root.render(React.createElement('div')); });
	localStorage.removeItem('dsh-doc-reader:session');
	for (const k of Object.keys(localStorage)) if (k.startsWith('dsh-doc-reader:draft:')) localStorage.removeItem(k);
	localStorage.removeItem('dsh-doc-reader:notes-root');
	localStorage.removeItem('dsh-doc-reader:notes-expanded');
	localStorage.removeItem('dsh-doc-reader:recent');
	const root1 = '/tmp/newnote';
	const tree = new Map([[root1, [{ path: `${root1}/长文.md`, name: '长文.md', directory: false, size: 30, birth: 1699999999999 }]]]);
	routeHandlers.set('/config', async () => respond(200, JSON.stringify({ notesDir: root1 })));
	routeHandlers.set('/list', async (url) => { const dir = url.includes('path=') ? decodeURIComponent(url.split('path=')[1]) : root1; return respond(200, JSON.stringify({ path: dir, entries: tree.get(dir) ?? [], truncated: false })); });
	routeHandlers.set('/create', async (url, opts) => {
		const body = JSON.parse(opts.body);
		const made = `${body.dir}/${body.name}.${body.type}`;
		tree.get(body.dir).push({ path: made, name: `${body.name}.${body.type}`, directory: false, size: 0 });
		files.set(made, { status: 200, body: '' });
		return respond(200, JSON.stringify({ ok: true, path: made }));
	});
	routeHandlers.set('/sessions-for', async () => respond(200, JSON.stringify({ sessions: [] })));
	files.set(`${root1}/长文.md`, { status: 200, body: '# 长文\n\n## 第一节\n\n正文\n' });
	localStorage.setItem('dsh-doc-reader:settings', JSON.stringify({ mdWysiwyg: false }));
	await act(async () => { root.render(React.createElement(Panel, { key: 'newnote' })); });
	await act(async () => { await sleep(150); });
	const byLabel = (label) => [...rootEl.querySelectorAll('button')].find((b) => b.getAttribute('aria-label') === label);
	const aside = () => rootEl.querySelector('.dr-content aside');
	const expand = () => rootEl.querySelector('.dr-toc-expand');
	const rowOf = (name) => [...rootEl.querySelectorAll('.dr-side-scroll .dr-row')].find((r) => r.textContent.includes(name));
	const openRow = async (name) => { await act(async () => { rowOf(name).dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); }); await act(async () => { await sleep(150); }); };
	const createNote = async (name, menuLabel) => {
		await act(async () => { byLabel('panel.newNote').dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
		await act(async () => { await sleep(30); });
		await act(async () => { [...rootEl.querySelectorAll('[data-notes-popover] button')].find((b) => b.textContent.includes(menuLabel)).dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
		await act(async () => { await sleep(20); });
		const input = rootEl.querySelector('.dr-rename-input');
		const set = Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value').set;
		await act(async () => { set.call(input, name); input.dispatchEvent(new dom.window.Event('input', { bubbles: true })); });
		await act(async () => { input.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); });
		await act(async () => { await sleep(200); });
	};
	const leaveEdit = async () => { dom.window.confirm = () => true; await act(async () => { btnByTitle('panel.exitEdit')?.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); }); dom.window.confirm = confirm0; await act(async () => { await sleep(40); }); };
	const confirm0 = dom.window.confirm;
	const focused = (selector) => { const el = rootEl.querySelector(selector); return !!el && document.activeElement === el; };
	const where = () => JSON.stringify({ path: rootEl.querySelector('.dr-path')?.value, editor: !!rootEl.querySelector('.dr-editor'), active: document.activeElement?.className, aside: !!aside(), expand: !!expand() });
	// (precondition) the preference is "column visible": an ordinary library note with an outline shows it
	await openRow('长文.md');
	check('newnote: (precondition) an ordinary note shows the content column with its outline', !!aside() && !!rootEl.querySelector('aside button[title="长文"]'), where());
	// 1) source editor: a new md note is open, in edit mode, the editor has focus, the column is collapsed
	await createNote('速记', 'panel.createMd');
	check('newnote: a new md note is open in edit mode and the editor HAS FOCUS (typing works at once)', rootEl.querySelector('.dr-path')?.value === `${root1}/速记.md` && focused('.dr-editor'), where());
	check('newnote: the content column starts COLLAPSED for the new note — expand button, no column, no related-sessions block', !aside() && !!expand() && !rootEl.querySelector('[data-doc-reader-related]'), where());
	const ta = rootEl.querySelector('.dr-editor');
	const setTa = Object.getOwnPropertyDescriptor(dom.window.HTMLTextAreaElement.prototype, 'value').set;
	await act(async () => { setTa.call(ta, '直接开写'); ta.dispatchEvent(new dom.window.Event('input', { bubbles: true })); });
	await act(async () => { await sleep(40); });
	check('newnote: typing right after creating lands in the draft — no click needed', rootEl.querySelector('.dr-editor')?.value === '直接开写', where());
	await leaveEdit();
	// 2) the expand button ends the override for this note
	await act(async () => { expand().dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
	await act(async () => { await sleep(60); });
	check('newnote: the expand button brings the column back for this note (its related sessions)', !!aside() && !!rootEl.querySelector('[data-doc-reader-related]') && !expand(), where());
	// 3) the preference is untouched: another note follows it, and the collapse was one-shot
	await openRow('长文.md');
	check('newnote: switching to another note — its column follows the unchanged preference (visible)', !!aside() && !!rootEl.querySelector('aside button[title="长文"]'), where());
	await createNote('第二条', 'panel.createTxt');
	check('newnote: a new .txt note — edit mode with focus, column collapsed', rootEl.querySelector('.dr-path')?.value === `${root1}/第二条.txt` && focused('.dr-editor') && !aside() && !!expand(), where());
	await leaveEdit();
	await openRow('长文.md');
	await openRow('第二条.txt');
	check('newnote: reopened by a plain click the same note shows its column — the collapse was one-shot', rootEl.querySelector('.dr-path')?.value === `${root1}/第二条.txt` && !!aside() && !rootEl.querySelector('.dr-editor'), where());
	// 4) a collapsed preference simply stays collapsed: creating changes nothing about it
	await act(async () => { aside()?.querySelector('button[title="panel.collapseSidebar"]')?.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
	check('newnote: (precondition) the preference is "collapsed" now', !aside() && !!expand(), where());
	await createNote('第三条', 'panel.createMd');
	check('newnote: with a collapsed preference a new note shows the same picture — collapsed, editor focused', !aside() && !!expand() && focused('.dr-editor'), where());
	await act(async () => { expand().dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
	await act(async () => { await sleep(60); });
	check('newnote: ... and the expand button still works (preference visible again)', !!aside() && !expand(), where());
	// 5) only the REAL preference is persisted on unmount — never the one-shot collapse
	await createNote('第四条', 'panel.createMd');
	check('newnote: (precondition) new note open with the column collapsed while the preference says visible', !aside() && !!expand(), where());
	await act(async () => { root.render(React.createElement('div')); }); // unmount: the session snapshot is written here
	const savedSession = JSON.parse(localStorage.getItem('dsh-doc-reader:session') ?? '{}');
	check('newnote: unmounting with a collapsed-by-default new note persists the real preference (visible)', savedSession.contentSideVisible === true && savedSession.path === `${root1}/第四条.md`, JSON.stringify(savedSession));
	// 6) WYSIWYG mode: a new note's first line is the active, focused editor; a heading typed later does not force the column open
	localStorage.removeItem('dsh-doc-reader:session');
	localStorage.setItem('dsh-doc-reader:settings', JSON.stringify({ mdWysiwyg: true }));
	await act(async () => { root.render(React.createElement(Panel, { key: 'newnote-ww' })); });
	await act(async () => { await sleep(150); });
	await createNote('所见即所得', 'panel.createMd');
	const wwTa = () => rootEl.querySelector('.dr-ww-edit');
	check('newnote: WYSIWYG — a new note opens on line 1: the active editor has focus, no click-me pad, column collapsed', !!wwTa() && focused('.dr-ww-edit') && !rootEl.querySelector('.dr-ww-empty') && !aside() && !!expand(), where());
	const setWw = Object.getOwnPropertyDescriptor(dom.window.HTMLTextAreaElement.prototype, 'value').set;
	await act(async () => { setWw.call(wwTa(), '# 标题'); wwTa().dispatchEvent(new dom.window.Event('input', { bubbles: true })); });
	await act(async () => { await sleep(400); }); // the debounced draft outline (300 ms) arrives while the column is collapsed
	check('newnote: WYSIWYG — typing lands at once; a heading in the draft does NOT force the collapsed column open', wwTa()?.value === '# 标题' && !aside() && !!expand(), where());
	await act(async () => { expand().dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
	await act(async () => { await sleep(60); });
	check('newnote: WYSIWYG — the expand button shows the draft outline', !!aside() && !!rootEl.querySelector('aside button[title="标题"]'), where());
	// 7) (review finding) the note on screen is deleted from the tree and recreated under the SAME name:
	//    still edit mode with focus — and the edit flag must not leak into the next document
	localStorage.setItem('dsh-doc-reader:settings', JSON.stringify({ mdWysiwyg: false }));
	localStorage.removeItem('dsh-doc-reader:session');
	await act(async () => { root.render(React.createElement('div')); });
	for (const k of Object.keys(localStorage)) if (k.startsWith('dsh-doc-reader:draft:')) localStorage.removeItem(k);
	routeHandlers.set('/delete', async (url, opts) => {
		const { path } = JSON.parse(opts.body);
		tree.set(root1, tree.get(root1).filter((e) => e.path !== path));
		files.delete(path);
		return respond(200, JSON.stringify({ ok: true, cleaned: 0 }));
	});
	routeHandlers.set('/rename', async (url, opts) => {
		const { path, name } = JSON.parse(opts.body);
		const ext = path.slice(path.lastIndexOf('.'));
		const made = `${path.slice(0, path.lastIndexOf('/'))}/${name}${ext}`;
		files.set(made, files.get(path) ?? { status: 200, body: '' });
		files.delete(path);
		tree.set(root1, tree.get(root1).map((e) => (e.path === path ? { ...e, path: made, name: `${name}${ext}` } : e)));
		return respond(200, JSON.stringify({ ok: true, path: made }));
	});
	await act(async () => { root.render(React.createElement(Panel, { key: 'newnote-again' })); });
	await act(async () => { await sleep(150); });
	await openRow('长文.md');
	await createNote('重建', 'panel.createMd');
	await leaveEdit();
	await act(async () => { rowOf('重建.md').querySelector('button[aria-label="panel.deleteNote"]').dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
	await act(async () => { await sleep(120); });
	check('newnote: (precondition) the note is gone from the tree while the reader still shows it', !rowOf('重建.md') && rootEl.querySelector('.dr-path')?.value === `${root1}/重建.md`, where());
	await createNote('重建', 'panel.createMd');
	check('newnote: recreating a note under the SAME name as the one on screen — edit mode with focus, column collapsed', rootEl.querySelector('.dr-path')?.value === `${root1}/重建.md` && focused('.dr-editor') && !aside() && !!expand(), where());
	await openRow('长文.md');
	check('newnote: ... and the document opened next is an ordinary reader (the edit flag did not leak)', rootEl.querySelector('.dr-path')?.value === `${root1}/长文.md` && !rootEl.querySelector('.dr-editor') && !!aside(), where());
	// 8) renaming the note WHILE WRITING IT keeps the edit session, the newest words and the collapsed column
	await createNote('待改名', 'panel.createMd');
	const ta8 = () => rootEl.querySelector('.dr-editor');
	const setTa8 = Object.getOwnPropertyDescriptor(dom.window.HTMLTextAreaElement.prototype, 'value').set;
	await act(async () => { setTa8.call(ta8(), '第一行'); ta8().dispatchEvent(new dom.window.Event('input', { bubbles: true })); });
	await act(async () => { await sleep(1000); }); // the 800 ms stash debounce fires
	await act(async () => { setTa8.call(ta8(), '第一行第二行-新'); ta8().dispatchEvent(new dom.window.Event('input', { bubbles: true })); });
	const renameTo = async (name) => {
		await act(async () => { rootEl.querySelector('.dr-rename-btn').dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
		const input = rootEl.querySelector('.dr-rename-input');
		const set = Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value').set;
		await act(async () => { set.call(input, name); input.dispatchEvent(new dom.window.Event('input', { bubbles: true })); });
		await act(async () => { input.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); });
		await act(async () => { await sleep(250); });
	};
	const stashes = () => Object.keys(localStorage).filter((k) => k.startsWith('dsh-doc-reader:draft:')).map((k) => { const v = JSON.parse(localStorage.getItem(k)); return `${k.slice('dsh-doc-reader:draft:'.length)}=${JSON.stringify(typeof v === 'string' ? v : v?.text)}`; }); // v1.0.129: a stash is { text, base, at } — the text is what is compared
	await renameTo('正式名字'); // at once — inside the 800 ms stash window
	check('newnote: renaming WHILE WRITING keeps the edit session on the new name', rootEl.querySelector('.dr-path')?.value === `${root1}/正式名字.md` && !!ta8(), where());
	check('newnote: ... with the newest words (typed inside the stash window) and no stale draft under the old name', ta8()?.value === '第一行第二行-新' && stashes().join('|') === `${root1}/正式名字.md="第一行第二行-新"`, JSON.stringify({ editor: ta8()?.value, stashes: stashes() }));
	check('newnote: ... and the collapsed column follows the renamed note', !aside() && !!expand(), where());
	await leaveEdit();
	await openRow('长文.md');
	check('newnote: ... and the document opened afterwards is an ordinary reader', rootEl.querySelector('.dr-path')?.value === `${root1}/长文.md` && !rootEl.querySelector('.dr-editor'), where());
	// scene cleanup
	routeHandlers.delete('/config');
	routeHandlers.delete('/delete');
	routeHandlers.delete('/rename');
	routeHandlers.delete('/list');
	routeHandlers.delete('/create');
	routeHandlers.delete('/sessions-for');
	for (const n of ['长文.md', '速记.md', '第二条.txt', '第三条.md', '第四条.md', '所见即所得.md', '重建.md', '待改名.md', '正式名字.md']) files.delete(`${root1}/${n}`);
	localStorage.removeItem('dsh-doc-reader:session');
	localStorage.removeItem('dsh-doc-reader:notes-root');
	localStorage.removeItem('dsh-doc-reader:notes-expanded');
	localStorage.removeItem('dsh-doc-reader:recent');
	for (const k of Object.keys(localStorage)) if (k.startsWith('dsh-doc-reader:draft:')) localStorage.removeItem(k);
	localStorage.setItem('dsh-doc-reader:settings', JSON.stringify({ mdWysiwyg: false }));
}

// ---------- v1.0.89: one pill width for every top-level WYSIWYG row; the collapsed column's toggle lives in the viewbar ----------
{
	// user screenshot 2026-11-27 (WYSIWYG edit mode): an ACTIVE paragraph next to a HOVERED list
	// row showed two different highlight widths, and the collapsed column's floating toggle sat
	// on the first row's highlight. Measured in Chromium with the DOM dumps of
	// /tmp/dr-lead/ww-geometry-dump*.mjs (840px stage, content 286–1074) —
	//   before: paragraphs / blanks 280–1080, list lines and the active item row 286–1074
	//   after:  every top-level row 280–1080; marker, textarea and text positions unchanged
	check('pill: an idle list line bleeds 6px past the list box on either side — the .dr-ww-block / .dr-ww-blank extents (margin + padding in pairs, so no text moves)',
		/\.dr-ww-line\{[^}]*margin-left:calc\(-1\.6em - 6px\);padding-left:calc\(1\.6em \+ 6px\);margin-right:-6px;padding-right:6px\}/.test(source));
	check('pill: the active item row bleeds the same 6px on either side', /\.dr-md li\.dr-ww-item-active \.dr-ww-item-row\{[^}]*margin:0 -6px;padding:0 6px\}/.test(source));
	check('pill: paragraphs / blanks keep the ±6px bleed every row now matches', /\.dr-ww-block\{padding:0 6px;margin:0 -6px;/.test(source) && /\.dr-ww-blank\{[^}]*padding:0 6px;margin:0 -6px;/.test(source));
	check('pill: no rule leaves a list row at the old one-gutter-only bleed', !/\.dr-ww-line\{[^}]*margin-left:-1\.6em;/.test(source));
	check('pill: inside an active multi-line item the rendered sibling lines retract by exactly that bleed (inline styles, both line kinds)',
		/className: 'dr-ww-line dr-ww-item-idle'[\s\S]{0,260}marginLeft: '-6px', paddingLeft: '6px' \} : \{ marginLeft: '-6px' \}/.test(source));
	check('pill: the textarea of an active item still drops its own bleed (the row box is the pill)', /\.dr-md li\.dr-ww-item-active \.dr-ww-edit,\.dr-md li\.dr-ww-item-active \.dr-ww-edit:focus\{[^}]*width:auto;margin:0;padding:0;background:transparent\}/.test(source));
	// the toggle
	await act(async () => { root.render(React.createElement('div')); });
	localStorage.removeItem('dsh-doc-reader:session');
	for (const k of Object.keys(localStorage)) if (k.startsWith('dsh-doc-reader:draft:')) localStorage.removeItem(k);
	localStorage.removeItem('dsh-doc-reader:notes-root');
	localStorage.removeItem('dsh-doc-reader:notes-expanded');
	localStorage.removeItem('dsh-doc-reader:recent');
	localStorage.setItem('dsh-doc-reader:settings', JSON.stringify({ mdWysiwyg: false }));
	const rootP = '/tmp/pillnotes';
	routeHandlers.set('/config', async () => respond(200, JSON.stringify({ notesDir: rootP })));
	routeHandlers.set('/list', async () => respond(200, JSON.stringify({ path: rootP, entries: [{ path: `${rootP}/甲.md`, name: '甲.md', directory: false, size: 9, birth: 1 }], truncated: false })));
	routeHandlers.set('/sessions-for', async () => respond(200, JSON.stringify({ sessions: [] })));
	await act(async () => { root.render(React.createElement(Panel, { key: 'pilltoggle' })); });
	await openFile(`${rootP}/甲.md`, '# 甲\n\n正文\n');
	await act(async () => { await sleep(100); });
	const toggle = () => rootEl.querySelector('.dr-toc-expand');
	const vbKids = () => [...rootEl.querySelectorAll('.dr-viewbar')].flatMap((vb) => [...vb.children]);
	const kid = (i) => { const k = vbKids()[i]; return k ? `${k.tagName.toLowerCase()}.${String(k.className).slice(0, 30)}` : '(none)'; };
	check('toggle: (precondition) a library note shows its content column, no toggle', !!rootEl.querySelector('.dr-content aside') && !toggle());
	await act(async () => { rootEl.querySelector('.dr-content aside button[title="panel.collapseSidebar"]').dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
	check('toggle: collapsed, the expand toggle is a direct child of the VIEWBAR — nothing of it inside the stage over the text',
		!!toggle() && toggle().parentElement.classList.contains('dr-viewbar') && !rootEl.querySelector('.dr-stage .dr-toc-expand') && !rootEl.querySelector('.dr-content aside'),
		`${!!toggle()} / parent=${toggle()?.parentElement?.className} / inStage=${!!rootEl.querySelector('.dr-stage .dr-toc-expand')}`);
	check('toggle: it is no longer an absolutely positioned overlay (rule and computed style)', !/\.dr-toc-expand\{[^}]*position:absolute/.test(source) && getComputedStyle(toggle()).position !== 'absolute', getComputedStyle(toggle()).position);
	check('toggle: it heads the viewbar row (search box right after it)', vbKids()[0] === toggle() && vbKids()[1]?.tagName === 'INPUT', `${kid(0)} | ${kid(1)}`);
	check('toggle: its label names the outline (by name only — the view bar shows the instant bubble, no native title, v1.0.125)', toggle().getAttribute('title') === null && toggle().getAttribute('aria-label') === 'panel.outline' && toggle().textContent === '' && !!toggle().querySelector('svg'));
	// v1.0.124: the notes sidebar's own toggle says the sidebar is open (aria-pressed) while it is
	check('toggle (v1.0.124): the notes sidebar\'s toggle is pressed while the sidebar is open', rootEl.querySelector('[data-notes-head] .dr-side-toggle')?.getAttribute('aria-pressed') === 'true');
	// the notes sidebar collapsed too: the two toggles sit side by side, the sidebar's first
	await act(async () => { rootEl.querySelector('[data-notes-head] .dr-side-toggle').dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
	check('toggle: with both columns collapsed the viewbar reads [notes sidebar toggle][content column toggle][search box…]',
		vbKids()[0]?.hasAttribute('data-doc-reader-side-expand') && vbKids()[0] !== toggle() && vbKids()[1] === toggle() && vbKids()[2]?.tagName === 'INPUT', `${kid(0)} | ${kid(1)} | ${kid(2)}`);
	await act(async () => { toggle().dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
	await act(async () => { await sleep(80); });
	check('toggle: clicking it expands the column and removes the toggle', !!rootEl.querySelector('.dr-content aside') && !toggle() && vbKids()[0]?.hasAttribute('data-doc-reader-side-expand'), `${kid(0)} | ${kid(1)}`);
	// edit mode: the same placement (the WYSIWYG rows start below the viewbar, nothing floats over them)
	localStorage.setItem('dsh-doc-reader:settings', JSON.stringify({ mdWysiwyg: true }));
	await act(async () => { root.render(React.createElement('div')); });
	for (const k of Object.keys(localStorage)) if (k.startsWith('dsh-doc-reader:draft:')) localStorage.removeItem(k);
	await act(async () => { root.render(React.createElement(Panel, { key: 'pilltoggle2' })); });
	await openFile(`${rootP}/甲.md`, '# 甲\n\n正文\n');
	await act(async () => { await sleep(100); });
	await act(async () => { btnByTitle('panel.editDocument').dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
	await act(async () => { await sleep(80); });
	await act(async () => { rootEl.querySelector('.dr-content aside button[title="panel.collapseSidebar"]').dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
	check('toggle: in WYSIWYG edit mode too the toggle is in the viewbar, and the editor rows carry no toggle inside them',
		!!rootEl.querySelector('.dr-ww') && !!toggle() && toggle().parentElement.classList.contains('dr-viewbar') && !rootEl.querySelector('.dr-ww .dr-toc-expand, .dr-stage .dr-toc-expand'), `${!!rootEl.querySelector('.dr-ww')} / ${!!toggle()} / ${toggle()?.parentElement?.className}`);
	// scene cleanup
	routeHandlers.delete('/config');
	routeHandlers.delete('/list');
	routeHandlers.delete('/sessions-for');
	files.delete(`${rootP}/甲.md`);
	localStorage.removeItem('dsh-doc-reader:session');
	localStorage.removeItem('dsh-doc-reader:notes-root');
	localStorage.removeItem('dsh-doc-reader:notes-expanded');
	localStorage.removeItem('dsh-doc-reader:recent');
	for (const k of Object.keys(localStorage)) if (k.startsWith('dsh-doc-reader:draft:')) localStorage.removeItem(k);
	localStorage.setItem('dsh-doc-reader:settings', JSON.stringify({ mdWysiwyg: false }));
}

// ---------- v1.0.89: "take over every document format in the right sidebar" — a switch ----------
{
	const BASE = 'dsh-resource://file/session/**/*.';
	const stored = () => JSON.parse(localStorage.getItem('dsh-doc-reader:settings') ?? '{}');
	const settingsBefore = localStorage.getItem('dsh-doc-reader:settings');
	check('takeover: (precondition) with the switch off the tab type the suite loaded claims only .epub', JSON.stringify(registeredRightTabs[0]?.patterns) === JSON.stringify([`${BASE}epub`]), JSON.stringify(registeredRightTabs[0]?.patterns));
	// a second plugin instance whose tab registry, effect cleanup and warnings are observed
	const log = []; // registry calls in order: reg / unreg / refused
	const live = []; // every definition handed to register()
	const disposers = [];
	const warnings = [];
	let refuseNext = false;
	const fakeTabs = {
		register: (definition) => {
			if (refuseNext) { refuseNext = false; log.push('refused'); throw new Error('boom'); }
			log.push('reg'); live.push(definition);
			return () => { log.push('unreg'); };
		},
	};
	const ctx2 = {
		...ctx,
		effect: (fn) => { try { const out = fn(); if (typeof out === 'function') disposers.push(out); return out; } catch { return () => {}; } },
		get: (name) => (name === 'sidebarRightTabs' ? fakeTabs : ctx.get(name)),
		logger: { warn: (...a) => { warnings.push(a.map(String).join(' ')); } },
	};
	const announce = async () => { await act(async () => { window.dispatchEvent(new window.Event('dsh-doc-reader:settings')); }); await act(async () => { await sleep(20); }); };
	// 1. the plugin loads with the switch ON: every document format, never pictures
	localStorage.setItem('dsh-doc-reader:settings', JSON.stringify({ rightTabAll: true }));
	capturedFactory(requireStub).apply(ctx2);
	const all = live.at(-1)?.patterns ?? [];
	const exts = all.map((p) => p.slice(BASE.length));
	check('takeover: loading with the switch ON claims every document format the reader shows', ['md', 'markdown', 'pdf', 'docx', 'epub', 'html', 'htm', 'txt', 'csv', 'json', 'pptx', 'xlsx', 'doc', 'ppt', 'xls'].every((e) => exts.includes(e)), exts.join(','));
	check('takeover: ... never pictures (the built-in preview keeps them), nothing malformed, no duplicate',
		!exts.some((e) => ['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'bmp', 'ico', 'avif', 'jfif', 'exe', 'js'].includes(e)) && all.every((p) => p.startsWith(BASE)) && new Set(all).size === all.length, exts.join(','));
	check('takeover: id / kind / title stay what they were', live.at(-1)?.id === 'dsh-document-reader' && live.at(-1)?.kind === 'doc-reader' && typeof live.at(-1)?.title === 'function');
	// 2. the switch saved OFF: the old registration is withdrawn first, then .epub only
	localStorage.setItem('dsh-doc-reader:settings', JSON.stringify({ rightTabAll: false }));
	await announce();
	check('takeover: saving the switch re-registers the type — withdrawn BEFORE the new one (the registry refuses a second id)', log.join(',') === 'reg,unreg,reg', log.join(','));
	check('takeover: ... and the new registration claims .epub only', JSON.stringify(live.at(-1)?.patterns) === JSON.stringify([`${BASE}epub`]), JSON.stringify(live.at(-1)?.patterns));
	// 3. the host refuses the re-registration: the declaration in force is put back — the tab never vanishes
	localStorage.setItem('dsh-doc-reader:settings', JSON.stringify({ rightTabAll: true }));
	refuseNext = true;
	await announce();
	check('takeover: a refused re-registration rolls back to the declaration that was in force', log.join(',') === 'reg,unreg,reg,unreg,refused,reg' && JSON.stringify(live.at(-1)?.patterns) === JSON.stringify([`${BASE}epub`]), log.join(','));
	check('takeover: the refusal is reported through the plugin logger', warnings.some((w) => /right tab type registration failed/.test(w)), warnings.join(' | '));
	// 4. the next save recovers
	localStorage.setItem('dsh-doc-reader:settings', JSON.stringify({ rightTabAll: true, fontSize: 15 }));
	await announce();
	check('takeover: the next save registers the full set again', (live.at(-1)?.patterns ?? []).length === exts.length && log.at(-1) === 'reg' && log.at(-2) === 'unreg', log.join(','));
	// 5. the ⚙ overlay is a draft (Cancel changes nothing); Save stores and announces
	await act(async () => { root.render(React.createElement('div')); });
	localStorage.removeItem('dsh-doc-reader:session');
	localStorage.setItem('dsh-doc-reader:settings', JSON.stringify({ rightTabAll: false }));
	await act(async () => { root.render(React.createElement(Panel, { key: 'takeover' })); });
	await act(async () => { await sleep(80); });
	const openSettings = async () => { await act(async () => { btnByTitle('panel.settings').dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); }); await act(async () => { await sleep(60); }); };
	const box = () => rootEl.querySelector('[role="dialog"] [data-doc-reader-right-tab-all]');
	const dialog = () => rootEl.querySelector('[role="dialog"]');
	const clickBox = async () => { await act(async () => { box().dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); }); await act(async () => { await sleep(20); }); };
	const logLen0 = log.length;
	await openSettings();
	check('takeover: ⚙ shows the switch (off) with its explanation', !!box() && box().checked === false && dialog().textContent.includes('panel.setRightTabAll') && dialog().textContent.includes('panel.setRightTabAllHint'));
	await clickBox();
	check('takeover: toggling it in ⚙ is a draft — nothing stored, nothing re-registered yet', box().checked === true && stored().rightTabAll === false && log.length === logLen0, `${box().checked} / ${stored().rightTabAll} / ${log.length - logLen0}`);
	await act(async () => { [...dialog().querySelectorAll('button')].find((b) => b.getAttribute('title') === 'panel.close' && b.textContent === 'panel.cancel').dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
	await act(async () => { await sleep(20); });
	check('takeover: Cancel drops the toggled switch', !box() && stored().rightTabAll === false && log.length === logLen0, JSON.stringify(stored()));
	await openSettings();
	await clickBox();
	await act(async () => { dialog().querySelector('button[title="panel.save"]').dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
	await act(async () => { await sleep(40); });
	check('takeover: Save stores the switch and re-registers the tab type for every document format', stored().rightTabAll === true && log.slice(logLen0).join(',') === 'unreg,reg' && (live.at(-1)?.patterns ?? []).length === exts.length, `${stored().rightTabAll} / ${log.slice(logLen0).join(',')} / ${live.at(-1)?.patterns?.length}`);
	// 6. the standard settings page applies at once
	const Section = componentRefs['settings.section'];
	const sHost = document.createElement('div');
	document.body.appendChild(sHost);
	const sRoot = createRoot(sHost);
	await act(async () => { sRoot.render(React.createElement(Section, { close: () => {}, t: (k) => k })); });
	await act(async () => { await sleep(80); });
	const box2 = sHost.querySelector('[data-doc-reader-right-tab-all]');
	const logLen1 = log.length;
	await act(async () => { box2.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
	await act(async () => { await sleep(40); });
	check('takeover: the settings page applies the switch at once (stored + re-registered for .epub only)', box2.checked === false && stored().rightTabAll === false && log.slice(logLen1).join(',') === 'unreg,reg' && JSON.stringify(live.at(-1)?.patterns) === JSON.stringify([`${BASE}epub`]), `${box2.checked} / ${stored().rightTabAll} / ${log.slice(logLen1).join(',')}`);
	await act(async () => { sRoot.unmount(); });
	sHost.remove();
	// 7. unloading the plugin withdraws the type and stops listening
	const logLen2 = log.length;
	for (const d of disposers.splice(0).reverse()) { try { d(); } catch { /* a foreign disposer */ } }
	check('takeover: unloading the plugin withdraws the tab type', log.at(-1) === 'unreg' && log.length === logLen2 + 1, log.slice(logLen2).join(','));
	await announce();
	check('takeover: ... and stops reacting to saved settings', log.length === logLen2 + 1, log.slice(logLen2).join(','));
	check('takeover: the two labels exist in en / zh / zh-tw', ['en', 'zh', 'zh-tw'].every((l) => typeof registeredLocales[l]?.['panel.setRightTabAll'] === 'string' && registeredLocales[l]?.['panel.setRightTabAllHint']?.includes('EPUB')));
	// scene cleanup
	await act(async () => { root.render(React.createElement('div')); });
	if (settingsBefore === null) localStorage.removeItem('dsh-doc-reader:settings'); else localStorage.setItem('dsh-doc-reader:settings', settingsBefore);
	localStorage.removeItem('dsh-doc-reader:session');
	for (const k of Object.keys(localStorage)) if (k.startsWith('dsh-doc-reader:draft:')) localStorage.removeItem(k);
}

// ---------- v1.0.89: the ⚙ overlay fits the window — the form scrolls, title and buttons stay ----------
// Chromium measurement (DOM dumps of /tmp/dr-lead/settings-geometry-dump2.mjs, 2026-11-27): 1100×420 → card 16–404,
// form region 276 of 840 px (scrolls), Cancel / Save visible; 1100×620 → card 16–604, region 476 of 840;
// 1100×1100 → the card takes its content (952), centered, no scrolling, no scrollbar gutter
{
	await act(async () => { root.render(React.createElement('div')); });
	localStorage.removeItem('dsh-doc-reader:session');
	await act(async () => { root.render(React.createElement(Panel, { key: 'setscroll' })); });
	await act(async () => { await sleep(80); });
	await act(async () => { btnByTitle('panel.settings').dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
	await act(async () => { await sleep(60); });
	const dialog = rootEl.querySelector('[role="dialog"]');
	const scroller = dialog.querySelector('[data-doc-reader-settings-scroll]');
	const form = dialog.querySelector('[data-doc-reader-settings-form]');
	check('settings overlay: the form sits in one scroll region (overflow-y auto, a least height so an empty search does not fold the card, and above it the form may shrink)',
		!!scroller && scroller.contains(form) && scroller.style.overflowY === 'auto' && /min\(160px, 30vh\)/u.test(scroller.style.minHeight), `${!!scroller} / ${scroller.style.overflowY} / ${scroller.style.minHeight}`); // v1.0.123: no less than min(160px, 30vh) — a search that fits nothing used to fold the card up to its title and buttons; above that the form may still shrink and scroll
	check('settings overlay: the card is a column capped at the window height — content may exceed it, the card may not',
		dialog.style.maxHeight === 'calc(100vh - 32px)' && dialog.style.maxWidth === 'calc(100vw - 32px)' && dialog.style.display === 'flex' && dialog.style.flexDirection === 'column', `${dialog.style.maxHeight} / ${dialog.style.maxWidth} / ${dialog.style.display} / ${dialog.style.flexDirection}`);
	check('settings overlay: the title and Cancel / Save stay outside the scroll region',
		!scroller.contains(dialog.querySelector('[data-doc-reader-client-version]')) && dialog.querySelectorAll('.dr-btn').length === 2 && [...dialog.querySelectorAll('.dr-btn')].every((b) => !scroller.contains(b)), String(dialog.querySelectorAll('.dr-btn').length));
	// v1.0.131: the footer — the card's last line, under Cancel / Save, outside the scroll region
	{ const kids = [...dialog.querySelectorAll('*')]; const foot = dialog.querySelector('[data-doc-reader-settings-foot]'); const links = foot ? [...foot.querySelectorAll('a')] : []; const lastBtn = [...dialog.querySelectorAll('.dr-btn')].pop();
		check('settings overlay (v1.0.131): the footer closes the card under Cancel / Save and stays outside the scroll region — the GitHub link (mark and name) and the Star prompt, two links to the repository page; the card still has exactly two buttons',
			!!foot && dialog.lastElementChild === foot && !scroller.contains(foot) && kids.indexOf(foot) > kids.indexOf(lastBtn) && dialog.querySelectorAll('.dr-btn').length === 2
			&& links.length === 2 && links.every((a) => a.getAttribute('href') === REPO && a.target === '_blank' && /(^|\s)noreferrer(\s|$)/u.test(a.rel)) && foot.querySelector('[data-doc-reader-settings-repo]')?.textContent === 'GitHub' && !!foot.querySelector('[data-doc-reader-settings-repo] > svg[aria-hidden="true"]'),
			foot?.outerHTML.slice(0, 320)); }
	await act(async () => { root.render(React.createElement('div')); });
}

// ---------- v1.0.89: the translation endpoint is Host config, validated there — the client only edits it ----------
{
	check('endpoint: the client settings no longer carry an endpoint', !/const DEFAULT_SETTINGS = \{[^\n]*translateGoogleEndpoint/.test(source) && !/endpoint: s\.translateGoogleEndpoint/.test(source));
	// the standard settings page (immediate): the field shows the Host value, commits when left
	const cfgPosts = [];
	let cfgState = { notesDir: '/tmp/ep-notes', noteToolEnabled: false, noteWriteConfirm: 'first', translateGoogleEndpoint: '' };
	let refuseNext = '';
	let failNextPost = false; // any key: the next POST fails like a Host that cannot save
	routeHandlers.set('/config', async (url, opts) => {
		if (opts.method === 'POST') {
			const patch = JSON.parse(opts.body);
			cfgPosts.push(patch);
			if (failNextPost) { failNextPost = false; return respond(500, JSON.stringify({ error: 'boom' })); }
			if ('translateGoogleEndpoint' in patch && refuseNext) { const reason = refuseNext; refuseNext = ''; return respond(400, JSON.stringify({ error: `自定义翻译端点未被接受:${reason}` })); }
			if (typeof patch.translateGoogleEndpoint === 'string') patch.translateGoogleEndpoint = patch.translateGoogleEndpoint.trim().replace(/\/+$/, ''); // what the real Host keeps
			Object.assign(cfgState, patch);
		}
		return respond(200, JSON.stringify(cfgState));
	});
	const Section = componentRefs['settings.section'];
	const sHost = document.createElement('div');
	document.body.appendChild(sHost);
	const sRoot = createRoot(sHost);
	const settingsBefore = localStorage.getItem('dsh-doc-reader:settings');
	localStorage.setItem('dsh-doc-reader:settings', JSON.stringify({ translateEngine: 'google' })); // the field shows for the google engine
	const mountSection = async (key) => { await act(async () => { sRoot.render(React.createElement(Section, { key, close: () => {}, t: (k) => k })); }); await act(async () => { await sleep(80); }); };
	await mountSection('ep1');
	const epInput = () => sHost.querySelector('[data-doc-reader-translate-endpoint]');
	const setV = Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value').set;
	const typeEp = async (value) => { await act(async () => { setV.call(epInput(), value); epInput().dispatchEvent(new dom.window.Event('input', { bubbles: true })); }); };
	const leaveEp = async () => { await act(async () => { epInput().dispatchEvent(new dom.window.Event('focusout', { bubbles: true })); }); await act(async () => { await sleep(60); }); };
	const errText = () => sHost.querySelector('[data-doc-reader-host-error]')?.textContent ?? '';
	const posts = () => cfgPosts.filter((p) => 'translateGoogleEndpoint' in p).map((p) => p.translateGoogleEndpoint);
	check('endpoint: the field shows the Host-configured value, with the rule spelled out', !!epInput() && epInput().value === '' && sHost.textContent.includes('panel.translateGoogleEndpointRule'));
	await typeEp('  https://my-proxy.example.com/  ');
	check('endpoint: typing alone posts nothing', posts().length === 0, JSON.stringify(posts()));
	await leaveEp();
	check('endpoint: leaving the field commits it to the Host at once on the settings page (the client trims whitespace, the Host the trailing slash — and the field shows what the Host kept)', posts().join('|') === 'https://my-proxy.example.com' && cfgState.translateGoogleEndpoint === 'https://my-proxy.example.com' && epInput().value === 'https://my-proxy.example.com' && errText() === '', `${JSON.stringify(posts())} / ${epInput().value} / ${errText()}`);
	await typeEp('https://my-proxy.example.com');
	await leaveEp();
	check('endpoint: leaving an unchanged field posts nothing', posts().length === 1, JSON.stringify(posts()));
	refuseNext = '只支持 https 地址(不含账号、查询串或 #)';
	await typeEp('http://10.0.0.5:8080');
	await leaveEp();
	check('endpoint: a refused value is explained in the Host\'s words, the Host keeps its value, and the typed text stays for editing',
		errText() === 'panel.saveFailed: 自定义翻译端点未被接受:只支持 https 地址(不含账号、查询串或 #)' && cfgState.translateGoogleEndpoint === 'https://my-proxy.example.com' && epInput().value === 'http://10.0.0.5:8080', `${errText()} / ${cfgState.translateGoogleEndpoint} / ${epInput().value}`);
	await typeEp('');
	await leaveEp();
	check('endpoint: emptying the field restores the official endpoint and clears the error', posts().at(-1) === '' && cfgState.translateGoogleEndpoint === '' && epInput().value === '' && errText() === '', `${JSON.stringify(posts().slice(-1))} / ${epInput().value} / ${errText()}`);
	check('endpoint: the rule text exists in en / zh / zh-tw', ['en', 'zh', 'zh-tw'].every((l) => typeof registeredLocales[l]?.['panel.translateGoogleEndpointRule'] === 'string' && /https/.test(registeredLocales[l]['panel.translateGoogleEndpointRule'])));
	// an older build kept the endpoint in the client settings: carried over once
	await act(async () => { sRoot.render(React.createElement('div')); });
	cfgPosts.length = 0;
	cfgState = { ...cfgState, translateGoogleEndpoint: '' };
	localStorage.setItem('dsh-doc-reader:settings', JSON.stringify({ translateEngine: 'google', translateGoogleEndpoint: 'https://legacy.example.com' }));
	await mountSection('ep2');
	check('endpoint: a legacy client-side value is handed to the Host once and dropped from the client settings',
		posts().join('|') === 'https://legacy.example.com' && cfgState.translateGoogleEndpoint === 'https://legacy.example.com' && JSON.parse(localStorage.getItem('dsh-doc-reader:settings')).translateGoogleEndpoint === undefined && epInput().value === 'https://legacy.example.com' && errText() === '', `${JSON.stringify(posts())} / ${localStorage.getItem('dsh-doc-reader:settings')} / ${epInput().value} / ${errText()}`);
	await act(async () => { sRoot.render(React.createElement('div')); });
	cfgPosts.length = 0;
	cfgState = { ...cfgState, translateGoogleEndpoint: 'https://current.example.com' };
	localStorage.setItem('dsh-doc-reader:settings', JSON.stringify({ translateEngine: 'google', translateGoogleEndpoint: 'https://legacy.example.com' }));
	await mountSection('ep3');
	check('endpoint: ... not when the Host already has one (the Host wins)', posts().length === 0 && epInput().value === 'https://current.example.com' && JSON.parse(localStorage.getItem('dsh-doc-reader:settings')).translateGoogleEndpoint === undefined, `${JSON.stringify(posts())} / ${epInput().value}`);
	await act(async () => { sRoot.render(React.createElement('div')); });
	cfgPosts.length = 0;
	refuseNext = '不接受 IP 地址,请填域名';
	cfgState = { ...cfgState, translateGoogleEndpoint: '' };
	localStorage.setItem('dsh-doc-reader:settings', JSON.stringify({ translateEngine: 'google', translateGoogleEndpoint: 'https://8.8.8.8' }));
	await mountSection('ep4');
	check('endpoint: ... a refused legacy value stays in the field with the reason, and is still dropped from the client settings (no retry loop)',
		posts().join('|') === 'https://8.8.8.8' && epInput().value === 'https://8.8.8.8' && /不接受 IP 地址/.test(errText()) && JSON.parse(localStorage.getItem('dsh-doc-reader:settings')).translateGoogleEndpoint === undefined, `${JSON.stringify(posts())} / ${epInput().value} / ${errText()}`);
	await act(async () => { sRoot.render(React.createElement('div')); });
	sHost.remove();
	// the ⚙ overlay is a draft: nothing reaches the Host before Save, Cancel drops it
	localStorage.setItem('dsh-doc-reader:settings', JSON.stringify({ translateEngine: 'google' }));
	cfgPosts.length = 0;
	refuseNext = '';
	cfgState = { ...cfgState, translateGoogleEndpoint: 'https://current.example.com' };
	await act(async () => { root.render(React.createElement('div')); });
	localStorage.removeItem('dsh-doc-reader:session');
	await act(async () => { root.render(React.createElement(Panel, { key: 'ep-overlay' })); });
	await act(async () => { await sleep(80); });
	const openSettings = async () => { await act(async () => { btnByTitle('panel.settings').dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); }); await act(async () => { await sleep(60); }); };
	const overlayDialog = () => rootEl.querySelector('[role="dialog"]');
	const overlayInput = () => overlayDialog()?.querySelector('[data-doc-reader-translate-endpoint]');
	const typeOverlay = async (value) => { await act(async () => { setV.call(overlayInput(), value); overlayInput().dispatchEvent(new dom.window.Event('input', { bubbles: true })); }); };
	const leaveOverlay = async () => { await act(async () => { overlayInput().dispatchEvent(new dom.window.Event('focusout', { bubbles: true })); }); await act(async () => { await sleep(30); }); };
	await openSettings();
	check('overlay endpoint: shows the Host value inside the scroll region', !!overlayInput() && overlayInput().value === 'https://current.example.com' && !!overlayInput().closest('[data-doc-reader-settings-scroll]'), overlayInput()?.value);
	await typeOverlay('https://draft.example.com');
	await leaveOverlay();
	check('overlay endpoint: leaving the field posts nothing yet (the overlay is a draft)', posts().length === 0, JSON.stringify(posts()));
	await act(async () => { [...overlayDialog().querySelectorAll('button')].find((b) => b.getAttribute('title') === 'panel.close' && b.textContent === 'panel.cancel').dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
	await act(async () => { await sleep(30); });
	check('overlay endpoint: Cancel drops it — the Host never heard of it', posts().length === 0 && cfgState.translateGoogleEndpoint === 'https://current.example.com', JSON.stringify(posts()));
	await openSettings();
	await typeOverlay('https://saved.example.com');
	await leaveOverlay();
	await act(async () => { overlayDialog().querySelector('button[title="panel.save"]').dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
	await act(async () => { await sleep(60); });
	check('overlay endpoint: Save posts it once, with the rest of the draft', posts().join('|') === 'https://saved.example.com' && cfgState.translateGoogleEndpoint === 'https://saved.example.com', JSON.stringify(posts()));
	// review finding (P1): a value the Host refuses used to vanish with the closing overlay
	refuseNext = '域名解析到了内网或保留地址,不接受';
	await openSettings();
	await typeOverlay('https://intranet.example.com');
	await leaveOverlay();
	const settingsOnDiskBefore = localStorage.getItem('dsh-doc-reader:settings');
	const postsBeforeRefused = posts().length;
	await act(async () => { overlayDialog().querySelector('button[title="panel.save"]').dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
	await act(async () => { await sleep(80); });
	check('overlay endpoint (review P1): Save with a refused value KEEPS THE OVERLAY OPEN, shows the Host\'s reason, and the typed text is still in the field',
		!!overlayDialog() && posts().length === postsBeforeRefused + 1 && /panel\.saveFailed: 自定义翻译端点未被接受:域名解析到了内网或保留地址/.test(overlayDialog().textContent) && overlayInput().value === 'https://intranet.example.com' && cfgState.translateGoogleEndpoint === 'https://saved.example.com', `${!!overlayDialog()} / ${JSON.stringify(posts().slice(-1))} / ${overlayInput()?.value} / ${overlayDialog()?.textContent.slice(-140)}`);
	check('overlay endpoint (review P1): ... and nothing of the draft was saved client-side either', localStorage.getItem('dsh-doc-reader:settings') === settingsOnDiskBefore, String(localStorage.getItem('dsh-doc-reader:settings')));
	await typeOverlay('https://fixed.example.com');
	await leaveOverlay();
	await act(async () => { overlayDialog().querySelector('button[title="panel.save"]').dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
	await act(async () => { await sleep(80); });
	check('overlay endpoint (review P1): ... correcting the value and saving again closes the overlay, and the Host has it', !overlayDialog() && cfgState.translateGoogleEndpoint === 'https://fixed.example.com', `${!!overlayDialog()} / ${cfgState.translateGoogleEndpoint}`);
	// the same for a security switch the Host could not save (this path used to close in silence as well)
	await openSettings();
	failNextPost = true;
	await act(async () => { overlayDialog().querySelector('[data-doc-reader-note-tool]').dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
	await act(async () => { overlayDialog().querySelector('button[title="panel.save"]').dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
	await act(async () => { await sleep(80); });
	check('overlay (review P1): a security switch the Host could not save keeps the overlay open with the failure shown', !!overlayDialog() && /panel\.saveFailed: boom/.test(overlayDialog().textContent) && cfgState.noteToolEnabled === false, `${!!overlayDialog()} / ${overlayDialog()?.textContent.slice(-80)} / ${cfgState.noteToolEnabled}`);
	await act(async () => { [...overlayDialog().querySelectorAll('button')].find((b) => b.textContent === 'panel.cancel').dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
	await openSettings();
	check('overlay endpoint: reopening shows what the Host really has (the corrected value from the P1 block above)', overlayInput()?.value === 'https://fixed.example.com', overlayInput()?.value);
	await act(async () => { [...overlayDialog().querySelectorAll('button')].find((b) => b.textContent === 'panel.cancel').dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
	// /translate never carries an endpoint, whatever an older build left in the client settings
	files.set('/tmp/tr-ep.md', { status: 200, body: '# TrEp\n\nsome english paragraph to translate\n' });
	await typeIntoPath('/tmp/tr-ep.md');
	await act(async () => { await sleep(120); });
	const content = rootEl.querySelector('.dr-content');
	const sel = document.getSelection();
	const range = document.createRange();
	const node = [...rootEl.querySelectorAll('.dr-content *')].filter((el) => el.textContent.includes('some english') && el.children.length === 0).pop();
	range.selectNodeContents(node);
	sel.removeAllRanges();
	sel.addRange(range);
	await act(async () => { content.dispatchEvent(new dom.window.MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 20, clientY: 20 })); });
	let posted = null;
	routeHandlers.set('/translate', async (url, opts) => { posted = JSON.parse(opts.body); return respond(200, JSON.stringify({ ok: true, text: '译文' })); });
	await act(async () => { [...rootEl.querySelectorAll('[data-doc-reader-menu] button')].find((b) => b.textContent.includes('panel.translate')).dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
	await act(async () => { await sleep(60); });
	check('translate (google engine): the request carries the engine only — never an endpoint', posted?.engine === 'google' && !('endpoint' in posted) && posted?.targetLanguage === 'zh-Hans', JSON.stringify(posted));
	// review finding (P2): the legacy key used to come back with every "Save", and its hand-over
	// then ran again — even after the user had cleared the endpoint
	await act(async () => { root.render(React.createElement('div')); });
	cfgPosts.length = 0;
	refuseNext = '';
	cfgState = { ...cfgState, translateGoogleEndpoint: '' };
	localStorage.removeItem('dsh-doc-reader:legacy-translate-endpoint');
	localStorage.setItem('dsh-doc-reader:settings', JSON.stringify({ translateEngine: 'google', translateGoogleEndpoint: 'https://legacy.example.com' }));
	await act(async () => { root.render(React.createElement(Panel, { key: 'ep-zombie' })); });
	await act(async () => { await sleep(120); });
	check('zombie (review P2): opening the panel hands a legacy endpoint over at once — translation needs no visit to the settings first', posts().join('|') === 'https://legacy.example.com' && cfgState.translateGoogleEndpoint === 'https://legacy.example.com' && (rootEl.querySelector('.dr-status')?.textContent ?? '').includes('panel.endpointMigrated'), `${JSON.stringify(posts())} / ${rootEl.querySelector('.dr-status')?.textContent}`);
	check('zombie (review P2): the legacy key is gone for good — parked, handed over, nothing left in either place', JSON.parse(localStorage.getItem('dsh-doc-reader:settings')).translateGoogleEndpoint === undefined && localStorage.getItem('dsh-doc-reader:legacy-translate-endpoint') === null, localStorage.getItem('dsh-doc-reader:settings'));
	await openSettings();
	await act(async () => { overlayDialog().querySelector('button[title="panel.save"]').dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
	await act(async () => { await sleep(80); });
	check('zombie (review P2): a plain ⚙ Save does not write the key back', JSON.parse(localStorage.getItem('dsh-doc-reader:settings')).translateGoogleEndpoint === undefined && localStorage.getItem('dsh-doc-reader:legacy-translate-endpoint') === null, localStorage.getItem('dsh-doc-reader:settings'));
	// the user clears the endpoint
	await openSettings();
	await typeOverlay('');
	await leaveOverlay();
	await act(async () => { overlayDialog().querySelector('button[title="panel.save"]').dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
	await act(async () => { await sleep(80); });
	cfgPosts.length = 0;
	await openSettings();
	check('zombie (review P2): after the user cleared it, reopening posts nothing and the field is empty — the old value does not return', posts().length === 0 && cfgState.translateGoogleEndpoint === '' && overlayInput()?.value === '', `${JSON.stringify(posts())} / ${cfgState.translateGoogleEndpoint} / ${overlayInput()?.value}`);
	await act(async () => { [...overlayDialog().querySelectorAll('button')].find((b) => b.textContent === 'panel.cancel').dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
	// a refused legacy value: reported at panel open, parked again, then shown once in ⚙ and consumed
	await act(async () => { root.render(React.createElement('div')); });
	cfgPosts.length = 0;
	cfgState = { ...cfgState, translateGoogleEndpoint: '' };
	refuseNext = '不接受 IP 地址,请填域名';
	localStorage.setItem('dsh-doc-reader:settings', JSON.stringify({ translateEngine: 'google', translateGoogleEndpoint: 'https://8.8.8.8' }));
	await act(async () => { root.render(React.createElement(Panel, { key: 'ep-zombie2' })); });
	await act(async () => { await sleep(120); });
	check('zombie (review P2): a refused legacy endpoint is reported in the status line with the reason, and parked again', posts().join('|') === 'https://8.8.8.8' && /panel\.endpointMigrateRefused: 不接受 IP 地址/.test(rootEl.querySelector('.dr-status')?.textContent ?? '') && localStorage.getItem('dsh-doc-reader:legacy-translate-endpoint') === JSON.stringify('https://8.8.8.8'), `${JSON.stringify(posts())} / ${rootEl.querySelector('.dr-status')?.textContent} / ${localStorage.getItem('dsh-doc-reader:legacy-translate-endpoint')}`);
	refuseNext = '不接受 IP 地址,请填域名'; // ⚙ asks once more so the reason is shown next to the field
	await openSettings();
	await act(async () => { await sleep(60); });
	check('zombie (review P2): ⚙ shows the refused value with the reason and consumes it', posts().length === 2 && overlayInput()?.value === 'https://8.8.8.8' && /不接受 IP 地址/.test(overlayDialog().textContent) && localStorage.getItem('dsh-doc-reader:legacy-translate-endpoint') === null, `${JSON.stringify(posts())} / ${overlayInput()?.value} / ${localStorage.getItem('dsh-doc-reader:legacy-translate-endpoint')}`);
	await act(async () => { [...overlayDialog().querySelectorAll('button')].find((b) => b.textContent === 'panel.cancel').dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
	await act(async () => { root.render(React.createElement('div')); });
	cfgPosts.length = 0;
	await act(async () => { root.render(React.createElement(Panel, { key: 'ep-zombie3' })); });
	await act(async () => { await sleep(100); });
	check('zombie (review P2): ... a later panel open posts nothing — the hand-over was one-shot', posts().length === 0, JSON.stringify(posts()));
	// scene cleanup
	routeHandlers.delete('/config');
	routeHandlers.delete('/translate');
	files.delete('/tmp/tr-ep.md');
	await act(async () => { root.render(React.createElement('div')); });
	if (settingsBefore === null) localStorage.removeItem('dsh-doc-reader:settings'); else localStorage.setItem('dsh-doc-reader:settings', settingsBefore);
	localStorage.removeItem('dsh-doc-reader:session');
	for (const k of Object.keys(localStorage)) if (k.startsWith('dsh-doc-reader:draft:')) localStorage.removeItem(k);
}

// ---------- v1.0.90: editing commands, find & replace, front matter / footnotes / highlight, 409 → conflict bar ----------
{
	// shared scene helpers (this block only)
	const settingsBefore = localStorage.getItem('dsh-doc-reader:settings');
	const realRenderBefore = globalThis.__DR_REAL_RENDER__;
	const setVal = Object.getOwnPropertyDescriptor(dom.window.HTMLTextAreaElement.prototype, 'value').set;
	const setInput = (el, value) => act(async () => { const setter = Object.getOwnPropertyDescriptor((el.tagName === 'TEXTAREA' ? dom.window.HTMLTextAreaElement.prototype : dom.window.HTMLInputElement.prototype), 'value').set; setter.call(el, value); el.dispatchEvent(new dom.window.Event('input', { bubbles: true })); });
	const KEY = (k, opts = {}) => new dom.window.KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...opts });
	const fire = async (el, ev) => { await act(async () => { el.dispatchEvent(ev); }); await act(async () => { await sleep(25); }); return ev.defaultPrevented; };
	const clickEl = (el, opts = {}) => act(async () => { el.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true, cancelable: true, ...opts })); });
	const clickBtn = (el) => act(async () => { el.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
	const cleanSession = () => {
		localStorage.removeItem('dsh-doc-reader:session');
		for (const k of Object.keys(localStorage)) if (k.startsWith('dsh-doc-reader:draft:')) localStorage.removeItem(k);
	};
	const remount = async (key) => { await act(async () => { root.render(React.createElement(Panel, { key })); }); };
	const enterEdit = async () => { await clickBtn(btnByTitle('panel.editDocument')); await act(async () => { await sleep(40); }); };
	const leaveEdit = async () => {
		dom.window.confirm = () => true; // discard what the scene typed
		const x = btnByTitle('panel.exitEdit');
		if (x) await clickBtn(x);
		await act(async () => { await sleep(30); });
	};
	/** stage /tmp/qw.md with `body`, open it in the reading view and enter edit mode (WYSIWYG on/off) */
	const scene = async (body, ww) => {
		files.set('/tmp/qw.md', { status: 200, body });
		localStorage.setItem('dsh-doc-reader:settings', JSON.stringify({ mdWysiwyg: ww }));
		cleanSession();
		await remount('qw-' + Math.random());
		await typeIntoPath('/tmp/qw.md');
		await act(async () => { await sleep(80); });
		await enterEdit();
	};
	const blocks = () => [...rootEl.querySelectorAll('.dr-ww-block')].filter((b) => !b.classList.contains('dr-ww-empty'));
	const rowText = (b) => (b.querySelector('textarea') ? `[${b.querySelector('textarea').value}]` : b.textContent.trim());
	const rows = () => blocks().map(rowText).join('|');
	const area = () => rootEl.querySelector('.dr-ww-edit');
	const src = () => rootEl.querySelector('.dr-editor');
	const clickRow = async (text) => { const b = blocks().find((x) => x.textContent.trim() === text); if (b) await clickEl(b); await act(async () => { await sleep(25); }); return b; };
	const typeIn = async (el, text) => { await setInput(el, text); await act(async () => { await sleep(25); }); };
	let saved = null;
	let saveHandler = null;
	routeHandlers.set('/save', async (url, opts) => { if (opts.method !== 'POST') return null; saved = JSON.parse(opts.body); return saveHandler ? saveHandler(saved, opts) : respond(200, JSON.stringify({ ok: true })); }); // v1.0.129: the handler sees the fetch options (its signal, for the timeout test)
	const saveNow = async () => { saved = null; await clickBtn(btnByTitle('panel.save')); await act(async () => { await sleep(50); }); return saved?.content; };
	const title = () => rootEl.querySelector('.dr-rename-name')?.textContent;
	const count = () => rootEl.querySelector('.dr-viewbar .dr-count')?.textContent;

	// ---------- A. the WYSIWYG editor and readable line length are the defaults ----------
	localStorage.removeItem('dsh-doc-reader:settings');
	cleanSession();
	await remount('qw-default');
	await openFile('/tmp/qw.md', 'hello 你好 world');
	await enterEdit();
	check('qw-default: a fresh install edits in the WYSIWYG editor', !src() && !!rootEl.querySelector('article.dr-ww'), JSON.stringify([rootEl.querySelectorAll('.dr-ww-block').length, !!src()]));
	check('qw-default: readable line length is on', rootEl.querySelector('article.dr-md')?.getAttribute('data-dr-readable') === '1');
	await act(async () => { await sleep(380); }); // the count waits for a typing pause
	const wordsEl = rootEl.querySelector('[data-doc-reader-words]');
	check('qw-default: the word count shows while editing', !!wordsEl && wordsEl.getAttribute('title') === 'panel.wordCountTitle', wordsEl?.outerHTML);
	check('qw-default: … in the status bar, centered on the version\'s line (v1.0.118) — the toolbar has no count any more', !!wordsEl?.closest('.dr-status') && wordsEl.classList.contains('dr-status-words') && !rootEl.querySelector('.dr-viewbar [data-doc-reader-words]'), wordsEl?.outerHTML);
	check('qw-default: font size buttons stay available while editing', !!btnByTitle('panel.fontBigger') && !btnByTitle('panel.fontReset'));
	await leaveEdit();

	// ---------- B. inline formats: ⌘B / ⌘I / ⌘E / ⌘⇧X / ⌘⇧H / ⌘K and the selection bar ----------
	await scene('seed', true);
	await clickRow('seed');
	const fmtCase = async (label, key, opts, expect) => {
		await typeIn(area(), 'some words');
		area().setSelectionRange(5, 10); // "words"
		const prevented = await fire(area(), KEY(key, opts));
		check(`qw-fmt: ${label} → ${expect}`, prevented && area().value === expect, JSON.stringify([prevented, area()?.value]));
	};
	await fmtCase('⌘B', 'b', { metaKey: true }, 'some **words**');
	check('qw-fmt: the selection stays on the formatted text', area().selectionStart === 7 && area().selectionEnd === 12, `sel ${area().selectionStart}-${area().selectionEnd}`);
	await fire(area(), KEY('b', { metaKey: true }));
	check('qw-fmt: ⌘B on marked text unwraps', area().value === 'some words', area().value);
	await fmtCase('⌘⇧B (the original gesture)', 'B', { metaKey: true, shiftKey: true }, 'some **words**');
	await fmtCase('⌘I', 'i', { metaKey: true }, 'some *words*');
	await fmtCase('⌘E with a selection', 'e', { metaKey: true }, 'some `words`');
	await fmtCase('⌘⇧X', 'x', { metaKey: true, shiftKey: true }, 'some ~~words~~');
	await fmtCase('⌘⇧H', 'h', { metaKey: true, shiftKey: true }, 'some ==words==');
	await fmtCase('⌘K', 'k', { metaKey: true }, 'some [words]()');
	check('qw-fmt: ⌘K selects the URL slot', area().selectionStart === 13 && area().selectionEnd === 13, `sel ${area().selectionStart}`);
	area().setSelectionRange(5, 15); // the whole [words]()
	await fire(area(), KEY('k', { metaKey: true }));
	check('qw-fmt: ⌘K on the whole link strips it', area().value === 'some words', area().value);
	await typeIn(area(), 'a **bold** b'); area().setSelectionRange(4, 8); // "bold": the text inside the markers
	await fire(area(), KEY('i', { metaKey: true }));
	check('qw-fmt: ⌘I on a bold run adds italics and keeps the bold', area().value === 'a ***bold*** b', area().value);
	await typeIn(area(), 'x'); area().setSelectionRange(1, 1);
	await fire(area(), KEY('b', { metaKey: true }));
	check('qw-fmt: ⌘B on a bare caret inserts the placeholder, selected', area().value === 'x**粗体**' && area().selectionStart === 3 && area().selectionEnd === 5, JSON.stringify([area().value, area().selectionStart, area().selectionEnd]));
	// the selection bar's six format buttons run in the focused editor
	await typeIn(area(), 'some words'); area().setSelectionRange(5, 10); area().focus();
	await act(async () => { document.dispatchEvent(new dom.window.Event('selectionchange')); });
	await act(async () => { await sleep(240); });
	const sbar = () => rootEl.querySelector('[data-doc-reader-selbar]');
	check('qw-fmt: the selection bar offers six format buttons while editing', sbar()?.querySelectorAll('[data-selbar-action^="fmt-"]').length === 6, sbar()?.outerHTML?.slice(0, 200));
	await clickBtn(sbar().querySelector('[data-selbar-action="fmt-bold"]'));
	await act(async () => { await sleep(40); });
	check('qw-fmt: selection-bar Bold wraps the selection', area()?.value === 'some **words**', area()?.value);
	await clickBtn(sbar()?.querySelector('[data-selbar-action="fmt-italic"]'));
	await act(async () => { await sleep(40); });
	check('qw-fmt: selection-bar Italic wraps the (still selected) text', area()?.value === 'some ***words***', area()?.value);
	await leaveEdit();
	// formats never apply inside a code block
	await scene('```\ncode here\n```\n\nafter', true);
	await clickEl(blocks()[0]); // the fence block
	await act(async () => { await sleep(25); });
	area()?.setSelectionRange(5, 9);
	const preventedInCode = await fire(area(), KEY('b', { metaKey: true }));
	check('qw-fmt: ⌘B inside a code block does nothing', !preventedInCode && area().value === '```\ncode here\n```\n', JSON.stringify(area()?.value));
	await leaveEdit();

	// ---------- C. headings (⌘1–⌘6, ⌘0) and the blockquote toggle (⌘⇧.) ----------
	await scene('title text', true);
	await clickRow('title text');
	area().setSelectionRange(5, 5); // "tit|le"
	await fire(area(), KEY('2', { metaKey: true }));
	check('qw-head: ⌘2 turns the line into a level-2 heading', area()?.value === '## title text' && area().selectionStart === 8, JSON.stringify([area()?.value, area()?.selectionStart]));
	await fire(area(), KEY('4', { metaKey: true }));
	check('qw-head: ⌘4 changes the level in place', area().value === '#### title text' && area().selectionStart === 10, JSON.stringify([area()?.value, area()?.selectionStart]));
	await fire(area(), KEY('0', { metaKey: true }));
	check('qw-head: ⌘0 takes the heading off', area().value === 'title text' && area().selectionStart === 5, JSON.stringify([area()?.value, area()?.selectionStart]));
	await fire(area(), KEY('.', { metaKey: true, shiftKey: true }));
	check('qw-quote: ⌘⇧. quotes the line', area()?.value === '> title text', area()?.value);
	await fire(area(), KEY('.', { metaKey: true, shiftKey: true }));
	check('qw-quote: ⌘⇧. again unquotes it', area().value === 'title text', area().value);
	check('qw-head: the round trip leaves nothing to save (the draft equals the file)', btnByTitle('panel.save')?.disabled === true);
	await leaveEdit();
	// a list item keeps its marker
	await scene('1. one\n2. two', true);
	const items = () => [...rootEl.querySelectorAll('li[data-ww-unit]')];
	await clickEl(items()[1]);
	await act(async () => { await sleep(25); });
	await fire(area(), KEY('2', { metaKey: true }));
	check('qw-head: ⌘2 inside a list item does nothing', area().value === 'two', area().value);
	await leaveEdit();

	// ---------- D. line operations: ⌥↑ / ⌥↓ / ⌘⇧K / ⇧⌘D ----------
	await scene('a\n\nb\n\nc', true);
	await clickRow('b');
	await fire(area(), KEY('ArrowUp', { altKey: true }));
	check('qw-line: ⌥↑ moves the paragraph line over the one above', rows() === '[b]|a|c', rows());
	await clickRow('a');
	await fire(area(), KEY('ArrowDown', { altKey: true }));
	check('qw-line: ⌥↓ moves it back down', rows() === 'b|c|[a]', rows());
	await fire(area(), KEY('d', { metaKey: true, shiftKey: true }));
	check('qw-line: ⇧⌘D duplicates the line below, caret on the copy', rows() === 'b|c|a|[a]', rows());
	await fire(area(), KEY('k', { metaKey: true, shiftKey: true }));
	check('qw-line: ⌘⇧K deletes the line', rows() === 'b|c|[a]', rows());
	check('qw-line: ⌘⇧K takes the line with its own line break — the blank lines around it stay', (await saveNow()) === 'b\n\nc\n\na');
	await fire(area(), KEY('z', { metaKey: true }));
	check('qw-line: ⌘Z restores the copy (each command is one undo step)', rows() === 'b|c|a|[a]', rows());
	await fire(area(), KEY('z', { metaKey: true }));
	check('qw-line: a second ⌘Z undoes the duplicate alone', rows() === 'b|c|[a]', rows());
	await leaveEdit();
	// list items move too, and the numbering follows
	await scene('1. one\n2. two\n3. three', true);
	await clickEl(items()[2]);
	await act(async () => { await sleep(25); });
	await fire(area(), KEY('ArrowUp', { altKey: true }));
	check('qw-line: ⌥↑ moves a list item up and renumbers', (await saveNow()) === '1. one\n2. three\n3. two');
	await fire(area(), KEY('k', { metaKey: true, shiftKey: true }));
	check('qw-line: ⌘⇧K deletes the item line and the list renumbers', (await saveNow()) === '1. one\n2. two');
	// found by tools/v1090-fuzz.mjs: a paragraph line moved across a blank line, and a loose item's copy
	await scene('a\n\nb\n\nc', true);
		await clickRow('c');
		await fire(area(), KEY('ArrowUp', { altKey: true }));
		check('qw-line: ⌥↑ across a blank line keeps the paragraphs apart', (await saveNow()) === 'a\n\nc\n\nb');
		await fire(area(), KEY('ArrowDown', { altKey: true }));
		check('qw-line: ⌥↓ across a blank line keeps them apart too', (await saveNow()) === 'a\n\nb\n\nc');
		await leaveEdit();
		await scene('1. one\n\n2. two', true);
		await clickEl(items()[0]);
		await act(async () => { await sleep(25); });
		await fire(area(), KEY('d', { metaKey: true, shiftKey: true }));
		check('qw-line: ⇧⌘D on a loose item puts the copy right below it', (await saveNow()) === '1. one\n2. one\n\n3. two');
		await scene('1. one\n    wrapped text\n3. three', true); // "wrapped text" is a continuation line of the first item
		await clickEl(items()[0]);
		await act(async () => { await sleep(25); });
		await fire(area(), KEY('k', { metaKey: true, shiftKey: true }));
		check('qw-line: ⌘⇧K on the marker line of a multi-line item removes the item with its continuation lines', (await saveNow()) === '3. three'); // one item left: it renders as 3., so its source number stays 3
	await leaveEdit();

	// ---------- E. table cells: Tab / ⇧Tab walk them, ⌘⏎ adds a row ----------
	const TABLE = '| a | b |\n|---|---|\n| 1 | 2 |';
	await scene(TABLE, true);
	await clickEl(blocks()[0]); // the one block is the table
	await act(async () => { await sleep(25); });
	check('qw-table: the table is one block', area()?.value === TABLE, JSON.stringify(area()?.value));
	area().setSelectionRange(2, 2);
	await fire(area(), KEY('Tab'));
	check('qw-table: Tab selects the next cell', area().selectionStart === 6 && area().selectionEnd === 7, `sel ${area().selectionStart}-${area().selectionEnd}`);
	await fire(area(), KEY('Tab'));
	check('qw-table: Tab crosses into the next row', area().selectionStart === 22 && area().selectionEnd === 23, `sel ${area().selectionStart}-${area().selectionEnd}`);
	await fire(area(), KEY('Tab'));
	await fire(area(), KEY('Tab'));
	check('qw-table: Tab past the last cell appends a row', area().value === TABLE + '\n|  |  |' && area().selectionStart === 32, JSON.stringify([area().value, area().selectionStart]));
	await fire(area(), KEY('Tab', { shiftKey: true }));
	check('qw-table: ⇧Tab steps back one cell', area().selectionStart === 26 && area().selectionEnd === 27, `sel ${area().selectionStart}-${area().selectionEnd}`);
	await fire(area(), KEY('Enter', { metaKey: true }));
	check('qw-table: ⌘⏎ inserts a row under the caret row', area().value === '| a | b |\n|---|---|\n| 1 | 2 |\n|  |  |\n|  |  |', JSON.stringify(area().value));
	await leaveEdit();

	// ---------- F. a typed opening fence closes itself ----------
	await scene('', true);
	check('qw-fence: an empty document opens on its first line', !!area() && area().value === '');
	await act(async () => { setVal.call(area(), '```'); area().setSelectionRange(3, 3); area().dispatchEvent(new dom.window.Event('input', { bubbles: true })); });
	await act(async () => { await sleep(30); });
	check('qw-fence: typing ``` adds the closing fence', area()?.value === '```\n\n```' && area().selectionStart === 3, JSON.stringify([area()?.value, area()?.selectionStart]));
	await act(async () => { setVal.call(area(), '```\n\n``'); area().setSelectionRange(7, 7); area().dispatchEvent(new dom.window.Event('input', { bubbles: true })); });
	await act(async () => { await sleep(30); });
	check('qw-fence: deleting from the closing fence is left alone', area().value === '```\n\n``', area().value);
	await leaveEdit();

	// ---------- G. links: a URL pasted over a selection, ⌘-click follows, a plain click places the caret ----------
	const pasteUrl = async (el, url) => {
		const ev = new dom.window.Event('paste', { bubbles: true, cancelable: true });
		ev.clipboardData = { getData: (type) => (type === 'text/plain' ? url : ''), items: [] };
		await act(async () => { el.dispatchEvent(ev); });
		await act(async () => { await sleep(30); });
	};
	await scene('some words', true);
	await clickRow('some words');
	area().setSelectionRange(5, 10);
	await pasteUrl(area(), 'https://example.com/page');
	check('qw-link: a URL pasted over a selection makes a link', area()?.value === 'some [words](https://example.com/page)' && area().selectionStart === 13, JSON.stringify([area()?.value, area()?.selectionStart]));
	await leaveEdit();
	files.set('/tmp/qw-other.md', { status: 200, body: '# Other side' });
	globalThis.__DR_REAL_RENDER__ = true; // idle rows need the real renderer to hold a real <a>
	await scene('see [other](qw-other.md) here\n\nsecond para', true);
	const link = rootEl.querySelector('.dr-ww-block a[href="qw-other.md"]');
	check('qw-link: the idle row renders the link', !!link);
	if (link) {
		await clickEl(link); // a plain click: no navigation, the row takes the caret
		await act(async () => { await sleep(30); });
		check('qw-link: a plain click on a link only places the caret', title() === 'qw.md' && !!area(), title());
		await leaveEdit();
		await enterEdit();
		const link2 = rootEl.querySelector('.dr-ww-block a[href="qw-other.md"]');
		if (link2) await clickEl(link2, { metaKey: true });
		await act(async () => { await sleep(140); });
		check('qw-link: ⌘-click opens the linked note', title() === 'qw-other.md', title());
	}
		globalThis.__DR_REAL_RENDER__ = false;

	// ---------- H. find & replace, match case ----------
	await scene('foo bar foo\n\nsecond foo', true);
	await setSearch('foo');
	await pressEnter();
	check('qw-replace: matches are counted', count() === '1/3', count());
	check('qw-replace: the replace toggle is there, the row is closed', !!rootEl.querySelector('[data-doc-reader-search-replace]') && !rootEl.querySelector('[data-doc-reader-replace-input]'));
	await clickBtn(rootEl.querySelector('[data-doc-reader-search-replace]'));
	await act(async () => { await sleep(20); });
	const rbox = () => rootEl.querySelector('[data-doc-reader-replace-input]');
	check('qw-replace: the toggle opens the replace row', !!rbox() && !!btnByTitle('panel.replaceOne') && !!btnByTitle('panel.replaceAll'));
	await setInput(rbox(), 'X');
	await clickBtn(btnByTitle('panel.replaceAll'));
	await act(async () => { await sleep(80); });
	check('qw-replace: replace all rewrites the whole draft', (await saveNow()) === 'X bar X\n\nsecond X');
	check('qw-replace: no match is left', count() === '0/0', count());
	await leaveEdit();
	await scene('foo a foo b foo', true);
	await setSearch('foo');
	await pressEnter();
	await clickBtn(rootEl.querySelector('[data-doc-reader-search-replace]'));
	await act(async () => { await sleep(20); });
	await setInput(rbox(), 'XX');
	await clickBtn(btnByTitle('panel.replaceOne'));
	await act(async () => { await sleep(80); });
	check('qw-replace: Replace does one match', (await saveNow()) === 'XX a foo b foo');
	check('qw-replace: the next match is selected afterwards', count() === '1/2' && area() && area().selectionEnd - area().selectionStart === 3 && area().value.slice(area().selectionStart, area().selectionEnd) === 'foo', JSON.stringify([count(), area()?.selectionStart, area()?.selectionEnd, area()?.value]));
	await leaveEdit();
	await scene('Foo foo FOO', true);
	await setSearch('foo');
	await pressEnter();
	check('qw-case: case-insensitive by default', count() === '1/3', count());
	await clickBtn(rootEl.querySelector('[data-doc-reader-search-case]'));
	await act(async () => { await sleep(60); });
	check('qw-case: Aa narrows the running search', count() === '1/1' && rootEl.querySelector('[data-doc-reader-search-case]')?.getAttribute('data-doc-reader-search-case') === '1', count());
	await clickBtn(rootEl.querySelector('[data-doc-reader-search-case]'));
	await act(async () => { await sleep(60); });
	check('qw-case: Aa off is back to all three', count() === '1/3', count());
	await leaveEdit();

	// ---------- I. ⌘F focuses the search box, ⌘E toggles edit/reading ----------
	await scene('some text', true);
	await act(async () => { window.dispatchEvent(KEY('f', { metaKey: true })); });
	check('qw-hotkey: ⌘F focuses the search box', document.activeElement === searchInput(), document.activeElement?.className);
	await act(async () => { window.dispatchEvent(KEY('f', { metaKey: true, altKey: true })); });
	check('qw-hotkey: ⌘⌥F opens the replace row', !!rootEl.querySelector('[data-doc-reader-replace-input]'));
	dom.window.confirm = () => true;
	await act(async () => { window.dispatchEvent(KEY('e', { metaKey: true })); });
	await act(async () => { await sleep(40); });
	check('qw-hotkey: ⌘E leaves edit mode', !area() && !!btnByTitle('panel.editDocument'));
	await act(async () => { window.dispatchEvent(KEY('e', { metaKey: true })); });
	await act(async () => { await sleep(40); });
	check('qw-hotkey: ⌘E enters edit mode again', !!rootEl.querySelector('article.dr-ww'));
	await leaveEdit();

	// ---------- J. the source editor: Tab never leaves it, the same commands work ----------
	await scene('abc', false);
	check('qw-source: the setting off gives the source editor', !!src() && !rootEl.querySelector('.dr-ww-block'));
	src().focus();
	src().setSelectionRange(1, 1);
	let preventedTab = await fire(src(), KEY('Tab'));
	check('qw-source: Tab indents two spaces and is consumed', preventedTab && src().value === 'a  bc' && src().selectionStart === 3, JSON.stringify([preventedTab, src().value, src().selectionStart]));
	await setInput(src(), '    - item\n- next');
	src().setSelectionRange(8, 8);
	await fire(src(), KEY('Tab', { shiftKey: true }));
	check('qw-source: ⇧Tab outdents a list line', src().value === '- item\n- next' && src().selectionStart === 4, JSON.stringify([src().value, src().selectionStart]));
	await setInput(src(), '- a\n- b');
	src().setSelectionRange(4, 4);
	await fire(src(), KEY('Tab'));
	check('qw-source: Tab indents a list line one level', src().value === '- a\n    - b' && src().selectionStart === 8, JSON.stringify([src().value, src().selectionStart]));
	await setInput(src(), 'abc');
	src().setSelectionRange(1, 1);
	await fire(src(), KEY('Tab', { shiftKey: true }));
	check('qw-source: ⇧Tab with nothing to outdent still keeps Tab in the editor', document.activeElement === src(), document.activeElement?.className);
	await setInput(src(), 'some words');
	src().setSelectionRange(5, 10);
	await fire(src(), KEY('b', { metaKey: true }));
	check('qw-source: ⌘B wraps and keeps the selection', src().value === 'some **words**' && src().selectionStart === 7 && src().selectionEnd === 12, JSON.stringify([src().value, src().selectionStart, src().selectionEnd]));
	await setInput(src(), 'title text');
	src().setSelectionRange(3, 3);
	await fire(src(), KEY('2', { metaKey: true }));
	check('qw-source: ⌘2 heads the line', src().value === '## title text' && src().selectionStart === 6, JSON.stringify([src().value, src().selectionStart]));
	await setInput(src(), 'a\nb\nc');
	src().setSelectionRange(2, 2);
	await fire(src(), KEY('ArrowDown', { altKey: true }));
	check('qw-source: ⌥↓ moves the line', src().value === 'a\nc\nb', src().value);
	await fire(src(), KEY('k', { metaKey: true, shiftKey: true }));
	check('qw-source: ⌘⇧K deletes the line', src().value === 'a\nc', src().value);
	await setInput(src(), '');
	await setInput(src(), '```');
	check('qw-source: a typed fence closes itself', src().value === '```\n\n```' && src().selectionStart === 3, JSON.stringify([src().value, src().selectionStart]));
	await setInput(src(), 'see here');
	src().setSelectionRange(4, 8);
	await fire(src(), KEY('k', { metaKey: true }));
	check('qw-source: ⌘K makes a link skeleton with the URL slot selected', src().value === 'see [here]()' && src().selectionStart === 11, JSON.stringify([src().value, src().selectionStart]));
	await setInput(src(), 'see here');
	src().setSelectionRange(4, 8);
	await pasteUrl(src(), 'https://example.com');
	check('qw-source: a URL pasted over a selection makes a link', src().value === 'see [here](https://example.com)', src().value);
	await setInput(src(), TABLE);
	src().setSelectionRange(2, 2);
	await fire(src(), KEY('Tab'));
	check('qw-source: Tab walks table cells', src().selectionStart === 6 && src().selectionEnd === 7, `sel ${src().selectionStart}-${src().selectionEnd}`);
	await setInput(src(), 'foo a foo');
	await setSearch('foo');
	await pressEnter();
	await clickBtn(rootEl.querySelector('[data-doc-reader-search-replace]'));
	await act(async () => { await sleep(20); });
	await setInput(rbox(), 'Y');
	await clickBtn(btnByTitle('panel.replaceAll'));
	await act(async () => { await sleep(60); });
	check('qw-source: replace all rewrites the source draft', (await saveNow()) === 'Y a Y');

	// ---------- K. a save that finds the disk changed raises the conflict bar, the baseline stays ----------
	await scene('version one', false);
	await setInput(src(), 'version two');
	files.set('/tmp/qw.md', { status: 200, body: 'someone else' }); // changed behind the editor's back, change event missed
	const posts = [];
	saveHandler = (body) => {
		posts.push(body);
		const disk = files.get('/tmp/qw.md')?.body;
		return (disk !== body.baseContent && disk !== body.content) ? respond(409, JSON.stringify({ error: 'file changed on disk — reopen it first' })) : respond(200, JSON.stringify({ ok: true }));
	};
	await clickBtn(btnByTitle('panel.save'));
	await act(async () => { await sleep(80); });
	check('qw-409: the conflict bar appears', !!rootEl.querySelector('.dr-external'));
	check('qw-409: the status says why', rootEl.querySelector('.dr-status')?.textContent.includes('panel.saveConflict'), rootEl.querySelector('.dr-status')?.textContent);
	check('qw-409: the draft is untouched and still open', src()?.value === 'version two');
	await clickBtn(btnByTitle('panel.save'));
	await act(async () => { await sleep(80); });
	check('qw-409: the baseline was not swapped — the next save still carries the original', posts.length === 2 && posts[0].baseContent === 'version one' && posts[1].baseContent === 'version one', JSON.stringify(posts.map((p) => p.baseContent)));
	const reload = [...rootEl.querySelectorAll('.dr-external button')].find((b) => b.textContent.includes('panel.reloadNow'));
	await clickBtn(reload);
	await act(async () => { await sleep(100); });
	check('qw-409: "reload" shows the disk version and drops the bar', rootEl.querySelector('article.dr-md')?.textContent.includes('someone else') && !rootEl.querySelector('.dr-external'));
	saveHandler = null;
	await act(async () => { root.render(React.createElement('div')); });

	// ---------- L. front matter, footnotes and ==highlight== (the real markdown-it pipeline) ----------
	globalThis.__DR_REAL_RENDER__ = true;
	localStorage.setItem('dsh-doc-reader:settings', JSON.stringify({ mdWysiwyg: false }));
	cleanSession();
	await remount('qw-render');
	const SAVED_NOTE = '---\nsource: chat-answer\nsaved: 2026-11-27T00:00:00.000Z\ntitle: "My note"\n---\n\n# Title\n\nbody';
	await openFile('/tmp/qw-fm.md', SAVED_NOTE);
	let art = rootEl.querySelector('article.dr-md');
	check('qw-render: a saved note no longer opens with a fake heading', !art.querySelector('h2') && !art.querySelector('hr'), art.innerHTML.slice(0, 160));
	const fm = art.querySelector('details.dr-frontmatter');
	check('qw-render: front matter is one collapsible block', !!fm && fm.querySelector('summary')?.textContent === 'panel.frontMatter · 3' && art.querySelectorAll('.dr-fm-key').length === 3, fm?.outerHTML?.slice(0, 200));
	const titles = [...rootEl.querySelectorAll('aside button')].map((b) => b.getAttribute('title'));
	check('qw-render: the outline holds the heading only', titles.includes('Title') && !titles.some((x) => (x ?? '').includes('source')), JSON.stringify(titles));
	await openFile('/tmp/qw-fn.md', 'Text[^1] here, and[^note] there.\n\n[^1]: the first note\n[^note]: the named note');
	art = rootEl.querySelector('article.dr-md');
	const refs = [...art.querySelectorAll('sup.dr-fn-ref')];
	check('qw-render: footnote references are numbered superscripts', refs.map((r) => r.textContent).join(',') === '1,2', refs.map((r) => r.textContent).join(','));
	check('qw-render: footnote definitions show their text and link back', art.querySelectorAll('.dr-fn-def').length === 2 && art.textContent.includes('the first note') && art.textContent.includes('the named note') && !art.querySelector('a[href="note"]'), art.innerHTML);
	await openFile('/tmp/qw-hl.md', 'a ==b== c\n\nx == y\n\na==b==c\n\n**bold ==in== bold**\n\n`==code==`');
	art = rootEl.querySelector('article.dr-md');
	check('qw-render: ==highlight== renders as <mark> for real highlights only', [...art.querySelectorAll('mark')].map((m) => m.textContent).join('|') === 'b|in', [...art.querySelectorAll('mark')].map((m) => m.textContent).join('|'));
	check('qw-render: `==` that is no highlight stays literal', art.textContent.includes('x == y') && art.textContent.includes('a==b==c') && art.textContent.includes('==code=='));
	// in the WYSIWYG editor the front matter block is one static line; a `---` rule mid-document is not front matter
	localStorage.setItem('dsh-doc-reader:settings', JSON.stringify({ mdWysiwyg: true }));
	cleanSession();
	await remount('qw-render-ww');
	await openFile('/tmp/qw-fm.md', SAVED_NOTE);
	await enterEdit();
	check('qw-render: WYSIWYG shows the front matter block as one static line', !!rootEl.querySelector('.dr-frontmatter-static') && !rootEl.querySelector('.dr-ww-block h2'));
	await leaveEdit();
	await openFile('/tmp/qw-hr.md', '# Top\n\n---\n\nafter the rule');
	await enterEdit();
	check('qw-render: a `---` rule in the middle of a document is a rule', !rootEl.querySelector('.dr-frontmatter-static') && !!rootEl.querySelector('.dr-ww-block hr'));
	await leaveEdit();
	globalThis.__DR_REAL_RENDER__ = realRenderBefore;

	// ---------- M. settings: both new defaults are switches in the form ----------
	localStorage.removeItem('dsh-doc-reader:settings');
	cleanSession();
	await remount('qw-settings');
	await clickBtn(btnByTitle('panel.settings'));
	await act(async () => { await sleep(40); });
	const form = () => rootEl.querySelector('[data-doc-reader-settings-form]');
	const rowInput = (label) => [...form().querySelectorAll('div')].find((d) => d.textContent.trim().startsWith(label) && d.querySelector('input'))?.querySelector('input');
	check('qw-settings: WYSIWYG is on by default', rowInput('panel.setMdWysiwyg')?.checked === true);
	check('qw-settings: readable line length is a switch, on by default', form().querySelector('[data-doc-reader-readable]')?.checked === true);
	await clickBtn([...rootEl.querySelectorAll('button')].find((b) => b.textContent === 'panel.cancel'));
	await act(async () => { await sleep(30); });

	// ---------- N. a click on a row with inline markup lands on the clicked character ----------
	// jsdom has no hit-testing: caretRangeFromPoint is answered from a queue of Ranges that point
	// INTO the rendered row — what Chromium reports for a real click.
	{
		globalThis.__DR_REAL_RENDER__ = true; // the row must hold a real <strong>
		localStorage.setItem('dsh-doc-reader:settings', JSON.stringify({ mdWysiwyg: true }));
		cleanSession();
		await remount('qw-caret');
		await openFile('/tmp/qw-caret.md', 'a **bold** tail\n\nsecond row\n\nthird');
		await enterEdit();
		const textNode = (root, text) => { const w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT); for (let n = w.nextNode(); n; n = w.nextNode()) if (n.nodeValue === text) return n; return null; };
		const rangeAt = (node, offset) => { const r = document.createRange(); r.setStart(node, offset); return r; };
		const queue = [];
		dom.window.document.caretRangeFromPoint = () => queue.shift() ?? null;
		/** click the first row with the given hit-test answer; the row is idle again before each click */
		const clickFirst = async (makeRange) => {
			const third = blocks().find((b) => b.textContent.trim() === 'third');
			if (rootEl.querySelector('.dr-ww-edit') && third) { await clickEl(third); await act(async () => { await sleep(25); }); } // park the caret elsewhere
			const row = blocks()[0];
			const range = makeRange(row);
			if (!range) return null;
			queue.length = 0;
			queue.push(range);
			await clickEl(row);
			await act(async () => { await sleep(30); });
			return area();
		};
		const first = blocks()[0];
		check('qw-caret: the row renders the bold word as <strong>', !!first.querySelector('strong') && first.querySelector('strong').textContent === 'bold', first.innerHTML);
		let a1 = await clickFirst((row) => rangeAt(textNode(row, 'bold'), 4)); // right after "bold"
		check('qw-caret: a click right after a bold word lands after the closing markers', a1?.value === 'a **bold** tail' && a1.selectionStart === 10, `caret ${a1?.selectionStart} in ${JSON.stringify(a1?.value)}`);
		a1 = await clickFirst((row) => rangeAt(textNode(row, ' tail'), 1)); // on the "t" of "tail"
		check('qw-caret: a click on the first character after a bold word is exact', a1?.selectionStart === 11, `caret ${a1?.selectionStart}`);
		a1 = await clickFirst((row) => rangeAt(textNode(row, 'bold'), 1)); // between "b" and "o"
		check('qw-caret: a click inside a bold word is exact too', a1?.selectionStart === 5, `caret ${a1?.selectionStart}`);
		a1 = await clickFirst((row) => { const p = row.querySelector('p'); return rangeAt(p, p.childNodes.length); }); // the row's empty area
		check('qw-caret: a click in the empty area right of the text lands at the source line end', a1?.selectionStart === 15, `caret ${a1?.selectionStart}`);
		// a heading row carries the same offset (its `# ` is markup as well)
		await leaveEdit();
		await openFile('/tmp/qw-caret2.md', '# Title text\n\nbody');
		await enterEdit();
		const head = blocks()[0];
		const hn = textNode(head, 'Title text');
		queue.length = 0;
		queue.push(rangeAt(hn, 5));
		await clickEl(head);
		await act(async () => { await sleep(30); });
		check('qw-caret: a click inside a heading lands on the clicked character of the source', area()?.value === '# Title text\n' && area().selectionStart === 7, JSON.stringify([area()?.value, area()?.selectionStart]));
		// a rendered selection that starts inside a bold word is cut at the same mapped place
		await leaveEdit();
		await openFile('/tmp/qw-caret.md', 'a **bold** tail\n\nsecond row\n\nthird');
		await enterEdit();
		const sel = document.getSelection();
		const row = blocks()[0];
		const r = document.createRange();
		r.setStart(textNode(row, 'bold'), 2); // rendered: between "o" and "l"
		r.setEnd(textNode(row, ' tail'), 2); // rendered: before the "a" of "tail"
		sel.removeAllRanges();
		sel.addRange(r);
		await act(async () => { window.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Delete', bubbles: true, cancelable: true })); });
		await act(async () => { await sleep(40); });
		check('qw-caret: deleting a rendered selection inside a bold line cuts the mapped source range', (await saveNow()) === 'a **boail\n\nsecond row\n\nthird');
		globalThis.__DR_REAL_RENDER__ = false;
		delete dom.window.document.caretRangeFromPoint;
		files.delete('/tmp/qw-caret.md');
		files.delete('/tmp/qw-caret2.md');
		await leaveEdit();
	}

	// ---------- O. the two independent reviews of v1.0.90 (2026-11-28): their findings stay fixed ----------
	{
		// S1 (P0): the front matter rule must not shift the line numbers the list renumbering works with
		await scene('---\ntitle: t\n---\n\n1. real first\n\n```bash\n5. restore the database\n6. restart the service\n```\n', true);
		await clickEl(items()[0]);
		await act(async () => { await sleep(25); });
		area().setSelectionRange(area().value.length, area().value.length);
		await fire(area(), KEY('Enter'));
		const afterEnter = await saveNow();
		check('O-S1: Enter in a list below a front matter leaves the code block byte for byte', afterEnter.includes('```bash\n5. restore the database\n6. restart the service\n```'), JSON.stringify(afterEnter));
		check('O-S1: … and the list itself grows as usual', /^1\. real first\n2\. *$/m.test(afterEnter), JSON.stringify(afterEnter));
		await leaveEdit();

		// C20: ⌘Z after a format command puts the selection back on the formatted word
		await scene('some words', true);
		await clickRow('some words');
		area().setSelectionRange(5, 10);
		await fire(area(), KEY('b', { metaKey: true }));
		check('O-C20: ⌘B bolds the selection', area().value === 'some **words**', area().value);
		await fire(area(), KEY('z', { metaKey: true }));
		check('O-C20: ⌘Z restores the word and selects it again', area().value === 'some words' && area().selectionStart === 5 && area().selectionEnd === 10, JSON.stringify([area().value, area().selectionStart, area().selectionEnd]));

		// C23: ⌘E with a selection inside a code block does nothing (it used to leave edit mode)
		await scene('```\ncode here\n```', true);
		await clickEl(blocks()[0]);
		await act(async () => { await sleep(25); });
		area().setSelectionRange(1, 5);
		await fire(area(), KEY('e', { metaKey: true }));
		check('O-C23: ⌘E inside code keeps the editor open and the text as it is', !!rootEl.querySelector('article.dr-ww') && area()?.value === '```\ncode here\n```', JSON.stringify([!!rootEl.querySelector('article.dr-ww'), area()?.value]));

		// S6 / C2 / C12: fences
		await scene('```\n| a | b |\n|---|---|\n```', true);
		await clickEl(blocks()[0]);
		await act(async () => { await sleep(25); });
		area().setSelectionRange(4, 4); // start of the table-looking line inside the fence
		await fire(area(), KEY('Tab'));
		check('O-S6: Tab inside a fence that holds table-looking lines only indents', area().value === '```\n  | a | b |\n|---|---|\n```' && area().selectionStart === 6, JSON.stringify([area().value, area().selectionStart]));
		await leaveEdit();
		await scene('', true);
		await clickEl(rootEl.querySelector('.dr-ww-empty') || blocks()[0]);
		await act(async () => { await sleep(25); });
		for (const v of ['`', '``', '```']) await setInput(area(), v);
		check('O-C2: three backticks typed one by one close the fence', area().value === '```\n\n```', JSON.stringify(area().value));
		await leaveEdit();
		await scene('abc', true);
		await clickRow('abc');
		area().focus();
		area().setSelectionRange(0, 0);
		await act(async () => { setVal.call(area(), '```abc'); area().setSelectionRange(3, 3); area().dispatchEvent(new dom.window.Event('input', { bubbles: true })); }); // the whole fence arrives at once, the caret right behind it, text follows on the line
		check('O-C12: a fence pasted before text gets a closing fence of its own line', area().value === '```\n\n```\nabc', JSON.stringify(area().value));
		await leaveEdit();

		// C14 / C6: a click on a line with an entity lands on the clicked character
		globalThis.__DR_REAL_RENDER__ = true;
		await scene('x &amp; y\n\nsecond', true);
		{
			const textNode = (root, text) => { const w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT); for (let n = w.nextNode(); n; n = w.nextNode()) if (n.nodeValue === text) return n; return null; };
			const rangeAt = (node, offset) => { const r = document.createRange(); r.setStart(node, offset); return r; };
			const row = blocks()[0];
			const nodes = []; { const w = document.createTreeWalker(row, NodeFilter.SHOW_TEXT); for (let n = w.nextNode(); n; n = w.nextNode()) nodes.push(n); }
			const yNode = nodes.find((n) => n.nodeValue.includes('y'));
			if (!yNode) { check('O-C14: the row renders the decoded entity', false, row.innerHTML); }
			else {
				dom.window.document.caretRangeFromPoint = () => rangeAt(yNode, yNode.nodeValue.indexOf('y') + 1); // on the "y"
				await clickEl(row);
				await act(async () => { await sleep(30); });
				check('O-C14: a click on "y" in "x &amp; y" lands on the y (source offset 9)', area()?.value === 'x &amp; y' && area().selectionStart === 9, JSON.stringify([area()?.value, area().selectionStart]));
			}
			delete dom.window.document.caretRangeFromPoint;
		}
		globalThis.__DR_REAL_RENDER__ = false;
		await leaveEdit();

		// C7 / C8 / S5 / S8: the 409 flow — "keep mine" is a way out, "reload" asks first
		await scene('version one', false);
		await setInput(src(), 'version two');
		files.set('/tmp/qw.md', { status: 200, body: 'someone else' }); // changed behind the editor's back, change event missed
		const posts = [];
		saveHandler = (body) => {
			posts.push(body);
			const disk = files.get('/tmp/qw.md')?.body;
			return (disk !== body.baseContent && disk !== body.content) ? respond(409, JSON.stringify({ error: 'file changed on disk — reopen it first' })) : respond(200, JSON.stringify({ ok: true }));
		};
		await clickBtn(btnByTitle('panel.save'));
		await act(async () => { await sleep(80); });
		let asked = 0;
		const confirmBefore = dom.window.confirm;
		dom.window.confirm = () => { asked += 1; return false; };
		const reload = [...rootEl.querySelectorAll('.dr-external button')].find((b) => b.textContent.includes('panel.reloadNow'));
		await clickBtn(reload);
		await act(async () => { await sleep(80); });
		check('O-C8: "reload" asks before throwing a dirty draft away — refused: the draft stays', asked === 1 && src()?.value === 'version two' && !!rootEl.querySelector('.dr-external'), JSON.stringify([asked, src()?.value]));
		dom.window.confirm = () => { asked += 1; return true; };
		await clickBtn(rootEl.querySelector('[data-doc-reader-diff-open]'));
		await act(async () => { await sleep(120); });
		check('O-C7: the diff dialog is ready', rootEl.querySelector('[data-doc-reader-diff]')?.getAttribute('data-doc-reader-diff') === 'ready');
		await clickBtn(rootEl.querySelector('[data-doc-reader-diff-mine]'));
		await act(async () => { await sleep(60); });
		check('O-C7: "keep mine" closes the dialog and the bar, the draft stays', !rootEl.querySelector('.dr-external') && !rootEl.querySelector('[data-doc-reader-diff]') && src()?.value === 'version two');
		await clickBtn(btnByTitle('panel.save'));
		await act(async () => { await sleep(80); });
		check('O-C7: after "keep mine" the next save writes the draft over the disk version', posts.length === 2 && posts[1].baseContent === 'someone else' && posts[1].content === 'version two', JSON.stringify(posts.map((p) => [p.baseContent, p.content])));
		check('O-C7: … and the draft is clean afterwards', btnByTitle('panel.save')?.disabled === true);
		saveHandler = null;
		dom.window.confirm = confirmBefore;
		await act(async () => { root.render(React.createElement('div')); });

		// C4 / C16 / C5 / C15 / S14: the source editor
		await scene('- a\n  cont', false);
		src().setSelectionRange(10, 10); // end of the indented continuation line
		await fire(src(), KEY('Tab'));
		check('O-C4: Tab at the end of an indented line adds two spaces and keeps the indent (it used to dedent the line)', src().value === '- a\n  cont  ' && src().selectionStart === 12, JSON.stringify([src().value, src().selectionStart]));
		await leaveEdit();
		await scene('one two', false);
		src().setSelectionRange(4, 7); // "two" selected
		await fire(src(), KEY('Tab'));
		check('O-C16: Tab with a selection indents the line and keeps the selected text (it used to delete it)', src().value === '  one two' && src().selectionStart === 6 && src().selectionEnd === 9, JSON.stringify([src().value, src().selectionStart, src().selectionEnd]));
		await leaveEdit();
		await scene('| a | b |\n|---|---|\n| 1 | 2 |', false);
		src().setSelectionRange(2, 2); // in the header row
		await fire(src(), KEY('Enter', { metaKey: true }));
		check('O-C5: ⌘⏎ on the header row inserts the first data row after the delimiter', (await saveNow()) === '| a | b |\n|---|---|\n|  |  |\n| 1 | 2 |');
		await leaveEdit();
		await scene('| a | b |  \n|---|---|\n| 1 | 2 |', false); // trailing spaces after the last pipe
		src().setSelectionRange(6, 6); // in "b"
		await fire(src(), KEY('Tab'));
		const t1 = src().selectionStart;
		check('O-C15: whitespace after the last pipe is not a phantom cell — Tab goes on to the next row', t1 === 24 && src().selectionEnd === 25, JSON.stringify([t1, src().selectionEnd]));
		src().setSelectionRange(28, 29); // the last cell "2"
		await fire(src(), KEY('Tab'));
		const t2 = await saveNow();
		check('O-C15: the appended row has as many cells as the header', t2 === '| a | b |  \n|---|---|\n| 1 | 2 |\n|  |  |', JSON.stringify(t2));
		await leaveEdit();
		await scene('a | b\n--- | ---\n1 | 2', false); // a table without edge pipes
		src().setSelectionRange(2, 2);
		await fire(src(), KEY('1', { metaKey: true }));
		src().setSelectionRange(2, 2);
		await fire(src(), KEY('.', { metaKey: true, shiftKey: true }));
		check('O-S14: a table row without edge pipes is neither headed nor quoted', src().value === 'a | b\n--- | ---\n1 | 2' && btnByTitle('panel.save')?.disabled === true, src().value);
		await leaveEdit();
		await scene('```\nlet url = SELECT_ME;\n```', false);
		src().setSelectionRange(14, 23); // SELECT_ME, inside the fence
		await pasteUrl(src(), 'https://e.example/x');
		check('O-S17: a URL pasted over a selection inside code stays plain', src().value === '```\nlet url = SELECT_ME;\n```', JSON.stringify(src().value));
		src().setSelectionRange(14, 23);
		await fire(src(), KEY('b', { metaKey: true }));
		src().setSelectionRange(14, 23);
		await fire(src(), KEY('1', { metaKey: true }));
		check('O-C22: formats and headings never reach into code in the source editor either', src().value === '```\nlet url = SELECT_ME;\n```' && src().selectionStart === 14, JSON.stringify(src().value));
		await leaveEdit();

		// C21: replace-all keeps the focus and the caret where it worked
		await scene('a a a', false);
		await setSearch('a');
		await pressEnter();
		await clickBtn(rootEl.querySelector('[data-doc-reader-search-replace]'));
		await act(async () => { await sleep(20); });
		const rbox = () => rootEl.querySelector('[data-doc-reader-replace-input]');
		check('O-C21: the replace field takes several lines (a textarea)', rbox()?.tagName === 'TEXTAREA');
		await setInput(rbox(), 'b');
		rbox().focus();
		await clickBtn(btnByTitle('panel.replaceAll'));
		await act(async () => { await sleep(80); });
		check('O-C21: replace-all leaves the caret at the end of the last replacement and the focus in the field', src().value === 'b b b' && src().selectionStart === 5 && document.activeElement === rbox(), JSON.stringify([src().value, src().selectionStart, document.activeElement?.className]));
		await act(async () => { rbox().dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })); });
		await act(async () => { await sleep(60); });
		check('O-C21: Enter in the replace field replaces again — no newline lands in the document', src().value === 'b b b' && document.activeElement === rbox(), JSON.stringify(src().value));
		await leaveEdit();

		// C24 / C26 / C17: the hotkeys keep to the reader
		await scene('some text', true);
		const outside = document.createElement('input');
		document.body.appendChild(outside);
		outside.focus();
		await act(async () => { window.dispatchEvent(KEY('f', { metaKey: true })); });
		check('O-C24: ⌘F is not taken away from a field outside the reader', document.activeElement === outside);
		await act(async () => { window.dispatchEvent(KEY('e', { metaKey: true })); });
		await act(async () => { await sleep(40); });
		check('O-C24: ⌘E is not taken away from a field outside the reader (still editing)', !!rootEl.querySelector('article.dr-ww'));
		const editable = document.createElement('div');
		editable.setAttribute('contenteditable', 'true');
		document.body.appendChild(editable);
		editable.focus();
		await act(async () => { window.dispatchEvent(KEY('f', { metaKey: true })); });
		check('O-C24: … nor from a contenteditable outside the reader', document.activeElement !== searchInput());
		outside.remove();
		editable.remove();
		await leaveEdit();
		await act(async () => { document.body.focus && document.body.focus(); });
		{
			const ev = KEY('e', { metaKey: true });
			Object.defineProperty(ev, 'repeat', { value: true, enumerable: true });
			await act(async () => { window.dispatchEvent(ev); });
			await act(async () => { await sleep(40); });
			check('O-C26: a held ⌘E does not flip into edit mode', !rootEl.querySelector('article.dr-ww'));
		}
		// ⌘E with unsaved changes saves first, then leaves — never a draft lost
		await scene('keep me', true);
		await clickRow('keep me');
		await setInput(area(), 'keep me, edited');
		await act(async () => { document.activeElement?.blur?.(); });
		await act(async () => { window.dispatchEvent(KEY('e', { metaKey: true })); });
		await act(async () => { await sleep(120); });
		check('O: ⌘E with unsaved changes saves them first and then leaves edit mode', !rootEl.querySelector('article.dr-ww') && saved?.content === 'keep me, edited', JSON.stringify([!!rootEl.querySelector('article.dr-ww'), saved?.content]));

		// C25: a setting that is not a boolean counts as its default
		files.set('/tmp/qw.md', { status: 200, body: 'some text' });
		localStorage.setItem('dsh-doc-reader:settings', JSON.stringify({ mdWysiwyg: null, readableWidth: 0 }));
		cleanSession();
		await remount('qw-null-setting');
		await typeIntoPath('/tmp/qw.md');
		await act(async () => { await sleep(80); });
		await enterEdit();
		check('O-C25: a null switch behaves as "on", like the checkbox shows', !!rootEl.querySelector('article.dr-ww'));
		await leaveEdit();

		// the reading view: links never navigate, anchors scroll, front matter is not guessed, footnotes stop at the next block
		globalThis.__DR_REAL_RENDER__ = true;
		await openFile('/tmp/qw-links.md', '# Title\n\n[go](#title) · [folder](sub/) · [up](../../etc/hosts) · [evil](//evil.example) · [other](doc.x)');
		let art = rootEl.querySelector('article.dr-md');
		const anchors = [...art.querySelectorAll('a[href]')];
		const notPrevented = anchors.filter((a) => { const ev = new dom.window.MouseEvent('click', { bubbles: true, cancelable: true }); a.dispatchEvent(ev); return !ev.defaultPrevented; }).map((a) => a.getAttribute('href'));
		check('O-S3: every link click in the reading view is cancelled (nothing navigates the webview)', anchors.length >= 5 && notPrevented.length === 0, JSON.stringify(notPrevented));
		{
			let scrolled = null;
			const proto = dom.window.Element.prototype;
			const before = proto.scrollIntoView;
			proto.scrollIntoView = function fn() { scrolled = this.tagName; };
			const ev = new dom.window.MouseEvent('click', { bubbles: true, cancelable: true });
			art.querySelector('a[href="#title"]').dispatchEvent(ev);
			proto.scrollIntoView = before;
			check('O-S10: an anchor link scrolls to its heading (CSS.escape was shadowed by the stylesheet constant)', scrolled === 'H1', String(scrolled));
		}
		await openFile('/tmp/qw-rule.md', '---\n# Heading One\n---');
		art = rootEl.querySelector('article.dr-md');
		check('O-S13: a document that opens with a rule is not mistaken for front matter', !!art.querySelector('h1') && !art.querySelector('.dr-frontmatter'), art.innerHTML.slice(0, 120));
		await openFile('/tmp/qw-fn.md', '[^1]: note\n# Next\n- item two');
		art = rootEl.querySelector('article.dr-md');
		check('O-S16: a footnote definition stops where the next block starts', !!art.querySelector('h1') && !!art.querySelector('li') && art.querySelector('.dr-fn-def')?.textContent.includes('note'), art.innerHTML.slice(0, 260));
		{
			const t0 = Date.now();
			await openFile('/tmp/qw-hl.md', '==a.'.repeat(10000)); // 40k characters: every `==` used to scan to the end of the line
			await act(async () => { await sleep(40); });
			const ms = Date.now() - t0;
			check('O-S9: a long line of `==a.` renders without the quadratic scan', ms < 1500, `${ms}ms`);
		}
		await openFile('/tmp/qw-empty.md', '====');
		check('O-S9: `====` alone is no highlight', !rootEl.querySelector('article.dr-md mark:empty'), rootEl.querySelector('article.dr-md')?.innerHTML);

		// S11: in edit mode the middle button and the native link menu do not bypass the whitelist
		await openFile('/tmp/qw-fm-link.md', 'see [other](qw.md) here\n\nsecond');
		await enterEdit();
		{
			const link = rootEl.querySelector('.dr-ww-block a[href="qw.md"]');
			const aux = new dom.window.MouseEvent('auxclick', { bubbles: true, cancelable: true, button: 1 });
			link.dispatchEvent(aux);
			const ctx = new dom.window.MouseEvent('contextmenu', { bubbles: true, cancelable: true });
			link.dispatchEvent(ctx);
			check('O-S11: middle click and the native menu on a link in edit mode are cancelled', aux.defaultPrevented && ctx.defaultPrevented, JSON.stringify([aux.defaultPrevented, ctx.defaultPrevented]));
		}
		await leaveEdit();
		globalThis.__DR_REAL_RENDER__ = false; // was on since the caret scene above: the links must be real <a> elements
		for (const f of ['/tmp/qw-links.md', '/tmp/qw-rule.md', '/tmp/qw-fn.md', '/tmp/qw-hl.md', '/tmp/qw-empty.md', '/tmp/qw-fm-link.md']) files.delete(f);
		await act(async () => { root.render(React.createElement('div')); });
	}

	// ---------- P. v1.0.91: keys clear of DSH's own bindings; the WYSIWYG size limit says so ----------
	{
		// jsdom reports no platform: answer as a Mac in this block — the platform the re-keyed commands are for
		const nav = dom.window.navigator;
		const platformDesc = Object.getOwnPropertyDescriptor(nav, 'platform');
		Object.defineProperty(nav, 'platform', { value: 'MacIntel', configurable: true });
		const CS = (key, code) => KEY(key, { ctrlKey: true, shiftKey: true, code }); // ⌃⇧ + key, as macOS reports it
		await scene('some words', true);
		await clickRow('some words');
		area().setSelectionRange(5, 10);
		await fire(area(), CS('B', 'KeyB'));
		check('P-keys: ⌃⇧B bolds on a Mac (⌘B is DSH\'s own binding there: toggle sidebar)', area().value === 'some **words**', area().value);
		await fire(area(), CS('B', 'KeyB'));
		check('P-keys: ⌃⇧B again takes the bold off', area().value === 'some words', area().value);
		area().setSelectionRange(5, 10);
		await fire(area(), CS('H', 'KeyH'));
		check('P-keys: ⌃⇧H highlights (⌘⇧H was taken by another app on the reporting machine)', area().value === 'some ==words==', area().value);
		area().setSelectionRange(5, 14);
		await fire(area(), CS('K', 'KeyK'));
		check('P-keys: ⌃⇧K makes a link around the (still highlighted) selection (⌘K is DSH\'s own binding there: search sessions)', area().value === 'some [==words==]()', area().value);
		await clickBtn(btnByTitle('panel.save'));
		await act(async () => { await sleep(50); });
		await fire(area(), CS('D', 'KeyD'));
		check('P-keys: ⌃⇧D duplicates the line', (await saveNow()) === 'some [==words==]()\nsome [==words==]()');
		await leaveEdit();
		await scene('plain line', true);
		await clickRow('plain line');
		await fire(area(), CS('>', 'Period'));
		check('P-keys: ⌃⇧. quotes the line (⇧ turns the period into >; ⌘⇧. was taken on the reporting machine)', (await saveNow()) === '> plain line');
		await fire(area(), CS('>', 'Period'));
		check('P-keys: ⌃⇧. again unquotes it', (await saveNow()) === 'plain line');
		await leaveEdit();
		await scene('| a | b |\n|---|---|\n| 1 | 2 |', true);
		await clickEl(blocks()[0]);
		await act(async () => { await sleep(25); });
		area().setSelectionRange(25, 25);
		const altEnter = KEY('Enter', { altKey: true });
		await fire(area(), altEnter);
		check('P-keys: ⌥⏎ inserts a table row under the caret row (⌘⏎ is one of DSH\'s fixed inputs)', altEnter.defaultPrevented && area().value === '| a | b |\n|---|---|\n| 1 | 2 |\n|  |  |', JSON.stringify(area().value));
		await leaveEdit();
		await scene('just text', true);
		await clickRow('just text');
		const altEnter2 = KEY('Enter', { altKey: true });
		await fire(area(), altEnter2);
		check('P-keys: ⌥⏎ outside a table is nobody\'s command (the event goes on)', !altEnter2.defaultPrevented);
		await leaveEdit();
		// the keys that still reach the editor keep working
		await scene('some words', false);
		src().setSelectionRange(5, 10);
		await fire(src(), CS('B', 'KeyB'));
		check('P-keys: the source editor answers to ⌃⇧B too', src().value === 'some **words**', src().value);
		src().setSelectionRange(5, 14);
		await fire(src(), KEY('b', { metaKey: true }));
		check('P-keys: ⌘B still bolds where it does reach the editor', src().value === 'some words', src().value);
		await leaveEdit();
		await scene('some words', true);
		await clickRow('some words');
		area().setSelectionRange(5, 10); area().focus(); // the selection bar follows a selection
		await act(async () => { document.dispatchEvent(new dom.window.Event('selectionchange')); });
		await act(async () => { await sleep(240); });
		const boldBtn = rootEl.querySelector('[data-selbar-action="fmt-bold"]');
		check('P-keys: the selection bar names the key of the machine (⌃⇧B on a Mac)', !!boldBtn && boldBtn.getAttribute('aria-label').endsWith(' — ⌃⇧B'), boldBtn?.getAttribute('aria-label'));
		const linkBtn = rootEl.querySelector('[data-selbar-action="fmt-link"]');
		check('P-keys: … and the link button names ⌃⇧K', !!linkBtn && linkBtn.getAttribute('aria-label').endsWith(' — ⌃⇧K'), linkBtn?.getAttribute('aria-label'));
		await leaveEdit();
		await scene('some text', true);
		await act(async () => { window.dispatchEvent(KEY('R', { metaKey: true, shiftKey: true })); });
		check('P-keys: ⇧⌘R opens the replace row while editing (⌥⌘F is DSH\'s own binding on the Desktop)', !!rootEl.querySelector('[data-doc-reader-replace-input]'));
		await leaveEdit();
		// the WYSIWYG limit: 512 × 1024 characters by string length — above it the source editor opens and says why
		const LIMIT = 512 * 1024;
		files.set('/tmp/qw.md', { status: 200, body: 'x'.repeat(LIMIT - 1) + '\n' }); // exactly at the limit: still WYSIWYG
		localStorage.setItem('dsh-doc-reader:settings', JSON.stringify({ mdWysiwyg: true }));
		cleanSession();
		await remount('qw-size-under');
		await typeIntoPath('/tmp/qw.md');
		await act(async () => { await sleep(150); });
		await enterEdit();
		check('P-size: a document AT the limit (524,288 characters) still opens the WYSIWYG editor', !!rootEl.querySelector('article.dr-ww') && !rootEl.querySelector('[data-doc-reader-ww-fallback]'));
		await leaveEdit();
		files.set('/tmp/qw.md', { status: 200, body: 'x'.repeat(LIMIT) + '\n' }); // one character more: the source editor
		cleanSession();
		await remount('qw-size-over');
		await typeIntoPath('/tmp/qw.md');
		await act(async () => { await sleep(150); });
		await enterEdit();
		const hint = rootEl.querySelector('[data-doc-reader-ww-fallback]');
		check('P-size: one character over the limit opens the source editor', !!src() && !rootEl.querySelector('article.dr-ww'));
		check('P-size: … and the toolbar says why (the fake locale answers with the key)', !!hint && hint.textContent === 'panel.wwTooLarge' && hint.getAttribute('title') === 'panel.wwTooLargeTitle', hint?.textContent);
		await leaveEdit();
		if (platformDesc) Object.defineProperty(nav, 'platform', platformDesc); else delete nav.platform;
	}

	// ---------- Q. v1.0.91: footnote numbers in idle WYSIWYG rows follow the document ----------
	{
		globalThis.__DR_REAL_RENDER__ = true;
		await scene('Text[^note] and more[^two]\n\n[^note]: first note\n\n[^two]: second note', true);
		{
			const refs = [...rootEl.querySelectorAll('.dr-ww-block .dr-fn-ref, li .dr-fn-ref')].map((x) => x.textContent.trim());
			check('Q-fn: idle rows show footnote numbers, not the raw labels', refs.join(',') === '1,2', JSON.stringify(refs));
			const labels = [...rootEl.querySelectorAll('.dr-ww-block .dr-fn-label')].map((x) => x.textContent.trim());
			check('Q-fn: the definition rows carry the same numbers', labels.join(',') === '[1],[2]', JSON.stringify(labels));
		}
		{
			const textNode = (root, text) => { const w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT); for (let n = w.nextNode(); n; n = w.nextNode()) if (n.nodeValue === text) return n; return null; };
			const rangeAt = (node, offset) => { const r = document.createRange(); r.setStart(node, offset); return r; };
			const row = blocks()[0];
			const and = textNode(row, ' and more');
			dom.window.document.caretRangeFromPoint = () => rangeAt(and, 1); // on the "a" of "and"
			await clickEl(row);
			await act(async () => { await sleep(30); });
			delete dom.window.document.caretRangeFromPoint;
			check('Q-fn: the click mapping knows a reference is rendered as one digit', area()?.value === 'Text[^note] and more[^two]' && area().selectionStart === 12, JSON.stringify([area()?.value, area()?.selectionStart]));
		}
		await leaveEdit();
		await openFile('/tmp/qw-fn2.md', 'Ref[^a]\n\n[^a]: def');
		check('Q-fn: the reading view still numbers by its own definitions', rootEl.querySelector('article.dr-md .dr-fn-ref')?.textContent.trim() === '1', rootEl.querySelector('article.dr-md')?.innerHTML);
		globalThis.__DR_REAL_RENDER__ = false;
		files.delete('/tmp/qw-fn2.md');
	}

	// ---------- R. v1.0.91: a CRLF file is not dirty on entry, and a save keeps its line endings ----------
	{
		const saveClick = async () => { await clickBtn(btnByTitle('panel.save')); await act(async () => { await sleep(60); }); };
		await scene('first line\r\n\r\nsecond line\r\n', true);
		check('R-crlf: a CRLF file is not dirty the moment the WYSIWYG editor opens', btnByTitle('panel.save')?.disabled === true);
		await clickRow('first line');
		await setInput(area(), 'first line!');
		await saveClick();
		check('R-crlf: the save carries the disk text as its baseline and the draft in CRLF', saved?.baseContent === 'first line\r\n\r\nsecond line\r\n' && saved?.content === 'first line!\r\n\r\nsecond line\r\n', JSON.stringify(saved));
		check('R-crlf: … and the draft is clean afterwards', btnByTitle('panel.save')?.disabled === true);
		await leaveEdit();
		await enterEdit();
		check('R-crlf: re-entering after the save is clean too (the view kept the file\'s line endings)', btnByTitle('panel.save')?.disabled === true);
		await leaveEdit();
		await scene('alpha\r\nbeta\r\n', false);
		check('R-crlf: the source editor is clean on entry', btnByTitle('panel.save')?.disabled === true);
		await setInput(src(), 'alpha!\nbeta\n'); // a text area can only hold LF
		await saveClick();
		check('R-crlf: the source editor writes CRLF back as well', saved?.baseContent === 'alpha\r\nbeta\r\n' && saved?.content === 'alpha!\r\nbeta\r\n', JSON.stringify(saved));
		await leaveEdit();
		await scene('a\r\nb\n', true); // mixed endings
		check('R-crlf: a file with mixed endings is clean on entry too', btnByTitle('panel.save')?.disabled === true);
		await clickRow('a');
		await setInput(area(), 'a!');
		await saveClick();
		check('R-crlf: a mixed file is written back with LF, as before (its baseline is the disk text)', saved?.baseContent === 'a\r\nb\n' && saved?.content === 'a!\nb\n', JSON.stringify(saved));
		await leaveEdit();
	}

	// ---------- S. v1.0.91 (fuzz r66 seed 21): a bare list marker takes a space when typed into ----------
	{
		await scene(['3. 8', '', '4.', '3. x', '    1. x', '3.', '', '7.', '    1. x', '    1. '].join('\n'), true);
		await clickEl([...rootEl.querySelectorAll('li[data-ww-unit]')].find((u) => u.getAttribute('data-ww-unit') === '4'));
		await act(async () => { await sleep(25); });
		check('S-bare: the empty bare marker opens as an empty line editor', area()?.value === '', JSON.stringify(area()?.value));
		await setInput(area(), '8');
		const d1 = await saveNow();
		check('S-bare: typing into "3." gives "3. 8" — the list stays a list (it became "3.8" and the list fell apart)', d1.includes('\n3. 8\n') && area()?.value === '8', JSON.stringify([d1, area()?.value]));
		await fire(area(), KEY('Enter'));
		const d2 = await saveNow();
		// v1.0.129: the list keeps its start (3): the items count on from it — 6. 8, then the new 7. — where the old plan counted every list from 1
		check('S-bare: Enter then continues the list and renumbers it cleanly (no glued markers) — the numbers count on from the list\'s own start (v1.0.129)', !d2.split('\n').some((l) => /^[ \t]*(?:[-*+]|\d{1,9}[.)])[ \t]+(?:[-*+]|\d{1,9}[.)])[ \t]+\S/.test(l)) && /^6\. 8\n7\. $/m.test(d2), JSON.stringify(d2)); // the caret sat at the end of "8": a new empty item follows
		await leaveEdit();
	}

	// ---------- T. v1.0.93: task lists (Obsidian) — checkbox rendering, toggle, Enter / Backspace, click mapping ----------
	{
		globalThis.__DR_REAL_RENDER__ = true;
		// reading view: display only
		await openFile('/tmp/qw-task.md', '- [ ] todo\n- [x] done\n- plain');
		let art = rootEl.querySelector('article.dr-md');
		{
			const lis = [...art.querySelectorAll('li')];
			const boxes = [...art.querySelectorAll('input.dr-task-box')];
			check('T-task: the reading view renders checkboxes for `[ ]` and `[x]` items, none for a plain item', lis.length === 3 && lis.filter((l) => l.classList.contains('dr-task')).length === 2 && boxes.length === 2, art.innerHTML.slice(0, 300));
			check('T-task: the checked one is checked and struck through, the literal prefix is gone from the text', boxes[0]?.checked === false && boxes[1]?.checked === true && lis[1].classList.contains('dr-task-done') && !art.textContent.includes('[ ]') && !art.textContent.includes('[x]'));
			check('T-task: the reading view\'s checkboxes are display only', boxes.every((b) => b.disabled));
		}
		// WYSIWYG: idle rows
		await scene('- [ ] todo\n- [x] done', true);
		{
			const items = () => [...rootEl.querySelectorAll('article.dr-ww li[data-ww-unit], article.dr-ww li.dr-task')];
			art = rootEl.querySelector('article.dr-ww');
			const boxes = [...art.querySelectorAll('li.dr-task input.dr-task-box')];
			check('T-task: idle rows render the checkbox in place of the prefix, clickable in edit mode', art.querySelectorAll('li.dr-task').length === 2 && boxes.length === 2 && boxes.every((b) => !b.disabled) && !art.textContent.includes('[ ]') && !art.textContent.includes('[x]'), art.innerHTML.slice(0, 400));
			check('T-task: the done item carries the done class', art.querySelectorAll('li.dr-task-done').length === 1);
		}
		// a click on the checkbox toggles the item and does not move the caret
		{
			const first = rootEl.querySelector('article.dr-ww li.dr-task input.dr-task-box');
			await clickEl(first);
			let d = await saveNow();
			check('T-task: clicking an unchecked box checks it — and the caret does not move', d === '- [x] todo\n- [x] done' && !area(), JSON.stringify([d, !!area()]));
			await clickEl(rootEl.querySelector('article.dr-ww li.dr-task input.dr-task-box'));
			d = await saveNow();
			check('T-task: clicking a checked box unchecks it (plain → [ ] ⇄ [x])', d === '- [ ] todo\n- [x] done' && !area(), JSON.stringify([d, !!area()]));
			check('T-task: … and keeps its checkbox, unchecked', rootEl.querySelector('article.dr-ww li[data-ww-unit="0"] input.dr-task-box')?.checked === false);
			await scene('- [ ] todo\n- [x] done', true); // back to the start for the next steps
		}
		// the editor holds the text alone; the marker column shows the checkbox
		await clickEl([...rootEl.querySelectorAll('article.dr-ww li[data-ww-unit]')].find((l) => l.getAttribute('data-ww-unit') === '1'));
		await act(async () => { await sleep(25); });
		check('T-task: the active task row edits the text alone, with its checkbox in the marker column', area()?.value === 'done' && !!rootEl.querySelector('li.dr-ww-item-active input.dr-task-box') && rootEl.querySelector('li.dr-ww-item-active .dr-ww-item-marker')?.textContent === '', rootEl.querySelector('li.dr-ww-item-active')?.outerHTML.slice(0, 300));
		await setInput(area(), 'done!');
		check('T-task: typing keeps the prefix in the source', (await saveNow()) === '- [ ] todo\n- [x] done!', JSON.stringify(await saveNow()));
		// Enter continues as an unchecked task
		area().setSelectionRange(5, 5);
		await fire(area(), KEY('Enter'));
		check('T-task: Enter in a checked task continues with a fresh unchecked task', (await saveNow()) === '- [ ] todo\n- [x] done!\n- [ ] ' && area()?.value === '', JSON.stringify([await saveNow(), area()?.value]));
		// Enter on the empty task leaves the list
		await fire(area(), KEY('Enter'));
		const dExit = await saveNow();
		check('T-task: Enter on an empty task leaves the list (no checkbox left behind)', !/\[ \]/.test(dExit.split('\n')[2]) && area() !== null, JSON.stringify(dExit));
		await leaveEdit();
		// Backspace on an empty task removes the checkbox first, the marker stays
		await scene('- [ ] \n- b', true);
		await clickEl([...rootEl.querySelectorAll('article.dr-ww li[data-ww-unit]')].find((l) => l.getAttribute('data-ww-unit') === '0'));
		await act(async () => { await sleep(25); });
		check('T-task: an empty task opens as an empty editor', area()?.value === '');
		await fire(area(), KEY('Backspace'));
		check('T-task: Backspace on an empty task clears the checkbox, the marker stays', (await saveNow()) === '- \n- b', JSON.stringify(await saveNow()));
		await fire(area(), KEY('Backspace'));
		check('T-task: the next Backspace behaves like any empty item (a blank line)', (await saveNow()) === '\n- b', JSON.stringify(await saveNow()));
		await leaveEdit();
		// ⌘⇧9: plain item → [ ] → [x] → plain
		await scene('- a\n- [ ] b', true);
		await clickEl([...rootEl.querySelectorAll('article.dr-ww li[data-ww-unit]')].find((l) => l.getAttribute('data-ww-unit') === '0'));
		await act(async () => { await sleep(25); });
		const NINE = KEY('9', { metaKey: true, shiftKey: true, code: 'Digit9' });
		await fire(area(), NINE);
		check('T-task: ⌘⇧9 on a plain item makes it a task', (await saveNow()) === '- [ ] a\n- [ ] b' && area()?.value === 'a', JSON.stringify([await saveNow(), area()?.value]));
		await fire(area(), KEY('9', { metaKey: true, shiftKey: true, code: 'Digit9' }));
		check('T-task: ⌘⇧9 again checks it', (await saveNow()) === '- [x] a\n- [ ] b');
		await fire(area(), KEY('(', { metaKey: true, shiftKey: true, code: 'Digit9' })); // ⇧ turns the 9 into "(" — the physical code answers
		check('T-task: ⌘⇧9 a third time unchecks it — a task never loses its checkbox', (await saveNow()) === '- [ ] a\n- [ ] b');
		await leaveEdit();
		await scene('plain line', true);
		await clickRow('plain line');
		await fire(area(), KEY('9', { metaKey: true, shiftKey: true, code: 'Digit9' }));
		check('T-task: ⌘⇧9 on a paragraph line turns it into a bullet task', (await saveNow()) === '- [ ] plain line' && area()?.value === 'plain line', JSON.stringify([await saveNow(), area()?.value]));
		await leaveEdit();
		// the toolbar button, both editors
		await scene('- a', true);
		await clickEl([...rootEl.querySelectorAll('article.dr-ww li[data-ww-unit]')].find((l) => l.getAttribute('data-ww-unit') === '0'));
		await act(async () => { await sleep(25); });
		await clickBtn(rootEl.querySelector('[data-doc-reader-task-toggle]'));
		check('T-task: the toolbar button toggles the active unit', (await saveNow()) === '- [ ] a');
		await leaveEdit();
		await scene('- a\n- b', false);
		src().setSelectionRange(3, 3); // end of the first line
		await clickBtn(rootEl.querySelector('[data-doc-reader-task-toggle]'));
		check('T-task: the source editor answers to the button (the caret\'s line)', src().value === '- [ ] a\n- b');
		src().setSelectionRange(0, src().value.length);
		await clickBtn(rootEl.querySelector('[data-doc-reader-task-toggle]'));
		check('T-task: … and a selection toggles every selected line', src().value === '- [x] a\n- [ ] b', JSON.stringify(src().value));
		src().setSelectionRange(0, src().value.length);
		await fire(src(), KEY('9', { metaKey: true, shiftKey: true, code: 'Digit9' }));
		check('T-task: ⌘⇧9 in the source editor toggles every selected line', src().value === '- [ ] a\n- [x] b' && src().selectionStart === 0, JSON.stringify(src().value));
		await leaveEdit();
		// a task typed in a paragraph row
		await scene('note', true);
		await clickRow('note');
		await setInput(area(), '- [ ] buy');
		area().setSelectionRange(area().value.length, area().value.length);
		await fire(area(), KEY('Enter'));
		check('T-task: a task typed in a paragraph row continues as a task on Enter', (await saveNow()) === '- [ ] buy\n- [ ] ', JSON.stringify(await saveNow()));
		await leaveEdit();
		// the click mapping: the checkbox stands for four source characters
		await scene('- [ ] todo', true);
		{
			const textNode = (root, text) => { const w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT); for (let n = w.nextNode(); n; n = w.nextNode()) if (n.nodeValue === text) return n; return null; };
			const rangeAt = (node, offset) => { const r = document.createRange(); r.setStart(node, offset); return r; };
			const li = rootEl.querySelector('article.dr-ww li.dr-task');
			const todo = textNode(li, 'todo');
			dom.window.document.caretRangeFromPoint = () => rangeAt(todo, 2);
			await clickEl(li);
			await act(async () => { await sleep(30); });
			delete dom.window.document.caretRangeFromPoint;
			check('T-task: a click on the second character of the text lands there (the checkbox is four source characters)', area()?.value === 'todo' && area().selectionStart === 2, JSON.stringify([area()?.value, area()?.selectionStart]));
		}
		// a rendered selection inside the task's text is cut at the mapped place
		await scene('- [ ] todo\n- [x] done', true);
		{
			const textNode = (root, text) => { const w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT); for (let n = w.nextNode(); n; n = w.nextNode()) if (n.nodeValue === text) return n; return null; };
			const li = rootEl.querySelector('article.dr-ww li.dr-task');
			const r = document.createRange();
			r.setStart(textNode(li, 'todo'), 1);
			r.setEnd(textNode(li, 'todo'), 3); // "od"
			const sel = document.getSelection();
			sel.removeAllRanges();
			sel.addRange(r);
			await act(async () => { window.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Delete', bubbles: true, cancelable: true })); });
			await act(async () => { await sleep(40); });
			check('T-task: deleting a rendered selection in a task cuts the mapped source range', (await saveNow()) === '- [ ] to\n- [x] done');
		}
		// v1.0.99: a task on a MULTI-LINE item, toggled from a continuation line (a reader's report)
		await scene('1. 8\n2. 8\n    1. [ ] 8\n        8\n        8', true);
		{
			await clickEl(rootEl.querySelector('article.dr-ww [data-ww-line="1"]')); // the continuation row under the task item
			await act(async () => { await sleep(30); });
			const li = () => rootEl.querySelector('li.dr-ww-item-active');
			const row0 = () => li()?.querySelector('[data-ww-line="0"]');
			const editedLine = () => area()?.closest('[data-ww-line]')?.getAttribute('data-ww-line');
			check('T-task: the active multi-line item keeps the caret on the clicked row', !!row0() && editedLine() === '1', JSON.stringify([!!row0(), editedLine()]));
			check('T-task: … its marker row shows the checkbox in place of the prefix — no literal "[ ]" beside it', !!row0()?.querySelector('input.dr-task-box') && row0().querySelector('.dr-ww-run')?.textContent === '8', row0()?.textContent);
			check('T-task: … the checkbox sits level with its line (align-self: center)', row0()?.querySelector('input.dr-task-box')?.style.alignSelf === 'center');
			check('T-task: … the item\'s other rows carry the tint class', [...li().querySelectorAll('.dr-ww-item-idle')].length === 2);
			await fire(area(), KEY('9', { metaKey: true, shiftKey: true, code: 'Digit9' }));
			await act(async () => { await sleep(40); });
			check('T-task: ⌘⇧9 on a continuation line toggles the ITEM — the marker line becomes [x] and the caret stays on its row', (await saveNow()) === '1. 8\n2. 8\n    1. [x] 8\n        8\n        8' && editedLine() === '1', JSON.stringify([await saveNow(), editedLine()]));
			check('T-task: … the marker row\'s checkbox shows it at once (checked, done class)', row0().querySelector('input.dr-task-box').checked === true && row0().closest('li').classList.contains('dr-task-done'));
			await fire(area(), KEY('9', { metaKey: true, shiftKey: true, code: 'Digit9' }));
			await act(async () => { await sleep(40); });
			check('T-task: … and back: a second ⌘⇧9 unchecks it, the checkbox follows', (await saveNow()) === '1. 8\n2. 8\n    1. [ ] 8\n        8\n        8' && row0().querySelector('input.dr-task-box').checked === false && row0().closest('li').classList.contains('dr-task') && !row0().closest('li').classList.contains('dr-task-done'), JSON.stringify([await saveNow(), row0()?.querySelector('input.dr-task-box')?.checked]));
			await fire(area(), KEY('9', { metaKey: true, shiftKey: true, code: 'Digit9' }));
			await act(async () => { await sleep(40); });
			// a click on the marker row's text lands right after it: the prefix is 4 source characters that are not rendered
			const rangeAt = (node, offset) => { const r = document.createRange(); r.setStart(node, offset); return r; };
			const textIn = (root, text) => { const w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT); for (let n = w.nextNode(); n; n = w.nextNode()) if (n.nodeValue === text) return n; return null; };
			dom.window.document.caretRangeFromPoint = () => rangeAt(textIn(row0(), '8'), 1);
			await clickEl(row0().querySelector('.dr-ww-run'));
			await act(async () => { await sleep(40); });
			check('T-task: a click on the marker row lands after its text, the row now edited', editedLine() === '0' && area().value === '8' && area().selectionStart === 1, JSON.stringify([editedLine(), area()?.value, area()?.selectionStart]));
			delete dom.window.document.caretRangeFromPoint;
			await leaveEdit();
		}
		// v1.0.100: an EMPTY task — the marker ends the line, with or without a trailing space (a reader's report:
		// such rows stayed raw source once they lost the caret)
		{
			await openFile('/tmp/qw-task-empty.md', '- [x]\n- [ ]\n- [x] \n- [ ] 好的\n- [] 不是任务');
			const artE = rootEl.querySelector('article.dr-md');
			const lisE = [...artE.querySelectorAll('li')];
			const boxesE = [...artE.querySelectorAll('input.dr-task-box')];
			check('T-task: the reading view renders empty tasks — `[x]`, `[ ]`, with or without a trailing space', boxesE.length === 4 && boxesE[0].checked === true && boxesE[1].checked === false && boxesE[2].checked === true && lisE.filter((l) => l.classList.contains('dr-task')).length === 4 && !lisE[4].classList.contains('dr-task'), artE.innerHTML.slice(0, 300));
			check('T-task: `[]` is not a task marker — it stays text, as in Obsidian', lisE[4].textContent.trim() === '[] 不是任务');
			files.delete('/tmp/qw-task-empty.md');
		}
		await scene('- [ ] 9\n    - [x]\n    - []\n    - [x] \n', true);
		{
			const rowsE = [...rootEl.querySelectorAll('article.dr-ww [data-ww-unit]')];
			const boxOf = (k) => rowsE[k]?.querySelector('input.dr-task-box');
			check('T-task: an empty nested task shows its checkbox alone — checked, done — not the raw marker', rowsE.length === 4 && boxOf(1)?.checked === true && rowsE[1].classList.contains('dr-task-done') && !rowsE[1].textContent.includes('[x]') && boxOf(3)?.checked === true && !rowsE[3].textContent.includes('[x]'), JSON.stringify(rowsE.map((r) => r.textContent)));
			check('T-task: `[]` stays text in the WYSIWYG pane too', !boxOf(2) && rowsE[2].textContent.trim() === '[]');
		}
		await scene('- [ ]', true);
		{
			await clickEl(rootEl.querySelector('article.dr-ww [data-ww-unit="0"]'));
			await act(async () => { await sleep(25); });
			check('T-task: an empty task that ends the line opens on its own text (the checkbox apart)', area()?.value === '', JSON.stringify(area()?.value));
			await fire(area(), KEY('9', { metaKey: true, shiftKey: true, code: 'Digit9' }));
			await act(async () => { await sleep(40); });
			check('T-task: ⌘⇧9 checks it', (await saveNow()) === '- [x]');
			await fire(area(), KEY('9', { metaKey: true, shiftKey: true, code: 'Digit9' }));
			await act(async () => { await sleep(40); });
			check('T-task: … and unchecks it again', (await saveNow()) === '- [ ]');
		}
		await scene('- [x]  done  ', true); // what follows the bracket stays as it was, spaces included
		{
			await clickEl(rootEl.querySelector('article.dr-ww [data-ww-unit="0"]'));
			await act(async () => { await sleep(25); });
			await fire(area(), KEY('9', { metaKey: true, shiftKey: true, code: 'Digit9' }));
			await act(async () => { await sleep(40); });
			check('T-task: toggling keeps the text after the bracket as it was', (await saveNow()) === '- [ ]  done  ', JSON.stringify(await saveNow()));
		}
		globalThis.__DR_REAL_RENDER__ = false;
		files.delete('/tmp/qw-task.md');
		await leaveEdit();
	}

	// ---------- U. v1.0.94: Callouts (Obsidian) — rendering, folding, the WYSIWYG quote rows, click mapping ----------
	{
		globalThis.__DR_REAL_RENDER__ = true;
		await openFile('/tmp/qw-co.md', '> [!note] Title here\n> Body line\n> - item one\n\n> [!tip]\n\n> [!info]- Hidden\n> secret\n\n> [!unknown-type] X\n\n> plain quote\n');
		const art = rootEl.querySelector('article.dr-md');
		const bqs = [...art.querySelectorAll('blockquote')];
		check('U-callout: five top-level quotes are rendered', bqs.length === 5, String(bqs.length));
		check('U-callout: `[!note] Title` makes a callout with a title, a body and its list kept', bqs[0].classList.contains('dr-callout') && bqs[0].classList.contains('dr-callout-note') && bqs[0].querySelector('.dr-callout-title')?.textContent === 'Title here' && bqs[0].querySelector('.dr-callout-body')?.textContent.includes('Body line') && bqs[0].querySelector('li')?.textContent === 'item one' && !bqs[0].textContent.includes('[!'), bqs[0].outerHTML.slice(0, 400));
		check('U-callout: an empty title shows the type name', bqs[1].classList.contains('dr-callout-tip') && bqs[1].querySelector('.dr-callout-title')?.textContent === 'Tip', bqs[1].outerHTML.slice(0, 200));
		check('U-callout: `[!info]-` starts folded and foldable', bqs[2].classList.contains('dr-callout-foldable') && bqs[2].classList.contains('dr-callout-closed') && bqs[2].querySelector('.dr-callout-title')?.textContent === 'Hidden', bqs[2].className);
		{
			const title = bqs[2].querySelector('.dr-callout-title');
			const ev1 = new dom.window.MouseEvent('click', { bubbles: true, cancelable: true });
			title.dispatchEvent(ev1);
			const opened = !bqs[2].classList.contains('dr-callout-closed');
			title.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true, cancelable: true }));
			check('U-callout: clicking the title unfolds a folded callout, and folds it again', opened && bqs[2].classList.contains('dr-callout-closed'));
		}
		check('U-callout: an unknown type is a note', bqs[3].classList.contains('dr-callout-note') && bqs[3].querySelector('.dr-callout-title')?.textContent === 'X');
		check('U-callout: a quote without a marker stays a plain quote', !bqs[4].classList.contains('dr-callout') && bqs[4].textContent.includes('plain quote') && !art.textContent.includes('[!'));
		// the WYSIWYG quote rows
		await scene('> [!note] Title here\n> Body line', true);
		{
			const quote = rootEl.querySelector('article.dr-ww blockquote.dr-ww-quote');
			check('U-callout: the WYSIWYG quote group carries the callout, its first row the title', !!quote && quote.classList.contains('dr-callout') && quote.classList.contains('dr-callout-note') && quote.querySelector('.dr-ww-row .dr-callout-title')?.textContent === 'Title here' && !quote.textContent.includes('[!'), quote?.outerHTML.slice(0, 300));
			check('U-callout: … always unfolded while editing (folding is for reading)', !quote.classList.contains('dr-callout-closed') && !quote.classList.contains('dr-callout-foldable'));
		}
		{
			const textNode = (root, text) => { const w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT); for (let n = w.nextNode(); n; n = w.nextNode()) if (n.nodeValue === text) return n; return null; };
			const rangeAt = (node, offset) => { const r = document.createRange(); r.setStart(node, offset); return r; };
			const row = rootEl.querySelector('article.dr-ww blockquote.dr-ww-quote .dr-ww-row');
			dom.window.document.caretRangeFromPoint = () => rangeAt(textNode(row, 'Title here'), 6); // on the "h" of "here"
			await clickEl(row);
			await act(async () => { await sleep(30); });
			delete dom.window.document.caretRangeFromPoint;
			check('U-callout: a click on the title text lands on that character of the source (the marker is not rendered)', area()?.value === '> [!note] Title here' && area().selectionStart === 2 + '[!note] '.length + 6, JSON.stringify([area()?.value, area()?.selectionStart]));
			await leaveEdit();
			await scene('> [!note] Title here\n> Body line', true);
			const quote = rootEl.querySelector('article.dr-ww blockquote.dr-ww-quote');
			const rows = quote.querySelectorAll('.dr-ww-row');
			const r = document.createRange();
			r.setStart(textNode(rows[1], 'Body line'), 1);
			r.setEnd(textNode(rows[1], 'Body line'), 4); // "ody"
			const sel = document.getSelection();
			sel.removeAllRanges();
			sel.addRange(r);
			await act(async () => { window.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Delete', bubbles: true, cancelable: true })); });
			await act(async () => { await sleep(40); });
			check('U-callout: deleting a rendered selection in the callout body cuts the mapped source range', (await saveNow()) === '> [!note] Title here\n> B line');
		}
		await leaveEdit();
		await scene('> [!tip]\n> body', true);
		{
			const textNode = (root, text) => { const w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT); for (let n = w.nextNode(); n; n = w.nextNode()) if (n.nodeValue === text) return n; return null; };
			const rangeAt = (node, offset) => { const r = document.createRange(); r.setStart(node, offset); return r; };
			const row = rootEl.querySelector('article.dr-ww blockquote.dr-ww-quote .dr-ww-row');
			dom.window.document.caretRangeFromPoint = () => rangeAt(textNode(row, 'Tip'), 1);
			await clickEl(row);
			await act(async () => { await sleep(30); });
			delete dom.window.document.caretRangeFromPoint;
			check('U-callout: the generated type name is not source — a click on it lands at the line start', area()?.value === '> [!tip]' && area().selectionStart === 2, JSON.stringify([area()?.value, area()?.selectionStart]));
		}
		await leaveEdit();
		globalThis.__DR_REAL_RENDER__ = false;
		files.delete('/tmp/qw-co.md');
	}

	// ---------- V. v1.0.94: wikilinks — rendering, resolving, opening, the click mapping ----------
		{
			globalThis.__DR_REAL_RENDER__ = true;
			const resolved = [];
			routeHandlers.set('/resolve', async (url) => {
				const target = new URL(url, 'http://x').searchParams.get('target');
				resolved.push(url);
				if (target === 'Ghost') return respond(404, JSON.stringify({ error: 'not found' }));
				return respond(200, JSON.stringify({ ok: true, path: '/notes/' + target + '.md' }));
			});
			files.set('/notes/Other.md', { status: 200, body: '# Other\n\n## Part Two\n\ntext' });
			const WIKI = 'see [[Other]], [[Other|the other note]], [[Other#Part Two]], [[#Local]] and ![[Other]]\n\n## Local\n';
		await openFile('/tmp/qw-wiki.md', WIKI);
			{
				const art = rootEl.querySelector('article.dr-md');
				const links = [...art.querySelectorAll('a.dr-wiki')];
			check('V-wiki: `[[Note]]`, `[[Note|alias]]`, `[[Note#Heading]]` and `[[#Heading]]` render as internal links', links.length === 4 && links.map((a) => a.textContent).join('|') === 'Other|the other note|Other#Part Two|#Local', art.innerHTML.slice(0, 300));
				check('V-wiki: the target and the heading ride on data attributes; nothing literal is left', links[0].getAttribute('data-dr-wiki-target') === 'Other' && links[2].getAttribute('data-dr-wiki-heading') === 'Part Two' && links[3].getAttribute('data-dr-wiki-target') === '' && !art.textContent.includes('[['), art.innerHTML.slice(0, 300));
				check('V-wiki: an embed shows as a reference', !!art.querySelector('.dr-wiki-embed') && art.querySelector('.dr-wiki-embed').getAttribute('data-dr-wiki-target') === 'Other');
				// `[[#Local]]` stays in the document
				let scrolled = null;
				const proto = dom.window.Element.prototype;
				const before = proto.scrollIntoView;
				proto.scrollIntoView = function fn() { scrolled = this.id; };
				links[3].dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true, cancelable: true }));
				await act(async () => { await sleep(20); });
				proto.scrollIntoView = before;
				check('V-wiki: `[[#Heading]]` scrolls inside the document, no request', scrolled === 'local' && resolved.length === 0, JSON.stringify([scrolled, resolved.length]));
				// `[[Other]]` opens the resolved note
				links[0].dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true, cancelable: true }));
				await act(async () => { await sleep(120); });
				check('V-wiki: `[[Other]]` asks the Host with the target and the referring folder, then opens the note', resolved.length === 1 && /target=Other/u.test(resolved[0]) && title() === 'Other.md', JSON.stringify([resolved, title()]));
				// `[[Other#Part Two]]` opens and jumps to the heading
				scrolled = null;
				proto.scrollIntoView = function fn() { scrolled = this.id; };
				await openFile('/tmp/qw-wiki.md', WIKI); // openFile stages the file too: pass the body again
				await act(async () => { rootEl.querySelector('article.dr-md a.dr-wiki[data-dr-wiki-heading="Part Two"]').dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true, cancelable: true })); });
				await act(async () => { await sleep(450); });
				proto.scrollIntoView = before;
				check('V-wiki: `[[Other#Part Two]]` opens the note and scrolls to its heading', title() === 'Other.md' && scrolled === 'part-two', JSON.stringify([title(), scrolled]));
				// unknown note: a status message, nothing opens
				await openFile('/tmp/qw-ghost.md', '[[Ghost]]\n');
				await act(async () => { rootEl.querySelector('article.dr-md a.dr-wiki').dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true, cancelable: true })); });
				await act(async () => { await sleep(80); });
				check('V-wiki: an unknown note is reported and nothing opens', title() === 'qw-ghost.md' && rootEl.querySelector('.dr-status')?.textContent.includes('panel.wikiNotFound'), JSON.stringify([title(), rootEl.querySelector('.dr-status')?.textContent]));
			}
			// the WYSIWYG rows
			await scene('see [[Other]] here', true);
			{
				const row = blocks()[0];
				const a = row.querySelector('a.dr-wiki');
				check('V-wiki: an idle row shows the link by its target', !!a && a.textContent === 'Other' && row.textContent.trim() === 'see Other here', row.innerHTML);
				resolved.length = 0;
				await clickEl(a, { metaKey: true });
				await act(async () => { await sleep(120); });
				check('V-wiki: ⌘-click resolves and opens, and the caret stays out of the editor', resolved.length === 1 && title() === 'Other.md' && !area(), JSON.stringify([resolved.length, title(), !!area()]));
			}
			await scene('see [[Other]] here', true);
			{
				const textNode = (root, text) => { const w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT); for (let n = w.nextNode(); n; n = w.nextNode()) if (n.nodeValue === text) return n; return null; };
				const rangeAt = (node, offset) => { const r = document.createRange(); r.setStart(node, offset); return r; };
				const row = blocks()[0];
				dom.window.document.caretRangeFromPoint = () => rangeAt(textNode(row, ' here'), 0); // on the "h" of "here": rendered offset 8
				await clickEl(row);
				await act(async () => { await sleep(30); });
				delete dom.window.document.caretRangeFromPoint;
				check('V-wiki: a click after the link lands on that character of the source (9 source characters stand for 4 rendered)', area()?.value === 'see [[Other]] here' && area().selectionStart === 13, JSON.stringify([area()?.value, area()?.selectionStart]));
			}
			await leaveEdit();
			routeHandlers.delete('/resolve');
			globalThis.__DR_REAL_RENDER__ = false;
			files.delete('/notes/Other.md');
			files.delete('/tmp/qw-wiki.md');
			files.delete('/tmp/qw-ghost.md');
		}

	// ---------- W. v1.0.95: rich-text paste turns into Markdown (both editors); plain text and code stay as they are ----------
	{
		const pasteWith = async (el, data) => {
			const ev = new dom.window.Event('paste', { bubbles: true, cancelable: true });
			ev.clipboardData = { getData: (type) => data[type] ?? '', items: [] };
			await act(async () => { el.dispatchEvent(ev); });
			await act(async () => { await sleep(40); });
			return ev.defaultPrevented;
		};
		const HTML = '<h2>Title</h2><p>Hello <b>world</b>.</p><ul><li>one</li><li>two</li></ul>';
		const PLAIN = 'Title\nHello world.\none\ntwo';
		const MD = '## Title\n\nHello **world**.\n\n- one\n- two\n';
		// the source editor
		await scene('start here', false);
		src().setSelectionRange(6, 6); // after "start "
		const prevented = await pasteWith(src(), { 'text/html': HTML, 'text/plain': PLAIN });
		check('W-paste: the source editor turns pasted HTML into Markdown at the caret; a multi-line paste breaks the line before it', prevented && src().value === 'start \n' + MD + 'here', JSON.stringify(src().value));
				check('W-paste: … and leaves the caret right after it', src().selectionStart === ('start \n' + MD).length, String(src().selectionStart));
		let kept = await pasteWith(src(), { 'text/html': 'no tags here', 'text/plain': 'no tags here' });
		check('W-paste: clipboard HTML without tags is left to the plain-text paste', kept === false && src().value === 'start \n' + MD + 'here');
		kept = await pasteWith(src(), { 'text/html': '<p>same words</p>', 'text/plain': 'same words' });
		check('W-paste: HTML that says exactly what the plain text says is not converted', kept === false && src().value === 'start \n' + MD + 'here');
		await setInput(src(), '```\ncode\n```');
		src().setSelectionRange(5, 5); // inside the fence
		kept = await pasteWith(src(), { 'text/html': HTML, 'text/plain': PLAIN });
		check('W-paste: inside a code block nothing is converted', kept === false && src().value === '```\ncode\n```');
		await setInput(src(), '<p>un</p>');
		await pasteWith(src(), { 'text/html': '<script>alert(1)</script><style>p{}</style>', 'text/plain': '' });
		check('W-paste: a clipboard holding only scripts and styles converts to nothing and stays plain', src().value === '<p>un</p>', JSON.stringify(src().value));
		await leaveEdit();
		// the WYSIWYG line editor
		await scene('start here', true);
		await clickRow('start here');
		area().setSelectionRange(6, 6);
		const preventedWw = await pasteWith(area(), { 'text/html': HTML, 'text/plain': PLAIN });
		check('W-paste: the WYSIWYG editor turns pasted HTML into Markdown and re-splits the row; text after the caret starts a new line', preventedWw && (await saveNow()) === 'start \n' + MD + 'here', JSON.stringify(await saveNow())); // the line before the paste keeps its own line (its trailing space included)
		await leaveEdit();
		await scene('start here', true);
		await clickRow('start here');
		area().setSelectionRange(0, 5); // "start" selected
		await pasteWith(area(), { 'text/html': '<p><a href="https://a.b/c">link</a></p>', 'text/plain': 'link' });
		check('W-paste: a rich-text paste replaces the selection; the rest of the line follows on a new line', (await saveNow()) === '[link](https://a.b/c)\n here', JSON.stringify(await saveNow()));
		await leaveEdit();
		await scene('```\ncode\n```', true);
		await clickEl(blocks()[0]);
		await act(async () => { await sleep(25); });
		area().setSelectionRange(5, 5);
		const inCode = await pasteWith(area(), { 'text/html': HTML, 'text/plain': PLAIN });
		check('W-paste: a code block is not converted either', inCode === false && area().value === '```\ncode\n```');
		await leaveEdit();
	}

	// ---------- X. v1.0.95: the insert menu — date, time, divider, code block, table, task, quote, link, callout ----------
	{
		const pad2 = (n) => String(n).padStart(2, '0');
		const now = new Date();
		const DATE = `${now.getFullYear()}-${pad2(now.getMonth() + 1)}-${pad2(now.getDate())}`;
		const TIME = `${pad2(now.getHours())}:${pad2(now.getMinutes())}`;
		const menu = () => rootEl.querySelector('[data-doc-reader-insert-menu]');
		const pick = async (id) => { await clickBtn(rootEl.querySelector(`[data-doc-reader-insert-item="${id}"]`)); await act(async () => { await sleep(40); }); };
		const openMenu = async () => { await clickBtn(rootEl.querySelector('[data-doc-reader-insert]')); await act(async () => { await sleep(20); }); };
		// every insert starts from a fresh scene: a programmatic edit that brings the DOM back to a value React has
		// already seen would be swallowed by React's value tracking (it cannot happen to a person typing)
		const ready = async (caret, text = 'abc', ww = true) => { await scene(text, ww); if (ww) { await clickRow(text); area().setSelectionRange(caret, caret); } else src().setSelectionRange(caret, caret); await openMenu(); };
		await scene('abc', true);
		check('X-insert: the toolbar offers the insert button while editing (not while reading)', !!rootEl.querySelector('[data-doc-reader-insert]') && !menu());
		await clickRow('abc');
		area().setSelectionRange(1, 1); // a|bc
		await openMenu();
		check('X-insert: the menu lists the nine inserts and counts as an overlay', !!menu() && menu().querySelectorAll('[data-doc-reader-insert-item]').length === 9 && menu().getAttribute('data-doc-reader-overlay') === '1', menu()?.outerHTML.slice(0, 200));
		check('X-insert: the callout item is named in the interface language — Chinese in zh / zh-tw (a reader\'s screenshot: "Callout" among Chinese items), "Callout" in en', /[\u4e00-\u9fff]/u.test(registeredLocales.zh?.['panel.insertCallout'] ?? '') && /[\u4e00-\u9fff]/u.test(registeredLocales['zh-tw']?.['panel.insertCallout'] ?? '') && registeredLocales.en?.['panel.insertCallout'] === 'Callout' && rootEl.querySelector('[data-doc-reader-insert-item="callout"]')?.textContent === 'panel.insertCallout', JSON.stringify([registeredLocales.zh?.['panel.insertCallout'], registeredLocales['zh-tw']?.['panel.insertCallout'], registeredLocales.en?.['panel.insertCallout'], rootEl.querySelector('[data-doc-reader-insert-item="callout"]')?.textContent]));
		await act(async () => { window.dispatchEvent(KEY('e', { metaKey: true })); });
		check('X-insert: ⌘E does not leave edit mode while the menu is open', !!rootEl.querySelector('article.dr-ww'));
		await act(async () => { document.dispatchEvent(new dom.window.Event('mousedown', { bubbles: true })); });
		check('X-insert: a press outside closes it', !menu());
		await openMenu();
		await act(async () => { document.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })); });
		check('X-insert: Escape closes it', !menu());
		await leaveEdit();
		await ready(1);
		await pick('date');
		check('X-insert: the date goes in at the caret and the menu closes', (await saveNow()) === `a${DATE}bc` && !menu(), JSON.stringify(await saveNow()));
		await leaveEdit();
		await ready(1);
		await pick('time');
		check('X-insert: the time', (await saveNow()) === `a${TIME}bc`, JSON.stringify(await saveNow()));
		await leaveEdit();
		await ready(1);
		await pick('divider');
		check('X-insert: a divider stands between blank lines ("a" + "---" would be a setext heading)', (await saveNow()) === 'a\n\n---\n\nbc', JSON.stringify(await saveNow()));
		await leaveEdit();
		await ready(1);
		await pick('code');
		check('X-insert: a code block goes in whole between blank lines, the caret on its empty line', (await saveNow()) === 'a\n\n```js\n\n```\n\nbc' && area()?.value === '```js\n\n```\n' && area().selectionStart === '```js\n'.length, JSON.stringify([await saveNow(), area()?.value, area()?.selectionStart]));
		await leaveEdit();
		await ready(1);
		await pick('table');
		check('X-insert: a 2 × 2 table template between blank lines, the caret in its first empty cell', (await saveNow()) === 'a\n\n| panel.insertCol 1 | panel.insertCol 2 |\n|---|---|\n|  |  |\n|  |  |\n\nbc' && area()?.selectionStart === '| panel.insertCol 1 | panel.insertCol 2 |\n|---|---|\n| '.length, JSON.stringify([await saveNow(), area()?.value, area()?.selectionStart]));
		await leaveEdit();
		await ready(2);
		await pick('callout');
		check('X-insert: a callout between blank lines with the caret after its title', (await saveNow()) === 'ab\n\n> [!note] panel.insertCalloutTitle\n\nc' && area()?.value.startsWith('> [!note] panel.insertCalloutTitle') && area().selectionStart === '> [!note] panel.insertCalloutTitle'.length, JSON.stringify([await saveNow(), area()?.value, area()?.selectionStart]));
		await leaveEdit();
		await ready(1);
		await pick('link');
		check('X-insert: a link with the caret between the parentheses', (await saveNow()) === 'a[panel.insertLinkText]()bc' && area().selectionStart === 'a[panel.insertLinkText]('.length, JSON.stringify([await saveNow(), area()?.selectionStart]));
		await openMenu();
		await pick('task');
		check('X-insert: Task runs the task toggle on the line', (await saveNow()) === '- [ ] a[panel.insertLinkText]()bc');
		await openMenu();
		await pick('quote');
		check('X-insert: Blockquote quotes the line', (await saveNow()) === '> - [ ] a[panel.insertLinkText]()bc');
		await leaveEdit();
		await ready(0);
		await pick('quote');
		check('X-insert: Blockquote puts the caret after the quote mark', (await saveNow()) === '> abc' && area().selectionStart === 2, JSON.stringify([await saveNow(), area()?.selectionStart]));
		await leaveEdit();
		// no unit active: a hint instead of an insert
		await scene('abc', true);
		await openMenu();
		await pick('date');
		check('X-insert: with no caret in the editor nothing is inserted and the status says why', btnByTitle('panel.save')?.disabled === true && rootEl.querySelector('.dr-status')?.textContent.includes('panel.insertNoCaret'), rootEl.querySelector('.dr-status')?.textContent);
		await leaveEdit();
		// the source editor
		await ready(1, 'abc', false);
		check('X-insert: the source editor has the button too', !!menu());
		await pick('date');
		check('X-insert: the source editor inserts at the caret', src().value === `a${DATE}bc`, JSON.stringify(src().value));
		await leaveEdit();
		await ready(1, 'abc', false);
		await pick('divider');
		check('X-insert: … a divider between blank lines', src().value === 'a\n\n---\n\nbc' && src().selectionStart === 6, JSON.stringify([src().value, src().selectionStart]));
		await leaveEdit();
		await ready(1, 'abc', false);
		await pick('link');
		check('X-insert: … a link with the caret between the parentheses', src().value === 'a[panel.insertLinkText]()bc' && src().selectionStart === 'a[panel.insertLinkText]('.length);
		await leaveEdit();
		await ready(2, 'abc', false);
		await pick('quote');
		check('X-insert: … a blockquote prefix on the caret\'s line, the caret carried along', src().value === '> abc' && src().selectionStart === 4, JSON.stringify([src().value, src().selectionStart]));
		await leaveEdit();
		await ready(1, 'abc', false);
		await pick('code');
		check('X-insert: … a code block between blank lines with the caret on its empty line', src().value === 'a\n\n```js\n\n```\n\nbc' && src().selectionStart === 'a\n\n```js\n'.length, JSON.stringify([src().value, src().selectionStart]));
		await leaveEdit();
		// reading mode: no button
		await scene('abc', true);
		await leaveEdit();
		check('X-insert: reading mode has no insert button', !rootEl.querySelector('[data-doc-reader-insert]'));
	}

	// ---------- Y. v1.0.96: autosave (opt-in) — two seconds after the last keystroke; a conflict stands in the way ----------
		{
			const autoPosts = [];
			let autoStatus = null; // a per-scene answer for the save route
			saveHandler = (body) => { autoPosts.push(body); return autoStatus ? autoStatus(body) : respond(200, JSON.stringify({ ok: true })); };
			const openAuto = async (settings, body) => {
				autoPosts.length = 0;
				autoStatus = null;
				files.set('/tmp/qw-auto.md', { status: 200, body });
				localStorage.setItem('dsh-doc-reader:settings', JSON.stringify(settings));
				cleanSession();
				await remount('qw-auto-' + Math.random());
				await typeIntoPath('/tmp/qw-auto.md');
				await act(async () => { await sleep(80); });
				await enterEdit();
			};
			await openAuto({ mdWysiwyg: false }, 'start');
			await setInput(src(), 'start typed');
			await act(async () => { await sleep(2300); });
			check('Y-autosave: off by default — nothing is posted', autoPosts.length === 0 && btnByTitle('panel.save')?.disabled === false, String(autoPosts.length));
			await leaveEdit();
			await openAuto({ mdWysiwyg: false, autosave: true }, 'start');
			await setInput(src(), 'start typed');
			await act(async () => { await sleep(1200); });
			check('Y-autosave: nothing after 1.2 seconds', autoPosts.length === 0);
			await setInput(src(), 'start typed more'); // a new keystroke starts the two seconds again
			await act(async () => { await sleep(1500); });
			check('Y-autosave: a new keystroke starts the two seconds again', autoPosts.length === 0);
			await act(async () => { await sleep(1000); });
			check('Y-autosave: two seconds after the last keystroke the draft is posted once, with the final text', autoPosts.length === 1 && autoPosts[0].content === 'start typed more' && autoPosts[0].baseContent === 'start', JSON.stringify(autoPosts));
			check('Y-autosave: … the status says it was automatic and the draft is clean', rootEl.querySelector('.dr-status')?.textContent.includes('panel.autoSaved') && btnByTitle('panel.save')?.disabled === true, rootEl.querySelector('.dr-status')?.textContent);
			await leaveEdit();
			// a save that meets a changed disk: the conflict bar appears, and autosave does not run into the same 409 again
			await openAuto({ mdWysiwyg: false, autosave: true }, 'start');
			files.set('/tmp/qw-auto.md', { status: 200, body: 'someone else' }); // changed behind the editor's back, change event missed
			autoStatus = (body) => (body.baseContent !== 'someone else' && body.content !== 'someone else' ? respond(409, JSON.stringify({ error: 'file changed on disk — reopen it first' })) : respond(200, JSON.stringify({ ok: true })));
			await setInput(src(), 'start typed');
			await act(async () => { await sleep(2300); });
			check('Y-autosave: a refused save raises the conflict bar', autoPosts.length === 1 && !!rootEl.querySelector('.dr-external'));
			await act(async () => { await sleep(4500); });
			check('Y-autosave: … and autosave does not run into the same 409 every two seconds', autoPosts.length === 1, String(autoPosts.length));
			dom.window.confirm = () => true;
			await clickBtn(rootEl.querySelector('[data-doc-reader-diff-open]'));
			await act(async () => { await sleep(120); });
			await clickBtn(rootEl.querySelector('[data-doc-reader-diff-mine]')); // keep mine: the disk version becomes the baseline
			await act(async () => { await sleep(2600); });
			check('Y-autosave: once the conflict is resolved autosave resumes and writes the draft over the disk version', autoPosts.length === 2 && autoPosts[1].baseContent === 'someone else' && autoPosts[1].content === 'start typed', JSON.stringify(autoPosts.map((p) => [p.baseContent, p.content])));
			saveHandler = null;
			await leaveEdit();
			files.delete('/tmp/qw-auto.md');
		}

	// ---------- Z. v1.0.98: a dropped document is uploaded into assets/ and linked (both editors) ----------
	{
		const uploads = [];
		let uploadAnswer = null; // (body) => Response-like, for the conflict case
		routeHandlers.set('/upload', async (url, opts) => {
			if (opts.method !== 'POST') return null;
			const body = JSON.parse(opts.body);
			uploads.push(body);
			if (uploadAnswer) return uploadAnswer(body);
			return respond(200, JSON.stringify({ ok: true, path: '/tmp/drop/assets/' + body.name }));
		});
		// a plain fake, like the image tests: jsdom's File has no arrayBuffer()
		const fakeFile = (name, type, text) => ({ name, type, size: text.length, arrayBuffer: async () => encoder.encode(text).buffer });
		const pdf = () => fakeFile('report.pdf', 'application/pdf', '%PDF-1.4 dropped');
		const dropOn = async (el, file) => {
			const ev = new dom.window.Event('drop', { bubbles: true, cancelable: true });
			ev.dataTransfer = { files: [file], items: [] };
			await act(async () => { el.dispatchEvent(ev); });
			await act(async () => { await sleep(60); });
			return ev.defaultPrevented;
		};
		// the source editor
		await scene('see here', false);
		src().setSelectionRange(4, 4); // after "see "
		const prevented = await dropOn(src(), pdf());
		check('Z-drop: a dropped pdf is uploaded (base64, kind file) and linked at the caret', prevented && uploads.length === 1 && uploads[0].kind === 'file' && uploads[0].name === 'report.pdf' && atob(uploads[0].data) === '%PDF-1.4 dropped' && uploads[0].dir === '/tmp' && src().value === 'see [report](assets/report.pdf)here', JSON.stringify([uploads[0] && { kind: uploads[0].kind, name: uploads[0].name, dir: uploads[0].dir }, src().value]));
		check('Z-drop: … with the caret right after the link', src().selectionStart === 'see [report](assets/report.pdf)'.length, JSON.stringify([src().selectionStart, src().selectionEnd]));
		await leaveEdit();
		// the WYSIWYG editor
		await scene('see here', true);
		await clickRow('see here');
		area().setSelectionRange(4, 4);
		uploads.length = 0;
		const preventedWw = await dropOn(area(), pdf());
		check('Z-drop: the WYSIWYG editor links the dropped document too', preventedWw && uploads.length === 1 && (await saveNow()) === 'see [report](assets/report.pdf)here', JSON.stringify(await saveNow()));
		await leaveEdit();
		// a file of that name already in assets/: linked as it is, said in the status line
		uploadAnswer = (body) => respond(409, JSON.stringify({ error: 'target exists', path: '/tmp/drop/assets/' + body.name }));
		await scene('see here', false);
		src().setSelectionRange(0, 0);
		uploads.length = 0;
		await dropOn(src(), pdf());
		check('Z-drop: an existing file is linked as it is and reported', uploads.length === 1 && src().value === '[report](assets/report.pdf)see here' && rootEl.querySelector('.dr-status')?.textContent.includes('panel.dropExists'), JSON.stringify([src().value, rootEl.querySelector('.dr-status')?.textContent]));
		await leaveEdit();
		// a name with spaces: the destination is percent-encoded, the brackets in the label dropped
		uploadAnswer = null;
		await scene('x', false);
		await dropOn(src(), fakeFile('my (notes).csv', 'text/csv', 'data'));
		check('Z-drop: a name with spaces and brackets yields a CommonMark-safe link', src().value === 'x[my (notes)](assets/my%20%28notes%29.csv)', JSON.stringify(src().value));
		await leaveEdit();
		// nothing to do: an unsupported drop is left alone
		await scene('x', false);
		uploads.length = 0;
		const html = await dropOn(src(), fakeFile('page.html', 'text/html', '<script>'));
		check('Z-drop: an html page is not taken (nothing uploaded, the drop not claimed)', html === false && uploads.length === 0 && src().value === 'x');
		await leaveEdit();
		routeHandlers.delete('/upload');
	}

	// ---------- AB. v1.0.101: backlinks — the notes whose wikilinks point at the open one ----------
	{
		const root0 = '/tmp/blnotes';
		routeHandlers.set('/config', async () => respond(200, JSON.stringify({ notesDir: root0 })));
		localStorage.setItem('dsh-doc-reader:notes-root', JSON.stringify(root0));
		const blCalls = []; // every /backlinks request: { path, signal }
		let blAnswer = { mode: 'ok', links: [], unlinked: [] }; // ok | hold | 503 | reject
		const blPending = [];
		routeHandlers.set('/backlinks', async (url, opts) => {
			blCalls.push({ path: decodeURIComponent(url.split('path=')[1] ?? ''), signal: opts.signal });
			if (blAnswer.mode === 'hold') return new Promise((resolve) => { blPending.push(resolve); });
			if (blAnswer.mode === '503') return respond(503, JSON.stringify({ error: '笔记索引失败:boom' }));
			if (blAnswer.mode === 'reject') throw new TypeError('Failed to fetch');
			return respond(200, JSON.stringify({ ok: true, links: blAnswer.links, unlinked: blAnswer.unlinked }));
		});
		const block = () => rootEl.querySelector('[data-doc-reader-backlinks]');
		const rows = () => [...rootEl.querySelectorAll('[data-doc-reader-backlinks-list] [data-doc-reader-backlink]')];
		const stage = async (name, text) => { files.set(`${root0}/${name}`, { status: 200, body: text }); await openFile(`${root0}/${name}`, text); await act(async () => { await sleep(80); }); };
		localStorage.removeItem('dsh-doc-reader:session');
		for (const k of Object.keys(localStorage)) if (k.startsWith('dsh-doc-reader:draft:')) localStorage.removeItem(k);
		blAnswer = { mode: 'hold', links: [], unlinked: [] };
		await remount('backlinks');
		await stage('week.md', '# Week\n\nthe open note\n');
		check('backlinks: while the request is pending the block shows a loading line', block()?.getAttribute('data-doc-reader-backlinks') === 'loading' && block().textContent.includes('panel.backlinksLoading') && blCalls.length === 1 && blCalls[0].path === `${root0}/week.md`, `${block()?.getAttribute('data-doc-reader-backlinks')} / ${blCalls.length}`);
		const relatedBlock = rootEl.querySelector('[data-doc-reader-related]');
		check('backlinks: the block sits in the content sidebar above the related sessions, which stay last', !!relatedBlock && block().nextElementSibling === relatedBlock && rootEl.querySelector('aside')?.lastElementChild === relatedBlock, rootEl.querySelector('aside')?.innerHTML.slice(0, 120));
		const links = [
			{ path: `${root0}/项目/Plan.md`, name: 'Plan', line: 5, heading: '安排', raw: '[[week|本周]]', text: '- [[week|本周]] 开会' },
			{ path: `${root0}/子/Notes.md`, name: 'Notes', line: 1, heading: '', raw: '![[week]]', text: '看 ![[week]] 就行' },
		];
		const unlinked = [{ path: `${root0}/日志.md`, name: '日志', line: 3, text: '本周的 week 安排' }];
		blAnswer = { mode: 'ok', links, unlinked };
		await act(async () => { blPending.splice(0).forEach((resolve) => resolve(respond(200, JSON.stringify({ ok: true, links, unlinked })))); await sleep(60); });
		check('backlinks: rows — the mentioning note, the heading it sits under, its line with the link emphasised; a count in the title',
			block()?.getAttribute('data-doc-reader-backlinks') === 'ready' && rows().length === 2 && rows()[0].getAttribute('data-doc-reader-backlink') === `${root0}/项目/Plan.md` && rows()[0].getAttribute('data-doc-reader-backlink-line') === '5'
			&& rows()[0].textContent.includes('Plan') && rows()[0].textContent.includes('§ 安排') && rows()[0].textContent.includes('[[week|本周]] 开会')
			&& rows()[0].children[1].querySelector('span')?.textContent === '[[week|本周]]' && rows()[1].textContent.includes('Notes') && !rows()[1].textContent.includes('§')
			&& block().textContent.includes('panel.backlinks') && block().textContent.includes('2'), rows().map((r) => r.textContent).join(' | '));
		check('backlinks: the plain-text mentions start collapsed', !!block().querySelector('[data-doc-reader-backlinks-unlinked-toggle]') && block().querySelector('[data-doc-reader-backlinks-unlinked-toggle]').getAttribute('aria-expanded') === 'false' && rows().length === 2 && block().textContent.includes('panel.unlinkedMentions'));
		files.set(`${root0}/项目/Plan.md`, { status: 200, body: '# Plan\n\n## 安排\n\n- [[week|本周]] 开会\n' });
		await act(async () => { rows()[0].dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
		await act(async () => { await sleep(80); });
		check('backlinks: a click opens the mentioning note', rootEl.querySelector('.dr-path')?.value === `${root0}/项目/Plan.md`, rootEl.querySelector('.dr-path')?.value);
		check('backlinks: opening the next note asks for its own links', blCalls.length >= 2 && blCalls.at(-1).path === `${root0}/项目/Plan.md`, JSON.stringify(blCalls.map((c) => c.path)));
		// back to the first note: expand the unlinked mentions
		await stage('week.md', '# Week\n\nthe open note\n');
		await act(async () => { block().querySelector('[data-doc-reader-backlinks-unlinked-toggle]').dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
		const unlinkedRows = () => [...block().querySelectorAll('button[data-doc-reader-backlink]')].filter((b) => !b.closest('[data-doc-reader-backlinks-list]'));
		check('backlinks: the mentions expand on request — the note and its line', unlinkedRows().length === 1 && unlinkedRows()[0].textContent.includes('日志') && unlinkedRows()[0].textContent.includes('本周的 week 安排') && block().querySelector('[data-doc-reader-backlinks-unlinked-toggle]').getAttribute('aria-expanded') === 'true', unlinkedRows().map((r) => r.textContent).join(' | '));
		files.set(`${root0}/日志.md`, { status: 200, body: 'a\nb\n本周的 week 安排\n' });
		await act(async () => { unlinkedRows()[0].dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
		await act(async () => { await sleep(80); });
		check('backlinks: a click on a mention opens that note', rootEl.querySelector('.dr-path')?.value === `${root0}/日志.md`, rootEl.querySelector('.dr-path')?.value);
		blAnswer = { mode: 'ok', links: [], unlinked: [] };
		await stage('lonely.md', '# Lonely\n\nnobody links here\n');
		check('backlinks: no links and no mentions read "no note links to this one"', block()?.getAttribute('data-doc-reader-backlinks') === 'ready' && rows().length === 0 && block().textContent.includes('panel.backlinksEmpty') && !block().querySelector('[data-doc-reader-backlinks-unlinked-toggle]'), block()?.textContent);
		blAnswer = { mode: '503' };
		await stage('err.md', '# Err\n\ne\n');
		check('backlinks: a 503 is one quiet line — no dialog, no alert', block()?.getAttribute('data-doc-reader-backlinks') === 'error' && block().textContent.includes('panel.backlinksUnavailable') && !rootEl.querySelector('[role="dialog"], [role="alert"]'), block()?.textContent);
		blAnswer = { mode: 'reject' };
		await stage('down.md', '# Down\n\nd\n');
		check('backlinks: a failed request is the same one line', block()?.getAttribute('data-doc-reader-backlinks') === 'error' && rows().length === 0, block()?.textContent);
		const beforeOutside = blCalls.length;
		files.set('/tmp/bl-other.md', { status: 200, body: '# Other\n\noutside\n' });
		await openFile('/tmp/bl-other.md', '# Other\n\noutside\n');
		await act(async () => { await sleep(80); });
		check('backlinks: a document outside the library shows no block and asks nothing', !block() && blCalls.length === beforeOutside, `${!!block()} / ${blCalls.length - beforeOutside}`);
		check('backlinks: the new labels exist in en / zh / zh-tw', ['en', 'zh', 'zh-tw'].every((l) => registeredLocales[l]?.['panel.backlinks'] && registeredLocales[l]?.['panel.backlinksEmpty'] && registeredLocales[l]?.['panel.backlinksUnavailable'] && registeredLocales[l]?.['panel.unlinkedMentions'] && registeredLocales[l]?.['panel.backlinksLoading']));
		routeHandlers.delete('/backlinks');
	}

	// ---------- AC. v1.0.102: `[[` autocomplete in both editors ----------
	{
		const root0 = '/tmp/acnotes';
		localStorage.setItem('dsh-doc-reader:notes-root', JSON.stringify(root0));
		const notesList = [
			{ path: `${root0}/Alpha.md`, name: 'Alpha', rel: 'Alpha' },
			{ path: `${root0}/sub/Alpha.md`, name: 'Alpha', rel: 'sub/Alpha' },
			{ path: `${root0}/Beta notes.md`, name: 'Beta notes', rel: 'Beta notes' },
			{ path: `${root0}/指南.md`, name: '指南', rel: '指南' },
			{ path: `${root0}/项目/Plan.md`, name: 'Plan', rel: '项目/Plan' },
		];
		let acCalls = 0;
		let acMode = 'ok'; // ok | fail
		routeHandlers.set('/wiki-notes', async () => { acCalls += 1; return acMode === 'fail' ? respond(502, JSON.stringify({ error: '笔记索引失败:x' })) : respond(200, JSON.stringify({ ok: true, notes: notesList })); });
		const popup = () => rootEl.querySelector('[data-doc-reader-wiki-ac]');
		const itemEls = () => [...rootEl.querySelectorAll('[data-doc-reader-wiki-ac-item]')];
		const items = () => itemEls().map((i) => i.getAttribute('data-doc-reader-wiki-ac-item'));
		const active = () => rootEl.querySelector('[data-doc-reader-wiki-ac-item].is-active')?.getAttribute('data-doc-reader-wiki-ac-item');
		const key = async (el, k, extra = {}) => { await act(async () => { el.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...extra })); }); await act(async () => { await sleep(40); }); };
		const type = async (el, text) => { await setInput(el, text); await act(async () => { await sleep(70); }); };
		// ---- the source editor ----
		await scene('see here', false);
		await type(src(), 'see [[');
		check('AC: typing `[[` opens the popup with the notes, shortest path first, the first one active', !!popup() && items().join('|') === '指南|Alpha|项目/Plan|sub/Alpha|Beta notes' && active() === '指南' && popup().getAttribute('data-doc-reader-wiki-ac') === 'link' && popup().getAttribute('data-doc-reader-overlay') === '1', items().join('|'));
		check('AC: a row shows the name and, when it lies in a folder, the folder', itemEls()[1].textContent === 'Alpha' && itemEls()[2].textContent.includes('Plan') && itemEls()[2].textContent.includes('项目'), itemEls().map((i) => i.textContent).join('|'));
		await key(src(), 'ArrowDown');
		check('AC: ↓ moves the choice', active() === 'Alpha');
		await key(src(), 'ArrowUp');
		check('AC: ↑ moves back up', active() === '指南');
		await key(src(), 'ArrowUp');
		check('AC: ↑ wraps around to the last', active() === 'Beta notes');
		await type(src(), 'see [[al');
		check('AC: what is typed filters — a name match before a path match; the list was fetched once', items().join('|') === 'Alpha|sub/Alpha' && acCalls === 1, `${items().join('|')} / ${acCalls}`);
		await key(src(), 'ArrowDown');
		await key(src(), 'Enter');
		check('AC: Enter completes — a name that is not unique in the library goes in by its path; the caret follows the brackets', src().value === 'see [[sub/Alpha]]' && src().selectionStart === 'see [[sub/Alpha]]'.length && src().selectionEnd === src().selectionStart && !popup(), JSON.stringify([src().value, src().selectionStart]));
		await type(src(), 'see [[Be');
		check('AC: the match ignores case and spaces in the name', items().join('|') === 'Beta notes', items().join('|'));
		await key(src(), 'Tab');
		check('AC: Tab completes a unique name by its name', src().value === 'see [[Beta notes]]' && !popup(), JSON.stringify(src().value));
		await type(src(), 'see ![[');
		check('AC: `![[` opens the popup as an embed', popup()?.getAttribute('data-doc-reader-wiki-ac') === 'embed');
		await key(src(), 'Enter');
		check('AC: … and the completion stays an embed', src().value === 'see ![[指南]]', JSON.stringify(src().value));
		await type(src(), 'see [[al');
		await act(async () => { itemEls()[1].dispatchEvent(new dom.window.MouseEvent('mousedown', { bubbles: true, cancelable: true })); });
		await act(async () => { await sleep(40); });
		check('AC: a click on a row completes it', src().value === 'see [[sub/Alpha]]' && !popup(), JSON.stringify(src().value));
		await type(src(), 'see [[');
		await key(src(), 'Escape');
		check('AC: Esc closes the popup and leaves the text alone', !popup() && src().value === 'see [[');
		for (const [label, text, caret] of [['inline code', 'see `[[', 7], ['a closed link', 'see [[x]]', 9], ['a heading opener', 'see [[#', 7], ['an alias bar', 'see [[a|', 8]]) {
			await setInput(src(), text);
			if (Number.isInteger(caret)) src().setSelectionRange(caret, caret);
			await act(async () => { src().dispatchEvent(new dom.window.Event('keyup', { bubbles: true })); });
			await act(async () => { await sleep(50); });
			check(`AC: no popup inside ${label}`, !popup(), text);
		}
		await setInput(src(), '```\n[[\n```');
		src().setSelectionRange(6, 6); // right after the `[[` inside the fence
		await act(async () => { src().dispatchEvent(new dom.window.Event('keyup', { bubbles: true })); });
		await act(async () => { await sleep(50); });
		check('AC: no popup inside a code block', !popup());
		await leaveEdit();
		// ---- the WYSIWYG line editor ----
		await scene('see here', true);
		await clickRow('see here');
		await type(area(), 'see [[');
		check('AC: the WYSIWYG editor opens the popup too', !!popup() && items().length === 5 && popup().getAttribute('data-doc-reader-wiki-ac') === 'link');
		await key(area(), 'Enter');
		check('AC: Enter completes in the row without adding a line', (await saveNow()) === 'see [[指南]]' && blocks().length === 1 && !popup(), JSON.stringify([await saveNow(), blocks().length]));
		await key(area(), 'z', { metaKey: true });
		await act(async () => { await sleep(60); });
		check('AC: the completion is one undo step in the WYSIWYG editor', (await saveNow()) === 'see [[', JSON.stringify(await saveNow()));
		await type(area(), 'see [[pl');
		check('AC: a path fragment matches the path', items().join('|') === '项目/Plan', items().join('|'));
		await key(area(), 'Escape');
		await leaveEdit();
		await scene('```\ncode\n```', true);
		await clickEl(blocks()[0]);
		await act(async () => { await sleep(25); });
		await setInput(area(), '```\n[[\n```');
		area().setSelectionRange(5, 5);
		await act(async () => { area().dispatchEvent(new dom.window.Event('keyup', { bubbles: true })); });
		await act(async () => { await sleep(50); });
		check('AC: no popup inside a WYSIWYG code block', !popup());
		await leaveEdit();
		// ---- the list: refetched after a change in the library; nothing without a library; quiet when the index fails ----
		const beforeChange = acCalls;
		global.window.dispatchEvent(new dom.window.CustomEvent('dsh-doc-reader:fs-change', { detail: { dir: root0 } }));
		await scene('x', false);
		await type(src(), '[[');
		check('AC: a change in the library drops the cached list', popup() && acCalls === beforeChange + 1, `${acCalls} / ${beforeChange}`);
		await leaveEdit();
		acMode = 'fail';
		global.window.dispatchEvent(new dom.window.CustomEvent('dsh-doc-reader:fs-change', {}));
		await scene('x', false);
		await type(src(), '[[');
		check('AC: a failing index is quiet — no popup, no error flash', !popup() && !rootEl.querySelector('.dr-status')?.textContent.includes('笔记索引失败'), rootEl.querySelector('.dr-status')?.textContent);
		await leaveEdit();
		acMode = 'ok';
		localStorage.removeItem('dsh-doc-reader:notes-root');
		routeHandlers.set('/config', async () => respond(200, JSON.stringify({ notesDir: '' }))); // no library configured (the scene reads the config)
		const beforeNone = acCalls;
		await scene('x', false);
		await type(src(), '[[');
		check('AC: with no notes library nothing opens and nothing is fetched', !popup() && acCalls === beforeNone);
		await leaveEdit();
		routeHandlers.set('/config', async () => respond(200, JSON.stringify({ notesDir: '/tmp/blnotes' }))); // back to what the backlinks scenes left
		check('AC: the label exists in en / zh / zh-tw', ['en', 'zh', 'zh-tw'].every((l) => registeredLocales[l]?.['panel.wikiAc']));
		routeHandlers.delete('/wiki-notes');
	}

	// ---------- AD. v1.0.102: the reader's own title rename says when links followed ----------
	{
		await scene('x', false);
		await leaveEdit();
		const setter = Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value').set;
		const renameTo = async (name, wiki) => {
			routeHandlers.set('/rename', async (url, opts) => respond(200, JSON.stringify({ ok: true, path: `/tmp/${name}.md`, ...(wiki ? { wiki } : {}) })));
			files.set(`/tmp/${name}.md`, { status: 200, body: 'x' });
			await act(async () => { rootEl.querySelector('.dr-rename-btn').dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
			const input = rootEl.querySelector('.dr-rename-input');
			await act(async () => { setter.call(input, name); input.dispatchEvent(new dom.window.Event('input', { bubbles: true })); });
			await act(async () => { input.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); });
			await act(async () => { await sleep(60); });
			return rootEl.querySelector('.dr-status')?.textContent ?? '';
		};
		const withLinks = await renameTo('ad-rename', { files: 2, links: 3 });
		check('rename flash: when links followed the note the status line says how many', withLinks.includes('panel.renameDone') && withLinks.includes('panel.wikiLinksUpdated'), withLinks); // the suite's t() returns bare keys: the {n} substitution is the dictionary's
		const without = await renameTo('ad-rename2', { files: 0, links: 0 });
		check('rename flash: … and stays quiet when there was nothing to move', without.includes('panel.renameDone') && !without.includes('panel.wikiLinksUpdated'), without);
		routeHandlers.delete('/rename');
		check('rename flash: the label exists in en / zh / zh-tw', ['en', 'zh', 'zh-tw'].every((l) => registeredLocales[l]?.['panel.wikiLinksUpdated'] && registeredLocales[l]?.['panel.wikiLinksUpdated'].includes('{n}')));
	}

	// ---------- AE. v1.0.103: embeds — `![[Note]]`, `![[Note#Heading]]`, `![[#Heading]]`, `![[image]]`, `![[file]]` ----------
	{
		globalThis.__DR_REAL_RENDER__ = true;
		const emRoot = '/tmp/em';
		const emCalls = []; // every /embed request: { target, heading, from }
		routeHandlers.set('/embed', async (url) => {
			const q = new URLSearchParams(url.slice(url.indexOf('?') + 1));
			emCalls.push({ target: q.get('target'), heading: q.get('heading') || '', from: q.get('from') || '' });
			const ok = (body) => respond(200, JSON.stringify({ ok: true, ...body }));
			if (q.get('target') === 'Other' && q.get('heading') === 'Part') return ok({ kind: 'note', path: `${emRoot}/Other.md`, heading: 'Part', markdown: 'Section body' });
			if (q.get('target') === 'Other') return ok({ kind: 'note', path: `${emRoot}/Other.md`, markdown: '# Other\n\nContent of other.\n\n![[Third]]\n' });
			if (q.get('target') === 'Third') return ok({ kind: 'note', path: `${emRoot}/sub/Third.md`, markdown: '---\ntitle: third\n---\nThird **bold** text' });
			if (q.get('target') === 'Loop') return ok({ kind: 'note', path: `${emRoot}/Loop.md`, markdown: 'loop start\n\n![[LoopBack]]' });
			if (q.get('target') === 'LoopBack') return ok({ kind: 'note', path: `${emRoot}/LoopBack.md`, markdown: 'back\n\n![[Loop]]' });
			if (q.get('target') === 'pic.png') return ok({ kind: 'image', path: `${emRoot}/assets/pic.png` });
			if (q.get('target') === 'doc.pdf') return ok({ kind: 'file', path: `${emRoot}/doc.pdf` });
			if (q.get('target') === 'Odd') return respond(200, '{}'); // a malformed answer
			return respond(404, JSON.stringify({ error: 'not found' }));
		});
		files.set(`${emRoot}/Other.md`, { status: 200, body: '# Other\n\nContent of other.\n' });
		const emPath = `${emRoot}/host.md`;
		const DOC = 'before\n\n![[Other]]\n\n![[Other#Part]]\n\n![[#Local]]\n\n![[pic.png]]\n\n![[doc.pdf]]\n\n![[Ghost]]\n\n![[Odd]]\n\n`![[Other]]` stays in code\n\n```\n![[Other]]\n```\n\n## Local\n\nlocal section text\n';
		await openFile(emPath, DOC);
		const art = rootEl.querySelector('article.dr-md');
		const cards = [...art.querySelectorAll('.dr-embed')];
		check('EM: a note embed renders in place — a title that names the note, the note as its body', cards.length === 4 && cards[0].querySelector('.dr-embed-title')?.textContent === 'Other' && cards[0].querySelector('.dr-embed-title').getAttribute('data-dr-open-path') === `${emRoot}/Other.md` && cards[0].querySelector('.dr-embed-body').textContent.includes('Content of other.'), art.innerHTML.slice(0, 400));
		check('EM: … a nested embed renders too, and the embedded note\'s front matter stays out', cards[1].querySelector('.dr-embed-title')?.textContent === 'Third' && cards[1].querySelector('.dr-embed-body strong')?.textContent === 'bold' && !cards[1].textContent.includes('title: third'), cards[1]?.outerHTML.slice(0, 300));
		const section = cards.find((c) => c.querySelector('.dr-embed-title')?.textContent === 'Other › Part');
		check('EM: `![[Note#Heading]]` shows that section', !!section && section.querySelector('.dr-embed-body').textContent.trim() === 'Section body', section?.outerHTML.slice(0, 200));
		const local = cards.find((c) => c.querySelector('.dr-embed-title')?.getAttribute('data-dr-open-path') === emPath);
		check('EM: `![[#Heading]]` shows a section of the note itself', !!local && local.querySelector('.dr-embed-title').textContent.includes('Local') && local.querySelector('.dr-embed-body').textContent.trim() === 'local section text', local?.outerHTML.slice(0, 200));
		check('EM: the embedded note\'s headings carry ids of their own', !!cards[0].querySelector('[id^="dr-embed-"]'), cards[0].querySelector('.dr-embed-body')?.innerHTML.slice(0, 120));
		check('EM: an image embed is an image; another file is a link that opens it', [...art.querySelectorAll('img')].some((img) => decodeURIComponent(img.getAttribute('src') ?? '').endsWith('/tmp/em/assets/pic.png')) && art.querySelector('a.dr-embed-file')?.getAttribute('data-dr-open-path') === `${emRoot}/doc.pdf` && art.querySelector('a.dr-embed-file').textContent === 'doc.pdf');
		check('EM: what cannot be resolved — a miss or a malformed answer — stays the reference it was', art.querySelectorAll('.dr-wiki-embed').length === 2 && !art.querySelector('.dr-embed-file[data-dr-open-path=""]'), art.innerHTML.slice(0, 300));
		check('EM: an embed in inline code or a fence is code', art.querySelector('code')?.textContent === '![[Other]]' && [...art.querySelectorAll('pre')].some((p) => p.textContent.includes('![[Other]]')) && !art.querySelector('code .dr-embed, pre .dr-embed'));
		check('EM: every distinct embed was asked for once, with the referring note named', emCalls.length === 7 && emCalls.every((c) => c.from === emPath || c.from === `${emRoot}/Other.md`) && emCalls.some((c) => c.target === 'Third' && c.from === `${emRoot}/Other.md`), JSON.stringify(emCalls));
		await act(async () => { cards[0].querySelector('.dr-embed-title').dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true, cancelable: true })); });
		await act(async () => { await sleep(80); });
		check('EM: a click on the title opens the embedded note', rootEl.querySelector('.dr-path')?.value === `${emRoot}/Other.md`, rootEl.querySelector('.dr-path')?.value);
		// a loop: the note already being shown is left as a reference, nothing spins
		files.set(`${emRoot}/loop.md`, { status: 200, body: '![[Loop]]\n' });
		await openFile(`${emRoot}/loop.md`, '![[Loop]]\n');
		{ const a2 = rootEl.querySelector('article.dr-md');
			check('EM: a loop stops — the note already on show stays a reference', a2.querySelectorAll('.dr-embed').length === 2 && !!a2.querySelector('.dr-embed .dr-embed .dr-wiki-embed'), a2.innerHTML.slice(0, 300)); }
		// ---- the WYSIWYG pane ----
		await scene('![[Other]]\n\nplain text', true);
		await act(async () => { await sleep(150); });
		const card = () => rootEl.querySelector('article.dr-ww [data-ww-embed]');
		check('EM (WYSIWYG): an idle embed line shows the embedded content as a card', !!card() && card().getAttribute('data-ww-unit') === '0' && card().querySelector('.dr-embed-title')?.textContent === 'Other' && card().textContent.includes('Content of other.') && !card().textContent.includes('![['), card()?.outerHTML.slice(0, 200));
		await act(async () => { card().querySelector('.dr-embed-body').dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true, cancelable: true })); });
		await act(async () => { await sleep(80); });
		check('EM (WYSIWYG): a click on the card edits the embed\'s own line, the caret at its end', area()?.value === '![[Other]]' && area().selectionStart === 10 && !card(), JSON.stringify([area()?.value, area()?.selectionStart]));
		check('EM (WYSIWYG): … the document was not changed by the click', btnByTitle('panel.save')?.disabled === true);
		await leaveEdit();
		await scene('![[Other]]\n\nplain text', true);
		await act(async () => { await sleep(150); });
		await act(async () => { card().querySelector('.dr-embed-title').dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true, cancelable: true, metaKey: true })); });
		await act(async () => { await sleep(80); });
		check('EM (WYSIWYG): ⌘-click on the card\'s title opens the embedded note', rootEl.querySelector('.dr-path')?.value === `${emRoot}/Other.md`, rootEl.querySelector('.dr-path')?.value);
		// a missing note stays a chip and an embed inside a fence is not a card
		await scene('![[Ghost]]\n\n```\n![[Other]]\n```\n', true);
		await act(async () => { await sleep(150); });
		check('EM (WYSIWYG): a missing note stays a reference and an embed inside a fence is not a card', !card() && rootEl.querySelector('article.dr-ww .dr-wiki-embed')?.textContent.includes('Ghost') && rootEl.querySelector('article.dr-ww pre')?.textContent.includes('![[Other]]'));
		await leaveEdit();
		for (const k of [`${emRoot}/host.md`, `${emRoot}/loop.md`]) files.delete(k);
		routeHandlers.delete('/embed');
		globalThis.__DR_REAL_RENDER__ = false;
	}

	// ---------- AF. v1.0.104: the third performance & stability review (2026-11-29) — its findings stay fixed ----------
	{
		const readJsonProbe = (ls, key, fallback) => { try { const v = JSON.parse(ls.getItem(key)); return v === null || v === undefined ? fallback : v; } catch { return fallback; } };
		// ---- the autocomplete popup belongs to its own editor ----
		const acRoot = '/tmp/afnotes';
		localStorage.setItem('dsh-doc-reader:notes-root', JSON.stringify(acRoot));
		routeHandlers.set('/config', async () => respond(200, JSON.stringify({ notesDir: acRoot })));
		routeHandlers.set('/wiki-notes', async () => respond(200, JSON.stringify({ ok: true, notes: [
			{ path: `${acRoot}/Alpha.md`, name: 'Alpha', rel: 'Alpha' }, { path: `${acRoot}/指南.md`, name: '指南', rel: '指南' }, { path: `${acRoot}/odd.md`, name: 'a]b|c', rel: 'a]b|c' },
		] })));
		const popup = () => rootEl.querySelector('[data-doc-reader-wiki-ac]');
		const acItems = () => [...rootEl.querySelectorAll('[data-doc-reader-wiki-ac-item]')].map((i) => i.getAttribute('data-doc-reader-wiki-ac-item'));
		const other = document.createElement('textarea');
		document.body.appendChild(other);
		await scene('see here', false);
		src().focus();
		await setInput(src(), 'see [[');
		await act(async () => { await sleep(70); });
		check('AF-ac: a name with ] | # [ is not offered (the link it makes would not resolve back)', popup() && !acItems().includes('a]b|c') && acItems().includes('指南'), acItems().join('|'));
		await act(async () => { other.focus(); await sleep(30); });
		const evEnter = new dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true });
		await act(async () => { other.dispatchEvent(evEnter); });
		check('AF-ac: the focus moving to another field (the DSH composer) closes the popup — the Enter there is not swallowed, the reader text is untouched', !popup() && evEnter.defaultPrevented === false && src().value === 'see [[', JSON.stringify([!!popup(), evEnter.defaultPrevented, src().value]));
		src().focus();
		await setInput(src(), 'see [[');
		await act(async () => { await sleep(70); });
		check('AF-ac: … and the popup opens again in its own editor', !!popup());
		await leaveEdit();
		await scene('see here', true);
		await clickRow('see here');
		await setInput(area(), 'see [[');
		await act(async () => { await sleep(70); });
		check('AF-ac (WYSIWYG): the popup opens', !!popup());
		await act(async () => { other.focus(); await sleep(30); });
		const evTab = new dom.window.KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true });
		await act(async () => { other.dispatchEvent(evTab); });
		check('AF-ac (WYSIWYG): the focus moving elsewhere closes it; a Tab there is not swallowed and completes nothing', !popup() && evTab.defaultPrevented === false && area()?.value === 'see [[', JSON.stringify([!!popup(), evTab.defaultPrevented, area()?.value]));
		other.remove();
		await leaveEdit();
		routeHandlers.delete('/wiki-notes');

		// ---- embeds: the first paint does not wait; the requests go together, with a deadline; code stays code ----
		globalThis.__DR_REAL_RENDER__ = true;
		const emRoot = '/tmp/afem';
		let emDelay = 0;
		let emHang = false;
		const emCalls = [];
		const NOTES = {
			host: '# host\n\n![[host]]\n\n![[#Sec]]\n\n## Sec\n\nsection of host\n',
			Inner: '# Inner\n\n![[#Part]]\n\n## Part\n\npart body\n\n![](pic.png)\n',
			D1: '# D1\n\nd1\n\n![[D2]]\n', D2: 'd2\n\n![[D3]]\n', D3: 'd3\n\n![[D4]]\n', D4: 'd4\n\n![[D5]]\n', D5: 'd5 deep\n',
			'Re(a+b)': '# Re\n\n## (a+b) *x*\n\nregex heading body\n',
		};
		routeHandlers.set('/embed', async (url, opts) => {
			const q = new URLSearchParams(url.slice(url.indexOf('?') + 1));
			const target = q.get('target'), heading = q.get('heading') || '', from = q.get('from') || '';
			emCalls.push({ target, heading, from });
			if (emHang && target === 'Hang') { await new Promise((_, reject) => { opts.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError'))); setTimeout(() => reject(new Error('never')), 60000); }); }
			if (emDelay) await sleep(emDelay);
			const ok = (body) => respond(200, JSON.stringify({ ok: true, ...body }));
			if (target.startsWith('N')) return ok({ kind: 'note', path: `${emRoot}/${target}.md`, markdown: `body of ${target}\n` });
			if (!NOTES[target]) return respond(404, JSON.stringify({ error: 'not found' }));
			return ok({ kind: 'note', path: target === 'Inner' ? `${emRoot}/sub/Inner.md` : `${emRoot}/${target}.md`, heading, markdown: NOTES[target] });
		});
		const art = () => rootEl.querySelector('article.dr-md');
		const cards = () => [...(art()?.querySelectorAll('.dr-embed') ?? [])];
		const settle = async (pred, ms = 15000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { await act(async () => { await sleep(20); }); if (pred()) break; } return Date.now() - t0; };
		// the first paint comes at once; the cards follow
		emDelay = 400;
		await openFile(`${emRoot}/p.md`, '# Title\n\nFirst paragraph.\n\n![[Inner]]\n\nLast paragraph.\n');
		await act(async () => { await sleep(120); });
		check('AF-embed: the note shows at once — the embed is a reference until it is answered (the view used to stay blank until every embed was in)', !!art() && art().textContent.includes('First paragraph.') && art().querySelectorAll('.dr-wiki-embed').length === 1 && cards().length === 0, art()?.textContent.slice(0, 80));
		await settle(() => cards().length >= 2, 5000);
		check('AF-embed: … then the answered embeds take the references\' place', cards().length === 2 && art().textContent.includes('part body') && art().querySelectorAll('.dr-wiki-embed').length === 0, `${art().innerHTML.slice(0, 900)} chips=${[...(art()?.querySelectorAll('.dr-wiki-embed') ?? [])].map((c) => c.textContent).join('|')}`);
		emDelay = 0;
		// together, not one after another
		emDelay = 60; emCalls.length = 0;
		await openFile(`${emRoot}/many.md`, Array.from({ length: 10 }, (_, i) => `![[N${i}]]`).join('\n\n'));
		const elapsed = await settle(() => cards().length >= 10, 15000);
		check('AF-embed: ten embeds answered after 60 ms each are all in well under the 600 ms a serial fetch took', cards().length === 10 && elapsed < 450, `${elapsed}ms cards=${cards().length} calls=${emCalls.length}`);
		// a request that never answers gives up; the rest is not held hostage
		emDelay = 0; emHang = true; emCalls.length = 0;
		const realTimeout = AbortSignal.timeout;
		AbortSignal.timeout = (ms) => realTimeout(Math.min(ms, 60));
		await openFile(`${emRoot}/hang.md`, '![[Hang]]\n\n![[Inner]]\n');
		await settle(() => cards().length >= 1, 5000);
		await act(async () => { await sleep(300); });
		AbortSignal.timeout = realTimeout;
		emHang = false;
		check('AF-embed: an embed that is not answered in time stays a reference — the others show, the note is whole', cards().length >= 1 && art().textContent.includes('Hang') && !!art() && !!rootEl.querySelector('.dr-panel'), `${cards().length} ${art()?.textContent.slice(0, 60)}`);
		// an image inside the embedded note resolves against THAT note's folder
		const innerImg = art().querySelector('.dr-embed img');
		check('AF-embed: an image inside the embedded note is loaded from the embedded note\'s own folder (its images used to be broken)', !!innerImg && decodeURIComponent(innerImg.getAttribute('src') ?? '').includes('/tmp/afem/sub/pic.png'), innerImg?.getAttribute('src'));
		// a self-embed is not nested; four levels nest and the fifth stays a reference; a `![[#Heading]]` belongs to the note it is written in
		await openFile(`${emRoot}/host.md`, NOTES.host);
		await settle(() => cards().length >= 1, 800);
		check('AF-embed: a self-embed does not nest the note inside itself (the WYSIWYG rule, now the reading view\'s too)', !cards().some((c) => c.querySelector('.dr-embed-title')?.textContent === 'host') && cards().some((c) => c.querySelector('.dr-embed-title')?.textContent === 'host › Sec'), cards().map((c) => c.querySelector('.dr-embed-title')?.textContent).join('|'));
		await openFile(`${emRoot}/d.md`, '![[D1]]\n\n![[Inner]]\n');
		await settle(() => cards().length >= 5, 6000);
		const titles = cards().map((c) => c.querySelector('.dr-embed-title')?.textContent);
		check('AF-embed: four levels nest, the fifth stays a reference', titles.includes('D1') && titles.includes('D2') && titles.includes('D3') && titles.includes('D4') && !titles.includes('D5') && !!art().querySelector('.dr-embed .dr-wiki-embed'), titles.join('|'));
		check('AF-embed: `![[#Part]]` inside the embedded note is a section of THAT note', titles.includes('Inner › Part') && cards().some((c) => c.querySelector('.dr-embed-title')?.textContent === 'Inner › Part' && c.parentElement?.closest('.dr-embed') && c.querySelector('.dr-embed-body')?.textContent.includes('part body')), titles.join('|'));
		await openFile(`${emRoot}/re.md`, '![[Re(a+b)#(a+b) *x*]]\n');
		await settle(() => cards().length >= 1, 3000);
		check('AF-embed: a heading with regex metacharacters is found', cards()[0]?.querySelector('.dr-embed-body')?.textContent.includes('regex heading body'), cards()[0]?.outerHTML.slice(0, 160));
		// a literal marker in the text is not mistaken for a placeholder
		await openFile(`${emRoot}/lit.md`, '![[Inner]]\n\n@@DREMBED0@@\n\n![[D1]]\n');
		await settle(() => cards().length >= 3, 6000);
		check('AF-embed: a document that literally contains "@@DREMBED0@@" keeps it as text', art().textContent.includes('@@DREMBED0@@') && cards().filter((c) => !c.parentElement?.closest('.dr-embed')).length === 2, art()?.textContent.slice(0, 120));
		// the answer is shared: the same embeds are not asked for twice until the library changes
		await openFile(`${emRoot}/host.md`, NOTES.host); // another document in between: the next open is a fresh view
		await settle(() => cards().length >= 1, 800);
		emCalls.length = 0;
		await openFile(`${emRoot}/lit.md`, '![[Inner]]\n\n![[D1]]\n');
		await settle(() => cards().length >= 3, 6000);
		check('AF-embed: an embed answered a moment ago is not asked for again (a one-minute cache)', emCalls.length === 0, JSON.stringify(emCalls.map((c) => c.target)));
		global.window.dispatchEvent(new dom.window.CustomEvent('dsh-doc-reader:fs-change', { detail: { dir: emRoot } }));
		await openFile(`${emRoot}/host.md`, NOTES.host);
		await settle(() => cards().length >= 1, 800);
		await openFile(`${emRoot}/lit.md`, '![[Inner]]\n\n![[D1]]\n');
		await settle(() => emCalls.length > 0 && cards().length >= 3, 6000);
		check('AF-embed: … a change in the library drops the cache', emCalls.length >= 2, JSON.stringify(emCalls.map((c) => c.target)));
		// the WYSIWYG pane: a miss is asked again after a while
		let ghostOk = false;
		const savedEmbed = routeHandlers.get('/embed');
		routeHandlers.set('/embed', async (url, opts) => { const q = new URLSearchParams(url.slice(url.indexOf('?') + 1)); if (q.get('target') === 'Ghost') { emCalls.push({ target: 'Ghost' }); return ghostOk ? respond(200, JSON.stringify({ ok: true, kind: 'note', path: `${emRoot}/Ghost.md`, markdown: 'now here' })) : respond(404, JSON.stringify({ error: 'not found' })); } return savedEmbed(url, opts); });
		await scene('![[Ghost]]\n\nplain text', true);
		await act(async () => { await sleep(150); });
		const wwCard = () => rootEl.querySelector('article.dr-ww [data-ww-embed]');
		check('AF-embed (WYSIWYG): a missing note stays a reference', !wwCard() && !!rootEl.querySelector('article.dr-ww .dr-wiki-embed'));
		const realNow = Date.now;
		Date.now = () => realNow() + 31000; ghostOk = true;
		await clickRow('plain text');
		await setInput(area(), 'plain text!');
		await act(async () => { await sleep(200); });
		Date.now = realNow;
		check('AF-embed (WYSIWYG): … and is asked again later — the note exists now, the card shows (it used to stay a reference for the whole session)', !!wwCard() && wwCard().textContent.includes('now here'), `${wwCard()?.textContent.slice(0, 60)} ghostCalls=${emCalls.filter((c) => c.target === 'Ghost').length} area=${!!area()}`);
		await leaveEdit();
		globalThis.__DR_REAL_RENDER__ = false;
		routeHandlers.delete('/embed');
		for (const k of Object.keys(localStorage)) if (k.startsWith('dsh-doc-reader:draft:')) localStorage.removeItem(k);

		// ---- decoding: like the Host — one bad byte is not GBK, UTF-16 is known by its BOM ----
		{
			const enc = new TextEncoder();
			const bad = new Uint8Array([...enc.encode('# 我的笔记\n\n这是一段正常的中文内容。\n'), 0xff, ...enc.encode('\n第二段也是中文。\n')]);
			await openFile('/tmp/af-bad.md', bad.buffer);
			await act(async () => { await sleep(60); });
			const text = rootEl.querySelector('article.dr-md')?.textContent ?? '';
			check('AF-decode: a UTF-8 file with one bad byte reads as UTF-8 with one U+FFFD (it used to come out as GBK mojibake)', text.includes('我的笔记') && text.includes('第二段也是中文') && (text.match(/\uFFFD/gu) ?? []).length === 1 && !text.includes('鎴'), text.slice(0, 60));
			const utf16 = Buffer.from('# 标题\n正文\n', 'utf16le');
			const withBom = new Uint8Array(2 + utf16.length); withBom[0] = 0xff; withBom[1] = 0xfe; withBom.set(utf16, 2);
			await openFile('/tmp/af-utf16.md', withBom.buffer);
			await act(async () => { await sleep(60); });
			const text16 = rootEl.querySelector('article.dr-md')?.textContent ?? '';
			check('AF-decode: a UTF-16 file (BOM) reads as text', text16.includes('标题') && text16.includes('正文') && !text16.includes('\uFFFD'), text16.slice(0, 40));
			files.delete('/tmp/af-bad.md'); files.delete('/tmp/af-utf16.md');
		}
		// ---- saving: the editor keeps its focus; a stash written during a save stays; a late answer lands on nobody ----
		const autoPosts = [];
		let saveAnswer = null; // (body) => Response | null
		saveHandler = (body) => { autoPosts.push(body); return saveAnswer ? saveAnswer(body) : respond(200, JSON.stringify({ ok: true })); };
		const openMode = async (settings, path, body) => {
			autoPosts.length = 0; saveAnswer = null;
			files.set(path, { status: 200, body });
			localStorage.setItem('dsh-doc-reader:settings', JSON.stringify(settings));
			cleanSession();
			await remount('af-' + Math.random());
			await typeIntoPath(path);
			await act(async () => { await sleep(80); });
			await enterEdit();
		};
		await openMode({ mdWysiwyg: false }, '/tmp/af-focus.md', 'start');
		src().focus();
		await setInput(src(), 'start typed');
		let release = null;
		saveAnswer = () => new Promise((resolve) => { release = () => resolve(respond(200, JSON.stringify({ ok: true }))); });
		await clickBtn(btnByTitle('panel.save'));
		await act(async () => { await sleep(30); });
		const during = { disabled: src().disabled, readOnly: src().readOnly, active: document.activeElement === src() };
		await act(async () => { release(); await sleep(60); });
		check('AF-save: the source editor is neither disabled nor read-only while a save is in flight (a disabled textarea loses the focus in Chromium; read-only dropped the keystrokes typed during the save — v1.0.129)', during.disabled === false && during.readOnly === false && during.active && document.activeElement === src() && src().readOnly === false, JSON.stringify(during));
		// a stash written while a save is in flight holds newer text: it stays
		await openMode({ mdWysiwyg: false }, '/tmp/af-slow.md', 'v1');
		await setInput(src(), 'v2');
		release = null;
		saveAnswer = () => new Promise((resolve) => { release = () => resolve(respond(200, JSON.stringify({ ok: true }))); });
		await clickBtn(btnByTitle('panel.save'));
		await act(async () => { await sleep(20); });
		await setInput(src(), 'v3 typed during the save');
		const slowPath = '/tmp/af-slow.md';
		dom.window.confirm = () => true;
		await openFile('/tmp/af-other.md', 'other');
		await act(async () => { await sleep(60); });
		await act(async () => { release(); await sleep(80); });
		const stash = readJsonProbe(localStorage, `dsh-doc-reader:draft:${slowPath}`);
		check('AF-save: text typed during a save and stashed by leaving the note survives the save\'s late answer (it used to be deleted as "saved")', (typeof stash === 'string' ? stash : stash?.text) === 'v3 typed during the save', JSON.stringify(stash));
		for (const k of Object.keys(localStorage)) if (k.startsWith('dsh-doc-reader:draft:')) localStorage.removeItem(k);
		// a 409 that comes back after the document was switched raises no conflict bar on the next document
		await openMode({ mdWysiwyg: false }, '/tmp/af-late.md', 'a');
		await setInput(src(), 'a2');
		release = null;
		saveAnswer = () => new Promise((resolve) => { release = () => resolve(respond(409, JSON.stringify({ error: 'file changed on disk — reopen it first' }))); });
		await clickBtn(btnByTitle('panel.save'));
		await act(async () => { await sleep(20); });
		await openFile('/tmp/af-next.md', 'next');
		await act(async () => { await sleep(60); });
		await act(async () => { release(); await sleep(200); });
		check('AF-save: a late 409 for the document left behind raises no conflict bar over the new one', !rootEl.querySelector('.dr-external') && rootEl.querySelector('.dr-path')?.value === '/tmp/af-next.md', rootEl.querySelector('.dr-external')?.textContent ?? '');
		for (const k of Object.keys(localStorage)) if (k.startsWith('dsh-doc-reader:draft:')) localStorage.removeItem(k);
		// a CRLF file: the diff and the merge compare like with like
		await openMode({ mdWysiwyg: false }, '/tmp/af-crlf.md', 'a\r\nb\r\nc\r\n');
		files.set('/tmp/af-crlf.md', { status: 200, body: 'a\r\nB2\r\nc\r\n' }); // someone changed line 2 on disk
		await setInput(src(), 'a\r\nb\r\nc2\r\n');
		saveAnswer = (body) => (body.baseContent === 'a\r\nB2\r\nc\r\n' ? respond(200, JSON.stringify({ ok: true })) : respond(409, JSON.stringify({ error: 'file changed on disk — reopen it first' })));
		await clickBtn(btnByTitle('panel.save'));
		await act(async () => { await sleep(120); });
		const barShown = !!rootEl.querySelector('.dr-external');
		await clickBtn(rootEl.querySelector('[data-doc-reader-diff-open]'));
		await act(async () => { await sleep(150); });
		const diffCount = rootEl.querySelector('[data-doc-reader-diff-count]')?.textContent ?? '';
		await clickBtn(rootEl.querySelector('[data-doc-reader-diff-merge]'));
		await act(async () => { await sleep(200); });
		check('AF-merge: a CRLF file changed on both sides merges line by line — the other side\'s change is kept, no conflict', barShown && src().value === 'a\nB2\nc2\n' && !rootEl.querySelector('[data-doc-reader-diff-merged]')?.textContent.includes('panel.diffMergedConflicts') && /2|1/u.test(diffCount) && !/3/u.test(diffCount), JSON.stringify([src().value, diffCount]));
		autoPosts.length = 0;
		await clickBtn(btnByTitle('panel.save'));
		await act(async () => { await sleep(80); });
		check('AF-merge: … and the save writes the file\'s own line endings back', autoPosts[0]?.content === 'a\r\nB2\r\nc2\r\n' && autoPosts[0]?.baseContent === 'a\r\nB2\r\nc\r\n', JSON.stringify(autoPosts[0]));
		// autosave: not during an IME composition; a failed attempt is not retried every two seconds; a conflict cleared by a save lets it run again
		await openMode({ mdWysiwyg: false, autosave: true }, '/tmp/af-auto.md', 'start');
		src().dispatchEvent(new dom.window.Event('compositionstart', { bubbles: true }));
		await setInput(src(), 'piny');
		await act(async () => { await sleep(2300); });
		check('AF-autosave: nothing is saved while an IME composition is under way', autoPosts.length === 0, String(autoPosts.length));
		src().dispatchEvent(new dom.window.Event('compositionend', { bubbles: true }));
		await act(async () => { await sleep(2300); });
		check('AF-autosave: … two seconds after the composition ends, the finished text is saved', autoPosts.length === 1 && autoPosts[0].content === 'piny', JSON.stringify(autoPosts.map((p) => p.content)));
		await openMode({ mdWysiwyg: false, autosave: true }, '/tmp/af-gone.md', 'start');
		saveAnswer = () => respond(404, JSON.stringify({ error: 'file not found' }));
		await setInput(src(), 'typed');
		await act(async () => { await sleep(2300); });
		await act(async () => { await sleep(4500); });
		check('AF-autosave: a failed attempt (the file is gone) is not retried every two seconds for as long as the note stays dirty', autoPosts.length === 1, String(autoPosts.length));
		saveAnswer = () => respond(200, JSON.stringify({ ok: true }));
		await setInput(src(), 'typed again');
		await act(async () => { await sleep(2300); });
		check('AF-autosave: … the next keystroke lets it try again', autoPosts.length === 2, String(autoPosts.length));
		await openMode({ mdWysiwyg: false, autosave: true }, '/tmp/af-conflict.md', 'start');
		let disk = 'someone else';
		files.set('/tmp/af-conflict.md', { status: 200, body: disk });
		saveAnswer = (body) => (body.content === disk ? respond(200, JSON.stringify({ ok: true, unchanged: true })) : respond(409, JSON.stringify({ error: 'file changed on disk — reopen it first' })));
		await setInput(src(), 'mine');
		await act(async () => { await sleep(2300); });
		const bar = rootEl.querySelector('.dr-external');
		const keepBtn = bar && [...bar.querySelectorAll('button')].find((b) => b.textContent === 'panel.keepEditing');
		await act(async () => { keepBtn?.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); await sleep(40); });
		check('AF-autosave: "继续编辑" on the conflict bar says that autosave stands back', !rootEl.querySelector('.dr-external') && rootEl.querySelector('.dr-status')?.textContent.includes('panel.autosavePaused'), rootEl.querySelector('.dr-status')?.textContent ?? '');
		disk = 'mine'; // the other side's version now equals the draft (e.g. it was reloaded elsewhere): the next save goes through
		await clickBtn(btnByTitle('panel.save'));
		await act(async () => { await sleep(150); });
		autoPosts.length = 0;
		await setInput(src(), 'mine and more');
		await act(async () => { await sleep(2300); });
		check('AF-autosave: a save that goes through clears the conflict — autosave runs again (it used to stay off for the rest of the session)', autoPosts.length === 1 && autoPosts[0].content === 'mine and more', JSON.stringify(autoPosts.map((p) => [p.content, p.baseContent])));
		saveHandler = null;
		dom.window.confirm = () => true;
		if (btnByTitle('panel.exitEdit')) await leaveEdit();
		for (const p of ['/tmp/af-focus.md', '/tmp/af-slow.md', '/tmp/af-other.md', '/tmp/af-late.md', '/tmp/af-next.md', '/tmp/af-crlf.md', '/tmp/af-auto.md', '/tmp/af-gone.md', '/tmp/af-conflict.md']) files.delete(p);
		for (const k of Object.keys(localStorage)) if (k.startsWith('dsh-doc-reader:draft:')) localStorage.removeItem(k);

		// ---- robustness: a recent list of the wrong shape, malformed answers, hostile paste ----
		localStorage.setItem('dsh-doc-reader:recent', JSON.stringify({ a: 1 }));
		let opened = true;
		try { await openFile('/tmp/af-recent.md', '# ok\n'); } catch (e) { opened = false; }
		await act(async () => { await sleep(60); });
		check('AF-robust: a recent list of the wrong shape in storage keeps documents opening (and reports nothing broken)', opened && rootEl.querySelector('.dr-path')?.value === '/tmp/af-recent.md' && Array.isArray(readJsonProbe(localStorage, 'dsh-doc-reader:recent', null)), JSON.stringify(readJsonProbe(localStorage, 'dsh-doc-reader:recent', null)).slice(0, 80));
		localStorage.removeItem('dsh-doc-reader:recent');
		routeHandlers.set('/list', async () => respond(200, JSON.stringify({ path: '/', entries: [null, { path: '/tmp/x', directory: false }, 'junk'] })));
		let browseThrew = false;
		try {
			const browseBtn = rootEl.querySelector('[aria-label="panel.browse"]') ?? [...rootEl.querySelectorAll('button')].find((b) => (b.getAttribute('aria-label') || b.getAttribute('title')) === 'panel.browse');
			await act(async () => { browseBtn?.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); await sleep(80); });
		} catch (e) { browseThrew = true; }
		await act(async () => { await sleep(60); });
		check('AF-robust: a malformed folder listing does not take the panel down (null rows are skipped)', !browseThrew && !!rootEl.querySelector('.dr-panel') && !!rootEl.querySelector('.dr-path'), `${browseThrew} ${!!rootEl.querySelector('.dr-panel')}`);
		routeHandlers.delete('/list');
		await act(async () => { rootEl.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); await sleep(40); });
		await scene('seed', false);
		const pasteWith = async (el, data) => { const ev = new dom.window.Event('paste', { bubbles: true, cancelable: true }); ev.clipboardData = { getData: (type) => data[type] ?? '', items: [] }; await act(async () => { el.dispatchEvent(ev); }); await act(async () => { await sleep(40); }); return ev.defaultPrevented; };
		src().setSelectionRange(4, 4);
		await pasteWith(src(), { 'text/html': '<p>seed</p><svg><script>alert(1)</script>after</svg><p><a href="https://e.com/a(b)c">link</a></p>', 'text/plain': 'seed after link' });
		check('AF-paste: script text inside an svg is dropped, a link address with parentheses is wrapped so it stays a link', !src().value.includes('alert(1)') && src().value.includes('<https://e.com/a(b)c>'), JSON.stringify(src().value));
		await leaveEdit();
		// the wikilink rule is bounded: a line of thousands of "![[ " renders in time and stays text
		globalThis.__DR_REAL_RENDER__ = true;
		const t0 = Date.now();
		await openFile('/tmp/af-brackets.md', `${'![[ '.repeat(8000)}\n`);
		await act(async () => { await sleep(400); });
		const ms = Date.now() - t0;
		check('AF-rule: a line of 8 000 "![[ " is rendered in linear time and kept as text', ms < 4000 && art()?.textContent.includes('![[ ') && cards().length === 0, `${ms}ms`);
		globalThis.__DR_REAL_RENDER__ = false;
		// the rename status tells what could not be updated
		const setter = Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value').set;
		routeHandlers.set('/rename', async () => respond(200, JSON.stringify({ ok: true, path: '/tmp/af-renamed.md', wiki: { files: 2, links: 3, failed: [{ path: '/tmp/a.md', code: 'EACCES' }], skipped: { untypable: 2 } } })));
		files.set('/tmp/af-renamed.md', { status: 200, body: 'x' });
		await act(async () => { rootEl.querySelector('.dr-rename-btn').dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
		const renameInput = rootEl.querySelector('.dr-rename-input');
		await act(async () => { setter.call(renameInput, 'af-renamed'); renameInput.dispatchEvent(new dom.window.Event('input', { bubbles: true })); });
		await act(async () => { renameInput.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); });
		await act(async () => { await sleep(60); });
		const renameStatus = rootEl.querySelector('.dr-status')?.textContent ?? '';
		check('AF-rename: the status says "3 links updated" and "3 could not be updated"', renameStatus.includes('panel.wikiLinksUpdated') && renameStatus.includes('panel.wikiLinksMissed'), renameStatus);
		routeHandlers.delete('/rename');
		check('AF-boundary: the reader panel is registered behind its error boundary (a render error no longer unmounts the host tree)', componentRefs['main']?.name === 'ReaderPanelGuard', String(componentRefs['main']?.name));
		check('AF-labels: the new labels exist in en / zh / zh-tw', ['en', 'zh', 'zh-tw'].every((l) => ['panel.crashed', 'panel.reload', 'panel.wikiLinksMissed', 'panel.autosavePaused', 'panel.draftStashFailed'].every((k) => registeredLocales[l]?.[k])));
		files.delete('/tmp/af-recent.md'); files.delete('/tmp/af-brackets.md'); files.delete('/tmp/af-renamed.md');
	}

	// ---------- AG. v1.0.106: a text over two million characters says so on entering edit mode ----------
	{
		files.set('/tmp/ag-big.txt', { status: 200, body: `${'x'.repeat(100)}\n`.repeat(21000) }); // ≈ 2.1 M characters
		localStorage.setItem('dsh-doc-reader:settings', JSON.stringify({ mdWysiwyg: false }));
		cleanSession();
		await remount('ag-' + Math.random());
		await typeIntoPath('/tmp/ag-big.txt');
		await act(async () => { await sleep(80); });
		await enterEdit();
		check('AG-big: entering a 2.1 M-character text says editing may feel sluggish (not forced read-only)', rootEl.querySelector('.dr-status')?.textContent.includes('panel.bigTextEdit') && src()?.disabled === false, rootEl.querySelector('.dr-status')?.textContent);
		await leaveEdit();
		files.set('/tmp/ag-small.txt', { status: 200, body: 'small' });
		await typeIntoPath('/tmp/ag-small.txt');
		await act(async () => { await sleep(80); });
		await enterEdit();
		check('AG-big: … a small text gets the ordinary edit hint', rootEl.querySelector('.dr-status')?.textContent.includes('panel.editModeHint'), rootEl.querySelector('.dr-status')?.textContent);
		await leaveEdit();
		check('AG-big: the label exists in en / zh / zh-tw', ['en', 'zh', 'zh-tw'].every((l) => registeredLocales[l]?.['panel.bigTextEdit']));
		files.delete('/tmp/ag-big.txt'); files.delete('/tmp/ag-small.txt');
	}

	// ---------- AH. v1.0.107: hover preview of linked notes — after a 0.4 s rest, the first 64K characters, gone on leave / Esc / scroll / click ----------
	{
		const readJsonProbe = (ls, key, fallback) => { try { const v = JSON.parse(ls.getItem(key)); return v === null || v === undefined ? fallback : v; } catch { return fallback; } };
		globalThis.__DR_REAL_RENDER__ = true;
		const root0 = '/tmp/pv';
		localStorage.setItem('dsh-doc-reader:settings', JSON.stringify({ mdWysiwyg: true }));
		const big = `# Big\n\n${'一段很长的正文。'.repeat(40)}\n`.repeat(260); // ≈ 100K characters
		const emCalls = [];
		routeHandlers.set('/embed', async (url) => {
			const q = new URLSearchParams(url.slice(url.indexOf('?') + 1));
			emCalls.push(q.get('target'));
			const ok = (body) => respond(200, JSON.stringify({ ok: true, ...body }));
			if (q.get('target') === 'Other' && q.get('heading') === 'Part') return ok({ kind: 'note', path: `${root0}/Other.md`, heading: 'Part', markdown: 'Part body\n' });
			if (q.get('target') === 'Other') return ok({ kind: 'note', path: `${root0}/Other.md`, markdown: '# Other\n\nContent of other.\n' });
			if (q.get('target') === 'Big') return ok({ kind: 'note', path: `${root0}/Big.md`, markdown: big });
			if (q.get('target') === '') return ok({ kind: 'note', path: `${root0}/a.md`, heading: q.get('heading') || '', markdown: 'local section text\n' });
			return respond(404, JSON.stringify({ error: 'not found' }));
		});
		files.set(`${root0}/linked.md`, { status: 200, body: '# Linked\n\nText of the linked document.\n' });
		await openFile(`${root0}/a.md`, '# A\n\nsee [[Other]] and [[Other#Part]] and [[#Local]] and [[Ghost]] and [[Big]] and [doc](linked.md)\n\n## Local\n\nlocal section text\n');
		await act(async () => { await sleep(120); });
		const art = rootEl.querySelector('article.dr-md');
		const wikiEl = (label) => [...art.querySelectorAll('.dr-wiki')].find((el) => (el.getAttribute('data-dr-wiki-target') ?? '') === label && !(label === 'Other' && el.getAttribute('data-dr-wiki-heading')));
		const card = () => document.querySelector('[data-doc-reader-preview]');
		const hover = async (el) => { await act(async () => { el.dispatchEvent(new dom.window.MouseEvent('mouseover', { bubbles: true, relatedTarget: null })); }); };
		const leave = async (el) => { await act(async () => { el.dispatchEvent(new dom.window.MouseEvent('mouseout', { bubbles: true, relatedTarget: document.body })); }); };
		const wait = async (ms) => { await act(async () => { await sleep(ms); }); };
		// a mouse passing over links shows nothing
		const other = wikiEl('Other');
		await hover(other); await wait(120); await leave(other); await wait(450);
		check('AH-preview: a mouse passing over a link shows nothing (0.4 s dwell)', !card(), document.body.innerHTML.includes('dr-preview'));
		// resting shows the note
		emCalls.length = 0;
		await hover(other); await wait(500);
		check('AH-preview: resting 0.4 s on a wikilink shows the note — its title opens it, the body is the note', !!card() && card().getAttribute('data-doc-reader-preview') === 'ready' && card().textContent.includes('Content of other.') && card().querySelector('[data-dr-open-path]')?.getAttribute('data-dr-open-path') === `${root0}/Other.md` && emCalls.join() === 'Other', card()?.outerHTML.slice(0, 300));
		check('AH-preview: … the card lives at document.body (not inside the document, so nothing clips it)', card()?.parentElement === document.body && !!card().closest('[role="tooltip"]'));
		await leave(other); await wait(250);
		check('AH-preview: … leaving the link closes it', !card());
		// a second rest on the same link asks the Host nothing (the embed cache)
		await hover(other); await wait(500);
		check('AH-preview: resting on the same link again is answered from the cache', !!card() && emCalls.length === 1, String(emCalls.length));
		await act(async () => { document.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })); await sleep(30); });
		check('AH-preview: Esc closes it', !card());
		await hover(other); await wait(500);
		await act(async () => { card()?.dispatchEvent(new dom.window.Event('scroll')); await sleep(30); });
		check('AH-preview: scrolling INSIDE the card keeps it (v1.0.112, a reader\'s request: it used to close on its own scrolling)', !!card() && card().style.maxHeight === '440px', `${!!card()} ${card()?.style.maxHeight}`);
		await act(async () => { window.dispatchEvent(new dom.window.Event('scroll')); await sleep(30); });
		check('AH-preview: scrolling the page closes it', !card());
		// a section of the note, a section of the current note
		await hover(wikiEl('Other') ?? art.querySelector('[data-dr-wiki-heading="Part"]')); // the `[[Other#Part]]` link carries the heading
		const partEl = [...art.querySelectorAll('.dr-wiki')].find((el) => el.getAttribute('data-dr-wiki-heading') === 'Part');
		await hover(partEl); await wait(500);
		check('AH-preview: `[[Note#Heading]]` previews that section only', !!card() && card().textContent.includes('Part body') && !card().textContent.includes('Content of other.'), card()?.textContent.slice(0, 120));
		await act(async () => { card()?.dispatchEvent(new dom.window.MouseEvent('mouseout', { bubbles: true, relatedTarget: document.body })); }); // the pointer left the card's area
		const localEl = [...art.querySelectorAll('.dr-wiki')].find((el) => !el.getAttribute('data-dr-wiki-target') && el.getAttribute('data-dr-wiki-heading') === 'Local');
		await hover(localEl); await wait(500);
		check('AH-preview: `[[#Heading]]` previews the section of the current note', !!card() && card().textContent.includes('local section text') && card().textContent.includes('a › Local'), card()?.textContent.slice(0, 120));
		await act(async () => { document.dispatchEvent(new dom.window.MouseEvent('mousedown', { bubbles: true, cancelable: true })); await sleep(30); });
		check('AH-preview: a press anywhere outside closes it', !card());
		// a relative Markdown link
		await hover(art.querySelector('a[href="linked.md"]')); await wait(500);
		check('AH-preview: a relative Markdown link previews that document', !!card() && card().textContent.includes('Text of the linked document.') && card().textContent.includes('linked'), card()?.textContent.slice(0, 120));
		await act(async () => { card()?.querySelector('[data-dr-open-path]')?.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true, cancelable: true })); await sleep(80); });
		check('AH-preview: a click on the card\'s title opens the note', rootEl.querySelector('.dr-path')?.value === `${root0}/linked.md` && !card(), rootEl.querySelector('.dr-path')?.value);
		await openFile(`${root0}/a.md`, '# A\n\nsee [[Other]] and [[Ghost]] and [[Big]]\n');
		await act(async () => { await sleep(120); });
		const art2 = rootEl.querySelector('article.dr-md');
		const ghost = [...art2.querySelectorAll('.dr-wiki')].find((el) => el.getAttribute('data-dr-wiki-target') === 'Ghost');
		await hover(ghost); await wait(500);
		check('AH-preview: a note that does not exist is said in one line', !!card() && card().textContent.includes('panel.previewMissing'), card()?.textContent);
		const bigEl = [...art2.querySelectorAll('.dr-wiki')].find((el) => el.getAttribute('data-dr-wiki-target') === 'Big');
		await hover(bigEl); await wait(600);
		check('AH-preview: a big note is cut after 64K characters and says so', !!card() && card().textContent.includes('panel.previewTruncated') && card().querySelectorAll('p').length < 400, `${card()?.querySelectorAll('p').length} paragraphs`);
		await act(async () => { document.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })); await sleep(30); });
		// the switch
		localStorage.setItem('dsh-doc-reader:settings', JSON.stringify({ mdWysiwyg: true, linkPreview: false }));
		await openFile(`${root0}/a.md`, '# A\n\nsee [[Other]]\n');
		await act(async () => { await sleep(120); });
		await hover(rootEl.querySelector('article.dr-md .dr-wiki')); await wait(500);
		check('AH-preview: switched off in ⚙ — nothing appears', !card());
		// the WYSIWYG pane: idle rows
		localStorage.setItem('dsh-doc-reader:settings', JSON.stringify({ mdWysiwyg: true, linkPreview: true }));
		await scene('see [[Other]]\n\nplain', true);
		await clickRow('plain');
		await act(async () => { await sleep(150); });
		const wwLink = rootEl.querySelector('article.dr-ww .dr-wiki');
		check('AH-preview (WYSIWYG): the setup holds — a wikilink in an idle row', !!wwLink);
		await hover(wwLink); await wait(500);
		check('AH-preview (WYSIWYG): resting on a wikilink in an idle row previews the note', !!card() && card().textContent.includes('Content of other.'), card()?.textContent.slice(0, 100));
		await act(async () => { document.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })); await sleep(30); });
		await leaveEdit();
		check('AH-preview: the labels exist in en / zh / zh-tw', ['en', 'zh', 'zh-tw'].every((l) => ['panel.setLinkPreview', 'panel.previewLoading', 'panel.previewTruncated', 'panel.previewMissing'].every((k) => registeredLocales[l]?.[k])));
		// the switch in the ⚙ form (the standard settings page renders the same form)
		await openFile(`${root0}/a.md`, '# A\n\nsee [[Other]]\n');
		localStorage.removeItem('dsh-doc-reader:settings');
		cleanSession();
		await remount('ah-settings');
		await typeIntoPath(`${root0}/a.md`);
		await act(async () => { await sleep(80); });
		await clickBtn(btnByTitle('panel.settings'));
		await act(async () => { await sleep(40); });
		const sw = rootEl.querySelector('[data-doc-reader-settings-form] [data-doc-reader-link-preview]');
		check('AH-preview: the switch is in the ⚙ form, on by default', sw?.type === 'checkbox' && sw.checked === true, String(sw?.outerHTML));
		await act(async () => { sw.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); await sleep(20); });
		await clickBtn(btnByTitle('panel.save'));
		await act(async () => { await sleep(60); });
		await hover(rootEl.querySelector('article.dr-md .dr-wiki')); await wait(500);
		check('AH-preview: switching it off in ⚙ and saving takes effect at once', !card() && readJsonProbe(localStorage, 'dsh-doc-reader:settings', {}).linkPreview === false, JSON.stringify(readJsonProbe(localStorage, 'dsh-doc-reader:settings', null)));
		localStorage.removeItem('dsh-doc-reader:settings');
		globalThis.__DR_REAL_RENDER__ = false;
		routeHandlers.delete('/embed');
		files.delete(`${root0}/a.md`); files.delete(`${root0}/linked.md`);
	}

	// ---------- AI. v1.0.108: parent and child tasks — progress on the parent, done exactly when all children are, toggling a parent cascades ----------
	{
		const DOC = '- [ ] 父任务\n    - [x] 子一\n    - [ ] 子二\n        - [ ] 孙一\n    - 普通子项\n- [x] 独立任务\n';
		const NINE = (el) => fire(el, KEY('9', { metaKey: true, shiftKey: true, code: 'Digit9' }));
		const boxes = () => [...rootEl.querySelectorAll('article.dr-ww li.dr-task input.dr-task-box')];
		// the reading view: the progress sits after a parent's checkbox, plain tasks and leaves have none
		globalThis.__DR_REAL_RENDER__ = true;
		await openFile('/tmp/ai-tasks.md', DOC);
		await act(async () => { await sleep(120); });
		const art = rootEl.querySelector('article.dr-md');
		const progress = () => [...art.querySelectorAll('.dr-task-progress')].map((el) => el.getAttribute('data-progress'));
		check('AI-task: the reading view shows a parent task\'s progress — done/total of its direct task children (non-task children do not count)', progress().join(',') === '1/2,0/1', `${progress().join(',')} | ${art.innerHTML.slice(0, 400)}`);
		const p0 = art.querySelector('.dr-task-progress'); // the nested list may follow the span after a newline text node
		check('AI-task: … at the END of the parent\'s text, directly after it, not between the checkbox and the text (v1.0.112, a reader\'s request)', !!p0 && (p0.nextSibling === null || p0.nextSibling.nodeType === 3 && !p0.nextSibling.nodeValue.trim() || /^(UL|OL)$/u.test(p0.nextSibling.tagName)) && p0.previousSibling?.textContent?.trim() === '父任务' && p0.parentElement.firstChild?.className === 'dr-task-box', p0?.parentElement?.outerHTML.slice(0, 200));
		check('AI-task: … 20px after the text, by the stylesheet', fs.readFileSync(new URL('../client.js', import.meta.url), 'utf8').includes('.dr-task-progress{margin-left:20px}'));
		check('AI-task: … a plain task and a leaf task show none, and the progress is drawn by CSS (no text node: click and selection mapping stay true to the source)', art.querySelectorAll('li.dr-task').length === 5 && progress().length === 2 && ![...art.querySelectorAll('.dr-task-progress')].some((el) => el.childNodes.length), art.querySelectorAll('li.dr-task').length);
		check('AI-task: … the list item carries the progress as data too', art.querySelector('li.dr-task[data-dr-progress="1/2"]') && art.querySelector('li.dr-task[data-dr-progress="0/1"]'));
		globalThis.__DR_REAL_RENDER__ = false;
		// the WYSIWYG pane: clicking a child's checkbox
		await scene(DOC, true);
		await act(async () => { await sleep(80); });
		check('AI-task (WYSIWYG): idle rows show the parent\'s progress too', [...rootEl.querySelectorAll('article.dr-ww .dr-task-progress')].map((el) => el.getAttribute('data-progress')).join(',') === '1/2,0/1');
		await clickEl(boxes()[2]); // 子二 → done: its child follows, the parent becomes done (both children done)
		let d = await saveNow();
		check('AI-task (WYSIWYG): checking the last open child — its own child follows, and the parent becomes done', d === '- [x] 父任务\n    - [x] 子一\n    - [x] 子二\n        - [x] 孙一\n    - 普通子项\n- [x] 独立任务\n', JSON.stringify(d));
		check('AI-task (WYSIWYG): … the progress labels follow at once (2/2 and 1/1)', [...rootEl.querySelectorAll('article.dr-ww .dr-task-progress')].map((el) => el.getAttribute('data-progress')).join(',') === '2/2,1/1', [...rootEl.querySelectorAll('article.dr-ww .dr-task-progress')].map((el) => el.getAttribute('data-progress')).join(','));
		await clickEl(boxes()[1]); // 子一 → open: the parent is no longer done
		d = await saveNow();
		check('AI-task (WYSIWYG): unchecking a child makes a done parent undone again (a parent never lies), nothing else moves', d === '- [ ] 父任务\n    - [ ] 子一\n    - [x] 子二\n        - [x] 孙一\n    - 普通子项\n- [x] 独立任务\n', JSON.stringify(d));
		await clickEl(boxes()[0]); // the parent → done: every descendant follows
		d = await saveNow();
		check('AI-task (WYSIWYG): checking the parent checks every descendant', d === '- [x] 父任务\n    - [x] 子一\n    - [x] 子二\n        - [x] 孙一\n    - 普通子项\n- [x] 独立任务\n', JSON.stringify(d));
		await clickEl(boxes()[0]); // the parent → open: every descendant follows
		d = await saveNow();
		check('AI-task (WYSIWYG): unchecking the parent unchecks every descendant', d === '- [ ] 父任务\n    - [ ] 子一\n    - [ ] 子二\n        - [ ] 孙一\n    - 普通子项\n- [x] 独立任务\n', JSON.stringify(d));
		check('AI-task (WYSIWYG): … an unrelated task elsewhere in the list is not touched', boxes()[4]?.checked === true);
		// ⌘⇧9 on the active row: the same rules
		const itemRow = (text) => [...rootEl.querySelectorAll('article.dr-ww li[data-ww-unit] .dr-ww-line')].find((el) => el.textContent.trim() === text);
		await clickEl(itemRow('孙一'));
		await act(async () => { await sleep(30); });
		await NINE(area()); // 孙一 → done: 子二 still has an open child? no — 孙一 is its only task child → 子二 done; the parent is not (子一 open)
		d = await saveNow();
		check('AI-task (WYSIWYG): ⌘⇧9 on a grandchild rolls up through its own parent only', d === '- [ ] 父任务\n    - [ ] 子一\n    - [x] 子二\n        - [x] 孙一\n    - 普通子项\n- [x] 独立任务\n' && area()?.value === '孙一', JSON.stringify(d));
		await clickEl(itemRow('普通子项'));
		await act(async () => { await sleep(30); });
		await NINE(area()); // a plain child becomes an open task under a parent → nothing to roll up (the parent stays open)
		d = await saveNow();
		check('AI-task (WYSIWYG): turning a plain child into a task adds a task child (the parent now has three)', d === '- [ ] 父任务\n    - [ ] 子一\n    - [x] 子二\n        - [x] 孙一\n    - [ ] 普通子项\n- [x] 独立任务\n', JSON.stringify(d));
		await leaveEdit();
		// rows of a callout and fenced code are no items for the cascade
		await scene('- [ ] 父\n    - [x] 子\n\n> [!note] 标题\n> - [ ] 引用里的任务\n>     - [ ] 子\n\n```\n- [ ] 代码里的任务\n    - [ ] 子\n```\n', true);
		await act(async () => { await sleep(80); });
		await clickEl(rootEl.querySelector('article.dr-ww li.dr-task input.dr-task-box'));
		d = await saveNow();
		check('AI-task (WYSIWYG): a task inside a callout or a fence is not part of the family (nothing cascades from or to it)', d === '- [x] 父\n    - [x] 子\n\n> [!note] 标题\n> - [ ] 引用里的任务\n>     - [ ] 子\n\n```\n- [ ] 代码里的任务\n    - [ ] 子\n```\n', JSON.stringify(d));
		await leaveEdit();
		// tabs nest like 4 spaces; two separate lists do not mix
		await scene('- [ ] 父\n\t- [x] 子一\n\t- [ ] 子二\n\n文字\n\n- [x] 另一个列表\n    - [ ] 它的子\n', true);
		await act(async () => { await sleep(80); });
		const tb = [...rootEl.querySelectorAll('article.dr-ww li.dr-task input.dr-task-box')];
		await clickEl(tb[2]); // 子二 → done → 父 done; the second list untouched
		d = await saveNow();
		check('AI-task (WYSIWYG): a tab nests like four spaces; a second list after a paragraph is another family', d === '- [x] 父\n\t- [x] 子一\n\t- [x] 子二\n\n文字\n\n- [x] 另一个列表\n    - [ ] 它的子\n', JSON.stringify(d));
		await leaveEdit();
		// the source editor: ⌘⇧9 on a line, and on a selection
		await scene(DOC, false);
		src().setSelectionRange(`${DOC}`.indexOf('子二') + 2, `${DOC}`.indexOf('子二') + 2);
		await NINE(src());
		d = await saveNow();
		check('AI-task (source): ⌘⇧9 on a child line follows the same rules, the caret stays on the line', d === '- [x] 父任务\n    - [x] 子一\n    - [x] 子二\n        - [x] 孙一\n    - 普通子项\n- [x] 独立任务\n' && src().value.slice(src().selectionStart - 2, src().selectionStart) === '子二', JSON.stringify([d, src().selectionStart]));
		src().setSelectionRange(0, 0);
		await NINE(src()); // the parent → open → all descendants open
		d = await saveNow();
		check('AI-task (source): ⌘⇧9 on the parent cascades down', d === '- [ ] 父任务\n    - [ ] 子一\n    - [ ] 子二\n        - [ ] 孙一\n    - 普通子项\n- [x] 独立任务\n', JSON.stringify(d));
		const a0 = src().value.indexOf('子一'); const a1 = src().value.indexOf('孙一') + 2;
		src().setSelectionRange(a0, a1);
		await NINE(src()); // 子一, 子二 and 孙一 at once: 子一 done, 子二 done (its child done) → the parent done
		d = await saveNow();
		check('AI-task (source): ⌘⇧9 on a selection of several lines cascades from each of them', d === '- [x] 父任务\n    - [x] 子一\n    - [x] 子二\n        - [x] 孙一\n    - 普通子项\n- [x] 独立任务\n', JSON.stringify(d));
		await leaveEdit();
		files.delete('/tmp/ai-tasks.md');
	}

	// ---------- AJ. v1.0.109: the five Mac commands that collide with DSH can be rebound in the settings ----------
	{
		const nav = dom.window.navigator;
		const platformDesc = Object.getOwnPropertyDescriptor(nav, 'platform');
		Object.defineProperty(nav, 'platform', { value: 'MacIntel', configurable: true });
		const press = async (init) => { await act(async () => { document.dispatchEvent(new dom.window.KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init })); await sleep(20); }); };
		localStorage.setItem('dsh-doc-reader:settings', JSON.stringify({ mdWysiwyg: false }));
		cleanSession();
		await remount('aj-keys');
		await clickBtn(btnByTitle('panel.settings'));
		await act(async () => { await sleep(40); });
		const keyBtn = (cmd) => rootEl.querySelector(`[data-doc-reader-edit-key="${cmd}"]`);
		const keyErr = () => rootEl.querySelector('[data-doc-reader-edit-key-error]')?.textContent ?? '';
		const texts = ['bold', 'link', 'highlight', 'duplicate-line', 'quote'].map((c) => keyBtn(c)?.textContent);
		check('AJ-keys (Mac): the settings form lists the five colliding commands with their default keys', texts.join('|') === '⌃⇧B|⌃⇧K|⌃⇧H|⌃⇧D|⌃⇧.', texts.join('|'));
		check('AJ-keys (Mac): the labels stay on one line and the reason wraps under the key (v1.0.112: a 340px card squeezed them to one character per line)', [...rootEl.querySelector('[data-doc-reader-edit-keys]').children].filter((c) => c.tagName === 'SPAN' && !c.querySelector('button')).length === 5 && [...rootEl.querySelector('[data-doc-reader-edit-keys]').children].filter((c) => c.tagName === 'SPAN' && !c.querySelector('button')).every((el) => el.style.whiteSpace === 'nowrap') && rootEl.querySelector('[data-doc-reader-edit-keys]').style.gridTemplateColumns === '1fr minmax(120px, 220px)', rootEl.querySelector('[data-doc-reader-edit-keys]')?.getAttribute('style'));
		// capture: a bare key, a DSH key, a taken key are refused; a good one is stored
		await clickBtn(keyBtn('bold'));
		check('AJ-keys: pressing the button starts listening', keyBtn('bold').getAttribute('data-doc-reader-edit-key-listening') === '1' && keyBtn('bold').textContent.includes('panel.editKeyListen'), keyBtn('bold').textContent);
		const kb = keyBtn('bold');
		check('AJ-keys: … the field reads "press keys…" on one line with the Esc / Backspace hint beneath it, and wears the border, radius, typeface and width of the text fields beside it (v1.0.113, a reader\'s request)', kb.textContent === 'panel.editKeyListenShort' && kb.style.whiteSpace === 'nowrap' && !!rootEl.querySelector('[data-doc-reader-edit-key-hint]')?.textContent.includes('panel.editKeyListenHint') && kb.style.border.includes('var(--dsw-alias-border-l2)') && kb.style.borderRadius === '6px' && kb.style.fontFamily.includes('--dsw-font-mono'), `${kb.textContent} | ${kb.getAttribute('style')}`);
		await press({ key: 'b', code: 'KeyB' });
		check('AJ-keys: a key without ⌘ / ⌃ is refused with a reason — still listening', keyErr().includes('panel.editKeyNeedModifier') && keyBtn('bold').getAttribute('data-doc-reader-edit-key-listening') === '1', keyErr());
		await press({ key: 'k', code: 'KeyK', metaKey: true });
		check('AJ-keys: DSH\'s own ⌘K is refused', keyErr().includes('panel.editKeyReserved') && keyBtn('bold').getAttribute('data-doc-reader-edit-key-listening') === '1', keyErr());
		await press({ key: 'K', code: 'KeyK', ctrlKey: true, shiftKey: true });
		check('AJ-keys: a key another of the five holds is refused', keyErr().includes('panel.editKeyTaken') && keyBtn('bold').getAttribute('data-doc-reader-edit-key-listening') === '1', keyErr());
		await press({ key: 'b', code: 'KeyB', altKey: true, metaKey: true });
		check('AJ-keys: ⌥⌘B is taken — shown with a change mark, the error gone', keyBtn('bold').textContent === '⌥⌘B ✱' && !keyErr() && keyBtn('bold').getAttribute('data-doc-reader-edit-key-listening') === null, keyBtn('bold').textContent);
		await clickBtn(keyBtn('link'));
		await press({ key: 'Escape' });
		check('AJ-keys: Esc cancels and keeps the binding', keyBtn('link').textContent === '⌃⇧K' && keyBtn('link').getAttribute('data-doc-reader-edit-key-listening') === null);
		await clickBtn(keyBtn('quote'));
		await press({ key: '.', code: 'Period', ctrlKey: true, altKey: true });
		check('AJ-keys: ⌃⌥. rebinds the blockquote command', keyBtn('quote').textContent === '⌃⌥. ✱', keyBtn('quote').textContent);
		await clickBtn(keyBtn('quote'));
		await press({ key: 'Backspace' });
		check('AJ-keys: Backspace restores the default', keyBtn('quote').textContent === '⌃⇧.', keyBtn('quote').textContent);
		// the selection bar's hint follows
		await clickBtn(btnByTitle('panel.save'));
		await act(async () => { await sleep(60); });
		check('AJ-keys: saving keeps the rebinding in the settings', JSON.parse(localStorage.getItem('dsh-doc-reader:settings')).editKeys?.bold === 'Alt+Cmd+B', localStorage.getItem('dsh-doc-reader:settings'));
		await scene('see here', false);
		localStorage.setItem('dsh-doc-reader:settings', JSON.stringify({ mdWysiwyg: false, editKeys: { bold: 'Alt+Cmd+B' } })); // scene() rewrites the settings: put the rebinding back
		src().setSelectionRange(0, 3); src().focus();
		await act(async () => { document.dispatchEvent(new dom.window.Event('selectionchange')); await sleep(260); });
		const boldBtn = rootEl.querySelector('[data-selbar-action="fmt-bold"]');
		check('AJ-keys: the selection bar\'s bold button shows the new key', !!boldBtn && (boldBtn.getAttribute('aria-label') ?? '').includes('⌥⌘B') && !(boldBtn.getAttribute('aria-label') ?? '').includes('⌃⇧B'), boldBtn?.getAttribute('aria-label'));
		await fire(src(), KEY('b', { altKey: true, metaKey: true, code: 'KeyB' }));
		check('AJ-keys: the new key bolds', src().value === '**see** here', JSON.stringify(src().value));
		await setInput(src(), 'see here');
		src().setSelectionRange(0, 3);
		await act(async () => { await sleep(20); });
		await fire(src(), KEY('b', { ctrlKey: true, shiftKey: true, code: 'KeyB' }));
		check('AJ-keys: … and the old ⌃⇧B no longer does (a rebound command has one key)', src().value === 'see here', JSON.stringify(src().value));
		// the other four keep their defaults
		await setInput(src(), 'see here');
		src().setSelectionRange(0, 3);
		await act(async () => { await sleep(20); });
		await fire(src(), KEY('h', { ctrlKey: true, shiftKey: true, code: 'KeyH' }));
		check('AJ-keys: a command that was not rebound keeps its default key (⌃⇧H highlights)', src().value === '==see== here', JSON.stringify(src().value));
		await leaveEdit();
		check('AJ-keys: the labels exist in en / zh / zh-tw', ['en', 'zh', 'zh-tw'].every((l) => ['panel.setEditKeys', 'panel.editKeyListen', 'panel.editKeyReset', 'panel.editKeyNeedModifier', 'panel.editKeyReserved', 'panel.editKeyTaken', 'panel.editKeyDuplicateLine', 'panel.editKeyQuote'].every((k) => registeredLocales[l]?.[k])));
		// not a Mac: the block is not offered and a stored rebinding does nothing
		Object.defineProperty(nav, 'platform', { value: 'Win32', configurable: true });
		await clickBtn(btnByTitle('panel.settings'));
		await act(async () => { await sleep(40); });
		check('AJ-keys (Windows): the block is not offered', !rootEl.querySelector('[data-doc-reader-edit-keys]'));
		await clickBtn([...rootEl.querySelectorAll('button')].find((b) => b.textContent === 'panel.cancel'));
		await act(async () => { await sleep(30); });
		await scene('see here', false);
		src().setSelectionRange(0, 3);
		await act(async () => { await sleep(20); });
		await fire(src(), KEY('b', { metaKey: true, code: 'KeyB' }));
		check('AJ-keys (Windows): ⌘B / Ctrl+B bolds as before — a stored Mac rebinding changes nothing here', src().value === '**see** here', JSON.stringify(src().value));
		await leaveEdit();
		if (platformDesc) Object.defineProperty(nav, 'platform', platformDesc); else delete nav.platform;
		localStorage.removeItem('dsh-doc-reader:settings');
	}

	// ---------- AK. v1.0.110: formulas — `$…$` inline and `$$…$$` as a block, rendered by KaTeX (a stand-in in this suite) ----------
	{
		globalThis.__DR_REAL_RENDER__ = true;
		localStorage.setItem('dsh-doc-reader:settings', JSON.stringify({ math: true }));
		const DOC = '# 公式\n\n行内 $x^2 + y^2 = z^2$ 公式，价格 \\$5 和 \\$5$。\n\n$$\n\\int_0^1 x\\,dx = \\frac{1}{2}\n$$\n\n单独的 $ x$ 和空 $$ 不是公式。\n\n`$code$` 和\n\n```\n$$fence$$\n```\n\n错的 $\\ad$ 公式。\n';
		await openFile('/tmp/ak-math.md', DOC);
		await act(async () => { await sleep(120); });
		const art = rootEl.querySelector('article.dr-md');
		const kx = () => [...art.querySelectorAll('.fake-katex')];
		check('AK-math: `$…$` renders inline — the formula text reaches KaTeX, display mode off; `\\$5` (an escaped dollar) never starts one', kx().filter((el) => el.getAttribute('data-display') === '0').map((el) => el.textContent).join('|') === 'x^2 + y^2 = z^2', kx().map((el) => `${el.getAttribute('data-display')}:${el.textContent}`).join('|'));
		check('AK-math: … an escaped dollar (\\$5) is text, a closing $ after a space is not a formula', art.textContent.includes('$5') && art.textContent.includes('$ x$') && art.textContent.includes('$$ 不是'), art.textContent.slice(0, 120));
		const disp = art.querySelector('.dr-math-display');
		check('AK-math: `$$…$$` on lines of its own renders as a display block (it may span lines), outside any paragraph', !!disp && disp.getAttribute('data-display') !== null || (disp && disp.querySelector('[data-display="1"]')), disp?.outerHTML.slice(0, 200));
		check('AK-math: … the display wrapper is a block of its own', !!disp && disp.tagName === 'SPAN' && disp.classList.contains('dr-math') && !disp.closest('p') && disp.querySelector('[data-display="1"]')?.textContent.includes('\\int_0^1'), disp?.outerHTML.slice(0, 160));
		check('AK-math: code spans and fences keep their dollars as text', art.querySelector('code')?.textContent === '$code$' && [...art.querySelectorAll('pre')].some((p) => p.textContent.includes('$$fence$$')) && !art.querySelector('code .fake-katex, pre .fake-katex'));
		const bad = art.querySelector('.dr-math-error');
		check('AK-math: a formula KaTeX refuses is shown as its source, in the error colour, with the reason in the title', !!bad && bad.textContent === '$\\ad$' && /KaTeX parse error/u.test(bad.getAttribute('title') ?? ''), bad?.outerHTML.slice(0, 160));
		const css = document.getElementById('dr-katex-css');
		check('AK-math: KaTeX\'s stylesheet is injected once, its font URLs pointing at the Host', !!css && css.textContent.includes('/doc-reader/dsh-document-reader/katex-fonts/KaTeX_Main-Regular.woff2') && document.querySelectorAll('#dr-katex-css').length === 1, css?.textContent.slice(0, 160));
		// the switch (the real renderer stays on: the plain stand-in does not parse inline rules)
		localStorage.setItem('dsh-doc-reader:settings', JSON.stringify({ math: false }));
		cleanSession();
		await remount('ak-off');
		await typeIntoPath('/tmp/ak-math.md');
		await act(async () => { await sleep(120); });
		check('AK-math: switched off — the dollars stay text', !rootEl.querySelector('.fake-katex') && rootEl.querySelector('article.dr-md')?.textContent.includes('$x^2 + y^2 = z^2$'));
		// the WYSIWYG pane: an idle row renders the formula, the active row edits its source
		localStorage.setItem('dsh-doc-reader:settings', JSON.stringify({ mdWysiwyg: true, math: true }));
		await scene('行内 $a+b$ 公式', true);
		await act(async () => { await sleep(80); });
		check('AK-math (WYSIWYG): an idle row shows the rendered formula', !!rootEl.querySelector('article.dr-ww .dr-ww-block .fake-katex[data-display="0"]') && !rootEl.querySelector('article.dr-ww .dr-ww-block')?.textContent.includes('$a+b$'), rootEl.querySelector('article.dr-ww .dr-ww-block')?.innerHTML.slice(0, 160));
		await clickRow('x');
		await clickEl(rootEl.querySelector('article.dr-ww .dr-ww-block'));
		await act(async () => { await sleep(30); });
		check('AK-math (WYSIWYG): … the active row edits the source, as with other inline markup', area()?.value === '行内 $a+b$ 公式', JSON.stringify(area()?.value));
		await leaveEdit();
		globalThis.__DR_REAL_RENDER__ = false;
		check('AK-math: the label exists in en / zh / zh-tw', ['en', 'zh', 'zh-tw'].every((l) => registeredLocales[l]?.['panel.setMath']));
		localStorage.removeItem('dsh-doc-reader:settings');
		cleanSession();
		await remount('ak-form');
		await clickBtn(btnByTitle('panel.settings'));
		await act(async () => { await sleep(40); });
		check('AK-math: the switch is in the settings form, on by default', rootEl.querySelector('[data-doc-reader-settings-form] [data-doc-reader-math]')?.checked === true);
		await clickBtn([...rootEl.querySelectorAll('button')].find((b) => b.textContent === 'panel.cancel'));
		await act(async () => { await sleep(30); });
		files.delete('/tmp/ak-math.md');
	}

	// ---------- AL. v1.0.111: apply a template to any note from the insert menu (the template folder's Markdown files) ----------
	{
		const root0 = '/tmp/alnotes';
		localStorage.setItem('dsh-doc-reader:notes-root', JSON.stringify(root0));
		routeHandlers.set('/config', async () => respond(200, JSON.stringify({ notesDir: root0 })));
		let listAnswer = 'ok';
		routeHandlers.set('/list', async (url) => {
			const p = decodeURIComponent(url.split('path=')[1] ?? '');
			if (listAnswer === 'fail') return respond(404, JSON.stringify({ error: 'not found' }));
			if (listAnswer === 'empty') return respond(200, JSON.stringify({ path: p, entries: [{ name: '说明.txt', path: `${p}/说明.txt`, directory: false }] }));
			return respond(200, JSON.stringify({ path: p, entries: [{ name: '会议记录.md', path: `${p}/会议记录.md`, directory: false }, { name: '子文件夹', path: `${p}/子文件夹`, directory: true }, { name: '说明.txt', path: `${p}/说明.txt`, directory: false }] }));
		});
		files.set(`${root0}/模板/会议记录.md`, { status: 200, body: '# {{title}}\n\n日期：{{date}}\n时间：{{time}}\n\n- 议题\n' });
		const pad2 = (n) => String(n).padStart(2, '0');
		const now = new Date();
		const DATE = `${now.getFullYear()}-${pad2(now.getMonth() + 1)}-${pad2(now.getDate())}`;
		const TIME = `${pad2(now.getHours())}:${pad2(now.getMinutes())}`;
		// v1.0.115: the checks below run a few hundred ms after this line — across a minute boundary the inserted {{time}} is one minute later (seen in a full run at 11:45:09); accept either
		const TIME_NEXT = `${pad2((now.getHours() + (now.getMinutes() === 59 ? 1 : 0)) % 24)}:${pad2((now.getMinutes() + 1) % 60)}`;
		const docWithTime = (v) => [TIME, TIME_NEXT].some((tm) => v === `start here\n\n# qw\n\n日期：${DATE}\n时间：${tm}\n\n- 议题\n`);
		const menu = () => rootEl.querySelector('[data-doc-reader-insert-menu]');
		const items = () => [...rootEl.querySelectorAll('[data-doc-reader-insert-item]')].map((b) => b.getAttribute('data-doc-reader-insert-item'));
		const tplItems = () => [...rootEl.querySelectorAll('[data-doc-reader-template-item]')].map((b) => b.textContent);
		const openMenu = async () => { await clickBtn(rootEl.querySelector('[data-doc-reader-insert]')); await act(async () => { await sleep(20); }); };
		const withFolder = async () => { localStorage.setItem('dsh-doc-reader:settings', JSON.stringify({ mdWysiwyg: false, templateDir: '模板' })); };
		await scene('start here', false);
		await withFolder();
		src().focus();
		src().setSelectionRange(10, 10);
		await openMenu();
		check('AL-template: with a template folder set, the insert menu offers a tenth item, "apply a template"', items().length === 10 && items()[9] === 'template' && rootEl.querySelector('[data-doc-reader-insert-item="template"]')?.getAttribute('data-doc-reader-template-folder') === `${root0}/模板`, items().join(','));
		await clickBtn(rootEl.querySelector('[data-doc-reader-insert-item="template"]'));
		await act(async () => { await sleep(60); });
		check('AL-template: … it lists the template folder\'s Markdown files — folders and other files are left out, with a way back', !!rootEl.querySelector('[data-doc-reader-template-list]') && tplItems().join(',') === '会议记录' && !!rootEl.querySelector('[data-doc-reader-template-back]'), `${tplItems().join(',')} | ${menu()?.textContent.slice(0, 80)}`);
		check('AL-template: … the editor keeps the caret while the list is open (the menu swallows the press)', src().selectionStart === 10 && !!menu());
		await clickBtn(rootEl.querySelector('[data-doc-reader-template-back]'));
		await act(async () => { await sleep(30); });
		check('AL-template: the way back returns to the items', items().length === 10 && !rootEl.querySelector('[data-doc-reader-template-list]'));
		await clickBtn(rootEl.querySelector('[data-doc-reader-insert-item="template"]'));
		await act(async () => { await sleep(60); });
		await clickBtn(rootEl.querySelector('[data-doc-reader-template-item]'));
		await act(async () => { await sleep(80); });
		check('AL-template: picking one inserts the template at the caret — {{title}} is the note\'s name, {{date}} / {{time}} now, blank lines around it as block content', docWithTime(src().value) && !menu(), JSON.stringify(src().value));
		check('AL-template: … the caret sits at the end of what was inserted, and the draft is dirty', src().selectionStart === src().value.length && btnByTitle('panel.save')?.disabled === false, `${src().selectionStart}/${src().value.length}`);
		await leaveEdit();
		// no folder set: no item; an empty folder says so; a failed listing says to set the folder
		await scene('start here', false);
		await openMenu();
		check('AL-template: without a template folder the menu has its nine items and no template item', items().length === 9 && !items().includes('template'), items().join(','));
		await act(async () => { document.dispatchEvent(new dom.window.Event('mousedown', { bubbles: true })); await sleep(30); });
		await leaveEdit();
		await scene('start here', false);
		await withFolder();
		src().focus();
		listAnswer = 'empty';
		await openMenu();
		await clickBtn(rootEl.querySelector('[data-doc-reader-insert-item="template"]'));
		await act(async () => { await sleep(60); });
		check('AL-template: a folder without Markdown templates says so', rootEl.querySelector('[data-doc-reader-template-state="none"]')?.textContent === 'panel.templateNone' && !tplItems().length, menu()?.textContent.slice(0, 80));
		check('AL-template: … with a way back from the empty listing too', !!rootEl.querySelector('[data-doc-reader-template-back]'));
		await clickBtn(rootEl.querySelector('[data-doc-reader-template-back]'));
		await act(async () => { await sleep(30); });
		listAnswer = 'fail';
		await clickBtn(rootEl.querySelector('[data-doc-reader-insert-item="template"]'));
		await act(async () => { await sleep(60); });
		check('AL-template: a listing that fails says to set the template folder (nothing is inserted), with a way back', rootEl.querySelector('[data-doc-reader-template-state="error"]')?.textContent === 'panel.templateNeedFolder' && src().value === 'start here' && !!rootEl.querySelector('[data-doc-reader-template-back]'), menu()?.textContent.slice(0, 80));
		await act(async () => { document.dispatchEvent(new dom.window.Event('mousedown', { bubbles: true })); await sleep(30); });
		await leaveEdit();
		// the WYSIWYG pane: the active row takes the template at its caret
		listAnswer = 'ok';
		await scene('start here', true);
		await withFolder();
		await clickRow('start here');
		area().setSelectionRange(10, 10);
		await openMenu();
		await clickBtn(rootEl.querySelector('[data-doc-reader-insert-item="template"]'));
		await act(async () => { await sleep(60); });
		await clickBtn(rootEl.querySelector('[data-doc-reader-template-item]'));
		await act(async () => { await sleep(80); });
		check('AL-template (WYSIWYG): the template goes in at the caret of the active row, the caret at the end of what it holds', docWithTime(await saveNow()) && !!area() && area().selectionStart === area().value.length && !menu(), JSON.stringify([await saveNow(), area()?.value]));
		await leaveEdit();
		check('AL-template: the labels exist in en / zh / zh-tw', ['en', 'zh', 'zh-tw'].every((l) => ['panel.insertTemplate', 'panel.templateListTitle', 'panel.templateNone', 'panel.templateBack', 'panel.templateNeedFolder'].every((k) => registeredLocales[l]?.[k])));
		localStorage.removeItem('dsh-doc-reader:notes-root');
		routeHandlers.delete('/list');
		files.delete(`${root0}/模板/会议记录.md`);
	}


	// ---------- AM. v1.0.112: the settings form in five groups. v1.0.121: in the order a reader asked for — notes, editing, reading, AI writing notes, language & translation ----------
	{
		localStorage.removeItem('dsh-doc-reader:settings');
		cleanSession();
		await remount('am-groups');
		await clickBtn(btnByTitle('panel.settings'));
		await act(async () => { await sleep(40); });
		const form = rootEl.querySelector('[data-doc-reader-settings-form]');
		const order = [...form.querySelectorAll('*')];
		const pos = (el) => (el ? order.indexOf(el) : -1);
		const heads = [...form.querySelectorAll('[data-doc-reader-settings-group]')].map((el) => el.getAttribute('data-doc-reader-settings-group'));
		const h = (key) => form.querySelector(`[data-doc-reader-settings-group="${key}"]`);
		const NEXT = { notes: 'editing', editing: 'reading', reading: 'ai', ai: 'language' }; // the language group ends with the form
		const endOf = (key) => (NEXT[key] ? pos(h(NEXT[key])) : order.length);
		const inGroup = (key, test) => { const el = form.querySelector(test); return !!el && pos(el) > pos(h(key)) && pos(el) < endOf(key); };
		const labelIn = (key, label) => order.some((el) => el.children.length === 0 && el.textContent === label && pos(el) > pos(h(key)) && pos(el) < endOf(key));
		const wys = [...form.querySelectorAll('div[style]')].find((d) => d.textContent.startsWith('panel.setMdWysiwyg'));
		check('AM-groups: the form has five group heads in this order (v1.0.121): notes, editing, reading, AI writing notes, language & translation', heads.join(',') === 'notes,editing,reading,ai,language', heads.join(','));
		check('AM-groups: notes — daily folder, template folder / file, the notes folder', inGroup('notes', '[data-doc-reader-daily-dir]') && inGroup('notes', '[data-doc-reader-template-dir]') && inGroup('notes', '[data-doc-reader-daily-template]') && inGroup('notes', '[data-doc-reader-notes-dir]'));
		check('AM-groups: editing — WYSIWYG, the keys (Mac), formulas, hover preview, autosave, the character count (v1.0.121), list styles', !!wys && pos(wys) > pos(h('editing')) && pos(wys) < endOf('editing') && inGroup('editing', '[data-doc-reader-math]') && inGroup('editing', '[data-doc-reader-link-preview]') && inGroup('editing', '[data-doc-reader-autosave]') && inGroup('editing', '[data-doc-reader-show-chars]') && labelIn('editing', 'panel.setListStyles'));
		check('AM-groups: reading — font, line height, recent limit, PDF / DOCX, readable width, the side spacing with its hint (v1.0.121)', ['panel.setFontSize', 'panel.setLineHeight', 'panel.setRecentLimit', 'panel.setPdfTextLayer', 'panel.setDocxBreakPages', 'panel.setReadableWidth'].every((k) => labelIn('reading', k)) && inGroup('reading', '[data-doc-reader-readable]') && inGroup('reading', '[data-doc-reader-side-spacing]') && labelIn('reading', 'panel.setSideSpacingHint'));
		check('AM-groups: reading — the side spacing stands right after the readable line length (the two halves of one column: its width and its margins)', pos(form.querySelector('[data-doc-reader-readable]').closest('div[style]')) < pos(form.querySelector('[data-doc-reader-side-spacing]').closest('div[style]')) && !order.some((el) => el.children.length === 0 && el.textContent !== 'panel.setSideSpacing' && pos(el) > pos(form.querySelector('[data-doc-reader-readable]')) && pos(el) < pos(form.querySelector('[data-doc-reader-side-spacing]'))));
		check('AM-groups: AI writing notes — the note tool switch', labelIn('ai', 'panel.cfgNoteTool') && inGroup('ai', '[data-doc-reader-note-tool]'));
		check('AM-groups: language & translation — language, the right tab, the target and the engine, from their head to the end of the form', ['panel.setLanguage', 'panel.setRightTabAll', 'panel.translateTarget', 'panel.translateEngine'].every((k) => labelIn('language', k)) && inGroup('language', '[data-doc-reader-right-tab-all]'));
		check('AM-groups: the group heads are styled as headings, the first without a rule above', ['notes', 'editing', 'reading', 'ai', 'language'].every((k) => /font-weight: 600/u.test(h(k).getAttribute('style') ?? '')) && !/border-top: 1px/u.test(h('notes').getAttribute('style') ?? '') && /margin-top: 0/u.test(h('notes').getAttribute('style') ?? '') && ['editing', 'reading', 'ai', 'language'].every((k) => /border-top: 1px solid/u.test(h(k).getAttribute('style') ?? '')), h('notes').getAttribute('style'));
		check('AM-groups: nothing was lost — every control class is still there (fields, switches, selects)', form.querySelectorAll('input[type="text"]').length >= 4 && form.querySelectorAll('input[type="number"]').length === 4 && form.querySelectorAll('input[type="checkbox"]').length >= 10 && form.querySelectorAll('select').length >= 14, `${form.querySelectorAll('input[type="text"]').length}/${form.querySelectorAll('input[type="number"]').length}/${form.querySelectorAll('input[type="checkbox"]').length}/${form.querySelectorAll('select').length}`); // v1.0.121: + one number field (side spacing), + one switch (character count)
		check('AM-groups: the labels exist in en / zh / zh-tw', ['en', 'zh', 'zh-tw'].every((l) => ['panel.groupReading', 'panel.groupEditing', 'panel.groupNotes', 'panel.groupLanguage', 'panel.groupAi', 'panel.errUnsupportedType', 'panel.settingsGroups', 'panel.setSideSpacing', 'panel.setSideSpacingHint', 'panel.sideSpacingNow', 'panel.setShowChars', 'panel.wordCount', 'panel.wordCountWords'].every((k) => registeredLocales[l]?.[k])));
		check('AM-groups: every other language falls back to the English labels', ['de', 'es', 'fr', 'ja', 'pt', 'ru'].every((l) => registeredLocales[l]?.['panel.setSideSpacing'] === registeredLocales.en?.['panel.setSideSpacing'] && registeredLocales[l]?.['panel.setShowChars'] === registeredLocales.en?.['panel.setShowChars']));
		check('AM-groups: the word count with and without characters, in each language', registeredLocales.zh?.['panel.wordCount'] === '{words} 字 · {chars} 字符' && registeredLocales.zh?.['panel.wordCountWords'] === '{words} 字' && registeredLocales['zh-tw']?.['panel.wordCountWords'] === '{words} 字' && registeredLocales.en?.['panel.wordCount'] === '{words} words · {chars} chars' && registeredLocales.en?.['panel.wordCountWords'] === '{words} words');
		await clickBtn([...rootEl.querySelectorAll('button')].find((b) => b.textContent === 'panel.cancel'));
		await act(async () => { await sleep(30); });
	}

	// ---------- AO. v1.0.114: a bullet task's checkbox sits in the marker gutter, level with an ordered sibling's number; an item's children follow it on strip / promote ----------
	{
		const src = fs.readFileSync(new URL('../client.js', import.meta.url), 'utf8');
		check('AO-align: the stylesheet puts a bullet task\'s checkbox into the marker gutter (reading view and WYSIWYG idle rows), right-aligned like a number (v1.0.115 moved the exact values to the AP-box checks)', src.includes('.dr-md ul li.dr-task>.dr-task-box,') && src.includes('.dr-ww ul li.dr-task>.dr-ww-line .dr-ww-run .dr-task-box{position:absolute;right:calc(100% + .35em)'));
		await scene('1. 8\n- [ ] 66\n', true);
		await act(async () => { await sleep(80); });
		const itemRow = (text) => [...rootEl.querySelectorAll('article.dr-ww li[data-ww-unit] .dr-ww-line')].find((el) => el.textContent.trim() === text);
		check('AO-align (WYSIWYG): an idle bullet task\'s checkbox is the first thing in its own line, where the ordered sibling\'s text column starts', !!itemRow('66')?.querySelector('.dr-task-box') && itemRow('66').querySelector('.dr-task-box') === itemRow('66').querySelector('.dr-task-box, .dr-task-text'));
		await clickEl(itemRow('66'));
		await act(async () => { await sleep(30); });
		check('AO-align (WYSIWYG): … the active bullet task keeps its checkbox in the marker column, nothing between the marker and the editor', !!rootEl.querySelector('li.dr-ww-item-active .dr-ww-item-marker input.dr-task-box') && !rootEl.querySelector('li.dr-ww-item-active > .dr-ww-item-row > input.dr-task-box') && area()?.value === '66', rootEl.querySelector('li.dr-ww-item-active')?.innerHTML.slice(0, 160));
		await clickEl(itemRow('8'));
		await act(async () => { await sleep(30); });
		check('AO-align (WYSIWYG): … an ordered item\'s marker column holds its number, the editor starts right after it', rootEl.querySelector('li.dr-ww-item-active .dr-ww-item-marker')?.textContent === '1.' && area()?.value === '8', rootEl.querySelector('li.dr-ww-item-active')?.innerHTML.slice(0, 120));
		await leaveEdit();
		await scene('1. [ ] x\n', true);
		await act(async () => { await sleep(80); });
		await clickEl(itemRow('x') ?? [...rootEl.querySelectorAll('article.dr-ww li[data-ww-unit] .dr-ww-line')].find((el) => el.textContent.trim().endsWith('x'))); // the suite's stand-in renderer leaves "[ ] " as text on an ordered task
		await act(async () => { await sleep(30); });
		check('AO-align (WYSIWYG): an ORDERED task keeps its number in the marker column and its checkbox after it (markdown: the checkbox is part of the content)', rootEl.querySelector('li.dr-ww-item-active .dr-ww-item-marker')?.textContent === '1.' && !!rootEl.querySelector('li.dr-ww-item-active > .dr-ww-item-row > input.dr-task-box') && !rootEl.querySelector('li.dr-ww-item-active .dr-ww-item-marker input.dr-task-box'));
		await leaveEdit();
		// Backspace at an item's start: its children follow it
		const strip = async (doc, row) => {
			await scene(doc, true);
			await act(async () => { await sleep(80); });
			await clickEl(itemRow(row));
			await act(async () => { await sleep(30); });
			area().setSelectionRange(0, 0);
			await fire(area(), KEY('Backspace'));
			return saveNow();
		};
		let d = await strip('- [ ] 6\n    + [ ] 6\n    + [ ] 6\n', '6');
		check('AO-strip: Backspace at a task\'s start strips its marker AND brings its children out to its level (they used to stay indented and turn into a code block)', d === '6\n+ [ ] 6\n+ [ ] 6\n', JSON.stringify(d));
		check('AO-strip: … the children are list items again, no whole-block source box', [...rootEl.querySelectorAll('article.dr-ww li[data-ww-unit]')].map((l) => l.textContent.trim()).join('|') === '6|6' && !rootEl.querySelector('article.dr-ww textarea[data-ww-unit]')?.value.includes('+ [ ]'), [...rootEl.querySelectorAll('article.dr-ww li[data-ww-unit]')].map((l) => l.textContent.trim()).join('|'));
		await leaveEdit();
		d = await strip('- [ ] 6\n        + [ ] 6\n        + [ ] 6\n', '6');
		check('AO-strip: … children that had sunk to code-block depth (8 spaces) come out too', d === '6\n+ [ ] 6\n+ [ ] 6\n', JSON.stringify(d));
		await leaveEdit();
		d = await strip('- [ ] 6\n    + [ ] 6\n- b\n', '6');
		check('AO-strip: … the shift stops at the next sibling', d === '6\n+ [ ] 6\n- b\n', JSON.stringify(d));
		await leaveEdit();
		d = await strip('- 6\n- b\n', '6');
		check('AO-strip: … an item without children is stripped as before', d === '6\n- b\n', JSON.stringify(d));
		await leaveEdit();
		d = await strip('- a\n    - [ ] 6\n        + [ ] 6\n', '6');
		check('AO-promote: Backspace at a nested item\'s start promotes it and its whole subtree one level', d === '- a\n- [ ] 6\n    + [ ] 6\n', JSON.stringify(d));
		await leaveEdit();
		d = await strip('- a\n    - 6\n        + 6\n            - 7\n', '6');
		check('AO-promote: … two levels of children move with it, keeping their depth', d === '- a\n- 6\n    + 6\n        - 7\n', JSON.stringify(d));
		await leaveEdit();
	}

	// ---------- AP. v1.0.115: a task's checkbox keeps its place on activation and sits centered on its line; ordered tasks get their checkbox in the reading view and on idle rows; Backspace on an empty item leaves ONE blank line (a reader's screenshots + log) ----------
	{
		const src = fs.readFileSync(new URL('../client.js', import.meta.url), 'utf8');
		const gutter = /\.dr-md ul li\.dr-task>\.dr-task-box,\.dr-md ul li\.dr-task>p>\.dr-task-box,\.dr-ww ul li\.dr-task>\.dr-ww-line \.dr-ww-run \.dr-task-box\{([^}]*)\}/.exec(src);
		check('AP-box: one gutter rule for the reading view (a tight item AND a loose item\'s paragraph) and the WYSIWYG idle run', !!gutter);
		check('AP-box: … only the RENDERED run\'s box: the idle sibling line of an active multi-line item is a .dr-ww-line too, and the rule used to pin its marker\'s checkbox to the retracted li', !!gutter && /\.dr-md ul li\.dr-task>p\{position:relative\}/u.test(src) && /\.dr-md ul li\.dr-task>\.dr-task-box,\.dr-md ul li\.dr-task>p>\.dr-task-box/u.test(src));
		check('AP-box: … the gap is the marker column\'s own padding (.35em, where the browser puts an ordered number\'s right edge) — the same number in the class rule and in the inline style object', !!gutter && /right:calc\(100% \+ \.35em\)/u.test(gutter[1]) && /\.dr-ww-item-marker\{[^}]*padding-right:\.35em;/u.test(src) && /paddingRight: '\.35em'/u.test(src) && !/right:calc\(100% \+ \.3em\)/u.test(src));
		check('AP-box: … centered on its first line from the line-height, not a fixed .27em (it sat 2px high)', !!gutter && /top:calc\(\(var\(--dr-line-height,1\.7\) - 1\)\/2\*1em\)/u.test(gutter[1]) && !/\.dr-task-box\{[^}]*\}[^}]*top:\.27em/u.test(src) && !src.includes('top:.27em'));
		check('AP-box: the checkbox takes the text\'s em (font-size: inherit, 1em square) — a checkbox input defaults to 13.33px, so .27em and .3em were not the text\'s units', /\.dr-task-box\{width:1em;height:1em;font-size:inherit;/u.test(src));
		const markerRule = /\.dr-ww-item-marker\{([^}]*)\}/.exec(src);
		check('AP-marker: the marker column is a flex box one line tall — its number or checkbox is centered on the line and right-aligned', !!markerRule && markerRule[1].startsWith('display:flex;align-items:center;justify-content:flex-end;flex:none;width:1.6em;box-sizing:border-box;padding-right:.35em;') && /min-height:calc\(1em\*var\(--dr-line-height,1\.7\)\);cursor:text$/u.test(markerRule[1]) && !markerRule[1].includes('text-align') && !markerRule[1].includes('min-height:1em;'), markerRule?.[1]);
		check('AP-marker: … the checkbox inside it has no margins (with the base margins it was wider than the column\'s content and stuck to its left edge, 4px left of the idle row\'s box)', /\.dr-ww-item-marker \.dr-task-box\{margin:0\}/u.test(src));
		check('AP-marker: one inline style object serves every place that renders a marker (single-line item, each line of a multi-line item, its idle sibling line)', (src.match(/style: WW_MARKER_STYLE/g) ?? []).length === 3 && (src.match(/const WW_MARKER_STYLE = /g) ?? []).length === 1 && !/markerStyle/u.test(src) && !/textAlign: 'right', whiteSpace: 'pre'/u.test(src) && /const WW_MARKER_STYLE = \{ display: 'flex', alignItems: 'center', justifyContent: 'flex-end', flex: 'none', width: '1.6em', boxSizing: 'border-box', paddingRight: '\.35em', whiteSpace: 'pre', userSelect: 'none', minHeight: 'calc\(1em\*var\(--dr-line-height,1\.7\)\)' \};/u.test(src), String((src.match(/style: WW_MARKER_STYLE/g) ?? []).length));
		// ordered tasks: the reading view and the idle rows
		globalThis.__DR_REAL_RENDER__ = true;
		await openFile('/tmp/qw-ap.md', '1. [ ] e\n2. [x] done\n3. f\n\n- [ ] a\n\n* [ ] loose\n\n* [ ] loose2\n');
		let art = rootEl.querySelector('article.dr-md');
		{
			const lis = [...art.querySelectorAll('li')];
			const boxes = [...art.querySelectorAll('input.dr-task-box')];
			check('AP-ordered (reading): an ORDERED task gets its checkbox too — markdown-it fills an ordered item\'s `info` with its number, which the task rule took for "already seen"', lis.length === 6 && lis[0].classList.contains('dr-task') && lis[1].classList.contains('dr-task') && lis[1].classList.contains('dr-task-done') && !lis[2].classList.contains('dr-task') && boxes.length === 5 && boxes[0].checked === false && boxes[1].checked === true && boxes.every((b) => b.disabled) && !art.textContent.includes('[ ]') && !art.textContent.includes('[x]'), art.innerHTML.slice(0, 400));
			check('AP-ordered (reading): … an ordered task\'s checkbox is the item\'s own inline box after its number; a bullet task\'s is in the gutter — a tight one the item\'s direct child, a loose one inside its first paragraph', !!lis[0].querySelector(':scope > input.dr-task-box') && !!lis[3].querySelector(':scope > input.dr-task-box') && !!lis[4].querySelector(':scope > p > input.dr-task-box') && !lis[4].querySelector(':scope > input.dr-task-box') && lis[4].querySelector('p').textContent.trim() === 'loose', lis.slice(0, 5).map((l) => l.innerHTML.slice(0, 60)).join(' | '));
		}
		await scene('1. [ ] x\n2. [x] y\n3. z\n', true);
		art = rootEl.querySelector('article.dr-ww');
		check('AP-ordered (WYSIWYG idle): the ordered task\'s idle row holds its checkbox where its text starts — what the active row shows too (it used to keep "[ ] " as text)', art.querySelectorAll('li.dr-task').length === 2 && art.querySelectorAll('li.dr-task-done').length === 1 && art.querySelectorAll('li.dr-task input.dr-task-box').length === 2 && art.querySelectorAll('li.dr-task .dr-ww-run input.dr-task-box').length === 2 && !art.textContent.includes('[ ]') && !art.textContent.includes('[x]') && [...art.querySelectorAll('li.dr-task .dr-ww-item-marker')].length === 0, art.innerHTML.slice(0, 400));
		await clickEl(art.querySelector('li.dr-task input.dr-task-box'));
		let d = await saveNow();
		check('AP-ordered (WYSIWYG idle): … and clicking it toggles the item without moving the caret', d === '1. [x] x\n2. [x] y\n3. z\n' && !area(), JSON.stringify([d, !!area()]));
		await leaveEdit();
		// a multi-line bullet task: ONE checkbox, wherever the caret sits
		await scene('- [ ] first line\n  continuation\n- next\n', true);
		const liM = () => rootEl.querySelector('article.dr-ww li[data-ww-unit="0"]');
		check('AP-multi: an idle multi-line bullet task shows one checkbox, in the first line\'s run', liM()?.querySelectorAll('.dr-task-box').length === 1 && !!liM()?.querySelector('.dr-ww-run .dr-task-box') && !liM()?.querySelector('.dr-ww-item-marker'), liM()?.innerHTML.slice(0, 300));
		await clickEl(liM()?.querySelector('[data-ww-line="1"]'));
		check('AP-multi: … still one with the caret on its continuation line (the rendered first line drew the marker\'s checkbox AND a second one after the marker)', liM()?.querySelectorAll('.dr-task-box').length === 1 && !!liM()?.querySelector('.dr-ww-item-marker input.dr-task-box') && !liM()?.querySelector('.dr-ww-run .dr-task-box') && !liM()?.querySelector('.dr-ww-line > input.dr-task-box') && area()?.value === 'continuation' && !!liM()?.querySelector('.dr-ww-item-row .dr-ww-item-marker'), liM()?.innerHTML.slice(0, 400));
		await clickEl(liM()?.querySelector('.dr-ww-item-idle'));
		check('AP-multi: … and one with the caret back on the marker line', liM()?.querySelectorAll('.dr-task-box').length === 1 && !!liM()?.querySelector('.dr-ww-item-marker input.dr-task-box') && area()?.value === 'first line', liM()?.innerHTML.slice(0, 300));
		await leaveEdit();
		// a DONE multi-line task keeps its per-line editor: the task-text wrapper around the inline is part of the paragraph
		await scene('- [x] first line\n  continuation\n- next\n', true);
		await act(async () => { await sleep(40); });
		check('AP-done-multi: an idle done multi-line task is one row per line, struck through', rootEl.querySelectorAll('article.dr-ww li[data-ww-unit="0"] .dr-ww-line').length === 2 && !!rootEl.querySelector('article.dr-ww li[data-ww-unit="0"].dr-task-done') && !rootEl.querySelector('article.dr-ww li[data-ww-unit="0"] textarea'), rootEl.querySelector('article.dr-ww li[data-ww-unit="0"]')?.innerHTML.slice(0, 200));
		await clickEl(rootEl.querySelector('article.dr-ww li[data-ww-unit="0"] [data-ww-line="1"]'));
		check('AP-done-multi: … with the caret on its continuation line the marker line stays a rendered row (the dr_task_text wrapper around the inline failed the "one paragraph" test and the whole item fell back to one textarea, ordered tasks included once they got a checkbox)', rootEl.querySelectorAll('article.dr-ww li.dr-ww-item-active [data-ww-line]').length === 2 && area()?.value === 'continuation' && area()?.closest('[data-ww-line]')?.getAttribute('data-ww-line') === '1' && rootEl.querySelectorAll('article.dr-ww li.dr-ww-item-active .dr-task-box').length === 1, rootEl.querySelector('article.dr-ww li.dr-ww-item-active')?.innerHTML.slice(0, 300));
		await leaveEdit();
		await scene('1. [x] first line\n  continuation\n2. next\n', true);
		await act(async () => { await sleep(40); });
		await clickEl(rootEl.querySelector('article.dr-ww li[data-ww-unit="0"] [data-ww-line="1"]'));
		check('AP-done-multi: … an ordered done task too', rootEl.querySelectorAll('article.dr-ww li.dr-ww-item-active [data-ww-line]').length === 2 && area()?.value === 'continuation' && rootEl.querySelectorAll('article.dr-ww li.dr-ww-item-active .dr-task-box').length === 1, rootEl.querySelector('article.dr-ww li.dr-ww-item-active')?.innerHTML.slice(0, 300));
		await leaveEdit();
		// Backspace on an empty item: the line becomes ONE blank line — the trailing blank(s) a loose item carries collapse into it
		const blankItem = async (doc, backs = 1) => {
			await scene(doc, true);
			await act(async () => { await sleep(40); });
			const row = [...rootEl.querySelectorAll('article.dr-ww li[data-ww-unit] .dr-ww-line')].find((el) => el.textContent.trim() === '');
			if (!row) return { error: 'no empty item row', items: [...rootEl.querySelectorAll('article.dr-ww li[data-ww-unit]')].map((l) => l.textContent.trim()) };
			await clickEl(row);
			await act(async () => { await sleep(30); });
			if (!area()) return { error: 'not activated' };
			for (let i = 0; i < backs; i += 1) { area().setSelectionRange(0, 0); await fire(area(), KEY('Backspace')); }
			const emptyRows = [...rootEl.querySelectorAll('article.dr-ww .dr-ww-blank, article.dr-ww .dr-ww-para-active')].length;
			return { saved: await saveNow(), value: area()?.value ?? null, emptyRows, items: [...rootEl.querySelectorAll('article.dr-ww li[data-ww-unit]')].map((l) => l.textContent.trim()) };
		};
		let r = await blankItem('- [ ] 8\n- [ ] 8\n- \n\n1. 8\n2. 8\n3. 8\n');
		// v1.0.117: the blank before an ORDERED list is a gap of its own (two lists), shown as a row before the key too — so the item's
		// emptied line simply joins it: two blank lines, exactly as many empty rows as there were before the key (the dash row and the gap row)
		check('AP-blank: Backspace on an empty item in front of a blank line and an ordered list empties its line and leaves the gap alone (v1.0.115: the gap used to be swallowed into the item and doubled by the key)', !r.error && r.saved === '- [ ] 8\n- [ ] 8\n\n\n1. 8\n2. 8\n3. 8\n', JSON.stringify(r));
		check('AP-blank: … the caret stays on the empty row; as many empty rows as before the key (the emptied line and the gap), the two tasks and the three ordered items follow', !r.error && r.value === '' && r.emptyRows === 2 && rootEl.querySelectorAll('article.dr-ww ul li[data-ww-unit]').length === 2 && rootEl.querySelectorAll('article.dr-ww ol li[data-ww-unit]').length === 3, JSON.stringify(r));
		await leaveEdit();
		r = await blankItem('- [ ] 8\n- [ ] 8\n- \n\n\n1. 8\n');
		check('AP-blank: … a run of two blank lines is not carried (the list ends at the first) — they were two visible rows before and stay two, plus the item\'s own empty line', !r.error && r.saved === '- [ ] 8\n- [ ] 8\n\n\n\n1. 8\n' && r.emptyRows === 3, JSON.stringify(r));
		await leaveEdit();
		r = await blankItem('- [ ] 8\n- [ ] 8\n- \n1. 8\n');
		check('AP-blank: … an item without a carried blank is unchanged: its line becomes the blank line', !r.error && r.saved === '- [ ] 8\n- [ ] 8\n\n1. 8\n' && r.emptyRows === 1, JSON.stringify(r));
		await leaveEdit();
		r = await blankItem('- a\n- b\n- \n');
		check('AP-blank: … the last item of a document becomes its empty last line', !r.error && r.saved === '- a\n- b\n\n' && r.emptyRows === 1, JSON.stringify(r));
		await leaveEdit();
		r = await blankItem('- a\n\n- \n\n- c\n');
		check('AP-blank: … the middle item of a loose list: its own blank collapses, the loose separator above it stays (it was three blank lines)', !r.error && r.saved === '- a\n\n\n- c\n', JSON.stringify(r));
		await leaveEdit();
		r = await blankItem('- [ ] 8\n- [ ] 8\n- [ ] \n\n1. 8\n', 2);
		check('AP-blank: … an empty TASK goes the same way: the checkbox first, then the marker — its line joins the gap, nothing doubles', !r.error && r.saved === '- [ ] 8\n- [ ] 8\n\n\n1. 8\n' && r.emptyRows === 2, JSON.stringify(r));
		// ⌘Z brings the item back with its blank
		await fire(area(), KEY('z', { metaKey: true }));
		await fire(area(), KEY('z', { metaKey: true }));
		check('AP-blank: … ⌘Z undoes it step by step: the marker, then the checkbox', (await saveNow()) === '- [ ] 8\n- [ ] 8\n- [ ] \n\n1. 8\n' && area()?.value === '' && !!rootEl.querySelector('li.dr-ww-item-active.dr-task'), JSON.stringify([await saveNow(), rootEl.querySelector('li.dr-ww-item-active')?.className]));
		await leaveEdit();
		// Enter on an empty item (the other way out of a list) still normalizes the junction to one blank line
		await scene('- [ ] 8\n- [ ] 8\n- \n\n\n1. 8\n', true);
		await act(async () => { await sleep(40); });
		const emptyRow = [...rootEl.querySelectorAll('article.dr-ww li[data-ww-unit] .dr-ww-line')].find((el) => el.textContent.trim() === '');
		await clickEl(emptyRow);
		await act(async () => { await sleep(30); });
		await fire(area(), KEY('Enter'));
		d = await saveNow();
		check('AP-blank: Enter on an empty item (exit) leaves one blank line too — both ways out of a list agree', d === '- [ ] 8\n- [ ] 8\n\n1. 8\n', JSON.stringify(d));
		await leaveEdit();
		globalThis.__DR_REAL_RENDER__ = realRenderBefore;
	}

	// ---------- AQ. v1.0.116: Backspace on a NESTED empty task dedents first (the cleared "    * " under a text parent is not a list item in markdown); Tab keeps a task's caret; Tab on a marker-only item under its parent's text is a no-op (a reader's log + screenshot) ----------
	{
		const src = fs.readFileSync(new URL('../client.js', import.meta.url), 'utf8');
		const promoteAt = src.indexOf("wwGesture('bs', { mode: 'item-promote' })");
		const clearAt = src.indexOf("wwGesture('bs', { mode: 'task-clear' })");
		check('AQ-order: in the Backspace handler the nested-item branch (dedent) comes BEFORE the empty-task branch (checkbox): a nested task dedents first', promoteAt > 0 && clearAt > promoteAt, JSON.stringify([promoteAt, clearAt]));
		check('AQ-order: … the dedent lands the caret after the task prefix too (wwMarkerEnd stops at the marker)', /onSplit\(whole, wwMarkerEnd\(out\) \+ taskPrefix\.length, \{ dedentBy: cut \}\)/u.test(src));
		check('AQ-tab-caret: Tab places the caret after the task prefix as well — it used to drop to the start of a task\'s text', /const caretAfter = wwMarkerEnd\(out\) \+ taskPrefix\.length \+ Math\.max\(caretStart, caretEnd\);/u.test(src) && !/wwMarkerEnd\(out\) \+ Math\.max\(caretStart, caretEnd\)/u.test(src));
		check('AQ-tab-empty: the Tab window takes an "empty item" flag and reports emptyNest — a marker-only line right under its parent\'s text cannot be a list item (markdown: "- 8⏎    * " renders as "<li>8*</li>")', /function wwTabWindow\(text, start, cur, empty = false\)/u.test(src) && /emptyNest = pit === null \|\| \(pit\.indentLen < cur \+ WW_LIST_UNIT && !pit\.emptyItem\)/u.test(src) && /wwTabWindow\(value, s\.start, [^\n]*emptyItem === true\)/u.test(src) && /if \(tabWin && tabWin\.emptyNest\) \{ wwGesture\('tab', \{ mode: 'item', noop: 'empty-item-under-text' \}\); return; \}/u.test(src));
		const unitLine = (k) => rootEl.querySelector(`article.dr-ww li[data-ww-unit="${k}"] .dr-ww-line`);
		const activeLi = () => rootEl.querySelector('li.dr-ww-item-active');
		const bs = async () => { area().setSelectionRange(0, 0); await fire(area(), KEY('Backspace')); };
		// the reader's sequence: Enter, Tab, then Backspace ×3
		await scene('- [ ] 8\n- [ ] 8\n- [ ] 9\n', true);
		await act(async () => { await sleep(40); });
		await clickEl(unitLine(1));
		await act(async () => { await sleep(30); });
		area().setSelectionRange(area().value.length, area().value.length);
		await fire(area(), KEY('Enter'));
		check('AQ-nested: Enter continues the task', (await saveNow()) === '- [ ] 8\n- [ ] 8\n- [ ] \n- [ ] 9\n' && area()?.value === '');
		await fire(area(), KEY('Tab'));
		let d = await saveNow();
		check('AQ-nested: Tab nests it — the nested level\'s bullet, still a task, still its own item', d === '- [ ] 8\n- [ ] 8\n    * [ ] \n- [ ] 9\n' && !!activeLi()?.classList.contains('dr-task') && area()?.value === '', JSON.stringify([d, activeLi()?.className]));
		await bs();
		d = await saveNow();
		check('AQ-nested: Backspace on the nested empty task DEDENTS it (the checkbox stays) — it used to clear the checkbox into "    * ", which markdown keeps as the parent\'s text: the row showed a raw "*" and the next Backspace deleted the line', d === '- [ ] 8\n- [ ] 8\n- [ ] \n- [ ] 9\n' && !!activeLi()?.classList.contains('dr-task') && activeLi()?.querySelector('.dr-ww-item-marker')?.textContent === '' && area()?.value === '', JSON.stringify([d, activeLi()?.className, activeLi()?.querySelector('.dr-ww-item-marker')?.textContent]));
		await bs();
		d = await saveNow();
		check('AQ-nested: … the next Backspace clears the checkbox (top level, as before)', d === '- [ ] 8\n- [ ] 8\n- \n- [ ] 9\n' && activeLi()?.querySelector('.dr-ww-item-marker')?.textContent === '-' && !activeLi()?.classList.contains('dr-task'), JSON.stringify([d, activeLi()?.innerHTML.slice(0, 120)]));
		await bs();
		d = await saveNow();
		check('AQ-nested: … and the one after that leaves the blank line — indentation first, then the empty line, never a raw marker', d === '- [ ] 8\n- [ ] 8\n\n- [ ] 9\n' && !!rootEl.querySelector('.dr-ww-para-active') && !rootEl.querySelector('article.dr-ww .dr-ww-run')?.textContent.includes('*'), JSON.stringify(d));
		await leaveEdit();
		// a nested empty task after a nested sibling: dedent as well
		await scene('- [ ] 8\n    - [ ] x\n    - \n', true);
		await act(async () => { await sleep(40); });
		await clickEl(unitLine(2));
		await act(async () => { await sleep(30); });
		await bs();
		check('AQ-nested: a valid nested empty bullet (after a nested sibling) dedents the same way', (await saveNow()) === '- [ ] 8\n    - [ ] x\n- \n' && activeLi()?.querySelector('.dr-ww-item-marker')?.textContent === '-' && area()?.value === '', JSON.stringify([await saveNow(), activeLi()?.innerHTML.slice(0, 120)]));
		await leaveEdit();
		// Tab keeps a task's caret
		await scene('- [ ] 8\n- [ ] hello\n', true);
		await act(async () => { await sleep(40); });
		await clickEl(unitLine(1));
		await act(async () => { await sleep(30); });
		area().setSelectionRange(2, 2);
		await fire(area(), KEY('Tab'));
		d = await saveNow();
		check('AQ-caret: Tab on a task keeps the caret where it was in the text (it jumped to the text\'s start)', d === '- [ ] 8\n    * [ ] hello\n' && area()?.value === 'hello' && area()?.selectionStart === 2 && area()?.selectionEnd === 2, JSON.stringify([d, area()?.selectionStart]));
		await fire(area(), KEY('Tab', { shiftKey: true }));
		d = await saveNow();
		check('AQ-caret: … and so does Shift+Tab', d === '- [ ] 8\n- [ ] hello\n' && area()?.selectionStart === 2, JSON.stringify([d, area()?.selectionStart]));
		await leaveEdit();
		// Tab on a marker-only item under its parent's text: a no-op instead of a line markdown turns into text
		await scene('- 8\n- \n- 9\n', true);
		await act(async () => { await sleep(40); });
		await clickEl(unitLine(1));
		await act(async () => { await sleep(30); });
		await fire(area(), KEY('Tab'));
		d = await saveNow();
		check('AQ-empty-tab: Tab on an empty bullet right under a text item does nothing — it used to write "    * ", which is the parent\'s text in markdown (the row showed a raw "*")', (d ?? '- 8\n- \n- 9\n') === '- 8\n- \n- 9\n' && area()?.value === '' && activeLi()?.querySelector('.dr-ww-item-marker')?.textContent === '-', JSON.stringify([d, activeLi()?.innerHTML.slice(0, 120)]));
		check('AQ-empty-tab: … the three items are still three items', [...rootEl.querySelectorAll('article.dr-ww li[data-ww-unit]')].map((l) => l.getAttribute('data-ww-unit')).join(',') === '0,1,2' && !rootEl.querySelector('article.dr-ww')?.textContent.includes('*'));
		await leaveEdit();
		await scene('- \n- \n- 9\n', true);
		await act(async () => { await sleep(40); });
		await clickEl(unitLine(1));
		await act(async () => { await sleep(30); });
		await fire(area(), KEY('Tab'));
		d = await saveNow();
		check('AQ-empty-tab: … under a marker-only parent the empty bullet nests fine (markdown keeps that one)', d === '- \n    * \n- 9\n' && activeLi()?.querySelector('.dr-ww-item-marker')?.textContent === '*' && area()?.value === '', JSON.stringify([d, activeLi()?.innerHTML.slice(0, 120)]));
		await leaveEdit();
		// the top-level order is unchanged
		await scene('- [ ] \n- b', true);
		await clickEl(unitLine(0));
		await act(async () => { await sleep(30); });
		await bs();
		check('AQ-top: a TOP-level empty task still clears its checkbox first', (await saveNow()) === '- \n- b' && activeLi()?.querySelector('.dr-ww-item-marker')?.textContent === '-');
		await leaveEdit();
	}

	// ---------- AR. v1.0.117: a blank line between two DIFFERENT lists is a real gap the editor shows as a row — the blank between a task and an ordered list no longer vanishes on the next Enter (a reader's screenshot + log) ----------
	{
		const src = fs.readFileSync(new URL('../client.js', import.meta.url), 'utf8');
		check('AR-gap: the block splitter tracks the open lists by indent (their markers) and bridges a blank only when the next item continues an open list at its level or nests under the previous item — a different marker at the outermost level starts a new list (a gap)', /function wwSameMarker\(a, b\)/u.test(src) && /function wwMarkerKey\(it\)/u.test(src) && /const continuesOpen = openLists\.some\(\(m\) => m\.indent === nextItem\.indentLen && m\.key === wwMarkerKey\(nextItem\)\);/u.test(src) && /const newTopList = nLead === pLead && !wwSameMarker\(prevContent, next\) && !openLists\.some\(\(m\) => m\.indent < nLead\);/u.test(src) && /bridge = !newTopList && \(continuesOpen \|\| inPrevWindow\);/u.test(src) && /if \(li0 !== null\) \{/u.test(src) && !/nestedListLine\(|isListLine\(/u.test(src));
		globalThis.__DR_REAL_RENDER__ = true;
		const blanksBetween = () => {
			const art = rootEl.querySelector('article.dr-ww');
			const kids = [...art.children];
			return kids.map((el) => el.tagName === 'DIV' && el.classList.contains('dr-ww-blank') ? 'B' : el.tagName === 'DIV' ? 'P' : el.tagName + '[' + el.children.length + ']').join(' ');
		};
		await scene('- [ ] 8\n\n1. 8\n', true);
		await act(async () => { await sleep(40); });
		check('AR-gap (WYSIWYG): "- [ ] 8⏎⏎1. 8" — a blank row sits between the task and the ordered item (it was swallowed into the task\'s unit, no row)', blanksBetween() === 'UL[1] B OL[1]', blanksBetween());
		await clickEl(rootEl.querySelector('article.dr-ww li[data-ww-unit="1"] .dr-ww-line'));
		await act(async () => { await sleep(30); });
		area().setSelectionRange(area().value.length, area().value.length);
		await fire(area(), KEY('Enter'));
		let d = await saveNow();
		check('AR-gap: Enter at the end of the ordered item continues the list AND the blank row between the two lists stays', d === '- [ ] 8\n\n1. 8\n2. \n' && blanksBetween() === 'UL[1] B OL[2]', JSON.stringify([d, blanksBetween()]));
		await leaveEdit();
		for (const [name, doc, want] of [['loose bullet list stays one block', '- a\n\n- b\n', 'UL[2]'], ['loose ordered list stays one block', '1. a\n\n2. b\n', 'OL[2]'], ['a nested item across the blank stays in the block', '- a\n\n    - b\n', 'UL[1]'], ['an outdented sibling across the blank continues the list', '- x\n    - a\n\n- b\n', 'UL[2]'], ['two bullet lists of different bullets get the gap', '- a\n\n* b\n', 'UL[1] B UL[1]'], ['an ordered list after a bullet list gets the gap', '- a\n\n1. b\n', 'UL[1] B OL[1]'], ['a paragraph between lists is still a paragraph with its own blank rows around it', '- a\n\nb\n\n- c\n', 'UL[1] B P B UL[1]']]) {
			await scene(doc, true);
			await act(async () => { await sleep(40); });
			check(`AR-gap: ${name}`, blanksBetween() === want, JSON.stringify([doc, blanksBetween()]));
			await leaveEdit();
		}
		// the gap row is a real blank line: click it, type, save
		await scene('- [ ] 8\n\n1. 8\n', true);
		await act(async () => { await sleep(40); });
		await clickEl(rootEl.querySelector('article.dr-ww .dr-ww-blank'));
		await act(async () => { await sleep(30); });
		await setInput(area(), 'x');
		d = await saveNow();
		check('AR-gap: typing on the gap row between a list and the next block keeps the blank and makes the text a paragraph below it (v1.0.120: consuming the blank would glue the text onto the item as a lazy continuation)', d === '- [ ] 8\n\nx\n1. 8\n', JSON.stringify(d));
		await leaveEdit();
		// the reading view follows markdown: two lists of different bullets stay two lists
		await openFile('/tmp/qw-ar.md', '- a\n\n* b\n');
		const rart = rootEl.querySelector('article.dr-md');
		check('AR-gap (reading): "- a⏎⏎* b" renders as two <ul> elements — the editor\'s gap row mirrors what markdown makes of it', rart.querySelectorAll('ul').length === 2 && rart.querySelectorAll('li').length === 2, rart.innerHTML.slice(0, 200));
		globalThis.__DR_REAL_RENDER__ = realRenderBefore;
	}

	// ---------- AS. v1.0.118: the word count lives in the STATUS BAR, centered on the version's line (a reader's request) — no longer a toolbar item ----------
	{
		const srcText = fs.readFileSync(new URL('../client.js', import.meta.url), 'utf8');
		check('AS-words: the status bar is a three-column grid — message | count | version — so the count is centered whatever the two sides hold; a long message truncates instead of pushing it', /\.dr-status\{flex:none;display:grid;grid-template-columns:1fr auto 1fr;/u.test(srcText) && /\.dr-status-words\{justify-self:center;white-space:nowrap;padding:0 12px\}/u.test(srcText) && /\.dr-status-ver\{justify-self:end;white-space:nowrap\}/u.test(srcText) && /\.dr-status-msg\{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap\}/u.test(srcText));
		check('AS-words: the view reports the count to the panel through onWordCount (debounced, cleared when editing ends and on unmount); the panel keeps it for both status bars', /function MarkdownView\(\{[^}]*onWordCount = null \}\) \{/u.test(srcText) && /onWordCountRef\.current\?\.\(drCountWords\(editor\.draft\)\), 300\)/u.test(srcText) && /if \(!editor\.editing\) \{ onWordCountRef\.current\?\.\(null\); return undefined; \}/u.test(srcText) && /useEffect\(\(\) => \(\) => onWordCountRef\.current\?\.\(null\), \[\]\)/u.test(srcText) && !/const \[words, setWords\]/u.test(srcText) && (srcText.match(/onWordCount: setWordCount/g) ?? []).length === 2 && (srcText.match(/const \[wordCount, setWordCount\] = useState\(null\);/g) ?? []).length === 2 && (srcText.match(/className: 'dr-status-words', 'data-doc-reader-words': '1'/g) ?? []).length === 2);
		check('AS-words: the toolbar no longer carries the count', !/className: 'dr-words', 'data-doc-reader-words': '1'/u.test(srcText) && !/words \? h\('span', \{ className: 'dr-words'/u.test(srcText));
		await scene('hello world', true);
		await act(async () => { await sleep(380); });
		const el = rootEl.querySelector('.dr-status [data-doc-reader-words]');
		check('AS-words (WYSIWYG): while editing the count sits on the status bar between the message and the version, with its tooltip — and nowhere in the toolbar', !!el && el.classList.contains('dr-status-words') && el.previousElementSibling?.classList.contains('dr-status-msg') && el.nextElementSibling?.classList.contains('dr-status-ver') && /^panel\.wordCount$/u.test(el.textContent) && el.getAttribute('title') === 'panel.wordCountTitle' && !rootEl.querySelector('.dr-viewbar [data-doc-reader-words]'), el?.outerHTML ?? String(!!el));
		await leaveEdit();
		await act(async () => { await sleep(60); });
		check('AS-words: … and it is gone once editing ends (the reading view has no count, as before)', !rootEl.querySelector('[data-doc-reader-words]') && !!rootEl.querySelector('.dr-status .dr-status-ver'));
	}

	// ---------- AT. v1.0.119 → v1.0.120: the line Enter opens after a list item's text is a top-level paragraph row (no indent); the first text typed on a blank right after a list becomes a paragraph BELOW the blank — never a lazy continuation that jumps into the item; an empty bullet after an open list no longer makes the block "structural" (a reader's logs + screenshots) ----------
	{
		const src = fs.readFileSync(new URL('../client.js', import.meta.url), 'utf8');
		check('AT-trail: a blank line right after a list item is a top-level row (the v1.0.119 join into the list group is gone); its item record carries afterList and commits through spliceAfterList', !/trailsList|lastTopList/u.test(src) && /const afterList = !!\(s\.group === -1 && s\.unit === 'para' && segs\[i - 1\] && segs\[i - 1\]\.unit === 'item' && segs\[i - 1\]\.group !== -1 && segs\[i - 1\]\.end === s\.start\);/u.test(src) && /commit: \(next\) => \(afterList && next !== '' \? spliceAfterList\(i, next\) : splice\(i, next \+ nl\)\)/u.test(src) && /const spliceAfterList = \(i, next\) => \{/u.test(src) && /onChange\(valueRef\.current\.slice\(0, s\.start\) \+ '\\n' \+ next \+ valueRef\.current\.slice\(s\.end\)\);/u.test(src));
		check('AT-struct: an empty bullet after an open list is not a setext line — the structural verdict skips "-"/"- " when a list item precedes it in the block', /const itemLineBefore = \(k\) => lines\.slice\(0, k\)\.some\(\(pl\) => \/\^ \{0,3\}\(\?:\[-\*\+\]\|\\d\{1,9\}\[\.\)\]\)\(\?:\[ \\t\]\|\$\)\/\.test\(pl\) && !WW_THEMATIC_RE\.test\(pl\)\);/u.test(src) && /const structuralHit = lines\.some\(\(l, k\) => WW_STRUCTURAL_RE\.test\(l\) && !\(\/\^\\s\{0,3\}-\\s\*\$\/\.test\(l\) && itemLineBefore\(k\)\)\);/u.test(src));
		const topRow = () => { const a = area(); return !!a && !a.closest('ul') && !a.closest('ol'); }; // the active row is not inside any list
		const contLine = (k) => [...document.querySelectorAll('article.dr-ww li[data-ww-unit] .dr-ww-line')][k];
		// the reader's first report: Enter at the end of the item's last line, then type
		await scene('- [ ] 8\n好的吗的\n好的\n好的 1\n1. 8\n', true);
		await act(async () => { await sleep(40); });
		await clickEl(contLine(3));
		await act(async () => { await sleep(30); });
		area().setSelectionRange(area().value.length, area().value.length);
		await fire(area(), KEY('Enter'));
		let d = await saveNow();
		check('AT-trail: Enter at the end of the item\'s last line opens a TOP-LEVEL empty row (no indent) — the blank line ends the list', topRow() && area()?.value === '' && d === '- [ ] 8\n好的吗的\n好的\n好的 1\n\n1. 8\n', JSON.stringify([topRow(), d]));
		await setInput(area(), '好的 2');
		d = await saveNow();
		check('AT-trail: typing on it keeps the blank line and puts the text on the line below — a paragraph, not a lazy continuation of the item', d === '- [ ] 8\n好的吗的\n好的\n好的 1\n\n好的 2\n1. 8\n' && topRow() && area()?.value === '好的 2', JSON.stringify([d, topRow(), area()?.value]));
		await clickEl(contLine(0)); // the caret leaves
		await act(async () => { await sleep(40); });
		const p2 = [...rootEl.querySelectorAll('article.dr-ww > .dr-ww-para-line')].find((l) => l.textContent.trim() === '好的 2');
		const gap = rootEl.querySelector('article.dr-ww > .dr-ww-blank');
		check('AT-trail: … after the caret leaves, the blank row and the paragraph are top-level rows — the text stays where it was typed (no jump into the item)', !!p2 && !p2.closest('li') && !!gap && !rootEl.querySelector('li')?.textContent.includes('好的 2'), JSON.stringify([!!p2, !!gap]));
		await clickEl(p2);
		await act(async () => { await sleep(30); });
		check('AT-trail: … and activated again it is still a top-level paragraph row', topRow() && area()?.value === '好的 2');
		await leaveEdit();
		// a soft break in the MIDDLE of the item's lines
		await scene('- [ ] 8\n好的吗的\n好的\n好的 1\n1. 8\n', true);
		await act(async () => { await sleep(40); });
		await clickEl(contLine(2));
		await act(async () => { await sleep(30); });
		area().setSelectionRange(area().value.length, area().value.length);
		await fire(area(), KEY('Enter'));
		check('AT-trail: Enter after a line in the MIDDLE of the item opens a top-level row too', topRow());
		await setInput(area(), '好的 2');
		d = await saveNow();
		check('AT-trail: … typed on, it is a paragraph between the item and the lines below (which the blank line had already made paragraphs)', d === '- [ ] 8\n好的吗的\n好的\n\n好的 2\n好的 1\n1. 8\n' && topRow(), JSON.stringify(d));
		await leaveEdit();
		// Enter twice leaves the list; typing there is a paragraph as well
		await scene('- [ ] 8\n好的 1\n1. 8\n', true);
		await act(async () => { await sleep(40); });
		await clickEl(contLine(1));
		await act(async () => { await sleep(30); });
		area().setSelectionRange(area().value.length, area().value.length);
		await fire(area(), KEY('Enter'));
		await fire(area(), KEY('Enter'));
		await setInput(area(), '好的 2');
		d = await saveNow();
		check('AT-trail: Enter twice then type: a paragraph separated by one blank line (the second blank was the line typed on)', d === '- [ ] 8\n好的 1\n\n好的 2\n1. 8\n' && topRow(), JSON.stringify(d));
		await leaveEdit();
		// the reader's second report, part 1: a task cleared to a blank line — re-activated, the blank has no indent
		await scene('8\n- [ ] 8\n- [ ] \n1. 8\n2.\n', true);
		await act(async () => { await sleep(40); });
		await clickEl(contLine(1)); // the empty task
		await act(async () => { await sleep(30); });
		area().setSelectionRange(0, 0);
		await fire(area(), KEY('Backspace'));
		d = await saveNow();
		check('AT-blank: Backspace on the empty task clears the checkbox (the item stays interactive, marker "-")', d === '8\n- [ ] 8\n- \n1. 8\n2.\n' && rootEl.querySelector('li.dr-ww-item-active .dr-ww-item-marker')?.textContent === '-' && area()?.rows === 1, JSON.stringify([d, rootEl.querySelector('li.dr-ww-item-active')?.innerHTML.slice(0, 120)]));
		await fire(area(), KEY('Backspace'));
		d = await saveNow();
		check('AT-blank: … the next Backspace leaves a blank line — the active row is top-level, no indent', d === '8\n- [ ] 8\n\n1. 8\n2.\n' && topRow() && area()?.value === '', JSON.stringify([d, topRow()]));
		await clickEl(contLine(0));
		await act(async () => { await sleep(40); });
		await clickEl(rootEl.querySelector('article.dr-ww > .dr-ww-blank'));
		await act(async () => { await sleep(30); });
		check('AT-blank: … re-activated, the empty row is still top-level (v1.0.119 showed it inside the list, indented)', topRow() && area()?.value === '' && !rootEl.querySelector('article.dr-ww ul .dr-ww-para-active'), rootEl.querySelector('article.dr-ww ul .dr-ww-para-active')?.outerHTML.slice(0, 80) ?? 'none in the list');
		await setInput(area(), 'x');
		d = await saveNow();
		check('AT-blank: … typing on it makes a paragraph below the blank, unindented', d === '8\n- [ ] 8\n\nx\n1. 8\n2.\n' && topRow(), JSON.stringify(d));
		await leaveEdit();
		// part 2: a paragraph directly followed by a list with an empty item — no whole-block textarea
		await scene('8\n- [ ] 8\n- [ ] \n1. 8\n2.\n', true);
		await act(async () => { await sleep(40); });
		const units = () => rootEl.querySelectorAll('article.dr-ww li[data-ww-unit]').length;
		check('AT-struct: "8⏎- [ ] 8⏎- [ ] ⏎1. 8⏎2." is a paragraph and two lists — four item units, no whole-block editor', units() === 4 && !rootEl.querySelector('article.dr-ww textarea[data-ww-unit]')?.value.includes('- [ ] 8'), JSON.stringify([units(), rootEl.querySelector('article.dr-ww')?.innerHTML.slice(0, 160)]));
		await clickEl(contLine(1));
		await act(async () => { await sleep(30); });
		area().setSelectionRange(0, 0);
		await fire(area(), KEY('Backspace'));
		check('AT-struct: … clearing the empty task keeps every row interactive (the block used to turn into one textarea holding "8⏎- [ ] 8⏎- ⏎…")', (await saveNow()) === '8\n- [ ] 8\n- \n1. 8\n2.\n' && units() === 4 && area()?.value === '' && area()?.rows === 1 && !area()?.value.includes('\n'), JSON.stringify([await saveNow(), units(), area()?.value]));
		await leaveEdit();
		await scene('para\n- \n', true);
		await act(async () => { await sleep(40); });
		check('AT-struct: a lone "- " after a paragraph is still a setext line (markdown: <h2>) — one structural block, no items', units() === 0 && rootEl.querySelectorAll('article.dr-ww .dr-ww-block').length === 1, rootEl.querySelector('article.dr-ww')?.innerHTML.slice(0, 160));
		await leaveEdit();
	}

	// ---------- AU. v1.0.121: the group anchors — a bar that stays on top of the settings page, a row above the ⚙ overlay's form ----------
	{
		const srcText = fs.readFileSync(new URL('../client.js', import.meta.url), 'utf8');
		check('AU-anchors: the stylesheet — a sticky bar painted in the panel\'s background, chips with hover, a focus ring offset (the ring itself is the shell\'s) and a marked group',
			/\.dr-anchors\{display:flex;flex-wrap:wrap;gap:4px;flex:none\}/u.test(srcText)
			&& /\.dr-anchors-sticky\{position:sticky;top:0;z-index:3;padding:4px 0 10px;background:var\(--dsw-alias-bg-layer-2\);border-bottom:\.5px solid var\(--dsw-alias-border-l2\)\}/u.test(srcText) // the toolbar's separator, not the fainter one between groups
			&& /\.dr-anchor:hover\{color:var\(--dsw-alias-label-primary\);background:var\(--dsw-alias-interactive-bg-hover\)\}/u.test(srcText)
			&& /\.dr-anchor\[aria-current="true"\]\{color:var\(--dsw-alias-label-primary\);background:var\(--dsw-alias-interactive-bg-hover\)\}/u.test(srcText) && !/\.dr-anchor\{[^}]*font-weight/u.test(srcText) // v1.0.122: bold sits on the marked chip's label only (see AX) — the chip itself keeps its width
			&& /\.dr-anchor:focus-visible\{outline-offset:2px\}/u.test(srcText) && !/\.dr-anchor[^{]*\{[^}]*outline:2px solid/u.test(srcText)); // the ring's color and width are the shell's own
		const barCss = (/(\.dr-anchors\{[\s\S]*?\.dr-anchor:focus-visible\{[^}]*\})/u.exec(srcText) ?? ['', ''])[1];
		check('AU-anchors: … with theme tokens only (no hard-coded color)', barCss.length > 0 && !/#[0-9a-f]{3,8}\b|rgba?\(/iu.test(barCss), barCss.length);
		check('AU-anchors: one list names the groups — the form\'s heads, the anchors and their labels read it; no group key is written out twice',
			/const SETTINGS_GROUPS = \['notes', 'editing', 'reading', 'ai', 'language'\];/u.test(srcText)
			&& /const SETTINGS_GROUP_LABEL = \{ notes: 'panel\.groupNotes', editing: 'panel\.groupEditing', reading: 'panel\.groupReading', ai: 'panel\.groupAi', language: 'panel\.groupLanguage' \};/u.test(srcText)
			&& !/data-doc-reader-settings-group': '/u.test(srcText));
		// the page, the way the shell mounts it: inside a content column that scrolls on its own
		await act(async () => { root.render(React.createElement('div')); }); // one reader at a time
		const Section = componentRefs['settings.section'];
		const shell = document.createElement('div');
		document.body.appendChild(shell);
		const column = document.createElement('div'); // stands in for the dialog's content column
		shell.appendChild(column);
		const page = createRoot(column);
		localStorage.setItem('dsh-doc-reader:settings', JSON.stringify({ fontSize: 15 }));
		// jsdom has no layout: the bar and the five heads report where a 2000 px tall form would put them as the column scrolls
		const KEYS = ['notes', 'editing', 'reading', 'ai', 'language'];
		const layout = { barTop: 60, heads: [150, 420, 800, 1180, 1500] };
		const gbc0 = dom.window.Element.prototype.getBoundingClientRect;
		dom.window.Element.prototype.getBoundingClientRect = function () {
			const key = this.getAttribute('data-doc-reader-settings-group');
			if (key) return { top: layout.heads[KEYS.indexOf(key)], bottom: layout.heads[KEYS.indexOf(key)] + 30, height: 30, left: 0, right: 0, width: 0 };
			if (this.hasAttribute('data-doc-reader-settings-anchors')) return { top: layout.barTop, bottom: layout.barTop + 38, height: 38, left: 0, right: 0, width: 0 };
			return gbc0.call(this);
		};
		await act(async () => { page.render(React.createElement(Section, { close: () => {}, t: (k) => k })); });
		await act(async () => { await sleep(60); });
		const bar = () => column.querySelector('[data-doc-reader-settings-anchors]');
		const chips = () => [...column.querySelectorAll('[data-doc-reader-anchor]')];
		const marked = (scope = column) => [...scope.querySelectorAll('[data-doc-reader-anchor][aria-current="true"]')].map((b) => b.getAttribute('data-doc-reader-anchor')).join(',');
		const pageOrder = [...column.querySelectorAll('*')];
		const titleAt = pageOrder.findIndex((el) => el.getAttribute('data-doc-reader-client-version') === '1');
		const hintAt = pageOrder.findIndex((el) => el.children.length === 0 && el.textContent === 'panel.settingsInstant');
		check('AU-anchors (page): a sticky bar of five buttons between the title and the hint, naming the groups in the form\'s order; the first group is the one marked',
			bar()?.getAttribute('data-doc-reader-settings-anchors') === 'sticky' && bar().tagName === 'NAV' && bar().classList.contains('dr-anchors-sticky') && bar().getAttribute('aria-label') === 'panel.settingsGroups'
			&& chips().map((b) => b.getAttribute('data-doc-reader-anchor')).join(',') === 'notes,editing,reading,ai,language' && chips().map((b) => b.textContent).join('|') === 'panel.groupNotes|panel.groupEditing|panel.groupReading|panel.groupAi|panel.groupLanguage'
			&& chips().every((b) => b.type === 'button' && b.className === 'dr-anchor') && titleAt >= 0 && pageOrder.indexOf(bar()) > titleAt && pageOrder.indexOf(bar()) < hintAt && marked() === 'notes'
			&& [...column.querySelectorAll('[data-doc-reader-settings-group]')].map((el) => el.getAttribute('data-doc-reader-settings-group')).join(',') === 'notes,editing,reading,ai,language',
			JSON.stringify({ bar: bar()?.outerHTML.slice(0, 200), marked: marked(), titleAt, hintAt }));
		check('AU-anchors (page): the page keeps its head, hint, form and Done button', !!column.querySelector('[data-doc-reader-settings-form]') && !!column.querySelector('[data-doc-reader-settings-done]') && hintAt > 0);
		// the marker follows the scroll: the group in view is the last one whose head has passed the bar's lower edge
		const scrollTo = async (offset) => {
			layout.barTop = Math.max(60 - offset, 0); // stuck at the top of the column from 60 px on
			layout.heads = [150, 420, 800, 1180, 1500].map((top) => top - offset);
			await act(async () => { column.dispatchEvent(new dom.window.Event('scroll')); });
			await act(async () => { await sleep(10); });
		};
		const trail = [];
		for (const offset of [0, 100, 300, 400, 700, 900, 1200, 1400, 1600, 1900]) { await scrollTo(offset); trail.push(`${offset}:${marked()}`); }
		check('AU-anchors (page): the marker follows the scroll — the last group whose head has passed the bar is the one marked', trail.join(' ') === '0:notes 100:notes 300:notes 400:editing 700:editing 900:reading 1200:ai 1400:ai 1600:language 1900:language', trail.join(' '));
		// the end of the scroll: the last group may be too short to ever reach the bar
		column.style.overflowY = 'auto';
		Object.defineProperty(column, 'clientHeight', { value: 500, configurable: true });
		Object.defineProperty(column, 'scrollHeight', { value: 2400, configurable: true });
		const atScrollTop = async (value) => { Object.defineProperty(column, 'scrollTop', { value, configurable: true }); await act(async () => { column.dispatchEvent(new dom.window.Event('scroll')); }); await act(async () => { await sleep(10); }); };
		await scrollTo(1300); // the AI head just passed; the language head is still 150 px below the bar
		check('AU-anchors (page): the column scrolls, but is not at its end — the marker is where the heads are (AI)', marked() === 'ai', marked());
		await atScrollTop(1300); // 1300 + 500 = 1800 < 2400
		check('AU-anchors (page): … a column that is not at its end changes nothing', marked() === 'ai', marked());
		Object.defineProperty(column, 'scrollHeight', { value: 1798, configurable: true });
		await atScrollTop(1300); // 1300 + 500 = 1800 ≥ 1798: the end of the scroll
		check('AU-anchors (page): at the very end of the scroll the last group is the one marked — it can be too short to ever reach the bar', marked() === 'language', marked());
		column.style.overflowY = ''; // back to a column whose scroll position is not known
		// a click
		const intoView = [];
		const siv0 = dom.window.Element.prototype.scrollIntoView;
		dom.window.Element.prototype.scrollIntoView = function (opts) { intoView.push({ key: this.getAttribute('data-doc-reader-settings-group'), margin: this.style.scrollMarginTop, opts }); };
		await scrollTo(0);
		await clickBtn(chips()[3]); // AI writing notes
		check('AU-anchors (page): a click marks the group at once and scrolls its head to 12 px under the bar\'s lower edge — the scroll margin is the bar\'s height + 12, the motion smooth',
			marked() === 'ai' && intoView.length === 1 && intoView[0].key === 'ai' && intoView[0].margin === '50px' && intoView[0].opts.block === 'start' && intoView[0].opts.behavior === 'smooth', JSON.stringify(intoView));
		await scrollTo(900);
		await scrollTo(1300); // the jump's own scrolling passes other groups, and may stop short of the line
		check('AU-anchors (page): the marker does not slide across the groups the jump passes', marked() === 'ai', marked());
		column.style.overflowY = 'auto'; // a scroller again, resting where the jump landed
		Object.defineProperty(column, 'scrollTop', { value: 1080, configurable: true }); // 1080 + 500 < 1798: not the end
		await act(async () => { await sleep(220); }); // … and comes to rest
		check('AU-anchors (page): … nor move to a neighbour once the jump has come to rest short of the line', marked() === 'ai', marked());
		Object.defineProperty(column, 'scrollTop', { value: 1010, configurable: true }); // one wheel notch back
		await act(async () => { column.dispatchEvent(new dom.window.Event('scroll')); });
		await act(async () => { await sleep(10); });
		check('AU-anchors (page): a small scroll right after the jump does not undo it — the marker holds within 80 px of where the jump landed', marked() === 'ai', marked());
		Object.defineProperty(column, 'scrollTop', { value: 600, configurable: true });
		await scrollTo(600); // the reader scrolls on
		check('AU-anchors (page): … a scroll beyond that hands the marker back to the position', marked() === 'editing', marked());
		column.style.overflowY = '';
		await clickBtn(chips()[0]);
		check('AU-anchors (page): the first group is a jump too — back to the top of the form', intoView.length === 2 && intoView[1].key === 'notes' && marked() === 'notes', JSON.stringify(intoView));
		dom.window.Element.prototype.scrollIntoView = siv0;
		dom.window.Element.prototype.getBoundingClientRect = gbc0;
		await act(async () => { page.render(null); });
		shell.remove();
		// the ⚙ overlay: the same buttons as a still row above the scrolling form
		localStorage.removeItem('dsh-doc-reader:settings');
		cleanSession();
		await remount('au-anchors-overlay');
		await clickBtn(btnByTitle('panel.settings'));
		await act(async () => { await sleep(40); });
		const dialog = rootEl.querySelector('[role="dialog"][aria-label="panel.settings"]');
		const obar = dialog?.querySelector('[data-doc-reader-settings-anchors]');
		check('AU-anchors (overlay): the same five buttons in a still row inside the card, above the scroll region — not sticky; the first group marked',
			obar?.getAttribute('data-doc-reader-settings-anchors') === 'static' && !obar.classList.contains('dr-anchors-sticky') && !dialog.querySelector('[data-doc-reader-settings-scroll] [data-doc-reader-settings-anchors]')
			&& !!dialog.querySelector('[data-doc-reader-settings-scroll] [data-doc-reader-settings-form]')
			&& [...obar.querySelectorAll('[data-doc-reader-anchor]')].map((b) => b.textContent).join('|') === 'panel.groupNotes|panel.groupEditing|panel.groupReading|panel.groupAi|panel.groupLanguage' && marked(obar) === 'notes', obar?.outerHTML.slice(0, 200));
		const oview = [];
		dom.window.Element.prototype.scrollIntoView = function (opts) { oview.push({ key: this.getAttribute('data-doc-reader-settings-group'), margin: this.style.scrollMarginTop, opts }); };
		await clickBtn(obar.querySelector('[data-doc-reader-anchor="language"]'));
		check('AU-anchors (overlay): a click marks the group and brings its head 12 px below the top of the scroll region — no bar in the way', oview.length === 1 && oview[0].key === 'language' && oview[0].margin === '12px' && oview[0].opts.block === 'start' && marked(obar) === 'language', JSON.stringify(oview));
		// the reader scrolls the overlay's form on: the marker follows — and at the end of the region the last group is the one marked.
		// (The region is a CHILD of the card the anchors were given: looking for the scroller from the card found none — seen in a real browser.)
		const oscroll = dialog.querySelector('[data-doc-reader-settings-scroll]');
		oscroll.style.overflowY = 'auto';
		Object.defineProperty(oscroll, 'clientHeight', { value: 300, configurable: true });
		Object.defineProperty(oscroll, 'scrollHeight', { value: 1200, configurable: true });
		dom.window.Element.prototype.getBoundingClientRect = function () {
			const key = this.getAttribute('data-doc-reader-settings-group');
			const tops = { notes: -500, editing: -200, reading: 100, ai: 400, language: 700 };
			if (key) return { top: tops[key], bottom: tops[key] + 30, height: 30, left: 0, right: 0, width: 0 };
			return gbc0.call(this);
		};
		const oScroll = async (top) => { Object.defineProperty(oscroll, 'scrollTop', { value: top, configurable: true }); await act(async () => { oscroll.dispatchEvent(new dom.window.Event('scroll')); }); await act(async () => { await sleep(10); }); };
		await oScroll(0);
		await act(async () => { await sleep(220); }); // the click's jump has come to rest: the next scroll is the reader's
		await oScroll(100); // 100 + 300 < 1200: not the end; the editing head is the last one above the region's top
		check('AU-anchors (overlay): the reader\'s scroll moves the marker — the last head above the region\'s top edge is the group in view', marked(obar) === 'editing', marked(obar));
		await oScroll(900); // 900 + 300 ≥ 1200: the end of the region
		check('AU-anchors (overlay): at the end of the scrolling form the last group is the one marked (the scroller is found from the heads, though it sits below the card)', marked(obar) === 'language', marked(obar));
		dom.window.Element.prototype.getBoundingClientRect = gbc0;
		dom.window.Element.prototype.scrollIntoView = siv0;
		await clickBtn([...rootEl.querySelectorAll('button')].find((b) => b.textContent === 'panel.cancel'));
		await act(async () => { await sleep(30); });
		check('AU-anchors (overlay): Cancel closes the overlay as before', !rootEl.querySelector('[role="dialog"][aria-label="panel.settings"]'));
	}

	// ---------- AV. v1.0.121: the word count shows the characters unless the setting hides them ----------
	{
		const srcText = fs.readFileSync(new URL('../client.js', import.meta.url), 'utf8');
		check('AV-chars: both status bars format the count in one place (drWordCountText); the old inline formatting is gone; only an explicit false hides the characters',
			(srcText.match(/drWordCountText\(wordCount, settings, localT\)/g) ?? []).length === 2 && !/localT\('panel\.wordCount'\)\.replace/u.test(srcText)
			&& /function drWordCountText\(count, settings, t\) \{\s*if \(settings\?\.showChars === false\) return t\('panel\.wordCountWords'\)\.replace\('\{words\}', count\.words\);/u.test(srcText)
			&& /raw\.showChars = raw\.showChars !== false;/u.test(srcText) && /showChars: true, sideSpacing: 20 \};/u.test(srcText));
		const words = () => rootEl.querySelector('.dr-status [data-doc-reader-words]');
		const stored = () => JSON.parse(localStorage.getItem('dsh-doc-reader:settings') ?? '{}');
		const note = '8\n- [ ] 8\n1. 8\n2. 8\n'; // a reader's screenshot: 6 字 · 11 字符
		const enterEditAs = async (label) => { await clickBtn([...rootEl.querySelectorAll('.dr-viewbar button')].find((b) => b.textContent === label)); await act(async () => { await sleep(40); }); }; // the Edit button carries the reader language's label
		for (const [lang, wordsOnly, tip, editLabel] of [['zh', '6 字', '字数统计', '编辑'], ['zh-tw', '6 字', '字數統計', '編輯'], ['en', '6 words', 'Word count', 'Edit']]) {
			localStorage.setItem('dsh-doc-reader:settings', JSON.stringify({ lang, showChars: false }));
			cleanSession();
			await remount(`av-chars-${lang}`);
			await openFile('/tmp/qw.md', note);
			check(`AV-chars (${lang}): the reading view has no count`, !words());
			await enterEditAs(editLabel);
			await act(async () => { await sleep(380); });
			check(`AV-chars (${lang}): switched off, the count is the words alone, with its tooltip`, words()?.textContent === wordsOnly && words().getAttribute('title') === tip, words()?.outerHTML);
		}
		// on by default — and switched in the ⚙ overlay. zh: the buttons carry their Chinese labels there.
		const clickText = (text) => { const scope = rootEl.querySelector('[role="dialog"][aria-label="设置"]') ?? rootEl; const b = [...scope.querySelectorAll('button')].find((x) => x.textContent === text); return b ? clickBtn(b) : Promise.resolve(); }; // inside the overlay while it is open — the viewbar has a "保存" of its own
		const groupOf = (el) => { const all = [...rootEl.querySelectorAll('[data-doc-reader-settings-form] *')]; const heads = [...rootEl.querySelectorAll('[data-doc-reader-settings-group]')]; const at = all.indexOf(el); return heads.filter((hd) => all.indexOf(hd) < at).pop()?.getAttribute('data-doc-reader-settings-group'); };
		localStorage.setItem('dsh-doc-reader:settings', JSON.stringify({ lang: 'zh' }));
		cleanSession();
		await remount('av-chars-default');
		await openFile('/tmp/qw.md', note);
		await enterEditAs('编辑');
		await act(async () => { await sleep(380); });
		check('AV-chars: by default the count is "6 字 · 11 字符" with its tooltip', words()?.textContent === '6 字 · 11 字符' && words().getAttribute('title') === '字数统计', words()?.outerHTML);
		await clickBtn(btnByTitle('设置'));
		await act(async () => { await sleep(40); });
		const box = rootEl.querySelector('[data-doc-reader-show-chars]');
		check('AV-chars: the setting is a switch labelled "字数统计显示字符数", on by default, in the editing group', box?.type === 'checkbox' && box.checked === true && box.closest('div[style]')?.children[0]?.textContent === '字数统计显示字符数' && groupOf(box) === 'editing', JSON.stringify([box?.checked, box?.closest('div[style]')?.children[0]?.textContent, box ? groupOf(box) : null]));
		await clickBtn(box);
		check('AV-chars: in the overlay the switch is a draft until Save — the count still shows the characters, nothing is stored', box.checked === false && stored().showChars === undefined && words()?.textContent === '6 字 · 11 字符', JSON.stringify([box.checked, stored(), words()?.textContent]));
		await clickText('保存');
		await act(async () => { await sleep(40); });
		check('AV-chars: switched off and saved — the count reads "6 字" at once, the setting is stored', words()?.textContent === '6 字' && stored().showChars === false && !rootEl.querySelector('[role="dialog"][aria-label="设置"]'), JSON.stringify([words()?.textContent, stored()]));
		await clickEl(rootEl.querySelector('article.dr-ww .dr-ww-block')); // a row has an input of its own only while it is the active one
		await act(async () => { await sleep(40); });
		await setInput(rootEl.querySelector('.dr-ww-edit'), 'x');
		await act(async () => { await sleep(380); });
		check('AV-chars: … and it recounts while typing, still without the characters', /^\d+ 字$/u.test(words()?.textContent ?? ''), words()?.outerHTML);
		const confirmSaved = dom.window.confirm;
		dom.window.confirm = () => true; // discard what was typed
		await clickText('退出编辑');
		dom.window.confirm = confirmSaved;
		await act(async () => { await sleep(40); });
		check('AV-chars: … gone once editing ends, as before', !words() && !rootEl.querySelector('article.dr-ww'));
		await clickBtn(btnByTitle('设置'));
		await act(async () => { await sleep(40); });
		check('AV-chars: the overlay opens with the switch off', rootEl.querySelector('[data-doc-reader-show-chars]')?.checked === false);
		await clickBtn(rootEl.querySelector('[data-doc-reader-show-chars]'));
		await clickText('保存');
		await act(async () => { await sleep(40); });
		check('AV-chars: switched back on and saved', stored().showChars === true);
		// a corrupt stored value means "shown": only an explicit false hides the characters
		localStorage.setItem('dsh-doc-reader:settings', JSON.stringify({ lang: 'zh', showChars: 'no' }));
		cleanSession();
		await remount('av-chars-corrupt');
		await openFile('/tmp/qw.md', note);
		await enterEditAs('编辑');
		await act(async () => { await sleep(380); });
		check('AV-chars: a stored value other than false counts as "shown"', words()?.textContent === '6 字 · 11 字符', words()?.outerHTML);
		// the source editor counts the same way (WYSIWYG off)
		localStorage.setItem('dsh-doc-reader:settings', JSON.stringify({ lang: 'zh', mdWysiwyg: false, showChars: false }));
		cleanSession();
		await remount('av-chars-source');
		await openFile('/tmp/qw.md', note);
		await enterEditAs('编辑');
		await act(async () => { await sleep(380); });
		check('AV-chars: the source editor\'s count follows the same setting', !!rootEl.querySelector('.dr-editor') && words()?.textContent === '6 字', words()?.outerHTML);
		// the settings page stores the switch at once
		await act(async () => { root.render(React.createElement('div')); });
		const Section = componentRefs['settings.section'];
		const shell = document.createElement('div');
		document.body.appendChild(shell);
		const page = createRoot(shell);
		localStorage.setItem('dsh-doc-reader:settings', JSON.stringify({ showChars: true }));
		await act(async () => { page.render(React.createElement(Section, { close: () => {}, t: (k) => k })); });
		await act(async () => { await sleep(60); });
		check('AV-chars (page): the settings page has the same switch, on by default', shell.querySelector('[data-doc-reader-show-chars]')?.checked === true && stored().showChars === true);
		await clickBtn(shell.querySelector('[data-doc-reader-show-chars]'));
		check('AV-chars (page): … and stores it at once', stored().showChars === false && shell.querySelector('[data-doc-reader-show-chars]')?.checked === false, JSON.stringify(stored()));
		await act(async () => { page.render(null); });
		shell.remove();
	}

	// ---------- AW. v1.0.121: the text's side spacing — a setting (20–300 px, 20 by default) ----------
	{
		const srcText = fs.readFileSync(new URL('../client.js', import.meta.url), 'utf8');
		check('AW-side: the stylesheet — the spacing is --dr-gap from the stage\'s --dr-pad, it never takes more than leaves a 240 px column, and on the readable column it sits OUTSIDE the column (46em − 40px: the measure keeps room for the default spacing, so the default column stays what it was)',
			/\.dr-md\{flex:1;min-width:0;--dr-gap:max\(20px,min\(var\(--dr-pad,26px\),calc\(\(100% - 240px\)\/2\)\)\);padding:16px var\(--dr-gap\) 60px;/u.test(srcText)
			&& /\.dr-ww\{padding:16px var\(--dr-gap,26px\) 60px;min-height:100%;box-sizing:border-box;position:relative\}/u.test(srcText)
			&& /\.dr-md\[data-dr-readable="1"\]\{box-sizing:border-box;width:calc\(100% - 2\*var\(--dr-gap,26px\)\);max-width:calc\(46em - 40px\);margin-left:auto;margin-right:auto;padding-left:0;padding-right:0\}/u.test(srcText)
			&& /\.dr-editor\{--dr-gap:max\(20px,min\(var\(--dr-pad,16px\),calc\(\(100% - 240px\)\/2\)\)\);flex:1;min-width:0;height:100%;box-sizing:border-box;margin:0;padding:12px var\(--dr-gap\) 40px;/u.test(srcText)
			&& /\.dr-text\{--dr-gap:max\(20px,min\(var\(--dr-pad,18px\),calc\(\(100% - 240px\)\/2\)\)\);padding:14px var\(--dr-gap\) 60px;/u.test(srcText));
		check('AW-side: only the Markdown and the text stage name the spacing — HTML and EPUB keep their fixed padding, the hover preview keeps none',
			(srcText.match(/'--dr-pad':/g) ?? []).length === 2 && /\.dr-preview \.dr-md\{padding:0;/u.test(srcText));
		check('AW-side: the range is defined once (20–300), the default is 20, and a stored value outside it is pulled back in',
			/const SIDE_MIN = 20;/u.test(srcText) && /const SIDE_MAX = 300;/u.test(srcText) && /const drSidePad = \(value\) => clamp\(Math\.round\(Number\(value\) \|\| SIDE_MIN\), SIDE_MIN, SIDE_MAX\);/u.test(srcText)
			&& /showChars: true, sideSpacing: 20 \};/u.test(srcText) && /raw\.sideSpacing = drSidePad\(raw\.sideSpacing\);/u.test(srcText)
			&& (srcText.match(/h\(NumberField, \{ value: draft\.sideSpacing, min: SIDE_MIN, max: SIDE_MAX,/g) ?? []).length === 1);
		// jsdom has no layout. The CSS above was read in a real Chromium (the plugin's own client.js inside a 998 / 520 / 360 px wide panel,
		// the notes column collapsed, 15 px text), 36 combinations of width × spacing × readable line length × reading / editing:
		//   998 px — spacing 20 or 100 with the readable length on: column 650, 174 px on either side (centered; ≥ the setting);
		//            300: column 398, 300 px on either side.  Switched off: the text fills the panel, the setting on either side.
		//   520 px — 20: 480 / 20 px;  100: 320 / 100 px;  300: the spacing gives way to 140 px so that 240 px of text remain.
		//   360 px — 20: 320 / 20 px;  100 and 300: 60 px, 240 px of text.  No horizontal overflow anywhere.
		const pad = () => { const st = rootEl.querySelector('.dr-stage'); return st?.style.getPropertyValue('--dr-pad') || /--dr-pad:\s*([^;]+)/u.exec(st?.getAttribute('style') ?? '')?.[1]; };
		const stored = () => JSON.parse(localStorage.getItem('dsh-doc-reader:settings') ?? '{}');
		const note = '# 标题\n\n正文一段。\n\n- 列表项\n';
		localStorage.removeItem('dsh-doc-reader:settings');
		cleanSession();
		await remount('aw-side-default');
		await openFile('/tmp/qw.md', note);
		check('AW-side: 20 px by default — the reading view names the spacing on its stage', pad() === '20px', String(pad()));
		await enterEdit();
		check('AW-side: … in the WYSIWYG editor', pad() === '20px' && !!rootEl.querySelector('article.dr-ww'), String(pad()));
		await leaveEdit();
		await openFile('/tmp/qw.txt', 'alpha beta\n');
		check('AW-side: … and in a text file', pad() === '20px', String(pad()));
		await enterEdit();
		check('AW-side: … its source editor too', !!rootEl.querySelector('.dr-editor') && pad() === '20px', String(pad()));
		await leaveEdit();
		// the field in the ⚙ overlay: typed digit by digit, settled when left, applied on Save
		const field = () => rootEl.querySelector('[data-doc-reader-side-spacing]');
		const blurField = async () => { await act(async () => { field().dispatchEvent(new dom.window.Event('focusout', { bubbles: true })); }); await act(async () => { await sleep(10); }); };
		const openGear = async () => { await clickBtn(btnByTitle('panel.settings')); await act(async () => { await sleep(40); }); };
		const save = async () => { await clickBtn(btnByTitle('panel.save')); await act(async () => { await sleep(40); }); };
		const cancel = async () => { await clickBtn([...rootEl.querySelectorAll('button')].find((b) => b.textContent === 'panel.cancel')); await act(async () => { await sleep(30); }); };
		const groupOf = (el) => { const all = [...rootEl.querySelectorAll('[data-doc-reader-settings-form] *')]; const heads = [...rootEl.querySelectorAll('[data-doc-reader-settings-group]')]; const at = all.indexOf(el); return heads.filter((hd) => all.indexOf(hd) < at).pop()?.getAttribute('data-doc-reader-settings-group'); };
		await openFile('/tmp/qw.md', note);
		await openGear();
		check('AW-side: the field is a number field (min 20, max 300) in the reading group, right after the readable line length, with its hint under it',
			field()?.type === 'number' && field().min === '20' && field().max === '300' && field().value === '20' && field().closest('div[style]')?.children[0]?.textContent === 'panel.setSideSpacing'
			&& groupOf(field()) === 'reading' && groupOf(rootEl.querySelector('[data-doc-reader-readable]')) === 'reading'
			&& [...rootEl.querySelectorAll('[data-doc-reader-settings-form] div[style]')].indexOf(rootEl.querySelector('[data-doc-reader-readable]').closest('div[style]')) + 1 === [...rootEl.querySelectorAll('[data-doc-reader-settings-form] div[style]')].indexOf(field().closest('div[style]'))
			&& rootEl.querySelector('[data-doc-reader-settings-form]').textContent.includes('panel.setSideSpacingHint'), JSON.stringify([field?.name, field?.min, field?.max, field?.value, field ? groupOf(field) : null]));
		await setInput(field(), '1');
		await setInput(field(), '12');
		check('AW-side: "1" and "12" stay as typed while they are below 20 (the old fields turned "1" into the minimum at once)', field().value === '12', field().value);
		await setInput(field(), '120');
		await blurField();
		check('AW-side: … "120" is taken as soon as it is in range and stays "120" when the field is left; nothing is stored before Save', field().value === '120' && stored().sideSpacing === undefined && pad() === '20px', JSON.stringify([field().value, stored(), pad()]));
		await cancel();
		check('AW-side: Cancel discards the draft', stored().sideSpacing === undefined && pad() === '20px' && !field());
		await openGear();
		for (const ch of '120') await setInput(field(), field().value === '20' ? ch : field().value + ch); // typed one key at a time
		await save();
		check('AW-side: typed one key at a time, "120" is saved — and the reader follows at once (the ⚙ overlay applies on Save)', stored().sideSpacing === 120 && pad() === '120px', JSON.stringify([stored(), pad()]));
		await openGear();
		check('AW-side: the field opens with the saved value', field().value === '120');
		await setInput(field(), '500');
		check('AW-side: "500" is above the range: shown as typed, not taken', field().value === '500' && stored().sideSpacing === 120);
		await blurField();
		await save();
		check('AW-side: … leaving the field clamps it to 300, which is then saved and shown', stored().sideSpacing === 300 && pad() === '300px', JSON.stringify([stored(), pad()]));
		await openGear();
		check('AW-side: the field shows 300', field().value === '300');
		await setInput(field(), '5');
		await blurField();
		check('AW-side: "5" is below the range: leaving the field clamps it to 20', field().value === '20');
		await setInput(field(), '250');
		await act(async () => { field().focus(); });
		await act(async () => { field().dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })); });
		await act(async () => { await sleep(10); });
		check('AW-side: Enter settles the field too (it is left, the value kept as typed)', field().value === '250' && document.activeElement !== field());
		await cancel();
		check('AW-side: Cancel after Enter still discards the draft', stored().sideSpacing === 300 && pad() === '300px');
		await openGear();
		await setInput(field(), '');
		await blurField();
		check('AW-side: an emptied field goes back to the current value', field().value === '300');
		await cancel();
		// a stored value outside the range, or not a number at all, is pulled back in when the settings are read
		for (const [value, expected] of [[5000, '300px'], ['abc', '20px'], [77.6, '78px'], [0, '20px'], [-40, '20px'], [undefined, '20px']]) {
			localStorage.setItem('dsh-doc-reader:settings', JSON.stringify({ sideSpacing: value }));
			cleanSession();
			await remount(`aw-side-${String(value)}`);
			await openFile('/tmp/qw.md', note);
			check(`AW-side: a stored spacing of ${JSON.stringify(value)} reads as ${expected}`, pad() === expected, String(pad()));
		}
		// the settings page applies at once; and the three older number fields can be typed into as well
		await act(async () => { root.render(React.createElement('div')); });
		const Section = componentRefs['settings.section'];
		const shell = document.createElement('div');
		document.body.appendChild(shell);
		const page = createRoot(shell);
		// a reader text view is in the page (behind the dialog): the hint under the field then names the margins the value gives.
		// The figures are what a real browser measured for the same CSS (see the note above).
		const reader = document.createElement('div');
		reader.className = 'dr-panel';
		reader.innerHTML = '<div class="dr-stage" style="--dr-pad: 20px"><div class="dr-scroll"><article class="dr-md" data-dr-readable="1"></article></div></div>';
		document.body.appendChild(reader);
		const fakeScroll = reader.querySelector('.dr-scroll');
		const setWidth = (w) => { Object.defineProperty(fakeScroll, 'clientWidth', { value: w, configurable: true }); return act(async () => { window.dispatchEvent(new dom.window.Event('resize')); }); };
		await setWidth(998);
		localStorage.setItem('dsh-doc-reader:settings', JSON.stringify({ sideSpacing: 40 }));
		await act(async () => { page.render(React.createElement(Section, { close: () => {}, t: (k) => (k === 'panel.sideSpacingNow' ? '{n}' : k) })); });
		await act(async () => { await sleep(60); });
		const pf = () => shell.querySelector('[data-doc-reader-side-spacing]');
		const pBlur = async () => { await act(async () => { pf().dispatchEvent(new dom.window.Event('focusout', { bubbles: true })); }); await act(async () => { await sleep(10); }); };
		const hint = () => [...shell.querySelectorAll('[data-doc-reader-settings-form] span')].find((s) => s.textContent.startsWith('panel.setSideSpacingHint'))?.textContent;
		check('AW-side (page): the field opens with the stored value', pf()?.value === '40' && stored().sideSpacing === 40);
		check('AW-side (page): with a 998 px reader in the page the hint says what the value gives — the centered readable column leaves 174 px on either side, whatever 20 to 174 is typed', hint() === 'panel.setSideSpacingHint 174', hint());
		await setInput(pf(), '999');
		check('AW-side (page): "999" is not stored while it is out of range — and shows in the error color at once (aria-invalid)', stored().sideSpacing === 40 && pf().value === '999' && pf().getAttribute('aria-invalid') === 'true' && /state-error-primary/u.test(pf().getAttribute('style') ?? ''), JSON.stringify([pf().value, stored(), pf().getAttribute('aria-invalid'), pf().getAttribute('style')]));
		await pBlur();
		check('AW-side (page): … leaving the field clamps it to 300, stores that at once and drops the error color', pf().value === '300' && stored().sideSpacing === 300 && pf().getAttribute('aria-invalid') === null && !/state-error-primary/u.test(pf().getAttribute('style') ?? ''), JSON.stringify([pf().value, stored()]));
		check('AW-side (page): … 300 px is more than the column leaves: the margins are 300', hint() === 'panel.setSideSpacingHint 300', hint());
		await setInput(pf(), '0');
		await pBlur();
		check('AW-side (page): … "0" becomes 20', pf().value === '20' && stored().sideSpacing === 20, JSON.stringify([pf().value, stored()]));
		const readableBox = shell.querySelector('[data-doc-reader-readable]');
		await clickBtn(readableBox); // readable line length off
		check('AW-side (page): … with the readable line length switched off the margins are exactly the value', stored().readableWidth === false && hint() === 'panel.setSideSpacingHint 20', hint());
		await clickBtn(readableBox);
		check('AW-side (page): … and back on', hint() === 'panel.setSideSpacingHint 174', hint());
		await setWidth(520); // a narrower panel
		check('AW-side (page): … a 520 px panel keeps 20 px for 20', hint() === 'panel.setSideSpacingHint 20', hint());
		await setInput(pf(), '300');
		check('AW-side (page): … and gives way to 140 px for 300, so that 240 px of text remain', stored().sideSpacing === 300 && hint() === 'panel.setSideSpacingHint 140', hint());
		reader.remove();
		await act(async () => { window.dispatchEvent(new dom.window.Event('resize')); });
		check('AW-side (page): … with no reader in the page the hint stays general', hint() === 'panel.setSideSpacingHint', hint());
		await setInput(pf(), '20');
		await pBlur();
		const rowInput = (type) => { const el = [...shell.querySelectorAll('[data-doc-reader-settings-form] div[style]')].find((d) => d.children.length >= 2 && d.children[0]?.textContent === type)?.querySelector('input[type="number"]'); return el; };
		const font = rowInput('panel.setFontSize');
		await setInput(font, '1');
		check('AW-num (page): font size — "1" stays "1" while it is below 10; nothing is stored', font.value === '1' && stored().fontSize === 15, JSON.stringify([font.value, stored()])); // the page stored its defaults when the spacing was settled; the font size is still 15
		await setInput(font, '18');
		check('AW-num (page): … the next key makes "18", stored at once (the old field turned "1" into 10 and "18" into 28)', font.value === '18' && stored().fontSize === 18, JSON.stringify([font.value, stored()]));
		await setInput(font, '2');
		await setInput(font, '25');
		check('AW-num (page): … "25" as well', rowInput('panel.setFontSize').value === '25' && stored().fontSize === 25, JSON.stringify([rowInput('panel.setFontSize').value, stored()]));
		const lh = rowInput('panel.setLineHeight');
		await setInput(lh, '1');
		await setInput(lh, '1.');
		await setInput(lh, '1.8');
		check('AW-num (page): line height — "1.8" typed in three keys', rowInput('panel.setLineHeight').value === '1.8' && stored().lineHeight === 1.8, JSON.stringify([rowInput('panel.setLineHeight').value, stored()]));
		const recent = rowInput('panel.setRecentLimit');
		await setInput(recent, '1');
		await setInput(recent, '10');
		await setInput(recent, '100');
		check('AW-num (page): recent files — "100" typed in three keys', rowInput('panel.setRecentLimit').value === '100' && stored().recentLimit === 100, JSON.stringify([rowInput('panel.setRecentLimit').value, stored()]));
		check('AW-num (page): the four number fields share one component; no clamping onChange is left in the form', (srcText.match(/h\(NumberField, \{/g) ?? []).length === 4 && !/onChange: \(e\) => setDraft\(\{ \.\.\.draft, (fontSize|lineHeight|recentLimit): clamp\(/u.test(srcText));
		await act(async () => { page.render(null); });
		shell.remove();
	}

	// ---------- AX. v1.0.122 (a reader's request): the settings page's search over its settings, and the marked anchor is bold ----------
	{
		const srcText = fs.readFileSync(new URL('../client.js', import.meta.url), 'utf8');
		check('AX-search: the stylesheet — the search sits at the right of the title row (margin-left auto) with the shell\'s input look; the marked anchor is bold on the width of an unseen bold twin',
			/\.dr-search\{position:relative;display:flex;flex:0 1 200px;min-width:100px;margin-left:auto\}/u.test(srcText) && /\.dr-search input\{box-sizing:border-box;width:100%;height:26px;padding:0 8px 0 26px;text-overflow:ellipsis;/u.test(srcText) // v1.0.123: as wide as its title row leaves — 200 px on the page, the rest beside the ⚙ card's title
			&& /\.dr-search input:focus\{border-color:var\(--dsw-alias-border-l3\)\}/u.test(srcText) && /\.dr-search input::placeholder\{color:var\(--dsw-alias-label-tertiary\)\}/u.test(srcText)
			&& /\.dr-anchor\{display:inline-grid;align-items:center;justify-items:center;height:24px;/u.test(srcText) && !/\.dr-anchor\{[^}]*font-weight/u.test(srcText)
			&& /\.dr-anchor>span\{grid-area:1\/1\}/u.test(srcText) && /\.dr-anchor::after\{grid-area:1\/1;content:attr\(data-label\);font-weight:600;height:0;visibility:hidden;overflow:hidden\}/u.test(srcText)
			&& /\.dr-anchor\[aria-current="true"\]>span\{font-weight:600\}/u.test(srcText));
		const searchCss = (/(\.dr-search\{[\s\S]*?\.dr-search button:hover\{[^}]*\})/u.exec(srcText) ?? ['', ''])[1];
		check('AX-search: … painted with theme tokens only', searchCss.length > 0 && !/#[0-9a-f]{3,8}\b|rgba?\(/iu.test(searchCss), searchCss.length);
		check('AX-search: the labels exist in en / zh / zh-tw', ['en', 'zh', 'zh-tw'].every((l) => ['panel.settingsSearch', 'panel.settingsSearchClear', 'panel.settingsNoMatch'].every((k) => registeredLocales[l]?.[k]))
			&& registeredLocales.zh?.['panel.settingsSearch'] === '搜索设置项' && registeredLocales['zh-tw']?.['panel.settingsSearch'] === '搜尋設定項' && registeredLocales.en?.['panel.settingsSearch'] === 'Search' && registeredLocales.en?.['panel.settingsSearchLabel'] === 'Search settings'); // v1.0.124: the English placeholder is the short word (40px from the version leaves ~72px of text room in the ⚙ card); the name stays
		// the page, as the shell mounts it
		await act(async () => { root.render(React.createElement('div')); });
		const Section = componentRefs['settings.section'];
		const shell = document.createElement('div');
		document.body.appendChild(shell);
		const page = createRoot(shell);
		localStorage.setItem('dsh-doc-reader:settings', JSON.stringify({}));
		routeHandlers.set('/config', async () => respond(200, JSON.stringify({ noteToolEnabled: true, noteWriteConfirm: 'first' }))); // the Host switched the note tool on: both of its rows are in the form
		await act(async () => { page.render(React.createElement(Section, { close: () => {}, t: (k) => k })); });
		await act(async () => { await sleep(80); });
		const inputSetter = Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value').set;
		const form = () => shell.querySelector('[data-doc-reader-settings-form]');
		const kids = () => [...form().children];
		const heads = () => kids().filter((el) => el.hasAttribute('data-doc-reader-settings-group'));
		const rows = () => kids().filter((el) => !el.hasAttribute('data-doc-reader-settings-group') && !el.hasAttribute('data-doc-reader-overlay') && el.getAttribute('role') !== 'dialog'); // rows only: the folder picker the form mounts last is no row
		const shown = (list) => list.filter((el) => !el.hidden); // hidden with the `hidden` attribute — never through style.display, which React owns on these elements (a review of the first cut found '' there deleting the rows' own display: grid and the titles' rule)
		const headsShown = () => shown(heads()).map((el) => el.getAttribute('data-doc-reader-settings-group')).join(',');
		const gridsIntact = () => rows().every((el) => el.style.display === 'grid') && heads().every((el) => el.style.display !== 'none');
		const rulesIntact = () => !form().querySelector('[data-dr-opens]') && heads().slice(1).every((el) => /border-top: 1px solid/u.test(el.getAttribute('style') ?? '') && /margin-top: 6px/u.test(el.getAttribute('style') ?? ''));
		const head = (key) => form().querySelector(`[data-doc-reader-settings-group="${key}"]`);
		const instantHint = () => [...shell.querySelectorAll('[data-doc-reader-settings-section] > div')].find((d) => d.textContent === 'panel.settingsInstant');
		const chips = () => [...shell.querySelectorAll('[data-doc-reader-anchor]')].map((b) => b.getAttribute('data-doc-reader-anchor')).join(',');
		const markedChip = () => [...shell.querySelectorAll('[data-doc-reader-anchor][aria-current="true"]')].map((b) => b.getAttribute('data-doc-reader-anchor')).join(',');
		const box = () => shell.querySelector('[data-doc-reader-settings-search]');
		const emptyNote = () => shell.querySelector('[data-doc-reader-settings-empty]');
		const typeSearch = async (value) => { await act(async () => { inputSetter.call(box(), value); box().dispatchEvent(new dom.window.Event('input', { bubbles: true })); }); await act(async () => { await sleep(10); }); };
		const titleRow = box().closest('.dr-search').parentElement;
		check('AX-search (page): the search box sits in the title row — after the name and the version, at its right end — empty, named "搜索设置项"',
			titleRow.querySelector('[data-doc-reader-client-version]')?.textContent === `v${CLIENT_VERSION}` && titleRow.lastElementChild === box().closest('.dr-search') && box().type === 'text' && box().value === '' && box().placeholder === 'panel.settingsSearch' && box().getAttribute('aria-label') === 'panel.settingsSearchLabel' && !box().closest('[data-doc-reader-settings-form]') && !shell.querySelector('[data-doc-reader-settings-search-clear]'),
			box()?.outerHTML.slice(0, 160));
		const allRows = rows().length;
		check('AX-search (page): without a search every row is in view and all five anchors are there; no "nothing matches" line', allRows >= 20 && shown(rows()).length === allRows && headsShown() === 'notes,editing,reading,ai,language' && chips() === 'notes,editing,reading,ai,language' && !emptyNote() && gridsIntact() && rulesIntact() && !!instantHint(), `${shown(rows()).length}/${allRows} ${chips()}`);
		await typeSearch('panel.setLineHeight');
		check('AX-search (page): a word leaves only the settings whose row contains it — 行高 alone, under the 阅读 title; one anchor, marked',
			shown(rows()).length === 1 && shown(rows())[0].textContent.startsWith('panel.setLineHeight') && headsShown() === 'reading' && chips() === 'reading' && markedChip() === 'reading' && !emptyNote(),
			JSON.stringify([shown(rows()).map((el) => el.textContent.slice(0, 40)), headsShown(), chips()]));
		check('AX-search (page): … and the search lays no hand on what React owns: the row keeps its own grid, the group in view opens the form (no rule above it), the hidden ones carry the hidden attribute',
			shown(rows())[0].style.display === 'grid' && gridsIntact() && head('reading').hasAttribute('data-dr-opens') && /border-top: 1px solid/u.test(head('reading').getAttribute('style') ?? '') && ['notes', 'editing', 'ai', 'language'].every((k) => head(k).hidden) && !head('notes').hasAttribute('data-dr-opens'), JSON.stringify([shown(rows())[0].style.display, head('reading').getAttribute('style')])); // the rule above it is withdrawn by the stylesheet through data-dr-opens — the inline style React wrote is untouched (a real browser reads 0px none there)
		check('AX-search (page): the hidden rows are only hidden — the setting itself is untouched, and nothing is stored', shown(rows())[0].querySelector('input').value !== '' && localStorage.getItem('dsh-doc-reader:settings') === '{}');
		await typeSearch('panel.setRightTabAll');
		check('AX-search (page): a hint line goes wherever its setting goes', shown(rows()).length === 2 && shown(rows())[0].textContent.startsWith('panel.setRightTabAll') && shown(rows())[1].hasAttribute('data-doc-reader-hint') && shown(rows())[1].textContent === 'panel.setRightTabAllHint' && headsShown() === 'language', JSON.stringify(shown(rows()).map((el) => el.textContent.slice(0, 50))));
		await typeSearch('panel.cfgNoteConfirm');
		check('AX-search (page): … the confirm line under the Host\'s confirm select sits inside its row and rides along', shown(rows()).length === 1 && shown(rows())[0].querySelector('[data-doc-reader-note-confirm-panel]') && shown(rows())[0].textContent.includes('panel.cfgNoteConfirmHint') && headsShown() === 'ai', JSON.stringify(shown(rows()).map((el) => el.textContent.slice(0, 50))));
		await typeSearch('panel.setSideSpacingHint'); // a word that is only in a hint line brings that line — and with it the setting it explains
		check('AX-search (page): a word from a hint line shows the line and the setting above it', shown(rows()).length === 2 && shown(rows())[0].textContent.startsWith('panel.setSideSpacing') && shown(rows())[1].hasAttribute('data-doc-reader-hint') && headsShown() === 'reading' && chips() === 'reading', JSON.stringify(shown(rows()).map((el) => el.textContent.slice(0, 50))));
		await typeSearch('panel.setLi'); // 行高 (阅读), 悬停预览 and 列表层级标记 (编辑): two groups in view, 编辑 first
		check('AX-search (page): with two groups in view the first opens the form and the second keeps its rule', shown(rows()).length === 5 && headsShown() === 'editing,reading' && shown(heads())[0].hasAttribute('data-dr-opens') && !shown(heads())[1].hasAttribute('data-dr-opens') && /border-top: 1px solid/u.test(shown(heads())[1].getAttribute('style') ?? ''), headsShown() + ' | ' + shown(heads()).map((el) => el.hasAttribute('data-dr-opens')).join(','));
		await typeSearch('panel.groupNotes');
		check('AX-search (page): a group\'s title among the words shows the whole group', shown(rows()).length >= 4 && headsShown() === 'notes' && chips() === 'notes' && markedChip() === 'notes' && shown(rows()).every((el) => el.textContent.length > 0), JSON.stringify(shown(rows()).map((el) => el.textContent.slice(0, 40))));
		await typeSearch('EngineBING'); // only an option's text holds this word — and the match pays no heed to case
		check('AX-search (page): the match reads a row\'s options too, and pays no heed to case', shown(rows()).length === 1 && shown(rows())[0].textContent.includes('panel.translateEngine') && headsShown() === 'language', JSON.stringify(shown(rows()).map((el) => el.textContent.slice(0, 60))));
		await typeSearch('panel.translateEngine google');
		check('AX-search (page): more words must all be there', shown(rows()).length === 1 && shown(rows())[0].textContent.includes('panel.translateEngineGoogle'));
		const depthErrors = [];
		const consoleError0 = console.error;
		console.error = (...a) => { const s = a.map(String).join(' '); if (/Maximum update depth|Too many re-renders/u.test(s)) depthErrors.push(s.slice(0, 80)); else consoleError0(...a); };
		await typeSearch('panel.setFontSize nothing-here');
		console.error = consoleError0;
		check('AX-search (page): words that fit no setting leave nothing — no row, no title, no anchor — and a line says so (the "saved at once" line steps aside for it)', shown(rows()).length === 0 && headsShown() === '' && chips() === '' && !!emptyNote() && emptyNote().getAttribute('role') === 'status' && emptyNote().textContent === 'panel.settingsNoMatch' && !instantHint(), JSON.stringify([shown(rows()).length, headsShown(), chips(), !!emptyNote()]));
		check('AX-search (page): the form answers the page once per distinct result (no render loop)', depthErrors.length === 0, depthErrors.join(' | '));
		check('AX-search (page): the clear button is there while there is something to clear', !!shell.querySelector('[data-doc-reader-settings-search-clear]'));
		await clickBtn(shell.querySelector('[data-doc-reader-settings-search-clear]'));
		check('AX-search (page): it empties the search — every row, title and anchor back exactly as they were (the rows\' grid, the titles\' rule), the line gone; the keyboard is back in the search', box().value === '' && shown(rows()).length === allRows && headsShown() === 'notes,editing,reading,ai,language' && chips() === 'notes,editing,reading,ai,language' && !emptyNote() && gridsIntact() && rulesIntact() && !!instantHint() && !shell.querySelector('[data-doc-reader-settings-search-clear]') && document.activeElement === box(), JSON.stringify([rows().filter((el) => el.hidden).length, form().querySelectorAll('[data-dr-opens]').length, document.activeElement === box()]));
		await typeSearch('panel.setMath');
		await clickBtn(shown(rows())[0].querySelector('input[type="checkbox"]')); // a setting is changed while its row is the only one in view
		check('AX-search (page): a setting changed under a search is stored as usual, and the search still holds', JSON.parse(localStorage.getItem('dsh-doc-reader:settings')).math === false && shown(rows()).length === 1 && shown(rows())[0].textContent.startsWith('panel.setMath'));
		const composing = await act(async () => box().dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Escape', isComposing: true, bubbles: true, cancelable: true })));
		await act(async () => { await sleep(10); });
		check('AX-search (page): Escape while an input method is composing leaves the text alone', box().value === 'panel.setMath' && shown(rows()).length === 1);
		let stopped = null;
		await act(async () => { stopped = box().dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })); });
		await act(async () => { await sleep(10); });
		check('AX-search (page): Escape empties the search — and cancels the key, so the dialog above does not close on it', stopped === false && box().value === '' && shown(rows()).length === allRows && chips() === 'notes,editing,reading,ai,language');
		let escaped2 = null;
		await act(async () => { escaped2 = box().dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })); });
		check('AX-search (page): Escape on an empty search is left to the dialog (it closes, as the shell means it to)', escaped2 === true);
		// an input method composing in the search: the pinyin is no query yet — the form waits for the composed words
		const composition = (type) => act(async () => { box().dispatchEvent(new (dom.window.CompositionEvent || dom.window.Event)(type, { bubbles: true })); });
		await composition('compositionstart');
		await typeSearch('panel.setMath');
		check('AX-search (page): while an input method is composing, nothing is filtered — the half-formed text is no query', box().value === 'panel.setMath' && shown(rows()).length === allRows && chips() === 'notes,editing,reading,ai,language');
		await composition('compositionend');
		await act(async () => { await sleep(10); });
		check('AX-search (page): … the composed words filter at once', shown(rows()).length === 1 && shown(rows())[0].textContent.startsWith('panel.setMath') && chips() === 'editing');
		await composition('compositionstart');
		await typeSearch('panel.setMath panel.setLineHeight'); // a new text composed over the search in force
		check('AX-search (page): … a text composed over a search in force leaves that search in force (no flash back to everything)', shown(rows()).length === 1 && shown(rows())[0].textContent.startsWith('panel.setMath') && chips() === 'editing');
		await composition('compositionend');
		await act(async () => { await sleep(10); });
		check('AX-search (page): … and the composed words — here two words no row holds — replace it', shown(rows()).length === 0 && !!emptyNote());
		await typeSearch('');
		// the folder picker is no row: opened under a search, it must be in view (its root carries data-doc-reader-overlay; the role sits one level in)
		routeHandlers.set('/list', async () => respond(200, JSON.stringify({ path: '/tmp/ax-notes', entries: [], truncated: false })));
		await typeSearch('panel.setNotesDir');
		await clickBtn(form().querySelector('button[aria-label="panel.chooseDirBtn"]'));
		await act(async () => { await sleep(60); });
		const picker = shell.querySelector('[role="dialog"][aria-label="panel.browse"]');
		check('AX-search (page): the folder picker opens in view under a search (it used to be hidden like a row: its text does not contain the word)', !!picker && !picker.closest('[data-doc-reader-overlay]').hidden && shown(rows()).length === 1 && picker.closest('[data-doc-reader-settings-form]') === form(), JSON.stringify([!!picker, picker?.closest('[data-doc-reader-overlay]')?.hidden]));
		await clickBtn(picker.closest('[data-doc-reader-overlay]').querySelector('button[title="panel.close"]'));
		await act(async () => { await sleep(30); });
		routeHandlers.delete('/list');
		check('AX-search (page): … and closes as usual; the search is still in force', !shell.querySelector('[role="dialog"][aria-label="panel.browse"]') && shown(rows()).length === 1);
		await typeSearch('');
		// a space is no search
		await typeSearch('   ');
		check('AX-search (page): blank text is no search', shown(rows()).length === allRows && chips() === 'notes,editing,reading,ai,language' && !emptyNote());
		// the marked anchor is bold: its label carries the weight, the chip its data-label for the twin
		const chip = shell.querySelector('[data-doc-reader-anchor="notes"]');
		check('AX-search (page): an anchor is a button around a label span, with the label repeated as data-label for the unseen bold twin', chip.children.length === 1 && chip.firstChild.tagName === 'SPAN' && chip.firstChild.textContent === 'panel.groupNotes' && chip.getAttribute('data-label') === 'panel.groupNotes');
		await act(async () => { page.render(null); });
		shell.remove();
		routeHandlers.delete('/config');
		// v1.0.123: the reader's "设置页" IS this card (a reader's screenshot showed it without the search) — the same search sits in its title row
		localStorage.removeItem('dsh-doc-reader:settings');
		cleanSession();
		await remount('ax-search-overlay');
		await clickBtn(btnByTitle('panel.settings'));
		await act(async () => { await sleep(40); });
		const ochip = rootEl.querySelector('[role="dialog"] [data-doc-reader-anchor="notes"]');
		const odialog = rootEl.querySelector('[role="dialog"][aria-label="panel.settings"]');
		const obox = () => odialog.querySelector('[data-doc-reader-settings-search]');
		const osearch = obox()?.closest('.dr-search');
		check('AX-search (overlay): the ⚙ card has the same search — in its title row, after the version, at the row\'s right end; its anchors have the bold twin too',
			!!obox() && osearch.parentElement.querySelector('[data-doc-reader-client-version]')?.textContent === ('v' + CLIENT_VERSION) && osearch.parentElement.lastElementChild === osearch && obox().placeholder === 'panel.settingsSearch' && !obox().closest('[data-doc-reader-settings-form]')
			&& !!ochip && ochip.getAttribute('data-label') === 'panel.groupNotes' && ochip.firstElementChild?.tagName === 'SPAN', obox()?.outerHTML.slice(0, 160));
		const osetter = Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value').set;
		const otype = async (v) => { await act(async () => { osetter.call(obox(), v); obox().dispatchEvent(new dom.window.Event('input', { bubbles: true })); }); await act(async () => { await sleep(10); }); };
		const oform = odialog.querySelector('[data-doc-reader-settings-form]');
		const oshown = () => [...oform.children].filter((el) => !el.hidden && !el.hasAttribute('data-doc-reader-settings-group') && !el.hasAttribute('data-doc-reader-overlay') && el.getAttribute('role') !== 'dialog');
		const oStored0 = localStorage.getItem('dsh-doc-reader:settings');
		await otype('panel.setLineHeight');
		check('AX-search (overlay): a word filters the card\'s form the same way — one row, one anchor, marked — and no setting is touched (the card is a draft until Save)', oshown().length === 1 && oshown()[0].textContent.startsWith('panel.setLineHeight') && [...odialog.querySelectorAll('[data-doc-reader-anchor]')].map((b) => b.textContent + (b.getAttribute('aria-current') ? '*' : '')).join(',') === 'panel.groupReading*' && localStorage.getItem('dsh-doc-reader:settings') === oStored0, JSON.stringify([oshown().map((el) => el.textContent.slice(0, 30)), localStorage.getItem('dsh-doc-reader:settings')]));
		await otype('panel.setFontSize nothing');
		check('AX-search (overlay): words that fit nothing leave the line and no anchor — and the card keeps room for its form instead of folding up', oshown().length === 0 && !odialog.querySelector('[data-doc-reader-anchor]') && odialog.querySelector('[data-doc-reader-settings-empty]')?.textContent === 'panel.settingsNoMatch' && /minHeight: 'min\(160px, 30vh\)'/u.test(srcText));
		await clickBtn(odialog.querySelector('[data-doc-reader-settings-search-clear]'));
		check('AX-search (overlay): the clear button empties it and hands the focus back', obox().value === '' && document.activeElement === obox() && oshown().length > 20);
		await clickBtn([...odialog.querySelectorAll('button')].find((b) => b.textContent === 'panel.cancel'));
		await act(async () => { await sleep(30); });
		check('AX-search (overlay): … Cancel closes the card without saving anything', !rootEl.querySelector('[role="dialog"][aria-label="panel.settings"]') && localStorage.getItem('dsh-doc-reader:settings') === oStored0);
		// a setting changed under a search is saved with everything else
		await clickBtn(btnByTitle('panel.settings'));
		await act(async () => { await sleep(40); });
		const d2 = rootEl.querySelector('[role="dialog"][aria-label="panel.settings"]');
		await act(async () => { osetter.call(d2.querySelector('[data-doc-reader-settings-search]'), 'panel.setMath'); d2.querySelector('[data-doc-reader-settings-search]').dispatchEvent(new dom.window.Event('input', { bubbles: true })); });
		await act(async () => { await sleep(10); });
		await clickBtn(d2.querySelector('[data-doc-reader-math]'));
		await clickBtn(btnByTitle('panel.save'));
		await act(async () => { await sleep(40); });
		const oSaved = JSON.parse(localStorage.getItem('dsh-doc-reader:settings') ?? '{}');
		check('AX-search (overlay): a setting changed under a search is saved with EVERYTHING else — the other rows are only hidden', oSaved.math === false && oSaved.fontSize === 15 && oSaved.readableWidth === true && !rootEl.querySelector('[role="dialog"][aria-label="panel.settings"]'), JSON.stringify(oSaved));
	}


	// ---------- AY. v1.0.123 (a reader's report): the task command on an EMPTY line of the WYSIWYG editor ----------
	{
		const srcText = fs.readFileSync(new URL('../client.js', import.meta.url), 'utf8');
		check('AY-empty-task: the empty unit is no longer refused by the task command; the blank-line rule is one named function for both sides',
			/const toggleTaskLine = useCallback\(\(i\) => \{\s*const s = segsRef\.current\[i\];\s*if \(!s\) return false;/u.test(srcText)
			&& /function wwTaskGaps\(prev, rest, aboveBlock = false, belowBlock = false, listBlock = false\) \{/u.test(srcText) && !/wwNeedsGapAfterTask/u.test(srcText)
			&& /if \(gaps\.above\) \{ next = '\\n' \+ next; taskLine \+= 1; caret \+= 1; \}/u.test(srcText) && /if \(gaps\.below\) next \+= '\\n';/u.test(srcText)
			&& /const belowBlock = !!nSeg && nSeg\.start === s\.start \+ 1 && !\(nSeg\.unit === 'item' && !more\(nSeg\)\);/u.test(srcText)
			&& /const gaps = wwTaskGaps\(before\.endsWith\('\\n'\) \?[^\n]*\n\s*!!pSeg && \(more\(pSeg\) \|\| \(pSeg\.unit !== 'para' && pSeg\.unit !== 'item'\)\),[^\n]*\n\s*belowBlock,\n\s*belowBlock && !!nSeg && \/\^ \{0,3\}/u.test(srcText)); // … and the neighbours as the editor holds them (a list whose item carries a code block under the empty line takes the task in as one of its lines: the blank stays above too) // … and the neighbours as the editor holds them
		const NINE = () => fire(area(), KEY('9', { metaKey: true, shiftKey: true, code: 'Digit9' }));
		const blankRow = () => rootEl.querySelector('article.dr-ww > .dr-ww-blank');
		const inTask = () => { const li = area()?.closest('li'); return !!li && li.classList.contains('dr-task'); }; // the active editor sits in a task item
		// A: the row Enter opens after a paragraph line
		await scene('测试', true);
		await clickRow('测试');
		area().setSelectionRange(area().value.length, area().value.length);
		await fire(area(), KEY('Enter'));
		check('AY-empty-task (Enter row): the row Enter opens is empty and active', !!area() && area().value === '' && !inTask());
		await NINE();
		check('AY-empty-task (Enter row): ⌘⇧9 makes that empty row a task — the caret after its marker, the editor on it', (await saveNow()) === '测试\n- [ ] ' && area()?.value === '' && inTask(), JSON.stringify([await saveNow(), area()?.value]));
		await setInput(area(), 'x');
		check('AY-empty-task (Enter row): … typing goes into the new task', (await saveNow()) === '测试\n- [ ] x' && area()?.value === 'x');
		await fire(area(), KEY('z', { metaKey: true }));
		check('AY-empty-task (Enter row): ⌘Z takes the task back out and lands on the empty row again — the editor stays mounted', (await saveNow()) === '测试\n' && area()?.value === '' && !inTask(), JSON.stringify([await saveNow(), area()?.value]));
		await fire(area(), KEY('z', { metaKey: true }));
		check('AY-empty-task (Enter row): … and one more ⌘Z undoes the Enter', (await saveNow()) === '测试' && area()?.value === '测试');
		await leaveEdit();
		// on the new task the command is what it is on any task: [ ] → [x] → [ ]
		await scene('测试', true);
		await clickRow('测试');
		area().setSelectionRange(area().value.length, area().value.length);
		await fire(area(), KEY('Enter'));
		await NINE();
		await NINE();
		check('AY-empty-task (cycle): ⌘⇧9 again on the new task checks it', (await saveNow()) === '测试\n- [x] ' && inTask(), JSON.stringify(await saveNow()));
		await NINE();
		check('AY-empty-task (cycle): … and once more unchecks it — a task never loses its checkbox', (await saveNow()) === '测试\n- [ ] ' && inTask(), JSON.stringify(await saveNow()));
		await leaveEdit();
		// B: a blank line between two paragraphs — the paragraph below must not be swallowed by the new item
		await scene('a\n\nb', true);
		await clickEl(blankRow());
		await act(async () => { await sleep(25); });
		check('AY-empty-task (blank line): the blank line is active and empty', area()?.value === '');
		await NINE();
		check('AY-empty-task (blank line): ⌘⇧9 turns the blank line into a task and keeps a blank line under it — "b" stays a paragraph of its own, not a lazy line of the new item', (await saveNow()) === 'a\n- [ ] \n\nb' && inTask(), JSON.stringify(await saveNow()));
		await leaveEdit();
		await scene('a\n\nb\n\n', true); // the same with a trailing blank row: the row toggled is followed by a paragraph and then the end
		await clickEl([...rootEl.querySelectorAll('article.dr-ww > .dr-ww-blank')][0]);
		await act(async () => { await sleep(25); });
		await NINE();
		check('AY-empty-task (blank line): … the document\'s end is not touched', (await saveNow()) === 'a\n- [ ] \n\nb\n\n', JSON.stringify(await saveNow()));
		await leaveEdit();
		// what the line below is decides whether a blank line is kept
		const below = async (doc, expected, label) => {
			await scene(doc, true);
			await clickEl(blankRow());
			await act(async () => { await sleep(25); });
			await NINE();
			const got = await saveNow(); // once: a second Save has nothing to post
			check(`AY-empty-task (below: ${label})`, got === expected, JSON.stringify(got));
			await leaveEdit();
		};
		await below('a\n\n---', 'a\n- [ ] \n\n---', 'a `---` rule under the item — the editor keeps them apart (markdown-it: the rule interrupts, it is no setext line here)');
		await below('a\n\n===', 'a\n- [ ] \n\n===', '`===` right under the item would become its text');
		await below('a\n\n    indented', 'a\n- [ ] \n\n    indented', 'an indented line right under the item would become its content');
		await below('a\n\n- ', 'a\n- [ ] \n\n- ', 'an empty bullet right under the item does not split from it in the editor');
		await below('a\n\n2. two', 'a\n- [ ] \n\n2. two', 'an ordered item that does not start at 1 does not open a list under a paragraph');
		await below('a\n\n| t |', 'a\n- [ ] \n\n| t |', 'a table row would continue the item');
		await below('a\n\n# b', 'a\n- [ ] \n\n# b', 'a heading right under the item does not split in the editor — a blank line stays');
		await below('a\n\n> q', 'a\n- [ ] \n\n> q', '… nor does a quote');
		await below('a\n\n- b', 'a\n- [ ] \n- b', 'and a bullet with text — the new task joins the list');
		await below('a\n\n1. b', 'a\n- [ ] \n1. b', 'and a `1.` item with text');
		await below('a\n\n***', 'a\n- [ ] \n\n***', '… nor a `***` rule');
		await below('a\n\n```', 'a\n- [ ] \n\n```', '… nor a fence');
		await below('a\n\n   - b', 'a\n- [ ] \n\n   - b', 'an indented bullet with text would sink under the new task as its child — a blank line stays');
		// the line ABOVE: next to a quote, a heading, a fence, a rule, a setext line, a table row or an indented line the empty line stays
		const above = async (doc, expected, label) => {
			await scene(doc, true);
			await clickEl(blankRow());
			await act(async () => { await sleep(25); });
			await NINE();
			const got = await saveNow(); // once: a second Save has nothing to post
			check(`AY-empty-task (above: ${label})`, got === expected && inTask(), JSON.stringify([got, area()?.value]));
			await leaveEdit();
		};
		await above('> q\n\nb', '> q\n\n- [ ] \n\nb', 'a quote above — the blank line stays, and "b" below keeps its own');
		await above('> q\n\n- b', '> q\n\n- [ ] \n- b', 'a quote above, a list item below — the task joins the list below');
		await above('# h\n\n', '# h\n\n- [ ] \n', 'a heading above');
		await above('```\nx\n```\n\n- b', '```\nx\n```\n\n- [ ] \n- b', 'a closed fence above');
		await above('***\n\n', '***\n\n- [ ] \n', 'a `***` rule above');
		await above('===\n\n', '===\n\n- [ ] \n', 'a setext line above');
		await above('| a |\n\n', '| a |\n\n- [ ] \n', 'a table row above');
		await above('    code\n\n', '    code\n\n- [ ] \n', 'an indented line above');
		await above('a\n\n- b', 'a\n- [ ] \n- b', 'a paragraph above — the task takes the blank line\'s place, as everywhere');
		await above('\n- b', '- [ ] \n- b', 'the document\'s start');
		await above('2. o\n\nx', '2. o\n- [ ] \n\nx', 'an ordered item above — the task takes the blank line\'s place');
		// ⌘Z with the blank line kept above: back on the empty line, the heading untouched
		await scene('# h\n\n', true);
		await clickEl(blankRow());
		await act(async () => { await sleep(25); });
		await NINE();
		const withTask = await saveNow();
		await fire(area(), KEY('z', { metaKey: true }));
		const undone = await saveNow(); // nothing to post: the draft is the file again
		check('AY-empty-task (undo): ⌘Z takes the task back out and lands on the empty line again — the heading and the blank line are as they were', withTask === '# h\n\n- [ ] \n' && undone === '# h\n\n' && area()?.value === '' && !inTask(), JSON.stringify([withTask, undone, area()?.value])); // the draft differs from what was just saved, so this undo is posted too
		await leaveEdit();
		// known and left as it is (Obsidian writes the same text): an indented line under that empty line becomes the new task's content
		await scene('a\n\n    code', true);
		await clickEl(blankRow());
		await act(async () => { await sleep(25); });
		await NINE();
		const lim = await saveNow();
		check('AY-empty-task (indented below): the blank line under the task is kept, the text is what Markdown makes of it', lim === 'a\n- [ ] \n\n    code', JSON.stringify(lim));
		await leaveEdit();
		const limHtml = RealMarkdownIt ? new RealMarkdownIt({ html: false, linkify: false, typographer: false, breaks: true }).render(lim) : ''; // what Markdown makes of it, by markdown-it itself (the suite's own reading view renders through a stand-in)
		check('AY-empty-task (indented below): … so the indented line is the new task\'s content in Markdown (a known limit of CommonMark: such a line stays with the item above; a change here must be a deliberate one)', /<li>[\s\S]*code[\s\S]*<\/li>/u.test(limHtml) && !/<pre/u.test(limHtml), limHtml);		// the editor's own view of the neighbours (the real-browser fuzz): a list item that carries more lines is one unit there
		await above('- a\n  cont\n\nb', '- a\n  cont\n\n- [ ] \n\nb', 'a list item with a continuation line above is one unit in the editor — the blank line stays');
		await below('a\n\n- b1\n  cont', 'a\n- [ ] \n\n- b1\n  cont', 'a list item with plain continuation lines under it: the task joins that list, a blank line keeps the lines apart');
		// a list the editor keeps as one block under the empty line (a code block under an item): the task becomes one of its lines — the paragraph above stays apart
		await below('a\n\n- b1\n```js\nx\n```', 'a\n\n- [ ] \n\n- b1\n```js\nx\n```', 'a list with a code block under it is one block in the editor — the task becomes one of its lines, and the paragraph above is not glued to it as well: the blank line stays above too');
		await above('- a\n\nb', '- a\n- [ ] \n\nb', 'a single-line list item above — the task joins its list, as everywhere');
		// C: the row Enter opens after a list item's text — as before
		await scene('- a', true);
		await clickEl(rootEl.querySelector('article.dr-ww li[data-ww-unit]'));
		await act(async () => { await sleep(25); });
		area().setSelectionRange(area().value.length, area().value.length);
		await fire(area(), KEY('Enter'));
		await NINE();
		check('AY-empty-task (after an item): the row Enter opens after a list item still becomes a task of that list', (await saveNow()) === '- a\n- [ ] ', JSON.stringify(await saveNow()));
		await leaveEdit();
		// F: a new note
		await scene('', true);
		await clickEl(rootEl.querySelector('article.dr-ww .dr-ww-empty') || rootEl.querySelector('article.dr-ww')); // the empty document's click target: the article itself, or its empty block
		await act(async () => { await sleep(25); });
		check('AY-empty-task (new note): the empty note has an active empty row', area()?.value === '');
		await NINE();
		check('AY-empty-task (new note): ⌘⇧9 starts the note with a task', (await saveNow()) === '- [ ] ' && inTask(), JSON.stringify(await saveNow()));
		await leaveEdit();
		// J: the toolbar's ☑ answers on an empty row too
		await scene('a\n\n', true);
		await clickEl(blankRow());
		await act(async () => { await sleep(25); });
		await clickBtn(rootEl.querySelector('[data-doc-reader-task-toggle]'));
		check('AY-empty-task (toolbar): the ☑ button turns an empty row into a task like ⌘⇧9 does', (await saveNow()) === 'a\n- [ ] \n', JSON.stringify(await saveNow()));
		await leaveEdit();
		// K: Enter on an empty task leaves a blank row — a task again
		await scene('- [ ] a\n- [ ] ', true);
		await clickEl([...rootEl.querySelectorAll('article.dr-ww li[data-ww-unit]')][1]);
		await act(async () => { await sleep(25); });
		await fire(area(), KEY('Enter'));
		const afterEnter = await saveNow();
		check('AY-empty-task (empty task): Enter on an empty task leaves a blank row under the list', afterEnter === '- [ ] a\n\n' && area()?.value === '' && !inTask(), JSON.stringify([afterEnter, area()?.value]));
		await NINE();
		check('AY-empty-task (empty task): … and ⌘⇧9 on the empty row below the kept blank line makes it a task of its own list', (await saveNow()) === '- [ ] a\n\n- [ ] ' && inTask(), JSON.stringify(await saveNow())); // Enter left the blank line and opened the row BELOW it (v1.0.120): the task is a list of its own
		await leaveEdit();
		// a line that is not empty keeps its old behavior
		await scene('plain line', true);
		await clickRow('plain line');
		await NINE();
		check('AY-empty-task: a paragraph with text is turned into a task as before — no blank line is added', (await saveNow()) === '- [ ] plain line', JSON.stringify(await saveNow()));
		await leaveEdit();
		// the source editor's ⌘⇧9 on an empty line: as it was (a plain line edit, no blank line added)
		await scene('a\n\nb', false);
		src().setSelectionRange(2, 2);
		await fire(src(), KEY('9', { metaKey: true, shiftKey: true, code: 'Digit9' }));
		check('AY-empty-task (source): the source editor still writes the task plainly on the empty line', src().value === 'a\n- [ ] \nb', JSON.stringify(src().value));
		await leaveEdit();
	}


	// ---------- AZ. v1.0.124 (a reader's screenshots): 40px between the version and the settings search, the search's words marked,
	// one height for the toolbar's bordered controls, a centered outline toggle, states that can be told apart ----------
	{
		const srcText = fs.readFileSync(new URL('../client.js', import.meta.url), 'utf8');
		// the stylesheet
		check('AZ-toolbar: every bordered control of the search row is 28px — the match-case button no longer stands above the input',
			/\.dr-viewbar input\[type="search"\]\{width:150px;height:28px;/u.test(srcText) && /\.dr-viewbar \.dr-replace-input\{width:150px;height:28px;/u.test(srcText) && !/height:24px;padding:0 8px;font-size:12px;font-family:inherit;color:var\(--dsw-alias-label-primary\);background:var\(--dsw-alias-bg-layer-2\)/u.test(srcText));
		check('AZ-toolbar: the outline toggle is a 20px box like the sidebar toggle — no font metrics, an SVG glyph centered by the flex box',
			/\.dr-toc-expand\{box-sizing:content-box;width:14px;height:14px;justify-content:center\}/u.test(srcText) && !/\.dr-toc-expand\{[^}]*font-size/u.test(srcText) && /chevron: \(s\) => h\('svg', \{ viewBox: '0 0 16 16', width: s, height: s, 'aria-hidden': true, fill: 'none', stroke: 'currentColor', strokeWidth: 1\.5/u.test(srcText));
		check('AZ-states: hover is a tint of its own, ON is the platform accent with a tinted fill, a press is darker — no two of them alike',
			/\.dr-btn:hover\{color:var\(--dsw-alias-label-primary\);background:var\(--dsw-alias-interactive-bg-hover-accent,var\(--dsw-alias-interactive-bg-hover\)\);border-color:var\(--dsw-alias-border-l3,var\(--dsw-alias-border-l2\)\)\}/u.test(srcText)
			&& /\.dr-btn:active:not\(:disabled\)\{background:var\(--dsw-alias-interactive-bg-hover-accent,var\(--dsw-alias-interactive-bg-hover\)\);border-color:var\(--dsw-alias-border-l4,var\(--dsw-alias-border-l3\)\)\}/u.test(srcText)
			&& /\.dr-btn\[aria-pressed="true"\]\{color:color-mix\(in srgb,var\(--dsw-alias-button-info-fill,var\(--dsw-alias-label-accent,#2b6cb0\)\) 75%,var\(--dsw-alias-label-primary\)\);background:color-mix\(in srgb,var\(--dsw-alias-button-info-fill,var\(--dsw-alias-label-accent,#2b6cb0\)\) 15%,var\(--dsw-alias-button-ghost-active-fill,var\(--dsw-alias-bg-layer-2\)\)/u.test(srcText)
			&& /\.dr-side-toggle\[aria-pressed="true"\]\{color:color-mix\(in srgb,var\(--dsw-alias-button-info-fill/u.test(srcText)
			&& !/\.dr-btn\[aria-pressed="true"\]\{color:var\(--dsw-alias-label-primary\);background:var\(--dsw-alias-interactive-bg-hover\)\}/u.test(srcText));
		check('AZ-search: 40px between the version and the search; the box may shrink to 100px; the marks are drawn by a custom highlight',
			/\.dr-search\{position:relative;display:flex;flex:0 1 200px;min-width:100px;margin-left:auto\}/u.test(srcText)
			&& (srcText.match(/gap: '40px'/gu) || []).length === 2 // the ⚙ card's title row and the settings page's
			&& /const paintSettingsHits = \(\) => \{[^\n]*'\{background-color:#ffe066;color:#1c1c1e\}'/u.test(srcText)); // the marks' look: one style rule for the names in use (a form's name is its own)
		// the outline toggle's glyph and the column toggle's state
		localStorage.removeItem('dsh-doc-reader:settings');
		cleanSession();
		await remount('az-toolbar');
		await openFile('/tmp/az-toolbar.md', '正文\n');
		await act(async () => { await sleep(200); });
		// the outline toggle's glyph and the column toggle's state are checked where a content column exists in jsdom (the block above: 'toggle: …')
		// the marks: the suite's jsdom has no Highlight API — a registry and a constructor stand in
		const azReg = new Map();
		const savedCSS = globalThis.CSS; const savedHighlight = globalThis.Highlight; const savedRange = globalThis.Range;
		globalThis.Range = dom.window.Range;
		globalThis.Highlight = class { constructor(...ranges) { this.ranges = ranges; } };
		globalThis.CSS = { highlights: azReg };
		await clickBtn(btnByTitle('panel.settings'));
		await act(async () => { await sleep(40); });
		const azDialog = rootEl.querySelector('[role="dialog"][aria-label="panel.settings"]');
		check('AZ-search (overlay): the title row keeps 40px between the version and the search box', azDialog?.firstElementChild?.style.gap === '40px' && !!azDialog.querySelector('[data-doc-reader-client-version]') && !!azDialog.querySelector('[data-doc-reader-settings-search]'), azDialog?.firstElementChild?.style.gap);
		const azBox = azDialog.querySelector('[data-doc-reader-settings-search]');
		const azSet = Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value').set;
		const azType = async (v) => { await act(async () => { azSet.call(azBox, v); azBox.dispatchEvent(new dom.window.Event('input', { bubbles: true })); }); await act(async () => { await sleep(10); }); };
		const azEntries = () => [...azReg.entries()].filter(([k]) => String(k).startsWith('dr-settings-hit')); // one entry per form (the card and the page each own a name)
		const azHits = () => azEntries().flatMap(([, v]) => v.ranges.map((r) => r.toString()));
		await azType('LineHeight'); // the suite's labels are the keys themselves
		check('AZ-search (marks): the search word is marked where it kept a row in view — the ⚙ card is a dialog above the form, not a layer to skip', azHits().join('|') === 'LineHeight', JSON.stringify(azHits()));
		const azHitStyle = () => document.getElementById('dr-settings-hit-style')?.textContent ?? null;
		check('AZ-search (marks): the look of the marks is one style rule naming the form\'s own highlight', /^::highlight\(dr-settings-hit-\d+\)(,::highlight\(dr-settings-hit-\d+\))*\{background-color:#ffe066;color:#1c1c1e\}$/u.test(azHitStyle() ?? ''), azHitStyle());
		await azType('LineHeight LineHeight');
		check('AZ-search (marks): a word typed twice is marked once', azHits().join('|') === 'LineHeight', JSON.stringify(azHits()));
		await azType('panel.');
		const azAll = azHits();
		const azMarked = azEntries().flatMap(([, v]) => v.ranges);
		check('AZ-search (marks): every occurrence in the rows in view, and only there — none inside a hidden row', azAll.length >= 5 && azAll.every((s) => s === 'panel.') && azMarked.every((r) => !r.startContainer.parentElement?.closest('[hidden]')), JSON.stringify(azAll));
		await azType('');
		check('AZ-search (marks): an empty search clears the marks', azReg.size === 0 && !azDialog.querySelector('[data-doc-reader-settings-form] > [hidden]'));
		await azType('字号');
		await clickBtn([...azDialog.querySelectorAll('button')].find((b) => b.textContent === 'panel.cancel'));
		await act(async () => { await sleep(30); });
		check('AZ-search (marks): closing the card clears them', azReg.size === 0 && !rootEl.querySelector('[role="dialog"][aria-label="panel.settings"]'));
		// the standard settings page marks too
		const Section = componentRefs['settings.section'];
		const azShell = document.createElement('div');
		document.body.appendChild(azShell);
		const azPageRoot = createRoot(azShell);
		localStorage.setItem('dsh-doc-reader:settings', JSON.stringify({}));
		await act(async () => { azPageRoot.render(React.createElement(Section, { close: () => {}, t: (k) => k })); });
		await act(async () => { await sleep(80); });
		const azPage = azShell;
		const azPageBox = azPage.querySelector('[data-doc-reader-settings-search]');
		check('AZ-search (page): the title row keeps 40px between the version and the search box there too', azPage.querySelector('[data-doc-reader-settings-section]')?.firstElementChild?.nextElementSibling?.style.gap === '40px');
		await act(async () => { azSet.call(azPageBox, 'google'); azPageBox.dispatchEvent(new dom.window.Event('input', { bubbles: true })); });
		await act(async () => { await sleep(10); });
		const azPageHits = azHits();
		check('AZ-search (page, marks): a word that only an option of a <select> holds keeps the row in view but is not marked (a range in option text is reset by the browser)', azPageHits.length === 0 && [...azPage.querySelectorAll('[data-doc-reader-settings-form] > *')].some((el) => !el.hidden && el.textContent.includes('Google')), JSON.stringify(azPageHits));
		await act(async () => { azSet.call(azPageBox, 'panel.set'); azPageBox.dispatchEvent(new dom.window.Event('input', { bubbles: true })); });
		await act(async () => { await sleep(10); });
		check('AZ-search (page, marks): … while a word in the rows\' labels is marked', azHits().length >= 2 && azHits().every((s) => s === 'panel.set'), JSON.stringify(azHits()));
		// two forms in one document share the one highlight name: the union while both mark, the page's own after the card closes
		await clickBtn(btnByTitle('panel.settings'));
		await act(async () => { await sleep(40); });
		const azCard2 = rootEl.querySelector('[role="dialog"][aria-label="panel.settings"]');
		const azCardBox2 = azCard2.querySelector('[data-doc-reader-settings-search]');
		await act(async () => { azSet.call(azCardBox2, 'LineHeight'); azCardBox2.dispatchEvent(new dom.window.Event('input', { bubbles: true })); });
		await act(async () => { await sleep(10); });
		const azBoth = azHits();
		check('AZ-search (marks, two forms): the ⚙ card and the settings page mark at once — a name of each', azBoth.includes('LineHeight') && azBoth.filter((x) => x === 'panel.set').length >= 2 && azEntries().length === 2, JSON.stringify([azBoth, azEntries().map(([k, v]) => k + ':' + v.ranges.length)]));
		await clickBtn([...azCard2.querySelectorAll('button')].find((b) => b.textContent === 'panel.cancel'));
		await act(async () => { await sleep(30); });
		check('AZ-search (marks, two forms): closing the card takes only the card\'s marks out — the page\'s stay, under the page\'s own name', !azHits().includes('LineHeight') && azHits().filter((x) => x === 'panel.set').length >= 2 && azEntries().length === 1, JSON.stringify(azEntries().map(([k, v]) => k + ':' + v.ranges.length)));
		await act(async () => { azPageRoot.unmount(); });
		check('AZ-search (marks, two forms): … and unmounting the page clears the rest — and the style rule empties with the last form', azReg.size === 0 && azHitStyle() === '');
		await clickBtn(btnByTitle('panel.settings'));
		await act(async () => { await sleep(40); });
		const azCard3 = rootEl.querySelector('[role="dialog"][aria-label="panel.settings"]');
		const azCardBox3 = azCard3.querySelector('[data-doc-reader-settings-search]');
		await act(async () => { azSet.call(azCardBox3, 'LineHeight'); azCardBox3.dispatchEvent(new dom.window.Event('input', { bubbles: true })); });
		await act(async () => { await sleep(10); });
		check('AZ-search (marks, two forms): a form mounted afterwards gets a name again (the names are given back, not spent)', azHits().join('|') === 'LineHeight', JSON.stringify(azEntries().map(([k]) => k)));
		await clickBtn([...azCard3.querySelectorAll('button')].find((b) => b.textContent === 'panel.cancel'));
		await act(async () => { await sleep(30); });
		azShell.remove();
		localStorage.setItem('dsh-doc-reader:settings', JSON.stringify({}));
		// a registry that refuses may not take the reader down
		azReg.set = () => { throw new TypeError('parameter 2 is not of type Highlight'); };
		await clickBtn(btnByTitle('panel.settings'));
		await act(async () => { await sleep(40); });
		const azD2 = rootEl.querySelector('[role="dialog"][aria-label="panel.settings"]');
		const azBox2 = azD2.querySelector('[data-doc-reader-settings-search]');
		await act(async () => { azSet.call(azBox2, 'LineHeight'); azBox2.dispatchEvent(new dom.window.Event('input', { bubbles: true })); });
		await act(async () => { await sleep(10); });
		check('AZ-search (marks): a browser whose Highlight registry throws leaves the rows filtered and the reader standing', !rootEl.querySelector('[data-doc-reader-crashed]') && [...azD2.querySelectorAll('[data-doc-reader-settings-form] > *')].filter((el) => !el.hidden && el.textContent.includes('LineHeight')).length === 1);
		await clickBtn([...azD2.querySelectorAll('button')].find((b) => b.textContent === 'panel.cancel'));
		await act(async () => { await sleep(30); });
		globalThis.CSS = savedCSS; globalThis.Highlight = savedHighlight; globalThis.Range = savedRange;
		localStorage.removeItem('dsh-doc-reader:session');
	}


	// ---------- BA. v1.0.125 (a reader's request): every button of the view bar shows the instant bubble right under it — like the
	// title bar's icons — and carries no native title there (it would come up as a second tooltip) ----------
	{
		localStorage.removeItem('dsh-doc-reader:settings');
		localStorage.setItem('dsh-doc-reader:settings', JSON.stringify({ mdWysiwyg: true }));
		cleanSession();
		await remount('ba-tips');
		await openFile('/tmp/ba-tips.md', '正文\n');
		await act(async () => { await sleep(200); });
		const barBtns = () => [...rootEl.querySelectorAll('.dr-viewbar button')];
		const barBtn = (key) => barBtns().find((b) => b.getAttribute('aria-label') === key);
		const tipEl = () => document.querySelector('body > .dr-tip');
		const mouse = async (el, type, rel = null) => { await act(async () => { el.dispatchEvent(new dom.window.MouseEvent(type, { bubbles: true, cancelable: true, relatedTarget: rel })); }); await act(async () => { await sleep(8); }); };
		check('BA-tip (reading): every button in the view bar is named and carries no native title — the row shows the bubble', barBtns().length >= 5 && barBtns().every((b) => b.getAttribute('aria-label') && b.getAttribute('title') === null), barBtns().map((b) => `${b.getAttribute('aria-label')}|${b.getAttribute('title')}`).join(' ; '));
		await mouse(barBtn('panel.editDocument'), 'mouseover');
		check('BA-tip: hovering a button shows the bubble under it — the title bar\'s own bubble (document.body, dark), anchored below', tipEl()?.className === 'dr-tip dr-tip--below' && tipEl()?.textContent === 'panel.editDocument' && tipEl()?.parentElement === document.body, tipEl()?.outerHTML.slice(0, 120));
		await mouse(barBtn('panel.fontBigger'), 'mouseover', barBtn('panel.fontBigger'));
		check('BA-tip: … moving to the next button swaps the text in place — one bubble, no leftover', document.querySelectorAll('body > .dr-tip').length === 1 && tipEl()?.textContent === 'panel.fontBigger', `${document.querySelectorAll('body > .dr-tip').length} / ${tipEl()?.textContent}`);
		await mouse(barBtn('panel.fontBigger'), 'mouseout', document.body);
		check('BA-tip: … leaving the row removes it', !tipEl());
		await mouse(barBtn('panel.fontBigger'), 'mouseover');
		await mouse(barBtn('panel.fontBigger'), 'mousedown');
		check('BA-tip: a press hides it (a menu opens under the button then)', !tipEl());
		await act(async () => { barBtn('panel.fontBigger').dispatchEvent(new dom.window.FocusEvent('focusin', { bubbles: true })); }); // a click focuses between the press and the release
		await act(async () => { await sleep(8); });
		check('BA-tip: … and the focus a press gives does not bring it back at once', !tipEl());
		await mouse(barBtn('panel.fontBigger'), 'mouseup');
		check('BA-tip: … nor does the release', !tipEl());
		await mouse(barBtn('panel.fontBigger'), 'mouseover');
		check('BA-tip: … while the pointer staying on the button brings it back', tipEl()?.textContent === 'panel.fontBigger');
		await mouse(barBtn('panel.fontBigger'), 'mouseout', document.body);
		await act(async () => { barBtn('panel.fontBigger').dispatchEvent(new dom.window.FocusEvent('focusout', { bubbles: true })); });
		await act(async () => { barBtn('panel.fontSmaller').dispatchEvent(new dom.window.FocusEvent('focusin', { bubbles: true })); });
		await act(async () => { await sleep(8); });
		check('BA-tip: the keyboard\'s focus shows it (focus bubbles up to the row)', tipEl()?.textContent === 'panel.fontSmaller');
		await act(async () => { barBtn('panel.fontSmaller').dispatchEvent(new dom.window.FocusEvent('focusout', { bubbles: true })); });
		await act(async () => { await sleep(8); });
		check('BA-tip: … blur removes it', !tipEl());
		// edit mode: the same for the editing toolbar's buttons, and the toggles the panel drops into the row
		await clickBtn(barBtn('panel.editDocument'));
		await act(async () => { await sleep(120); });
		check('BA-tip (editing): the editing toolbar\'s buttons — the case toggle, insert, task, save — are named, none titled', ['panel.searchMatchCase', 'panel.insertMenu', 'panel.taskToggle', 'panel.save'].every((k) => barBtn(k)) && barBtns().every((b) => b.getAttribute('aria-label') && b.getAttribute('title') === null));
		await mouse(barBtn('panel.taskToggle'), 'mouseover');
		check('BA-tip (editing): hovering the task button shows its name with the shortcut', tipEl()?.textContent === 'panel.taskToggle' && /dr-tip--below/u.test(tipEl()?.className ?? ''));
		await mouse(barBtn('panel.taskToggle'), 'mouseout', document.body);
		// outside a view bar nothing changes: a dialog's button keeps its native title, the title bar's icons keep their own bubbles
		await clickBtn(btnByTitle('panel.settings'));
		await act(async () => { await sleep(40); });
		const baCancel = [...rootEl.querySelectorAll('[role="dialog"] button')].find((b) => b.textContent === 'panel.cancel');
		check('BA-tip (elsewhere): a button outside the view bar keeps its native title; the title bar\'s icons keep theirs off', baCancel?.getAttribute('title') === 'panel.close' && btnByTitle('panel.settings')?.getAttribute('title') === null && btnByTitle('panel.settings')?.getAttribute('aria-label') === 'panel.settings');
		await clickBtn(baCancel);
		await act(async () => { await sleep(30); });
		localStorage.removeItem('dsh-doc-reader:settings');
	}


	// ---------- BB. v1.0.126 (a reader's log): "heading, Enter, Backspace, Enter" — the heading stayed a raw source line glued to what followed;
	// and the word count took "2026年12月01日" for one word ----------
	{
		const srcText = fs.readFileSync(new URL('../client.js', import.meta.url), 'utf8');
		// the count's two expressions, as the bundle has them (v1.0.129: two one-pass matches): each CJK character one word; a digit/Latin run one word, a run stops at CJK
		const reSrc = /const DR_WORD_CJK_RE = (\/.*\/gu);\n\t\tconst DR_WORD_RUN_RE = (\/.*\/gu);/u.exec(srcText);
		let count = null;
		if (reSrc) { const cjk = new RegExp(reSrc[1].slice(1, -3), 'gu'); const run = new RegExp(reSrc[2].slice(1, -3), 'gu'); count = (text) => (text.match(cjk) ?? []).length + (text.match(run) ?? []).length; }
		check('BB-words: the word-count expression is found in the bundle and counts a date with Chinese characters as six words, not one',
			!!count && count('# 2026年12月01日') === 6 && count('# 2026年12月01日好的') === 8 && count('好的') === 2 && count('正文 abc') === 3 && count('3.14 is one') === 3 && count('版本v1.0.126发布') === 5 && count('a.b.c') === 1 && count('日本語テキスト') === 7 && count('한국어 텍스트') === 6,
			count ? JSON.stringify(['# 2026年12月01日', '# 2026年12月01日好的', '好的', '正文 abc', '3.14 is one', '版本v1.0.126发布', 'a.b.c', '日本語テキスト', '한국어 텍스트'].map(count)) : 'expression not found');
		// the reader's sequence, on a new note
		const wholeDoc = () => rootEl.querySelector('article.dr-ww > textarea.dr-ww-edit'); // the active heading row shows as its own source row — the whole document must not be ONE raw block
		const rowsNow = () => [...rootEl.querySelectorAll('article.dr-ww > *')].map((el) => el.tagName + '.' + el.className.replace(/dr-ww-|\s+/g, ' ').trim() + (el.querySelector('textarea') ? '[' + el.querySelector('textarea').value.slice(0, 20) + ']' : '')).join(' | ');
		await scene('', true);
		await clickEl(rootEl.querySelector('article.dr-ww .dr-ww-empty') || rootEl.querySelector('article.dr-ww'));
		await act(async () => { await sleep(25); });
		await setInput(area(), '# 2026年12月01日');
		await fire(area(), KEY('Enter'));
		check('BB-heading: typed heading, Enter — the heading previews and an empty row opens below', rowsNow().includes('DIV.block ') && area()?.value === '' && (await saveNow()) === '# 2026年12月01日\n', rowsNow());
		await fire(area(), KEY('Backspace'));
		check('BB-heading: Backspace on the empty row joins it back — the heading is its own row again (its source, while the caret is in it)', !!wholeDoc() && !rootEl.querySelector('article.dr-ww > .dr-ww-block') && wholeDoc().value.replace(/\n+$/u, '') === '# 2026年12月01日', rowsNow());
		{ const artEl = rootEl.querySelector('article.dr-ww'); await act(async () => { artEl.dispatchEvent(new dom.window.MouseEvent('mousedown', { bubbles: true, cancelable: true })); artEl.dispatchEvent(new dom.window.MouseEvent('mouseup', { bubbles: true, cancelable: true })); artEl.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true, cancelable: true })); }); await act(async () => { await sleep(25); }); } // a click on the background below: the last row is active again
		area().setSelectionRange(13, 13);
		await fire(area(), KEY('Enter'));
		check('BB-heading: Enter on the heading row opens the row below it — the heading renders as a heading again, nothing is glued into one block (v1.0.126)', !wholeDoc() && rowsNow().startsWith('DIV.block |') && area()?.value === '' && !!rootEl.querySelector('article.dr-ww > .dr-ww-block h1'), rowsNow());
		await setInput(area(), '好的');
		check('BB-heading: … and what is typed there is a row of its own', (await saveNow()) === '# 2026年12月01日\n好的' && area()?.value === '好的', JSON.stringify(await saveNow()));
		await leaveEdit();
		// Enter in the middle of the heading: the rest becomes a paragraph row
		await scene('', true);
		await clickEl(rootEl.querySelector('article.dr-ww .dr-ww-empty') || rootEl.querySelector('article.dr-ww'));
		await act(async () => { await sleep(25); });
		await setInput(area(), '# 2026年12月01日');
		await fire(area(), KEY('Enter'));
		await fire(area(), KEY('Backspace'));
		area().setSelectionRange(4, 4);
		await fire(area(), KEY('Enter'));
		check('BB-heading (middle): Enter inside the heading line splits it — the heading keeps its first part, the rest is a paragraph row', (await saveNow()) === '# 20\n26年12月01日' && area()?.value === '26年12月01日' && !!rootEl.querySelector('article.dr-ww > .dr-ww-block h1'), JSON.stringify([await saveNow(), area()?.value, rowsNow()]));
		await leaveEdit();
		// a multi-line plain block keeps its raw Enter (a table is edited as a whole)
		await scene('| a | b |\n|---|---|\n| 1 | 2 |', true);
		await clickEl(rootEl.querySelector('article.dr-ww > .dr-ww-block'));
		await act(async () => { await sleep(25); });
		const tbl = rootEl.querySelector('article.dr-ww textarea.dr-ww-edit');
		check('BB-heading (table): a multi-line plain block is still edited whole — Enter is its own newline', !!tbl && tbl.value.startsWith('| a | b |') && /if \(unitKind === 'plain' && onSplit && !lineItem && !el\.value\.replace\(\/\\n\+\$\/u, ''\)\.includes\('\\n'\)\)/u.test(srcText));
	}


	// ---------- BC. v1.0.127 (a reader's request): "阅读器设置" is "设置" everywhere it names the settings; the ⚙ card's search keeps
	// its width; a setting shows the source editor's line numbers — off by default ----------
	{
		const srcText = fs.readFileSync(new URL('../client.js', import.meta.url), 'utf8');
		check('BC-name: the settings are "设置" / "Settings" / "設定" — the card\'s title, the page\'s, the ⚙ icon\'s tooltip, the plugin manager\'s row — and the old name is gone',
			registeredLocales.zh?.['panel.settings'] === '设置' && registeredLocales.en?.['panel.settings'] === 'Settings' && registeredLocales['zh-tw']?.['panel.settings'] === '設定'
			&& registeredLocales.zh?.['panel.rowConfig'] === '设置' && registeredLocales.en?.['panel.rowConfig'] === 'Settings' && registeredLocales['zh-tw']?.['panel.rowConfig'] === '設定'
			&& !/阅读器设置|閱讀器設定|Reader settings/u.test(srcText));
		check('BC-lines: the setting exists in the three languages, is off unless asked for, and both editors\' gutters follow it',
			registeredLocales.zh?.['panel.setLineNumbersHint'] === '源码编辑器与所见即所得编辑器左侧显示行号(像代码编辑器)' && registeredLocales.zh?.['panel.setLineNumbers'] === '显示行号' && registeredLocales.en?.['panel.setLineNumbers'] === 'Show line numbers' && registeredLocales['zh-tw']?.['panel.setLineNumbers'] === '顯示行號'
			&& /showLineNumbers: false, /u.test(srcText) && /raw\.showLineNumbers = raw\.showLineNumbers === true;/u.test(srcText)
			&& /showLines \? h\('pre', \{ ref: linesRef, className: 'dr-editor-lines'/u.test(srcText) && (srcText.match(/h\(EditorPane, \{ showLines: settings\.showLineNumbers === true, /gu) ?? []).length === 2);
		localStorage.removeItem('dsh-doc-reader:settings');
		localStorage.setItem('dsh-doc-reader:settings', JSON.stringify({ mdWysiwyg: false }));
		cleanSession();
		await remount('bc-lines');
		await openFile('/tmp/bc-lines.md', '一\n二\n三\n');
		await act(async () => { await sleep(200); });
		await enterEdit();
		check('BC-lines (default): the source editor opens without the gutter — line numbers are off unless asked for', !!rootEl.querySelector('textarea.dr-editor') && !rootEl.querySelector('.dr-editor-lines'));
		await clickBtn(btnByTitle('panel.settings'));
		await act(async () => { await sleep(40); });
		const bcDialog = rootEl.querySelector('[role="dialog"][aria-label="panel.settings"]');
		const bcBox = () => bcDialog?.querySelector('[data-doc-reader-settings-search]')?.closest('.dr-search');
		check('BC-name (card): the ⚙ card is named "panel.settings"; its search keeps the width it had beside the longer title (143px, right-aligned)', !!bcDialog && /^flex: 0 0 143px;?$/u.test(bcBox()?.getAttribute('style') ?? ''), bcBox()?.getAttribute('style'));
		const bcLines = () => bcDialog.querySelector('[data-doc-reader-line-numbers]');
		check('BC-lines (card): the switch sits right after the WYSIWYG switch, off, with a hint line under it', !!bcLines() && bcLines().checked === false && bcLines().parentElement.previousElementSibling?.textContent === 'panel.setMdWysiwyg' && bcDialog.querySelector('[data-doc-reader-line-numbers]')?.parentElement?.nextElementSibling?.textContent === 'panel.setLineNumbersHint', bcDialog.querySelector('[data-doc-reader-line-numbers]')?.parentElement?.parentElement?.textContent.slice(0, 80));
		await clickBtn(bcLines());
		await clickBtn([...bcDialog.querySelectorAll('button')].find((b) => b.textContent === 'panel.save')); // the card's own Save (the view bar's is disabled and named the same)
		await act(async () => { await sleep(40); });
		check('BC-lines (on): switched on and saved — the gutter appears with one number per line', JSON.parse(localStorage.getItem('dsh-doc-reader:settings')).showLineNumbers === true && rootEl.querySelector('.dr-editor-lines')?.textContent === '1\n2\n3\n4', JSON.stringify([JSON.parse(localStorage.getItem('dsh-doc-reader:settings')).showLineNumbers, rootEl.querySelector('.dr-editor-lines')?.textContent]));
		await clickBtn(btnByTitle('panel.settings'));
		await act(async () => { await sleep(40); });
		const bcDialog2 = rootEl.querySelector('[role="dialog"][aria-label="panel.settings"]');
		check('BC-lines (on): reopened, the switch reads on', bcDialog2.querySelector('[data-doc-reader-line-numbers]')?.checked === true);
		await clickBtn(bcDialog2.querySelector('[data-doc-reader-line-numbers]'));
		await clickBtn([...bcDialog2.querySelectorAll('button')].find((b) => b.textContent === 'panel.save'));
		await act(async () => { await sleep(40); });
		check('BC-lines (off again): … and off takes the gutter away', JSON.parse(localStorage.getItem('dsh-doc-reader:settings')).showLineNumbers === false && !rootEl.querySelector('.dr-editor-lines'));
		await leaveEdit();
		// the WYSIWYG editor has no gutter either way
		localStorage.setItem('dsh-doc-reader:settings', JSON.stringify({ mdWysiwyg: true, showLineNumbers: true }));
		await remount('bc-ww');
		await openFile('/tmp/bc-ww.md', '一\n\n二\n');
		await act(async () => { await sleep(200); });
		await enterEdit();
		check('BC-lines (WYSIWYG, v1.0.128): the setting on numbers the rows there too — one number per row, by its source line, in a layer beside the rows', !!rootEl.querySelector('article.dr-ww') && !rootEl.querySelector('.dr-editor-lines')
			&& rootEl.querySelector('article.dr-ww').classList.contains('dr-ww-lines') && [...rootEl.querySelectorAll('article.dr-ww .dr-ww-gutter span')].map((s) => s.textContent).join(',') === '1,3'
			&& ['1', 'true'].includes(rootEl.querySelector('.dr-ww-gutter').getAttribute('aria-hidden')) && !rootEl.querySelector('[data-ww-unit] .dr-ww-gutter, [data-ww-unit] .dr-ww-gutter span'), [...rootEl.querySelectorAll('article.dr-ww .dr-ww-gutter span')].map((s) => s.textContent).join(',') + ' / ' + rootEl.querySelector('article.dr-ww')?.className);
		localStorage.setItem('dsh-doc-reader:settings', JSON.stringify({ mdWysiwyg: true, showLineNumbers: false }));
		await remount('bc-ww-off');
		await openFile('/tmp/bc-ww-off.md', '一\n\n二\n');
		await act(async () => { await sleep(200); });
		await enterEdit();
		check('BC-lines (WYSIWYG, off): no gutter, and the text column keeps its width (the wider margin is only there while the numbers are)', !!rootEl.querySelector('article.dr-ww') && !rootEl.querySelector('.dr-ww-gutter') && !rootEl.querySelector('article.dr-ww').classList.contains('dr-ww-lines'));
		await leaveEdit();
		// a damaged stored value is off, not on
		localStorage.setItem('dsh-doc-reader:settings', JSON.stringify({ mdWysiwyg: false, showLineNumbers: 'yes' }));
		await remount('bc-bad');
		await openFile('/tmp/bc-bad.md', '一\n');
		await act(async () => { await sleep(200); });
		await enterEdit();
		check('BC-lines (stored): a stored value that is not true reads off', !rootEl.querySelector('.dr-editor-lines'));
		await leaveEdit();
		localStorage.removeItem('dsh-doc-reader:settings');
	}

	// ---------- BD. the fourth regression round (2026-12-01): v1.0.123–128's surface walked through in a real Chromium, the cases the suite
	// did not hold yet, and the two gaps the walk found (fixed in v1.0.129) ----------
	{
		const unit = (i) => rootEl.querySelector(`article.dr-ww [data-ww-unit="${i}"]`);
		const gutterNums = () => [...rootEl.querySelectorAll('article.dr-ww .dr-ww-gutter span')].map((s) => s.textContent).join(',');
		const sceneLines = async (body) => { // the WYSIWYG editor with the line numbers on
			files.set('/tmp/qw.md', { status: 200, body });
			localStorage.setItem('dsh-doc-reader:settings', JSON.stringify({ mdWysiwyg: true, showLineNumbers: true }));
			cleanSession();
			await remount('bd-' + Math.random());
			await typeIntoPath('/tmp/qw.md');
			await act(async () => { await sleep(80); });
			await enterEdit();
		};
		// BD-rule (v1.0.126, the suite held the heading only): Enter on a rule — the other one-line plain block — opens the row below
		await scene('a\n\n---\n\nb\n', true);
		await clickEl(unit(1));
		await act(async () => { await sleep(25); });
		check('BD-rule: a rule is a one-line plain block of its own (its source, with its line break, while the caret is in it)', area()?.value === '---\n' && !!area().closest('[data-ww-unit="1"]'), JSON.stringify([area()?.value, rows()]));
		area().setSelectionRange(3, 3);
		await fire(area(), KEY('Enter'));
		check('BD-rule: Enter at its end opens the empty row below — the rule stays a rule, nothing is glued into one block', area()?.value === '' && !rootEl.querySelector('article.dr-ww > textarea.dr-ww-edit') && (await saveNow()) === 'a\n\n---\n\n\nb\n', JSON.stringify([area()?.value, await saveNow(), rows()]));
		await setInput(area(), '丙');
		const bdTyped = await saveNow();
		check('BD-rule: … and what is typed there is a row of its own (the new row sits right under the rule; the original blank line follows)', bdTyped === 'a\n\n---\n丙\n\nb\n', JSON.stringify([bdTyped, area()?.value, rows(), rootEl.querySelector('.dr-status-msg')?.textContent]));
		await leaveEdit();
		await scene('x\n\n***', true); // the rule as the last line, without a closing newline
		await clickEl(unit(1));
		await act(async () => { await sleep(25); });
		area().setSelectionRange(3, 3);
		await fire(area(), KEY('Enter'));
		check('BD-rule (end): a rule that ends the document opens a row below it too', area()?.value === '' && (await saveNow()) === 'x\n\n***\n', JSON.stringify(await saveNow()));
		await leaveEdit();
		// BD-gutter (v1.0.128): the numbers follow an edit, and a CRLF file is numbered by its lines
		await sceneLines('一\n\n二\n\n三\n');
		check('BD-gutter: one number per row by its source line', gutterNums() === '1,3,5', gutterNums());
		await clickRow('二');
		area().setSelectionRange(1, 1);
		await fire(area(), KEY('Enter'));
		check('BD-gutter: Enter at the end of a row inserts a line — the new row carries its own number and the rows below are renumbered', gutterNums() === '1,3,4,6' && (await saveNow()) === '一\n\n二\n\n\n三\n', JSON.stringify([gutterNums(), await saveNow()]));
		await leaveEdit();
		await sceneLines('一\r\n\r\n二\r\n');
		check('BD-gutter (CRLF): a CRLF file is numbered by its lines as well', gutterNums() === '1,3', gutterNums());
		await leaveEdit();
		// BD-live (v1.0.129, found in the walk): a change made on the STANDARD settings page reaches a panel that is already mounted
		const Section = componentRefs['settings.section'];
		await scene('甲\n乙\n', false);
		const taBefore = src();
		check('BD-live: before — the source editor has no gutter', !!taBefore && !rootEl.querySelector('.dr-editor-lines'));
		const shell = document.createElement('div');
		document.body.appendChild(shell);
		const pageRoot = createRoot(shell);
		await act(async () => { pageRoot.render(React.createElement(Section, { key: 'bd-page', close: () => {}, t: (k) => k })); });
		await act(async () => { await sleep(80); });
		const pageSwitch = (label) => [...shell.querySelectorAll('input[type="checkbox"]')].find((c) => c.parentElement?.textContent === label);
		await clickBtn(pageSwitch('panel.setLineNumbers'));
		check('BD-live: the page\'s line-number switch reaches the mounted panel at once — the gutter is there, the editor is the same element (nothing remounted)', !!rootEl.querySelector('.dr-editor-lines') && src() === taBefore && pageSwitch('panel.setLineNumbers')?.checked === true, JSON.stringify([!!rootEl.querySelector('.dr-editor-lines'), src() === taBefore]));
		check('BD-live: … and it is in the draft: typed text lands in the same editor', (await typeIn(src(), '甲丙\n乙\n'), await saveNow()) === '甲丙\n乙\n');
		await clickBtn(pageSwitch('panel.setMdWysiwyg'));
		await act(async () => { await sleep(60); });
		check('BD-live: the page\'s WYSIWYG switch swaps the open editor in place — the draft comes along (no row active), the gutter follows', !!rootEl.querySelector('article.dr-ww') && !rootEl.querySelector('.dr-editor') && !!rootEl.querySelector('.dr-ww-gutter') && !area() && rows() === '甲丙|乙', JSON.stringify([!!rootEl.querySelector('article.dr-ww'), !!rootEl.querySelector('.dr-ww-gutter'), area()?.value, rows()]));
		check('BD-live: the readable column is on (the page\'s draft has it by default)', rootEl.querySelector('article.dr-ww')?.getAttribute('data-dr-readable') === '1');
		await clickBtn(pageSwitch('panel.setReadableWidth'));
		check('BD-live: the readable-line-length switch follows too', rootEl.querySelector('article.dr-ww')?.getAttribute('data-dr-readable') === null);
		await act(async () => { pageRoot.render(null); });
		shell.remove();
		await leaveEdit();
		// the storage refusing the write: the ⚙ card's save still applies in the open panel (the draft rides along on the event)
		await scene('丁\n', false);
		await clickBtn(btnByTitle('panel.settings'));
		await act(async () => { await sleep(40); });
		const bdCard = rootEl.querySelector('[role="dialog"][aria-label="panel.settings"]');
		await clickBtn(bdCard.querySelector('[data-doc-reader-line-numbers]'));
		const origSetItem = dom.window.Storage.prototype.setItem; // the prototype: an own `setItem` on a Storage object is a stored item, not a method
		let refused = 0;
		dom.window.Storage.prototype.setItem = function (k, v) { if (k === 'dsh-doc-reader:settings') { refused += 1; throw new dom.window.DOMException('QuotaExceededError'); } return origSetItem.call(this, k, v); };
		await clickBtn([...bdCard.querySelectorAll('button')].find((b) => b.textContent === 'panel.save'));
		dom.window.Storage.prototype.setItem = origSetItem;
		await act(async () => { await sleep(40); });
		check('BD-live (quota): the ⚙ card\'s save applies in the open panel even when the storage refuses the write — the live listener does not pull the switch back to the stored value', refused === 1 && !rootEl.querySelector('[role="dialog"][aria-label="panel.settings"]') && !!rootEl.querySelector('.dr-editor-lines'), JSON.stringify([refused, !!rootEl.querySelector('.dr-editor-lines')]));
		await leaveEdit();
		// listener hygiene: every mount adds one listener for the settings, every unmount takes it away
		let adds = 0; let removes = 0;
		const origAdd = window.addEventListener; const origRemove = window.removeEventListener;
		window.addEventListener = function (type, ...rest) { if (type === 'dsh-doc-reader:settings') adds += 1; return origAdd.call(this, type, ...rest); };
		window.removeEventListener = function (type, ...rest) { if (type === 'dsh-doc-reader:settings') removes += 1; return origRemove.call(this, type, ...rest); };
		for (let k = 0; k < 3; k += 1) await remount('bd-listener-' + k);
		window.addEventListener = origAdd; window.removeEventListener = origRemove;
		check('BD-live (listeners): three remounts — as many settings listeners removed as added', adds === 3 && removes === 3, `${adds} added / ${removes} removed`);
		// the right sidebar tab follows too (its language)
		const Body = componentRefs['sidebar.right.pane.tab'];
		const rtHost = document.createElement('div');
		document.body.appendChild(rtHost);
		const rtRoot = createRoot(rtHost);
		localStorage.setItem('dsh-doc-reader:settings', JSON.stringify({}));
		const pageTab = () => ({ sidebar: { expanded: true, fullscreen: false }, panel: { id: 'pane-1', isFloating: false }, tab: { id: 'tab-bd', kind: 'doc-reader', navigation: { address: 'sidebar://page/doc-reader', params: undefined, revision: 0 } } });
		await act(async () => { rtRoot.render(React.createElement(Body, { key: 'bd-rt', useTabInfo: pageTab, useResource: () => ({ status: 'none', value: undefined }) })); });
		await act(async () => { await sleep(40); });
		const rtHint = () => rtHost.querySelector('[data-doc-reader-righttab-state] span')?.textContent ?? null;
		const hintBefore = rtHint();
		await act(async () => { window.dispatchEvent(new dom.window.CustomEvent('dsh-doc-reader:settings', { detail: { lang: 'en' } })); });
		await act(async () => { await sleep(20); });
		check('BD-live (right tab): the right sidebar tab follows a settings save as well — its hint changes language', hintBefore === 'panel.rightTabEmpty' && rtHint() === 'Open a document to read it here', JSON.stringify([hintBefore, rtHint()]));
		await act(async () => { rtRoot.render(null); });
		rtHost.remove();
		// BD-tip (v1.0.129, found in the walk): a press that ends OUTSIDE the view bar never met its mouseup — the "pressed" flag stayed set
		// and a later keyboard focus showed no bubble until the next click inside the row
		await scene('戊\n', true);
		const bar = rootEl.querySelector('.dr-viewbar');
		const barBtn = (name) => [...bar.querySelectorAll('button')].find((b) => b.getAttribute('aria-label') === name);
		const tipEl = () => document.querySelector('.dr-tip');
		const bA = barBtn('panel.fontBigger'); const bB = barBtn('panel.fontSmaller');
		await act(async () => { bA.dispatchEvent(new dom.window.MouseEvent('mouseover', { bubbles: true })); });
		await act(async () => { await sleep(20); });
		const shown = tipEl()?.textContent ?? null;
		await act(async () => { bA.dispatchEvent(new dom.window.MouseEvent('mousedown', { bubbles: true, cancelable: true })); });
		const duringPress = !!tipEl();
		await act(async () => { bar.dispatchEvent(new dom.window.MouseEvent('mouseout', { bubbles: true, relatedTarget: document.body })); document.body.dispatchEvent(new dom.window.MouseEvent('mouseup', { bubbles: true })); await sleep(20); });
		await act(async () => { bB.focus(); bB.dispatchEvent(new dom.window.FocusEvent('focusin', { bubbles: true })); });
		await act(async () => { await sleep(20); });
		check('BD-tip: hover shows the bubble, a press hides it, and after the pointer left the row with the button still held a keyboard focus still gets its bubble (v1.0.129)', shown === 'panel.fontBigger' && !duringPress && tipEl()?.textContent === 'panel.fontSmaller', JSON.stringify([shown, duringPress, tipEl()?.textContent]));
		await act(async () => { bB.blur(); bB.dispatchEvent(new dom.window.FocusEvent('focusout', { bubbles: true })); });
		await leaveEdit();
		localStorage.removeItem('dsh-doc-reader:settings');
	}

	// ---------- BE. the fourth adversarial review (2026-12-01): performance and stability — their findings stay fixed ----------
	{
		const P = pureSeam; // the seam to the pure helpers (v1.0.129), of the instance the mounted panel runs in
		check('BE-seam: the pure helpers are exposed to the suite', !!P && ['splitMdUnits', 'wwRenumberPlan', 'drTaskPlan', 'drCountWords', 'drHeadingPlan', 'drTaskLine', 'drLinkPlan', 'drMaskFenced', 'drInFence', 'migratePathKeys'].every((k) => typeof P[k] === 'function'));
		// ---- performance ----
		// P-A1: a document whose headings have no blank line between them segmented in O(headings × text) — 518K characters took 3.7 s
		if (P) {
			const dense = Array.from({ length: 3000 }, (_, i) => `## 标题${i}\n正文第${i}段，没有空行。`).join('\n');
			const t0 = Date.now();
			const units = P.splitMdUnits(dense);
			const ms = Date.now() - t0;
			let cover = true; let at = 0;
			for (const u of units) { if (u.start !== at) { cover = false; break; } at = u.end; }
			check('BE-split: 3000 headings without blank lines (≈140K characters) segment once over the text — under 1500 ms (it was 3.7 s at 518K), covering the source exactly', ms < 1500 && cover && at === dense.length && units.filter((u) => u.unit === 'plain').length === 3000 && units[0].unit === 'plain' && units[0].end - units[0].start === '## 标题0'.length + 1, `${ms}ms units=${units.length} cover=${cover} plain=${units.filter((u) => u.unit === 'plain').length}`);
			const small = P.splitMdUnits('# 标题\n正文\n## 二\n- a\n- b\n\n尾\n');
			check('BE-split: the heading cut keeps its semantics — a heading is a one-line plain unit, what follows it is segmented on its own (a list as items, a paragraph per line)', small.map((u) => u.unit).join(',') === 'plain,para,plain,item,item,para' && dense.length > 0, small.map((u) => u.unit).join(','));
			// P-A4: the word count in two passes — the same numbers as the earlier single expression
			const oldRe = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]|(?:(?![\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}])[\p{L}\p{N}_])+(?:\.(?:(?![\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}])[\p{L}\p{N}_])+)*/gu;
			const corpus = ['# 2026年12月01日好的', '正文 abc 3.14 a.b.c', '日本語テキスト 한국어 텍스트', 'don\'t stop me now', ' abração café über ', '', '   ', 'x'.repeat(1000) + '年'.repeat(1000) + '9'.repeat(500)];
			const same = corpus.every((c) => { let n = 0; oldRe.lastIndex = 0; while (oldRe.exec(c) !== null) n += 1; return P.drCountWords(c).words === n; });
			check('BE-words: two one-pass matches count exactly what the earlier alternation counted', same, JSON.stringify(corpus.map((c) => P.drCountWords(c).words)));
			// P-A3: a "1." line inside a fenced block no longer makes the pre-pass parse the whole document
			check('BE-renumber: numbered lines inside a code block are left alone (the pre-pass used to take them for mis-numbered items and parse the document on every Enter)', P.wwRenumberPlan('1. 一\n2. 二\n\n```步骤\n1. 第一步\n1. 第二步\n```\n') === null && P.drMaskFenced(['```', '1. x', '```', '2. y']).join('|') === '```|x|```|2. y');
			// P-A8: one task tree for every cascade of a selection
			const many = Array.from({ length: 1000 }, (_, i) => (i % 10 === 0 ? `- [ ] 父${i}` : `  - [ ] 子${i}`)).join('\n');
			const t1 = Date.now();
			const plan8 = P.drTaskPlan(many, 0, many.length);
			const ms8 = Date.now() - t1;
			check('BE-task: ⌘⇧9 over 1000 task lines in one plan — under 400 ms (it was 3.8 s for 4000: one tree per line), every line toggled', ms8 < 400 && !!plan8 && !plan8.text.includes('[ ]') && plan8.text.split('\n').length === 1000, `${ms8}ms`);
			// P1-3 / P2-7: the bracket's own place; only a real marker takes an inline task
			check('BE-task-line: two spaces between the marker and the bracket survive a toggle; a "a." line is paragraph text', P.drTaskLine('-  [x] 已完成的事项') === '-  [ ] 已完成的事项' && P.drTaskLine('-  [ ] x') === '-  [x] x' && P.drTaskLine('a. text') === '- [ ] a. text' && P.drTaskLine('– 破折号项目') === '- [ ] – 破折号项目' && P.drTaskLine('10. [ ] 十') === '10. [x] 十' && P.drTaskLine('- [ ] t') === '- [x] t');
			// P2-6: setext headings
			const hp = (v, at, level) => { const r = P.drHeadingPlan(v, at, level); return r ? v.slice(0, r.start) + r.text + v.slice(r.end) : null; };
			check('BE-heading: a setext heading is a heading — ⌘1 turns it into ATX (the underline goes), ⌘0 leaves the text with a blank line where text follows', hp('旧式标题\n=====\n正文', 2, 1) === '# 旧式标题\n正文' && hp('旧式标题\n=====\n正文', 2, 0) === '旧式标题\n\n正文' && hp('正文\n---\n正文二', 1, 1) === '# 正文\n正文二' && hp('# 标题\n---\n正文', 4, 0) === '标题\n\n---\n正文' && hp('  # 缩进标题\n正文', 5, 2) === '  ## 缩进标题\n正文' && P.drHeadingPlan('---\n正文', 1, 1) === null, JSON.stringify([hp('旧式标题\n=====\n正文', 2, 1), hp('# 标题\n---\n正文', 4, 0), hp('  # 缩进标题\n正文', 5, 2)]));
			// P3-9: a pasted URL with an unbalanced parenthesis
			const lp = P.drLinkPlan('ab', 0, 1, 'https://e.com/a(b');
			check('BE-link: an address with an unbalanced parenthesis is wrapped in <…> so the link parses', lp.text === '[a](<https://e.com/a(b>)' && P.drLinkPlan('ab', 0, 1, 'https://e.com/a(b)c').text === '[a](https://e.com/a(b)c)', lp.text);
			// P-A5: the fence state is computed once per text
			check('BE-fence: the fence state answers per line (cached per text)', P.drInFence('```\n1. x\n```\n', 3) === true && P.drInFence('```\n1. x\n```\n', 10) === false && P.drInFence('a\n~~~\ncode\n', 8) === true);
		}
		// P-A7: clearing thousands of marks in one parent — one normalize per parent
		{
			const bigBody = ('内容 内容 内容 内容 内容 内容 内容 内容 内容 内容\n').repeat(3000);
			localStorage.setItem('dsh-doc-reader:settings', JSON.stringify({}));
			cleanSession();
			await remount('be-big');
			await openFile('/tmp/be-big.txt', bigBody);
			for (let w = 0; w < 60 && !rootEl.querySelector('pre.dr-text, article.dr-md'); w += 1) await act(async () => { await sleep(50); });
			await act(async () => { await sleep(200); });
			const search = searchInput();
			await setInput(search, '内容');
			await act(async () => { await sleep(20); });
			const c0 = Date.now();
			await fire(search, KEY('Enter'));
			const marks = rootEl.querySelectorAll('mark.dr-mark').length;
			const firstRunMs = Date.now() - c0; // the same jsdom work once: the reference cost on this machine
			const t0 = Date.now();
			await setInput(search, '别的');
			await act(async () => { await sleep(10); });
			await fire(search, KEY('Enter'));
			const ms = Date.now() - t0;
			// jsdom's own child-list operations are O(n) each (a browser's are O(1)): the same clear and re-run takes 32 ms in Chromium. The bar is relative to the
			// first run on the same machine (6x, floor 8 s): a normalize-per-mark regression is tens of times slower than the first run anywhere (25 s for 4518
			// marks before the fix), while a slow shared CI runner only shifts both timings together — a flat 8 s bar failed on GitHub Actions at 8020 ms (v2.0.0)
			check('BE-search-clear: a text chunk holding thousands of marks is cleared and re-run — one mutation per parent (it was 25 s for 4518: a normalize per mark; jsdom is slow by nature, Chromium does it in 32 ms)', marks >= 1000 && ms < Math.max(8000, 6 * firstRunMs), `${marks} marks, ${ms}ms`);
			await setInput(search, '');
			await act(async () => { await sleep(20); });
			await fire(search, KEY('Enter'));
			await act(async () => { root.render(React.createElement('div')); });
			files.delete('/tmp/be-big.txt');
		}
		// ---- text editing (UI) ----
		const unit = (i) => rootEl.querySelector(`article.dr-ww [data-ww-unit="${i}"]`);
		const smallest = (text) => [...rootEl.querySelectorAll('article.dr-ww [data-ww-unit]')].filter((el) => el.textContent.trim().startsWith(text)).sort((a, b) => a.textContent.length - b.textContent.length)[0];
		const clickUnit = async (el) => { await clickEl(el); await act(async () => { await sleep(30); }); };
		// a list with a gap in its numbers is still renumbered (through the editor: Enter on its last item)
		await scene('1. 一\n3. 三\n', true);
		await clickUnit(smallest('三'));
		area().setSelectionRange(area().value.length, area().value.length);
		await fire(area(), KEY('Enter'));
		const renumSaved = await saveNow();
		check('BE-renumber: a list with a gap in its numbers is still renumbered — counted from the list\'s own start (Enter on 三 gives 2. 三 / 3. )', renumSaved === '1. 一\n2. 三\n3. \n', JSON.stringify([renumSaved, rows(), rootEl.querySelector('.dr-status')?.textContent]));
		await leaveEdit();
		const nestedCode = '- 父\n    - 子\n        ```\n        code x\n        ```\n- 叔\n';
		await scene(nestedCode, true);
		await clickUnit(smallest('子'));
		area().setSelectionRange(0, 0);
		await fire(area(), KEY('Backspace'));
		const promotedSaved = await saveNow();
		check('BE-promote (Backspace): a nested item with a code block is promoted ONCE — the block moves with it (it used to be written twice)', promotedSaved === '- 父\n- 子\n    ```\n    code x\n    ```\n- 叔\n', JSON.stringify([promotedSaved, rows(), rootEl.querySelector('.dr-status')?.textContent, btnByTitle('panel.save')?.disabled]));
		await leaveEdit();
		await scene(nestedCode, true);
		await clickUnit(smallest('子'));
		area().setSelectionRange(0, 0);
		await fire(area(), KEY('Tab', { shiftKey: true }));
		check('BE-promote (⇧Tab): the same through Shift+Tab — the code block follows the item down a level', (await saveNow()) === '- 父\n- 子\n    ```\n    code x\n    ```\n- 叔\n', JSON.stringify(await saveNow()));
		await leaveEdit();
		await scene('> 引用一行\n正文\n', true);
		await clickUnit(smallest('> 引用一行') || unit(0));
		await fire(area(), KEY('(', { code: 'Digit9', shiftKey: true, metaKey: true }));
		check('BE-task-quote: ⌘⇧9 on a quote row keeps the quote marker (it used to flatten the quote and swallow the paragraph under it)', (await saveNow()) === '> - [ ] 引用一行\n正文\n', JSON.stringify(await saveNow()));
		await leaveEdit();
		await scene('一行\n正文\n', true);
		await clickUnit(smallest('一行'));
		await fire(area(), KEY('(', { code: 'Digit9', shiftKey: true, metaKey: true }));
		check('BE-task-para: ⌘⇧9 on a paragraph line followed by text leaves a blank line under the task (the next line used to become the item\'s continuation)', (await saveNow()) === '- [ ] 一行\n\n正文\n', JSON.stringify(await saveNow()));
		await leaveEdit();
		await scene('* * *\n正文\n', true);
		await clickUnit(smallest('* * *'));
		area().setSelectionRange(5, 5);
		await fire(area(), KEY('Enter'));
		const ruleSaved = await saveNow();
		check('BE-enter-rule: Enter at the end of "* * *" does not continue it as an item (an empty "* " used to appear); the whole block keeps its raw newline', ruleSaved == null || (!/\n\* \n/u.test(ruleSaved) && !/\n- \n/u.test(ruleSaved)), JSON.stringify(ruleSaved));
		await leaveEdit();
		await scene('a. text\n', false);
		src().setSelectionRange(3, 3);
		await fire(src(), KEY('(', { code: 'Digit9', shiftKey: true, metaKey: true }));
		await setInput(src(), '-  [x] 已完成的事项\n');
		src().setSelectionRange(4, 4);
		await fire(src(), KEY('(', { code: 'Digit9', shiftKey: true, metaKey: true }));
		check('BE-task-source: in the source editor too — "a. text" becomes a task once, and two spaces before the bracket survive the toggle', (await saveNow()) === '-  [ ] 已完成的事项\n', JSON.stringify(await saveNow()));
		await leaveEdit();
		await scene('旧式标题\n=====\n正文', false);
		src().setSelectionRange(2, 2);
		await fire(src(), KEY('1', { metaKey: true }));
		check('BE-heading-source: ⌘1 on a setext heading turns it into an ATX heading and drops the underline', (await saveNow()) === '# 旧式标题\n正文', JSON.stringify(await saveNow()));
		await leaveEdit();
		// ---- stability ----
		// P0-1: a stashed draft restored over a changed disk comes back WITH the conflict bar
		const beSave = (body) => { const disk = files.get('/tmp/qw.md')?.body; return (disk !== body.baseContent && disk !== body.content) ? respond(409, JSON.stringify({ error: 'file changed on disk — reopen it first' })) : respond(200, JSON.stringify({ ok: true })); };
		await scene('v1 line', false);
		await setInput(src(), 'v1 line\nMY EDIT');
		await openFile('/tmp/be-other.md', 'other');
		const stash1 = JSON.parse(localStorage.getItem('dsh-doc-reader:draft:/tmp/qw.md') ?? 'null');
		check('BE-stash: switching away stashes the draft WITH its baseline', stash1?.text === 'v1 line\nMY EDIT' && stash1?.base === 'v1 line' && typeof stash1?.at === 'number', JSON.stringify(stash1));
		files.set('/tmp/qw.md', { status: 200, body: 'v2 line\nWRITTEN BY THE AGENT' });
		await openFile('/tmp/qw.md');
		await enterEdit();
		check('BE-stash-conflict: the old draft comes back over the changed file WITH the conflict bar and a status that says why (a plain save would have covered the file)', src()?.value === 'v1 line\nMY EDIT' && !!rootEl.querySelector('.dr-external') && rootEl.querySelector('.dr-status')?.textContent.includes('panel.draftRestoredChanged'), JSON.stringify([src()?.value, !!rootEl.querySelector('.dr-external'), rootEl.querySelector('.dr-status')?.textContent]));
		const bePosts = [];
		saveHandler = (body) => { bePosts.push(body); return beSave(body); };
		await clickBtn(btnByTitle('panel.save'));
		await act(async () => { await sleep(80); });
		saveHandler = null;
		check('BE-stash-conflict: a save carries the STASH\'S baseline, so the Host answers 409 — merge / keep / reload is the user\'s call', bePosts.length === 1 && bePosts[0].baseContent === 'v1 line' && bePosts[0].content === 'v1 line\nMY EDIT' && src()?.value === 'v1 line\nMY EDIT', JSON.stringify(bePosts));
		await leaveEdit();
		// P0-2a: eviction from the recent list keeps the draft
		localStorage.setItem('dsh-doc-reader:settings', JSON.stringify({ mdWysiwyg: false, recentLimit: 5 }));
		cleanSession();
		await remount('be-evict');
		await openFile('/tmp/be-evict.md', 'keep me');
		await enterEdit();
		await setInput(src(), 'keep me, unsaved');
		await openFile('/tmp/be-o1.md', '1'); await openFile('/tmp/be-o2.md', '2'); await openFile('/tmp/be-o3.md', '3'); await openFile('/tmp/be-o4.md', '4'); await openFile('/tmp/be-o5.md', '5'); await openFile('/tmp/be-o6.md', '6');
		const recentNow = JSON.parse(localStorage.getItem('dsh-doc-reader:recent') ?? '[]');
		check('BE-evict: a note that fell out of recent list keeps its unsaved draft (the eviction used to delete the only copy)', recentNow.length === 5 && !recentNow.some((e) => e.path === '/tmp/be-evict.md') && JSON.parse(localStorage.getItem('dsh-doc-reader:draft:/tmp/be-evict.md') ?? 'null')?.text === 'keep me, unsaved', JSON.stringify(recentNow.map((e) => e.path)));
		await openFile('/tmp/be-evict.md');
		await enterEdit();
		check('BE-evict: … and it is restored on return', src()?.value === 'keep me, unsaved' && rootEl.querySelector('.dr-status')?.textContent.includes('panel.draftRestored'), src()?.value);
		await leaveEdit();
		// P0-2b: a failed HEAD probe neither drops the entry nor the draft; a definite 404 drops the entry and keeps the draft
		const oldFileRoute = routeHandlers.get('/file/');
		const oldConfig = routeHandlers.get('/config'); const oldList = routeHandlers.get('/list');
		routeHandlers.set('/config', async () => respond(200, JSON.stringify({ notesDir: '/tmp/be-notes' })));
		routeHandlers.set('/list', async (url) => respond(200, JSON.stringify({ path: '/tmp/be-notes', entries: [], truncated: false })));
		let head503 = true;
		routeHandlers.set('/file/', async (url, opts) => { if (opts.method === 'HEAD' && decodeURIComponent(String(url)).includes('/tmp/be-gone.md')) return respond(head503 ? 503 : 404, '{}'); return null; });
		localStorage.setItem('dsh-doc-reader:recent', JSON.stringify([{ path: '/tmp/be-gone.md', kind: 'md', at: Date.now(), checked: Date.now() - 10 * 86400000 }, { path: '/tmp/be-here.md', kind: 'md', at: Date.now() }]));
		localStorage.setItem('dsh-doc-reader:settings', JSON.stringify({ mdWysiwyg: false }));
		cleanSession();
		localStorage.setItem('dsh-doc-reader:draft:/tmp/be-gone.md', JSON.stringify({ text: 'unsaved here', base: '', at: Date.now() }));
		await remount('be-probe');
		await openFile('/tmp/be-here.md', 'here');
		const openRecents = async () => { const clock = [...rootEl.querySelectorAll('button')].find((b) => b.getAttribute('aria-label') === 'panel.recent'); await clickBtn(clock); await act(async () => { await sleep(200); }); return !!rootEl.querySelector('[data-notes-popover]'); };
		const opened503 = await openRecents();
		const after503 = JSON.parse(localStorage.getItem('dsh-doc-reader:recent') ?? '[]');
		check('BE-probe: one 503 on the recent list\'s probe keeps the entry AND its draft (any failure used to take both for dead)', opened503 && after503.some((e) => e.path === '/tmp/be-gone.md') && !!localStorage.getItem('dsh-doc-reader:draft:/tmp/be-gone.md'), JSON.stringify(after503));
		head503 = false;
		localStorage.setItem('dsh-doc-reader:recent', JSON.stringify([{ path: '/tmp/be-gone.md', kind: 'md', at: Date.now(), checked: Date.now() - 10 * 86400000 }, { path: '/tmp/be-here.md', kind: 'md', at: Date.now() }]));
		await remount('be-probe2');
		await openFile('/tmp/be-here.md', 'here');
		await openRecents();
		const after404 = JSON.parse(localStorage.getItem('dsh-doc-reader:recent') ?? '[]');
		check('BE-probe: a definite 404 drops the entry but keeps the draft — it may be the only copy of the text', !after404.some((e) => e.path === '/tmp/be-gone.md') && after404.some((e) => e.path === '/tmp/be-here.md') && !!localStorage.getItem('dsh-doc-reader:draft:/tmp/be-gone.md'), JSON.stringify(after404));
		if (oldFileRoute) routeHandlers.set('/file/', oldFileRoute); else routeHandlers.delete('/file/');
		if (oldConfig) routeHandlers.set('/config', oldConfig); else routeHandlers.delete('/config');
		if (oldList) routeHandlers.set('/list', oldList); else routeHandlers.delete('/list');
		localStorage.removeItem('dsh-doc-reader:draft:/tmp/be-gone.md');
		files.delete('/tmp/be-here.md');
		// P0-2c: a move / rename takes the records along
		if (P) {
			localStorage.setItem('dsh-doc-reader:draft:/tmp/be-tree/待整理.md', JSON.stringify({ text: '没保存的一段话', base: '', at: Date.now() }));
			localStorage.setItem('dsh-doc-reader:pos:/tmp/be-tree/待整理.md', JSON.stringify({ kind: 'markdown', top: 100 }));
			localStorage.setItem('dsh-doc-reader:draft:/tmp/be-tree/子/笔记.md', JSON.stringify({ text: '子笔记', base: '', at: Date.now() }));
			localStorage.setItem('dsh-doc-reader:draft:/tmp/be-tree/别的.md', JSON.stringify({ text: '不动', base: '', at: Date.now() }));
			localStorage.setItem('dsh-doc-reader:recent', JSON.stringify([{ path: '/tmp/be-tree/待整理.md', kind: 'md', at: Date.now() }]));
			P.migratePathKeys('/tmp/be-tree/待整理.md', '/tmp/be-tree/整理好.md');
			P.migratePathKeys('/tmp/be-tree/子', '/tmp/be-tree/新子');
			check('BE-migrate: a renamed note and a moved folder take their drafts, positions and recent entries along (only the title bar\'s rename used to)', !!localStorage.getItem('dsh-doc-reader:draft:/tmp/be-tree/整理好.md') && !localStorage.getItem('dsh-doc-reader:draft:/tmp/be-tree/待整理.md') && !!localStorage.getItem('dsh-doc-reader:pos:/tmp/be-tree/整理好.md') && !localStorage.getItem('dsh-doc-reader:pos:/tmp/be-tree/待整理.md') && !!localStorage.getItem('dsh-doc-reader:draft:/tmp/be-tree/新子/笔记.md') && !localStorage.getItem('dsh-doc-reader:draft:/tmp/be-tree/子/笔记.md') && !!localStorage.getItem('dsh-doc-reader:draft:/tmp/be-tree/别的.md') && JSON.parse(localStorage.getItem('dsh-doc-reader:recent'))[0].path === '/tmp/be-tree/整理好.md', JSON.stringify(Object.keys(localStorage).filter((k) => k.includes('be-tree'))));
			for (const k of Object.keys(localStorage)) if (k.includes('be-tree')) localStorage.removeItem(k);
		}
		// P1-1: a keystroke during a save leaves the row enabled
		{
			localStorage.setItem('dsh-doc-reader:settings', JSON.stringify({ mdWysiwyg: true, autosave: true }));
			files.set('/tmp/qw.md', { status: 200, body: 'alpha' });
			cleanSession();
			await remount('be-busy-' + Math.random());
			await typeIntoPath('/tmp/qw.md');
			await act(async () => { await sleep(80); });
			await enterEdit();
			await clickRow('alpha');
			let release = null;
			saveHandler = () => new Promise((resolve) => { release = () => resolve(respond(200, JSON.stringify({ ok: true }))); });
			await setInput(area(), 'alpha beta');
			await act(async () => { await sleep(2300); }); // the autosave fires, and hangs
			const during = { disabled: area()?.disabled, readOnly: area()?.readOnly };
			await setInput(area(), 'alpha beta gamma'); // a keystroke while the save is in flight
			await act(async () => { await sleep(30); });
			const midFlight = { disabled: area()?.disabled, exists: !!area() };
			await act(async () => { release?.(); await sleep(80); });
			saveHandler = null;
			check('BE-busy: a keystroke during a save keeps the row editable — never disabled, before or after the answer (the disabled row lost the focus in Chromium and the group cache kept it disabled)', during.disabled === false && during.readOnly === false && midFlight.disabled === false && midFlight.exists && area()?.value === 'alpha beta gamma', JSON.stringify({ during, midFlight, value: area()?.value }));
			await leaveEdit();
		}
		// P2-1: "keep mine" on a CRLF file rebases on the raw disk text — the next save goes through
		{
			files.set('/tmp/be-crlf.md', { status: 200, body: 'a\r\nB\r\nc\r\n' });
			localStorage.setItem('dsh-doc-reader:settings', JSON.stringify({ mdWysiwyg: false }));
			cleanSession();
			await remount('be-crlf');
			await openFile('/tmp/be-crlf.md');
			await enterEdit();
			await setInput(src(), 'a\r\nB2\r\nc\r\n'.replace(/\r\n/g, '\n'));
			files.set('/tmp/be-crlf.md', { status: 200, body: 'a\r\nB2 disk\r\nc\r\n' });
			const postsC = [];
			saveHandler = (body) => { postsC.push(body); return respond(409, JSON.stringify({ error: 'file changed on disk — reopen it first' })); };
			await clickBtn(btnByTitle('panel.save'));
			await act(async () => { await sleep(80); });
			const viewDiff = [...rootEl.querySelectorAll('.dr-external button')].find((b) => (b.getAttribute('aria-label') || b.textContent).includes('panel.viewDiff'));
			if (viewDiff) await clickBtn(viewDiff);
			await act(async () => { await sleep(80); });
			const keep = rootEl.querySelector('[data-doc-reader-diff-mine]');
			if (keep) await clickBtn(keep);
			await act(async () => { await sleep(80); });
			saveHandler = (body) => { postsC.push(body); return respond(200, JSON.stringify({ ok: true })); };
			await clickBtn(btnByTitle('panel.save'));
			await act(async () => { await sleep(80); });
			saveHandler = null;
			check('BE-crlf-keep: after "keep my draft" on a CRLF file the save carries the CRLF disk text and goes through (it was 409 for good)', postsC.length === 2 && postsC[1].baseContent === 'a\r\nB2 disk\r\nc\r\n' && postsC[1].content === 'a\r\nB2\r\nc\r\n' && rootEl.querySelector('.dr-status')?.textContent.includes('panel.saved'), JSON.stringify(postsC.map((p) => [p.baseContent, p.content])));
			await leaveEdit();
		}
		// P2-2: a save the Host never answers gives up and frees the editor
		{
			files.set('/tmp/qw.md', { status: 200, body: 'x' });
			localStorage.setItem('dsh-doc-reader:settings', JSON.stringify({ mdWysiwyg: false }));
			cleanSession();
			await remount('be-hang');
			await openFile('/tmp/qw.md');
			await enterEdit();
			if (P) P.DR_SAVE_TIMEOUT_MS.value = 80;
			const saveRouteBefore = routeHandlers.get('/save'); let hangSignal = null;
			routeHandlers.set('/save', async (url, opts) => { if (opts.method !== 'POST') return null; hangSignal = opts.signal ?? null; return new Promise((_, reject) => { opts.signal?.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' }))); }); }); // the mock honours the signal as a real fetch would
			await setInput(src(), 'x y');
			await clickBtn(btnByTitle('panel.save'));
			await act(async () => { await sleep(300); });
			const after = { save: btnByTitle('panel.save')?.disabled, status: rootEl.querySelector('.dr-status')?.textContent, value: src()?.value, hangSignal: !!hangSignal, timeout: P?.DR_SAVE_TIMEOUT_MS.value };
			routeHandlers.set('/save', saveRouteBefore);
			if (P) P.DR_SAVE_TIMEOUT_MS.value = 20000;
			check('BE-timeout: a save that is never answered gives up after the timeout, says so, and leaves the editor free with the draft (it stayed busy for good)', after.save === false && after.status.includes('panel.saveTimeout') && after.value === 'x y', JSON.stringify(after));
			await leaveEdit();
		}
		// P3-1: the restored session's edit flag does not leak into the next document when that one cannot be opened
		{
			localStorage.setItem('dsh-doc-reader:settings', JSON.stringify({ mdWysiwyg: false }));
			localStorage.setItem('dsh-doc-reader:session', JSON.stringify({ path: '/tmp/be-missing.md', editing: true }));
			await remount('be-leak');
			await act(async () => { await sleep(120); });
			await openFile('/tmp/be-next.md', 'next');
			check('BE-flag: when the session\'s document cannot be opened, the next one opens in READING mode (the armed edit flag used to leak into it)', !src() && !!rootEl.querySelector('article.dr-md'), JSON.stringify([!!src(), !!rootEl.querySelector('article.dr-md')]));
			cleanSession();
		}
		// P3-4: a recent limit that is not a number reads as the default
		{
			localStorage.setItem('dsh-doc-reader:settings', JSON.stringify({ mdWysiwyg: false, recentLimit: 'abc' }));
			cleanSession();
			await remount('be-limit');
			await openFile('/tmp/be-limit.md', 'x');
			const list = JSON.parse(localStorage.getItem('dsh-doc-reader:recent') ?? '[]');
			check('BE-limit: a stored recent limit of "abc" is the default — the list is not emptied by every open, the newest entry is there', list.length > 1 && list.length <= 20 && list[0].path === '/tmp/be-limit.md', JSON.stringify(list.map((e) => e.path)));
		}
		// P3-2: a template with a BOM and CRLF is inserted as clean LF text
		{
			const root0 = '/tmp/benotes';
			localStorage.setItem('dsh-doc-reader:notes-root', JSON.stringify(root0));
			routeHandlers.set('/config', async () => respond(200, JSON.stringify({ notesDir: root0 })));
			routeHandlers.set('/list', async (url) => { const p = decodeURIComponent(url.split('path=')[1] ?? ''); return respond(200, JSON.stringify({ path: p, entries: [{ name: '周报.md', path: `${p}/周报.md`, directory: false }] })); });
			files.set(`${root0}/模板/周报.md`, { status: 200, body: '\uFEFF## 周报\r\n- 进展\r\n- 计划\r\n' });
			await scene('今天\n', false);
			localStorage.setItem('dsh-doc-reader:settings', JSON.stringify({ mdWysiwyg: false, templateDir: '模板' }));
			src().setSelectionRange(3, 3);
			await clickBtn(rootEl.querySelector('[data-doc-reader-insert]'));
			await act(async () => { await sleep(20); });
			await clickBtn(rootEl.querySelector('[data-doc-reader-insert-item="template"]'));
			await act(async () => { await sleep(60); });
			await clickBtn(rootEl.querySelector('[data-doc-reader-template-item]'));
			await act(async () => { await sleep(60); });
			const savedTpl = await saveNow();
			check('BE-template: a template with a BOM and CRLF is inserted decoded and LF (the raw body carried the BOM and \\r\\r\\n into the note)', typeof savedTpl === 'string' && !savedTpl.includes('\uFEFF') && !savedTpl.includes('\r') && savedTpl.includes('## 周报\n- 进展\n- 计划'), JSON.stringify(savedTpl));
			routeHandlers.delete('/config'); routeHandlers.delete('/list');
			await leaveEdit();
		}
		localStorage.removeItem('dsh-doc-reader:settings');
		for (const p of ['/tmp/be-other.md', '/tmp/be-evict.md', '/tmp/be-o1.md', '/tmp/be-o2.md', '/tmp/be-o3.md', '/tmp/be-o4.md', '/tmp/be-o5.md', '/tmp/be-o6.md', '/tmp/be-crlf.md', '/tmp/be-next.md', '/tmp/be-limit.md']) files.delete(p);
		for (const k of Object.keys(localStorage)) if (k.startsWith('dsh-doc-reader:draft:')) localStorage.removeItem(k);
	}

	// ---------- scene cleanup ----------
	routeHandlers.delete('/save');
	for (const p of ['/tmp/qw.md', '/tmp/qw-other.md', '/tmp/qw-fm.md', '/tmp/qw-fn.md', '/tmp/qw-hl.md', '/tmp/qw-hr.md']) files.delete(p);
	await act(async () => { root.render(React.createElement('div')); });
	if (settingsBefore === null) localStorage.removeItem('dsh-doc-reader:settings'); else localStorage.setItem('dsh-doc-reader:settings', settingsBefore);
	localStorage.removeItem('dsh-doc-reader:session');
	for (const k of Object.keys(localStorage)) if (k.startsWith('dsh-doc-reader:draft:')) localStorage.removeItem(k);
}

check('react: no duplicate-key warnings in the whole suite', dupKeyWarnings.length === 0, `${dupKeyWarnings.length} warnings: ${JSON.stringify([...new Set(dupKeyWarnings)])}`);

const fails = results.filter((x) => !x.ok);
console.log(fails.length === 0 ? `\nCLIENT TESTS: ${results.length} ALL PASS` : `\nCLIENT TESTS: ${fails.length}/${results.length} FAILED`);
process.exit(fails.length === 0 ? 0 : 1);
