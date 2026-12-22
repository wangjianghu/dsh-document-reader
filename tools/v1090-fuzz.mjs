// From a directory containing the CI client-test dependencies:
//   node /path/to/tools/v1090-fuzz.mjs --move [iterations] [seed]
// Pass 0 iterations to run the deterministic move checks without the random sequences.
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';

const moveMode = process.argv[2] === '--move';
const ITERS = Number(process.argv[moveMode ? 3 : 2] ?? (moveMode ? 24 : 200));
const SEED = Number(process.argv[moveMode ? 4 : 3] ?? (moveMode ? 20261218 : 12345));
if (moveMode) {
	assert(Number.isSafeInteger(ITERS) && ITERS >= 0, '--move iterations must be a nonnegative integer');
	assert(Number.isSafeInteger(SEED) && SEED >= 0 && SEED <= 0xffffffff, '--move seed must be an unsigned 32-bit integer');
}
let rngState = SEED;
const rng = () => { rngState = (rngState * 1103515245 + 12345) & 0x7fffffff; return rngState / 0x7fffffff; };
const pick = (arr) => arr[Math.floor(rng() * arr.length)];

const require = createRequire(pathToFileURL(process.cwd() + '/'));
const { JSDOM } = require('jsdom');
const dom = new JSDOM('<!doctype html><html><body><div id="host"></div></body></html>', { pretendToBeVisual: true, url: 'http://localhost/' });
const browserErrors = [];
dom.window.addEventListener('error', event => {
	browserErrors.push(String(event.error?.message ?? event.message));
});
global.window = dom.window;
global.document = dom.window.document;
global.localStorage = dom.window.localStorage;
global.requestAnimationFrame = (cb) => setTimeout(cb, 0);
global.AbortController = dom.window.AbortController;
global.DOMParser = dom.window.DOMParser;
global.NodeFilter = dom.window.NodeFilter;
global.getComputedStyle = dom.window.getComputedStyle.bind(dom.window);
dom.window.Element.prototype.scrollIntoView = dom.window.Element.prototype.scrollIntoView || (() => {});
if (typeof global.URL.createObjectURL !== 'function') global.URL = dom.window.URL;
if (typeof global.TextDecoder === 'undefined') global.TextDecoder = dom.window.TextDecoder;
const React = require('react');
const { createRoot } = require('react-dom/client');
const { act } = require('react-dom/test-utils');
const encoder = new TextEncoder();
const files = new Map();
const respond = (status, body) => ({ status, ok: status < 400, arrayBuffer: async () => encoder.encode(String(body)).buffer, text: async () => String(body ?? ''), json: async () => JSON.parse(body) });
let saveBody = null;
const moveSaves = [];
const moveUnexpectedWrites = [];
global.fetch = async (url, opts = {}) => {
	url = String(url);
	if (url.includes('/save')) {
		const posted = JSON.parse(opts.body);
		if (moveMode) moveSaves.push(posted);
		const entry = files.get(posted.path);
		if (!entry) return respond(404, '{"error":"not found"}');
		if (entry.body !== posted.baseContent) return respond(409, '{"error":"conflict"}');
		entry.body = posted.content;
		saveBody = entry.body;
		return respond(200, '{"ok":true}');
	}
	if (url.includes('/file/')) {
		const path = decodeURIComponent(url.slice(url.indexOf('/file/') + 6));
		const entry = files.get(path);
		if (!entry) return respond(404, '{"error":"not found"}');
		return respond(entry.status ?? 200, entry.body);
	}
	if (moveMode && opts.method === 'POST' && /\/(?:move|rename|delete|upload|upload-image)(?:\?|$)/.test(url)) moveUnexpectedWrites.push(url);
	return respond(200, '{}');
};
dom.window.fetch = global.fetch;
let capturedFactory;
global.window.__ModuleLoader__ = { load: (m) => { capturedFactory = m.factory; } };
const source = fs.readFileSync(new URL('../client.js', import.meta.url), 'utf8');
new Function('window', 'document', 'localStorage', 'requestAnimationFrame', 'navigator', source)(global.window, global.document, global.localStorage, global.requestAnimationFrame, dom.window.navigator);
let RealMarkdownIt = null;
try { RealMarkdownIt = require(decodeURIComponent(new URL('../vsix-extract/extension/dist/node_modules/markdown-it/dist/index.cjs.js', import.meta.url).pathname)); } catch { RealMarkdownIt = require('markdown-it'); }
const fakeVendor = {
	MarkdownIt: class MarkdownIt {
		constructor(opts) {
			if (RealMarkdownIt) { this._real = new RealMarkdownIt(opts); this.renderer = this._real.renderer; this.options = this._real.options; this.parse = (src, env) => this._real.parse(src, env); }
			else { this.renderer = { rules: {}, render: () => '' }; }
		}
		render(text) { return text.split('\n').map((l) => `<p>${l}</p>`).join(''); }
	},
	JSZip: require('jszip'),
	loadDocx: () => ({ renderAsync: async () => {} }),
};
const componentRefs = {};
const ctx = {
	effect: (fn) => { try { fn(); } catch {} return () => {}; },
	get: () => undefined,
	shortcuts: { register: () => () => {} },
	logger: { warn: () => {} },
	locale: { register: () => () => (key) => key, bind: () => (key) => key },
	slots: { inject: (n, cb) => { try { cb(); } catch {} }, register: (o, C) => { componentRefs[o.name] = C; return () => {}; } },
	layout: { selectPanel: () => {} },
};
const requireStub = (spec) => { if (spec === 'react') return React; throw new Error('unexpected require: ' + spec); };
let moveMarkdownIt;
if (moveMode) {
	const MarkdownIt = require('markdown-it');
	requireStub.async = async () => ({
		...fakeVendor,
		MarkdownIt: class extends MarkdownIt {
			constructor(...args) {
				super(...args);
				// The reader installs its Markdown rules on this same instance.
				moveMarkdownIt = this;
			}
		},
	});
} else requireStub.async = async () => fakeVendor;
capturedFactory(requireStub).apply(ctx);
const Panel = componentRefs['main'];
global.IS_REACT_ACT_ENVIRONMENT = true;
localStorage.setItem('dsh-doc-reader:settings', JSON.stringify({ mdWysiwyg: true }));
const root = createRoot(document.getElementById('host'));
await act(async () => { root.render(React.createElement(Panel)); });
const rootEl = document.getElementById('host');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const typeIntoPath = async (value) => {
	const input = rootEl.querySelector('.dr-path');
	const setter = Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value').set;
	await act(async () => { setter.call(input, value); input.dispatchEvent(new dom.window.Event('input', { bubbles: true })); });
	await act(async () => { input.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); });
	await act(async () => { await sleep(40); });
};
const btnByTitle = (t) => [...rootEl.querySelectorAll('.dr-btn')].find((b) => b.getAttribute('title') === t || b.getAttribute('aria-label') === t);

// The fixture chooses source lines by their original positions. Expected text is
// written directly or assembled from fixture parts, without consulting the move planner.
function checkMovePlans(md) {
	const { splitMdUnits, wwMoveModel, wwMovePlan } = window.__drPure;
	assert.equal(typeof wwMoveModel, 'function', 'move model is unavailable');
	assert.equal(typeof wwMovePlan, 'function', 'move planner is unavailable');
	let checks = 0;
	const modelOf = (text) => {
		const model = wwMoveModel(text, splitMdUnits(text), md);
		assert(model, 'could not build the move model for ' + JSON.stringify(text));
		return model;
	};
	const rangeAt = (ranges, at, label) => {
		const range = Object.values(ranges).find((candidate) => candidate?.start === at);
		assert(range?.movable, label + ' does not have a draggable range');
		return range;
	};
	const expectPlan = (label, model, source, gap, expected, caret = -1, len = 0, expectedCaret = caret) => {
		const plan = wwMovePlan(model, source, gap, caret, len);
		if (expected === null) assert.equal(plan, null, label);
		else {
			assert(plan, label + ' was rejected');
			assert.equal(plan.text, expected, label);
			assert.equal(plan.caret, expectedCaret, label + ' caret');
			assert.equal(plan.len, len, label + ' selection length');
		}
		checks += 1;
	};
	{
		const paragraphs = ['第一行  \n接续行', '中间 [[资料|别称]]', '末段😀'];
		for (const tail of ['', '\n', '\n\n']) {
			const doc = paragraphs[0] + '\n\n\n' + paragraphs[1] + '\n\n' + paragraphs[2] + tail;
			const expected = paragraphs[1] + '\n\n\n' + paragraphs[2] + '\n\n' + paragraphs[0] + tail;
			const moved = modelOf(doc);
			expectPlan('first block to end, with its internal break and no gap migration', moved, moved.blocks[0], 3, expected,
				doc.indexOf('接续行') + 1, 1, expected.indexOf('接续行') + 1);
			const returned = modelOf(expected);
			expectPlan('last block to start, preserving the unrelated caret', returned, returned.blocks[2], 0, doc,
				expected.indexOf('末段') + 1, 0, doc.indexOf('末段') + 1);
		}
	}
	{
		const doc = '相同\n\n夹段\n\n相同\n\n尾句\n';
		const expected = '相同\n\n夹段\n\n尾句\n\n相同\n';
		const m = modelOf(doc);
		expectPlan('second occurrence only', m, m.blocks[2], 4, expected,
			doc.lastIndexOf('相同') + 1, 1, expected.lastIndexOf('相同') + 1);
		for (const gap of [-1, 2, 3, 5]) expectPlan('invalid or unchanged gap ' + gap, m, m.blocks[2], gap, null);
		const equal = modelOf('同文\n\n同文\n\n同文\n');
		expectPlan('three equal blocks remain byte-identical', equal, equal.blocks[1], 0, null);
	}
	{
		const long = '较长的中文😀 [链接](note.md)  ';
		const doc = '首行\n' + long + '\n末行\n\n另段\n';
		const m = modelOf(doc);
		const source = rangeAt(m.lines, doc.indexOf(long), 'middle line');
		expectPlan('line mode keeps surrogate pairs, links and hard break spaces', m, source, 0, long + '\n首行\n末行\n\n另段\n',
			doc.indexOf(long) + 2, 0, 2);
		assert.equal(source.siblings.length, 3, 'line siblings stop at the paragraph boundary');
		expectPlan('line cannot be moved into another paragraph', m, source, 4, null);
		const crossing = modelOf('正常行\n**跨行\n加粗**\n\n另段\n');
		assert(Object.values(crossing.lines).every((line) => !line?.movable || wwMovePlan(crossing, line, 0, -1, 0) === null),
			'line mode allows a move across an inline construct spanning several lines');
		checks += 1;
	}
	{
		const parts = [
			'甲段',
			'~~~js\n9. preserve as code\n  code  \n~~~',
			'> [!NOTE]\n> 保持引用内容',
			'| 名称 | 值 |\n| --- | --- |\n| 第一项 | 2 |',
			'![插图](assets/picture.png)',
			'![[资料|预览]]',
			'保留形如 [[资料|别称]] 的双链',
			'终段',
		];
		const doc = parts.join('\n\n');
		const m = modelOf(doc);
		for (let i = 1; i < parts.length - 1; i += 1) {
			const source = rangeAt(m.blocks, doc.indexOf(parts[i]), 'structured Markdown block ' + i);
			const sequence = parts.filter((_, index) => index !== i).concat(parts[i]);
			expectPlan('move structured block without changing its Markdown ' + i, m, source, parts.length, sequence.join('\n\n'));
		}
		const unclosed = modelOf('安全段\n\n~~~js\n围栏未闭合\n');
		expectPlan('unclosed fence cannot be moved', unclosed, unclosed.blocks[1], 0, null);
	}
	{
		const doc = '---\nname: 测试\n---\n\n甲段\n\n# 小节\n\n乙段\n\n[^注]: 脚注定义\n';
		const m = modelOf(doc);
		const heading = m.blocks.find((block) => block.start === doc.indexOf('# 小节'));
		const footnote = m.blocks.find((block) => block.start === doc.indexOf('[^注]:'));
		const end = rangeAt(m.blocks, doc.indexOf('乙段'), 'paragraph following heading');
		assert(heading && footnote, 'heading and footnote must be represented as whole regions');
		expectPlan('properties cannot move', m, m.blocks[0], 4, null);
		expectPlan('nothing can move before the properties', m, end, 0, null);
		expectPlan('a heading cannot move', m, heading, 4, null);
		expectPlan('a footnote definition cannot move', m, footnote, 1, null);
		expectPlan('the leading edge of a heading accepts a whole paragraph', m, end, m.blocks.indexOf(heading),
			'---\nname: 测试\n---\n\n甲段\n\n乙段\n\n# 小节\n\n[^注]: 脚注定义\n');
	}
	{
		const other = '1) Other first\n8) Other unnumbered\n\n~~~txt\n9. keep inside fence\n~~~\n\n';
		const meeting = '[ ] 例会\n   - [x] 校对\n   - [ ] 发纪要';
		const report = '[x] 周报\n   汇总周一数据  \n   - [ ] 补图\n   - [x] 排版';
		const handoff = '[ ] 交接';
		const make = (items) => other + items.map((item, index) => (index + 3) + '. ' + item).join('\n') + '\n';
		const doc = make([meeting, report, handoff]);
		const m = modelOf(doc);
		const source = rangeAt(m.items, doc.indexOf('4. [x] 周报'), 'ordered parent item');
		assert.equal(source.siblings.length, 3, 'parent siblings exclude nested tasks and the other list');
		expectPlan('carry an ordered task’s continuation and child tasks', m, source, 0, make([report, meeting, handoff]));
		const child = rangeAt(m.items, doc.indexOf('   - [x] 排版'), 'nested task item');
		assert.equal(child.siblings.length, 2, 'child siblings belong to one parent only');
		const reordered = '[x] 周报\n   汇总周一数据  \n   - [x] 排版\n   - [ ] 补图';
		expectPlan('move within one parent and preserve its task state', m, child, 0, make([meeting, reordered, handoff]));
		expectPlan('nested item has no target in the next parent', m, child, 3, null);
	}
	{
		const doc = '9) 甲\n10) 乙\n11) 丙\n\n结尾';
		const m = modelOf(doc);
		const first = rangeAt(m.items, 0, 'first item of the parenthesized list');
		expectPlan('preserve the list start and suffix across a marker width change', m, first, 3, '9) 乙\n10) 丙\n11) 甲\n\n结尾');
		const safe = modelOf('- 左\n- 右\n\n# 分隔\n\n之后');
		expectPlan('move an entire list across a heading', safe, safe.blocks[0], 3, '# 分隔\n\n之后\n\n- 左\n- 右');
		const merge = modelOf('- 左\n- 右\n\n间隔\n\n- 前\n- 后');
		expectPlan('whole-list move cannot merge adjacent lists', merge, merge.blocks[0], 2, null);
	}
	return checks;
}

const moveDocPath = '/tmp/fuzz-move.md';
const moveOtherPath = '/tmp/fuzz-move-other.md';
const moveTrace = [];
const moveStats = {};
let expectedMoveDisk;
let verifiedMoveWrites = 0;
const noteMoveAction = (name, detail = '') => {
	moveStats[name] = (moveStats[name] ?? 0) + 1;
	moveTrace.push(detail ? name + ' ' + detail : name);
};
const moveUnits = () => [...rootEl.querySelectorAll('.dr-ww [data-ww-unit]')].filter((el) =>
	el.tagName !== 'TEXTAREA' || !el.parentElement?.closest('[data-ww-unit]'));
const ownText = (unit) => {
	if (unit.tagName === 'TEXTAREA') return unit.value;
	if (unit.tagName !== 'LI') return unit.querySelector('textarea')?.value ?? unit.textContent;
	const rows = [...unit.children].filter((el) => el.matches('.dr-ww-line, .dr-ww-item-row'));
	return rows.map((row) => row.querySelector('textarea')?.value ?? row.textContent).join('\n');
};
const findMoveUnit = (marker) => {
	const matches = moveUnits().filter((unit) => ownText(unit).includes(marker));
	assert.equal(matches.length, 1, 'expected one visible edit unit for ' + marker + ', saw ' + matches.length);
	return matches[0];
};
const settleMove = async () => { await act(async () => { await sleep(12); }); };
const moveClick = async (el) => {
	assert(el, 'expected an interactive element');
	await act(async () => { el.click(); });
};
const enterMoveEditor = async () => {
	assert(btnByTitle('panel.editDocument'), 'the test note did not open in reading mode');
	await moveClick(btnByTitle('panel.editDocument'));
	await settleMove();
	assert(rootEl.querySelector('.dr-ww'), 'the WYSIWYG editor did not mount');
};
const startMoveTrial = async (doc) => {
	await act(async () => { root.render(React.createElement('div')); });
	localStorage.removeItem('dsh-doc-reader:session');
	for (const key of Object.keys(localStorage)) if (key.startsWith('dsh-doc-reader:draft:')) localStorage.removeItem(key);
	files.set(moveDocPath, { status: 200, body: doc });
	files.set(moveOtherPath, { status: 200, body: '用于切换的文件' });
	expectedMoveDisk = doc;
	verifiedMoveWrites = 0;
	moveSaves.length = 0;
	moveUnexpectedWrites.length = 0;
	await act(async () => { root.render(React.createElement(Panel)); });
	await typeIntoPath(moveDocPath);
	await enterMoveEditor();
};
const moveCheckDisk = async (expected) => {
	const previous = expectedMoveDisk;
	const before = moveSaves.length;
	assert.equal(before, verifiedMoveWrites, 'the draft issued a write outside of an explicit save');
	assert.equal(files.get(moveDocPath).body, previous, 'the file changed while editing its draft');
	const save = btnByTitle('panel.save');
	assert(save, 'the editor lost its save button');
	assert.equal(save.disabled, expected === previous, 'the dirty flag diverged from the oracle');
	await moveClick(save);
	assert.equal(moveSaves.length, before + Number(expected !== previous), 'save did not write exactly once per changed draft');
	if (expected !== previous) {
		assert.deepEqual(moveSaves.at(-1), { path: moveDocPath, baseContent: previous, content: expected },
			'actual /save request differs from the expected full Markdown');
	}
	assert.equal(files.get(moveDocPath).body, expected, 'reopened file contents differ from the expected bytes');
	assert.deepEqual(moveUnexpectedWrites, [], 'moving Markdown issued an unexpected file or attachment operation');
	expectedMoveDisk = expected;
	verifiedMoveWrites = moveSaves.length;
};
const moveUndoRedo = async (redo) => {
	const target = document.activeElement?.matches('.dr-ww-edit') ? document.activeElement : window;
	await act(async () => {
		target.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'z', metaKey: true, shiftKey: redo, bubbles: true, cancelable: true }));
	});
	await settleMove();
};
const moveSetValue = Object.getOwnPropertyDescriptor(dom.window.HTMLTextAreaElement.prototype, 'value').set;
const typeAtMoveCaret = async (area, text) => {
	const from = area.selectionStart;
	const to = area.selectionEnd;
	await act(async () => {
		moveSetValue.call(area, area.value.slice(0, from) + text + area.value.slice(to));
		area.setSelectionRange(from + text.length, from + text.length);
		area.dispatchEvent(new dom.window.InputEvent('input', { bubbles: true, inputType: 'insertText', data: text }));
	});
};
const moveButton = (id) => rootEl.querySelector('[data-ww-move="' + id + '"]');
async function moveWithMenu(row, direction, mode, shouldMove = true) {
	const openMenu = async () => {
		await act(async () => { row.dispatchEvent(new dom.window.MouseEvent('pointermove', { bubbles: true, buttons: 0 })); });
		const grip = rootEl.querySelector('button[data-ww-grip]');
		assert.equal(grip?.getAttribute('data-ww-grip'), row.getAttribute('data-ww-unit'), 'grip does not address the requested unit');
		if (!moveButton('up') && !moveButton('down')) await moveClick(grip);
	};
	await openMenu();
	if (mode) {
		const option = moveButton(mode);
		assert(option, 'move menu is missing the ' + mode + ' option');
		await moveClick(option);
		if (!moveButton('up') && !moveButton('down')) await openMenu();
	}
	const action = moveButton(direction);
	if (shouldMove) assert(action && !action.disabled, 'expected an enabled ' + direction + ' action in ' + (mode ?? 'item') + ' mode');
	if (action) await moveClick(action);
	if (!shouldMove && rootEl.querySelector('[data-ww-move]')) {
		await act(async () => { window.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
	}
	await settleMove();
}

// The oracle serializes fixture parts at their new positions. It does not split
// the editor's document or use offsets returned by the move implementation.
function moveFixture(random) {
	const paragraph = (name, lines) => ({
		kind: 'paragraph', id: name, lines: lines.map((text, i) => {
			const marker = name + '行' + (i + 1);
			return { marker, text: marker + ' ' + text };
		}),
	});
	const blocks = [
		paragraph('甲段', ['有中文和表情🙂', '有 [链接](note.md)  ', '有硬换行']),
		paragraph('乙段', ['多行可以重排', '有 **粗体**']),
		{ kind: 'quote', marker: '引用块甲', text: '> [!NOTE]\n> 引用块甲 [[资料|别称]]' },
		paragraph('丙段', ['这行可追加短句', '末尾仍留两格  ']),
		{ kind: 'list', items: ['周报', '例会', '交接'].map((name, i) => ({
			marker: name + '父项', checked: i === 1,
			children: [name + '子项甲', name + '子项乙'].map((marker, j) => ({ marker, checked: j === i % 2 })),
		})) },
	];
	return {
		blocks, separators: Array.from({ length: blocks.length - 1 }, () => random() < 0.5 ? '\n\n' : '\n\n\n'),
		tail: ['', '\n', '\n\n'][Math.floor(random() * 3)], eol: random() < 0.5 ? '\n' : '\r\n',
	};
}
const moveSerialize = (fixture, blocks) => {
	const taskBox = (item) => item.checked ? '[x] ' : '[ ] ';
	const blockText = (block) => {
		if (block.kind === 'paragraph') return block.lines.map((line) => line.text).join('\n');
		if (block.kind !== 'list') return block.text;
		return block.items.map((item, i) => [
			(i + 3) + '. ' + taskBox(item) + item.marker,
			...item.children.map((child) => '   - ' + taskBox(child) + child.marker),
		].join('\n')).join('\n');
	};
	return blocks.map((block, i) => blockText(block) + (fixture.separators[i] ?? fixture.tail)).join('').replace(/\n/g, fixture.eol);
};
async function checkRepeatedText() {
	const doc = '相同\n\n夹段\n\n相同\n\n尾句\n';
	const moved = '相同\n\n夹段\n\n尾句\n\n相同\n';
	const typed = '相同\n\n夹段\n\n尾句\n\n相改同\n';
	await startMoveTrial(doc);
	const source = moveUnits()[2];
	assert.equal(ownText(source).trim(), '相同');
	await moveClick(source);
	await settleMove();
	const active = rootEl.querySelector('.dr-ww-edit');
	active.focus();
	active.setSelectionRange(1, 1);
	await moveWithMenu(moveUnits()[2], 'down', 'block');
	const landed = document.activeElement;
	assert.equal(landed, moveUnits()[3].querySelector('.dr-ww-edit'), 'the caret landed in the wrong duplicate');
	assert.equal(landed.selectionStart, 1, 'the caret lost its relative offset');
	await typeAtMoveCaret(landed, '改');
	await moveCheckDisk(typed);
	await moveUndoRedo(false);
	await moveCheckDisk(moved);
	await moveUndoRedo(false);
	await moveCheckDisk(doc);
	await moveUndoRedo(true);
	await moveCheckDisk(moved);
	await moveUndoRedo(true);
	await moveCheckDisk(typed);
}
async function runMoveSequence(fixture, random) {
	const pickMove = (array) => array[Math.floor(random() * array.length)];
	let blocks = fixture.blocks;
	const past = [];
	const future = [];
	let canType = true;
	let inputCount = 0;
	const documentText = () => moveSerialize(fixture, blocks);
	const checkpoint = async () => {
		noteMoveAction('save');
		await moveCheckDisk(documentText());
	};
	const remember = (next, input = false) => {
		past.push(blocks);
		blocks = next;
		future.length = 0;
		canType = !input;
	};
	const history = async (redo) => {
		const from = redo ? future : past;
		const changed = from.length > 0;
		noteMoveAction(redo ? 'redo' : 'undo');
		await moveUndoRedo(redo);
		if (changed) {
			(redo ? past : future).push(blocks);
			blocks = from.pop();
			canType = true;
		}
	};
	const changeInput = async () => {
		const next = structuredClone(blocks);
		const paragraph = pickMove(next.filter((block) => block.kind === 'paragraph'));
		const line = pickMove(paragraph.lines);
		const suffix = ' 编辑' + (inputCount += 1) + '😀';
		const offset = line.text.trimEnd().length;
		noteMoveAction('input', line.marker + ' ' + suffix.trim());
		await moveClick(findMoveUnit(line.marker));
		await settleMove();
		const area = rootEl.querySelector('.dr-ww-edit');
		assert.equal(area?.value, line.text, 'the wrong source line was activated for input');
		area.focus();
		area.setSelectionRange(offset, offset);
		await typeAtMoveCaret(area, suffix);
		line.text = line.text.slice(0, offset) + suffix + line.text.slice(offset);
		remember(next, true);
	};
	const swap = async (action) => {
		const next = structuredClone(blocks);
		let members, markerAt, mode;
		if (action === 'block' || action === 'whole-list') {
			members = next;
			markerAt = (block) => {
				if (block.kind === 'paragraph') return pickMove(block.lines).marker;
				return block.kind === 'list' ? block.items[0].marker : block.marker;
			};
		} else if (action === 'line' || action === 'invalid') {
			members = pickMove(next.filter((block) => block.kind === 'paragraph')).lines;
			markerAt = (line) => line.marker;
			mode = 'line';
		} else {
			const list = next.find((block) => block.kind === 'list');
			members = action === 'parent' ? list.items : pickMove(list.items).children;
			markerAt = (item) => item.marker;
		}
		const indices = members.map((_, i) => i).filter((i) => {
			if (action === 'block') return members[i].kind !== 'list';
			if (action === 'whole-list') return members[i].kind === 'list';
			return true;
		});
		const from = action === 'invalid' ? 0 : pickMove(indices);
		const direction = action === 'invalid' || from === members.length - 1 || (from !== 0 && random() < 0.5) ? 'up' : 'down';
		const marker = markerAt(members[from]);
		if (action === 'block' && members[from].kind === 'paragraph') mode = 'block';
		if (action === 'whole-list') mode = 'list';
		noteMoveAction(action, marker + ' ' + direction);
		await moveWithMenu(findMoveUnit(marker), direction, mode, action !== 'invalid');
		if (action === 'invalid') return;
		const to = from + (direction === 'up' ? -1 : 1);
		[members[from], members[to]] = [members[to], members[from]];
		remember(next);
	};

	// No saves or artificial timeouts between the edits and move. The three
	// gestures must each get their own undo entry even inside the typing window.
	await changeInput();
	await swap('block');
	await changeInput();
	await checkpoint();
	for (let i = 0; i < 3; i += 1) { await history(false); await checkpoint(); }
	for (let i = 0; i < 3; i += 1) { await history(true); await checkpoint(); }

	for (const action of ['line', 'parent', 'child', 'whole-list', 'invalid']) { await swap(action); await checkpoint(); }
	// The rejected move must also leave the history alone.
	await history(false);
	await checkpoint();
	await history(true);
	await checkpoint();
	for (let step = 0; step < 8; step += 1) {
		const choices = ['block', 'line', 'parent', 'child', 'whole-list', 'undo', 'redo', 'save', 'invalid'];
		if (canType) choices.push('input');
		const action = pickMove(choices);
		if (action === 'undo' || action === 'redo') await history(action === 'redo');
		else if (action === 'input') await changeInput();
		else if (action !== 'save') await swap(action);
		await checkpoint();
	}
	noteMoveAction('reopen');
	await typeIntoPath(moveOtherPath);
	await typeIntoPath(moveDocPath);
	await enterMoveEditor();
	await moveCheckDisk(documentText());
	// Check the reopened view's order, not just the saved fixture in memory.
	const markers = blocks.flatMap((block) => {
		if (block.kind === 'paragraph') return block.lines.map((line) => line.marker);
		if (block.kind === 'list') return block.items.flatMap((item) => [item.marker, ...item.children.map((child) => child.marker)]);
		return [block.marker];
	});
	const positions = markers.map((marker) => Number(findMoveUnit(marker).getAttribute('data-ww-unit')));
	assert(positions.every((position, i) => i === 0 || position > positions[i - 1]), 'reopened edit units are out of order');
}

if (moveMode) {
	// This generator has an exact 32-bit update. The original generator and its
	// historical seeds below keep their original behavior.
	let randomState = SEED;
	const random = () => {
		randomState = (Math.imul(randomState, 1664525) + 1013904223) >>> 0;
		return randomState / 0x100000000;
	};
	let original;
	let stage = 'pure move checks';
	try {
		await startMoveTrial('测试解析器\n\n后续段落\n');
		assert(moveMarkdownIt, 'expected the reader to install its real Markdown renderer');
		const count = checkMovePlans(moveMarkdownIt);
		console.log('MOVE PLANS PASS (' + count + ' checks)');
		stage = 'duplicate text and caret';
		await checkRepeatedText();
		console.log('MOVE DUPLICATE PASS (caret, input, undo and redo)');
		for (let iter = 0; iter < ITERS; iter += 1) {
			stage = 'iteration ' + iter;
			moveTrace.length = 0;
			const fixture = moveFixture(random);
			original = moveSerialize(fixture, fixture.blocks);
			await startMoveTrial(original);
			await runMoveSequence(fixture, random);
		}
		assert.deepEqual(browserErrors, [], 'uncaught errors during move trials');
		console.log('MOVE FUZZ PASS (' + ITERS + ' iterations, seed ' + SEED + ') ' + JSON.stringify(moveStats));
	} catch (error) {
		console.error('MOVE FAILED (' + stage + ', seed ' + SEED + ')');
		console.error('Original Markdown: ' + JSON.stringify(original));
		console.error('Actions: ' + moveTrace.join(' -> '));
		console.error('Last save: ' + JSON.stringify(moveSaves.at(-1)));
		console.error(error);
		process.exitCode = 1;
	} finally {
		await act(async () => { root.unmount(); });
		dom.window.close();
	}
	process.exit(process.exitCode ?? 0);
}

// ---- doc generator: paragraphs, headings, quotes, tight / loose / nested lists, blank lines ----
const genDoc = () => {
	const item = () => {
		const core = pick(['1.', '2.', '3.', '4.', '5.']);
		return core + pick([' 8', ' x', ' y z', ' w']);
	};
	const para = () => pick(['alpha beta', 'gamma', 'delta epsilon zeta', 'a **bold** word', 'see [link](other.md) here']);
	const lines = [];
	const n = 3 + Math.floor(rng() * 5);
	for (let i = 0; i < n; i++) {
		const kind = pick(['p', 'p', 'h', 'q', 'ol', 'ol', 'ul']);
		if (kind === 'p') lines.push(para());
		else if (kind === 'h') lines.push(pick(['#', '##', '###']) + ' heading ' + (i + 1));
		else if (kind === 'q') lines.push('> quoted ' + (i + 1));
		else if (kind === 'ol') {
			lines.push(item());
			if (rng() < 0.35) lines.push('    ' + item());
			if (rng() < 0.3) lines.push('');
			lines.push(item());
		} else {
			lines.push('- bullet ' + (i + 1));
			if (rng() < 0.35) lines.push('    - nested ' + (i + 1));
		}
		if (rng() < 0.7) lines.push('');
	}
	return lines.join('\n') + '\n';
};

// glued-marker detector: a marker, then spaces, then ANOTHER marker with content
const GLUE_RE = /^[ \t]*(?:[-*+]|\d{1,9}[.)])[ \t]+(?:[-*+]|\d{1,9}[.)])[ \t]+\S/;
/** a line without its block markers (list marker, `>`, `#`) and inline format markers */
const content = (line) => {
	let s = line;
	for (let k = 0; k < 6; k++) {
		const next = s.replace(/[*`~=]/g, '').replace(/粗体/g, '').replace(/^[ \t]*(?:[-*+]|\d{1,9}[.)])[ \t]?/, '').replace(/^[ \t]*>+[ \t]?/, '').replace(/^[ \t]*#+[ \t]?/, ''); // format markers go first: ⌘B inside an item's indent must not hide the item marker
		if (next === s) break;
		s = next;
	}
	return s.trim();
};
const multiset = (doc) => doc.split('\n').map(content).filter((c) => c !== '').sort();
const minusOne = (bag, item) => { const at = bag.indexOf(item); return at < 0 ? null : bag.slice(0, at).concat(bag.slice(at + 1)); };
const plusOne = (bag, item) => bag.concat([item]).sort();
const same = (a, b) => a !== null && b !== null && a.length === b.length && a.every((x, i) => x === b[i]);

const KEYS = [
	{ name: 'delete-line', key: 'k', opts: { metaKey: true, shiftKey: true }, delta: 'delete' },
	{ name: 'move-up', key: 'ArrowUp', opts: { altKey: true }, delta: 'keep' },
	{ name: 'move-down', key: 'ArrowDown', opts: { altKey: true }, delta: 'keep' },
	{ name: 'duplicate-line', key: 'd', opts: { metaKey: true, shiftKey: true }, delta: 'duplicate' },
	{ name: 'heading-2', key: '2', opts: { metaKey: true }, delta: 'keep' },
	{ name: 'unheading', key: '0', opts: { metaKey: true }, delta: 'keep' },
	{ name: 'quote-toggle', key: '.', opts: { metaKey: true, shiftKey: true }, delta: 'keep' },
	{ name: 'bold', key: 'b', opts: { metaKey: true }, delta: 'keep', select: true },
	{ name: 'italic', key: 'i', opts: { metaKey: true }, delta: 'keep', select: true },
];

assert(Number.isSafeInteger(ITERS) && ITERS > 0, 'expected a positive iteration count');
assert(Number.isSafeInteger(SEED) && SEED >= 0 && SEED <= 0xffffffff, 'invalid random seed');
let found = 0;
let exercised = 0;
const report = (iter, DOC, trace, why, extra) => {
	found += 1;
	console.log(`\n=== HIT #${found} (iter ${iter}) ===\nDOC:\n${DOC.split('\n').map((l, i) => `${String(i + 1).padStart(2)}|${l.replace(/ /g, '·')}`).join('\n')}\nTRACE: ${trace.join(' -> ')}\nWHY: ${why}\n${extra ?? ''}`);
};

for (let iter = 0; iter < ITERS && found < 6; iter++) {
	const DOC = genDoc();
	if (DOC.split('\n').some((l) => GLUE_RE.test(l))) continue; // start clean only
	await act(async () => { root.render(React.createElement('div')); });
	localStorage.removeItem('dsh-doc-reader:session');
	for (const k of Object.keys(localStorage)) if (k.startsWith('dsh-doc-reader:draft:')) localStorage.removeItem(k);
	files.set('/tmp/fuzz90.md', { status: 200, body: DOC });
	await act(async () => { root.render(React.createElement(Panel, { key: `f${iter}` })); });
	await typeIntoPath('/tmp/fuzz90.md');
	await act(async () => { await sleep(50); });
	await act(async () => { btnByTitle('panel.editDocument').dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
	await act(async () => { await sleep(20); });
	const save = async () => {
		saveBody = null;
		await act(async () => { btnByTitle('panel.save').dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
		await act(async () => { await sleep(15); });
		if (saveBody !== null) assert(btnByTitle('panel.save')?.disabled, 'success was not acknowledged');
		return saveBody;
	};
	const undo = async (redo) => { await act(async () => { window.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: redo ? 'z' : 'z', shiftKey: !!redo, metaKey: true, bubbles: true, cancelable: true })); }); await act(async () => { await sleep(15); }); };
	const trace = [];
	let prev = DOC;
	const steps = 3 + Math.floor(rng() * 4);
	for (let s = 0; s < steps; s++) {
		// sometimes click a blank gap row instead of a unit
		const blanks = [...rootEl.querySelectorAll('.dr-ww-blank')];
		const clickBlank = blanks.length > 0 && rng() < 0.15;
		const target = clickBlank ? pick(blanks) : pick([...rootEl.querySelectorAll('li[data-ww-unit], [data-ww-unit].dr-ww-block, [data-ww-unit].dr-ww-row')]);
		if (!target) {
			assert(rootEl.querySelector('article.dr-ww'), 'the editor is missing');
			break;
		}
		await act(async () => { target.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
		await act(async () => { await sleep(15); });
		const ta = rootEl.querySelector('.dr-ww-edit');
		if (!ta) { report(iter, DOC, trace, 'no editor after clicking a unit', `target=${target.className}`); break; }
		exercised++;
		const k = pick(KEYS);
		const mid = Math.floor(ta.value.length / 2);
		const pos = pick([0, mid, ta.value.length]);
		const lineAt = (off) => ta.value.slice(0, off).split('\n').length - 1; // the caret's line, for a whole-block editor
		const a0 = k.select ? Math.min(pos, mid) : pos;
		const b0 = k.select ? Math.min(ta.value.length, Math.max(pos, mid + 1, a0 + 1)) : pos; // a format always gets a real selection
		await act(async () => { ta.setSelectionRange(a0, b0); ta.focus(); });
		// on a CONTINUATION line of a multi-line item only ⌘⇧K acts (moving / copying the item is done from its marker line)
		const onContinuation = Number(ta.closest('[data-ww-line]')?.getAttribute('data-ww-line') ?? 0) > 0;
		const delta = onContinuation && k.delta !== 'keep' && k.name !== 'delete-line' ? 'keep' : k.delta;
		const unitBefore = content(ta.value.split('\n')[lineAt(pos)] ?? ''); // the caret's line, read now: the gesture updates this very textarea
		const caretLineBefore = content(ta.value.split('\n')[lineAt(a0)] ?? '');
		trace.push(`u=${target.getAttribute('data-ww-unit')}${clickBlank ? '' : ''} v=${JSON.stringify(ta.value.slice(0, 14))} ${k.name}`);
		await act(async () => { ta.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: k.key, bubbles: true, cancelable: true, ...k.opts })); });
		await act(async () => { await sleep(15); });
		// a no-op gesture leaves the draft equal to the last save: the Save button is disabled then
		const dirty = btnByTitle('panel.save') && !btnByTitle('panel.save').disabled;
		const saved = dirty ? await save() : prev;
		if (saved == null) { report(iter, DOC, trace, 'save did not post'); break; }
		// (1) no glued markers
		const bad = saved.split('\n').filter((l) => GLUE_RE.test(l));
		if (bad.length > 0) { report(iter, DOC, trace, 'glued markers', `GLUED: ${JSON.stringify(bad)}\nSAVED:\n${saved}`); break; }
		// (2) the content multiset changes exactly as the gesture says
		const before = multiset(prev);
		const after = multiset(saved);
		const unit = caretLineBefore;
		const virtual = clickBlank || unit === '';
		const count = (bag, x) => bag.filter((y) => y === x).length;
		const diff = (x, y) => x.filter((v) => count(x, v) > count(y, v)); // what x has beyond y
		const added = diff(after, before);
		const removed = diff(before, after);
		let why = '';
		if (delta === 'keep' && !same(after, before)) why = 'content multiset keep violated';
		else if (delta === 'duplicate' && !virtual && (added.length === 0 || added.some((v) => count(after, v) > 2 * count(before, v)) || count(after, unit) < count(before, unit) + 1)) why = 'content multiset duplicate violated'; // the line — or, on a multi-line item, the item with its lines: only known lines, at least one more of the active line (the item's other lines may read the same)
		else if (delta === 'delete' && !virtual && (added.length > 0 || count(after, unit) >= count(before, unit))) why = 'content multiset delete violated'; // the line — or, on a multi-line item, the item with its lines
		if (why) {
			report(iter, DOC, trace, why, 'added: ' + JSON.stringify(added) + '\nremoved: ' + JSON.stringify(removed) + (delta === 'duplicate' && !virtual ? '\nexpected one more of: ' + JSON.stringify(unit) : '') + '\nPREV:\n' + prev + '\nSAVED:\n' + saved);
			break;
		}
		// (3) one ⌘Z restores the previous draft, one ⌘⇧Z brings the gesture back
		if (saved !== prev) {
			await undo(false);
			const undone = await save();
			if (undone !== prev) { report(iter, DOC, trace, '⌘Z did not restore the previous draft', `PREV:\n${prev}\nUNDONE:\n${undone}`); break; }
			await undo(true);
			const redone = await save();
			if (redone !== saved) { report(iter, DOC, trace, '⌘⇧Z did not bring the gesture back', `SAVED:\n${saved}\nREDONE:\n${redone}`); break; }
		}
		prev = saved;
	}
}
assert.deepEqual(browserErrors, [], 'uncaught errors during gestures');
assert(exercised > 0, 'no editor actions ran');
console.log('Gestures exercised:', exercised, 'seed:', SEED);
console.log(found === 0 ? `\nFUZZ CLEAN (${ITERS} iterations)` : `\nFUZZ FOUND ${found}`);
process.exit(found ? 1 : 0);
