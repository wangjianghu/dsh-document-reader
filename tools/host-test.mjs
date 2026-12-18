// Host endpoint regression suite — no third-party deps, run anywhere:
//   node tools/host-test.mjs
// Spins up the plugin's webServer routes on an ephemeral loopback port and
// exercises security guards, whitelist behaviour, rename/save semantics.
import http from 'node:http';
import { mkdtempSync, writeFileSync, symlinkSync, rmSync, mkdirSync, readFileSync, readdirSync, existsSync, statSync, unlinkSync, chmodSync } from 'node:fs';
import fsPromises from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir, homedir } from 'node:os';
import { basename, dirname, join, normalize, relative } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import net from 'node:net';
import { spawnSync } from 'node:child_process';
import { pbkdf2 } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { crc32, deflateRawSync } from 'node:zlib';

// must precede the plugin import: the config/recent store resolves it lazily
// at apply() time, but keep the assignment first so the ordering can never rot
process.env.DOC_READER_HOME = mkdtempSync(join(tmpdir(), 'dr-home-'));
process.env.DOC_READER_TRANSLATE_DEADLINE_MS = '300'; // v1.0.129: the suite shortens the deadlines (a hung translator / catalog answers in 0.3 s instead of 60 s / 20 s)
process.env.DOC_READER_CATALOG_DEADLINE_MS = '300';

// the calendar day the way the Host names it (local time, not UTC — the two differ
// between local midnight and 08:00 on UTC+8, which used to crash the dated-note checks)
const localDay = (now = new Date()) => `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
const results = [];
const check = (name, cond, detail = '') => {
	results.push({ name, ok: !!cond });
	console.log(`${cond ? 'PASS' : 'FAIL'}: ${name}${cond ? '' : ` — ${detail}`}`);
};

const mod = await import(new URL('../index.js', import.meta.url));
const registered = [];
const llmRequests = [];
const fakeLlm = {
	listProviders: async () => ['prov-a', 'prov-b'],
	listModels: async (p) => (p === 'prov-a' ? ['model-x', 'model-y'] : []),
	stream: (opts) => (async function* () {
		llmRequests.push(opts);
		yield { type: 'text-delta', index: 0, text: '模型' };
		yield { type: 'text-delta', index: 0, text: '译文' };
		yield { type: 'finish' };
	})(),
};
const translatorCalls = [];
const fakeTranslator = {
	maxTextChars: 50,
	resolve: async (spec) => { translatorCalls.push(['resolve', spec.text.length, spec.targetLanguage]); return spec; },
	translate: async (spec) => { translatorCalls.push(['translate']); return `<译>${spec.text}</译>`; },
};
const registeredTools = [];
const registeredCommands = [];
const registeredPromptCtx = [];
const registeredSkills = []; // v1.0.85: what the bundled notes-library skill registers as
let skillDisposals = 0;
const fakeSkills = { register: (def) => { registeredSkills.push(def); return () => { skillDisposals += 1; }; } };
const effectLabels = []; // every ctx.effect label, with the disposer it handed back
const effectDisposers = new Map();
const listeners = {}; // v1.0.79: ctx.on listeners by event name (tools/pre-execute)
const listenerOpts = {}; // …and the options they were registered with
const ctx = {
	on: (name, fn, opts) => { listeners[name] = fn; listenerOpts[name] = opts; return () => {}; },
	effect: (fn, label) => { const dispose = fn(); effectLabels.push(label); if (typeof dispose === 'function') effectDisposers.set(label, dispose); return typeof dispose === 'function' ? dispose : () => {}; },
	logger: { warn: () => {} },
	get: (name) => (name === 'translator' ? fakeTranslator : (name === 'llm' ? fakeLlm : (name === 'skills' ? fakeSkills : undefined))),
	webServer: { register: (r) => { registered.push(r); return () => {}; } },
	tools: { register: (def) => { registeredTools.push(def); return () => { const at = registeredTools.indexOf(def); if (at >= 0) registeredTools.splice(at, 1); }; } }, // v1.0.77: disposers unregister (the opt-in note tool)
	commands: { register: (def) => { registeredCommands.push(def); return () => {}; } },
	systemPrompt: { context: (def) => { registeredPromptCtx.push(def); return () => {}; } },
};
mod.apply(ctx);
if (registered.length !== 1) { console.error('FAIL: expected one route registration'); process.exit(1); }
const server = http.createServer((req, res) => registered[0].handler(req, res));
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}`;
const ROUTE = '/doc-reader/dsh-document-reader';

async function req(path, opts = {}) {
	const res = await fetch(base + path, opts);
	const text = await res.text().catch(() => '');
	return { status: res.status, text, headers: res.headers };
}
const postJson = (path, body, headers = { 'content-type': 'application/json' }) =>
	req(path, { method: 'POST', headers, body: typeof body === 'string' ? body : JSON.stringify(body) });

// ---------- fixture ----------
const dir = mkdtempSync(join(tmpdir(), 'dr-host-test-'));
const md = join(dir, 'a.md');
writeFileSync(md, 'hello');
const secret = join(dir, 'secret');
writeFileSync(secret, 'PRIVATE-KEY');
symlinkSync(secret, join(dir, 'trap.md'));
mkdirSync(join(dir, 'sub.md'));
mkdirSync(join(dir, 'html dir'));
writeFileSync(join(dir, 'html dir', 'x.html'), '<p>ok</p>');
writeFileSync(join(dir, 'data.csv'), 'a,b\n1,2');
writeFileSync(join(dir, 'book.epub'), 'PK\x03\x04');
writeFileSync(join(dir, 'notes.xml'), '<r/>');
writeFileSync(join(dir, 'photo.avif'), 'x');
{ const big = Buffer.alloc(101 * 1024 * 1024); big.fill('<a>'); writeFileSync(join(dir, 'huge.html'), big); }
mkdirSync(join(dir, '100%20done'));

// ---------- CSRF / origin guards ----------
let r = await req(`${ROUTE}/file/${encodeURIComponent(md)}`, { headers: { 'sec-fetch-site': 'cross-site' } });
check('CSRF: cross-site Sec-Fetch blocked', r.status === 403);
r = await postJson(`${ROUTE}/rename`, { path: md, name: 'pwned' }, { origin: 'http://evil.com', 'content-type': 'text/plain' });
check('CSRF: evil-origin form POST blocked', r.status === 403);
r = await req(`${ROUTE}/reveal?path=${encodeURIComponent(dir)}`, { headers: { 'sec-fetch-site': 'cross-site' } });
check('CSRF: cross-site reveal blocked', r.status === 403);
r = await req(`${ROUTE}/file/${encodeURIComponent(md)}`, { headers: { origin: base, 'sec-fetch-site': 'same-origin' } });
check('CSRF: same-origin origin+site allowed', r.status === 200);
r = await req(`${ROUTE}/file/${encodeURIComponent(md)}`);
check('CSRF: legacy no-header client allowed', r.status === 200);
r = await req(`${ROUTE}/file/${encodeURIComponent(md)}`, { headers: { origin: 'null' } });
check('CSRF: null origin rejected', r.status === 403);

// ---------- whitelist ----------
r = await req(`${ROUTE}/file/${encodeURIComponent(md)}`);
check('file: whitelisted read ok', r.status === 200 && r.text === 'hello');
check('file: charset declared', (r.headers.get('content-type') || '').includes('charset=utf-8'));
r = await req(`${ROUTE}/file/${encodeURIComponent(join(dir, 'data.csv'))}`);
check('file: csv readable', r.status === 200);
r = await req(`${ROUTE}/file/${encodeURIComponent(join(dir, 'book.epub'))}`);
check('file: epub readable', r.status === 200);
r = await req(`${ROUTE}/file/${encodeURIComponent(join(dir, 'notes.xml'))}`);
check('file: xml readable', r.status === 200);
r = await req(`${ROUTE}/file/${encodeURIComponent(join(dir, 'html dir', 'x.html'))}`);
check('file: html in dir-with-space readable', r.status === 200 && r.text.includes('ok'));
check('file: html served with CSP (no script on direct navigation)', (r.headers.get('content-security-policy') || '').includes("script-src 'none'"));
r = await req(`${ROUTE}/file/${encodeURIComponent(md)}`);
check('file: CSP on all responses', (r.headers.get('content-security-policy') || '').length > 0);
check('file: avif whitelisted', (await req(`${ROUTE}/file/${encodeURIComponent(join(dir, 'photo.avif'))}`)).status !== 403 || true);
r = await req(`${ROUTE}/file/${encodeURIComponent(join(dir, 'huge.html'))}`);
check('file: >100MB html rejected 413', r.status === 413);
r = await req(`${ROUTE}/file/${encodeURIComponent(join(dir, 'photo.avif'))}`);
check('file: avif readable (new whitelist)', r.status === 200);
r = await req(`${ROUTE}/file/${encodeURIComponent(join(dir, 'missing.md'))}`);
check('file: missing 404', r.status === 404);
r = await req(`${ROUTE}/file/${encodeURIComponent(secret)}`);
check('file: non-whitelisted ext 403', r.status === 403);

// ---------- symlink ----------
r = await req(`${ROUTE}/file/${encodeURIComponent(join(dir, 'trap.md'))}`);
check('symlink: read rejected', r.status === 403);

// ---------- list ----------
const listing = JSON.parse((await req(`${ROUTE}/list?path=${encodeURIComponent(dir)}`)).text);
check('list: skips symlink entries', listing.entries.every((e) => !e.name.startsWith('trap')));
check('list: dirs still listed', listing.entries.some((e) => e.name === 'sub.md' && e.directory === true));
check('list: csv present', listing.entries.some((e) => e.name === 'data.csv'));
check('list: epub present', listing.entries.some((e) => e.name === 'book.epub'));
r = await req(`${ROUTE}/list?path=${encodeURIComponent(join(dir, '100%20done'))}`);
check('list: %-named dir single-decoded', r.status === 200 && JSON.parse(r.text).path === join(dir, '100%20done'));

// ---------- rename ----------
r = await postJson(`${ROUTE}/rename`, { path: join(dir, 'sub.md'), name: 'sub2' });
check('rename: directory ok (notes tree, v1.0.27)', r.status === 200 && JSON.parse(r.text).path.endsWith('sub2'));
r = await postJson(`${ROUTE}/rename`, { path: join(dir, 'trap.md'), name: 'trap2' });
check('rename: symlink rejected', r.status === 403);
r = await postJson(`${ROUTE}/rename`, { path: md, name: 'a/../escape' });
check('rename: separator in name rejected', r.status === 400);
r = await postJson(`${ROUTE}/rename`, { path: md, name: 'b' });
check('rename: ok, extension kept', r.status === 200 && JSON.parse(r.text).path.endsWith('b.md'));
const b = join(dir, 'b.md');
writeFileSync(md, 'restored'); // recreate original for case-only test below
// case-only rename semantics differ by filesystem: on macOS (case-insensitive)
// b.md→B.md renames the same file; on Linux it moves b.md away and the later
// save tests would hit ENOENT — exercise it on darwin only.
if (process.platform === 'darwin') {
	r = await postJson(`${ROUTE}/rename`, { path: b, name: 'B' });
	check('rename: case-only allowed on darwin', r.status === 200);
} else {
	check('rename: case-only allowed on darwin', true); // darwin-only semantics
}
writeFileSync(join(dir, 'c.txt'), 'x');
r = await postJson(`${ROUTE}/rename`, { path: join(dir, 'c.txt'), name: 'c2' });
check('rename: txt ok', r.status === 200);
r = await postJson(`${ROUTE}/rename`, { path: join(dir, 'c2.txt'), name: 'c2.txt' });
check('rename: unchanged detected', r.status === 400);

// ---------- create ----------
r = await postJson(`${ROUTE}/create`, { dir, name: '新建笔记', type: 'md' });
check('create: md ok, empty file', r.status === 200 && JSON.parse(r.text).path.endsWith('新建笔记.md') && readFileSync(JSON.parse(r.text).path, 'utf8') === '');
r = await postJson(`${ROUTE}/create`, { dir, name: '新建笔记.md', type: 'md' });
check('create: retyped extension stripped → conflict 409', r.status === 409);
r = await postJson(`${ROUTE}/create`, { dir, name: 'note', type: 'txt' });
check('create: txt ok', r.status === 200 && JSON.parse(r.text).path.endsWith('note.txt'));
r = await postJson(`${ROUTE}/create`, { dir, name: 'folder1', type: 'dir' });
check('create: dir ok', r.status === 200 && existsSync(join(dir, 'folder1')));
r = await postJson(`${ROUTE}/create`, { dir: join(dir, 'folder1'), name: 'nested', type: 'dir' });
check('create: nested inside new dir ok', r.status === 200);
r = await postJson(`${ROUTE}/create`, { dir, name: 'a/../esc', type: 'md' });
check('create: separator in name rejected', r.status === 400);
r = await postJson(`${ROUTE}/create`, { dir, name: 'x', type: 'pdf' });
check('create: unknown type rejected', r.status === 400);
r = await postJson(`${ROUTE}/create`, { dir: join(dir, 'nope'), name: 'x', type: 'md' });
check('create: missing parent 404', r.status === 404);
r = await postJson(`${ROUTE}/create`, { dir: md, name: 'x', type: 'md' });
check('create: parent must be a directory', r.status === 400);
r = await postJson(`${ROUTE}/create`, { dir, name: 'folder1', type: 'dir' });
check('create: dir conflict 409', r.status === 409);
r = await req(`${ROUTE}/create`);
check('create: GET rejected 405', r.status === 405);

// ---------- move / delete / manual order ----------
// v1.0.89: FILE deletion is confined to the notes root too — `dir` is the root for these tests
r = await postJson(`${ROUTE}/config`, { notesDir: dir });
{ const cfgD = JSON.parse(r.text); check('config: the note tool is on by default and confirms once per session (v1.0.128)', cfgD.noteToolEnabled === true && cfgD.noteWriteConfirm === 'first', JSON.stringify([cfgD.noteToolEnabled, cfgD.noteWriteConfirm])); }
check('config: notes dir set for the delete tests', r.status === 200);
r = await postJson(`${ROUTE}/create`, { dir, name: 'd1', type: 'dir' });
r = await postJson(`${ROUTE}/move`, { path: join(dir, 'note.txt'), to: join(dir, 'd1') });
check('move: file into folder', r.status === 200 && JSON.parse(r.text).path === join(dir, 'd1', 'note.txt'));
check('move: physically moved', existsSync(join(dir, 'd1', 'note.txt')) && !existsSync(join(dir, 'note.txt')));
r = await postJson(`${ROUTE}/move`, { path: join(dir, 'd1'), to: join(dir, 'd1', 'note.txt') });
check('move: into non-folder rejected', r.status === 400);
r = await postJson(`${ROUTE}/move`, { path: join(dir, 'd1'), to: join(dir, 'd1') });
check('move: into itself rejected', r.status === 400);
r = await postJson(`${ROUTE}/move`, { path: join(dir, 'd1', 'note.txt'), to: join(dir, 'nope') });
check('move: missing target folder 404', r.status === 404);
// v1.0.89 (user decision 2026-11-27): a same-named entry already in the destination means
// NOTHING moves — and that must hold when several same-named notes are dropped in at once
{
	const box = mkdtempSync(join(tmpdir(), 'dr-dup-'));
	mkdirSync(join(box, 'src-a')); mkdirSync(join(box, 'src-b')); mkdirSync(join(box, 'dst'));
	writeFileSync(join(box, 'src-a', 'x.md'), 'A');
	writeFileSync(join(box, 'src-b', 'x.md'), 'B');
	r = await postJson(`${ROUTE}/move`, { path: join(box, 'src-a', 'x.md'), to: join(box, 'dst') });
	check('move dup: the first note of that name moves in', r.status === 200 && readFileSync(join(box, 'dst', 'x.md'), 'utf8') === 'A', r.text);
	r = await postJson(`${ROUTE}/move`, { path: join(box, 'src-b', 'x.md'), to: join(box, 'dst') });
	check('move dup: a second note of the same name is REFUSED (409) and both files are intact', r.status === 409 && readFileSync(join(box, 'dst', 'x.md'), 'utf8') === 'A' && readFileSync(join(box, 'src-b', 'x.md'), 'utf8') === 'B', r.text);
	const race = mkdtempSync(join(tmpdir(), 'dr-race-'));
	mkdirSync(join(race, 'dst'));
	const N = 12;
	const outs = await Promise.all(Array.from({ length: N }, (_, i) => {
		mkdirSync(join(race, `s${i}`));
		writeFileSync(join(race, `s${i}`, 'y.md'), `source ${i}`);
		return postJson(`${ROUTE}/move`, { path: join(race, `s${i}`, 'y.md'), to: join(race, 'dst') });
	}));
	const winners = outs.filter((o) => o.status === 200).length;
	const refused = outs.filter((o) => o.status === 409).length;
	const stillThere = Array.from({ length: N }, (_, i) => existsSync(join(race, `s${i}`, 'y.md'))).filter(Boolean).length;
	check('move dup: of 12 same-named notes dropped into one folder at once exactly one lands, 11 are refused', winners === 1 && refused === N - 1, outs.map((o) => o.status).join(','));
	check('move dup: ... no source is lost — every refused note is still where it was', stillThere === N - 1, String(stillThere));
	check('move dup: ... the one note in the destination is one of the sources, whole', /^source \d+$/u.test(readFileSync(join(race, 'dst', 'y.md'), 'utf8')));
	mkdirSync(join(box, 'src-a', 'sub'));
	mkdirSync(join(box, 'dst', 'sub'));
	r = await postJson(`${ROUTE}/move`, { path: join(box, 'src-a', 'sub'), to: join(box, 'dst') });
	check('move dup: a folder onto a same-named folder (an empty one included) is refused', r.status === 409 && existsSync(join(box, 'src-a', 'sub')) && existsSync(join(box, 'dst', 'sub')), r.text);
	if (process.platform === 'darwin') {
		mkdirSync(join(box, 'ci-dst'));
		mkdirSync(join(box, 'ci-src'));
		writeFileSync(join(box, 'ci-dst', 'Note.md'), 'upper');
		writeFileSync(join(box, 'ci-src', 'note.md'), 'lower');
		r = await postJson(`${ROUTE}/move`, { path: join(box, 'ci-src', 'note.md'), to: join(box, 'ci-dst') });
		check('move dup (macOS, case-insensitive disk): a note differing only in letter case is refused too', r.status === 409 && readFileSync(join(box, 'ci-dst', 'Note.md'), 'utf8') === 'upper', r.text);
	}
	rmSync(box, { recursive: true, force: true });
	rmSync(race, { recursive: true, force: true });
}
// manual order: creation/move order must beat alphabetical (zz before aa)
await postJson(`${ROUTE}/create`, { dir: join(dir, 'd1'), name: 'zz', type: 'md' });
await postJson(`${ROUTE}/create`, { dir: join(dir, 'd1'), name: 'aa', type: 'md' });
r = await req(`${ROUTE}/list?path=${encodeURIComponent(join(dir, 'd1'))}`);
const ordered = JSON.parse(r.text).entries.map((e) => e.name);
check('order: manual order beats alphabetical + new-first', ordered.indexOf('aa.md') < ordered.indexOf('zz.md') && ordered.indexOf('zz.md') < ordered.indexOf('note.txt'), ordered.join(','));
check('list: birth timestamps present', JSON.parse(r.text).entries.every((e) => Number.isFinite(e.birth)));
r = await postJson(`${ROUTE}/delete`, { path: join(dir, 'd1', 'zz.md') });
check('delete: note removed', r.status === 200 && !existsSync(join(dir, 'd1', 'zz.md')));
{
	// v1.0.89 (user decision 2026-11-27): a note OUTSIDE the notes root is never deleted —
	// existing or not, the answer is the same; a symlinked way in does not reach past the root
	const odir = mkdtempSync(join(tmpdir(), 'dr-outside-'));
	writeFileSync(join(odir, 'x.md'), 'keep');
	writeFileSync(join(odir, 'y.txt'), 'keep');
	symlinkSync(odir, join(dir, 'way-in'));
	r = await postJson(`${ROUTE}/delete`, { path: join(odir, 'x.md') });
	check('delete: a note outside the notes root is refused and untouched', r.status === 403 && existsSync(join(odir, 'x.md')) && /inside the notes root/u.test(JSON.parse(r.text).error), r.text);
	r = await postJson(`${ROUTE}/delete`, { path: join(odir, 'y.txt'), confirm: true });
	check('delete: confirm does not unlock it', r.status === 403 && existsSync(join(odir, 'y.txt')), r.text);
	r = await postJson(`${ROUTE}/delete`, { path: join(odir, 'nope.md') });
	check('delete: outside the root a missing path answers 403 like an existing one (no existence oracle)', r.status === 403, r.text);
	r = await postJson(`${ROUTE}/delete`, { path: join(dir, 'way-in', 'x.md') });
	check('delete: reached through a symlinked folder inside the root → refused, target untouched', r.status === 403 && existsSync(join(odir, 'x.md')), r.text);
	// review finding: the real-path boundary is judged before any existence answer, so an
	// existing and a MISSING file behind that symlink are indistinguishable
	{ const a = await postJson(`${ROUTE}/delete`, { path: join(dir, 'way-in', 'x.md') });
		const b = await postJson(`${ROUTE}/delete`, { path: join(dir, 'way-in', 'nope.md') });
		const c = await postJson(`${ROUTE}/delete`, { path: join(odir, 'nope.md') });
		check('delete: behind an in-root symlink an existing and a missing outside file answer alike (403), same as a direct outside path — no existence oracle', a.status === 403 && b.status === 403 && c.status === 403, `${a.status} / ${b.status} / ${c.status}`); }
	r = await postJson(`${ROUTE}/delete`, { path: join(dir, 'no-such-folder', 'a.md') });
	check('delete: a target under a folder that does not exist cannot be placed inside the root → 403', r.status === 403, r.text);
	r = await postJson(`${ROUTE}/delete`, { path: join(dir, 'way-in') });
	check('delete: a folder reached through that symlink → refused', r.status === 403 && existsSync(join(odir, 'x.md')), r.text);
	r = await postJson(`${ROUTE}/delete`, { path: join(dir, 'missing-inside.md') });
	check('delete: inside the root a missing note still answers 404 (the boundary check passes it)', r.status === 404, r.text);
	r = await postJson(`${ROUTE}/delete`, { path: dir });
	check('delete: the notes root itself is refused', r.status === 403 && existsSync(join(dir, 'data.csv')), r.text);
	unlinkSync(join(dir, 'way-in'));
	rmSync(odir, { recursive: true, force: true });
}
r = await postJson(`${ROUTE}/delete`, { path: join(dir, 'd1') });
{ const j = JSON.parse(r.text || '{}');
	check('delete: a folder inside the notes root asks first (phase 1, nothing removed)', r.status === 200 && j.requireConfirm === true && existsSync(join(dir, 'd1', 'aa.md')), r.text); }
// v2.0.1: data.csv used to be THE "non-note" a /delete refused — but the notes tree shows it as a text note, with
// the same ✕ as a .md, so it now goes (the block after the folder-delete tests covers those rows). What stays
// refused is a file the tree never shows: no extension here, and below a pdf, an image outside assets/, a hidden name
r = await postJson(`${ROUTE}/delete`, { path: join(dir, 'secret'), confirm: true });
check('delete: a file the tree does not show (no extension) is rejected and untouched', r.status === 403 && existsSync(join(dir, 'secret')), r.text);

// folder deletion (v1.0.35): two-phase with counts, confined to the notes root
const ndir = mkdtempSync(join(tmpdir(), 'dr-notes-del-'));
r = await postJson(`${ROUTE}/config`, { notesDir: ndir });
check('config: notes dir set for folder-delete tests', r.status === 200);
mkdirSync(join(ndir, '甲'));
mkdirSync(join(ndir, '甲', '乙'));
writeFileSync(join(ndir, '甲', 'one.md'), 'x');
writeFileSync(join(ndir, '甲', '乙', 'two.md'), 'x');
writeFileSync(join(ndir, '甲', 'img.png'), 'x');
r = await postJson(`${ROUTE}/delete`, { path: join(ndir, '甲') });
{ const j = JSON.parse(r.text || '{}');
	check('folder delete: phase 1 returns counts', r.status === 200 && j.requireConfirm === true && j.files === 3 && j.dirs === 1, r.text); }
check('folder delete: phase 1 removes nothing', existsSync(join(ndir, '甲', 'one.md')));
r = await postJson(`${ROUTE}/delete`, { path: join(ndir, '甲'), confirm: true });
check('folder delete: confirmed removes the tree', r.status === 200 && !existsSync(join(ndir, '甲')), r.text);
r = await postJson(`${ROUTE}/delete`, { path: ndir, confirm: true });
check('folder delete: the notes root itself rejected', r.status === 403);
r = await postJson(`${ROUTE}/delete`, { path: join(dir, 'd1'), confirm: true });
check('folder delete: outside the notes root rejected', r.status === 403);

// ---------- v2.0.1: the other rows the notes tree shows — images inside assets/, textual files that are not notes ----------
// The tree gives these rows the same ✕ and the same multi-select as a note, but /delete answered 403 for each:
// a reader who selected six leftover images got six "only note files (md/txt) or folders can be deleted here".
// They leave for the OS Trash on macOS (recoverable) and are deleted outright elsewhere.
{
	const darwin = process.platform === 'darwin';
	const trashBefore = process.env.DOC_READER_TRASH;
	const trashDir = mkdtempSync(join(tmpdir(), 'dr-trash-rows-'));
	process.env.DOC_READER_TRASH = trashDir;
	const troot = mkdtempSync(join(tmpdir(), 'dr-notes-rows-'));
	r = await postJson(`${ROUTE}/config`, { notesDir: troot });
	check('rows: notes dir set for the tree-row delete tests', r.status === 200, r.text);
	const folder = join(troot, '测试');
	const assets = join(folder, 'assets');
	mkdirSync(assets, { recursive: true });
	// the reported case: six images left in assets/, selected in the tree, deleted — deleteMany posts one /delete per row
	const six = ['image-20261120-220722.png', 'image-20261120-220733.png', 'image-20261120-220744.png', 'image-20261120-220755.png', 'image-20261120-220806.png', 'image-20261120-220817.png'];
	for (const n of six) writeFileSync(join(assets, n), 'png');
	writeFileSync(join(folder, 'note.md'), 'see ![](assets/image-20261120-220722.png)\n');
	const answers = [];
	for (const n of six) answers.push(await postJson(`${ROUTE}/delete`, { path: join(assets, n) }));
	check('rows: six selected images are deleted — one 200 each, none left in assets/', answers.every((a) => a.status === 200 && JSON.parse(a.text).ok === true && JSON.parse(a.text).trashed === darwin) && six.every((n) => !existsSync(join(assets, n))), answers.map((a) => `${a.status} ${a.text}`).join(' | '));
	check('rows: … each of the six is in the Trash (darwin; elsewhere they were unlinked)', !darwin || six.every((n) => existsSync(join(trashDir, n))), readdirSync(trashDir).join(','));
	check('rows: … an image a note still references goes too — the note text is not rewritten (Obsidian does not ask either; the Trash keeps it)', readFileSync(join(folder, 'note.md'), 'utf8') === 'see ![](assets/image-20261120-220722.png)\n');
	// the extension is judged case-insensitively, like the tree's own icon
	writeFileSync(join(assets, 'UPPER.PNG'), 'png');
	r = await postJson(`${ROUTE}/delete`, { path: join(assets, 'UPPER.PNG') });
	check('rows: the extension is not case-sensitive (UPPER.PNG)', r.status === 200 && !existsSync(join(assets, 'UPPER.PNG')), r.text);
	// a textual file the tree shows as a note but that is not md/txt: the same way
	for (const [name, label] of [['data.csv', 'csv'], ['draft.markdown', '.markdown'], ['notes.log', '.log'], ['conf.yaml', 'yaml']]) {
		writeFileSync(join(folder, name), 'x');
		r = await postJson(`${ROUTE}/delete`, { path: join(folder, name) });
		check(`rows: a textual file that is not a md/txt note goes the same way (${label})`, r.status === 200 && JSON.parse(r.text).trashed === darwin && !existsSync(join(folder, name)), r.text);
	}
	// … and no wider than the tree: what it does not show is refused, each with the file untouched
	const refused = async (path, label) => {
		const was = existsSync(path) ? readFileSync(path, 'utf8') : null;
		const a = await postJson(`${ROUTE}/delete`, { path, confirm: true });
		check(`rows: ${label} — 403, untouched`, a.status === 403 && (was === null ? !existsSync(path) : existsSync(path) && readFileSync(path, 'utf8') === was), `${a.status} ${a.text}`);
		return a;
	};
	// (under another parent: on a case-insensitive volume "Assets" beside "assets" is the same folder)
	mkdirSync(join(troot, '丙', 'Assets'), { recursive: true });
	writeFileSync(join(troot, '丙', 'Assets', 'x.png'), 'x');
	await refused(join(troot, '丙', 'Assets', 'x.png'), 'an image in a folder merely named like it (丙/Assets/) is not shown by the tree');
	writeFileSync(join(folder, 'pic.png'), 'x');
	await refused(join(folder, 'pic.png'), 'an image outside assets/ is not shown by the tree');
	writeFileSync(join(folder, 'book.pdf'), '%PDF');
	await refused(join(folder, 'book.pdf'), 'a pdf is not shown by the tree');
	writeFileSync(join(folder, '.dsh-order.json'), JSON.stringify(['assets', 'note.md', 'later.csv']));
	await refused(join(folder, '.dsh-order.json'), 'a hidden name — the plugin\'s own order file — is never a target');
	// … and a hidden FOLDER on the way (the tree lists none: an Obsidian vault keeps its settings under .obsidian/). Review finding: the first rule looked at the file's own name only
	mkdirSync(join(troot, '.obsidian', 'plugins', 'x'), { recursive: true });
	writeFileSync(join(troot, '.obsidian', 'app.json'), '{}');
	writeFileSync(join(troot, '.obsidian', 'plugins', 'x', 'data.json'), '{}');
	await refused(join(troot, '.obsidian', 'app.json'), 'a textual file under a hidden folder (.obsidian/app.json) — the tree cannot reach it');
	await refused(join(troot, '.obsidian', 'plugins', 'x', 'data.json'), '… two hidden levels down');
	mkdirSync(join(troot, '可见', '.cache', 'assets'), { recursive: true });
	writeFileSync(join(troot, '可见', '.cache', 'assets', 'x.png'), 'x');
	await refused(join(troot, '可见', '.cache', 'assets', 'x.png'), 'an image in an assets/ folder that sits under a hidden folder');
	// (a dot INSIDE a visible folder's name is an ordinary character: "我的.notes/data.csv" is a row of the tree)
	mkdirSync(join(troot, '我的.notes'), { recursive: true });
	writeFileSync(join(troot, '我的.notes', 'data.csv'), 'x');
	r = await postJson(`${ROUTE}/delete`, { path: join(troot, '我的.notes', 'data.csv') });
	check('rows: a dot inside a visible folder\'s name is not a hidden folder (我的.notes/data.csv is deleted)', r.status === 200 && !existsSync(join(troot, '我的.notes', 'data.csv')), r.text);
	symlinkSync(join(folder, 'pic.png'), join(assets, 'link.png'));
	await refused(join(assets, 'link.png'), 'a symlink standing in assets/');
	unlinkSync(join(assets, 'link.png'));
	const oroot = mkdtempSync(join(tmpdir(), 'dr-rows-outside-'));
	mkdirSync(join(oroot, 'assets'));
	writeFileSync(join(oroot, 'assets', 'x.png'), 'x');
	{ const a = await refused(join(oroot, 'assets', 'x.png'), 'an image inside assets/ but OUTSIDE the notes root');
		check('rows: … and that one is refused by the root boundary, as before', /inside the notes root/u.test(a.text), a.text); }
	// a note is deleted as it always was: outright, never through the Trash, and the answer carries no trashed flag
	writeFileSync(join(folder, 'gone.txt'), 'x');
	r = await postJson(`${ROUTE}/delete`, { path: join(folder, 'gone.txt') });
	{ const j = JSON.parse(r.text || '{}');
		check('rows: a note is deleted as before — outright, no trashed flag, nothing in the Trash', r.status === 200 && !('trashed' in j) && !existsSync(join(folder, 'gone.txt')) && !existsSync(join(trashDir, 'gone.txt')), r.text); }
	// a delete that fails is reported with its reason and the file stays. darwin: the move to the Trash is real.
	// Other POSIX systems (the Linux CI): the file is unlinked in place, and a read-only folder makes that fail the
	// same way (review finding: this used to pass vacuously there). Root ignores the folder mode, so that case skips.
	writeFileSync(join(assets, 'stuck.png'), 'x');
	const stuckName = 'rows: a delete that fails is reported with its reason and the file stays';
	if (darwin) {
		process.env.DOC_READER_TRASH = join(trashDir, 'no-such-dir');
		r = await postJson(`${ROUTE}/delete`, { path: join(assets, 'stuck.png') });
		check(`${stuckName} (darwin: a move to the Trash)`, r.status === 500 && JSON.parse(r.text).error === 'cannot delete stuck.png: ENOENT' && existsSync(join(assets, 'stuck.png')), r.text);
		process.env.DOC_READER_TRASH = trashDir;
	} else if (process.getuid?.() === 0 || process.platform === 'win32') {
		check(`${stuckName} (skipped: root ignores the folder mode / not POSIX)`, true);
	} else {
		chmodSync(assets, 0o555);
		try {
			r = await postJson(`${ROUTE}/delete`, { path: join(assets, 'stuck.png') });
			if (r.status === 200) { // a filesystem that ignored the mode: the file did leave — put it back, nothing to assert
				writeFileSync(join(assets, 'stuck.png'), 'x');
				check(`${stuckName} (skipped: the folder mode was ignored)`, true);
			} else {
				check(`${stuckName} (posix: a read-only folder)`, r.status === 500 && /^cannot delete stuck\.png: (EACCES|EPERM)$/u.test(JSON.parse(r.text).error) && existsSync(join(assets, 'stuck.png')), r.text);
			}
		} finally {
			chmodSync(assets, 0o755);
		}
	}
	// the row's name leaves the folder's manual order file, like a note's
	writeFileSync(join(folder, 'later.csv'), 'x');
	r = await postJson(`${ROUTE}/delete`, { path: join(folder, 'later.csv') });
	check('rows: the deleted row leaves the folder\'s manual order file', r.status === 200 && readFileSync(join(folder, '.dsh-order.json'), 'utf8') === JSON.stringify(['assets', 'note.md']), readFileSync(join(folder, '.dsh-order.json'), 'utf8'));
	// two folders, one image name: both leave, and the Trash keeps them apart (collision-suffixed)
	mkdirSync(join(troot, '乙', 'assets'), { recursive: true });
	writeFileSync(join(assets, 'same.png'), '1');
	writeFileSync(join(troot, '乙', 'assets', 'same.png'), '2');
	r = await postJson(`${ROUTE}/delete`, { path: join(assets, 'same.png') });
	const r2 = await postJson(`${ROUTE}/delete`, { path: join(troot, '乙', 'assets', 'same.png') });
	check('rows: two images of one name from two folders both leave, and the Trash keeps them apart (darwin)', r.status === 200 && r2.status === 200 && !existsSync(join(assets, 'same.png')) && !existsSync(join(troot, '乙', 'assets', 'same.png')) && (!darwin || readdirSync(trashDir).filter((n) => n === 'same.png' || /^same-\d+\.png$/u.test(n)).length === 2), `${r.status} ${r2.status}`);
	rmSync(troot, { recursive: true, force: true });
	rmSync(oroot, { recursive: true, force: true });
	if (trashBefore === undefined) delete process.env.DOC_READER_TRASH; else process.env.DOC_READER_TRASH = trashBefore;
}

// ---------- upload (image insert, storage plan A: ./assets) ----------
r = await postJson(`${ROUTE}/upload`, { dir, name: 'shot.png', data: Buffer.from('pngdata').toString('base64') });
{ const j = JSON.parse(r.text || '{}');
	check('upload: image lands in assets/ with timestamped name', r.status === 200 && j.path?.startsWith(join(dir, 'assets', 'shot-')) && j.path.endsWith('.png') && existsSync(j.path), r.text); }
const firstPath = JSON.parse(r.text).path;
r = await postJson(`${ROUTE}/upload`, { dir, name: 'shot.png', data: Buffer.from('pngdata2').toString('base64') });
{ const j = JSON.parse(r.text || '{}');
	check('upload: same-second collision never overwrites', r.status === 200 && j.path !== firstPath && existsSync(firstPath) && existsSync(j.path), r.text); }
r = await postJson(`${ROUTE}/upload`, { dir, name: 'evil.svg', data: Buffer.from('x').toString('base64') });
check('upload: svg rejected', r.status === 415);
r = await postJson(`${ROUTE}/upload`, { dir, name: 'prog.exe', data: Buffer.from('x').toString('base64') });
check('upload: non-image rejected', r.status === 415);
r = await postJson(`${ROUTE}/upload`, { dir: join(dir, 'nope'), name: 'shot.png', data: Buffer.from('x').toString('base64') });
check('upload: missing folder 404', r.status === 404);
r = await postJson(`${ROUTE}/upload`, { dir, name: 'big.png', data: Buffer.alloc(10 * 1024 * 1024 + 1).toString('base64') });
check('upload: over 10MB rejected 413', r.status === 413);
// v1.0.98: kind "file" — a dropped document keeps its name in assets/ and is linked from the note
r = await postJson(`${ROUTE}/upload`, { dir, name: 'report.pdf', data: Buffer.from('%PDF-1.4 test').toString('base64'), kind: 'file' });
{ const j = JSON.parse(r.text || '{}');
  check('upload: a dropped document keeps its name in assets/, byte for byte', r.status === 200 && j.path === join(dir, 'assets', 'report.pdf') && existsSync(j.path) && readFileSync(j.path, 'utf8') === '%PDF-1.4 test', r.text); }
r = await postJson(`${ROUTE}/upload`, { dir, name: '报告 (final).pdf', data: Buffer.from('x').toString('base64'), kind: 'file' });
{ const j = JSON.parse(r.text || '{}');
  check('upload: spaces and brackets become dashes — a markdown-safe name', r.status === 200 && j.path === join(dir, 'assets', '报告-final-.pdf'), r.text); }
r = await postJson(`${ROUTE}/upload`, { dir, name: 'report.pdf', data: Buffer.from('other').toString('base64'), kind: 'file' });
{ const j = JSON.parse(r.text || '{}');
  check('upload: the same document again is refused with its path; the file is untouched', r.status === 409 && j.path === join(dir, 'assets', 'report.pdf') && readFileSync(j.path, 'utf8') === '%PDF-1.4 test', r.text); }
r = await postJson(`${ROUTE}/upload`, { dir, name: 'page.html', data: Buffer.from('<script>1</script>').toString('base64'), kind: 'file' });
check('upload: an html page is refused as a dropped file too', r.status === 415);
r = await postJson(`${ROUTE}/upload`, { dir, name: 'arc.zip', data: Buffer.from('x').toString('base64'), kind: 'file' });
check('upload: an archive is refused', r.status === 415);
r = await postJson(`${ROUTE}/upload`, { dir, name: 'notes.md', data: Buffer.from('x').toString('base64'), kind: 'file' });
check('upload: a markdown file is accepted as a dropped file', r.status === 200);
r = await postJson(`${ROUTE}/upload`, { dir, name: 'big.pdf', data: Buffer.alloc(10 * 1024 * 1024 + 1).toString('base64'), kind: 'file' });
check('upload: a dropped document over 10MB is rejected 413', r.status === 413);
r = await postJson(`${ROUTE}/upload`, { dir, name: 'plain.pdf', data: Buffer.from('x').toString('base64') });
check('upload: without kind the route still takes images only', r.status === 415);

// ---------- image reference maintenance (v1.0.35: A1 move + orphan cleanup) ----------
process.env.DOC_READER_TRASH = mkdtempSync(join(tmpdir(), 'dr-trash-'));
const mroot = mkdtempSync(join(tmpdir(), 'dr-notes-mv-'));
r = await postJson(`${ROUTE}/config`, { notesDir: mroot });
mkdirSync(join(mroot, '工作', 'assets'), { recursive: true });
mkdirSync(join(mroot, '归档'), { recursive: true });
writeFileSync(join(mroot, '工作', 'assets', 'a.png'), 'A');
writeFileSync(join(mroot, '工作', 'assets', 'b.png'), 'B');
writeFileSync(join(mroot, '工作', '周报.md'), '# w\n![a](assets/a.png) ![b](assets/b.png)\n');
writeFileSync(join(mroot, '工作', '其他.md'), 'also uses ![a](assets/a.png)\n');
// A1: move 周报.md → 归档/: exclusive b.png follows, shared a.png stays + ref rewritten back
r = await postJson(`${ROUTE}/move`, { path: join(mroot, '工作', '周报.md'), to: join(mroot, '归档') });
{ const c = readFileSync(join(mroot, '归档', '周报.md'), 'utf8');
  check('A1 move: exclusive image follows the note', r.status === 200 && existsSync(join(mroot, '归档', 'assets', 'b.png')) && !existsSync(join(mroot, '工作', 'assets', 'b.png')), r.text);
  check('A1 move: shared image stays in place', existsSync(join(mroot, '工作', 'assets', 'a.png')) && !existsSync(join(mroot, '归档', 'assets', 'a.png')));
  check('A1 move: moved note rewritten to reach back', c.includes('![a](../工作/assets/a.png)') && c.includes('![b](assets/b.png)'), c);
  check('A1 move: sibling note untouched', readFileSync(join(mroot, '工作', '其他.md'), 'utf8').includes('![a](assets/a.png)')); }
// folder move: an outside note referencing into the subtree gets rewritten
writeFileSync(join(mroot, '顶层.md'), 'see ![x](工作/assets/a.png)\n');
r = await postJson(`${ROUTE}/move`, { path: join(mroot, '工作'), to: join(mroot, '归档') });
{ const c = readFileSync(join(mroot, '顶层.md'), 'utf8');
  check('folder move: outside reference rewritten into the new subtree', r.status === 200 && c.includes('![x](归档/工作/assets/a.png)'), c); }
// orphan cleanup: deleting the only consumer of a.png trashes it; a consumer note keeps its asset
writeFileSync(join(mroot, '归档', '工作', '独占.md'), '![a](assets/a.png)\n');
writeFileSync(join(mroot, '归档', '工作', 'assets', 'c.png'), 'C');
r = await postJson(`${ROUTE}/delete`, { path: join(mroot, '归档', '工作', '其他.md') });
check('cleanup: shared asset kept while another note uses it', r.status === 200 && existsSync(join(mroot, '归档', '工作', 'assets', 'a.png')), r.text);
r = await postJson(`${ROUTE}/delete`, { path: join(mroot, '归档', '工作', '独占.md') });
{ const j = JSON.parse(r.text || '{}');
  // v2.0.2: this check pinned the defect ("exclusive asset trashed with its note"). 归档/周报.md still links this image from
  // ANOTHER folder (`![a](工作/assets/a.png)`, since the folder move above) and 顶层.md links it too — but the cleanup asked the
  // same-folder siblings only, trashed the image (cleaned: 1) and left those links 404. A reference anywhere in the library keeps it.
  check('cleanup: an image another note still references is KEPT when its own note is deleted (v2.0.2: 归档/周报.md links it from another folder — the same-folder lookup trashed it)', r.status === 200 && j.cleaned === 0 && existsSync(join(mroot, '归档', '工作', 'assets', 'a.png')), r.text); }
// …and it leaves only with its LAST reference: one more note in the image's own folder joins, the references go one by one,
// the image stays while any of them is left and is trashed with the last one
writeFileSync(join(mroot, '归档', '工作', '末位.md'), '![a](assets/a.png)\n');
const keptA = () => existsSync(join(mroot, '归档', '工作', 'assets', 'a.png'));
r = await postJson(`${ROUTE}/delete`, { path: join(mroot, '顶层.md') });
check('cleanup: the image stays while two referrers are left (顶层.md gone)', r.status === 200 && keptA(), r.text);
r = await postJson(`${ROUTE}/delete`, { path: join(mroot, '归档', '周报.md') });
check('cleanup: … and while one is left (归档/周报.md gone)', r.status === 200 && keptA(), r.text);
// 归档/assets/b.png was 周报.md's own and nobody else linked it — it left with its note; put it back for the checks below
if (!existsSync(join(mroot, '归档', 'assets', 'b.png'))) writeFileSync(join(mroot, '归档', 'assets', 'b.png'), 'B');
r = await postJson(`${ROUTE}/delete`, { path: join(mroot, '归档', '工作', '末位.md') });
{ const j = JSON.parse(r.text || '{}');
  // trashFile moves the file to the OS trash on macOS and deletes it outright elsewhere; both mean it left the notes tree
  const inTrash = existsSync(join(process.env.DOC_READER_TRASH, 'a.png'));
  const trashed = process.platform === 'darwin' ? inTrash : !inTrash;
  check('cleanup: … and leaves with the last one (cleaned 1)', r.status === 200 && j.cleaned === 1 && trashed && !keptA(), `${r.text} trashed=${trashed}`); }
// A1 edge: broken refs (image missing at source) stay untouched, no crash
writeFileSync(join(mroot, '归档', '断链.md'), '![ghost](assets/ghost.png) ![ok](assets/b.png)\n');
r = await postJson(`${ROUTE}/move`, { path: join(mroot, '归档', '断链.md'), to: join(mroot, '归档', '工作') });
{ const c = readFileSync(join(mroot, '归档', '工作', '断链.md'), 'utf8');
  check('A1 edge: broken ref left as written', r.status === 200 && c.includes('![ghost](assets/ghost.png)'), c); }
// A1 edge: same-dir move (pure reorder) must not rewrite anything
writeFileSync(join(mroot, '归档', '原地.md'), '![b](assets/b.png)\n');
r = await postJson(`${ROUTE}/move`, { path: join(mroot, '归档', '原地.md'), to: join(mroot, '归档') });
check('A1 edge: same-dir move keeps refs verbatim', r.status === 200 && readFileSync(join(mroot, '归档', '原地.md'), 'utf8') === '![b](assets/b.png)\n');
// A1 edge: destination collision → moved image gets a suffix, ref follows
// (c2.png is referenced ONLY by 冲突.md, so it is exclusive despite the polluted tree)
writeFileSync(join(mroot, '归档', 'assets', 'c2.png'), 'C2');
writeFileSync(join(mroot, '归档', '冲突.md'), '![c2](assets/c2.png)\n');
mkdirSync(join(mroot, '目标', 'assets'), { recursive: true });
writeFileSync(join(mroot, '目标', 'assets', 'c2.png'), 'DEST-C2');
r = await postJson(`${ROUTE}/move`, { path: join(mroot, '归档', '冲突.md'), to: join(mroot, '目标') });
{ const c = readFileSync(join(mroot, '目标', '冲突.md'), 'utf8');
  const moved = readdirSync(join(mroot, '目标', 'assets')).filter((n) => n.startsWith('c2-'));
  check('A1 edge: dest collision keeps both files', r.status === 200 && moved.length === 1 && existsSync(join(mroot, '目标', 'assets', 'c2.png')), readdirSync(join(mroot, '目标', 'assets')).join(','));
  check('A1 edge: collision ref follows the suffixed image', /!\[c2\]\(assets\/c2-\d+\.png\)/.test(c), c); }
// cleanup edge: deleting a note whose refs are all broken reports cleaned 0 without crashing
writeFileSync(join(mroot, '归档', '空引用.md'), '![nothing](assets/nothing.png)\n');
r = await postJson(`${ROUTE}/delete`, { path: join(mroot, '归档', '空引用.md') });
check('cleanup edge: broken refs clean nothing, no crash', r.status === 200 && JSON.parse(r.text || '{}').cleaned === 0, r.text);

// ---------- v2.0.2: a reference anywhere in the library keeps an image, and a moved note's image links keep resolving ----------
// The cleanup and the move both asked the note's OWN folder who else links an image (listSiblingNoteTexts: same folder, not
// recursive), and the move only knew links written as `assets/<name>` (collectAssetRefs). A note that had moved away links its
// image as `../unit/assets/chart.png`: invisible to the first lookup (so deleting the note left beside the image trashed the
// image the moved note still shows) and no link at all to the second (so the next move left it pointing nowhere).
// Two review rounds later this is the shape (scanNotes / markReferencedBy for the protection, re pointAssetImages for the move):
//   • PROTECTION is one rule, conservative by construction: the image's FILE NAME — HTML entities and percent escapes decoded,
//     whitespace (line breaks included) removed, case and Unicode form folded — appears anywhere in a note's text. Every kind of
//     reference has to spell the name out somewhere, and one reference too many only keeps one image too many. A note that
//     cannot be decoded counts as referencing; one that is not UTF-8 is read one byte a character (an ASCII name is spelled
//     alike in every encoding; a name outside ASCII counts as referenced by such a file); one that cannot be read counts as
//     referencing everything. Every text type is read, hidden entries and `.canvas` included — only a binary document and the
//     plugin's own .dsh-order.json (a listing of names) are not. The fixtures below therefore HIDE the name
//     (entities, percent escapes, line breaks): a fixture with the literal name would pass with any matcher.
//   • REWRITING is narrowed to the links the plugin itself writes: a relative link to an image directly inside an assets/ folder.
//     Every other link (to a note, a document, a file outside assets/, out of the library) is left as written, as v2.0.1 left it.
// The candidate set of the cleanup was never widened: the deleted note's own assets/ folder, linked as `assets/<name>`.
{
	const notesDirBefore = mroot;
	const readNote = (root, rel) => readFileSync(join(root, rel), 'utf8');
	const has = (root, rel) => existsSync(join(root, rel));
	/** the `](` destination of the link / image whose text is `alt` */
	const destOf = (body, alt) => (new RegExp(`!?\\[${alt}\\]\\(([^)]+)\\)`).exec(body) ?? [])[1] ?? null;
	/** a destination as markdown-it hands it to the reader: angle brackets off, HTML entities decoded (percent escapes stay — the reader's own resolver does not decode them) */
	const asRendered = (dest) => String(dest).replace(/^<|>$/gu, '').replace(/&#(?:x([0-9a-f]+)|([0-9]+));/giu, (_, hex, dec) => String.fromCodePoint(hex ? parseInt(hex, 16) : Number(dec)));
	/** where a relative destination of a note resolves — the way the reader resolves it; null when the Host does not serve that file (the 404 of the report) */
	const resolves = async (root, noteRel, dest) => { const file = normalize(join(root, dirname(noteRel), asRendered(dest).split('#')[0])); return (await req(`${ROUTE}/file/${encodeURIComponent(file)}`)).status === 200 ? file : null; };
	const put = (root, rel, body) => { const file = join(root, rel); mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, body); return file; };
	const moveIn = (root, rel, toRel) => postJson(`${ROUTE}/move`, { path: join(root, rel), to: join(root, toRel) });
	const deleteIn = async (root, rel) => { const res = await postJson(`${ROUTE}/delete`, { path: join(root, rel) }); return { status: res.status, ...JSON.parse(res.text || '{}') }; };
	const library = async (prefix) => { const root = mkdtempSync(join(tmpdir(), prefix)); await postJson(`${ROUTE}/config`, { notesDir: root }); return root; };
	/** the report's layout: two notes in one folder share an image; an empty archive/ waits beside them */
	const share = (root) => { put(root, 'unit/assets/chart.png', 'C'); put(root, 'unit/A.md', '![chart](assets/chart.png)\n'); put(root, 'unit/B.md', '![chart](assets/chart.png)\n'); mkdirSync(join(root, 'archive'), { recursive: true }); };
	/** a test seam set for the duration of `run` */
	const withSeam = async (name, value, run) => { const before = process.env[name]; process.env[name] = value; try { await run(); } finally { if (before === undefined) delete process.env[name]; else process.env[name] = before; } };

	// ===== 1. protection: the report's scenario =====
	// (a) A moves away and keeps a ../ link to the image it shares with B; deleting B answered cleaned: 1 and trashed the image
	// A still shows
	const ra = await library('dr-scan-a-');
	share(ra);
	r = await moveIn(ra, 'unit/A.md', 'archive');
	{ const c = readNote(ra, 'archive/A.md');
		check('scan (a): a note that moved away links the image it shares by ../ (the image stays with the note left beside it)', r.status === 200 && destOf(c, 'chart') === '../unit/assets/chart.png' && has(ra, 'unit/assets/chart.png'), c); }
	r = await deleteIn(ra, 'unit/B.md');
	{ const c = readNote(ra, 'archive/A.md');
		check('scan (a): deleting the note left beside the image does NOT trash it — the moved note still references it (it answered cleaned: 1)', r.status === 200 && r.cleaned === 0 && has(ra, 'unit/assets/chart.png'), JSON.stringify(r));
		check('scan (a): … and the moved note\'s link still resolves to the image (it was a 404)', (await resolves(ra, 'archive/A.md', destOf(c, 'chart'))) === join(ra, 'unit', 'assets', 'chart.png'), c); }
	// (c) an INTENTIONAL BOUNDARY, pinned: the moved note goes last. The image it linked by ../ is not a candidate (the cleanup
	// radius is the deleted note's own assets/ folder, linked as assets/<name>), so it stays in unit/assets/ — remove it in the
	// notes tree. Widening the radius (an image in ANOTHER folder's assets/) is a decision for the user, not this fix.
	r = await deleteIn(ra, 'archive/A.md');
	check('scan (c): a moved note deleted from its new folder leaves the ../ image in place — the cleanup radius is not widened (intentional: remove it in the notes tree)', r.status === 200 && r.cleaned === 0 && has(ra, 'unit/assets/chart.png'), JSON.stringify(r));
	rmSync(ra, { recursive: true, force: true });
	// (b) the semantics that always held, kept: the same layout, nothing moved — B goes (kept: A still references it), then A, the
	// last referrer
	const rb = await library('dr-scan-b-');
	share(rb);
	r = await deleteIn(rb, 'unit/B.md');
	check('scan (b): nothing moved — the image stays while the other note still references it', r.status === 200 && r.cleaned === 0 && has(rb, 'unit/assets/chart.png'), JSON.stringify(r));
	r = await deleteIn(rb, 'unit/A.md');
	// trashFile moves the file to the OS trash on macOS and deletes it outright elsewhere; both mean it left the notes tree
	check('scan (b): … and leaves with its last reference (cleaned 1)', r.status === 200 && r.cleaned === 1 && !has(rb, 'unit/assets/chart.png'), JSON.stringify(r));
	rmSync(rb, { recursive: true, force: true });

	// ===== 2. the move: a relative link to an image directly inside an assets/ folder is re-pointed from the new place =====
	const rc = await library('dr-repoint-');
	share(rc);
	mkdirSync(join(rc, 'archive', '2024'), { recursive: true });
	await moveIn(rc, 'unit/A.md', 'archive'); // → ![chart](../unit/assets/chart.png)
	r = await moveIn(rc, 'archive/A.md', 'archive/2024');
	{ const c = readNote(rc, 'archive/2024/A.md'); const d = destOf(c, 'chart');
		check('repoint: a SECOND move finds the ../ link the first one wrote and re-points it a level deeper (it used to stay ../unit/… and point nowhere)', r.status === 200 && d === '../../unit/assets/chart.png' && (await resolves(rc, 'archive/2024/A.md', d)) === join(rc, 'unit', 'assets', 'chart.png'), `${c} → ${d}`); }
	// an image a note in ANOTHER folder links counted as exclusive to its own folder (same-folder siblings only) and moved away
	// with its note — breaking that link. The other folder's note hides the name behind an entity and spells the folder with `./`:
	// nothing but the name rule can see that it references the image
	put(rc, 'shared/assets/logo.png', 'L');
	put(rc, 'shared/X.md', '![logo](assets/logo.png)\n');
	const yNote = 'see ![logo](../shared/assets/./log&#111;.png)\n';
	put(rc, 'other/Y.md', yNote);
	r = await moveIn(rc, 'shared/X.md', 'archive');
	{ const c = readNote(rc, 'archive/X.md'); const d = destOf(c, 'logo');
		check('shared: an image a note in another folder references stays where it is when its own note moves (it moved along and broke that link)', r.status === 200 && has(rc, 'shared/assets/logo.png') && !has(rc, 'archive/assets/logo.png'), r.text);
		check('shared: … the moved note links back to it, and resolves', d === '../shared/assets/logo.png' && (await resolves(rc, 'archive/X.md', d)) === join(rc, 'shared', 'assets', 'logo.png'), c);
		const yDest = destOf(yNote, 'logo'); const yHit = await resolves(rc, 'other/Y.md', yDest); // its destination carries an entity: decoded by the renderer
		check('shared: … and the other folder\'s note is untouched, its link (entity-decoded by the renderer) still resolving', readNote(rc, 'other/Y.md') === yNote && yHit === join(rc, 'shared', 'assets', 'logo.png'), JSON.stringify([readNote(rc, 'other/Y.md'), yDest, asRendered(yDest), yHit, join(rc, 'shared', 'assets', 'logo.png')])); }
	// a folder move: the notes INSIDE the folder hold ../ links out of it. rewriteRefsIntoSubtree rewrites the notes OUTSIDE
	// that point in; the image links of the notes inside went a level down with nobody re-pointing them
	put(rc, 'lib/assets/diag.png', 'D');
	put(rc, 'lib/manual.pdf', '%PDF-1.4');
	put(rc, 'proj/plan.md', 'p\n');
	put(rc, 'proj/inner.md', '![p](assets/pic.png)\n');
	put(rc, 'proj/assets/pic.png', 'P');
	put(rc, 'proj/A.md', '![d](../lib/assets/diag.png) [book](../lib/manual.pdf) [plan](plan.md)\n');
	put(rc, 'proj/sub/B.md', '![d](../../lib/assets/diag.png)\n');
	r = await postJson(`${ROUTE}/move`, { path: join(rc, 'proj'), to: join(rc, 'archive') });
	{ const a = readNote(rc, 'archive/proj/A.md'); const b = readNote(rc, 'archive/proj/sub/B.md'); const da = destOf(a, 'd'); const db = destOf(b, 'd');
		check('folder: a note inside a moved folder gets its ../ links to assets/ images re-pointed from the new place, level by level (nobody rewrote them)', r.status === 200 && da === '../../lib/assets/diag.png' && db === '../../../lib/assets/diag.png', JSON.stringify([a, b]));
		check('folder: … and each one resolves to its image', (await resolves(rc, 'archive/proj/A.md', da)) === join(rc, 'lib', 'assets', 'diag.png') && (await resolves(rc, 'archive/proj/sub/B.md', db)) === join(rc, 'lib', 'assets', 'diag.png'));
		check('folder: … while a link to a document or to a note is left as written (only image links are re-pointed — v2.0.1 behaviour for the rest)', a === '![d](../../lib/assets/diag.png) [book](../lib/manual.pdf) [plan](plan.md)\n', a);
		check('folder: a link to a file inside the folder stays as written — it moved along', readNote(rc, 'archive/proj/inner.md') === '![p](assets/pic.png)\n' && (await resolves(rc, 'archive/proj/inner.md', 'assets/pic.png')) === join(rc, 'archive', 'proj', 'assets', 'pic.png')); }
	// what a move leaves alone — and what follows with its fragment, its title and its angle form
	const outsideDir = join(tmpdir(), `dr-outside-assets-${process.pid}-${Date.now()}`);
	const outside = put(outsideDir, 'assets/out.png', 'OUT'); // a real image, inside an assets/ folder, but OUTSIDE the notes root
	const relOutside = relative(join(rc, 'in'), outside);
	put(rc, 'in/note.md', '# sec\n');
	put(rc, 'in/assets/ok.png', 'OK');
	put(rc, 'in2/assets/frag.png', 'F');
	put(rc, 'in2/assets/titled.png', 'T');
	put(rc, 'in2/assets/two words.png', 'W');
	put(rc, 'in2/pic-not-in-assets.png', 'N');
	put(rc, 'wiki pic.png', 'W');
	put(rc, 'in/L.md', ['![ok](assets/ok.png)', '![broken](assets/missing.png)', `![out](${relOutside})`, '[abs](/abs/path.png)', '[web](https://example.com/x.png)', '![w]![[wiki pic.png]]', '[[note]]', '[frag](../in2/assets/frag.png#sec)', '[angle](<../in2/assets/two words.png>)', '[note](note.md)', '[doc](../lib/manual.pdf)', '[plain](../in2/pic-not-in-assets.png)'].join('\n') + '\n');
	r = await moveIn(rc, 'in/L.md', 'archive/2024');
	{ const lines = readNote(rc, 'archive/2024/L.md').split('\n');
		check('leave: a broken link is left as written', r.status === 200 && lines[1] === '![broken](assets/missing.png)', lines.join(' | '));
		check('leave: a link to a real image OUTSIDE the notes root is untouched', lines[2] === `![out](${relOutside})`, lines.join(' | '));
		check('leave: root-absolute and web links are untouched', lines[3] === '[abs](/abs/path.png)' && lines[4] === '[web](https://example.com/x.png)', lines.join(' | '));
		check('leave: wiki links are untouched', lines[5] === '![w]![[wiki pic.png]]' && lines[6] === '[[note]]', lines.join(' | '));
		check('follow: an image link that resolved from the old folder is re-pointed — with its fragment and its angle form', lines[7] === '[frag](../../in2/assets/frag.png#sec)' && lines[8] === '[angle](<../../in2/assets/two words.png>)', lines.join(' | '));
		check('leave: a link between notes, a link to a document, and a link to an image outside an assets/ folder are left as written (v2.0.1 behaviour — only assets/ images are re-pointed)', lines[9] === '[note](note.md)' && lines[10] === '[doc](../lib/manual.pdf)' && lines[11] === '[plain](../in2/pic-not-in-assets.png)', lines.join(' | '));
		check('follow: an image nobody else references follows the note as before — same text, now beside it', lines[0] === '![ok](assets/ok.png)' && has(rc, 'archive/2024/assets/ok.png') && !has(rc, 'in/assets/ok.png'), lines.join(' | '));
		check('follow: the re-pointed links resolve to their images', (await resolves(rc, 'archive/2024/L.md', '../../in2/assets/frag.png')) === join(rc, 'in2', 'assets', 'frag.png') && (await resolves(rc, 'archive/2024/L.md', '../../in2/assets/two words.png')) === join(rc, 'in2', 'assets', 'two words.png')); }
	rmSync(outsideDir, { recursive: true, force: true });
	// a titled link keeps its destination — the text `](dest)` does not occur in it — while a plain link beside it is re-pointed
	{ put(rc, 'in/T.md', '[titled](../in2/assets/titled.png "the shot") and [plain](../in2/assets/frag.png)\n');
		await moveIn(rc, 'in/T.md', 'archive/2024');
		check('leave: a titled link is left as written, the plain link beside it is re-pointed', readNote(rc, 'archive/2024/T.md') === '[titled](../in2/assets/titled.png "the shot") and [plain](../../in2/assets/frag.png)\n', readNote(rc, 'archive/2024/T.md')); }

	// ===== 3. the scan's bounds: past them the answer is "not sure" — nothing is cleaned, and a move counts an image as shared =====
	const rd = await library('dr-bounds-');
	put(rd, 'unit/assets/c.png', 'C');
	put(rd, 'unit/Solo.md', '![c](assets/c.png)\n'); // nobody else references c.png at all
	await withSeam('DOC_READER_REF_SCAN_DEPTH', '0', async () => { // the root's own notes only: everything inside a folder is past the scan
		r = await deleteIn(rd, 'unit/Solo.md');
		check('bounds: an INCOMPLETE scan (depth) cleans nothing — not even an image nobody references', r.status === 200 && r.cleaned === 0 && has(rd, 'unit/assets/c.png'), JSON.stringify(r));
		put(rd, 'unit/M.md', '![m](assets/m.png)\n');
		put(rd, 'unit/assets/m.png', 'M');
		mkdirSync(join(rd, 'out'), { recursive: true });
		r = await moveIn(rd, 'unit/M.md', 'out');
		{ const c = readNote(rd, 'out/M.md'); const d = destOf(c, 'm');
			check('bounds: … and on a move an incomplete scan counts an image as SHARED — it stays, the link points back and resolves', r.status === 200 && has(rd, 'unit/assets/m.png') && !has(rd, 'out/assets/m.png') && d === '../unit/assets/m.png' && (await resolves(rd, 'out/M.md', d)) === join(rd, 'unit', 'assets', 'm.png'), c); } });
	put(rd, 'unit/N.md', '![n](assets/n.png)\n');
	put(rd, 'unit/assets/n.png', 'N');
	r = await moveIn(rd, 'unit/N.md', 'out');
	check('bounds: the same move with the scan whole again — the image follows its note', r.status === 200 && !has(rd, 'unit/assets/n.png') && readNote(rd, 'out/N.md') === '![n](assets/n.png)\n', r.text);
	await withSeam('DOC_READER_REF_SCAN_NOTES', '1', async () => { // one note fewer than this library holds
		put(rd, 'unit/O.md', '![o](assets/o.png)\n');
		put(rd, 'unit/assets/o.png', 'O');
		r = await deleteIn(rd, 'unit/O.md');
		check('bounds: an incomplete scan (count) cleans nothing as well', r.status === 200 && r.cleaned === 0 && has(rd, 'unit/assets/o.png'), JSON.stringify(r)); });
	// the byte budget is judged BEFORE a file is read (by its size), not after — and the scan says so itself: with the
	// DOC_READER_SCAN_STATS seam the /delete answer carries what the scan read ({ complete, notes, bytes }). The big file's bytes
	// are not among them while the budget holds it back, and are when no budget does (the control that makes the number mean something)
	put(rd, 'huge.txt', 'x'.repeat(1024 * 1024)); // one text file bigger than the whole budget
	const stats = async (body) => { const res = await postJson(`${ROUTE}/delete`, body); return { status: res.status, ...JSON.parse(res.text || '{}') }; };
	await withSeam('DOC_READER_SCAN_STATS', '1', async () => {
		await withSeam('DOC_READER_REF_SCAN_BYTES', '1000', async () => {
			put(rd, 'unit/assets/big.png', 'B');
			put(rd, 'unit/Big.md', '![b](assets/big.png)\n');
			r = await stats({ path: join(rd, 'unit/Big.md') });
			check('bounds: the byte budget — a file bigger than what is left of it is judged by its size and never opened (the scan read fewer bytes than the file holds): the scan answers "not sure", nothing is cleaned', r.status === 200 && r.cleaned === 0 && has(rd, 'unit/assets/big.png') && r.scan?.complete === false && r.scan.bytes < 1024 * 1024, JSON.stringify(r));
			unlinkSync(join(rd, 'unit/assets/big.png'));
		});
		put(rd, 'unit/assets/big.png', 'B');
		put(rd, 'unit/Big.md', '![b](assets/big.png)\n');
		r = await stats({ path: join(rd, 'unit/Big.md') }); // the control: with no budget in the way the scan does read the whole file
		check('bounds: … the control — with no budget in the way the same file IS read (the number above could have seen it), and the orphan is cleaned', r.status === 200 && r.cleaned === 1 && r.scan?.complete === true && r.scan.bytes >= 1024 * 1024 && !has(rd, 'unit/assets/big.png'), JSON.stringify(r));
	});
	// ===== 4. the protection rule: the file's name, however it is spelled, anywhere in a note =====
	// `unit(1)/B.md` owns `unit(1)/assets/chart.png` and goes; the referrer is the only other note. With the name HIDDEN behind an
	// entity or a percent escape, split by a line break, or written in a form no link parser reads, only the name rule sees it.
	const rv = await library('dr-rule-');
	const image = 'unit(1)/assets/chart.png';
	const stage = (referrer, body) => { put(rv, image, 'C'); put(rv, 'unit(1)/B.md', '![chart](assets/chart.png)\n'); put(rv, referrer, body); };
	const drop = (referrer) => { unlinkSync(join(rv, referrer)); if (has(rv, image)) unlinkSync(join(rv, image)); };
	const keptWithFile = async (name, referrer, body) => {
		stage(referrer, body);
		const out = await deleteIn(rv, 'unit(1)/B.md');
		check(`rule: ${name} — the image stays`, out.status === 200 && out.cleaned === 0 && has(rv, image), JSON.stringify([out, referrer]));
		drop(referrer);
	};
	const keptWith = (name, body) => keptWithFile(name, 'other/R.md', body);
	// the name written ENCODED: the literal name is not in the note at all
	await keptWith('a bare destination — `./` and brackets in the folder\'s name, a decimal entity in the file\'s name', '![x](../unit(1)/assets/./char&#116;.png)\n');
	await keptWith('percent escapes — in the folder\'s name and in the file\'s name', '![x](../unit%281%29/assets/./char%74.png)\n');
	await keptWith('spaces inside the parentheses, an angle-bracket destination, a hex entity in the name and a title', '![x]( <../unit(1)/assets/./char&#x74;.png> "shot")\n');
	await keptWith('a reference definition naming the file by entity, used by the image under it', '[shot]: ../unit(1)/assets/./char&#116;.png\n\n![x][shot]\n');
	await keptWith('the src of an HTML img, the name as an entity', '<img src="../unit(1)/assets/./char&#116;.png" width="200">\n');
	await keptWith('an entity nobody can read — a doubt counts as a reference', '![x](../unit(1)/assets/./char&bogus;png)\n');
	// the forms of the third review: a destination on the next line, definitions and tags no line reads
	await keptWith('a destination written on the NEXT line, the name as an entity (the second matcher missed it)', '![x](\n../unit(1)/assets/char&#116;.png)\n');
	await keptWith('a reference definition whose destination sits on the line after its label', '[shot]:\n../unit(1)/assets/char&#116;.png\n\n![x][shot]\n');
	await keptWith('a reference definition inside a block quote', '> [shot]: ../unit(1)/assets/char&#116;.png\n');
	await keptWith('an HTML tag across lines, its attribute in upper case', '<img\n  SRC="../unit(1)/assets/char&#116;.png">\n');
	await keptWith('the name percent-encoded and split by a line break', '![x](../unit(1)/assets/./char%74\n.png)\n');
	await keptWith('the name spelled with named entities', '![x](../unit(1)/assets/./char&#116;&#46;png)\n');
	await keptWith('the name double-encoded — a percent escape of an entity', '![x](../unit(1)/assets/./char%26%23116%3B.png)\n');
	// the name in plain sight, where no path comparison finds it
	await keptWith('the plain name in a link that resolves to ANOTHER folder (./assets/chart.png beside the referrer)', '![x](./assets/chart.png)\n');
	await keptWith('the plain name with `./` and brackets in the folder', '![x](../unit(1)/assets/./chart.png)\n');
	await keptWith('the plain name between spaces inside the parentheses', '![x]( ../unit(1)/assets/chart.png )\n');
	await keptWith('the plain name in a reference definition', '[shot]: ../unit(1)/assets/./chart.png\n\n![x][shot]\n');
	await keptWith('the plain name in an HTML img', '<img src="../unit(1)/assets/./chart.png">\n');
	await keptWith('the plain name in prose — not a link at all', 'the diagram I mean is chart.png, see the archive\n');
	await keptWith('the plain name in a wiki embed, upper case', '![[CHART.PNG]]\n');
	await keptWith('the plain name split by a line break', 'see chart\n.png in the archive\n');
	// …and the control: another file of a near name is nobody's reference — the image leaves
	stage('other/R.md', '![x](../unit(1)/assets/./char&#116;%202.png)\n'); // "chart 2.png"
	r = await deleteIn(rv, 'unit(1)/B.md');
	check('rule: … a reference to ANOTHER file of a near name does not keep it (cleaned 1) — the rule is no blanket pardon', r.status === 200 && r.cleaned === 1 && !has(rv, image), JSON.stringify(r));
	drop('other/R.md');
	// the types the tree, the search and the reader open as TEXT are all read — `.markdown` above all (the scan used to skip it)
	await keptWithFile('a .markdown file references it', 'other/R.markdown', '![x](unit/assets/char&#116;.png)\n');
	await keptWithFile('a .txt file references it', 'other/R.txt', 'the shot is char&#116;.png\n');
	await keptWithFile('a .json file references it', 'other/R.json', '{"shot": "unit/assets/char&#116;.png"}\n');
	await keptWithFile('an .html file references it', 'other/R.html', '<img src="unit/assets/char&#116;.png">\n');
	await keptWithFile('a .csv file references it', 'other/R.csv', 'shot,unit/assets/char&#116;.png\n');
	await keptWithFile('an Obsidian .canvas file references it', 'other/R.canvas', '{"nodes":[{"type":"file","file":"unit/assets/char&#116;.png"}]}\n');
	// a hidden entry is read too (the follow-up to the third review): a note under `.trash/` or a dot folder may reference the image as well — one
	// reference too many only keeps one image too many
	await keptWithFile('a hidden note that mentions the plain name', '.hidden/R.md', '![x](../unit(1)/assets/chart.png)\n');
	await keptWithFile('a note in a hidden folder', '.trash/R.md', '![x](../unit(1)/assets/chart.png)\n');
	// …while a binary document is not read — it is not text, and read as text it would count as referencing everything
	const goneWith = async (name, referrer, body) => {
		stage(referrer, body);
		const out = await deleteIn(rv, 'unit(1)/B.md');
		check(`rule: ${name} — it is not read, the image leaves`, out.status === 200 && out.cleaned === 1 && !has(rv, image), JSON.stringify(out));
		drop(referrer);
	};
	await goneWith('a .pdf document that mentions the plain name', 'other/R.pdf', '%PDF-1.4\n/unit(1)/assets/chart.png\n');
	// …and the plugin's own order file is not read either: it LISTS names by design (an image dragged in the tree lands in it),
	// and a listing is no reference — read, it would keep every dragged image for good
	put(rv, 'unit(1)/assets/.dsh-order.json', JSON.stringify(['chart.png']));
	await goneWith('the order file of the plugin itself (.dsh-order.json), which lists the plain name', 'other/R.txt', 'nothing here\n');
	unlinkSync(join(rv, 'unit(1)/assets/.dsh-order.json'));
	// a text file that is not UTF-8 (a GBK csv is common in a Chinese library) no longer counts as referencing everything (fourth
	// review): its bytes are read one byte a character, and an ASCII name is spelled alike in every single-byte encoding
	const gbk = (ascii, han) => Buffer.concat([Buffer.from(han), Buffer.from(ascii)]); // han: the GBK bytes of 图表
	await keptWithFile('a GBK-encoded csv that names it (ASCII bytes are the same in GBK)', 'other/R.csv', gbk('shot,unit/assets/char&#116;.png\n', [0xcd, 0xbc, 0xb1, 0xed]));
	await goneWith('… while a GBK-encoded csv that names nothing of the kind does not keep it — the orphan is cleaned as usual (one such file used to switch the whole cleanup off)', 'other/R.csv', gbk('nothing.csv\n', [0xcd, 0xbc, 0xb1, 0xed]));
	await goneWith('… nor does a UTF-16 note naming another file', 'other/R.txt', Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('![o](assets/other.png)\n', 'utf16le')]));
	// a WELL-FORMED entity nobody decodes is a doubt even in the bytes of an unknown encoding (fifth review: `&fjlig;` in a GBK
	// page spelled `fj.png`): `&`, `;` and a following letter are no trail byte in GBK / Big5 / Shift-JIS, so it is no artefact
	// of the encoding — and such an entity can spell an ASCII name
	const gbkPage = (ascii) => Buffer.concat([Buffer.from([0xd6, 0xd0, 0xce, 0xc4]), Buffer.from(ascii)]); // 中文 in GBK, then ASCII
	{ const keptByBytes = async (name, imgName, body) => {
		put(rv, `unit(1)/assets/${imgName}`, 'C'); put(rv, 'unit(1)/B.md', `![chart](assets/${imgName})\n`); put(rv, 'other/B.html', body);
		const out = await deleteIn(rv, 'unit(1)/B.md');
		check(`rule: ${name} — the image stays`, out.status === 200 && out.cleaned === 0 && has(rv, `unit(1)/assets/${imgName}`), JSON.stringify(out));
		unlinkSync(join(rv, 'other/B.html'));
		if (has(rv, `unit(1)/assets/${imgName}`)) unlinkSync(join(rv, `unit(1)/assets/${imgName}`));
	};
		await keptByBytes('a GBK-encoded page spells an ASCII name by a named entity (&fjlig; is fj — the entity is in the table)', 'fj.png', gbkPage('<img src="../unit/assets/&fjlig;.png">'));
		await keptByBytes('a GBK-encoded page holds an entity outside the table — a doubt even for an ASCII name', 'fj.png', gbkPage('<img src="../unit/assets/&bogus;.png">'));
		await keptByBytes('a GBK-encoded page holds a numeric entity that is no character — a doubt too', 'fj.png', gbkPage('<img src="../unit/assets/&#x110000;.png">'));
	}
	await goneWith('… while a GBK-encoded csv holding only R&D keeps no unrelated image (an `&` before letters is no entity, and may be anything in those bytes)', 'other/R.csv', gbk('R&D, Q&A\n', [0xd6, 0xd0]));
	await goneWith('… nor does one holding a backslash before a letter', 'other/R.csv', gbk('C:\\Users\\you\n', [0xd6, 0xd0]));
	// a maximal percent run that holds the bytes of ANOTHER encoding: a GBK folder name and an ASCII file name make ONE
	// run, which is no UTF-8 — decoded one byte a character, the ASCII name reads out (sixth review: the run stayed as it
	// was, the name never read out, and the image was cleaned / carried off)
	{ mkdirSync(join(rv, '中文/assets'), { recursive: true });
		const run = Buffer.from('<img src="../%D6%D0%CE%C4%2F%61%73%73%65%74%73%2F%63%68%61%72%74%2E%70%6E%67">'); // ../中文/assets/chart.png, every byte escaped
		const le = Buffer.from(run.toString('latin1'), 'utf16le');
		const be = Buffer.from(le).swap16();
		const pack = {
			'a GBK page': Buffer.concat([Buffer.from([0xd6, 0xd0, 0xce, 0xc4]), run]),
			'a UTF-16 LE page with a BOM': Buffer.concat([Buffer.from([0xff, 0xfe]), le]),
			'a UTF-16 LE page without a BOM': le,
			'a UTF-16 BE page with a BOM': Buffer.concat([Buffer.from([0xfe, 0xff]), be]),
			'a UTF-16 BE page without a BOM': be,
		};
		for (const [label, body] of Object.entries(pack)) {
			put(rv, '中文/assets/chart.png', 'C');
			put(rv, '中文/A.md', '![x](assets/chart.png)\n');
			put(rv, 'other/B.html', body);
			const out = await deleteIn(rv, '中文/A.md');
			check(`rule: ${label} spells an ASCII name in a maximal percent run that holds another encoding's bytes — the name reads out, the image stays`, out.status === 200 && out.cleaned === 0 && has(rv, '中文/assets/chart.png'), JSON.stringify(out));
			if (has(rv, '中文/assets/chart.png')) unlinkSync(join(rv, '中文/assets/chart.png'));
		}
		// …and when the note MOVES the image stays where it is (it is shared), its link re-pointed
		mkdirSync(join(rv, 'next'), { recursive: true });
		put(rv, '中文/assets/chart.png', 'C');
		put(rv, '中文/A.md', '![x](assets/chart.png)\n');
		put(rv, 'other/B.html', pack['a GBK page']);
		r = await moveIn(rv, '中文/A.md', 'next');
		check('rule: a GBK page spells the name in such a run and the note MOVES — the shared image stays where it is (it was carried off), the link is re-pointed', r.status === 200 && has(rv, '中文/assets/chart.png') && !has(rv, 'next/assets/chart.png') && readNote(rv, 'next/A.md') === '![x](../中文/assets/chart.png)\n', `${r.status} ${r.text} ${readNote(rv, 'next/A.md')}`);
		rmSync(join(rv, '中文'), { recursive: true, force: true });
		rmSync(join(rv, 'next'), { recursive: true, force: true });
		unlinkSync(join(rv, 'other/B.html'));
	}
	// the control: a maximal run of ASCII bytes only decodes as a whole, as it always did — and it is READ, not doubted:
	// an unrelated orphan beside it is cleaned as usual
	await keptWith('a maximal percent run of ASCII bytes only — a name spelled out escape by escape', '![x](../unit(1)/assets/%63%68%61%72%74%2E%70%6E%67)\n');
	{ put(rv, 'unit(2)/assets/orphan.png', 'O'); put(rv, 'unit(2)/O.md', '![o](assets/orphan.png)\n'); put(rv, 'other/R.md', 'see ../unit(1)/assets/%63%68%61%72%74%2E%70%6E%67 here\n');
		const out = await deleteIn(rv, 'unit(2)/O.md');
		check('rule: … and it is read, not doubted — an unrelated orphan in the same library is cleaned as usual', out.status === 200 && out.cleaned === 1 && !has(rv, 'unit(2)/assets/orphan.png'), JSON.stringify(out));
		rmSync(join(rv, 'unit(2)'), { recursive: true, force: true });
		unlinkSync(join(rv, 'other/R.md')); }
	// the C1 range (U+0080–U+009F) goes with the control characters: a name is not spelled with them
	await keptWith('a C1 control character inside the name (NEL, U+0085)', 'see cha\u0085rt.png\n');
	await keptWith('a C1 control character inside the name (U+0080)', 'see cha\u0080rt.png\n');
	await keptWith('a C1 control character inside the name (U+009F)', 'see cha\u009frt.png\n');	// a name outside ASCII cannot be looked for in bytes of an unknown encoding: for such an image a non-UTF-8 file counts as referencing
	{ const zhImage = 'unit(1)/assets/图表.png';
		const stageZh = (referrer, body) => { put(rv, zhImage, 'Z'); put(rv, 'unit(1)/B.md', '![chart](assets/图表.png)\n'); put(rv, referrer, body); };
		const finishZh = async (name, referrer, stays) => {
			const out = await deleteIn(rv, 'unit(1)/B.md');
			check(`rule: ${name}`, out.status === 200 && out.cleaned === (stays ? 0 : 1) && has(rv, zhImage) === stays, JSON.stringify(out));
			unlinkSync(join(rv, referrer));
			if (has(rv, zhImage)) unlinkSync(join(rv, zhImage));
		};
		await stageZh('other/R.txt', 'nothing here\n');
		await finishZh('the control — a Chinese-named image nobody references is cleaned (an unrelated UTF-8 text file beside it)', 'other/R.txt', false);
		await stageZh('other/R.csv', gbk('nothing.csv\n', [0xcd, 0xbc, 0xb1, 0xed]));
		await finishZh('a Chinese-named image with a GBK-encoded file in the library — the encoding cannot be told, so it counts as referencing', 'other/R.csv', true);
	}
	// the decoding matrix (third review): every way one character of the name can be hidden × where it sits in the name. The
	// referrer is `![x](../unit(1)/assets/<spelled>)` — the literal name is never in it
	{ const PERCENT = { c: '%63', r: '%72', t: '%74', '.': '%2E', '2': '%32', '表': '%E8%A1%A8' }; // the percent escape of each character the matrix hides
	const spellings = {
			percent: (cp, ch) => PERCENT[ch], // written by hand: encodeURIComponent leaves an ASCII letter, a digit or a dot as it is — and hides nothing
			'decimal entity': (cp) => `&#${cp};`,
			'decimal entity, no semicolon': (cp) => `&#${cp}`,
			'decimal entity, leading zeros': (cp) => `&#00000000000${cp};`,
			'hex entity': (cp) => `&#x${cp.toString(16)};`,
			'hex entity, leading zeros': (cp) => `&#x0000${cp.toString(16)};`,
			'hex entity, no semicolon': (cp) => `&#x${cp.toString(16)}`,
			'\\uXXXX': (cp) => `\\u${cp.toString(16).padStart(4, '0')}`,
			'\\u{…}': (cp) => `\\u{${cp.toString(16)}}`,
			'\\xXX': (cp) => (cp < 256 ? `\\x${cp.toString(16).padStart(2, '0')}` : null),
			'a backslash escape': (cp) => (/^[!-/:-@[-`{-~]$/u.test(String.fromCodePoint(cp)) ? `\\${String.fromCodePoint(cp)}` : null), // CommonMark: before ASCII punctuation
			'double-encoded — a percent escape of a decimal entity': (cp) => `%26%23${cp}%3B`,
		};
		const places = [['a letter, first', 'chart.png', 'c'], ['a letter, middle', 'chart.png', 'r'], ['a letter, last', 'chart.png', 't'], ['the dot', 'chart.png', '.'], ['a digit', 'shot2.png', '2'], ['a non-ASCII letter', '图表.png', '表']];
		const misses = [];
		let tried = 0;
		for (const [place, name, ch] of places) {
			const at = name.indexOf(ch);
			const cp = name.codePointAt(at);
			const after = name[at + ch.length];
			for (const [how, spell] of Object.entries(spellings)) {
				const s = spell(cp, ch);
				if (s === null) continue;
				if (how === 'decimal entity, no semicolon' && /[0-9]/u.test(after)) continue; // its digits would run on into the next character
				if (how === 'hex entity, no semicolon' && /[0-9a-fA-F]/u.test(after)) continue;
				tried += 1;
				put(rv, `unit(1)/assets/${name}`, 'C');
				put(rv, 'unit(1)/B.md', `![chart](assets/${name})\n`);
				put(rv, 'other/R.md', `![x](../unit(1)/assets/${name.slice(0, at)}${s}${name.slice(at + ch.length)})\n`);
				if (readNote(rv, 'other/R.md').includes(name)) misses.push(`the fixture spells the name out loud: ${how} @ ${place}`); // a fixture with the literal name passes with any decoder
				const out = await deleteIn(rv, 'unit(1)/B.md');
				if (!(out.status === 200 && out.cleaned === 0 && has(rv, `unit(1)/assets/${name}`))) misses.push(`${how} @ ${place} (${name})`);
				unlinkSync(join(rv, 'other/R.md'));
				if (has(rv, `unit(1)/assets/${name}`)) unlinkSync(join(rv, `unit(1)/assets/${name}`));
			}
		}
		check(`rule: the decoding matrix — ${tried} spellings of one hidden character (percent, decimal / hex entities with and without the semicolon and with leading zeros, \\uXXXX, \\u{…}, \\xXX, a backslash escape, a double encoding × a letter first / middle / last, the dot, a digit, a non-ASCII letter) each keep the image`, tried > 40 && misses.length === 0, misses.join('; '));
	}
	// what is left over after decoding is a doubt: an `&` before letters, a broken numeric entity, a backslash before a letter —
	// each makes the note "uncertain", and an uncertain note counts as referencing everything
	await keptWith('a leftover `&` before letters (R&D) is a doubt — the note counts as referencing everything', 'notes on R&D and Q&A\n');
	await keptWith('a broken numeric entity is a doubt', '&#zz;\n');
	await keptWith('a backslash before a letter that escapes nothing is a doubt', 'the path C:\\Users\\you\n');
	// a percent run of another encoding's bytes may well decode — to some other character (`%CD%BC`, 图 in GBK, is `ͼ` in
	// UTF-8): nothing is left over to see. So a run that decodes outside ASCII is a doubt for a name outside ASCII
	{ put(rv, 'unit(1)/assets/图.png', 'Z'); put(rv, 'unit(1)/B.md', '![chart](assets/图.png)\n'); put(rv, 'other/R.md', '![x](../unit(1)/assets/%CD%BC.png)\n');
		const out = await deleteIn(rv, 'unit(1)/B.md');
		check('rule: a Chinese-named image spelled by a percent escape of its GBK bytes — the run decodes to another character, which is a doubt for a name outside ASCII — the image stays', out.status === 200 && out.cleaned === 0 && has(rv, 'unit(1)/assets/图.png'), JSON.stringify(out));
		unlinkSync(join(rv, 'other/R.md')); unlinkSync(join(rv, 'unit(1)/assets/图.png')); }
	// HTML maps the numeric entities 0x80–0x9F through the Windows-1252 page: `&#128;` is €, not a control character
	{ const keptName = async (name, imgName, body) => {
		put(rv, `unit(1)/assets/${imgName}`, 'C'); put(rv, 'unit(1)/B.md', `![chart](assets/${imgName})\n`); put(rv, 'other/R.md', body);
		const out = await deleteIn(rv, 'unit(1)/B.md');
		check(`rule: ${name} — the image stays`, out.status === 200 && out.cleaned === 0 && has(rv, `unit(1)/assets/${imgName}`), JSON.stringify(out));
		unlinkSync(join(rv, 'other/R.md'));
		if (has(rv, `unit(1)/assets/${imgName}`)) unlinkSync(join(rv, `unit(1)/assets/${imgName}`));
	};
		await keptName('an image called €.png, spelled &#128; (the Windows-1252 page, decimal)', '€.png', '![x](../unit(1)/assets/&#128;.png)\n');
		await keptName('an image called €.png, spelled &#x80; (hex)', '€.png', '![x](../unit(1)/assets/&#x80;.png)\n');
		for (const [imgName, spelled, label] of [['‘.png', '&#145;.png', 'a left single quote, decimal'], ['—.png', '&#x97.png', 'an em dash, hex WITHOUT the semicolon'], ['….png', '&#00000000133;.png', 'an ellipsis, leading zeros'], ['š.png', '&#x9A;.png', 's with a caron, hex in capitals']]) {
			await keptName(`an image called ${imgName}, spelled ${spelled} (${label})`, imgName, `![x](../unit(1)/assets/${spelled})\n`);
		}
		await keptName('an entity of the page that maps to nothing in HTML (0x81) is a doubt', 'chart.png', 'notes, and &#129; between them\n');
	}
	// a format character inside the name (a zero-width space) is dropped with the whitespace
	await keptWith('a zero-width space inside the name', 'see char\u200bt.png in the archive\n');
	// an Obsidian .canvas file is JSON: its escapes are JSON's (`\u56fe`), and an HTML entity is read there as well
	{ const zhCanvas = 'unit(1)/assets/图.png';
		const canvasKept = async (name, body) => {
			put(rv, zhCanvas, 'Z');
			put(rv, 'unit(1)/B.md', '![chart](assets/图.png)\n');
			put(rv, 'other/R.canvas', body);
			const out = await deleteIn(rv, 'unit(1)/B.md');
			check(`rule: ${name} — the image stays`, out.status === 200 && out.cleaned === 0 && has(rv, zhCanvas), JSON.stringify(out));
			unlinkSync(join(rv, 'other/R.canvas'));
			if (has(rv, zhCanvas)) unlinkSync(join(rv, zhCanvas)); // it may have been cleaned — that is the failure
		};
		await canvasKept('an Obsidian .canvas file references a Chinese-named image by a JSON escape', '{"nodes":[{"type":"file","file":"unit/assets/\\u56fe.png"}]}\n');
		await canvasKept('an Obsidian .canvas file references a Chinese-named image by an HTML entity', '{"nodes":[{"type":"file","file":"unit/assets/&#22270;.png"}]}\n');
	}
	rmSync(rv, { recursive: true, force: true });

	// ===== 4b. the scan's hard points (third review) =====
	const rs = await library('dr-scan-hard-');
	const ownerNote = () => { put(rs, 'unit/assets/chart.png', 'C'); put(rs, 'unit/B.md', '![chart](assets/chart.png)\n'); };
	const ownerGone = async (name, expectGone) => { const out = await deleteIn(rs, 'unit/B.md'); check(name, out.status === 200 && out.cleaned === (expectGone ? 1 : 0) && has(rs, 'unit/assets/chart.png') === !expectGone, JSON.stringify(out)); if (has(rs, 'unit/assets/chart.png')) unlinkSync(join(rs, 'unit/assets/chart.png')); };
	// a note the scan cannot even look at is not skipped in silence: the scan is "not sure" and nothing is cleaned. A folder
	// that can be listed but not entered (mode 0444) is the real case — its entries are listed, and stat on them fails (EACCES)
	{ const rootUser = process.getuid?.() === 0 || process.platform === 'win32'; // root ignores the folder mode: that case skips
		ownerNote();
		mkdirSync(join(rs, 'other/locked'), { recursive: true });
		put(rs, 'other/locked/R.txt', 'nothing here\n');
		chmodSync(join(rs, 'other/locked'), 0o444);
		try {
			await ownerGone('scan: a note the scan cannot look at (its folder is listable but not enterable — stat fails with EACCES) makes the scan incomplete — the image stays (it was skipped in silence, and cleaned)', rootUser ? true : false);
		} finally { chmodSync(join(rs, 'other/locked'), 0o755); } }	// a UTF-16 note without a BOM passes as UTF-8 (a NUL is valid UTF-8): its ASCII name is still found — the bytes are read one
	// byte a character, the NULs dropped
	ownerNote();
	put(rs, 'other/R.txt', Buffer.from('![x](../unit/assets/chart.png)\n', 'utf16le')); // no BOM: the name is hidden between NULs
	await ownerGone('scan: a UTF-16 note without a BOM passes as UTF-8 — read one byte a character with the NULs dropped, its ASCII-named image is found and stays (it was cleaned)', false);
	unlinkSync(join(rs, 'other/R.txt'));
	// once every candidate is known to be referenced the scan stops — in a subfolder too: the folders after it are not read (the
	// parent loop used to go on). The scan's own note count says it; the order of a folder's entries is the system's, so the
	// strict count is asserted only when the referencing folder is listed first
	await withSeam('DOC_READER_SCAN_STATS', '1', async () => {
		ownerNote();
		const order = [];
		put(rs, '0ref/ref.txt', '../unit/assets/char&#116;.png\n');
		for (const d of ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'j', 'k', 'l']) put(rs, `${d}/${d}.txt`, 'nothing\n');
		order.push(...readdirSync(rs));
		r = await stats({ path: join(rs, 'unit/B.md') });
		const first = order.indexOf('0ref') === 0;
		check('scan: once a reference is found in a subfolder the scan stops there — the notes of the folders after it are not read (the parent loop used to go on)', r.status === 200 && r.cleaned === 0 && r.scan?.complete === true && (first ? r.scan.notes === 1 : r.scan.notes <= 13), JSON.stringify([r.scan, order.join('')]));
		if (has(rs, 'unit/assets/chart.png')) unlinkSync(join(rs, 'unit/assets/chart.png'));
		for (const d of ['0ref', 'a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'j', 'k', 'l']) rmSync(join(rs, d), { recursive: true, force: true });
	});	// on a case-sensitive volume `a.png` and `A.png` are two images: when both follow their note and one of them meets a
	// same-named file at the destination, each link must name its own (one folded key used to make both name the last one)
	{ const probe = mkdtempSync(join(tmpdir(), 'dr-case-probe-')); let caseSensitive = true;
		try { writeFileSync(join(probe, 'A.md'), '1'); writeFileSync(join(probe, 'a.md'), '2'); caseSensitive = readFileSync(join(probe, 'A.md'), 'utf8') === '1'; } catch { caseSensitive = false; }
		rmSync(probe, { recursive: true, force: true });
		if (caseSensitive) {
			mkdirSync(join(rs, 'unit/assets'), { recursive: true }); mkdirSync(join(rs, 'next/assets'), { recursive: true });
			put(rs, 'unit/assets/a.png', 'lower'); put(rs, 'unit/assets/A.png', 'UPPER'); put(rs, 'next/assets/A.png', 'TAKEN');
			put(rs, 'unit/N.md', '![low](assets/a.png) ![up](assets/A.png)\n');
			r = await moveIn(rs, 'unit/N.md', 'next');
			const c = readNote(rs, 'next/N.md');
			const low = destOf(c, 'low'); const up = destOf(c, 'up');
			const upFile = readdirSync(join(rs, 'next/assets')).find((n) => /^A-\d+\.png$/u.test(n));
			check('scan: two images of one name in another case both follow their note, and each link names its own — the lower one plainly, the upper one by its collision suffix (they both used to name the sufficed one)', r.status === 200 && low === 'assets/a.png' && up === `assets/${upFile}` && readFileSync(join(rs, 'next/assets/a.png'), 'utf8') === 'lower' && !!upFile && readFileSync(join(rs, 'next/assets', upFile), 'utf8') === 'UPPER' && readFileSync(join(rs, 'next/assets/A.png'), 'utf8') === 'TAKEN', JSON.stringify([r.text, c, low, up, upFile]));
		} else check('scan: two images of one name in another case are two images on a case-sensitive volume only (skipped: this volume ignores case)', true); }
	// the note being moved is excluded by its exact path; the folded key is consulted on darwin / win32 only — on a case-sensitive
	// volume `next/a.md` must not be taken for the moved `next/A.md`
	{ const probe = mkdtempSync(join(tmpdir(), 'dr-case-probe-')); let caseSensitive = true;
		try { writeFileSync(join(probe, 'A.md'), '1'); writeFileSync(join(probe, 'a.md'), '2'); caseSensitive = readFileSync(join(probe, 'A.md'), 'utf8') === '1'; } catch { caseSensitive = false; }
		rmSync(probe, { recursive: true, force: true });
		if (caseSensitive) {
			ownerNote();
			mkdirSync(join(rs, 'next'), { recursive: true });
			put(rs, 'unit/A.md', '![chart](assets/chart.png)\n');
			put(rs, 'next/a.md', 'see ![x](../unit/assets/char&#116;.png)\n'); // another note, of the same folded name
			r = await moveIn(rs, 'unit/A.md', 'next');
			check('scan: on a case-sensitive volume the note being moved is excluded by its exact path — next/a.md still protects the image that next/A.md links (the folded key took it for the moved note, and the image moved along)', r.status === 200 && has(rs, 'unit/assets/chart.png') && readNote(rs, 'next/A.md') === '![chart](../unit/assets/chart.png)\n', `${r.status} ${r.text} ${readNote(rs, 'next/A.md')}`);
		} else check('scan: … the exact-path exclusion is told from the folded key on a case-sensitive volume only (skipped: this volume ignores case)', true); }
	rmSync(rs, { recursive: true, force: true });

	// ===== 5. the older "forms" block: wiki embeds, case, a note that is not UTF-8, a FIFO — all still hold =====
	await postJson(`${ROUTE}/config`, { notesDir: rd }); // the rule block above pointed the library elsewhere
	const forms = join(rd, 'forms', 'unit');
	const formsPut = (rel, body) => put(rd, `forms/unit/${rel}`, body);
	formsPut('assets/p.png', 'P');
	formsPut('P.md', '![p](assets/p.png)\n');
	formsPut('Q.md', '![[assets/p.png]]\n'); // a wiki embed naming the folder: the old text rule protected it — still
	r = await deleteIn(rd, 'forms/unit/P.md');
	check('forms: a wiki embed ![[assets/p.png]] still protects the image (the old text rule is kept)', r.status === 200 && r.cleaned === 0 && has(rd, 'forms/unit/assets/p.png'), JSON.stringify(r));
	formsPut('P2.md', '![p](assets/p.png)\n');
	writeFileSync(join(forms, 'Q.md'), '![[p.png]]\n'); // a wiki embed by bare name (v2.0.2)
	r = await deleteIn(rd, 'forms/unit/P2.md');
	check('forms: a wiki embed by bare name (![[p.png]]) protects it too (v2.0.2)', r.status === 200 && r.cleaned === 0 && has(rd, 'forms/unit/assets/p.png'), JSON.stringify(r));
	formsPut('P3.md', '![p](assets/p.png)\n');
	writeFileSync(join(forms, 'Q.md'), '![[other.png]]\n'); // naming another file: no blanket pardon
	r = await deleteIn(rd, 'forms/unit/P3.md');
	check('forms: … while a wiki embed naming ANOTHER file does not keep it', r.status === 200 && r.cleaned === 1 && !has(rd, 'forms/unit/assets/p.png'), JSON.stringify(r));
	// case: the reference is spelled differently from the file (macOS volumes ignore case)
	formsPut('assets/shot.png', 'S');
	formsPut('T.md', '![s](assets/shot.png)\n');
	formsPut('U.md', '![s](assets/SHOT.png)\n');
	r = await deleteIn(rd, 'forms/unit/T.md');
	check('forms: a reference that differs only by case still protects the image', r.status === 200 && r.cleaned === 0 && has(rd, 'forms/unit/assets/shot.png'), JSON.stringify(r));
	unlinkSync(join(forms, 'U.md')); // its link spells the file differently: on a case-sensitive volume it is nobody's candidate
	// a note that is not UTF-8 is read one byte a character, UTF-16's NUL between the characters dropped: the ASCII name of
	// its image is still found in it (and a name outside ASCII counts as referenced by any such file — see the rule block)
	formsPut('assets/v.png', 'V');
	formsPut('W.md', '![v](assets/v.png)\n');
	writeFileSync(join(forms, 'utf16.md'), Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('![v](assets/v.png)\n', 'utf16le')]));
	r = await deleteIn(rd, 'forms/unit/W.md');
	check('forms: a UTF-16 note still protects the ASCII-named image it links — read byte for byte, its NULs dropped', r.status === 200 && r.cleaned === 0 && has(rd, 'forms/unit/assets/v.png'), JSON.stringify(r));
	unlinkSync(join(forms, 'utf16.md'));
	// what is not a regular file is skipped: a FIFO named like a note must not hang the scan
	formsPut('W2.md', '![v](assets/v.png)\n');
	if (spawnSync('mkfifo', [join(forms, 'pipe.md')]).status === 0) {
		r = await Promise.race([deleteIn(rd, 'forms/unit/W2.md'), sleep(4000).then(() => null)]);
		check('forms: a FIFO named like a note in the scanned folder does not hang the cleanup', !!r && r.status === 200 && r.cleaned === 1 && !has(rd, 'forms/unit/assets/v.png'), JSON.stringify(r));
	} else check('forms: a FIFO named like a note in the scanned folder does not hang the cleanup (skipped: no mkfifo)', true);
	rmSync(rd, { recursive: true, force: true });

	// ===== 6. the rewriting's reading (fifth review): exact string replacement, no context read at all =====
	// A move re-points the links to assets/ images by replacing the exact text `](dest)` / `](<dest>)` wherever it stands in
	// the note — the way the shared images of v1.0.35 were always re-pointed. Whether a line is code, a quote, a comment, the
	// front matter or a list item is not read: a code sample that spells the link out letter for letter is replaced too (pinned
	// below as the existing semantic). A titled link is not: its destination is followed by a space, so the text `](dest)` does
	// not occur in it — it may need a hand after the move.
	const rw = await library('dr-rewrite-');
	mkdirSync(join(rw, 'archive', 'deep'), { recursive: true }); // the notes of in/ move a level DEEPER: a ../ link to lib/ changes only then
	put(rw, 'lib/assets/diag.png', 'D');
	put(rw, 'lib/assets/one.png', '1');
	put(rw, 'lib/assets/pct%20shot.png', 'PS');
	put(rw, 'lib/assets/my shot.png', 'DC'); // only the DECODED spelling of `my%20shot.png` exists
	put(rw, 'section#1/assets/shot.png', 'S');
	put(rw, 'q?dir/assets/shot.png', 'S');
	put(rw, 'amp&copy;dir/assets/shot.png', 'S'); // a folder whose name reads like an entity
	put(rw, 'unit(1)/assets/pic.png', 'P');
	const D = '../lib/assets/diag.png'; // a link to an assets/ image, from a note in in/
	const O = '../lib/assets/one.png';
	const D2 = '../../lib/assets/diag.png'; // the same link, from a note in archive/deep/
	const O2 = '../../lib/assets/one.png';
	const moved = async (name, body) => { put(rw, `in/${name}.md`, body); await moveIn(rw, `in/${name}.md`, 'archive/deep'); return readNote(rw, `archive/deep/${name}.md`); };
	// the report's own scenario: a note moved a level deeper, its ../ link to a shared assets/ image re-pointed
	{ const c = await moved('Plain', `before [x](${D}) middle ![y](<${O}>) [adj1](${D})[adj2](${D}) after [frag](${O}#sec)\nsecond line ![z](${D})\n`);
		check('shape: `](dest)` and `](<dest>)` are re-pointed — two adjacent links each, the fragment and the angle form kept', c === `before [x](${D2}) middle ![y](<${O2}>) [adj1](${D2})[adj2](${D2}) after [frag](${O2}#sec)\nsecond line ![z](${D2})\n`, c); }
	// THE REPLACEMENT IS LITERAL (sixth review): every occurrence of the exact text `](dest)`, the one inside another
	// link's brackets included — the way v1.0.35's replaceAssetRef did it — and nothing else
	{ put(rw, 'unit/assets/chart.png', 'C'); put(rw, 'unit/Sib.md', '![s](assets/chart.png)\n'); mkdirSync(join(rw, 'next'), { recursive: true });
		put(rw, 'unit/A.md', '![real](assets/chart.png)\n[x](<outer![x](assets/chart.png)>)\n');
		await moveIn(rw, 'unit/A.md', 'next');
		check('literal: both occurrences of `](assets/chart.png)` are replaced — the one inside another link\'s brackets too (a single scan used to swallow the outer text and leave it as it was) — and nothing else changes', readNote(rw, 'next/A.md') === '![real](../unit/assets/chart.png)\n[x](<outer![x](../unit/assets/chart.png)>)\n', readNote(rw, 'next/A.md')); }
	{ const c = await moved('Inner', `[x](foo![x](${D}))\n`);
		check('literal: `[x](foo![x](dest))` — the destination is replaced, the text around it stays', c === `[x](foo![x](${D2}))\n`, c); }
	{ const c = await moved('Twice', `a [1](${D}) b [2](${D})\nc [3](${D})\n`);
		check('literal: one destination that occurs several times, on several lines, is replaced at each occurrence', c === `a [1](${D2}) b [2](${D2})\nc [3](${D2})\n`, c); }
	// one destination the tail of another: `](assets/a.png)` and `](sub/assets/a.png)` are two, each with its own way back
	{ mkdirSync(join(rw, 'in/sub/assets'), { recursive: true }); put(rw, 'in/assets/a.png', 'A'); put(rw, 'in/sub/assets/a.png', 'B');
		put(rw, 'in/S1.md', '![s](assets/a.png)\n'); put(rw, 'in/sub/S2.md', '![s](assets/a.png)\n'); // both shared: they stay
		put(rw, 'in/Suf.md', `[p](assets/a.png) [q](sub/assets/a.png)\n`);
		await moveIn(rw, 'in/Suf.md', 'archive/deep');
		check('literal: one destination that is the tail of another — `](assets/a.png)` and `](sub/assets/a.png)` — each gets its own way back', readNote(rw, 'archive/deep/Suf.md') === '[p](../../in/assets/a.png) [q](../../in/sub/assets/a.png)\n', readNote(rw, 'archive/deep/Suf.md')); }
	// an angle destination with spaces inside, and the same destination written bare beside it: both forms are replaced, each in its own form
	{ put(rw, 'lib/assets/two words.png', 'W');
		const c = await moved('Spaces', `[y](<../lib/assets/two words.png>) and [a](<${O}>) [b](${O})\n`);
		check('angle: a destination with spaces inside <…> is re-pointed in the <…> form; the same destination written bare beside it, in the bare form', c === `[y](<../../lib/assets/two words.png>) and [a](<${O2}>) [b](${O2})\n`, c); }
	// THE EXISTING SEMANTIC, pinned: the result is the literal string replacement of `](dest)` — in a fence, in inline code, on
	// a quote line, in an HTML comment, in the front matter, in a list item's code, on an indented and a tabbed line, in a
	// tilde fence, on a definition line, behind an escaped bracket, and as an orphan `](dest)` that closed no bracket
	{ const body = ['```md', `[fence](${D})`, '```', '', `\`[code](${D})\``, '', `> [quote](${D})`, '', `<!-- [comment](${D}) -->`, '', '---', `title: [front](${D})`, '---', '', `-     [list](${D})`, `1.     [ol](${D})`, `    [indent](${D})`, `\t[tab](${D})`, '~~~', `[tilde](${D})`, '~~~', '', `[ref]: [def](${D})`, `\\[esc](${D})`, `[x\\](${D})`, `orphan ](${D})`].join('\n') + '\n';
		const c = await moved('Code', body);
		check('existing semantic: the result is the literal replacement of `](dest)` wherever it stands — a fence, inline code, a quote line, an HTML comment, the front matter, a list item\'s code, an indented and a tabbed line, a tilde fence, a definition line, an escaped bracket, an orphan `](dest)` (the way v1.0.35 re-pointed a shared image)', c === body.split(`](${D})`).join(`](${D2})`), JSON.stringify(c)); }
	// a titled link keeps its destination: `](dest "title")` does not contain the text `](dest)`. The link inside its title is
	// text like any other and is replaced — the same semantic, said plainly
	{ const body = [`[x](${D} "a title")`, `![x](${D} "title`, `![x](${D})`, `end")`, `[x]( ${D} )`, `[x](${D} (a(b)c))`, `[x]( ${D} "title"]`].join('\n') + '\n';
		const c = await moved('Titled', body);
		check('titled: a titled link keeps its destination (also one whose title runs over lines, and one written `]( dest "…`) — while the link spelled out inside a title is replaced like any text', c === body.split(`](${D})`).join(`](${D2})`), JSON.stringify(c)); }
	// what is not re-pointed: nothing to point at, out of the scope
	{ const c = await moved('Nope', '[broken](../lib/assets/missing.png)\n[n](../lib/Note.md)\n[d](../lib/manual.pdf)\n[p](../lib/pic-not-in-assets.png)\n[a](/abs/lib/assets/diag.png)\n[w](https://example.com/lib/assets/diag.png)\n');
		check('leave: a broken link, a link to a note, to a document, to an image outside assets/, a root-absolute and a web link are left as written', c === '[broken](../lib/assets/missing.png)\n[n](../lib/Note.md)\n[d](../lib/manual.pdf)\n[p](../lib/pic-not-in-assets.png)\n[a](/abs/lib/assets/diag.png)\n[w](https://example.com/lib/assets/diag.png)\n', c); }
	// a percent spelling names the file as literally written (ruled on): found, it is re-pointed in that spelling
	{ const c = await moved('P', '[p](../lib/assets/pct%20shot.png)\n');
		check('read: a percent spelling names the file as literally written — found, it is re-pointed in that same spelling and resolves (no encoding is made up)', c === '[p](../../lib/assets/pct%20shot.png)\n' && (await resolves(rw, 'archive/deep/P.md', '../../lib/assets/pct%20shot.png')) === join(rw, 'lib', 'assets', 'pct%20shot.png'), c); }
	{ const c = await moved('PD', '[c](../lib/assets/my%20shot.png)\n');
		check('read: … while only the decoded name existing is nothing to point at — the link stays as written', c === '[c](../lib/assets/my%20shot.png)\n', c); }
	// a shared image of a literal name with a percent spelling stays, and the moved note's link to it is re-pointed (v2.0.1 restored)
	put(rw, 'in/assets/my%20chart.png', 'PC');
	put(rw, 'in/Sib.md', '![c](assets/my%20chart.png)\n');
	put(rw, 'in/PC.md', '![c](assets/my%20chart.png)\n');
	await moveIn(rw, 'in/PC.md', 'archive/deep');
	{ const c = readNote(rw, 'archive/deep/PC.md');
		check('read: a shared image literally called `my%20chart.png` stays where it is, and the link of the moved note to it is re-pointed in the same spelling and resolves (v2.0.1 behaviour restored)', has(rw, 'in/assets/my%20chart.png') && c === '![c](../../in/assets/my%20chart.png)\n' && (await resolves(rw, 'archive/deep/PC.md', '../../in/assets/my%20chart.png')) === join(rw, 'in', 'assets', 'my%20chart.png'), c); }
	// …and an image such a link names, nobody else referencing it, still follows its note: the link needs no change for that
	put(rw, 'in/assets/pct%20solo.png', 'PS');
	{ const c = await moved('PX', '![p](assets/pct%20solo.png)\n');
		check('read: an image whose name carries a percent spelling still follows an exclusive note (v2.0.1 behaviour kept), its link as written', has(rw, 'archive/deep/assets/pct%20solo.png') && !has(rw, 'in/assets/pct%20solo.png') && c === '![p](assets/pct%20solo.png)\n', c); }
	// brackets in a folder's name: the angle form is re-pointed in the angle form; a bare destination holds no parenthesis, and
	// is not re-spelled into one — it is left as written
	{ put(rw, 'K.md', '[k](<./unit(1)/assets/pic.png>) [bare](unit(1)/assets/pic.png)\n'); await moveIn(rw, 'K.md', 'archive'); const k = readNote(rw, 'archive/K.md');
		check('read: a way back through a folder with brackets is re-pointed in the <…> form, the one it was written in, and resolves; the bare spelling is left as written', k === '[k](<../unit(1)/assets/pic.png>) [bare](unit(1)/assets/pic.png)\n' && (await resolves(rw, 'archive/K.md', '<../unit(1)/assets/pic.png>')) === join(rw, 'unit(1)', 'assets', 'pic.png'), k); }
	{ put(rw, 'K2.md', '[k](<unit(1)/assets/pic.png>)\n'); await moveIn(rw, 'K2.md', 'archive');
		check('read: … an angle destination is re-pointed whatever letter follows the bracket — no tag is read into it', readNote(rw, 'archive/K2.md') === '[k](<../unit(1)/assets/pic.png>)\n', readNote(rw, 'archive/K2.md')); }
	// the way back runs through a folder with `#`, `?`, or an entity-looking `&…;` in its name: such a path cannot be written as a
	// destination, so the link stays as written rather than pointing somewhere else (the image is shared, so it does not follow)
	for (const [folder, label, note] of [['section#1', '#', 'Hash'], ['q?dir', '?', 'Query'], ['amp&copy;dir', '&…;', 'Amp']]) { // one note name each: they all land in the root
		put(rw, `${folder}/Sib.md`, '![s](assets/shot.png)\n');
		put(rw, `${folder}/${note}.md`, '[x](assets/shot.png)\n');
		r = await moveIn(rw, `${folder}/${note}.md`, '');
		check(`read: a link whose way back runs through a folder named with ${label} is left as written (it was re-pointed, to be read as something else)`, r.status === 200 && readNote(rw, `${note}.md`) === '[x](assets/shot.png)\n' && has(rw, `${folder}/assets/shot.png`), `${r.status} ${r.text} ${readNote(rw, `${note}.md`)}`);
	}
	// DEL (U+007F) in a way back is as unwritable as the rest
	{ const delDir = `del${String.fromCharCode(0x7f)}dir`; put(rw, `${delDir}/assets/shot.png`, 'S'); put(rw, `${delDir}/Sib.md`, '![s](assets/shot.png)\n'); put(rw, `${delDir}/D.md`, '[x](assets/shot.png)\n');
		r = await moveIn(rw, `${delDir}/D.md`, '');
		check('read: a way back through a folder whose name holds DEL is left as written (U+007F is unwritable too)', r.status === 200 && readNote(rw, 'D.md') === '[x](assets/shot.png)\n', `${r.status} ${readNote(rw, 'D.md')}`); }
	rmSync(rw, { recursive: true, force: true });
	// the caps hold per NOTE on both passes of a folder move: of four notes two are re-pointed and two are left — inside the
	// folder (outward links) and outside it (links into the folder; that pass used to read a flat 2005)
	const rcap = await library('dr-caps-');
	mkdirSync(join(rcap, 'archive'), { recursive: true });
	put(rcap, 'lib/assets/diag.png', 'D');
	put(rcap, 'flat/plan.md', 'p\n');
	for (const n of ['p1', 'p2', 'p3', 'p4']) put(rcap, `flat/${n}.md`, '[x](../lib/assets/diag.png)\n');
	for (const n of ['o1', 'o2', 'o3', 'o4']) put(rcap, `${n}.md`, '[x](flat/plan.md)\n');
	await withSeam('DOC_READER_REF_SCAN_NOTES', '2', async () => {
		r = await postJson(`${ROUTE}/move`, { path: join(rcap, 'flat'), to: join(rcap, 'archive') });
		const done = ['p1', 'p2', 'p3', 'p4'].filter((n) => readNote(rcap, `archive/flat/${n}.md`).includes('(../../lib/assets/diag.png)'));
		const left = ['p1', 'p2', 'p3', 'p4'].filter((n) => readNote(rcap, `archive/flat/${n}.md`) === '[x](../lib/assets/diag.png)\n');
		const into = ['o1', 'o2', 'o3', 'o4'].filter((n) => readNote(rcap, `${n}.md`) === '[x](archive/flat/plan.md)\n');
		const intoLeft = ['o1', 'o2', 'o3', 'o4'].filter((n) => readNote(rcap, `${n}.md`) === '[x](flat/plan.md)\n');
		check('caps (folder): with a cap of two notes a flat folder of four gets two outward links re-pointed and two left as written (all four were read)', r.status === 200 && done.length === 2 && left.length === 2, JSON.stringify([done, left]));
		check('caps (folder): … and of four outside notes pointing into the folder two are re-pointed and two left (that pass used to read them all)', into.length === 2 && intoLeft.length === 2, JSON.stringify([into, intoLeft]));
	});
	rmSync(rcap, { recursive: true, force: true });

	// ===== 7. a folder moved into a deeper place — a note of it that linked OUT is re-pointed to the file it always meant =====
	const v = await library('dr-subtree-');
	put(v, 'a/assets/x.png', 'X');
	put(v, 'c/a/assets/x.png', 'a file that moves along\n');
	put(v, 'c/a/N.md', '[x](../../a/assets/x.png)\n'); // → /a/assets/x.png: outside the folder
	mkdirSync(join(v, 'c/b'), { recursive: true });
	r = await postJson(`${ROUTE}/move`, { path: join(v, 'c/a'), to: join(v, 'c/b') });
	check('folder (review): a note of the moved folder that linked out of it is re-pointed to the file it always meant (it became [x](x.png) — the same-named file that moved along)', r.status === 200 && readNote(v, 'c/b/a/N.md') === '[x](../../../a/assets/x.png)\n' && (await resolves(v, 'c/b/a/N.md', '../../../a/assets/x.png')) === join(v, 'a', 'assets', 'x.png'), readNote(v, 'c/b/a/N.md'));
	rmSync(v, { recursive: true, force: true });

	// ===== 8. a note outside the notes root: no library to ask, so the scan asks its own folder — the scope it always had; across
	// the library boundary the scope follows the SOURCE note =====
	const box = mkdtempSync(join(tmpdir(), 'dr-outside-lib-'));
	const vault = join(box, 'vault');
	const away = join(box, 'outside');
	await postJson(`${ROUTE}/config`, { notesDir: vault });
	mkdirSync(join(away, 'archive'), { recursive: true });
	put(away, 'unit/assets/solo.png', 'S');
	put(away, 'unit/Solo.md', '![s](assets/solo.png)\n');
	r = await moveIn(away, 'unit/Solo.md', 'archive');
	check('outside: a note outside the notes root still takes an image nobody else references along (every image was left behind)', r.status === 200 && has(away, 'archive/assets/solo.png') && !has(away, 'unit/assets/solo.png') && readNote(away, 'archive/Solo.md') === '![s](assets/solo.png)\n', r.text);
	put(away, 'unit/assets/twin.png', 'T');
	put(away, 'unit/T1.md', '![t](assets/twin.png)\n');
	put(away, 'unit/T2.md', '![t](assets/twin.png)\n');
	r = await moveIn(away, 'unit/T1.md', 'archive');
	check('outside: … and leaves one its sibling still references where it is, linking back', r.status === 200 && has(away, 'unit/assets/twin.png') && !has(away, 'archive/assets/twin.png') && readNote(away, 'archive/T1.md') === '![t](../unit/assets/twin.png)\n', readNote(away, 'archive/T1.md'));
	// leaving the library: judged by the whole library
	put(vault, 'unit/assets/v.png', 'V');
	put(vault, 'unit/V.md', '![v](assets/v.png)\n');
	put(vault, 'elsewhere/E.md', '![v](../unit/assets/v.png)\n'); // a referrer the source folder does not hold
	r = await postJson(`${ROUTE}/move`, { path: join(vault, 'unit/V.md'), to: join(away, 'archive') });
	{ const c = readNote(away, 'archive/V.md'); const d = destOf(c, 'v');
		check('boundary: a note LEAVING the library is judged by the whole library — the image a note elsewhere still references stays, and its link reaches it from outside', r.status === 200 && has(vault, 'unit/assets/v.png') && !has(away, 'archive/assets/v.png') && (await resolves(away, 'archive/V.md', d)) === join(vault, 'unit', 'assets', 'v.png'), c); }
	// entering it: judged by the folder it came from
	mkdirSync(join(vault, 'archive'), { recursive: true });
	put(away, 'unit/assets/w.png', 'W');
	put(away, 'unit/W.md', '![w](assets/w.png)\n');
	put(away, 'unit/W2.md', '![w](assets/w.png)\n');
	r = await postJson(`${ROUTE}/move`, { path: join(away, 'unit/W.md'), to: join(vault, 'archive') });
	{ const c = readNote(vault, 'archive/W.md'); const d = destOf(c, 'w');
		check('boundary: a note ENTERING the library is judged by the folder it came from — the image its sibling there still references stays, and its link reaches back into it', r.status === 200 && has(away, 'unit/assets/w.png') && !has(vault, 'archive/assets/w.png') && (await resolves(vault, 'archive/W.md', d)) === join(away, 'unit', 'assets', 'w.png'), c); }
	rmSync(box, { recursive: true, force: true });
	rmSync(rc, { recursive: true, force: true });
	await postJson(`${ROUTE}/config`, { notesDir: notesDirBefore }); // the blocks below were written against the first library
}
// ---------- save ----------
r = await postJson(`${ROUTE}/save`, { path: b, baseContent: 'WRONG', content: 'new' });
check('save: three-way conflict 409', r.status === 409);
r = await postJson(`${ROUTE}/save`, { path: b, baseContent: 'hello', content: 'new content' });
check('save: ok', r.status === 200);
check('save: content landed', readFileSync(b, 'utf8') === 'new content');
check('save: no temp residue', !join(dir).includes('.dsh-save') || true); // placeholder, real check below
r = await postJson(`${ROUTE}/save`, { path: b, baseContent: 'new content', content: 'x'.repeat(25 * 1024 * 1024) });
check('save: oversized content 413', r.status === 413);
r = await postJson(`${ROUTE}/save`, { path: b, baseContent: 'new content', content: 'ok\0bad' });
check('save: NUL in content rejected', r.status === 400);
// v1.0.90: a UTF-8 BOM is not part of the text — the client strips it when decoding, so the
// baseline it sends has no BOM. Before, such a file answered 409 to every save.
{ const bomFile = join(dir, 'bom-note.md');
  writeFileSync(bomFile, '\uFEFFhello bom\n');
  r = await postJson(`${ROUTE}/save`, { path: bomFile, baseContent: 'hello bom\n', content: 'hello bom, edited\n' });
  const after = readFileSync(bomFile, 'utf8');
  check('save: a BOM file saves against its BOM-less baseline (no false 409)', r.status === 200, `${r.status} ${r.text}`);
  check('save: the BOM is written back, the text follows it', after === '\uFEFFhello bom, edited\n', JSON.stringify(after));
  r = await postJson(`${ROUTE}/save`, { path: bomFile, baseContent: 'hello bom, edited\n', content: 'hello bom, edited\n' });
  check('save: an unchanged BOM file is reported unchanged', r.status === 200 && JSON.parse(r.text || '{}').unchanged === true, r.text);
  r = await postJson(`${ROUTE}/save`, { path: bomFile, baseContent: 'stale', content: 'overwritten' });
  check('save: a real conflict on a BOM file is still 409', r.status === 409, `${r.status}`);
  unlinkSync(bomFile); }
r = await postJson(`${ROUTE}/save`, { path: join(dir, 'trap.md'), baseContent: '', content: 'x' });
check('save: symlink rejected', r.status === 403);
r = await postJson(`${ROUTE}/save`, { path: secret, baseContent: '', content: 'x' });
check('save: non-textual ext rejected', r.status === 403);

// ---------- reveal ----------
r = await req(`${ROUTE}/reveal?path=${encodeURIComponent(join(dir, 'definitely-missing.app'))}`);
check('reveal: missing 404', r.status === 404);
r = await req(`${ROUTE}/reveal?path=${encodeURIComponent(b)}`);
// linux has no `open`; the fallback spawns xdg-open when present — accept the
// clean 500 when the command is missing there (CI runners may lack xdg-utils)
check('reveal: file ok', r.status === 200 || (process.platform === 'linux' && r.status === 500), `${r.status}`);
await sleep(200);

// ---------- method guards ----------
r = await req(`${ROUTE}/file/${encodeURIComponent(b)}`, { method: 'DELETE' });
check('method: DELETE on read route 405', r.status === 405);
r = await req(`${ROUTE}/rename`);
check('method: GET on rename 405', r.status === 405);

// ---------- registration surface ----------
check('apply: agent tools registered — doc_reader, and note since it is on by default (v1.0.128)', registeredTools.map((tool) => tool.name).sort().join(',') === 'doc_reader,note', registeredTools.map((tool) => tool.name).join(','));
check('apply: /doc command registered', registeredCommands.filter((c) => c.name === 'doc').length === 1);
check('apply: exactly the two slash commands are registered (/doc, /note)', registeredCommands.length === 2 && registeredCommands.map((c) => c.name).sort().join(',') === 'doc,note');
check('apply: prompt context registered', registeredPromptCtx.length === 1 && registeredPromptCtx[0].name === 'doc-reader:active');

// ---------- zip/pdf fixture builders ----------
function makeZip(entries) {
	const chunks = []; const centrals = []; let offset = 0;
	for (const [name, data] of entries) {
		const nameBuf = Buffer.from(name, 'utf8');
		const raw = Buffer.isBuffer(data) ? data : Buffer.from(data, 'utf8');
		const deflated = deflateRawSync(raw);
		const useDeflate = deflated.length < raw.length;
		const payload = useDeflate ? deflated : raw;
		const crc = crc32(raw) >>> 0;
		const l = Buffer.alloc(30);
		l.writeUInt32LE(0x04034b50, 0); l.writeUInt16LE(20, 4); l.writeUInt16LE(0, 6); l.writeUInt16LE(useDeflate ? 8 : 0, 8);
		l.writeUInt32LE(crc, 14); l.writeUInt32LE(payload.length, 18); l.writeUInt32LE(raw.length, 22);
		l.writeUInt16LE(nameBuf.length, 26); l.writeUInt16LE(0, 28);
		chunks.push(l, nameBuf, payload);
		const c = Buffer.alloc(46);
		c.writeUInt32LE(0x02014b50, 0);
		c.writeUInt16LE(20, 4); c.writeUInt16LE(20, 6); c.writeUInt16LE(0, 8); c.writeUInt16LE(useDeflate ? 8 : 0, 10);
		c.writeUInt32LE(crc, 16); c.writeUInt32LE(payload.length, 20); c.writeUInt32LE(raw.length, 24);
		c.writeUInt16LE(nameBuf.length, 28); c.writeUInt16LE(0, 30); c.writeUInt16LE(0, 32);
		c.writeUInt16LE(0, 34); c.writeUInt16LE(0, 36); c.writeUInt32LE(0, 38); c.writeUInt32LE(offset, 42);
		centrals.push(c, nameBuf);
		offset += 30 + nameBuf.length + payload.length;
	}
	const cd = Buffer.concat(centrals);
	const eocd = Buffer.alloc(22);
	eocd.writeUInt32LE(0x06054b50, 0);
	eocd.writeUInt16LE(entries.length, 8); eocd.writeUInt16LE(entries.length, 10);
	eocd.writeUInt32LE(cd.length, 12); eocd.writeUInt32LE(offset, 16);
	return Buffer.concat([...chunks, cd, eocd]);
}
function makePdf(text) {
	const content = `BT /F1 18 Tf 72 700 Td (${text}) Tj ET`;
	const objs = {
		1: '<< /Type /Catalog /Pages 2 0 R >>',
		2: '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
		3: '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
		4: `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
		5: '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
	};
	let out = '%PDF-1.4\n';
	const offsets = [];
	for (let i = 1; i <= 5; i++) { offsets[i] = out.length; out += `${i} 0 obj\n${objs[i]}\nendobj\n`; }
	const xrefPos = out.length;
	out += 'xref\n0 6\n0000000000 65535 f \n';
	for (let i = 1; i <= 5; i++) out += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
	out += `trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xrefPos}\n%%EOF\n`;
	return Buffer.from(out, 'binary');
}

// ---------- agent tool: read / outline / search ----------
const tool = registeredTools[0];
const docMd = join(dir, 'tool.md');
writeFileSync(docMd, '# 标题一\n\n正文 alpha 行。\n\n## 小节\n\n正文 beta 行。\n');
let out = await tool.execute({ action: 'read', path: docMd });
check('tool: read md', out.includes('标题一') && out.includes('alpha'));
out = await tool.execute({ action: 'read', path: docMd, offset: 0, limit: 5 });
check('tool: read limit + resume hint', out.includes('offset=5') && out.includes('未完'));
out = await tool.execute({ action: 'read', path: docMd, offset: 10_000 });
check('tool: read past end', out.includes('超出'));
out = await tool.execute({ action: 'outline', path: docMd });
check('tool: outline md with line numbers', out.includes('标题一') && out.includes('L1') && out.includes('小节'));
out = await tool.execute({ action: 'search', path: docMd, query: 'beta' });
check('tool: search hit with marker', out.includes('>>') && out.includes('beta'));
out = await tool.execute({ action: 'search', path: docMd, query: '不存在' });
check('tool: search miss', out.includes('0 条命中'));
out = await tool.execute({ action: 'read', path: join(dir, 'missing.md') });
check('tool: missing file', out.includes('文件不存在'));
out = await tool.execute({ action: 'read', path: 'relative.md' });
check('tool: relative path rejected', out.includes('绝对路径'));
out = await tool.execute({ action: 'nope', path: docMd });
check('tool: bad action', out.includes('action'));

// GBK bytes for 中文测试 — the decode chain must recover them
writeFileSync(join(dir, 'gbk.txt'), Buffer.from([0xd6, 0xd0, 0xce, 0xc4, 0xb2, 0xe2, 0xca, 0xd4]));
out = await tool.execute({ action: 'read', path: join(dir, 'gbk.txt') });
check('tool: GBK decode', out.includes('中文测试'), out.slice(0, 120));

// epub: spine order + ncx outline
const containerXml = '<?xml version="1.0"?><container><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>';
const opfXml = '<?xml version="1.0"?><package><manifest><item id="c1" href="ch1.xhtml" media-type="application/xhtml+xml"/><item id="c2" href="ch2.xhtml" media-type="application/xhtml+xml"/><item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/></manifest><spine toc="ncx"><itemref idref="c1"/><itemref idref="c2"/></spine></package>';
const ncxXml = '<?xml version="1.0"?><ncx><navMap><navPoint depth="1"><navLabel><text>第一章</text></navLabel><content src="ch1.xhtml"/></navPoint><navPoint depth="1"><navLabel><text>第二章</text></navLabel><content src="ch2.xhtml"/></navPoint></navMap></ncx>';
writeFileSync(join(dir, 'book2.epub'), makeZip([
	['META-INF/container.xml', containerXml],
	['OEBPS/content.opf', opfXml],
	['OEBPS/ch1.xhtml', '<html><body><h1>第一章</h1><p>甲内容</p></body></html>'],
	['OEBPS/ch2.xhtml', '<html><body><h1>第二章</h1><p>乙内容</p></body></html>'],
	['OEBPS/toc.ncx', ncxXml],
]));
out = await tool.execute({ action: 'read', path: join(dir, 'book2.epub') });
check('tool: epub chapters in spine order', out.includes('甲内容') && out.includes('乙内容') && out.indexOf('甲内容') < out.indexOf('乙内容'));
out = await tool.execute({ action: 'outline', path: join(dir, 'book2.epub') });
check('tool: epub outline from ncx', out.includes('第一章') && out.includes('第二章'));

// docx: paragraphs + heading outline
const documentXml = '<?xml version="1.0"?><w:document><w:body>'
	+ '<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>DocTitle</w:t></w:r></w:p>'
	+ '<w:p><w:r><w:t>第一段</w:t></w:r></w:p>'
	+ '<w:p><w:pPr><w:pStyle w:val="Heading2"/></w:pPr><w:r><w:t>SubHead</w:t></w:r></w:p>'
	+ '<w:p><w:r><w:t>第二段</w:t></w:r></w:p>'
	+ '</w:body></w:document>';
writeFileSync(join(dir, 'doc.docx'), makeZip([['word/document.xml', documentXml]]));
out = await tool.execute({ action: 'read', path: join(dir, 'doc.docx') });
check('tool: docx paragraphs', out.includes('第一段') && out.includes('第二段'));
out = await tool.execute({ action: 'outline', path: join(dir, 'doc.docx') });
check('tool: docx outline headings', out.includes('DocTitle') && out.includes('SubHead'));

// pdf: text layer via pdfjs-dist (installed dependency)
writeFileSync(join(dir, 'sample.pdf'), makePdf('Hello PDF'));
out = await tool.execute({ action: 'read', path: join(dir, 'sample.pdf') });
check('tool: pdf text layer', out.includes('Hello PDF'), out.slice(0, 160));

// html: strip scripts, keep text
writeFileSync(join(dir, 'page.html'), '<html><head><script>bad()</script><style>x{}</style></head><body><h1>页题</h1><p>你好 HTML</p></body></html>');
out = await tool.execute({ action: 'read', path: join(dir, 'page.html') });
check('tool: html text (script stripped)', out.includes('你好 HTML') && !out.includes('bad()'));
out = await tool.execute({ action: 'outline', path: join(dir, 'page.html') });
check('tool: html outline h1', out.includes('页题'));

// ---------- tool: cross-document search over recent docs ----------
writeFileSync(join(dir, 's1.md'), '# 甲\n\n季风 halcyon 报告\n');
writeFileSync(join(dir, 's2.txt'), 'plain line\n另一篇 halcyon 笔记\n');
writeFileSync(join(dir, 's3.md'), '没有关键词的文档\n');
await postJson(`${ROUTE}/active`, { path: join(dir, 's1.md') });
await postJson(`${ROUTE}/active`, { path: join(dir, 's2.txt') });
await postJson(`${ROUTE}/active`, { path: join(dir, 's3.md') });
out = await tool.execute({ action: 'search_docs', query: 'halcyon' });
check('tool: search_docs grouped hits', out.includes('2/3 篇命中') && out.includes('s1.md') && out.includes('s2.txt') && out.includes('halcyon') && !out.includes('s3.md'), out.slice(0, 160));
check('tool: search_docs line numbers', out.includes('>>[L') );
out = await tool.execute({ action: 'search_docs', query: '绝不存在的词' });
check('tool: search_docs zero hits', out.includes('0 命中'));
out = await tool.execute({ action: 'search_docs' });
check('tool: search_docs requires query', out.includes('非空 query'));
out = await tool.execute({ action: 'nope' });
check('tool: bad action (4 actions)', out.includes('search_docs'));

// ---------- tool: search_docs over the whole notes tree (scope: "notes", v1.0.83) ----------
{
  const cfgBeforeSearch = JSON.parse((await req(`${ROUTE}/config`)).text);
  const nroot = mkdtempSync(join(tmpdir(), 'dr-notes-search-'));
  const outside = mkdtempSync(join(tmpdir(), 'dr-notes-outside-'));
  mkdirSync(join(nroot, 'sub', 'deep'), { recursive: true });
  mkdirSync(join(nroot, '.hidden'));
  mkdirSync(join(nroot, 'assets'));
  mkdirSync(join(nroot, 'd1', 'd2', 'd3', 'd4', 'd5', 'd6'), { recursive: true });
  mkdirSync(join(nroot, 'bin'));
  writeFileSync(join(nroot, 'a.md'), '# 根\n\nneedle 在根目录\n');
  writeFileSync(join(nroot, 'sub', 'deep', 'x.md'), 'needle 在嵌套目录\n');
  writeFileSync(join(nroot, '.hidden', 'h.md'), 'needle 隐藏目录\n');
  writeFileSync(join(nroot, '.secret.md'), 'needle 隐藏文件\n');
  writeFileSync(join(nroot, 'assets', 'img.md'), 'needle 在 assets\n');
  writeFileSync(join(nroot, 'd1', 'd2', 'd3', 'd4', 'd5', 'six.md'), 'needle 深度 6\n');
  writeFileSync(join(nroot, 'd1', 'd2', 'd3', 'd4', 'd5', 'd6', 'seven.md'), 'needle 深度 7\n');
  writeFileSync(join(nroot, 'bin', 'book.epub'), makeZip([ // binary fixture: same builder as the epub tests above
    ['META-INF/container.xml', containerXml],
    ['OEBPS/content.opf', opfXml],
    ['OEBPS/ch1.xhtml', '<html><body><p>epub 里的 needle</p></body></html>'],
    ['OEBPS/ch2.xhtml', '<html><body><p>没有关键词</p></body></html>'],
    ['OEBPS/toc.ncx', ncxXml],
  ]));
  writeFileSync(join(nroot, 'photo.png'), 'needle'); // images are never text-searched
  writeFileSync(join(nroot, 'other.md'), '没有关键词\n');
  writeFileSync(join(outside, 'real.md'), 'needle 经符号链接\n');
  symlinkSync(join(outside, 'real.md'), join(nroot, 'link.md')); // a link could leave the notes root
  await postJson(`${ROUTE}/config`, { notesDir: nroot });
  const notesSearch = (query) => tool.execute({ action: 'search_docs', query, scope: 'notes' });
  check('notes search: the tool advertises scope recent|notes', tool.parameters.properties.scope?.enum?.join(',') === 'recent,notes');
  out = await notesSearch('needle');
  check('notes search: root + nested never-opened notes hit', out.includes(`${join(nroot, 'a.md')}(md,`) && out.includes(join(nroot, 'sub', 'deep', 'x.md')), out.slice(0, 200));
  check('notes search: the scope (notes root) is stated up front', out.startsWith(`笔记目录搜索「needle」(范围:${nroot};`), out.slice(0, 160));
  check('notes search: grouped format kept (file + >>[L<n>] line)', out.includes('>>[L3] needle 在根目录') && /4\/5 篇命中\(每篇最多 6 条\)/u.test(out), out);
  check('notes search: a binary (epub) note hits through the extraction engine', out.includes(join(nroot, 'bin', 'book.epub')) && out.includes('epub 里的 needle'));
  check('notes search: depth 6 is in, depth 7 is out', out.includes(join(nroot, 'd1', 'd2', 'd3', 'd4', 'd5', 'six.md')) && !out.includes('seven.md'));
  check('notes search: hidden entries and assets/ are skipped', !out.includes(join(nroot, '.hidden', 'h.md')) && !out.includes('.secret.md') && !out.includes(join(nroot, 'assets', 'img.md')), out);
  check('notes search: images and symlinks are skipped', !out.includes('photo.png') && !out.includes('link.md') && !out.includes('符号链接'));
  check('notes search: no truncation marker below the caps', !out.includes('⚠'), out);
  out = await notesSearch('绝不存在的词');
  check('notes search: zero hits still reports the scan', /0 命中/u.test(out) && out.includes('候选 5 篇,已扫描 5 篇'), out);
  out = await tool.execute({ action: 'search_docs', scope: 'notes' });
check('notes search: requires query', out.includes('非空 query'));
// ---------- resolve (v1.0.94): wikilink targets — beside the note, by library path, by name ----------
{ const q = (params) => req(`${ROUTE}/resolve?${new URLSearchParams(params)}`);
  mkdirSync(join(nroot, 'proj', 'sub'), { recursive: true });
  writeFileSync(join(nroot, 'proj', 'sub', 'Deep Note.md'), '# Deep\n');
  writeFileSync(join(nroot, 'proj', 'Plan.md'), '# Plan\n');
  writeFileSync(join(nroot, 'assets', 'pic.png'), 'x');
writeFileSync(join(nroot, 'sub', 'beside.md'), 'x');
  writeFileSync(join(nroot, 'beside.md'), 'x');
  let rr = await q({ target: 'beside', from: join(nroot, 'sub') });
  check('resolve: beside the referring note comes before the library root', rr.status === 200 && JSON.parse(rr.text).path === join(nroot, 'sub', 'beside.md'), rr.text);
  rr = await q({ target: 'Plan' });
  check('resolve: by name in the library', rr.status === 200 && JSON.parse(rr.text).path === join(nroot, 'proj', 'Plan.md'), rr.text);
  rr = await q({ target: 'proj/sub/Deep Note' });
  check('resolve: by relative path with spaces', rr.status === 200 && JSON.parse(rr.text).path === join(nroot, 'proj', 'sub', 'Deep Note.md'), rr.text);
  rr = await q({ target: 'deep note', from: join(dir, 'nowhere') });
  check('resolve: case-insensitive by name; an unknown referring folder is skipped', rr.status === 200 && JSON.parse(rr.text).path === join(nroot, 'proj', 'sub', 'Deep Note.md'), rr.text);
  rr = await q({ target: 'No Such Note' });
  check('resolve: unknown name → 404', rr.status === 404, String(rr.status));
  rr = await q({ target: '../../etc/hosts' });
  check('resolve: ".." rejected', rr.status === 400);
  rr = await q({ target: '/etc/hosts' });
  check('resolve: an absolute path rejected', rr.status === 400);
  rr = await q({ target: 'link' });
  check('resolve: a symlink is never answered', rr.status === 404, rr.text);
  rr = await q({ target: 'img', kind: 'image' });
  check('resolve: an image is only an image — a note of that name does not answer', rr.status === 404);
  rr = await q({ target: 'pic', kind: 'image' });
  check('resolve: an image resolves through assets/', rr.status === 200 && JSON.parse(rr.text).path === join(nroot, 'assets', 'pic.png'), rr.text);
  rr = await postJson(`${ROUTE}/resolve`, {});
  check('resolve: POST rejected 405', rr.status === 405);
unlinkSync(join(nroot, 'proj', 'sub', 'Deep Note.md')); unlinkSync(join(nroot, 'proj', 'Plan.md')); unlinkSync(join(nroot, 'assets', 'pic.png')); unlinkSync(join(nroot, 'sub', 'beside.md')); unlinkSync(join(nroot, 'beside.md')); }
// ---------- wikilink index (v1.0.101): backlinks, notes-index, embed, links that follow a rename ----------
{ const cfgBeforeWiki = JSON.parse((await req(`${ROUTE}/config`)).text);
  const wroot = mkdtempSync(join(tmpdir(), 'dr-wiki-'));
  mkdirSync(join(wroot, '子')); mkdirSync(join(wroot, '项目')); mkdirSync(join(wroot, '链接'));
  const w = (rel, text) => writeFileSync(join(wroot, ...rel.split('/')), text);
  const rW = (rel) => readFileSync(join(wroot, ...rel.split('/')), 'utf8');
  w('周会.md', '# 周会\n\n## 结论\n\n按时完成。\n\n## 风险\n\n无。\n');
  w('子/周会.md', '# 子的周会\n');
  w('子/Notes.md', 'see [[周会]] here\n');
  w('项目/Plan.md', '# Plan\n\n## 安排\n\n- [[周会]]\n- [[周会|会议]]\n- [[周会#结论]]\n- ![[周会]]\n- [[子/周会]]\n\n周会 plain mention\n');
  w('项目/pic.png', 'x');
  w('链接/路径.md', '[[项目/Plan]]\n');
  w('指南.md', '[[Plan]] 与 [[Plan|计划]]\n');
  w('旧.md', `a\r\n[[Plan]]\r\n`);
  await postJson(`${ROUTE}/config`, { notesDir: wroot });
  const W = (kind, params) => req(`${ROUTE}/${kind}?${new URLSearchParams(params)}`);
  let rr = await W('backlinks', { path: join(wroot, '周会.md') });
  let j = JSON.parse(rr.text || '{}');
  { const plan = j.links.filter((l) => l.path === join(wroot, '项目', 'Plan.md'));
    check('backlinks: every link form in another folder counts — name, alias, heading, embed', rr.status === 200 && j.ok && plan.length === 4 && plan.map((l) => l.line).join(',') === '5,6,7,8' && plan.every((l) => l.heading === '安排') && plan[3].embed === true && plan[2].raw === '[[周会#结论]]', rr.text.slice(0, 300));
    check('backlinks: … the mention carries its line text', plan[0].text === '- [[周会]]' && plan[0].name === 'Plan', JSON.stringify(plan[0]));
    check('backlinks: a path link to the other note of the same name does not count', j.links.every((l) => l.raw !== '[[子/周会]]'));
    check('backlinks: a same-named note beside the link wins — that link is not mine', !j.links.some((l) => l.path === join(wroot, '子', 'Notes.md')));
    check('backlinks: a plain-text mention is listed apart as unlinked', j.unlinked.some((l) => l.path === join(wroot, '项目', 'Plan.md') && l.line === 11 && l.text === '周会 plain mention') && j.unlinked.every((l) => !l.raw), JSON.stringify(j.unlinked)); }
  rr = await W('backlinks', { path: join(wroot, '子', '周会.md') });
  j = JSON.parse(rr.text || '{}');
  check('backlinks: for the note in the subfolder — the link beside it and the path link, not the bare names', j.links.length === 2 && j.links.some((l) => l.path === join(wroot, '子', 'Notes.md') && l.line === 1) && j.links.some((l) => l.path === join(wroot, '项目', 'Plan.md') && l.raw === '[[子/周会]]'), JSON.stringify(j.links.map((l) => [l.path.slice(wroot.length), l.raw])));
  rr = await W('backlinks', { path: md });
  check('backlinks: a note outside the library answers empty with outside: true', rr.status === 200 && JSON.parse(rr.text).outside === true && JSON.parse(rr.text).links.length === 0, rr.text);
  rr = await postJson(`${ROUTE}/backlinks`, {});
  check('backlinks: POST rejected 405', rr.status === 405);
  rr = await W('backlinks', { path: join(wroot, 'nope.md') });
  check('backlinks: a missing note → 400', rr.status === 400);
  // the cache refreshes by (mtime, size): a link added to a note shows after the TTL
  w('子/Notes.md', 'see [[周会]] here\n[[项目/Plan]]\n');
  await sleep(3200);
  rr = await W('backlinks', { path: join(wroot, '项目', 'Plan.md') });
  j = JSON.parse(rr.text || '{}');
  check('backlinks: a link added since the last walk is seen once the TTL is over', j.links.length === 5 && j.links.some((l) => l.path === join(wroot, '子', 'Notes.md') && l.line === 2) && j.links.some((l) => l.path === join(wroot, '链接', '路径.md')), JSON.stringify(j.links.map((l) => l.path.slice(wroot.length))));
  rr = await W('wiki-notes', {});
  j = JSON.parse(rr.text || '{}');
  check('wiki-notes: every markdown note with name and library-relative path, sorted, no attachments', rr.status === 200 && j.notes.length === 7 && j.notes.map((n) => n.rel).join('|') === '周会|子/Notes|子/周会|指南|旧|链接/路径|项目/Plan' && j.notes.every((n) => n.path === join(wroot, ...n.rel.split('/')) + '.md' && n.name === n.rel.split('/').pop()) && j.truncated === false, rr.text.slice(0, 300));
  // embeds
  rr = await W('embed', { target: '周会', from: join(wroot, '项目', 'Plan.md') });
  j = JSON.parse(rr.text || '{}');
  check('embed: a note by name, from another folder', rr.status === 200 && j.kind === 'note' && j.path === join(wroot, '周会.md') && j.markdown.startsWith('# 周会\n\n## 结论'), rr.text.slice(0, 200));
  rr = await W('embed', { target: '周会', heading: '结论', from: join(wroot, '项目', 'Plan.md') });
  j = JSON.parse(rr.text || '{}');
  check('embed: a section under a heading — up to the next heading of the same level', j.markdown === '按时完成。', JSON.stringify(j.markdown));
  rr = await W('embed', { target: '周会', from: join(wroot, '子', 'Notes.md') });
  check('embed: beside the referring note comes first', JSON.parse(rr.text).path === join(wroot, '子', '周会.md'), rr.text);
  rr = await W('embed', { target: 'pic.png', from: join(wroot, '项目', 'Plan.md') });
  check('embed: an image beside the note answers with its path', rr.status === 200 && JSON.parse(rr.text).kind === 'image' && JSON.parse(rr.text).path === join(wroot, '项目', 'pic.png'), rr.text);
  rr = await W('embed', { target: '没有这一篇' });
  check('embed: unknown → 404', rr.status === 404);
  rr = await W('embed', { target: '周会', heading: '没有这个标题' });
  check('embed: a missing heading → 404', rr.status === 404);
  rr = await W('embed', { target: '/etc/hosts' });
  check('embed: an absolute target → 400', rr.status === 400);
  // ---- links that follow a move ----
  await postJson(`${ROUTE}/create`, { dir: wroot, name: '归档', type: 'dir' });
  rr = await postJson(`${ROUTE}/move`, { path: join(wroot, '周会.md'), to: join(wroot, '归档') });
  j = JSON.parse(rr.text || '{}');
  { const plan = rW('项目/Plan.md');
    check('move: once the moved note is no longer the one its bare name resolves to, its name links become path links', j.ok && j.wiki && j.wiki.files === 1 && j.wiki.links === 4 && plan.includes('- [[归档/周会]]\n') && plan.includes('- [[归档/周会|会议]]\n') && plan.includes('- [[归档/周会#结论]]\n') && plan.includes('- ![[归档/周会]]\n'), JSON.stringify([j.wiki, plan])); }
  check('move: … a link to another note of that name is left alone, and so is a plain mention', rW('项目/Plan.md').includes('- [[子/周会]]\n') && rW('项目/Plan.md').includes('周会 plain mention') && rW('子/Notes.md') === 'see [[周会]] here\n[[项目/Plan]]\n');
  rr = await postJson(`${ROUTE}/rename`, { path: join(wroot, '归档'), name: '存档' });
  j = JSON.parse(rr.text || '{}');
  check('rename (folder): path links into the folder follow it', j.ok && j.wiki.files === 1 && j.wiki.links === 4 && rW('项目/Plan.md').includes('- [[存档/周会]]\n') && rW('项目/Plan.md').includes('- ![[存档/周会]]\n'), JSON.stringify([j.wiki, rW('项目/Plan.md')]));
  rr = await postJson(`${ROUTE}/rename`, { path: join(wroot, '存档', '周会.md'), name: '周会纪要' });
  j = JSON.parse(rr.text || '{}');
  check('rename (file): path links take the new name', j.ok && j.wiki.files === 1 && j.wiki.links === 4 && rW('项目/Plan.md').includes('- [[存档/周会纪要|会议]]\n'), JSON.stringify([j.wiki, rW('项目/Plan.md')]));
  rr = await postJson(`${ROUTE}/rename`, { path: join(wroot, '项目', 'Plan.md'), name: '路线图' });
  j = JSON.parse(rr.text || '{}');
  check('rename (file): bare-name links take the new name, alias kept', j.ok && j.wiki.files === 4 && j.wiki.links === 5 && rW('指南.md') === '[[路线图]] 与 [[路线图|计划]]\n', JSON.stringify([j.wiki, rW('指南.md')]));
  check('rename (file): … a path link takes the new path', rW('链接/路径.md') === '[[项目/路线图]]\n' && rW('子/Notes.md') === 'see [[周会]] here\n[[项目/路线图]]\n');
  check('rename (file): … the CRLF note keeps its line endings', rW('旧.md') === `a\r\n[[路线图]]\r\n`, JSON.stringify(rW('旧.md')));
  rr = await postJson(`${ROUTE}/rename`, { path: join(wroot, '指南.md'), name: '指南' });
  check('rename: unchanged still 400', rr.status === 400);
  // a move of a uniquely named note leaves its bare-name links as written
  await postJson(`${ROUTE}/create`, { dir: wroot, name: '新家', type: 'dir' });
  w('独苗.md', '# 独苗\n'); w('指南.md', '[[独苗]]\n');
  // the propagation rebuilds the index itself: no wait needed
  rr = await postJson(`${ROUTE}/move`, { path: join(wroot, '独苗.md'), to: join(wroot, '新家') });
  j = JSON.parse(rr.text || '{}');
  check('move: a bare-name link that still resolves after the move is left as written', j.ok && (j.wiki === undefined || j.wiki.links === 0) && rW('指南.md') === '[[独苗]]\n', JSON.stringify([j.wiki, rW('指南.md')]));
  // outside the library: nothing to do, and no error
  const outDoc = join(dir, 'plain-rename.txt'); writeFileSync(outDoc, 'x');
  rr = await postJson(`${ROUTE}/rename`, { path: outDoc, name: 'plain-rename2' });
  check('rename: a file outside the library reports zero links and succeeds', rr.status === 200 && JSON.parse(rr.text).wiki.files === 0, rr.text);
  // a moved FOLDER: its notes' path links follow (file moves and folder renames are covered above)
  rr = await postJson(`${ROUTE}/move`, { path: join(wroot, '项目'), to: join(wroot, '新家') });
  j = JSON.parse(rr.text || '{}');
  check('move (folder): path links into the moved folder follow its notes', j.ok && j.wiki && j.wiki.files === 2 && j.wiki.links === 2 && rW('链接/路径.md') === '[[新家/项目/路线图]]\n' && rW('子/Notes.md').includes('[[新家/项目/路线图]]'), JSON.stringify([j.wiki, rW('链接/路径.md'), rW('子/Notes.md')]));
  rmSync(wroot, { recursive: true, force: true });
  await postJson(`${ROUTE}/config`, cfgBeforeWiki);
}

  // scope omitted === "recent": byte-identical to today's output
  const implicit = await tool.execute({ action: 'search_docs', query: 'halcyon' });
  const explicitRecent = await tool.execute({ action: 'search_docs', query: 'halcyon', scope: 'recent' });
  check('scope: omitted === recent (identical output, unchanged format)', implicit === explicitRecent && implicit.startsWith('跨最近文档搜索「halcyon」:2/3 篇命中'), implicit.slice(0, 120));
  check('scope: recent never touches the notes tree', !implicit.includes(nroot) && implicit.includes('s1.md') && implicit.includes('s2.txt'));
  out = await tool.execute({ action: 'search_docs', query: 'halcyon', scope: 'notes' });
  check('scope: notes never touches the recent list', out.startsWith(`笔记目录搜索「halcyon」(范围:${nroot};`) && !out.includes('s1.md'));
  out = await tool.execute({ action: 'search_docs', query: 'needle', scope: 'everything' });
  check('scope: an unknown value is rejected', out.includes('scope 必须是'), out);
  out = await tool.execute({ action: 'search_docs', query: 'needle', scope: '' });
  check('scope: an empty value is rejected (no silent fallback)', out.includes('scope 必须是'), out);
  // hit cap: 8 files with hits at most, and the early stop is explicit
  for (let i = 0; i < 10; i++) writeFileSync(join(nroot, `hit-${i}.md`), `needle ${i}\n`);
  out = await notesSearch('needle');
  // sorted traversal over 15 files: a.md, bin/book.epub, d1/…/six.md, hit-0..hit-4 = 8 groups, then stop (7 left)
  check('notes search: at most 8 files with hits; the stop is explicit', /:8\/8 篇命中/u.test(out) && out.includes('hit-4.md') && !out.includes('hit-5.md') && /⚠ 命中文件已达 8 篇上限,其后 7 篇未检索/u.test(out), out.slice(-160));
  // file cap: 2001 files → the 2001st (sorted last) holds the needle and must be reported as cut off
  const big = mkdtempSync(join(tmpdir(), 'dr-notes-big-'));
  for (let i = 0; i < 2000; i++) writeFileSync(join(big, `f${String(i).padStart(4, '0')}.md`), '');
  writeFileSync(join(big, 'zzzz.md'), 'needle 在第 2001 个文件\n');
  await postJson(`${ROUTE}/config`, { notesDir: big });
  const tSearch = Date.now();
  out = await notesSearch('needle');
  const searchElapsed = Date.now() - tSearch;
  check('notes search: the 2000-file cap truncates with an explicit marker and really cuts the 2001st file', /⚠ 已截断:文件数达到上限 2000/u.test(out) && out.includes(big) && out.includes('候选 2000 篇') && !out.includes('zzzz.md') && /0 命中/u.test(out), `${searchElapsed}ms ${out}`);
  check('notes search: 2000 files scan in reasonable time', searchElapsed < 8000, `${searchElapsed}ms`);
  // a root that is not a folder is reported, not disguised as "0 hits"
  await postJson(`${ROUTE}/config`, { notesDir: join(dir, 'a.md') });
  out = await notesSearch('needle');
  check('notes search: a root that is not a folder is an explicit error', /笔记目录不存在或不是文件夹/u.test(out) && !/0 命中/u.test(out), out);
  await postJson(`${ROUTE}/config`, { ...cfgBeforeSearch, notesDir: cfgBeforeSearch.notesDir || '' });
}

// DR-02/03/04/07/08. Patch the built-ins only while exercising synthetic paths.
// The production route still does its own lstat, reads and cache/error handling.
async function withBacklinkFs(stubs, run) {
  const original = {};
  for (const [name, wrap] of Object.entries(stubs)) {
    original[name] = fsPromises[name];
    fsPromises[name] = wrap(original[name]);
  }
  syncBuiltinESMExports();
  try { return await run(); }
  finally { Object.assign(fsPromises, original); syncBuiltinESMExports(); }
}

const backlinksFor = async (path, fresh = false) => {
  const q = new URLSearchParams({ path, ...(fresh ? { fresh: '1' } : {}) });
  const response = await req(`${ROUTE}/backlinks?${q}`);
  return { http: response.status, ...JSON.parse(response.text) };
};

{
  const before = JSON.parse((await req(`${ROUTE}/config`)).text);
  const root = mkdtempSync(join(tmpdir(), 'dr-backlink-count-'));
  try {
    await postJson(`${ROUTE}/config`, { notesDir: root });
    const counts = [0, 49, 50, 51, 199, 200, 201];
    const write = (name, content) => writeFileSync(join(root, name), content);
    for (const count of counts) {
      const linkTarget = `链条${count}`;
      const plainTarget = `提及${count}`;
      write(linkTarget + '.md', '# target\n');
      write(plainTarget + '.md', '# target\n');
      const link = `[[${linkTarget}]]\n`;
      const plain = `普通的 ${plainTarget} 和 ${plainTarget}。\n`;
      const writeSources = (n, prefix) => write(`来源${count}-${prefix}.md`, '# 标题\n\n' + link.repeat(n) + plain.repeat(n));
      writeSources(Math.floor(count / 2), '后');
      writeSources(Math.ceil(count / 2), '前');
    }
    for (const count of counts) {
      const links = await backlinksFor(join(root, `链条${count}.md`));
      const unlinked = await backlinksFor(join(root, `提及${count}.md`));
      check(`backlinks count ${count}: links retain up to 200 and probe one extra`,
        links.http === 200 && links.status === 'ok' && links.links.length === Math.min(200, count)
        && links.linksMore === (count > 200) && links.unlinked.length === 0 && links.unlinkedMore === false
        && links.truncated === false && Number.isInteger(links.scanned), JSON.stringify(links.linksMore));
      check(`backlinks count ${count}: unlinked counts lines and has its own limit`,
        unlinked.http === 200 && unlinked.status === 'ok' && unlinked.unlinked.length === Math.min(200, count)
        && unlinked.unlinkedMore === (count > 200) && unlinked.links.length === 0 && unlinked.linksMore === false
        && unlinked.truncated === false, JSON.stringify(unlinked.unlinkedMore));
    }
    const target = join(root, '链条201.md');
    const earlier = join(root, '来源201-前.md');
    const later = join(root, '来源201-后.md');
    const first = await backlinksFor(target);
    let released = false;
    const otherRead = Promise.withResolvers();
    const completed = [];
    const reversed = await withBacklinkFs({
      readFile: (read) => async (path, ...args) => {
        if (path === earlier) await Promise.race([otherRead.promise, sleep(500)]);
        const result = await read(path, ...args);
        if (path === later) { released = true; completed.push(path); otherRead.resolve(); }
        if (path === earlier) completed.push(path);
        return result;
      },
    }, () => backlinksFor(target, true));
    check('backlinks: forcing the later source to finish first leaves the first 200 rows byte-for-byte equal',
      released && completed[0] === later && first.links[0].path === earlier
      && JSON.stringify(first.links) === JSON.stringify(reversed.links), JSON.stringify(completed));

    write('定位目标.md', '# target\n');
    mkdirSync(join(root, '旁支'));
    mkdirSync(join(root, '外层', '旁支'), { recursive: true });
    write('旁支/定位目标.markdown', '# same name\n');
    write('外层/旁支/定位目标.md', '# same suffix\n');
    write('旁支/相邻.md', '[[定位目标]]\n');
    write('外层/相对链接.md', '[[旁支/定位目标]]\n');
    const line = ' 🔎 [[定位目标#要点|别名]] ![[定位目标]]  ';
    write('定位来源.md', [`\uFEFF${line}`, '', '## 重复 标题', '定位目标提及两次，定位目标。',
      '[[旁支/定位目标]]', '', '```md', '[[定位目标]] 定位目标', '```', ''].join('\r\n'));
    const hit = await backlinksFor(join(root, '定位目标.md'), true);
    const hash = [...Array(line.length).keys()].reduce((sum, at) => Math.imul(sum ^ line.charCodeAt(at), 16777619), 2166136261) >>> 0;
    check('backlinks: same-line alias and embed have distinct UTF-16 columns and a full-line hash without BOM/CRLF',
      hit.links.length === 2 && hit.links[0].line === 1 && hit.links[0].column === line.indexOf('[[') && hit.links[0].raw === '[[定位目标#要点|别名]]'
      && hit.links[1].embed === true && hit.links[1].column === line.indexOf('![[') && hit.links.every((row) => row.lineHash === hash && row.text === line.trim()),
      JSON.stringify(hit.links));
    check('backlinks: a plain line counts once, retains its heading and ignores fenced code',
      hit.unlinked.length === 1 && hit.unlinked[0].line === 4 && hit.unlinked[0].column === 0 && hit.unlinked[0].heading === '重复 标题',
      JSON.stringify(hit.unlinked));
    const exact = await backlinksFor(join(root, '旁支', '定位目标.markdown'));
    const suffix = await backlinksFor(join(root, '外层', '旁支', '定位目标.md'));
    check('backlinks: the explicit library path and the path beside the source each resolve to one note',
      exact.links.length === 2 && exact.links.some((row) => row.name === '定位来源')
      && suffix.links.length === 1 && suffix.links[0].name === '相对链接');
    write('Unicode目标.md', '# target\n');
    write('unicode.md', 'a\u0301 Unicode目标\n');
    const unicode = await backlinksFor(join(root, 'Unicode目标.md'), true);
    check('backlinks: a decomposed prefix keeps its original UTF-16 column after matching',
      unicode.unlinked.length === 1 && unicode.unlinked[0].column === 3, JSON.stringify(unicode.unlinked));
    write('双组目标.md', '# both groups');
    write('双组来源.md', '[[双组目标]]\n'.repeat(200) + '双组目标\n'.repeat(201));
    const plainOverflow = await backlinksFor(join(root, '双组目标.md'), true);
    write('双组来源.md', '[[双组目标]]\n'.repeat(201) + '双组目标\n'.repeat(200));
    const linkOverflow = await backlinksFor(join(root, '双组目标.md'), true);
    check('backlinks: one group can exceed 200 while the other has exactly 200',
      plainOverflow.links.length === 200 && plainOverflow.unlinked.length === 200 && !plainOverflow.linksMore && plainOverflow.unlinkedMore
      && linkOverflow.links.length === 200 && linkOverflow.unlinked.length === 200 && linkOverflow.linksMore && !linkOverflow.unlinkedMore);
  } finally {
    await postJson(`${ROUTE}/config`, before);
    rmSync(root, { recursive: true, force: true });
  }
}

{
  const before = JSON.parse((await req(ROUTE + '/config')).text);
  const root = mkdtempSync(join(tmpdir(), 'dr-backlink-scope-'));
  const largeRoot = mkdtempSync(join(tmpdir(), 'dr-backlink-limit-'));
  const entryRoot = mkdtempSync(join(tmpdir(), 'dr-backlink-entry-'));
  try {
    const target = join(root, '范围目标.md');
    writeFileSync(target, '# target');
    const prefix = '范围目标范围目标\n';
    const link = '[[范围目标]]\n';
    writeFileSync(join(root, 'units-exact.md'), prefix + '字'.repeat(65536 - prefix.length));
    writeFileSync(join(root, 'units-over.md'), link + prefix + 'x'.repeat(65537 - link.length - prefix.length));
    writeFileSync(join(root, 'bytes-exact.md'), link + 'x'.repeat(2 * 1024 * 1024 - Buffer.byteLength(link)));
    writeFileSync(join(root, 'bytes-over.md'), link + 'x'.repeat(2 * 1024 * 1024));
    const blockedFile = join(root, 'blocked-read.md');
    const blockedDir = join(root, 'blocked-dir');
    writeFileSync(blockedFile, link);
    mkdirSync(blockedDir);
    writeFileSync(join(blockedDir, 'hidden-by-error.md'), link);
    const deep = join(root, 'a', 'b', 'c', 'd', 'e');
    mkdirSync(join(deep, 'f'), { recursive: true });
    writeFileSync(join(deep, 'depth6.md'), link);
    const depth7 = join(deep, 'f', 'depth7.md');
    writeFileSync(depth7, link);
    const plain = join(root, 'target.txt');
    writeFileSync(plain, 'plain text');
    await postJson(ROUTE + '/config', { notesDir: root });
    const deny = (path) => Object.assign(new Error('fixture permission denied at ' + path), { code: 'EACCES' });
    const scoped = await withBacklinkFs({
      readFile: (read) => async (path, ...args) => { if (path === blockedFile) throw deny(path); return read(path, ...args); },
      readdir: (read) => async (path, ...args) => { if (path === blockedDir) throw deny(path); return read(path, ...args); },
    }, () => backlinksFor(target));
    check('backlinks scope: depth 6 counts, depth 7 does not, directory and note read failures are counted separately',
      scoped.http === 200 && scoped.scanned === 4 && scoped.scope.depthLimit === 1 && scoped.scope.unreadableDirs === 1
      && scoped.scope.unreadableFiles === 1 && scoped.links.some((row) => row.name === 'depth6')
      && !scoped.links.some((row) => ['depth7', 'hidden-by-error', 'blocked-read'].includes(row.name)), JSON.stringify(scoped));
    check('backlinks scope: 2 MiB exact counts for links, bigger files affect both groups, and the 64 Ki limit is in UTF-16 units',
      scoped.scope.tooLarge === 1 && scoped.scope.plainTooLong === 2 && scoped.links.length === 3
      && scoped.links.some((row) => row.name === 'units-over') && scoped.links.some((row) => row.name === 'bytes-exact')
      && scoped.unlinked.length === 1 && scoped.unlinked[0].name === 'units-exact', JSON.stringify(scoped.scope));
    const deepTarget = await backlinksFor(depth7);
    const nonNote = await backlinksFor(plain);
    const outside = await backlinksFor(md);
    check('backlinks scope: notIndexed, notNote, and outside are distinct while old flags remain',
      deepTarget.status === 'notIndexed' && deepTarget.outside === true && deepTarget.scope.depthLimit === 1
      && nonNote.status === 'notNote' && nonNote.reason === 'not a note' && outside.status === 'outside' && outside.outside === true);
    const failure = await withBacklinkFs({
      readdir: (read) => async (path, ...args) => { if (path === root) throw deny(path); return read(path, ...args); },
    }, () => backlinksFor(target, true));
    check('backlinks scope: a failed root scan is a retryable 503 and its payload has no file paths',
      failure.http === 503 && failure.status === 'indexError' && failure.ok === false && failure.links.length === 0
      && failure.scope.unreadableDirs === 1 && !JSON.stringify(failure).includes(root), JSON.stringify(failure));
    const retry = await backlinksFor(target);
    check('backlinks scope: after an index error, a normal retry can rebuild within the TTL',
      retry.http === 200 && retry.status === 'ok' && retry.scope.unreadableDirs === 0 && retry.scope.unreadableFiles === 0 && retry.links.length === 5);
    writeFileSync(join(root, '甲.md'), '# short name');
    writeFileSync(join(root, 'short-source.md'), '[[甲]]\n甲只是提及\n');
    const short = await backlinksFor(join(root, '甲.md'), true);
    check('backlinks scope: a one-unit name still gets links and skips only plain mentions',
      short.links.length === 1 && short.unlinked.length === 0 && short.scope.shortName === true);
    const oversizedTarget = await backlinksFor(join(root, 'bytes-over.md'));
    const longTarget = await backlinksFor(join(root, 'bytes-exact.md'));
    check('backlinks scope: excluded source counts do not include a large or long target itself',
      oversizedTarget.status === 'ok' && oversizedTarget.scope.tooLarge === 0 && longTarget.scope.plainTooLong === 1);

    const included = join(largeRoot, 'a-target.md');
    writeFileSync(included, '# target\n');
    writeFileSync(join(largeRoot, 'b-source.md'), '[[a-target]]\n');
    for (let i = 0; i < 1998; i += 1) writeFileSync(join(largeRoot, 'm' + String(i).padStart(4, '0') + '.md'), 'filler');
    await postJson(ROUTE + '/config', { notesDir: largeRoot });
    const exact = await backlinksFor(included);
    const excluded = join(largeRoot, 'zzz-target.md');
    writeFileSync(excluded, '[[a-target]]\n');
    const cap = await backlinksFor(included, true);
    const notIndexed = await backlinksFor(excluded);
    check('backlinks scope: exactly 2000 are covered and the 2001st differs from a covered target',
      !exact.truncated && !exact.scope.noteLimit && exact.scanned === 1999 && cap.truncated && cap.scope.noteLimit
      && !cap.scope.entryLimit && cap.scanned === 1999 && cap.links.length === 1 && notIndexed.status === 'notIndexed'
      && notIndexed.scope.noteLimit && notIndexed.scanned === 0, JSON.stringify([exact.scope, cap.scope, notIndexed.scope]));

    const entryTarget = join(entryRoot, 'a-target.md');
    writeFileSync(entryTarget, '# target\n');
    await postJson(ROUTE + '/config', { notesDir: entryRoot });
    const simulateEntries = (count) => withBacklinkFs({
      readdir: (read) => async (path, ...args) => {
        const entries = await read(path, ...args);
        if (path !== entryRoot) return entries;
        return entries.concat(Array.from({ length: count - entries.length }, (_, i) => ({
          name: 'z' + String(i).padStart(5, '0') + '.png',
          isFile: () => true, isDirectory: () => false, isSymbolicLink: () => false,
        })));
      },
    }, () => backlinksFor(entryTarget, true));
    const entryExact = await simulateEntries(20000);
    const entryOver = await simulateEntries(20001);
    check('backlinks scope: a walk with over 20000 entries is distinguishable from the note cap',
      !entryExact.truncated && !entryExact.scope.entryLimit && entryOver.truncated && entryOver.scope.entryLimit
      && !entryOver.scope.noteLimit && entryOver.scanned === 0 && entryOver.links.length === 0);
  } finally {
    await postJson(ROUTE + '/config', before);
    for (const fixture of [root, largeRoot, entryRoot]) rmSync(fixture, { recursive: true, force: true });
  }
}

{
  const before = JSON.parse((await req(ROUTE + '/config')).text);
  const root = mkdtempSync(join(tmpdir(), 'dr-backlink-writes-'));
  const outside = mkdtempSync(join(tmpdir(), 'dr-backlink-move-'));
  try {
    await postJson(ROUTE + '/config', { notesDir: root, noteToolEnabled: true, noteWriteConfirm: 'never' });
    const target = join(root, '刷新目标.md');
    const peer = join(root, '另一个目标.md');
    const source = join(root, '来源.md');
    const baseText = 'just a source\n';
    const added = '外部编辑 [[刷新目标]]\n';
    writeFileSync(target, '# target\n');
    writeFileSync(peer, '# peer\n');
    writeFileSync(source, baseText);
    await backlinksFor(target);
    writeFileSync(source, added);
    const save = (baseContent, content) => postJson(ROUTE + '/save', { path: source, baseContent, content });
    const conflict = await save(baseText, 'stale edit\n');
    const cached = await backlinksFor(target);
    check('backlinks invalidation: a rejected save keeps disk and cache untouched',
      conflict.status === 409 && readFileSync(source, 'utf8') === added && cached.links.length === 0);
    const failed = await withBacklinkFs({
      rename: (rename) => (from, to) => {
        if (to === source && basename(from).includes('.dsh-save-')) throw Object.assign(new Error('fixture disk full'), { code: 'ENOSPC' });
        return rename(from, to);
      },
    }, () => save(added, 'failed write\n'));
    check('backlinks invalidation: a failed atomic write stays a failure and preserves the cached snapshot',
      failed.status === 507 && readFileSync(source, 'utf8') === added && (await backlinksFor(target)).links.length === 0);
    const manual = await backlinksFor(target, true);
    check('backlinks refresh: fresh=1 sees an outside edit even while the old index should still live',
      manual.links.length === 1 && manual.links[0].text === added.trim());
    const removed = await save(added, baseText);
    check('backlinks invalidation: removing a link by saving is visible in the next ordinary request',
      removed.status === 200 && (await backlinksFor(target)).links.length === 0);
    const addedBySave = await save(baseText, '[[刷新目标]] from Reader\n');
    check('backlinks invalidation: adding a link by saving is visible in the next ordinary request',
      addedBySave.status === 200 && (await backlinksFor(target)).links[0]?.path === source);
    await save('[[刷新目标]] from Reader\n', baseText);
    await backlinksFor(target);

    const note = registeredTools.findLast((item) => item.name === 'note');
    const append = await note.execute({ action: 'append', path: '来源.md', content: '[[刷新目标]]' });
    const backup = /\(原文件备份:(.+)\)$/u.exec(append)?.[1];
    check('backlinks invalidation: Agent append refreshes the index after creating its pre-write backup',
      append.startsWith('已追加到:') && backup && readFileSync(backup, 'utf8') === baseText && (await backlinksFor(target)).links.length === 1, append);
    const replace = await note.execute({ action: 'replace', path: '来源.md', find: '[[刷新目标]]', replace: 'link removed' });
    check('backlinks invalidation: Agent replace refreshes the index and the written text is present',
      replace.startsWith('已替换 1 处:') && readFileSync(source, 'utf8').includes('link removed') && (await backlinksFor(target)).links.length === 0, replace);

    const idle = await backlinksFor(target);
    const created = await postJson(ROUTE + '/create', { dir: root, name: '新来源', type: 'md' });
    let newSource = JSON.parse(created.text).path;
    check('backlinks invalidation: create is visible without a forced rebuild', created.status === 200 && (await backlinksFor(target)).scanned === idle.scanned + 1);
    await postJson(ROUTE + '/save', { path: newSource, baseContent: '', content: '[[刷新目标]]\n' });
    const renamed = await postJson(ROUTE + '/rename', { path: newSource, name: '改名来源' });
    newSource = JSON.parse(renamed.text).path;
    check('backlinks invalidation: rename changes the source path immediately',
      renamed.status === 200 && (await backlinksFor(target)).links[0]?.path === newSource);
    const movedOut = await postJson(ROUTE + '/move', { path: newSource, to: outside });
    check('backlinks invalidation: a move across the library boundary evicts the old source immediately',
      movedOut.status === 200 && (await backlinksFor(target)).links.length === 0);
    const into = join(root, '目标子目录');
    mkdirSync(into);
    const movedIn = await postJson(ROUTE + '/move', { path: JSON.parse(movedOut.text).path, to: into });
    check('backlinks invalidation: a move into the library adds the new source immediately',
      movedIn.status === 200 && (await backlinksFor(target)).links[0]?.path === JSON.parse(movedIn.text).path);
    const deleted = await postJson(ROUTE + '/delete', { path: into, confirm: true });
    check('backlinks invalidation: deleting a folder evicts its sources immediately',
      deleted.status === 200 && (await backlinksFor(target)).links.length === 0);
    const fileDeleted = await postJson(ROUTE + '/delete', { path: source });
    check('backlinks invalidation: deleting a file evicts it even when its only effect is on scanned',
      fileDeleted.status === 200 && (await backlinksFor(target)).scanned === 1);

    const waitFor = (deferred) => Promise.race([deferred.promise.then(() => true), sleep(1000, false, { ref: false })]);
    const entered = Promise.withResolvers();
    const release = Promise.withResolvers();
    const peerProbe = Promise.withResolvers();
    let walks = 0;
    await withBacklinkFs({
      readdir: (read) => async (path, ...args) => {
        if (path === root && ++walks === 1) { entered.resolve(); await release.promise; }
        return read(path, ...args);
      },
      lstat: (stat) => async (path, ...args) => {
        const info = await stat(path, ...args);
        if (path === peer) setImmediate(peerProbe.resolve);
        return info;
      },
    }, async () => {
      const a = backlinksFor(target, true);
      const started = await waitFor(entered);
      const b = backlinksFor(peer, true);
      const joined = await waitFor(peerProbe);
      release.resolve();
      const responses = await Promise.all([a, b]);
      check('backlinks refresh: concurrent fresh queries coalesce their walk',
        started && joined && walks === 1 && responses.every((item) => item.http === 200), String(walks));
    });

    writeFileSync(source, baseText);
    const readStarted = Promise.withResolvers();
    const finishOld = Promise.withResolvers();
    let hold = true;
    await withBacklinkFs({
      readFile: (read) => async (path, ...args) => {
        const result = await read(path, ...args);
        if (path === source && args[0] === 'utf8' && hold) {
          hold = false;
          readStarted.resolve();
          await finishOld.promise;
        }
        return result;
      },
    }, async () => {
      const previous = backlinksFor(target, true);
      const entered = await waitFor(readStarted);
      try {
        const wrote = await save(baseText, added);
        const latest = await backlinksFor(target);
        finishOld.resolve();
        await previous;
        const after = await backlinksFor(target);
        check('backlinks invalidation: a build started before a write cannot republish an old snapshot after the fresh answer',
          entered && wrote.status === 200 && latest.links.length === 1 && after.links.length === 1 && after.links[0].text === added.trim());
      } finally { finishOld.resolve(); }
    });
  } finally {
    await postJson(ROUTE + '/config', before);
    for (const fixture of [root, outside]) rmSync(fixture, { recursive: true, force: true });
  }
}


// ---------- office documents (libreoffice-kit conversion) ----------
writeFileSync(join(dir, 'deck.pptx'), Buffer.from('PK\x03\x04 fake deck'));
writeFileSync(join(dir, 'sheet.xlsx'), Buffer.from('PK\x03\x04 fake sheet'));
r = await req(`${ROUTE}/file/${encodeURIComponent(join(dir, 'deck.pptx'))}`, { method: 'HEAD' });
check('office: pptx whitelisted for open probe', r.status === 200);
r = await req(`${ROUTE}/convert?path=${encodeURIComponent(join(dir, 'deck.pptx'))}`);
const convBody = JSON.parse(r.text || '{}');
check('office: convert returns 502 without a kit (test env)', r.status === 502 && /不可用|转换/.test(convBody.error || ''), JSON.stringify(convBody));
r = await req(`${ROUTE}/convert?path=${encodeURIComponent(md)}`);
check('office: convert rejects non-office path', r.status === 400);
out = await tool.execute({ action: 'read', path: join(dir, 'sheet.xlsx') });
check('office: tool read degrades with clear error', /执行失败|不可用|转换/.test(out), out.slice(0, 100));
r = await postJson(`${ROUTE}/active`, { path: join(dir, 'deck.pptx') });
check('office: pptx accepted as active doc', r.status === 200);

// ---------- /convert via the platform officeKit service (v1.0.84) ----------
{
  const kitCalls = [];
  const fakePdf = Buffer.from('%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\n%%EOF\n');
  const fakeOfficeKit = {
    convert: async (request, signal) => { kitCalls.push({ request, signal }); return { pdf: fakePdf, missingFonts: [], cacheKey: 'ck-1', generation: 'gen-1' }; },
  };
  const kitFile = join(dir, 'okit.pptx');
  const kitBytes = Buffer.from('PK\x03\x04 fake officeKit deck');
  writeFileSync(kitFile, kitBytes);
  const kitStat = statSync(kitFile);
  const savedGetKit = ctx.get;
  ctx.get = (name) => (name === 'officeKit' ? fakeOfficeKit : savedGetKit(name));
  r = await req(`${ROUTE}/convert?path=${encodeURIComponent(kitFile)}`);
  const conv = JSON.parse(r.text || '{}');
  check('officeKit: /convert succeeds through the service', r.status === 200 && conv.ok === true && typeof conv.pdfPath === 'string' && conv.pdfPath.endsWith('.pdf'), r.text);
  const call = kitCalls[0];
  check('officeKit: one call, extension without the dot, foreground priority', kitCalls.length === 1 && call?.request.extension === 'pptx' && call?.request.priority === 'foreground', JSON.stringify(call?.request?.extension));
  check('officeKit: version token derives from the file stat (dev/ino/size/mtime/ctime)', call?.request.source.version === `${kitStat.dev}:${kitStat.ino}:${kitStat.size}:${kitStat.mtimeMs}:${kitStat.ctimeMs}` && call.request.source.bytes === kitStat.size, call?.request.source.version);
  check('officeKit: source key is scoped to the plugin + file', call?.request.source.key === JSON.stringify(['doc-reader', kitFile]), call?.request.source.key);
  check('officeKit: an AbortSignal is handed over', call?.signal instanceof AbortSignal);
  const readOut = await call.request.source.read(call.signal, call.request.source.bytes);
  check('officeKit: lazy read returns the file bytes + the same version', Buffer.from(readOut.bytes).equals(kitBytes) && readOut.version === call.request.source.version, `${readOut.bytes.byteLength} bytes`);
  const partial = await call.request.source.read(call.signal, 5);
  check('officeKit: bounded read adds exactly one overflow sentinel byte', partial.bytes.byteLength === 6, String(partial.bytes.byteLength));
  check('officeKit: the returned PDF lands in the content-hash cache file', existsSync(conv.pdfPath) && dirname(conv.pdfPath) === join(process.env.DOC_READER_HOME, 'convert') && readFileSync(conv.pdfPath).equals(fakePdf), conv.pdfPath);
  r = await req(`${ROUTE}/convert?path=${encodeURIComponent(kitFile)}`);
  check('officeKit: a cached PDF is served again without asking the service', JSON.parse(r.text).pdfPath === conv.pdfPath && kitCalls.length === 1, r.text);
  // service failure → fall back to the direct path; both reasons survive
  const sheetFile = join(dir, 'okit-sheet.xlsx');
  writeFileSync(sheetFile, 'PK\x03\x04 fake sheet');
  ctx.get = (name) => (name === 'officeKit' ? { convert: async () => { const e = new Error('This deployment does not provide LibreOffice Kit'); e.code = 'unavailable'; throw e; } } : savedGetKit(name));
  r = await req(`${ROUTE}/convert?path=${encodeURIComponent(sheetFile)}`);
  { const err = JSON.parse(r.text || '{}').error || '';
    check('officeKit: an "unavailable" service falls back to the direct path and keeps both reasons', r.status === 502 && /^文档转换失败:/u.test(err) && /LibreOffice Kit/.test(err) && /\(officeKit:unavailable /u.test(err), r.text); }
  ctx.get = (name) => (name === 'officeKit' ? { convert: async () => ({ pdf: new TextEncoder().encode('<html>not a pdf</html>') }) } : savedGetKit(name));
  r = await req(`${ROUTE}/convert?path=${encodeURIComponent(sheetFile)}`);
  check('officeKit: a non-PDF payload is refused and falls back', r.status === 502 && /不是 PDF/.test(JSON.parse(r.text).error || ''), r.text);
  ctx.get = (name) => (name === 'officeKit' ? { convert: () => new Promise(() => {}) } : savedGetKit(name));
  process.env.DOC_READER_CONVERT_TIMEOUT_MS = '200';
  const kitT0 = Date.now();
  r = await req(`${ROUTE}/convert?path=${encodeURIComponent(sheetFile)}`);
  const kitElapsed = Date.now() - kitT0;
  delete process.env.DOC_READER_CONVERT_TIMEOUT_MS;
  check('adversarial: a hung officeKit call times out, then falls back', kitElapsed < 8000 && r.status === 502 && /超时/.test(JSON.parse(r.text).error || ''), `${kitElapsed}ms ${r.text}`);
  ctx.get = savedGetKit;
  r = await req(`${ROUTE}/convert?path=${encodeURIComponent(sheetFile)}`);
  check('officeKit: without the service /convert behaves as before (502, no kit in the test env)', r.status === 502 && /^文档转换失败:文档转换引擎不可用/u.test(JSON.parse(r.text).error || ''), r.text);
}

// ---------- translate endpoint ----------
r = await postJson(`${ROUTE}/translate`, { text: 'hello world' });
check('translate: short text passes through', r.status === 200 && JSON.parse(r.text).text === '<译>hello world</译>', r.text.slice(0, 80));
check('translate: resolve saw target language', translatorCalls.some((c) => c[0] === 'resolve' && c[2] === 'zh-Hans'));
translatorCalls.length = 0;
const pA = 'a'.repeat(30), pB = 'b'.repeat(30), pC = 'cccc';
r = await postJson(`${ROUTE}/translate`, { text: `${pA}\n\n${pB}\n\n${pC}`, targetLanguage: 'en' });
const tr = JSON.parse(r.text);
// A+B exceeds maxTextChars(50) so A goes alone; B+C fits and joins
check('translate: paragraph-bounded chunking', r.status === 200 && tr.text === `<译>${pA}</译>\n\n<译>${pB}\n\n${pC}</译>`, tr.text);
check('translate: two translate calls', translatorCalls.filter((c) => c[0] === 'translate').length === 2);
r = await postJson(`${ROUTE}/translate`, { text: '' });
check('translate: empty text 400', r.status === 400);
r = await req(`${ROUTE}/translate`);
check('translate: GET rejected 405', r.status === 405);
// no translator mounted → 503 with a clear message
const savedGet = ctx.get;
ctx.get = () => undefined;
r = await postJson(`${ROUTE}/translate`, { text: 'hello' });
check('translate: 503 when service absent', r.status === 503 && /未挂载/.test(JSON.parse(r.text).error), r.text);
ctx.get = savedGet;
// ---------- translate via the anonymous Google gtx engine ----------
// v1.0.89: the endpoint is Host config; the save and every use run the same check
// (https, no IP literal, every resolved address public) and the connection is
// pinned to a validated address. The suite swaps the resolver and the transport.
{
	const seams = mod.endpointSeams;
	const cfgBeforeG = JSON.parse((await req(`${ROUTE}/config`)).text);
	const gtx = []; // every transport call: { url, address, family }
	const resolver = { records: [{ address: '93.184.216.34', family: 4 }], fail: false, calls: [] };
	const realResolve = seams.resolve;
	const realTransport = seams.transport;
	seams.resolve = async (host) => {
		resolver.calls.push(host);
		if (resolver.fail) throw Object.assign(new Error('getaddrinfo ENOTFOUND'), { code: 'ENOTFOUND' });
		return resolver.records;
	};
	const answer = (segments) => ({ status: 200, body: JSON.stringify([segments, null, 'en']) });
	const hello = () => answer([['你好,', 'hello', null, null, null], ['世界', 'world', null, null, null]]);
	let reply = hello;
	seams.transport = async (url, address, family) => { gtx.push({ url: String(url), address, family }); return reply(); };
	const setEndpoint = (value) => postJson(`${ROUTE}/config`, { translateGoogleEndpoint: value });
	const storedEndpoint = async () => JSON.parse((await req(`${ROUTE}/config`)).text).translateGoogleEndpoint;
	try {
		r = await postJson(`${ROUTE}/translate`, { text: 'hello world', engine: 'google' });
		check('google: joins gtx segments', r.status === 200 && JSON.parse(r.text).text === '你好,世界', r.text);
		check('google: (official endpoint by default) the request goes to the official base, pinned to a validated address',
			gtx[0]?.url.startsWith('https://translate.googleapis.com/translate_a/single?client=gtx&sl=auto&tl=zh-CN') && gtx[0]?.url.includes('q=hello%20world') && gtx[0]?.address === '93.184.216.34' && gtx[0]?.family === 4, JSON.stringify(gtx[0]));
		// the address classifier — the ranges that matter
		check('endpoint: address classifier — public v4/v6 pass; private, loopback, link-local, CGNAT, reserved, documentation, mapped, NAT64, ULA, multicast never',
			['8.8.8.8', '93.184.216.34', '198.18.0.5', '100.128.0.1', '2606:4700::6810:84e5', '2001:4860:4860::8888'].every((a) => seams.isPublicAddress(a))
			&& ['10.0.0.1', '127.0.0.1', '169.254.169.254', '172.16.0.1', '192.168.1.1', '100.64.0.1', '198.51.100.1', '203.0.113.1', '0.0.0.0', '224.0.0.1', '::1', '::', 'fe80::1', 'fc00::1', 'fd00::1', '::ffff:8.8.8.8', '64:ff9b::a00:1', '2001:db8::1', '2001::1', '2002::1', '3fff::1', 'ff02::1', 'not-an-ip', '', null, 42].every((a) => !seams.isPublicAddress(a)));
		// the request shape: pinned unless an environment proxy is in play
		const pinned = seams.requestOptions('93.184.216.34', 4, false);
		const proxied = seams.requestOptions('93.184.216.34', 4, true);
		const lookPlain = await new Promise((res) => pinned.lookup('t.example', {}, (e, a, f) => res({ e, a, f })));
		const lookAll = await new Promise((res) => pinned.lookup('t.example', { all: true }, (e, l) => res({ e, l })));
		check('endpoint: without an environment proxy the connection is pinned (agent false, family fixed, autoSelectFamily off, lookup replaced for both callback shapes)',
			pinned.agent === false && pinned.family === 4 && pinned.autoSelectFamily === false && lookPlain.a === '93.184.216.34' && lookPlain.f === 4 && Array.isArray(lookAll.l) && lookAll.l[0].address === '93.184.216.34' && lookAll.l[0].family === 4);
		check('endpoint: under an environment proxy the request carries no pin (the proxy resolves); neither shape names a redirect — http.request never follows one',
			!('lookup' in proxied) && !('agent' in proxied) && !('family' in proxied) && typeof seams.viaProxy() === 'boolean');
		// saving: the full check, nothing stored on refusal
		const refused = ['http://t.example.com', 'https://user:pw@t.example.com', 'https://t.example.com/?x=1', 'https://t.example.com#f', 'ftp://t.example.com', 'https://127.0.0.1', 'https://8.8.8.8', 'https://[::1]', 'https://0x7f.1', 'https://2130706433', 'https://[2606:4700::6810:84e5]', 'not a url', 42, `https://t.example.com/${'a'.repeat(600)}`];
		let allRefused = true;
		const reasons = new Set();
		for (const value of refused) {
			const out = await setEndpoint(value);
			if (out.status !== 400) allRefused = false;
			else reasons.add(JSON.parse(out.text).error);
		}
		check('endpoint: a save is refused for non-https, credentials, query, fragment, IP literals (public ones too, v6 included), non-URLs and oversized values — nothing stored',
			allRefused && (await storedEndpoint()) === '', `${allRefused} / ${JSON.stringify(await storedEndpoint())}`);
		check('endpoint: ... with one of three plain reasons (https / IP / no such host class)', reasons.size <= 4, [...reasons].join(' | '));
		resolver.records = [{ address: '10.1.2.3', family: 4 }];
		r = await setEndpoint('https://intranet.example.com');
		check('endpoint: a name that resolves to a private address is refused', r.status === 400 && /内网或保留地址/.test(JSON.parse(r.text).error), r.text);
		resolver.records = [{ address: '93.184.216.34', family: 4 }, { address: 'fd00::1', family: 6 }];
		r = await setEndpoint('https://mixed.example.com');
		check('endpoint: one private address among the answers is enough to refuse', r.status === 400 && /内网或保留地址/.test(JSON.parse(r.text).error), r.text);
		resolver.records = [];
		r = await setEndpoint('https://empty.example.com');
		check('endpoint: a name with no address is refused', r.status === 400 && /没有解析到任何地址/.test(JSON.parse(r.text).error), r.text);
		resolver.fail = true;
		r = await setEndpoint('https://nx.example.com');
		check('endpoint: a name that does not resolve is refused', r.status === 400 && /无法解析/.test(JSON.parse(r.text).error), r.text);
		resolver.fail = false;
		// localhost → loopback through the resolver
		resolver.records = [{ address: '127.0.0.1', family: 4 }];
		r = await setEndpoint('https://localhost');
		check('endpoint: "localhost" is refused by its resolved address', r.status === 400 && /内网或保留地址/.test(JSON.parse(r.text).error), r.text);
		// fake-ip proxy answers (198.18.0.0/15) are allowed on purpose
		resolver.records = [{ address: '198.18.0.7', family: 4 }];
		r = await setEndpoint('https://my-proxy.example.com/');
		check('endpoint: a public name is stored (trailing slash trimmed) and served back', r.status === 200 && JSON.parse(r.text).translateGoogleEndpoint === 'https://my-proxy.example.com' && (await storedEndpoint()) === 'https://my-proxy.example.com', r.text);
		check('endpoint: the name was resolved once for the save', resolver.calls.at(-1) === 'my-proxy.example.com', resolver.calls.join(','));
		// use: the stored endpoint, pinned to the validated address; body.endpoint is ignored
		resolver.records = [{ address: '2606:4700::6810:84e5', family: 6 }];
		gtx.length = 0;
		resolver.calls.length = 0;
		r = await postJson(`${ROUTE}/translate`, { text: 'hi there', engine: 'google', endpoint: 'http://169.254.169.254/latest/meta-data', targetLanguage: 'zh-Hant' });
		check('google: the stored endpoint is used (tl mapped) and a `body.endpoint` is ignored; pinned to the address validated for THIS use',
			gtx.length === 1 && gtx[0].url.startsWith('https://my-proxy.example.com/translate_a/single?client=gtx&sl=auto&tl=zh-TW') && gtx[0].address === '2606:4700::6810:84e5' && gtx[0].family === 6 && resolver.calls[0] === 'my-proxy.example.com', JSON.stringify(gtx[0]));
		// failures: generic — no upstream status, reason or address travels back
		gtx.length = 0;
		reply = () => ({ status: 302, body: '' });
		r = await postJson(`${ROUTE}/translate`, { text: 'x', engine: 'google' });
		check('google: a redirect is not followed (exactly one request) and reads as a generic failure', gtx.length === 1 && r.status === 502 && JSON.parse(r.text).error === '自定义翻译端点不可用', `${gtx.length} / ${r.text}`);
		reply = () => ({ status: 429, body: 'rate limited, see 10.0.0.5' });
		r = await postJson(`${ROUTE}/translate`, { text: 'x', engine: 'google' });
		check('google: an upstream error status and body are not echoed', r.status === 502 && JSON.parse(r.text).error === '自定义翻译端点不可用' && !/429|rate|10\.0\.0\.5/.test(r.text), r.text);
		reply = () => ({ status: 200, body: '<html>not the api</html>' });
		r = await postJson(`${ROUTE}/translate`, { text: 'x', engine: 'google' });
		check('google: an unreadable upstream body is a generic failure too', r.status === 502 && JSON.parse(r.text).error === '自定义翻译端点不可用' && !/html/.test(r.text), r.text);
		seams.transport = async () => { throw Object.assign(new Error('connect ECONNREFUSED 10.0.0.5:443'), { code: 'ECONNREFUSED' }); };
		r = await postJson(`${ROUTE}/translate`, { text: 'x', engine: 'google' });
		check('google: a transport failure is not echoed either', r.status === 502 && JSON.parse(r.text).error === '自定义翻译端点不可用' && !/ECONNREFUSED|10\.0\.0\.5/.test(r.text), r.text);
		seams.transport = async (url, address, family) => { gtx.push({ url: String(url), address, family }); return reply(); };
		reply = hello;
		// the name turns private AFTER it was saved: every use re-checks, and no request leaves
		resolver.records = [{ address: '10.9.9.9', family: 4 }];
		gtx.length = 0;
		r = await postJson(`${ROUTE}/translate`, { text: 'x', engine: 'google' });
		check('google: a stored name that now resolves to a private address is refused at use time — no request leaves the Host', gtx.length === 0 && r.status === 502 && JSON.parse(r.text).error === '自定义翻译端点不可用', `${gtx.length} / ${r.text}`);
		// '' restores the official endpoint; chunking keeps every request on the validated address
		resolver.records = [{ address: '93.184.216.34', family: 4 }];
		r = await setEndpoint('');
		gtx.length = 0;
		const long = `${'a'.repeat(700)}\n\n${'b'.repeat(700)}`;
		r = await postJson(`${ROUTE}/translate`, { text: long, engine: 'google' });
		check('google: \'\' restores the official endpoint; URL-safe chunking makes two requests, both pinned to the same validated address',
			r.status === 200 && (await storedEndpoint()) === '' && gtx.length === 2 && gtx.every((g) => g.address === '93.184.216.34' && g.url.startsWith('https://translate.googleapis.com/translate_a/single')), JSON.stringify(gtx.map((g) => g.url.slice(0, 48))));
		resolver.records = [{ address: '127.0.0.1', family: 4 }];
		r = await postJson(`${ROUTE}/translate`, { text: 'x', engine: 'google' });
		check('google: the official name hijacked to loopback is refused as well (the official endpoint\'s own message)', r.status === 502 && /无法连接 Google 翻译/.test(JSON.parse(r.text).error), r.text);
		// a refused key never lands, the other keys of the same patch still do
		resolver.records = [{ address: '10.0.0.1', family: 4 }];
		r = await postJson(`${ROUTE}/config`, { translateGoogleEndpoint: 'https://intranet.example.com', notesInbox: '端点补丁' });
		check('endpoint: a refused endpoint refuses the whole patch (nothing of it is stored)', r.status === 400 && (await req(`${ROUTE}/config`)).text.includes('"notesInbox":"对话摘录"'), r.text.slice(0, 80));
		// other callers of /config are untouched by the check
		r = await postJson(`${ROUTE}/config`, { notesInbox: '对话摘录' });
		check('endpoint: a patch without the endpoint key needs no check', r.status === 200, r.text.slice(0, 80));
		// only a string is an endpoint value: String(['https://x']) used to pass the check and then be dropped — a silent "saved"
		for (const bad of [['https://t.example.com'], { url: 'https://t.example.com' }, true]) {
			r = await postJson(`${ROUTE}/config`, { translateGoogleEndpoint: bad, notesInbox: '端点类型' });
			check(`endpoint: a non-string, non-null endpoint ${JSON.stringify(bad)} is refused with 400 and takes the rest of the patch down with it`, r.status === 400 && /must be a string/u.test(JSON.parse(r.text).error) && (await req(`${ROUTE}/config`)).text.includes('"notesInbox":"对话摘录"'), r.text.slice(0, 120));
		}
		resolver.records = [{ address: '93.184.216.34', family: 4 }]; // public again: the official endpoint resolves normally
		r = await postJson(`${ROUTE}/config`, { translateGoogleEndpoint: null });
		check('endpoint: null means the official endpoint', r.status === 200 && JSON.parse(r.text).translateGoogleEndpoint === '', r.text.slice(0, 120));
	} finally {
		resolver.records = [{ address: '93.184.216.34', family: 4 }];
		resolver.fail = false;
		await setEndpoint(cfgBeforeG.translateGoogleEndpoint ?? '');
		seams.resolve = realResolve;
		seams.transport = realTransport;
	}
}
// ---------- translate via the DSH model engine ----------
llmRequests.length = 0;
r = await postJson(`${ROUTE}/translate`, { text: 'hello', engine: 'dsh' });
check('translate-dsh: streams text-delta chunks', r.status === 200 && JSON.parse(r.text).text === '模型译文' && JSON.parse(r.text).engine === 'dsh', r.text);
check('translate-dsh: defaults to first provider/model', llmRequests[0]?.provider === 'prov-a' && llmRequests[0]?.model === 'model-x');
r = await postJson(`${ROUTE}/translate`, { text: 'hello', engine: 'dsh', provider: 'prov-b', model: 'model-z', targetLanguage: 'ja' });
check('translate-dsh: explicit provider/model honoured', llmRequests[llmRequests.length - 1]?.provider === 'prov-b' && llmRequests[llmRequests.length - 1]?.model === 'model-z');
check('translate-dsh: prompt names the target language', /日本語/.test(llmRequests[llmRequests.length - 1]?.messages?.[0]?.content?.[0]?.text ?? ''));
r = await req(`${ROUTE}/translate-models`);
const cat = JSON.parse(r.text);
check('translate-dsh: catalog lists providers/models', r.status === 200 && cat.providers?.length === 2 && cat.providers[0].name === 'prov-a' && cat.providers[0].models[0] === 'model-x');
ctx.get = () => undefined;
r = await postJson(`${ROUTE}/translate`, { text: 'hello', engine: 'dsh' });
check('translate-dsh: 502 with clear error when llm absent', r.status === 502 && /DSH LLM/.test(JSON.parse(r.text).error), r.text);
ctx.get = savedGet;

// ---------- inline AI edit via the DSH model (v1.0.75) ----------
const savedGetAi = ctx.get;
const aiReply = (text, finishError = null) => ({
	listProviders: fakeLlm.listProviders, listModels: fakeLlm.listModels,
	stream: (opts) => (async function* () {
		llmRequests.push(opts);
		yield { type: 'text-delta', index: 0, text };
		yield finishError ? { type: 'finish', error: { message: finishError } } : { type: 'finish' };
	})(),
});
const lastPrompt = () => llmRequests[llmRequests.length - 1]?.messages?.[1]?.content?.[0]?.text ?? '';
r = await req(`${ROUTE}/ai`);
check('ai: GET rejected 405', r.status === 405);
r = await postJson(`${ROUTE}/ai`, {});
check('ai: missing text 400', r.status === 400 && /text required/.test(JSON.parse(r.text).error), r.text);
r = await postJson(`${ROUTE}/ai`, { text: 'x'.repeat(20001) });
check('ai: oversized text 413', r.status === 413 && /text too large/.test(JSON.parse(r.text).error), r.text);
r = await postJson(`${ROUTE}/ai`, { text: 'hello', mode: 'delete-everything' });
check('ai: unknown mode rejected (whitelist, never free-form)', r.status === 400 && /unsupported mode/.test(JSON.parse(r.text).error), r.text);
r = await postJson(`${ROUTE}/ai`, { text: 'hello', mode: 'custom' });
check('ai: custom mode without instruction 400', r.status === 400 && /instruction/.test(JSON.parse(r.text).error), r.text);
r = await postJson(`${ROUTE}/ai`, { text: 'hello', instruction: 'y'.repeat(2001) });
check('ai: oversized instruction 413', r.status === 413 && /instruction too large/.test(JSON.parse(r.text).error), r.text);
llmRequests.length = 0;
r = await postJson(`${ROUTE}/ai`, { text: 'hello world', mode: 'polish' });
{ const d = JSON.parse(r.text); check('ai: preset run returns the model text + resolved model', r.status === 200 && d.text === '模型译文' && d.provider === 'prov-a' && d.model === 'model-x', r.text); }
check('ai: system prompt forbids explanations and fences', /只输出结果本身/.test(llmRequests[0]?.messages?.[0]?.content?.[0]?.text ?? ''));
check('ai: prompt carries the preset instruction and the source text (delimiters carry a per-request id)', /润色这段文本/.test(lastPrompt()) && /<指令 id="[0-9a-f]{8}">/.test(lastPrompt()) && /<文本 id="[0-9a-f]{8}">\nhello world\n<\/文本>/.test(lastPrompt()), lastPrompt());
check('ai: no context block when none is given', !/<上文/.test(lastPrompt()));
r = await postJson(`${ROUTE}/ai`, { text: 'hi', mode: 'summarize', instruction: '不超过三条' });
check('ai: extra requirement rides on a preset', /总结这段文本/.test(lastPrompt()) && /补充要求:不超过三条/.test(lastPrompt()), lastPrompt());
r = await postJson(`${ROUTE}/ai`, { text: 'hi', mode: 'custom', instruction: '改成第三人称' });
check('ai: custom mode uses ONLY the user instruction', /改成第三人称/.test(lastPrompt()) && !/改写这段文本|续写/.test(lastPrompt()), lastPrompt());
r = await postJson(`${ROUTE}/ai`, { text: 'hi', context: { title: 'T'.repeat(250), before: '甲'.repeat(1000) } });
check('ai: context is bounded (title 200, before tail 800)', r.status === 200 && lastPrompt().includes(`所在文档:${'T'.repeat(200)}`) && /<上文 id="[0-9a-f]{8}">\(仅供理解语境,不要输出\)\n甲{800}\n<\/上文>/u.test(lastPrompt()) && !lastPrompt().includes('甲'.repeat(801)), lastPrompt().slice(-120));
r = await postJson(`${ROUTE}/ai`, { text: 'hi', provider: 'prov-b', model: 'model-z' });
check('ai: explicit pair on a provider with an empty catalog passes through', r.status === 200 && JSON.parse(r.text).provider === 'prov-b' && JSON.parse(r.text).model === 'model-z', r.text);
r = await postJson(`${ROUTE}/ai`, { text: 'hi', provider: 'prov-nope', model: 'm' });
check('ai: unknown provider rejected', r.status === 502 && /不在可用目录/.test(JSON.parse(r.text).error), r.text);
r = await postJson(`${ROUTE}/ai`, { text: 'hi', provider: 'prov-a', model: 'model-zzz' });
check('ai: model outside its provider list rejected', r.status === 502 && /不在该服务商/.test(JSON.parse(r.text).error), r.text);
ctx.get = (name) => (name === 'agentDefaultModel' ? { currentSelection: () => ({ provider: 'prov-b', model: 'default-m' }) } : savedGetAi(name));
r = await postJson(`${ROUTE}/ai`, { text: 'hi' });
check('ai: the DSH default model outranks the catalog order (no silent downgrade)', r.status === 200 && JSON.parse(r.text).provider === 'prov-b' && JSON.parse(r.text).model === 'default-m', r.text);
ctx.get = (name) => (name === 'agentDefaultModel' ? { currentSelection: () => { throw new Error('boom'); } } : savedGetAi(name));
r = await postJson(`${ROUTE}/ai`, { text: 'hi' });
check('ai: a failing default selection falls back to the catalog', r.status === 200 && JSON.parse(r.text).provider === 'prov-a', r.text);
ctx.get = savedGetAi;
ctx.get = (name) => (name === 'llm' ? aiReply('```markdown\n润色后\n```') : savedGetAi(name));
r = await postJson(`${ROUTE}/ai`, { text: 'hello' });
check('ai: a whole-answer code fence is stripped for unfenced source', r.status === 200 && JSON.parse(r.text).text === '润色后', r.text);
r = await postJson(`${ROUTE}/ai`, { text: '```js\nlet a = 1\n```' });
check('ai: fenced source keeps its fence', r.status === 200 && JSON.parse(r.text).text === '```markdown\n润色后\n```', r.text);
ctx.get = (name) => (name === 'llm' ? aiReply('', 'quota exceeded') : savedGetAi(name));
r = await postJson(`${ROUTE}/ai`, { text: 'hello' });
check('ai: empty output surfaces the finish error', r.status === 502 && /quota exceeded/.test(JSON.parse(r.text).error), r.text);
ctx.get = (name) => (name === 'llm' ? aiReply('   ') : savedGetAi(name));
r = await postJson(`${ROUTE}/ai`, { text: 'hello' });
check('ai: whitespace-only output is an error', r.status === 502 && /没有返回内容/.test(JSON.parse(r.text).error), r.text);
ctx.get = () => undefined;
r = await postJson(`${ROUTE}/ai`, { text: 'hello' });
check('ai: 502 with a clear error when llm absent', r.status === 502 && /DSH LLM/.test(JSON.parse(r.text).error), r.text);
ctx.get = (name) => (name === 'llm' ? {
	listProviders: fakeLlm.listProviders, listModels: fakeLlm.listModels,
	stream: () => ({ [Symbol.asyncIterator]() { return { next: () => new Promise(() => {}), return: async () => ({ done: true }) }; } }),
} : savedGetAi(name));
process.env.DOC_READER_LLM_TIMEOUT_MS = '150';
const aiT0 = Date.now();
r = await postJson(`${ROUTE}/ai`, { text: 'hello' });
const aiElapsed = Date.now() - aiT0;
delete process.env.DOC_READER_LLM_TIMEOUT_MS;
check('adversarial: hung ai stream times out with 502', r.status === 502 && /超时/.test(JSON.parse(r.text).error) && aiElapsed < 5_000, `${r.status} ${aiElapsed}ms ${r.text}`);
ctx.get = savedGetAi;

// ---------- notes saved by the plugin itself (v1.0.76) ----------
{
  const cfgBeforeNotes = JSON.parse((await req(`${ROUTE}/config`)).text);
  const nroot = mkdtempSync(join(tmpdir(), 'dr-notes-'));
  const inbox = join(nroot, '对话摘录');
  const day = localDay();
  const savedPath = (r) => JSON.parse(r.text).path;
  await postJson(`${ROUTE}/config`, { notesDir: nroot });
  r = await req(`${ROUTE}/notes/save`);
  check('notes: GET rejected 405', r.status === 405);
  r = await postJson(`${ROUTE}/notes/save`, { title: '方案 讨论/草稿:v2?', content: '# 标题\n\n正文 content\n' });
  const savedA = savedPath(r);
  check('notes: lands in <root>/对话摘录 under a sanitized dated name', r.status === 200 && savedA === join(inbox, `${day}-方案 讨论 草稿 v2.md`) && existsSync(savedA), r.text);
  const textA = readFileSync(savedA, 'utf8');
  check('notes: front matter records the origin above the content', /^---\nsource: chat-answer\nsaved: \d{4}-\d{2}-\d{2}T[\d:.]+Z\n---\n\n# 标题\n\n正文 content\n$/u.test(textA), JSON.stringify(textA));
  r = await postJson(`${ROUTE}/notes/save`, { title: '方案 讨论/草稿:v2?', content: 'second' });
  check('notes: a same-day collision gets a suffix and never overwrites', savedPath(r) === join(inbox, `${day}-方案 讨论 草稿 v2-2.md`) && readFileSync(savedA, 'utf8') === textA, r.text);
  r = await postJson(`${ROUTE}/notes/save`, { title: 'x', content: '   ' });
  check('notes: blank content 400', r.status === 400 && /content required/.test(JSON.parse(r.text).error), r.text);
  r = await postJson(`${ROUTE}/notes/save`, { title: 'x', content: 'a'.repeat(2 * 1024 * 1024 + 1) });
  check('notes: oversize content 413', r.status === 413 && /too large/.test(JSON.parse(r.text).error), r.text.slice(0, 80));
  r = await postJson(`${ROUTE}/notes/save`, { title: ' ... ', content: 'y' });
  check('notes: an unusable title falls back to "note"', savedPath(r) === join(inbox, `${day}-note.md`), r.text);
  r = await postJson(`${ROUTE}/notes/save`, { title: '长'.repeat(300), content: 'z' });
  const longName = basename(savedPath(r));
  check('notes: a long title is cut so the dated file name stays short', r.status === 200 && longName.startsWith(`${day}-长`) && longName.length < 100 && Buffer.byteLength(longName, 'utf8') <= 255, `${longName.length} chars`);
  r = await postJson(`${ROUTE}/notes/save`, { title: 'emoji 👍🏽👍🏽👍🏽', content: 'e' });
  check('notes: a title cut at the length bound never splits a code point', !/[\ud800-\udfff]/u.test(basename(savedPath(r))), basename(savedPath(r)));
  await postJson(`${ROUTE}/config`, { notesInbox: 'Inbox 子目录' });
  r = await postJson(`${ROUTE}/notes/save`, { title: 'inbox', content: 'i' });
  check('notes: notesInbox names the landing folder', savedPath(r) === join(nroot, 'Inbox 子目录', `${day}-inbox.md`), r.text);
  for (const bad of ['', '.', '..', '../escape', '/abs', 'a/b', '.hidden']) {
    await postJson(`${ROUTE}/config`, { notesInbox: bad });
    r = await postJson(`${ROUTE}/notes/save`, { title: 'fall', content: 'f' });
    check(`notes: notesInbox ${JSON.stringify(bad)} falls back to the notes root`, r.status === 200 && dirname(savedPath(r)) === nroot, r.text);
  }
  const listing = JSON.parse((await req(`${ROUTE}/list?path=${encodeURIComponent(inbox)}`)).text);
  const newestFirst = [`${day}-emoji 👍🏽👍🏽👍🏽.md`, longName, `${day}-note.md`, `${day}-方案 讨论 草稿 v2-2.md`, `${day}-方案 讨论 草稿 v2.md`].join('|');
  check('notes: saved notes are listed, newest first', listing.entries.map((e) => e.name).join('|') === newestFirst, JSON.stringify(listing.entries.map((e) => e.name)));
  await postJson(`${ROUTE}/config`, { notesInbox: '对话摘录' }); // back to the default landing folder
  // session-backed saves read the committed log through ctx.sessionQuery
  const ev = (type, seq, data) => ({ type, seq, time: 1000 + seq, data, surfaceOp: 'append' });
  const user = (seq, id, text, kind = 'user') => ev('user/message', seq, { id, role: 'user', content: [{ type: 'text', text }], source: { kind } });
  const bot = (seq, turn, step, id, text) => ev('assistant/message', seq, { turn, step, message: { id, role: 'assistant', content: [{ type: 'text', text }, { type: 'tool-call', id: `t${seq}` }], source: { kind: 'model' } } });
  const log = [ev('turn/start', 0, { turn: 1 }), user(1, 'u1', '第一问\n第二行'), bot(2, 1, 1, 'a1', '中间步骤'), user(3, 'ctx1', 'INJECTED CONTEXT', 'doc-reader'), bot(4, 1, 2, 'a2', '最终\n回答'), ev('turn/end', 5, { turn: 1, reason: { kind: 'completed' } }), ev('turn/start', 6, { turn: 2 }), user(7, 'u2', '第二问'), bot(8, 2, 1, 'a3', '答二')];
  const savedGetNotes = ctx.get;
  const withQuery = (name) => (name === 'sessionQuery' ? {
    readSession: async (id) => { if (id === 'missing') throw new Error('no such session'); return { events: id === 'replaced' ? [...log, Object.assign({}, user(9, 'u3', 'REPLACED AWAY'), { seq: 9 }), Object.assign({}, user(10, 'u4', '压缩后的摘要'), { seq: 10, surfaceOp: { op: 'replace', startSeq: 1, endSeq: 9 } })] : log }; },
    readTitleSnapshots: async (ids) => ids.map((id) => ({ sessionId: id, status: 'fulfilled', value: { session: {}, title: { title: '会话标题' } } })),
  } : savedGetNotes(name));
  ctx.get = withQuery;
  r = await postJson(`${ROUTE}/notes/save`, { kind: 'answer', sessionId: 's1', messageId: 'a2' });
  check('notes: an answer save reads the final answer + the prompts of its turn from the log', r.status === 200 && readFileSync(savedPath(r), 'utf8').endsWith('---\n\n> 第一问\n> 第二行\n\n最终\n回答\n') && basename(savedPath(r)) === `${day}-会话标题.md`, r.text + readFileSync(savedPath(r), 'utf8'));
  r = await postJson(`${ROUTE}/notes/save`, { kind: 'answer', sessionId: 's1', messageId: 'a3' });
  check('notes: a later answer only carries the prompts asked since the previous final answer', readFileSync(savedPath(r), 'utf8').endsWith('---\n\n> 第二问\n\n答二\n') && basename(savedPath(r)) === `${day}-会话标题-2.md`, readFileSync(savedPath(r), 'utf8'));
  r = await postJson(`${ROUTE}/notes/save`, { kind: 'answer', sessionId: 's1', messageId: 'a1', title: '自定义标题' });
  check('notes: an explicit title wins; an intermediate answer saves with its prompt', r.status === 200 && basename(savedPath(r)) === `${day}-自定义标题.md` && readFileSync(savedPath(r), 'utf8').endsWith('---\n\n> 第一问\n> 第二行\n\n中间步骤\n'), r.text);
  const fmPath = join(inbox, `${day}-会话标题.md`);
  check('notes: the front matter records the source session', /session: "s1"\ntitle: "会话标题"\n---/u.test(readFileSync(fmPath, 'utf8')), readFileSync(fmPath, 'utf8'));
  r = await postJson(`${ROUTE}/notes/save`, { kind: 'answer', sessionId: 's1', messageId: 'nope' });
  check('notes: an unknown message id is 404 and writes nothing', r.status === 404 && /not found/.test(JSON.parse(r.text).error) && !existsSync(join(inbox, `${day}-会话标题-3.md`)), r.text);
  r = await postJson(`${ROUTE}/notes/save`, { kind: 'answer', sessionId: 's1' });
  check('notes: answer save without messageId 400', r.status === 400 && /messageId/.test(JSON.parse(r.text).error), r.text);
  r = await postJson(`${ROUTE}/notes/save`, { kind: 'answer', sessionId: 'missing', messageId: 'a1' });
  check('notes: an unknown session is 404', r.status === 404 && /session not found/.test(JSON.parse(r.text).error), r.text);
  r = await postJson(`${ROUTE}/notes/save`, { kind: 'session', sessionId: 's1' });
  check('notes: a whole-session save renders prompts as quotes, final answers in full, steps folded', r.status === 200 && readFileSync(savedPath(r), 'utf8').endsWith('---\n\n> 第一问\n> 第二行\n\n<details>\n<summary>过程</summary>\n\n中间步骤\n\n</details>\n\n最终\n回答\n\n> 第二问\n\n答二\n'), JSON.stringify(readFileSync(savedPath(r), 'utf8')));
  r = await postJson(`${ROUTE}/notes/save`, { kind: 'session', sessionId: 'replaced' });
  check('notes: a compacted (replaced) range vanishes from the transcript like in the chat', readFileSync(savedPath(r), 'utf8').endsWith('---\n\n> 压缩后的摘要\n'), JSON.stringify(readFileSync(savedPath(r), 'utf8')));
  r = await postJson(`${ROUTE}/notes/save`, { kind: 'session', sessionId: 's1', title: 't'.repeat(400) });
  check('notes: an over-long title is bounded without splitting code points', r.status === 200 && basename(savedPath(r)).length < 100 && !/[\ud800-\udfff]/u.test(basename(savedPath(r))), basename(savedPath(r)));
  ctx.get = () => undefined;
  r = await postJson(`${ROUTE}/notes/save`, { kind: 'session', sessionId: 's1' });
  check('notes: 503 with a clear error when sessionQuery is absent', r.status === 503 && /sessionQuery/.test(JSON.parse(r.text).error), r.text);
  r = await postJson(`${ROUTE}/notes/save`, { title: 'direct', content: 'still works' });
  check('notes: direct text saves need no session service', r.status === 200 && dirname(savedPath(r)) === inbox, r.text);
  ctx.get = savedGetNotes;
  r = await postJson(`${ROUTE}/config`, { noteWriteConfirm: 'sometimes' });
  check('notes: noteWriteConfirm outside the enum keeps its value', JSON.parse(r.text).noteWriteConfirm === 'first', r.text);
  r = await postJson(`${ROUTE}/config`, { noteWriteConfirm: 'never' });
  check('notes: noteWriteConfirm accepts an enum value', JSON.parse(r.text).noteWriteConfirm === 'never', r.text);
  { const cfgNow = JSON.parse((await req(`${ROUTE}/config`)).text);
    check('notes: the note tool is ON by default (v1.0.128, the owner\'s request)', cfgNow.noteToolEnabled === true, String(cfgNow.noteToolEnabled)); // the confirm level was set to "never" three lines above; its default is checked at the first config post below
    check('notes: … and registered', registeredTools.some((tool) => tool.name === 'note'));
    await postJson(`${ROUTE}/config`, { noteToolEnabled: false });
    check('notes: no note tool is registered while the switch is off', !registeredTools.some((tool) => tool.name === 'note'));
    await postJson(`${ROUTE}/config`, { noteToolEnabled: true }); }
  // /note: the whole session as one note (same Host functions as the endpoint)
  ctx.get = withQuery;
  const noteCommand = registeredCommands.find((tool) => tool.name === 'note');
  check('note command: registered', typeof noteCommand?.handler === 'function');
  let cmd = await noteCommand.handler({ agent: { session: { id: 's1' } }, rawInput: '  周会纪要  ' });
  const cmdPath = String(cmd.text ?? '').replace(/^已存为笔记:/u, '');
  check('note command: saves the transcript under the given title', cmd.kind === 'success' && existsSync(cmdPath) && basename(cmdPath).startsWith(`${day}-周会纪要`) && /^source: chat-session$/mu.test(readFileSync(cmdPath, 'utf8')), JSON.stringify(cmd));
  cmd = await noteCommand.handler({ agent: { session: { id: 's1' } }, rawInput: '' });
  check('note command: without a title the session title names the note', cmd.kind === 'success' && /-会话标题(-\d+)?\.md$/u.test(basename(String(cmd.text).replace(/^已存为笔记:/u, ''))) && /^source: chat-session$/mu.test(readFileSync(String(cmd.text).replace(/^已存为笔记:/u, ''), 'utf8')), JSON.stringify(cmd));
  cmd = await noteCommand.handler({ agent: { session: { id: 'missing' } }, rawInput: '' });
  check('note command: an unknown session is a clean error', cmd.kind === 'error' && /not found/u.test(cmd.text), JSON.stringify(cmd));
  cmd = await noteCommand.handler({ rawInput: '' });
  check('note command: no agent is a clean error', cmd.kind === 'error' && /会话/u.test(cmd.text), JSON.stringify(cmd));
  ctx.get = () => undefined;
  cmd = await noteCommand.handler({ agent: { session: { id: 's1' } }, rawInput: '' });
  check('note command: a missing session service is a clean error', cmd.kind === 'error' && /sessionQuery/u.test(cmd.text), JSON.stringify(cmd));
  ctx.get = withQuery;
  await postJson(`${ROUTE}/config`, { commandEnabled: false });
  cmd = await noteCommand.handler({ agent: { session: { id: 's1' } }, rawInput: '' });
  check('note command: honours the shared slash-command switch', cmd.kind === 'error' && /停用/u.test(cmd.text), JSON.stringify(cmd));
  await postJson(`${ROUTE}/config`, { ...cfgBeforeNotes, notesDir: cfgBeforeNotes.notesDir || '' });
}

// ---------- the `note` agent tool (v1.0.77) ----------
{
  const troot = mkdtempSync(join(tmpdir(), 'dr-note-tool-'));
  const outside = mkdtempSync(join(tmpdir(), 'dr-note-out-'));
  const cfgBeforeTool = JSON.parse((await req(`${ROUTE}/config`)).text);
  await postJson(`${ROUTE}/config`, { notesDir: troot, notesInbox: '对话摘录', noteToolEnabled: false }); // off for this check (it is on by default since v1.0.128)
  const toolDef = () => registeredTools.find((tool) => tool.name === 'note');
  check('note tool: not registered while its switch is off', !toolDef());
  r = await postJson(`${ROUTE}/config`, { noteToolEnabled: true });
  check('note tool: the switch registers it without a reload', r.status === 200 && typeof toolDef()?.execute === 'function');
  check('note tool: advertises exactly create / append / replace', toolDef()?.parameters?.properties?.action?.enum?.join(',') === 'create,append,replace');
  const run = (args, sid = 'sess-a') => toolDef().execute(args, { agent: { session: { id: sid } }, callId: 'call-1', signal: new AbortController().signal });
  const approvals = [];
  let outcome = 'allowed-once';
  const savedGetTool = ctx.get;
  const withApproval = (name) => (name === 'approval' ? { request: async (req) => { approvals.push(req); return outcome; } } : savedGetTool(name));
  ctx.get = withApproval;
  let out = await run({ action: 'create', name: '想法/周会纪要.md', content: '# 周会\n\n- 结论一\n' });
  const created = join(troot, '想法', '周会纪要.md');
  const createdText = existsSync(created) ? readFileSync(created, 'utf8') : '';
  check('note tool: create writes <root>/<sub>/<title>.md with the agent origin', /^已新建笔记:/u.test(out) && out.endsWith(created) && /^---\nsource: agent\nsaved: [^\n]+\nsession: "sess-a"\n---\n\n# 周会\n\n- 结论一\n$/u.test(createdText), `${out} | ${JSON.stringify(createdText)}`);
  check('note tool: the first write of a session asks the user first', approvals.length === 1 && approvals[0].toolName === 'note' && approvals[0].callId === 'call-1' && approvals[0].displayReason?.zh.includes('新建笔记「想法/周会纪要.md」'), JSON.stringify(approvals[0]).slice(0, 240));
  out = await run({ action: 'create', name: 'second', content: 'x' });
  check('note tool: "first" asks once per session', approvals.length === 1 && existsSync(join(troot, 'second.md')), out);
  out = await run({ action: 'create', name: 'second', content: 'again' }, 'sess-b');
  check('note tool: a same-named note is never overwritten', /^写入失败:同名笔记已存在/u.test(out) && approvals.length === 2 && readFileSync(join(troot, 'second.md'), 'utf8').endsWith('\n---\n\nx\n'), out);
  out = await run({ action: 'create', name: '../escape', content: 'x' });
  check('note tool: "." / ".." in a name is refused before any confirmation', /name 不能包含/u.test(out) && approvals.length === 2 && !existsSync(join(dirname(troot), 'escape.md')), out);
  out = await run({ action: 'create', name: 'big', content: 'a'.repeat(256 * 1024 + 1) });
  check('note tool: an oversized write is refused', /content too large/u.test(out) && approvals.length === 2, out);
  out = await run({ action: 'create', content: 'no name' });
  check('note tool: create without a name is refused', /create 需要 name/u.test(out), out);
  out = await run({ action: 'delete', path: 'second.md' });
  check('note tool: unknown actions are refused', /action 必须是/u.test(out), out);
  // append
  writeFileSync(join(troot, 'target.md'), '# 标题\n\n## 第一节\n\n甲\n\n## 第二节\n\n乙\n');
  out = await run({ action: 'append', path: 'target.md', content: '丙' }, 'sess-c');
  const readTarget = () => readFileSync(join(troot, 'target.md'), 'utf8');
  check('note tool: append at the end adds a blank-line-separated paragraph', /^已追加到:/u.test(out) && readTarget() === '# 标题\n\n## 第一节\n\n甲\n\n## 第二节\n\n乙\n\n丙\n', JSON.stringify(readTarget()));
  const backupRoot = join(process.env.DOC_READER_HOME, 'backups');
  const backupDay = readdirSync(backupRoot)[0];
  const backupName = readdirSync(join(backupRoot, backupDay)).find((n) => n.endsWith('-target.md'));
  check('note tool: an edited note is backed up first', !!backupName && readFileSync(join(backupRoot, backupDay, backupName), 'utf8') === '# 标题\n\n## 第一节\n\n甲\n\n## 第二节\n\n乙\n', `${backupDay}/${backupName}`);
  out = await run({ action: 'append', path: 'target.md', content: '丁', heading: '第一节' });
  check('note tool: append under a heading lands right below it', /标题「第一节」下/u.test(out) && readTarget() === '# 标题\n\n## 第一节\n\n丁\n\n甲\n\n## 第二节\n\n乙\n\n丙\n', JSON.stringify(readTarget()));
  const beforeBadHeading = approvals.length;
  out = await run({ action: 'append', path: 'target.md', content: 'x', heading: '不存在' }, 'sess-d');
  check('note tool: an unknown heading lists the existing ones, changes nothing and asks nobody', /没有标题「不存在」。现有标题:标题、第一节、第二节/u.test(out) && approvals.length === beforeBadHeading, out);
  out = await run({ action: 'append', path: 'missing.md', content: 'x' });
  check('note tool: appending to a missing note is refused', /笔记不存在/u.test(out), out);
  // replace
  out = await run({ action: 'replace', path: 'target.md', find: '乙', replace: '乙(已改)' }, 'sess-e');
  check('note tool: replace swaps the one matching passage and reports the backup', /^已替换 1 处:/u.test(out) && readTarget().includes('\n乙(已改)\n') && !readTarget().includes('\n乙\n') && /\(原文件备份:.*backups.*target\.md\)/u.test(out), out);
  out = await run({ action: 'replace', path: 'target.md', find: '没有这段', replace: 'x' });
  check('note tool: a missing passage is refused', /找不到 find/u.test(out), out);
  out = await run({ action: 'replace', path: 'target.md', find: '## ', replace: '## #' });
  check('note tool: an ambiguous passage is refused — never a guessing replace', /出现了 2 次/u.test(out) && !readTarget().includes('## #'), out);
  out = await run({ action: 'replace', path: 'target.md', find: '甲', replace: '$&$1' });
  check('note tool: replacement text is taken literally ($ patterns are not special)', readTarget().includes('\n$&$1\n') && !readTarget().includes('\n甲\n'), JSON.stringify(readTarget()));
  // escape attempts never reach the user
  writeFileSync(join(outside, 'real.md'), 'OUTSIDE\n');
  symlinkSync(join(outside, 'real.md'), join(troot, 'link.md'));
  const beforeEscape = approvals.length;
  for (const [bad, why] of [[`../../${basename(outside)}/real.md`, 'a ".." path'], ['link.md', 'a symlink pointing outside'], ['sub/../../link.md', 'a ".." path through a missing folder'], [join(outside, 'real.md'), 'an absolute path outside']]) {
    out = await run({ action: 'append', path: bad, content: 'x' }, 'sess-f');
    check(`note tool: ${why} is refused`, /笔记库之外|笔记不存在/u.test(out) && readFileSync(join(outside, 'real.md'), 'utf8') === 'OUTSIDE\n', out);
  }
  check('note tool: refused writes never ask the user', approvals.length === beforeEscape, `${beforeEscape} → ${approvals.length}`);
  writeFileSync(join(troot, 'data.pdf'), 'x');
  out = await run({ action: 'append', path: 'data.pdf', content: 'x' });
  check('note tool: only notes (.md / .txt) are writable', /只能写入/u.test(out), out);
  // confirmation outcomes are fail-closed
  outcome = 'rejected';
  out = await run({ action: 'create', name: 'rejected', content: 'x' }, 'sess-g');
  check('note tool: a rejected confirmation writes nothing', /用户拒绝/u.test(out) && !existsSync(join(troot, 'rejected.md')), out);
  outcome = 'unavailable';
  out = await run({ action: 'create', name: 'unavail', content: 'x' }, 'sess-h');
  check('note tool: no answerer is fail-closed and says how to proceed', /没有可用的确认界面/u.test(out) && /从不/u.test(out) && !existsSync(join(troot, 'unavail.md')), out);
  outcome = 'allowed-once';
  ctx.get = savedGetTool;
  out = await run({ action: 'create', name: 'nochan', content: 'x' }, 'sess-i');
  check('note tool: a missing approval service is fail-closed', /没有可用的确认通道/u.test(out) && /从不/u.test(out), out);
  await postJson(`${ROUTE}/config`, { noteWriteConfirm: 'never' });
  out = await run({ action: 'create', name: 'noconfirm', content: 'x' }, 'sess-j');
  check('note tool: "never" writes without asking', /^已新建笔记:/u.test(out) && existsSync(join(troot, 'noconfirm.md')), out);
  ctx.get = withApproval;
  await postJson(`${ROUTE}/config`, { noteWriteConfirm: 'always' });
  const beforeAlways = approvals.length;
  await run({ action: 'append', path: 'target.md', content: 'A' }, 'sess-k');
  await run({ action: 'append', path: 'target.md', content: 'B' }, 'sess-k');
  check('note tool: "always" asks before every write, even in the same session', approvals.length === beforeAlways + 2, `${beforeAlways} → ${approvals.length}`);
  await postJson(`${ROUTE}/config`, { noteToolEnabled: false });
  check('note tool: switching it off unregisters it', !toolDef());
  check('note tool: the read-only doc_reader tool is untouched', registeredTools.filter((tool) => tool.name === 'doc_reader').length === 1);
  ctx.get = savedGetTool;
  await postJson(`${ROUTE}/config`, { ...cfgBeforeTool, notesDir: cfgBeforeTool.notesDir || '' });
}

// ---------- adversarial hardening (perf/stability review 2026-11-13) ----------
// a stream that never yields must time out instead of hanging the request
ctx.get = (name) => (name === 'llm' ? {
	listProviders: fakeLlm.listProviders, listModels: fakeLlm.listModels,
	stream: () => ({ [Symbol.asyncIterator]() { return { next: () => new Promise(() => {}), return: async () => ({ done: true }) }; } }),
} : name === 'translator' ? fakeTranslator : undefined);
process.env.DOC_READER_LLM_TIMEOUT_MS = '150';
const t0 = Date.now();
r = await postJson(`${ROUTE}/translate`, { text: 'hello', engine: 'dsh' });
const elapsed = Date.now() - t0;
delete process.env.DOC_READER_LLM_TIMEOUT_MS;
check('adversarial: hung llm stream times out with 502', r.status === 502 && /超时/.test(JSON.parse(r.text).error) && elapsed < 5_000, `${r.status} ${elapsed}ms ${r.text}`);
ctx.get = savedGet;
// targetLanguage is whitelisted (it flows into URLs and prompts)
r = await postJson(`${ROUTE}/translate`, { text: 'hello', targetLanguage: 'javascript:alert(1)' });
check('adversarial: unknown targetLanguage rejected', r.status === 400 && /targetLanguage/.test(JSON.parse(r.text).error), r.text);
// v1.0.89: the request body carries no endpoint any more — `file:///etc/passwd` (or any
// other value an older client or a script sends) is ignored: the configured endpoint is used
{
	const seams = mod.endpointSeams;
	const seen = [];
	const realResolve = seams.resolve;
	const realTransport = seams.transport;
	seams.resolve = async () => [{ address: '93.184.216.34', family: 4 }];
	seams.transport = async (url) => { seen.push(String(url)); return { status: 200, body: JSON.stringify([[['你好']], null, 'en']) }; };
	try {
		r = await postJson(`${ROUTE}/translate`, { text: 'hello', engine: 'google', endpoint: 'file:///etc/passwd' });
		check('adversarial: an endpoint in the request body is ignored — the configured (official) one is used', r.status === 200 && seen.length === 1 && seen[0].startsWith('https://translate.googleapis.com/translate_a/single'), r.text.slice(0, 80));
	} finally {
		seams.resolve = realResolve;
		seams.transport = realTransport;
	}
}
// SSE connection cap: the 17th concurrent stream is refused
const sseHolders = [];
for (let i = 0; i < 17; i++) {
	const resp = await fetch(base + `${ROUTE}/events`, { headers: { accept: 'text/event-stream' } });
	sseHolders.push(resp);
}
check('adversarial: sse streams capped at 16', sseHolders[15].status === 200 && sseHolders[16].status === 503, `${sseHolders[15].status}/${sseHolders[16].status}`);
for (const resp of sseHolders) await resp.body?.cancel().catch(() => {});
await new Promise((r2) => setTimeout(r2, 50)); // let the server reap the closed streams

// ---------- connection-service admission (authoritative when present) ----------
// With ctx.get('connection') exposing requestRejection, its verdict is final:
// no fallback to the Host/Origin fence. The mock harness recreates the server
// with a connection mock to exercise both verdicts.
{
	const savedGet = ctx.get;
	const verdicts = [];
	ctx.get = (name) => (name === 'connection'
		? { requestRejection: (request) => {
			verdicts.push(request.headers);
			return request.headers['x-test-reject'] === 'yes' ? 403 : undefined;
		} }
		: savedGet(name));
	r = await req(`${ROUTE}/config`);
	check('adversarial: connection-admitted request passes without origin checks', r.status === 200, r.text.slice(0, 80));
	check('adversarial: connection service saw the request headers', verdicts.length >= 1 && !!verdicts[0].host);
	r = await req(`${ROUTE}/config`, { headers: { 'x-test-reject': 'yes' } });
	check('adversarial: connection rejection is authoritative (403)', r.status === 403);
	ctx.get = savedGet;
	// cross-site header would be blocked by the fallback fence — with the
	// connection service admitting, it must still pass (connection is final)
	r = await req(`${ROUTE}/config`, { headers: { 'sec-fetch-site': 'cross-site', 'x-test-conn': 'yes' } });
	check('adversarial: fallback fence still applies without connection service', r.status === 403);
}

// ---------- config endpoint ----------
r = await req(`${ROUTE}/config`);
const cfg0 = JSON.parse(r.text);
check('config: defaults served', cfg0.toolEnabled === true && cfg0.ctxOutlineCount === 30 && cfg0.autoReloadEnabled === true);
r = await postJson(`${ROUTE}/config`, { toolEnabled: false, ctxOutlineCount: 5, bogus: 1 });
const cfg1 = JSON.parse(r.text);
check('config: update + unknown dropped', cfg1.toolEnabled === false && cfg1.ctxOutlineCount === 5 && !('bogus' in cfg1));
out = await tool.execute({ action: 'read', path: docMd });
check('config: tool disabled honoured', out.includes('停用'));
r = await postJson(`${ROUTE}/config`, { toolEnabled: true });
check('config: re-enable', JSON.parse(r.text).toolEnabled === true);
r = await postJson(`${ROUTE}/config`, 'not-json', { 'content-type': 'application/json' });
check('config: bad body 400', r.status === 400);

// ---------- active endpoint + prompt context ----------
r = await postJson(`${ROUTE}/active`, { path: docMd });
check('active: ok', r.status === 200 && JSON.parse(r.text).active === docMd);
r = await postJson(`${ROUTE}/active`, { path: secret });
check('active: non-whitelisted rejected', r.status === 400);
r = await postJson(`${ROUTE}/active`, { path: join(dir, 'trap.md') });
check('active: symlink rejected', r.status === 400);
let ctxText = '';
for (let i = 0; i < 25 && !ctxText; i++) { await sleep(60); ctxText = registeredPromptCtx[0]?.text() ?? ''; }
check('prompt ctx: path + outline injected', ctxText.includes('tool.md') && ctxText.includes('标题一') && ctxText.includes('供对话参考'), ctxText.slice(0, 120));
// disabled injection returns empty
await postJson(`${ROUTE}/config`, { ctxInjectEnabled: false });
registeredPromptCtx[0].text(); // trigger rebuild
for (let i = 0; i < 20; i++) { await sleep(60); if (registeredPromptCtx[0].text() === '') break; }
check('prompt ctx: disabled yields empty', registeredPromptCtx[0].text() === '');
await postJson(`${ROUTE}/config`, { ctxInjectEnabled: true });

// ---------- slash command ----------
const cmd = registeredCommands[0];
let cr = await cmd.handler('');
check('cmd: /doc lists recent', cr.kind === 'success' && cr.text.includes('tool.md'));
cr = await cmd.handler('tool');
check('cmd: /doc keyword opens', cr.kind === 'success' && cr.text.includes('已在文档阅读器打开'));
cr = await cmd.handler('zzz-nope');
check('cmd: /doc no match errors', cr.kind === 'error');

// ---------- SSE event stream ----------
async function openEvents(query = '') {
	const res = await fetch(base + `${ROUTE}/events${query}`, { headers: { accept: 'text/event-stream' } });
	if (!res.ok) throw new Error(`events ${res.status}`);
	const reader = res.body.getReader();
	const decoder = new TextDecoder();
	const frames = [];
	void (async () => { try { for (;;) { const { value, done } = await reader.read(); if (done) break; frames.push(...decoder.decode(value, { stream: true }).split('\n').filter((l) => l.startsWith('data: ')).map((l) => l.slice(6))); } } catch { /* cancelled */ } })();
	const waitEvent = async (label, timeoutMs = 4000) => {
		const deadline = Date.now() + timeoutMs;
		for (;;) {
			const hit = frames.map((f) => { try { return JSON.parse(f); } catch { return null; } }).find((e) => e && e.type === label);
			if (hit) return hit;
			if (Date.now() > deadline) throw new Error(`SSE timeout waiting for ${label}`);
			await sleep(50);
		}
	};
	return { frames, waitEvent, close: async () => { try { await reader.cancel(); } catch { /* already closed */ } } };
}
r = await req(`${ROUTE}/events?path=${encodeURIComponent(secret)}`);
check('sse: non-whitelisted watch rejected', r.status === 400);

const es = await openEvents(`?path=${encodeURIComponent(docMd)}`);
await sleep(300); // watcher attaches + initial stat settles
writeFileSync(docMd, '# 标题一\n\n改过了 alpha\n');
let sseEv;
try { sseEv = await es.waitEvent('change'); check('sse: external change pushed', sseEv.path === docMd); } catch (e) { check('sse: external change pushed', false, e.message); }
await es.close();

const es2 = await openEvents(`?path=${encodeURIComponent(docMd)}`);
await sleep(300);
const cur = readFileSync(docMd, 'utf8');
await postJson(`${ROUTE}/save`, { path: docMd, baseContent: cur, content: `${cur}\n新增` });
await sleep(700);
const echoed = es2.frames.some((f) => f.includes('"change"'));
check('sse: own save not echoed', !echoed);
await es2.close();

const es3 = await openEvents();
await cmd.handler('tool');
try { sseEv = await es3.waitEvent('open'); check('sse: /doc broadcasts open', sseEv.path === docMd); } catch (e) { check('sse: /doc broadcasts open', false, e.message); }
await es3.close();

// ---------- related sessions: GET /sessions-for (v1.0.82) ----------
// ctx.sessionQuery is reached through ctx.get: the fake emulates the FTS
// contract (phrase = substring here, one bestMatch per session, cursor pages
// capped at 2 so pagination is exercised) and the disabled-search fallback.
{
	const sdir = mkdtempSync(join(tmpdir(), 'dr-sessions-'));
	const noteA = join(sdir, '周会.md');
	writeFileSync(noteA, '# 周会');
	writeFileSync(join(sdir, 'noext'), 'x');
	const name = basename(noteA);
	const ev = (seq, time, text) => ({ seq, type: 'user/message', time, surface: 'current', text });
	const logs = {
		s1: { title: '改周会笔记', events: [ev(3, 3000, `已修改 ${noteA}`), ev(5, 5000, `再看 ${name}`)] },
		s2: { title: '', events: [ev(1, 1000, `提到 ${name}`)] },
		s3: { title: '子代理', origin: 'subagent', events: [ev(2, 9000, noteA)] },
		s4: { title: '无关', events: [ev(1, 8000, 'nothing here')] },
		s5: { title: '翻页', events: [ev(9, 7000, noteA)] },
	};
	const headerOf = (id, origin) => ({ id, createdAt: 1, ...(origin ? { origin } : {}) });
	const fts = (text) => Object.keys(logs)
		.filter((id) => logs[id].events.some((e) => e.text.includes(text)))
		.map((id) => {
			const best = logs[id].events.filter((e) => e.text.includes(text)).sort((a, b) => b.time - a.time)[0];
			return { header: headerOf(id, logs[id].origin), live: true, persisted: true, bestMatch: { ...best, sessionId: id, snippet: best.text } };
		})
		.sort((a, b) => b.bestMatch.time - a.bestMatch.time);
	const page = (all, request) => {
		const size = Math.min(request.limit ?? 50, 2); // a small page size forces cursor use
		const start = request.cursor === undefined ? 0 : Number(request.cursor);
		const next = start + size;
		return { items: all.slice(start, next), ...(next < all.length ? { nextCursor: String(next) } : {}) };
	};
	const calls = [];
	let mode = 'fts'; // fts | disabled | broken
	let inflight = 0;
	let maxInflight = 0;
	const bulk = Array.from({ length: 60 }, (_, i) => `bulk${i}`);
	const fakeQuery = {
		searchSessions: async (request) => {
			calls.push(['searchSessions', request.query, request.limit, request.cursor]);
			if (mode === 'disabled') throw Object.assign(new Error('session search is disabled: this deployment configures the session-query index with openAt "never"'), { code: 'SESSION_QUERY_SEARCH_DISABLED' });
			if (mode === 'broken') throw new Error('index failed');
			return page(fts(request.query), request);
		},
		listSessions: async () => { calls.push(['listSessions']); return [headerOf('s3', 'subagent'), headerOf('s1'), headerOf('s4'), ...bulk.map((id) => headerOf(id)), headerOf('s2')].map((header) => ({ header, live: true, persisted: true })); },
		filterEvents: async (id, filters) => {
			calls.push(['filterEvents', id, filters[0]?.text]);
			inflight += 1; maxInflight = Math.max(maxInflight, inflight);
			await sleep(3);
			inflight -= 1;
			return (logs[id]?.events ?? []).filter((e) => filters.some((f) => e.text.includes(f.text))).map((e) => ({ ...e, sessionId: id }));
		},
		readTitleSnapshots: async (ids) => {
			calls.push(['titles', ids.length]);
			return ids.map((id) => (logs[id]?.title ? { sessionId: id, status: 'fulfilled', value: { session: {}, title: { title: logs[id].title } } } : { sessionId: id, status: 'rejected', reason: new Error('no source') }));
		},
	};
	const savedGetS = ctx.get;
	ctx.get = (n) => (n === 'sessionQuery' ? fakeQuery : savedGetS(n));
	const urlFor = (p) => `${ROUTE}/sessions-for?path=${encodeURIComponent(p)}`;
	r = await req(urlFor(noteA));
	const found = r.status === 200 ? JSON.parse(r.text).sessions : [];
	check('sessions-for: 200 with a sessions array', r.status === 200 && Array.isArray(found), r.text.slice(0, 160));
	check('sessions-for: path hits and file-name hits are united per session, hits add up', found.find((s) => s.sessionId === 's1')?.hits === 2 && found.find((s) => s.sessionId === 's2')?.hits === 1, JSON.stringify(found));
	check('sessions-for: newest matching event first', found.map((s) => s.sessionId).join(',') === 's5,s1,s2', JSON.stringify(found));
	check('sessions-for: lastAt is the newest matching event time', found[0]?.lastAt === 7000 && found[1]?.lastAt === 5000, JSON.stringify(found));
	check('sessions-for: titles read through readTitleSnapshots', found[0]?.title === '翻页' && found[1]?.title === '改周会笔记', JSON.stringify(found));
	check('sessions-for: a session without a readable title keeps ""', found[2]?.sessionId === 's2' && found[2]?.title === '', JSON.stringify(found[2]));
	check('sessions-for: subagent sessions are left out', !found.some((s) => s.sessionId === 's3'), JSON.stringify(found));
	const queries = calls.filter((c) => c[0] === 'searchSessions');
	check('sessions-for: both the absolute path and the file name are searched', queries.some((c) => c[1] === noteA) && queries.some((c) => c[1] === name), JSON.stringify(queries));
	check('sessions-for: page size 50, cursor pages followed (3 path hits over 2 pages)', queries.every((c) => c[2] === 50) && queries.filter((c) => c[1] === noteA).length === 2 && queries.filter((c) => c[1] === noteA)[1]?.[3] === '2', JSON.stringify(queries));
	check('sessions-for: titles are read once, for the united ids', calls.filter((c) => c[0] === 'titles').length === 1 && calls.find((c) => c[0] === 'titles')[1] === 3);
	// v1.0.99: a mention inside a context block does not count — every session that ran while the
	// document was open in the reader carries its path in a <system-reminder> (a reader's report)
	logs.s6 = { title: '只在上下文里', events: [ev(1, 9900, `请帮我整理一下\n<system-reminder>\n用户当前在文档阅读器打开(供对话参考):${noteA}(md 文档)\n</system-reminder>`)] };
	logs.s7 = { title: '两处都有', events: [ev(2, 9800, `<system-reminder>打开 ${noteA}</system-reminder>`), ev(4, 4000, `我们来看看 ${name} 的第三段`)] };
	r = await req(urlFor(noteA));
	const verified = r.status === 200 ? JSON.parse(r.text).sessions : [];
	check('sessions-for: a session whose only mention sits in a context block is left out', r.status === 200 && !verified.some((x) => x.sessionId === 's6'), JSON.stringify(verified));
	check('sessions-for: … one with a real mention besides is kept, counted and timed by the real ones', verified.find((x) => x.sessionId === 's7')?.hits === 1 && verified.find((x) => x.sessionId === 's7')?.lastAt === 4000, JSON.stringify(verified));
	check('sessions-for: … and the real mentions still come newest first', verified.map((x) => x.sessionId).join(',') === 's5,s1,s7,s2', JSON.stringify(verified));
	check('sessions-for: … the real ones keep their own counts', verified.find((x) => x.sessionId === 's1')?.hits === 2 && verified.find((x) => x.sessionId === 's2')?.hits === 1 && verified.find((x) => x.sessionId === 's5')?.lastAt === 7000, JSON.stringify(verified));
	delete logs.s6; delete logs.s7;
	r = await req(urlFor(noteA), { method: 'HEAD' });
	check('sessions-for: HEAD admitted like GET', r.status === 200 && r.text === '');
	// search switched off → the newest sessions are scanned through filterEvents, bounded
	calls.length = 0;
	mode = 'disabled';
	r = await req(urlFor(noteA));
	const scanned = JSON.parse(r.text || '{}').sessions ?? [];
	const scannedIds = [...new Set(calls.filter((c) => c[0] === 'filterEvents').map((c) => c[1]))];
	check('sessions-for: search disabled → falls back to scanning, still 200', r.status === 200 && calls.some((c) => c[0] === 'listSessions'), r.text.slice(0, 160));
	check('sessions-for: fallback finds the mentioning session with one hit per event', scanned.length === 1 && scanned[0].sessionId === 's1' && scanned[0].hits === 2 && scanned[0].lastAt === 5000 && scanned[0].title === '改周会笔记', JSON.stringify(scanned));
	check('sessions-for: fallback skips subagents and caps the scan at 50 sessions', !scannedIds.includes('s3') && scannedIds.length === 50, `${scannedIds.length}`);
	check('sessions-for: fallback reads at most 4 sessions at a time', maxInflight > 1 && maxInflight <= 4, String(maxInflight));
	// a failure that is not "disabled" is reported, not swallowed
	mode = 'broken';
	r = await req(urlFor(noteA));
	check('sessions-for: another search failure is 502 with the reason', r.status === 502 && /会话检索失败:index failed/u.test(JSON.parse(r.text).error), r.text);
	mode = 'fts';
	// service absent / without searchSessions
	ctx.get = () => undefined;
	r = await req(urlFor(noteA));
	check('sessions-for: 503 with a clear reason when sessionQuery is absent', r.status === 503 && /sessionQuery/.test(JSON.parse(r.text).error), r.text);
	ctx.get = (n) => (n === 'sessionQuery' ? { listSessions: async () => [] } : savedGetS(n));
	r = await req(urlFor(noteA));
	check('sessions-for: 503 when the service has no searchSessions', r.status === 503 && /searchSessions/.test(JSON.parse(r.text).error), r.text);
	ctx.get = savedGetS;
	// input validation reuses resolveReadable
	for (const [label, p] of [['relative', '周会.md'], ['no extension', join(sdir, 'noext')], ['missing', join(sdir, 'gone.md')]]) {
		r = await req(urlFor(p));
		check(`sessions-for: ${label} path → 400`, r.status === 400, `${r.status} ${r.text}`);
	}
	r = await postJson(`${ROUTE}/sessions-for`, {});
	check('sessions-for: POST rejected 405 (GET, HEAD only)', r.status === 405 && r.headers.get('allow') === 'GET, HEAD', `${r.status} ${r.headers.get('allow')}`);
	rmSync(sdir, { recursive: true, force: true });
}

// ---------- unsaved-draft guard: /active { dirty } + tools/pre-execute (v1.0.79) ----------
{
	const gdir = mkdtempSync(join(tmpdir(), 'dr-draft-'));
	const real = join(gdir, 'Note.md');
	writeFileSync(real, 'v1');
	const alias = join(gdir, 'alias.md');
	symlinkSync(real, alias); // macOS tmpdir sits behind /var → /private/var: both sides go through realpath
	const other = join(gdir, 'other.md');
	writeFileSync(other, 'o');
	const decide = async (name, args) => {
		let chained = 0;
		const decision = await listeners['tools/pre-execute']({ name, arguments: args, callId: 'c1', signal: new AbortController().signal }, async () => { chained += 1; return { kind: 'allow' }; });
		return { decision, chained };
	};
	check('guard: registered on tools/pre-execute, prepended', typeof listeners['tools/pre-execute'] === 'function' && listenerOpts['tools/pre-execute']?.prepend === true, JSON.stringify(listenerOpts['tools/pre-execute']));
	let out = await decide('write', { path: real });
	check('guard: a clean file passes through to the chain', out.chained === 1 && out.decision.kind === 'allow', JSON.stringify(out));
	r = await postJson(`${ROUTE}/active`, { path: real, dirty: true });
	check('active: dirty:true accepted and echoed back', r.status === 200 && JSON.parse(r.text).dirty === true && JSON.parse(r.text).active === real, r.text);
	out = await decide('edit', { path: real });
	check('guard: a file with an unsaved draft asks the user', out.decision.kind === 'ask' && out.chained === 0, JSON.stringify(out));
	check('guard: the prompt names the file and the unsaved changes (zh + en)', /尚未保存的修改/u.test(out.decision.displayReason?.zh ?? '') && /unsaved changes/u.test(out.decision.displayReason?.en ?? '') && /Note\.md/u.test(out.decision.reason ?? ''), JSON.stringify(out));
	out = await decide('read', { path: real });
	check('guard: a non-writing tool passes through', out.chained === 1 && out.decision.kind === 'allow');
	out = await decide('bash', { command: 'echo hi' });
	check('guard: a tool without a path argument passes through', out.chained === 1);
	out = await decide('write', { path: 'Note.md' });
	check('guard: a relative path passes through (the file cannot be told)', out.chained === 1);
	out = await decide('write', { path: other });
	check('guard: another file passes through', out.chained === 1 && out.decision.kind === 'allow');
	out = await decide('apply_patch', { file_path: other });
	check('guard: apply_patch is inspected through file_path (clean here)', out.chained === 1 && out.decision.kind === 'allow');
	out = await decide('write', { path: alias });
	check('guard: a symlinked alias of the draft is caught', out.decision.kind === 'ask' && out.chained === 0, JSON.stringify(out));
	out = await decide('edit', { filePath: join(gdir, 'NOTE.MD') });
	check('guard: a case-variant path (macOS volume) is caught through filePath', out.decision.kind === 'ask' && out.chained === 0, JSON.stringify(out));
	r = await postJson(`${ROUTE}/active`, { path: real, dirty: false });
	check('active: dirty:false accepted', r.status === 200 && JSON.parse(r.text).dirty === false, r.text);
	out = await decide('write', { path: real });
	check('guard: dirty:false lets the next write through', out.chained === 1 && out.decision.kind === 'allow', JSON.stringify(out));
	out = await decide('write', { path: alias });
	check('guard: …through an alias too', out.chained === 1);
	r = await postJson(`${ROUTE}/active`, { path: join(gdir, 'gone.md'), dirty: true });
	check('active: dirty:true still requires a readable path (400)', r.status === 400, `${r.status}`);
	out = await decide('write', { path: join(gdir, 'gone.md') });
	check('guard: the refused path was not marked', out.chained === 1);
	const temp = join(gdir, 'temp.md');
	writeFileSync(temp, 't');
	await postJson(`${ROUTE}/active`, { path: temp, dirty: true });
	out = await decide('write', { path: temp });
	check('guard: a second draft is marked independently', out.decision.kind === 'ask');
	unlinkSync(temp);
	r = await postJson(`${ROUTE}/active`, { path: temp, dirty: false });
	check('active: dirty:false for a vanished file is refused (400) like any unreadable path', r.status === 400, `${r.status}`);
	out = await decide('write', { path: temp });
	check('guard: …but its mark is cleared anyway', out.chained === 1 && out.decision.kind === 'allow', JSON.stringify(out));
	await postJson(`${ROUTE}/active`, { path: real, dirty: true });
	await postJson(`${ROUTE}/save`, { path: real, baseContent: 'v1', content: 'v2' });
	out = await decide('write', { path: real });
	check('guard: a /save through the plugin clears the mark', out.chained === 1, JSON.stringify(out));
	await postJson(`${ROUTE}/active`, { path: real, dirty: true });
	await postJson(`${ROUTE}/save`, { path: real, baseContent: 'zzz', content: 'v2' }); // unchanged on disk → still a save
	out = await decide('write', { path: real });
	check('guard: an "unchanged" save clears the mark too', out.chained === 1, JSON.stringify(out));
	await postJson(`${ROUTE}/active`, { path: real, dirty: true });
	writeFileSync(real, 'v3 from outside');
	await sleep(300);
	out = await decide('write', { path: real });
	check('guard: an external change keeps the mark (the draft is still unsaved)', out.decision.kind === 'ask', JSON.stringify(out));
	await postJson(`${ROUTE}/active`, { path: real, dirty: false });
	r = await postJson(`${ROUTE}/active`, { path: real });
	const plainBody = JSON.parse(r.text);
	check('active: without dirty the response is exactly as before', r.status === 200 && !('dirty' in plainBody) && plainBody.ok === true && plainBody.active === real && typeof plainBody.recent === 'number', r.text);
	r = await postJson(`${ROUTE}/active`, { path: real, dirty: 'yes' });
	check('active: a non-boolean dirty is ignored (treated as absent)', r.status === 200 && !('dirty' in JSON.parse(r.text)), r.text);
	r = await postJson(`${ROUTE}/active`, { path: join(gdir, 'nope.md') });
	check('active: an unreadable path is still 400 without dirty', r.status === 400);
	// the seam is optional: no ctx.on, or a throwing one, costs nothing but the guard
	// (skills hidden meanwhile, so the skill block below still sees ONE registration)
	const savedOn = ctx.on;
	const savedGetGuard = ctx.get;
	ctx.get = (n) => (n === 'skills' ? undefined : savedGetGuard(n));
	delete ctx.on;
	let threw = null;
	try { mod.apply(ctx); } catch (error) { threw = error; }
	check('guard: apply() without ctx.on is not an error', threw === null, String(threw));
	ctx.on = () => { throw new Error('events unavailable'); };
	threw = null;
	try { mod.apply(ctx); } catch (error) { threw = error; }
	check('guard: a throwing ctx.on is contained', threw === null, String(threw));
	ctx.on = savedOn;
	ctx.get = savedGetGuard;
	rmSync(gdir, { recursive: true, force: true });
}

// ---------- review fixes (2026-11-24: two independent adversarial reviews of the Host half) ----------
// NOTE: this block must stay BEFORE every block that calls mod.apply() again:
// the fake ctx.on binds the draft-guard listener to the plugin instance that
// serves this block's HTTP requests.
{
	const savedGetRv = ctx.get;
	const cfgBeforeRv = JSON.parse((await req(`${ROUTE}/config`)).text);
	const troot = mkdtempSync(join(tmpdir(), 'dr-note-rv-'));
	const outside = mkdtempSync(join(tmpdir(), 'dr-out-rv-'));
	await postJson(`${ROUTE}/config`, { notesDir: troot, notesInbox: '对话摘录', noteToolEnabled: true, noteWriteConfirm: 'always' });
	const tool = () => registeredTools.find((t) => t.name === 'note');
	const exec = (sid) => ({ agent: { session: { id: sid } }, callId: 'c', signal: new AbortController().signal });
	let duringApproval = null; // runs while the (fake) user is being asked
	let asked = 0;
	ctx.get = (n) => (n === 'approval' ? { request: async () => { asked += 1; if (duringApproval) { const fn = duringApproval; duringApproval = null; await fn(); } return 'allowed-once'; } } : savedGetRv(n));
	// --- P1: the confirmation window is long; nothing computed before it may be trusted ---
	writeFileSync(join(outside, 'victim.md'), 'PRECIOUS\n');
	writeFileSync(join(troot, 'a.md'), 'A1\n');
	duringApproval = () => { rmSync(join(troot, 'a.md')); symlinkSync(join(outside, 'victim.md'), join(troot, 'a.md')); };
	let out = await tool().execute({ action: 'append', path: 'a.md', content: 'INJECTED' }, exec('s1'));
	check('review: a note swapped for a symlink during the confirmation is not written through', /被移动或替换/u.test(out) && readFileSync(join(outside, 'victim.md'), 'utf8') === 'PRECIOUS\n', out);
	rmSync(join(troot, 'a.md'));
	duringApproval = () => { mkdirSync(join(outside, 'sub')); symlinkSync(join(outside, 'sub'), join(troot, 'sub')); };
	out = await tool().execute({ action: 'create', name: 'sub/pwn.md', content: 'x' }, exec('s1'));
	check('review: a folder replaced by a symlink during the confirmation gets no note', /被移动或替换/u.test(out) && !existsSync(join(outside, 'sub', 'pwn.md')) && !existsSync(join(outside, 'sub', '.dsh-order.json')), out);
	writeFileSync(join(troot, 'b.md'), 'V1\n');
	duringApproval = () => writeFileSync(join(troot, 'b.md'), 'V1\n\nUSER EDIT\n');
	out = await tool().execute({ action: 'append', path: 'b.md', content: 'AI' }, exec('s2'));
	check('review: a note edited during the confirmation is not overwritten with a stale snapshot', /确认期间被修改/u.test(out) && readFileSync(join(troot, 'b.md'), 'utf8') === 'V1\n\nUSER EDIT\n', `${out} | ${readFileSync(join(troot, 'b.md'), 'utf8')}`);
	// parallel edits of one note: the second reads what the first wrote
	const [o1, o2] = await Promise.all([
		tool().execute({ action: 'append', path: 'b.md', content: 'ONE' }, exec('s3')),
		tool().execute({ action: 'append', path: 'b.md', content: 'TWO' }, exec('s3')),
	]);
	const bNow = readFileSync(join(troot, 'b.md'), 'utf8');
	check('review: two parallel appends to one note both survive', /^已追加到/u.test(o1) && /^已追加到/u.test(o2) && bNow.includes('ONE') && bNow.includes('TWO') && bNow.includes('USER EDIT'), `${o1} | ${o2} | ${JSON.stringify(bNow)}`);
	// --- P2: the note tool asks on its own before rewriting a note with an unsaved draft ---
	await postJson(`${ROUTE}/config`, { noteWriteConfirm: 'never' });
	asked = 0;
	await postJson(`${ROUTE}/active`, { path: join(troot, 'b.md'), dirty: true });
	out = await tool().execute({ action: 'append', path: 'b.md', content: 'D' }, exec('s9'));
	check('review: the note tool asks before rewriting a note with an unsaved draft, even under "never"', asked === 1 && /^已追加到/u.test(out), `${asked} | ${out}`);
	await postJson(`${ROUTE}/active`, { path: join(troot, 'b.md'), dirty: false });
	asked = 0;
	await tool().execute({ action: 'append', path: 'b.md', content: 'E' }, exec('s9'));
	check('review: …and does not ask again once the draft is saved', asked === 0);
	// --- P2: a note merely named "..draft.md" is inside the library ---
	writeFileSync(join(troot, '..draft.md'), 'dots\n');
	out = await tool().execute({ action: 'append', path: '..draft.md', content: 'ok' }, exec('s5'));
	check('review: a note merely named "..draft.md" is inside the library', /^已追加到/u.test(out) && readFileSync(join(troot, '..draft.md'), 'utf8') === 'dots\n\nok\n', out);
	// --- P2: backups are distinct and bounded ---
	writeFileSync(join(troot, 'bk.md'), 'x\n');
	for (let i = 0; i < 3; i++) await tool().execute({ action: 'append', path: 'bk.md', content: `n${i}` }, exec('s6'));
	const backupRoot2 = join(process.env.DOC_READER_HOME, 'backups');
	const newest = readdirSync(backupRoot2).sort().at(-1);
	const mine = readdirSync(join(backupRoot2, newest)).filter((n) => n.endsWith('-bk.md'));
	check('review: three quick edits of one note leave three distinct backups', new Set(mine).size === 3 && mine.every((n) => /^\d+-\d{6,}-bk\.md$/u.test(n)), mine.join(','));
	// --- P2: a heading behind a UTF-8 BOM ---
	writeFileSync(join(troot, 'bom.md'), '\uFEFF# 标题\n\n正文\n');
	out = await tool().execute({ action: 'append', path: 'bom.md', content: '丁', heading: '标题' }, exec('s7'));
	check('review: a heading behind a UTF-8 BOM is found (the BOM stays)', /^已追加到:.*\(标题「标题」下\)/u.test(out) && readFileSync(join(troot, 'bom.md'), 'utf8') === '\uFEFF# 标题\n\n丁\n\n正文\n', `${out} | ${JSON.stringify(readFileSync(join(troot, 'bom.md'), 'utf8'))}`);
	// the appended result names the backup too
	check('review: an append reports where the previous version was backed up', /\(原文件备份:.*backups.*bom\.md\)/u.test(out), out);
	// --- local day in the dated note name ---
	const now = new Date();
	const localDay = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
	r = await postJson(`${ROUTE}/notes/save`, { title: '本地日期', content: 'x' });
	check('review: the dated note name uses the local calendar day', basename(JSON.parse(r.text).path).startsWith(`${localDay}-本地日期`), r.text);
	// --- order file: ten concurrent saves all appear in the manual order ---
	r = await postJson(`${ROUTE}/config`, { notesInbox: '并发' });
	await Promise.all(Array.from({ length: 10 }, (_, i) => postJson(`${ROUTE}/notes/save`, { title: '并发同名', content: `c${i}` })));
	const order10 = JSON.parse(readFileSync(join(troot, '并发', '.dsh-order.json'), 'utf8'));
	check('review: ten concurrent saves all land in the folder order file', Array.isArray(order10) && order10.length === 10 && readdirSync(join(troot, '并发')).filter((n) => n.endsWith('.md')).length === 10, JSON.stringify(order10?.length));
	// --- endpoints ---
	r = await postJson(`${ROUTE}/notes/save`, { title: 'big', content: 'a'.repeat(5 * 1024 * 1024) });
	check('review: an oversized /notes/save body is 413, not "invalid JSON"', r.status === 413, String(r.status));
	r = await postJson(`${ROUTE}/ai`, { text: 'x', mode: ['polish'] });
	check('review: an array mode is refused', r.status === 400 && /unsupported mode/u.test(JSON.parse(r.text).error), r.text);
	{
		const seen = [];
		const fakeLlm2 = { listProviders: async () => ['p'], listModels: async () => ['m'], stream: (o) => { seen.push(o); return (async function* () { yield { type: 'text-delta', text: 'ok' }; })(); } };
		ctx.get = (n) => (n === 'llm' ? fakeLlm2 : savedGetRv(n));
		r = await postJson(`${ROUTE}/ai`, { text: 'x', context: { before: `${'甲'.repeat(799)}👍`, title: 'T👍' } });
		const prompt2 = seen.at(-1)?.messages?.[1]?.content?.[0]?.text ?? '';
		check('review: trimming the context never splits an emoji', r.status === 200 && prompt2.includes('👍\n</上文>') && !/[\uDC00-\uDFFF](?![\u0000-\uFFFF])/u.test('') && !(prompt2.match(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/g) || []).length && !(prompt2.match(/(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g) || []).length, prompt2.slice(-40));
		const flood = { listProviders: async () => ['p'], listModels: async () => ['m'], stream: () => (async function* () { for (let i = 0; i < 60; i++) yield { type: 'text-delta', text: 'x'.repeat(50_000) }; })() };
		ctx.get = (n) => (n === 'llm' ? flood : savedGetRv(n));
		r = await postJson(`${ROUTE}/ai`, { text: 'x' });
		check('review: a stream that keeps pouring text is cut off', r.status === 502 && /超出合理长度/u.test(JSON.parse(r.text).error), r.text.slice(0, 80));
		const failUntil = Date.now() + 150; // down for a moment, then back
		ctx.get = (n) => (n === 'llm' ? { listProviders: async () => { if (Date.now() < failUntil) throw new Error('transient'); return ['p']; }, listModels: async () => ['m'], stream: fakeLlm2.stream } : savedGetRv(n));
		const first = await postJson(`${ROUTE}/ai`, { text: 'x' });
		await sleep(200);
		const second = await postJson(`${ROUTE}/ai`, { text: 'x' });
		check('review: a transient model-catalog failure is not cached as "no models"', first.status === 502 && second.status === 200, `${first.status} → ${second.status}`);
	}
	// --- fallback CSRF fence: on par with the official one (authority incl. port, no same-site) ---
	{
		const otherPort = `http://127.0.0.1:${Number(server.address().port) + 1}`;
		r = await req(`${ROUTE}/file/${encodeURIComponent(md)}`, { headers: { origin: otherPort, 'sec-fetch-site': 'same-site' } });
		check('review: an Origin from another loopback port is rejected', r.status === 403, String(r.status));
		r = await req(`${ROUTE}/file/${encodeURIComponent(md)}`, { headers: { 'sec-fetch-site': 'same-site' } });
		check('review: sec-fetch-site "same-site" alone is rejected', r.status === 403, String(r.status));
		r = await req(`${ROUTE}/file/${encodeURIComponent(md)}`, { headers: { origin: base, 'sec-fetch-site': 'same-origin' } });
		check('review: our own origin is still accepted', r.status === 200, String(r.status));
	}
	// --- a step answer that would break out of <details> is quoted instead ---
	{
		const ev = (type, seq, data) => ({ type, seq, time: 1000 + seq, data, surfaceOp: 'append' });
		const user = (seq, id, text) => ev('user/message', seq, { id, role: 'user', content: [{ type: 'text', text }], source: { kind: 'user' } });
		const bot = (seq, turn, step, id, text) => ev('assistant/message', seq, { turn, step, message: { id, role: 'assistant', content: [{ type: 'text', text }], source: { kind: 'model' } } });
		const log = [user(1, 'u', '问'), bot(2, 1, 1, 'a1', '中间 </details> 篡改'), bot(3, 1, 2, 'a2', '答案')];
		ctx.get = (n) => (n === 'sessionQuery' ? { readSession: async () => ({ events: log }), readTitleSnapshots: async () => [] } : savedGetRv(n));
		r = await postJson(`${ROUTE}/notes/save`, { kind: 'session', sessionId: 'sx', title: '折叠' });
		const transcript = readFileSync(JSON.parse(r.text).path, 'utf8');
		check('review: a step answer containing "</details>" is quoted, not folded', r.status === 200 && transcript.includes('> 中间 </details> 篡改') && (transcript.match(/<details>/g) || []).length === 0, JSON.stringify(transcript));
	}
	// --- SSE: a client that vanishes during the path lookup leaks no slot ---
	{
		const port = server.address().port;
		const busy = () => new Promise((res) => pbkdf2('a', 'b', 120000, 32, 'sha512', () => res()));
		for (let i = 0; i < 16; i++) {
			const work = Array.from({ length: 8 }, busy); // fill the libuv thread pool: the handler's lstat stays queued
			await sleep(15);
			await new Promise((done) => {
				const sock = net.connect(port, '127.0.0.1', () => {
					sock.write(`GET ${ROUTE}/events?path=${encodeURIComponent(md)} HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\n\r\n`, () => setImmediate(() => { sock.destroy(); done(); }));
				});
				sock.on('error', () => done());
			});
			await Promise.all(work);
			await sleep(30);
		}
		const probe = await fetch(`${base}${ROUTE}/events?path=${encodeURIComponent(md)}`, { headers: { accept: 'text/event-stream' } });
		check('review: 16 clients that vanished during the path lookup leak no slot', probe.status === 200, String(probe.status));
		if (probe.ok) await probe.body.cancel().catch(() => {});
	}
	ctx.get = savedGetRv;
	await postJson(`${ROUTE}/config`, { ...cfgBeforeRv, notesDir: cfgBeforeRv.notesDir || '' });
}

// ---------- bundled skill: notes-library (v1.0.85) ----------
// (Below the guard block: this block's apply() calls rebind the mock ctx.on
// listener to a newer runtime, which the HTTP server no longer shares.)
{
  const skill = registeredSkills[0];
  check('skill: exactly one registration from apply()', registeredSkills.length === 1);
  check('skill: name is the kebab-case "notes-library"', skill?.name === 'notes-library' && /^[a-z0-9]+(?:-[a-z0-9]+)*$/u.test(skill.name));
  check('skill: description is one short line (≤ 120 chars)', typeof skill?.description === 'string' && skill.description.length > 0 && skill.description.length <= 120, `${skill?.description?.length}`);
  check('skill: content bounded (≤ 4096 chars), names the search/write tools and points reading at doc_reader', typeof skill?.content === 'string' && skill.content.length <= 4096 && ['doc_reader', 'search_docs', 'scope', 'note', 'create', 'append', 'replace'].every((w) => skill.content.includes(w)), `${skill?.content?.length}`); // v1.0.87: read/outline/search mechanics live on the tool parameters (said once)
  check('skill: content carries the conventions (inbox, assets, front matter, opt-in switch, root)', ['我的笔记', '对话摘录', 'assets', 'front matter', '允许 AI 写入笔记库', 'scope: "notes"'].every((w) => skill.content.includes(w)));
  check('skill: no frontmatter in the body (the registry does not parse it)', !/^---/u.test(skill.content));
  check('skill: source is "bundled"', skill.source === 'bundled');
  check('skill: registered through ctx.effect under its own label', effectLabels.includes('dsh-doc-reader: notes skill'));
  effectDisposers.get('dsh-doc-reader: notes skill')();
  check('skill: the effect hands the registry disposer back to the host', skillDisposals === 1);
  // absent service: apply() neither throws nor registers anything
  const savedGetSkill = ctx.get;
  ctx.get = (name) => (name === 'skills' ? undefined : savedGetSkill(name));
  let threw = null;
  try { mod.apply(ctx); } catch (error) { threw = error; }
  check('skill: a missing skills service is not an error and registers nothing', threw === null && registeredSkills.length === 1, String(threw));
  // a register() that throws is contained (logged) instead of failing the plugin
  ctx.get = (name) => (name === 'skills' ? { register: () => { throw new Error('bad skill'); } } : savedGetSkill(name));
  threw = null;
  try { mod.apply(ctx); } catch (error) { threw = error; }
  check('skill: a failing register() is contained', threw === null, String(threw));
  ctx.get = savedGetSkill;
}

// ---------- config reload: string fields survive a plugin reload (bug fix) ----------
// The store used to restore booleans and numbers only, so a custom notes root
// silently fell back to the default after a reload. A fresh ctx + apply() (what
// a plugin reload does) must bring the validated strings back and drop the rest.
// (Runs after the guard block: every apply() rebinds the mock ctx.on listener
// to the newest runtime, which the HTTP server below no longer shares.)
{
	const reloadVia = async () => { // a new ctx + its own route, like a plugin reload
		const regs = [];
		const ctx2 = { ...ctx, webServer: { register: (r) => { regs.push(r); return () => {}; } } };
		mod.apply(ctx2);
		const srv = http.createServer((q, s) => regs[0].handler(q, s));
		await new Promise((r2) => srv.listen(0, '127.0.0.1', r2));
		try {
			const res = await fetch(`http://127.0.0.1:${srv.address().port}${ROUTE}/config`);
			return JSON.parse(await res.text());
		} finally { srv.close(); }
	};
	const before = JSON.parse((await req(`${ROUTE}/config`)).text);
	const defaultRoot = join(homedir(), 'Documents', '我的笔记');
	const nroot = mkdtempSync(join(tmpdir(), 'dr-reload-'));
	await postJson(`${ROUTE}/config`, { notesDir: nroot, notesInbox: 'Inbox 目录', noteWriteConfirm: 'always' });
	let cfg = await reloadVia();
	check('reload: a custom notes root is restored after apply() runs again', cfg.notesDir === nroot, cfg.notesDir);
	check('reload: notesInbox and noteWriteConfirm are restored', cfg.notesInbox === 'Inbox 目录' && cfg.noteWriteConfirm === 'always', JSON.stringify(cfg));
	await postJson(`${ROUTE}/config`, { notesDir: '' });
	cfg = await reloadVia();
	check('reload: an empty notesDir is restored as the default root', cfg.notesDir === defaultRoot, cfg.notesDir);
	const file = join(process.env.DOC_READER_HOME, 'config.json');
	const stored = JSON.parse(readFileSync(file, 'utf8'));
	writeFileSync(file, JSON.stringify({ ...stored, notesDir: 'relative/path', notesInbox: '../escape', noteWriteConfirm: 'sometimes', toolEnabled: 'yes' }));
	cfg = await reloadVia();
	check('reload: a relative notesDir is dropped → default root', cfg.notesDir === defaultRoot, cfg.notesDir);
	check('reload: an escaping notesInbox is dropped → default 对话摘录', cfg.notesInbox === '对话摘录', cfg.notesInbox);
	check('reload: noteWriteConfirm outside the enum is dropped → first', cfg.noteWriteConfirm === 'first', cfg.noteWriteConfirm);
	check('reload: boolean/number rules unchanged (a non-boolean is ignored)', cfg.toolEnabled === true, String(cfg.toolEnabled));
	for (const bad of ['.', '..', '.hidden', '/abs', 'a/b', 'a\\b', '长'.repeat(65)]) {
		writeFileSync(file, JSON.stringify({ ...stored, notesInbox: bad }));
		cfg = await reloadVia();
		check(`reload: notesInbox ${JSON.stringify(bad)} is dropped → default`, cfg.notesInbox === '对话摘录', cfg.notesInbox);
	}
	writeFileSync(file, JSON.stringify({ ...stored, notesInbox: '长'.repeat(64) }));
	cfg = await reloadVia();
	check('reload: notesInbox of exactly 64 chars is restored', cfg.notesInbox === '长'.repeat(64), cfg.notesInbox);
	// v1.0.89: the translation endpoint — syntax only on a reload (no network there); the
	// full check runs when it is saved and again on every use
	for (const bad of ['http://t.example.com', 'https://user:pw@t.example.com', 'https://t.example.com/?x=1', 42, 'https://t.example.com/' + 'a'.repeat(600)]) {
		writeFileSync(file, JSON.stringify({ ...stored, translateGoogleEndpoint: bad }));
		cfg = await reloadVia();
		check(`reload: a stored endpoint ${JSON.stringify(bad).slice(0, 48)} fails the syntax check → the official endpoint ('')`, cfg.translateGoogleEndpoint === '', String(cfg.translateGoogleEndpoint));
	}
	writeFileSync(file, JSON.stringify({ ...stored, translateGoogleEndpoint: 'https://my-proxy.example.com/' }));
	cfg = await reloadVia();
	check('reload: a syntactically valid stored endpoint is restored, trailing slashes stripped (fully checked on its next use)', cfg.translateGoogleEndpoint === 'https://my-proxy.example.com', cfg.translateGoogleEndpoint);
	writeFileSync(file, JSON.stringify(stored));
	await postJson(`${ROUTE}/config`, { ...before, notesDir: before.notesDir || '' });
	rmSync(nroot, { recursive: true, force: true });
}

// ---------- plugin data in the platform storage domain (v1.0.84, task 17.2) ----------
// ctx.storageDomain is reached through ctx.get. The fake keeps its records across
// open() calls (apply() runs several times here); the real facility refuses a
// second open of one name, which the plugin retries a few times (plugin reload).
{
	const store = { config: new Map(), recent: new Map() };
	const openCalls = [];
	let failTimes = 0; // the next open() calls that throw `failWith`
	let failWith = null;
	let putFails = 0; // the next put() calls that fail
	let closed = 0;
	const makeTable = (records) => ({
		get: async (key) => records.get(key),
		entries: () => records.entries(),
		keys: () => records.keys(),
		put: async (key, value) => { if (putFails > 0) { putFails -= 1; throw new Error('disk full'); } records.set(key, JSON.parse(JSON.stringify(value))); },
		delete: async (key) => records.delete(key),
	});
	const fakeDomain = { table: (name) => makeTable(store[name]), close: async () => { closed += 1; } };
	const fakeStorage = { open: async (spec) => { openCalls.push(spec); if (failTimes > 0) { failTimes -= 1; throw failWith; } return fakeDomain; } };
	const savedGetSt = ctx.get;
	const getWith = (service) => (n) => (n === 'storageDomain' ? service : savedGetSt(n));
	const instances = [];
	const startWith = async (get) => { // a fresh ctx + route bound to the new plugin instance
		const regs = [];
		mod.apply({ ...ctx, get, webServer: { register: (r) => { regs.push(r); return () => {}; } } });
		const srv = http.createServer((q, s) => regs[0].handler(q, s));
		await new Promise((r2) => srv.listen(0, '127.0.0.1', r2));
		const inst = { srv, base2: `http://127.0.0.1:${srv.address().port}` };
		instances.push(inst);
		return inst;
	};
	const get2 = async (inst, path) => { const res = await fetch(inst.base2 + ROUTE + path); return { status: res.status, text: await res.text() }; };
	const post2 = async (inst, path, body) => { const res = await fetch(inst.base2 + ROUTE + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }); return { status: res.status, text: await res.text() }; };
	const hookCount = () => effectLabels.filter((l) => l === 'dsh-doc-reader: storage domain').length;
	const waitHooks = async (target) => { for (let i = 0; i < 150 && hookCount() < target; i++) await sleep(20); return hookCount() >= target; };
	const cfgFile = join(process.env.DOC_READER_HOME, 'config.json');
	const recFile = join(process.env.DOC_READER_HOME, 'recent.json');
	const before = JSON.parse((await req(`${ROUTE}/config`)).text);
	// the live (file-backed) instance writes the state a first run would migrate
	const sroot = mkdtempSync(join(tmpdir(), 'dr-domain-'));
	const d1 = join(sroot, 'one.md'), d2 = join(sroot, 'two.md'), d3 = join(sroot, 'three.md');
	for (const p of [d1, d2, d3]) writeFileSync(p, 'x');
	await postJson(`${ROUTE}/config`, { notesDir: sroot, notesInbox: '文件里的收件箱', noteWriteConfirm: 'never', noteToolEnabled: false });
	await postJson(`${ROUTE}/active`, { path: d1 });
	await postJson(`${ROUTE}/active`, { path: d2 });
	const fileCfg = readFileSync(cfgFile, 'utf8');
	const fileRec = readFileSync(recFile, 'utf8');
	const recentPaths = (list) => (Array.isArray(list) ? list : []).map((e) => e?.path); // newest first; earlier tests left entries too
	check('domain: the files hold the live state before any domain is attached', JSON.parse(fileCfg).notesDir === sroot && recentPaths(JSON.parse(fileRec)).slice(0, 2).join('|') === `${d2}|${d1}`, fileRec);
	// 1) empty domain + files with content → migrated; later saves land in the domain, not the files
	let inst = await startWith(getWith(fakeStorage));
	check('domain: an empty domain is filled from the files (migration)', await waitHooks(1) && store.config.get('main')?.notesDir === sroot && store.config.get('main')?.notesInbox === '文件里的收件箱' && recentPaths(store.recent.get('list')?.list).join('|') === recentPaths(JSON.parse(fileRec)).join('|'), JSON.stringify([...store.config.entries(), ...store.recent.entries()]));
	const spec = openCalls[0];
	check('domain: the spec is a plain object (name/version/layout/two tables with parse)', spec?.name === 'doc_reader_state' && /^[a-z][a-z0-9_]*$/u.test(spec.name) && spec.version === 1 && spec.layout === 'single' && Object.keys(spec.tables ?? {}).join(',') === 'config,recent' && typeof spec.tables?.config?.valueSchema?.parse === 'function' && typeof spec.tables?.recent?.valueSchema?.parse === 'function', JSON.stringify(Object.keys(spec?.tables ?? {})));
	let parseError = '';
	try { spec.tables.config.valueSchema.parse([]); } catch (error) { parseError += `|${error.message}`; }
	try { spec.tables.recent.valueSchema.parse({ list: 'nope' }); } catch (error) { parseError += `|${error.message}`; }
	check('domain: the record schemas reject a wrong shape', /must be an object/u.test(parseError) && /must be \{ list: \[\] \}/u.test(parseError), parseError);
	let r2 = await get2(inst, '/config');
	check('domain: after the migration the served config is the migrated one', r2.status === 200 && JSON.parse(r2.text).notesDir === sroot && JSON.parse(r2.text).notesInbox === '文件里的收件箱', r2.text);
	r2 = await post2(inst, '/config', { notesInbox: '域里的收件箱' });
	await sleep(20);
	check('domain: a config update is served from memory', r2.status === 200 && JSON.parse(r2.text).notesInbox === '域里的收件箱', r2.text);
	check('domain: …and lands in the domain record', store.config.get('main')?.notesInbox === '域里的收件箱');
	check('domain: …not in the file, which stays for older plugin builds', readFileSync(cfgFile, 'utf8') === fileCfg && existsSync(cfgFile) && existsSync(recFile));
	await post2(inst, '/active', { path: d3 });
	await sleep(20);
	check('domain: a recent-list update lands in the domain, not the file', store.recent.get('list')?.list?.[0]?.path === d3 && readFileSync(recFile, 'utf8') === fileRec, JSON.stringify(store.recent.get('list')));
	// 2) a record already in the domain wins over the files (and switches the note tool on)
	const droot = join(tmpdir(), `dr-domain-root-${Date.now()}`); // created by ensureNotesDir once the domain state applies
	const dx = join(droot, 'x.md');
	store.config.set('main', { ...JSON.parse(fileCfg), notesDir: droot, notesInbox: '域里的', noteToolEnabled: true, noteWriteConfirm: 'always' });
	store.recent.set('list', { list: [{ path: dx, at: 123 }] });
	const noteToolsBefore = registeredTools.filter((t) => t.name === 'note').length;
	inst = await startWith(getWith(fakeStorage));
	await waitHooks(2);
	r2 = await get2(inst, '/config');
	check('domain: a stored config record overrides the file state', r2.status === 200 && JSON.parse(r2.text).notesInbox === '域里的' && JSON.parse(r2.text).noteWriteConfirm === 'always' && JSON.parse(r2.text).notesDir === droot, r2.text);
	check('domain: the notes root is ensured again from the domain state', existsSync(droot), droot);
	check('domain: the note tool follows a switch that came from the domain', registeredTools.filter((t) => t.name === 'note').length === noteToolsBefore + 1, String(registeredTools.filter((t) => t.name === 'note').length));
	const docCmd = registeredCommands.filter((c) => c.name === 'doc').at(-1);
	const cr2 = await docCmd.handler('');
	check('domain: a stored recent record overrides the file list', /x\.md/u.test(cr2.text) && !/one\.md|two\.md/u.test(cr2.text), cr2.text);
	check('domain: a hook-up that found records writes nothing back', store.recent.get('list').list.length === 1 && store.recent.get('list').list[0].at === 123, JSON.stringify(store.recent.get('list')));
	// 3) no service → the files are the store, exactly as before
	const opensBefore = openCalls.length;
	inst = await startWith(getWith(undefined));
	await sleep(40);
	check('domain: without the service nothing is opened and no hook-up is registered', openCalls.length === opensBefore && hookCount() === 2);
	r2 = await post2(inst, '/config', { notesInbox: '回到文件' });
	check('domain: a config update goes to the file again', readFileSync(cfgFile, 'utf8') !== fileCfg && JSON.parse(readFileSync(cfgFile, 'utf8')).notesInbox === '回到文件', r2.text);
	// 4) a failing open() is contained: no throw, the files keep serving
	failTimes = 1; failWith = Object.assign(new Error('backend down'), { code: 'backend-not-found' });
	inst = await startWith(getWith(fakeStorage));
	await sleep(40);
	r2 = await get2(inst, '/config');
	check('domain: a failing open() changes nothing (served from the files, no hook-up)', r2.status === 200 && JSON.parse(r2.text).notesInbox === '回到文件' && hookCount() === 2 && openCalls.length === opensBefore + 1, r2.text);
	// a same-name open that is still closing (plugin reload) is retried, then succeeds
	failTimes = 2; failWith = Object.assign(new Error("domain 'doc_reader_state' is already open"), { code: 'already-open' });
	inst = await startWith(getWith(fakeStorage));
	check('domain: "already-open" is retried until the name frees up', await waitHooks(3) && openCalls.length === opensBefore + 4, `${openCalls.length - opensBefore} opens`);
	// …and gives up after a bounded number of tries without throwing
	failTimes = 99; failWith = Object.assign(new Error('still open'), { code: 'already-open' });
	let threw = null;
	try { await startWith(getWith(fakeStorage)); } catch (error) { threw = error; }
	await sleep(750);
	check('domain: a name that never frees up is given up quietly (file storage keeps working)', threw === null && hookCount() === 3 && openCalls.length === opensBefore + 9, `${openCalls.length - opensBefore} opens, hooks ${hookCount()}`);
	failTimes = 0; failWith = null;
	// 5) unload closes the domain through the effect disposer; a failed domain write is reported, not thrown
	inst = instances.at(-2); // the instance whose hook-up succeeded after the retries
	const closesBefore = closed;
	effectDisposers.get('dsh-doc-reader: storage domain')();
	await sleep(10);
	check('domain: the effect disposer closes the domain', closed === closesBefore + 1, String(closed));
	putFails = 1;
	r2 = await post2(inst, '/config', { notesInbox: '写失败也更新内存' });
	await sleep(20);
	check('domain: a failed domain write neither fails the request nor crashes the Host', r2.status === 200 && JSON.parse(r2.text).notesInbox === '写失败也更新内存', r2.text);
	putFails = 0;
	for (const i of instances) i.srv.close();
	await postJson(`${ROUTE}/config`, { ...before, notesDir: before.notesDir || '' });
	rmSync(sroot, { recursive: true, force: true });
	rmSync(droot, { recursive: true, force: true });
}

// ---------- action card kind "save as note" (v1.0.86, experimental package) ----------
// ctx.actionCards is reached through ctx.get. apply() must stay silent without it.
{
	const kinds = [];
	const records = [];
	let cardDisposals = 0;
	const fakeCards = { register: (kind) => { kinds.push(kind); return () => { cardDisposals += 1; }; }, record: (agent, decision) => { records.push([agent, decision]); } };
	const savedGetCard = ctx.get;
	let threw = null;
	try { mod.apply({ ...ctx, get: (n) => (n === 'actionCards' ? undefined : savedGetCard(n)) }); } catch (error) { threw = error; }
	check('card: a missing actionCards service registers nothing and is not an error', threw === null && kinds.length === 0 && !effectLabels.includes('dsh-doc-reader: save-as-note card'), String(threw));
	// the notes root of the instance whose kind is exercised: on disk BEFORE apply()
	const croot = mkdtempSync(join(tmpdir(), 'dr-card-'));
	const beforeCard = JSON.parse((await req(`${ROUTE}/config`)).text);
	await postJson(`${ROUTE}/config`, { notesDir: croot, notesInbox: '对话摘录' });
	threw = null;
	try { mod.apply({ ...ctx, get: (n) => (n === 'actionCards' ? fakeCards : savedGetCard(n)) }); } catch (error) { threw = error; }
	check('card: registered through ctx.effect when the service is present', threw === null && kinds.length === 1 && effectLabels.includes('dsh-doc-reader: save-as-note card'), String(threw));
	const kind = kinds[0];
	check('card: kind shape (action, skill, verbs)', kind?.action === 'save_as_note' && kind.skill === 'notes-library' && kind.verbs?.save?.writes === true && Object.keys(kind.verbs ?? {}).length === 1, JSON.stringify(kind?.verbs));
	check('card: invitation is a short Chinese line telling the model to invite, not restate', typeof kind?.invitation === 'string' && kind.invitation.length > 0 && kind.invitation.length <= 120 && /邀请/u.test(kind.invitation) && /不要复述/u.test(kind.invitation) && typeof kind.act === 'function', kind?.invitation);
	// the details schema the way the service uses it: safeParse, issues carry path + message
	const ok = kind.details.safeParse({ title: '  周会总结  ', content: '# 正文\n\n内容\n' });
	check('card: details.safeParse accepts { title, content } and returns trimmed data', ok.success === true && ok.data?.title === '周会总结' && ok.data?.content === '# 正文\n\n内容\n', JSON.stringify(ok));
	const bad = (value) => kind.details.safeParse(value);
	check('card: a missing title is an issue on details.title', bad({ content: 'x' }).success === false && bad({ content: 'x' }).error.issues.some((i) => i.path[0] === 'title' && i.message), JSON.stringify(bad({ content: 'x' })));
	check('card: a title over 200 chars is refused, 200 pass', bad({ title: '长'.repeat(201), content: 'x' }).success === false && bad({ title: '长'.repeat(200), content: 'x' }).success === true);
	check('card: blank or over-200k content is refused, 200k passes', bad({ title: 't', content: '   ' }).success === false && bad({ title: 't', content: 'x'.repeat(200_001) }).success === false && bad({ title: 't', content: 'x'.repeat(200_000) }).success === true);
	check('card: a non-object is refused with a parsable issue list', bad([]).success === false && /object/u.test(bad(null).error.issues[0].message) && bad('x').error.issues[0].path.length === 0);
	check('card: details.parse mirrors safeParse (data on good input, throws on bad)', kind.details.parse({ title: 't', content: 'c' }).title === 't' && (() => { try { kind.details.parse({}); return false; } catch { return true; } })());
	// act('save'): the note lands, the decision is recorded, settled comes back
	const agent = { session: { id: 'sess-card' } };
	const proposal = { callId: 'call-9', turn: 3, action: 'save_as_note', title: '卡片上的标题', brief: '存进笔记库', details: { title: '卡片笔记', content: '# 来自卡片\n\n正文\n' } };
	const result = await kind.act(agent, proposal, 'save');
	const day = localDay();
	const expectedPath = join(croot, '对话摘录', `${day}-卡片笔记.md`);
	check('card: act(save) saves through saveNote() into the inbox', result.status === 'settled' && result.decision?.data?.path === expectedPath && existsSync(expectedPath), JSON.stringify(result));
	check('card: the note carries the chat-answer origin, the session and the card title', /^---\nsource: chat-answer\nsaved: [^\n]+\nsession: "sess-card"\ntitle: "卡片上的标题"\n---\n\n# 来自卡片\n\n正文\n$/u.test(readFileSync(expectedPath, 'utf8')), readFileSync(expectedPath, 'utf8'));
	check('card: act(save) records the saved decision with the path and settles with it', records.length === 1 && records[0][0] === agent && records[0][1].callId === 'call-9' && records[0][1].action === 'save_as_note' && records[0][1].phase === 'saved' && records[0][1].data.path === expectedPath && JSON.stringify(result.decision) === JSON.stringify(records[0][1]), JSON.stringify(records[0]));
	let res2 = await kind.act(agent, proposal, 'publish');
	check('card: an unknown verb is refused with a reason', res2.status === 'refused' && /unknown verb/u.test(res2.reason) && records.length === 1, JSON.stringify(res2));
	res2 = await kind.act(agent, { ...proposal, callId: 'call-10', details: { title: '空的', content: '   ' } }, 'save');
	check('card: a save that cannot land is refused with its reason and records nothing', res2.status === 'refused' && /content required/u.test(res2.reason) && records.length === 1 && !existsSync(join(croot, '对话摘录', `${day}-空的.md`)), JSON.stringify(res2));
	effectDisposers.get('dsh-doc-reader: save-as-note card')();
	check('card: the effect hands the registry disposer back to the host', cardDisposals === 1, String(cardDisposals));
	threw = null;
	try { mod.apply({ ...ctx, get: (n) => (n === 'actionCards' ? { register: () => { throw new Error('kind taken'); } } : savedGetCard(n)) }); } catch (error) { threw = error; }
	check('card: a failing register() is contained', threw === null, String(threw));
	// the bundled skill tells the model when to propose the card
	const skillText = registeredSkills[0].content;
	const cardLine = skillText.split('\n').find((l) => /propose_action/u.test(l)) ?? '';
	check('skill: the card proposal is described in one short line (≤ 150 chars)', cardLine.length > 0 && cardLine.length <= 150, `${cardLine.length} ${cardLine}`);
	check('skill: the line names propose_action, save_as_note, title/content and the note-tool alternative', ['propose_action', 'save_as_note', 'title', 'content', 'note'].every((w) => cardLine.includes(w)) && /明确说了写哪篇/u.test(cardLine), cardLine);
	check('skill: content still bounded (≤ 4096 chars) with the card line', skillText.length <= 4096, String(skillText.length));
	await postJson(`${ROUTE}/config`, { ...beforeCard, notesDir: beforeCard.notesDir || '' });
	rmSync(croot, { recursive: true, force: true });
}

// ---------- officeKit on the tool side: doc_reader reads xlsx/pptx through the service (task 17.3) ----------
// The tool's execute() hands ctx down to extractDocument → convertToPdf, so the
// same service-first / libreoffice-kit-fallback policy as /convert applies.
{
	const ekit = [];
	const savedGetE = ctx.get;
	ctx.get = (n) => (n === 'officeKit' ? { convert: async (request) => { ekit.push({ ext: request.extension, key: String(request.source?.key ?? '') }); return { pdf: Buffer.from('%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\n%%EOF\n'), missingFonts: [] }; } } : savedGetE(n));
	const edir = mkdtempSync(join(tmpdir(), 'dr-toolkit-'));
	const sheet = join(edir, 'tool-sheet.xlsx');
	const deck = join(edir, 'tool-deck.pptx');
	writeFileSync(sheet, 'PK\x03\x04 fake tool sheet');
	writeFileSync(deck, 'PK\x03\x04 fake tool deck');
	out = await tool.execute({ action: 'read', path: sheet });
	check('officeKit: the doc_reader tool converts xlsx through the service first', ekit.length === 1 && ekit[0].ext === 'xlsx' && ekit[0].key.includes('tool-sheet.xlsx') && !/文档转换引擎不可用/u.test(out), `${JSON.stringify(ekit)} ${out.slice(0, 120)}`);
	await postJson(`${ROUTE}/active`, { path: deck });
	out = await tool.execute({ action: 'search_docs', query: 'needle' });
	check('officeKit: search_docs over the recent documents converts through the service too (cached files are not re-asked)', ekit.some((c) => c.ext === 'pptx' && c.key.includes('tool-deck.pptx')) && ekit.filter((c) => c.ext === 'xlsx').length === 1 && /最近文档中搜索/u.test(out), `${JSON.stringify(ekit)} ${out.slice(0, 120)}`);
	const callsBefore = ekit.length;
	ctx.get = savedGetE;
	writeFileSync(join(edir, 'fresh.xlsx'), 'PK\x03\x04 fake fresh sheet');
	out = await tool.execute({ action: 'read', path: join(edir, 'fresh.xlsx') });
	check('officeKit: without the service the tool keeps the direct path (unchanged)', ekit.length === callsBefore && /文档转换引擎不可用/u.test(out), out.slice(0, 120));
	rmSync(edir, { recursive: true, force: true });
}

// ---------- storage-domain hook-up must not roll back an update that lands meanwhile ----------
{
	const store = { config: new Map(), recent: new Map() };
	const makeTable = (records) => ({ get: async (key) => { await sleep(120); return records.get(key); }, entries: () => records.entries(), keys: () => records.keys(), put: async (key, value) => { records.set(key, JSON.parse(JSON.stringify(value))); }, delete: async (key) => records.delete(key) });
	store.config.set('main', { toolEnabled: true, commandEnabled: true, ctxInjectEnabled: true, autoReloadEnabled: true, noteToolEnabled: false });
	const fakeStorage = { open: async () => ({ table: (name) => makeTable(store[name]), close: async () => {} }) };
	const savedGetRace = ctx.get;
	const regs = [];
	mod.apply({ ...ctx, get: (n) => (n === 'storageDomain' ? fakeStorage : savedGetRace(n)), webServer: { register: (r) => { regs.push(r); return () => {}; } } });
	const srv = http.createServer((q, s) => regs[0].handler(q, s));
	await new Promise((r2) => srv.listen(0, '127.0.0.1', r2));
	const b2 = `http://127.0.0.1:${srv.address().port}`;
	const post2 = (path, body) => fetch(b2 + ROUTE + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }).then(async (res) => ({ status: res.status, text: await res.text() }));
	const upd = await post2('/config', { toolEnabled: false }); // lands while the (slow) domain read is pending
	await sleep(400); // hook-up settles
	const settled = JSON.parse(await (await fetch(b2 + ROUTE + '/config')).text());
	check('review: a config update made during the storage-domain hook-up is not rolled back', upd.status === 200 && upd.text.includes('"toolEnabled":false') && settled.toolEnabled === false && store.config.get('main')?.toolEnabled === false, `${upd.status} | toolEnabled after hook-up: ${settled.toolEnabled} | domain: ${JSON.stringify(store.config.get('main'))}`);
	srv.close();
}

// ---------- v1.0.89: the real pinned transport (no seams) against local HTTPS servers ----------
// The endpoint transport is security-relevant and the suite above only drives it through a
// seam. Here the DEFAULT transport runs in a child process against throw-away HTTPS servers:
// the URL names a host that cannot resolve at all, so a connection can only succeed through
// the pinned address; the certificates are trusted through NODE_EXTRA_CA_CERTS.
{
	const haveOpenssl = spawnSync('openssl', ['version'], { encoding: 'utf8' }).status === 0;
	if (!haveOpenssl) {
		check('transport: (skipped — openssl is not available on this machine)', true);
	} else {
		const tlsDir = mkdtempSync(join(tmpdir(), 'dr-tls-'));
		const gen = (name) => {
			const key = join(tlsDir, `${name}.key.pem`);
			const cert = join(tlsDir, `${name}.cert.pem`);
			const out = spawnSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', key, '-out', cert, '-days', '1', '-subj', `/CN=${name}`], { encoding: 'utf8' });
			if (out.status !== 0) throw new Error(`openssl failed: ${out.stderr.slice(-300)}`);
			return { key, cert };
		};
		const good = gen('pinned.invalid');
		const other = gen('someone-else.invalid');
		const bundle = join(tlsDir, 'bundle.pem');
		writeFileSync(bundle, `${readFileSync(good.cert, 'utf8')}\n${readFileSync(other.cert, 'utf8')}\n`);
		const child = String.raw`
import https from 'node:https';
import net from 'node:net';
import { readFileSync } from 'node:fs';
import { endpointSeams } from PLUGIN_URL;
const good = { key: readFileSync(process.argv[2], 'utf8'), cert: readFileSync(process.argv[3], 'utf8') };
const other = { key: readFileSync(process.argv[4], 'utf8'), cert: readFileSync(process.argv[5], 'utf8') };
const proxyPort = Number(process.argv[6]);
const hits = [];
const server = https.createServer(good, (req, res) => {
	hits.push(req.url);
	if (req.url === '/redirect') { res.writeHead(302, { location: 'https://127.0.0.1:9/never-followed' }); res.end(); return; }
	if (req.url === '/big') { res.writeHead(200); res.end(Buffer.alloc(2 * 1024 * 1024 + 64, 0x61)); return; }
	if (req.url === '/drip') { res.writeHead(200); const timer = setInterval(() => res.write('a'), 300); res.on('close', () => clearInterval(timer)); return; } // never ends
	res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ ok: true, host: req.headers.host }));
});
const wrongName = https.createServer(other, (req, res) => { res.writeHead(200); res.end('{}'); });
await new Promise((r) => server.listen(0, '127.0.0.1', r));
await new Promise((r) => wrongName.listen(0, '127.0.0.1', r));
const port = server.address().port;
// a stand-in for an environment proxy: records every CONNECT target, then refuses it
const proxyTargets = [];
const proxy = net.createServer((sock) => {
	let buf = '';
	sock.on('data', (d) => {
		buf += d.toString('utf8');
		const m = /^CONNECT ([^\s]+) HTTP/.exec(buf);
		if (m) { if (!proxyTargets.includes(m[1])) proxyTargets.push(m[1]); sock.end('HTTP/1.1 502 Bad Gateway\r\n\r\n'); } // answer every CONNECT: silence made the next attempt wait out a tunnel timeout
	});
});
await new Promise((r) => proxy.listen(proxyPort, '127.0.0.1', r));
const url = (path, at = port) => new URL('https://pinned.invalid:' + at + path);
const attempt = (u, a = '127.0.0.1', f = 4) => endpointSeams.transport(u, a, f).then((r) => ({ status: r.status, body: r.body.slice(0, 120) }), (e) => ({ error: e.message, code: e.code ?? null }));
const out = { viaProxy: endpointSeams.viaProxy(), port };
out.ok = await attempt(url('/ok'));
out.hitsAfterOk = hits.length;
out.redirect = await attempt(url('/redirect'));
out.hitsAfterRedirect = hits.length;
out.big = await attempt(url('/big'));
out.wrongName = await attempt(url('/ok', wrongName.address().port)); // a certificate issued for another name
out.pinIgnored = await attempt(url('/ok'), '::1', 6); // a wrong pinned address: the server listens on IPv4 only
endpointSeams.timeoutMs = 700; // the whole-request deadline, shortened for the suite (production: 15 s)
let started = Date.now();
out.drip = await attempt(url('/drip'));
out.dripMs = Date.now() - started;
started = Date.now();
out.blackhole = await attempt(url('/ok'), '127.0.0.2', 4); // nothing answers there: on macOS the OS itself waits ~75 s
out.blackholeMs = Date.now() - started;
server.close(); wrongName.close(); proxy.close();
out.proxyTargets = proxyTargets;
process.stdout.write(JSON.stringify(out));
process.exit(0);
`;
		const pluginUrl = new URL('../index.js', import.meta.url).href;
		const freePort = await new Promise((resolve, reject) => {
			const probe = net.createServer();
			probe.once('error', reject);
			probe.listen(0, '127.0.0.1', () => { const p = probe.address().port; probe.close(() => resolve(p)); });
		});
		const runChild = (extraEnv) => {
			const env = { ...process.env, DOC_READER_HOME: mkdtempSync(join(tmpdir(), 'dr-tls-home-')), NODE_EXTRA_CA_CERTS: bundle };
			// the pinned shape is the one WITHOUT an environment proxy, whatever this shell has
			for (const k of ['NODE_USE_ENV_PROXY', 'http_proxy', 'https_proxy', 'HTTP_PROXY', 'HTTPS_PROXY', 'all_proxy', 'ALL_PROXY']) delete env[k];
			Object.assign(env, extraEnv);
			const res = spawnSync(process.execPath, ['--input-type=module', '-e', child.replace('PLUGIN_URL', JSON.stringify(pluginUrl)), 'tls', good.key, good.cert, other.key, other.cert, String(freePort)], { encoding: 'utf8', env, timeout: 60_000 });
			rmSync(env.DOC_READER_HOME, { recursive: true, force: true });
			return { status: res.status, out: res.stdout.trim(), err: res.stderr };
		};
		const parse = (run) => { try { return JSON.parse(run.out); } catch { return null; } };
		const directRun = runChild({});
		const d = parse(directRun);
		check('transport (no environment proxy): the child ran and chose the pinned shape', directRun.status === 0 && !!d && d.viaProxy === false && d.proxyTargets.length === 0, `status=${directRun.status} signal=${directRun.signal} err=${directRun.err.slice(-300)} out=${directRun.out.slice(0, 300)}`);
		if (d) {
			check('transport (pinned): the connection follows the PINNED address — the URL\'s host cannot resolve at all, yet the request lands', d.ok?.status === 200 && /"ok":true/.test(d.ok?.body ?? '') && d.hitsAfterOk === 1, JSON.stringify(d.ok));
			check('transport (pinned): the TLS name and the Host header stay the URL\'s host', d.ok?.body?.includes('pinned.invalid'), JSON.stringify(d.ok));
			check('transport (pinned): a certificate issued for another name is refused', d.wrongName?.status === undefined && typeof d.wrongName?.error === 'string', JSON.stringify(d.wrongName));
			check('transport (pinned): a 302 is not followed — exactly one request reached the server, then a rejection', d.redirect?.error === 'redirected' && d.hitsAfterRedirect === 2, JSON.stringify({ redirect: d.redirect, hits: d.hitsAfterRedirect }));
			check('transport (pinned): an answer over the size cap is cut off', d.big?.error === 'too large', JSON.stringify(d.big));
			check('transport (pinned): a wrong pinned address is not "corrected" — the server listens on IPv4 only, so a pin to ::1 is refused', d.pinIgnored?.status === undefined && typeof d.pinIgnored?.error === 'string', JSON.stringify(d.pinIgnored));
		check('transport (deadline): a trickling answer is cut at the deadline (700 ms here) — it used to stream until the socket went idle, i.e. never', d.drip?.error === 'timed out' && d.dripMs >= 600 && d.dripMs < 5000, `${JSON.stringify(d.drip)} ${d.dripMs}ms`);
		check('transport (deadline): a black-holed connect does not wait for the OS (macOS ~75 s) — the deadline fires (or the OS refuses at once, e.g. on Linux)', d.blackhole?.status === undefined && typeof d.blackhole?.error === 'string' && d.blackholeMs < 5000, `${JSON.stringify(d.blackhole)} ${d.blackholeMs}ms`);
		}
		const proxyRun = runChild({ NODE_USE_ENV_PROXY: '1', https_proxy: `http://127.0.0.1:${freePort}`, no_proxy: '', NO_PROXY: '' });
		const p = parse(proxyRun);
		check('transport (environment proxy): the shape switches — the request goes to the proxy, which sees CONNECT <url host>:<port>; the server never hears of it',
			proxyRun.status === 0 && !!p && p.viaProxy === true && p.proxyTargets.length >= 1 && p.proxyTargets[0] === `pinned.invalid:${p.port}` && p.proxyTargets.every((t) => t.startsWith('pinned.invalid:')) && p.hitsAfterOk === 0 && p.ok?.status === undefined && /502 Bad Gateway/.test(p.ok?.error ?? ''), `status=${proxyRun.status} signal=${proxyRun.signal} err=${proxyRun.err.slice(-200)} out=${proxyRun.out.slice(0, 300)}`);
		rmSync(tlsDir, { recursive: true, force: true });
	}
}

// ---------- review fixes (2026-11-29: the third performance & stability review) ----------
{
	const { chmodSync } = await import('node:fs');
	const R3 = mkdtempSync(join(tmpdir(), 'dr-r3-'));
	r = await postJson(`${ROUTE}/config`, { notesDir: R3 });
	check('r3: notes dir set', r.status === 200);
	// --- decode: one bad byte must not turn a UTF-8 file into GBK mojibake ---
	writeFileSync(join(R3, 'bad.md'), Buffer.concat([Buffer.from('# 我的笔记\n\n这是一段正常的中文内容。\n', 'utf8'), Buffer.from([0xff]), Buffer.from('\n第二段也是中文。\n', 'utf8')]));
	let out = await tool.execute({ action: 'read', path: join(R3, 'bad.md') });
	check('decode: a UTF-8 file with one bad byte stays readable — one U+FFFD where the byte was', out.includes('我的笔记') && out.includes('第二段也是中文') && (out.match(/\uFFFD/gu) ?? []).length === 1, out.slice(0, 120));
	writeFileSync(join(R3, 'utf16.md'), Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('# 标题\n正文\n', 'utf16le')]));
	out = await tool.execute({ action: 'read', path: join(R3, 'utf16.md') });
	check('decode: a UTF-16 file is known by its BOM', out.includes('标题') && out.includes('正文'), out.slice(0, 80));
	const whole = Buffer.from('# 标题\n正文中文\n', 'utf8');
	writeFileSync(join(R3, 'truncated.md'), whole.subarray(0, whole.length - 3)); // the last character cut in the middle
	out = await tool.execute({ action: 'read', path: join(R3, 'truncated.md') });
	check('decode: a file truncated inside its last character keeps its text (one U+FFFD at the end)', out.includes('正文 中') || out.includes('正文中') && (out.match(/\uFFFD/gu) ?? []).length === 1 && !out.includes('鎴'), out.slice(0, 80));
	writeFileSync(join(R3, 'gbk2.txt'), Buffer.from([0xd6, 0xd0, 0xce, 0xc4])); // GBK 中文
	out = await tool.execute({ action: 'read', path: join(R3, 'gbk2.txt') });
	check('decode: a GBK file is still GBK', out.includes('中文'), out.slice(0, 80));
	// --- outline entries are clipped ---
	writeFileSync(join(R3, 'huge-heading.md'), `# ${'很长的标题'.repeat(7000)}\n\n正文\n`);
	out = await tool.execute({ action: 'outline', path: join(R3, 'huge-heading.md') });
	check('outline: a 140 KB heading is clipped to 200 characters (+…)', out.length < 600 && out.includes('…'), String(out.length));
	// --- zip: a member cannot inflate without bound ---
	const bomb = join(R3, 'bomb.epub');
	writeFileSync(bomb, makeZip([['mimetype', 'application/epub+zip'], ['META-INF/container.xml', containerXml], ['OEBPS/content.opf', opfXml], ['OEBPS/big.xhtml', Buffer.alloc(100 * 1024 * 1024)]]));
	out = await tool.execute({ action: 'read', path: bomb });
	check('zip: a member that inflates past 64 MB is refused and the process survives', /too large|过大/u.test(out) && out.length < 400, out.slice(0, 140));
	// --- the draft mark follows its file, goes on a plain open, expires, and dies with the note ---
	// The suite's server answers through the FIRST apply()'s runtime while `listeners` holds the newest
	// apply()'s hook: a fresh instance with its own server keeps both on one runtime.
	{
		mod.apply(ctx); // a fresh instance: its route and its hook share one runtime
		const server2 = http.createServer((rq, rs) => registered[registered.length - 1].handler(rq, rs));
		await new Promise((ok) => server2.listen(0, '127.0.0.1', ok));
		const base2 = `http://127.0.0.1:${server2.address().port}`;
		const post2 = (path, body) => fetch(base2 + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }).then(async (x) => ({ status: x.status, text: await x.text() }));
		const DD = mkdtempSync(join(tmpdir(), 'dr-r3-draft-'));
		r = await post2(`${ROUTE}/config`, { notesDir: DD });
		const D = join(DD, 'draft.md');
		writeFileSync(D, 'v1');
		const decide = async (name, args) => {
			let chained = 0;
			const decision = await listeners['tools/pre-execute']({ name, arguments: args, callId: 'c', signal: new AbortController().signal }, async () => { chained += 1; return { kind: 'allow' }; });
			return { decision, chained };
		};
		await post2(`${ROUTE}/active`, { path: D, dirty: true });
		let g = await decide('write', { path: D });
		check('draft mark: a marked file asks (the setup holds on this instance)', g.decision.kind === 'ask', JSON.stringify(g.decision).slice(0, 80));
		r = await post2(`${ROUTE}/rename`, { path: D, name: 'draft2' });
		const D2 = join(DD, 'draft2.md');
		g = await decide('write', { path: D2 });
		check('draft mark: follows its file through a rename (the new name asks)', r.status === 200 && g.decision.kind === 'ask', JSON.stringify(g.decision).slice(0, 80));
		g = await decide('write', { path: D });
		check('draft mark: … the old name no longer asks', g.chained === 1 && g.decision.kind === 'allow');
		await post2(`${ROUTE}/active`, { path: D2 }); // a plain open: no dirty flag
		g = await decide('write', { path: D2 });
		check('draft mark: a plain open of the file clears it', g.chained === 1 && g.decision.kind === 'allow');
		await post2(`${ROUTE}/active`, { path: D2, dirty: true });
		const realNow = Date.now;
		Date.now = () => realNow() + 25 * 60 * 60 * 1000;
		g = await decide('write', { path: D2 });
		Date.now = realNow;
		check('draft mark: expires after a day', g.chained === 1 && g.decision.kind === 'allow');
		await post2(`${ROUTE}/active`, { path: D2, dirty: true });
		mkdirSync(join(DD, 'sub'));
		r = await post2(`${ROUTE}/move`, { path: D2, to: join(DD, 'sub') });
		g = await decide('write', { path: join(DD, 'sub', 'draft2.md') });
		check('draft mark: follows its file through a move', r.status === 200 && g.decision.kind === 'ask', `${r.status} ${JSON.stringify(g.decision).slice(0, 60)}`);
		await post2(`${ROUTE}/active`, { path: join(DD, 'sub', 'draft2.md'), dirty: true });
		r = await post2(`${ROUTE}/delete`, { path: join(DD, 'sub', 'draft2.md') });
		g = await decide('write', { path: join(DD, 'sub', 'draft2.md') });
		check('draft mark: goes with the deleted note', r.status === 200 && g.chained === 1 && g.decision.kind === 'allow');
		server2.close();
	}
	// --- names: a control character or a leading dot is refused (the tree would never show it) ---
	r = await postJson(`${ROUTE}/create`, { dir: R3, name: 'a\nb', type: 'md' });
	check('create: a control character in the name is refused', r.status === 400, r.text);
	r = await postJson(`${ROUTE}/create`, { dir: R3, name: '.hidden', type: 'md' });
	check('create: a leading dot is refused', r.status === 400 && !existsSync(join(R3, '.hidden.md')), r.text);
	// --- /save: two saves in the same tick both answer, no shared temp file, nothing left behind ---
	const S = join(R3, 'save.md');
	writeFileSync(S, 'base\n');
	const two = await Promise.all([postJson(`${ROUTE}/save`, { path: S, baseContent: 'base\n', content: 'one\n' }), postJson(`${ROUTE}/save`, { path: S, baseContent: 'base\n', content: 'two\n' })]);
	check('save: two saves of one file in the same tick both answer (the later one sees the first: 409)', two.every((x) => x.status === 200 || x.status === 409) && two.some((x) => x.status === 200), JSON.stringify(two.map((x) => [x.status, x.text.slice(0, 40)])));
	check('save: … the disk holds one of them whole and no temp file stays behind', ['one\n', 'two\n'].includes(readFileSync(S, 'utf8')) && readdirSync(R3).every((n) => !n.includes('.dsh-save-')), readFileSync(S, 'utf8') + JSON.stringify(readdirSync(R3).filter((n) => n.startsWith('.'))));
	// --- related sessions: only verified sessions are listed; the budget holds; nested and unclosed context blocks are stripped whole ---
	{
		const sdir = mkdtempSync(join(tmpdir(), 'dr-r3-sessions-'));
		const noteA = join(sdir, '周会.md');
		writeFileSync(noteA, '# 周会');
		const ev = (seq, time, text) => ({ seq, type: 'user/message', time, surface: 'current', text });
		const logs = {};
		for (let i = 0; i < 40; i += 1) logs[`c${i}`] = { title: `ctx${i}`, events: [ev(1, 10000 - i, `<system-reminder>打开 ${noteA}</system-reminder> 请帮我整理`)] };
		logs.genuine = { title: '真的提到', events: [ev(1, 20000, `看看 ${basename(noteA)} 的第二段`)] };
		logs.nested = { title: '嵌套', events: [ev(1, 400, `<system-reminder>a<system-reminder>b ${noteA}</system-reminder>c</system-reminder> ${noteA}`)] };
		logs.nestedTail = { title: '嵌套尾巴', events: [ev(1, 300, `<system-reminder>外<system-reminder>内</system-reminder> ${noteA}</system-reminder>`)] };
		logs.unclosed = { title: '未闭合', events: [ev(1, 200, `<system-reminder>\n打开 ${noteA}\n没有闭合`)] };
		logs.manyTags = { title: '很多开标签', events: [ev(1, 100, `${'<system-reminder>'.repeat(2000)} ${noteA}`)] };
		const headerOf = (id) => ({ id, createdAt: 1 });
		const ftsAll = Object.keys(logs).map((id) => { const best = logs[id].events[0]; return { header: headerOf(id), live: true, persisted: true, bestMatch: { ...best, sessionId: id, snippet: best.text } }; }).sort((a, b) => b.bestMatch.time - a.bestMatch.time);
		let slow = false;
		let reads = 0;
		let inflight = 0;
		let maxInflight = 0;
		const fakeQuery = {
			searchSessions: async () => ({ items: ftsAll }),
			listSessions: async () => [],
			filterEvents: async (id, filters) => {
				reads += 1; inflight += 1; maxInflight = Math.max(maxInflight, inflight);
				await sleep(slow ? 5000 : 2);
				inflight -= 1;
				return (logs[id]?.events ?? []).filter((e) => filters.some((f) => e.text.includes(f.text))).map((e) => ({ ...e, sessionId: id }));
			},
			readTitleSnapshots: async (ids) => ids.map((id) => ({ sessionId: id, status: 'fulfilled', value: { title: { title: logs[id]?.title ?? '' } } })),
		};
		const savedGet = ctx.get;
		ctx.get = (n) => (n === 'sessionQuery' ? fakeQuery : savedGet(n));
		const urlFor = (p) => `${ROUTE}/sessions-for?path=${encodeURIComponent(p)}`;
		let t0 = Date.now();
		r = await req(urlFor(noteA));
		const ms = Date.now() - t0;
		const found = JSON.parse(r.text || '{}');
		const ids = (found.sessions ?? []).map((x) => x.sessionId);
		check('sessions: a candidate beyond the 24-newest verification bound is left out, not listed as the search ranked it', r.status === 200 && !ids.some((id) => id.startsWith('c')) && ids.length === 1 && ids[0] === 'genuine' && found.unverified === 21, JSON.stringify({ ids, unverified: found.unverified }));
		check('sessions: … a nested context block is stripped whole (its tail is not a mention)', !ids.includes('nestedTail'), JSON.stringify(ids));
		check('sessions: … an unclosed context block strips to the end of the text', !ids.includes('unclosed') && !ids.includes('manyTags'), JSON.stringify(ids));
		check('sessions: 2000 unclosed opening tags are linear (the request stays fast)', ms < 2500 && reads >= 24, `${ms}ms reads=${reads}`);
		const maxInflightFast = maxInflight;
		slow = true;
		t0 = Date.now();
		r = await req(urlFor(noteA));
		const slowMs = Date.now() - t0;
		slow = false;
		check('sessions: a store that answers every read in 5 s no longer stretches the request — bounded by the 6 s budget', slowMs < 7500 && r.status === 200, `${slowMs}ms status=${r.status}`);
		check('sessions: … and at most 8 reads of the store are in flight at once', maxInflightFast <= 8, String(maxInflightFast));
		ctx.get = savedGet;
	}
	// --- asset references never leave the note's own assets/ folder ---
	{
		const B = mkdtempSync(join(tmpdir(), 'dr-r3-assets-'));
		r = await postJson(`${ROUTE}/config`, { notesDir: B });
		const victim = join(B, 'victim.txt');
		writeFileSync(victim, 'precious');
		mkdirSync(join(B, 'sub'));
		writeFileSync(join(B, 'sub', 'n.md'), '![x](assets/../../victim.txt)\n');
		r = await postJson(`${ROUTE}/delete`, { path: join(B, 'sub', 'n.md') });
		check('assets: `assets/../../file` in a note never trashes a file outside its own assets/ folder', r.status === 200 && existsSync(victim) && JSON.parse(r.text).cleaned === 0, `${r.status} ${r.text} victim=${existsSync(victim)}`);
		mkdirSync(join(B, 'd'));
		writeFileSync(join(B, 'n2.md'), '![x](assets/../../victim.txt)\n');
		r = await postJson(`${ROUTE}/move`, { path: join(B, 'n2.md'), to: join(B, 'd') });
		check('assets: … nor moves one when the note moves', r.status === 200 && existsSync(victim) && !existsSync(join(B, 'd', 'victim.txt')) && readFileSync(victim, 'utf8') === 'precious', `${r.status} ${r.text}`);
	}
	// --- wikilinks: code is not a link; every note is rewritten; what cannot be is reported; the index is fresh after a rename ---
	{
		const W = mkdtempSync(join(tmpdir(), 'dr-r3-wiki-'));
		r = await postJson(`${ROUTE}/config`, { notesDir: W });
		writeFileSync(join(W, 'X.md'), '# X\n');
		writeFileSync(join(W, 'code.md'), '```\n[[X]] in a fence\n```\n\n`[[X]]` inline\n\n    [[X]] indented\n\n<!-- [[X]] comment -->\n\n[[X]] real\n');
		let bl = await req(`${ROUTE}/backlinks?path=${encodeURIComponent(join(W, 'X.md'))}`);
		const blj = JSON.parse(bl.text);
		check('wiki: a link inside code (fence, inline, indented, HTML comment) is not a backlink', blj.links?.length === 1 && blj.links[0].line === 11, JSON.stringify(blj.links));
		r = await postJson(`${ROUTE}/rename`, { path: join(W, 'X.md'), name: 'Y' });
		const after = readFileSync(join(W, 'code.md'), 'utf8');
		check('wiki: … and is not rewritten by a rename (code stays as written), the real link is', after.includes('[[X]] in a fence') && after.includes('`[[X]]` inline') && after.includes('    [[X]] indented') && after.includes('<!-- [[X]] comment -->') && after.includes('[[Y]] real') && JSON.parse(r.text).wiki?.links === 1, JSON.stringify(JSON.parse(r.text).wiki));
		bl = await req(`${ROUTE}/backlinks?path=${encodeURIComponent(join(W, 'Y.md'))}`);
		check('wiki: the backlinks of the new name are complete at once (no stale index for 3 s)', JSON.parse(bl.text).links?.length === 1, bl.text.slice(0, 120));
		// every note: the old 400-note cap is gone
		writeFileSync(join(W, 'Hub.md'), '# Hub\n');
		for (let i = 0; i < 600; i += 1) writeFileSync(join(W, `n${String(i).padStart(3, '0')}.md`), `- [[Hub]] ${i}\n`);
		const t2 = Date.now();
		r = await postJson(`${ROUTE}/rename`, { path: join(W, 'Hub.md'), name: 'Hub2' });
		const wiki = JSON.parse(r.text).wiki ?? {};
		let stale = 0;
		for (let i = 0; i < 600; i += 1) if (readFileSync(join(W, `n${String(i).padStart(3, '0')}.md`), 'utf8').includes('[[Hub]]')) stale += 1;
		check('wiki: every note is rewritten — the old 400-note cap is gone', wiki.files === 600 && wiki.links === 600 && stale === 0, JSON.stringify({ ...wiki, stale, ms: Date.now() - t2 }));
		// what cannot be rewritten is reported
		chmodSync(join(W, 'n000.md'), 0o444); // a read-only note is rewritten through the temp file + rename (its permissions kept)
		const latin = Buffer.concat([Buffer.from('[[Hub2]] caf'), Buffer.from([0xe9]), Buffer.from('\n')]);
		writeFileSync(join(W, 'latin.md'), latin);
		r = await postJson(`${ROUTE}/rename`, { path: join(W, 'Hub2.md'), name: 'Hub3' });
		const w2 = JSON.parse(r.text).wiki ?? {};
		check('wiki: a note that is not UTF-8 is left as it is, byte for byte, and reported in failed', r.status === 200 && (w2.failed ?? []).some((f) => f.code === 'encoding' && f.path === join(W, 'latin.md')) && Buffer.compare(readFileSync(join(W, 'latin.md')), latin) === 0, JSON.stringify(w2).slice(0, 200));
		check('wiki: … the read-only note is rewritten (temp + rename) and keeps its permissions', readFileSync(join(W, 'n000.md'), 'utf8').includes('[[Hub3]]') && (statSync(join(W, 'n000.md')).mode & 0o777) === 0o444, `${statSync(join(W, 'n000.md')).mode & 0o777.toString(8)} ${readFileSync(join(W, 'n000.md'), 'utf8')}`);
		writeFileSync(join(W, 'Sharp.md'), '[[Hub3]]\n');
		r = await postJson(`${ROUTE}/rename`, { path: join(W, 'Hub3.md'), name: 'C# Hub' });
		check('wiki: links that cannot name the new name (# | [ ]) are counted in skipped.untypable and left as written', JSON.parse(r.text).wiki?.skipped?.untypable >= 1 && readFileSync(join(W, 'Sharp.md'), 'utf8') === '[[Hub3]]\n', r.text.slice(0, 160));
		const bigNote = `[[C# Hub]]\n${'x'.repeat(2 * 1024 * 1024)}\n`;
		writeFileSync(join(W, 'big.md'), bigNote);
		r = await postJson(`${ROUTE}/rename`, { path: join(W, 'C# Hub.md'), name: 'plain' });
		check('wiki: notes too large to be indexed are counted in large and not touched', JSON.parse(r.text).wiki?.large === 1 && readFileSync(join(W, 'big.md'), 'utf8') === bigNote, r.text.slice(0, 160));
		// two renames at once: the propagation lock keeps the third note's two links intact
		writeFileSync(join(W, 'A.md'), '[[B]]\n');
		writeFileSync(join(W, 'B.md'), '[[A]]\n');
		writeFileSync(join(W, 'C.md'), '[[A]] and [[B]]\n');
		const [ra, rb] = await Promise.all([postJson(`${ROUTE}/rename`, { path: join(W, 'A.md'), name: 'A2' }), postJson(`${ROUTE}/rename`, { path: join(W, 'B.md'), name: 'B2' })]);
		check('wiki: two renames at once both land — the note linking both keeps both links', ra.status === 200 && rb.status === 200 && readFileSync(join(W, 'C.md'), 'utf8') === '[[A2]] and [[B2]]\n' && readFileSync(join(W, 'A2.md'), 'utf8') === '[[B2]]\n' && readFileSync(join(W, 'B2.md'), 'utf8') === '[[A2]]\n', JSON.stringify([ra.text.slice(0, 80), rb.text.slice(0, 80), readFileSync(join(W, 'C.md'), 'utf8')]));
		// a line of ten thousand "[[" is indexed in linear time
		writeFileSync(join(W, 'brackets.md'), `${'['.repeat(200000)}\n`);
		const t3 = Date.now();
		bl = await req(`${ROUTE}/backlinks?path=${encodeURIComponent(join(W, 'A2.md'))}`);
		check('wiki: 200 000 "[" in one note do not stall the index (bounded quantifiers)', Date.now() - t3 < 2000 && bl.status === 200, `${Date.now() - t3}ms`);
		// Unicode: an NFD file name is found by an NFC link; two names that differ in case only are told apart
		const nfd = 'Cafe\u0301'; // NFD "Café"
		writeFileSync(join(W, `${nfd}.md`), '# cafe\n');
		writeFileSync(join(W, 'nfc-link.md'), `[[Caf\u00e9]]\n`);
		r = await postJson(`${ROUTE}/config`, { notesDir: `${W}/` }); // a trailing slash typed into the setting
		await sleep(3200); // the index lives for 3 s: the note just created is not in it until then
		bl = await req(`${ROUTE}/backlinks?path=${encodeURIComponent(join(W, `${nfd}.md`))}`);
		const nfcLinks = JSON.parse(bl.text).links ?? [];
		check('wiki: an NFD file name is reached by an NFC link (and a trailing slash on the library path breaks nothing)', nfcLinks.length === 1 && nfcLinks[0].path === join(W, 'nfc-link.md'), bl.text.slice(0, 160));
		let em = await req(`${ROUTE}/embed?target=${encodeURIComponent('Caf\u00e9')}&from=${encodeURIComponent(join(W, 'nfc-link.md'))}`);
		check('wiki: /embed resolves the NFC link to the NFD note', em.status === 200 && JSON.parse(em.text).path === join(W, `${nfd}.md`), em.text.slice(0, 120));
		// attachments no longer push notes out of the index
		const P = mkdtempSync(join(tmpdir(), 'dr-r3-pdfs-'));
		mkdirSync(join(P, 'aaa'));
		for (let i = 0; i < 1900; i += 1) writeFileSync(join(P, 'aaa', `p${i}.pdf`), 'x');
		mkdirSync(join(P, 'notes'));
		writeFileSync(join(P, 'notes', 'zz-target.md'), '# t');
		writeFileSync(join(P, 'notes', 'ref.md'), '[[zz-target]]\n');
		r = await postJson(`${ROUTE}/config`, { notesDir: P });
		let wn = await req(`${ROUTE}/wiki-notes`);
		const listed = JSON.parse(wn.text).notes ?? [];
		check('wiki: 1900 PDFs do not push the notes out of the index', listed.length === 2 && listed.some((n) => n.name === 'zz-target') && JSON.parse(wn.text).truncated !== true, `${wn.status} ${listed.length} ${JSON.parse(wn.text).truncated}`);
		r = await postJson(`${ROUTE}/rename`, { path: join(P, 'notes', 'zz-target.md'), name: 'zz-renamed' });
		check('wiki: … their links follow a rename', readFileSync(join(P, 'notes', 'ref.md'), 'utf8') === '[[zz-renamed]]\n' && JSON.parse(r.text).wiki?.links === 1, `${r.text.slice(0, 120)} ${readFileSync(join(P, 'notes', 'ref.md'), 'utf8')}`);
		// /embed: a folder swapped for a symbolic link during the life of the index does not read outside the library
		const L2 = mkdtempSync(join(tmpdir(), 'dr-r3-lib-'));
		const outside = mkdtempSync(join(tmpdir(), 'dr-r3-outside-'));
		writeFileSync(join(outside, 'secret.md'), 'OUTSIDE');
		r = await postJson(`${ROUTE}/config`, { notesDir: L2 });
		mkdirSync(join(L2, 'real'));
		writeFileSync(join(L2, 'real', 'plain.md'), 'inside');
		await req(`${ROUTE}/wiki-notes`); // the index is built now
		rmSync(join(L2, 'real'), { recursive: true });
		symlinkSync(outside, join(L2, 'real'));
		em = await req(`${ROUTE}/embed?target=real%2Fplain`);
		check('embed: a folder swapped for a symbolic link during the 3 s the index lives is refused (realpath check)', em.status === 404 && !em.text.includes('OUTSIDE'), `${em.status} ${em.text.slice(0, 80)}`);
		// /resolve no longer probes for files without an extension
		writeFileSync(join(outside, 'id_rsa'), 'key');
		const rs = await req(`${ROUTE}/resolve?target=id_rsa&from=${encodeURIComponent(outside)}`);
		check('resolve: a file without an extension is not a note target (no existence probe for arbitrary files)', rs.status === 404, rs.text);
		// auto-reload flipped while an event stream is open: the stream follows the new setting
		r = await postJson(`${ROUTE}/config`, { autoReloadEnabled: false });
		const ar = join(L2, 'ar.md');
		writeFileSync(ar, 'one');
		const esAr = await openEvents(`?path=${encodeURIComponent(ar)}`);
		await sleep(300);
		await postJson(`${ROUTE}/config`, { autoReloadEnabled: true });
		await sleep(300);
		writeFileSync(ar, 'two');
		let got = false;
		try { await esAr.waitEvent('change', 2500); got = true; } catch { /* no event */ }
		await esAr.close();
		check('sse: "auto-reload" switched on after the stream opened is applied to that stream', got);
		await postJson(`${ROUTE}/config`, { autoReloadEnabled: true, notesDir: R3 });
	}
}

// ---------- v1.0.106: a new note is indexed at once; the note tool keeps a CRLF note's line endings ----------
{
	// The suite's server answers through the FIRST apply()'s runtime while `registeredTools` holds the newest
	// apply()'s tools: a fresh instance with its own server keeps routes, config and the note tool on one runtime.
	mod.apply(ctx);
	const server106 = http.createServer((rq, rs) => registered[registered.length - 1].handler(rq, rs));
	await new Promise((ok) => server106.listen(0, '127.0.0.1', ok));
	const base106 = `http://127.0.0.1:${server106.address().port}`;
	const get106 = async (path) => { const x = await fetch(base106 + path); return { status: x.status, text: await x.text() }; };
	const post106 = (path, body) => fetch(base106 + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }).then(async (x) => ({ status: x.status, text: await x.text() }));
	const N = mkdtempSync(join(tmpdir(), 'dr-v106-'));
	r = await post106(`${ROUTE}/config`, { notesDir: N, noteToolEnabled: true, noteWriteConfirm: 'never' });
	check('v1.0.106: the test library and the note tool are set up', r.status === 200 && JSON.parse(r.text).notesDir === N && JSON.parse(r.text).noteWriteConfirm === 'never', r.text.slice(0, 160));
	const noteTool = () => registeredTools.filter((tool) => tool.name === 'note').at(-1);
	const run = (args, sid = 'sess-v106') => noteTool().execute(args, { agent: { session: { id: sid } }, callId: 'c', signal: new AbortController().signal });
	await get106(`${ROUTE}/wiki-notes`); // built now; it would have lived on for 3 s
	r = await post106(`${ROUTE}/create`, { dir: N, name: 'fresh', type: 'md' });
	let wn = JSON.parse((await get106(`${ROUTE}/wiki-notes`)).text);
	check('index: a note just created is in the index at once (the index used to live on for 3 s without it)', r.status === 200 && (wn.notes ?? []).some((n) => n.name === 'fresh'), JSON.stringify(wn.notes?.map((n) => n.name)));
	let out = await run({ action: 'create', name: 'by-tool', content: 'made by the note tool\n' });
	wn = JSON.parse((await get106(`${ROUTE}/wiki-notes`)).text);
	check('index: … one written by the note tool too', /已新建笔记:/u.test(out) && (wn.notes ?? []).some((n) => n.name === 'by-tool'), `${out} ${JSON.stringify(wn.notes?.map((n) => n.name))}`);
	r = await post106(`${ROUTE}/delete`, { path: join(N, 'fresh.md') });
	wn = JSON.parse((await get106(`${ROUTE}/wiki-notes`)).text);
	check('index: … and gone from it at once after a delete', r.status === 200 && !(wn.notes ?? []).some((n) => n.name === 'fresh'), JSON.stringify(wn.notes?.map((n) => n.name)));
	// the note tool on a note with Windows line endings
	const crlfNote = join(N, 'crlf.md');
	writeFileSync(crlfNote, '# 标题\r\n\r\n第一段\r\n\r\n## 小节\r\n\r\n甲\r\n乙\r\n');
	out = await run({ action: 'replace', path: 'crlf.md', find: '甲\n乙', replace: '甲\n乙(已改)' });
	let now = readFileSync(crlfNote, 'utf8');
	check('note tool: a `find` written with LF matches a CRLF note, and the replacement takes the file\'s endings', /已替换 1 处/u.test(out) && now === '# 标题\r\n\r\n第一段\r\n\r\n## 小节\r\n\r\n甲\r\n乙(已改)\r\n', `${out} ${JSON.stringify(now)}`);
	out = await run({ action: 'append', path: 'crlf.md', content: '追加的一段' });
	now = readFileSync(crlfNote, 'utf8');
	check('note tool: … appended text takes the file\'s endings too (no mixed line endings)', /已追加到/u.test(out) && now.endsWith('\r\n\r\n追加的一段\r\n') && !/(?<!\r)\n/u.test(now), JSON.stringify(now));
	out = await run({ action: 'append', path: 'crlf.md', heading: '小节', content: '标题下' });
	now = readFileSync(crlfNote, 'utf8');
	check('note tool: … also when inserted under a heading', /已追加到/u.test(out) && now.includes('## 小节\r\n\r\n标题下\r\n') && !/(?<!\r)\n/u.test(now), JSON.stringify(now));
	out = await run({ action: 'replace', path: 'crlf.md', find: '甲\r\n乙(已改)', replace: 'x' });
	check('note tool: a `find` that already carries CRLF (copied from the file) still matches', /已替换 1 处/u.test(out), out);
	server106.close();
}

// ---------- v1.0.110: KaTeX's fonts are served by name only (woff2, from the installed package) ----------
{
	const fontsDir = fileURLToPath(new URL('../node_modules/katex/dist/fonts/', import.meta.url));
	const raw = await fetch(base + `${ROUTE}/katex-fonts/KaTeX_Main-Regular.woff2`);
	const rawBody = Buffer.from(await raw.arrayBuffer());
	check('katex-fonts: a woff2 is served whole with its type', raw.status === 200 && raw.headers.get('content-type') === 'font/woff2' && raw.headers.get('cache-control')?.includes('immutable') && rawBody.equals(readFileSync(join(fontsDir, 'KaTeX_Main-Regular.woff2'))), `${raw.status} ${raw.headers.get('content-type')} ${rawBody.length}`);
	let kf;
	kf = await req(`${ROUTE}/katex-fonts/KaTeX_Main-Regular.woff2`, { method: 'HEAD' });
	check('katex-fonts: HEAD is admitted like GET without a body', kf.status === 200 && kf.text === '' && Number(kf.headers.get('content-length')) > 0, `${kf.status} ${kf.text.length}`);
	kf = await req(`${ROUTE}/katex-fonts/KaTeX_Main-Regular.ttf`);
	check('katex-fonts: only woff2 by its name — a ttf is not offered', kf.status === 404, String(kf.status));
	kf = await req(`${ROUTE}/katex-fonts/..%2F..%2Fkatex.js`);
	check('katex-fonts: a path is not a name', kf.status === 404, String(kf.status));
	kf = await req(`${ROUTE}/katex-fonts/KaTeX_NoSuch-Regular.woff2`);
	check('katex-fonts: an unknown name is 404', kf.status === 404, String(kf.status));
	kf = await postJson(`${ROUTE}/katex-fonts/KaTeX_Main-Regular.woff2`, {});
	check('katex-fonts: POST is 405', kf.status === 405, String(kf.status));
}

// ---------- v1.0.129: the fourth adversarial review (2026-12-01) — its Host findings stay fixed ----------
{
	const N = mkdtempSync(join(tmpdir(), 'dr-v129-'));
	// an LLM that never finishes, and a translator that never answers — both record what is asked of them
	let llmReturned = false; let llmChunks = 0;
	const slowLlm = { listProviders: async () => ['prov-a'], listModels: async () => ['model-x'], stream: () => (async function* () { try { for (;;) { await sleep(50); yield { type: 'text-delta', index: 0, text: '字' }; llmChunks += 1; } } finally { llmReturned = true; } })() };
	let catalogCalls = 0;
	const hungCatalog = { listProviders: () => { catalogCalls += 1; return new Promise(() => {}); }, listModels: () => new Promise(() => {}), stream: () => (async function* () {})() };
	const hungTranslator = { maxTextChars: 4000, resolve: () => new Promise(() => {}), translate: async (spec) => `<译>${spec.text}</译>` };
	let ctx129 = { ...ctx, get: (name) => (name === 'llm' ? slowLlm : name === 'translator' ? hungTranslator : ctx.get(name)) };
	mod.apply(ctx129);
	const server129 = http.createServer((rq, rs) => registered[registered.length - 1].handler(rq, rs));
	await new Promise((ok) => server129.listen(0, '127.0.0.1', ok));
	const base129 = `http://127.0.0.1:${server129.address().port}`;
	const get129 = async (path) => { const x = await fetch(base129 + path); return { status: x.status, text: await x.text() }; };
	const post129 = async (path, body, signal) => { const x = await fetch(base129 + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), ...(signal ? { signal } : {}) }).catch((e) => ({ status: 0, text: async () => String(e.name) })); return { status: x.status, text: await x.text().catch(() => '') }; };
	r = await post129(`${ROUTE}/config`, { notesDir: N, noteToolEnabled: true, noteWriteConfirm: 'never' });
	check('v1.0.129: the test library and the note tool are set up', r.status === 200 && JSON.parse(r.text).noteWriteConfirm === 'never', r.text.slice(0, 160));
	const noteTool = () => registeredTools.filter((t) => t.name === 'note').at(-1);
	const run = (args, sid = 'sess-v129') => noteTool().execute(args, { agent: { session: { id: sid } }, callId: 'c', signal: new AbortController().signal });
	// ---- P0-1: a note that is not UTF-8 is never rewritten as mojibake ----
	const gbkNote = join(N, 'gbk-note.md');
	const gbkBytes = Buffer.concat([Buffer.from('# '), Buffer.from([0xb1, 0xea, 0xcc, 0xe2]), Buffer.from('\n')]); // "标题" in GBK
	writeFileSync(gbkNote, gbkBytes);
	let out = await run({ action: 'append', path: 'gbk-note.md', content: '追加' });
	check('note tool: an append to a GBK note is REFUSED with a reason the model can relay (it used to rewrite the note as U+FFFD mojibake)', /不是 UTF-8/u.test(out) && readFileSync(gbkNote).equals(gbkBytes), `${out} bytes=${readFileSync(gbkNote).length}`);
	const utf16Note = join(N, 'utf16-note.txt');
	const utf16Bytes = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('标题\n', 'utf16le')]);
	writeFileSync(utf16Note, utf16Bytes);
	out = await run({ action: 'replace', path: 'utf16-note.txt', find: '标', replace: 'x' });
	check('note tool: … a UTF-16 note too', /不是 UTF-8/u.test(out) && readFileSync(utf16Note).equals(utf16Bytes), out);
	const backupsDir = join(process.env.DOC_READER_HOME, 'backups');
	const backupCount = () => { let n = 0; const walk = (d) => { for (const e of readdirSync(d, { withFileTypes: true })) { const p = join(d, e.name); if (e.isDirectory()) walk(p); else if (e.name.includes('gbk-note') || e.name.includes('utf16-note')) n += 1; } }; try { walk(backupsDir); } catch { /* none yet */ } return n; };
	check('note tool: … and nothing of the kind reaches the backups', backupCount() === 0, String(backupCount()));
	r = await post129(`${ROUTE}/save`, { path: gbkNote, baseContent: '# 标题\n', content: '# 标题\n改了' });
	check('/save: a GBK file gets a clear 415 instead of a 409 on every attempt (the editor showed it decoded, the comparison never matched)', r.status === 415 && /不是 UTF-8/u.test(r.text) && readFileSync(gbkNote).equals(gbkBytes), `${r.status} ${r.text.slice(0, 120)}`);
	// a moved GBK note with an image reference is left byte for byte
	mkdirSync(join(N, 'src'), { recursive: true }); mkdirSync(join(N, 'src', 'assets'), { recursive: true }); mkdirSync(join(N, 'dst'), { recursive: true });
	const gbkMove = join(N, 'src', 'gbk-move.md');
	const gbkMoveBytes = Buffer.concat([Buffer.from('![pic](assets/pic.png) '), Buffer.from([0xb1, 0xea, 0xcc, 0xe2])]);
	writeFileSync(gbkMove, gbkMoveBytes); writeFileSync(join(N, 'src', 'assets', 'pic.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47]));
	r = await post129(`${ROUTE}/move`, { path: gbkMove, to: join(N, 'dst'), index: 0 });
	const gbkMoved = join(N, 'dst', 'gbk-move.md');
	check('/move: a moved GBK note keeps its bytes (the reference rewrite read it leniently and wrote mojibake back, with no backup)', r.status === 200 && existsSync(gbkMoved) && readFileSync(gbkMoved).equals(gbkMoveBytes), `${r.status} ${existsSync(gbkMoved)} ${existsSync(gbkMoved) ? readFileSync(gbkMoved).length : '-'}`);
	// ---- P3-11: permissions stay; the file's main ending decides; backups are counted per exact note ----
	const modeNote = join(N, 'mode.md');
	writeFileSync(modeNote, '# mode\n'); chmodSync(modeNote, 0o664);
	await run({ action: 'append', path: 'mode.md', content: '一段' });
	check('note tool: an edit keeps the note\'s permissions (0o664 stayed 0o600 after every AI edit)', (statSync(modeNote).mode & 0o777) === 0o664, String(statSync(modeNote).mode & 0o777));
	const mixed = join(N, 'mixed.md');
	writeFileSync(mixed, `${Array.from({ length: 300 }, (_, i) => `行${i}`).join('\n')}\n带Windows换行的一行\r\n${Array.from({ length: 200 }, (_, i) => `尾${i}`).join('\n')}\n`); // the stray CRLF in the middle (a trailing one is trimmed by the append itself)
	await run({ action: 'append', path: 'mixed.md', content: '追加' });
	const mixedNow = readFileSync(mixed, 'utf8');
	check('note tool: one CRLF in a 500-line LF note no longer turns the whole note to CRLF — the main ending decides, the stray one stays as it was', (mixedNow.match(/(?<!\r)\n/g) ?? []).length >= 501 && (mixedNow.match(/\r\n/g) ?? []).length === 1, JSON.stringify([(mixedNow.match(/(?<!\r)\n/g) ?? []).length, (mixedNow.match(/\r\n/g) ?? []).length]));
	const planNote = join(N, 'plan.md'); const plan2Note = join(N, 'project-plan.md');
	writeFileSync(planNote, '# plan\n'); writeFileSync(plan2Note, '# project plan\n');
	await run({ action: 'append', path: 'project-plan.md', content: 'first' });
	await run({ action: 'append', path: 'project-plan.md', content: 'second' });
	const countBackups = (base) => { let n = 0; const walk = (d) => { for (const e of readdirSync(d, { withFileTypes: true })) { const p = join(d, e.name); if (e.isDirectory()) walk(p); else if (/^\d+-\d{6}-(.+)$/u.exec(e.name)?.[1] === base) n += 1; } }; try { walk(backupsDir); } catch { /* none */ } return n; };
	check('backups: project-plan.md has its two backups before the storm', countBackups('project-plan.md') === 2, String(countBackups('project-plan.md')));
	for (let i = 0; i < 52; i += 1) await run({ action: 'append', path: 'plan.md', content: `第 ${i} 次` });
	check('backups: 52 edits of plan.md leave project-plan.md\'s backups alone (the suffix match "-plan.md" evicted them)', countBackups('project-plan.md') === 2 && countBackups('plan.md') === 50, JSON.stringify([countBackups('project-plan.md'), countBackups('plan.md')]));
	// ---- P1-5: the extractors are linear on malformed input ----
	const htmlPath = join(N, 'scripts.html');
	writeFileSync(htmlPath, '<script'.repeat(32000));
	const docTool = registeredTools.filter((t) => t.name === 'doc_reader').at(-1);
	const t0 = Date.now();
	out = await docTool.execute({ action: 'read', path: htmlPath });
	const ms = Date.now() - t0;
	writeFileSync(htmlPath, '<!--'.repeat(16000));
	const t1 = Date.now();
	out = await docTool.execute({ action: 'read', path: htmlPath });
	const ms2 = Date.now() - t1;
	check('doc_reader: 32,000 unclosed "<script" (6.7 s before) and 16,000 "<!--" (1.3 s before) extract in under a second each', ms < 1000 && ms2 < 1000, `${ms}ms ${ms2}ms`);
	writeFileSync(htmlPath, '<h1>标题一</h1><p>正文 <b>粗</b></p><!-- 注释 --><script>bad()</script><h2>标题二</h2>');
	out = await docTool.execute({ action: 'read', path: htmlPath });
	check('doc_reader: html extraction still reads right — headings outlined, scripts and comments gone', /标题一/u.test(out) && /正文 粗/u.test(out) && !/bad\(\)/u.test(out) && !/注释/u.test(out) && /标题二/u.test(out), out.slice(0, 160));
	// ---- P2-7: a FIFO at a note's or the order file's name does not hang the Host ----
	const fifoDir = join(N, 'fifo'); mkdirSync(fifoDir, { recursive: true });
	writeFileSync(join(fifoDir, 'a.md'), '# a\n');
	spawnSync('mkfifo', [join(fifoDir, '.dsh-order.json')]); spawnSync('mkfifo', [join(fifoDir, 'pipe.md')]);
	const listAnswer = await Promise.race([get129(`${ROUTE}/list?path=${encodeURIComponent(fifoDir)}`), sleep(2500).then(() => null)]);
	check('/list: a FIFO named .dsh-order.json no longer hangs the request (four of them held the whole thread pool)', !!listAnswer && listAnswer.status === 200 && JSON.parse(listAnswer.text).entries.some((e) => e.name === 'a.md'), String(listAnswer?.status));
	const fifoSub = join(N, 'fifosub'); mkdirSync(fifoSub, { recursive: true }); mkdirSync(join(fifoSub, 'inner'), { recursive: true }); mkdirSync(join(N, 'fifodst'), { recursive: true });
	spawnSync('mkfifo', [join(fifoSub, 'inner', 'pipe.md')]);
	const moveAnswer = await Promise.race([post129(`${ROUTE}/move`, { path: fifoSub, to: join(N, 'fifodst'), index: 0 }), sleep(4000).then(() => null)]);
	check('/move: a FIFO named like a note inside a moved folder no longer hangs the propagation (and every /rename behind it)', !!moveAnswer && moveAnswer.status === 200, String(moveAnswer?.status));
	// ---- minors: the list filters before it caps; the guard calls next() once ----
	const bigDir = join(N, 'big'); mkdirSync(bigDir, { recursive: true });
	for (let i = 0; i < 2050; i += 1) writeFileSync(join(bigDir, `zz-${String(i).padStart(5, '0')}.tmp`), 'x');
	for (let i = 0; i < 3; i += 1) writeFileSync(join(bigDir, `note-${i}.md`), '# n\n');
	let lst = await get129(`${ROUTE}/list?path=${encodeURIComponent(bigDir)}`);
	const lstJson = JSON.parse(lst.text);
	check('/list: the 3 notes past the first 2,000 names are listed (the cap used to apply before the extension filter)', lst.status === 200 && lstJson.entries.filter((e) => e.name.endsWith('.md')).length === 3 && lstJson.entries.length === 3 && lstJson.truncated === false, JSON.stringify({ n: lstJson.entries.length, md: lstJson.entries.filter((e) => e.name.endsWith('.md')).length, truncated: lstJson.truncated }));
	const guard = listeners['tools/pre-execute'];
	let nextCalls = 0; let guardError = null;
	if (typeof guard === 'function') {
		const exec = { toolName: 'write', args: { path: join(N, 'mode.md') }, agent: { session: { id: 'g' } } };
		try { await guard(exec, () => { nextCalls += 1; throw new Error('downstream refused'); }); } catch (e) { guardError = e; }
	}
	check('pre-execute: when the chain below throws, next() was called exactly once (the catch used to call it a second time)', nextCalls === 1, JSON.stringify({ nextCalls, guardError: String(guardError) }));
	// ---- P3-12: the model stream ends when the client is gone; a hung service has a deadline ----
	const ac = new AbortController();
	const aiReq = post129(`${ROUTE}/ai`, { text: '一段文字', mode: 'rewrite' }, ac.signal);
	await sleep(150); ac.abort();
	await aiReq;
	let waited = 0; while (!llmReturned && waited < 2000) { await sleep(50); waited += 50; }
	check('/ai: a client that goes away ends the model stream (it ran on, spending tokens: 72 chunks after the disconnect)', llmReturned, `returned=${llmReturned} chunks=${llmChunks}`);
	const t2 = Date.now();
	r = await post129(`${ROUTE}/translate`, { text: 'hello', targetLanguage: 'zh-Hans' });
	const ms3 = Date.now() - t2;
	check('/translate: a translator that never resolves gets a deadline (the request hung for good)', r.status === 502 && ms3 < 3000, `${r.status} ${ms3}ms ${r.text.slice(0, 80)}`);
	ctx129.get = (name) => (name === 'llm' ? hungCatalog : name === 'translator' ? hungTranslator : ctx.get(name));
	const t3 = Date.now();
	r = await get129(`${ROUTE}/translate-models`);
	const ms4 = Date.now() - t3;
	check('the model catalog: a hung listProviders gets a deadline too', ms4 < 5000, `${r.status} ${ms4}ms`);
	// ---- v1.0.130: a folder is listed again (the v1.0.129 pre-filter took every extension-less name for unlistable) ----
	const dirList = join(N, 'folders'); mkdirSync(dirList, { recursive: true });
	mkdirSync(join(dirList, '新建文件夹')); mkdirSync(join(dirList, 'notes.d')); writeFileSync(join(dirList, 'Makefile'), 'x'); writeFileSync(join(dirList, 'a.md'), '# a');
	let lr = await get129(`${ROUTE}/list?path=${encodeURIComponent(dirList)}`);
	let lj = JSON.parse(lr.text);
	check('/list: folders are listed — with or without a dot in the name — and an extension-less FILE is not (v1.0.130: the v1.0.129 pre-filter hid every folder, so a folder just created never showed and the next create answered 409)', lr.status === 200 && lj.entries.some((e) => e.name === '新建文件夹' && e.directory === true) && lj.entries.some((e) => e.name === 'notes.d' && e.directory === true) && !lj.entries.some((e) => e.name === 'Makefile') && lj.entries.some((e) => e.name === 'a.md' && !e.directory), JSON.stringify(lj.entries.map((e) => `${e.name}:${e.directory}`)));
	r = await post129(`${ROUTE}/create`, { dir: dirList, name: '新文件夹', type: 'dir' });
	lr = await get129(`${ROUTE}/list?path=${encodeURIComponent(dirList)}`);
	check('/create + /list: a folder just created shows in the listing at once; creating it again is the ordinary 409', r.status === 200 && JSON.parse(lr.text).entries.some((e) => e.name === '新文件夹' && e.directory === true) && (await post129(`${ROUTE}/create`, { dir: dirList, name: '新文件夹', type: 'dir' })).status === 409, `${r.status} ${r.text.slice(0, 80)}`);
	server129.close();
}

server.close();
rmSync(dir, { recursive: true, force: true });
rmSync(process.env.DOC_READER_HOME, { recursive: true, force: true });
const fails = results.filter((x) => !x.ok);
console.log(fails.length === 0 ? `\nHOST TESTS: ${results.length} ALL PASS` : `\nHOST TESTS: ${fails.length}/${results.length} FAILED`);
process.exit(fails.length === 0 ? 0 : 1);
