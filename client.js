// Client half of the DSH doc-reader plugin (v2).
// Registers the "doc-reader" main panel and its sidebar entry; renders local
// PDF / DOCX / Markdown / text / image files fetched from the Host routes.
//
// v2 adds (see docs/对照分析.md):
// - PDF continuous scroll + lazy page rendering + text-layer search + fit-width
// - DOCX full render options + page synthesis + style.zoom + page controls
// - Markdown: breaks, slug TOC, external-link guard, intra-doc links
// - MD/text in-document search with n/m navigation
// - Image: 100% reset / fit-width / rotation-aware fit / stage sizing
// - Structured per-kind position restore, rename, reveal, settings overlay
window.__ModuleLoader__.load({
	id: 'dsh-document-reader',
	factory(require) {
		const React = require('react');
		const { useState, useEffect, useLayoutEffect, useRef, useCallback, useMemo, useContext } = React;
		const h = React.createElement;
		// Bump on every client release. Shown in ⚙ settings, set as data-attr on the
		// panel root and logged at load — a stale cached bundle (the webview can serve
		// an old client.js across refreshes) is then distinguishable from a code bug
		// in one glance instead of a blind debugging round.
		// v2.0.0: from here on one number serves everywhere — npm, the GitHub tag and Release, and the
		// version this settings title shows. Earlier builds numbered the client apart from the package
		// (1.0.131 against 1.0.13); 2.0.0 is the first public release since 1.0.3.
		const CLIENT_VERSION = '2.2.0';
		// v1.0.131: the project's repository — the settings footer (the ⚙ card's and the standard settings page's) links here;
		// its repository link shows the GitHub mark (Primer Octicons `mark-github-16`, MIT) and the name, not the address
		const REPO_URL = 'https://github.com/wangjianghu/dsh-document-reader';
		const GITHUB_MARK = 'M8 0c4.42 0 8 3.58 8 8a8.013 8.013 0 0 1-5.45 7.59c-.4.08-.55-.17-.55-.38 0-.27.01-1.13.01-2.2 0-.75-.25-1.23-.54-1.48 1.78-.2 3.65-.88 3.65-3.95 0-.88-.31-1.59-.82-2.15.08-.2.36-1.02-.08-2.12 0 0-.67-.22-2.2.82-.64-.18-1.32-.27-2-.27-.68 0-1.36.09-2 .27-1.53-1.03-2.2-.82-2.2-.82-.44 1.1-.16 1.92-.08 2.12-.51.56-.82 1.28-.82 2.15 0 3.06 1.86 3.75 3.64 3.95-.23.2-.44.55-.51 1.07-.46.21-1.61.55-2.33-.66-.15-.24-.6-.83-1.23-.82-.67.01-.27.38.01.53.34.19.73.9.82 1.13.16.45.68 1.31 2.69.94 0 .67.01 1.3.01 1.49 0 .21-.15.45-.55.38A7.995 7.995 0 0 1 0 8c0-4.42 3.58-8 8-8Z';
		try { console.info(`[doc-reader] client v${CLIENT_VERSION}`); } catch { /* console unavailable */ }

		const ROUTE = '/doc-reader/dsh-document-reader';
		const FILE_URL = (path) => `${ROUTE}/file/${encodeURIComponent(path)}`;
		const LIST_URL = (dir) => `${ROUTE}/list${dir ? `?path=${encodeURIComponent(dir)}` : ''}`;
		const RENAME_URL = `${ROUTE}/rename`;
		const REVEAL_URL = (path) => `${ROUTE}/reveal?path=${encodeURIComponent(path)}`;
		const CREATE_URL = `${ROUTE}/create`;
		const DELETE_URL = `${ROUTE}/delete`;
		const UPLOAD_URL = `${ROUTE}/upload`;
		const MOVE_URL = `${ROUTE}/move`;
			const ACTIVE_URL = `${ROUTE}/active`;
			const SAVE_URL = `${ROUTE}/save`; // v1.0.97: the daily template writes the new note through the ordinary save
		const CONFIG_URL = `${ROUTE}/config`;
		const TRANSLATE_URL = `${ROUTE}/translate`;
	const AI_URL = `${ROUTE}/ai`;
	const NOTES_SAVE_URL = `${ROUTE}/notes/save`;
	const AI_BEFORE_CHARS = 800; // text right before the selection, handed to the model as context
		const EVENTS_URL = (path) => `${ROUTE}/events${path ? `?path=${encodeURIComponent(path)}` : ''}`;

		const MD_EXT = ['md', 'markdown'];
		const TXT_EXT = ['txt', 'log', 'json', 'yaml', 'yml', 'csv', 'tsv', 'xml', 'ini', 'conf', 'toml'];
		const IMG_EXT = ['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'bmp', 'ico', 'avif', 'jfif'];
		const OFFICE_EXT = ['pptx', 'xlsx', 'ppt', 'xls', 'doc'];
		const kindOf = (path) => {
			const name = path.slice(path.lastIndexOf('/') + 1);
			const dot = name.lastIndexOf('.');
			if (dot <= 0) return null; // no extension, or a dotfile like ".md" (Host extname treats those as extensionless)
			const ext = name.slice(dot + 1).toLowerCase();
			if (MD_EXT.includes(ext)) return 'markdown';
			if (TXT_EXT.includes(ext)) return 'text';
			if (IMG_EXT.includes(ext)) return 'image';
			if (OFFICE_EXT.includes(ext)) return 'office';
			if (ext === 'pdf') return 'pdf';
			if (ext === 'docx') return 'docx';
			if (ext === 'epub') return 'epub';
			if (ext === 'html' || ext === 'htm') return 'html';
			return null;
		};

		// ---------- persistence ----------
		const LS = {
			recent: 'dsh-doc-reader:recent',
			settings: 'dsh-doc-reader:settings',
			legacyEndpoint: 'dsh-doc-reader:legacy-translate-endpoint', // v1.0.89: a translation endpoint an older build kept in the settings, waiting for its one-time hand-over
			session: 'dsh-doc-reader:session',
			pos: (path) => `dsh-doc-reader:pos:${path}`,
			draft: (path) => `dsh-doc-reader:draft:${path}`,
			lastBrowse: 'dsh-doc-reader:last-browse',
			notesRoot: 'dsh-doc-reader:notes-root',
			notesExpanded: 'dsh-doc-reader:notes-expanded',
		};
		function readJson(key, fallback) {
			try { return JSON.parse(localStorage.getItem(key)) ?? fallback; } catch { return fallback; }
		}
		function writeJson(key, value) {
			try { localStorage.setItem(key, JSON.stringify(value)); return true; } catch { return false; } // full (quota): the caller may say so (v1.0.104)
		}
		const clampLh = (v) => (typeof v === 'number' && v >= 1.2 && v <= 2.4 ? v : 1.7);
		const DEFAULT_SETTINGS = { fontSize: 15, lineHeight: 1.7, recentLimit: 20, pdfTextLayer: true, docxBreakPages: true, mdWysiwyg: true, readableWidth: true, showLineNumbers: false, linkPreview: true, editKeys: {}, math: true, autosave: false, dailyDir: '', templateDir: '', dailyTemplate: '', mdListBullets: null, mdListOrdered: null, lang: 'auto', translateTarget: 'zh-Hans', translateEngine: 'bing', translateProvider: '', translateModel: '', aiModel: '', rightTabAll: false, showChars: true, sideSpacing: 20 }; // rightTabAll (v1.0.89): the right-sidebar tab claims every document format; mdWysiwyg + readableWidth (v1.0.90): the WYSIWYG editor and readable line length are on by default; showChars + sideSpacing (v1.0.121): the count shows the characters, the text keeps 20 px from the panel's left and right edges
		/** v1.0.89: park (once) a translation endpoint an older build kept in the client settings. */
		function parkLegacyEndpoint(value) {
			try { if (localStorage.getItem(LS.legacyEndpoint) === null) localStorage.setItem(LS.legacyEndpoint, JSON.stringify(value)); } catch { /* storage off */ }
		}
		/** v1.0.89: hand a parked endpoint over to the Host config — once. The parked value is
		 * taken (its key dropped) BEFORE anything is sent, so the hand-over cannot repeat.
		 * Resolves to undefined when there is nothing to hand over, { ok: true } when the
		 * Host took it or already had one, else { ok: false, value, reason } of the refusal
		 * (reason: the Host's message, or 'unreachable' / 'network'); `keepOnRefusal` parks
		 * the value again so a settings form can still show it, and a later open retries. */
		async function handOverLegacyEndpoint({ keepOnRefusal = false } = {}) {
			const legacy = readJson(LS.legacyEndpoint, null);
			if (legacy === null) return undefined;
			try { localStorage.removeItem(LS.legacyEndpoint); } catch { /* storage off */ }
			if (typeof legacy !== 'string' || !legacy.trim()) return undefined;
			const value = legacy.trim();
			const refused = (reason) => { if (keepOnRefusal) parkLegacyEndpoint(value); return { ok: false, value, reason }; };
			let current = null;
			try {
				const res = await fetch(CONFIG_URL);
				current = res.ok ? await res.json().catch(() => null) : null;
			} catch { current = null; }
			if (!current || typeof current !== 'object') return refused('unreachable');
			if (current.translateGoogleEndpoint) return { ok: true, already: true }; // the Host already has one: it wins
			try {
				const res = await fetch(CONFIG_URL, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ translateGoogleEndpoint: value }) });
				if (res.ok) return { ok: true };
				const detail = await res.json().catch(() => ({}));
				return refused(typeof detail?.error === 'string' && detail.error ? detail.error : `HTTP ${res.status}`);
			} catch { return refused('network'); }
		}
		const getSettings = () => {
			const stored = readJson(LS.settings, {});
			const raw = { ...DEFAULT_SETTINGS, ...stored };
			// v1.0.89: the translation endpoint moved to the Host config. A value an older build
			// left in the settings is PARKED under its own key for the one-time hand-over
			// (handOverLegacyEndpoint) and dropped from the settings for good — it must never
			// travel in a settings object again: every "Save" wrote it back, and the hand-over
			// then ran again and could undo a later clearing (review finding).
			if (stored && typeof stored === 'object' && Object.prototype.hasOwnProperty.call(stored, 'translateGoogleEndpoint')) {
				const legacy = stored.translateGoogleEndpoint;
				const { translateGoogleEndpoint: _dropped, ...rest } = stored;
				writeJson(LS.settings, rest);
				if (typeof legacy === 'string' && legacy.trim()) parkLegacyEndpoint(legacy.trim());
			}
			delete raw.translateGoogleEndpoint;
			// v1.0.46: a corrupt stored fontSize/lineHeight (0, NaN, huge) made
			// text invisible in preview while images (intrinsic size) stayed —
			// sanitize at the source so every consumer is safe
			if (!(raw.fontSize >= 9 && raw.fontSize <= 32)) raw.fontSize = DEFAULT_SETTINGS.fontSize;
			if (!(raw.lineHeight >= 1.2 && raw.lineHeight <= 2.4)) raw.lineHeight = DEFAULT_SETTINGS.lineHeight;
		raw.mdWysiwyg = raw.mdWysiwyg !== false; raw.readableWidth = raw.readableWidth !== false; // v1.0.90: booleans only
					raw.linkPreview = raw.linkPreview !== false; // v1.0.107: the hover preview is on unless switched off
raw.math = raw.math !== false; // v1.0.110: formulas are rendered unless switched off
						raw.editKeys = raw.editKeys && typeof raw.editKeys === 'object' && !Array.isArray(raw.editKeys) ? raw.editKeys : {}; // v1.0.109: rebound editing keys, by command
					raw.autosave = raw.autosave === true; raw.dailyDir = typeof raw.dailyDir === 'string' ? raw.dailyDir : ''; // v1.0.96: autosave is opt-in; the daily folder is a relative path
								raw.templateDir = typeof raw.templateDir === 'string' ? raw.templateDir : ''; raw.dailyTemplate = typeof raw.dailyTemplate === 'string' ? raw.dailyTemplate : ''; // v1.0.97: templates live in the notes library too
		raw.showChars = raw.showChars !== false; raw.sideSpacing = drSidePad(raw.sideSpacing); raw.recentLimit = Number.isFinite(Number(raw.recentLimit)) ? Math.max(5, Math.min(200, Math.round(Number(raw.recentLimit)))) : 20; // v1.0.129: a stored non-number made the list empty, and every open pruned positions and drafts raw.showLineNumbers = raw.showLineNumbers === true; // v1.0.127: off unless asked // v1.0.121: the count shows the characters unless switched off; the text's side spacing is a whole number inside 20–300 (a corrupt or missing value is the default)
			return raw;
		};
		const getPos = (path) => readJson(LS.pos(path), null);
		const savePos = (path, pos) => writeJson(LS.pos(path), pos);
		const removePos = (path) => { try { localStorage.removeItem(LS.pos(path)); } catch { /* storage disabled */ } };
		const removeDraft = (path) => { try { localStorage.removeItem(LS.draft(path)); } catch { /* storage disabled */ } };
		function pushRecent(path, limit) {
			const kind = kindOf(path);
			const prev = readRecentSafe();
			const next = [{ path, kind, at: Date.now() }, ...prev.filter((e) => e.path !== path)]
				.slice(0, Math.max(5, Math.min(200, limit)));
			// drop the position record of entries evicted from the recent list — never the draft: it is the only copy of unsaved text (v1.0.129)
			for (const e of prev) if (!next.some((n) => n.path === e.path)) removePos(e.path);
			writeJson(LS.recent, next);
		}

		/** v1.0.129 (the fourth review): a renamed or moved note or folder takes its records along — the recent list, the reading
		 * position and an unsaved draft (all keyed by path). Only the title bar's rename did this; a move or a rename inside the
		 * notes tree left the draft under the old path, where the next pruning of the recent list dropped it. */
		function migratePathKeys(from, to) {
			if (typeof from !== 'string' || typeof to !== 'string' || !from || !to || from === to) return;
			try {
				const under = (p) => p === from || p.startsWith(`${from}/`);
				const shift = (p) => (p === from ? to : to + p.slice(from.length));
				writeJson(LS.recent, readRecentSafe().map((e) => (e && under(e.path) ? { ...e, path: shift(e.path), kind: kindOf(shift(e.path)) } : e)));
				for (const prefix of [LS.pos(''), LS.draft('')]) {
					for (const k of Object.keys(localStorage)) {
						if (!k.startsWith(prefix)) continue;
						const p = k.slice(prefix.length);
						if (!under(p)) continue;
						const nk = prefix + shift(p);
						const v = localStorage.getItem(k);
						if (v != null && localStorage.getItem(nk) == null) localStorage.setItem(nk, v);
						localStorage.removeItem(k);
					}
				}
			} catch { /* storage off — the move itself succeeded */ }
		}

		// ---------- lazy vendor chunks ----------
		// A rejected promise must NOT stay cached: one transient failure would
		// otherwise permanently break every md/docx/pdf open until page reload.
		let vendorPromise;
		function loadVendor() {
			vendorPromise ??= require.async('./client.vendor.js').catch((error) => { vendorPromise = null; throw error; });
			return vendorPromise;
		}
		let pdfjsPromise;
		function loadPdfjs() {
			pdfjsPromise ??= require.async('./client.pdfjs.js').then((m) => {
				const lib = m.pdfjsLib;
				if (!lib.GlobalWorkerOptions.workerSrc && m.workerText) {
					lib.GlobalWorkerOptions.workerSrc = URL.createObjectURL(new Blob([m.workerText], { type: 'text/javascript' }));
				}
				return lib;
			}).catch((error) => { pdfjsPromise = null; throw error; });
			return pdfjsPromise;
		}

		let katexPromise;
		/** v1.0.110: KaTeX (formulas) — a lazy chunk with its stylesheet; the fonts are served by the Host at
		 * /katex-fonts/, so the stylesheet's relative font URLs are rewritten when it is injected. */
		function loadKatex() {
			katexPromise ??= require.async('./client.katex.js').then((m) => {
				const k = m?.katex;
				if (!k || typeof k.renderToString !== 'function') throw new Error('katex chunk incomplete');
				injectKatexCss(m.css);
				return k;
			}).catch((error) => { katexPromise = null; throw error; });
			return katexPromise;
		}
		function injectKatexCss(css) {
			try {
				if (typeof css !== 'string' || !css || typeof document === 'undefined' || document.getElementById('dr-katex-css')) return;
				const style = document.createElement('style');
				style.id = 'dr-katex-css';
				style.textContent = css.replace(/url\((["']?)fonts\//gu, `url($1${ROUTE}/katex-fonts/`);
				(document.head ?? document.documentElement).appendChild(style);
			} catch { /* a missing stylesheet only costs the typefaces */ }
		}

		/** Decode text bytes: strict UTF-8 first, then common CJK legacy
		 * encodings (TextDecoder ships them in Chromium), else lenient UTF-8.
		 * A leading BOM is stripped. */
		/** The UTF-8 sequences of `bytes` that do not decode, and the multibyte ones that do — one pass (the Host has the same). */
		function utf8Health(bytes) {
			let bad = 0;
			let multi = 0;
			const n = bytes.length;
			for (let i = 0; i < n;) {
				const b = bytes[i];
				if (b < 0x80) { i += 1; continue; }
				const len = b >= 0xc2 && b <= 0xdf ? 1 : b >= 0xe0 && b <= 0xef ? 2 : b >= 0xf0 && b <= 0xf4 ? 3 : 0;
				if (len && i + len < n + 1) {
					let ok = true;
					for (let k = 1; k <= len; k += 1) { const c = bytes[i + k]; if ((c & 0xc0) !== 0x80) ok = false; }
					const c1 = bytes[i + 1];
					if (b === 0xe0 && c1 < 0xa0) ok = false; else if (b === 0xed && c1 > 0x9f) ok = false; else if (b === 0xf0 && c1 < 0x90) ok = false; else if (b === 0xf4 && c1 > 0x8f) ok = false;
					if (ok) { multi += 1; i += len + 1; continue; }
				}
			bad += 1;
			i += 1;
		}
		return { bad, multi };
		}
		function decodeText(buf) {
			const bytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
			// v1.0.104: a UTF-16 file is known by its BOM (it used to come out as U+FFFD soup)
			if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder('utf-16le').decode(bytes.subarray(2)).replace(/^\uFEFF/u, '');
			if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
				const le = new Uint8Array(bytes.length - 2);
				for (let i = 2; i + 1 < bytes.length; i += 2) { le[i - 2] = bytes[i + 1]; le[i - 1] = bytes[i]; }
				return new TextDecoder('utf-16le').decode(le).replace(/^\uFEFF/u, '');
			}
			try {
				return new TextDecoder('utf-8', { fatal: true, ignoreBOM: false }).decode(bytes).replace(/^\uFEFF/u, '');
			} catch { /* not clean UTF-8 */ }
			// v1.0.104: ONE byte out of place used to make the whole file decode as GBK — a page of mojibake where one
			// U+FFFD was due. Only a text that is plainly not UTF-8 (no valid multibyte sequences, many bad ones) tries the legacy encodings.
			const health = utf8Health(bytes);
			if (health.bad > 0 && health.bad <= 16 && health.bad <= Math.max(1, Math.floor(health.multi / 50))) return new TextDecoder('utf-8').decode(bytes).replace(/^\uFEFF/u, '');
			for (const enc of ['gbk', 'big5', 'shift_jis']) {
				try {
					const out = new TextDecoder(enc).decode(bytes);
					if (typeof out === 'string') return out.replace(/^\uFEFF/u, '');
				} catch { /* try the next encoding */ }
			}
			return new TextDecoder('utf-8').decode(bytes).replace(/^\uFEFF/u, '');
		}
		
		async function fetchFile(path, as, signal) {
			const res = await fetch(FILE_URL(path), { signal });
			if (!res.ok) {
				const detail = await res.json().catch(() => ({ error: res.statusText }));
				throw new Error(detail.error || `${res.status}`);
			}
			if (as === 'text') return decodeText(await res.arrayBuffer());
			return res.arrayBuffer();
		}

		const joinDir = (base, src) => {
			const clean = src.split('?')[0].split('#')[0];
			if (/^https?:/iu.test(clean) || clean.startsWith('data:') || clean.startsWith('mailto:')) return null;
			if (clean.startsWith('/')) return clean;
			const parts = base.split('/');
			for (const seg of clean.split('/')) {
				if (seg === '' || seg === '.') continue;
				if (seg === '..') parts.pop();
				else parts.push(seg);
			}
			return parts.join('/') || '/';
		};

		/** VSCode-extension-style heading slug: strip punctuation, spaces to '-', dedupe. */
		function slugify(text, occurrences) {
			const base = text.trim().toLowerCase()
				.replace(/[`~!@#$%^&*()+={}\[\]|\\:;"'<>,.?/]/g, '')
				.replace(/\s+/g, '-')
				.replace(/-+/g, '-')
				.replace(/^-|-$/g, '') || 'section';
			const count = occurrences.get(base) ?? 0;
			occurrences.set(base, count + 1);
			return count === 0 ? base : `${base}-${count}`;
		}

		const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
		// v1.0.121: the text's side spacing in px — the least and the most the setting takes. The settings are
		// read through it, so it stands beside the other settings helpers, not beside the form that edits it.
		const SIDE_MIN = 20;
		const SIDE_MAX = 300;
		const drSidePad = (value) => clamp(Math.round(Number(value) || SIDE_MIN), SIDE_MIN, SIDE_MAX);

		// ---------- styles ----------
		const CSS = `
.dr-panel{display:flex;flex-direction:column;height:100%;min-height:0;background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);font-family:var(--dsw-font,inherit)}
.dr-toolbar{display:flex;align-items:center;gap:8px;padding:7px 12px;border-bottom:.5px solid var(--dsw-alias-border-l2);flex:none;flex-wrap:wrap}
.dr-logo{display:flex;align-items:center;gap:6px;font-size:13px;font-weight:600;white-space:nowrap}
.dr-logo svg{width:16px;height:16px}
.dr-rename{display:flex;align-items:center;gap:4px;font-size:13px;font-weight:600;min-width:0;max-width:34%}
.dr-rename-btn{display:inline-flex;align-items:center;gap:5px;background:none;border:none;padding:3px 6px;border-radius:6px;color:var(--dsw-alias-label-primary);cursor:pointer;font:inherit;max-width:100%;position:relative;z-index:1}
.dr-rename-btn:hover,.dr-rename-btn:focus-visible{background:var(--dsw-alias-interactive-bg-hover)}
.dr-rename-btn svg{width:12px;height:12px;opacity:.45;flex:none;transition:opacity .12s}
.dr-rename-btn:hover svg{opacity:.9}
.dr-rename-name{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dr-rename-input{font:inherit;font-size:13px;font-weight:600;color:var(--dsw-alias-label-primary);background:var(--dsw-alias-bg-layer-2);border:.5px solid var(--dsw-alias-border-l3);border-radius:6px;padding:3px 8px;min-width:120px;outline:none;width:100%}
.dr-path{flex:1;min-width:160px;box-sizing:border-box;height:30px;padding:0 10px;font-size:12px;font-family:var(--dsw-font-mono,monospace);color:var(--dsw-alias-label-primary);background:var(--dsw-alias-bg-layer-2);border:.5px solid var(--dsw-alias-border-l2);border-radius:var(--dsw-radius-sm,6px);outline:none}
.dr-path:focus{border-color:var(--dsw-alias-border-l3)}
.dr-path::placeholder{color:var(--dsw-alias-label-tertiary)}
.dr-btn{height:28px;padding:0 10px;font-size:12px;color:var(--dsw-alias-label-secondary);background:transparent;border:.5px solid var(--dsw-alias-border-l2);border-radius:var(--dsw-radius-sm,6px);cursor:pointer;display:inline-flex;align-items:center;gap:5px;white-space:nowrap;font-family:inherit}
.dr-btn:hover{color:var(--dsw-alias-label-primary);background:var(--dsw-alias-interactive-bg-hover-accent,var(--dsw-alias-interactive-bg-hover));border-color:var(--dsw-alias-border-l3,var(--dsw-alias-border-l2))} /* v1.0.124: a clickable button shows more when pointed at (it was the same tint as the ON state) */
.dr-btn:active:not(:disabled){background:var(--dsw-alias-interactive-bg-hover-accent,var(--dsw-alias-interactive-bg-hover));border-color:var(--dsw-alias-border-l4,var(--dsw-alias-border-l3))} /* a press keeps the hover tint and draws the border harder — the platform's own "active" tint is LIGHTER than its hover one */
.dr-btn[aria-pressed="true"]{color:color-mix(in srgb,var(--dsw-alias-button-info-fill,var(--dsw-alias-label-accent,#2b6cb0)) 75%,var(--dsw-alias-label-primary));background:color-mix(in srgb,var(--dsw-alias-button-info-fill,var(--dsw-alias-label-accent,#2b6cb0)) 15%,var(--dsw-alias-button-ghost-active-fill,var(--dsw-alias-bg-layer-2)));border-color:color-mix(in srgb,var(--dsw-alias-button-info-fill,var(--dsw-alias-label-accent,#2b6cb0)) 50%,transparent)} /* v1.0.124 (a reader's screenshot): ON is blue — the platform's own accent — with a tinted fill; before, on and hover were one tint */
.dr-btn[aria-pressed="true"]:hover{background:color-mix(in srgb,var(--dsw-alias-button-info-fill,var(--dsw-alias-label-accent,#2b6cb0)) 24%,var(--dsw-alias-button-ghost-active-hover,var(--dsw-alias-bg-layer-2)))}
.dr-btn[aria-pressed="true"]:active:not(:disabled){background:color-mix(in srgb,var(--dsw-alias-button-info-fill,var(--dsw-alias-label-accent,#2b6cb0)) 34%,var(--dsw-alias-button-ghost-active-fill,var(--dsw-alias-bg-layer-2)))}
.dr-btn:disabled{opacity:.45;cursor:default}
.dr-btn--icon{width:28px;padding:0;justify-content:center}
.dr-selbar{position:fixed;transform:translate(-50%,-100%);margin-top:-6px;display:inline-flex;align-items:center;gap:1px;height:28px;padding:2px;border-radius:8px;border:.5px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-3);box-shadow:0 2px 10px rgba(0,0,0,.18);z-index:70}
.dr-selbar button{width:26px;height:24px;display:inline-flex;align-items:center;justify-content:center;background:none;border:none;border-radius:6px;color:var(--dsw-alias-label-secondary);cursor:pointer;padding:0}
.dr-selbar button:hover{color:var(--dsw-alias-label-primary);background:var(--dsw-alias-interactive-bg-hover)}
.dr-selbar svg{width:13px;height:13px}
.dr-ctxmenu{position:fixed;min-width:168px;padding:4px;border-radius:8px;border:.5px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-3);box-shadow:0 6px 24px rgba(0,0,0,.22);z-index:75;display:flex;flex-direction:column}
.dr-ctxmenu button{display:flex;align-items:center;gap:8px;padding:6px 10px;border:none;background:none;color:var(--dsw-alias-label-primary);font-size:12px;text-align:left;cursor:pointer;border-radius:5px;font-family:inherit}
.dr-ctxmenu button:hover{background:var(--dsw-alias-interactive-bg-hover)}
.dr-ctxmenu button:disabled{opacity:.4;cursor:default}
.dr-external{display:flex;align-items:center;gap:8px;padding:5px 12px;border-bottom:.5px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-2);flex:none;font-size:12px}
.dr-external-msg{flex:1;min-width:0;color:var(--dsw-alias-label-primary)}
.dr-body{flex:1;min-height:0;display:flex}
.dr-side{width:260px;flex:none;min-height:0;min-width:0;display:flex;flex-direction:column;border-right:.5px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-1);overflow:hidden}
.dr-side-hidden{display:none}
.dr-side-tabs{display:flex;gap:2px;padding:6px 8px 0;flex:none}
.dr-side-tab{flex:1;height:26px;font-size:12px;color:var(--dsw-alias-label-secondary);background:transparent;border:none;border-bottom:1.5px solid transparent;cursor:pointer;font-family:inherit}
.dr-side-tab[aria-selected="true"]{color:var(--dsw-alias-label-primary);border-bottom-color:var(--dsw-alias-label-primary)}
.dr-side-scroll{flex:1;min-height:0;overflow-x:hidden;overflow-y:auto;padding:4px 0 12px;--dsh-scrollbar-thumb:var(--dsw-alias-scrollbar-bg-l2)}
.dr-crumbs{display:flex;flex-wrap:wrap;gap:2px;padding:6px 10px 2px;font-size:11px;color:var(--dsw-alias-label-tertiary);flex:none}
.dr-crumb{background:none;border:none;padding:2px 4px;font-size:11px;color:var(--dsw-alias-label-secondary);cursor:pointer;font-family:inherit;border-radius:4px}
.dr-crumb:hover{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}
.dr-row{display:flex;width:100%;max-width:100%;box-sizing:border-box;align-items:center;gap:7px;padding:5px 10px;font-size:12px;color:var(--dsw-alias-label-primary);background:none;border:none;cursor:pointer;text-align:left;font-family:inherit;position:relative;overflow:hidden}
.dr-row:hover{background:var(--dsw-alias-interactive-bg-hover)}
.dr-row svg{width:14px;height:14px;flex:none;opacity:.75}
.dr-row>span{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dr-row:hover>span{padding-right:6px}
.dr-tree-row{gap:6px}
.dr-tree-row:hover>span{padding-right:0}
.dr-drop-hint{background:var(--dsw-alias-interactive-bg-hover)!important;box-shadow:inset 0 0 0 1.5px var(--dsw-alias-border-l2)}
.dr-dragging{opacity:.45}
.dr-drop-before{box-shadow:inset 0 2px 0 var(--dsw-alias-brand-primary, #4c7cf5)}
.dr-tree-sel{background:var(--dsw-alias-interactive-bg-hover)}
.dr-tree-row>span:first-child>svg{width:9px;height:9px;flex:none;transition:transform .12s ease}
.dr-tree-open>span:first-child>svg{transform:rotate(90deg)}
.dr-row small{margin-left:auto;color:var(--dsw-alias-label-tertiary);font-size:10px;flex:none;white-space:nowrap;padding-left:6px}
.dr-row:hover>small{visibility:hidden}
/* v1.0.89: the collapsed content column's expand toggle lives in the viewbar
 * (rendered by ViewBar after the notes-sidebar toggle). It used to float
 * absolutely over the stage's top-left corner and sat on the first row's
 * highlight in the WYSIWYG editor (user screenshot 2026-11-27). Sized like
 * the notes-sidebar toggle next to it (14px glyph + 3px padding). */
.dr-toc-expand{box-sizing:content-box;width:14px;height:14px;justify-content:center} /* v1.0.124 (a reader's screenshot): an SVG chevron like the sidebar toggle's glyph — the text glyph sat ~2px low; same 20px box as that toggle */
.dr-browse{width:min(560px,86vw);height:min(520px,80vh);background:var(--dsw-alias-bg-layer-1);border:.5px solid var(--dsw-alias-border-l3);border-radius:10px;display:flex;flex-direction:column;box-shadow:0 12px 40px rgba(0,0,0,.3);overflow:hidden}
.dr-browse header{display:flex;align-items:center;gap:8px;padding:10px 14px;border-bottom:.5px solid var(--dsw-alias-border-l2);font-size:13px;font-weight:600;flex:none}
.dr-browse .dr-crumbs{padding:8px 12px 4px}
.dr-browse .dr-side-scroll{flex:1;min-height:0;padding:4px 0 8px}
.dr-browse footer{display:flex;justify-content:flex-end;gap:8px;padding:8px 12px;border-top:.5px solid var(--dsw-alias-border-l2);flex:none}
.dr-side-head{padding:6px 10px;flex:none;display:flex;align-items:center;justify-content:space-between;gap:8px}
.dr-side-title{font-size:13px;font-weight:600;color:var(--dsw-alias-label-primary)}
.dr-side-toggle{background:none;border:none;color:var(--dsw-alias-label-tertiary);cursor:pointer;padding:3px;border-radius:4px;display:inline-flex;align-items:center;flex:none;line-height:1}
.dr-side-toggle:hover{color:var(--dsw-alias-label-primary);background:var(--dsw-alias-interactive-bg-hover-accent,var(--dsw-alias-interactive-bg-hover))}
.dr-side-toggle[aria-pressed="true"]{color:color-mix(in srgb,var(--dsw-alias-button-info-fill,var(--dsw-alias-label-accent,#2b6cb0)) 75%,var(--dsw-alias-label-primary));background:color-mix(in srgb,var(--dsw-alias-button-info-fill,var(--dsw-alias-label-accent,#2b6cb0)) 15%,var(--dsw-alias-button-ghost-active-fill,var(--dsw-alias-bg-layer-2)))} /* v1.0.124: the column is open — the toggle says so */
.dr-side-float{position:absolute;top:5px;left:8px;z-index:6}
.dr-row-actions{position:absolute;right:2px;top:50%;transform:translateY(-50%);display:none;gap:1px;background:var(--dsw-alias-bg-layer-3);border:.5px solid var(--dsw-alias-border-l2);padding:1px 2px;border-radius:6px;z-index:2}
.dr-row:hover .dr-row-actions{display:inline-flex}
.dr-row:hover>small{display:none}
.dr-row-actions button{background:none;border:none;padding:2px 6px;color:var(--dsw-alias-label-secondary);cursor:pointer;font-size:12px;border-radius:4px;display:inline-flex;align-items:center;line-height:1;min-width:22px;justify-content:center}
.dr-row-actions button:hover{color:var(--dsw-alias-label-primary);background:var(--dsw-alias-interactive-bg-hover)}
.dr-tip{position:fixed;transform:translate(-50%,-100%);margin-top:-6px;background:var(--dsw-alias-tooltip-bg,#2c2c2e);color:var(--dsw-alias-tooltip-label,#fff);border:none;border-radius:7px;padding:4px 9px;font-size:12px;line-height:18px;white-space:nowrap;pointer-events:none;/* max int: the tooltip lives at document.body but nothing in the app may stack above it (app bubbles sit at 100, toasts 1100) */z-index:2147483647;box-shadow:0 4px 16px rgba(0,0,0,.28)}
.dr-tip--below{transform:translate(-50%,0)!important;margin-top:0!important}
.dr-tip--side-l{transform:translate(-100%,-50%)!important;margin-top:0!important}
.dr-tip--side-r{transform:translate(0,-50%)!important;margin-top:0!important}
.dr-empty-side{padding:16px 12px;font-size:12px;color:var(--dsw-alias-label-tertiary);line-height:1.6}
.dr-content{flex:1;min-width:0;min-height:0;position:relative;display:flex;flex-direction:column}
.dr-viewbar{display:flex;align-items:center;gap:6px;padding:5px 12px;border-bottom:.5px solid var(--dsw-alias-border-l1);flex:none;flex-wrap:wrap;min-height:34px}
.dr-viewbar input[type="search"]{width:150px;height:28px;padding:0 8px;font-size:12px;font-family:inherit;color:var(--dsw-alias-label-primary);background:var(--dsw-alias-bg-layer-2);border:.5px solid var(--dsw-alias-border-l2);border-radius:6px;outline:none}
.dr-count{font-size:11px;color:var(--dsw-alias-label-tertiary);min-width:34px;text-align:center}
.dr-badge{font-size:11px;color:var(--dsw-alias-label-tertiary);min-width:40px;text-align:center}
.dr-stage{flex:1;min-height:0;display:flex;position:relative}
.dr-scroll{flex:1;min-width:0;min-height:0;overflow:auto;position:relative;--dsh-scrollbar-thumb:var(--dsw-alias-scrollbar-bg-l2)}
.dr-toc{width:200px;flex:none;border-right:.5px solid var(--dsw-alias-border-l1);overflow:auto;font-size:12px;padding:8px 6px}
.dr-toc-title{font-size:11px;color:var(--dsw-alias-label-tertiary);padding:0 8px 6px}
.dr-toc button{display:block;width:100%;text-align:left;background:none;border:none;color:var(--dsw-alias-label-secondary);cursor:pointer;padding:3px 8px;font-size:12px;font-family:inherit;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;border-radius:4px}
.dr-toc button:hover{color:var(--dsw-alias-label-primary);background:var(--dsw-alias-interactive-bg-hover)}
.dr-toc button.active{color:var(--dsw-alias-label-primary);background:var(--dsw-alias-interactive-bg-hover)}
.dr-status{flex:none;display:grid;grid-template-columns:1fr auto 1fr;align-items:center;padding:3px 12px;min-height:22px;font-size:11px;color:var(--dsw-alias-label-tertiary);border-top:.5px solid var(--dsw-alias-border-l1)} /* v1.0.118: message | word count | version — the count sits in the middle column, so it is centered whatever the two sides hold */
.dr-status-msg{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dr-status-words{justify-self:center;white-space:nowrap;padding:0 12px} /* v1.0.118: the word count of the draft, centered on the version's line (a reader's request) */
.dr-status-ver{justify-self:end;white-space:nowrap}
.dr-error{margin:auto;padding:24px;font-size:13px;color:var(--dsw-alias-label-secondary);text-align:center;line-height:1.8}
.dr-empty{margin:auto;padding:24px;display:flex;flex-direction:column;align-items:center;gap:12px;color:var(--dsw-alias-label-tertiary);font-size:13px;text-align:center}
.dr-empty svg{width:44px;height:44px;opacity:.5}
.dr-load{margin:auto;font-size:12px;color:var(--dsw-alias-label-tertiary)}
.dr-md{flex:1;min-width:0;--dr-gap:max(20px,min(var(--dr-pad,26px),calc((100% - 240px)/2)));padding:16px var(--dr-gap) 60px;font-size:15px;line-height:var(--dr-line-height,1.7);white-space:normal;overflow-wrap:break-word} /* v1.0.121: the side spacing is the setting --dr-pad on the stage (26 = the old fixed padding, for a view that names none). It never takes more than leaves a 240 px text column: the right-sidebar tab and the reader beside its notes column can be narrower than two spacings. drSideMargins (further down) is this arithmetic in JavaScript — the two are changed together */
.dr-md h1,.dr-md h2,.dr-md h3,.dr-md h4,.dr-md h5,.dr-md h6{line-height:1.35;margin:1.2em 0 .5em}
.dr-md h1{font-size:1.55em}.dr-md h2{font-size:1.3em}.dr-md h3{font-size:1.12em}.dr-md h4{font-size:1em}
.dr-md ul,.dr-md ol{padding-left:1.6em;margin:.4em 0}
.dr-md li{margin:.15em 0}
.dr-md p{margin:.65em 0}
.dr-md pre{background:var(--dsw-alias-bg-layer-2);border:.5px solid var(--dsw-alias-border-l1);border-radius:8px;padding:12px;overflow:auto;font-family:var(--dsw-font-mono,monospace);font-size:12.5px;line-height:1.6}
.dr-md code{font-family:var(--dsw-font-mono,monospace);font-size:.92em;background:var(--dsw-alias-bg-layer-2);padding:1px 5px;border-radius:4px}
.dr-md pre code{background:none;padding:0}
.dr-md blockquote{margin:.8em 0;padding:2px 14px;border-left:3px solid var(--dsw-alias-border-l3);color:var(--dsw-alias-label-secondary)}
.dr-md img{max-width:100%;border-radius:6px}
.dr-md table{border-collapse:collapse;margin:.8em 0}
.dr-md th,.dr-md td{border:.5px solid var(--dsw-alias-border-l2);padding:5px 10px;font-size:.95em}
.dr-md th{background:var(--dsw-alias-bg-layer-2)}
.dr-md a{color:var(--dsw-alias-label-accent,var(--dsw-alias-label-primary));cursor:pointer}
.dr-md hr{border:none;border-top:.5px solid var(--dsw-alias-border-l2);margin:1.6em 0}
.dr-text{--dr-gap:max(20px,min(var(--dr-pad,18px),calc((100% - 240px)/2)));padding:14px var(--dr-gap) 60px;font-family:var(--dsw-font-mono,monospace);white-space:pre-wrap;word-break:break-word;line-height:var(--dr-line-height,1.7)} /* v1.0.121: plain text follows the text's side spacing too (18 = the old fixed padding) */
mark.dr-mark{background:color-mix(in srgb,var(--dsw-alias-label-accent,#e6b800) 38%,transparent);color:inherit;border-radius:2px;padding:0 1px}
mark.dr-mark.active{background:var(--dsw-alias-label-accent,#e6b800);color:#20222a}
.dr-pdf-doc{display:flex;flex-direction:column;align-items:center;gap:14px;padding:18px 8px 44px}
.dr-pdf-shell{position:relative;background:#fff;box-shadow:0 4px 18px rgba(0,0,0,.28);border-radius:2px;min-height:40px;min-width:40px}
.dr-pdf-shell canvas{display:block;border-radius:2px}
.dr-pdf-shell[data-error]::after{content:attr(data-error);position:absolute;inset:0;display:flex;align-items:center;justify-content:center;font-size:12px;color:#b44;background:#fff;padding:12px;text-align:center}
.dr-docx-scroll{padding:18px 8px 44px}
.dr-docx-scroll .docx-wrapper{background:transparent;box-shadow:none;padding:0}
.dr-docx-inner{background:#fff;box-shadow:0 4px 18px rgba(0,0,0,.28);border-radius:2px;width:max-content;min-width:600px}
.dr-bl{flex:0 1 auto;min-height:64px;max-height:50%;overflow:auto;padding:6px 5px;border-top:.5px solid var(--dsw-alias-border-l1);font-size:12px;color:var(--dsw-alias-label-secondary);overflow-wrap:anywhere}
.dr-bl-head{display:flex;align-items:center;justify-content:space-between;gap:4px;padding-left:4px}
.dr-bl-info,.dr-bl-muted{color:var(--dsw-alias-label-tertiary)}
.dr-bl-info{padding:3px 4px;line-height:1.55}
.dr-bl-action,.dr-bl-row{background:none;border:0;font:inherit;text-align:left;cursor:pointer;padding:4px;border-radius:5px;line-height:1.5}
.dr-bl-row{width:100%;display:block;color:var(--dsw-alias-label-primary)}
.dr-bl-row>span{display:block;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.dr-bl-action,.dr-bl-link{color:var(--dsw-alias-label-accent,#2b6cb0)}
.dr-bl-action:disabled{cursor:default;opacity:.6}
.dr-bl-action:hover,.dr-bl-row:hover,.dr-bl-row:focus-visible{background:var(--dsw-alias-interactive-bg-hover,rgba(128,128,128,.1))}
.dr-bl-action:focus-visible,.dr-bl-row:focus-visible{outline:2px solid var(--dsw-alias-label-accent,#2b6cb0);outline-offset:-2px}
.dr-md [data-dr-mention]{outline:2px solid var(--dsw-alias-label-accent,#2b6cb0);outline-offset:3px;border-radius:3px;scroll-margin-block:16px}
.dr-docx-anchor{position:absolute}
.dr-image-host{display:flex;min-height:100%;padding:24px;box-sizing:border-box}
.dr-image-stage{position:relative;padding:14px;border:.5px solid var(--dsw-alias-border-l2);border-radius:6px;background:var(--dsw-alias-bg-layer-2);flex:none;margin:auto}
.dr-image-stage img{display:block;transform-origin:0 0;user-select:none;-webkit-user-drag:none}
.dr-editor-shell{display:flex;height:100%;min-height:0;font-family:var(--dsw-font-mono,monospace);font-size:13px;line-height:1.7}
.dr-editor-lines{flex:none;width:46px;margin:0;padding:12px 8px 40px 0;text-align:right;color:var(--dsw-alias-label-tertiary);background:var(--dsw-alias-bg-layer-2);border-right:.5px solid var(--dsw-alias-border-l1);overflow:hidden;white-space:pre;user-select:none}
.dr-editor{--dr-gap:max(20px,min(var(--dr-pad,16px),calc((100% - 240px)/2)));flex:1;min-width:0;height:100%;box-sizing:border-box;margin:0;padding:12px var(--dr-gap) 40px;border:none;outline:none;resize:none;background:transparent;color:var(--dsw-alias-label-primary);font:inherit;white-space:pre-wrap;word-break:break-word;overflow:auto;--dsh-scrollbar-thumb:var(--dsw-alias-scrollbar-bg-l2)} /* v1.0.121: the source editor follows the text's side spacing too (16 = the old fixed padding) */
.dr-editor:disabled{opacity:.6}
/* ---- Typora-style single-column WYSIWYG markdown editor ---- */
.dr-ww{padding:16px var(--dr-gap,26px) 60px;min-height:100%;box-sizing:border-box;position:relative}
.dr-ww.dr-ww-lines{--dr-gap:max(76px,min(var(--dr-pad,26px),calc((100% - 240px)/2)))}
.dr-ww-mover{position:absolute;top:0;left:0;right:0;height:0;z-index:4;pointer-events:none;user-select:none;--move-ink:var(--dsw-alias-label-accent,#247dad)}
.dr-ww-grip,.dr-ww-move-menu button{pointer-events:auto;appearance:none;border:0;background:transparent;color:var(--dsw-alias-label-secondary);border-radius:5px;cursor:pointer;font:inherit}
.dr-ww-grip{position:absolute;display:flex;align-items:center;justify-content:center;width:19px;height:23px;padding:0;touch-action:none;cursor:grab}
.dr-ww-grip:hover,.dr-ww-grip:focus-visible,.dr-ww-grip[aria-expanded=true],.dr-ww-move-menu button:hover,.dr-ww-move-menu button:focus-visible{background:var(--dsw-alias-interactive-bg-hover,rgba(128,128,128,.13));color:var(--move-ink)}
.dr-ww-grip:focus-visible,.dr-ww-move-menu button:focus-visible{outline:2px solid var(--move-ink);outline-offset:-2px}
.dr-ww-grip[data-mode=line]::after{content:"";position:absolute;bottom:1px;left:4px;right:4px;height:2px;background:var(--move-ink)}
.dr-ww-grip:active{cursor:grabbing}
.dr-ww-move-range{position:absolute;border-radius:5px;background:color-mix(in srgb,var(--move-ink) 9%,transparent);box-shadow:inset 2px 0 var(--move-ink)}
.dr-ww-move-rule{position:absolute;height:3px;border-radius:3px;background:var(--move-ink)}
.dr-ww-move-rule::before{content:"";position:absolute;left:-2px;top:-2px;width:7px;height:7px;border-radius:50%;background:inherit}
.dr-ww-move-menu,.dr-ww-drag-label{position:absolute;box-sizing:border-box;padding:5px;border-radius:9px;line-height:1.45;font-size:12px;color:var(--dsw-alias-label-primary);background:var(--dsw-alias-bg-layer-1,#fff);box-shadow:0 5px 20px #0002;border:1px solid var(--dsw-alias-border-l2,#9994)}
.dr-ww-move-menu{pointer-events:auto;width:min(190px,100%);display:grid;gap:2px;overflow:auto}
.dr-ww-move-menu button{padding:6px 8px;text-align:left}
.dr-ww-move-menu button:disabled{opacity:.45;cursor:default}
.dr-ww-move-menu button[aria-pressed=true]{color:var(--move-ink);font-weight:600}
.dr-ww-move-menu button[aria-pressed=true]::after{content:"✓";float:right}
.dr-ww-drag-label{padding:5px 10px;max-width:min(250px,80%);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.dr-ww-drag-label[data-invalid=true]{color:var(--dsw-alias-state-error-primary,#b45309)}
.dr-ww-gutter{position:absolute;top:0;bottom:0;width:38px;left:calc(var(--dr-gap,26px) - 52px);pointer-events:none;user-select:none;overflow:hidden;font-size:11px;font-family:var(--dsw-font-mono,monospace);color:var(--dsw-alias-label-tertiary)} /* v1.0.128: one number per row, at the row's first line — the WYSIWYG editor's line numbers */
.dr-md[data-dr-readable="1"] .dr-ww-gutter{left:auto;right:100%;margin-right:12px} /* the readable column: the numbers sit in the margin beside it */
.dr-ww-gutter span{position:absolute;right:0;line-height:calc(var(--dr-line-height,1.7) * var(--dr-ww-fs,15px))}
.dr-ww-block{padding:0 6px;margin:0 -6px;border-radius:6px;cursor:text;min-height:calc(1em*var(--dr-line-height,1.7));word-break:break-word}
.dr-ww-block:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(128,128,128,.08))}
.dr-ww-block pre{cursor:text}
.dr-ww-empty{min-height:60vh;cursor:text}
.dr-ww-edit{display:block;width:calc(100% + 12px);margin:0 -6px;box-sizing:border-box;min-height:1em;padding:0 6px;-moz-tab-size:4;tab-size:4;border:none;border-radius:6px;background:transparent;color:inherit;font:inherit;line-height:inherit;white-space:pre-wrap;overflow-wrap:break-word;resize:none;overflow:hidden;outline:none;caret-color:var(--dsw-alias-label-primary)}
.dr-ww-edit:focus{background:var(--dsw-alias-interactive-bg-hover,rgba(128,128,128,.08));outline:none;transition:background .12s ease-out}
/* line-level units inside rendered groups (v1.0.35): the active item's
 * marker is a REAL fixed-width element (v1.0.50) — no font measurement,
 * no margin math. The li retracts one gutter (-1.6em, the pill bleed) and
 * hosts [marker span (1.6em) | textarea], so the textarea's text column IS
 * the rendered items' content column by construction; the right-aligned
 * marker span mimics the CSS marker the browser paints on idle rows */
.dr-md li.dr-ww-item-active{list-style:none;margin-left:-1.6em;display:list-item}
/* v1.0.70: the active pill lives on the ITEM'S OWN LINE (the flex row), not the
 * li — the li also hosts the rendered subtree (v1.0.68), and a li-wide
 * background highlighted every child row too. The subs wrapper restores the
 * one-gutter indent the li's -1.6em retraction took away (the children used
 * to collapse onto the parent's column when activated). */
.dr-md li.dr-ww-item-active .dr-ww-item-row{background:var(--dsw-alias-interactive-bg-hover,rgba(128,128,128,.08));border-radius:6px;margin:0 -6px;padding:0 6px}
.dr-md li.dr-ww-item-active .dr-ww-sub{margin-left:1.6em}
.dr-md li.dr-ww-item-active>.dr-ww-item-idle{background:rgba(128,128,128,.04);border-radius:6px} /* v1.0.99: the other rows of the active multi-line item — a faint tint, so the item reads as one block (a task toggled from a continuation line goes onto the item's first line) */
.dr-ww-item-row{display:flex;align-items:flex-start;min-width:0}
.dr-ww-item-marker{display:flex;align-items:center;justify-content:flex-end;flex:none;width:1.6em;box-sizing:border-box;padding-right:.35em;white-space:pre;user-select:none;min-height:calc(1em*var(--dr-line-height,1.7));cursor:text} /* v1.0.115: a flex box one line tall — a number or the task checkbox is centered on the line and right-aligned at the number's edge (text column - .35em); the same values live in WW_MARKER_STYLE */
.dr-md li[data-ww-unit]{cursor:text}
/* the item's own line box: hover pills cover this line ONLY (a parent <li>
 * spans its whole nested subtree, so putting hover there lit the block) and
 * it is exactly as wide as the active item's pill on the li above. Both
 * extend one marker gutter (-1.6em) to the LEFT so the pill covers the
 * bullet column. v1.0.89: both ALSO bleed 6px past the list's box on either
 * side (margin + padding in pairs, so no text moves) — the same bleed as
 * .dr-ww-block / .dr-ww-blank. List rows used to end 6px short of paragraph
 * rows on both sides, and an active paragraph next to a hovered list row
 * showed two different pill widths (user screenshot 2026-11-27). */
.dr-ww-line{min-height:calc(1em*var(--dr-line-height,1.7));border-radius:6px;word-break:break-word;margin-left:calc(-1.6em - 6px);padding-left:calc(1.6em + 6px);margin-right:-6px;padding-right:6px}
.dr-md li[data-ww-unit] > .dr-ww-line:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(128,128,128,.08))}
.dr-ww-run{word-break:break-word}
.dr-ww-run p:first-child{margin-top:0}
.dr-ww-run p:last-child{margin-bottom:0}
.dr-ww-row{margin:0;padding:0 6px;min-height:calc(1em*var(--dr-line-height,1.7));border-radius:6px;cursor:text;word-break:break-word}
.dr-ww-row p{margin:0}
.dr-md blockquote .dr-ww-row:first-child{margin-top:.65em}
.dr-md blockquote .dr-ww-row:last-child{margin-bottom:.65em}
.dr-ww-row:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(128,128,128,.08))}
.dr-ww-para-line p{margin:0}
.dr-md>.dr-ww-para-line:first-child{margin-top:.65em} /* v1.0.119: top-level rows only — a virtual row inside a list element (a blank line after its last item) is not a paragraph block */
.dr-md>.dr-ww-para-line:last-child{margin-bottom:.65em}
.dr-ww-para-active{padding:0 6px}
.dr-ww-blank{min-height:calc(1em*var(--dr-line-height,1.7));padding:0 6px;margin:0 -6px;border-radius:6px;cursor:text}
.dr-ww-blank:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(128,128,128,.08))}
.dr-ww-row-active{padding:0 6px;background:var(--dsw-alias-interactive-bg-hover,rgba(128,128,128,.08))}
.dr-ww-selecting .dr-ww-block,.dr-ww-selecting .dr-ww-blank,.dr-ww-selecting .dr-ww-row,.dr-ww-selecting li[data-ww-unit],.dr-ww-selecting .dr-ww-line{background:rgba(64,120,240,.12)}
/* the active unit's highlight IS the li/row box — same extents and color as
 * a rendered row's hover pill — so the textarea goes transparent and drops
 * its ±6px bleed (v1.0.35 fix: the focus pill used a different alpha and was
 * wider than the rendered rows, so the active line looked misaligned) */
.dr-md li.dr-ww-item-active .dr-ww-edit,.dr-md li.dr-ww-item-active .dr-ww-edit:focus{flex:1 1 auto;min-width:0;width:auto;margin:0;padding:0;background:transparent}
.dr-ww-row-active .dr-ww-edit,.dr-ww-row-active .dr-ww-edit:focus{width:100%;margin:0;padding:0;background:transparent}
.dr-toc-head{display:flex;align-items:center;justify-content:space-between;padding:0 4px 6px 8px}
.dr-toc-collapse{background:none;border:none;color:var(--dsw-alias-label-tertiary);cursor:pointer;padding:2px 6px;border-radius:4px;font-size:12px;display:inline-flex;align-items:center}
.dr-toc-collapse:hover{color:var(--dsw-alias-label-primary);background:var(--dsw-alias-interactive-bg-hover)}
.dr-overlay{position:fixed;inset:0;background:rgba(0,0,0,.32);display:flex;align-items:center;justify-content:center;z-index:60}
.dr-settings{width:340px;background:var(--dsw-alias-bg-layer-1);border:.5px solid var(--dsw-alias-border-l3);border-radius:10px;padding:18px;display:flex;flex-direction:column;gap:14px;box-shadow:0 12px 40px rgba(0,0,0,.3)}
.dr-settings-title{margin:0;font-size:14px;font-weight:600}
.dr-set-row{display:grid;grid-template-columns:1fr auto;align-items:center;gap:10px;font-size:12.5px;color:var(--dsw-alias-label-primary)}
.dr-set-row>span:first-child{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dr-set-row input[type="number"]{grid-column:2;width:76px;height:26px;box-sizing:border-box;padding:0 8px;font-size:12px;font-family:inherit;color:var(--dsw-alias-label-primary);background:var(--dsw-alias-bg-layer-2);border:.5px solid var(--dsw-alias-border-l2);border-radius:6px;outline:none;text-align:right;-moz-appearance:textfield;appearance:textfield}
.dr-set-row input[type="number"]::-webkit-outer-spin-button,.dr-set-row input[type="number"]::-webkit-inner-spin-button{-webkit-appearance:none;margin:0}
.dr-set-row input[type="number"]:focus{border-color:var(--dsw-alias-border-l3)}
.dr-set-row .dr-switch{grid-column:2;display:flex;align-items:center}
.dr-set-row input[type="checkbox"]{width:15px;height:15px;margin:0;accent-color:var(--dsw-alias-label-primary)}
.dr-settings-actions{display:flex;justify-content:flex-end;gap:8px}
.dr-set-foot{flex:none;display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:2px 10px;font-size:11.5px;line-height:1.6;color:var(--dsw-alias-label-tertiary)} /* v1.0.131: the settings' last line — the GitHub link and the Star prompt under the ⚙ card's buttons and under the page's; no rule above it (a user's request) */
.dr-set-foot a{display:inline-flex;align-items:center;gap:4px;white-space:nowrap;color:var(--dsw-alias-label-secondary);text-decoration:none}
.dr-set-foot-mark{flex:none}
.dr-set-foot a:hover{color:var(--dsw-alias-brand-primary);text-decoration:underline}
.dr-set-foot a:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:1px;border-radius:3px}
.dr-set-foot-repo{min-width:0}
.dr-set-foot-star{flex:none;margin-left:auto;white-space:nowrap}
/* v1.0.90 editing commands: readable line length, replace box, word count, selection-bar formats,
   ==highlight==, footnotes and the front matter block */
.dr-md[data-dr-readable="1"]{box-sizing:border-box;width:calc(100% - 2*var(--dr-gap,26px));max-width:calc(46em - 40px);margin-left:auto;margin-right:auto;padding-left:0;padding-right:0} /* v1.0.121: the side spacing sits OUTSIDE the readable column (it used to eat into the 46em: at 300 px it left 90 px of text). The measure keeps room for the default 20 px on either side: 46em always included the text's side padding (26 px each until v1.0.120 — 638 px of text at 15 px), so the default column is 650 px, the look a reader knows */
.dr-anchors{display:flex;flex-wrap:wrap;gap:4px;flex:none}
.dr-anchors-sticky{position:sticky;top:0;z-index:3;padding:4px 0 10px;background:var(--dsw-alias-bg-layer-2);border-bottom:.5px solid var(--dsw-alias-border-l2)} /* v1.0.121: stays on top while the settings page scrolls inside the dialog's content column; the panel's own background hides the form passing beneath */
.dr-anchor{display:inline-grid;align-items:center;justify-items:center;height:24px;padding:0 9px;font-size:12px;line-height:24px;font-family:inherit;color:var(--dsw-alias-label-secondary);background:transparent;border:none;border-radius:6px;cursor:pointer;white-space:nowrap}
.dr-anchor>span{grid-area:1/1}
.dr-anchor::after{grid-area:1/1;content:attr(data-label);font-weight:600;height:0;visibility:hidden;overflow:hidden} /* v1.0.122: the bold twin, never seen, holds the chip's width — the marked chip turns bold without moving its neighbours */
.dr-anchor:hover{color:var(--dsw-alias-label-primary);background:var(--dsw-alias-interactive-bg-hover)}
.dr-anchor[aria-current="true"]{color:var(--dsw-alias-label-primary);background:var(--dsw-alias-interactive-bg-hover)}
.dr-anchor[aria-current="true"]>span{font-weight:600} /* v1.0.122 (a reader's request): the group in view is bold */
.dr-anchor:focus-visible{outline-offset:2px} /* the ring itself is the shell's (its color and width); a chip only names its offset */
.dr-search{position:relative;display:flex;flex:0 1 200px;min-width:100px;margin-left:auto} /* v1.0.123: as wide as its title row leaves — 200 px on the settings page, the rest beside the ⚙ card's title */ /* v1.0.122 (a reader's request): the search over the settings, at the right of the settings page's title row */
.dr-search>svg{position:absolute;left:8px;top:50%;transform:translateY(-50%);color:var(--dsw-alias-label-tertiary);pointer-events:none}
.dr-search input{box-sizing:border-box;width:100%;height:26px;padding:0 8px 0 26px;text-overflow:ellipsis;font-size:12px;font-family:inherit;color:var(--dsw-alias-label-primary);background:var(--dsw-alias-bg-layer-2);border:.5px solid var(--dsw-alias-border-l2);border-radius:6px;outline:none}
.dr-search input:focus{border-color:var(--dsw-alias-border-l3)}
.dr-search input::placeholder{color:var(--dsw-alias-label-tertiary)}
.dr-search.dr-search-on input{padding-right:26px}
.dr-search button{position:absolute;right:3px;top:50%;transform:translateY(-50%);width:20px;height:20px;display:inline-flex;align-items:center;justify-content:center;padding:0;background:transparent;border:none;border-radius:5px;color:var(--dsw-alias-label-secondary);cursor:pointer;font-size:13px;line-height:1}
.dr-search button:hover{color:var(--dsw-alias-label-primary);background:var(--dsw-alias-interactive-bg-hover)}
.dr-settings-form [hidden]{display:none!important} /* v1.0.122: the settings search hides rows with the hidden attribute — the rows' own inline display (a grid) is React's and is left alone */
.dr-settings-form [data-doc-reader-settings-group][data-dr-opens]{border-top:none!important;margin-top:0!important} /* v1.0.122: under a search another group may be the first in view — it opens the form, so it gets no rule above it */
.dr-viewbar .dr-replace-input{width:150px;height:28px;padding:0 8px;font-size:12px;font-family:inherit;color:var(--dsw-alias-label-primary);background:var(--dsw-alias-bg-layer-2);border:.5px solid var(--dsw-alias-border-l2);border-radius:var(--dsw-radius-sm,6px);outline:none;resize:none;line-height:18px;padding-top:4px;padding-bottom:5px;box-sizing:border-box}
.dr-words{font-size:11px;color:var(--dsw-alias-label-tertiary);white-space:nowrap} /* the toolbar's remaining notice (the WYSIWYG fallback) */
.dr-selbar .dr-selbar-txt{width:auto;padding:0 7px;font-size:12px;font-weight:600;font-family:inherit}
.dr-selbar .dr-selbar-bold{font-weight:700}
.dr-selbar .dr-selbar-italic{font-style:italic}
.dr-selbar .dr-selbar-strike{text-decoration:line-through}
.dr-selbar .dr-selbar-code{font-family:var(--dsw-font-mono,monospace);font-size:11px}
.dr-md mark:not(.dr-mark){background:color-mix(in srgb,var(--dsw-alias-label-accent,#e6b800) 38%,transparent);color:inherit;border-radius:2px;padding:0 1px}
.dr-task-box{width:1em;height:1em;font-size:inherit;margin:0 .45em 0 .05em;vertical-align:-.18em;accent-color:var(--dsw-alias-label-accent,#2b6cb0);flex:none;cursor:default} /* v1.0.115: font-size inherit — the box's em is the text's em, so the rules below place it in the text's units (a checkbox input defaults to 13.33px, which made .27em and .3em mean something else) */
.dr-ww .dr-task-box:not([disabled]){cursor:pointer}
.dr-insert-note{padding:6px 14px;font-size:12px;color:var(--dsw-alias-label-tertiary)}
.dr-insert-back{background:none;border:0;padding:0;margin-right:8px;font:inherit;color:var(--dsw-alias-label-accent,#2b6cb0);cursor:pointer}
.dr-math-display{display:block;margin:.5em 0}
.dr-math-error{color:var(--dsw-alias-state-error-primary,#c0392b)}
.dr-task-progress{margin-left:20px} /* v1.0.112: 20px after the parent's text */
.dr-task-progress::after{content:attr(data-progress);display:inline-block;color:var(--dsw-alias-label-tertiary,#888);font-size:.85em;vertical-align:.1em;user-select:none;white-space:nowrap}
.dr-md ul li.dr-task::marker,.dr-ww ul li.dr-task::marker{color:transparent}
.dr-md ul li.dr-task,.dr-ww ul li.dr-task{position:relative}
.dr-md ul li.dr-task>p{position:relative} /* v1.0.115: a loose item's first paragraph anchors its own checkbox — the item's box starts at the paragraph's first line, not above its margin */
.dr-ww-item-marker .dr-task-box{margin:0} /* v1.0.115: in the marker column the checkbox has no margins — with them it was wider than the column's content and stuck to its left edge, 4px left of where the idle row puts it (a reader's screenshot) */
.dr-md ul li.dr-task>.dr-task-box,.dr-md ul li.dr-task>p>.dr-task-box,.dr-ww ul li.dr-task>.dr-ww-line .dr-ww-run .dr-task-box{position:absolute;right:calc(100% + .35em);top:calc((var(--dr-line-height,1.7) - 1)/2*1em);margin:0} /* v1.0.114: in the marker gutter, right-aligned like a number, so the texts of one level start at the same column. v1.0.115: the gap is the marker's own (.35em — where the browser puts an ordered number's right edge) and the box is centered on its first line, both the same as the ACTIVE row's marker (a reader's screenshot: the checkbox jumped 4px on activation and sat high on idle rows); the loose reading-view item is covered too (it used to keep its checkbox inline in the text column). Only the RENDERED run's box: the idle sibling line of an active multi-line item is a .dr-ww-line too, and the rule caught the checkbox inside its marker column, pinning it to the retracted li */
.dr-md blockquote.dr-callout{margin:.9em 0;padding:.45em 1em .55em;border-left:4px solid var(--dr-c-c,#2b6cb0);border-radius:8px;background:var(--dr-c-bg,rgba(43,108,176,.09));color:var(--dsw-alias-label-primary,#1a1a1a)}
.dr-callout-title{display:block;font-weight:600;color:var(--dr-c-c,#2b6cb0);margin:.15em 0 .3em}
.dr-callout-title::before{content:var(--dr-c-i,"✎");font-weight:400;margin-right:.55em}
.dr-callout-body{display:block}
.dr-callout-foldable>.dr-callout-title::after,.dr-callout-foldable .dr-ww-row:first-child .dr-callout-title::after{content:"▾";font-weight:400;float:right;opacity:.6}
.dr-callout-closed>.dr-callout-title::after,.dr-callout-closed .dr-ww-row:first-child .dr-callout-title::after{content:"▸"}
.dr-md blockquote.dr-callout.dr-callout-closed>*:not(:first-child),.dr-callout-closed .dr-callout-body{display:none}
.dr-md blockquote.dr-callout-foldable>.dr-callout-title,.dr-md blockquote.dr-callout-foldable .dr-ww-row:first-child .dr-callout-title{cursor:pointer}
.dr-callout-note,.dr-callout-abstract,.dr-callout-info,.dr-callout-todo{--dr-c-c:#2b6cb0;--dr-c-bg:rgba(43,108,176,.09)}
.dr-callout-note{--dr-c-i:"✎"}.dr-callout-abstract{--dr-c-i:"▤"}.dr-callout-info{--dr-c-i:"ⓘ"}.dr-callout-todo{--dr-c-i:"☑"}
.dr-callout-tip,.dr-callout-hint,.dr-callout-important{--dr-c-c:#0e7490;--dr-c-bg:rgba(14,116,144,.09);--dr-c-i:"★"}
.dr-callout-success,.dr-callout-check,.dr-callout-done{--dr-c-c:#1a7f37;--dr-c-bg:rgba(26,127,55,.09);--dr-c-i:"✔"}
.dr-callout-question,.dr-callout-help,.dr-callout-faq{--dr-c-c:#b45309;--dr-c-bg:rgba(180,83,9,.09);--dr-c-i:"?"}
.dr-callout-warning,.dr-callout-caution,.dr-callout-attention{--dr-c-c:#c2410c;--dr-c-bg:rgba(194,65,12,.09);--dr-c-i:"⚠"}
.dr-callout-failure,.dr-callout-fail,.dr-callout-missing{--dr-c-c:#b91c1c;--dr-c-bg:rgba(185,28,28,.09);--dr-c-i:"✘"}
.dr-callout-danger,.dr-callout-error{--dr-c-c:#b91c1c;--dr-c-bg:rgba(185,28,28,.09);--dr-c-i:"⚡"}
.dr-callout-bug{--dr-c-c:#b91c1c;--dr-c-bg:rgba(185,28,28,.09);--dr-c-i:"🐛"}
.dr-callout-example{--dr-c-c:#6d28d9;--dr-c-bg:rgba(109,40,217,.09);--dr-c-i:"☰"}
.dr-callout-quote,.dr-callout-cite{--dr-c-c:#525252;--dr-c-bg:rgba(82,82,82,.09);--dr-c-i:"❝"}
.dr-md a.dr-wiki,.dr-ww a.dr-wiki{color:var(--dsw-alias-label-accent,#2b6cb0);text-decoration:none;border-bottom:1px solid rgba(43,108,176,.35);cursor:pointer}
.dr-md a.dr-wiki:hover,.dr-ww a.dr-wiki:hover{border-bottom-color:currentColor}
.dr-wiki-embed{color:var(--dsw-alias-label-secondary,#555)}
.dr-embed{border:1px solid var(--dsw-alias-border-l2,#ddd);border-radius:8px;padding:6px 12px 8px;margin:6px 0;background:var(--dsw-alias-bg-layer-1,#fff)}
.dr-embed-title{display:inline-block;font-size:12px;color:var(--dsw-alias-label-accent,#2b6cb0);text-decoration:none;margin:2px 0 4px}
.dr-preview{position:fixed;z-index:70;width:min(380px,86vw);max-height:440px;overflow:auto;overscroll-behavior:contain;box-sizing:border-box;padding:10px 12px;background:var(--dsw-alias-bg-layer-1,#fff);color:var(--dsw-alias-label-primary,#1a1a1a);border:1px solid var(--dsw-alias-border-l2,#ddd);border-radius:8px;box-shadow:0 10px 30px rgba(0,0,0,.2);font-size:13px;line-height:1.55}
.dr-preview .dr-md{padding:0;min-width:0;font-size:13px;overflow:visible}
.dr-preview .dr-embed{border:0;padding:0;margin:0;background:none}
.dr-preview .dr-embed-body>:first-child{margin-top:0}
.dr-preview .dr-embed-body>:last-child{margin-bottom:0}
.dr-preview-status{color:var(--dsw-alias-label-tertiary,#777);font-size:12px;margin-top:6px}
.dr-embed-body>:last-child{margin-bottom:0}
.dr-embed-body .dr-embed{margin:4px 0}
.dr-embed-body img,.dr-embed-inline img{max-width:100%;border-radius:6px}
.dr-embed-inline{display:inline-block}
.dr-embed-file{font-size:13px}
article.dr-ww .dr-ww-embed{cursor:text;box-sizing:border-box}
article.dr-ww .dr-ww-embed .dr-embed{margin:0}
.dr-wiki-ac{background:var(--dsw-alias-bg-layer-1,#fff);border:1px solid var(--dsw-alias-border-l2,#ddd);border-radius:8px;box-shadow:0 6px 20px rgba(0,0,0,.14);padding:4px;min-width:180px;max-width:320px;max-height:26vh;overflow:auto;box-sizing:border-box;font-size:12.5px;line-height:1.4}
.dr-wiki-ac-item{display:flex;gap:8px;align-items:baseline;padding:4px 8px;border-radius:5px;cursor:pointer;white-space:nowrap;overflow:hidden;color:var(--dsw-alias-label-primary)}
.dr-wiki-ac-item.is-active,.dr-wiki-ac-item:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(128,128,128,.08))}
.dr-wiki-ac-name{overflow:hidden;text-overflow:ellipsis}
.dr-wiki-ac-rel{color:var(--dsw-alias-label-tertiary);font-size:11px;flex:none;max-width:45%;overflow:hidden;text-overflow:ellipsis}
.dr-insert-menu{background:var(--dsw-alias-bg-layer-1,#fff);border:1px solid var(--dsw-alias-border-l2,#ddd);border-radius:10px;box-shadow:0 8px 24px rgba(0,0,0,.14);padding:6px;min-width:160px;display:flex;flex-direction:column;box-sizing:border-box}
.dr-insert-title{font-size:12px;color:var(--dsw-alias-label-tertiary,#999);padding:4px 10px 6px}
.dr-insert-item{text-align:left;background:none;border:0;font:inherit;font-size:13px;color:inherit;padding:6px 10px;border-radius:6px;cursor:pointer}
.dr-insert-item:hover,.dr-insert-item:focus-visible{background:var(--dsw-alias-interactive-bg-hover,rgba(128,128,128,.08));outline:none}
.dr-md .dr-task-text,.dr-ww li.dr-task-done>.dr-ww-line{color:var(--dsw-alias-label-secondary,#555);text-decoration:line-through} /* the item's OWN text: a strike on the <li> would reach its nested lists */
.dr-md .dr-fn-ref{font-size:.72em;line-height:0}
.dr-md .dr-fn-ref a,.dr-md .dr-fn-back{text-decoration:none;color:var(--dsw-alias-label-accent,var(--dsw-alias-label-primary))}
.dr-md .dr-fn-def{font-size:.86em;color:var(--dsw-alias-label-secondary);margin:.4em 0;padding-left:1.8em;text-indent:-1.8em}
.dr-md .dr-fn-label{color:var(--dsw-alias-label-tertiary)}
.dr-md details.dr-frontmatter{margin:0 0 1em;border:.5px solid var(--dsw-alias-border-l2);border-radius:6px;background:var(--dsw-alias-bg-layer-2);font-size:.86em}
.dr-md details.dr-frontmatter summary{cursor:pointer;padding:5px 10px;color:var(--dsw-alias-label-secondary);user-select:none}
.dr-md .dr-fm-rows{padding:2px 10px 8px;display:grid;grid-template-columns:auto 1fr;gap:3px 12px}
.dr-md .dr-fm-key{color:var(--dsw-alias-label-tertiary);white-space:nowrap}
.dr-md .dr-fm-val{color:var(--dsw-alias-label-primary);overflow-wrap:anywhere}
.dr-md .dr-fm-chip{display:inline-block;margin-right:6px}
.dr-md .dr-frontmatter-static{margin:0 0 1em;padding:5px 10px;border:.5px solid var(--dsw-alias-border-l2);border-radius:6px;background:var(--dsw-alias-bg-layer-2);font-size:.86em;color:var(--dsw-alias-label-secondary)}
`;

		// ---------- icons ----------
		const Glyph = {
			file: (s) => h('svg', { viewBox: '0 0 16 16', width: s, height: s, 'aria-hidden': true },
				h('path', { fill: 'currentColor', d: 'M4 1.5A1.5 1.5 0 0 0 2.5 3v10A1.5 1.5 0 0 0 4 14.5h8A1.5 1.5 0 0 0 13.5 13V5.207L9.793 1.5H4Zm5.5.707L12.793 5.5H9.5V2.207Z' })),
			dir: (s) => h('svg', { viewBox: '0 0 16 16', width: s, height: s, 'aria-hidden': true },
				h('path', { fill: 'currentColor', d: 'M1.5 3A1.5 1.5 0 0 1 3 1.5h3.086a1.5 1.5 0 0 1 1.06.44l.915.914a.5.5 0 0 0 .353.146H13A1.5 1.5 0 0 1 14.5 4.5v8A1.5 1.5 0 0 1 13 14H3a1.5 1.5 0 0 1-1.5-1.5V3Z' })),
			pencil: () => h('svg', { viewBox: '0 0 16 16', 'aria-hidden': true, fill: 'none', stroke: 'currentColor', strokeWidth: 1.3, strokeLinecap: 'round', strokeLinejoin: 'round' },
				h('path', { d: 'm11.8 2.7 1.5 1.5a1.2 1.2 0 0 1 0 1.7L6.2 13H3v-3.2l7.1-7.1a1.2 1.2 0 0 1 1.7 0Z' }),
				h('path', { d: 'm9.6 3.9 2.5 2.5' })),
			quote: (s) => h('svg', { viewBox: '0 0 16 16', width: s, height: s, 'aria-hidden': true, fill: 'currentColor' },
				h('path', { d: 'M4 3h2.2v7.5a2.5 2.5 0 0 1-2.5 2.5H3V11h.7a.7.7 0 0 0 .7-.7V3Zm5.8 0H12v7.5a2.5 2.5 0 0 1-2.5 2.5H8.8V11h.7a.7.7 0 0 0 .7-.7V3Z' })),
			copy: (s) => h('svg', { viewBox: '0 0 16 16', width: s, height: s, 'aria-hidden': true, fill: 'none', stroke: 'currentColor', strokeWidth: 1.3, strokeLinejoin: 'round' },
				h('rect', { x: 5.5, y: 5.5, width: 8, height: 8, rx: 1.5 }),
				h('path', { d: 'M10.5 3.5v-.5A1.5 1.5 0 0 0 9 .5H3.5A1.5 1.5 0 0 0 2 2v6a1.5 1.5 0 0 0 1.5 1.5H4', transform: 'translate(0 1)' })),
			search: (s) => h('svg', { viewBox: '0 0 16 16', width: s, height: s, 'aria-hidden': true, fill: 'none', stroke: 'currentColor', strokeWidth: 1.4, strokeLinecap: 'round' },
				h('circle', { cx: 7, cy: 7, r: 4.2 }),
				h('line', { x1: 10.2, y1: 10.2, x2: 14, y2: 14 })),
			translateG: (s) => h('svg', { viewBox: '0 0 16 16', width: s, height: s, 'aria-hidden': true },
				h('text', { x: 1.5, y: 12, fontSize: 9, fontWeight: 700, fill: 'currentColor', fontFamily: 'Georgia, serif' }, 'A'),
				h('text', { x: 8.5, y: 12, fontSize: 9, fontWeight: 700, fill: 'currentColor', fontFamily: 'inherit' }, '文')),
			ai: (s) => h('svg', { viewBox: '0 0 16 16', width: s, height: s, 'aria-hidden': true, fill: 'currentColor' },
				h('path', { d: 'M6.5 1.5 7.9 5.1 11.5 6.5 7.9 7.9 6.5 11.5 5.1 7.9 1.5 6.5 5.1 5.1ZM12.5 7 13.4 8.6 15 9.5 13.4 10.4 12.5 12 11.6 10.4 10 9.5 11.6 8.6Z' })),
	note: () => h('svg', { viewBox: '0 0 16 16', 'aria-hidden': true, fill: 'none', stroke: 'currentColor', strokeWidth: 1.3, strokeLinecap: 'round', strokeLinejoin: 'round' },
		h('path', { d: 'M9.5 1.5H4A1.5 1.5 0 0 0 2.5 3v10A1.5 1.5 0 0 0 4 14.5h8a1.5 1.5 0 0 0 1.5-1.5V5.5z' }),
		h('path', { d: 'M9.5 1.5v4h4' }),
		h('path', { d: 'M8 7.5v5M5.5 10h5' })),
			sliders: (s) => h('svg', { viewBox: '0 0 24 24', width: s, height: s, 'aria-hidden': true, fill: 'none', stroke: 'currentColor', strokeWidth: 2, strokeLinecap: 'round' },
				h('line', { x1: 4, y1: 21, x2: 4, y2: 14 }), h('line', { x1: 4, y1: 10, x2: 4, y2: 3 }),
				h('line', { x1: 12, y1: 21, x2: 12, y2: 12 }), h('line', { x1: 12, y1: 8, x2: 12, y2: 3 }),
				h('line', { x1: 20, y1: 21, x2: 20, y2: 16 }), h('line', { x1: 20, y1: 12, x2: 20, y2: 3 }),
				h('line', { x1: 1, y1: 14, x2: 7, y2: 14 }), h('line', { x1: 9, y1: 8, x2: 15, y2: 8 }),
				h('line', { x1: 17, y1: 16, x2: 23, y2: 16 })),
			folder: (s) => h('svg', { viewBox: '0 0 16 16', width: s, height: s, 'aria-hidden': true }, h('path', { fill: 'currentColor', d: 'M1.5 3A1.5 1.5 0 0 1 3 1.5h3.086a1.5 1.5 0 0 1 1.06.44l.915.914a.5.5 0 0 0 .353.146H13A1.5 1.5 0 0 1 14.5 4.5v8A1.5 1.5 0 0 1 13 14H3a1.5 1.5 0 0 1-1.5-1.5V3Z' })),
			folderPlus: (s) => h('svg', { viewBox: '0 0 16 16', width: s, height: s, 'aria-hidden': true }, h('path', { fill: 'currentColor', d: 'M1.5 3A1.5 1.5 0 0 1 3 1.5h3.086a1.5 1.5 0 0 1 1.06.44l.915.914a.5.5 0 0 0 .353.146H13A1.5 1.5 0 0 1 14.5 4.5v3.02a4.5 4.5 0 0 0-1.5-.32V4.5H3v8a.5.5 0 0 0 .5.5h3.02c.086.53.24 1.035.45 1.5H3a1.5 1.5 0 0 1-1.5-1.5V3Z' }), h('path', { fill: 'currentColor', d: 'M11.5 8a3.5 3.5 0 1 0 0 7 3.5 3.5 0 0 0 0-7Zm.75 4.25v1h-1.5v-1h-1v-1.5h1v-1h1.5v1h1v1.5h-1Z' })),
			filePlus: (s) => h('svg', { viewBox: '0 0 16 16', width: s, height: s, 'aria-hidden': true }, h('path', { fill: 'currentColor', d: 'M4 1.5A1.5 1.5 0 0 0 2.5 3v10A1.5 1.5 0 0 0 4 14.5h2.02a5.5 5.5 0 0 1-.52-1.5H4V3h4.2L12 6.8v1.02c.54.13 1.04.33 1.5.6V6L9.8 1.5H4Z' }), h('path', { fill: 'currentColor', d: 'M11.5 8.5a3.5 3.5 0 1 0 0 7 3.5 3.5 0 0 0 0-7Zm.75 4.25v1h-1.5v-1h-1v-1.5h1v-1h1.5v1h1v1.5h-1Z' })),
						clock: (s) => h('svg', { viewBox: '0 0 16 16', width: s, height: s, 'aria-hidden': true, fill: 'none', stroke: 'currentColor', strokeWidth: 1.3, strokeLinecap: 'round' }, h('circle', { cx: 8, cy: 8, r: 6.2 }), h('path', { d: 'M8 4.8V8l2.2 1.6' })),
						today: (s) => h('svg', { viewBox: '0 0 16 16', width: s, height: s, 'aria-hidden': true, fill: 'none', stroke: 'currentColor', strokeWidth: 1.3, strokeLinejoin: 'round', strokeLinecap: 'round' }, h('rect', { x: 2.2, y: 3.2, width: 11.6, height: 10.6, rx: 1.4 }), h('path', { d: 'M2.4 6.4h11.2M5.4 2v2.4M10.6 2v2.4' }), h('circle', { cx: 8, cy: 10.2, r: 1.1, fill: 'currentColor', stroke: 'none' })),
			folderLine: (s) => h('svg', { viewBox: '0 0 16 16', width: s, height: s, 'aria-hidden': true, fill: 'none', stroke: 'currentColor', strokeWidth: 1.3, strokeLinejoin: 'round' }, h('path', { d: 'M1.9 4.2V12a1.2 1.2 0 0 0 1.2 1.2h9.8A1.2 1.2 0 0 0 14.1 12V5.6a1.2 1.2 0 0 0-1.2-1.2H7.6L6.2 2.9H3.1a1.2 1.2 0 0 0-1.2 1.3Z' })),
			chev: (s) => h('svg', { viewBox: '0 0 8 8', width: s, height: s, 'aria-hidden': true, fill: 'currentColor' }, h('path', { d: 'M1.6 1.1 6.2 4 1.6 6.9Z' })),
			// v1.0.124: a line chevron to the right — the outline column's toggle (a text '›' sat ~2px low in its box, whatever the font)
			chevron: (s) => h('svg', { viewBox: '0 0 16 16', width: s, height: s, 'aria-hidden': true, fill: 'none', stroke: 'currentColor', strokeWidth: 1.5, strokeLinecap: 'round', strokeLinejoin: 'round' }, h('path', { d: 'm6 3.5 4.5 4.5L6 12.5' })),
			sidebar: (s) => h('svg', { viewBox: '0 0 16 16', width: s, height: s, 'aria-hidden': true, fill: 'none', stroke: 'currentColor', strokeWidth: 1.3 }, h('rect', { x: 1.8, y: 2.5, width: 12.4, height: 11, rx: 1.6 }), h('line', { x1: 5.6, y1: 2.5, x2: 5.6, y2: 13.5 })) ,
			// v1.0.80: the right-sidebar panel (the `sidebar` glyph mirrored) — "read in the right sidebar"
			rightbar: (s) => h('svg', { viewBox: '0 0 16 16', width: s, height: s, 'aria-hidden': true, fill: 'none', stroke: 'currentColor', strokeWidth: 1.3 }, h('rect', { x: 1.8, y: 2.5, width: 12.4, height: 11, rx: 1.6 }), h('line', { x1: 10.4, y1: 2.5, x2: 10.4, y2: 13.5 })),
			logo: (s) => h('svg', { viewBox: '0 0 64 64', width: s, height: s, 'aria-hidden': true },
				h('rect', { x: 6, y: 10, width: 40, height: 44, rx: 4, fill: '#4a8fd4' }),
				h('rect', { x: 12, y: 16, width: 30, height: 36, rx: 2, fill: '#f4f8fc' }),
				h('rect', { x: 17, y: 22, width: 20, height: 2.6, rx: 1.3, fill: '#9db8d2' }),
				h('rect', { x: 17, y: 29, width: 20, height: 2.6, rx: 1.3, fill: '#9db8d2' }),
				h('rect', { x: 17, y: 36, width: 12, height: 2.6, rx: 1.3, fill: '#9db8d2' }),
				h('path', { d: 'M14 10c4-3 9-3 13 0v44c-4-3-9-3-13 0z', fill: '#3a76b0', opacity: .9 }),
				h('circle', { cx: 46, cy: 42, r: 11, fill: '#fff', stroke: '#2f5f8f', strokeWidth: 3 }),
				h('line', { x1: 54, y1: 50, x2: 60, y2: 56, stroke: '#2f5f8f', strokeWidth: 4, strokeLinecap: 'round' }),
				h('circle', { cx: 46, cy: 42, r: 6, fill: 'none', stroke: '#4a8fd4', strokeWidth: 2.4 })),
		};
		const kindGlyph = (kind, s = 14) => {
			if (kind === 'pdf') return h('svg', { viewBox: '0 0 16 16', width: s, height: s, 'aria-hidden': true }, h('path', { fill: '#c0504d', d: 'M4 1.5A1.5 1.5 0 0 0 2.5 3v10A1.5 1.5 0 0 0 4 14.5h8A1.5 1.5 0 0 0 13.5 13V5.2L9.8 1.5H4Zm6 .7L12.8 5.5H10V2.2ZM5.6 8.2h1c.2 1.4.5 2.4.9 3 .2-1.2.3-2.4.4-3.7l1.2-.1c-.1 1.9-.4 3.5-.8 4.9-.3 1.1-.9 1.8-1.7 2.1l-.7-1c.5-.2.9-.6 1.1-1.1-.5-.8-.9-2-1.2-3.4l-.2-.7Z' }));
			if (kind === 'markdown') return h('svg', { viewBox: '0 0 16 16', width: s, height: s, 'aria-hidden': true }, h('path', { fill: '#4a7db5', d: 'M2.5 4h11A1.5 1.5 0 0 1 15 5.5v5A1.5 1.5 0 0 1 13.5 12h-11A1.5 1.5 0 0 1 1 10.5v-5A1.5 1.5 0 0 1 2.5 4Zm1.2 6h1.4V7.2l1.3 1.6 1.3-1.6V10h1.4V6H8.1L6.4 8 4.7 6H3.7v4Zm7.5 0h1.5V6h-1.5L10 7.5 10.7 8.6 11.2 8v2Z' }));
			if (kind === 'docx') return h('svg', { viewBox: '0 0 16 16', width: s, height: s, 'aria-hidden': true }, h('path', { fill: '#3a6ea5', d: 'M9 1H3.5A1.5 1.5 0 0 0 2 2.5v11A1.5 1.5 0 0 0 3.5 15h9a1.5 1.5 0 0 0 1.5-1.5V6L9 1Zm0 1.7L12.4 6H9V2.7ZM5.2 11.8c.8-.5 1.3-1.2 1.7-2.2.2.9.5 1.7.9 2.3l-.9.6c-.2-.4-.4-.9-.6-1.5-.3.6-.6 1.1-1 1.5l-.9-.4.8-1.9H4.4v-.9h1.7L5.2 7l.8-.3.4 1.2h.8l.4-1.2.8.3-.4 1.2h1.4v.9H8.7l.7 1.8c.3-.5.5-1 .7-1.6l.9.5c-.3.7-.6 1.3-1 1.8.4.3.8.5 1.3.6l-.5 1c-.7-.2-1.3-.5-1.8-1-.5.4-1.1.7-1.8.9l-.4-.9Z' }));
			if (kind === 'image') return h('svg', { viewBox: '0 0 16 16', width: s, height: s, 'aria-hidden': true }, h('path', { fill: '#5b8c5a', d: 'M2.5 3h11A1.5 1.5 0 0 1 15 4.5v7a1.5 1.5 0 0 1-1.5 1.5h-11A1.5 1.5 0 0 1 1 11.5v-7A1.5 1.5 0 0 1 2.5 3Zm0 1.5v5.1l2.6-2.6 2 2L9.8 6l3.7 3.7v-5a.1.1 0 0 0-.1-.2H2.6a.1.1 0 0 0-.1.2ZM5.5 6a1 1 0 1 0 0-2 1 1 0 0 0 0 2Z' }));
			if (kind === 'office') return h('svg', { viewBox: '0 0 16 16', width: s, height: s, 'aria-hidden': true },
				h('rect', { fill: '#d9730d', rx: 2.5, x: 1, y: 1, width: 14, height: 14 }),
				h('path', { fill: '#fff', d: 'M3.5 5.5h4.4v1.2H6.6v4.3H5V6.7H3.5v-1.2Zm5.6 0h1.5l1 1.9 1-1.9H14l-1.7 3 1.8 3.4h-1.6l-1.1-2-1.1 2H7.9L9.7 8.6 8 5.5Z' }));
			return Glyph.file(s);
		};

		// ---------- shared bits ----------
		const Btn = ({ title, onClick, disabled, pressed, children, icon, instantTip, ...rest }) => {
			const inBar = useContext(InstantTipCtx); // v1.0.125: inside a view bar the row shows the instant bubble for every button
			return h('button', {
			className: `dr-btn${icon ? ' dr-btn--icon' : ''}`,
			title: instantTip || inBar ? undefined : title, // instant tooltip replaces the delayed native one
			'aria-label': title, 'aria-pressed': pressed,
			...rest, onClick, disabled,
			}, children);
		};

		/** Instant hover tooltip (shared). Native `title` has a ~1s browser delay,
		 * which reads as "broken" on small icon buttons — render a fixed-position
		 * div instead, styled with the platform's dark tooltip tokens (same look
		 * as the app's own bubbles: high contrast, reads as a floating overlay).
		 * The div is appended directly to document.body (imperative DOM, no
		 * react-dom dependency) at max z-index: app-shell ancestors of the panel
		 * (transforms/containment in the layout) turn `position:fixed` into
		 * container-relative coordinates and stack it under sibling layers — at
		 * body level it is true-viewport and above every in-panel layer.
		 * `anchor`: 'above' (default) | 'below' (selection bar over document
		 * content) | 'left' | 'right' (beside the button, vertically centered —
		 * the pattern the platform's own side-panel toggles use; the toolbar's
		 * right-side icons anchor left, the left-most rename button anchors
		 * right). After mounting, the bubble is clamped into the viewport, and
		 * above-placement is pushed down when there is no headroom. mouseover/out
		 * (bubbling) delegate reliably everywhere; the relatedTarget guard skips
		 * moves between the button and its own svg glyph so the tooltip never
		 * flickers. */
		function useTip(anchor = 'above', pick = null) {
			const [tip, setTip] = useState(null); // { text, x, y } viewport coords
			const pointerDown = useRef(false); // v1.0.125: a press hides the bubble, and the focus a press gives does not bring it back at once (a menu opens under the button then)
			// `xFrom` (optional, side anchors): (el) => element whose edge replaces
			// the hovered element's for the X coordinate — the toolbar's right-side
			// icons pass the path input so ALL their bubbles share ONE fixed slot:
			// the bubble's right border sits EXACTLY on the input's right border,
			// whichever of the three icons is hovered. A detached/zero-size anchor
			// (mid-remount hover) falls back to an 8px gap beside the hovered
			// element, and callers back the ref with a live DOM re-query.
			const place = (el, text, xFrom) => {
				const r = el.getBoundingClientRect();
				let xr = null;
				try { const t = xFrom?.(el); const tr = t?.getBoundingClientRect?.(); if (tr && tr.width > 0) xr = tr; } catch { /* anchor unavailable */ }
				const x = anchor === 'left' ? (xr ? xr.right : r.left - 8) : anchor === 'right' ? (xr ? xr.left : r.right + 8) : r.left + r.width / 2;
				const y = (anchor === 'left' || anchor === 'right') ? r.top + r.height / 2 : anchor === 'below' ? r.bottom + 6 : r.top;
				// dedupe: mouseover re-fires when the cursor crosses the button's
				// own svg glyph (bubbling) — an unchanged {text,x,y} must not
				// re-render, or the tooltip element is destroyed and recreated on
				// every internal move (DOM churn + visible flicker).
				setTip((prev) => (prev && prev.text === text && prev.x === x && prev.y === y) ? prev : { text, x, y });
			};
			// `pick` (v1.0.125): for a handler set on a CONTAINER — which element the pointer is over (the row's button),
			// null when none; `text` may then be a function of that element. Without `pick` the handler's own element is the anchor.
			const hoverProps = (text, xFrom) => {
				const resolve = (ev) => {
					if (!pick) return ev.currentTarget;
					try { return pick(ev) ?? null; } catch { return null; }
				};
				const label = (el) => (typeof text === 'function' ? String(text(el) ?? '') : String(text ?? ''));
				return {
					onMouseOver: (ev) => { const el = resolve(ev); if (!el) return; const t = label(el); if (t) place(el, t, xFrom); },
					onMouseOut: (ev) => { const el = resolve(ev); if (el && !el.contains(ev.relatedTarget)) setTip(null); },
					onMouseDown: () => { pointerDown.current = true; setTip(null); },
					onMouseUp: () => { pointerDown.current = false; },
					onMouseLeave: () => { pointerDown.current = false; setTip(null); }, // v1.0.129 (regression): a press that ends OUTSIDE the row never sees its mouseup — the flag stayed set, and a later keyboard focus showed no bubble until the next click inside the row
				onFocus: (ev) => { if (pointerDown.current) return; const el = resolve(ev); if (!el) return; const t = label(el); if (t) place(el, t, xFrom); },
					onBlur: () => setTip(null),
				};
			};
			useEffect(() => {
				if (!tip) return undefined;
				const variant = { below: 'dr-tip--below', left: 'dr-tip--side-l', right: 'dr-tip--side-r' }[anchor] ?? '';
				const el = document.createElement('div');
				el.className = `dr-tip${variant ? ` ${variant}` : ''}`;
				el.style.left = `${tip.x}px`;
				el.style.top = `${tip.y}px`;
				el.textContent = tip.text;
				document.body.appendChild(el);
				// clamp into the viewport AFTER mounting (needs real metrics).
				// anchor-aware: for side-l `x` is the bubble's RIGHT edge (the
				// shared slot line) — only the LEFT edge may need protecting, so
				// max-x is vw-4, NOT vw-w-4 (the old form pulled long-label
				// bubbles off the slot line whenever the panel sat near the
				// window's right edge, breaking the right-border alignment).
				// side-r's x is the LEFT edge; centered anchors are midpoints.
				const w = el.offsetWidth, hh = el.offsetHeight;
				const vw = document.documentElement?.clientWidth || window.innerWidth || 0;
				if (w && vw) {
					const minX = anchor === 'left' ? w + 4 : anchor === 'right' ? 4 : w / 2 + 4;
					const maxX = Math.max(minX, anchor === 'left' ? vw - 4 : anchor === 'right' ? vw - w - 4 : vw - w / 2 - 4);
					const x = Math.min(Math.max(tip.x, minX), maxX);
					if (x !== tip.x) el.style.left = `${x}px`;
				}
				if (anchor === 'above' && hh && tip.y - hh - 6 < 4) el.style.top = `${hh + 10}px`;
				return () => { el.remove(); };
			}, [tip, anchor]);
			return { hoverProps, hide: () => setTip(null), node: null };
		}

		/** Collapsed-notes-sidebar expand toggle: the panel provides it via
		 * context, and every view's ViewBar renders it as the row's FIRST child —
		 * inline with the search box, perfectly aligned, no floating offsets. */
		const SideExpandCtx = React.createContext(null);
		/** v1.0.89: the collapsed CONTENT column's expand toggle — same arrangement
		 * as SideExpandCtx, rendered right after it. It used to float absolutely over
		 * the stage's top-left corner, on top of the first row's highlight in the
		 * WYSIWYG editor (user screenshot 2026-11-27). */
		const TocExpandCtx = React.createContext(null);
		/** v1.0.75: the panel's handle on the mounted editor's inline-AI adapter
		 * (getSelection / before / replace). Provided by the reader panel, filled in
		 * by EditorPane (source) and WysiwygPane; null while reading. */
		const AiEditorCtx = React.createContext(null);
		/** v1.0.125: true inside a view bar — its buttons show the instant bubble (the row's own handlers) and carry no native title */
		const InstantTipCtx = React.createContext(false);
		function ViewBar({ children }) {
			const expand = useContext(SideExpandCtx);
			const tocExpand = useContext(TocExpandCtx);
			// v1.0.125 (a reader's request): every button in the row — the search's, the font's, the toggles the panel drops in — shows
			// the same instant bubble the title bar's icons show, here right under the button. One set of handlers on the row does it
			// for all of them, whatever is mounted into the row later; the bubble's text is the button's name (aria-label).
			const { hoverProps } = useTip('below', (ev) => ev.target?.closest?.('button') ?? null);
			const tip = hoverProps((el) => el.getAttribute('aria-label') || el.getAttribute('title') || '');
			return h(InstantTipCtx.Provider, { value: true },
				h('div', { className: 'dr-viewbar', onMouseOver: tip.onMouseOver, onMouseOut: tip.onMouseOut, onMouseDown: tip.onMouseDown, onMouseUp: tip.onMouseUp, onMouseLeave: tip.onMouseLeave, onFocus: tip.onFocus, onBlur: tip.onBlur }, expand, tocExpand, children));
		}

		/** Scroll-position persistence for a scroll container, per path.
		 * `enabled` must be false while the scroll container is not mounted
		 * (loading / edit mode): the container only appears after async content
		 * is ready, so a mount-time-only effect would bind to nothing. */
		function useScrollRestore(path, scrollRef, extra, enabled = true, initialScroll) {
			const initial = useRef(initialScroll);
			const extraRef = useRef(extra);
			extraRef.current = extra;
			useEffect(() => {
				if (!enabled) return undefined;
				const el = scrollRef.current;
				if (!el) return undefined;
				const saved = initial.current == null ? getPos(path) : { scrollTop: initial.current };
				initial.current = undefined;
				if (saved && typeof saved.scrollTop === 'number') {
					requestAnimationFrame(() => { el.scrollTop = saved.scrollTop; });
				}
				let timer;
				const onScroll = () => {
					clearTimeout(timer);
					timer = setTimeout(() => savePos(path, { ...extraRef.current(), scrollTop: Math.round(el.scrollTop) }), 300);
				};
				el.addEventListener('scroll', onScroll, { passive: true });
				return () => {
					clearTimeout(timer);
					el.removeEventListener('scroll', onScroll);
					// flush the very last position instead of losing the final <300ms —
					// but never persist a zero from an already-emptied container
					if (el.scrollHeight > el.clientHeight + 50) {
						savePos(path, { ...extraRef.current(), scrollTop: Math.round(el.scrollTop) });
					}
				};
			}, [path, enabled]);
		}

		// ---------- DOM search (markdown / text) ----------
		const MAX_MARKS = 5000;
		/**
		 * Installs a TreeWalker highlighter over `contentRef`.
		 * Returns { run(query, dir), clear() } operating on the live DOM.
		 * Callbacks are kept in refs so `run`/`clear` identities are stable —
		 * otherwise a parent re-render re-runs the cleanup and wipes highlights.
		 */
		function useDomSearch(contentRef, onCount, onStatus, t) {
			const marksRef = useRef([]);
			const indexRef = useRef(-1);
			const activeRef = useRef(null);
			const onCountRef = useRef(onCount);
			onCountRef.current = onCount;
			const onStatusRef = useRef(onStatus);
			onStatusRef.current = onStatus;
			const tRef = useRef(t);
			tRef.current = t;
			const setActive = (mark) => {
				if (activeRef.current && activeRef.current.parentNode) activeRef.current.classList.remove('active');
				activeRef.current = mark;
				mark.classList.add('active');
				mark.scrollIntoView({ block: 'center', behavior: 'smooth' });
			};
			const clear = useCallback(() => {
				// v1.0.129 (the fourth review): ONE mutation per parent. Per mark, a replaceChild and a normalize each walked all of the
				// parent's children — a big text chunk holding thousands of marks took 25 seconds to clear (and the replaces alone 6.7 s)
				const parents = new Map();
				for (const mark of marksRef.current) {
					const parent = mark.parentNode;
					if (!parent) continue;
					if (!parents.has(parent)) parents.set(parent, new Set());
					parents.get(parent).add(mark);
				}
				for (const [parent, marks] of parents) {
					const fragment = document.createDocumentFragment();
					for (const kid of [...parent.childNodes]) fragment.appendChild(marks.has(kid) ? document.createTextNode(kid.textContent || '') : kid); // a copy: the list is live
					parent.replaceChildren(fragment);
					parent.normalize();
				}
				marksRef.current = [];
				indexRef.current = -1;
				activeRef.current = null;
				onCountRef.current?.(0, -1);
			}, []);
			const run = useCallback((query, dir) => {
				const root = contentRef.current;
				if (!root) return;
				if (marksRef.current.length || indexRef.current >= 0) clear();
				const needle = query.trim();
				if (!needle) return;
				const matcher = new RegExp(needle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi');
				const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
					acceptNode(node) {
						if (!node.nodeValue || !node.nodeValue.trim()) return NodeFilter.FILTER_REJECT;
						const parent = node.parentElement;
						if (!parent || parent.closest('mark.dr-mark,style,script,noscript')) return NodeFilter.FILTER_REJECT;
						return NodeFilter.FILTER_ACCEPT;
					},
				});
				const nodes = [];
				while (walker.nextNode()) nodes.push(walker.currentNode);
				matcher.lastIndex = 0;
				let truncated = false;
				for (const node of nodes) {
					if (truncated) break;
					const value = node.nodeValue;
					if (!value || !matcher.test(value)) continue;
					matcher.lastIndex = 0;
					const fragment = document.createDocumentFragment();
					let last = 0;
					let match;
					while ((match = matcher.exec(value)) !== null) {
						if (marksRef.current.length >= MAX_MARKS) { truncated = true; break; }
						if (match.index > last) fragment.appendChild(document.createTextNode(value.slice(last, match.index)));
						const mark = document.createElement('mark');
						mark.className = 'dr-mark';
						mark.textContent = value.slice(match.index, match.index + match[0].length);
						fragment.appendChild(mark);
						marksRef.current.push(mark);
						last = match.index + match[0].length;
					}
					if (last < value.length) fragment.appendChild(document.createTextNode(value.slice(last)));
					node.parentNode.replaceChild(fragment, node);
				}
				if (truncated) onStatusRef.current?.(tRef.current('panel.searchTruncated'));
				if (marksRef.current.length === 0) { onCountRef.current?.(0, -1); return; }
				const total = marksRef.current.length;
				const focus = (index) => {
					const normalized = ((index % total) + total) % total;
					indexRef.current = normalized;
					setActive(marksRef.current[normalized]);
					onCountRef.current?.(total, normalized);
				};
				focus(dir < 0 ? total - 1 : 0);
			}, []);
			useEffect(() => clear, [clear]);
			return {
				run,
				clear,
				navigate: (dir) => {
					if (marksRef.current.length === 0) return;
					const total = marksRef.current.length;
					const next = indexRef.current < 0 ? 0 : indexRef.current + dir;
					const normalized = ((next % total) + total) % total;
					indexRef.current = normalized;
					setActive(marksRef.current[normalized]);
					onCountRef.current?.(total, normalized);
				},
			};
		}

		function SearchControls({ t, query, setQuery, count, index, onEnter, onPrev, onNext, disabled, matchCase, onMatchCase, showReplace, onShowReplace, onReplace, onReplaceAll, inputRef }) {
			const [repl, setRepl] = useState(''); // v1.0.90: the replacement text
			return h(React.Fragment, null,
				onMatchCase ? h(Btn, { title: t('panel.searchMatchCase'), pressed: matchCase === true, onClick: onMatchCase, 'data-doc-reader-search-case': matchCase ? '1' : '0' }, 'Aa') : null,
				h('input', {
					ref: inputRef, type: 'search', value: query, placeholder: t('panel.search'), disabled,
					onChange: (e) => setQuery(e.target.value),
					onKeyDown: (e) => { if (e.key === 'Enter' && !e.isComposing && e.keyCode !== 229) { e.preventDefault(); onEnter(e.shiftKey ? -1 : 1); } },
				}),
				h(Btn, { title: t('panel.searchPrev'), onClick: onPrev, disabled: disabled || count === 0 }, '‹'),
				h(Btn, { title: t('panel.searchNext'), onClick: onNext, disabled: disabled || count === 0 }, '›'),
				h('span', { className: 'dr-count' }, count > 0 ? `${index + 1}/${count}` : (query ? '0/0' : '')),
				onShowReplace ? h(Btn, { title: t('panel.searchReplace'), pressed: showReplace === true, onClick: onShowReplace, 'data-doc-reader-search-replace': showReplace ? '1' : '0' }, t('panel.searchReplace')) : null,
				showReplace ? h(React.Fragment, null,
					h('textarea', { // a textarea: a replacement may hold line breaks (an <input> dropped them silently)
						rows: 1, value: repl, placeholder: t('panel.replaceWith'), 'aria-label': t('panel.replaceWith'), className: 'dr-replace-input', 'data-doc-reader-replace-input': '1',
						onChange: (e) => setRepl(e.target.value),
						onKeyDown: (e) => { if (e.key === 'Enter' && !e.isComposing && e.keyCode !== 229) { e.preventDefault(); onReplace?.(repl); } },
					}),
					h(Btn, { title: t('panel.replaceOne'), onClick: () => onReplace?.(repl), disabled: disabled || count === 0 }, t('panel.replaceOne')),
					h(Btn, { title: t('panel.replaceAll'), onClick: () => onReplaceAll?.(repl), disabled: disabled || count === 0 }, t('panel.replaceAll'))) : null);
		}

		// ---------- Markdown ----------
		const MD_PLAIN_THRESHOLD = 4 * 1024 * 1024;
		// one shared markdown-it instance; per-document state travels via env
		/** Visual {top, left} of `offset` inside a textarea: mirror its styles
		 * in an offscreen div and measure a marker (soft-wrap accurate).
		 * Returns null when the prefix is too large to mirror. */
		function measureTextareaPoint(el, text, offset) {
			if (offset > 256 * 1024) return null;
			const doc = el.ownerDocument;
			const mirror = doc.createElement('div');
			const cs = getComputedStyle(el);
			for (const prop of ['fontFamily', 'fontSize', 'fontWeight', 'lineHeight', 'letterSpacing', 'paddingTop', 'paddingRight', 'paddingBottom', 'paddingLeft', 'boxSizing', 'whiteSpace', 'wordWrap', 'overflowWrap', 'wordBreak', 'tabSize', 'width']) {
				mirror.style[prop] = cs[prop];
			}
			mirror.style.position = 'absolute';
			mirror.style.visibility = 'hidden';
			mirror.style.left = '-9999px';
			mirror.style.top = '0';
			mirror.textContent = text.slice(0, offset);
			const mark = doc.createElement('span');
			mark.textContent = '\u200b';
			mirror.appendChild(mark);
			doc.body.appendChild(mirror);
			const top = mark.offsetTop;
			const left = mark.offsetLeft;
			mirror.remove();
			return (Number.isFinite(top) && Number.isFinite(left)) ? { top, left } : null;
		}

		/** Visual Y of `offset` inside a textarea (see measureTextareaPoint). */
		function measureTextareaTop(el, text, offset) {
			const point = measureTextareaPoint(el, text, offset);
			return point ? point.top : null;
		}

		/** Selection inside a textarea/input: invisible to
		 * window.getSelection(), so read the active editable element directly.
		 * Returns { el, text } or null. */
		function activeEditableSelection() {
			try {
				const el = document.activeElement;
				if (el && (el.tagName === 'TEXTAREA' || el.tagName === 'INPUT')
					&& typeof el.selectionStart === 'number' && el.selectionStart !== el.selectionEnd
					&& typeof el.value === 'string') {
					return { el, text: el.value.slice(el.selectionStart, el.selectionEnd) };
				}
			} catch { /* detached */ }
			return null;
		}

		/** Heading outline straight from the draft text (edit mode): one line per
		 * heading, carrying its character offset for editor jump targets. */
		function extractDraftOutline(text) {
			if (!text) return [];
			const items = [];
			let offset = 0;
			for (const line of text.split('\n')) {
				const match = /^(#{1,6})\s+(.*)$/u.exec(line);
				if (match) items.push({ level: match[1].length, text: match[2].trim(), id: `ln-${offset}`, lineOffset: offset });
				offset += line.length + 1;
				if (items.length >= 300) break; // cap pathological documents
			}
			return items;
		}


		/** Split markdown into block segments at blank lines, aware of fenced
		 * code (a blank line inside ```/~~~ never ends a block) and loose lists
		 * (a blank line BETWEEN two list items stays inside the list, so the
		 * list keeps rendering as one <ul>/<ol>). Returns [{start,end}]
		 * character offsets into `text`; the segments plus the gaps between
		 * them reproduce the original text exactly. */
		/** v1.0.117: do two list lines continue the SAME list — the same indent and the same marker
	 * (bullet char, or ordered style + delimiter)? "- a" / "- b" do (a blank between them is a
	 * loose list, one block); "- a" / "* b" and "- a" / "1. b" do not (markdown starts a new list,
	 * and the blank between the two lists is a real gap). Returns false when either is no item. */
	function wwSameMarker(a, b) {
		const pa = wwParseItem(a);
		const pb = wwParseItem(b);
		return pa !== null && pb !== null && pa.indentLen === pb.indentLen && pa.ordered === pb.ordered && (pa.ordered ? pa.style === pb.style && pa.suffix === pb.suffix : pa.bullet === pb.bullet);
	}

	/** v1.0.117: the key of a list's marker — what makes two items at one indent the same list:
	 * the bullet char, or the ordered style + delimiter. */
	function wwMarkerKey(it) {
		return it.ordered ? `o${it.style}${it.suffix}` : `b${it.bullet}`;
	}

	function splitMdBlocks(text) {
			const lines = text.split('\n');
			// v1.0.71 / v1.0.58, kept in the blank-line rules below: a thematic break ("- - -") is never a list line (bridging the
			// blank after it glued the rule and the following list into one block); a marker line nested within the previous
			// item's content column (indent < markerEnd + 4) still belongs to the same loose list across a blank
			const segs = [];
			let offset = 0;
			let blockStart = -1;
			let fenceChar = '', fenceLen = 0;
			let prevContent = ''; // last non-blank line seen outside fences
			const openLists = []; // v1.0.117: { indent, key } per open list level, innermost last
			const itemLine = (s) => typeof s === 'string' && s.trim() !== '' && !WW_THEMATIC_RE.test(s) && /^[ \t]*(?:[-*+]|\d{1,9}[.)])(?:[ \t]|$)/.test(s); // the same test splitMdUnits uses for an item line
			for (let i = 0; i < lines.length; i++) {
				const line = lines[i];
				const lineStart = offset;
				offset += line.length + 1;
				const fence = /^ {0,3}(`{3,}|~{3,})/.exec(line);
				if (fenceChar) {
					if (fence && fence[1][0] === fenceChar && fence[1].length >= fenceLen) { fenceChar = ''; fenceLen = 0; }
					continue; // inside a fence: nothing ever splits here
				}
				if (fence) {
					fenceChar = fence[1][0];
					fenceLen = fence[1].length;
					if (blockStart < 0) blockStart = lineStart;
					continue;
				}
				if (line.trim() === '') {
					// loose list: a blank line sandwiched between list items keeps the block — WHICH blanks is decided just below
					const next = lines[i + 1] ?? '';
					// v1.0.67: markdown-it ENDS a list at a blank that follows a
					// MARKER-ONLY item ("a list item can begin with at most one blank
					// line" — probe: '1. ⏎⏎    1. b' renders the indented line as an
					// indented CODE BLOCK, not a child). Bridging such blanks claimed
					// the indented line for the item: the unit tree diverged from the
					// rendered token tree, the whole group degraded to whole-block
					// editors, and gestures on the degraded region glued lines
					// (fuzz: Tab then Delete produced "    2. 84. x").
					const pLead = prevContent ? prevContent.length - prevContent.replace(/^[ \t]+/, '').length : 0;
					const nLead = next.length - next.replace(/^[ \t]+/, '').length;
					const deeperIntoEmpty = prevContent != null && /^[ \t]*(?:[-*+]|\d{1,9}[.)])[ \t]*$/.test(prevContent) && nLead > pLead;
					// v1.0.117 (a reader's screenshot): a blank between two SIBLINGS of DIFFERENT lists is a real gap —
					// "- [ ] 8⏎⏎1. 8" and "- a⏎⏎* b" are two lists in markdown with a blank line between them. The old
					// bridge swallowed that blank into the previous item (no row), and the reader watched the gap between
					// a task and an ordered list vanish on the next Enter (the row had still been on screen from an older
					// segmentation). markdown keeps ONE block across a blank when the next item continues a list that is
					// still open at its own level (same indent, same marker — a loose list; also when the previous item
					// was deeper: "- x⏎    - a⏎⏎- b") or nests under the previous item (any marker, v1.0.58 / v1.0.67);
					// a different marker at the OUTERMOST level starts a new list there. openLists tracks the marker
					// each indent level runs with.
					const nextItem = itemLine(next) ? wwParseItem(next) : null;
					const prevItem = itemLine(prevContent) ? wwParseItem(prevContent) : null;
					let bridge = false;
					if (!deeperIntoEmpty && nextItem !== null && prevItem !== null) {
						const continuesOpen = openLists.some((m) => m.indent === nextItem.indentLen && m.key === wwMarkerKey(nextItem));
						const inPrevWindow = nLead >= pLead && nLead < wwMarkerEnd(prevContent) + 4;
						const newTopList = nLead === pLead && !wwSameMarker(prevContent, next) && !openLists.some((m) => m.indent < nLead);
						bridge = !newTopList && (continuesOpen || inPrevWindow);
					}
					if (bridge) continue;
					if (blockStart >= 0) { segs.push({ start: blockStart, end: lineStart }); blockStart = -1; }
					openLists.length = 0; // the block ended: its lists closed
					continue;
				}
				prevContent = line;
				if (blockStart < 0) blockStart = lineStart;
				// v1.0.117: the open lists by indent level — the marker each one runs with (a different marker at an
				// existing level replaces it: markdown starts a new list there; a shallower line closes the deeper ones)
				const li0 = itemLine(line) ? wwParseItem(line) : null;
				if (li0 !== null) {
					while (openLists.length > 0 && openLists[openLists.length - 1].indent > li0.indentLen) openLists.pop();
					const top = openLists[openLists.length - 1];
					if (top && top.indent === li0.indentLen) top.key = wwMarkerKey(li0); else openLists.push({ indent: li0.indentLen, key: wwMarkerKey(li0) });
				}
			}
			if (blockStart >= 0 && blockStart < text.length) segs.push({ start: blockStart, end: text.length });
			return segs;
		}

		/** Line-level edit units for the WYSIWYG pane (v1.0.35). Blocks come from
		 * splitMdBlocks, then two block kinds subdivide: lists (tight AND loose)
		 * split per item — every marker line starts a unit; continuation lines,
		 * blank lines between items and fenced code inside the list attach to
		 * the current unit — and blockquotes split per line. Units of one block
		 * share a `group` id so they render together inside the group's real
		 * <ul>/<blockquote> (rendering context stays the whole block; only the
		 * EDIT unit is the line). `line` is the unit's first line index within
		 * its group, used to align markdown-it token maps. */
		/** Cheap charCode pre-test (v1.0.56, audit P0): the marker regexes run
		 * per line per re-segmentation; most prose lines start with a letter —
		 * skip the regex unless the first non-space char is -, *, + or a digit. */
		function wwMarkerCandidate(s) {
			let i = 0;
			while (i < 3 && (s.charAt(i) === ' ' || s.charAt(i) === '\t')) i += 1;
			if (i >= s.length) return false;
			const c = s.charCodeAt(i);
			return c === 45 || c === 42 || c === 43 || (c >= 48 && c <= 57);
		}
		const WW_MARKER_RE = /^ {0,3}(?:([-*+])|(\d{1,9})([.)]))(?:[ \t]+(.*))?[ \t]*$/;
		const WW_THEMATIC_RE = /^ {0,3}(?:[-*_][ \t]*){3,}$/;
		/** CommonMark "list interrupts paragraph" (v1.0.54, trued against real
		 * markdown-it): a NON-EMPTY item may interrupt — any bullet, or an
		 * ordered marker numbered exactly 1 (tab separator counts). Empty
		 * items never interrupt: 'para\n1.' and 'para\n1. ' stay paragraphs
		 * (probe-verified), '-'-only lines are setext (structural, handled
		 * before this runs). v1.0.56 (audit P2): a spaced thematic break
		 * ('- - -') is NOT a list — markdown-it renders it <hr>. */
		function wwInterruptsLine(s) {
			if (!wwMarkerCandidate(s)) return false;
			if (WW_THEMATIC_RE.test(s)) return false;
			const m = WW_MARKER_RE.exec(s);
			if (!m) return false;
			if (m[1]) return (m[4] ?? '').trim() !== '';
			return Number(m[2]) === 1 && (m[4] ?? '').trim() !== '';
		}

		/** Render-source for a PARAGRAPH line unit (v1.0.54): a list-marker
		 * line that CommonMark keeps INSIDE the paragraph (cannot interrupt)
		 * renders as its own text — escaping the marker makes the per-line
		 * render match the whole-block one instead of a one-item mini-list
		 * whose text diverges from source (caret mapping walks the rendered
		 * text). */
		function wwParaLineText(t) {
			const first = t.split('\n', 1)[0] ?? '';
			if (!wwMarkerCandidate(first)) return t;
			const m = WW_MARKER_RE.exec(first);
			if (!m || wwInterruptsLine(first)) return t; // interrupting lines split the block as items
			return m[1] ? t.replace(/^([ \t]*)([-*+])/, '$1\\$2') : t.replace(/^([ \t]*\d{1,9})([.)])/, '$1\\$2');
		}

		/** Structural lines keep a block WHOLE (tables/headings/setext/hr/
		 * fences). v1.0.56 (audit P2): the thematic-break arm used a dangling
		 * \1 backreference (no group 1 in the pattern) — dead code in JS; it
		 * now captures, so '***'/'___'/'- - -' correctly stay whole. Hoisted
		 * module-level: splitMdUnits ran it per line per re-segmentation. */
		const WW_STRUCTURAL_RE = /^(?:\s*\|| {0,3}#{1,6}(?:\s|$)| {0,3}([-*_])(?: *\1){2,}|\s*=+\s*$|\s*-+\s*$| {0,3}(?:`{3,}|~{3,}))/;

		function splitMdUnits(text) {
			// v1.0.71 (review S11): a thematic break ("- - -", "***") is an <hr>, never a list
			// item — as an item unit, Enter at its end appended a stray "- " bullet
			const listLine = (s) => !WW_THEMATIC_RE.test(s) && /^ {0,3}(?:[-*+]|\d{1,9}[.)])(?:[ \t]|$)/.test(s);
			// v1.0.54 CommonMark "list interrupts paragraph": a paragraph block
			// followed DIRECTLY by an interrupting list line (non-empty bullet,
			// or "1."-numbered ordered with content) — no blank line — splits
			// there. markdown-it renders the tail as a real list while the
			// whole block kept line-level PARA units whose per-line render is a
			// one-item mini-list: activating such a row swapped a flat
			// raw-text textarea in (marker as plain text, content column off,
			// caret mapped on a rendered text that lacks the marker — the
			// user's exact symptom). See wwInterruptsLine for the trued rule.
			// v1.0.56 (audit P0): the expansion's per-block work (lines array,
			// structural verdict) rides along on the block — the main loop used
			// to re-slice, re-split and re-regex the same text, ~3×ing the
			// per-Enter segmentation cost on large prose documents.
			const expanded = [];
			const queue = splitMdBlocks(text); // v1.0.113: a heading cut puts the remainder back at the front
			while (queue.length) {
				const b = queue.shift();
				if (b.heading !== undefined) { expanded.push({ start: b.start, end: b.end, lines: [b.heading], structuralHit: true }); continue; } // a heading cut out below: a one-line structural unit, segmented on its own
				const bt = text.slice(b.start, b.end);
				const first = bt.split('\n', 1)[0] ?? '';
				if (listLine(first) || /^ {0,3}>/.test(first)) { expanded.push(b); continue; }
				const lines = bt.split('\n');
				// v1.0.113 (a reader's screenshot): an ATX heading is a single-line block (CommonMark). "# Title" followed by
				// a list with no blank line stayed one structural block: idle it rendered right, but a click anywhere in
				// it swapped the WHOLE block in as one raw textarea — the list lost its per-line editors. Cut at the
				// heading: what precedes and what follows are segmented on their own (a paragraph per line, a list as items).
				// v1.0.129 (the fourth review): EVERY heading of the block is cut in ONE pass. One heading at a time put the whole remainder
				// back into the queue for each of them, so a document whose headings have no blank line between them (exported or
				// AI-written Markdown) re-scanned the remainder per heading — 518K characters took 3.7 seconds, on every open, Enter
				// and row click. The pieces are disjoint now and each is segmented once.
				const heads = [];
				for (let k = 0; k < lines.length; k += 1) if (/^ {0,3}#{1,6}(?:\s|$)/.test(lines[k])) heads.push(k);
				if (heads.length) {
					const off = [b.start]; // the source offset of every line
					for (let k = 0; k < lines.length; k += 1) off.push(off[k] + lines[k].length + 1);
					const contentFrom = new Array(lines.length + 1).fill(false); // content on line k or after it
					for (let k = lines.length - 1; k >= 0; k -= 1) contentFrom[k] = lines[k].trim() !== '' || contentFrom[k + 1];
					const pieces = [];
					let cur = 0;
					for (let hi = 0; hi < heads.length; hi += 1) {
						const h = heads[hi];
						if (h > cur) pieces.push({ start: off[cur], end: off[h] }); // what precedes the heading — segmented on its own
						const rest = contentFrom[h + 1];
						// the heading alone when content follows; with nothing but blank lines after it the heading keeps them (its unit keeps the block's newline — the fuzzer's boundary)
						pieces.push(rest ? { start: off[h], end: off[h + 1], heading: lines[h] } : { start: off[h], end: b.end, heading: lines[h] });
						cur = rest ? h + 1 : lines.length;
						if (!rest) break;
					}
					if (cur < lines.length) pieces.push({ start: off[cur], end: b.end }); // what follows the last heading
					for (let k = pieces.length - 1; k >= 0; k -= 1) queue.unshift(pieces[k]); // document order (unshift puts its LAST argument first)
					continue;
				}
				// v1.0.120 (a reader's screenshot): an EMPTY bullet ("- " / "-") also matches the setext pattern, but after an open list it
				// continues that list ("8⏎- [ ] 8⏎- ⏎1. 8" is a paragraph and two lists — markdown-it probed); the old verdict kept the
				// whole block as ONE structural unit, and the row the reader had just cleared turned into a whole-block textarea
				const itemLineBefore = (k) => lines.slice(0, k).some((pl) => /^ {0,3}(?:[-*+]|\d{1,9}[.)])(?:[ \t]|$)/.test(pl) && !WW_THEMATIC_RE.test(pl));
				const structuralHit = lines.some((l, k) => WW_STRUCTURAL_RE.test(l) && !(/^\s{0,3}-\s*$/.test(l) && itemLineBefore(k)));
				if (structuralHit) { expanded.push({ ...b, lines, structuralHit }); continue; }
				let cut = -1;
				for (let k = 1; k < lines.length; k++) {
					// v1.0.71 (review S10): a blockquote line interrupts a paragraph too (CommonMark) —
					// left inside the paragraph block, "> quoted line" was a PARA unit and Enter
					// at its end split the paragraph instead of continuing the quote with "> "
					if (wwInterruptsLine(lines[k]) || /^ {0,3}>/.test(lines[k])) { cut = k; break; }
				}
				if (cut < 0) { expanded.push({ ...b, lines, structuralHit }); continue; }
				const at = b.start + lines.slice(0, cut).reduce((n, l) => n + l.length + 1, 0);
				expanded.push({ start: b.start, end: at, lines: lines.slice(0, cut), structuralHit: false });
				expanded.push({ start: at, end: b.end }); // its first line IS a list line → list block
			}
			const blocks = expanded;
			const segs = [];
			let group = 0;
			for (const b of blocks) {
				const lines = b.lines ?? text.slice(b.start, b.end).split('\n');
				const first = lines[0] ?? '';
				let kind = 'plain';
				if (listLine(first)) kind = 'list';
				else if (/^ {0,3}>/.test(first)) kind = 'quote';
					if (kind === 'plain') {
					// v1.0.35 paragraph line-level: an ordinary paragraph splits per
					// soft line so the active region is ONE line and Enter previews
					// the line above (trade-off: inline syntax spanning soft lines
					// shows literal markers until the paragraph re-renders). Blocks
					// with structural lines (tables/headings/setext/hr) stay whole.
					if (lines.length > 0 && !b.structuralHit) {
						let off = b.start;
						for (let k = 0; k < lines.length; k++) {
							const lineText = lines[k];
							if (!(k === lines.length - 1 && lineText === '')) {
								segs.push({ start: off, end: k === lines.length - 1 ? b.end : off + lineText.length + 1, unit: 'para', group, line: k });
							}
							off += lineText.length + 1;
						}
					} else {
						segs.push({ start: b.start, end: b.end, unit: 'plain', group, line: 0 });
					}
					group += 1;
					continue;
				}
				let fenceChar = '', fenceLen = 0;
				let unitStart = -1, unitLine = -1;
				let contStack = [0]; // enclosing items' content columns (v1.0.58 relative nesting)
				let lastUnitLead = -1; // v1.0.67: indent of the most recent item start — sibling vs child position
				let offset = b.start;
				const last = lines.length - 1;
				for (let k = 0; k < lines.length; k++) {
					const line = lines[k];
					const lineStart = offset;
					offset += line.length + 1;
					let startsUnit = false;
					if (kind === 'quote') startsUnit = !(k === last && line === '');
					else {
						const fence = /^ {0,3}(`{3,}|~{3,})/.exec(line);
						if (fenceChar) {
							if (fence && fence[1][0] === fenceChar && fence[1].length >= fenceLen) { fenceChar = ''; fenceLen = 0; }
						} else if (fence) { fenceChar = fence[1][0]; fenceLen = fence[1].length; }
						else if (listLine(line)) startsUnit = true;
							// v1.0.58: RELATIVE nesting — a marker line whose indent sits within
							// [contCol, contCol+3] of the enclosing item's content column is a
							// nested item (markdown-it nests exactly those); the old absolute
							// 0-3 cap made every 4-space Tab child a CONTINUATION line the
							// line-level editor could not activate as an item
					else {
						const lead = line.length - line.replace(/^[ \t]+/, '').length;
						// v1.0.66: a BLANK line kept inside a loose list does NOT close
						// the enclosing items — markdown-it keeps the list open across
						// it, so the next indented marker line is still a NESTED item.
						// The old pop-on-every-line reset the window to top level here
						// and the nested marker (lead 4 vs window [0,4)) failed the
						// relative test, gluing itself onto the parent item as a
						// "continuation" (user log: one unit "3. 8⏎⏎    1.     1. 8" —
						// activating the parent row lit TWO rows, and the whitespace
						// tail rode along making the active pill tall).
						// v1.0.73: a PLAIN line that follows a paragraph line is that paragraph's (lazy)
						// continuation — it closes no enclosing item (CommonMark: a list item stays open across
						// its lazy lines). The pop used to run on every non-blank line, so "1. first / wrapped
						// (outdented to 3 spaces by Shift+Tab) /     1. c" collapsed the stack to the outer
						// item and "1. c" lost its unit although markdown-it still nests it under "first"
						// (review finding: the child could no longer be clicked). Marker lines — and plain
						// lines that open a new block because no paragraph is left open above them — still
						// position themselves by their indent.
						const markerLike = /^[ \t]*(?:[-*+]|\d{1,9}[.)])(?:[ \t]|$)/.test(line) && !WW_THEMATIC_RE.test(line);
						const prev = k > 0 ? lines[k - 1] : '';
						const prevLeavesPara = prev.trim() !== '' && !/^[ \t]*(?:[-*+]|\d{1,9}[.)])[ \t]*$/.test(prev) && !/^ {0,3}(`{3,}|~{3,})/.test(prev) && !WW_THEMATIC_RE.test(prev);
						if (line.trim() !== '' && (markerLike || !prevLeavesPara)) { while (contStack.length > 1 && contStack[contStack.length - 1] > lead) contStack.pop(); } // closed deeper items
						const c0 = contStack[contStack.length - 1];
						startsUnit = lead >= c0 && lead < c0 + 4 && markerLike;
						// v1.0.67: a DEEPER marker line inside the running paragraph of the
						// current item must INTERRUPT it (CommonMark) — an EMPTY marker (or
						// an ordered one not numbered 1) never does, so markdown-it keeps it
						// as a soft line of the paragraph (probe: '1. a⏎    1. ⏎…' renders
						// the empty marker as paragraph text, NO list item). The unit loop
						// claimed it as a child item anyway: the unit tree diverged from the
						// token tree, the whole group fell back to whole-block editors, and
						// gestures on the degraded region glued lines (fuzz hit).
						if (startsUnit && lastUnitLead >= 0 && lead > lastUnitLead && k > 0) {
							const pl = lines[k - 1];
							const inPara = pl.trim() !== '' && !/^[ \t]*(?:[-*+]|\d{1,9}[.)])[ \t]*$/.test(pl);
							// wwInterruptsLine itself caps at 0-3 indent (top-level rule) —
							// strip the nesting indent before applying it to a child line
							if (inPara && !wwInterruptsLine(line.replace(/^[ \t]+/, ''))) startsUnit = false;
						}
					}
					}
					if (startsUnit) {
						if (unitStart >= 0 && unitStart < lineStart) segs.push({ start: unitStart, end: lineStart, unit: kind === 'list' ? 'item' : 'row', group, line: unitLine });
						unitStart = lineStart;
						unitLine = k;
						lastUnitLead = line.length - line.replace(/^[ \t]+/, '').length; // v1.0.67: sibling vs child position for the interrupt rule
						contStack.push(wwMarkerEnd(line)); // children of THIS item nest from its content column
					}
				}
				if (unitStart >= 0 && unitStart < b.end) segs.push({ start: unitStart, end: b.end, unit: kind === 'list' ? 'item' : 'row', group, line: unitLine });
				group += 1;
			}
			return segs;
		}

		/** v1.0.90: syntax that stock markdown-it lacks and Obsidian notes carry. Front matter and
		 * footnotes are correctness fixes (docs/笔记编辑对标Obsidian-差距与速赢-20261127.md §1.1):
		 * parsed as plain markdown a note's front matter became a rule plus a setext H2 that also
		 * landed in the outline, and `[^1]: text` was read as a link reference definition — the
		 * reference turned into a link and the note text vanished from the page. */
		/** v1.0.91: footnote numbers of a whole document — label → number, in definition order. A
		 * WYSIWYG row is rendered on its own, so its `[^label]` references could only show the raw
		 * label; the pane hands this index to the renderer. Code blocks hold no definitions; a
		 * definition may sit in a list item or a quote. */
		function wwFnIndex(text) {
			const index = new Map();
			const src = String(text ?? '');
			if (!src.includes('[^')) return index;
			let fence = null;
			for (const raw of src.split('\n')) {
				const f = /^ {0,3}(\x60{3,}|~{3,})(.*)$/u.exec(raw);
				if (f) { if (!fence) fence = f[1][0]; else if (f[1][0] === fence && f[2].trim() === '') fence = null; continue; }
				if (fence || /^ {4}/.test(raw)) continue; // code
				let line = raw;
				for (let k = 0; k < 3; k += 1) { // step past list markers and quote marks
					const next = line.replace(/^ {0,3}(?:[-*+]|\d{1,9}[.)])[ \t]+/u, '').replace(/^ {0,3}>+[ \t]?/u, '');
					if (next === line) break;
					line = next;
				}
				const m = /^\[\^([^\]\s]+)\]:/u.exec(line);
				if (m && !index.has(m[1])) index.set(m[1], index.size + 1);
			}
			return index;
		}
		/** v1.0.110: formulas as Obsidian writes them — `$…$` inline, `$$…$$` as a paragraph of its own (display).
		 * Rendered by KaTeX once its chunk is in (md.options.drKatex); until then, and while the ⚙ switch is off,
		 * they stay the text they are. Code spans and fences never reach the inline rule; `\$` is an escaped dollar. */
		function drMathHtml(md, tex, display) {
			const k = md.options.drKatex;
			try {
				return `<span class="dr-math${display ? ' dr-math-display' : ''}">${k.renderToString(tex, { throwOnError: true, displayMode: display, output: 'html', strict: 'ignore' })}</span>`;
			} catch (error) {
				return `<span class="dr-math dr-math-error${display ? ' dr-math-display' : ''}" title="${escapeHtmlText(String(error?.message ?? error))}">${escapeHtmlText(display ? `$$${tex}$$` : `$${tex}$`)}</span>`;
			}
		}
		function installMathRules(md) {
			if (!md?.core?.ruler || !md?.inline?.ruler) return; // a host without the full engine: nothing to extend (the smoke / fuzz stand-ins)
			md.inline.ruler.before('escape', 'dr_math_inline', (state, silent) => {
				if (state.src.charCodeAt(state.pos) !== 0x24 || state.pos + 1 >= state.posMax) return false; // $ — tested first: markdown-it tries this rule at every inline delimiter, and the settings used to be read from storage each time (42,000 reads in one 520K render, 30% of it)
				if (getSettings().math === false || !md.options.drKatex) return false;
				if (state.pos > 0 && state.src.charCodeAt(state.pos - 1) === 0x5c) return false; // \$ — the escape rule's
				const after = state.src.charCodeAt(state.pos + 1);
				if (after === 0x24 || after === 0x20 || after === 0x09 || after === 0x0a) return false; // "$$", "$ x": not an inline formula
				let end = state.pos + 1;
				while (end < state.posMax) {
					if (state.src.charCodeAt(end) === 0x24 && state.src.charCodeAt(end - 1) !== 0x5c && state.src.charCodeAt(end - 1) !== 0x20) break; // the closing $: not escaped, not after a space
					end += 1;
				}
				if (end >= state.posMax) return false;
				const tex = state.src.slice(state.pos + 1, end);
				if (!tex.trim()) return false;
				if (!silent) { const token = state.push('dr_math_inline', '', 0); token.content = tex; }
				state.pos = end + 1;
				return true;
			});
			md.renderer.rules.dr_math_inline = (tokens, idx) => drMathHtml(md, tokens[idx].content, false);
			md.core.ruler.after('dr_task', 'dr_math_block', (state) => { // a paragraph that is nothing but $$…$$ (it may span lines)
				if (getSettings().math === false || !md.options.drKatex) return;
				for (let i = 0; i < state.tokens.length; i += 1) {
					const t = state.tokens[i];
					const inl = state.tokens[i + 1];
					if (t.type !== 'paragraph_open' || t.hidden || !inl || inl.type !== 'inline' || state.tokens[i + 2]?.type !== 'paragraph_close') continue;
					const m = /^\$\$([\s\S]+?)\$\$$/u.exec(inl.content.trim());
					if (!m || !m[1].trim()) continue;
					const tok = new state.Token('dr_math_block', '', 0);
					tok.content = m[1].trim();
					tok.block = true;
					state.tokens.splice(i, 3, tok);
				}
			});
			md.renderer.rules.dr_math_block = (tokens, idx) => drMathHtml(md, tokens[idx].content, true) + '\n';
		}
		function installMarkdownExtensions(md) {
			if (!md?.core?.ruler || !md?.inline?.ruler || !md?.block?.ruler || !md?.utils?.escapeHtml) return; // a host without the full engine: nothing to extend
			const esc = md.utils.escapeHtml;

			// ---------- front matter: only at the document's very start, never across a blank line ----------
			md.core.ruler.before('normalize', 'dr_frontmatter', (state) => {
				const src = state.src;
				if (state.env?.docStart === false) return true; // a WYSIWYG unit render that is not the document's start
				const open = /^---[ \t]*\r?\n/.exec(src);
				if (!open) return true;
				const stop = src.search(/\r?\n[ \t]*\r?\n/); // the first blank line ends the block
				const chunk = stop < 0 ? src : src.slice(0, stop + 1);
				const close = /^---[ \t]*(?:\r?\n|$)/m.exec(chunk.slice(open[0].length));
				if (!close) return true;
				const body = src.slice(open[0].length, open[0].length + close.index).replace(/\r?\n$/, '');
				if (body.trim() === '') return true;
				const first = body.split('\n').map((l) => l.trim()).find((l) => l !== '' && !l.startsWith('#'));
				const yamlLike = (l) => /^["'][^"']+["']\s*:(?:\s|$)/u.test(l) || /^[^\s:#][^:]*:(?:\s|$)/u.test(l) || /^-\s+\S/u.test(l);
				if (!first || !yamlLike(first)) return true; // not properties: ordinary markdown that happens to open with a rule
				state.env.drFrontMatter = { body, lines: body.split('\n').length + 2 };
				state.src = src.slice(open[0].length + close.index + close[0].length);
				return true;
			});
			md.core.ruler.after('block', 'dr_frontmatter_token', (state) => {
				const fm = state.env?.drFrontMatter;
				if (!fm) return true;
				const token = new state.Token('dr_frontmatter', '', 0);
				token.block = true;
				token.content = fm.body;
				state.tokens.unshift(token);
				return true;
			});
			md.renderer.rules.dr_frontmatter = (tokens, idx, options, env) => drFrontMatterHtml(tokens[idx].content, env);

			// ---------- footnotes: `[^label]` in the text, `[^label]: text` as its definition ----------
			md.block.ruler.before('reference', 'dr_footnote_def', (state, startLine, endLine, silent) => {
				const start = state.bMarks[startLine] + state.tShift[startLine];
				if (state.sCount[startLine] - state.blkIndent >= 4) return false; // indented code
				const m = /^\[\^([^\]\s]+)\]:[ \t]*(.*)$/u.exec(state.src.slice(start, state.eMarks[startLine]));
				if (!m) return false;
				if (silent) return true;
				const body = [m[2]];
				let next = startLine + 1;
				while (next < endLine && next <= startLine + 50 && !state.isEmpty(next)) { // the definition runs to the next blank line
					const line = state.src.slice(state.bMarks[next] + state.tShift[next], state.eMarks[next]);
					if (/^\[\^[^\]\s]+\]:/u.test(line)) break; // the next definition
					body.push(line);
					if (/^\s*(?:#{1,6}\s|[-*+]\s|\d{1,9}[.)]\s|>| {0,3}(?:\x60{3,}|~{3,})|\|)/u.test(line) || /^ {0,3}(?:[-*_][ \t]*){3,}$/u.test(line)) break; // a heading, list, quote, fence, table row or rule starts here: not part of the note
					next += 1;
				}
				state.line = next;
				const open = state.push('dr_fn_def_open', '', 1);
				open.block = true;
				open.meta = { label: m[1] };
				open.map = [startLine, next];
				const inl = state.push('inline', '', 0);
				inl.content = body.join('\n');
				inl.children = []; // the bundled markdown-it leaves children null until a rule supplies the array
				inl.map = [startLine, next];
				const close = state.push('dr_fn_def_close', '', -1);
				close.block = true;
				close.meta = { label: m[1] };
				return true;
			}, { alt: ['paragraph', 'reference'] });
			md.inline.ruler.before('link', 'dr_footnote_ref', (state, silent) => {
				const m = /^\[\^([^\]\s]+)\](?!:)/u.exec(state.src.slice(state.pos, state.posMax));
				if (!m) return false;
				if (!silent) {
					const token = state.push('dr_fn_ref', '', 0);
					token.content = m[0];
					token.meta = { label: m[1] };
				}
				state.pos += m[0].length;
				return true;
			});
			md.core.ruler.after('inline', 'dr_footnote_index', (state) => { // definitions in document order → their numbers
				const index = new Map();
				for (const t of state.tokens) if (t.type === 'dr_fn_def_open' && t.meta && !index.has(t.meta.label)) index.set(t.meta.label, index.size + 1);
				// A WYSIWYG unit is rendered alone: its references sit apart from definitions in other units,
				// so the numbers come from the whole document (options.drFnDoc, set by the pane — v1.0.91).
				state.env.drFn = state.env.ww && state.md?.options?.drFnDoc ? state.md.options.drFnDoc : index; // a unit render always counts with the document (a definition rendered alone is never «1»)
				return true;
			});
			// the id is the raw label (escaped); the href percent-encodes it — the reading view decodes
			// `#…` before it looks the target up
			const fnEnc = (label) => encodeURIComponent(String(label ?? '')).replace(/[()'*]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase());
			const fnNum = (env, label, options) => env?.drFn?.get(label) ?? (env?.doc ? undefined : options?.drFnDoc?.get?.(label)); // `doc`: a whole-document render never borrows the pane's index
			md.renderer.rules.dr_fn_ref = (tokens, idx, options, env) => {
				const label = tokens[idx].meta.label;
				const n = fnNum(env, label, options);
				return `<sup class="dr-fn dr-fn-ref"><a href="#fn-${fnEnc(label)}" id="fnref-${esc(label)}">${n !== undefined ? n : esc(label)}</a></sup>`;
			};
			md.renderer.rules.dr_fn_def_open = (tokens, idx, options, env) => {
				const label = tokens[idx].meta.label;
				const n = fnNum(env, label, options);
				return `<div class="dr-fn-def" id="fn-${esc(label)}">${n !== undefined ? `<span class="dr-fn-label">[${n}]</span> ` : ''}`;
			};
			md.renderer.rules.dr_fn_def_close = (tokens, idx, options, env) => `<a class="dr-fn-back" href="#fnref-${fnEnc(tokens[idx].meta.label)}">↩</a></div>`;

			// ---------- task lists (Obsidian): a list item whose text starts with `[ ] ` or `[x] ` ----------
			md.core.ruler.after('dr_footnote_index', 'dr_task', (state) => {
				const open = [];
					const wrap = []; // the first texts of done items: each is wrapped in a span, so the strike stays on its own text
					for (const t of state.tokens) {
						if (t.type === 'list_item_open') { open.push(t); continue; }
					if (t.type === 'list_item_close') { open.pop(); continue; }
					const li = open[open.length - 1];
					if (t.type !== 'inline' || !li || li._drTaskSeen) continue; // only the item's OWN first text: not a later paragraph of a loose item (v1.0.115: a flag of our own — markdown-it fills an ORDERED item's `info` with its number, so the old `li.info` test skipped every ordered task and "1. [ ] x" kept its "[ ] " as text in the reading view and on idle rows while the active row drew a checkbox)
					li._drTaskSeen = true; // the token is rebuilt on every parse
					const first = t.children?.[0];
					const m = first && first.type === 'text' ? /^\[[ xX]\](?:[ \t]|$)/u.exec(first.content) : null; // the parser trims the item's trailing whitespace: an empty task's marker ends the text (v1.0.100)
					if (!m) continue;
					first.content = first.content.slice(m[0].length); // the prefix stays in the source; the checkbox stands for it
					const task = new state.Token('dr_task', '', 0);
					task.content = m[0].charAt(1);
					t.children.unshift(task);
					li._drTaskToken = task; // v1.0.108: the second pass below hands the parent's progress to it
					li._drInline = t; // v1.0.112: the item's own text — the progress goes after it
					li.attrJoin('class', 'dr-task');
							if (m[0].charAt(1) !== ' ') { li.attrJoin('class', 'dr-task-done'); wrap.push(t); }
						}
						{ // v1.0.108: a parent task shows its direct task children's progress ("done/total"); a grandchild rolls up through its own parent
						const stack = [];
						const nodes = [];
						for (const t of state.tokens) {
							if (t.type === 'list_item_open') { const node = { tok: t, children: [], parent: stack[stack.length - 1] ?? null }; if (node.parent) node.parent.children.push(node); stack.push(node); nodes.push(node); }
							else if (t.type === 'list_item_close') stack.pop();
						}
						const cls = (node) => node.tok.attrGet('class') ?? '';
						for (const node of nodes) {
							const kids = node.children.filter((c) => /(?:^|\s)dr-task(?:\s|$)/u.test(cls(c)));
							if (!kids.length || !node.tok._drTaskToken) continue;
							const done = kids.filter((c) => /(?:^|\s)dr-task-done(?:\s|$)/u.test(cls(c))).length;
							node.tok.attrSet('data-dr-progress', `${done}/${kids.length}`);
							if (node.tok._drInline) { // v1.0.112: after the parent's own text, 20px away (a reader's request: it used to sit between the checkbox and the text)
								const progress = new state.Token('dr_task_progress', '', 0);
								progress.meta = { progress: `${done}/${kids.length}` };
								node.tok._drInline.children.push(progress);
							}
						}
					}
					for (const t of wrap) { // from the end, so the positions of the earlier ones hold
							const k = state.tokens.indexOf(t);
							const so = new state.Token('dr_task_text_open', 'span', 1);
							so.attrSet('class', 'dr-task-text');
							state.tokens.splice(k, 0, so);
							state.tokens.splice(k + 2, 0, new state.Token('dr_task_text_close', 'span', -1));
						}
						return true;
					});
			// ---------- Callouts (Obsidian): a quote whose first line is `[!type] Title` ----------

			md.core.ruler.after('dr_task', 'dr_callout', (state) => {
			const stack = [];
			for (let k = 0; k < state.tokens.length; k++) {
			const t = state.tokens[k];
			if (t.type === 'blockquote_open') { stack.push(t); continue; }
			if (t.type === 'blockquote_close') { stack.pop(); continue; }
			if (t.type !== 'inline' || !Array.isArray(t.children)) continue;
			const first = t.children[0];
			const m = first && first.type === 'text' ? DR_CALLOUT_RE.exec(first.content) : null;
			if (!m) continue;
			const top = stack[stack.length - 1];
			const inQuote = !!top && (state.tokens[k - 1] === top || (state.tokens[k - 2] === top && state.tokens[k - 1].type === 'paragraph_open')); // the quote's own first text
			if (!inQuote && state.env?.drRow !== 'quote') continue; // … or the first row of a WYSIWYG quote (the pane styles the container)
			if (inQuote && top.info) continue; // only the first text of the quote
			const raw = m[1].toLowerCase();
			const type = DR_CALLOUT_TYPES.has(raw) ? raw : 'note';
			if (inQuote) {
			top.info = 'dr-callout';
			top.attrJoin('class', `dr-callout dr-callout-${type}`);
			if (m[2]) top.attrJoin('class', 'dr-callout-foldable'); // `-` starts folded, `+` open
			if (m[2] === '-') top.attrJoin('class', 'dr-callout-closed');
			}
			const title = m[3].replace(/[ \t]+$/u, '');
			first.content = title;
			const so = new state.Token('dr_callout_title_open', 'span', 1);
			so.attrSet('class', 'dr-callout-title');
			const sc = new state.Token('dr_callout_title_close', 'span', -1);
			t.children.splice(0, 0, so);
			t.children.splice(2, 0, sc); // after `first`, now at index 1
			if (!title) { // Obsidian: an empty title is the type name
			first.content = '';
			const named = new state.Token('text', '', 0);
			named.content = m[1].charAt(0).toUpperCase() + m[1].slice(1);
			t.children.splice(1, 0, named);
			}
			const at = t.children.indexOf(sc);
			if (t.children[at + 1]?.type === 'softbreak') { // the rest of this paragraph is the body
			t.children.splice(at + 1, 1);
			const bo = new state.Token('dr_callout_body_open', 'span', 1);
			bo.attrSet('class', 'dr-callout-body');
			t.children.splice(at + 1, 0, bo);
			t.children.push(new state.Token('dr_callout_body_close', 'span', -1));
			}
			}
			return true;
			});
			md.renderer.rules.dr_callout_title_open = () => '<span class="dr-callout-title">';
			md.renderer.rules.dr_callout_title_close = () => '</span>';
			md.renderer.rules.dr_callout_body_open = () => '<span class="dr-callout-body">';
			md.renderer.rules.dr_callout_body_close = () => '</span>';
			// ---------- wikilinks (Obsidian): `[[Note]]`, `[[Note|alias]]`, `[[Note#Heading]]`, `[[#Heading]]`; `![[…]]` embeds ----------
			const DR_WIKI_INLINE = /!?\[\[([^\]\n|#]{0,512})(?:#([^\]\n|]{0,512}))?(?:\|([^\]\n]{0,1024}))?\]\]/yu; // sticky and bounded (v1.0.104): the rule runs at every "[", and the slice + unbounded scan made a line of 20 000 "![[ " quadratic (3.7 s in the reading view)
			md.inline.ruler.before('link', 'dr_wikilink', (state, silent) => {
				DR_WIKI_INLINE.lastIndex = state.pos;
				const m = DR_WIKI_INLINE.exec(state.src);
				if (!m || state.pos + m[0].length > state.posMax) return false;
				if (!silent) {
					const token = state.push('dr_wikilink', '', 0);
					token.content = m[0];
					token.meta = { target: m[1].trim(), heading: (m[2] ?? '').trim(), alias: (m[3] ?? '').trim(), embed: m[0].charAt(0) === '!' };
				}
				state.pos += m[0].length;
				return true;
			});
			md.renderer.rules.dr_wikilink = (tokens, idx) => {
				const { target, heading, alias, embed } = tokens[idx].meta;
				const label = alias || (target ? target + (heading ? '#' + heading : '') : (heading ? '#' + heading : '')) || '…';
				if (embed) return `<span class="dr-wiki dr-wiki-embed" data-dr-wiki-target="${esc(target)}" data-dr-wiki-heading="${esc(heading)}">↳ ${esc(label)}</span>`; // embeds are not rendered yet: a reference that opens the target
				return `<a href="#" class="dr-wiki" data-dr-wiki-target="${esc(target)}" data-dr-wiki-heading="${esc(heading)}">${esc(label)}</a>`; // the click handlers resolve the name through the Host
			};
			md.renderer.rules.dr_task = (tokens, idx, options, env) => `<input type="checkbox" class="dr-task-box" tabindex="-1"${env?.ww === true ? '' : ' disabled'}${tokens[idx].content === ' ' ? '' : ' checked'}>`;
			md.renderer.rules.dr_task_progress = (tokens, idx) => (tokens[idx].meta?.progress ? `<span class="dr-task-progress" data-progress="${tokens[idx].meta.progress}"></span>` : ''); // v1.0.112: the parent's progress, after its text; drawn by CSS from data-progress so that no text node disturbs the click mapping // editable in the WYSIWYG pane: its click handler toggles the source; v1.0.108: a parent's progress, drawn by CSS from data-progress so that no text node disturbs the click mapping
			// ---------- `==highlight==` (the markdown-it-mark flanking rules) ----------
			md.inline.ruler.before('emphasis', 'dr_mark', (state, silent) => {
				const src = state.src;
				const start = state.pos;
				const max = state.posMax;
				if (silent || start + 4 > max || src.charCodeAt(start) !== 0x3D || src.charCodeAt(start + 1) !== 0x3D) return false;
				const prev = start > 0 ? src[start - 1] : '';
				if (prev && !/[\s\p{P}\p{S}]/u.test(prev)) return false; // `a==b==c` is left alone
				if (/\s/u.test(src[start + 2])) return false;
				const isWord = (ch) => ch !== undefined && /[\p{L}\p{N}_]/u.test(ch);
				for (let i = start + 3; i + 1 < max && i <= start + 600; i += 1) { // no empty `====` mark; the scan is bounded: every failed opener used to run to the end of a long line
					if (src[i] !== '=' || src[i + 1] !== '=') continue;
					if (/\s/u.test(src[i - 1])) return false; // `== a ==`: never a highlight
					if (isWord(src[i + 2])) continue; // the closing marker must not sit inside a word
					if (!silent) {
						const open = state.push('mark_open', 'mark', 1);
						open.markup = '==';
						const oldPos = state.pos;
						const oldMax = state.posMax;
						state.pos = start + 2;
						state.posMax = i;
						state.md.inline.tokenize(state);
						state.pos = oldPos;
						state.posMax = oldMax;
						const close = state.push('mark_close', 'mark', -1);
						close.markup = '==';
					}
					state.pos = i + 2;
					return true;
				}
				return false;
			});
		}

		/** v1.0.90: the front matter block — a collapsed `key: value` list in the reading view, a
		 * single non-interactive line in a WYSIWYG unit render (env.ww: a click there edits the source). */
		function drFrontMatterHtml(body, env) {
			const esc = escapeHtmlText;
			const rows = [];
			for (const raw of String(body ?? '').split('\n')) {
				const line = raw.trimEnd();
				if (line.trim() === '' || line.trim().startsWith('#')) continue; // blank lines and comments
				const item = /^\s*-\s+(.*)$/u.exec(line);
				if (item && rows.length > 0) { rows[rows.length - 1].push(item[1].trim()); continue; } // a list value
				const kv = /^([^\s:#][^:]*):(?:[ \t]*(.*))?$/u.exec(line);
				if (kv) rows.push([kv[1].trim(), (kv[2] ?? '').trim()]);
				else if (rows.length > 0) rows[rows.length - 1].push(line.trim());
			}
			const unquote = (v) => v.replace(/^(["'])([\s\S]*)\1$/u, '$2').trim();
			const label = esc(env?.fmLabel ?? 'Properties');
			const n = rows.length;
			if (env?.ww) return `<div class="dr-frontmatter-static">${label} · ${n}</div>`;
			const html = rows.map(([k, ...vs]) => `<span class="dr-fm-key">${esc(k)}</span><span class="dr-fm-val">${vs.map((v) => `<span class="dr-fm-chip">${esc(unquote(v))}</span>`).join('')}</span>`).join('');
			return `<details class="dr-frontmatter"><summary>${label} · ${n}</summary><div class="dr-fm-rows">${html}</div></details>`;
		}

		let mdPromise = null;
		let mdInstance = null; // set once resolved: lets the WYSIWYG pane render real html on its FIRST paint (no <pre> fallback frame)
		function getMarkdownIt() {
			mdPromise ??= loadVendor().then((vendor) => {
				const md = new vendor.MarkdownIt({ html: false, linkify: false, typographer: false, breaks: true });
				const defaultImage = md.renderer.rules.image;
				md.renderer.rules.image = (tokens, idx, options, env, self) => {
					const token = tokens[idx];
					const srcAttr = token.attrGet('src');
					if (srcAttr && env?.dir) {
						const resolved = joinDir(env.dir, srcAttr);
						if (resolved && kindOf(resolved) === 'image') {
							token.attrSet('src', FILE_URL(resolved));
							token.attrSet('loading', 'lazy');
							token.attrSet('decoding', 'async');
						} else {
							// remote/unsupported src: never let the document make network requests
							token.attrSet('src', 'data:image/gif;base64,R0lGODlhAQABAAAAACw=');
						}
					}
					return defaultImage(tokens, idx, options, env, self);
				};
				md.renderer.rules.heading_open = (tokens, idx, options, env, self) => {
					const level = Number.parseInt(tokens[idx].tag.slice(1), 10);
					const headingText = (tokens[idx + 1]?.content ?? '').trim();
					const id = slugify(headingText, env?.occurrences ?? new Map());
					tokens[idx].attrSet('id', id);
					if (level >= 1 && level <= 6) env?.outline?.push({ level, text: headingText, id });
					return self.renderToken(tokens, idx, options);
				};
				installMarkdownExtensions(md); // v1.0.90: front matter, footnotes, ==highlight==
				installMentionMarker(md);
				installMathRules(md); // v1.0.110: $…$ and $$…$$ — text until KaTeX is in
				return loadKatex().then((k) => { md.options.drKatex = k; return md; }).catch(() => md).then((m) => { mdInstance = m; return m; }); // the synchronous seed follows once KaTeX is in (or failed to load): formulas never show as text first
			}).catch((error) => { mdPromise = null; mdInstance = null; throw error; });
			return mdPromise;
		}

		// The host hashes the whole source line before shortening its preview. Never
		// guess from a repeated heading when the line has disappeared or is ambiguous.
		function mentionLine(text, m) {
			if (text == null || !m) return -1;
			const lines = text.split(/\r?\n/u);
			const matches = (line) => {
				if (!line || !m.text || line.trim().slice(0, 240) !== m.text) return false;
				if (m.raw && !(Number.isInteger(m.column) ? line.startsWith(m.raw, m.column) : line.includes(m.raw))) return false;
				if (Number.isInteger(m.lineHash)) {
					let hash = 2166136261;
					for (let i = 0; i < line.length; i++) hash = Math.imul(hash ^ line.charCodeAt(i), 16777619);
					return (hash >>> 0) === m.lineHash;
				}
				return m.text.length < 240; // legacy truncated previews cannot establish identity
			};
			if (matches(lines[m.line - 1])) return m.line - 1;
			let found = -1;
			for (let i = 0; i < lines.length; i++) {
				if (!matches(lines[i])) continue;
				if (found !== -1) return -1;
				found = i;
			}
			return found;
		}

		// Only the document opened from a backlink needs a marker. Token maps are
		// zero-based and exclude the YAML block stripped by dr_frontmatter.
		function installMentionMarker(md) {
			if (!md.core?.ruler) return;
			md.core.ruler.push('dr_mention', (state) => {
				const { targetLine, drFrontMatter } = state.env || {};
				if (!(targetLine >= 0)) return;
				const line = targetLine - (drFrontMatter?.lines || 0);
				let block = null;
				for (const token of state.tokens) {
					if (!token.map || line < token.map[0] || line >= token.map[1]) continue;
					if (token.nesting === 1 && !token.hidden && /^(paragraph|heading|list_item|tr|blockquote)_open$/.test(token.type)) block = token;
					if (token.type !== 'inline' || !token.children) continue;
					// A long unbroken paragraph can span many screens. Use the
					// rendered line break, not just the start of that paragraph.
					if (token.map[1] > token.map[0] + 1) {
						let skip = line - token.map[0];
						let i = 0;
						while (skip && i < token.children.length) {
							if (['softbreak', 'hardbreak'].includes(token.children[i++].type)) skip--;
						}
						if (!skip) {
							token.children.splice(i, 0, new state.Token('dr_mention_mark', '', 0));
							return;
						}
					}
					if (block) block.attrSet('data-dr-mention', '1');
					return;
				}
			});
			md.renderer.rules.dr_mention_mark = () => '<span data-dr-mention="1" aria-hidden="true"></span>';
		}

		// readOnly (v1.0.80, right-sidebar tab): reading only — no edit button, never auto-enters edit mode
		function MarkdownView({ path, externalConflict, mention = null, returnScroll, settings, t, onStatus, onSidebar, onOpen, sidebar, onEditingChange, autoEdit, readOnly = false, onConflict, onWordCount = null }) {
			const [state, setState] = useState({ status: 'loading' });
			const [fontSize, setFontSize] = useState(() => {
				const pos = getPos(path);
				return (pos && pos.kind === 'markdown' && typeof pos.fontSize === 'number' && pos.fontSize >= 9 && pos.fontSize <= 32) ? pos.fontSize : settings.fontSize;
			});
			const [query, setQuery] = useState('');
			const [count, setCount] = useState(0);
			const [index, setIndex] = useState(-1);
			const [renderError, setRenderError] = useState(null);
			const bodyRef = useRef(null);
			const scrollRef = useRef(null);
			const search = useDomSearch(bodyRef, (total, idx) => { setCount(total); setIndex(idx); }, onStatus, t);
			const dir = useMemo(() => path.slice(0, path.lastIndexOf('/')) || '/', [path]);
			const text = state.status === 'ready' ? state.text : null;

			useEffect(() => { let alive = true; setState({ status: 'loading' });
				const controller = new AbortController();
				fetchFile(path, 'text', controller.signal)
					.then((src) => { if (alive) setState({ status: 'ready', text: src }); })
					.catch((e) => { if (alive && e?.name !== 'AbortError') setState({ status: 'error', message: e.message }); });
				return () => { alive = false; controller.abort(); };
			}, [path]);

			const targetLine = useMemo(() => mentionLine(text, mention), [text, mention]);
			// render markdown (reruns after edits save new text)
			const rendered = useMemo(() => {
				if (text === null) return null;
				// giant markdown: markdown-it must parse the whole document; degrade to
				// chunked plain text instead of a multi-second freeze + million-node DOM
				if (text.length > MD_PLAIN_THRESHOLD) return Promise.resolve({ html: null, outline: [], plain: true });
				return getMarkdownIt().then((md) => {
				const outline = [];
				const occurrences = new Map();
				const env = { dir, outline, occurrences, targetLine, fmLabel: t('panel.frontMatter'), doc: true }; // `doc`: whole-document render
				return { html: md.render(text, env), outline }; // v1.0.104: always the first paint — `![[embeds]]` start as references and are filled in below
			});
			}, [text, dir, settings.math, targetLine]); // v1.0.110: the formula switch re-renders

			const [renderedState, setRenderedState] = useState(null);
			useEffect(() => {
				if (rendered === null) { setRenderedState(null); return; }
				let alive = true;
				rendered.then((r) => { if (alive) { setRenderedState(r); setRenderError(null); } })
					.catch((e) => { if (alive) setRenderError(e?.message ?? String(e)); });
				return () => { alive = false; };
			}, [rendered]);

			const outlineModel = useCallback((outline) => ({
				kind: 'outline',
				items: outline,
				go: (id) => bodyRef.current?.querySelector(`[id="${drCssEscape(id)}"], a[name="${drCssEscape(id)}"]`)?.scrollIntoView({ behavior: 'smooth', block: 'start' }),
			}), []);
			useEffect(() => {
				if (renderedState) onSidebar(renderedState.outline.length > 0 ? outlineModel(renderedState.outline) : null);
				return () => onSidebar(null);
			}, [renderedState]);

			const editor = useEditMode({
				path,
				currentText: text, // null until loaded: an empty document is "loaded", not "pending"
				onSaved: (next) => setState({ status: 'ready', text: next }),
				t, onStatus, autoEdit, readOnly, onConflict,
					autosave: settings?.autosave === true, // v1.0.96
			});
			// link guards: external -> new window; .md relative -> open; anchors -> scroll
			useEffect(() => {
				const root = bodyRef.current;
				if (!root || !renderedState) return;
				const onClick = (event) => {
					const byPath = event.target.closest?.('[data-dr-open-path]'); // v1.0.103: an embed's title or file link opens that document
										if (byPath) { event.preventDefault(); const p = byPath.getAttribute('data-dr-open-path'); if (p) onOpen?.(p); return; }
										const wiki = event.target.closest?.('.dr-wiki[data-dr-wiki-target], .dr-wiki[data-dr-wiki-heading]'); // v1.0.94: `[[Note]]` resolves through the Host
										if (wiki) { event.preventDefault(); void drOpenWiki(wiki, dir, onOpen, onStatus, t, (id) => root.querySelector(`[id="${drCssEscape(slugify(id, new Map()))}"]`)?.scrollIntoView?.({ behavior: 'smooth', block: 'start' }), () => !!bodyRef.current); return; }
										const title = event.target.closest?.('.dr-callout-title'); // v1.0.94: a foldable callout folds and unfolds on its title
					const foldable = title && title.closest('blockquote.dr-callout-foldable');
					if (foldable) { event.preventDefault(); foldable.classList.toggle('dr-callout-closed'); return; }
					const anchor = event.target.closest('a[href]');
					if (!anchor) return;
					const href = anchor.getAttribute('href') || '';
					if (docUrlKind(href) === 'blocked') { event.preventDefault(); return; } // normalized scheme check: "java\tscript:" too
					if (/^https?:/iu.test(href)) { event.preventDefault(); window.open(href, '_blank', 'noopener,noreferrer'); return; }
					if (href.startsWith('#')) {
						event.preventDefault();
						let id = href.slice(1);
						try { id = decodeURIComponent(id); } catch { /* keep raw */ }
						root.querySelector(`[id="${drCssEscape(id)}"], a[name="${drCssEscape(id)}"]`)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
						return;
					}
					const resolved = joinDir(dir, href);
					if (resolved && kindOf(resolved)) onOpen(resolved);
					event.preventDefault(); // v1.0.90: nothing in the document navigates the webview
				};
				// v1.0.107: resting on a link previews the note it names (the card lives at document.body)
				const onOver = (event) => { const el = event.target.closest?.(DR_PREVIEW_SEL); if (!el || el.closest('.dr-embed') || el.closest('[data-doc-reader-preview]')) return; const what = drPreviewTarget(el, dir, text); if (what) drPreview.current?.show(el, what, text); };
				const onOut = (event) => { const el = event.target.closest?.(DR_PREVIEW_SEL); if (el && !el.contains(event.relatedTarget)) drPreview.current?.hideSoon(); };
				root.addEventListener('click', onClick);
				root.addEventListener('mouseover', onOver);
				root.addEventListener('mouseout', onOut);
				return () => { root.removeEventListener('click', onClick); root.removeEventListener('mouseover', onOver); root.removeEventListener('mouseout', onOut); };
			}, [renderedState, dir, onOpen, onStatus, t, editor.editing]); // exiting edit mode mounts a new article

			// v1.0.94: a `[[Note#Heading]]` target — scroll once the document has rendered
			useEffect(() => {
						if (!drPendingAnchor || drPendingAnchor.path !== path || !renderedState || !bodyRef.current) return;
						const { id } = drPendingAnchor;
						drPendingAnchor = null;
						const tryScroll = (attempt) => {
							const el = bodyRef.current?.querySelector(`[id="${drCssEscape(id)}"], a[name="${drCssEscape(id)}"]`);
							if (el) el.scrollIntoView?.({ behavior: 'smooth', block: 'start' });
							else if (attempt < 30) setTimeout(() => tryScroll(attempt + 1), 100); // a large document renders in chunks
						};
						setTimeout(() => tryScroll(0), 60);
			}, [path, renderedState]);

			// v1.0.104: embeds are filled in after the first paint. The note used to stay BLANK until every `![[…]]` had been
			// answered (one request after another, none with a timeout): one slow or hung request held the whole document hostage.
			// (Lives below useEditMode: it reads the editing flag — while editing, the reading view is not shown and
			// every autosave used to re-render the whole note and fetch every embed again.)
			const [embedHtml, setEmbedHtml] = useState(null); // { for: text, html }
			const embedWanted = text !== null && !editor.editing && /!\[\[/u.test(text);
			useEffect(() => {
				if (!embedWanted) return undefined;
				const controller = new AbortController(); // v1.0.104: leaving the document stops the requests not sent yet
				let alive = true;
				let timer = 0; // one re-render per 120 ms at most while the answers come in
				let last = 0;
				const env = { dir, outline: [], occurrences: new Map(), targetLine, fmLabel: t('panel.frontMatter'), doc: true }; // the sidebar keeps the first paint's outline
				const show = (html) => setEmbedHtml({ for: text, html });
				getMarkdownIt().then((md) => drRenderMarkdown(md, text, dir, path, { env, visited: new Set([path]), signal: controller.signal, onPart: (html) => {
					if (!alive || timer) return;
					timer = setTimeout(() => { timer = 0; last = Date.now(); if (alive) show(html); }, Math.max(0, 120 - (Date.now() - last)));
				} }))
					.then((out) => { if (timer) { clearTimeout(timer); timer = 0; } if (alive && typeof out?.html === 'string' && out.html) show(out.html); }) // the complete picture wins over a throttled partial one still waiting
					.catch(() => { /* the references stay */ });
				return () => { alive = false; controller.abort(); if (timer) clearTimeout(timer); };
			}, [text, dir, path, embedWanted, t, targetLine]);
			// lift the editing flag to the panel: an external-change event must not
			// clobber an active editor, it shows a conflict bar instead
			useEffect(() => {
				onEditingChange?.(editor.editing);
				return () => onEditingChange?.(false);
			}, [editor.editing, onEditingChange]);
			const [editorQuery, setEditorQuery] = useState('');
			// v1.0.90: a replacement goes into the source editor as one browser-undoable edit
			const editorSearch = useEditorSearch(editor.editing ? editor.draft : '', (next, s, e2) => {
				const el = editorSearch.areaRef.current;
				if (el) drCommitArea(el, next, s, e2, (v) => editor.setDraft(v));
			});
			// WYSIWYG edit mode (setting): same draft string, block-hybrid pane
			const wwMode = editor.editing && settings.mdWysiwyg && !renderedState?.plain && editor.draft.length <= WW_MAX_SIZE; // optional chain: editing can start before the render promise settles
			// v1.0.91: the plain editor appeared although WYSIWYG is on — say why instead of leaving the user guessing
			const wwFellBack = editor.editing && settings.mdWysiwyg && !renderedState?.plain && editor.draft.length > WW_MAX_SIZE;
			const wwApiRef = useRef(null);
			const [wwQuery, setWwQuery] = useState('');
			const wwSearch = useOffsetSearch(wwMode ? editor.draft : '', (at, len) => wwApiRef.current?.focusAt(at, len), (next, s, e2, noFocus) => wwApiRef.current?.applyDoc?.(next, s, Math.max(0, e2 - s), noFocus));
			// v1.0.90: find & replace options, the search box, and the word count of the draft
			const [matchCase, setMatchCase] = useState(false);
			const [showReplace, setShowReplace] = useState(false);
			// v1.0.95: the insert menu's anchor — a hook, so it lives above the loading placeholder's early return
			const [insertAt, setInsertAt] = useState(null); // { x, y } — the anchor of the open menu
			const closeInsert = useCallback(() => setInsertAt(null), []);
			const searchBoxRef = useRef(null);
			// v1.0.118: the draft's word count is reported to the panel (its status bar shows it, centered); the view keeps no state of it
			const onWordCountRef = useRef(onWordCount);
			onWordCountRef.current = onWordCount;
			useEffect(() => {
				if (!editor.editing) { onWordCountRef.current?.(null); return undefined; }
				const timer = setTimeout(() => onWordCountRef.current?.(drCountWords(editor.draft)), 300); // counted after a typing pause, not per key (v1.0.90)
				return () => clearTimeout(timer);
			}, [editor.editing, editor.draft]);
			useEffect(() => () => onWordCountRef.current?.(null), []); // v1.0.118: the panel's status bar shows the count — gone with the view
			// Ctrl/Cmd+F focuses the search box, Ctrl/Cmd+Option+F or Ctrl/Cmd+Shift+R opens replace, Ctrl/Cmd+E toggles edit/reading
			const hotRef = useRef({});
			hotRef.current = {
				editing: editor.editing, enter: editor.enter, exit: editor.exit, dirty: editor.dirty, save: editor.save, ready: state.status === 'ready' && !!renderedState,
				rerun: () => { if (wwQuery.trim()) wwSearch.run(wwQuery, 1, matchCase); if (editorQuery.trim()) editorSearch.run(editorQuery, 1, matchCase); },
			};
			useEffect(() => { hotRef.current.rerun(); }, [matchCase]); // the case toggle applies to the running search
			useEffect(() => {
				if (readOnly) return undefined;
				const onKey = (e) => {
					const mod = e.ctrlKey || e.metaKey;
					if (!mod) return;
					const k = e.key.toLowerCase();
					if (e.shiftKey && k !== 'r') return; // ⇧⌘R opens replace; every other key here comes without Shift
					if (k !== 'f' && k !== 'e' && k !== 'r') return;
					if (e.defaultPrevented) return; // a host or panel binding that already took the key wins
					if (!hotRef.current.ready) return; // still loading: there is no document to toggle into
					const ae = document.activeElement;
					const field = ae?.closest?.('input, textarea, select, [contenteditable="true"], [contenteditable=""]');
					const isEditor = (f) => !!f && (f.classList?.contains?.('dr-ww-edit') || f.classList?.contains?.('dr-editor'));
					const ours = !!field && (field === searchBoxRef.current || isEditor(field) || !!field.matches?.('[data-doc-reader-replace-input]')); // our search box, replace field and editors
					const free = !ae || ae === document.body || ae === document.documentElement; // nothing focused
					const inReader = !!ae?.closest?.('.dr-panel'); // this panel's own tree
					if (field ? !ours : !(free || inReader)) return; // another surface's field or button: the key is theirs
					if (document.querySelector('[data-doc-reader-overlay]')) return; // a dialog is open
					if (k === 'f') {
						e.preventDefault();
						if (e.altKey && hotRef.current.editing) setShowReplace(true);
						searchBoxRef.current?.focus();
						searchBoxRef.current?.select?.();
						return;
					}
					if (k === 'r') { // v1.0.91: ⇧⌘R opens the replace row (⌥⌘F is a DSH binding on the Desktop: fork session)
						e.preventDefault();
						if (hotRef.current.editing) { setShowReplace(true); searchBoxRef.current?.focus(); }
						return;
					}
					// ⌘E with a selection inside an editor belongs to the editor (inline code); a held key must not flip back and forth
					if (e.repeat || (isEditor(field) && field.selectionStart !== field.selectionEnd)) return;
					e.preventDefault();
					if (!hotRef.current.editing) { hotRef.current.enter(); return; }
					// unsaved changes are saved first: leaving must not cost a draft (a refused save keeps the editor open)
					if (!hotRef.current.dirty) { hotRef.current.exit(); return; }
					void Promise.resolve(hotRef.current.save()).then(() => setTimeout(() => { if (hotRef.current.editing && !hotRef.current.dirty) hotRef.current.exit(); }, 0));
				};
				window.addEventListener('keydown', onKey);
				return () => window.removeEventListener('keydown', onKey);
			}, [readOnly]);
			// edit mode: live outline from the debounced draft, same sidebar as preview
			const [outlineDraft, setOutlineDraft] = useState(null);
			useEffect(() => {
				if (!editor.editing) { setOutlineDraft(null); return undefined; }
				const timer = setTimeout(() => setOutlineDraft(editor.draft), 300);
				return () => clearTimeout(timer);
			}, [editor.editing, editor.draft]);
			const draftOutline = useMemo(() => (editor.editing && outlineDraft !== null ? extractDraftOutline(outlineDraft) : null), [editor.editing, outlineDraft]);
			const gotoDraftHeading = (item) => {
				if (wwMode) { wwApiRef.current?.focusAt(item.lineOffset, 0); return; }
				const el = editorSearch.areaRef.current;
				if (!el || typeof item.lineOffset !== 'number') return;
				el.focus();
				el.setSelectionRange(item.lineOffset, item.lineOffset);
				const top = measureTextareaTop(el, editor.draft, item.lineOffset);
				if (top !== null) el.scrollTop = Math.max(0, Math.round(top - el.clientHeight / 2));
				else {
					const line = (editor.draft.slice(0, item.lineOffset).match(/\n/g) ?? []).length;
					const lineH = parseFloat(getComputedStyle(el).lineHeight) || 22;
					el.scrollTop = Math.max(0, Math.round(line * lineH - el.clientHeight / 2));
				}
			};
			useEffect(() => {
				if (editor.editing) {
					// during the debounce window the draft outline is not ready yet —
					// keep the preview outline mounted instead of flashing empty
					if (draftOutline === null) return;
					onSidebar(draftOutline.length > 0
						? { kind: 'outline', items: draftOutline, go: (id) => gotoDraftHeading(draftOutline.find((x) => x.id === id)) }
						: null);
				} else if (renderedState) onSidebar(renderedState.outline.length > 0 ? outlineModel(renderedState.outline) : null);
			}, [editor.editing, draftOutline, renderedState]);

			// bind scroll persistence only once the scroll container actually
			// exists (it mounts with the rendered content, after async fetch)
			const mdChunks = useMemo(() => (renderedState?.plain ? splitTextChunks(text ?? '') : null), [renderedState, text]);
			const mdReady = state.status === 'ready' && !!renderedState && !editor.editing;
			useScrollRestore(path, scrollRef, () => ({ kind: 'markdown', fontSize }), mdReady, mention ? 0 : returnScroll);
			const [lost, setLost] = useState(false);
			const initialText = useRef(null);
			const userMoved = useRef(false);
			useEffect(() => {
				if (!mdReady || !mention || !bodyRef.current) return;
				const root = bodyRef.current;
				initialText.current ??= text;
				if (userMoved.current || text !== initialText.current) return;
				const stop = () => { userMoved.current = true; };
				const events = ['wheel', 'pointerdown', 'touchstart', 'keydown'];
				const scroll = scrollRef.current;
				for (const name of events) scroll.addEventListener(name, stop, { passive: true });
				let alive = true;
				requestAnimationFrame(() => {
					if (!alive || userMoved.current) return;
					let el = root.querySelector('[data-dr-mention]');
					// Only fall back to a unique heading for a legacy row without
					// any line evidence. A changed line must not land at a namesake.
					if (!el && !mention.text && mention.heading) {
						const headings = renderedState.outline.filter((item) => item.text === mention.heading);
						if (headings.length === 1) el = root.querySelector(`[id="${drCssEscape(headings[0].id)}"]`);
					}
					setLost(!el);
					if (!el) return;
					for (let node = el.parentElement; node && node !== root; node = node.parentElement) node.classList.remove('dr-callout-closed');
					el.scrollIntoView?.({ block: 'center' });
				});
				return () => { alive = false; for (const name of events) scroll.removeEventListener(name, stop); };
			}, [mdReady, renderedState, embedHtml, mention, text]);



			if (state.status === 'error') return h('div', { className: 'dr-error' }, `${t('panel.error')}: ${state.message}`);
			if (renderError) return h('div', { className: 'dr-error' }, `${t('panel.error')}: ${renderError} — ${t('panel.retryHint')}`);
			if (state.status !== 'ready' || !renderedState) return h('div', { className: 'dr-load' }, t('panel.loading'));
			// v1.0.90: the find & replace controls shared by both editors
			// the source editor's write path focuses the textarea (execCommand): bring the focus straight back,
			// so Enter in the replace field replaces again instead of typing a newline into the document
			const keepFocus = (run) => { const back = document.activeElement; run(); if (back && back.isConnected) back.focus(); };
			// v1.0.93: the task toggle of the toolbar — the active unit in the WYSIWYG pane, the caret's line(s) in the source editor
			// v1.0.95: the insert menu — one snippet table for both editors
			const pad2 = (n) => String(n).padStart(2, '0');
			/** → { text, block?, caret?, selLen?, linePrefix?, kind } for an insert id, or null when it is a command */
			const insertSnippet = (id) => {
				const d = new Date();
				switch (id) {
					case 'date': return { text: `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`, kind: id };
					case 'time': return { text: `${pad2(d.getHours())}:${pad2(d.getMinutes())}`, kind: id };
					case 'divider': return { text: '---', block: true, kind: id }; // the block inserts bring no line breaks of their own: blank lines go around them
					case 'code': { const text = '```js\n\n```'; return { text, block: true, caret: '```js\n'.length, kind: id }; }
					case 'table': { const text = `| ${t('panel.insertCol')} 1 | ${t('panel.insertCol')} 2 |\n|---|---|\n|  |  |\n|  |  |`; return { text, block: true, caret: text.indexOf('|  |  |') + 2, kind: id }; } // the first empty cell
					case 'callout': { const text = `> [!note] ${t('panel.insertCalloutTitle')}`; return { text, block: true, kind: id }; } // the caret after the title: Enter in a quote row continues with "> "
					case 'quote': return { text: '> ', linePrefix: true, caret: 2, kind: id };
					case 'link': { const label = t('panel.insertLinkText'); return { text: `[${label}]()`, caret: label.length + 3, kind: id }; } // the caret between the parentheses
					default: return null; // 'task' is the task toggle
				}
			};
			const runInsert = (id) => {
				setInsertAt(null);
				if (id === 'task') { runTaskToggle(); return; }
				const snippet = insertSnippet(id);
				if (!snippet) return;
				insertSnippetAt(snippet);
			};
			const insertSnippetAt = (snippet) => { // v1.0.111: the insert menu's items and a template's text take the same road
				if (wwMode) { if (wwApiRef.current?.insert?.(snippet.text, snippet) !== true) onStatus(t('panel.insertNoCaret')); return; }
				const el = editorSearch.areaRef.current;
				if (!el) return;
				const at0 = el.selectionStart ?? el.value.length;
				const value = el.value;
				const lineStart = value.lastIndexOf('\n', at0 - 1) + 1;
				const nl = value.indexOf('\n', at0);
				const lineEnd = nl < 0 ? value.length : nl;
				const at = snippet.linePrefix ? lineStart : at0;
				let pre = '';
				let post = '';
				if (snippet.block) { // blank lines around — see the pane's insertAtCaret
						if (at > lineStart) pre = '\n\n';
						if (at < lineEnd) post = '\n\n';
					}
				const caret = snippet.linePrefix ? at0 + snippet.text.length : at + pre.length + (Number.isInteger(snippet.caret) ? Math.min(snippet.caret, snippet.text.length) : snippet.text.length);
					drCommitArea(el, value.slice(0, at) + pre + snippet.text + post + value.slice(at), caret, caret, (v) => editor.setDraft(v));
			};
			const runTemplate = (text) => { setInsertAt(null); insertSnippetAt({ text, block: true, kind: 'template' }); }; // v1.0.111: a template is block content: blank lines around it
			const runTaskToggle = () => {
				if (wwMode) { wwApiRef.current?.toggleTask?.(); return; }
				const el = editorSearch.areaRef.current;
				if (!el) return;
				const plan = drTaskPlan(el.value, el.selectionStart, el.selectionEnd);
				if (plan) drCommitArea(el, plan.text, plan.selStart, plan.selEnd, (v) => editor.setDraft(v));
			};
			const replaceProps = {
				matchCase, onMatchCase: () => setMatchCase((v) => !v), showReplace, onShowReplace: () => setShowReplace((v) => !v), inputRef: searchBoxRef,
				onReplace: (r) => keepFocus(() => (wwMode ? wwSearch : editorSearch).replace(r, false)),
				onReplaceAll: (r) => keepFocus(() => (wwMode ? wwSearch : editorSearch).replace(r, true)),
			};
			return h(React.Fragment, null,
				h(ViewBar, null,
					editor.editing
						? h(React.Fragment, null,
							wwMode
								? h(SearchControls, { t, query: wwQuery, setQuery: setWwQuery, count: wwSearch.count, index: wwSearch.index,
									onEnter: (dirn) => (wwQuery.trim() ? wwSearch.run(wwQuery, dirn, matchCase) : undefined),
									onPrev: () => wwSearch.navigate(-1), onNext: () => wwSearch.navigate(1), ...replaceProps })
								: h(SearchControls, { t, query: editorQuery, setQuery: setEditorQuery, count: editorSearch.count, index: editorSearch.index,
									onEnter: (dirn) => (editorQuery.trim() ? editorSearch.run(editorQuery, dirn, matchCase) : undefined),
									onPrev: () => editorSearch.navigate(-1), onNext: () => editorSearch.navigate(1), ...replaceProps }),
								h('span', { style: { flex: 1 } }),
								// v1.0.91: why the plain editor? The document is over the WYSIWYG limit
								wwFellBack ? h('span', { className: 'dr-words dr-ww-fallback', 'data-doc-reader-ww-fallback': '1', title: t('panel.wwTooLargeTitle') }, t('panel.wwTooLarge').replace('{limit}', String(WW_MAX_SIZE / 1024))) : null,
								h(Btn, { title: t('panel.insertMenu'), 'data-doc-reader-insert': insertAt ? 'open' : '1', onClick: (e) => { if (insertAt) setInsertAt(null); else { const r = e.currentTarget.getBoundingClientRect(); setInsertAt({ x: r.left, y: r.bottom + 4 }); } } }, '＋'), // v1.0.95: the insert menu
																h(Btn, { title: t('panel.taskToggle'), 'data-doc-reader-task-toggle': '1', onClick: runTaskToggle }, '☑'), // v1.0.93: task lists
								// v1.0.90: font size stays available while editing (the word count moved to the status bar in v1.0.118 — a reader's request: centered, on the version's line)
								h(Btn, { title: t('panel.fontSmaller'), onClick: () => setFontSize((s) => Math.max(10, s - 1)) }, 'A−'),
								h('span', { className: 'dr-badge' }, `${fontSize}px`),
								h(Btn, { title: t('panel.fontBigger'), onClick: () => setFontSize((s) => Math.min(40, s + 1)) }, 'A+'),
								h(EditControls, { t, editing: true, dirty: editor.dirty, busy: editor.busy, onEnter: editor.enter, onExit: editor.exit, onSave: editor.save }),
									insertAt ? h(InsertMenu, { at: insertAt, t, onPick: runInsert, onClose: closeInsert, path, onTemplate: runTemplate, onFlash: onStatus }) : null, // v1.0.95: the insert menu hangs under its button; v1.0.111: its template list needs the note's name
																h(WikiAutocomplete, { key: 'wikiac', t })) // v1.0.102
						: h(React.Fragment, null,
							h(SearchControls, { t, query, setQuery, count, index, inputRef: searchBoxRef,
								// v1.0.90: the reading-mode search box shares the ref — ⌘F focuses it, ⌘E knows it is ours
								onEnter: (dirn) => (query.trim() ? search.run(query, dirn) : search.clear()),
								onPrev: () => search.navigate(-1), onNext: () => search.navigate(1) }),
							h('span', { style: { flex: 1 } }),
							h(Btn, { title: t('panel.fontSmaller'), onClick: () => setFontSize((s) => Math.max(10, s - 1)) }, 'A−'),
							h('span', { className: 'dr-badge' }, `${fontSize}px`),
							h(Btn, { title: t('panel.fontBigger'), onClick: () => setFontSize((s) => Math.min(40, s + 1)) }, 'A+'),
							h(Btn, { title: t('panel.fontReset'), onClick: () => setFontSize(settings.fontSize) }, 'A'),
							renderedState.plain && h('span', { className: 'dr-badge', title: t('panel.mdPlainMode') }, t('panel.mdPlainMode')),
					!readOnly && h(EditControls, { t, editing: false, dirty: false, busy: false, onEnter: editor.enter, onExit: editor.exit, onSave: editor.save }))),
				lost && !editor.editing && h('div', { className: 'dr-bl-info', role: 'status', 'data-bl-lost': '1' }, t('panel.blLost'),
					h('button', { className: 'dr-bl-action', type: 'button', onClick: () => searchBoxRef.current?.focus() }, t('panel.search'))),
				h('div', { className: 'dr-stage', style: { '--dr-line-height': clampLh(settings.lineHeight), '--dr-pad': `${drSidePad(settings.sideSpacing)}px` } }, // v1.0.121: the text's side spacing, a setting
					sidebar,
					editor.editing
						? h('div', { className: 'dr-scroll' },
							wwMode
								? h(WysiwygPane, { moveBlocked: externalConflict || editor.composing || editor.conflict, showLines: settings.showLineNumbers === true, value: editor.draft, onChange: editor.setDraft, onSave: editor.save, busy: editor.busy, label: path, onComposition: editor.setComposing, getConflict: editor.getConflict, getDraftRevision: editor.getDraftRevision, dir, fontSize, listCfg: { bullets: settings.mdListBullets, ordered: settings.mdListOrdered }, apiRef: wwApiRef, onFlash: onStatus, t, baseRef: editor.baseRef, onOpen, readable: settings.readableWidth === false ? false : true })
								: h(EditorPane, { showLines: settings.showLineNumbers === true, wiki: true, value: editor.draft, onChange: editor.setDraft, onSave: editor.save, busy: editor.busy, label: path, onComposition: editor.setComposing, getConflict: editor.getConflict, getDraftRevision: editor.getDraftRevision, areaRef: editorSearch.areaRef, dir, onFlash: onStatus, t, baseRef: editor.baseRef, fontSize }))
						: h('div', { className: 'dr-scroll', ref: scrollRef },
							renderedState.plain
								? h('pre', { className: 'dr-text', ref: bodyRef, style: { fontSize: `${fontSize}px` } },
									(mdChunks
										? mdChunks.map((chunk, i) => h('div', { key: i, style: { contentVisibility: 'auto', containIntrinsicSize: 'auto 1200px' } }, chunk))
										: text))
								: h('article', {
									className: 'dr-md', ref: bodyRef, style: { fontSize: `${fontSize}px` },
							'data-dr-readable': settings.readableWidth === false ? undefined : '1', // v1.0.90: readable line length
									dangerouslySetInnerHTML: { __html: (embedHtml?.for === text ? embedHtml.html : null) ?? renderedState.html }, // v1.0.104: the embed-filled html once it is in
								}))),
				h(SaveFontSize, { path, kind: 'markdown', fontSize }),
				h(LinkPreview, { key: 'preview', t, path, dir, onOpen })); // v1.0.107: the hover preview of linked notes
		}
		// persist font size with the scroll position
		function SaveFontSize({ path, kind, fontSize }) {
			useEffect(() => {
				const saved = getPos(path);
				if (saved && saved.kind === kind && saved.fontSize !== fontSize) savePos(path, { ...saved, fontSize });
			}, [fontSize]);
			return null;
		}

		// ---------- Text ----------
		// Large plain-text files render in line-aligned chunks with
		// content-visibility:auto — the DOM stays complete (search/highlight
		// unaffected) but layout work happens only near the viewport.
		const TEXT_CHUNK_THRESHOLD = 512 * 1024;
		const TEXT_CHUNK_SIZE = 96 * 1024;
		function splitTextChunks(text) {
			if (text.length <= TEXT_CHUNK_THRESHOLD) return null;
			const chunks = [];
			let start = 0;
			while (start < text.length) {
				let end = Math.min(text.length, start + TEXT_CHUNK_SIZE);
				if (end < text.length) {
					const nl = text.lastIndexOf('\n', end);
					if (nl > start + TEXT_CHUNK_SIZE / 2) end = nl + 1;
				}
				chunks.push(text.slice(start, end));
				start = end;
			}
			return chunks;
		}

		// readOnly (v1.0.80, right-sidebar tab): reading only — no edit button, never auto-enters edit mode
		function TextView({ path, settings, t, onStatus, onSidebar, sidebar, onEditingChange, autoEdit, readOnly = false, onConflict }) {
			const [state, setState] = useState({ status: 'loading' });
			const [fontSize, setFontSize] = useState(() => {
				const pos = getPos(path);
				return (pos && pos.kind === 'text' && typeof pos.fontSize === 'number' && pos.fontSize >= 9 && pos.fontSize <= 32) ? pos.fontSize : settings.fontSize;
			});
			const [query, setQuery] = useState('');
			const [count, setCount] = useState(0);
			const [index, setIndex] = useState(-1);
			const bodyRef = useRef(null);
			const scrollRef = useRef(null);
			const search = useDomSearch(bodyRef, (total, idx) => { setCount(total); setIndex(idx); }, onStatus, t);
			useEffect(() => { let alive = true; setState({ status: 'loading' }); onSidebar(null);
				const controller = new AbortController();
				fetchFile(path, 'text', controller.signal).then((text) => alive && setState({ status: 'ready', text }))
					.catch((e) => { if (alive && e?.name !== 'AbortError') setState({ status: 'error', message: e.message }); });
				return () => { alive = false; controller.abort(); };
			}, [path]);
			const textChunks = useMemo(() => (state.status === 'ready' ? splitTextChunks(state.text) : null), [state]);
			const editor = useEditMode({
				path,
				currentText: state.status === 'ready' ? state.text : null,
				onSaved: (text) => setState({ status: 'ready', text }),
				t, onStatus, autoEdit, readOnly, onConflict,
					autosave: settings?.autosave === true, // v1.0.96
			});
			useEffect(() => {
				onEditingChange?.(editor.editing);
				return () => onEditingChange?.(false);
			}, [editor.editing, onEditingChange]);
			const [editorQuery, setEditorQuery] = useState('');
			const editorSearch = useEditorSearch(editor.editing ? editor.draft : '');
			useScrollRestore(path, scrollRef, () => ({ kind: 'text', fontSize }), state.status === 'ready' && !editor.editing);
			if (state.status === 'error') return h('div', { className: 'dr-error' }, `${t('panel.error')}: ${state.message}`);
			if (state.status !== 'ready') return h('div', { className: 'dr-load' }, t('panel.loading'));
			return h(React.Fragment, null,
				h(ViewBar, null,
					editor.editing
						? h(React.Fragment, null,
							h(SearchControls, { t, query: editorQuery, setQuery: setEditorQuery, count: editorSearch.count, index: editorSearch.index,
								onEnter: (dirn) => (editorQuery.trim() ? editorSearch.run(editorQuery, dirn) : undefined),
								onPrev: () => editorSearch.navigate(-1), onNext: () => editorSearch.navigate(1) }),
								h('span', { style: { flex: 1 } }),
								h(EditControls, { t, editing: true, dirty: editor.dirty, busy: editor.busy, onEnter: editor.enter, onExit: editor.exit, onSave: editor.save }))
						: h(React.Fragment, null,
							h(SearchControls, { t, query, setQuery, count, index,
								onEnter: () => (query.trim() ? search.run(query, 1) : search.clear()),
								onPrev: () => search.navigate(-1), onNext: () => search.navigate(1) }),
							h('span', { style: { flex: 1 } }),
							h(Btn, { title: t('panel.fontSmaller'), onClick: () => setFontSize((s) => Math.max(10, s - 1)) }, 'A−'),
							h('span', { className: 'dr-badge' }, `${fontSize}px`),
							h(Btn, { title: t('panel.fontBigger'), onClick: () => setFontSize((s) => Math.min(40, s + 1)) }, 'A+'),
							h(Btn, { title: t('panel.fontReset'), onClick: () => setFontSize(settings.fontSize) }, 'A'),
							!readOnly && h(EditControls, { t, editing: false, dirty: false, busy: false, onEnter: editor.enter, onExit: editor.exit, onSave: editor.save }))),
				h('div', { className: 'dr-stage', style: { '--dr-line-height': clampLh(settings.lineHeight), '--dr-pad': `${drSidePad(settings.sideSpacing)}px` } }, // v1.0.121: the text's side spacing, a setting
					sidebar,
					editor.editing
						? h('div', { className: 'dr-scroll' },
							h(EditorPane, { showLines: settings.showLineNumbers === true, value: editor.draft, onChange: editor.setDraft, onSave: editor.save, busy: editor.busy, label: path, onComposition: editor.setComposing, getConflict: editor.getConflict, getDraftRevision: editor.getDraftRevision, areaRef: editorSearch.areaRef, baseRef: editor.baseRef }))
						: h('div', { className: 'dr-scroll', ref: scrollRef },
							h('pre', { className: 'dr-text', ref: bodyRef, style: { fontSize: `${fontSize}px` } },
								textChunks
									? textChunks.map((chunk, i) => h('div', { key: i, style: { contentVisibility: 'auto', containIntrinsicSize: 'auto 1200px' } }, chunk))
									: state.text))),
				h(SaveFontSize, { path, kind: 'text', fontSize }));
		}

		// ---------- PDF (continuous scroll) ----------
		function PdfView({ path, settings, t, onStatus, onSidebar, sidebar }) {
			const [docState, setDocState] = useState(null); // { doc, numPages }
			const [error, setError] = useState(null);
			const [scale, setScale] = useState(null);
			const [page, setPage] = useState(1);
			const [query, setQuery] = useState('');
			const [matches, setMatches] = useState(null); // null=idle []=none [{page,index}]
			const [matchIndex, setMatchIndex] = useState(-1);
			const scrollRef = useRef(null);
			const docRef = useRef(null);
			const shellsRef = useRef(new Map());
			const renderRef = useRef(new Map());
			const observerRef = useRef(null);
			const textCacheRef = useRef(new Map());
			const searchTokenRef = useRef(0);
			const scaleRef = useRef(null);
			scaleRef.current = scale;
			const pageRef = useRef(1);
			pageRef.current = page;
			const basePageHRef = useRef(0);

			// load document
			useEffect(() => {
				let alive = true; setDocState(null); setError(null); setScale(null); setPage(1); setMatches(null); setMatchIndex(-1);
				onSidebar(null);
				docRef.current?.destroy(); docRef.current = null;
				shellsRef.current.clear(); renderRef.current.clear(); textCacheRef.current.clear(); observerRef.current?.disconnect(); observerRef.current = null;
				searchTokenRef.current += 1; // kill any in-flight full-text search of the old document
				const controller = new AbortController();
				(async () => {
					try {
						const [lib, buf] = await Promise.all([loadPdfjs(), fetchFile(path, undefined, controller.signal)]);
						if (!alive) return;
						const doc = await lib.getDocument({ data: new Uint8Array(buf) }).promise;
						if (!alive) { doc.destroy(); return; }
						docRef.current = doc;
						setDocState({ doc, numPages: doc.numPages });
						onSidebar({ kind: 'pages', docKind: 'pdf', numPages: doc.numPages });
					} catch (e) { if (alive && e?.name !== 'AbortError') setError(e.message); }
				})();
				return () => { alive = false; controller.abort(); docRef.current?.destroy(); docRef.current = null; observerRef.current?.disconnect(); onSidebar(null); };
			}, [path]);

			// fit-width default scale + position restore, once doc ready
			useEffect(() => {
				if (!docState || scale !== null) return undefined;
				let alive = true;
				(async () => {
					try {
						const first = await docState.doc.getPage(1);
						if (!alive) return;
						const viewport = first.getViewport({ scale: 1 });
						basePageHRef.current = viewport.height;
						const width = viewport.width;
						const el = scrollRef.current;
						const available = el ? el.clientWidth - 36 : 800;
						const saved = getPos(path);
						const fit = clamp(Number((Math.min(1, available / Math.max(width, 1)).toFixed(3))), 0.5, 4);
						setScale(saved?.kind === 'pdf' && Number.isFinite(saved.scale) ? clamp(saved.scale, 0.5, 4) : fit);
						if (saved?.kind === 'pdf' && Number.isFinite(saved.page)) setPage(clamp(Math.round(saved.page), 1, docState.numPages));
					} catch { /* doc destroyed mid-load */ }
				})();
				return () => { alive = false; };
			}, [docState]);

			// command a page render into its shell
			const renderPage = useCallback(async (pageNumber) => {
				const doc = docRef.current;
				const shell = shellsRef.current.get(pageNumber);
				const target = scaleRef.current; // capture: scale may change mid-render
				if (!doc || !shell || target === null) return;
				const rs = renderRef.current.get(pageNumber) ?? { rendering: false, renderedScale: 0 };
				if (rs.rendering || rs.renderedScale === target) return;
				rs.rendering = true;
				renderRef.current.set(pageNumber, rs);
				let ok = false;
				try {
					const pg = await doc.getPage(pageNumber);
					if (!docRef.current || !shellsRef.current.get(pageNumber)) return;
					const viewport = pg.getViewport({ scale: target });
					let canvas = shell.querySelector('canvas');
					if (!canvas) { canvas = document.createElement('canvas'); shell.appendChild(canvas); }
					const dpr = window.devicePixelRatio || 1;
					canvas.width = Math.floor(viewport.width * dpr);
					canvas.height = Math.floor(viewport.height * dpr);
					canvas.style.width = `${Math.floor(viewport.width)}px`;
					canvas.style.height = `${Math.floor(viewport.height)}px`;
					// pin the shell height so recycling the canvas cannot shift layout
					shell.style.height = `${Math.floor(viewport.height)}px`;
					shell.dataset.h = '1';
					const context = canvas.getContext('2d', { alpha: false });
					context.setTransform(dpr, 0, 0, dpr, 0, 0);
					await pg.render({ canvasContext: context, viewport }).promise;
					if (!docRef.current) return;
					ok = true;
				} catch (e) {
					shell.setAttribute('data-error', t('panel.pdfRenderFailed'));
					const bad = shell.querySelector('canvas');
					if (bad) { bad.width = 1; bad.height = 1; bad.remove(); } // failed renders must not hold bitmaps
				} finally {
					const rs3 = renderRef.current.get(pageNumber);
					if (rs3) { rs3.rendering = false; rs3.renderedScale = ok ? target : 0; }
					if (ok && scaleRef.current !== target) void renderPage(pageNumber); // zoom moved on: re-render at the new scale
				}
			}, []);

			// release the bitmap of pages far outside the viewport (canvas LRU)
			const prunePage = useCallback((pageNumber) => {
				const rs = renderRef.current.get(pageNumber);
				if (!rs || rs.rendering || rs.renderedScale === 0) return;
				const shell = shellsRef.current.get(pageNumber);
				const canvas = shell?.querySelector('canvas');
				if (canvas) { canvas.width = 1; canvas.height = 1; canvas.remove(); }
				rs.renderedScale = 0;
				// unpin the height and re-estimate at the CURRENT scale so the scrollbar
				// does not jump when the page re-renders after a zoom change
				if (shell && scaleRef.current !== null && basePageHRef.current > 0) {
					delete shell.dataset.h;
					shell.style.height = `${Math.round(basePageHRef.current * scaleRef.current)}px`;
				}
			}, []);

			const renderVisible = useCallback(() => {
				const el = scrollRef.current;
				if (!el) return;
				const top = el.scrollTop - 900;
				const bottom = el.scrollTop + el.clientHeight + 900;
				const current = pageRef.current;
				const keep = Math.max(4, Math.round(12 / Math.max(0.75, scaleRef.current ?? 1))); // high zoom = heavy bitmaps: keep fewer
				for (const [num, shell] of shellsRef.current.entries()) {
					const shellTop = shell.offsetTop;
					const near = shellTop + shell.offsetHeight >= top && shellTop <= bottom;
					if (near) void renderPage(num);
					else if (Math.abs(num - current) > keep) prunePage(num);
				}
			}, [renderPage, prunePage]);

			// observer + shells after doc ready
			useEffect(() => {
				if (!docState || !scrollRef.current) return;
				const observer = new IntersectionObserver((entries) => {
					for (const entry of entries) {
						if (!entry.isIntersecting) continue;
						const num = Number(entry.target.dataset.page || '0');
						if (num > 0) void renderPage(num);
					}
				}, { root: scrollRef.current, rootMargin: '900px 0px', threshold: 0.01 });
				observerRef.current = observer;
				for (const shell of shellsRef.current.values()) observer.observe(shell);
				// after shells mount: jump to restored page
				const target = page;
				requestAnimationFrame(() => {
					scrollToPage(target, 'auto');
					renderVisible();
				});
				return () => { observer.disconnect(); observerRef.current = null; };
			}, [docState]);

			// scale change: invalidate rendered pages, keep page anchored
			useEffect(() => {
				if (scale === null || !docState) return;
				for (const rs of renderRef.current.values()) rs.renderedScale = 0;
				// pre-size not-yet-rendered shells with the page-1 estimate so the
				// scrollbar does not jump as pages render in
				if (basePageHRef.current > 0) {
					for (const shell of shellsRef.current.values()) {
						if (!shell.dataset.h) shell.style.height = `${Math.round(basePageHRef.current * scale)}px`;
					}
				}
				requestAnimationFrame(() => { scrollToPage(pageRef.current, 'auto'); renderVisible(); });
			}, [scale]);

			const scrollToPage = useCallback((pageNumber, behavior = 'smooth') => {
				const shell = shellsRef.current.get(clamp(pageNumber, 1, docRef.current?.numPages ?? 1));
				if (!shell) return;
				setPage(clamp(pageNumber, 1, docRef.current.numPages));
				shell.scrollIntoView({ behavior, block: 'start' });
				void renderPage(clamp(pageNumber, 1, docRef.current.numPages));
			}, [renderPage]);

			// viewport page tracking + position save + status
			useEffect(() => {
				const el = scrollRef.current;
				if (!el || !docState) return;
				let raf = 0;
				let timer;
				let closest = 1; // declared here: the debounce timer below must see it
				const onScroll = () => {
					if (raf) return;
					raf = requestAnimationFrame(() => {
						raf = 0;
						const mid = el.scrollTop + el.clientHeight / 2;
						closest = 1;
						let best = Infinity;
						for (const [num, shell] of shellsRef.current.entries()) {
							const center = shell.offsetTop + shell.offsetHeight / 2;
							const distance = Math.abs(center - mid);
							if (distance < best) { best = distance; closest = num; }
						}
						setPage((prev) => (closest !== prev ? closest : prev));
						renderVisible();
					});
					clearTimeout(timer);
					timer = setTimeout(() => {
						if (docRef.current && scaleRef.current !== null) {
							savePos(path, { kind: 'pdf', page: closest, scale: scaleRef.current });
						}
						onStatus(`${t('panel.page')} ${closest}/${docRef.current?.numPages} • ${Math.round(scaleRef.current * 100)}%`);
					}, 300);
				};
				el.addEventListener('scroll', onScroll, { passive: true });
				return () => {
					el.removeEventListener('scroll', onScroll);
					clearTimeout(timer);
					if (raf) cancelAnimationFrame(raf);
					if (scaleRef.current !== null && shellsRef.current.size > 0) {
						// docRef is already null after the load effect's cleanup — but the
						// document was real when this listener was bound, so flush anyway
						savePos(path, { kind: 'pdf', page: closest, scale: scaleRef.current });
					}
				};
			}, [docState]);

			// ctrl/cmd wheel zoom (throttled)
			useEffect(() => {
				const el = scrollRef.current;
				if (!el || !docState) return;
				let last = 0;
				const onWheel = (event) => {
					if (!(event.ctrlKey || event.metaKey)) return;
					event.preventDefault();
					const now = Date.now();
					if (now - last < 60) return;
					last = now;
					setScale((s) => (s === null ? s : clamp(Number((s + (event.deltaY < 0 ? 0.1 : -0.1)).toFixed(2)), 0.5, 4)));
				};
				el.addEventListener('wheel', onWheel, { passive: false });
				return () => el.removeEventListener('wheel', onWheel);
			}, [docState]);

			// sidebar thumbnails navigate
			useEffect(() => {
				if (!docState) return;
				onSidebar({ kind: 'pages', docKind: 'pdf', numPages: docState.numPages, currentPage: page, go: (n) => scrollToPage(n, 'smooth') });
			}, [page, scrollToPage]);

			// PDF text search
			const runSearch = useCallback(async (direction) => {
				const doc = docRef.current;
				const needle = query.trim().toLowerCase();
				const scan = async () => {
				if (!doc) return;
				if (!needle) { setMatches(null); setMatchIndex(-1); return; }
				if (!settings.pdfTextLayer) { onStatus(t('panel.pdfSearchDisabled')); return; }
				let current = matches;
				if (searchDirtyRef.current || !Array.isArray(current)) {
					const token = ++searchTokenRef.current;
					onStatus(t('panel.searching'));
					const found = [];
					for (let p = 1; p <= doc.numPages; p += 1) {
						if (searchTokenRef.current !== token) return;
						let text = textCacheRef.current.get(p);
						if (text === undefined) {
							const pg = await doc.getPage(p);
							const content = await pg.getTextContent();
							text = content.items.map((item) => (typeof item.str === 'string' ? item.str : '')).join(' ');
							if (searchTokenRef.current !== token) return; // check BEFORE caching: never pollute a new document
							textCacheRef.current.set(p, text);
						if (textCacheRef.current.size > 500) { // bound the cache: big books would otherwise hold tens of MB
							const keys = [...textCacheRef.current.keys()].slice(0, 250);
							for (const k of keys) textCacheRef.current.delete(k);
						}
						}
						if (searchTokenRef.current !== token) return;
						let from = 0;
						const lowered = text.toLowerCase();
						while (from < lowered.length) {
							const at = lowered.indexOf(needle, from);
							if (at < 0) break;
							found.push({ page: p, index: at });
							from = at + needle.length;
						}
					}
					if (searchTokenRef.current !== token) return;
					current = found;
					setMatches(found);
					setMatchIndex(-1);
					searchDirtyRef.current = false;
					if (found.length === 0) { onStatus(t('panel.noMatches')); return; }
				}
				if (!current || current.length === 0) { onStatus(t('panel.noMatches')); return; }
				const next = matchIndex < 0 ? 0 : matchIndex + direction;
				const normalized = ((next % current.length) + current.length) % current.length;
				setMatchIndex(normalized);
				scrollToPage(current[normalized].page, 'smooth');
				onStatus(`${normalized + 1}/${current.length} • ${t('panel.page')} ${current[normalized].page}`);
				};
				try { await scan(); } catch { /* doc destroyed mid-scan */ }
			}, [query, matches, matchIndex, scrollToPage, settings.pdfTextLayer]);
			const searchDirtyRef = useRef(true);
			useEffect(() => {
				searchTokenRef.current += 1; // new query or new document cancels the in-flight scan
				searchDirtyRef.current = true;
				setMatches(null);
				setMatchIndex(-1);
			}, [query, path]);

			if (error) return h('div', { className: 'dr-error' }, `${t('panel.error')}: ${error}`);
			if (!docState) return h('div', { className: 'dr-load' }, t('panel.loadingPdf'));
			return h(React.Fragment, null,
				h(ViewBar, null,
					h(SearchControls, { t, query, setQuery, count: matches?.length ?? 0, index: matchIndex, disabled: !settings.pdfTextLayer,
						onEnter: (dirn) => void runSearch(dirn), onPrev: () => void runSearch(-1), onNext: () => void runSearch(1) }),
					h('span', { style: { flex: 1 } }),
					h('span', { className: 'dr-badge' }, `${page}/${docState.numPages}`),
					h(Btn, { title: t('panel.prevPage'), onClick: () => scrollToPage(page - 1), disabled: page <= 1 }, '‹'),
					h(Btn, { title: t('panel.nextPage'), onClick: () => scrollToPage(page + 1), disabled: page >= docState.numPages }, '›'),
					h(Btn, { title: t('panel.zoomOut'), onClick: () => setScale((s) => clamp(Number(((s ?? 1) - 0.1).toFixed(2)), 0.5, 4)) }, '−'),
					h('span', { className: 'dr-badge' }, scale === null ? '' : `${Math.round(scale * 100)}%`),
					h(Btn, { title: t('panel.zoomIn'), onClick: () => setScale((s) => clamp(Number(((s ?? 1) + 0.1).toFixed(2)), 0.5, 4)) }, '+'),
					h(Btn, { title: t('panel.zoomReset'), onClick: () => setScale(1) }, '100%')),
				h('div', { className: 'dr-stage' },
					sidebar,
					h('div', { className: 'dr-scroll', ref: scrollRef },
						h('div', { className: 'dr-pdf-doc' },
							Array.from({ length: docState.numPages }, (_, i) => h('div', {
								key: i + 1, className: 'dr-pdf-shell', 'data-page': `${i + 1}`,
								ref: (el) => { if (el) shellsRef.current.set(i + 1, el); else shellsRef.current.delete(i + 1); },
							}))))));
		}

		// ---------- DOCX ----------
		function DocxView({ path, settings, t, onStatus, onSidebar, sidebar }) {
			const [error, setError] = useState(null);
			const [ready, setReady] = useState(false);
			const [zoom, setZoom] = useState(null);
			const [page, setPage] = useState(1);
			const [pageCount, setPageCount] = useState(1);
			const scrollRef = useRef(null);
			const rootRef = useRef(null); // .dr-docx-inner
			const pagesRef = useRef([]); // page elements / anchors
			const metaPagesRef = useRef(null);
			const zoomRef = useRef(null);
			zoomRef.current = zoom;
			const pageRef = useRef(1);
			pageRef.current = page;

			const scrollToPage = useCallback((pageNumber, behavior = 'smooth') => {
				const pages = pagesRef.current;
				if (pages.length === 0) return;
				const normalized = clamp(pageNumber, 1, pages.length);
				setPage(normalized);
				pagesRef.current[normalized - 1]?.scrollIntoView({ behavior, block: 'start' });
			}, []);

			// render + page synthesis
			useEffect(() => {
				let alive = true; setError(null); setReady(false); setZoom(null); setPage(1); setPageCount(1); onSidebar(null);
				restoredRef.current = false;
				pagesRef.current = []; metaPagesRef.current = null;
				const controller = new AbortController();
				(async () => {
					try {
						const [vendor, buf] = await Promise.all([loadVendor(), fetchFile(path, undefined, controller.signal)]);
						if (!alive || !rootRef.current) return;
						if (buf.byteLength > 100 * 1024 * 1024) throw new Error(t('panel.docxTooLarge'));
						rootRef.current.innerHTML = '';
						// metadata page count from docProps/app.xml (VSCode-extension behaviour)
						try {
							const zip = await vendor.JSZip.loadAsync(buf);
							const appXml = zip.file('docProps/app.xml');
							if (appXml) {
								const xml = await appXml.async('string');
								const parsed = new DOMParser().parseFromString(xml, 'application/xml');
								const pagesNode = Array.from(parsed.getElementsByTagName('*')).find((n) => n.localName === 'Pages');
								const value = Number.parseInt(pagesNode?.textContent?.trim() ?? '', 10);
								if (Number.isFinite(value) && value > 0 && value <= 5000) metaPagesRef.current = value;
							}
						} catch { /* metadata optional */ }
						if (!alive) return;
						await vendor.loadDocx().renderAsync(buf, rootRef.current, null, {
							inWrapper: true, ignoreWidth: false, ignoreHeight: false,
							breakPages: settings.docxBreakPages,
							renderHeaders: true, renderFooters: true, renderFootnotes: true, renderEndnotes: true,
							ignoreLastRenderedPageBreak: false, useBase64URL: true,
							experimental: true, renderChanges: true, renderComments: true, renderAltChunks: true,
						});
						if (!alive) return;
						// page synthesis: sections when paginated, else virtual anchors by height
						const wrapper = rootRef.current.querySelector('.docx-wrapper');
						const sections = wrapper ? Array.from(wrapper.querySelectorAll(':scope > section.docx')) : [];
						const buildPages = () => {
							if (sections.length > 1) {
								sections.forEach((s, i) => s.setAttribute('data-page', `${i + 1}`));
								return sections;
							}
							const single = sections[0] ?? wrapper;
							if (!single) return [rootRef.current];
							const styles = getComputedStyle(single);
							const width = Number.parseFloat(styles.width) || single.clientWidth || 794;
							const minHeight = Number.parseFloat(styles.minHeight);
							const declared = Number.parseFloat(styles.height);
							const pageHeight = (Number.isFinite(minHeight) && minHeight > 0 ? minHeight
								: Number.isFinite(declared) && declared > 0 ? declared : width * 1.414) || width * 1.414;
							const childMax = Array.from(single.children).reduce((max, child) => Math.max(max, child.offsetTop + child.offsetHeight), 0);
							const totalHeight = Math.max(single.scrollHeight, single.offsetHeight, childMax, pageHeight);
							const estimated = pageHeight > 0 ? Math.max(1, Math.ceil(totalHeight / pageHeight)) : 1;
							const meta = metaPagesRef.current && metaPagesRef.current > 1 ? Math.round(metaPagesRef.current) : 1;
							const target = Math.max(estimated, meta);
							single.style.position = 'relative';
							single.querySelectorAll(':scope > .dr-docx-anchor').forEach((a) => a.remove());
							if (target <= 1) { single.setAttribute('data-page', '1'); return [single]; }
							const anchors = [];
							const maxTop = Math.max(0, totalHeight - 1);
							for (let i = 0; i < target; i += 1) {
								const anchor = document.createElement('div');
								anchor.className = 'dr-docx-anchor';
								anchor.setAttribute('data-page', `${i + 1}`);
								anchor.style.top = `${Math.round(maxTop * (target <= 1 ? 0 : i / (target - 1)))}px`;
								single.appendChild(anchor);
								anchors.push(anchor);
							}
							return anchors;
						};
						pagesRef.current = buildPages();
						setPageCount(Math.max(pagesRef.current.length, 1));
						// default fit-width zoom
						const firstPage = wrapper?.querySelector(':scope > section.docx');
						const pageWidth = firstPage?.offsetWidth ?? 794;
						const available = scrollRef.current ? scrollRef.current.clientWidth - 36 : 800;
						const fit = clamp(Number((Math.min(1, available / Math.max(pageWidth, 1)).toFixed(3))), 0.5, 3);
						const saved = getPos(path);
						setZoom(saved?.kind === 'docx' && Number.isFinite(saved.scale) ? clamp(saved.scale, 0.5, 3) : fit);
						setReady(true);
						onStatus(t('panel.docxRendered'));
						// second layout pass
						requestAnimationFrame(() => requestAnimationFrame(() => {
							if (!alive) return;
							pagesRef.current = buildPages();
							setPageCount(Math.max(pagesRef.current.length, 1));
						}));
					} catch (e) { if (alive && e?.name !== 'AbortError') setError(e.message); }
				})();
				return () => { alive = false; controller.abort(); if (rootRef.current) rootRef.current.innerHTML = ''; onSidebar(null); };
			}, [path, settings.docxBreakPages]);

			// apply zoom via CSS zoom; restore the saved scroll position only once after first render
			const restoredRef = useRef(false);
			useEffect(() => {
				const inner = rootRef.current;
				if (!inner || zoom === null) return;
				inner.style.zoom = `${zoom}`;
				if (restoredRef.current) return;
				restoredRef.current = true;
				const saved = getPos(path);
				if (saved?.kind === 'docx' && typeof saved.scrollTop === 'number') {
					requestAnimationFrame(() => { if (scrollRef.current) scrollRef.current.scrollTop = saved.scrollTop; });
				}
			}, [zoom, ready]);

			// viewport page tracking + save
			useEffect(() => {
				const el = scrollRef.current;
				if (!el || !ready) return;
				let raf = 0; let timer;
				const onScroll = () => {
					if (raf) return;
					raf = requestAnimationFrame(() => {
						raf = 0;
						const top = el.getBoundingClientRect().top + 12;
						let active = 1; let nearest = 1; let nearestDistance = Infinity;
						pagesRef.current.forEach((pel, i) => {
							const num = Number.parseInt(pel.getAttribute('data-page') || `${i + 1}`, 10) || i + 1;
							const distance = pel.getBoundingClientRect().top - top;
							if (distance <= 0) active = num;
							if (Math.abs(distance) < nearestDistance) { nearestDistance = Math.abs(distance); nearest = num; }
						});
						const next = active || nearest;
						setPage((prev) => (next !== prev ? next : prev));
					});
					clearTimeout(timer);
					timer = setTimeout(() => {
						savePos(path, { kind: 'docx', scrollTop: Math.round(el.scrollTop), scale: zoomRef.current ?? 1 });
						onStatus(`${t('panel.page')} ${pageRef.current}/${pagesRef.current.length} • ${Math.round((zoomRef.current ?? 1) * 100)}%`);
					}, 300);
				};
				el.addEventListener('scroll', onScroll, { passive: true });
				return () => { el.removeEventListener('scroll', onScroll); clearTimeout(timer); if (raf) cancelAnimationFrame(raf); };
			}, [ready]);

			// ctrl/cmd wheel zoom
			useEffect(() => {
				const el = scrollRef.current;
				if (!el || !ready) return;
				let last = 0;
				const onWheel = (event) => {
					if (!(event.ctrlKey || event.metaKey)) return;
					event.preventDefault();
					const now = Date.now();
					if (now - last < 60) return;
					last = now;
					setZoom((z) => (z === null ? z : clamp(Number((z + (event.deltaY < 0 ? 0.1 : -0.1)).toFixed(2)), 0.5, 3)));
				};
				el.addEventListener('wheel', onWheel, { passive: false });
				return () => el.removeEventListener('wheel', onWheel);
			}, [ready]);

			// sidebar pages
			useEffect(() => {
				if (!ready) return;
				onSidebar({ kind: 'pages', docKind: 'docx', numPages: pageCount, currentPage: page, go: (n) => scrollToPage(n, 'smooth') });
			}, [ready, page, pageCount, scrollToPage]);

			if (error) return h('div', { className: 'dr-error' }, `${t('panel.error')}: ${error}`);
			return h(React.Fragment, null,
				h(ViewBar, null,
					h('span', { className: 'dr-badge' }, `${page}/${pageCount}`),
					h(Btn, { title: t('panel.prevPage'), onClick: () => scrollToPage(page - 1), disabled: page <= 1 }, '‹'),
					h(Btn, { title: t('panel.nextPage'), onClick: () => scrollToPage(page + 1), disabled: page >= pageCount }, '›'),
					h('span', { style: { flex: 1 } }),
					h(Btn, { title: t('panel.zoomOut'), onClick: () => setZoom((z) => clamp(Number(((z ?? 1) - 0.1).toFixed(2)), 0.5, 3)) }, '−'),
					h('span', { className: 'dr-badge' }, zoom === null ? '' : `${Math.round(zoom * 100)}%`),
					h(Btn, { title: t('panel.zoomIn'), onClick: () => setZoom((z) => clamp(Number(((z ?? 1) + 0.1).toFixed(2)), 0.5, 3)) }, '+'),
					h(Btn, { title: t('panel.zoomReset'), onClick: () => setZoom(1) }, '100%')),
				h('div', { className: 'dr-stage' },
					sidebar,
					h('div', { className: 'dr-scroll dr-docx-scroll', ref: scrollRef },
						h('div', { className: 'dr-docx-inner', ref: rootRef }),
						!ready && !error && h('div', { className: 'dr-load' }, t('panel.loading')))));
		}

		// ---------- Image ----------
		function ImageView({ path, t, onStatus, onSidebar }) {
			const [error, setError] = useState(null);
			const [natural, setNatural] = useState(null); // {width,height}
			const [scale, setScale] = useState(1);
			const [rotation, setRotation] = useState(0);
			const [fitMode, setFitMode] = useState('window'); // null | 'window' | 'width'
			const stageRef = useRef(null);
			const scrollRef = useRef(null);
			const [viewportTick, setViewportTick] = useState(0);
			const pendingScrollRef = useRef(null);
			const [downsampled, setDownsampled] = useState(null); // blob URL for huge images
			const downsampledRef = useRef(null);
			const dsTokenRef = useRef(0); // invalidates in-flight downsampling on file switch
			useEffect(() => () => { if (downsampledRef.current) URL.revokeObjectURL(downsampledRef.current); }, []);
			useEffect(() => {
				let raf = 0;
				const onResize = () => {
					if (raf) return;
					raf = requestAnimationFrame(() => { raf = 0; setViewportTick((v) => v + 1); });
				};
				window.addEventListener('resize', onResize);
				return () => { window.removeEventListener('resize', onResize); if (raf) cancelAnimationFrame(raf); };
			}, []);

			// restore (also resets stale state when switching image -> image)
			useEffect(() => {
				setError(null);
				setNatural(null);
				pendingScrollRef.current = null;
				dsTokenRef.current += 1;
				if (downsampledRef.current) { URL.revokeObjectURL(downsampledRef.current); downsampledRef.current = null; }
				setDownsampled(null);
				const saved = getPos(path);
				if (saved?.kind === 'image') {
					setScale(Number.isFinite(saved.scale) ? clamp(saved.scale, 0.1, 8) : 1);
					setRotation(Number.isFinite(saved.rotation) ? ((Math.round(saved.rotation) % 360) + 360) % 360 : 0);
					setFitMode(saved.fitMode === 'width' || saved.fitMode === 'window' ? saved.fitMode : 'window');
					if (typeof saved.scrollTop === 'number') pendingScrollRef.current = saved.scrollTop;
				} else {
					setScale(1); setRotation(0); setFitMode('window');
				}
				onSidebar(null);
			}, [path]);

			// save (debounced on any transform change OR plain scrolling)
			useEffect(() => {
				if (!natural) return undefined;
				let timer;
				const save = () => {
					timer = setTimeout(() => {
						savePos(path, { kind: 'image', scale, rotation, fitMode, scrollTop: Math.round(scrollRef.current?.scrollTop ?? 0) });
					}, 300);
				};
				const el = scrollRef.current;
				el?.addEventListener('scroll', save, { passive: true });
				save();
				return () => { el?.removeEventListener('scroll', save); clearTimeout(timer); };
			}, [natural, scale, rotation, fitMode]);

			// effective scale under fit modes (rotation-aware)
			const effective = useMemo(() => {
				if (!natural) return 1;
				if (!fitMode) return scale;
				const swapped = rotation % 180 !== 0;
				const w = swapped ? natural.height : natural.width;
				const hSwapped = swapped ? natural.width : natural.height;
				const el = scrollRef.current;
				const viewportWidth = Math.max((el?.clientWidth ?? 800) - 76, 1);
				const viewportHeight = Math.max((el?.clientHeight ?? 600) - 76, 1);
				if (fitMode === 'width') return clamp(viewportWidth / Math.max(w, 1), 0.1, 8);
				return clamp(Math.min(viewportWidth / Math.max(w, 1), viewportHeight / Math.max(hSwapped, 1)), 0.1, 8);
			}, [natural, fitMode, rotation, scale, viewportTick]);

			// stage sizing so transform overflow scrolls correctly
			const stageSize = useMemo(() => {
				if (!natural) return null;
				const swapped = rotation % 180 !== 0;
				const w = (swapped ? natural.height : natural.width) * effective;
				const h = (swapped ? natural.width : natural.height) * effective;
				return { width: Math.ceil(w), height: Math.ceil(h) };
			}, [natural, rotation, effective]);

			// The <img> keeps its NATURAL layout size and is scaled/rotated purely
			// visually, so the transform must anchor at the img's TOP-LEFT and
			// compensate rotation with a display-unit translate — anything else
			// (e.g. origin center) draws the picture around the layout box's
			// center, thousands of px right of the stage for large images
			// (invisible until scrolled: the "empty stage + h-scrollbar" bug).
			const imgTransform = useMemo(() => {
				if (!natural) return 'none';
				const s = effective;
				const px = (v) => `${Math.round(v * 100) / 100}px`;
				const w = natural.width * s, h = natural.height * s;
				if (rotation === 90) return `translate(${px(h)}, 0px) rotate(90deg) scale(${s})`;
				if (rotation === 180) return `translate(${px(w)}, ${px(h)}) rotate(180deg) scale(${s})`;
				if (rotation === 270) return `translate(0px, ${px(w)}) rotate(270deg) scale(${s})`;
				return `scale(${s})`;
			}, [natural, rotation, effective]);

			// ctrl wheel zoom
			useEffect(() => {
				const el = scrollRef.current;
				if (!el) return;
				let last = 0;
				const onWheel = (event) => {
					if (!(event.ctrlKey || event.metaKey)) return;
					event.preventDefault();
					const now = Date.now();
					if (now - last < 60) return;
					last = now;
					setFitMode(null);
					setScale((s) => clamp(Number((s + (event.deltaY < 0 ? 0.1 : -0.1)).toFixed(2)), 0.1, 8));
				};
				el.addEventListener('wheel', onWheel, { passive: false });
				return () => el.removeEventListener('wheel', onWheel);
			}, []);

			const reset = () => { setScale(1); setRotation(0); setFitMode(null); };
			const isDefault = fitMode === null && rotation === 0 && Math.abs(scale - 1) < 0.001;

			if (error) return h('div', { className: 'dr-error' }, `${t('panel.error')}: ${error}`);
			return h(React.Fragment, null,
				h(ViewBar, null,
					h(Btn, { title: t('panel.zoomOut'), onClick: () => { setFitMode(null); setScale((s) => clamp(Number((s - 0.1).toFixed(2)), 0.1, 8)); }, disabled: !natural || effective <= 0.1 + 1e-9 }, '−'),
					h('span', { className: 'dr-badge' }, `${Math.round(effective * 100)}%`),
					h(Btn, { title: t('panel.zoomIn'), onClick: () => { setFitMode(null); setScale((s) => clamp(Number((s + 0.1).toFixed(2)), 0.1, 8)); }, disabled: !natural || effective >= 8 - 1e-9 }, '+'),
					h(Btn, { title: t('panel.zoomReset'), onClick: reset, disabled: !natural || isDefault }, '100%'),
					h(Btn, { title: t('panel.rotateLeft'), onClick: () => setRotation((r) => (r + 270) % 360), disabled: !natural }, '↺'),
					h(Btn, { title: t('panel.rotateRight'), onClick: () => setRotation((r) => (r + 90) % 360), disabled: !natural }, '↻'),
					h(Btn, { title: t('panel.fitWindow'), onClick: () => setFitMode('window'), pressed: fitMode === 'window', disabled: !natural }, t('panel.fitWindow')),
					h(Btn, { title: t('panel.fitWidth'), onClick: () => setFitMode('width'), pressed: fitMode === 'width', disabled: !natural }, t('panel.fitWidth'))),
				h('div', { className: 'dr-stage' },
					h('div', { className: 'dr-scroll', ref: scrollRef },
						h('div', { className: 'dr-image-host' },
							h('div', { className: 'dr-image-stage', ref: stageRef, style: stageSize ? { width: `${stageSize.width + 29}px`, height: `${stageSize.height + 29}px` } : undefined },
								h('img', {
									src: downsampled ?? FILE_URL(path), alt: path, decoding: 'async',
									onLoad: async (e) => {
										const img = e.currentTarget;
										const width = img.naturalWidth;
										const height = img.naturalHeight;
										// giant bitmaps (>8192px) can request GB-scale decode memory: downsample once
										if ((width > 8192 || height > 8192) && !downsampledRef.current) {
										const token = dsTokenRef.current;
											try {
												const ratio = Math.min(1, 8192 / Math.max(width, height));
												const bmp = await createImageBitmap(img, { resizeWidth: Math.max(1, Math.round(width * ratio)), resizeHeight: Math.max(1, Math.round(height * ratio)), resizeQuality: 'good' });
												const canvas = document.createElement('canvas');
												canvas.width = bmp.width; canvas.height = bmp.height;
												canvas.getContext('2d').drawImage(bmp, 0, 0);
												bmp.close?.();
												const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
												if (blob) {
													const url = URL.createObjectURL(blob);
													if (token !== dsTokenRef.current) { URL.revokeObjectURL(url); return; } // stale: user moved on
													downsampledRef.current = url;
													setDownsampled(url); // reloads <img> at display size; onLoad fires again
													return;
												}
											} catch { /* keep the original image */ }
										}
										setNatural({ width: img.naturalWidth, height: img.naturalHeight });
										// restore the scroll offset only now that layout has real height
										const pending = pendingScrollRef.current;
										if (pending !== null) {
											pendingScrollRef.current = null;
											requestAnimationFrame(() => { if (scrollRef.current) scrollRef.current.scrollTop = pending; });
										}
									},
									onError: () => setError('image failed to load'),
									style: {
										width: natural ? `${natural.width}px` : undefined,
										height: natural ? `${natural.height}px` : undefined,
										transform: imgTransform,
										opacity: natural ? 1 : 0,
									},
								}))))));
		}

		// ---------- sanitized HTML / EPUB rendering ----------
// URL parsers strip NUL..space and DEL before scheme detection, so a raw
// /^javascript:/ test misses "java\tscript:" — normalize first, then decide
// by scheme instead of by deny-list.
function docUrlKind(value) {
	const norm = (value || '').replace(/[\x00-\x20\x7f]/gu, '');
	if (!norm) return 'none';
	if (norm.startsWith('#')) return 'anchor';
	if (/^[a-z][a-z0-9+.\-]*:/iu.test(norm)) {
		if (/^data:image\//iu.test(norm)) return 'inline-image';
		try {
			const { protocol } = new URL(norm);
			if (protocol === 'http:' || protocol === 'https:') return 'external';
			if (protocol === 'blob:') return 'asset'; // page-local blob we created ourselves
			return 'blocked';
		} catch {
			return 'blocked';
		}
	}
	return 'relative';
}

const SANITIZE_REMOVE = 'script,iframe,object,embed,link,meta,base,form,video,audio,source,track,picture,style';
/** Strip executable content and any remote-request surface from a fragment:
 * dangerous elements, on* handlers, non-http(s) absolute URLs, srcset/poster
 * beacons. Also descends into <template> content. */
function sanitizeFragment(root) {
	root.querySelectorAll(SANITIZE_REMOVE).forEach((el) => el.remove());
	const clean = (scope) => {
		for (const el of scope.querySelectorAll('*')) {
			for (const attr of [...el.attributes]) {
				const name = attr.name.toLowerCase();
				const value = attr.value;
				if (name.startsWith('on')) { el.removeAttribute(attr.name); continue; }
				if (name === 'srcset' || name === 'poster' || name === 'loading') { el.removeAttribute(attr.name); continue; }
				if (name === 'href' || name === 'src' || name === 'xlink:href') {
					const kind = docUrlKind(value);
					if (kind === 'blocked' || kind === 'none') el.removeAttribute(attr.name);
				}
			}
			if ((el.localName || el.tagName || '').toLowerCase() === 'a') {
				el.setAttribute('target', '_blank');
				el.setAttribute('rel', 'noopener noreferrer');
			}
		}
		for (const tpl of scope.querySelectorAll('template')) clean(tpl.content);
	};
	clean(root);
}

/**
 * Whitelisted click guard for sanitized containers: external -> system
 * browser, anchors -> smooth scroll, supported relative docs -> open in the
 * reader, everything else blocked (never falls through to default nav).
 */
function useGuardedLinks(ref, enabled, opts = {}) {
	const { onOpen, dir } = opts;
	const onOpenRef = useRef(onOpen);
	onOpenRef.current = onOpen;
	useEffect(() => {
		const root = ref.current;
		if (!root || !enabled) return undefined;
		const onClick = (event) => {
			const anchor = event.target.closest('a[href]');
			if (!anchor) return;
			const href = anchor.getAttribute('href') || '';
			const kind = docUrlKind(href);
			event.preventDefault(); // navigation is opt-in only
			if (kind === 'external') { window.open(href, '_blank', 'noopener,noreferrer'); return; }
			if (kind === 'anchor') {
				let id = href.slice(1);
				try { id = decodeURIComponent(id); } catch { /* keep raw */ }
				root.querySelector(`[id="${drCssEscape(id)}"], a[name="${drCssEscape(id)}"]`)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
				return;
			}
			if (kind === 'relative' && onOpenRef.current && dir) {
				const resolved = joinDir(dir, href);
				if (resolved && kindOf(resolved)) { onOpenRef.current(resolved); return; }
			}
		};
		root.addEventListener('click', onClick);
		return () => root.removeEventListener('click', onClick);
	}, [enabled, dir]);
}

function FontControls({ t, fontSize, setFontSize, settings }) {
	return h(React.Fragment, null,
		h(Btn, { title: t('panel.fontSmaller'), onClick: () => setFontSize((s) => Math.max(10, s - 1)) }, 'A−'),
		h('span', { className: 'dr-badge' }, `${fontSize}px`),
		h(Btn, { title: t('panel.fontBigger'), onClick: () => setFontSize((s) => Math.min(40, s + 1)) }, 'A+'),
		h(Btn, { title: t('panel.fontReset'), onClick: () => setFontSize(settings.fontSize) }, 'A'));
}

		/** Local .html/.htm file: parsed, sanitized, images routed through the file endpoint. */
		function HtmlView({ path, settings, t, onStatus, onSidebar, sidebar }) {
			const [state, setState] = useState({ status: 'loading' });
			const [fontSize, setFontSize] = useState(() => {
				const pos = getPos(path);
				return (pos && pos.kind === 'html' && typeof pos.fontSize === 'number' && pos.fontSize >= 9 && pos.fontSize <= 32) ? pos.fontSize : settings.fontSize;
			});
			const [query, setQuery] = useState('');
			const [count, setCount] = useState(0);
			const [index, setIndex] = useState(-1);
			const bodyRef = useRef(null);
			const scrollRef = useRef(null);
			const search = useDomSearch(bodyRef, (total, idx) => { setCount(total); setIndex(idx); }, onStatus, t);
			const dir = useMemo(() => path.slice(0, path.lastIndexOf('/')) || '/', [path]);
			useScrollRestore(path, scrollRef, () => ({ kind: 'html', fontSize }), state.status === 'ready');
			useGuardedLinks(bodyRef, state.status === 'ready');
			useEffect(() => {
				let alive = true; setState({ status: 'loading' }); onSidebar(null);
				const controller = new AbortController();
				fetchFile(path, 'text', controller.signal).then((html) => {
					if (!alive) return;
					const doc = new DOMParser().parseFromString(html, 'text/html');
					const body = doc.body;
					for (const img of [...body.querySelectorAll('img[data-src]')]) {
						img.setAttribute('src', img.getAttribute('data-src') || '');
						img.removeAttribute('data-src');
					}
					for (const img of [...body.querySelectorAll('img[src]')]) {
						const raw = img.getAttribute('src') || '';
						const kind = docUrlKind(raw);
						const resolved = kind === 'relative' ? joinDir(dir, raw) : null;
						if (resolved && kindOf(resolved) === 'image') { img.setAttribute('src', FILE_URL(resolved)); img.setAttribute('loading', 'lazy'); }
						else if (kind === 'inline-image') { img.setAttribute('loading', 'lazy'); } // keep data:image/*
						else img.removeAttribute('src');
					}
					body.querySelectorAll('[srcset]').forEach((el) => el.removeAttribute('srcset'));
					sanitizeFragment(body);
					setState({ status: 'ready', html: body.innerHTML });
				}).catch((e) => { if (alive && e?.name !== 'AbortError') setState({ status: 'error', message: e.message }); });
				return () => { alive = false; controller.abort(); };
			}, [path]);
			if (state.status === 'error') return h('div', { className: 'dr-error' }, `${t('panel.error')}: ${state.message}`);
			if (state.status !== 'ready') return h('div', { className: 'dr-load' }, t('panel.loading'));
			return h(React.Fragment, null,
				h(ViewBar, null,
					h(SearchControls, { t, query, setQuery, count, index,
						onEnter: (dirn) => (query.trim() ? search.run(query, dirn) : search.clear()),
						onPrev: () => search.navigate(-1), onNext: () => search.navigate(1) }),
						h('span', { style: { flex: 1 } }),
						h(FontControls, { t, fontSize, setFontSize, settings })),
				h('div', { className: 'dr-stage', style: { '--dr-line-height': clampLh(settings.lineHeight) } },
					sidebar,
					h('div', { className: 'dr-scroll', ref: scrollRef },
						h('article', { className: 'dr-md', ref: bodyRef, style: { fontSize: `${fontSize}px` }, dangerouslySetInnerHTML: { __html: state.html } })),
				h(SaveFontSize, { path, kind: 'html', fontSize })));
		}

		const resolveZipPath = (baseDir, ref) => {
	const clean = (ref || '').split('?')[0].split('#')[0];
	if (!clean) return null;
	let decoded = clean;
	try { decoded = decodeURIComponent(clean); } catch { /* keep raw */ }
	const parts = baseDir ? baseDir.split('/') : [];
	for (const seg of decoded.split('/')) {
		if (seg === '' || seg === '.') continue;
		if (seg === '..') parts.pop();
		else parts.push(seg);
	}
	return parts.join('/');
};

const EPUB_MAX_CHAPTER_BYTES = 20 * 1024 * 1024;
const EPUB_MAX_IMAGE_BYTES = 50 * 1024 * 1024;

/** Case-tolerant zip lookup: zip entries are case-sensitive but Windows-made
 * epubs frequently disagree with the OPF about it. */
function zipEntry(book, name) {
	if (!name) return null;
	const hit = book.zip.file(name);
	if (hit) return hit;
	if (!book.lowerMap) {
		book.lowerMap = new Map();
		book.zip.forEach((relPath, file) => { if (!book.lowerMap.has(relPath.toLowerCase())) book.lowerMap.set(relPath.toLowerCase(), file); });
	}
	return book.lowerMap.get(name.toLowerCase()) ?? null;
}

async function parseEpub(vendor, buf) {
	const zip = await vendor.JSZip.loadAsync(buf);
	const book = { zip, opfDir: '', spine: [], titles: [], spinePaths: [] };
	const containerRaw = decodeText(await zipEntry(book, 'META-INF/container.xml')?.async('uint8array').then((b) => b ?? new Uint8Array()));
	const container = new DOMParser().parseFromString(containerRaw ?? '', 'application/xml');
	let opfPath = [...container.getElementsByTagName('*')].find((n) => n.localName === 'rootfile')?.getAttribute('full-path') ?? '';
	try { opfPath = decodeURIComponent(opfPath); } catch { /* keep raw */ }
	opfPath = opfPath.replace(/^\/+/u, '');
	const opfEntry = zipEntry(book, opfPath);
	if (!opfPath || !opfEntry) throw new Error('epub: missing OPF');
	book.opfDir = opfPath.includes('/') ? opfPath.slice(0, opfPath.lastIndexOf('/')) : '';
	const opf = new DOMParser().parseFromString(decodeText(await opfEntry.async('uint8array')), 'application/xml');
	const manifest = new Map();
	for (const item of opf.getElementsByTagName('*')) {
		if (item.localName !== 'item') continue;
		manifest.set(item.getAttribute('id'), {
			href: item.getAttribute('href') || '',
			type: item.getAttribute('media-type') || '',
			properties: item.getAttribute('properties') || '',
		});
	}
	book.spine = [...opf.getElementsByTagName('*')].filter((n) => n.localName === 'itemref')
		.map((n) => manifest.get(n.getAttribute('idref')))
		.filter((it) => it && /x?html/i.test(it.type));
	if (book.spine.length === 0) throw new Error('epub: empty spine');
	// materialize resolved paths once (TOC matching is O(n+m) this way)
	book.spinePaths = book.spine.map((it) => resolveZipPath(book.opfDir, it.href));
	// chapter titles: EPUB3 nav document, else NCX navLabel>text, else positional
	book.titles = new Array(book.spine.length).fill('');
	const tocItem = [...manifest.values()].find((it) => it.properties.split(' ').includes('nav'))
		?? [...manifest.values()].find((it) => it.type === 'application/x-dtbncx+xml');
	if (tocItem) {
		const tocPath = resolveZipPath(book.opfDir, tocItem.href);
		const tocEntry = zipEntry(book, tocPath);
		if (tocEntry) {
			const tocDoc = new DOMParser().parseFromString(decodeText(await tocEntry.async('uint8array')), 'application/xml');
			const entries = tocItem.type === 'application/x-dtbncx+xml'
				? [...tocDoc.getElementsByTagName('*')].filter((n) => n.localName === 'navPoint').map((n) => {
					const labelNode = [...n.getElementsByTagName('*')].find((a) => a.localName === 'navLabel');
					const textNode = labelNode ? [...labelNode.getElementsByTagName('*')].find((a) => a.localName === 'text') : null;
					const srcNode = [...n.getElementsByTagName('*')].find((a) => a.localName === 'content');
					return { href: srcNode?.getAttribute('src') || '', text: (textNode?.textContent || '').trim() };
				})
				: [...tocDoc.getElementsByTagName('*')].filter((n) => n.localName === 'a' && n.getAttribute('href'))
					.map((n) => ({ href: n.getAttribute('href'), text: (n.textContent || '').trim() }));
			const tocDir = tocPath.includes('/') ? tocPath.slice(0, tocPath.lastIndexOf('/')) : '';
			for (const entry of entries) {
				const target = resolveZipPath(tocDir, entry.href);
				const idx = book.spinePaths.indexOf(target);
				if (idx >= 0 && !book.titles[idx]) book.titles[idx] = entry.text;
			}
		}
	}
	book.titles = book.titles.map((title, i) => title || `${i + 1}`);
	return book;
}

/** Render one chapter. Returns { html, urls }; the CALLER owns the blob URLs. */
	const EPUB_MAX_CSS_BYTES = 512 * 1024;
	const CSS_MIME = { '.css': 'text/css', '.woff2': 'font/woff2', '.woff': 'font/woff', '.ttf': 'font/ttf', '.otf': 'font/otf', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.svg': 'image/svg+xml' };

	/** Prefix every plain rule with the chapter scope so book styles can never
	 * leak into the reader chrome; @media recurses, @import is dropped,
	 * font-face/keyframes pass through untouched. */
	function scopeEpubCss(css, scope) {
		// blockless at-statements (@import/@charset) have no '{' — strip them up
		// front or the parser would glue them onto the next rule's block
		css = css.replace(/@(?:import|charset)[^;{}]*;?/giu, '');
		let out = '';
		let i = 0;
		const n = css.length;
		while (i < n) {
			const brace = css.indexOf('{', i);
			if (brace < 0) { out += css.slice(i); break; }
			const sel = css.slice(i, brace);
			let depth = 1;
			let j = brace + 1;
			while (j < n && depth > 0) {
				if (css[j] === '{') depth += 1;
				else if (css[j] === '}') depth -= 1;
				j += 1;
			}
			const block = css.slice(brace + 1, j - 1);
			const trimmed = sel.trim();
			if (trimmed.startsWith('@')) {
				const at = trimmed.replace(/^(@[\w-]+).*$/su, '$1').toLowerCase();
				if (at === '@import') { /* dropped: no nested fetching */ }
				else if (at === '@media' || at === '@supports') out += `${sel}{${scopeEpubCss(block, scope)}}`;
				else out += `${sel}{${block}}`;
			} else if (trimmed) {
				const scoped = trimmed.split(',').map((part) => {
					const p = part.trim();
					if (!p) return p;
					if (/^(body|html)$/iu.test(p)) return `.${scope}`;
					if (/^(body|html)([ .#:[])/iu.test(p)) return `.${scope}${p.replace(/^(body|html)/iu, '')}`;
					return `.${scope} ${p}`;
				}).filter(Boolean).join(', ');
				if (scoped) out += `${scoped}{${block}}`;
			}
			i = j;
		}
		return out;
	}

	/** Rewrite url(...) references in chapter CSS to blob URLs from the zip
	 * (embedded fonts and decorative images); collected into `urls` for the
	 * caller's revoke lifecycle. */
	async function rewriteEpubCssUrls(cssText, book, chapterDir, urls) {
		// remote resources would turn opening a book into a beacon and break offline
		// reading: drop them, the rule the HTML view already applies to its images
		cssText = cssText.replace(/url\(\s*(['"]?)https?:[^'")]*\1\s*\)/giu, 'none');
		const seen = new Map();
		const jobs = [];
		for (const m of cssText.matchAll(/url\(\s*(['"]?)([^'")]+)\1\s*\)/gu)) {
			const raw = m[2];
			if (!raw || /^(data:|https?:|blob:|#)/iu.test(raw)) continue;
			const clean = raw.split('?')[0].split('#')[0];
			const target = clean ? resolveZipPath(chapterDir, clean) : null;
			if (!target || seen.has(target)) continue;
			const entry = zipEntry(book, target);
			if (!entry || (entry._data?.uncompressedSize ?? 0) > EPUB_MAX_IMAGE_BYTES) { seen.set(target, null); continue; }
			seen.set(target, null);
			jobs.push(entry.async('uint8array').then((u8) => {
				const ext = target.slice(target.lastIndexOf('.')).toLowerCase();
				const blob = new Blob([u8], { type: CSS_MIME[ext] ?? 'application/octet-stream' });
				const url = URL.createObjectURL(blob);
				urls.push(url);
				cssText = cssText.split(m[0]).join(`url(${url})`);
			}).catch(() => {}));
		}
		await Promise.all(jobs);
		return cssText;
	}

	/** Cheap whole-book hit scan: which spine chapters contain the query. */
	async function epubChapterHas(book, needle) {
		const lower = needle.toLowerCase();
		const flags = [];
		for (let i = 0; i < book.spinePaths.length; i++) {
			const entry = zipEntry(book, book.spinePaths[i]);
			let has = false;
			if (entry && (entry._data?.uncompressedSize ?? 0) <= EPUB_MAX_CHAPTER_BYTES) {
				try { has = decodeText(await entry.async('uint8array')).toLowerCase().includes(lower); } catch { has = false; }
			}
			flags.push(has);
		}
		return flags;
	}

async function renderEpubChapter(book, index) {
	const chapterPath = book.spinePaths[index];
	const entry = zipEntry(book, chapterPath);
	if (!entry) throw new Error(`epub: chapter ${index + 1} missing`);
	const rawSize = entry._data?.uncompressedSize ?? 0;
	if (rawSize > EPUB_MAX_CHAPTER_BYTES) throw new Error(`epub: chapter ${index + 1} too large`);
	const raw = decodeText(await entry.async('uint8array'));
	// XHTML is strict; real-world books often have one unclosed tag — fall back
	let doc = new DOMParser().parseFromString(raw, 'application/xhtml+xml');
	let body = doc.getElementsByTagName('body')[0] ?? doc.body;
	if (!body) { // malformed OR fragment-only chapter: the HTML parser synthesizes <body>
		doc = new DOMParser().parseFromString(raw, 'text/html');
		body = doc.getElementsByTagName('body')[0] ?? doc.body;
	}
	if (!body) throw new Error(`epub: chapter ${index + 1} has no body`);
	const chapterDir = chapterPath.includes('/') ? chapterPath.slice(0, chapterPath.lastIndexOf('/')) : '';
	const urls = [];
	// chapter stylesheets: <link rel=stylesheet> from the zip + inline <style>,
	// scoped to the chapter container and with url() assets inlined as blobs
	let css = '';
	const head = doc.getElementsByTagName('head')[0];
	const cssParts = [];
	if (head) {
		for (const link of [...head.querySelectorAll('link[href]')]) {
			const rel = (link.getAttribute('rel') || '').split(/\s+/u).map((r) => r.toLowerCase());
			if (!rel.includes('stylesheet')) continue;
			const target = resolveZipPath(chapterDir, link.getAttribute('href') || '');
			const cssEntry = target ? zipEntry(book, target) : null;
			if (!cssEntry || (cssEntry._data?.uncompressedSize ?? 0) > EPUB_MAX_CSS_BYTES) continue;
			cssParts.push(decodeText(await cssEntry.async('uint8array')));
		}
		for (const style of [...head.querySelectorAll('style')]) cssParts.push(style.textContent || '');
	}
	if (cssParts.length) {
		let joined = cssParts.join('\n\n').slice(0, 2 * EPUB_MAX_CSS_BYTES);
		joined = await rewriteEpubCssUrls(joined, book, chapterDir, urls);
		css = scopeEpubCss(joined, 'dr-epub-ch').replace(/<\/style/giu, '<\\/style');
	}
	// normalize data-src lazy-loading so those images enter the rewrite path
	for (const img of [...body.querySelectorAll('img[data-src], image[data-src]')]) {
		img.setAttribute('src', img.getAttribute('data-src') || '');
		img.removeAttribute('data-src');
	}
	for (const img of [...body.querySelectorAll('img[src], image[href], image[xlink\\:href]')]) {
		const attr = img.hasAttribute('src') ? 'src' : (img.hasAttribute('href') ? 'href' : 'xlink:href');
		const kind = docUrlKind(img.getAttribute(attr) || '');
		if (kind === 'external') { img.removeAttribute(attr); continue; } // never fetched when the chapter opens
		if (kind !== 'relative') continue; // inline data images are kept by sanitize
		const target = resolveZipPath(chapterDir, img.getAttribute(attr) || '');
		const imgEntry = target ? zipEntry(book, target) : null;
		if (imgEntry) {
			if ((imgEntry._data?.uncompressedSize ?? 0) > EPUB_MAX_IMAGE_BYTES) { img.removeAttribute(attr); continue; }
			const blob = await imgEntry.async('blob');
			const url = URL.createObjectURL(blob);
			urls.push(url);
			img.setAttribute('src', url); // normalize xlink:href -> src for the HTML context
			img.removeAttribute('xlink:href');
			img.removeAttribute('href');
		} else img.removeAttribute(attr);
	}
	sanitizeFragment(body);
	return { html: body.innerHTML, urls, css };
}

function EpubView({ path, settings, t, onStatus, onSidebar, sidebar, onOpen }) {
	const [fatal, setFatal] = useState(null); // whole book unreadable
	const [chapterError, setChapterError] = useState(null); // this chapter only
	const [book, setBook] = useState(null);
	const [chapter, setChapter] = useState(() => {
		const pos = getPos(path);
		return pos?.kind === 'epub' && Number.isInteger(pos.chapter) && pos.chapter >= 0 ? pos.chapter : 0;
	});
	const [html, setHtml] = useState(null);
	const [fontSize, setFontSize] = useState(() => {
		const pos = getPos(path);
		return (pos && pos.kind === 'epub' && typeof pos.fontSize === 'number') ? pos.fontSize : settings.fontSize;
	});
	const [query, setQuery] = useState('');
	const [count, setCount] = useState(0);
	const [index, setIndex] = useState(-1);
	const [css, setCss] = useState('');
	const bodyRef = useRef(null);
	const bookRef = useRef(null);
	bookRef.current = book;
	const countRef = useRef(0);
	const hitIndexRef = useRef(-1);
	const pendingSearchRef = useRef(null); // { query, dirn } to run after a chapter hop
	const scrollRef = useRef(null);
	const blobUrlsRef = useRef([]);
	const chapterRef = useRef(chapter);
	chapterRef.current = chapter;
	const search = useDomSearch(bodyRef, (total, idx) => { countRef.current = total; hitIndexRef.current = idx; setCount(total); setIndex(idx); }, onStatus, t);
	useGuardedLinks(bodyRef, !!html, { onOpen, dir: '' });
	useScrollRestore(path, scrollRef, () => ({ kind: 'epub', fontSize, chapter: chapterRef.current }), !!html);

	// load book structure
	useEffect(() => {
		let alive = true; setFatal(null); setBook(null); setChapter(0); setHtml(null); setChapterError(null); onSidebar(null);
		blobUrlsRef.current = [];
		const controller = new AbortController();
		Promise.all([loadVendor(), fetchFile(path, undefined, controller.signal)])
			.then(async ([vendor, buf]) => {
				const parsed = await parseEpub(vendor, buf);
				if (alive) setBook(parsed);
			})
			.catch((e) => { if (alive && e?.name !== 'AbortError') setFatal(e.message); });
		return () => { alive = false; controller.abort(); onSidebar(null); };
	}, [path]);

	// render the current chapter
	useEffect(() => {
		if (!book) return undefined;
		let alive = true;
		const prevUrls = blobUrlsRef.current;
		blobUrlsRef.current = [];
		setChapterError(null);
		setHtml(null);
		setCount(0);
		setIndex(-1);
		renderEpubChapter(book, chapter)
			.then(({ html: out, urls, css: chapterCss }) => {
				if (!alive) { for (const u of urls) URL.revokeObjectURL(u); return; }
				for (const u of prevUrls) URL.revokeObjectURL(u); // old chapter's images die only once replaced
				blobUrlsRef.current = urls;
				setCss(chapterCss || '');
				setHtml(out);
			})
			.catch((e) => { if (alive) setChapterError(e?.message ?? String(e)); });
		return () => { alive = false; };
	}, [book, chapter]);

	// revoke everything on unmount / path switch
	useEffect(() => () => {
		for (const u of blobUrlsRef.current) URL.revokeObjectURL(u);
		blobUrlsRef.current = [];
	}, []);

	// a chapter hop for whole-book search lands here: run the query in the
	// freshly rendered chapter once its DOM exists
	useEffect(() => {
		const pending = pendingSearchRef.current;
		if (!html || !pending) return;
		pendingSearchRef.current = null;
		search.run(pending.query, pending.dirn);
		if (countRef.current > 0 && bookRef.current) {
			const title = bookRef.current.titles?.[chapterRef.current] || String(chapterRef.current + 1);
			onStatus(`${t('panel.searchJumped')}: ${title} · ${countRef.current}`);
		}
	}, [html]);

	// whole-book search: a miss or a boundary in this chapter hops to the next
	// chapter that contains the query
	const runSearch = async (dirn) => {
		const q = query.trim();
		if (!q) { search.clear(); countRef.current = 0; return; }
		search.run(q, dirn);
		if (countRef.current > 0) return;
		if (!bookRef.current) return;
		const flags = await epubChapterHas(bookRef.current, q);
		const n = flags.length;
		let next = -1;
		for (let step = 1; step <= n; step++) { const i = (chapterRef.current + step) % n; if (flags[i]) { next = i; break; } }
		if (next >= 0) { pendingSearchRef.current = { query: q, dirn }; setChapter(next); }
	};
	const navSearch = async (dir) => {
		if (countRef.current === 0) return;
		if (dir > 0 && hitIndexRef.current < countRef.current - 1) return search.navigate(1);
		if (dir < 0 && hitIndexRef.current > 0) return search.navigate(-1);
		const q = query.trim();
		if (!q || !bookRef.current) return search.navigate(dir);
		const flags = await epubChapterHas(bookRef.current, q);
		const n = flags.length;
		let next = -1;
		for (let step = 1; step <= n; step++) { const i = ((chapterRef.current + dir * step) % n + n) % n; if (flags[i]) { next = i; break; } }
		if (next >= 0 && next !== chapterRef.current) { pendingSearchRef.current = { query: q, dirn: dir }; setChapter(next); }
		else search.navigate(dir); // wrap inside this chapter
	};

	// chapter sidebar
	useEffect(() => {
		if (!book) return undefined;
		onSidebar({
			kind: 'outline',
			items: book.titles.map((title, i) => ({ level: 1, text: `${i + 1}. ${title}`, id: `ch-${i}` })),
			go: (id) => { const i = Number(String(id).slice(3)); if (Number.isInteger(i) && i >= 0 && i < book.spine.length) setChapter(i); },
		});
		return () => onSidebar(null);
	}, [book]);

	if (fatal) return h('div', { className: 'dr-error' }, `${t('panel.error')}: ${fatal}`);
	if (!book) return h('div', { className: 'dr-load' }, t('panel.loading'));
	return h(React.Fragment, null,
		h(ViewBar, null,
			h(SearchControls, { t, query, setQuery, count, index,
				onEnter: (dirn) => { void runSearch(dirn); },
				onPrev: () => { void navSearch(-1); }, onNext: () => { void navSearch(1); } }),
			h('span', { style: { flex: 1 } }),
			h('span', { className: 'dr-badge' }, `${chapter + 1}/${book.spine.length}`),
			h(Btn, { title: t('panel.prevPage'), onClick: () => setChapter((c) => Math.max(0, c - 1)), disabled: chapter <= 0 }, '‹'),
			h(Btn, { title: t('panel.nextPage'), onClick: () => setChapter((c) => Math.min(book.spine.length - 1, c + 1)), disabled: chapter >= book.spine.length - 1 }, '›'),
			h(FontControls, { t, fontSize, setFontSize, settings })),
		h('div', { className: 'dr-stage', style: { '--dr-line-height': clampLh(settings.lineHeight) } },
			sidebar,
			h('div', { className: 'dr-scroll', ref: scrollRef },
				chapterError
					? h('div', { className: 'dr-error' }, `${t('panel.error')}: ${chapterError}`)
					: html
						? h('article', { className: `dr-md dr-epub-ch`, ref: bodyRef, style: { fontSize: `${fontSize}px` }, dangerouslySetInnerHTML: { __html: (css ? `<style>${css}</style>` : '') + html } })
						: h('div', { className: 'dr-load' }, t('panel.loading')))),
		h(SaveFontSize, { path, kind: 'epub', fontSize }));
}

		// ---------- content sidebar (outline / page list) ----------
		/** Virtualized page-number list: only the visible window of buttons is
		 * mounted, so a 2000-page PDF re-renders ~30 rows on page change. */
		function PageList({ model, t }) {
			const ROW = 26;
			const scrollRef = useRef(null);
			const [scrollTop, setScrollTop] = useState(0);
			const [viewportH, setViewportH] = useState(400);
			useEffect(() => {
				const el = scrollRef.current;
				if (el) setViewportH(el.clientHeight || 400);
			}, []);
			useEffect(() => {
				const el = scrollRef.current;
				if (el && model.currentPage > 0) {
					const target = (model.currentPage - 1) * ROW;
					if (target < el.scrollTop || target > el.scrollTop + el.clientHeight - ROW) {
						el.scrollTop = Math.max(0, target - el.clientHeight / 2);
					}
				}
			}, [model.currentPage]);
			const total = model.numPages;
			const first = Math.max(0, Math.floor(scrollTop / ROW) - 5);
			const last = Math.min(total, first + Math.ceil(viewportH / ROW) + 10);
			const btnStyle = (active) => ({ position: 'absolute', left: 0, right: 0, textAlign: 'left', background: active ? 'var(--dsw-alias-interactive-bg-hover)' : 'none', border: 'none', color: active ? 'var(--dsw-alias-label-primary)' : 'var(--dsw-alias-label-secondary)', cursor: 'pointer', padding: '3px 8px', fontSize: '12px', fontFamily: 'inherit', lineHeight: 1.6, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', borderRadius: '4px' });
			return h('div', {
				ref: scrollRef,
				onScroll: (e) => setScrollTop(e.currentTarget.scrollTop),
				style: { flex: '1 1 0', minHeight: 0, overflowY: 'auto', position: 'relative' },
			},
				h('div', { style: { height: `${total * ROW}px`, position: 'relative' } },
					Array.from({ length: last - first }, (_, i) => {
						const num = first + i + 1;
						return h('button', {
							key: num, style: { ...btnStyle(model.currentPage === num), top: `${(num - 1) * ROW}px`, height: `${ROW - 3}px` },
							onClick: () => model.go?.(num),
						}, `${t('panel.page')} ${num}`);
					})));
		}

		// ---------- related sessions (v1.0.82) ----------
	// The conversations that mention or changed the open note: the bottom block of the
	// content sidebar, for documents of the notes library only. The Host searches its
	// session log (GET /sessions-for); when it cannot (no search service) the block says
	// so in one line — never a dialog.
	const SESSIONS_FOR_URL = (path) => `${ROUTE}/sessions-for?path=${encodeURIComponent(path)}`;
	const RELATED_SESSIONS_MAX = 20; // rows shown; the Host list already comes newest-first
	// `path === root`, or under `root/` (a trailing slash of the root is ignored)
	function insideRoot(path, root) {
		if (typeof path !== 'string' || typeof root !== 'string' || !root) return false;
		const base = root.replace(/\/+$/, '');
		return path === base || path.startsWith(`${base}/`);
	}
	const MINUTE = 60 * 1000;
	const relatedDateFmt = new Intl.DateTimeFormat(undefined, { year: 'numeric', month: '2-digit', day: '2-digit' });
	/** "just now" / "N minutes ago" / "N hours ago" / "N days ago" for a recent time
	 * (epoch ms, or an ISO string), else the calendar date; an unknown time → ''. */
	function relativeTime(at, t) {
		const time = typeof at === 'number' ? at : (typeof at === 'string' && at ? Date.parse(at) : NaN);
		if (!Number.isFinite(time) || time <= 0) return '';
		const ago = Date.now() - time;
		if (ago < MINUTE) return t('panel.relJustNow');
		if (ago < 60 * MINUTE) return t('panel.relMinutesAgo').replace('{n}', String(Math.floor(ago / MINUTE)));
		if (ago < 24 * 60 * MINUTE) return t('panel.relHoursAgo').replace('{n}', String(Math.floor(ago / (60 * MINUTE))));
		if (ago < 7 * 24 * 60 * MINUTE) return t('panel.relDaysAgo').replace('{n}', String(Math.floor(ago / (24 * 60 * MINUTE))));
		return relatedDateFmt.format(new Date(time));
	}
	/** `onCollapse` (optional) adds the sidebar's collapse button to this block's title
	 * row — used when there is no outline header above it to carry that button. */
	function RelatedSessions({ path, t, onOpenSession, onCollapse = null }) {
		const [state, setState] = useState({ status: 'loading', sessions: [] }); // status: loading | ready | error
		const [expanded, setExpanded] = useState(true);
		// one request per document; the previous one is aborted when the document changes
		useEffect(() => {
			const controller = new AbortController();
			let alive = true;
			setState({ status: 'loading', sessions: [] });
			fetch(SESSIONS_FOR_URL(path), { signal: controller.signal })
				.then(async (res) => { const data = await res.json().catch(() => ({})); if (!res.ok) throw new Error(data.error || `${res.status}`); return data; })
				.then((data) => { if (alive) setState({ status: 'ready', sessions: (Array.isArray(data?.sessions) ? data.sessions : []).filter((s) => s && typeof s.sessionId === 'string' && s.sessionId) }); })
				.catch((e) => { if (alive && e?.name !== 'AbortError') setState({ status: 'error', sessions: [] }); });
			return () => { alive = false; controller.abort(); };
		}, [path]);
		const sessions = state.sessions.slice(0, RELATED_SESSIONS_MAX);
		const tertiary = 'var(--dsw-alias-label-tertiary)';
		return h('div', { 'data-doc-reader-related': state.status, style: { flex: 'none', borderTop: '.5px solid var(--dsw-alias-border-l1)', padding: '6px 4px 8px' } },
			h('div', { style: { display: 'flex', alignItems: 'center', position: 'relative', padding: '0 22px 0 0' } },
				h('button', {
					type: 'button', 'aria-expanded': expanded, title: t('panel.relatedSessions'),
					onClick: () => setExpanded((v) => !v),
					style: { display: 'flex', alignItems: 'center', gap: '4px', minWidth: 0, background: 'none', border: 'none', color: 'var(--dsw-alias-label-secondary)', cursor: 'pointer', padding: '2px 4px', fontSize: '11px', fontFamily: 'inherit', textAlign: 'left', borderRadius: '4px' },
				},
					h('span', { 'aria-hidden': true, style: { display: 'inline-block', transform: expanded ? 'rotate(90deg)' : 'none' } }, '›'),
					h('span', { style: { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, t('panel.relatedSessions')),
					state.status === 'ready' && sessions.length > 0 && h('span', { style: { marginLeft: '6px', color: tertiary } }, String(sessions.length))),
				onCollapse && h('button', {
					style: { position: 'absolute', right: 0, top: '50%', transform: 'translateY(-50%)', background: 'none', border: 'none', color: tertiary, cursor: 'pointer', padding: '2px 8px', borderRadius: '4px', fontSize: '13px', lineHeight: 1 },
					title: t('panel.collapseSidebar'), onClick: onCollapse,
				}, '‹')),
			expanded && h('div', { style: state.status === 'ready' && sessions.length > 0 ? { maxHeight: '38vh', overflowY: 'auto' } : {} },
				state.status === 'loading' && h('div', { style: { color: tertiary, padding: '3px 4px' } }, t('panel.relatedLoading')),
				state.status === 'error' && h('div', { role: 'status', style: { color: tertiary, padding: '3px 4px', lineHeight: 1.5 } }, t('panel.relatedUnavailable')),
				state.status === 'ready' && sessions.length === 0 && h('div', { style: { color: tertiary, padding: '3px 4px' } }, t('panel.relatedEmpty')),
				sessions.map((s) => {
					const title = typeof s.title === 'string' && s.title.trim() ? s.title : t('panel.untitledSession');
					const meta = [relativeTime(s.lastAt, t), Number.isFinite(s.hits) && s.hits > 0 ? t('panel.relHits').replace('{n}', String(s.hits)) : ''].filter(Boolean).join(' · ');
					return h('button', {
						key: s.sessionId, type: 'button', title: meta ? `${title} · ${meta}` : title, 'data-doc-reader-related-session': s.sessionId,
						onClick: () => onOpenSession?.(s.sessionId),
						style: { display: 'flex', alignItems: 'baseline', gap: '6px', width: '100%', boxSizing: 'border-box', background: 'none', border: 'none', color: 'var(--dsw-alias-label-secondary)', cursor: 'pointer', padding: '3px 4px', fontSize: '12px', fontFamily: 'inherit', textAlign: 'left', borderRadius: '4px' },
					},
						h('span', { style: { flex: '1 1 auto', minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, title),
						meta && h('span', { style: { flex: 'none', fontSize: '11px', color: tertiary } }, meta));
				})));
	}

	// ---------- backlinks (v1.0.101): the notes whose wikilinks point at this one ----------
		const BACKLINKS_BATCH = 50;
		const BACKLINKS_LIMIT = 200;
		const backlinkId = (group, m) => JSON.stringify([group, m.path, m.line, m.column, m.raw, m.lineHash, m.text]);
		// A legacy host returns outside:true both on a miss and on an index failure.
		// Never turn an invalid reply (including a 200 with an error body) into a zero.
		function backlinkSnapshot(data) {
			if (!data || data.ok === false || data.error || data.status === 'indexError' || (data.outside && !data.status && data.reason)) throw new Error('index');
			const status = data.status || (data.outside ? 'notIndexed' : data.reason === 'not a note' ? 'notNote' : 'ok');
			if (!['ok', 'notIndexed', 'notNote', 'outside'].includes(status)) throw new Error('status');
			const list = (rows) => {
				if (!Array.isArray(rows) || rows.some((m) => !m || typeof m.path !== 'string' || !m.path || typeof m.name !== 'string')) throw new Error('rows');
				return rows.slice(0, BACKLINKS_LIMIT);
			};
			const scope = data.scope || {};
			const common = ['noteLimit', 'entryLimit', 'depthLimit', 'unreadableDirs', 'unreadableFiles', 'tooLarge'].filter((k) => scope[k]);
			if (data.truncated && !common.length) common.push('truncated');
			return { status, links: list(data.links), unlinked: list(data.unlinked), linksMore: data.linksMore, unlinkedMore: data.unlinkedMore,
				common, plain: ['plainTooLong', 'shortName'].filter((k) => scope[k]) };
		}

		// Keyed by path. A batch is just a slice of ONE snapshot, never another request.
		function Backlinks({ path, t, onOpen, restore, onRestored }) {
			const [state, setState] = useState({ status: 'loading', snapshot: null });
			const [limits, setLimits] = useState(() => restore?.limits ?? { links: BACKLINKS_BATCH, unlinked: BACKLINKS_BATCH });
			const [expanded, setExpanded] = useState(!!restore?.expanded);
			const [changed, setChanged] = useState(false);
			const root = useRef(null);
			const returning = useRef(restore);
			const nextRow = useRef(null);
			const sequence = useRef(0);
			const active = useRef(null);
			const load = useCallback(async (fresh) => {
				if (active.current) return;
				const seq = ++sequence.current;
				const controller = new AbortController();
				const deadline = setTimeout(() => controller.abort(), 20000);
				active.current = controller;
				setState((old) => ({ ...old, status: 'loading' }));
				try {
					const res = await fetch(`${ROUTE}/backlinks?path=${encodeURIComponent(path)}${fresh ? '&fresh=1' : ''}`, { signal: controller.signal });
					if (!res.ok) throw new Error(String(res.status));
					const snapshot = backlinkSnapshot(await res.json());
					if (seq !== sequence.current) return;
					if (!returning.current) {
						setLimits({ links: BACKLINKS_BATCH, unlinked: BACKLINKS_BATCH });
						setChanged(false);
					}
					setState({ status: 'ready', snapshot });
				} catch {
					if (seq === sequence.current) setState((old) => ({ ...old, status: 'error' }));
				} finally {
					clearTimeout(deadline);
					if (seq === sequence.current) active.current = null;
				}
			}, [path]);
			useEffect(() => {
				void load(!!returning.current);
				let timer;
				const resume = () => {
					clearTimeout(timer);
					if (!document.hidden) timer = setTimeout(() => { if (!document.hidden) void load(true); }, 300);
				};
				window.addEventListener('focus', resume);
				document.addEventListener('visibilitychange', resume);
				return () => {
					clearTimeout(timer);
					window.removeEventListener('focus', resume);
					document.removeEventListener('visibilitychange', resume);
					sequence.current++;
					active.current?.abort();
					active.current = null;
				};
			}, [load]);
			const { status, snapshot } = state;
			useLayoutEffect(() => {
				if (nextRow.current) {
					root.current?.querySelector(nextRow.current)?.focus();
					nextRow.current = null;
				}
				const saved = returning.current;
				if (!saved || status !== 'ready') return;
				const items = snapshot[saved.group];
				const index = items.findIndex((m) => backlinkId(saved.group, m) === saved.id);
				if (index >= limits[saved.group]) {
					setLimits((old) => ({ ...old, [saved.group]: Math.ceil((index + 1) / BACKLINKS_BATCH) * BACKLINKS_BATCH }));
					return;
				}
				returning.current = null;
				onRestored?.();
				const el = root.current?.querySelector(`[data-bl-row="${saved.group}-${index}"]`);
				const target = el || root.current;
				if (!target) return;
				if (!el) { setChanged(true); target.scrollTop = 0; }
				target.focus({ preventScroll: true });
				target.scrollIntoView?.({ block: 'nearest' });
			}, [status, snapshot, limits]);
			const loading = status === 'loading';
			const failed = status === 'error';
			const ready = snapshot?.status === 'ok';
			const reasons = (keys) => keys.map((key) => t('panel.bl_' + key)).join(' · ');
			const message = (value) => h('div', { className: 'dr-bl-info' }, value);
			const countLabel = (key) => {
				const n = snapshot[key].length;
				const more = snapshot[key + 'More'];
				const limited = snapshot.common.length || (key === 'unlinked' && snapshot.plain.length);
				return (limited || more || (more == null && n === BACKLINKS_LIMIT) ? '≥' : '') + n;
			};
			const group = (key) => {
				const plain = key === 'unlinked';
				const items = snapshot[key];
				const count = items.length;
				const visible = Math.min(limits[key], count);
				const more = snapshot[key + 'More'];
				const total = countLabel(key);
				const open = !plain || expanded;
				const row = (m, i) => {
					const text = String(m.text ?? '');
					const at = m.raw ? text.indexOf(m.raw) : -1;
					return h('button', {
						key: i, type: 'button', className: 'dr-bl-row', 'data-bl-row': key + '-' + i,
						'data-doc-reader-backlink': m.path, 'data-doc-reader-backlink-line': m.line, title: `${m.name} · L${m.line ?? '?'}\n${text}`,
						onClick: () => onOpen?.(m.path, { backlink: { from: path, to: m.path, group: key, id: backlinkId(key, m), mention: m, limits, expanded,
							scrollTop: root.current?.closest('.dr-stage')?.querySelector('.dr-scroll')?.scrollTop } }),
					},
						h('span', null, m.name, m.heading ? h('span', { className: 'dr-bl-muted' }, ' § ' + m.heading) : null),
						h('span', { className: 'dr-bl-muted' }, at < 0 ? text : [text.slice(0, at), h('span', { key: 'l', className: 'dr-bl-link' }, m.raw), text.slice(at + m.raw.length)]));
				};
				return h(React.Fragment, null,
					plain && h('button', { type: 'button', className: 'dr-bl-action', 'aria-expanded': expanded, 'data-doc-reader-backlinks-unlinked-toggle': '1',
						onClick: () => setExpanded((v) => !v) }, (expanded ? '▾ ' : '▸ ') + t('panel.unlinkedMentions') + ' ' + total),
					count >= BACKLINKS_LIMIT && more !== false && message(t(more ? 'panel.blOverflow' : 'panel.blLegacy')),
					open && count > BACKLINKS_BATCH && message(t('panel.blShown') + ' ' + visible + ' / ' + total),
					open && h('div', { className: 'dr-bl-list', 'data-doc-reader-backlinks-list': plain ? undefined : '1' }, items.slice(0, visible).map(row)),
					open && visible < count && h('button', { type: 'button', className: 'dr-bl-action', 'data-bl-more': key,
						onClick: () => {
							nextRow.current = '[data-bl-row="' + key + '-' + visible + '"]';
							setLimits((old) => ({ ...old, [key]: old[key] + BACKLINKS_BATCH }));
						} }, t('panel.blMore') + ' ' + Math.min(BACKLINKS_BATCH, count - visible)));
			};
			return h('div', { ref: root, tabIndex: -1, className: 'dr-bl', 'data-doc-reader-backlinks': status, 'aria-busy': loading },
				h('div', { className: 'dr-bl-head' },
					h('span', null, t('panel.backlinks'), ready && snapshot.links.length > 0 ? ' ' + countLabel('links') : ''),
					h('button', { type: 'button', className: 'dr-bl-action', disabled: loading, 'data-bl-refresh': '1', onClick: () => load(true) }, t(failed ? 'panel.retry' : 'panel.blRefresh'))),
				h('div', { role: 'status' },
					loading && message(t('panel.backlinksLoading')),
					failed && message(t('panel.backlinksUnavailable')),
					snapshot && (failed || loading) && message(t('panel.blPrevious')),
					changed && message(t('panel.blChanged'))),
				snapshot && !ready && message(t('panel.bl_' + snapshot.status)),
				snapshot && !!snapshot.common.length && message(t('panel.blPartial') + ' · ' + reasons(snapshot.common)),
				ready && !!snapshot.plain.length && message(t('panel.unlinkedMentions') + ' · ' + reasons(snapshot.plain)),
				ready && !snapshot.links.length && !snapshot.unlinked.length && message(t(snapshot.common.length || snapshot.plain.length ? 'panel.blEmptyPartial' : 'panel.backlinksEmpty')),
				ready && !!snapshot.links.length && group('links'),
				ready && !!snapshot.unlinked.length && group('unlinked'));
		}

		// v1.0.82: `relatedPath` — the open document, when it lies inside the notes library —
	// adds the "related sessions" block at the bottom. Such a document gets this sidebar
	// even when the view reports no outline: the block is what the column is for then.
	function ContentSidebar({ model, t, onCollapse, relatedPath = null, onOpenSession = null, onOpenFile = null, restore = null, onRestored = null }) {
			const [width, setWidth] = useState(() => {
				const saved = readJson(LS.tocWidth, 200);
				return Number.isFinite(saved) ? clamp(saved, 160, 480) : 200;
			});
			const widthRef = useRef(width);
			widthRef.current = width;
			const dragCleanupRef = useRef(null);
			const onHandleDown = (e) => {
				if (e.button !== 0) return;
				e.preventDefault();
				const startX = e.clientX;
				const startW = widthRef.current;
				const onMove = (ev) => { const w = clamp(startW + ev.clientX - startX, 160, 480); widthRef.current = w; setWidth(w); };
				const stop = () => {
					window.removeEventListener('mousemove', onMove);
					window.removeEventListener('mouseup', onUp);
					dragCleanupRef.current = null;
					writeJson(LS.tocWidth, widthRef.current);
				};
				dragCleanupRef.current = stop;
				window.addEventListener('mousemove', onMove);
				window.addEventListener('mouseup', onUp);
			};
			useEffect(() => () => { dragCleanupRef.current?.(); }, []);
						const related = typeof relatedPath === 'string' && relatedPath ? h(RelatedSessions, { path: relatedPath, t, onOpenSession, onCollapse: model ? null : onCollapse }) : null;
						const backlinks = typeof relatedPath === 'string' && relatedPath ? h(Backlinks, { key: relatedPath, path: relatedPath, t, onOpen: onOpenFile, restore, onRestored }) : null; // v1.0.101: above the related sessions
			if (!model && !related) return null;
			return h('aside', {
				'aria-label': t(model ? 'panel.outline' : 'panel.relatedSessions'),
				style: { width: `${width}px`, flex: 'none', minWidth: 0, boxSizing: 'border-box', display: 'flex', flexDirection: 'column', fontSize: '12px', background: 'var(--dsw-alias-bg-layer-1)', borderRight: '.5px solid var(--dsw-alias-border-l1)', position: 'relative' },
			},
			h('div', {
				'aria-label': t('panel.resizeSidebar'), title: t('panel.resizeSidebar'),
				onMouseDown: onHandleDown,
				style: { position: 'absolute', top: 0, bottom: 0, right: 0, width: '5px', cursor: 'col-resize', zIndex: 5 },
			}),
				model && h('div', { style: { position: 'relative', display: 'flex', alignItems: 'center', padding: '8px 6px 6px 6px', width: '100%', boxSizing: 'border-box', flex: 'none' } },
					h('span', { style: { fontSize: '11px', color: 'var(--dsw-alias-label-tertiary)', whiteSpace: 'nowrap', flex: 'none', paddingRight: '28px' } },
						model.kind === 'outline' ? t('panel.outline') : t('panel.pages')),
					onCollapse && h('button', {
						style: { position: 'absolute', right: '2px', top: '50%', transform: 'translateY(-50%)', background: 'none', border: 'none', color: 'var(--dsw-alias-label-tertiary)', cursor: 'pointer', padding: '2px 8px', borderRadius: '4px', fontSize: '13px', lineHeight: 1, display: 'inline-flex', alignItems: 'center' },
						title: t('panel.collapseSidebar'), onClick: onCollapse,
					}, '‹')),
				model && (model.kind === 'outline'
					? h('div', { style: { flex: '1 1 0', minHeight: 0, overflowY: 'auto', padding: '0 0 12px' } },
						model.items.map((item, i) => h('button', {
							key: `${item.id}-${i}`, title: item.text,
							style: { display: 'block', width: '100%', textAlign: 'left', background: 'none', border: 'none', color: 'var(--dsw-alias-label-secondary)', cursor: 'pointer', padding: '3px 8px', fontSize: '12px', fontFamily: 'inherit', lineHeight: 1.6, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', borderRadius: '4px', paddingLeft: `${6 + (item.level - 1) * 10}px` },
							onClick: () => (model.go
								? model.go(item.id)
								: document.getElementById(item.id)?.scrollIntoView({ behavior: 'smooth', block: 'start' })),
						}, item.text || '(?)')))
					: h(PageList, { model, t })),
				backlinks,
				related);
		}
		// test seam (tools/client-test.mjs): the pure helpers and the sidebar component
		try { window.__docReaderRelated = { insideRoot, relativeTime, ContentSidebar, RELATED_SESSIONS_MAX }; } catch { /* no window */ }

		// ---------- file browser / recent ----------
		/** Directory browser: breadcrumbs + rows (opening / picking). Creating notes
		 * and folders is NOT here — it lives in the notes sidebar (NotesSidebar:
		 * naming row → `onOpen(path, { edit: true })`, the only creation path). */
		function FileBrowser({ onOpen, t, version, initialDir = null, pickDir = false, onListing }) {
			const [dir, setDir] = useState(() => initialDir ?? readJson(LS.lastBrowse, null));
			const [listing, setListing] = useState(null);
			const [err, setErr] = useState(null);
			// remember the last browsed directory (sidebar navigation continuity)
			useEffect(() => { if (dir) writeJson(LS.lastBrowse, dir); }, [dir]);
			useEffect(() => { let alive = true; setErr(null);
				const controller = new AbortController();
				fetch(LIST_URL(dir ?? ''), { signal: controller.signal })
					.then((r) => (r.ok ? r.json() : r.json().then((j) => Promise.reject(new Error(j.error)))))
					.then((data) => { if (alive) { setListing(data); onListing?.(data.path); } })
					.catch((e) => { if (alive && e.name !== 'AbortError') setErr(e.message); });
				return () => { alive = false; controller.abort(); };
			}, [dir, version]);
			const crumbs = useMemo(() => {
				if (!listing) return [];
				const parts = String(listing?.path ?? '').split('/').filter(Boolean); // v1.0.104: a malformed answer must not throw in render
				return [{ name: '/', path: '/' }, ...parts.map((name, i) => ({ name, path: '/' + parts.slice(0, i + 1).join('/') }))];
			}, [listing]);
			const parent = listing && listing.path !== '/' ? (listing.path.replace(/\/[^/]+\/?$/u, '') || '/') : null;
			return h('div', { style: { display: 'flex', flexDirection: 'column', minHeight: 0, flex: 1 } },
				h('div', { className: 'dr-crumbs' },
					crumbs.map((c, i) => h(React.Fragment, { key: c.path },
						i > 0 && '› ',
						h('button', { className: 'dr-crumb', onClick: () => setDir(c.path) }, c.name))),
					err && h('span', { style: { color: 'var(--dsw-alias-label-primary)' } }, `⚠ ${err}`)),
				h('div', { className: 'dr-side-scroll' },
					parent && h('button', { className: 'dr-row', onClick: () => setDir(parent) },
						h('span', null, '↩ '), h('span', null, '..')),
					(Array.isArray(listing?.entries) ? listing.entries : []).filter((entry) => entry && typeof entry.path === 'string').map((entry) => h('button', {
						key: entry.path, className: 'dr-row',
						onClick: () => (entry.directory ? setDir(entry.path) : (pickDir ? undefined : onOpen(entry.path))),
						title: entry.path,
					},
						entry.directory ? Glyph.dir(14) : kindGlyph(kindOf(entry.path), 14),
						h('span', null, entry.name),
						!entry.directory && h('small', null, entry.size > 1048576 ? `${(entry.size / 1048576).toFixed(1)}M` : `${Math.max(1, Math.round(entry.size / 1024))}K`))),
					listing?.truncated && h('div', { className: 'dr-empty-side' }, t('panel.listTruncated')),
					err === null && listing !== null && (Array.isArray(listing.entries) ? listing.entries.length : 0) === 0 && h('div', { className: 'dr-empty-side' }, t('panel.emptyDir')),
					err === null && listing === null && h('div', { className: 'dr-empty-side' }, t('panel.loading'))));
		}

		// shared date formatter (avoids re-creating per row per render)
		const recentDateFmt = new Intl.DateTimeFormat(undefined, { year: 'numeric', month: '2-digit', day: '2-digit' });
		const RECENT_CHECK_TTL = 24 * 60 * 60 * 1000;

		/** Corrupt entries (non-array storage, missing path/at) must never crash
		 * the render — normalize on every read. */
		function readRecentSafe() {
			const raw = readJson(LS.recent, []);
			if (!Array.isArray(raw)) return [];
			return raw.filter((e) => e && typeof e.path === 'string' && Number.isFinite(e.at));
		}

		function RecentList({ onOpen, onFlash, settings, version, t }) {
			const [recent, setRecent] = useState(() => readRecentSafe());
			useEffect(() => {
				const list = readRecentSafe();
				setRecent(list);
				// prune entries whose file no longer exists (rename leftovers etc.);
				// re-check at most once a day per entry to avoid HEAD storms
				let alive = true;
				const stale = list.filter((e) => !e.checked || Date.now() - e.checked > RECENT_CHECK_TTL);
				if (stale.length === 0) return () => { alive = false; };
				Promise.all(stale.map(async (e) => {
					// v1.0.129 (the fourth review): only a definite "gone" (404 / 410) counts — one 503 or a refused probe used to take the entry,
					// its position AND its unsaved draft for dead
					try { const r = await fetch(FILE_URL(e.path), { method: 'HEAD' }); return r.status !== 404 && r.status !== 410; }
					catch { return true; }
				})).then((results) => {
					if (!alive) return;
					const alivePaths = new Set(stale.filter((_, i) => results[i]).map((e) => e.path));
					const deadPaths = new Set(stale.filter((_, i) => !results[i]).map((e) => e.path));
					// re-read: the user may have edited the list while we probed;
					// remove only confirmed-dead entries, keep everything else
					const fresh = readRecentSafe();
					const next = fresh
						.filter((e) => !deadPaths.has(e.path))
						.map((e) => (alivePaths.has(e.path) ? { ...e, checked: Date.now() } : e));
					for (const dead of deadPaths) removePos(dead); // the draft stays even for a deleted file: it may be the only copy of the text
					writeJson(LS.recent, next);
					setRecent(next);
				});
				return () => { alive = false; };
			}, [version]);
			const refresh = () => setRecent(readRecentSafe());
			const remove = (path) => {
				writeJson(LS.recent, readRecentSafe().filter((e) => e.path !== path));
				removePos(path);
				refresh();
			};
			const reveal = async (path) => {
				const res = await fetch(REVEAL_URL(path));
				if (!res.ok) {
					const detail = await res.json().catch(() => ({ error: res.statusText }));
					onFlash(detail.error || 'reveal failed');
				}
			};
			// instant hover tooltip: native `title` has a ~1s browser delay, which
			// reads as "broken" on 22px action buttons — see useTip for details.
			const { hoverProps, hide: hideTip } = useTip();
			return h('div', { className: 'dr-side-scroll' },
				recent.length === 0 && h('div', { className: 'dr-empty-side' }, t('panel.recentEmpty')),
				recent.slice(0, settings.recentLimit).map((e) => h('div', {
					key: e.path, className: 'dr-row', title: e.path,
					onClick: () => onOpen(e.path), role: 'button', tabIndex: 0,
					onKeyDown: (ev) => { if (ev.key === 'Enter') onOpen(e.path); },
				},
					kindGlyph(e.kind ?? kindOf(e.path), 14),
					h('span', null, e.path.slice(e.path.lastIndexOf('/') + 1)),
					h('small', null, recentDateFmt.format(new Date(e.at))),
					h('span', { className: 'dr-row-actions' },
						h('button', {
							'aria-label': t('panel.revealInFinder'), 'data-action': 'reveal',
							onClick: (ev) => { ev.stopPropagation(); hideTip(); void reveal(e.path); },
							...hoverProps(t('panel.revealInFinder')),
						}, Glyph.folder(12)),
						h('button', {
							'aria-label': t('panel.removeRecent'), 'data-action': 'remove',
							onClick: (ev) => { ev.stopPropagation(); hideTip(); remove(e.path); },
							...hoverProps(t('panel.removeRecent')),
						}, '✕')))),
				recent.length > 0 && h('button', {
					className: 'dr-row', style: { color: 'var(--dsw-alias-label-tertiary)' },
					onClick: () => { writeJson(LS.recent, []); refresh(); },
				}, h('span', null, '🗑 '), h('span', null, t('panel.clearRecent'))));
		}

		/** "My notes" sidebar: lazy file tree rooted at the configured notes
		 * directory (folders + md/txt notes only). Header carries four icon
		 * actions — new folder, new note (md/txt menu), open file, recent
		 * files popover. Folder rows expose hover actions (new note / new
		 * folder / rename); note rows show their creation date and hover
		 * actions (reveal / delete with confirmation). Rows are draggable:
		 * drop on a folder moves into it, drop on a note reorders in front
		 * of it (manual order file on the host). Folders nest at most 3
		 * levels. */
		const NotesSidebar = React.memo(function NotesSidebar({ t, onOpen, onFlash, version, settings, onBrowse, root, onCollapse }) {
			const [listings, setListings] = useState({}); // dir -> { status:'loading'|'ready'|'error', entries?, error? }
			// expand/collapse state persists in localStorage (v1.0.35): the set
			// stores absolute folder paths, filtered to the current notes root on
			// mount so a changed root never revives stale entries
			const [expanded, setExpanded] = useState(() => {
				const saved = readJson(LS.notesExpanded, []);
				return new Set(Array.isArray(saved) ? saved.filter((p) => typeof p === 'string' && root && p.startsWith(`${root}/`)) : []);
			});
			const expandedRef = useRef(expanded); expandedRef.current = expanded;
			useEffect(() => { writeJson(LS.notesExpanded, [...expanded]); }, [expanded]);
			const [selectedDir, setSelectedDir] = useState(null);
			const [selPath, setSelPath] = useState(null); // the ONE highlighted node (folder or note)
			const [multi, setMulti] = useState(() => new Set()); // v1.0.113: ⌘-click toggles a row, ⇧-click takes the range from the anchor, both over files and folders; a plain click, Esc or a finished delete clears it
			const multiRef = useRef(multi); multiRef.current = multi;
			const anchorPathRef = useRef(null); // where a ⇧-click range starts (the last row clicked without ⇧)
			const treeRef = useRef(null); // the rows' container: a range is read in the order the rows are shown
			const [refresh, setRefresh] = useState(0);
			const [naming, setNaming] = useState(null); // { mode:'create'|'rename', dir, type?, path?, initial? }
			const [draft, setDraft] = useState('');
			const [busy, setBusy] = useState(false);
			const [createErr, setCreateErr] = useState('');
			const [noteMenu, setNoteMenu] = useState(false);
			const [showRecent, setShowRecent] = useState(false);
			const [folderMenu, setFolderMenu] = useState(null); // { x, y, path, name } right-click target
			const [dropOn, setDropOn] = useState(null); // { path, mode:'into'|'before' } drop target feedback
			const [dragPath, setDragPath] = useState(null); // the row being dragged (rendered translucent)
			const hoverExpandRef = useRef(null); // auto-expand timer while hovering a collapsed folder
			const dragRef = useRef(null); // { path, directory } while a drag is live
			const { hoverProps, hide: hideTip } = useTip();
			const activeDir = selectedDir ?? root;
			const parentOf = (pth) => (pth.includes('/') ? pth.slice(0, pth.lastIndexOf('/')) : '/');
			const depthOf = (pth) => (!root || pth === root) ? 0 : pth.slice(root.length).split('/').filter(Boolean).length;
			const canNest = (folder) => depthOf(folder) < 3; // one more folder level inside stays within the 3-level cap
			const load = useCallback((dir) => {
				setListings((prev) => ({ ...prev, [dir]: { status: 'loading' } }));
				fetch(LIST_URL(dir))
					.then((r) => (r.ok ? r.json() : r.json().then((j) => Promise.reject(new Error(j.error || `${r.status}`)))))
					.then((data) => setListings((prev) => ({ ...prev, [dir]: { status: 'ready', entries: Array.isArray(data?.entries) ? data.entries.filter((entry) => entry && typeof entry.path === 'string') : [] } })))
					.catch((e) => setListings((prev) => ({ ...prev, [dir]: { status: 'error', error: e.message } })));
			}, []);
			// (re)load the root and every expanded folder; `expanded` is read through
			// the ref on purpose so toggling one folder does not reload the others
			useEffect(() => {
				if (!root) return;
				load(root);
				for (const d of expandedRef.current) if (d !== root) load(d);
			}, [root, version, refresh, load]);
			// uploads (image insert) create files inside the tree: reload the
			// note folder (a fresh assets/ appears) and assets itself when its
			// listing is already mounted, so images show without a manual refresh
			useEffect(() => {
				const onFsChange = (e) => {
					const d = e?.detail?.dir;
					if (typeof d !== 'string') return;
					for (const target of [d, `${d === '/' ? '' : d}/assets`]) {
						if (target === root || listings[target]) load(target);
					}
				};
				window.addEventListener('dsh-doc-reader:fs-change', onFsChange);
				return () => { window.removeEventListener('dsh-doc-reader:fs-change', onFsChange); };
			}, [root, listings, load]);
			const toggle = (dir) => {
				const next = new Set(expandedRef.current);
				if (next.has(dir)) next.delete(dir);
				else {
					next.add(dir);
					const st = listings[dir];
					if (!st || st.status === 'error') load(dir);
				}
				setExpanded(next);
			};
			const closeMenus = () => { setNoteMenu(false); setShowRecent(false); setFolderMenu(null); };
			const beginCreate = (type, dir) => {
				const target = dir ?? activeDir ?? root;
				if (type === 'dir' && target && !canNest(target)) { onFlash?.(t('panel.notesLevelCap')); return; }
				setNaming({ mode: 'create', dir: target, type });
				setDraft('');
				setCreateErr('');
				closeMenus();
			};
			const beginRename = (entry) => {
				setNaming({ mode: 'rename', dir: parentOf(entry.path), path: entry.path, directory: entry.directory });
				setDraft(entry.directory ? entry.name : entry.name.replace(/\.(md|txt)$/u, ''));
				setCreateErr('');
				closeMenus();
			};
			// a successful move/rename shifts every expanded + selected path prefix
			const remapPaths = (from, to) => {
				migratePathKeys(from, to); // v1.0.129: recent list, position and draft follow a move / rename in the tree
				const shift = (pth) => (pth === from || pth.startsWith(`${from}/`) ? to + pth.slice(from.length) : pth);
				setExpanded(new Set([...expandedRef.current].map(shift)));
				setSelectedDir((cur) => (cur ? shift(cur) : cur));
			};
			const submitNaming = async () => {
				if (!naming || busy || !draft.trim()) return;
				setBusy(true);
				setCreateErr('');
				const job = naming;
				try {
					const res = job.mode === 'create'
						? await fetch(CREATE_URL, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ dir: job.dir, name: draft.trim(), type: job.type }) })
						: await fetch(RENAME_URL, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ path: job.path, name: draft.trim() }) });
					const data = await res.json().catch(() => ({}));
					if (!res.ok) throw new Error(data.error || `${res.status}`);
					const made = String(data.path ?? '');
					setNaming(null);
					setDraft('');
					if (job.mode === 'rename') remapPaths(job.path, made);
					if (job.mode === 'create' && job.type === 'dir') {
						setExpanded(new Set([...expandedRef.current, made]));
						setSelectedDir(made);
						setRefresh((k) => k + 1);
					} else if (job.mode === 'create') {
						setRefresh((k) => k + 1);
						onOpen?.(made, { edit: true });
					} else {
						setRefresh((k) => k + 1);
					}
					onFlash?.(`${job.mode === 'create' ? t('panel.created') : t('panel.renamed')}: ${made.slice(made.lastIndexOf('/') + 1)}` + (job.mode === 'rename' ? drWikiFlash(data.wiki, t) : '')); // v1.0.102: the links that followed the rename
				} catch (e) {
					const reason = /unsupported file type/iu.test(String(e.message)) ? t('panel.errUnsupportedType') : e.message; // v1.0.112: the Host's one English message, and the right verb for a rename
					setCreateErr(`${t(job.mode === 'create' ? 'panel.createFailed' : 'panel.renameFailed')}: ${reason}`);
				} finally {
					setBusy(false);
				}
			};
			const moveInto = async (srcPath, toDir, index) => {
				try {
					const res = await fetch(MOVE_URL, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ path: srcPath, to: toDir, index }) });
					const data = await res.json().catch(() => ({}));
					if (!res.ok) throw Object.assign(new Error(data.error || `${res.status}`), { status: res.status }); // v1.0.89: 409 = a same-named entry already sits in the destination
					if (!data.unchanged) {
						const made2 = String(data.path ?? srcPath);
						remapPaths(srcPath, made2);
						setRefresh((k) => k + 1);
						// immediate feedback: reload origin AND destination directly instead of
						// relying on the refresh effect's timing (an expanded target folder must
						// show the moved entry on the same visual beat as the drop)
						load(parentOf(srcPath));
						load(toDir);
						onFlash?.(`${t('panel.moved')}: ${made2.slice(made2.lastIndexOf('/') + 1)}`);
					}
				} catch (e) {
					// v1.0.89: a same-named note or folder already sits in the destination and the
					// host moved nothing — say so by name, not with a bare "target exists"
					if (e.status === 409) { onFlash?.(t('panel.moveDuplicate').replace('{name}', srcPath.slice(srcPath.lastIndexOf('/') + 1))); return; }
					onFlash?.(`${t('panel.opFailed')}: ${e.message}`);
				}
			};
			const canDropInto = (folder, drag = dragRef.current) => {
				const d = drag;
				if (!d || !folder) return false;
				if (folder === d.path || folder.startsWith(`${d.path}/`)) return false; // into itself
				if (d.directory && !canNest(folder)) return false; // 3-level cap
				return true;
			};
			// cancel the dragover DEFAULT whenever a tree drag is live: real browsers fire
			// `drop` only on elements whose dragover was preventDefault'ed, so a
			// conditional cancel could silently kill the whole drag chain. Validity is
			// judged at DROP time (with a spoken reason); dropEffect must also be set.
			const allowDragOver = (ev, valid) => {
				if (!dragRef.current) return;
				ev.preventDefault();
				ev.stopPropagation(); // the container fallback must not clobber row-level feedback
				try { if (ev.dataTransfer) ev.dataTransfer.dropEffect = 'move'; } catch { /* jsdom */ }
				setDropOn(valid || null); // { path, mode } | null
			};
			// hovering a COLLAPSED folder while dragging expands it after a short dwell
			// (file-manager convention) without stealing the selection
			const armHoverExpand = (entry) => {
				if (expandedRef.current.has(entry.path) || hoverExpandRef.current) return;
				const st = listings[entry.path];
				const known = st && st.status === 'ready';
				hoverExpandRef.current = setTimeout(() => {
					hoverExpandRef.current = null;
					setExpanded(new Set([...expandedRef.current, entry.path]));
					if (!known) load(entry.path);
				}, 650);
			};
			const indexInParent = (entry) => {
				const st = listings[parentOf(entry.path)];
				return st?.status === 'ready' ? Math.max(0, st.entries.findIndex((e) => e.path === entry.path)) : undefined;
			};
			const rowDrop = (entry, ev) => {
				ev.preventDefault();
				ev.stopPropagation();
				const d = dragRef.current;
				dragRef.current = null;
				setDropOn(null);
				setDragPath(null);
				clearTimeout(hoverExpandRef.current);
				if (!d) return;
				if (entry.directory) {
					if (d.directory && !canNest(entry.path)) onFlash?.(t('panel.notesLevelCap'));
					else if (canDropInto(entry.path, d)) void moveInto(d.path, entry.path);
				} else {
					const par = parentOf(entry.path);
					if (canDropInto(par, d)) void moveInto(d.path, par, indexInParent(entry));
				}
			};
			const dragRowProps = (entry) => ({
				draggable: !naming,
				onDragStart: (ev) => {
					dragRef.current = { path: entry.path, directory: !!entry.directory };
					setDragPath(entry.path);
					try { ev.dataTransfer?.setData?.('text/plain', entry.path); } catch { /* jsdom */ }
					try { ev.dataTransfer && (ev.dataTransfer.effectAllowed = 'move'); } catch { /* jsdom */ }
				},
				onDragEnd: () => { dragRef.current = null; setDropOn(null); setDragPath(null); clearTimeout(hoverExpandRef.current); },
			});
			const revealEntry = async (path) => {
				try {
					const res = await fetch(REVEAL_URL(path));
					if (!res.ok) {
						const detail = await res.json().catch(() => ({ error: res.statusText }));
						onFlash?.(detail.error || 'reveal failed');
					}
				} catch { onFlash?.(t('panel.opFailed')); }
			};
			// v2.0.1: what the Host does with a row the tree shows. A note (md/txt) goes for good — the wording it
			// always had. The other rows (an image inside assets/, a textual file that is not md/txt) leave for the
			// OS Trash on macOS and are deleted outright elsewhere. null = a note, or a folder (its own sentence).
			const trashKindOf = (path) => {
				if (/\.(md|txt)$/iu.test(path)) return null;
				const kind = kindOf(path);
				return kind === 'image' ? 'image' : (kind === 'markdown' || kind === 'text') ? 'file' : null;
			};
			// v2.0.1: the one English reason a reader can still meet at /delete — the file did not leave (a move to
			// the Trash that failed on macOS, an unlink that failed elsewhere) — said in the interface language, and
			// worded for every system: only macOS has a Trash. The reason ends with the error code, so the name is
			// everything before it (a ": " inside a name stays whole); function replacers: a name may contain "$&"
			const deleteReason = (message) => {
				const m = /^cannot delete (.+): ([A-Z0-9]+|it did not leave its folder)$/u.exec(String(message ?? ''));
				return m ? t('panel.errDeleteFailed').replace('{name}', () => m[1]).replace('{code}', () => m[2]) : message;
			};
			const deleteEntry = async (entry) => {
				const kind = trashKindOf(entry.path);
				if (!window.confirm(kind === 'image' ? t('panel.deleteImageConfirm') : kind === 'file' ? t('panel.deleteFileConfirm') : t('panel.deleteConfirm'))) return;
				try {
					const res = await fetch(DELETE_URL, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ path: entry.path }) });
					const data = await res.json().catch(() => ({}));
					if (!res.ok) throw new Error(data.error || `${res.status}`);
					try { localStorage.setItem(LS.recent, JSON.stringify(readRecentSafe().filter((e) => e.path !== entry.path))); removePos(entry.path); removeDraft(entry.path); } catch { /* storage off */ }
					setRefresh((k) => k + 1);
					if (kind) { onFlash?.(data.trashed === true ? t('panel.deletedTrashed') : t('panel.deleted')); return; } // v2.0.1: an image or another non-note file — where it went, not the orphan count
					// orphan cleanup (v1.0.35): the host reports how many unreferenced
					// assets left the tree along with the deleted note
					const cleaned = Number(data.cleaned ?? 0);
					onFlash?.(cleaned > 0 ? `${t('panel.deleted')} · ${t('panel.imgCleaned').replace('{n}', String(cleaned))}` : t('panel.deleted'));
				} catch (e) {
					onFlash?.(`${t('panel.opFailed')}: ${deleteReason(e.message)}`);
				}
			};
			/** Folder deletion (v1.0.35): right-click → 删除 → host counts the tree
			 * → confirmation quoting the file/dir counts → confirmed recursive
			 * delete. Local state under the folder (expanded/listings/selection/
			 * recents/pos/draft) is pruned alongside. */
			const deleteFolder = async (m) => {
				const under = (p) => p === m.path || p.startsWith(`${m.path}/`);
				try {
					const res = await fetch(DELETE_URL, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ path: m.path }) });
					const data = await res.json().catch(() => ({}));
					if (!res.ok) throw new Error(data.error || `${res.status}`);
					if (data.requireConfirm) {
						const msg = t('panel.deleteFolderConfirm')
							.replace('{name}', m.name)
							.replace('{files}', String(data.files ?? 0))
							.replace('{dirs}', String(data.dirs ?? 0));
						if (!window.confirm(msg)) return;
						const res2 = await fetch(DELETE_URL, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ path: m.path, confirm: true }) });
						const data2 = await res2.json().catch(() => ({}));
						if (!res2.ok) throw new Error(data2.error || `${res2.status}`);
					}
					try {
						localStorage.setItem(LS.recent, JSON.stringify(readRecentSafe().filter((e) => !under(e.path))));
						const posPfx = LS.pos(''), draftPfx = LS.draft('');
						for (const k of Object.keys(localStorage)) {
							const p = k.startsWith(posPfx) ? k.slice(posPfx.length) : k.startsWith(draftPfx) ? k.slice(draftPfx.length) : null;
							if (p && under(p)) localStorage.removeItem(k);
						}
					} catch { /* storage off */ }
					setExpanded(new Set([...expandedRef.current].filter((p) => !under(p))));
					setListings((prev) => {
						const next = { ...prev };
						for (const k of Object.keys(next)) if (under(k)) delete next[k];
						return next;
					});
					if (selPath && under(selPath)) setSelPath(null);
					if (selectedDir && under(selectedDir)) setSelectedDir(null);
					setRefresh((k) => k + 1);
					onFlash?.(t('panel.deleted'));
				} catch (e) {
					onFlash?.(`${t('panel.opFailed')}: ${e.message}`);
				}
			};
			/** v1.0.113: a click on a tree row. ⇧: the rows from the anchor to this one join the selection; ⌘ / Ctrl: this
			 * row is toggled (nothing opens); plain: the selection goes and the row's ordinary action runs. */
			const pickEntry = (ev, entry, plain) => {
				const path = entry.path;
				if (ev?.shiftKey && anchorPathRef.current && treeRef.current) {
					const order = [...treeRef.current.querySelectorAll('.dr-row[data-path]')].map((el) => el.getAttribute('data-path'));
					const a = order.indexOf(anchorPathRef.current);
					const b = order.indexOf(path);
					const next = new Set(multiRef.current);
					if (a >= 0 && b >= 0) for (const p of order.slice(Math.min(a, b), Math.max(a, b) + 1)) next.add(p);
					setMulti(next);
					return; // the one open note keeps its own highlight; the selection is the Set
				}
				if (ev?.metaKey || ev?.ctrlKey) {
					const next = new Set(multiRef.current);
					if (next.has(path)) next.delete(path); else next.add(path);
					anchorPathRef.current = path;
					setMulti(next);
					if (!next.has(path) && selPath === path) setSelPath(null); // unselected again: it must not keep the open-note highlight it never had
					return;
				}
				anchorPathRef.current = path;
				if (multiRef.current.size) setMulti(new Set());
				plain?.();
			};
			/** v1.0.113: the selected rows go in one go — one confirmation names the count; a folder with
			 * content is covered by that same confirmation (the Host's own second ask is answered at once). */
			const deleteMany = async () => {
				const paths = [...multiRef.current];
				if (!paths.length) return;
				let ask = t('panel.deleteManyConfirm').replace('{n}', String(paths.length));
				if (paths.some((p) => trashKindOf(p) !== null)) ask += ` ${t('panel.deleteManyTrashNote')}`; // v2.0.1: images and other non-note files are in the selection — one more sentence says where they go
				if (!window.confirm(ask)) return;
				let ok = 0;
				let trashed = 0; // v2.0.1: how many of them the Host moved to the OS Trash
				const failed = [];
				for (const path of paths) {
					try {
						const post = (body) => fetch(DELETE_URL, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
						let res = await post({ path });
						let data = await res.json().catch(() => ({}));
						if (res.ok && data.requireConfirm) { res = await post({ path, confirm: true }); data = await res.json().catch(() => ({})); }
						if (!res.ok) throw new Error(data.error || `${res.status}`);
						ok += 1;
						if (data.trashed === true) trashed += 1;
						const under = (p) => p === path || p.startsWith(`${path}/`);
						try { localStorage.setItem(LS.recent, JSON.stringify(readRecentSafe().filter((e) => !under(e.path)))); removePos(path); removeDraft(path); } catch { /* storage off */ }
						setExpanded(new Set([...expandedRef.current].filter((p) => !under(p))));
						setListings((prev) => { const next = { ...prev }; for (const k of Object.keys(next)) if (under(k)) delete next[k]; return next; });
						if (selPath && under(selPath)) setSelPath(null);
						if (selectedDir && under(selectedDir)) setSelectedDir(null);
					} catch (e) { failed.push(`${path.slice(path.lastIndexOf('/') + 1)}: ${deleteReason(e.message)}`); }
				}
				setMulti(new Set());
				setRefresh((k) => k + 1);
				onFlash?.(failed.length ? `${t('panel.opFailed')}: ${failed.join('; ')}` : t('panel.deletedMany').replace('{n}', String(ok)) + (trashed > 0 ? ` · ${t('panel.trashedMany').replace('{n}', String(trashed))}` : ''));
			};
			// outside click closes the header popovers and the folder context menu
			useEffect(() => {
				if (!noteMenu && !showRecent && !folderMenu) return undefined;
				const onDown = (e) => {
					if (!e.target?.closest?.('[data-notes-head],[data-notes-popover],[data-notes-folder-menu]')) closeMenus();
					};
				window.addEventListener('mousedown', onDown);
				return () => { window.removeEventListener('mousedown', onDown); };
			}, [noteMenu, showRecent, folderMenu]);
			/** v1.0.96: today's note (Obsidian's daily note) — `YYYY-MM-DD.md` in the notes root, or in the folder the
					 * setting names (created level by level). Opened if it exists, created and opened straight into edit
					 * mode otherwise. */
					/** v1.0.97: the template a new daily note starts from — a file of the notes library, named by two settings
							 * (the template folder, the file). `{{date}}`, `{{time}}` and `{{title}}` are replaced. A missing or
							 * unreadable template is reported and leaves the note empty; nothing here can fail the opening. */
						const applyDailyTemplate = async (notePath, title, now) => {
							const cfg = getSettings();
							const folder = String(cfg.templateDir ?? '').trim().replace(/^\/+|\/+$/gu, '');
							const file = String(cfg.dailyTemplate ?? '').trim();
							if (!folder || !file || !root) return;
							const templatePath = `${joinDir(joinDir(root, folder), file.replace(/\.md$/iu, ''))}.md`;
							try {
								const res = await fetch(FILE_URL(templatePath), { method: 'GET' });
								if (!res.ok) { onFlash?.(`${t('panel.templateMissing')}: ${templatePath.slice(templatePath.lastIndexOf('/') + 1)}`); return; }
								const p2 = (n) => String(n).padStart(2, '0');
								const content = (await res.text())
									.replace(/\{\{date\}\}/gu, title)
									.replace(/\{\{time\}\}/gu, `${p2(now.getHours())}:${p2(now.getMinutes())}`)
									.replace(/\{\{title\}\}/gu, title);
								const saved = await fetch(SAVE_URL, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ path: notePath, baseContent: '', content }) }); // the note was just created empty: its baseline is the empty text
								if (!saved.ok) onFlash?.(`${t('panel.saveFailed')}: ${(await saved.json().catch(() => ({}))).error || saved.status}`);
							} catch (e) {
								onFlash?.(`${t('panel.templateMissing')}: ${e.message}`);
							}
						};
						const openDaily = async () => {
						const d = new Date();
						const p2 = (n) => String(n).padStart(2, '0');
						const name = `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}`;
						const post = (body) => fetch(CREATE_URL, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
						try {
							let dir = root ?? '';
							if (!dir) throw new Error(t('panel.notesDirHint'));
							const sub = String(getSettings().dailyDir ?? '').trim().replace(/^\/+|\/+$/gu, '');
							for (const seg of sub.split('/').map((s) => s.trim()).filter((s) => s && s !== '.' && s !== '..')) {
								const made = await post({ dir, name: seg, type: 'dir' });
								const data = await made.json().catch(() => ({}));
								if (!made.ok && made.status !== 409) throw new Error(data.error || `${made.status}`); // 409: the folder is there already
								dir = joinDir(dir, seg);
							}
							const made = await post({ dir, name, type: 'md' });
							const data = await made.json().catch(() => ({}));
							if (!made.ok && made.status !== 409) throw new Error(data.error || `${made.status}`); // 409: today's note exists — open it
							const notePath = typeof data.path === 'string' ? data.path : joinDir(dir, `${name}.md`);
											if (made.ok) await applyDailyTemplate(notePath, name, d); // v1.0.97: a brand-new note may start from a template
											setRefresh((k) => k + 1);
											if (made.ok) onFlash?.(`${t('panel.created')}: ${name}.md`);
											onOpen?.(notePath, { edit: true });
						} catch (e) {
							onFlash?.(`${t('panel.createFailed')}: ${e.message}`);
						}
					};
					const iconBtn = (label, glyph, onClick, pressed) => h('button', {
				type: 'button', 'aria-label': label, 'aria-pressed': pressed, onClick,
				style: { width: '24px', height: '24px', flex: 'none', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', background: 'transparent', border: 'none', borderRadius: '6px', color: pressed ? 'var(--dsw-alias-label-primary)' : 'var(--dsw-alias-label-secondary)', cursor: 'pointer', padding: 0 },
				...hoverProps(label),
			}, glyph(14));
			const actBtn = (label, content, onClick) => h('button', {
				'aria-label': label,
				onClick: (ev) => { ev.stopPropagation(); ev.preventDefault(); hideTip(); onClick(); },
				...hoverProps(label),
			}, content);
			// kindOf maps .md→markdown, .txt→text. Image files stay hidden EXCEPT
			// inside a folder literally named assets/ — that is where the editor's
			// image insert lands them, and showing them there (click = open in the
			// reader) answers "where did my pasted image go" without cluttering
			// the notes tree everywhere else
			const isNoteEntry = (e, inAssets = false) => e.directory || ['markdown', 'text'].includes(kindOf(e.path)) || (inAssets && kindOf(e.path) === 'image');
			const isAssetsDir = (d) => d.slice(Math.max(0, d.lastIndexOf('/')) + 1) === 'assets';
			const fmtDate = (ms) => (Number.isFinite(ms) ? recentDateFmt.format(new Date(ms)) : '');
			const namingRow = (dir, depth) => h('div', {
				className: 'dr-row dr-tree-row', key: `new:${dir}`, style: { paddingLeft: 6 + depth * 16, flex: 'none' },
			},
				(naming.type === 'dir' ? Glyph.dir(14) : kindGlyph(naming.type === 'md' ? 'markdown' : 'text', 14)),
				h(RenameInput, {
					value: draft, stem: '',
					onChange: (v) => setDraft(v),
					onCommit: () => { if (draft.trim()) void submitNaming(); else setNaming(null); },
					onCancel: () => { setNaming(null); setCreateErr(''); },
				}),
				busy && h('span', { style: { fontSize: '11px', color: 'var(--dsw-alias-label-tertiary)', flex: 'none' } }, t('panel.loading')));
			const fileRow = (entry, depth) => h('div', {
				key: entry.path, className: `dr-row dr-tree-row${selPath === entry.path ? ' dr-tree-sel' : ''}${multi.has(entry.path) ? ' dr-tree-sel dr-tree-multi' : ''}${dragPath === entry.path ? ' dr-dragging' : ''}${dropOn?.path === entry.path && dropOn.mode === 'before' ? ' dr-drop-before' : ''}`, role: 'button', tabIndex: 0, title: entry.path, 'data-path': entry.path,
				onClick: (ev) => pickEntry(ev, entry, () => { setSelectedDir(parentOf(entry.path)); setSelPath(entry.path); onOpen(entry.path); }),
				onKeyDown: (ev) => {
					if (ev.key === 'Enter') { setSelectedDir(parentOf(entry.path)); setSelPath(entry.path); onOpen(entry.path); return; }
					if (ev.key === 'Escape' && multiRef.current.size) { ev.stopPropagation(); setMulti(new Set()); return; } // v1.0.113
					if ((ev.key === 'Backspace' || ev.key === 'Delete') && multiRef.current.size) { ev.preventDefault(); void deleteMany(); } // the selected rows; a single row deletes through its ✕
				},
				style: { paddingLeft: 6 + depth * 16 },
				...dragRowProps(entry),
				onDragEnter: (ev) => allowDragOver(ev, canDropInto(parentOf(entry.path)) ? { path: entry.path, mode: 'before' } : null),
				onDragOver: (ev) => allowDragOver(ev, canDropInto(parentOf(entry.path)) ? { path: entry.path, mode: 'before' } : null),
				onDragLeave: () => { if (dropOn?.path === entry.path) setDropOn(null); },
				onDrop: (ev) => rowDrop(entry, ev),
			},
				h('span', { style: { width: '14px', flex: 'none' } }, null), kindGlyph(kindOf(entry.path), 14), h('span', null, entry.name),
				h('small', null, fmtDate(entry.birth)),
				h('span', { className: 'dr-row-actions' },
					actBtn(t('panel.revealInFinder'), Glyph.folder(12), () => { void revealEntry(entry.path); }),
					actBtn(t('panel.deleteNote'), '✕', () => { void (multi.has(entry.path) ? deleteMany() : deleteEntry(entry)); }))); // v1.0.113: the ✕ of a selected row deletes the whole selection
			const dirRow = (entry, depth) => {
				const open = expanded.has(entry.path);
				const sel = selPath === entry.path;
				const st = listings[entry.path];
				const out = [h('div', {
					key: entry.path, className: `dr-row dr-tree-row${open ? ' dr-tree-open' : ''}${sel ? ' dr-tree-sel' : ''}${multi.has(entry.path) ? ' dr-tree-sel dr-tree-multi' : ''}${dragPath === entry.path ? ' dr-dragging' : ''}${dropOn?.path === entry.path ? ' dr-drop-hint' : ''}`, role: 'button', tabIndex: 0, title: entry.path, 'data-path': entry.path,
					onClick: (ev) => pickEntry(ev, entry, () => { setSelectedDir(entry.path); setSelPath(entry.path); toggle(entry.path); }),
					onKeyDown: (ev) => {
						if (ev.key === 'Enter') { setSelectedDir(entry.path); setSelPath(entry.path); toggle(entry.path); return; }
						if (ev.key === 'Escape' && multiRef.current.size) { ev.stopPropagation(); setMulti(new Set()); return; } // v1.0.113
						if ((ev.key === 'Backspace' || ev.key === 'Delete') && multiRef.current.size) { ev.preventDefault(); void deleteMany(); }
					},
					onContextMenu: (ev) => { ev.preventDefault(); setFolderMenu({ x: ev.clientX, y: ev.clientY, path: entry.path, name: entry.name }); },
					style: { paddingLeft: 6 + depth * 16 },
					...dragRowProps(entry),
					onDragEnter: (ev) => { allowDragOver(ev, canDropInto(entry.path) ? { path: entry.path, mode: 'into' } : null); armHoverExpand(entry); },
					onDragOver: (ev) => { allowDragOver(ev, canDropInto(entry.path) ? { path: entry.path, mode: 'into' } : null); armHoverExpand(entry); },
					onDragLeave: () => { if (dropOn?.path === entry.path) setDropOn(null); clearTimeout(hoverExpandRef.current); },
					onDrop: (ev) => rowDrop(entry, ev),
				},
					h('span', { style: { width: '14px', flex: 'none', display: 'inline-flex', justifyContent: 'center', color: 'var(--dsw-alias-label-tertiary)' } }, h(Glyph.chev, null)),
					Glyph.dir(14),
					h('span', null, entry.name),
					h('span', { className: 'dr-row-actions' },
						actBtn(t('panel.newNote'), Glyph.filePlus(12), () => beginCreate('md', entry.path)),
						canNest(entry.path) ? actBtn(t('panel.notesNewFolder'), Glyph.folderPlus(12), () => beginCreate('dir', entry.path)) : null,
						actBtn(t('panel.renameFile'), Glyph.pencil(12), () => beginRename(entry))))];
				if (naming && naming.dir === entry.path) out.push(namingRow(entry.path, depth + 1));
				if (open) {
					if (!st) out.push(h('div', { key: `${entry.path}:load`, className: 'dr-empty-side', style: { padding: '4px 12px' } }, t('panel.loading')));
					else if (st.status === 'error') out.push(h('div', { key: `${entry.path}:err`, className: 'dr-empty-side', style: { padding: '4px 12px' } }, `⚠ ${st.error}`));
					else if (st.status !== 'ready' || !Array.isArray(st.entries)) out.push(h('div', { key: `${entry.path}:load2`, className: 'dr-empty-side', style: { padding: '4px 12px' } }, t('panel.loading')));
					else {
						// server order (manual drag order) is authoritative — no client sort
						const kids = st.entries.filter((e) => isNoteEntry(e, isAssetsDir(entry.path)));
						for (const k of kids) out.push(k.directory ? dirRow(k, depth + 1) : fileRow(k, depth + 1));
						if (kids.length === 0 && !(naming && naming.dir === entry.path)) out.push(h('div', { key: `${entry.path}:empty`, className: 'dr-empty-side', style: { padding: '4px 12px' } }, t('panel.notesFolderEmpty')));
					}
				}
				return out;
			};
			const rootList = listings[root];
			const rootKids = rootList?.status === 'ready'
				? rootList.entries.filter((e) => isNoteEntry(e, isAssetsDir(root))) // server order (manual order file) is authoritative
				: null;
			const popStyle = { position: 'absolute', top: '34px', minWidth: '180px', background: 'var(--dsw-alias-bg-layer-2)', border: '.5px solid var(--dsw-alias-border-l2)', borderRadius: '8px', boxShadow: '0 6px 24px rgba(0,0,0,.22)', zIndex: 40, overflow: 'hidden', display: 'flex', flexDirection: 'column' };
			return h('div', { style: { display: 'flex', flexDirection: 'column', minHeight: 0, flex: 1, position: 'relative' } },
				h('div', { className: 'dr-side-head', 'data-notes-head': '1' },
					h('div', { style: { display: 'flex', alignItems: 'center', gap: '2px', minWidth: 0 } },
						h('button', { className: 'dr-side-toggle', title: t('panel.toggleSide'), 'aria-label': t('panel.toggleSide'), 'aria-pressed': 'true', onClick: () => onCollapse?.() }, Glyph.sidebar(14)), // v1.0.124: pressed — the column is open
						h('button', { className: 'dr-side-title', title: root ?? undefined, onClick: () => { setSelectedDir(null); setSelPath(null); }, style: { background: 'none', border: 'none', padding: 0, fontFamily: 'inherit', color: 'inherit', cursor: 'pointer' } }, t('panel.notes'))),
					h('span', { style: { display: 'flex', gap: '2px', flex: 'none' } },
						iconBtn(t('panel.dailyNote'), Glyph.today, () => { closeMenus(); void openDaily(); }), // v1.0.96: today's note
												iconBtn(t('panel.notesNewFolder'), Glyph.folderPlus, () => beginCreate('dir', activeDir ?? root)),
						iconBtn(t('panel.newNote'), Glyph.filePlus, () => setNoteMenu((v) => !v), noteMenu),
						iconBtn(t('panel.browse'), Glyph.folderLine, () => { closeMenus(); onBrowse?.(); }),
						iconBtn(t('panel.recent'), Glyph.clock, () => { setShowRecent((v) => !v); setNoteMenu(false); }, showRecent))),
				createErr && h('div', { style: { padding: '4px 10px', fontSize: '11.5px', color: '#e5484d', flex: 'none', wordBreak: 'break-all' } }, `⚠ ${createErr}`),
				noteMenu && h('div', { 'data-notes-popover': '1', style: { ...popStyle, right: '8px' } },
					h('button', { className: 'dr-row', onClick: () => beginCreate('md', activeDir ?? root) }, kindGlyph('markdown', 14), h('span', null, t('panel.createMd'))),
					h('button', { className: 'dr-row', onClick: () => beginCreate('txt', activeDir ?? root) }, Glyph.file(14), h('span', null, t('panel.createTxt')))),
				showRecent && h('div', { 'data-notes-popover': '1', style: { ...popStyle, left: '6px', right: '6px', maxHeight: '60%', overflow: 'auto' } },
					h(RecentList, { onOpen: (pth) => { setShowRecent(false); setSelectedDir(parentOf(pth)); setSelPath(pth); onOpen(pth); }, onFlash, settings, version, t })),
				folderMenu && h('div', { 'data-notes-folder-menu': '1', 'data-notes-popover': '1', role: 'menu', style: { ...popStyle, position: 'fixed', top: `${folderMenu.y}px`, left: `${folderMenu.x}px`, minWidth: '150px' } },
					h('button', {
						role: 'menuitem', className: 'dr-row',
						onClick: () => { const m = folderMenu; setFolderMenu(null); void revealEntry(m.path); },
					}, t('panel.revealInFinder')),
					h('button', {
						role: 'menuitem', className: 'dr-row', style: { color: '#e5484d' },
						onClick: () => { const m = folderMenu; setFolderMenu(null); void deleteFolder(m); },
					}, t('panel.deleteFolder'))),
				h('div', {
					className: 'dr-side-scroll', ref: treeRef, 'data-doc-reader-tree': '1',
					onDragOver: (ev) => allowDragOver(ev, canDropInto(root) ? { path: root, mode: 'into' } : null),
					onDrop: (ev) => {
						const d = dragRef.current;
						dragRef.current = null;
						setDropOn(null);
						setDragPath(null);
						clearTimeout(hoverExpandRef.current);
						if (!d) return;
					ev.preventDefault();
					if (d.directory && !canNest(root)) onFlash?.(t('panel.notesLevelCap'));
					else if (canDropInto(root, d)) void moveInto(d.path, root);
					},
				},
					!root && h('div', { className: 'dr-empty-side' }, t('panel.loading')),
					rootList?.status === 'error' && h('div', { className: 'dr-empty-side' }, `⚠ ${rootList.error}`),
					root && naming && naming.dir === root && namingRow(root, 0),
					rootKids && rootKids.length === 0 && !(naming && naming.dir === root) && h('div', { className: 'dr-empty-side' },
						t('panel.notesEmpty'), h('br'), t('panel.notesEmptyHint'), h('br'),
						h('button', { className: 'dr-btn', style: { marginTop: '8px' }, onClick: () => beginCreate('dir', root) }, Glyph.folderPlus(12), ' ', t('panel.createDir')), ' ',
						h('button', { className: 'dr-btn', style: { marginTop: '8px' }, onClick: () => beginCreate('md', root) }, kindGlyph('markdown', 12), ' ', t('panel.createMd'))),
					rootKids && rootKids.map((k) => (k.directory ? dirRow(k, 0) : fileRow(k, 0)))));
		});

		/** Modal directory browser: reuse FileBrowser inside an overlay dialog. */
		function BrowseOverlay({ t, version, onOpen, onClose, initialDir = null, pickDir = false, onPickDir }) {
			const [curDir, setCurDir] = useState(null);
			useEffect(() => {
				const onKey = (e) => { if (e.key === 'Escape') onClose(); };
				window.addEventListener('keydown', onKey);
				return () => window.removeEventListener('keydown', onKey);
			}, [onClose]);
			return h('div', { 'data-doc-reader-overlay': '1', style: { position: 'fixed', inset: 0, background: 'rgba(0,0,0,.32)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 60 }, onClick: (e) => { if (e.target === e.currentTarget) onClose(); } },
				h('div', { style: { width: 'min(560px,86vw)', height: 'min(520px,80vh)', background: 'var(--dsw-alias-bg-layer-1)', border: '.5px solid var(--dsw-alias-border-l3)', borderRadius: '10px', display: 'flex', flexDirection: 'column', boxShadow: '0 12px 40px rgba(0,0,0,.3)', overflow: 'hidden' }, role: 'dialog', 'aria-label': t('panel.browse') },
					h('div', { style: { display: 'flex', alignItems: 'center', gap: '8px', padding: '10px 14px', borderBottom: '.5px solid var(--dsw-alias-border-l2)', fontSize: '13px', fontWeight: 600, flex: 'none' } }, Glyph.folder(15), ' ', t('panel.browse')),
					h(FileBrowser, { onOpen, t, version, initialDir, pickDir, onListing: setCurDir }),
					h('div', { style: { display: 'flex', justifyContent: 'flex-end', gap: '8px', padding: '8px 12px', borderTop: '.5px solid var(--dsw-alias-border-l2)', flex: 'none' } },
						pickDir && h(Btn, { title: t('panel.pickThisDir'), disabled: !curDir, onClick: () => { onPickDir?.(curDir); onClose(); } }, Glyph.folder(12), ' ', t('panel.pickThisDir')),
						h(Btn, { title: t('panel.close'), onClick: onClose }, t('panel.close')))));
		}

		// ---------- editor pane (text / markdown edit mode) ----------
		/** `baseRef` (optional): the useEditMode baseline ref — the diff/merge dialog
	 * (v1.0.78) reads it through the adapter and repoints it after a merge. */
	function EditorPane({ value, onChange, onSave, busy, label, areaRef: externalRef, dir, onFlash, t, baseRef, fontSize, wiki = false, onComposition, getConflict, getDraftRevision, showLines = false }) {
				// v1.0.102: `[[` offers the library's notes (markdown documents only, never inside code)
				const acAfter = (e) => { const el = e.currentTarget; if (wiki) drWikiAc.current?.update(el, { code: drInFence(el.value, el.selectionStart ?? 0), apply: (from, to, text) => drCommitArea(el, el.value.slice(0, from) + text + el.value.slice(to), from + text.length, from + text.length, (v) => changeRef.current?.(v)) }); };
			const localRef = useRef(null);
			const areaRef = externalRef ?? localRef;
			const linesRef = useRef(null);
			const saveRef = useRef(onSave);
			saveRef.current = onSave;
			const changeRef = useRef(onChange);
			changeRef.current = onChange;
			// v1.0.75: the panel's inline AI edit replaces a range through the same
			// setRangeText + onChange path as image paste. setRangeText bypasses the
			// textarea's native history, so the FIRST ⌘Z after a replacement undoes
			// exactly that edit (`lastAi`); any later edit hands undo back to native.
			const aiRef = useContext(AiEditorCtx);
			const lastAi = useRef(null); // { before, after, sel } while an AI edit is the newest change
			const aiOwner = useRef({}); // stable identity of this editor instance for the panel's liveness check
			useLayoutEffect(() => {
				if (!aiRef) return undefined;
				aiRef.current = {
					kind: 'source',
				owner: aiOwner.current,
					getSelection: () => {
						const el = areaRef.current;
						if (!el || typeof el.selectionStart !== 'number' || el.selectionStart === el.selectionEnd) return null;
						return { start: el.selectionStart, end: el.selectionEnd, text: el.value.slice(el.selectionStart, el.selectionEnd) };
					},
					before: (start, max) => (areaRef.current?.value ?? '').slice(Math.max(0, start - max), start),
					getDraftRevision: () => getDraftRevision(areaRef.current?.value),
					replace: (start, end, expect, text) => {
						const el = areaRef.current;
						if (!el || start < 0 || end < start || end > el.value.length || el.value.slice(start, end) !== expect) return false;
						lastAi.current = { before: el.value, after: el.value.slice(0, start) + text + el.value.slice(end), sel: { start, end } };
						el.setRangeText(text, start, end, 'end');
						changeRef.current?.(el.value);
						el.focus?.({ preventScroll: true });
						return true;
					},
					// v1.0.78: diff / merge dialog surface. setText replaces the whole draft
					// through the same setRangeText + onChange path as `replace`, recorded as
					// an undoable AI-type edit (lastAi); `base` repoints the baseline (the
					// merged draft is based on the disk version, so the next save is no 409)
					getText: () => areaRef.current?.value ?? '',
					getBase: () => baseRef?.current ?? '',
					getConflict: () => getConflict?.() === true,
					setText: (text, base) => {
						const el = areaRef.current;
						if (!el || typeof text !== 'string') return false;
						if (typeof base === 'string' && baseRef) baseRef.current = base;
						lastAi.current = { before: el.value, after: text, sel: { start: 0, end: 0 } };
						el.focus?.({ preventScroll: true });
						el.setRangeText(text, 0, el.value.length, 'start');
						changeRef.current?.(el.value);
						return true;
					},
					// a reload-from-disk is about to remount the view: mark the draft clean
					// so the editor's unmount cleanup does not stash the discarded text
					// v1.0.90: the selection bar's format buttons run in this editor
				format: (kind) => {
					const el = areaRef.current;
					if (!el) return false;
					const plan = drRunTextCommand(kind, el.value, el.selectionStart, el.selectionEnd);
					if (!plan) return false;
					drCommitArea(el, drPlanValue(el.value, plan), plan.selStart, plan.selEnd, (v) => changeRef.current?.(v));
					return true;
				},
				discard: () => { if (baseRef) baseRef.current = areaRef.current?.value ?? ''; },
				// v1.0.90: "keep my draft" — the disk version becomes the baseline; the draft itself is not touched
				rebase: (base) => { if (typeof base === 'string' && baseRef) baseRef.current = base; },
				};
				return () => { aiRef.current = null; };
			}, [aiRef, getDraftRevision]);
			useEffect(() => {
				const onKey = (e) => {
					if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === 's') {
						e.preventDefault();
						saveRef.current?.();
						return;
					}
					// v1.0.75: undo the last AI replacement with the first ⌘Z after it
					// only a ⌘Z typed IN the editor: elsewhere it is that field's own undo (review finding)
					if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'z' && lastAi.current && e.target === areaRef.current) {
						const undo = lastAi.current;
						lastAi.current = null; // one shot: the user edited since → native history owns undo
						const el = areaRef.current;
						if (el && el.value === undo.after) {
							e.preventDefault();
							el.setRangeText(undo.before, 0, el.value.length, 'end');
							changeRef.current?.(el.value);
							try { el.setSelectionRange(undo.sel.start, undo.sel.end); } catch { /* fine */ }
						}
					}
				};
				window.addEventListener('keydown', onKey);
				return () => window.removeEventListener('keydown', onKey);
			}, []);
			useEffect(() => {
				const el = areaRef.current;
				if (el) { el.focus(); const end = el.value.length; el.setSelectionRange(end, end); }
			}, []);
			const lineCount = useMemo(() => (showLines && value ? value.split('\n').length : showLines ? 1 : 0), [value, showLines]); // v1.0.129: counted only while the gutter is shown
			const numbers = useMemo(() => (lineCount ? Array.from({ length: lineCount }, (_, i) => i + 1).join('\n') : ''), [lineCount]);
			return h('div', { className: 'dr-editor-shell', style: typeof fontSize === 'number' ? { fontSize: `${fontSize}px` } : undefined }, // v1.0.90: the editor follows the reading font size
				showLines ? h('pre', { ref: linesRef, className: 'dr-editor-lines', 'aria-hidden': true }, numbers) : null, // v1.0.127: the gutter is a setting now — off by default
				h('textarea', {
					ref: areaRef, className: 'dr-editor', value, spellCheck: false, // v1.0.104: `disabled` took the focus away on every save — Chromium blurs a disabled textarea; v1.0.129: `readOnly` went too — the save writes its own snapshot (v1.0.104), so a keystroke during the save only keeps the draft dirty, where readOnly dropped it
					onCompositionStart: () => onComposition?.(true), onCompositionEnd: () => onComposition?.(false), // v1.0.104: autosave waits for an IME composition to finish
					'aria-label': label,
					// v1.0.90: a just-typed opening fence (``` or ~~~) gets its closing fence at once — only
					// when the keystroke did nothing but complete that fence, so deleting a fence stays possible
					onChange: (e) => {
						const el = e.currentTarget;
						const v = el.value;
						const caret = el.selectionStart ?? v.length;
						const fence = drFenceOpened(v, caret);
						if (fence && drFenceTyped(value, v, caret, fence)) {
							// through the browser, so ⌘Z takes the closing fence off again (setRangeText bypassed the undo stack)
							drCommitArea(el, v.slice(0, caret) + '\n\n' + fence + (v.slice(caret).trim() ? '\n' : '') + v.slice(caret), caret, caret, (val) => onChange(val)); // text after the opening fence: the closing one gets its own line
							return;
							return;
						}
						onChange(v);
					},
					// v1.0.90: editing commands shared with the WYSIWYG editor — Tab / ⇧Tab (indent, table cells),
					// inline formats, headings, links, line operations. Every edit goes through drCommitArea, so
					// the browser's own ⌘Z records it.
					onKeyDown: (e) => {
						if (e.nativeEvent?.isComposing || e.isComposing || e.keyCode === 229) return; // let IME confirm first
						const el = e.currentTarget;
						if (e.key === 'Tab' && !e.altKey && !e.metaKey && !e.ctrlKey) {
							const plan = (drInFence(el.value, el.selectionStart) ? null : drTableTabPlan(el.value, el.selectionStart, e.shiftKey, true)) ?? drIndentPlan(el.value, el.selectionStart, el.selectionEnd, e.shiftKey);
							if (!plan) { e.preventDefault(); return; } // nothing to outdent — and Tab never leaves the editor
							e.preventDefault(); // never let Tab leave the editor
							drCommitArea(el, drPlanValue(el.value, plan), plan.selStart, plan.selEnd, (v) => changeRef.current?.(v));
							wwGesture('cmd', { cmd: plan.text === '' ? 'table-tab' : 'indent', editor: 'source', shift: e.shiftKey });
							return;
						}
						if (e.key.toLowerCase() === 'e' && (e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && el.selectionStart !== el.selectionEnd) e.preventDefault(); // ⌘E with a selection belongs to the editor; inside code it is nobody's
						const cmd = drCommandKey(e, drInFence(el.value, el.selectionStart), el.selectionStart !== el.selectionEnd);
						if (!cmd) return;
						const plan = drRunTextCommand(cmd, el.value, el.selectionStart, el.selectionEnd, Number(e.key));
						if (!plan) return;
						e.preventDefault();
						drCommitArea(el, drPlanValue(el.value, plan), plan.selStart, plan.selEnd, (v) => changeRef.current?.(v));
						wwGesture('cmd', { cmd, editor: 'source' });
					},
										onKeyUp: acAfter,
										onInput: acAfter, // v1.0.102
										onClick: acAfter,
										onScroll: () => { if (linesRef.current && areaRef.current) linesRef.current.scrollTop = areaRef.current.scrollTop; },
					// image paste/drop (v1.0.35): upload to ./assets, insert the markdown
					// at the caret captured BEFORE the async round-trip
					onPaste: (e) => {
						const files = imageFilesFrom(e.clipboardData);
						// v1.0.90: a URL pasted over a selection turns the selection into a link (Obsidian 1.11)
						const pasted = files.length === 0 ? (e.clipboardData?.getData?.('text/plain') ?? '').trim() : ''; // not `el`: the image branch below declares that name
						const taUrl = e.currentTarget;
						if (pasted && DR_URL_RE.test(pasted) && taUrl.selectionStart !== taUrl.selectionEnd && !drInFence(taUrl.value, taUrl.selectionStart)) { // never inside code
							e.preventDefault();
							const plan = drLinkPlan(taUrl.value, taUrl.selectionStart, taUrl.selectionEnd, pasted);
							drCommitArea(taUrl, drPlanValue(taUrl.value, plan), plan.selStart, plan.selEnd, (v) => changeRef.current?.(v));
							wwGesture('paste', { editor: 'source', link: true });
													return;
												}
												// v1.0.95: rich text from a web page, Word or an AI chat arrives as HTML — it goes in as Markdown
												if (files.length === 0 && !drInFence(taUrl.value, taUrl.selectionStart)) {
													const md = drHtmlPaste(e.clipboardData);
													if (md !== null) {
														e.preventDefault();
														const preH = md.replace(/\n+$/u, '').includes('\n') && taUrl.value.lastIndexOf('\n', taUrl.selectionStart - 1) + 1 < taUrl.selectionStart ? '\n' : ''; // a multi-line paste: what precedes it on the line stays on its own line
																						drCommitArea(taUrl, taUrl.value.slice(0, taUrl.selectionStart) + preH + md + taUrl.value.slice(taUrl.selectionEnd), taUrl.selectionStart + preH.length + md.length, taUrl.selectionStart + preH.length + md.length, (v) => changeRef.current?.(v));
														wwGesture('paste', { editor: 'source', html: true, chars: md.length });
														return;
													}
												}
												if (files.length === 0) return;
												e.preventDefault();
												const el = e.currentTarget;
												const start = el.selectionStart ?? el.value.length;
						const end = el.selectionEnd ?? start;
						void insertImageFiles(files, dir, onFlash, t, (md) => {
							const pre = start > 0 && el.value.charAt(start - 1) !== '\n' ? '\n\n' : '';
							el.setRangeText(pre + md, start, end, 'end');
							onChange(el.value);
						}, true);
					},
					onDragOver: (e) => { e.preventDefault(); },
					onDrop: (e) => {
										const files = imageFilesFrom(e.dataTransfer);
										const docs = files.length === 0 ? dropFilesFrom(e.dataTransfer) : []; // v1.0.98: dropped documents are linked
										if (files.length === 0 && docs.length === 0) return;
										e.preventDefault();
										const el = e.currentTarget;
										const start = el.selectionStart ?? el.value.length;
										const end = el.selectionEnd ?? start;
										if (docs.length) { void insertDroppedFiles(docs, dir, onFlash, t, (md) => { el.setRangeText(md, start, end, 'end'); onChange(el.value); }); return; }
										void insertImageFiles(files, dir, onFlash, t, (md) => {
							const pre = start > 0 && el.value.charAt(start - 1) !== '\n' ? '\n\n' : '';
							el.setRangeText(pre + md, start, end, 'end');
							onChange(el.value);
						}, true);
					},
				}));
		}

		/** In-editor find: textarea has no live highlight, so matches are
		 * selected and scrolled into view instead. */
		function useEditorSearch(text, apply) {
			const areaRef = useRef(null);
			const [count, setCount] = useState(0);
			const [index, setIndex] = useState(-1);
			const indexRef = useRef(-1);
			const positionsRef = useRef([]);
			const needleRef = useRef('');
			const matchCaseRef = useRef(false);
			const textRef = useRef(text);
			const applyRef = useRef(apply); // v1.0.90: writes a replacement into the editor and selects a range
			applyRef.current = apply;
			// v1.0.90: positions already computed for the text that is arriving (a replace just made it)
			const nextRef = useRef(null);
			if (textRef.current !== text) { // draft edited after a search: offsets are stale
				textRef.current = text;
				const next = nextRef.current;
				nextRef.current = null;
				if (next && next.text === text) { positionsRef.current = next.positions; needleRef.current = next.needle; indexRef.current = next.index; }
				else { positionsRef.current = []; needleRef.current = ''; indexRef.current = -1; }
				if (count !== positionsRef.current.length || index !== indexRef.current) { setCount(positionsRef.current.length); setIndex(indexRef.current); }
			}
			const measureTop = (el, at) => measureTextareaTop(el, text, at);
			const focusMatch = (i) => {
				const el = areaRef.current;
				const positions = positionsRef.current;
				if (!el || !positions.length) return;
				const total = positions.length;
				const normalized = ((i % total) + total) % total;
				const at = positions[normalized];
				const len = needleRef.current.length;
				el.focus();
				el.setSelectionRange(at, at + len);
				const measured = measureTop(el, at);
				if (measured !== null) el.scrollTop = Math.max(0, Math.round(measured - el.clientHeight / 2));
				else {
					const line = (text.slice(0, at).match(/\n/g) ?? []).length;
					const style = getComputedStyle(el);
					const lineH = parseFloat(style.lineHeight) || 22;
					el.scrollTop = Math.max(0, Math.round(line * lineH - el.clientHeight / 2));
				}
				indexRef.current = normalized;
				setIndex(normalized);
			};
			const run = (query, dir, matchCase = false) => {
				const needle = query.trim();
				matchCaseRef.current = matchCase === true;
				if (!needle || !text) { positionsRef.current = []; setCount(0); setIndex(-1); indexRef.current = -1; return; }
				// v1.0.90: matches are found on the ORIGINAL text — a case-insensitive search on a
				// lowercased copy misplaces offsets (some characters change length when lowercased)
				const positions = drFindAll(text, needle, matchCaseRef.current);
				positionsRef.current = positions;
				needleRef.current = needle;
				setCount(positions.length);
				focusMatch(dir < 0 ? positions.length - 1 : 0);
			};
			const navigate = (dir) => focusMatch((indexRef.current < 0 ? 0 : indexRef.current + dir));
			/** v1.0.90: replace the current match (`all`: every match), then go on to the next one. */
			const replace = (repl, all = false) => {
				const positions = positionsRef.current;
				const at = all ? null : positions[indexRef.current];
				if (at === undefined || !text) return 0;
				const out = String(repl ?? '');
				const plan = drReplacePlan(text, needleRef.current, out, matchCaseRef.current, at);
				if (!plan) return 0;
				const after = all ? 0 : plan.at + out.length;
				const found = drFindAll(plan.text, needleRef.current, matchCaseRef.current);
				let k = found.findIndex((p) => p >= after);
				if (k < 0) k = found.length ? 0 : -1;
				nextRef.current = { text: plan.text, positions: found, needle: needleRef.current, index: k };
				const sel = all ? plan.lastEnd : (k >= 0 ? found[k] : Math.min(plan.text.length, after)); // replace-all: the caret stays where the last replacement ended (it used to jump to the document start)
				positionsRef.current = found;
				indexRef.current = k;
				setCount(found.length);
				setIndex(k);
				applyRef.current?.(plan.text, sel, all ? sel : (k >= 0 ? sel + needleRef.current.length : sel), true); // true: leave the focus where it is (the replace field)
				return plan.count;
			};
			return { areaRef, count, index, run, navigate, replace };
		}
		/** Offset-based variant of useEditorSearch for the WYSIWYG editor: the
		 * match is surfaced through focusAt(at, len) (the pane activates the
		 * owning block and selects inside its textarea). */
		function useOffsetSearch(text, focusAt, apply) {
			const [count, setCount] = useState(0);
			const [index, setIndex] = useState(-1);
			const indexRef = useRef(-1);
			const positionsRef = useRef([]);
			const needleRef = useRef('');
			const matchCaseRef = useRef(false);
			const textRef = useRef(text);
			const focusRef = useRef(focusAt);
			focusRef.current = focusAt;
			const applyRef = useRef(apply); // v1.0.90: writes a replacement into the draft and selects a range
			applyRef.current = apply;
			// v1.0.90: positions already computed for the text that is arriving (a replace just made it)
			const nextRef = useRef(null);
			if (textRef.current !== text) { // draft edited after a search: offsets are stale
				textRef.current = text;
				const next = nextRef.current;
				nextRef.current = null;
				if (next && next.text === text) { positionsRef.current = next.positions; needleRef.current = next.needle; indexRef.current = next.index; }
				else { positionsRef.current = []; needleRef.current = ''; indexRef.current = -1; }
				if (count !== positionsRef.current.length || index !== indexRef.current) { setCount(positionsRef.current.length); setIndex(indexRef.current); }
			}
			const focusMatch = (i) => {
				const positions = positionsRef.current;
				if (!positions.length) return;
				const total = positions.length;
				const normalized = ((i % total) + total) % total;
				const at = positions[normalized];
				focusRef.current?.(at, needleRef.current.length);
				indexRef.current = normalized;
				setIndex(normalized);
			};
			const run = (query, dir, matchCase = false) => {
				const needle = query.trim();
				matchCaseRef.current = matchCase === true;
				if (!needle || !text) { positionsRef.current = []; setCount(0); setIndex(-1); indexRef.current = -1; return; }
				const positions = drFindAll(text, needle, matchCaseRef.current); // v1.0.90: found on the original text
				positionsRef.current = positions;
				needleRef.current = needle;
				setCount(positions.length);
				focusMatch(dir < 0 ? positions.length - 1 : 0);
			};
			const navigate = (dir) => focusMatch((indexRef.current < 0 ? 0 : indexRef.current + dir));
			/** v1.0.90: replace the current match (`all`: every match), then go on to the next one. */
			const replace = (repl, all = false) => {
				const positions = positionsRef.current;
				const at = all ? null : positions[indexRef.current];
				if (at === undefined || !text) return 0;
				const out = String(repl ?? '');
				const plan = drReplacePlan(text, needleRef.current, out, matchCaseRef.current, at);
				if (!plan) return 0;
				const after = all ? 0 : plan.at + out.length;
				const found = drFindAll(plan.text, needleRef.current, matchCaseRef.current);
				let k = found.findIndex((p) => p >= after);
				if (k < 0) k = found.length ? 0 : -1;
				nextRef.current = { text: plan.text, positions: found, needle: needleRef.current, index: k };
				const sel = all ? plan.lastEnd : (k >= 0 ? found[k] : Math.min(plan.text.length, after)); // replace-all: the caret stays where the last replacement ended (it used to jump to the document start)
				positionsRef.current = found;
				indexRef.current = k;
				setCount(found.length);
				setIndex(k);
				applyRef.current?.(plan.text, sel, all ? sel : (k >= 0 ? sel + needleRef.current.length : sel), true); // true: leave the focus where it is (the replace field)
				return plan.count;
			};
			return { count, index, run, navigate, replace };
		}

		// ---------- WYSIWYG markdown editor (route A: block hybrid) ----------
		// Typora-style single column: every block except the one being edited is
		// rendered HTML from the same markdown-it pipeline as the preview; the
		// active block is a real <textarea> (IME-safe). The draft remains one
		// plain markdown string — edits splice only their own segment, so the
		// rest of the document is byte-for-byte untouched on save.
		const WW_MAX_SIZE = 512 * 1024;
		const WW_UNDO_MAX_STEPS = 100;
		const WW_UNDO_MAX_CHARS = 8 * 1024 * 1024; // snapshots are whole-document strings: cap the memory they may occupy
		const escapeHtmlText = (s) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

		// ---------- image insert (v1.0.35, storage plan A: ./assets) ----------
		const IMAGE_EXT_OK = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp']);
		/** Image files from a paste/drop DataTransfer (duck-typed for tests). */
		/** v1.0.98: a dropped document goes into the note's assets/ and is linked from the caret (Obsidian).
			 * The list matches the Host's: no html / svg / js / zip — a page of the notes folder must never be
			 * able to run something when the reader opens it. */
			const DR_DROP_FILE_EXT = new Set(['pdf', 'docx', 'xlsx', 'pptx', 'doc', 'xls', 'ppt', 'txt', 'md', 'markdown', 'csv', 'tsv', 'json', 'yaml', 'yml', 'toml', 'ini', 'xml', 'epub']);
			function dropFilesFrom(transfer) {
				if (!transfer?.files) return [];
				const out = [];
				for (const f of Array.isArray(transfer.files) ? transfer.files : [...transfer.files]) {
					if (!f || typeof f.arrayBuffer !== 'function') continue;
					const ext = (/\.([a-z0-9]+)$/i.exec(f.name ?? '')?.[1] ?? '').toLowerCase();
					if (DR_DROP_FILE_EXT.has(ext)) out.push(f);
				}
				return out;
			}
			/** Upload one dropped document; → the markdown link to it, or null. A file of that name already in
			 * assets/ is linked as it is (the Host never overwrites) and said in the status line. */
			async function uploadFileRef(dir, file, onFlash, t) {
				if (file.size > 10 * 1024 * 1024) { onFlash?.(t('panel.dropTooLarge')); return null; }
				try {
					const bytes = new Uint8Array(await file.arrayBuffer());
					let bin = '';
					for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
					const res = await fetch(UPLOAD_URL, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ dir, name: file.name, data: btoa(bin), kind: 'file' }) });
					const data = await res.json().catch(() => ({}));
					if (!res.ok && res.status !== 409) throw new Error(data.error || `${res.status}`);
					const base = String(data.path ?? '').split('/').pop();
					if (!base) throw new Error('upload returned no path');
					if (res.status === 409) onFlash?.(t('panel.dropExists'));
					try { window.dispatchEvent(new CustomEvent('dsh-doc-reader:fs-change', { detail: { dir } })); } catch { /* window optional */ } // the notes sidebar shows the new assets/ entry
					const stem = (file.name ?? '').replace(/\.[^.]+$/, '').replace(/[[\]]/g, '').trim() || 'file';
					return `[${stem}](assets/${encodeURIComponent(base).replace(/[()']/g, (c) => '%' + c.charCodeAt(0).toString(16))})`; // CommonMark-safe destination
				} catch (e) {
					onFlash?.(`${t('panel.dropFailed')}: ${e.message}`);
					return null;
				}
			}
			async function insertDroppedFiles(files, dir, onFlash, t, insert) {
				const parts = [];
				for (const f of files) {
					const ref = await uploadFileRef(dir, f, onFlash, t);
					if (ref) parts.push(ref);
				}
				if (parts.length) insert(parts.join(' '));
			}
			function imageFilesFrom(transfer) {
			if (!transfer) return [];
			const out = [];
			if (Array.isArray(transfer.items)) {
				for (const it of transfer.items) {
					if (it?.kind === 'file' && typeof it.type === 'string' && it.type.startsWith('image/')) {
						const f = it.getAsFile?.();
						if (f) out.push(f);
					}
				}
			}
			if (out.length === 0 && Array.from(transfer.files ?? []).length > 0) {
				for (const f of Array.from(transfer.files)) if (typeof f?.type === 'string' && f.type.startsWith('image/')) out.push(f);
			}
			return out;
		}
		/** Client-side webp compression (v1.0.35, replaces the retired sips
		 *  path: the webview's Chromium canvas ENCODES webp, Apple's ImageIO
		 *  cannot — verified on this machine). decode → draw → toBlob
		 *  ('image/webp', q0.8); kept only when it saves >10%. webp preserves
		 *  alpha, so no channel check is needed. Animated gif and API-less
		 *  environments keep the original bytes. */
		async function compressImageToWebp(file, ext) {
			if (!['png', 'jpg', 'jpeg', 'bmp'].includes(ext)) return null;
			if (file.size <= 256 * 1024) return null;
			if (typeof createImageBitmap !== 'function' || typeof document?.createElement !== 'function') return null;
			try {
				const bmp = await createImageBitmap(file);
				const canvas = document.createElement('canvas');
				canvas.width = bmp.width;
				canvas.height = bmp.height;
				if (!canvas.width || !canvas.height) { bmp.close?.(); return null; }
				const ctx = canvas.getContext('2d');
				if (!ctx) { bmp.close?.(); return null; }
				ctx.drawImage(bmp, 0, 0);
				bmp.close?.();
				const blob = await new Promise((resolve) => { try { canvas.toBlob((b) => resolve(b), 'image/webp', 0.8); } catch { resolve(null); } });
				if (!blob || blob.type !== 'image/webp' || blob.size === 0 || blob.size >= file.size * 0.9) return null;
				return blob;
			} catch { return null; }
		}

		/** Upload one image file into the note folder's assets/ dir; resolves the
		 *  markdown-ready RELATIVE reference, or null after flashing an error. */
		async function uploadImageRef(dir, file, onFlash, t) {
			const ext = (/\.([a-z0-9]+)$/i.exec(file.name ?? '')?.[1] ?? '').toLowerCase() || (String(file.type ?? '').split('/')[1] ?? '').toLowerCase();
			if (!IMAGE_EXT_OK.has(ext)) { onFlash?.(t('panel.imgUnsupported')); return null; }
			if (file.size > 10 * 1024 * 1024) { onFlash?.(t('panel.imgTooLarge')); return null; }
			try {
				let bytes = new Uint8Array(await file.arrayBuffer());
				let name = file.name || `image.${ext}`;
				const webp = await compressImageToWebp(file, ext);
				if (webp) {
					bytes = new Uint8Array(await webp.arrayBuffer());
					name = `${name.replace(/\.[^.]+$/, '')}.webp`;
				}
				let bin = '';
				for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
				const res = await fetch(UPLOAD_URL, {
					method: 'POST', headers: { 'content-type': 'application/json' },
					body: JSON.stringify({ dir, name, data: btoa(bin) }),
				});
				const data = await res.json().catch(() => ({}));
				if (!res.ok) throw new Error(data.error || `${res.status}`);
				const base = String(data.path ?? '').split('/').pop();
				if (!base) throw new Error('upload returned no path');
				// tell the notes sidebar to refresh: a new assets/ folder (or a
				// new image inside an expanded one) must show up immediately
				try { window.dispatchEvent(new CustomEvent('dsh-doc-reader:fs-change', { detail: { dir } })); } catch { /* window optional */ }
				const alt = (file.name ?? '').replace(/\.[^.]+$/, '').trim();
				return `![${alt}](assets/${base})`;
			} catch (e) {
				onFlash?.(`${t('panel.imgFailed')}: ${e.message}`);
				return null;
			}
		}
		/** Upload every file, then hand the joined markdown to `insert`.
		 *  `separate` (paragraph contexts): blank lines around the images so each
		 *  renders as its own block the moment the caret leaves; list/quote units
		 *  keep single newlines so the image stays inside the item. */
		async function insertImageFiles(files, dir, onFlash, t, insert, separate = false) {
			const parts = [];
			for (const f of files) {
				const ref = await uploadImageRef(dir, f, onFlash, t);
				if (ref) parts.push(ref);
			}
			if (parts.length === 0) return;
			if (separate) insert(parts.join('\n\n') + '\n\n');
			else insert(parts.join('\n') + '\n');
		}

		let wwCanvasCtx = null;
		// ---------- multi-level list intelligence (ported from the sibling
		// 对话框格式优化插件/composer-lists v1.2.4 pure helpers; adapted to the
		// WW textarea: plans are applied with setRangeText instead of the
		// composer's contenteditable insertText plumbing) ----------
		const WW_LIST_UNIT = 4; // indent spaces per nesting level (CommonMark-safe)
		// reader divergence #2 from composer-lists: GENERATED markers must stay valid
		// CommonMark - markdown-it only parses -/*/+/digits, so the fancy per-level
		// symbols (a. α. জ •) are still PARSED when hand-written but never emitted
		const WW_LIST_ORDERED = ['arabic', 'arabic', 'arabic', 'arabic', 'arabic', 'arabic'];
		const WW_LIST_BULLETS = ['-', '*', '+', '-', '*', '+'];
		// user-configurable per-level marker styles (settings panel); ordered only
		// offers the two CommonMark-valid digit suffixes. Assigned from props each
		// WysiwygPane render - a single pane instance exists at a time.
		const WW_CFG = { bullets: [...WW_LIST_BULLETS], ordered: ['.', '.', '.', '.', '.', '.'] };
		const WW_LIST_LEVELS = WW_LIST_ORDERED.length;
		const GREEK_LETTERS = 'αβγδεζηθικλμνξοπρστυφχψω'.split('');
		const CIRCLED_NUMBERS = (() => {
			const chars = [];
			for (let u = 0x2460; u <= 0x2473; u += 1) chars.push(String.fromCodePoint(u));
			for (let u = 0x3251; u <= 0x325F; u += 1) chars.push(String.fromCodePoint(u));
			for (let u = 0x32B1; u <= 0x32BF; u += 1) chars.push(String.fromCodePoint(u));
			return chars;
		})();
		const WW_LIST_RE = new RegExp(
			'^(\\s*)(?:'
			+ '(\\d+)([.)])'
			+ '|\\((\\d+)\\)'
			+ '|([\\u2460-\\u2473\\u3251-\\u325F\\u32B1-\\u32BF])'
			+ '|([a-zA-Z])([.)])'
			+ '|([\\u03B1\\u03B2\\u03B3\\u03B4\\u03B5\\u03B6\\u03B7\\u03B8\\u03B9\\u03BA\\u03BB\\u03BC\\u03BD\\u03BE\\u03BF\\u03C0\\u03C1\\u03C2\\u03C3\\u03C4\\u03C5\\u03C6\\u03C7\\u03C8\\u03C9])([.)])'
			+ '|([-*+\u2022\u25CB\u25AA\u2013])'
			+ ')(?:[ \\t]|$)',
		);
		/** n (1-based) as one ordered marker core of the given style. */
		function wwOrderedCore(style, n, suffix = '.') {
			if (n < 1 || !Number.isInteger(n)) return `${n}${suffix}`;
			if (style === 'paren') return `(${n})`;
			if (style === 'circle') { const c = CIRCLED_NUMBERS[n - 1]; return c !== undefined ? c : `${n}.`; }
			if (style === 'greek') { const c = GREEK_LETTERS[n - 1]; return c !== undefined ? `${c}.` : `${n}.`; }
			if (style === 'letter') {
				let v = n, s = '';
				while (v > 0) { const r = (v - 1) % 26; s = String.fromCharCode(97 + r) + s; v = Math.floor((v - 1) / 26); }
				return `${s}.`;
			}
			return `${n}${suffix}`;
		}
		/** Parse one line as a list item (any marker style), or null. */
		function wwParseItem(line) {
			const m = WW_LIST_RE.exec(line);
			if (m === null) return null;
			const indent = m[1] ?? '';
			let ordered = false, num = null, style = 'arabic', suffix = '.', bullet = '-', coreLen = 0;
			if (m[2] !== undefined) { ordered = true; num = Math.min(Number(m[2]), 9999); suffix = m[3]; coreLen = indent.length + m[2].length + 1; }
			else if (m[4] !== undefined) { ordered = true; num = Math.min(Number(m[4]), 9999); style = 'paren'; coreLen = indent.length + m[4].length + 2; }
			else if (m[5] !== undefined) { ordered = true; num = CIRCLED_NUMBERS.indexOf(m[5]) + 1; style = 'circle'; coreLen = indent.length + 1; }
			else if (m[6] !== undefined) { ordered = true; num = m[6].toLowerCase().charCodeAt(0) - 96; style = 'letter'; coreLen = indent.length + 2; }
			else if (m[8] !== undefined) { ordered = true; num = GREEK_LETTERS.indexOf(m[8]) + 1; style = 'greek'; coreLen = indent.length + 2; }
			else { bullet = m[10]; coreLen = indent.length + 1; }
			const rest = line.slice(coreLen);
			return { indent, indentLen: indent.length, ordered, num, style, suffix, bullet, coreLen, rest, emptyItem: rest.trim() === '' };
		}
		function wwLineBounds(text, offset) {
			const at = Math.max(0, Math.min(offset, text.length));
			const start = text.lastIndexOf('\n', at - 1) + 1;
			let end = text.indexOf('\n', at);
			if (end < 0) end = text.length;
			return { start, end };
		}
		function wwLineRange(text, a, b) {
			const lines = text.split('\n');
			let start = 0;
			for (let k = 0; k < a && k < lines.length; k++) start += lines[k].length + 1;
			let end = start;
			for (let k = a; k <= b && k < lines.length; k++) end += lines[k].length + (k < b ? 1 : 0);
			return { start, end };
		}
		/** Rewrite a line's marker, keeping indent and content. */
		function wwWithMarker(line, marker) {
			const it = wwParseItem(line);
			const indent = it !== null ? it.indent : (line.match(/^[ 	]*/) ?? [''])[0];
			const content = it !== null ? it.rest.replace(/^[ 	]/, '') : line.slice(indent.length);
			return indent + marker + ' ' + content;
		}

		/** Strip one marker (and its spacing space) from an item line. */
		function wwStripMarker(line) {
			const it = wwParseItem(line);
			if (it === null) return line;
			return it.indent + it.rest.replace(/^[ 	]/, '');
		}

		function wwMarkerEnd(line) {
			const it = wwParseItem(line);
			if (it === null) return (line.match(/^[ \t]*/) ?? [''])[0].length;
			const spacing = line.charAt(it.coreLen) === ' ' || line.charAt(it.coreLen) === '\t' ? 1 : 0;
			return it.coreLen + spacing;
		}

		/** v1.0.72: idle html of ONE source line of the ACTIVE multi-line item (the rows the
		 * caret is not on). Rendered as INLINE markdown only — bold, links, code, images: the
		 * line is a soft line of the item's paragraph, so block constructs it would form on
		 * its own (a list, a table row, a heading) must not appear; a line that does not parse
		 * as one plain paragraph is shown as text. */
		function wwLineHtml(md, body, env, escape) {
			const text = wwTextLine(body);
			try {
				const tokens = md && typeof md.parse === 'function' ? md.parse(text, { ...env, docStart: false }) : null;
				const inl = Array.isArray(tokens) && tokens.length === 3 && tokens[0].type === 'paragraph_open' && tokens[1].type === 'inline' && tokens[2].type === 'paragraph_close' ? tokens[1] : null;
				if (inl && Array.isArray(inl.children) && md.renderer && typeof md.renderer.renderInline === 'function') return md.renderer.renderInline(inl.children, md.options, env);
			} catch { /* fall through to text */ }
			return escape(text);
		}
		/** v1.0.72: one line of text for rendering AS TEXT (the idle html of a source line
		 * inside the active multi-line item): a leading list marker is escaped whatever its
		 * number or content, so "1." / "2. x" stay paragraph text and never a mini-list. */
		function wwTextLine(t) {
			if (!wwMarkerCandidate(t)) return t;
			return t.replace(/^([ \t]*)([-*+])/, '$1\\$2').replace(/^([ \t]*\d{1,9})([.)])/, '$1\\$2');
		}
		/** v1.0.72: the non-content prefix of ONE source line of an item unit —
		 * the marker with its spacing space on the item's first line, the leading
		 * whitespace on a continuation line. The line editor never shows it. */
		function wwLinePrefix(line, k) {
			if (k > 0) return (line.match(/^[ \t]*/) ?? [''])[0].length;
			return wwMarkerEnd(line);
		}
		/** v1.0.72: character offset of line k inside a unit's own text. */
		function wwLineStart(lines, k) {
			let off = 0;
			for (let i = 0; i < k && i < lines.length; i++) off += lines[i].length + 1;
			return off;
		}
		/** v1.0.72: the line holding a unit-relative caret offset. A caret counts
		 * to the line whose [start, next start) contains it, so the END of a line
		 * still belongs to that line and not to the one below. */
		function wwLineAt(lines, rel) {
			if (typeof rel !== 'number') return lines.length - 1;
			let k = 0;
			for (let i = 1; i < lines.length; i++) { if (wwLineStart(lines, i) > rel) break; k = i; }
			return k;
		}
		/** v1.0.72: Tab / Shift+Tab on a marker-looking CONTINUATION line of an item (a nested
		 * marker markdown keeps as paragraph text — e.g. the empty "1." Tab produced under a
		 * content item): the re-indented line, `undefined` when the line is not a marker line,
		 * `null` when the move is invalid. Same nesting-window rules as the whole-item editor's
		 * 'item-line' branch, walked over the item's lines ABOVE the caret's (`prevLines`). */
		function wwTabContLine(lineC, prevLines, shift) {
			const itC = wwParseItem(lineC);
			if (itC === null) return undefined;
			if (shift) return itC.indentLen <= 0 ? null : lineC.slice(Math.min(WW_LIST_UNIT, itC.indentLen));
			let nestMax = -1;
			let parentMax = itC.indentLen;
			for (let q = prevLines.length - 1; q >= 0 && q >= prevLines.length - 60; q -= 1) {
				const lnC = prevLines[q];
				const pit = wwParseItem(lnC);
				if (pit !== null) {
					const meC = wwMarkerEnd(lnC);
					if (nestMax < 0) nestMax = meC + 3;
					if (meC <= itC.indentLen) { parentMax = meC + 3; break; }
				}
			}
			const wantC = itC.indentLen + WW_LIST_UNIT;
			const nextC = Math.min(wantC, nestMax < 0 ? itC.indentLen : nestMax);
			if (nextC <= Math.max(itC.indentLen, parentMax)) return null;
			return ' '.repeat(nextC - itC.indentLen) + lineC;
		}
		/** v1.0.72: the separator two lines get when their line break is deleted (Backspace
		 * at a continuation line's start / Delete at the line end above it). None for an
		 * ordinary word split — Enter then Backspace must restore the word. One space when
		 * the lower line was indented (its indent is not shown; the lines read as separate
		 * words when rendered) or begins with a list marker as text: "8" + "7. x" glued into
		 * "87. x" (fuzz hit), "8" + "1." into "81.". */
		function wwJoinSep(left, right, prefixLen) {
			if (right === '' || /\s$/.test(left)) return '';
			return prefixLen > 0 || /^ {0,3}(?:[-*+]|\d{1,9}[.)])(?:[ \t]|$)/.test(right) ? ' ' : '';
		}
		const EMPTY_LINES = []; // shared "no enclosing item" argument of the list tree renderer
		/** v1.0.73: the line-height of an item editor as a number of px, or NaN when the
		 * browser does not resolve it to pixels ("normal") or lacks layout (jsdom). */
		function wwItemLineHeight(el) {
			try { return parseFloat(getComputedStyle(el).lineHeight); } catch { return NaN; }
		}
		/** v1.0.72: the [data-ww-line] row of an item's element `el` under a point, or null.
		 * Items are one row per source line (WWListGroup / WWItemLines); hit-testing names the
		 * row directly, no geometry. `evTarget` is the event target where hit-testing is
		 * unavailable (jsdom). */
		function wwRowAtPoint(el, seg, point, evTarget) {
			if (!el || seg?.unit !== 'item' || typeof el.querySelector !== 'function') return null;
			const inside = (node) => { const row = node?.closest?.('[data-ww-line]'); return row && el.contains(row) ? row : null; };
			const fromEvent = evTarget ? inside(evTarget.nodeType === 1 ? evTarget : evTarget.parentElement) : null;
			if (fromEvent) return fromEvent;
			if (!point || typeof point.x !== 'number') return null;
			try {
				const doc = el.ownerDocument;
				if (typeof doc.elementFromPoint !== 'function') return null;
				return inside(doc.elementFromPoint(point.x, point.y));
			} catch { return null; }
		}

		/** v1.0.54: WYSIWYG diagnostics are opt-in. The v1.0.52/53 probes stayed
		 * at info level and spammed the console on every activation; conversely
		 * plain console.debug is filtered out under Default levels in the
		 * Desktop webview, which ate the diagnostics when they were needed. One
		 * switch serves both: silent unless localStorage 'dr-ww-diag'='1', and
		 * when enabled emit via console.log so every environment shows them. */
		function wwDiag(...args) {
			try { if (wwDiagEnabled()) console.log(...args); } catch { /* storage off */ }
		}
		let wwDiagFlag;
		/** One localStorage probe, cached — the geo dump consults it per item
		 * activation and must not touch storage (or run at all) when off. */
		function wwDiagEnabled() {
			if (wwDiagFlag === undefined) {
				try { wwDiagFlag = localStorage.getItem('dr-ww-diag') === '1'; } catch { wwDiagFlag = false; }
			}
			return wwDiagFlag;
		}
		/** v1.0.59: gesture-trail logs — Enter/split, activation hops, line
			* deletions. Always visible like `activate`/`caret:hit` (they fire once
			* per discrete gesture, never per keystroke); every refusal states its
			* reason, so "Enter/hop/delete did nothing" reports arrive with the
			* decision trail attached. */
		function wwGesture(tag, data) {
			try { console.log(`[doc-reader] ${tag}`, JSON.stringify(data)); } catch { /* logging must never throw */ }
		}
		/** Rewrite markers of every list run in lines[i..j]: ordered numbers
		 * sequential per indent level in that level's style, resetting when the
		 * list returns to a shallower level; with `force` single-item runs
		 * normalize too and bullets follow each level's symbol. */
		function wwRenumberLines(lines, i, j, force) {
			const items = lines.map(wwParseItem);
			const out = lines.slice();
			let k = i;
			while (k <= j) {
				if (items[k] === null) { k += 1; continue; }
				let e = k;
				// v1.0.58: ONE blank line between two items is still ONE list in
				// markdown (a loose list — the rendered <ol> keeps counting), so
				// the renumber run bridges it; two consecutive blanks end the
				// list and break the run. composer-lists breaks runs at every
				// blank: its plain-text medium has no loose lists, and its exit
				// path restarts the tail block at 1 — the reader instead keeps
				// the loose list counting (source numbers must track the CSS
				// numbering the renderer actually draws).
				while (e + 1 <= j) {
					if (items[e + 1] !== null) { e += 1; continue; }
					// a NON-BLANK, non-structural line after an item is a lazy continuation
					// — the list keeps running through it ("1. a / b / 3. c" is ONE list;
					// structural lines end the item and break the run)
					if (items[e + 1] === null && (lines[e + 1] ?? '').trim() !== '' && !WW_STRUCTURAL_RE.test(lines[e + 1])) { e += 1; continue; }
					if ((lines[e + 1] ?? '').trim() === '' && e + 2 <= j && items[e + 2] !== null) { e += 2; continue; }
					break;
				}
				if (e > k || force) {
					const counters = new Map();
					const stack = [];
					for (let m = k; m <= e; m++) {
						const it = items[m];
						if (it === null) continue; // a bridged blank: no marker, no counter
						while (stack.length > 0 && stack[stack.length - 1] > it.indentLen) counters.delete(stack.pop());
						if (stack.length === 0 || stack[stack.length - 1] < it.indentLen) stack.push(it.indentLen);
						const level = Math.min(WW_LIST_LEVELS - 1, Math.max(0, Math.floor(it.indentLen / Math.max(2, WW_LIST_UNIT))));
						if (it.ordered) {
							const next = (counters.get(it.indentLen) ?? 0) + 1;
							counters.set(it.indentLen, next);
							// reader divergence from composer-lists: AUTOMATIC renumbering only
							// touches markers already in this level's configured style (a hand-written
							// a./জ list keeps its own); explicit gestures (force: Tab/toggle)
							// still convert to the target level's configured style
							if (force || (it.style === WW_LIST_ORDERED[level] && it.suffix === WW_CFG.ordered[level])) {
								const core = wwOrderedCore(WW_LIST_ORDERED[level], next, WW_CFG.ordered[level]);
								if (core !== lines[m].slice(it.indentLen, it.coreLen)) out[m] = it.indent + core + ' ' + it.rest.replace(/^[ \t]/, '');
							}
						} else if (force && WW_CFG.bullets[level] !== it.bullet) {
							out[m] = it.indent + WW_CFG.bullets[level] + ' ' + it.rest.replace(/^[ \t]/, '');
						}
					}
				}
				k = e + 1;
			}
			return out;
		}
	/** v1.0.62: the valid Tab-deepening window for the item line starting at
	 * `start` (indent `cur`), walked back over the preceding source lines:
	 * nestMax = the nearest preceding item line's content column + 3 (the
	 * deepest indent that still parses as an item — markdown nests a child
	 * only within that window); parentMax = the same for the nearest preceding
	 * item whose window CONTAINS the current indent. */
	function wwTabWindow(text, start, cur, empty = false) {
		// v1.0.71: the search for a parent stays inside the item's own BLOCK. The walk
		// used to continue up through headings, paragraphs and OTHER lists and could
		// adopt the last item of an unrelated earlier list as the "parent": Tab on the
		// first item below a heading indented it by 4 — an indented code block /
		// paragraph — and the item left its list, the rest renumbering from 1
		// (reproduced: "7. old⏎8. older⏎⏎## Head⏎⏎1. first⏎2. second", Tab on
		// "1. first"; review note from the performance line).
		let floor = 0;
		const blocks = splitMdBlocks(text);
		for (let b = 0; b < blocks.length; b++) {
			if (blocks[b].end <= start) continue;
			if (blocks[b].start <= start) floor = blocks[b].start;
			break;
		}
		// v1.0.116 (a reader's log): an EMPTY item (marker only) may nest only where markdown keeps it a
		// list item — right under its parent's TEXT line the indented "    * " is not one: an empty item
		// cannot interrupt the open paragraph, so it becomes the parent's text (probe: "- 8⏎    * "
		// renders "<li>8*</li>"). Tab on the empty item Enter had just made used to write exactly that,
		// and the row showed its marker as raw text. Valid: after a blank line, after a marker-only line,
		// after an item of the target level or deeper (that list is open). Reported as emptyNest.
		let emptyNest = false;
		if (empty && start > 0) {
			const pls = text.lastIndexOf('\n', start - 2) + 1;
			const pline = pls >= floor && pls < start ? text.slice(pls, start - 1) : '';
			if (pline.trim() !== '') {
				const pit = wwParseItem(pline);
				emptyNest = pit === null || (pit.indentLen < cur + WW_LIST_UNIT && !pit.emptyItem);
			}
		}
		let nestMax = -1;
		let parentMax = cur;
		let off = start;
		let blankSeen = false; // v1.0.71: a blank line crossed before the nearest preceding item
		for (let guard = 0; guard < 200 && off > floor; guard += 1) {
			const ls = text.lastIndexOf('\n', off - 2) + 1;
			if (ls < floor) break; // reached the first line of the block: no parent inside it
			const line = text.slice(ls, off - 1);
			if (line.length > 0) {
				const it = wwParseItem(line);
				if (it !== null) {
					const me = wwMarkerEnd(line);
					// v1.0.71: an EMPTY item cannot take a child across a blank line —
					// CommonMark ends the list there and the indented line becomes a
					// paragraph or an indented CODE BLOCK (probe: "1. a⏎2. ⏎⏎3. c", Tab
					// on "3. c" → the list lost the item: 3 items → 2). The window walk
					// had no such rule, so the clamp let it through: report no valid parent.
					if (nestMax < 0 && blankSeen && it.emptyItem) return { nestMax: cur, parentMax: cur, emptyNest };
					if (nestMax < 0) nestMax = me + 3;
					if (me <= cur) { parentMax = me + 3; break; }
				}
			} else blankSeen = true;
			off = ls;
		}
		return { nestMax: nestMax < 0 ? cur : nestMax, parentMax, emptyNest };
	}

	/** v1.0.71: which lines start a REAL list item, and which items share one
	 * <ol>/<ul> — read from markdown-it's own token stream (the same parser that
	 * decides what the renderer numbers). Returns a sparse array: plan[line] =
	 * { id, ordered } for a list item's first line, else undefined; null when no
	 * parser is available yet.
	 *
	 * Why tokens: the line-based scan below cannot tell a list item from a
	 * "3." line INSIDE fenced / indented code or from a marker that CommonMark
	 * keeps as paragraph text, and it guessed the "same list" rule wrong (two
	 * blank lines do NOT end a list; an indented fence belongs to its item).
	 * Adversarial review 2026-11-23: one Enter in an unrelated list rewrote
	 * "3. third / 4. fourth / 5. fifth" inside a ``` block to "1./2./3.", and
	 * the same for indented and tab-indented code and for code fenced inside a
	 * list item — saved-file corruption of content the user never touched. */
	function wwListPlan(text) {
		const md = typeof mdInstance !== 'undefined' ? mdInstance : null;
		if (!md || typeof md.parse !== 'function') return null;
		let tokens = null;
		try { tokens = md.parse(text, { docStart: false }); } catch { tokens = null; } // v1.0.90: never front matter here — token line numbers index THIS text
		if (!tokens) return null;
		const plan = [];
		const stack = [];
		let nextId = 1;
		for (const t of tokens) {
			if (t.type === 'bullet_list_open' || t.type === 'ordered_list_open') stack.push({ id: nextId++, ordered: t.type === 'ordered_list_open', start: t.type === 'ordered_list_open' ? (Number(t.attrGet('start') ?? 1) || 1) : 1 }); // v1.0.129: the list's own first number — "3. 三 / 4. 四" is a list that starts at 3, as markdown renders it
			else if (t.type === 'bullet_list_close' || t.type === 'ordered_list_close') stack.pop();
			else if (t.type === 'list_item_open') {
				const line = Array.isArray(t.map) ? t.map[0] : -1;
				if (line >= 0 && stack.length > 0) plan[line] = stack[stack.length - 1];
			}
		}
		return plan;
	}

	/** Token-driven renumbering: the n-th item of an <ol> element gets number n
	 * (nested lists are their own elements, so they start at 1). The style rule
	 * of the line scan is kept — only markers already in the level's configured
	 * style are rewritten; bullets are never touched automatically. */
	function wwRenumberByPlan(lines, plan) {
		const out = lines.slice();
		const pos = new Map();
		for (let m = 0; m < lines.length; m++) {
			const p = plan[m];
			if (!p || !p.ordered) continue;
			const it = wwParseItem(lines[m]);
			if (it === null) continue;
			const n = (pos.get(p.id) ?? (p.start ?? 1) - 1) + 1; // v1.0.129 (the fourth review): counted from the list's start — any Enter in a "2. … 3. …" note used to rewrite it to "1. … 2. …"
			pos.set(p.id, n);
			const level = Math.min(WW_LIST_LEVELS - 1, Math.max(0, Math.floor(it.indentLen / Math.max(2, WW_LIST_UNIT))));
			if (it.style === WW_LIST_ORDERED[level] && it.suffix === WW_CFG.ordered[level]) {
				const core = wwOrderedCore(WW_LIST_ORDERED[level], n, WW_CFG.ordered[level]);
				// Keep tabs and spacing literally. A bare marker promoted from a
				// continuation still needs its editable space after the number.
				if (core !== lines[m].slice(it.indentLen, it.coreLen)) out[m] = it.indent + core + (it.rest || ' ');
			}
		}
		return out;
	}
	/** Marker-scope renumber plan over the whole text, or null. */
		/** v1.0.129 (the fourth review): the lines of `lines` with every line INSIDE a fenced code block replaced by a plain word —
		 * for a PRE-PASS only (wwRenumberPlan): the line scan took "1. step" inside a fence for a list item, found it "wrongly
		 * numbered" and had the whole document parsed on every Enter of a note with such a code block. The fence lines stay. */
		function drMaskFenced(lines) {
			const out = lines.slice();
			let open = null; // { ch, len } of the fence that is open
			for (let k = 0; k < lines.length; k += 1) {
				const m = /^ {0,3}(`{3,}|~{3,})/u.exec(lines[k]);
				if (open === null) { if (m) open = { ch: m[1][0], len: m[1].length }; continue; }
				if (m && m[1][0] === open.ch && m[1].length >= open.len) { open = null; continue; }
				out[k] = 'x';
			}
			return out;
		}
		function wwRenumberPlan(text) {
			const lines = text.split('\n');
			const probe = drMaskFenced(lines);
		// v1.0.71: the line scan is only a cheap PRE-PASS now — it decides whether
		// anything would change at all (documents without renumberable lists never
		// pay for a token parse); the verdict comes from the parser's token stream
		if (wwRenumberLines(probe, 0, probe.length - 1, false).every((l, k) => l === probe[k])) return null;
		const plan = wwListPlan(text);
		// without the parser's verdict do NOT renumber: the line scan alone cannot
		// tell a list item from a "3." line inside code or a paragraph
		if (!plan) return null;
		const out = wwRenumberByPlan(lines, plan);
			const changed = [];
			for (let k = 0; k < lines.length; k++) if (out[k] !== lines[k]) changed.push(k);
			if (changed.length === 0) return null;
			const a = changed[0], b = changed[changed.length - 1];
			const start = wwLineRange(text, a, a).start;
			const end = wwLineRange(text, b, b).start + wwMarkerEnd(lines[b]);
			const pieces = [];
			for (let k = a; k < b; k++) pieces.push(out[k]);
			pieces.push(out[b].slice(0, wwMarkerEnd(out[b])));
			return { start, end, text: pieces.join('\n') };
		}

		/** v1.0.90: a click lands on RENDERED text; its offset must go back to the source line.
	 * Inline markup (**, `, [..](..), ==) has no text of its own, so the rendered text is
	 * shorter than its source — used as a source offset, every click after a bold word or a
	 * link landed that many characters too early (verified in Chromium: a click on the "t" of
	 * "tail" in "a **bold** tail" put the caret between the closing asterisks). The line is
	 * parsed with the same markdown-it that rendered it; each inline token's text is located
	 * in the source after the previous one — whatever lies in between is markup.
	 * Returns `rendered` unchanged whenever the line is not one plain inline block. */
	function wwRenderedToSource(md, srcText, rendered) {
		if (!md || typeof md.parse !== 'function' || typeof srcText !== 'string' || !Number.isInteger(rendered) || rendered < 0) return rendered;
		const line = srcText.replace(/\n+$/, '');
		if (!line || line.includes('\n')) return rendered; // one source line only: multi-line units keep the old estimate
			const co0 = DR_CALLOUT_RE.exec(line); // v1.0.94: a callout's first line — the marker is not rendered; an empty title shows the type name
				if (co0) {
					const title0 = co0[3].replace(/[ \t]+$/u, '');
					const shown = (title0 || co0[1].charAt(0).toUpperCase() + co0[1].slice(1)).length;
					const markerLen = co0[0].length - co0[3].length; // the match runs to the end of the line: the title is not part of the marker
					if (rendered < shown) return title0 ? markerLen + rendered : 0;
					return Math.min(line.length, markerLen + (rendered - shown));
				}
				const task0 = WW_TASK_PREFIX.exec(line); // v1.0.93: the checkbox stands for `[ ] ` — the visible text starts after it
			if (task0) return rendered <= line.length - task0[0].length ? task0[0].length + rendered : line.length;
		let tokens = null;
		try { tokens = md.parse(line, { docStart: false }); } catch { return rendered; } // v1.0.90: no front matter in a single line
		const open = tokens.findIndex((t) => t.type === 'paragraph_open' || t.type === 'heading_open');
		const inl = open >= 0 ? tokens[open + 1] : null;
		if (!inl || inl.type !== 'inline' || !Array.isArray(inl.children)) return rendered;
		let pos = inl.content ? line.indexOf(inl.content) : -1; // after `# `, a list marker, `> ` …
		if (pos < 0) return rendered;
		const map = []; // rendered offset → source offset (NaN: not locatable — the offset is returned as it came)
		// Locate one token's text in the source at or after `pos`. The bundled markdown-it decodes
		// backslash escapes and entities INTO the text token (`\*` and `&amp;` arrive here as `*`
		// and `&`), so a token's text is not always a literal of its source: a plain character takes
		// one source character, `\x` two, `&…;` the whole entity. Whatever sits between two tokens
		// (markers, a link target) is skipped by trying again one character further. Every decoded
		// character maps to the start of its source piece.
		const walk = (from, content) => { // → { end, at: [source offset per content char] } | null
			let p = from;
			let cp = 0;
			const at = [];
			while (cp < content.length && p < line.length) {
				const ch = line[p];
				let piece = 1;
				if (ch === '\\') piece = 2;
				else if (ch === '&') { const semi = line.indexOf(';', p); if (semi > p && semi - p <= 12) piece = semi + 1 - p; }
				let dec = line.slice(p, p + piece);
				if (piece > 1 && typeof md.utils.unescapeAll === 'function') dec = md.utils.unescapeAll(dec);
				if (!dec || !content.startsWith(dec, cp)) return null;
				for (let k = 0; k < dec.length; k += 1) at.push(p);
				cp += dec.length;
				p += piece;
			}
			return cp === content.length ? { end: p, at } : null;
		};
		const locate = (content) => {
			let hit = null;
			for (let from = pos; from <= line.length && from - pos < 4000 && !hit; from += 1) hit = walk(from, content);
			if (!hit) { for (let k = 0; k < content.length; k += 1) map.push(NaN); return; } // not locatable: these offsets come back as they went
			map.push(...hit.at);
			pos = hit.end;
		};
		for (const c of inl.children) {
			const text = typeof c.content === 'string' ? c.content : '';
			if (c.type === 'image') { // no text of its own: step over `![..](..)` so nothing inside it is matched below
				const s = line.indexOf('![', pos);
				const e = s >= 0 ? line.indexOf(')', s) : -1;
				if (s >= 0 && e > s) pos = e + 1;
				continue;
			}
			if (/(?:_open|_close)$/.test(c.type) || c.type === 'html_inline' || c.type === 'softbreak' || c.type === 'hardbreak') continue;
			if (c.type === 'dr_wikilink') { // v1.0.94: rendered as its alias or "target#heading"
					const mt = c.meta ?? {};
					const shown = String(mt.alias || (mt.target ? mt.target + (mt.heading ? '#' + mt.heading : '') : (mt.heading ? '#' + mt.heading : '')));
					const atW = line.indexOf(c.content, pos);
					if (atW < 0) continue;
					for (let k = 0; k < shown.length; k += 1) map.push(atW);
					pos = atW + c.content.length;
					continue;
				}
				if (c.type === 'dr_fn_ref') { // rendered as its number or label: every character maps to the reference's start
				const at = line.indexOf(text, pos);
				if (at < 0) continue;
				const fnNum0 = md.options?.drFnDoc?.get?.(c.meta?.label); // rendered as its number where the document has one
				for (let k = 0; k < String(fnNum0 !== undefined ? fnNum0 : (c.meta?.label ?? '')).length; k += 1) map.push(at);
				pos = at + text.length;
				continue;
			}
			if (!text) continue;
			locate(text);
		}
		if (rendered >= map.length) return line.length; // the row's empty area: the end of the source line
		const at = map[rendered];
		return Number.isInteger(at) ? at : rendered;
	}

	/** Character offset of `range` within `el`'s own text, skipping the
		 * active item's marker span (its text is chrome, not source). Returns
		 * null when the range does not land inside `el`'s rendered text. */
		function wwOffsetFromRange(el, range, max) {
			try {
				const doc = el.ownerDocument;
				const container = range.startContainer;
				// v1.0.56 (audit P1): resolve the marker span ONCE — closest()
				// per text node walked ancestors on every node of big units
				const markerEl = el.querySelector?.('.dr-ww-item-marker') ?? null;
				// v1.0.87: a textarea keeps its initial value as a child text node; it is not rendered
				// text. Counted, it made the "blank area → end of the rendered text" snap below answer
				// with the editor's full length.
				const editorEl = el.querySelector?.('textarea') ?? null;
				const walker = doc.createTreeWalker(el, NodeFilter.SHOW_TEXT);
				let acc = 0;
				let found = null;
				for (let tn = walker.nextNode(); tn; tn = walker.nextNode()) {
					if (markerEl && markerEl.contains(tn)) continue; // marker chrome
					if (editorEl && editorEl.contains(tn)) continue; // the editor's stale child text node
					if (tn === container) { found = acc + Math.max(0, Math.min(tn.nodeValue?.length ?? 0, range.startOffset)); break; }
					acc += tn.nodeValue?.length ?? 0;
				}
				if (found === null) {
					// not on a text node: clicks in a row's blank area snap to the
					// end of its rendered text; clicks that carry a native caret
					// (the textarea itself) are left alone — as -1, so the caller
					// does NOT fall through to the canvas walk and override the
					// native placement (audit P2)
					if (!container || container.nodeType !== 1 || !(container === el || el.contains(container))) return null;
					const ta = el.querySelector?.('textarea');
					if (ta && (container === ta || ta.contains(container) || (container !== el && container.contains(ta)))) return -1;
					// v1.0.87: a position AFTER the editor (a click in the active row's padding, right of
					// the text) ends the text — the editor's own text is not walked any more; a position
					// before it starts it (acc has no rendered text to add by then)
					if (ta) {
						try {
							const at = doc.createRange();
							at.setStart(container, range.startOffset);
							if (at.comparePoint(ta, 0) === -1) return max;
						} catch { /* not comparable: keep the walk's answer */ }
					}
					return Math.min(max, acc);
				}
				return Math.min(max, Math.max(0, found));
			} catch { return null; }
		}

		/** Map a click on a rendered unit to a source caret offset. PRIMARY
		 * path (v1.0.51): caretRangeFromPoint's own container/offset IS the
		 * caret position — the browser's native hit-test, no canvas, no
		 * getClientRects. v1.0.35-50 re-derived it from canvas glyph widths
		 * and range rects; in the user's webview BOTH APIs are dead
		 * (measureText returns 0, rects come back empty), so every click fell
		 * back to the vertical-ratio estimate and the caret landed around the
		 * marker instead of the clicked glyph. The canvas walk stays as a
		 * fallback for environments where the direct answer is unavailable. */
		function wwCaretOffsetFromClick(el, clientX, clientY, srcText, lh, basisLeft, basisWidth) {
			try {
				const doc = el.ownerDocument;
				if (!srcText) return null;
				let point = null;
				if (typeof doc.caretRangeFromPoint === 'function') point = doc.caretRangeFromPoint(clientX, clientY);
				else if (typeof doc.caretPositionFromPoint === 'function') {
					// WebKit spelling: normalize into a Range
					const cp = doc.caretPositionFromPoint(clientX, clientY);
					if (cp && cp.offsetNode) {
						point = doc.createRange();
						try { point.setStart(cp.offsetNode, cp.offset); point.setEnd(cp.offsetNode, cp.offset); } catch { point = null; }
					}
				}
				if (!point) return null;
				// v1.0.87: a point over the EDITOR itself carries the native caret. caretRangeFromPoint
				// answers such a point with the textarea's PARENT element (Chromium: the active row's
				// wrapper, offset = the editor's child index), which wwOffsetFromRange could not tell
				// from "the row's blank area" — the caret jumped to the end of the line.
				try {
					const top = doc.elementFromPoint?.(clientX, clientY);
					const editorHere = top && (top.tagName === 'TEXTAREA' ? top : top.closest?.('textarea'));
					if (editorHere && (editorHere === el || el.contains?.(editorHere))) return null;
				} catch { /* hit-test unavailable: go on with the range */ }
				const direct = wwOffsetFromRange(el, point, srcText.length);
				if (direct === -1) return null; // native caret stands — skip remapping AND the canvas fallback
				if (direct !== null) {
					const src = wwRenderedToSource(mdInstance, srcText, direct); // v1.0.90: rendered text → source line
					console.log('[doc-reader] caret:hit', direct, src === direct ? '' : `→ src ${src}`);
					return src;
				}
				if (!point.getClientRects) return null;
				const clickRect = point.getClientRects()[0];
				if (!clickRect) return null;
				const walker = doc.createTreeWalker(el, NodeFilter.SHOW_TEXT);
				const firstNode = walker.nextNode();
				if (!firstNode) return null;
				const r = doc.createRange();
				r.selectNodeContents(firstNode);
				const firstRect = r.getClientRects()[0];
				if (!firstRect) return null;
				// v1.0.50: an explicit basis overrides the first text node — the
				// ACTIVE item's first text node is the marker span, but the
				// content column is the textarea's left edge
				const originLeft = typeof basisLeft === 'number' && basisLeft > 0 ? basisLeft : firstRect.left;
				if (!lh || lh <= 0) return null;
				const lineIndex = Math.max(0, Math.round((clickRect.top - firstRect.top) / lh));
				const inner = el.firstElementChild ?? el;
				const ics = getComputedStyle(inner);
				const font = `${ics.fontStyle} ${ics.fontWeight} ${ics.fontSize} ${ics.fontFamily}`;
				const contentW = Math.max(50, typeof basisWidth === 'number' && basisWidth > 0
					? basisWidth
					: inner.getBoundingClientRect().width - (parseFloat(ics.paddingLeft) || 0) - (parseFloat(ics.paddingRight) || 0));
				wwCanvasCtx ??= doc.createElement('canvas').getContext('2d');
				if (!wwCanvasCtx) return null;
				wwCanvasCtx.font = font;
				/** Map the click onto the source glyph-by-glyph (v1.0.35): the
				 * caret lands on the nearest character boundary under the click,
				 * and a click in the row's EMPTY area (right of its text) snaps
				 * to the END of that source line — the old proportional mapping
				 * landed mid-line on wrapped rows and off-by-several-chars on
				 * proportional fonts. Char k sits at measureText(prefix) - rows*
				 * contentW because soft wrap restarts each row at the left. */
				let remaining = lineIndex;
				let offset = 0;
				for (const line of srcText.split('\n')) {
					const lineWidth = wwCanvasCtx.measureText(line).width;
					const rows = Math.max(1, Math.ceil(lineWidth / contentW));
					if (remaining < rows) {
						const target = (clientX - originLeft) + remaining * contentW;
						const rowTextEnd = Math.min(contentW, lineWidth - remaining * contentW);
						if (target > rowTextEnd + 2) return Math.min(srcText.length, offset + line.length); // empty area of the row → line end
						let prev = 0;
						for (let k = 0; k < line.length; k++) {
							const w = wwCanvasCtx.measureText(line.slice(0, k + 1)).width;
							if (w >= target) return Math.min(srcText.length, offset + ((target - prev) <= (w - target) ? k : k + 1));
							prev = w;
						}
						return Math.min(srcText.length, offset + line.length);
					}
					remaining -= rows;
					offset += line.length + 1;
				}
				return Math.min(srcText.length, offset);
			} catch { return null; }
		}

		// ---------- editing commands (v1.0.90): pure text plans shared by both editors ----------
		// Every helper takes a textarea's own value + selection and answers an edit plan
		// { start, end, text, selStart, selEnd } over that value — no DOM, no React — so the
		// source editor and the WYSIWYG line editor run the same logic under the same tests.
		// A plan with start === end && text === '' only moves the selection; a `whole` plan
		// replaces the entire value.
		const DR_LINE_OPS = new Set(['delete-line', 'move-up', 'move-down', 'duplicate-line']);
		const DR_FMT = { bold: '**', italic: '*', strike: '~~', highlight: '==' };
		const DR_URL_RE = /^(?:(?:https?|obsidian|file):\/\/\S+|www\.\S+)$/iu;
		const drReEscape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
		const drIsListLine = (l) => /^[ \t]{0,3}(?:[-*+]|\d{1,9}[.)])(?:[ \t]|$)/u.test(l);
		/** A pipe-table delimiter row: `|---|---|`, `---|---`, `| :-: | -: |` (at least one pipe). */
		const drIsTableSep = (l) => l.includes('|') && l.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').every((c) => /^:?-+:?$/.test(c.trim()));

		/** Edges of a selection with the outer whitespace left out of the formatted run. */
		/** v1.0.93: task lists (Obsidian). A list item whose text starts with `[ ] ` or `[x] ` renders a
		 * checkbox; the prefix stays in the source. `WW_TASK_LINE` sees the whole line (marker included),
		 * `WW_TASK_PREFIX` the text after the marker. */
		/** v1.0.94: Callouts (Obsidian) — a quote whose first line is `[!type] Title`; `-` / `+` after the
		 * bracket make it foldable (folded / open). The known types colour the block, anything else is a note. */
		const DR_CALLOUT_TYPES = new Set(['note', 'abstract', 'summary', 'tldr', 'info', 'todo', 'tip', 'hint', 'important', 'success', 'check', 'done', 'question', 'help', 'faq', 'warning', 'caution', 'attention', 'failure', 'fail', 'missing', 'danger', 'error', 'bug', 'example', 'quote', 'cite']); // the WYSIWYG quote group reads it too
		const DR_CALLOUT_RE = /^\[!([A-Za-z0-9_-]+?)\]([+-])?[ \t]?([^\n]*)/u; // the type may contain hyphens; the fold character (- / +) follows the bracket
		const WW_TASK_LINE = /^[ \t]*(?:[-*+]|\d{1,9}[.)])[ \t]+\[[ xX]\](?:[ \t]|$)/u; // (?: whitespace | end of line): an empty task is a task (v1.0.100)
				const WW_TASK_PREFIX = /^\[[ xX]\](?:[ \t]|$)/u;
		/** v1.0.115: the active row's marker column — one inline style for every place that renders it
		 * (the single-line item, each line of a multi-line item), mirroring the .dr-ww-item-marker class:
		 * a flex box one line tall, so a number or a bullet task's checkbox is centered on its line and
		 * right-aligned at the column's content edge (text column - .35em), exactly where the idle rows
		 * put them (a reader's screenshot: the checkbox jumped on activation). */
		const WW_MARKER_STYLE = { display: 'flex', alignItems: 'center', justifyContent: 'flex-end', flex: 'none', width: '1.6em', boxSizing: 'border-box', paddingRight: '.35em', whiteSpace: 'pre', userSelect: 'none', minHeight: 'calc(1em*var(--dr-line-height,1.7))' };
		/** The line with its task state cycled: plain → `[ ] ` → `[x] ` → plain. A plain line becomes a
		 * bullet task ("- [ ] "); a list item keeps its marker. */
		/** The classes of a task item's <li> (none for a line that is no task). */
		const wwTaskClass = (line) => (typeof line === 'string' && WW_TASK_LINE.test(line) ? 'dr-task' + (/^[ \t]*(?:[-*+]|\d{1,9}[.)])[ \t]+\[[xX]\]/u.test(line) ? ' dr-task-done' : '') : undefined);
		/** v1.0.94: follow a wikilink. `[[#Heading]]` stays in the document (through `local`); anything else asks the
		 * Host (`/resolve`: beside the referring note, then in the notes library by path, then by name) and hands
		 * a `[[Note#Heading]]` heading to the view through `drPendingAnchor`. Answers true once handled. */
		let drPendingAnchor = null; // { path, id }
		async function drOpenWiki(el, dir, onOpen, flash, t, local, stillCurrent = null) {
			const target = (el?.getAttribute?.('data-dr-wiki-target') || '').trim();
			const heading = (el?.getAttribute?.('data-dr-wiki-heading') || '').trim();
			if (!target) { local?.(heading); return true; } // the same document
			try {
				const res = await fetch(`${ROUTE}/resolve?${new URLSearchParams({ target, from: dir || '' })}`);
				const data = await res.json().catch(() => ({}));
				if (!res.ok || typeof data?.path !== 'string') { flash?.(t('panel.wikiNotFound').replace('{name}', target)); return true; }
				if (stillCurrent && !stillCurrent()) return true; // v1.0.104: the user moved on to another document while this resolved — the late answer must not replace it
					onOpen?.(data.path, { anchor: heading ? slugify(heading, new Map()) : '' });
				return true;
			} catch (e) {
				flash?.(`${t('panel.error')}: ${e.message}`);
				return true;
			}
		}
		/** v1.0.95: clipboard HTML → Markdown without a dependency (web pages, Word, WPS, AI chats). The tree
		 * is read through DOMParser — nothing executes. Kept: headings, emphasis, inline and fenced code,
		 * links, images (http(s) and relative only), nested lists, quotes, rules, pipe tables, line breaks;
		 * inline styles that mean bold / italic / strike (Word writes those). Dropped: scripts, styles,
		 * data: images and every element without text. */
		function drHtmlToMarkdown(html) {
			if (typeof DOMParser === 'undefined') return '';
			const doc = new DOMParser().parseFromString(String(html ?? ''), 'text/html');
			const SKIP = new Set(['SCRIPT', 'STYLE', 'HEAD', 'TITLE', 'META', 'LINK', 'NOSCRIPT', 'TEMPLATE', 'IFRAME', 'OBJECT', 'EMBED', 'SVG', 'O:P', 'SELECT', 'BUTTON', 'INPUT', 'TEXTAREA']);
			const BLOCKS = new Set(['P', 'DIV', 'SECTION', 'ARTICLE', 'MAIN', 'HEADER', 'FOOTER', 'NAV', 'ASIDE', 'FIGURE', 'FIGCAPTION', 'BLOCKQUOTE', 'PRE', 'UL', 'OL', 'TABLE', 'DL', 'DT', 'DD', 'DETAILS', 'SUMMARY', 'ADDRESS', 'FIELDSET', 'FORM', 'MAP']);
			let out = []; // block strings, each ending with a blank line
			let buf = ''; // inline pieces of the block being built
			const push = (s) => { const t = String(s ?? '').replace(/\n{3,}$/u, '\n\n'); if (t.trim()) out.push(t.endsWith('\n') ? t : t + '\n'); };
			const flush = () => {
				const s = buf.replace(/[ \t]*\n[ \t]*/gu, '\n').replace(/[ \t]{2,}/gu, ' ').replace(/\n{2,}/gu, '\n').trim();
				buf = '';
				if (s) push(s + '\n\n');
			};
			const url = (u) => { const clean = String(u ?? '').trim().replace(/\s+/gu, '%20').replace(/[<>]/gu, (c) => encodeURIComponent(c)); return /[()]/u.test(clean) ? `<${clean}>` : clean; }; // v1.0.104: an address with parentheses is wrapped in <…> — "[t](https://e.com/a(b)c)" was not a link
			const inlineOf = (node) => { const saved = buf; buf = ''; for (const c of node.childNodes) walk(c); const s = buf; buf = saved; return s; };
			const blocksOf = (node) => { const savedOut = out; const savedBuf = buf; out = []; buf = ''; for (const c of node.childNodes) walk(c); flush(); const s = out.join(''); out = savedOut; buf = savedBuf; return s; };
			const renderList = (node) => {
				const ordered = node.tagName === 'OL';
				const start = ordered ? (Number.parseInt(node.getAttribute('start') ?? '1', 10) || 1) : 1;
				let n = 0;
				const items = [];
				for (const li of node.children) {
					if (li.tagName !== 'LI') { if (li.tagName === 'UL' || li.tagName === 'OL') items.push(renderList(li)); continue; }
					n += 1;
					const body = blocksOf(li).trimEnd();
					if (!body.trim()) continue;
					const lines = body.split('\n').map((l, k) => (k === 0 ? l : (l.trim() ? '    ' + l : ''))); // continuation lines and nested lists: one level in
					items.push((ordered ? `${start + n - 1}. ` : '- ') + lines.join('\n'));
				}
				return items.join('\n');
			};
			const renderTable = (table) => {
				const rows = [...table.querySelectorAll('tr')];
				if (!rows.length) return '';
				const cellsOf = (tr) => [...tr.children].filter((c) => c.tagName === 'TD' || c.tagName === 'TH').map((c) => inlineOf(c).replace(/[ \t]*\n[ \t]*/gu, ' ').replace(/\|/g, '\\|').trim() || ' ');
				const matrix = rows.map(cellsOf);
				const cols = Math.max(1, ...matrix.map((r) => r.length));
				const line = (cells) => '| ' + Array.from({ length: cols }, (_, i) => cells[i] ?? ' ').join(' | ') + ' |';
				const sep = '|' + Array.from({ length: cols }, () => '---').join('|') + '|';
				const hasHeader = rows[0].children[0]?.tagName === 'TH' && matrix[0].length > 0;
				const lines = hasHeader ? [line(matrix[0]), sep, ...matrix.slice(1).map(line)] : [line([]), sep, ...matrix.map(line)];
				return lines.join('\n');
			};
			const walkInner = (node) => {
				if (node.nodeType === 3) { buf += node.nodeValue.replace(/\s+/gu, ' '); return; }
				if (node.nodeType !== 1) return;
				const tag = node.tagName;
				if (SKIP.has(tag.toUpperCase())) return; // v1.0.104: DOMParser keeps SVG and MathML names lower-case — their script text leaked into the note as plain text
				const head = /^H([1-6])$/u.exec(tag);
				if (head) { flush(); push('#'.repeat(Number(head[1])) + ' ' + inlineOf(node).trim() + '\n\n'); return; }
				if (tag === 'BR') { buf += '\n'; return; }
				if (tag === 'HR') { flush(); push('---\n\n'); return; }
				if (tag === 'PRE') {
					flush();
					const code = node.textContent.replace(/\n+$/u, '');
					const cls = `${node.getAttribute('class') ?? ''} ${node.querySelector('code')?.getAttribute('class') ?? ''}`;
					const lang = /language-([\w+-]+)/u.exec(cls)?.[1] ?? '';
					const fence = '`'.repeat(Math.max(3, ...(code.match(/`+/g) ?? []).map((s) => s.length + 1)));
					push(fence + lang + '\n' + code + '\n' + fence + '\n\n');
					return;
				}
				if (tag === 'BLOCKQUOTE') { flush(); const inner = blocksOf(node).trimEnd(); push(inner.split('\n').map((l) => (l.trim() ? '> ' + l : '>')).join('\n') + '\n\n'); return; }
				if (tag === 'UL' || tag === 'OL') { flush(); push(renderList(node) + '\n\n'); return; }
				if (tag === 'LI') { flush(); push(inlineOf(node).trim() + '\n\n'); return; } // a stray item outside a list
				if (tag === 'TABLE') { flush(); const t = renderTable(node); if (t) push(t + '\n\n'); return; }
				if (BLOCKS.has(tag)) { flush(); for (const c of node.childNodes) walk(c); flush(); return; } // a paragraph or a wrapper: what is inside becomes blocks
				if (tag === 'CODE') {
					const code = node.textContent.replace(/\s+/gu, ' ').trim();
					if (!code) return;
					const ticks = '`'.repeat(Math.max(1, ...(code.match(/`+/g) ?? []).map((s) => s.length + 1)));
					const pad = /^`|`$/u.test(code) ? ' ' : '';
					buf += ticks + pad + code + pad + ticks;
					return;
				}
				if (tag === 'A') {
					const inner = inlineOf(node).trim();
					if (!inner) return;
					const href = (node.getAttribute('href') ?? '').trim();
					if (!href || /^(?:javascript|data|vbscript):/iu.test(href)) { buf += inner; return; }
					buf += '[' + inner.replace(/]/g, '\\]') + '](' + url(href) + ')';
					return;
				}
				if (tag === 'IMG') {
					const src = (node.getAttribute('src') ?? '').trim();
					if (!src || /^data:/iu.test(src)) return; // a data: image is neither kept nor fetched
					buf += '![' + (node.getAttribute('alt') ?? '').replace(/[[\]]/g, '') + '](' + url(src) + ')';
					return;
				}
				// inline formatting: tags, then styles (Word / web editors)
				const marker = { STRONG: '**', B: '**', EM: '*', I: '*', DEL: '~~', S: '~~', STRIKE: '~~', MARK: '==' }[tag] ?? '';
				const style = (node.getAttribute('style') ?? '').replace(/\s+/gu, '').toLowerCase();
				let open = marker;
				if (/font-weight:(?:bold|[6-9]00)/u.test(style)) open += '**';
				if (/font-style:(?:italic|oblique)/u.test(style)) open += '*';
				if (/text-decoration:[^;]*line-through/u.test(style)) open += '~~';
				if (!open) { for (const c of node.childNodes) walk(c); return; }
				const inner = inlineOf(node);
				if (!inner.trim()) return;
				const lead = /^\s*/u.exec(inner)[0];
				const trail = /\s*$/u.exec(inner)[0];
				buf += lead + open + inner.slice(lead.length, inner.length - trail.length) + [...open].reverse().join('') + trail; // spaces stay outside the markers
			};
			let walkDepth = 0;
			const walk = (node) => { if (walkDepth >= 500) return; walkDepth += 1; try { return walkInner(node); } finally { walkDepth -= 1; } }; // v1.0.104: ten thousand nested elements blew the call stack (and 100 000 froze the page for 20 s)
			for (const c of doc.body.childNodes) walk(c);
			flush();
			return out.join('').trim() + (out.length ? '\n' : '');
		}
		/** The Markdown for a rich-text paste, or null when the clipboard carries no HTML worth converting
		 * (no tags, or a conversion that says exactly what the plain text says). */
		function drHtmlPaste(data) {
			if (!data || typeof data.getData !== 'function') return null;
			const html = String(data.getData('text/html') ?? '');
			if (!/<[a-z][^>]*>/iu.test(html)) return null;
			const md = drHtmlToMarkdown(html);
			if (!md.trim()) return null;
			const plain = String(data.getData('text/plain') ?? '');
			if (md.trim() === plain.trim()) return null; // nothing to gain: the plain text goes in as it is
			return md;
		}
		// ---------- `[[` autocomplete (v1.0.102, Obsidian): notes list, trigger, caret position, the popup ----
			const WIKI_NOTES_URL = `${ROUTE}/wiki-notes`;
			const wikiNotes = { root: undefined, at: 0, list: null, promise: null }; // one list per library, five minutes
			const drWikiAc = { current: null }; // the popup's API, filled while it is mounted
			if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
				window.addEventListener('dsh-doc-reader:fs-change', () => { wikiNotes.at = 0; embedCache.clear(); }); // a note was added, renamed or removed (v1.0.104: the embed answers with it)
			}
			/** v1.0.104: the status text after a rename or a move — "n links updated", and how many could not be. */
			function drWikiFlash(wiki, t) {
				if (!wiki || typeof wiki !== 'object') return '';
				const out = [];
				if (wiki.links > 0) out.push(t('panel.wikiLinksUpdated').replace('{n}', String(wiki.links)));
				const missed = (Array.isArray(wiki.failed) ? wiki.failed.length : 0) + (Number(wiki.skipped?.untypable) || 0);
				if (missed > 0) out.push(t('panel.wikiLinksMissed').replace('{n}', String(missed)));
				return out.length ? ` · ${out.join(' · ')}` : '';
			}
			/** Every markdown note of the library as { path, name, rel } (the Host walks it and caches by mtime). */
			function wikiNotesLoad() {
				const root = readJson(LS.notesRoot, null);
				const now = Date.now();
				if (typeof root !== 'string' || !root) return Promise.resolve([]); // no library: nothing to offer
				if (wikiNotes.root === root && wikiNotes.list && now - wikiNotes.at < 5 * 60 * 1000) return Promise.resolve(wikiNotes.list);
				if (wikiNotes.root === root && wikiNotes.promise) return wikiNotes.promise;
				wikiNotes.root = root;
				wikiNotes.promise = fetch(WIKI_NOTES_URL)
					.then(async (res) => { const data = await res.json().catch(() => ({})); if (!res.ok) throw new Error(data.error || `${res.status}`); return Array.isArray(data?.notes) ? data.notes.filter((n) => n && typeof n.path === 'string' && typeof n.name === 'string' && typeof n.rel === 'string') : []; })
					.then((list) => { if (wikiNotes.root === root) { wikiNotes.list = list; wikiNotes.at = Date.now(); } return list; })
					.catch(() => []) // an unavailable index is no reason to disturb the writer
					.finally(() => { wikiNotes.promise = null; });
				return wikiNotes.promise;
			}
			/** The `[[` the caret sits in — { from, caret, typed, query, embed } — or null: no opener on the line,
			 * already closed or given a heading / alias, or inside inline code. */
			function drWikiTrigger(text, caret) {
				if (typeof text !== 'string' || !(caret >= 2)) return null;
				const lineStart = text.lastIndexOf('\n', caret - 1) + 1;
				const line = text.slice(lineStart, caret);
				const at = line.lastIndexOf('[[');
				if (at < 0) return null;
				const typed = line.slice(at + 2);
				if (/[\]\n|#]/u.test(typed)) return null;
				const ticks = (line.slice(0, at).match(/`+/gu) ?? []).join('').length;
				if (ticks % 2 === 1) return null; // inside inline code
				return { from: lineStart + at, caret, typed, query: typed.trim(), embed: at > 0 && line.charAt(at - 1) === '!' };
			}
			/** Where the caret is on screen: a hidden mirror of the textarea lays the text out to the caret. */
			function drCaretPoint(el) {
				try {
					if ((el.selectionStart ?? 0) > 256 * 1024) { const box = el.getBoundingClientRect(); return { x: box.left, y: box.bottom }; } // v1.0.129: a mirror of a prefix over 256K is a full layout of the document per keystroke (the same bound as measureTextareaPoint) — the box's corner stands in
					const cs = getComputedStyle(el);
					const mirror = document.createElement('div');
					for (const p of ['fontFamily', 'fontSize', 'fontWeight', 'fontStyle', 'letterSpacing', 'lineHeight', 'tabSize', 'paddingTop', 'paddingRight', 'paddingBottom', 'paddingLeft', 'borderTopWidth', 'borderLeftWidth', 'boxSizing', 'wordBreak', 'overflowWrap']) mirror.style[p] = cs[p];
					mirror.style.position = 'fixed';
					mirror.style.left = '-99999px';
					mirror.style.top = '0';
					mirror.style.width = `${el.clientWidth}px`;
					mirror.style.whiteSpace = 'pre-wrap';
					mirror.textContent = el.value.slice(0, el.selectionStart ?? 0);
					const marker = document.createElement('span');
					marker.textContent = '.';
					mirror.appendChild(marker);
					document.body.appendChild(mirror);
					const box = el.getBoundingClientRect();
					const point = { x: box.left + marker.offsetLeft - el.scrollLeft, y: box.top + marker.offsetTop + marker.offsetHeight - el.scrollTop };
					document.body.removeChild(mirror);
					return point;
				} catch {
					const box = el.getBoundingClientRect();
					return { x: box.left, y: box.bottom };
				}
			}
			// ---------- embeds (v1.0.103, Obsidian): `![[…]]` shows the embedded content in place ----------
			// v1.0.104: fetched together behind a small semaphore, each with a deadline, cancellable when the
			// document is left; an answer is shared between the reading view and the editor for a minute.
			const EMBED_URL = (target, heading, from) => `${ROUTE}/embed?${new URLSearchParams({ target, ...(heading ? { heading } : {}), ...(from ? { from } : {}) })}`;
			const DR_EMBED_RE = /!\[\[([^\]\n|#]*)(?:#([^\]\n|]*))?(?:\|[^\]\n]*)?\]\]/gu;
			const DR_EMBED_LINE = /^[ \t]*!\[\[([^\]\n|#]*)(?:#([^\]\n|]*))?(?:\|[^\]\n]*)?\]\][ \t]*$/u; // a paragraph line that is nothing but an embed
			const DR_EMBED_MAX_DEPTH = 4;
			const drEmbedKey = (target, heading) => `${String(target ?? '').trim()}#${String(heading ?? '').trim()}`;
			const DR_EMBED_CONCURRENCY = 6; // v1.0.104: `/embed` requests in flight at once, across every level of nesting
			const DR_EMBED_TIMEOUT_MS = 8000; // v1.0.104: a request not answered in time leaves the reference it asked about
			const DR_EMBED_CACHE_MS = 60000; // v1.0.104: the reading view and the editor used to ask for the same embeds twice
			const embedSlots = { active: 0, queue: [] };
			const embedCache = new Map(); // `${from}|${target}|${heading}` -> { at, part } (answers only; a miss is never cached)
			async function drEmbedFetch(url, signal) {
				if (embedSlots.active >= DR_EMBED_CONCURRENCY) await new Promise((resolve) => embedSlots.queue.push(resolve)); // a slot is handed over below
				embedSlots.active += 1;
				try {
					if (signal?.aborted) throw new DOMException('aborted', 'AbortError');
					const timeout = typeof AbortSignal?.timeout === 'function' ? AbortSignal.timeout(DR_EMBED_TIMEOUT_MS) : undefined;
					let combined = timeout ?? signal;
					if (timeout && signal && typeof AbortSignal.any === 'function') {
						try { combined = AbortSignal.any([timeout, signal]); } catch { combined = timeout; } // the two may come from different realms (a test harness): the deadline alone is still a bound
					}
					return await fetch(url, combined ? { signal: combined } : {});
				} finally {
					embedSlots.active -= 1;
					const next = embedSlots.queue.shift();
					if (next) next();
				}
			}
			const DR_INLINE_CODE_AT = (text, at) => { // inside inline code? an odd number of backticks earlier on the line
				const lineStart = text.lastIndexOf('\n', at - 1) + 1;
				return ((text.slice(lineStart, at).match(/`+/gu) ?? []).join('').length % 2) === 1;
			};
			const stripFrontMatter = (markdown) => String(markdown ?? '').replace(/^\uFEFF?---[^\n]*\r?\n[\s\S]*?\r?\n---[^\n]*(\r?\n|$)/u, '');
			/** The section under a heading of `markdown`: from the heading to the next one of the same or a
			 * higher level. The heading is matched by its text or its slug, as a jump would. */
			function drSectionOf(markdown, heading) {
				const lines = String(markdown ?? '').split('\n');
				const want = String(heading ?? '').trim().toLowerCase();
				let at = -1;
				let level = 0;
				for (let k = 0; k < lines.length; k += 1) {
					const m = /^(#{1,6})[ \t]+(.+?)\r?$/u.exec(lines[k].replace(/[ \t]*#+[ \t]*$/u, (s) => (/\s/u.test(s) ? '' : s)));
					if (!m) continue;
					if (m[2].trim().toLowerCase() === want || slugify(m[2].trim(), new Map()) === slugify(heading, new Map())) { at = k; level = m[1].length; break; }
				}
				if (at < 0) return null;
				let end = lines.length;
				for (let k = at + 1; k < lines.length; k += 1) {
					const m = /^(#{1,6})[ \t]+/u.exec(lines[k]);
					if (m && m[1].length <= level) { end = k; break; }
				}
				return lines.slice(at + 1, end).join('\n').replace(/^\n+|\n+$/gu, '');
			}
			/** The text with every embed whose part is known put in place, rendered. Parts still unknown stay the
			 * references they are (a chip that opens the target). Pure: `parts` grows as the requests answer.
			 * The marker carries a random nonce: a document that literally contains "@@DREMBED0@@" is not
			 * rewritten (v1.0.104). */
			function drComposeEmbeds(md, markdown, found, parts, env) {
				const nonce = Math.random().toString(36).slice(2, 8);
				const marker = `@@DREMBED${nonce}:`;
				const tokenOf = (k) => `${marker}${k}@@`;
				let prepared = markdown;
				for (let k = found.length - 1; k >= 0; k--) { // from the end: the earlier offsets hold
					const m = found[k];
					const part = parts.get(drEmbedKey(m[1], m[2]));
					if (!part) continue;
					prepared = prepared.slice(0, m.index) + (part.image ?? tokenOf(k)) + prepared.slice(m.index + m[0].length);
				}
				let html = md.render(prepared, env);
				const blockOf = (k) => parts.get(drEmbedKey(found[k][1], found[k][2]))?.html ?? '';
				const blockRe = new RegExp(`<p( data-dr-mention="1")?>(?:\\s|<br\\s*\\/?>)*${marker}(\\d+)@@(?:\\s|<br\\s*\\/?>)*<\\/p>`, 'giu'); // an embed on its own line: a block
				return html.replace(blockRe, (_m0, mark, k) => mark ? '<div' + mark + '>' + blockOf(Number(k)) + '</div>' : blockOf(Number(k))).replace(new RegExp(`${marker}(\\d+)@@`, 'gu'), (_m0, k) => `<span class="dr-embed-inline">${blockOf(Number(k))}</span>`);
			}
			/** Render `markdown` with every `![[embed]]` outside code expanded. Notes are rendered recursively
			 * (depth-capped; a note already on the way is left as it stands — no loops), with a title that opens
			 * the note; images become ordinary images; other files a link. What cannot be resolved is left in
			 * the text and rendered as the reference it is. `onPart(html)` runs after every answer with what is
			 * known so far (v1.0.104: the embeds that are ready show without waiting for the rest); `signal`
			 * stops the requests not yet sent. → { html, unresolved } */
			async function drRenderMarkdown(md, markdown, dir, fromPath, { depth = 0, visited = new Set(), env, onPart, signal } = {}) {
				if (typeof md?.render !== 'function') return { html: '', unresolved: 0 };
				const text = String(markdown);
				if (depth >= DR_EMBED_MAX_DEPTH) return { html: md.render(text, env), unresolved: 0 };
				const found = [];
				for (const m of text.matchAll(DR_EMBED_RE)) {
					if (drInFence(text, m.index) || DR_INLINE_CODE_AT(text, m.index)) continue; // code stays code
					found.push(m);
				}
				const parts = new Map(); // key -> { html } | { image } | null
				const compose = () => (found.length ? drComposeEmbeds(md, text, found, parts, env) : md.render(text, env));
				const firstOf = new Map();
				for (const m of found) { const key = drEmbedKey(m[1], m[2]); if (!firstOf.has(key)) firstOf.set(key, m); }
				let left = firstOf.size;
				await Promise.all([...firstOf].map(async ([key, m]) => { // all at once — the requests share DR_EMBED_CONCURRENCY slots (they used to go one after another)
					let part = null;
					if (!signal?.aborted) {
						try { part = await drEmbedPart(md, m[1].trim(), (m[2] ?? '').trim(), fromPath, text, depth, visited, env, signal); } catch { part = null; }
					}
					parts.set(key, part);
					left -= 1;
					if (onPart && left > 0) { try { onPart(compose()); } catch { /* one listener's error must not stop the others */ } } // the last one arrives through the return value
				}));
				return { html: compose(), unresolved: [...parts.values()].filter((p) => p === null).length };
			}
			/** What one embed shows. `![[#Heading]]` is a section of the note it is written in. */
			async function drEmbedPart(md, target, heading, fromPath, hostMarkdown, depth, visited, env, signal, opts = {}) {
				let markdown = '';
				let notePath = '';
				let noteDir = '';
				if (!target) {
					markdown = heading ? drSectionOf(hostMarkdown, heading) : null;
					if (markdown === null) return null;
					notePath = fromPath ?? '';
					noteDir = notePath.slice(0, notePath.lastIndexOf('/')) || '/';
				} else {
					const cacheKey = `${fromPath ?? ''}|${target}|${heading}`;
					const cached = embedCache.get(cacheKey);
					if (cached && Date.now() - cached.at < DR_EMBED_CACHE_MS) return cached.part;
					const res = await drEmbedFetch(EMBED_URL(target, heading, fromPath), signal); // v1.0.104: bounded concurrency + a deadline
					const data = await res.json().catch(() => ({}));
					if (!res.ok) return null;
					const file = String(data.path ?? '');
					const name = file.slice(file.lastIndexOf('/') + 1);
					if (data.kind === 'image') return { image: `![${name.replace(/[[\]]/gu, '')}](<${file}>)` }; // the ordinary image rule loads it
					if (!file) return null; // a malformed answer is a miss, not an empty link
					if (data.kind !== 'note' && data.kind !== 'image' && data.kind !== 'file') return null;
					if (data.kind !== 'note') return { html: `<a class="dr-embed-file" href="#" data-dr-open-path="${escapeHtmlText(file)}">${escapeHtmlText(name)}</a>` };
					markdown = stripFrontMatter(data.markdown);
					notePath = file;
					noteDir = file.slice(0, file.lastIndexOf('/')) || '/';
					if (visited.has(notePath)) return null; // this note is already being shown around here: no loops
					const part = await renderEmbedPart(md, markdown, noteDir, notePath, heading, depth, visited, env, signal, opts);
					if (part && depth === 0) { embedCache.set(cacheKey, { at: Date.now(), part }); if (embedCache.size > 300) embedCache.delete(embedCache.keys().next().value); }
					return part;
				}
				return renderEmbedPart(md, markdown, noteDir, notePath, heading, depth, visited, env, signal, opts);
			}
			async function renderEmbedPart(md, markdown, noteDir, notePath, heading, depth, visited, env, signal, opts = {}) {
				let truncated = false;
				if (Number.isInteger(opts.maxChars) && opts.maxChars > 0 && markdown.length > opts.maxChars) { // a hover preview shows the first part only (v1.0.107)
					const cut = markdown.lastIndexOf('\n', opts.maxChars);
					markdown = `${markdown.slice(0, cut > opts.maxChars / 2 ? cut : opts.maxChars)}\n\n…`;
					truncated = true;
				}
				// v1.0.104: the embedded note renders with ITS folder as `dir` — its images were broken (the
				// recursive render had no env at all, and remote images even went out to the network)
				const nested = { ...(env ?? {}), targetLine: -1, dir: noteDir, outline: [], occurrences: new Map() };
				const inner = await drRenderMarkdown(md, markdown, noteDir, notePath, { depth: truncated ? DR_EMBED_MAX_DEPTH : depth + 1, visited: new Set([...visited, notePath]), env: nested, signal }); // a clipped preview does not expand nested embeds
				const seq = (drEmbedPart.seq = (drEmbedPart.seq ?? 0) + 1);
				const body = inner.html.replace(/\sid="([^"]*)"/gu, (_m0, id) => ` id="dr-embed-${seq}-${id}"`).replace(/href="#([^"]*)"/gu, (_m0, id) => ` href="#dr-embed-${seq}-${id}"`); // its headings get ids of their own
				const title = notePath ? notePath.slice(notePath.lastIndexOf('/') + 1).replace(/\.(md|markdown)$/iu, '') : '';
				return { html: `<div class="dr-embed"><a class="dr-embed-title" href="#" data-dr-open-path="${escapeHtmlText(notePath)}">${escapeHtmlText(title)}${heading ? ` › ${escapeHtmlText(heading)}` : ''}</a><div class="dr-embed-body">${body}</div></div>`, truncated };
			}
				// ---------- hover preview (v1.0.107, Obsidian's page preview): resting on a link shows the note ----------
		const drPreview = { current: null }; // the preview's API, filled while a Markdown document is shown
		const DR_PREVIEW_SEL = '.dr-wiki[data-dr-wiki-target], .dr-wiki[data-dr-wiki-heading], a[href]';
		const DR_PREVIEW_MAX_CHARS = 64 * 1024; // a bigger note is cut: rendering half a megabyte under a moving mouse is no preview
		/** What a hovered element links to: a wikilink (its target / heading) or a relative Markdown document. */
		function drPreviewTarget(el, dir, hostText) {
			const wiki = el.closest?.('.dr-wiki');
			if (wiki) {
				const target = (wiki.getAttribute('data-dr-wiki-target') || '').trim();
				const heading = (wiki.getAttribute('data-dr-wiki-heading') || '').trim();
				return target || heading ? { kind: 'wiki', target, heading, hostText } : null;
			}
			const anchor = el.closest?.('a[href]');
			const href = anchor?.getAttribute('href') || '';
			if (!href || docUrlKind(href) !== 'relative' || !dir) return null;
			const resolved = joinDir(dir, href);
			return resolved && kindOf(resolved) === 'markdown' ? { kind: 'file', path: resolved } : null;
		}
		const drPreviewClip = (markdown) => (markdown.length <= DR_PREVIEW_MAX_CHARS ? { markdown, truncated: false } : { markdown: `${markdown.slice(0, Math.max(markdown.lastIndexOf('\n', DR_PREVIEW_MAX_CHARS), DR_PREVIEW_MAX_CHARS / 2))}\n\n…`, truncated: true });
		/** Renders nothing into the tree. A card at document.body appears after the pointer has rested on a link for
		 * 0.4 s (a mouse passing over links shows nothing) and goes when the pointer leaves the link or the card,
		 * on Esc, on scroll, on a click. A note is read through the embed cache (the same link is not asked for
		 * twice within a minute); the first 64K characters only; the card's title opens the note. */
		function LinkPreview({ t, path, dir, onOpen }) {
			useEffect(() => {
				let host = null;
				let timer = 0;
				let grace = 0;
				let seq = 0;
				let controller = null;
				const disarm = () => { document.removeEventListener('keydown', onKey, true); window.removeEventListener('scroll', onScroll, true); document.removeEventListener('mousedown', onDown, true); };
				const dismiss = () => { clearTimeout(timer); clearTimeout(grace); seq += 1; controller?.abort(); controller = null; if (host) { host.remove(); host = null; } disarm(); };
				const onKey = (e) => { if (e.key === 'Escape') dismiss(); };
				const onScroll = (e) => { if (host && e?.target?.nodeType === 1 && host.contains(e.target)) return; dismiss(); }; // v1.0.112: scrolling INSIDE the card keeps it — a reader's request; any other scroll closes it
				const onDown = (e) => { if (host && !host.contains(e.target)) dismiss(); };
				const place = (anchor) => {
					if (!host) return;
					if (!anchor.isConnected) return dismiss();
					let r;
					try { r = anchor.getBoundingClientRect(); } catch { return dismiss(); }
					const vw = window.innerWidth || 1200;
					const vh = window.innerHeight || 800;
					host.style.left = `${Math.max(8, Math.min(r.left, vw - Math.min(396, vw) - 8))}px`;
					const below = vh - r.bottom - 12;
					const above = r.top - 12;
					const up = below < Math.min(above, 440); // the side with more room (a link near the bottom of the window opens upwards)
					host.style.maxHeight = `${Math.max(120, Math.min(440, up ? above : below))}px`; // v1.0.112: taller, so there is more to read before scrolling // never past the window edge; the card scrolls inside
					host.style.top = up ? '' : `${r.bottom + 6}px`;
					host.style.bottom = up ? `${Math.max(8, vh - r.top + 6)}px` : '';
				};
				const paint = (html) => { if (host) host.innerHTML = `<div class="dr-md dr-preview-body">${html}</div>`; };
				const status = (key) => `<div class="dr-preview-status">${escapeHtmlText(t(key))}</div>`;
				const load = async (my, anchor, what, hostText) => {
					controller = new AbortController();
					const signal = controller.signal;
					try {
						const md = await getMarkdownIt();
						if (my !== seq) return;
						let html;
						if (what.kind === 'wiki') {
							const part = await drEmbedPart(md, what.target, what.heading, path, hostText, 0, new Set([path]), { dir, outline: [], occurrences: new Map(), doc: true }, signal, { maxChars: DR_PREVIEW_MAX_CHARS });
							if (my !== seq) return;
							html = part?.html ? part.html + (part.truncated ? status('panel.previewTruncated') : '') : status('panel.previewMissing');
						} else {
							const raw = await fetchFile(what.path, 'text', signal);
							if (my !== seq) return;
							const clip = drPreviewClip(drToLf(raw));
							const noteDir = what.path.slice(0, what.path.lastIndexOf('/')) || '/';
							const out = await drRenderMarkdown(md, clip.markdown, noteDir, what.path, { env: { dir: noteDir, outline: [], occurrences: new Map(), doc: true }, visited: new Set([what.path]), signal });
							if (my !== seq) return;
							const title = escapeHtmlText(what.path.slice(what.path.lastIndexOf('/') + 1).replace(/\.(md|markdown)$/iu, ''));
							html = `<div class="dr-embed"><a class="dr-embed-title" href="#" data-dr-open-path="${escapeHtmlText(what.path)}">${title}</a><div class="dr-embed-body">${out.html}</div></div>${clip.truncated ? status('panel.previewTruncated') : ''}`;
						}
						if (!host) return;
						host.setAttribute('data-doc-reader-preview', 'ready');
						paint(html);
						place(anchor);
					} catch (e) {
						if (my !== seq || e?.name === 'AbortError' || !host) return;
						host.setAttribute('data-doc-reader-preview', 'error');
						paint(status('panel.previewMissing'));
					}
				};
				const show = (anchor, what, hostText) => {
					if (getSettings().linkPreview === false) return;
					dismiss();
					const my = seq;
					timer = setTimeout(() => { // the dwell
						if (my !== seq) return;
						host = document.createElement('div');
						host.className = 'dr-preview';
						host.setAttribute('data-doc-reader-preview', 'loading');
						host.setAttribute('role', 'tooltip');
						host.textContent = t('panel.previewLoading');
						host.onmouseenter = () => clearTimeout(grace);
						host.onmouseleave = () => dismiss();
						host.onclick = (e) => { const byPath = e.target.closest('[data-dr-open-path]'); if (byPath) { e.preventDefault(); onOpen?.(byPath.getAttribute('data-dr-open-path')); dismiss(); } };
						document.body.appendChild(host);
						document.addEventListener('keydown', onKey, true);
						window.addEventListener('scroll', onScroll, true);
						document.addEventListener('mousedown', onDown, true);
						place(anchor);
						void load(my, anchor, what, hostText);
					}, 400);
				};
				const hideSoon = () => { clearTimeout(grace); grace = setTimeout(dismiss, 150); }; // the pointer may move on into the card
				const me = { show, hide: dismiss, hideSoon }; // v1.0.129 (the fourth review): the right sidebar's view used to clear the main panel's preview on ITS unmount
				drPreview.current = me;
				return () => { if (drPreview.current === me) drPreview.current = null; dismiss(); };
			}, [t, path, dir, onOpen]);
			return null;
		}
		/** v1.0.108: the task items of a document by line — { line, indent, col, task, done, parent }. `col` is where
		 * the item's content starts (indent + marker + the spaces after it); an item indented at least to the col of
		 * the nearest item still open above it is that item's child (CommonMark's rule, a tab counts as 4). Rows of a
		 * quote / callout (a leading ">"), fenced code and non-item lines are no items; a non-blank line outside every
		 * open item ends the list. */
		const drIndentWidth = (ws) => ws.replace(/\t/gu, '    ').length;
		const DR_ITEM_LINE = /^([ \t]*)([-*+]|\d{1,9}[.)])([ \t]+)(.*)$/u;
		function drTaskItems(lines) {
			const items = [];
			const open = [];
			let fence = null;
			for (let k = 0; k < lines.length; k += 1) {
				const line = lines[k];
				const f = /^ {0,3}(`{3,}|~{3,})/u.exec(line);
				if (fence) { if (f && f[1].charAt(0) === fence.c && f[1].length >= fence.n && line.slice(f[0].length).trim() === '') fence = null; continue; }
				if (f) { fence = { c: f[1].charAt(0), n: f[1].length }; continue; }
				if (/^[ \t]*>/u.test(line)) continue;
				const m = DR_ITEM_LINE.exec(line);
				if (!m) {
					if (line.trim() !== '') { const width = drIndentWidth(/^[ \t]*/u.exec(line)[0]); while (open.length && open[open.length - 1].col > width) open.pop(); }
					continue;
				}
				const indent = drIndentWidth(m[1]);
				const col = indent + m[2].length + drIndentWidth(m[3]);
				while (open.length && open[open.length - 1].col > indent) open.pop();
				const parent = open.length ? open[open.length - 1] : null;
				const item = { line: k, indent, col, task: WW_TASK_PREFIX.test(m[4]), done: /^\[[xX]\]/u.test(m[4]), parent, children: [] };
				if (parent) parent.children.push(item);
				open.push(item);
				items.push(item);
			}
			return items;
		}
		const drTaskBracket = (line) => { const m = /^[ \t]*(?:[-*+]|\d{1,9}[.)])[ \t]+\[/u.exec(line); return m ? m[0].length - 1 : -1; }; // v1.0.129: where the bracket starts — read from the line, not counted from the marker's end ("-  [x]", two spaces, was rebuilt as "- [x]]")
		const drTaskIsDone = (line) => { const at = drTaskBracket(line); return at >= 0 && line.charAt(at + 1) !== ' '; };
		/** v1.0.108: parent and child tasks, after the item on line `k` was toggled (Obsidian's "automatic
		 * subtasks completion"). Its descendants take its state; then every ancestor that has task children is
		 * done exactly when all of them are — the nearest first, so a grandchild rolls up through its parent.
		 * Only `[ ]` ⇄ `[x]` change, in place: the lines keep their width, nothing else in the document moves.
		 * Returns the lines that changed (the toggled one is not among them). */
		function drTaskCascade(lines, k, items = null) {
			items = items ?? drTaskItems(lines); // v1.0.129: a caller that cascades many lines of ONE change hands the tree in — the toggles only flip `[ ]` / `[x]`, so the structure does not move under them (4000 toggled lines: 3.8 s → one parse)
			const target = items.find((it) => it.line === k);
			if (!target) return [];
			const changed = [];
			const set = (it, done) => { const l = lines[it.line]; const at = drTaskBracket(l); if (at < 0) return; lines[it.line] = l.slice(0, at) + '[' + (done ? 'x' : ' ') + ']' + l.slice(at + 3); changed.push(it.line); };
			const done = drTaskIsDone(lines[k]);
			const walk = (it) => { for (const c of it.children) { if (c.task && drTaskIsDone(lines[c.line]) !== done) set(c, done); walk(c); } };
			if (target.task) walk(target); // the toggled item's descendants follow it
			for (let p = target.parent; p; p = p.parent) {
				const kids = p.children.filter((c) => c.task);
				if (!kids.length || !p.task) continue;
				const all = kids.every((c) => drTaskIsDone(lines[c.line]));
				if (drTaskIsDone(lines[p.line]) !== all) set(p, all);
			}
			return changed;
		}
		function drTaskLine(line) {
			const at = drTaskBracket(line); // v1.0.129: the bracket's own place
			if (WW_TASK_LINE.test(line) && at >= 0) {
				const done = line.charAt(at + 1) !== ' ';
				return line.slice(0, at) + '[' + (done ? ' ' : 'x') + ']' + line.slice(at + 3); // `[ ]` ⇄ `[x]` — Obsidian's toggle: a done task unchecks, it never loses its checkbox (v1.0.99); what follows the bracket, spaces included, stays as it is
			}
			// v1.0.129 (the fourth review): only a CommonMark marker takes the task after it — "a.", "–", "•", "①" are paragraph text to
			// markdown, and the bracket used to be appended to them again on every press
			if (!/^[ \t]*(?:[-*+]|\d{1,9}[.)])[ \t]/u.test(line) || wwParseItem(line) === null) return '- [ ] ' + line;
			const pfx = wwMarkerEnd(line);
			return line.slice(0, pfx) + (wwParseItem(line).coreLen === pfx ? ' ' : '') + '[ ] ' + line.slice(pfx); // a bare marker takes its space (v1.0.91)
		}
		/** v1.0.123: a task written on an empty line — `prev` is the line above it ('' at the document's start or under a
	 * blank line), `rest` the document from the empty line's own line break on; `aboveBlock` / `belowBlock` say that the
	 * editor keeps that neighbour as ONE unit carrying more than a text line (a quote, a fence, a list item with lines under
	 * it). `listBlock`: the item under the empty line carries a structural line (a code block, a table…) — the editor shows
 * that list as one source block and the new task as one of ITS lines. The task is an
	 * item of its own; a blank line stays on a side where the neighbour cannot stand right next to it
	 * (the matrix was read in a real browser, and with markdown-it):
	 *  - above, when the line is no plain paragraph or list line: a quote, a heading, a fence, a rule or a setext line, a
	 *    table row, an indented line — the editor shows such a neighbour and the item as one source block. The task then
	 *    stands on the line UNDER the one that was clicked; the empty line stays above it. So too under such a list: the
	 *    task is one of its lines then, and the paragraph above is not glued to it as well.
	 *  - below, unless nothing, a blank line or a list item with text at the margin follows. A paragraph or a table row
	 *    would continue the new item's text and disappear into it; `===` would become its text; a heading, a quote, a
	 *    fence, a rule or an empty bullet renders as one block together with the item in the editor.
	 * Known and left as it is (Obsidian writes the same text): a line indented by two or more spaces under that empty line
	 * becomes the new task's content even with a blank line between — CommonMark keeps such a line with the item above.
	 * The same regard the first text typed on a blank line gets (v1.0.120). */
	function wwTaskGaps(prev, rest, aboveBlock = false, belowBlock = false, listBlock = false) {
		// `aboveBlock` / `belowBlock`: the editor keeps that neighbour as ONE unit that carries more than a text line (a quote, a
		// fence, a list item with lines under it) — the new task would become a line of that unit, not an item of its own
		const above = aboveBlock || listBlock || (prev !== '' && !/^ {0,3}(?:[-*+][ \t]+\S|\d{1,9}[.)][ \t]+\S)/u.test(prev)
			&& (/^ {0,3}(?:>|#{1,6}(?:[ \t]|$)|`{3,}|~{3,}|\|)/u.test(prev) || /^[ \t]*([-*_=])[ \t]*(?:\1[ \t]*)*$/u.test(prev) || /^ {4,}/u.test(prev) || /^\s*$/u.test(prev)));
		const below = belowBlock || (rest.charAt(0) === '\n' && !(rest.length < 2 || rest.charAt(1) === '\n' || /^\n(?:[-*+][ \t]+\S|1[.)][ \t]+\S)/u.test(rest))); // a list item with text AT THE MARGIN only: an indented one would sink under the new task as its child
		return { above, below };
	}
	/** ⌘⇧9 in the source editor: every selected line (the caret's line when nothing is selected) has its
		 * task state cycled; the selection follows the first and the last line's change of length. */
		function drTaskPlan(value, a, b) {
			const s = Math.min(a, b);
			const e = Math.max(a, b);
			const { lines, i, j } = drSelLines(value, a, b);
			const outs = lines.map((l, k) => (k >= i && k <= j && !(/^[ \t]{4,}\S/u.test(l) && wwParseItem(l) === null) ? drTaskLine(l) : l)); // v1.0.129: an indented code line is not made a task (it is no list and no paragraph — the same refusal as the heading command)
			if (outs.every((l, k) => l === lines[k])) return null;
			const taskTree = drTaskItems(outs);
			for (let k = i; k <= j; k += 1) if (outs[k] !== lines[k]) drTaskCascade(outs, k, taskTree); // v1.0.108: the parent / child rules follow every toggled line; markers keep their width, so the selection arithmetic below holds
			const lead = (k) => outs[k].length - lines[k].length;
			const off = (k) => lines.slice(0, k).reduce((n, l) => n + l.length + 1, 0);
			return { start: 0, end: value.length, text: outs.join('\n'), selStart: Math.max(0, s + (s >= off(i) ? lead(i) : 0)), selEnd: Math.max(0, e + (e >= off(j) ? lead(j) : 0)) };
		}
		function drTrimSel(value, s, e) {
			while (s < e && /\s/u.test(value[s])) s += 1;
			while (e > s && /\s/u.test(value[e - 1])) e -= 1;
			return [s, e];
		}
		function drUnwrapPlan(value, s, e, marker) {
			const m = marker.length;
			const sel = value.slice(s, e);
			// How long are the marker runs at the selection's edges (inside the selection, and just
			// outside it)? For a one-character marker an ODD run is the mark itself: `**x**` is bold,
			// so ⌘I adds italics (`***x***`) and does not take a star off each side; `***x***` is bold
			// plus italics, so ⌘I takes one off (`**x**`).
			const runAt = (text, from, step) => { let n = 0; while (n < text.length && text[from + step * n] === marker[0]) n += 1; return n; };
			const marked = (inside0, inside1, outside0, outside1) => (m === 1
				? (inside0 % 2 === 1 && inside1 % 2 === 1 && inside0 > 0) || (outside0 % 2 === 1 && outside1 % 2 === 1 && outside0 > 0)
				: (inside0 >= m && inside1 >= m) || (outside0 >= m && outside1 >= m));
			const inside = [runAt(sel, 0, 1), sel ? runAt(sel, sel.length - 1, -1) : 0];
			const outside = [runAt(value, s - 1, -1), runAt(value, e, 1)];
			if (sel.length >= 2 * m && marked(inside[0], inside[1], 0, 0)) return { start: s, end: e, text: sel.slice(m, sel.length - m), selStart: s, selEnd: e - 2 * m };
			if (marked(0, 0, outside[0], outside[1])) return { start: s - m, end: e + m, text: sel, selStart: s - m, selEnd: e - m };
			return null;
		}
		/** Toggle an inline format over the selection (⌘B / ⌘I / ⌘E / ⌘⇧X / ⌘⇧H and the selection bar):
		 * marked → unmarked, else marked. An empty selection gets an empty pair with the caret inside
		 * (bold keeps its typed-over placeholder). */
		function drFormatPlan(value, selA, selB, kind, placeholder = '') {
			const [s, e] = drTrimSel(value, Math.min(selA, selB), Math.max(selA, selB));
			const sel = value.slice(s, e);
			if (kind === 'code') {
				const backOut = s > 0 && value[s - 1] === '`' && value[e] === '`'; // the selection sits inside a code span
				if (backOut) return { start: s - 1, end: e + 1, text: sel, selStart: s - 1, selEnd: e - 1 };
				const wide = /^`` ([\s\S]*) ``$/u.exec(sel);
				const plain = wide ? null : /^`([^`]*)`$/u.exec(sel);
				if (wide || plain) { const inner = wide ? wide[1] : plain[1]; return { start: s, end: e, text: inner, selStart: s, selEnd: s + inner.length }; }
				if (!sel) return { start: s, end: e, text: '``', selStart: s + 1, selEnd: s + 1 };
				const pad = sel.includes('`');
				const text = pad ? '`` ' + sel + ' ``' : '`' + sel + '`';
				const open = pad ? 3 : 1;
				return { start: s, end: e, text, selStart: s + open, selEnd: s + open + sel.length };
			}
			const marker = DR_FMT[kind] ?? '**';
			const un = drUnwrapPlan(value, s, e, marker);
			if (un) return un;
			if (!sel) return { start: s, end: e, text: marker + placeholder + marker, selStart: s + marker.length, selEnd: s + marker.length + placeholder.length };
			return { start: s, end: e, text: marker + sel + marker, selStart: s + marker.length, selEnd: e + marker.length };
		}
		/** ⌘K: turn the selection into a link (a selected `[text](url)` goes back to its text).
		 * The URL slot is selected, ready to be typed or pasted over. */
		function drLinkPlan(value, selA, selB, url = '') {
			const s = Math.min(selA, selB), e = Math.max(selA, selB);
			const whole = /^\[([^\]]*)\]\(([^()]*)\)$/u.exec(value.slice(s, e));
			if (whole) return { start: s, end: e, text: whole[1], selStart: s, selEnd: s + whole[1].length };
			const at = e + 3;
			const target = url && /[()]/u.test(url) && !/^(?:[^()]|\([^()]*\))*$/u.test(url) ? `<${url}>` : url; // v1.0.129: an unbalanced parenthesis in the address — wrapped in <…>, the link would not parse (the same wrap as the paste's, v1.0.104)
			return { start: s, end: e, text: `[${value.slice(s, e)}](${target})`, selStart: at, selEnd: at + url.length };
		}
		/** A line that must not be given a heading marker: structural (table, rule, fence, setext),
		 * quote, list item or indented code. */
		function drNoHeading(line) {
			return WW_STRUCTURAL_RE.test(line) || /^ {0,3}>/u.test(line) || drIsListLine(line) || /^[ \t]{4,}\S/u.test(line);
		}
		/** Set (level 1–6) or remove (0) the ATX heading marker of the line holding `at`. */
		function drHeadingPlan(value, at, level) {
			const { start, end } = wwLineBounds(value, at);
			const line = value.slice(start, end);
			const cur = /^ {0,3}(#{1,6})([ \t]+)(.*)$/u.exec(line); // up to three spaces before the marker, as CommonMark reads it
			if (!cur && line.trim() !== '' && drNoHeading(line) || drTableAt(value, at)) return null; // a table row is not headed
			const after = value.slice(end + 1); // the line under it, and the rest
			const under = after.split('\n', 1)[0] ?? '';
			const underline = /^ {0,3}(?:=+|-+)[ \t]*$/u.test(under);
			// v1.0.129 (the fourth review): a setext heading — the line under this one is its row of = or - — is a heading too. ⌘1–6 turn
			// it into an ATX heading (the underline goes); ⌘0 takes the heading off and leaves the text, with a blank line where text
			// follows (the two lines would read as one paragraph). An ATX heading that is removed above a row of - gets that blank
			// line too: "# Title" + "---" is a heading and a rule, "Title" + "---" is a setext heading again.
			const setext = !cur && line.trim() !== '' && underline;
			const lead = (line.match(/^[ \t]{0,3}/u) ?? [''])[0].length;
			const body = cur ? cur[3] : setext ? line.slice(lead) : line;
			const prefix = level > 0 ? '#'.repeat(level) + ' ' : '';
			const bodyAt = Math.max(0, Math.min(body.length, at - start - (line.length - body.length)));
			const caret = start + prefix.length + bodyAt;
			const textFollows = (from) => { const l = value.slice(from).split('\n', 1)[0] ?? ''; return l.trim() !== ''; };
			if (setext) {
				const rest = end + 1 + under.length; // where the underline line ends (its own newline stays in the document)
				const after = value.length > rest && value.charAt(rest) === '\n' ? rest + 1 : value.length;
				return { start, end: rest, text: line.slice(0, lead) + prefix + body + (level === 0 && textFollows(after) ? '\n' : ''), selStart: caret, selEnd: caret, structural: true };
			}
			if (cur && level === 0 && cur[3].trim() !== '' && underline) return { start, end, text: line.slice(0, lead) + body + '\n', selStart: caret, selEnd: caret, structural: true }; // the rule under it stays a rule
			return { start, end, text: line.slice(0, lead) + prefix + body, selStart: caret, selEnd: caret, structural: true };
		}
		/** Toggle the blockquote marker of the line holding `at`. */
		function drQuotePlan(value, at) {
			const { start, end } = wwLineBounds(value, at);
			const line = value.slice(start, end);
			const m = /^ {0,3}>[ \t]?/u.exec(line);
			if (m) { const caret = start + Math.max(0, at - start - m[0].length); return { start, end, text: line.slice(m[0].length), selStart: caret, selEnd: caret, structural: true }; }
			if (line.trim() !== '' && (WW_STRUCTURAL_RE.test(line) || drIsListLine(line) || drTableAt(value, at))) return null; // … nor quoted
			const caret = start + Math.min(line.length, at - start) + 2;
			return { start, end, text: '> ' + line, selStart: caret, selEnd: caret, structural: true };
		}
		/** Trimmed content ranges [start, end] of the cells of one table row; null for a line
		 * without an unescaped pipe. Backslash escapes and code spans never split a cell. */
		function drTableCells(line) {
			const out = [];
			let cell = -1, i = 0, pipes = 0;
			while (i < line.length) {
				const ch = line[i];
				if (ch === '\\') { if (cell < 0) cell = i; i += 2; continue; }
				if (ch === '`') {
					const run = /^`+/u.exec(line.slice(i))[0];
					const close = line.indexOf(run, i + run.length);
					if (cell < 0) cell = i;
					if (close >= 0) { i = close + run.length; continue; }
				}
				if (ch === '|') { pipes += 1; if (cell >= 0 && (pipes > 0 || line.slice(cell, i).trim() !== '')) out.push([cell, i]); cell = -1; i += 1; continue; } // whitespace before the first pipe is indentation, not a cell
				if (cell < 0) cell = i;
				i += 1;
			}
			if (pipes === 0) return null;
			// a trailing pipe leaves no cell after it ("| a | b |": nothing past the last pipe)
			if (cell >= 0 && cell < line.length && line.slice(cell).trim() !== '') out.push([cell, line.length]); // whitespace after the last pipe is not a cell either
			return out.map(([a, b]) => {
				const t = line.slice(a, b);
				const lead = t.length - t.trimStart().length;
				return [a + lead, Math.max(a + lead, b - (t.length - t.trimEnd().length))];
			});
		}
		/** The pipe table the line holding `at` belongs to — { lines, offs, k, sepRow } — or null.
		 * `sepRow` is the delimiter row, `k` the caret's row. */
		function drTableAt(value, at) {
			const lines = value.split('\n');
			const offs = [];
			let o = 0;
			for (let k = 0; k < lines.length; k++) { offs.push(o); o += lines[k].length + 1; } // every row's start offset
			let k = 0;
			while (k < lines.length - 1 && at > offs[k] + lines[k].length) k += 1; // the caret at a line's end still belongs to that line
			if (!lines[k].includes('|')) return null;
			if (k + 1 < lines.length && drIsTableSep(lines[k + 1])) return { lines, offs, k, sepRow: k + 1 }; // the header row
			if (drIsTableSep(lines[k])) return k > 0 && lines[k - 1].includes('|') ? { lines, offs, k, sepRow: k } : null;
			for (let j = k - 1; j >= 0 && k - j <= 2000; j--) {
				if (drIsTableSep(lines[j])) return { lines, offs, k, sepRow: j };
				if (!lines[j].includes('|')) return null;
			}
			return null;
		}
		/** Selection for cell `col` of row `row`: its trimmed content when it has any, else the
		 * position just inside the cell. */
		function drCellSel(t, row, col) {
			const line = t.lines[row];
			const cells = drTableCells(line) ?? [];
			const c = cells[Math.max(0, Math.min(cells.length - 1, col))] ?? [line.length, line.length];
			const at = t.offs[row] + c[0];
			const end = t.offs[row] + c[1];
			return { selStart: at, selEnd: Math.max(at, end) };
		}
		/** An empty data row shaped like the table's header row. */
		function drNewTableRow(head) {
			const n = (drTableCells(head) ?? [[0, 0]]).length;
			const lead = /^\|/.test(head.trimStart()) ? '| ' : '';
			const trail = /\|$/.test(head.trimEnd()) ? ' |' : '';
			return { text: lead + Array(Math.max(1, n)).fill('').join(' | ') + trail, lead: lead.length };
		}
		/** Tab / ⇧Tab inside a table: move to the next / previous cell (the cell's content is
		 * selected, so typing replaces it). Tab past the last cell appends a row when `addRow`. */
		function drTableTabPlan(value, at, backward, addRow) {
			const t = drTableAt(value, at);
			if (!t) return null;
			const rows = [t.sepRow - 1];
			for (let j = t.sepRow + 1; j < t.lines.length && t.lines[j].includes('|') && !drIsTableSep(t.lines[j]); j++) rows.push(j);
			if (rows[0] < 0 || !t.lines[rows[0]].includes('|')) return null;
			const ri = Math.max(0, rows.indexOf(t.k));
			const onSep = t.k === t.sepRow;
			const cells = onSep ? [] : (drTableCells(t.lines[t.k]) ?? []);
			let col = -1;
			if (!onSep) {
				const caret = at - t.offs[t.k];
				col = cells.findIndex((c) => caret >= c[0] - 1 && caret <= c[1] + 1);
				if (col < 0) col = cells.findIndex((c) => caret < c[0]);
				if (col < 0) col = cells.length;
			}
			if (!backward) {
				if (!onSep && col + 1 < cells.length) return { start: 0, end: 0, text: '', ...drCellSel(t, t.k, col + 1) };
				if (ri + 1 < rows.length) return { start: 0, end: 0, text: '', ...drCellSel(t, rows[ri + 1], 0) };
				if (!addRow) return null;
				const last = rows[rows.length - 1];
				const row = drNewTableRow(t.lines[rows[0]]);
				const insertAt = t.offs[last] + t.lines[last].length;
				const at2 = insertAt + 1 + row.lead;
				return { start: insertAt, end: insertAt, text: '\n' + row.text, selStart: at2, selEnd: at2 };
			}
			if (!onSep && col - 1 >= 0) return { start: 0, end: 0, text: '', ...drCellSel(t, t.k, col - 1) };
			if (ri > 0) return { start: 0, end: 0, text: '', ...drCellSel(t, rows[ri - 1], (drTableCells(t.lines[rows[ri - 1]]) ?? []).length - 1) };
			return null;
		}
		/** ⌘⏎ inside a table: an empty row right after the caret's row, caret in its first cell. */
		function drTableRowPlan(value, at) {
			const t = drTableAt(value, at);
			if (!t) return null;
			const row = t.k <= t.sepRow ? t.sepRow : t.k; // the header and the delimiter row: the new row is the first data row, after the delimiter (it used to land between the two and break the table)
			if (row >= t.lines.length || !t.lines[row].includes('|')) return null;
			const r = drNewTableRow(t.lines[t.sepRow - 1]);
			const insertAt = t.offs[row] + t.lines[row].length;
			const at2 = insertAt + 1 + r.lead;
			return { start: insertAt, end: insertAt, text: '\n' + r.text, selStart: at2, selEnd: at2 };
		}
		/** The lines a selection touches. A selection ending right after a newline does not touch
		 * the next line; a trailing newline is not a line. */
		function drSelLines(value, a, b) {
			const lines = value.split('\n');
			const last = Math.max(0, lines.length - 1 - (lines[lines.length - 1] === '' ? 1 : 0)); // never negative: an empty value still has its (empty) line 0
			const lineOf = (off) => { let n = 0; for (let p = 0; p < off && p < value.length; p++) if (value[p] === '\n') n += 1; return n; };
			const s = Math.min(a, b), e = Math.max(a, b);
			const i = Math.min(last, lineOf(s));
			let j = lineOf(e);
			if (e > s && value[e - 1] === '\n') j -= 1;
			return { lines, last, i, j: Math.max(i, Math.min(last, j)) };
		}
		const drLineOffset = (lines, k) => lines.slice(0, k).reduce((n, l) => n + l.length + 1, 0);
		const drWhole = (nextLines, selStart, selEnd) => ({ start: 0, end: -1, text: nextLines.join('\n'), selStart, selEnd, structural: true, whole: true });
		/** ⌘⇧K: delete the selected lines; the caret lands where the line that takes their place begins. */
		function drDeleteLinesPlan(value, a, b) {
			const { lines, i, j } = drSelLines(value, a, b);
			const next = lines.slice(0, i).concat(lines.slice(j + 1));
			const at = Math.min(drLineOffset(next, i), next.join('\n').length); // no line takes their place: the caret lands at the end
			return drWhole(next, at, at);
		}
		/** ⌥↑ / ⌥↓: move the selected lines over the neighboring line. null at the document edge. */
		function drMoveLinesPlan(value, a, b, dir) {
			const { lines, last, i, j } = drSelLines(value, a, b);
			const block = lines.slice(i, j + 1);
			if (dir < 0) {
				if (i === 0) return null;
				const delta = -(lines[i - 1].length + 1);
				return drWhole(lines.slice(0, i - 1).concat(block, [lines[i - 1]], lines.slice(j + 1)), Math.max(0, Math.min(a, b) + delta), Math.max(0, Math.max(a, b) + delta));
			}
			if (j >= last) return null;
			const delta = lines[j + 1].length + 1;
			return drWhole(lines.slice(0, i).concat([lines[j + 1]], block, lines.slice(j + 2)), Math.min(a, b) + delta, Math.max(a, b) + delta);
		}
		/** ⇧⌘D: a copy of the selected lines right below them; the caret moves to the copy. */
		function drDuplicateLinesPlan(value, a, b) {
			const { lines, i, j } = drSelLines(value, a, b);
			const block = lines.slice(i, j + 1);
			const at = drLineOffset(lines, j + 1) + Math.max(0, Math.min(a, b) - drLineOffset(lines, i));
			return drWhole(lines.slice(0, j + 1).concat(block, lines.slice(j + 1)), at, at);
		}
		/** Selection offsets after per-line length changes: `adds[k]` is what line k grew (negative = shrank) at its start. */
		function drRemapSel(lines, adds, off) {
			let o = 0;
			for (let k = 0; k < lines.length; k++) {
				if (off <= o + lines[k].length) return o + Math.max(0, adds[k]) + Math.max(0, off - o - Math.max(0, -adds[k]));
				o += lines[k].length + adds[k] + 1;
			}
			return o;
		}
		/** Tab / ⇧Tab on plain text (the source editor): list lines indent one nesting level
		 * (4 spaces, like the WYSIWYG gestures), other lines take two spaces at the caret;
		 * ⇧Tab cuts up to 4 leading spaces per selected line. null when there is nothing to do. */
		function drIndentPlan(value, a, b, outdent) {
			const s = Math.min(a, b), e = Math.max(a, b);
			const { lines, i, j } = drSelLines(value, a, b);
			if (outdent) { // ⇧Tab: up to 4 leading spaces off every selected line; nothing to take off → no-op
				const adds = lines.map((l, k) => ((k >= i && k <= j) ? -Math.min(4, (l.match(/^[ \t]*/) ?? [''])[0].length) : 0));
				return adds.some((x) => x < 0) ? drWhole(lines.map((l, k) => l.slice(-adds[k])), drRemapSel(lines, adds, s), drRemapSel(lines, adds, e)) : null;
			}
			const items = lines.slice(i, j + 1).map(wwParseItem);
			if (items.some((it) => it !== null)) { // list lines take one nesting level (4 spaces, like the WYSIWYG gestures)
				const adds = lines.map((l, k) => ((k >= i && k <= j && items[k - i] !== null) ? 4 : 0));
				return drWhole(lines.map((l, k) => (adds[k] ? '    ' + l : l)), drRemapSel(lines, adds, s), drRemapSel(lines, adds, e));
			}
			if (s === e) return { start: s, end: e, text: '  ', selStart: s + 2, selEnd: s + 2 }; // the caret: two spaces here
			if (e > s && value.slice(s, e).includes('\n')) return null; // a multi-line selection of plain lines: nothing to indent
			const adds = lines.map((l, k) => (k === i ? 2 : 0)); // a selection on one plain line: the line is indented, the text is kept
			return drWhole(lines.map((l, k) => (adds[k] ? '  ' + l : l)), drRemapSel(lines, adds, s), drRemapSel(lines, adds, e));
		}
		/** After a keystroke: the caret has just completed an OPENING fence (``` or ~~~) at a line
		 * start that nothing closes later in `value`. Returns that fence. */
		function drFenceOpened(value, caret) {
			const m = /(?:^|\n)[ \t]{0,3}(`{3,}|~{3,})$/u.exec(value.slice(0, caret));
			if (!m) return null;
			const head = value.slice(0, caret);
			const re = /^[ \t]{0,3}(`{3,}|~{3,})(.*)$/gm;
			let open = null;
			let mm;
			while ((mm = re.exec(head))) {
				if (!open) open = mm[1];
				else if (mm[1][0] === open[0] && mm[1].length >= open.length && mm[2].trim() === '') open = null;
			}
			if (open !== m[1]) return null;
			const close = new RegExp('^[ \\t]{0,3}' + (m[1][0] === '`' ? '`' : '~') + '{' + m[1].length + ',}[ \\t]*$', 'm');
			return close.test(value.slice(caret)) ? null : m[1];
		}
		/** Offsets of every occurrence of `needle` in `text`, found on the ORIGINAL text (a
		 * case-insensitive match must not run on a lowercased copy: some characters change length). */
		function drFindAll(text, needle, matchCase, cap = 5000) {
			const out = [];
			if (!needle) return out;
			let re;
			try { re = new RegExp(drReEscape(needle), matchCase ? 'g' : 'gi'); } catch { return out; }
			let m;
			while ((m = re.exec(text)) !== null) {
				out.push(m.index);
				if (out.length >= cap) break;
				re.lastIndex = m.index + Math.max(1, m[0].length);
			}
			return out;
		}
		/** Replace the match at `onlyAt` (null: every match) with `repl`, taken literally. */
		function drReplacePlan(text, needle, repl, matchCase, onlyAt) {
			if (!needle) return null;
			let re;
			try { re = new RegExp(drReEscape(needle), matchCase ? 'g' : 'gi'); } catch { return null; }
			const parts = [];
			let last = 0;
			let count = 0;
			let first = -1;
			let lastLen = 0;
			let m;
			while ((m = re.exec(text)) !== null) {
				if (onlyAt == null || m.index === onlyAt) {
					if (count === 0) first = m.index;
					parts.push(text.slice(last, m.index), repl);
					lastLen = m[0].length;
					last = m.index + m[0].length;
					count += 1;
					if (onlyAt != null) break;
				}
				re.lastIndex = m.index + Math.max(1, m[0].length);
			}
			if (count === 0) return null;
			parts.push(text.slice(last));
			return { text: parts.join(''), count, at: first, lastEnd: last + (repl.length - lastLen) }; // where the last replacement ended, in the new text
		}
		/** Words and non-space characters; each CJK character counts as one word. */
		function drCountWords(text) {
			if (!text) return { words: 0, chars: 0 };
			// `3.14` is one word; a Han character is one word on its own. v1.0.126 (a reader's count): Han characters are letters to
			// `\p{L}`, so "2026年12月01日" matched as ONE run and counted as one word — the run stops at every CJK character.
			// v1.0.129 (the fourth review): counted in two passes, each one `match` — the alternation under `exec` made one
			// match object per Han character (300,000 for 512K of Chinese: 17–28 ms after every typing pause).
			const words = (text.match(DR_WORD_CJK_RE) ?? []).length + (text.match(DR_WORD_RUN_RE) ?? []).length;
			const chars = text.length - (text.match(/\s/gu) ?? []).length; // v1.0.104: one pass (512 KB: 14 ms → 2 ms)
			return { words, chars };
		}
		/** v1.0.129: a value computed on first use and kept — for work a render hands on but only a key press needs. */
	const drLazy = (fn) => { let value; let has = false; return () => { if (!has) { value = fn(); has = true; } return value; }; };
	/** Escape for a double-quoted attribute selector. The stylesheet constant further up is
		 * called `CSS` and shadows the global one, so `CSS.escape` is not reachable here (it threw
		 * a TypeError on every anchor click — found by the v1.0.90 review). */
		const drCssEscape = (id) => String(id).replace(/["\\]/g, '\\$&');
		/** v1.0.129: the word count's two expressions — one CJK character is one word; a run of other letters, digits and
		 * underscores is one word (`3.14`, `a.b`), and a run never contains a CJK character (v1.0.126). Together they cover
		 * exactly what the earlier single alternation matched. */
		const DR_WORD_CJK_RE = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/gu;
		const DR_WORD_RUN_RE = /(?:(?![\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}])[\p{L}\p{N}_])+(?:\.(?:(?![\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}])[\p{L}\p{N}_])+)*/gu;

		/** Is the line holding `at` inside an unclosed fenced code block? The source editor has one
		 * textarea for the whole document: formats and headings must not reach into code. */
		let drFenceCache = null; // { value, opens } — `opens[k]`: a fence is open at the START of line k (the last entry: at the end)
		/** v1.0.129 (the fourth review): computed once per text. The source editor asked three times per keystroke (keydown, the
		* autocomplete after input, Tab), each time slicing the prefix and testing every line: 10 ms per keystroke at 2 MB. */
		function drFenceOpens(value) {
			if (drFenceCache?.value === value) return drFenceCache.opens;
			const lines = value.split('\n');
			const opens = new Array(lines.length + 1);
			let open = null;
			for (let k = 0; k < lines.length; k += 1) {
				opens[k] = open !== null;
				const m = /^ {0,3}(`{3,}|~{3,})(.*)$/u.exec(lines[k]);
				if (!m) continue;
				if (!open) open = m[1];
				else if (m[1][0] === open[0] && m[1].length >= open.length && m[2].trim() === '') open = null;
			}
			opens[lines.length] = open !== null;
			drFenceCache = { value, opens };
			return opens;
		}
		function drInFence(value, at) {
			const lines = drFenceOpens(value);
			let k = 0; // the line holding `at`
			for (let i = 0; i < at && k < lines.length - 1; i += 1) if (value.charCodeAt(i) === 10) k += 1;
			return lines[k + 1] === true; // the state at the END of that line: the opening fence's own line is inside the fence, as before
		}

		/** `v` came from `prev` by typing the characters that end at `caret`, and they complete
		 * `fence` — backtick by backtick, not only when the whole fence arrives in one input event. */
		function drFenceTyped(prev, v, caret, fence) {
			const d = v.length - prev.length;
			if (d <= 0 || d > fence.length || caret < d) return false;
			return v.slice(0, caret - d) + v.slice(caret) === prev && fence.endsWith(v.slice(caret - d, caret));
		}


		/** Keyboard → editing command, or null. `hasSel`: a non-collapsed selection (⌘E is inline
		 * code then). Formats and headings are off inside code; line operations work there.
		 *
		 * v1.0.91 — a second modifier family. On macOS / Windows Desktop DSH dispatches its own
		 * bindings BEFORE any editor gets the key (⌘B toggles the sidebar, ⌘K searches sessions —
		 * both verified against the installed shortcuts registry), ⌘⏎ is one of its fixed inputs,
		 * and a global shortcut of another app never arrives at all (⇧⌘D and ⇧⌘H on the reporting
		 * machine). So on a Mac the commands whose keys collided also answer to ⌃⇧: ⌃⇧B bold,
		 * ⌃⇧K link, ⌃⇧H highlight, ⌃⇧D duplicate line, ⌃⇧. blockquote; ⌥⏎ inserts a table row.
		 * The old keys still work wherever they do reach the editor. Off the Mac Ctrl is the
		 * primary modifier, so the defaults stay as they were there. */
		function drIsMac() {
			try { return /Mac|iPhone|iPad|iPod/i.test(navigator.platform || navigator.userAgent || ''); } catch { return false; }
		}
		// v1.0.109: the five editing commands that collide with DSH's own shortcuts on macOS can be rebound (⚙ and the
		// standard settings page). A binding is a spec string — "Ctrl+Shift+B": Ctrl / Alt / Shift / Cmd / + a key.
		const DR_REBINDABLE = ['bold', 'link', 'highlight', 'duplicate-line', 'quote'];
		const DR_KEY_DEFAULTS = { bold: 'Ctrl+Shift+B', link: 'Ctrl+Shift+K', highlight: 'Ctrl+Shift+H', 'duplicate-line': 'Ctrl+Shift+D', quote: 'Ctrl+Shift+.' };
		const DR_KEY_RESERVED = ['Cmd+B', 'Cmd+K', 'Cmd+Return', 'Alt+Cmd+F']; // DSH's own on the Desktop: the sidebar, the session search, the fixed input, replicate
		const DR_KEY_LABEL = { bold: 'panel.fmtBold', link: 'panel.fmtLink', highlight: 'panel.fmtHighlight', 'duplicate-line': 'panel.editKeyDuplicateLine', quote: 'panel.editKeyQuote' };
		const DR_KEY_CODE = { b: 'KeyB', k: 'KeyK', h: 'KeyH', d: 'KeyD', '.': 'Period', ',': 'Comma', ';': 'Semicolon', '/': 'Slash', "'": 'Quote', '[': 'BracketLeft', ']': 'BracketRight', '\\': 'Backslash', '-': 'Minus', '=': 'Equal', '`': 'Backquote' };
		const DR_KEY_NAMED = { Enter: 'Return', ' ': 'Space', ArrowUp: 'Up', ArrowDown: 'Down', ArrowLeft: 'Left', ArrowRight: 'Right', Escape: 'Esc', Tab: 'Tab', Backspace: 'Backspace', Delete: 'Delete', Home: 'Home', End: 'End', PageUp: 'PageUp', PageDown: 'PageDown' };
		const DR_KEY_GLYPH = { Ctrl: '⌃', Alt: '⌥', Shift: '⇧', Cmd: '⌘', Return: '⏎', Space: '␣', Up: '↑', Down: '↓', Left: '←', Right: '→', Esc: '⎋', Home: '↖', End: '↘', PageUp: '⇞', PageDown: '⇟' };
		/** The bindings in effect: the rebindable five by settings (Mac only), everything else fixed. */
		function drEditKeys(draft) {
			const st = draft ?? getSettings();
			const out = { ...DR_KEY_DEFAULTS };
			if (drIsMac() && st.editKeys && typeof st.editKeys === 'object') for (const c of DR_REBINDABLE) if (typeof st.editKeys[c] === 'string' && st.editKeys[c]) out[c] = st.editKeys[c];
			return out;
		}
		function drKeyParse(spec) {
			const parts = String(spec ?? '').split('+');
			const key = (parts.pop() ?? '').toLowerCase();
			return { key, ctrl: parts.includes('Ctrl'), meta: parts.includes('Cmd'), alt: parts.includes('Alt'), shift: parts.includes('Shift') };
		}
		function drKeyMatches(e, spec) {
			const p = drKeyParse(spec);
			if (!p.key) return false;
			if (!!e.ctrlKey !== p.ctrl || !!e.metaKey !== p.meta || !!e.altKey !== p.alt || !!e.shiftKey !== p.shift) return false;
			const low = typeof e.key === 'string' && e.key.length === 1 ? e.key.toLowerCase() : e.key;
			if (low === p.key) return true;
			const code = DR_KEY_CODE[p.key]; // ⇧ turns a letter into a symbol on some layouts: the physical key answers as well
			return !!code && e.code === code;
		}
		/** A pressed combination as a stored spec, or null when it cannot be one (a modifier alone, a key without ⌘ / ⌃, an unnamed key). */
		function drKeyFromEvent(e) {
			const k = e.key;
			if (['Meta', 'Control', 'Alt', 'Shift', 'Dead', 'Compose', 'Process', 'Unidentified', 'CapsLock', 'Fn'].includes(k)) return null;
			if (!(e.metaKey || e.ctrlKey)) return null;
			const key = DR_KEY_NAMED[k] ?? (k.length === 1 ? k.toUpperCase() : null);
			if (!key) return null;
			return [e.ctrlKey ? 'Ctrl' : '', e.altKey ? 'Alt' : '', e.shiftKey ? 'Shift' : '', e.metaKey ? 'Cmd' : '', key].filter(Boolean).join('+');
		}
		/** "Ctrl+Shift+B" as this machine writes keys: ⌃⇧B on a Mac, the spec itself elsewhere. */
		const drKeyGlyph = (spec) => (drIsMac() ? String(spec).split('+').map((part) => DR_KEY_GLYPH[part] ?? part).join('') : String(spec));
		/** v1.0.91: the key of a selection-bar format on this machine (the labels are translated; the key is not). v1.0.109: bold / highlight / link follow a rebinding. */
		function drKeyHint(kind) {
			if (DR_REBINDABLE.includes(kind)) return drKeyGlyph(drEditKeys()[kind]);
			return drIsMac() ? { italic: '⌘I', strike: '⌘⇧X', code: '⌘E' }[kind] ?? '' : { italic: 'Ctrl+I', strike: 'Ctrl+Shift+X', code: 'Ctrl+E' }[kind] ?? '';
		}
		function drCommandKey(e, inCode, hasSel) {
			if (e.isComposing || e.nativeEvent?.isComposing || e.keyCode === 229) return null;
			const k = e.key;
			const low = k.length === 1 ? k.toLowerCase() : k;
			// Shift turns letters into symbols on some layouts, so the physical key code answers as
			// well as the character (letters only — digits keep their own ⌘⇧7/8 branch).
			const code = typeof e.code === 'string' ? e.code : '';
			const is = (key, keyCode) => low === key || code === keyCode;
			const mod = e.metaKey || e.ctrlKey;
			const keys = drEditKeys(); // v1.0.109: a rebound command answers to its new key first
			const stock = DR_REBINDABLE.filter((c) => keys[c] === DR_KEY_DEFAULTS[c]);
			if (!inCode) for (const c of DR_REBINDABLE) if (keys[c] !== DR_KEY_DEFAULTS[c] && drKeyMatches(e, keys[c])) return c;
			if (e.altKey) { // ⌥↑ / ⌥↓ move the line; ⌥⏎ inserts a table row
				if (mod || e.shiftKey) return null;
				return k === 'ArrowUp' ? 'move-up' : k === 'ArrowDown' ? 'move-down' : k === 'Enter' ? 'table-row' : null;
			}
			if (e.ctrlKey && e.shiftKey && !e.metaKey && drIsMac()) { // ⌃⇧ on a Mac — clear of DSH's own bindings
				if (inCode) return null;
				if (stock.includes('bold') && is('b', 'KeyB')) return 'bold'; // v1.0.109: a rebound command no longer answers to the old key
				if (stock.includes('link') && is('k', 'KeyK')) return 'link';
				if (stock.includes('highlight') && is('h', 'KeyH')) return 'highlight';
				if (stock.includes('duplicate-line') && is('d', 'KeyD')) return 'duplicate-line';
				if (stock.includes('quote') && (k === '.' || k === '>' || code === 'Period')) return 'quote'; // ⇧ turns the period into `>`
				return null;
			}
			if (!mod) return null;
			if (e.shiftKey) {
				if (is('d', 'KeyD')) return 'duplicate-line';
				if (is('k', 'KeyK')) return 'delete-line';
				if (inCode) return null;
				if (code === 'Digit9' || k === '9' || k === '(' || k === '（') return 'task'; // ⌘⇧9: the task state of the line(s)
								if (is('x', 'KeyX')) return 'strike';
				if (is('h', 'KeyH')) return 'highlight';
				if (k === '.' || code === 'Period') return 'quote';
				if (k === 'Enter') return 'table-row';
				return null; // ⌘⇧B and ⌘⇧7/8 keep their own branches
			}
			if (inCode) return null;
			if (is('b', 'KeyB')) return 'bold';
			if (is('i', 'KeyI')) return 'italic';
			if (is('e', 'KeyE')) return hasSel ? 'code' : null;
			if (is('k', 'KeyK')) return 'link';
			if (k === 'Enter') return 'table-row'; // ⌘⏎ in a table: a new row
			if (k >= '1' && k <= '6') return 'heading';
			if (k === '0') return 'heading';
			return null;
		}
		/** Run a text-level command over `value` with the selection `selA`–`selB`; `arg` is the
		 * heading level. null = nothing to do here. */
		function drRunTextCommand(cmd, value, selA, selB, arg) {
			const s = Math.min(selA, selB);
			const e = Math.max(selA, selB);
			if (DR_LINE_OPS.has(cmd) && !value.trim()) return null; // nothing on this unit to move, copy or delete (the pane handles a real line itself)
			switch (cmd) {
				case 'bold': case 'italic': case 'strike': case 'highlight': case 'code':
					if (e > s && value.slice(s, e).includes('\n')) return null; // inline formats stay on one line
					return drFormatPlan(value, s, e, cmd, cmd === 'bold' ? '粗体' : '');
				case 'link': return drLinkPlan(value, s, e, '');
				case 'heading': return drHeadingPlan(value, s, arg);
				case 'quote': return drQuotePlan(value, s);
				case 'delete-line': return drDeleteLinesPlan(value, s, e);
				case 'move-up': case 'move-down': return drMoveLinesPlan(value, s, e, cmd === 'move-up' ? -1 : 1);
				case 'duplicate-line': return drDuplicateLinesPlan(value, s, e);
				case 'table-row': return drTableRowPlan(value, s);
							case 'task': return drTaskPlan(value, s, e);
				default: return null;
			}
		}
		/** The value a plan produces. */
		function drPlanValue(value, plan) {
			return plan.whole ? plan.text : value.slice(0, plan.start) + plan.text + value.slice(plan.end);
		}
		/** Apply a plan to a live textarea — the DOM first (the caller then hands `el.value` on),
		 * then the selection. */
		function drApplyPlan(el, plan) {
			if (drPlanValue(el.value, plan) !== el.value) el.setRangeText(plan.text, plan.whole ? 0 : plan.start, plan.whole ? el.value.length : plan.end, 'end');
			try { el.setSelectionRange(plan.selStart, plan.selEnd); } catch { /* detached */ }
		}
		/** Replace a textarea's whole value so the browser's own ⌘Z records the edit (execCommand),
		 * then place the selection. Without execCommand (jsdom) the value is set directly and
		 * `onValue` is called by hand. Returns whether the input event already reached React. */
		function drCommitArea(el, next, selStart, selEnd, onValue) {
			const prev = el.value;
			if (next === prev) { try { el.setSelectionRange(selStart, selEnd); } catch { /* detached */ } return false; }
			const scrollTop = el.scrollTop; // replacing text would otherwise scroll the editor back to its top
			// Only the changed window goes through the browser: a browser undo restores the selection the
			// command had — selecting the WHOLE value first made every ⌘Z select the whole document, and
			// the next keystroke replaced it (review finding).
			let a = 0;
			const maxA = Math.min(prev.length, next.length);
			while (a < maxA && prev.charCodeAt(a) === next.charCodeAt(a)) a += 1;
			let z = 0;
			const maxZ = maxA - a;
			while (z < maxZ && prev.charCodeAt(prev.length - 1 - z) === next.charCodeAt(next.length - 1 - z)) z += 1;
			let viaCommand = false;
			if (typeof document.execCommand === 'function') {
				try {
					el.focus({ preventScroll: true });
					el.setSelectionRange(a, prev.length - z);
					viaCommand = document.execCommand('insertText', false, next.slice(a, next.length - z));
				} catch { viaCommand = false; }
			}
			if (!viaCommand || el.value !== next) { // no execCommand (jsdom), or the browser declined: set the value directly
				if (el.value !== prev) { try { el.setSelectionRange(0, 0); } catch { /* detached */ } el.setRangeText(prev, 0, el.value.length, 'end'); }
				el.setRangeText(next, 0, prev.length, 'end');
				onValue(next);
			}
			el.scrollTop = scrollTop;
			try { el.setSelectionRange(selStart, selEnd); } catch { /* detached */ }
			return viaCommand;
		}

		/** The textarea that replaces the block being edited. Auto-grows to its
		 * content; consumes a pending caret ({rel, len}) and the rendered
		 * block's captured geometry so the switch does not move any surrounding
		 * content. The keydown layer carries the multi-level list gestures
		 * ported from the sibling composer-lists plugin. */
		function WWBlockEditor({ text, onChange: onChangeProp, busy, pending, box, label, onUndo, onRedo, unitKind = 'plain', unitIdx, onSplit: onSplitProp, onExit, onVertical: onVerticalProp, onJoin, onImageFile, onExpandSelection, onDeleteLine, onMoveLine, onDuplicateLine, onKillLine, onToggleTask, onDropFiles, onAutocomplete, ownStep, snapshot, formatRef, onDocEdge, tabWin: tabWinProp, caretNonce, lines, line = 0, onLine, onComposition }) {
			const ref = useRef(null);
			const pendingRef = useRef(pending);
			pendingRef.current = pending;
			const [geom] = useState(() => {
				const g = box?.current ?? null;
				if (box) box.current = null;
				return g;
			});
			/** v1.0.50: an active list item splits its line STRUCTURALLY. The
			 * textarea holds the CONTENT only; a fixed-width marker span (see
			 * CSS .dr-ww-item-marker) stands in for the source marker, so the
			 * content column equals the rendered items' text column by box
			 * model. v1.0.48/49 measured the marker's glyph width and offset
			 * the textarea by it — every measurement engine returned 0 in the
			 * user's webview and the line slid right; alignment must not
			 * depend on font metrics. The gestures below keep speaking RAW
			 * line coordinates (R = prefix + el.value); commitRaw maps back. */
			// v1.0.72: LINE-SCOPED item editor. A multi-line list item (its text wraps onto
			// continuation lines) hands this editor ONE source line (`text`), the unit's other
			// lines (`lines`) and the caret line's index (`line`). The textarea shows that line
			// WITHOUT its non-content prefix — the marker on the item's own line, the leading
			// whitespace on a continuation line (the whole-item textarea of v1.0.71 displayed
			// those 16 spaces and pushed the line's text to the right). The pane keeps speaking
			// UNIT coordinates: the wrappers below re-embed the edited line into the unit text
			// and shift carets by the line's offset, so every gesture further down is unchanged
			// code operating on a one-line "unit". Without `lines` everything passes straight
			// through (single-line items, plain/para/quote editors, the whole-item fallback).
			const scoped = Array.isArray(lines) && lines.length > 1 && unitKind === 'item';
			const kLine = scoped ? Math.max(0, Math.min(lines.length - 1, line)) : 0;
			const lineOff = scoped ? wwLineStart(lines, kLine) : 0;
			const pfxLen0 = unitKind === 'item' ? (scoped ? wwLinePrefix(text, kLine) : wwMarkerEnd(text)) : 0;
			// v1.0.91: a bare marker — "3." or "-" with nothing after it — takes a space as soon as something is typed.
			// "3.8" is no list item: the unit tree and markdown-it's diverged, the list fell back to a whole-block
			// editor, and the next Enter glued a second marker onto the first line (fuzz r66, seed 21).
			const markerInfo = unitKind === 'item' ? wwParseItem(scoped ? (lines[kLine] ?? '') : text) : null;
			const bareMarker = !!markerInfo && markerInfo.coreLen === pfxLen0;
			const pfxBase = bareMarker ? pfxLen0 + 1 : pfxLen0;
			const contLine = scoped && kLine > 0; // a continuation line of the item, not its marker line
			// v1.0.93: a task item's "[ ] " / "[x] " is chrome like its marker — the checkbox stands for it, so the
			// textarea holds the text alone and the rendered and the edited row keep the same text column
			const taskPrefix = unitKind === 'item' && !contLine ? (WW_TASK_PREFIX.exec(text.slice(pfxBase))?.[0] ?? '') : '';
			const pfxLen = pfxBase + taskPrefix.length;
			const prefix = text.slice(0, pfxLen0) + (bareMarker ? ' ' : '') + taskPrefix; // a bare marker's space is not in the text yet
			const vText = text.slice(pfxLen);
			const acAfter = (e) => { const el = e.currentTarget; onAutocomplete?.(el, { code: unitKind === 'plain' || geom?.extra?.whiteSpace === 'pre', apply: (from, to, text) => { ownStep?.(); el.setRangeText(text, from, to, 'end'); onChange(pfxLen ? prefix + el.value : el.value); } }); }; // v1.0.102: `[[` offers the library's notes
			const unitLines = lines; // the Tab gesture block below declares a local `lines` (the textarea's): read the unit's through this alias
			const lineBase = lineOff + pfxLen; // unit-relative offset of the text the textarea shows
			/** the unit text with the edited line replaced by `next` (raw line coordinates) */
			const embed = (next) => (scoped ? lines.slice(0, kLine).join('\n') + (kLine > 0 ? '\n' : '') + next + (kLine < lines.length - 1 ? '\n' + lines.slice(kLine + 1).join('\n') : '') : next);
			const onChange = (next) => onChangeProp(embed(next));
			const onSplit = onSplitProp ? (next, at, opts) => onSplitProp(embed(next), lineOff + at, opts) : undefined; // v1.0.114: opts rides along (dedentTo)
			const onVertical = onVerticalProp ? (dir, col, at, origin) => onVerticalProp(dir, col, lineOff + at, origin) : undefined;
			/** v1.0.90: run one editing command on this editor — the keyboard shortcuts and the
			 * selection bar share it. The plan lands on the textarea in its own coordinates; the
			 * onChange / onSplit wrappers map it back to the unit (and re-split when the shape changed). */
			const runCommand = (cmd, arg) => {
				const el = ref.current;
				if (!el || busy) return false;
				const plan = drRunTextCommand(cmd, el.value, el.selectionStart, el.selectionEnd, arg);
				if (!plan) return false;
				ownStep?.();
				snapshot?.(); // the undo snapshot sees the caret where it was before the command moved the selection
				drApplyPlan(el, plan);
				if (plan.structural && onSplit) onSplit(pfxLen ? prefix + el.value : el.value, plan.selStart + pfxLen);
				else onChange(pfxLen ? prefix + el.value : el.value);
				wwGesture('cmd', { cmd, unit: unitKind, structural: !!plan.structural });
				return true;
			};
			const format = (kind) => (geom?.extra?.whiteSpace === 'pre' ? false : runCommand(kind)); // never inside code
			useEffect(() => {
				if (!formatRef) return undefined;
				formatRef.current = format; // re-registered after every render: the closure is always the current one
				return () => { if (formatRef.current === format) formatRef.current = null; };
			});
			/** v1.0.72: text with line breaks for a line-scoped editor: splice it into the textarea
			 * at the caret and commit through onSplit at once (false = nothing to do) */
			const insertLines = (txt, el) => {
				if (!scoped || typeof txt !== 'string' || !txt.includes('\n') || !onSplit) return false;
				const s = el.selectionStart ?? el.value.length;
				const en = el.selectionEnd ?? s;
				el.setRangeText(txt, s, en, 'end');
				wwGesture('paste', { caret: el.selectionStart, lines: txt.split('\n').length }); // v1.0.59 gesture trail
				onSplit(prefix + el.value, pfxLen + el.selectionStart);
				return true;
			};
			const textRef = useRef(text);
			textRef.current = text;
			useEffect(() => {
				const el = ref.current;
				if (!el) return;
				el.focus({ preventScroll: true }); // focus() must not scroll: it caused the jump/flicker on activation
				const p = pendingRef.current?.current;
				let caret = vText.length;
				if (p && typeof p.rel === 'number') {
					caret = Math.max(0, Math.min(vText.length, p.rel - lineBase));
					el.setSelectionRange(caret, caret + Math.max(0, p.len ?? 0));
					pendingRef.current.current = null;
				} else {
					el.setSelectionRange(caret, caret);
				}
				const raf = el.ownerDocument?.defaultView?.requestAnimationFrame
					?? (() => (cb) => setTimeout(cb, 0));
				raf(() => {
					const scroller = el.closest('.dr-scroll');
					if (!scroller) return;
					const caretTop = measureTextareaTop(el, vText, caret) ?? 0;
					const elTop = el.getBoundingClientRect().top - scroller.getBoundingClientRect().top;
					const caretY = elTop + caretTop + scroller.scrollTop;
					if (caretY < scroller.scrollTop + 8) scroller.scrollTop = Math.max(0, caretY - 48);
					else if (caretY > scroller.scrollTop + scroller.clientHeight - 28) scroller.scrollTop = caretY - scroller.clientHeight + 64;
				});
				// v1.0.52 diagnostic: the REAL geometry after the first paint —
				// alignment is structural (flex li + fixed-width marker span),
				// so if this dump disagrees with the fixture's numbers the
				// stylesheet itself is being overridden in this webview.
				// v1.0.56 (audit P1): the probe costs 5 rects + 3 style
				// resolves per activation — the WHOLE body is gated by the
				// diag flag, not just the log line
				if (unitKind === 'item' && wwDiagEnabled()) raf(() => {
					try {
						const li = el.closest('li');
						const span = li?.querySelector('.dr-ww-item-marker') ?? null;
						const list = el.closest('ul,ol');
						const rl = (x) => (x ? Math.round(x.getBoundingClientRect().left * 10) / 10 : null);
						const rw = (x) => (x ? Math.round(x.getBoundingClientRect().width * 10) / 10 : null);
						const cli = li ? getComputedStyle(li) : null;
						const cta = getComputedStyle(el);
						const cul = list ? getComputedStyle(list) : null;
						wwDiag('[doc-reader] item geo', JSON.stringify({
							liDisplay: cli?.display ?? null, liML: cli?.marginLeft ?? null,
							ulPad: cul?.paddingLeft ?? null, ulFont: cul?.fontSize ?? null,
							liFont: cli?.fontSize ?? null, taFont: cta.fontSize,
							liL: rl(li), spanL: rl(span), spanW: rw(span),
							taL: rl(el), taML: cta.marginLeft, taW: rw(el),
							caret, pfxLen,
						}));
					} catch (err) { wwDiag('[doc-reader] item geo failed', String(err)); }
				});
			}, []); // mount only: caret is placed once per activation
			const caretSeen = useRef({ unitIdx, caretNonce }); // v1.0.71
			const wantSel = useRef(null); // v1.0.72: the caret parked for ANOTHER line of the unit (placed once that line is the edited one)
			useLayoutEffect(() => {
				// v1.0.71: a DEGRADED list group keeps THIS one instance while the active unit
				// inside the block changes (one textarea, many units). The mount effect never
				// runs again, so a caret the pane parked for the new unit was silently ignored.
				// For ordinary units unitIdx never changes. On MOUNT this must stay out of the
				// way: layout effects run BEFORE passive ones, so consuming the entry here
				// made the mount effect find nothing and park the caret at the END.
				// (unitIdx changes inside a degraded group; caretNonce changes on undo/redo)
				if (caretSeen.current.unitIdx === unitIdx && caretSeen.current.caretNonce === caretNonce) return;
				caretSeen.current = { unitIdx, caretNonce };
				const el = ref.current;
				const p = pendingRef.current?.current;
				if (!el || !p || typeof p.rel !== 'number') return;
				wantSel.current = null;
				// v1.0.72: the caret belongs to ANOTHER line of this item — switch the line first
				// (the parent re-renders this editor on it); the effect below then places the caret
				const kWant = scoped ? wwLineAt(lines, p.rel) : kLine;
				if (kWant !== kLine) { wantSel.current = p; onLine?.(kWant); return; }
				const caret = Math.max(0, Math.min(vText.length, p.rel - lineBase));
				el.focus({ preventScroll: true });
				el.setSelectionRange(caret, caret + Math.max(0, p.len ?? 0));
				pendingRef.current.current = null;
			}, [unitIdx, caretNonce]);
			useLayoutEffect(() => {
				// v1.0.72: a caret parked for a line switch lands here, once that line is the edited one
				const p = wantSel.current;
				if (!p) return;
				const el = ref.current;
				if (!el || (scoped && wwLineAt(lines, p.rel) !== kLine)) return;
				wantSel.current = null;
				const caret = Math.max(0, Math.min(vText.length, p.rel - lineBase));
				el.focus({ preventScroll: true });
				el.setSelectionRange(caret, caret + Math.max(0, p.len ?? 0));
				pendingRef.current.current = null;
			}, [kLine, text]);
			useLayoutEffect(() => {
				const el = ref.current;
				if (!el) return;
				el.style.height = 'auto';
				// v1.0.68: an ITEM's captured box includes its whole rendered
				// subtree — the textarea must cover only the item's OWN line(s)
				// (scrollHeight does), else activating a parent inflated the
				// editor to the subtree's height even with the subs re-rendered.
			const min = unitKind === 'item' ? 0 : (geom?.h ?? 0);
			const unedited = geom?.text != null && text === geom.text;
			const sh = el.scrollHeight;
			if (min && unedited) el.style.height = `${min}px`;
			else if (unitKind === 'item' && sh > 0 && Number.isFinite(wwItemLineHeight(el))) {
				// v1.0.73: an ITEM's row is exactly as tall as its rendered line box(es) — N boxes
				// at the textarea's own line-height (25.5px at 15px/1.7). scrollHeight is an INTEGER
				// (ceil → 26px), so every activation made the row half a pixel taller than the idle
				// line and nudged the rows below it; the pill now measures the same as the idle box.
				const lhPx = wwItemLineHeight(el);
				el.style.height = `${Math.max(1, Math.round(sh / lhPx)) * lhPx}px`;
			}
			else el.style.height = `${Math.max(sh, min)}px`;
			}, [text, geom]);
			return h('textarea', {
				ref, className: 'dr-ww-edit', value: vText, spellCheck: false, // v1.0.129: not disabled while a save is in flight — the save writes its own snapshot, and a row disabled mid-save (the group cache kept the stale element) lost the focus in Chromium and never came back
								onKeyUp: acAfter, onInput: acAfter, onClick: acAfter, // v1.0.102: `[[` offers the library's notes
								onCompositionStart: () => onComposition?.(true), onCompositionEnd: () => onComposition?.(false), // v1.0.104: autosave waits for an IME composition to finish
				'data-ww-unit': unitIdx,
				'data-ww-line-base': lineBase, // v1.0.72: unit-relative offset of the text shown (the pane's caretAbs reads it)
				// image paste/drop (v1.0.35): caret captured before the async upload
				onPaste: (e) => {
					const files = imageFilesFrom(e.clipboardData);
					// v1.0.90: a URL pasted over a selection turns the selection into a link (Obsidian 1.11)
					const pasted = files.length === 0 ? (e.clipboardData?.getData?.('text/plain') ?? '').trim() : '';
					const taUrl = e.currentTarget;
					if (pasted && DR_URL_RE.test(pasted) && taUrl.selectionStart !== taUrl.selectionEnd && geom?.extra?.whiteSpace !== 'pre') { // never inside code
						e.preventDefault();
						ownStep?.();
						drApplyPlan(taUrl, drLinkPlan(taUrl.value, taUrl.selectionStart, taUrl.selectionEnd, pasted));
						onChange(pfxLen ? prefix + taUrl.value : taUrl.value);
						wwGesture('paste', { link: true });
											return;
										}
										// v1.0.95: rich text arrives as HTML — it goes in as Markdown, committed through onSplit so
										// a multi-line result re-splits into line units at once (never inside code or a whole block)
										if (files.length === 0 && geom?.extra?.whiteSpace !== 'pre' && unitKind !== 'plain' && onSplit) {
											const md = drHtmlPaste(e.clipboardData);
											if (md !== null) {
												e.preventDefault();
												ownStep?.();
												const elH = e.currentTarget;
												const atH = elH.selectionStart ?? elH.value.length;
												const bodyH = md.replace(/\n+$/u, '');
																			const afterH = elH.value.slice(elH.selectionEnd ?? atH);
																			const preH = bodyH.includes('\n') && elH.value.lastIndexOf('\n', atH - 1) + 1 < atH ? '\n' : ''; // a multi-line paste: what precedes it on the line stays on its own line
																										const textH = elH.value.slice(0, atH) + preH + bodyH + (afterH.trim() ? '\n' + afterH : afterH); // text after the caret starts a new line
																										onSplit((pfxLen ? prefix : '') + textH, pfxLen + atH + preH.length + bodyH.length);
												wwGesture('paste', { html: true, chars: md.length });
												return;
											}
										}
										// v1.0.72: a LINE-SCOPED editor holds one line — pasted text with line breaks in
					// it commits through onSplit right here (left native, the splice path would show
					// only the first pasted line and the next-frame check below would commit just that)
					if (scoped && files.length === 0 && insertLines(e.clipboardData?.getData?.('text/plain') ?? '', e.currentTarget)) { e.preventDefault(); return; }
					if (files.length === 0 || !onImageFile) {
						// v1.0.58 composer parity ("renumbered automatically after … pastes"):
						// a TEXT paste commits through onChange first; the next-frame check
						// then feeds the new text through splitUnit — marker lines the paste
						// brought in renumber against the whole document, and a multi-line
						// paste re-splits into line units at once (an image paste carries
						// files and never reaches here).
						if (onSplit && unitKind !== 'plain' && geom?.extra?.whiteSpace !== 'pre') {
							const el0 = ref.current;
							if (el0) {
								const before = el0.value;
								const view = el0.ownerDocument?.defaultView;
								const raf = view?.requestAnimationFrame ?? ((cb) => setTimeout(cb, 0));
								raf(() => {
									try {
										if (el0.value === before) return;
										const caret = Math.max(0, Math.min(el0.value.length, el0.selectionStart ?? el0.value.length));
										wwGesture('paste', { caret, lines: el0.value.split('\n').length }); // v1.0.59 gesture trail
										onSplit(pfxLen ? prefix + el0.value : el0.value, pfxLen + caret);
									} catch { /* editor unmounted mid-flight */ }
								});
							}
						}
					return;
					}
					e.preventDefault();
					const el = e.currentTarget;
					const start = el.selectionStart ?? el.value.length;
					const end = el.selectionEnd ?? start;
					const separate = unitKind === 'plain' || unitKind === 'para';
					const snapshot = el.value;
					onImageFile(files, (md) => {
						// v1.0.47 (audit S3): the upload takes seconds — the editor may
						// have moved on (re-segmented, retyped, unmounted). Re-validate
						// before splicing: same content goes the original path, a moved
						// caret inserts at the CURRENT position without splitting, a
						// detached editor abandons the insert (the upload is not lost,
						// the file is already in assets).
						if (!el.isConnected) { wwDiag('[doc-reader] image insert dropped: editor gone'); return; }
						if (el.value === snapshot && textRef.current === text) {
							const pre = separate && start > 0 && el.value.charAt(start - 1) !== '\n' ? '\n\n' : '';
							const full = pre + md;
							el.setRangeText(full, start, end, 'end');
							if (onSplit) onSplit(pfxLen ? prefix + el.value : el.value, pfxLen + start + full.length);
							else onChange(pfxLen ? prefix + el.value : el.value);
							return;
						}
						const cs = el.selectionStart ?? el.value.length;
						const ce = el.selectionEnd ?? cs;
						el.setRangeText(md, cs, ce, 'end');
						// v1.0.56 (audit P2): the marker may have changed during the
						// seconds-long upload (Tab indent, undo) — derive the prefix
						// from the CURRENT text, not the render-time capture
						const cur = textRef.current;
						const curPfx = unitKind === 'item' ? (scoped ? prefix : cur.slice(0, wwMarkerEnd(cur))) : ''; // v1.0.72: a line-scoped editor's prefix is its own line's
						onChange(curPfx ? curPfx + el.value : el.value);
					}, separate);
				},
				onDragOver: (e) => { e.preventDefault(); },
				onDrop: (e) => {
									const files = imageFilesFrom(e.dataTransfer);
									const docs = files.length === 0 ? dropFilesFrom(e.dataTransfer) : []; // v1.0.98: dropped documents are linked
									if (files.length === 0 && (docs.length === 0 || !onSplit || !onDropFiles)) return;
									e.preventDefault();
									const el = e.currentTarget;
									const start = el.selectionStart ?? el.value.length;
									const end = el.selectionEnd ?? start;
									if (docs.length) { // the link replaces the selection; a unit that changed meanwhile is left alone
										const snapshotDrop = el.value;
										void onDropFiles(docs, (md) => { // the pane owns the folder and the upload (v1.0.98)
											if (!el.isConnected || el.value !== snapshotDrop) { console.debug('[doc-reader] dropped-file insert skipped: editor changed'); return; }
											ownStep?.();
											onSplit((pfxLen ? prefix : '') + el.value.slice(0, start) + md + el.value.slice(end), pfxLen + start + md.length);
										});
										return;
									}
									if (!onImageFile) return;
									const separate = unitKind === 'plain' || unitKind === 'para';
					const snapshot = el.value;
					onImageFile(files, (md) => {
						if (!el.isConnected) { console.debug('[doc-reader] image insert dropped: editor gone'); return; }
						if (el.value === snapshot && textRef.current === text) {
							const pre = separate && start > 0 && el.value.charAt(start - 1) !== '\n' ? '\n\n' : '';
							const full = pre + md;
							el.setRangeText(full, start, end, 'end');
							if (onSplit) onSplit(pfxLen ? prefix + el.value : el.value, pfxLen + start + full.length);
							else onChange(pfxLen ? prefix + el.value : el.value);
							return;
						}
						const cs = el.selectionStart ?? el.value.length;
						const ce = el.selectionEnd ?? cs;
						el.setRangeText(md, cs, ce, 'end');
						// v1.0.56 (audit P2): the marker may have changed during the
						// seconds-long upload (Tab indent, undo) — derive the prefix
						// from the CURRENT text, not the render-time capture
						const cur = textRef.current;
						const curPfx = unitKind === 'item' ? (scoped ? prefix : cur.slice(0, wwMarkerEnd(cur))) : ''; // v1.0.72: a line-scoped editor's prefix is its own line's
						onChange(curPfx ? curPfx + el.value : el.value);
					}, separate);
				},
				rows: Math.max(1, (text.match(/\n/g) ?? []).length + 1),
				style: {
					// v1.0.52: item alignment as INLINE styles — any host stylesheet
					// interfering with the class rules cannot break the column
					...(pfxLen || contLine ? { flex: '1 1 auto', minWidth: 0, width: 'auto', margin: 0, padding: 0, background: 'transparent' } : null),
					...(geom ? {
						...(geom.lh && /^\d+(\.\d+)?px$/.test(geom.lh) ? { lineHeight: geom.lh } : {}),
						marginTop: `${geom.mt || 0}px`,
						marginBottom: `${geom.mb || 0}px`,
						...(geom.extra ?? {}),
					} : null),
				},
				'aria-label': label,
				onChange: (e) => {
					const v = e.target.value;
					// v1.0.90: a just-typed opening fence (``` or ~~~) gets its closing fence at once — only
					// when the keystroke did nothing but complete that fence, so deleting a fence stays possible
					if (!scoped) {
						const caretNow = e.target.selectionStart ?? v.length;
						const fence = drFenceOpened(prefix + v, pfxLen + caretNow);
						if (fence && drFenceTyped(vText, v, caretNow, fence)) {
							e.target.setRangeText('\n\n' + fence + (v.slice(caretNow).trim() ? '\n' : ''), caretNow, caretNow, 'end'); // text after the opening fence: the closing one gets its own line
							e.target.setSelectionRange(caretNow, caretNow);
							wwGesture('cmd', { cmd: 'fence-close', fence });
							if (onSplit) onSplit(pfxLen ? prefix + e.target.value : e.target.value, pfxLen + caretNow);
							else onChange(pfxLen ? prefix + e.target.value : e.target.value);
							return;
						}
					}
					// v1.0.72: a line-scoped editor shows ONE line. A line break that reached the
					// textarea by another door than paste (a text drop, autofill, speech input)
					// re-splits the unit at once — the splice path would leave only the first
					// inserted line on screen at the next render
					if (scoped && v.includes('\n')) { onSplit?.(prefix + v, pfxLen + (e.target.selectionStart ?? v.length)); return; }
					onChange(pfxLen ? prefix + v : v);
				},
				onKeyDown: (e) => {
					// v1.0.71 (review S12): React 18 synthetic events carry no isComposing (always
					// undefined) — read the native event; keyCode 229 stays as the fallback
					if (e.nativeEvent?.isComposing || e.isComposing || e.keyCode === 229) return; // let IME confirm first
					if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === 'z') {
						e.preventDefault();
						if (e.shiftKey) onRedo?.(); else onUndo?.();
						return;
					}
					const el = e.currentTarget;
					// code by captured geometry, or by the unit's own text (a fence typed a moment ago has not re-captured any geometry yet — v1.0.90)
					const inCode = geom?.extra?.whiteSpace === 'pre' || (!(pfxLen > 0 || contLine) && /^(?: {0,3}(?:\x60{3,}|~{3,}))/u.test(el.value));
					// v1.0.71: a DEGRADED list group's textarea holds the WHOLE block, so its caret offsets are
					// BLOCK-relative — hand the pane the text's absolute origin (undefined for ordinary units)
					const wholeOrigin = Number(el.closest?.('[data-ww-base]')?.dataset?.wwBase);
					const rawOrigin = Number.isInteger(wholeOrigin) ? wholeOrigin : undefined;
					const caretStart = el.selectionStart;
					const caretEnd = el.selectionEnd;
					/** v1.0.50 item mode: the textarea shows the CONTENT only, so
					 * every marker-aware gesture works on the virtual raw line
					 * R = prefix + el.value (offsets shifted by pfxLen) and lands
					 * through commitRaw, which re-splits the result and keeps the
					 * caret's CONTENT column across a changed marker. */
					const itemMode = pfxLen > 0 || contLine; // v1.0.72: a continuation line with no indent takes the item gestures too
					const R = itemMode ? prefix + el.value : el.value;
					const commitRaw = (next, rawAt) => {
						let out = next;
						let at = rawAt;
						const renum = wwRenumberPlan(out);
						if (renum) {
							if (renum.end <= at) at += renum.text.length - (renum.end - renum.start);
							out = out.slice(0, renum.start) + renum.text + out.slice(renum.end);
						}
						const np = scoped ? pfxLen : wwMarkerEnd(out); // v1.0.72: a line-scoped editor's prefix is its own line's
						const body = out.slice(np);
						el.setRangeText(body, 0, el.value.length, 'end');
						const c = Math.max(0, Math.min(body.length, at - np));
						el.setSelectionRange(c, c);
						onChange(out);
					};
					/** Apply edit plans with setRangeText, then compensate the
					 * caret for renumber edits that landed before it. */
					const applyEdits = (edits, caret) => {
						let at = caret; // callers pass the FINAL position for their own edit
						for (const ed of edits) el.setRangeText(ed.text, ed.start, ed.end, 'end');
						const renum = wwRenumberPlan(el.value);
						if (renum) {
							if (renum.end <= at) at += renum.text.length - (renum.end - renum.start);
							el.setRangeText(renum.text, renum.start, renum.end, 'end');
						}
						el.setSelectionRange(at, at);
						onChange(el.value);
					};
					// v1.0.90: editing commands shared with the source editor — inline formats, headings, links,
					// table cells, line operations. Plans land on the textarea in its own coordinates; onChange /
					// onSplit map back to the unit. Line operations on a single-line unit go through the pane:
					// there the line IS the unit.
					if (e.key === 'Tab' && !e.altKey && !e.metaKey && !e.ctrlKey && !inCode) { // inCode: a fence holding table-looking lines only indents
						const tp = drTableTabPlan(el.value, caretStart, e.shiftKey, true);
						if (tp) {
							e.preventDefault();
							if (tp.text !== '') {
								ownStep?.();
								el.setRangeText(tp.text, tp.start, tp.end, 'end');
								onChange(pfxLen ? prefix + el.value : el.value);
							}
							el.setSelectionRange(tp.selStart, tp.selEnd);
							wwGesture('cmd', { cmd: 'table-tab', unit: unitKind, shift: e.shiftKey, added: tp.text !== '' });
							return;
						}
					}
					{
						const cmd = drCommandKey(e, inCode, caretStart !== caretEnd);
						if (cmd) {
							if ((cmd === 'heading' || cmd === 'quote') && (itemMode || el.value.replace(/\n+$/, '').includes('\n'))) { e.preventDefault(); return; } // a list item keeps its marker; a multi-line block (a degraded list group) is not reshaped one line at a time
							if (cmd === 'task' && unitKind !== 'plain') { // v1.0.93: the pane re-segments — a paragraph line becomes a list item, an item keeps its marker
																e.preventDefault();
																ownStep?.();
																if (onToggleTask) { onToggleTask(); wwGesture('cmd', { cmd, unit: unitKind, via: 'pane' }); }
																return;
															}
															if (DR_LINE_OPS.has(cmd)) {
																e.preventDefault();
								if (scoped && unitLines.length > 1 && kLine > 0) { // a CONTINUATION line of a multi-line item: only deleting it is supported
									if (cmd === 'delete-line' && onSplitProp) {
										wwGesture('cmd', { cmd, unit: 'item-line', line: kLine });
										onSplitProp(lines.slice(0, kLine).concat(lines.slice(kLine + 1)).join('\n'), lineOff - 1);
									}
									return;
								}
								// the MARKER line of a multi-line item: the pane moves, copies or deletes the whole item below
								const pane = cmd === 'delete-line' ? () => (onKillLine ? (onKillLine(), true) : false)
									: cmd === 'duplicate-line' ? () => (onDuplicateLine ? onDuplicateLine() : false)
									: () => (onMoveLine ? onMoveLine(cmd === 'move-up' ? -1 : 1) : false);
								if (cmd === 'duplicate-line' && unitKind !== 'plain' && onDuplicateLine) {
									ownStep?.();
									if (onDuplicateLine()) { wwGesture('cmd', { cmd, unit: unitKind, via: 'pane' }); return; }
								}
								if (!el.value.includes('\n') && pane) {
									ownStep?.(); // a line operation is its own undo step
									if (pane() === true) { wwGesture('cmd', { cmd, unit: unitKind, via: 'pane' }); return; }
								}
								runCommand(cmd);
								return;
							}
							if (cmd === 'table-row') { if (runCommand(cmd)) e.preventDefault(); return; } // ⌘⏎ outside a table stays a plain Enter
							if (inCode) { if (e.key.toLowerCase() === 'e' && caretStart !== caretEnd) e.preventDefault(); return; } // formats, headings and links never inside code — and ⌘E there is nobody's (not the view's toggle either)
							e.preventDefault();
							runCommand(cmd, Number(e.key));
							return;
						}
					}
					const lineNo = (offset) => (el.value.slice(0, offset).match(/\n/g) ?? []).length;
					// select-all staging (v1.0.35): first ⌘A selects the unit (native);
					// pressing ⌘A again while it is FULLY selected expands to the
					// whole document (see selectAllDoc)
					if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'a') {
						// v1.0.74: an EMPTY unit has nothing to stage — ⌘A goes straight to the whole document
						// (user report 2026-11-23: on an empty item line "2. " four presses of ⌘A logged
						// `noop-empty` and selected nothing). v1.0.41 had made it a no-op because the expansion
						// that followed was invisible and a Backspace meant for the empty line then wiped the
						// document; the soft select-all (v1.0.45) tints every row, any click or other key leaves
						// it, and a Delete inside it is one ⌘Z away.
						const empty = el.value.length === 0;
						const full = empty || (caretStart === 0 && caretEnd === el.value.length);
						wwGesture('selall', { stage: full ? 'expand' : 'unit', empty }); // v1.0.61 gesture trail — the two-stage ⌘A (an empty unit skips the first stage)
						if (full && onExpandSelection) { e.preventDefault(); onExpandSelection(); }
						return;
					}
					if (e.key === 'Tab' && !inCode) {
						if (itemMode) {
							e.preventDefault();
							// v1.0.72: line-scoped editor on a CONTINUATION line — Tab / Shift+Tab re-indent
							// THAT line. A marker-looking one (a nested marker markdown keeps as paragraph
							// text) takes the nesting-window rules of the 'item-line' branch below; a plain
							// one only outdents — its indent is not shown, so plain Tab inserts two spaces at
							// the caret like any paragraph line (the 'item-spaces' fall-through below)
							if (contLine) {
								const moved = wwTabContLine(R, unitLines.slice(0, kLine), e.shiftKey);
								if (moved === null) { wwGesture('tab', { mode: 'item-line', shift: e.shiftKey, noop: e.shiftKey ? 'top-level-outdent' : 'no-valid-parent' }); return; } // v1.0.61 gesture trail
								if (moved !== undefined) {
									wwGesture('tab', { mode: 'item-line', shift: e.shiftKey }); // v1.0.61 gesture trail
									onSplit(moved, Math.max(0, pfxLen + caretStart + (moved.length - R.length)));
									return;
								}
								if (e.shiftKey) {
									if (pfxLen === 0) { wwGesture('tab', { mode: 'item-line', shift: true, noop: 'top-level-outdent' }); return; }
									const cut = Math.min(WW_LIST_UNIT, pfxLen);
									wwGesture('tab', { mode: 'item-line', shift: true, plain: true }); // v1.0.61 gesture trail
									onSplit(R.slice(cut), Math.max(0, pfxLen + caretStart - cut));
									return;
								}
							}
							// v1.0.65: the caret on a CONTINUATION marker line (a nested list
							// line carried by this item unit) — Tab/Shift+Tab operate on THAT
							// line's indent. The old code only ever touched the unit's first
							// marker: Shift+Tab on a nested line read indentLen 0 from the
							// first line and no-op'd as top-level-outdent (user log: four
							// identical noop pairs on a unit whose continuations hold the
							// nested items)
							const lbC = wwLineBounds(R, pfxLen + caretStart);
							if (lbC.start > 0 && onSplit) {
								const lineC = R.slice(lbC.start, lbC.end);
								const itC = wwParseItem(lineC);
								if (itC !== null) {
									wwGesture('tab', { mode: 'item-line', shift: e.shiftKey, indentLen: itC.indentLen }); // v1.0.65 gesture trail
									let newLine;
									if (!e.shiftKey) {
										// clamp to the valid nesting window, walked over this unit's
										// earlier lines (the deepest preceding item column + 3)
										let nestMax = -1;
										let parentMax = itC.indentLen;
										let offC = lbC.start;
										for (let gC = 0; gC < 60 && offC > 0; gC += 1) {
											const lsC = R.lastIndexOf('\n', offC - 2) + 1;
											const lnC = R.slice(lsC, offC - 1);
											const pit = wwParseItem(lnC);
											if (pit !== null) {
												const meC = wwMarkerEnd(lnC);
												if (nestMax < 0) nestMax = meC + 3;
												if (meC <= itC.indentLen) { parentMax = meC + 3; break; }
											}
											offC = lsC;
										}
										const wantC = itC.indentLen + WW_LIST_UNIT;
										const nextC = Math.min(wantC, nestMax < 0 ? itC.indentLen : nestMax);
										if (nextC <= Math.max(itC.indentLen, parentMax)) { wwGesture('tab', { mode: 'item-line', noop: 'no-valid-parent' }); return; }
										newLine = ' '.repeat(nextC - itC.indentLen) + lineC;
									} else {
										if (itC.indentLen <= 0) { wwGesture('tab', { mode: 'item-line', noop: 'top-level-outdent' }); return; }
										newLine = lineC.slice(Math.min(WW_LIST_UNIT, itC.indentLen));
									}
									const deltaC = newLine.length - lineC.length;
									onSplit(R.slice(0, lbC.start) + newLine + R.slice(lbC.end), pfxLen + caretStart + deltaC);
									return;
								}
							}
							const it = wwParseItem(R);
							wwGesture('tab', { mode: 'item', shift: e.shiftKey, indentLen: it?.indentLen ?? null }); // v1.0.61 gesture trail
							if (it !== null) {
								let shifted = R;
								let itemDedent = 0; // v1.0.129: the whole item's lines follow a Shift+Tab (see below)
								if (!e.shiftKey) {
									const tabWin = typeof tabWinProp === 'function' ? tabWinProp() : tabWinProp; // v1.0.129: a thunk from the pane — computed here, on the key
									// v1.0.116: an empty item right under its parent's text cannot be nested — see wwTabWindow; the gesture is a no-op, the line stays as it is
									if (tabWin && tabWin.emptyNest) { wwGesture('tab', { mode: 'item', noop: 'empty-item-under-text' }); return; }
									// v1.0.62: clamp the deepening to a window that still parses as an
									// item; a clamp that lands back inside the current parent's window
									// changes nothing structurally and no-ops instead (user log:
									// tab indentLen:4 → landed on the PARENT unit as a continuation,
									// then Shift+Tab saw indentLen 0 and no-op'd twice)
									const want = it.indentLen + WW_LIST_UNIT;
									const max = tabWin ? tabWin.nestMax : Infinity;
									const pmax = tabWin ? tabWin.parentMax : it.indentLen;
									const next = Math.min(want, max);
									if (next <= Math.max(it.indentLen, pmax)) { wwGesture('tab', { mode: 'item', noop: 'no-valid-parent' }); return; }
									shifted = ' '.repeat(next - it.indentLen) + R;
								}
								else if (it.indentLen > 0) { const dedentBy = Math.min(WW_LIST_UNIT, it.indentLen); shifted = R.slice(dedentBy); itemDedent = R.includes('\n') ? dedentBy : 0; } // v1.0.129 (the fourth review): an item with lines under it (a code block) takes them along, like Backspace does — they stayed at the old indent and the fence stopped being one
								else { wwGesture('tab', { mode: 'item', noop: 'top-level-outdent' }); return; } // outdent at top level: no-op — v1.0.61 gesture trail
								const out = wwRenumberLines([shifted], 0, 0, true)[0] ?? shifted;
								// v1.0.58: whole-document commit — a level change renumbers SIBLING
								// units too. The unit-local commitRaw only saw this line: Tab on "2."
								// left "3." stale below while the rendered <ol> drew 2; splitUnit's
								// renumber also corrects the single-line force pass's restarted
								// counter (a promoted item continues the parent level: "1." → "2.").
								// v1.0.116 (a reader's log): the caret is relative to the CONTENT, so it goes after the task prefix too — a task's
								// Tab dropped the caret to the start of its text (wwMarkerEnd stops at the marker: "- [ ] " measured 2, not 6)
								const caretAfter = wwMarkerEnd(out) + taskPrefix.length + Math.max(caretStart, caretEnd);
								if (onSplit) onSplit(out, caretAfter, itemDedent ? { dedentBy: itemDedent } : undefined);
								else commitRaw(out, caretAfter);
							} else {
								wwGesture('tab', { mode: 'item-spaces' }); // v1.0.61 gesture trail
								el.setRangeText('  ', caretStart, caretEnd, 'end');
								onChange(prefix + el.value);
							}
							return;
						}
						const selStartLine = lineNo(Math.min(caretStart, caretEnd));
						const selEndLine = lineNo(Math.max(caretStart, caretEnd));
						const lines = el.value.split('\n');
						const items = lines.map(wwParseItem);
						let any = false;
						for (let k = selStartLine; k <= selEndLine && k < lines.length; k++) if (items[k]) { any = true; break; }
						if (any) {
							e.preventDefault();
							const direction = e.shiftKey ? -1 : 1;
							wwGesture('tab', { mode: 'lines', from: selStartLine, to: selEndLine, shift: e.shiftKey }); // v1.0.61 gesture trail
							let i = selStartLine;
							while (i > 0 && items[i - 1] !== null) i -= 1;
							let j = selEndLine;
							while (j + 1 < lines.length && items[j + 1] !== null) j += 1;
							const shifted = lines.slice();
							let touched = false;
							for (let k = selStartLine; k <= selEndLine && k < lines.length; k++) {
								const it = items[k];
								if (it === null) continue;
								if (direction > 0) { shifted[k] = ' '.repeat(WW_LIST_UNIT) + lines[k]; touched = true; }
								else if (it.indentLen > 0) { shifted[k] = lines[k].slice(Math.min(WW_LIST_UNIT, it.indentLen)); touched = true; }
							}
							if (touched) {
								const out = wwRenumberLines(shifted, i, j, true);
								const pieces = [];
								for (let k = i; k <= j; k++) pieces.push(out[k]);
								const caretLine = Math.min(selEndLine, lines.length - 1);
								const lineStartAt = wwLineRange(el.value, caretLine, caretLine).start;
								const oldMarkerEnd = lineStartAt + wwMarkerEnd(lines[caretLine]);
								const contentOffset = Math.max(0, Math.max(caretStart, caretEnd) - oldMarkerEnd);
								const newMarkerEnd = wwMarkerEnd(out[caretLine] ?? '');
								const caretText = (out[caretLine] ?? '').slice(0, Math.min((out[caretLine] ?? '').length, newMarkerEnd + contentOffset));
								applyEdits([{ start: wwLineRange(el.value, i, i).start, end: wwLineRange(el.value, j, j).end, text: pieces.join('\n') }], lineStartAt + caretText.length);
								return;
							}
							wwGesture('tab', { mode: 'lines', noop: 'top-level-outdent' }); // v1.0.61 gesture trail
							return; // outdent at top level with normalized markers: no-op
						}
						if (e.shiftKey) {
							// v1.0.66: Shift+Tab on non-list lines OUTdents — the old path
							// ran the Tab insertion regardless of shift, so Shift+Tab ADDED
							// two spaces (user: "使用Shift+Tab会增加缩进,等效与tab键").
							// Cut one nesting unit (WW_LIST_UNIT) of leading spaces per
							// selected line; applyEdits routes through wwRenumberPlan so a
							// marker the cut EXPOSES ("  1. x" → "1. x") renumbers.
							e.preventDefault();
							const selS = lineNo(Math.min(caretStart, caretEnd));
							const selE = lineNo(Math.max(caretStart, caretEnd));
							const all = el.value.split('\n');
							const cuts = [];
							let touched = false;
							const out = all.map((ln, idx) => {
								const cut = (idx >= selS && idx <= selE) ? Math.min(WW_LIST_UNIT, ln.length - ln.replace(/^ +/, '').length) : 0;
								cuts.push(cut);
								if (cut > 0) { touched = true; return ln.slice(cut); }
								return ln;
							});
							if (!touched) { wwGesture('tab', { mode: 'spaces', shift: true, noop: 'no-indent' }); return; }
							wwGesture('tab', { mode: 'spaces', shift: true }); // v1.0.66 gesture trail
							const cl = lineNo(Math.min(caretStart, caretEnd));
							const clStart = wwLineRange(el.value, cl, cl).start;
							const ccol = Math.min(caretStart, caretEnd) - clStart;
							let at = clStart;
							for (let q = 0; q < cl; q++) at -= cuts[q] ?? 0;
							at += Math.max(0, ccol - Math.min(cuts[cl] ?? 0, ccol));
							applyEdits([{ start: 0, end: el.value.length, text: out.join('\n') }], at);
							return;
						}
						e.preventDefault(); // non-list line: insert two spaces
						wwGesture('tab', { mode: 'spaces' }); // v1.0.61 gesture trail
						el.setRangeText('  ', caretStart, caretEnd, 'end');
						onChange(el.value);
						return;
					}
					if (e.key === 'Tab' && inCode && !e.shiftKey) {
						e.preventDefault();
						el.setRangeText('  ', caretStart, caretEnd, 'end');
						onChange(el.value);
						return;
					}
					if (e.key === 'Tab' && inCode && e.shiftKey) {
						// v1.0.66: Shift+Tab OUTdents code-ish lines — including the
						// over-indented PARAGRAPH line that renders as an indented code
						// block (unitKind 'para' with geom whiteSpace pre — the corrupted
						// "            1. 8" rows: Tab fell into this code-insert branch
						// SILENTLY, no gesture log, so Shift+Tab quietly added spaces).
						// Cut per selected line: one nesting unit for those para lines,
						// the branch's own two spaces inside real fences. Plain commit —
						// renumbering must never see inside code.
						e.preventDefault();
						const unitW = unitKind === 'para' ? WW_LIST_UNIT : 2;
						const selS = lineNo(Math.min(caretStart, caretEnd));
						const selE = lineNo(Math.max(caretStart, caretEnd));
						const all = el.value.split('\n');
						const cuts = [];
						let touched = false;
						const out = all.map((ln, idx) => {
							const cut = (idx >= selS && idx <= selE) ? Math.min(unitW, ln.length - ln.replace(/^ +/, '').length) : 0;
							cuts.push(cut);
							if (cut > 0) { touched = true; return ln.slice(cut); }
							return ln;
						});
						if (!touched) { wwGesture('tab', { mode: 'code', shift: true, unit: unitKind, noop: 'no-indent' }); return; }
						wwGesture('tab', { mode: 'code', shift: true, unit: unitKind }); // v1.0.66 gesture trail
						const cl = lineNo(Math.min(caretStart, caretEnd));
						const clStart = wwLineRange(el.value, cl, cl).start;
						const ccol = Math.min(caretStart, caretEnd) - clStart;
						let at = clStart;
						for (let q = 0; q < cl; q++) at -= cuts[q] ?? 0;
						at += Math.max(0, ccol - Math.min(cuts[cl] ?? 0, ccol));
						el.setRangeText(out.join('\n'), 0, el.value.length, 'end');
						el.setSelectionRange(at, at);
						onChange(el.value);
						return;
					}
					// list-kind toggle (ported composer gesture): ⌘⇧7 ordered / ⌘⇧8 bullet over the selected lines
					if ((e.ctrlKey || e.metaKey) && e.shiftKey && !e.altKey && !inCode && (e.key === '7' || e.key === '8')) {
						const kind = e.key === '7' ? 'ordered' : 'bullet';
						if (itemMode) {
							e.preventDefault();
							const it = wwParseItem(R);
							if (it !== null) {
								const remove = kind === 'bullet' ? !it.ordered : it.ordered;
								wwGesture('toggle', { mode: 'item' }); // v1.0.59 gesture trail
								const out = remove
									? wwStripMarker(R)
									: wwWithMarker(R, kind === 'bullet' ? WW_CFG.bullets[0] : wwOrderedCore(WW_LIST_ORDERED[0], 1, WW_CFG.ordered[0]));
								// v1.0.58: whole-document commit — the toggle converges numbering with
								// the surrounding block (composer togglePlan behavior)
								if (onSplit) onSplit(out, wwMarkerEnd(out));
								else commitRaw(out, wwMarkerEnd(out));
							}
							return;
						}
						const from = lineNo(Math.min(caretStart, caretEnd));
						const to = lineNo(Math.max(caretStart, caretEnd));
						const lines = el.value.split('\n');
						if (to < lines.length) {
							e.preventDefault();
							const items = [];
							for (let k = from; k <= to; k++) items.push(wwParseItem(lines[k]));
							const allItems = items.every((it) => it !== null);
							const remove = allItems && (kind === 'bullet' ? items.every((it) => !it.ordered) : items.every((it) => it.ordered));
							const out = lines.slice();
							const counters = new Map();
							let prevIndent = null;
							for (let k = from; k <= to; k++) {
								const it = items[k - from];
								if (remove) { out[k] = wwStripMarker(lines[k]); continue; }
								const lead = it !== null ? it.indentLen : (lines[k].match(/^[ 	]*/) ?? [''])[0].length;
								const level = Math.min(WW_LIST_LEVELS - 1, Math.max(0, Math.floor(lead / Math.max(2, WW_LIST_UNIT))));
								if (kind === 'bullet') out[k] = wwWithMarker(lines[k], WW_CFG.bullets[level]);
								else {
									if (prevIndent === null || lead !== prevIndent) counters.set(lead, 0);
									counters.set(lead, (counters.get(lead) ?? 0) + 1);
									prevIndent = lead;
									out[k] = wwWithMarker(lines[k], wwOrderedCore(WW_LIST_ORDERED[level], counters.get(lead), WW_CFG.ordered[level]));
								}
							}
							const planStart = wwLineRange(el.value, from, from).start;
							const planEnd = wwLineRange(el.value, to, to).start + wwMarkerEnd(lines[to]);
							const pieces = [];
							for (let k = from; k < to; k++) pieces.push(out[k]);
							pieces.push(out[to].slice(0, wwMarkerEnd(out[to])));
							const caretLine = lineNo(caretStart);
							const caretTarget = wwLineRange(el.value, caretLine, caretLine).start + wwMarkerEnd(out[caretLine] ?? '');
							applyEdits([{ start: planStart, end: planEnd, text: pieces.join('\n') }], caretTarget);
						}
						return;
					}
					// bold toggle (ported composer gesture): wrap/unwrap the selection with **
					if ((e.ctrlKey || e.metaKey) && e.shiftKey && !e.altKey && !inCode && (e.key === 'b' || e.key === 'B')) {
						e.preventDefault();
						const sel = el.value.slice(caretStart, caretEnd);
						if (sel.length >= 4 && sel.startsWith('**') && sel.endsWith('**')) {
							applyEdits([{ start: caretStart, end: caretEnd, text: sel.slice(2, -2) }], caretStart);
						} else if (sel) {
							applyEdits([{ start: caretStart, end: caretEnd, text: `**${sel}**` }], caretStart + sel.length + 4);
						} else {
							applyEdits([{ start: caretStart, end: caretStart, text: '**粗体**' }], caretStart + 2);
							el.setSelectionRange(caretStart + 2, caretStart + 4); // select the placeholder
						}
						return;
					}
					// marker hop for horizontal caret moves (ported): the marker prefix is
					// one hop - ← from just after the marker reaches the line start,
					// → from the line start reaches past the marker
					if ((e.key === 'ArrowLeft' || e.key === 'ArrowRight') && !e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey && !inCode && !itemMode && caretStart === caretEnd) {
						const { start: lineStart } = wwLineBounds(el.value, caretStart);
						const line = el.value.slice(lineStart, wwLineBounds(el.value, caretStart).end);
						const it = wwParseItem(line);
						if (it) {
							const end = wwMarkerEnd(line);
							const after = caretStart - lineStart;
							if (e.key === 'ArrowLeft' && after === end && end > 0) { e.preventDefault(); el.setSelectionRange(lineStart, lineStart); return; }
							wwGesture('mkhop', { dir: -1, to: lineStart }); // v1.0.61 gesture trail
							if (e.key === 'ArrowRight' && after === 0 && end > 0) { e.preventDefault(); el.setSelectionRange(lineStart + end, lineStart + end); return; }
							wwGesture('mkhop', { dir: 1, to: lineStart + end }); // v1.0.61 gesture trail
						}
					}
					// two-stage line start (ported): ⌘← / Home lands right after
					// the list marker first, the true line start on the next press
					if (((e.key === 'ArrowLeft' && e.metaKey) || (e.key === 'Home' && !e.metaKey && !e.ctrlKey)) && !e.shiftKey && !e.altKey && !e.ctrlKey && !inCode && !itemMode && caretStart === caretEnd) {
						const { start: lineStart } = wwLineBounds(el.value, caretStart);
						const line = el.value.slice(lineStart, wwLineBounds(el.value, caretStart).end);
						const it = wwParseItem(line);
						if (it) {
							const end = wwMarkerEnd(line);
							const after = caretStart - lineStart;
							if (after !== end && after !== 0 && end > 0) {
							wwGesture('home', { stage: 'after-marker', after, end }); // v1.0.61 gesture trail
							e.preventDefault(); el.setSelectionRange(lineStart + end, lineStart + end); return;
						} else wwGesture('home', { stage: 'native', after, end }); // v1.0.61 gesture trail — already staged: native takes it to the true line start
						}
					}
					// v1.0.58 composer parity: horizontal moves never dead-end at a unit
					// edge — ← at the first line's start hops to the END of the previous
					// source line, → at the last line's end to the START of the next (a
					// native textarea crosses lines the same way; line units are one line
					// each, so the edge keys used to be silent no-ops).
					if ((e.key === 'ArrowLeft' || e.key === 'ArrowRight') && !e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey && !inCode && caretStart === caretEnd && onVertical) {
						const { start: hopStart, end: hopEnd } = wwLineBounds(el.value, caretStart);
						const hop = e.key === 'ArrowLeft'
							? (hopStart === 0 && caretStart === hopStart ? onVertical(-1, Infinity, caretStart + pfxLen, rawOrigin) : false)
							: (caretStart === hopEnd && el.value.charAt(hopEnd) !== '\n' ? onVertical(1, 0, caretStart + pfxLen, rawOrigin) : false);
						if (hop) { e.preventDefault(); return; }
					}
					// v1.0.72: line-scoped editor — Backspace at the START of a continuation line joins
					// it to the line above, Delete at the END of a line joins the line below: the newline
					// is the character next to the caret, as in any text editor. The joined line's
					// leading whitespace is its (unshown) indent and goes with the newline.
					if (contLine && e.key === 'Backspace' && !e.altKey && !e.metaKey && !e.ctrlKey && !inCode && caretStart === caretEnd && caretStart === 0 && onSplitProp) {
						e.preventDefault();
						const prevRaw = lines[kLine - 1];
						const after = kLine + 1 < lines.length ? '\n' + lines.slice(kLine + 1).join('\n') : '';
						const sep = wwJoinSep(prevRaw, R.slice(pfxLen), pfxLen);
						wwGesture('join', { dir: -1, line: kLine, cut: lineOff - 1, sep: sep.length }); // v1.0.59 gesture trail
						onSplitProp((kLine > 1 ? lines.slice(0, kLine - 1).join('\n') + '\n' : '') + prevRaw + sep + R.slice(pfxLen) + after, lineOff - 1 + sep.length);
						return;
					}
					if (scoped && e.key === 'Delete' && !e.altKey && !e.metaKey && !e.ctrlKey && !inCode && caretStart === caretEnd && caretStart === el.value.length && kLine < lines.length - 1 && onSplitProp) {
						e.preventDefault();
						const nextPfx = wwLinePrefix(lines[kLine + 1], kLine + 1);
						const nextContent = lines[kLine + 1].slice(nextPfx);
						const sep = wwJoinSep(R, nextContent, nextPfx);
						const tail = kLine + 2 < lines.length ? '\n' + lines.slice(kLine + 2).join('\n') : '';
						wwGesture('join', { dir: 1, line: kLine, cut: lineOff + R.length, sep: sep.length }); // v1.0.59 gesture trail
						// unit coordinates: this line absorbs the next one (the embed() wrapper would append it again)
						onSplitProp(lines.slice(0, kLine).join('\n') + (kLine > 0 ? '\n' : '') + R + sep + nextContent + tail, lineOff + R.length);
						return;
					}
					// v1.0.50 item mode: the marker is chrome, so Backspace at the
					// content start IS "Backspace just after the marker" — dedent
					// an indented item, drop an empty item's line, or strip the
					// marker (the line becomes a plain paragraph)
					if (itemMode && e.key === 'Backspace' && !e.altKey && !e.metaKey && !e.ctrlKey && !inCode && caretStart === caretEnd && caretStart === 0) {
						e.preventDefault();
						const it = wwParseItem(R);
						if (it !== null) {
						// v1.0.58: every branch commits through the pane (splitUnit /
						// deleteUnitLine) so the WHOLE document renumbers — the unit-local
						// commitRaw left following siblings stale (source "3." under a CSS
						// <ol> that drew 2), and the active marker span then showed a number
						// the rendered list never draws.
						if (it.indentLen > 0) {
							// v1.0.116 (a reader's log): a NESTED item dedents FIRST — an empty task too. Clearing the
							// checkbox first wrote "    * " under the parent's text, which markdown does not keep as a
							// list item (an empty item cannot interrupt the open paragraph: "- 8⏎    * " renders as
							// "<li>8*</li>"), so the row turned into raw text "*" and the next Backspace deleted the line
							// instead of removing the indentation. At the top level the order stays: checkbox, marker, blank.
							const cut = Math.min(WW_LIST_UNIT, it.indentLen);
							const dedent = (l) => l.slice(Math.min(cut, l.length - l.trimStart().length));
							const lines = R.split('\n');
							const shifted = [lines[0].slice(cut), ...lines.slice(1)]; // v1.0.114: the item's children move with it (they used to stay put and became an indented code block under it). v1.0.129 (the fourth review): the lines under the marker keep their indent here — the pane's dedentBy shifts them once; dedented here as well, an item carrying a code block or a table was written TWICE (once dedented, once as it was)
							wwGesture('bs', { mode: 'item-promote' }); // v1.0.59 gesture trail
							const out = wwRenumberLines([shifted[0]], 0, 0, true)[0] ?? shifted[0];
							const whole = shifted.length > 1 ? `${out}\n${(onSplit ? shifted.slice(1) : lines.slice(1).map(dedent)).join('\n')}` : out;
							if (onSplit) onSplit(whole, wwMarkerEnd(out) + taskPrefix.length, { dedentBy: cut }); // … and its children that are units of their own (v1.0.116: the caret lands after the task prefix too)
							else commitRaw(whole, wwMarkerEnd(out) + taskPrefix.length);
						} else if (taskPrefix && el.value.trim() === '') { // an empty task: the checkbox goes first and the marker stays (one more Backspace handles it) — at the TOP level only, see above
							wwGesture('bs', { mode: 'task-clear' }); // v1.0.93 gesture trail
							if (onSplit) onSplit(R.slice(0, pfxLen - taskPrefix.length), pfxLen - taskPrefix.length);
							else commitRaw(el.value, 0);
						} else if (it.emptyItem) {
								// v1.0.69 (behavior change, Typora parity): Backspace on an
								// empty item CLEARS it to a blank line instead of deleting the
								// line in one stroke — deleting a line's content is expected to
								// leave an EMPTY line (user report: "无法通过删除第 1 行将第
								// 1 行变成空行"), and removing the line itself stays one more
								// Backspace away (the blank-line join has been a single press
								// since v1.0.57; the one-stroke delete predates that fix and
								// was working around it). splitUnit's blankLanding parks the
								// caret on the new blank.
								wwGesture('bs', { mode: 'item-blank' }); // v1.0.69 gesture trail
								if (onSplit) onSplit('', 0);
								else commitRaw('', 0);
							} else {
								wwGesture('bs', { mode: 'item-strip' }); // v1.0.59 gesture trail
								let text = el.value;
								const lines = el.value.split('\n');
								const kids = lines.slice(1).filter((l) => l.trim() !== '');
								if (kids.length) { // v1.0.114: the item's children come out to its own level — left where they were, they turned into an indented code block under the paragraph (a reader's log)
									const shift = Math.max(0, Math.min(...kids.map((l) => l.length - l.trimStart().length)) - it.indentLen);
									text = [lines[0], ...lines.slice(1).map((l) => l.slice(Math.min(shift, l.length - l.trimStart().length)))].join('\n');
								}
								if (onSplit) onSplit(text, 0, { dedentTo: it.indentLen }); // … and its children that are units of their own
								else commitRaw(text, 0);
							}
						}
						return;
					}
					// v1.0.72: not on a continuation line — its marker is TEXT the user sees (markdown
					// keeps it as paragraph text), so Backspace there deletes a character like anywhere else
					if (!contLine && e.key === 'Backspace' && !e.altKey && !e.metaKey && !e.ctrlKey && !inCode && caretStart === caretEnd) {
						const { start: lineStart, end: lineEnd } = wwLineBounds(el.value, caretStart);
						const line = el.value.slice(lineStart, lineEnd);
						const it = wwParseItem(line);
						const after = caretStart - lineStart;
						const spacing = it && (line.charAt(it.coreLen) === ' ' || line.charAt(it.coreLen) === '\t') ? 1 : 0;
						if (it && (after === it.coreLen || after === it.coreLen + spacing)) {
							e.preventDefault();
							wwGesture('bs', { mode: 'marker', promote: it.indentLen > 0 }); // v1.0.59 gesture trail
							if (it.indentLen > 0) {
								const lines = el.value.split('\n');
								const idx = lineNo(lineStart);
								let i = idx;
								while (i > 0 && wwParseItem(lines[i - 1]) !== null) i -= 1;
								const shifted = lines.slice();
								shifted[idx] = line.slice(Math.min(WW_LIST_UNIT, it.indentLen));
								const out = wwRenumberLines(shifted, i, idx, true);
								const pieces = [];
								for (let k = i; k <= idx; k++) pieces.push(out[k]);
								const planStart = wwLineRange(el.value, i, i).start;
								const newMarkerEnd = wwMarkerEnd(out[idx] ?? '');
								applyEdits([{ start: planStart, end: lineEnd, text: pieces.join('\n') }], planStart + (out[idx] ?? '').slice(0, newMarkerEnd).length);
							} else if (it.emptyItem) {
								// v1.0.69: same Typora parity inside multi-line units —
								// blank the line, don't remove it (one more Backspace on
								// the blank eats it via the empty-unit join)
								const ed = { start: lineStart, end: lineEnd, text: '' };
								applyEdits([ed], ed.start);
							} else {
								applyEdits([{ start: lineStart, end: lineStart + it.coreLen + spacing, text: '' }], lineStart);
							}
							return;
						}
					}
					// Backspace at the line's first glyph / Delete at its last
					// (para lines and virtual blanks, v1.0.36): the newline at the
					// boundary is the character to remove — join the neighboring
					// line or eat one blank line of a gap, so repeated Backspace
					// unwinds the blank stack Enter built. joinFrom refuses unsafe
					// joins (structural neighbors); the key then falls through.
					if ((e.key === 'Backspace' || e.key === 'Delete') && !e.altKey && !e.metaKey && !e.ctrlKey && !inCode && caretStart === caretEnd
						&& unitKind === 'para' && onJoin && (e.key === 'Backspace' ? caretStart === 0 : caretStart === el.value.length)) {
						if (onJoin(e.key === 'Backspace' ? -1 : 1)) { e.preventDefault(); return; }
					}
					if (e.key === 'Enter' && !e.shiftKey && !inCode && caretStart === caretEnd) {
						if (itemMode) {
							e.preventDefault();
							const rawCaret = pfxLen + caretStart;
							const lb = wwLineBounds(R, rawCaret);
							const caretLine = R.slice(lb.start, lb.end);
							// v1.0.72: a line-scoped editor holds ONE line of the item — on a continuation
							// line the line itself decides (it is not "the item's marker line" merely for
							// being the only line in the textarea), and the list it may continue is the
							// ITEM's, i.e. its first line's marker
							const onMarkerLine = contLine ? /^ {0,3}(?:[-*+]|\d{1,9}[.)])(?:[ \t]|$)/.test(caretLine) : lb.start === 0 || /^ {0,3}(?:[-*+]|\d{1,9}[.)])(?:[ \t]|$)/.test(caretLine);
							if (!onMarkerLine && onSplit) {
								// v1.0.56 (audit P1-1): an item unit carries its lazy
								// continuation lines; Enter there is a SOFT BREAK inside
								// the item, not a new sibling — the old code continued
								// the marker mid-item and restructured the note
								wwGesture('enter', { mode: 'item-soft', caret: rawCaret }); // v1.0.59 gesture trail
								onSplit(R.slice(0, rawCaret) + '\n' + R.slice(rawCaret), rawCaret + 1);
								return;
							}
							const it = contLine ? (WW_THEMATIC_RE.test(lines[0]) ? null : wwParseItem(lines[0])) : WW_THEMATIC_RE.test(R.split('\n', 1)[0] ?? '') ? null : wwParseItem(R); // the rule is judged on the MARKER LINE (the whole-item textarea may hold the lines under it)
							const taskEmpty = !!taskPrefix && el.value.trim() === ''; // an empty task leaves the list like an empty item does
							if (it !== null && (it.emptyItem || taskEmpty)) {
								wwGesture('enter', { mode: 'item-exit' }); // v1.0.59 gesture trail
								if (onExit) onExit();
								else commitRaw('', 0);
							} else if (it !== null && onSplit) {
								const core = it.ordered ? wwOrderedCore(it.style, (it.num ?? 0) + 1, it.suffix) : it.bullet;
								const insert = '\n' + it.indent + core + ' ' + (taskPrefix ? '[ ] ' : ''); // a task continues as a fresh, unchecked task (v1.0.93)
								wwGesture('enter', { mode: 'item-continue', core }); // v1.0.59 gesture trail
								onSplit(R.slice(0, pfxLen + caretStart) + insert + R.slice(pfxLen + caretStart), pfxLen + caretStart + insert.length);
							}
							return;
						}
						const { start: lineStart, end: lineEnd } = wwLineBounds(el.value, caretStart);
						const line = el.value.slice(lineStart, lineEnd);
						// paragraph lines (v1.0.35): a plain newline splits at once — the
						// line above previews (list-marker lines fall through to the
						// item branch below and continue their marker)
						const lineItem = WW_THEMATIC_RE.test(line) ? null : wwParseItem(line); // v1.0.129 (the fourth review): "* * *" / "- - -" is a rule, not an item — Enter at its end appended an empty bullet
						if (unitKind === 'para' && onSplit && !lineItem) {
							e.preventDefault();
							wwGesture('enter', { mode: 'para-split', caret: caretStart }); // v1.0.59 gesture trail (was gated wwDiag — the "Enter did nothing" channel must be visible)
							onSplit(el.value.slice(0, caretStart) + '\n' + el.value.slice(caretStart), caretStart + 1);
							return;
						}
						// v1.0.126 (a reader's log): a ONE-LINE plain block — an ATX heading — is a row like any other: Enter opens the
						// row below it. It kept the frozen in-textarea Enter of the multi-line plain blocks (tables, fences): after
						// "heading, Enter, Backspace, Enter" the heading stayed a raw source line, glued to everything typed after it.
						if (unitKind === 'plain' && onSplit && !lineItem && !el.value.replace(/\n+$/u, '').includes('\n')) {
							e.preventDefault();
							wwGesture('enter', { mode: 'plain-line-split', caret: caretStart }); // v1.0.59 gesture trail
							onSplit(el.value.slice(0, caretStart) + '\n' + el.value.slice(caretStart), caretStart + 1);
							return;
						}
						// quote rows: continue the > marker on the next line — the row
						// above renders immediately; empty row exits the quote
						if (unitKind === 'row') {
							const qm = /^ {0,3}>[ \t]?/.exec(line);
							if (qm) {
								e.preventDefault();
								// v1.0.64: caret inside the > marker — open a new row ABOVE (the
								// continuation splice glues markers at line start, same as lists)
								if (caretStart < qm[0].length && onSplit) {
									wwGesture('enter', { mode: 'row-open-above' }); // v1.0.64 gesture trail
									onSplit(el.value.slice(0, lineStart) + qm[0] + '\n' + el.value.slice(lineStart), lineStart + qm[0].length);
									return;
								}
								wwGesture('enter', { mode: 'row-continue' }); // v1.0.59 gesture trail
								if (onSplit && line.slice(qm[0].length).trim() !== '') {
									const insert = '\n' + qm[0];
									onSplit(el.value.slice(0, caretStart) + insert + el.value.slice(caretStart), caretStart + insert.length);
								} else if (onExit) onExit();
								return;
							}
							// lazy row without a marker: plain newline (default)
						}
						const it = lineItem; // v1.0.129: a rule is not an item here either ("* * *" + Enter appended an empty bullet through this branch)
						if (it) {
							e.preventDefault();
							// v1.0.64: caret INSIDE the marker/indent region (line start) —
							// open a NEW empty item ABOVE, keeping the current line intact.
							// The marker continuation below splices at the caret and was
							// designed for line-END Enters: at caret 0 it glued the new
							// marker onto the line's own marker (user log: "2. " + 13
							// spaces + "1. y" merged into one mangled line).
							const mEnd0 = wwMarkerEnd(line);
							if (caretStart < mEnd0 && onSplit && unitKind !== 'plain') {
								const core0 = it.ordered ? wwOrderedCore(it.style, it.num ?? 1, it.suffix) : it.bullet;
								const above = it.indent + core0 + ' ' + '\n';
								wwGesture('enter', { mode: 'line-open-above' }); // v1.0.64 gesture trail
								onSplit(el.value.slice(0, lineStart) + above + el.value.slice(lineStart), lineStart + it.indent.length + core0.length + 1);
								return;
							}
							if (it.emptyItem || (WW_TASK_LINE.test(line) && line.replace(WW_TASK_LINE, '').trim() === '')) { // an empty typed task leaves the list too (v1.0.93)
							// v1.0.64: exitUnit is a SINGLE-LINE exit (it splices at unit
								// boundaries) — on a multi-line para unit carrying continuation
								// lines it shredded the unit's remaining lines into mangled
								// marker runs (user log: "2.             1. " after an
								// Enter-exit loop). Multi-line units take the local, line-scoped
								// removal below.
								if (onExit && !el.value.includes('\n')) { onExit(); return; } // empty item: the marker line becomes a blank line
								let end = lineEnd;
								while (el.value.charAt(end) === '\n') {
									const nl = el.value.indexOf('\n', end + 1);
									const nextEnd = nl < 0 ? el.value.length : nl;
									if (nextEnd > end + 1) break;
									end = nextEnd;
								}
								const ed = lineStart === 0
									? { start: 0, end: lineEnd, text: '' }
									: { start: lineStart - 1, end, text: '\n\n' };
								// v1.0.64: park the caret ON the blank line the exit leaves —
								// a following Enter para-splits the blank instead of continuing
								// the neighboring marker (the old landing restarted the loop)
								applyEdits([ed], lineStart === 0 ? 0 : ed.start + 1);
							} else if (onSplit && unitKind !== 'plain') {
								wwGesture('enter', { mode: 'line-continue' }); // v1.0.59 gesture trail
								// line-level item: commit + re-segment so the line just
								// left renders at once and the new item activates —
								// renumbering happens at pane level over the whole doc.
								// (plain blocks keep the frozen in-textarea Enter; their
								// onSplit serves the image-insert path only)
								const core = it.ordered ? wwOrderedCore(it.style, (it.num ?? 0) + 1, it.suffix) : it.bullet;
								const insert = '\n' + it.indent + core + ' ' + (WW_TASK_LINE.test(line) ? '[ ] ' : ''); // a typed task continues as a task (v1.0.93)
								onSplit(el.value.slice(0, caretStart) + insert + el.value.slice(caretStart), caretStart + insert.length);
							} else {
								const core = it.ordered ? wwOrderedCore(it.style, (it.num ?? 0) + 1, it.suffix) : it.bullet;
								const insert = '\n' + it.indent + core + ' ';
								applyEdits([{ start: caretStart, end: caretStart, text: insert }], caretStart + insert.length);
							}
							return;
						}
					}
					// v1.0.61 LOG-ONLY observers (no preventDefault, no logic change): line-end
					// (End / ⌘→) and document-edge (⌘↑ first-line-start, ⌘↓ last-line-end)
					// are native textarea moves with no custom path — the trail records that
					// the key ARRIVED and where the caret stood, so a dead key is
					// distinguishable from a no-op already at the boundary.
					if (!e.shiftKey && !e.altKey && !inCode && (e.key === 'End' || (e.key === 'ArrowRight' && e.metaKey) || (e.key === 'ArrowUp' && e.metaKey) || (e.key === 'ArrowDown' && e.metaKey))) {
						const nb = wwLineBounds(el.value, caretStart);
						wwGesture('nav', {
							to: e.key === 'ArrowUp' ? 'doc-start' : e.key === 'ArrowDown' ? 'doc-end' : 'line-end',
							caret: caretStart, len: el.value.length,
							atEdge: e.key === 'ArrowUp' ? nb.start === 0 : e.key === 'ArrowDown' ? el.value.charAt(nb.end) !== '\n' : caretStart === nb.end,
						}); // v1.0.61 gesture trail
						// v1.0.64: ⌘↑/⌘↓ hop to the document edge from ANY caret position.
						// The v1.0.62 edge-only interception never fired on multi-line
						// (continuation-carrying) units — the caret rarely sits exactly at
						// the unit boundary, and the user log showed the keys dead on
						// indented lines (nav logged, nothing moved). Within-unit moves
						// stay available via Home/End/↑/↓.
						if (onDocEdge && e.metaKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown') && caretStart === caretEnd) {
							if (onDocEdge(e.key === 'ArrowUp' ? -1 : 1)) { e.preventDefault(); return; }
						}
					}
					// vertical caret hops: ArrowUp/ArrowDown at the first/last line
					// move to the neighboring unit (rendered → activated)
					if ((e.key === 'ArrowUp' || e.key === 'ArrowDown') && !e.shiftKey && !e.metaKey && !e.ctrlKey && !e.altKey && caretStart === caretEnd) {
						const { start: lineStart, end: lineEnd } = wwLineBounds(el.value, caretStart);
						const atEdge = e.key === 'ArrowUp' ? lineStart === 0 : el.value.charAt(lineEnd) !== '\n';
						if (atEdge && onVertical && onVertical(e.key === 'ArrowUp' ? -1 : 1, caretStart - lineStart + pfxLen, caretStart + pfxLen, rawOrigin)) e.preventDefault();
					}
				},
			});
		}

		/** Memoized rendered block: html strings are cached by text, so typing
	 * in the active block skips re-rendering every other block entirely. */
		const WWBlockView = React.memo(function WWBlockView({ idx, html, onSelect }) {
			return h('div', { className: 'dr-ww-block', 'data-idx': idx, 'data-ww-unit': idx, onClick: onSelect, dangerouslySetInnerHTML: { __html: html } });
		});

		// ---------- line-level groups (v1.0.35) ----------
		/** token.attrs ([name, value] pairs) → React props, dropping the few
		 * attributes we must own (class/style) to keep group styling ours. */
		function wwAttrsToProps(attrs) {
			const out = {};
			for (const pair of attrs ?? []) {
				const name = pair[0];
				if (name === 'class' || name === 'style') continue;
				out[name === 'for' ? 'htmlFor' : name] = pair[1];
			}
			return out;
		}

		/** v1.0.72: per-SOURCE-LINE inline html of a list item's leading paragraph
		 * — { start, loose, html: [...] } or null. The paragraph's inline children
		 * split at the soft/hard breaks into one group per source line, each
		 * rendered with the renderer's own renderInline (identical markup to the
		 * whole-run render). An item whose text wraps onto further lines is
		 * edited ONE LINE AT A TIME (see WWItemLines): the rows come from here.
		 * null = not a single paragraph starting on the marker line and spanning
		 * exactly its soft lines (two paragraphs, a code span holding a newline,
		 * a fence…) — such items keep the whole-item editor. */
		function wwItemLines(md, tokens, from, env) {
			const open = tokens[from];
			if (!open || open.type !== 'paragraph_open' || !Array.isArray(open.map)) return null;
			// v1.0.115: a done task's text sits in dr_task_text_open/close around the inline (v1.0.108) — the wrapper is part of the paragraph; skipping it for inline tokens only had kept every done multi-line task on the whole-item editor (one textarea for all its lines)
			let k = from + 1;
			while (tokens[k] && tokens[k].type === 'dr_task_text_open') k += 1;
			const inl = tokens[k];
			k += 1;
			while (tokens[k] && tokens[k].type === 'dr_task_text_close') k += 1;
			const close = tokens[k];
			if (!inl || inl.type !== 'inline' || !Array.isArray(inl.children) || !close || close.type !== 'paragraph_close') return null;
			// one source line = nothing to split (the ordinary list item): skip the walk and the
			// extra renderInline — a 1k-item list rebuilds its model on every keystroke
			if (open.map[1] - open.map[0] < 2) return null;
			const groups = [[]];
			for (const c of inl.children) {
				if (c.type === 'softbreak' || c.type === 'hardbreak') groups.push([]);
				else groups[groups.length - 1].push(c);
			}
			if (groups.length !== open.map[1] - open.map[0]) return null; // line breaks ≠ source lines: not splittable
			try { return { start: open.map[0], loose: !open.hidden, html: groups.map((g) => md.renderer.renderInline(g, md.options, env)) }; } catch { return null; }
		}

		/** Build the editable tree of a list group from markdown-it tokens:
		 * { k:'run', html } for consecutive non-list tokens (a run renders via
		 * the real renderer, so inline/block fidelity inside an item is exact)
		 * and { k:'list', tag, attrs, items:[{ line, children, lines }] } per
		 * list — nested lists included, each item tagged with its first source
		 * line (token.map) to align with splitMdUnits (v1.0.72: `lines` = the
		 * per-line html of its leading paragraph, see wwItemLines). Returns null
		 * whenever the stream is not pure lists+runs (setext, hr, indented code
		 * at item level…) — the caller then falls back to whole-block rendering. */
		function wwListTree(md, tokens, from, to, env, runCache) {
			const nodes = [];
			let runFrom = -1;
			const flushRun = (end) => {
				if (runFrom < 0 || end <= runFrom) { runFrom = -1; return; }
				let html = '';
				try { html = md.renderer.render(tokens.slice(runFrom, end), md.options, env); } catch { html = ''; }
				if (html) {
					// v1.0.72: a run that is exactly ONE paragraph notes its source line span — the
					// line editor may only take over an item whose own text is such a paragraph (a
					// fence, a table, an indented code block or a second paragraph share the run
					// and must keep the whole-item editor; review finding)
					// v1.0.115: a done task's dr_task_text_open/close around the inline count as part of that paragraph (same reason as in wwItemLines)
					let cnt = 0;
					let pure = true;
					let last = '';
					for (let q = runFrom; q < end; q += 1) { const ty = tokens[q].type; if (ty === 'dr_task_text_open' || ty === 'dr_task_text_close') continue; cnt += 1; last = ty; if (cnt === 2 && ty !== 'inline') pure = false; }
					const para = pure && cnt === 3 && last === 'paragraph_close' && tokens[runFrom].type === 'paragraph_open' && Array.isArray(tokens[runFrom].map) ? [tokens[runFrom].map[0], tokens[runFrom].map[1]] : null;
					const key = para ? `${html}\u0000${para[0]}-${para[1]}` : html; // the same html on other lines is another node
					const cached = runCache.get(key);
					if (cached !== undefined) nodes.push(cached);
					else { const node = { k: 'run', html, para }; runCache.set(key, node); nodes.push(node); }
				}
				runFrom = -1;
			};
			let i = from;
			while (i < to) {
				const t = tokens[i];
				if (t.type === 'bullet_list_open' || t.type === 'ordered_list_open') {
					flushRun(i);
					let depth = 0, j = i;
					for (; j < to; j++) {
						const ty = tokens[j].type;
						if (ty === 'bullet_list_open' || ty === 'ordered_list_open') depth += 1;
						else if (ty === 'bullet_list_close' || ty === 'ordered_list_close') { depth -= 1; if (depth === 0) break; }
					}
					if (depth !== 0) return null;
					const items = [];
					let k = i + 1;
					while (k < j) {
						if (tokens[k].type !== 'list_item_open') { k += 1; continue; }
						let d2 = 0, m = k;
						for (; m < j; m++) {
							const ty = tokens[m].type;
							if (/^(?:bullet_list|ordered_list|list_item)_open$/.test(ty)) d2 += 1;
							else if (/^(?:bullet_list|ordered_list|list_item)_close$/.test(ty)) { d2 -= 1; if (d2 === 0) break; }
						}
						if (d2 !== 0) return null;
						const line = Array.isArray(tokens[k].map) ? tokens[k].map[0] : -1;
						if (line < 0) return null;
						const children = wwListTree(md, tokens, k + 1, m, env, runCache);
						if (children === null) return null;
						items.push({ line, children, lines: wwItemLines(md, tokens, k + 1, env) });
						k = m + 1;
					}
					nodes.push({ k: 'list', tag: t.type === 'bullet_list_open' ? 'ul' : 'ol', attrs: wwAttrsToProps(t.attrs), items });
					i = j + 1;
				} else {
					if (runFrom < 0) runFrom = i;
					i += 1;
				}
			}
			flushRun(to);
			return nodes;
		}

		/** Memoized run: React compares dangerouslySetInnerHTML by object
		 * identity, so an equal html string would still re-parse the DOM —
		 * memo on the string keeps sibling items untouched while the active
		 * item is being typed into. */
		const WWRunView = React.memo(function WWRunView({ html }) {
			return h('div', { className: 'dr-ww-run', dangerouslySetInnerHTML: { __html: html } });
		});

		/** Memoized blockquote row. */
		const WWRowView = React.memo(function WWRowView({ flat, html, onPick }) {
			return h('div', { className: 'dr-ww-row', 'data-ww-unit': flat, onClick: (e) => onPick(e, flat, e.currentTarget), dangerouslySetInnerHTML: { __html: html } });
		});

		/** Memoized paragraph line (v1.0.35): carries dr-ww-block so existing
		 *  block affordances (hover pill, click-to-activate, tree queries) work. */
		const WWParaRowView = React.memo(function WWParaRowView({ flat, html, onPick }) {
			return h('div', { className: 'dr-ww-block dr-ww-para-line', 'data-ww-unit': flat, onClick: (e) => onPick(e, flat, e.currentTarget), dangerouslySetInnerHTML: { __html: html } });
		});

		/** A tight-list group: renders the REAL nested <ul>/<ol> tree from
		 * markdown-it tokens; the active item's <li> hosts the textarea while
		 * every sibling stays rendered html. Falls back to a whole-block view
		 * when the token stream is not a pure list tree or a unit line cannot
		 * be aligned (content must never silently vanish). */
	/** v1.0.71: a DEGRADED list group shows ONE textarea over the whole block,
	 * but the pane's pending caret is relative to the ACTIVE UNIT's start, not
	 * to the block's. Relocate it to the block origin. Reads derive from the
	 * pane's ref and writes go back to it, so the editor's mount effect still
	 * consumes the pane's entry exactly once (before the fix: hop onto the 2nd
	 * item of a degraded block → the caret sat at the block start, ~36 KB away
	 * from the item the user had just reached; typing then landed there). */
	function wwBlockPending(pending, base) {
		if (!pending) return pending;
		return {
			get current() { const p = pending.current; return p && typeof p.rel === 'number' ? { rel: base + p.rel, len: p.len ?? 0 } : p; },
			set current(v) { pending.current = v; },
		};
	}

		/** v1.0.72: the source lines of a list item unit when it is edited LINE BY LINE, else
		 * null. True when the unit is one paragraph — the marker line plus its soft
		 * continuation lines — that markdown-it renders per line (wwItemLines), and nothing
		 * else precedes the nested lists. Single-line items (the ordinary case) and items
		 * holding a second block (a blank line, a fence…) keep the whole-item editor. */
		function wwLineRows(u, it) {
			if (!it.lines || u == null) return null;
			const lines = u.display.split('\n');
			if (lines.length < 2 || it.lines.start !== it.line || it.lines.html.length !== lines.length) return null;
			if (it.children[0]?.k !== 'run' || it.children.slice(1).some((ch) => ch.k === 'run')) return null;
			return lines;
		}
		/** v1.0.72: the ACTIVE form of the same items — line rows whenever the item's own
		 * text is a paragraph (first child) followed by nested lists at most. Deliberately
		 * looser than wwLineRows: while the unit is active its segmentation is frozen, and a
		 * line the user is typing may ALREADY parse as something else (the empty "1." under
		 * "2. 8" becomes the nested item "1. x" with the first typed character) — the rows
		 * must not collapse into a raw whole-item textarea under the caret mid-word. Their
		 * html therefore comes from each line's own text (lineHtml), not from the tokens. */
		function wwLineRowsActive(u, it) {
			if (u == null || !it) return null;
			const lines = u.display.split('\n');
			if (lines.length < 2) return null;
			// the item's own text must be ONE paragraph starting on the marker line: a fence, a
			// table, an indented code block or a second paragraph inside the item share the run
			// with it (or replace it) — whole-item editor, as before (review finding: they were
			// split into text rows and a join on them corrupted the block)
			const run = it.children[0];
			if (!run || run.k !== 'run' || !run.para || run.para[0] !== it.line || run.para[1] > it.line + lines.length) return null;
			if (!it.children.slice(1).every((ch) => ch.k === 'list')) return null;
			return lines;
		}

		/** v1.0.72: the ACTIVE form of a multi-line list item (its text wraps onto
		 * continuation lines). ONE row per source line; only the caret's line is the
		 * textarea, the other lines stay rendered — so the pill covers the clicked line
		 * only and nothing moves: the textarea holds its line WITHOUT the marker / the
		 * continuation indent. (v1.0.71 put every line into one raw textarea: the pill
		 * spread over the child-level line below, and that line's 16 leading spaces
		 * pushed its text to the right — user report 2026-11-23.) `line` is the caret's
		 * line; the pane moves it through `pending` + caretNonce (arrow hops, clicks on a
		 * rendered row) and gestures re-land through splitUnit the same way. */
		function WWItemLines({ u, it, lines, editorProps, renderSubs, lineHtml }) {
			const [line, setLine] = useState(() => wwLineAt(lines, editorProps.pending?.current?.rel));
			const k = Math.max(0, Math.min(lines.length - 1, line)); // the unit lost lines under the caret: keep the last one
			useEffect(() => { if (line !== k) setLine(k); }, [line, k]);
			const rowStyle = { display: 'flex', alignItems: 'flex-start' };
			const mIt = wwParseItem(lines[0]);
			const markerCore = mIt !== null ? lines[0].slice(mIt.indentLen, mIt.coreLen) : '';
						const taskOf0 = WW_TASK_PREFIX.exec(lines[0].slice(wwMarkerEnd(lines[0])))?.[0] ?? ''; // v1.0.93
						const taskBox0 = taskOf0 ? h('input', { key: taskOf0.charAt(1) !== ' ' ? 'b1' : 'b0', type: 'checkbox', className: 'dr-task-box', defaultChecked: taskOf0.charAt(1) !== ' ', readOnly: true, tabIndex: -1, 'aria-hidden': 'true', style: { alignSelf: 'center' } }) : null; // keyed by its state: the row persists across renders, and a checkbox React only sets at mount must be remounted to show a toggle made from another line (real-Chromium finding, v1.0.99) // level with its line: the row aligns to the top and a checkbox is shorter than the line (v1.0.99)
						const boxInMarker0 = !!taskOf0 && mIt !== null && !mIt.ordered; // v1.0.114: a bullet task's checkbox takes the marker column — level with an ordered sibling's number, the texts start at the same column (a reader's request)
						const markerShown0 = boxInMarker0 ? taskBox0 : markerCore;
			return h('li', { 'data-ww-unit': u.flat, className: 'dr-ww-item-active' + (wwTaskClass(lines[0]) ? ' ' + wwTaskClass(lines[0]) : ''), style: { display: 'list-item', marginLeft: '-1.6em' } },
				lines.map((ln, i) => {
					if (i === k) {
						// the EDITED row always reserves the marker slot (empty on a continuation
						// line), so its textarea starts at the very column the rendered text has
						return h('div', { key: `ln${i}`, className: 'dr-ww-item-row', 'data-ww-line': i, style: rowStyle },
							h('span', { key: 'm', className: 'dr-ww-item-marker', 'aria-hidden': 'true', style: WW_MARKER_STYLE }, i === 0 ? markerShown0 : ''),
							i === 0 && !boxInMarker0 ? taskBox0 : null,
							h(WWBlockEditor, { key: 'e', text: ln, unitKind: 'item', lines, line: k, onLine: setLine, ...editorProps, onChange: u.commit, onSplit: u.split, onExit: u.exit, onDeleteLine: u.del, tabWin: u.tabWin }),
						);
					}
					// a rendered sibling line: its pill must match the edited row's exactly —
					// which bleeds 6px past the retracted li edge on either side (v1.0.89) — so
					// it retracts by that bleed only (class default: one marker gutter + 6px).
					// Only the item's own line has a marker to draw; a continuation line
					// takes the content column from the row's 1.6em padding (the class keeps it)
					return h('div', { key: `ln${i}`, className: 'dr-ww-line dr-ww-item-idle', 'data-ww-line': i,
						style: i === 0 ? { ...rowStyle, marginLeft: '-6px', paddingLeft: '6px' } : { marginLeft: '-6px' } },
						i === 0 ? h('span', { key: 'm', className: 'dr-ww-item-marker', 'aria-hidden': 'true', style: WW_MARKER_STYLE }, markerShown0) : null,
												i === 0 && !boxInMarker0 ? taskBox0 : null, // v1.0.115: a bullet task's checkbox is in the marker above — rendered here too, a multi-line task showed two while its caret sat on a continuation line
						h('div', { key: 'c', className: 'dr-ww-run', dangerouslySetInnerHTML: { __html: lineHtml(i === 0 && taskOf0 ? ln.slice(wwLinePrefix(ln, 0) + taskOf0.length) : ln.slice(wwLinePrefix(ln, i))) } })); // the marker row of a task item: the checkbox stands for the prefix (v1.0.99)
				}),
				// the nested lists BELOW the item's own lines, in the .dr-ww-sub wrapper (the active
				// li is retracted by one marker gutter, the wrapper restores it — v1.0.70; without it
				// the children slid 1.6em to the left while a multi-line parent was active). While the
				// unit is active its lines may already parse as a nested list ("2. 8" + the empty
				// "1. " that just became "1. x") — that list IS the unit's second line, shown as its
				// row: rendering it here too drew the line twice (found in the browser harness)
				h('div', { key: 'sub', className: 'dr-ww-sub', style: { marginLeft: '1.6em' } }, it.children.filter((ch) => ch.k !== 'run' && (ch.items?.[0]?.line ?? Infinity) >= u.line + lines.length).map((ch, s2) => renderSubs(ch, s2))));
		}

		function WWListGroup({ md, text, dir, gid, items, active, editorProps, onSelect, onWholeEdit, fallbackHtml, renderVirt, lineHtml }) {
		const itemsRef = useRef(items); itemsRef.current = items; // items identity changes every pane render; only its CONTENT matters and that is stable while text is unchanged
		// v1.0.71: the VIRTUAL unit (the blank line the caret parked on inside
		// this loose list) is a MEMBER of the group, so the list stays ONE list.
		// The pane used to split the block in two halves at the virtual: both
		// halves were keyed `g${group}` (React duplicate-key warnings), the
		// second half's items kept BLOCK-relative line numbers its own text
		// could not match and it fell back to a non-interactive whole-block view
		// (a nested second half even rendered as an indented CODE BLOCK), and
		// the group-geometry click mapped against the WHOLE block while showing
		// one half — a click on an item below the blank activated another unit.
		const virt = items.find((u) => u.virt) ?? null;
		const base = items.length > 0 ? items[0].start : 0;
		const vFrom = virt ? virt.start - base : -1;
		const vTo = virt ? virt.end - base : -1;
		// what markdown-it parses: the block WITHOUT the virtual's own typed
		// text — while the user types on the blank line the surrounding list
		// must not re-parse into "list, paragraph, list" and degrade
		const src = useMemo(() => (vTo > vFrom ? text.slice(0, vFrom) + text.slice(vTo) : text), [text, vFrom, vTo]);
		const model = useMemo(() => {
			if (!md || typeof md.parse !== 'function' || typeof md.renderer?.render !== 'function' || src.length > 65536) return null;
			const env = { dir, outline: [], occurrences: new Map(), ww: true }; // ww: the task checkboxes are clickable here
			let tokens = null;
			try { tokens = md.parse(src, { ...env, docStart: false }); } catch { tokens = null; }
			if (!tokens) return null;
			const runCache = new Map();
			const nodes = wwListTree(md, tokens, 0, tokens.length, env, runCache);
			if (nodes === null) return null;
			for (const nd of nodes) if (nd.k !== 'list') return null; // stray top-level content: not a list group
			const seen = new Set();
			const collect = (nds) => {
				for (const nd of nds) {
					if (nd.k !== 'list') continue;
					for (const it of nd.items) { seen.add(it.line); collect(it.children); }
				}
			};
			collect(nodes);
			for (const u of itemsRef.current) if (!u.virt && !seen.has(u.line)) return null; // a unit without its <li>: fall back whole-block
			return { nodes };
		}, [md, src, dir]);
		if (!model) {
			const activeItem = items.find((u) => u.flat === active);
			if (activeItem) {
				// degraded while editing: keep the caret — the group turns into
				// one block-level textarea until the next re-segmentation
				const nl = text.endsWith('\n') ? '\n' : '';
				return h('div', { className: 'dr-ww-block', 'data-ww-unit': activeItem.flat, 'data-ww-base': base },
					h(WWBlockEditor, { text: text.slice(0, text.length - nl.length), unitKind: 'plain', unitIdx: activeItem.flat, ...editorProps, pending: wwBlockPending(editorProps.pending, activeItem.start - base), onChange: (next) => onWholeEdit(next + nl) }));
			}
			return h('div', { className: 'dr-ww-block', 'data-ww-group': gid, onClick: onSelect, dangerouslySetInnerHTML: { __html: typeof fallbackHtml === 'function' ? fallbackHtml() : fallbackHtml } }); // v1.0.71: lazy — see the pane
		}
		const byLine = new Map(items.filter((u) => !u.virt).map((u) => [u.line, u]));
		// the virtual's row goes right BEFORE the <li> of the unit that follows it
		const vNextLine = virt ? (items[items.indexOf(virt) + 1]?.line ?? null) : null;
		let vPlaced = false;
		const vRow = (key) => { vPlaced = true; return renderVirt ? renderVirt(virt, key) : null; };
		// v1.0.72: markdown-it parses "2. 81." as an EMPTY item "2." holding a nested list
		// "81." that starts on the SAME source line — the nested item looked the same unit up
		// again and the active editor was rendered twice (found while joining "2. 8" + "1.").
		// A nested item therefore never claims a unit that an ENCLOSING item already sits on
		// (`ancLines` = the source lines of the enclosing items). v1.0.73: this used to be a
		// per-render Set of claimed units — but a component re-render (the line editor moving to
		// another row of a multi-line item) runs these closures again within the same render
		// pass, and the nested list then lost its unit: "c" under "1. first / wrapped" could no
		// longer be clicked once the caret sat on the second row.
		const renderNodes = (nodes, keyBase, ancLines = EMPTY_LINES) => nodes.map((nd, idx) => {
				if (nd.k === 'run') return h(WWRunView, { key: `${keyBase}r${idx}`, html: nd.html });
			const lis = nd.items.map((it, k2) => {
					let u = byLine.get(it.line);
					if (u != null && ancLines.includes(it.line)) u = undefined;
					const isActive = u != null && u.flat === active;
					const own = ancLines === EMPTY_LINES ? [it.line] : [...ancLines, it.line]; // this item encloses everything rendered below it
					if (isActive) {
						// v1.0.72: a multi-line item is edited one line at a time (see WWItemLines)
						const lineRows = wwLineRowsActive(u, it);
						if (lineRows) {
							return h(WWItemLines, { key: `${keyBase}i${k2}`, u, it, lines: lineRows, editorProps, lineHtml,
								renderSubs: (ch, s2) => renderNodes([ch], `${keyBase}i${k2}a${s2}-`, own) }); // v1.0.68: the nested lists stay rendered below the rows
						}
						// v1.0.50: the marker renders as its own fixed-width
						// element; the textarea holds the CONTENT only, so the
						// text column cannot shift between rendered and edited.
						// v1.0.52: alignment ALSO as inline styles. v1.0.55: the
						// li stays display:list-item (counted by <ol> numbering —
						// display:flex DROPPED it from the sequence and every
						// sibling below the active row numbered one low) and the
						// flex row moves into an inner wrapper
						const mIt = wwParseItem(u.display);
						const markerCore = mIt !== null ? u.display.slice(mIt.indentLen, mIt.coreLen) : '';
												// v1.0.93: a task shows its checkbox in the marker column (a bullet task's bullet gives way to it)
												const taskOf0 = WW_TASK_PREFIX.exec(u.display.slice(wwMarkerEnd(u.display)))?.[0] ?? '';
												const taskBox0 = taskOf0 ? h('input', { key: taskOf0.charAt(1) !== ' ' ? 'b1' : 'b0', type: 'checkbox', className: 'dr-task-box', defaultChecked: taskOf0.charAt(1) !== ' ', readOnly: true, tabIndex: -1, 'aria-hidden': 'true', style: { alignSelf: 'center' } }) : null; // keyed by its state: the row persists across renders, and a checkbox React only sets at mount must be remounted to show a toggle made from another line (real-Chromium finding, v1.0.99) // level with its line: the row aligns to the top and a checkbox is shorter than the line (v1.0.99)
												const boxInMarker0 = !!taskOf0 && mIt !== null && !mIt.ordered; // v1.0.114: a bullet task's checkbox takes the marker column — level with an ordered sibling's number, the texts start at the same column (a reader's request)
						const markerShown0 = boxInMarker0 ? taskBox0 : markerCore;
						// v1.0.68: the active PARENT keeps its nested lists — the li
						// used to host only [marker | textarea], the subtree VANISHED
						// while active, and the captured box height (the whole li,
						// subtree included) inflated the textarea to ~6 rows: a gray
						// pill covering every row below (user screenshot: activating
						// "    1. 8" lit 6 rows and hid its children). The subs render
						// as siblings of the editor row, exactly like the idle branch.
						const subsA = [];
						for (const ch of it.children) if (ch.k !== 'run') subsA.push(ch);
						return h('li', { key: `${keyBase}i${k2}`, 'data-ww-unit': u.flat, className: 'dr-ww-item-active' + (wwTaskClass(u.display) ? ' ' + wwTaskClass(u.display) : ''),
								style: { display: 'list-item', marginLeft: '-1.6em' } },
							h('div', { key: 'r', className: 'dr-ww-item-row', style: { display: 'flex', alignItems: 'flex-start' } },
								h('span', { key: 'm', className: 'dr-ww-item-marker', 'aria-hidden': 'true',
									style: WW_MARKER_STYLE }, markerShown0),
																	boxInMarker0 ? null : taskBox0,
								h(WWBlockEditor, { key: 'e', text: u.display, unitKind: 'item', ...editorProps, onChange: u.commit, onSplit: u.split, onExit: u.exit, onDeleteLine: u.del, tabWin: u.tabWin })),
							h('div', { key: 'sub', className: 'dr-ww-sub', style: { marginLeft: '1.6em' } }, subsA.map((ch, s2) => renderNodes([ch], `${keyBase}i${k2}a${s2}-`, own))));
					}
					// the item's OWN line (its runs) wraps in one box; nested
					// lists become siblings of that box — the hover pill and the
					// active pill both cover exactly this one line, never the
					// whole subtree a parent <li> would span
					// v1.0.72: an idle multi-line item is ONE ROW PER SOURCE LINE — the same rows the
					// active form edits, so hovering and clicking address the line under the pointer
					// (the whole run used to be one box: a click in the blank area of any of its lines
					// snapped to the end of the LAST line)
					const lineRows = wwLineRows(u, it);
					if (lineRows) {
						const wrap = (html) => (it.lines.loose ? `<p>${html}</p>` : html);
						return h('li', { key: `${keyBase}i${k2}`, 'data-ww-unit': u.flat, className: wwTaskClass(u.display) },
							lineRows.map((_, i) => h('div', { key: `ln${i}`, className: 'dr-ww-line', 'data-ww-line': i }, h(WWRunView, { key: 'r', html: wrap(it.lines.html[i]) }))),
							it.children.filter((ch) => ch.k !== 'run').map((ch, s2) => renderNodes([ch], `${keyBase}i${k2}s${s2}-`, own)));
					}
					const runs = [];
					const subs = [];
					for (const ch of it.children) (ch.k === 'run' ? runs : subs).push(ch);
					return h('li', { key: `${keyBase}i${k2}`, 'data-ww-unit': u != null ? u.flat : undefined, className: wwTaskClass(u?.display) },
						h('div', { key: 'ln', className: 'dr-ww-line' }, runs.map((ch, r2) => h(WWRunView, { key: `lnr${r2}`, html: ch.html }))),
						subs.map((ch, s2) => renderNodes([ch], `${keyBase}i${k2}s${s2}-`, own)));
			});
			// v1.0.71: the virtual's row sits right before the <li> of the unit that follows it
			const vAt = virt && !vPlaced ? nd.items.findIndex((it) => it.line === vNextLine) : -1;
			if (vAt >= 0) lis.splice(vAt, 0, vRow(`${keyBase}v`));
			return h(nd.tag, { key: `${keyBase}l${idx}`, ...nd.attrs, 'data-ww-group': keyBase === 'g' ? gid : undefined, onClick: onSelect }, lis);
		});
		const out = renderNodes(model.nodes, 'g');
		// the unit after the virtual has no <li> of its own (cannot happen once
		// the model aligned) — never drop the row the caret is sitting on
		if (virt && !vPlaced && renderVirt) out.push(renderVirt(virt, 'gv'));
		return h(React.Fragment, null, out);
		}

		/** A blockquote group: one real <blockquote> whose lines are rows —
		 * rendered html when idle, the source textarea for the active line. */
		function WWQuoteGroup({ gid, htmlForRow, items, active, editorProps, onSelect }) {
			const co0 = /^ {0,3}>[ \t]?\[!([A-Za-z0-9_-]+?)\]([+-])?/u.exec(items[0]?.display ?? ''); // v1.0.94: a callout's first row styles the whole quote
							const coType = co0 ? (DR_CALLOUT_TYPES.has(co0[1].toLowerCase()) ? co0[1].toLowerCase() : 'note') : '';
							return h('blockquote', { className: 'dr-ww-quote' + (coType ? ` dr-callout dr-callout-${coType}` : ''), 'data-ww-group': gid, onClick: onSelect },
				items.map((u) => u.flat === active
					? h('div', { key: `a${u.flat}`, className: 'dr-ww-row dr-ww-row-active' },
						h(WWBlockEditor, { text: u.display, unitKind: 'row', ...editorProps, onChange: u.commit, onSplit: u.split, onExit: u.exit, onDeleteLine: u.del }))
					: h(WWRowView, { key: `b${u.flat}`, flat: u.flat, html: htmlForRow(u), onPick: onSelect })));
		}

		/** v1.0.71: the whole-document undo stack. Entries are { text, caret } snapshots;
		 * `seq` counts undo/redo operations and `seqAt` is the value a push last saw —
		 * a burst coalesces only while the two agree (no undo/redo in between). */
		function wwFreshUndo() {
			return { stack: [], redo: [], at: 0, seq: 0, seqAt: 0 };
		}


		// Moves operate on the parser's source ranges and keep each intervening gap in its original slot.
		// Offsets refer to the current draft (UTF-16), including any CRs in CRLF separators.
		function wwMoveLines(text) {
			const rows = [];
			for (let at = 0; ; ) {
				const nl = text.indexOf('\n', at);
				const stop = nl < 0 ? text.length : nl;
				const end = nl >= 0 && text[stop - 1] === '\r' ? stop - 1 : stop;
				rows.push({ at, end, blank: /^[ \t]*$/u.test(text.slice(at, end)) });
				if (nl < 0) return rows;
				at = nl + 1;
			}
		}

		function wwMoveLineAt(rows, at) {
			let lo = 0, hi = rows.length;
			while (lo + 1 < hi) {
				const mid = (lo + hi) >>> 1;
				if (rows[mid].at <= at) lo = mid;
				else hi = mid;
			}
			return lo;
		}

		function wwMoveSpan(rows, a, b) {
			if (!Number.isInteger(a) || !Number.isInteger(b) || a < 0 || b > rows.length || b <= a) return null;
			while (a < b && rows[a].blank) a += 1;
			while (a < b && rows[b - 1].blank) b -= 1;
			return a < b ? { a, b, start: rows[a].at, end: rows[b - 1].end } : null;
		}

		function wwMoveFenceClosed(text, rows, token, a, b) {
			if (b - a < 2 || !rows[b - 1] || !token.markup) return false;
			const last = rows[b - 1];
			const closing = /^[ \t]*(?:>[ \t]*)*([\x60]{3,}|~{3,})[ \t]*$/u.exec(text.slice(last.at, last.end));
			if (!closing || closing[1][0] !== token.markup[0] || closing[1].length < token.markup.length) return false;
			const count = b - a - 2;
			const body = token.content ?? '';
			return count === 0 ? body === '' : body.endsWith('\n') && body.split('\n').length - 1 === count;
		}

		function wwMoveRead(text, md) {
			if (/\r(?!\n)/u.test(text)) return null; // the editor segments LF and CRLF
			const rows = wwMoveLines(text);
			const env = {};
			let tokens;
			try { tokens = md.parse(text, env); } catch { return null; }
			if (!Array.isArray(tokens)) return null;
			// The front-matter rule removes its source before parsing the rest of the note.
			const fm = env.drFrontMatter?.lines ?? 0;
			if (!Number.isInteger(fm) || fm < 0 || fm > rows.length) return null;
			const parts = [];
			const records = [];
			if (fm) parts.push({ ...wwMoveSpan(rows, 0, fm), kind: 'protected', front: true, type: 'dr_frontmatter' });
			const activeLists = [];
			let depth = 0, part = null;
			for (const t of tokens) {
				const a = t.map?.[0] + fm;
				const b = t.map?.[1] + fm;
				const span = wwMoveSpan(rows, a, b);
				records.push({ token: t, span });
				const list = t.type === 'bullet_list_open' || t.type === 'ordered_list_open';
				if (t.nesting === -1) {
					depth -= 1;
					if (depth === 0) part = null;
					if (t.type === 'bullet_list_close' || t.type === 'ordered_list_close') activeLists.pop();
					if (depth < 0) return null;
					continue;
				}
				if (depth === 0) {
					part = span ? { ...span, type: t.type, token: t, groups: [], unsafe: false, inline: null } : null;
					if (part) {
						part.kind = list ? 'list' : t.type === 'heading_open' ? 'heading'
							: /^(?:paragraph_open|blockquote_open|fence|table_open|code_block|hr)$/u.test(t.type) ? 'block' : 'protected';
						parts.push(part);
					}
				}
				if (part?.type === 'paragraph_open' && t.type === 'inline') part.inline = t;
				if (part && t.type === 'fence' && !wwMoveFenceClosed(text, rows, t, a, b)) part.unsafe = true;
				if (part && depth > 0 && t.type === 'dr_fn_def_open') part.unsafe = true;
				if (list) {
					const group = { token: t, owned: [] };
					part?.groups.push(group);
					activeLists.push(group);
				}
				if (t.type === 'list_item_open' && activeLists.length) {
					const group = activeLists[activeLists.length - 1];
					group.owned.push(span);
					if (part && !span) part.unsafe = true;
				}
				if (t.nesting === 1) depth += 1;
				else if (depth === 0) part = null;
			}
			if (depth !== 0) return null;
			const complete = [];
			let at = 0;
			const addUnknown = (before) => {
				// Reference definitions and tokens without a map remain anchored in their original order.
				const span = wwMoveSpan(rows, at, before);
				if (span) complete.push({ ...span, type: 'unknown', kind: 'protected' });
			};
			for (const p of parts) {
				if (p.a < at) return null;
				addUnknown(p.a);
				complete.push(p);
				at = p.b;
			}
			addUnknown(rows.length);
			return { rows, parts: complete, records, env, fm };
		}

		function wwMoveUnitSpan(text, rows, sg) {
			if (!Number.isInteger(sg?.start) || !Number.isInteger(sg.end) || sg.start < 0 || sg.end < sg.start || sg.end > text.length) return false;
			if (sg.start === sg.end || /^[ \t\r\n]*$/u.test(text.slice(sg.start, sg.end))) return null;
			const a = wwMoveLineAt(rows, sg.start);
			const b = wwMoveLineAt(rows, sg.end - 1) + 1;
			const span = wwMoveSpan(rows, a, b);
			if (!span || span.start < sg.start || span.end > sg.end) return false;
			return span;
		}

		function wwMoveMark(token, { block = false, inline = true } = {}) {
			if (!token) return null;
			return [
				token.type, token.tag, token.level, token.nesting, !!token.hidden, token.markup, token.attrs, token.meta,
				block && token.type === 'list_item_open' ? '' : token.info,
				inline ? token.content : '',
				inline ? token.children?.map((t) => wwMoveMark(t)) : null,
			];
		}

		// A break inside emphasis, a link, a code span or another inline construct is not a row boundary.
		function wwMoveInlineRows(token, length) {
			if (!Array.isArray(token?.children)) return null;
			const lines = [[]], breaks = [];
			let depth = 0;
			for (const t of token.children) {
				if (t.type === 'softbreak' || t.type === 'hardbreak') {
					if (depth !== 0) return null;
					breaks.push(t.type);
					lines.push([]);
				} else {
					if (t.content?.includes('\n')) return null;
					depth += t.nesting ?? 0;
					if (depth < 0) return null;
					lines[lines.length - 1].push(wwMoveMark(t));
				}
			}
			return depth === 0 && lines.length === length ? { lines, breaks } : null;
		}

		const wwMoveOrdered = /^([ \t]*)(\d{1,9})([.)])(?=[ \t]|$)/u;

		function wwMoveModel(text, segs, md) {
			if (typeof text !== 'string' || !Array.isArray(segs) || typeof md?.parse !== 'function') return null;
			const parsed = wwMoveRead(text, md);
			if (!parsed) return null;
			const { rows, parts } = parsed;
			const byUnit = new Array(segs.length), items = new Array(segs.length), lines = new Array(segs.length);
			const blocks = [];
			const unitParts = [];
			const joins = new Set();
			let p = 0, prevEnd = 0;
			for (let i = 0; i < segs.length; i++) {
				const span = wwMoveUnitSpan(text, rows, segs[i]);
				if (span === false) return null;
				if (!span) continue;
				if (span.start < prevEnd) return null;
				prevEnd = span.end;
				while (p < parts.length && parts[p].end <= span.start) p += 1;
				if (p >= parts.length || parts[p].start > span.start) return null;
				let q = p;
				while (q + 1 < parts.length && span.end > parts[q].end && parts[q + 1].start < span.end) { joins.add(q); q += 1; }
				if (span.end > parts[q].end) return null;
				unitParts.push({ i, p, span });
			}
			const owner = [];
			for (let p = 0; p < parts.length; ) {
				let q = p;
				while (joins.has(q)) q += 1;
				const first = parts[p], last = parts[q];
				const multiple = p !== q;
				const block = {
					kind: multiple || first.unsafe ? 'protected' : first.kind, start: first.start, end: last.end,
					first: -1, last: -1, movable: false,
					spec: first, front: first.front === true, entries: [], merged: multiple,
				};
				blocks.push(block);
				for (let i = p; i <= q; i++) owner[i] = block;
				p = q + 1;
			}
			for (const entry of unitParts) {
				const block = owner[entry.p];
				if (block.first < 0) block.first = entry.i;
				block.last = entry.i;
				block.entries.push(entry);
				byUnit[entry.i] = block;
			}

			for (const block of blocks) {
				const own = block.entries;
				if (!own.length || own[0].span.start !== block.start || own[own.length - 1].span.end !== block.end) return null;
				let from = block.start;
				for (const { span } of own) {
					if (!/^[ \t\r\n]*$/u.test(text.slice(from, span.start))) return null;
					from = span.end;
				}
				if (block.kind === 'heading' || block.kind === 'protected') continue;
				block.movable = true;

				if (block.kind === 'list') {
					// Every rendered item must correspond to exactly one editor unit on its marker line.
					const starts = new Map(own.map((e, k) => [e.span.start, k]));
					const itemRows = own.map((e) => ({ at: e.span.start }));
					const specs = block.spec.groups;
					if (own.some((e) => segs[e.i].unit !== 'item' || segs[e.i].group !== segs[own[0].i].group)
						|| specs.reduce((n, g) => n + g.owned.length, 0) !== own.length) {
						block.kind = 'protected';
						block.movable = false;
						continue;
					}
					const staged = new Map();
					let aligned = true;
					for (const group of specs) {
						const siblings = [];
						const ordered = group.token.type === 'ordered_list_open';
						const start = ordered ? Number(group.token.attrGet?.('start') ?? 1) : null;
						siblings.numbering = ordered ? { start, delimiter: group.token.markup } : null;
						for (const item of group.owned) {
							if (!item || !starts.has(item.start)) { aligned = false; break; }
							const a = starts.get(item.start);
							const first = own[a];
							const lastCut = wwMoveLineAt(itemRows, item.end - 1);
							const last = own[lastCut];
							const m = ordered ? wwMoveOrdered.exec(text.slice(first.span.start, rows[first.span.a].end)) : null;
							if (staged.has(first.i) || last.span.end !== item.end || (ordered && (!m || m[3] !== group.token.markup))) {
								aligned = false;
								break;
							}
							const range = {
								kind: 'item', start: item.start, end: item.end, first: first.i, last: last.i, siblings,
								movable: group.owned.length > 1 && (!ordered || (Number.isInteger(start) && start >= 0 && start + group.owned.length <= 1000000000)),
								digits: m ? { at: m[1].length, raw: m[2] } : null,
							};
							siblings.push(range);
							staged.set(first.i, range);
						}
						if (!aligned) break;
					}
					if (aligned && staged.size === own.length) for (const [i, range] of staged) items[i] = range;
					else { block.kind = 'protected'; block.movable = false; }
				}
				if (block.spec.type === 'paragraph_open' && block.spec.b - block.spec.a > 1) {
					const para = block.spec;
					const inlineRows = wwMoveInlineRows(para.inline, para.b - para.a);
					const safe = inlineRows && own.length === para.b - para.a
						&& own.every((e, k) => e.span.a === para.a + k && e.span.b === e.span.a + 1 && segs[e.i].unit === 'para');
					if (!safe) {
						for (const e of own) lines[e.i] = { movable: false, kind: 'line', first: e.i, last: e.i };
						continue;
					}
					const siblings = [];
					for (const e of own) {
						const range = { kind: 'line', start: e.span.start, end: e.span.end, first: e.i, last: e.i, movable: true, siblings, para };
						siblings.push(range);
						lines[e.i] = range;
					}
				}
			}
			for (let i = 0; i < blocks.length; i++) blocks[i].ordinal = i;
			return { text, md, parsed, blocks, byUnit, items, lines };
		}

		function wwMoveSlot(ranges, from, to, slot) {
			if (slot === to) return ranges[from];
			if (from < to && slot >= from && slot < to) return ranges[slot + 1];
			if (from > to && slot > to && slot <= from) return ranges[slot - 1];
			return ranges[slot];
		}

		function wwMoveGapAllowed(model, source, gap) {
			if (!model || !source?.movable || !Number.isInteger(gap)) return false;
			const ranges = source.siblings ?? model.blocks;
			const from = source.siblings ? ranges.indexOf(source) : source.ordinal;
			if (ranges[from] !== source || gap < 0 || gap > ranges.length || gap === from || gap === from + 1) return false;
			if (source.siblings) {
				const owned = source.kind === 'item' ? model.items : source.kind === 'line' ? model.lines : null;
				return owned?.[source.first] === source;
			}
			if (model.blocks[gap]?.front) return false;
			const to = gap > from ? gap - 1 : gap;
			// Cheap preview checks. The final plan also re-parses to catch context-dependent merges.
			for (let i = Math.max(0, Math.min(from, to) - 1); i < Math.min(ranges.length - 1, Math.max(from, to) + 1); i++) {
				const left = wwMoveSlot(ranges, from, to, i);
				const right = wwMoveSlot(ranges, from, to, i + 1);
				if (left.kind === 'list' && right.kind === 'list' && left.spec.type === right.spec.type
					&& left.spec.token.markup === right.spec.token.markup && right.ordinal !== left.ordinal + 1) return false;
				if (left.spec.type === 'paragraph_open' && right.spec.type === 'paragraph_open'
					&& !/\n[ \t\r]*\n/u.test(model.text.slice(ranges[i].end, ranges[i + 1].start))) return false;
			}
			return true;
		}

		function wwMoveRefs(env) {
			return JSON.stringify(Object.entries(env.references ?? {}).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0));
		}

		function wwMoveProof(model, after, lineMap, lineSource) {
			const before = model.parsed;
			if (before.fm !== after.fm || wwMoveRefs(before.env) !== wwMoveRefs(after.env)) return false;
			const marks = new Map();
			let lineDestination = null;
			const originalInline = lineSource?.para.inline;
			const sign = (token, span, a, b, end, excludeContent) => JSON.stringify([span ? a : null, span ? b : null, span ? end : null,
				wwMoveMark(token, { block: true, inline: !excludeContent })]);
			for (const { token, span } of before.records) {
				let a = Infinity, b = -1, count = 0;
				if (span) {
					for (let n = span.a; n < span.b; n++) {
						const dest = lineMap[n];
						// Trailing whitespace is a gap, but internal nonblank ranges must travel together.
						if (before.rows[n].blank) continue;
						if (!Number.isInteger(dest)) return false;
						a = Math.min(a, dest);
						b = Math.max(b, dest);
						count += 1;
					}
				}
				if (token === originalInline) lineDestination = { a, b };
				const key = sign(token, span, a, b, count, token === originalInline);
				marks.set(key, (marks.get(key) ?? 0) + 1);
			}
			let movedInline = null;
			for (const { token, span } of after.records) {
				const count = span ? after.rows.slice(span.a, span.b).reduce((n, line) => n + Number(!line.blank), 0) : 0;
				const omit = token.type === 'inline' && !!span && !!lineDestination && span.a === lineDestination.a && span.b - 1 === lineDestination.b;
				if (omit) movedInline = token;
				const key = sign(token, span, span?.a, (span?.b ?? 1) - 1, count, omit);
				const n = marks.get(key);
				if (!n) return false;
				if (n === 1) marks.delete(key); else marks.set(key, n - 1);
			}
			if (marks.size) return false;
			if (lineSource) {
				if (!lineDestination) return false;
				const { a, b, inline } = lineSource.para;
				const original = wwMoveInlineRows(inline, b - a);
				const moved = wwMoveInlineRows(movedInline, b - a);
				if (!original || !moved) return false;
				for (let n = a; n < b; n++) {
					const k = lineMap[n] - lineDestination.a;
					if (JSON.stringify(original.lines[n - a]) !== JSON.stringify(moved.lines[k])) return false;
					if (original.breaks[n - a] && moved.breaks[k] && original.breaks[n - a] !== moved.breaks[k]) return false;
				}
			}
			return true;
		}

		function wwMovePlan(model, source, gap, caret = -1, len = 0) {
			if (!wwMoveGapAllowed(model, source, gap)) return null;
			const ranges = source.siblings ?? model.blocks;
			const from = source.siblings ? ranges.indexOf(source) : source.ordinal;
			const to = gap > from ? gap - 1 : gap;
			const numbering = ranges.numbering;
			const { text, parsed } = model;
			const chunks = [];
			const strings = [];
			let length = 0, movedAt = -1;
			const append = (start, end, range = null, digits = null) => {
				if (start === end) return;
				let payload = text.slice(start, end);
				if (digits) payload = payload.slice(0, digits.at) + digits.next + payload.slice(digits.at + digits.raw.length);
				if (range === source) movedAt = length;
				chunks.push({ start, end, at: length, size: payload.length, digits, content: range !== null });
				strings.push(payload);
				length += payload.length;
			};
			append(0, ranges[0].start);
			for (let i = 0; i < ranges.length; i++) {
				const range = wwMoveSlot(ranges, from, to, i);
				let digits = null;
				if (numbering && Number(range.digits.raw) !== numbering.start + i) {
					digits = { ...range.digits, next: String(numbering.start + i).padStart(/^0\d/u.test(range.digits.raw) ? range.digits.raw.length : 0, '0') };
				}
				append(range.start, range.end, range, digits);
				if (i + 1 < ranges.length) append(ranges[i].end, ranges[i + 1].start);
			}
			append(ranges[ranges.length - 1].end, text.length);
			const next = strings.join('');
			if (movedAt < 0 || next === text) return null;
			const after = wwMoveRead(next, model.md);
			if (!after) return null;
			chunks.sort((a, b) => a.start - b.start);
			const offset = (chunk, position) => {
				let rel = position - chunk.start;
				const edit = chunk.digits;
				if (edit) {
					if (rel >= edit.at + edit.raw.length) rel += edit.next.length - edit.raw.length;
					else if (rel > edit.at) rel = edit.at + Math.min(rel - edit.at, edit.next.length);
				}
				return chunk.at + rel;
			};
			const lineMap = [];
			let pos = 0;
			for (const chunk of chunks) {
				while (pos < parsed.rows.length && parsed.rows[pos].at < chunk.end) {
					const at = offset(chunk, parsed.rows[pos].at);
					const line = wwMoveLineAt(after.rows, at);
					if (after.rows[line].at === at) lineMap[pos] = line;
					pos += 1;
				}
			}
			if (!wwMoveProof(model, after, lineMap, source.kind === 'line' ? source : null)) return null;
			if (Number.isInteger(caret) && caret >= 0 && caret <= text.length) {
				const chunk = chunks.find((c) => c.content && caret >= c.start && caret <= c.end)
					?? chunks.find((c) => caret >= c.start && caret < c.end)
					?? chunks[chunks.length - 1];
				const at = offset(chunk, caret);
				const end = Math.min(text.length, caret + (Number.isInteger(len) ? Math.max(0, len) : 0));
				let selected = 0;
				if (end > caret) {
					let expected = at;
					for (const piece of chunks) {
						const lo = Math.max(caret, piece.start);
						const hi = Math.min(end, piece.end);
						if (lo >= hi) continue;
						if (offset(piece, lo) !== expected) { expected = at; break; }
						expected = offset(piece, hi);
					}
					selected = expected - at;
				}
				return { text: next, caret: at, len: selected, movedAt };
			}
			return { text: next, caret: -1, len: 0, movedAt };
		}

		// The handle lives beside the article. Repainting it must never remount an
		// active textarea, interfere with a selection or add nodes to the Markdown.
		function WWMoveLayer({ art, value, segs, md, active, t, onFlash, revision, commit, blocked }) {
			const grip = useRef(null);
			const menu = useRef(null);
			const layer = useRef(null);
			const mode = useRef('block');
			const cache = useRef(null);
			const current = useRef(null);
			const gesture = useRef(null);
			const suppress = useRef(false);
			const pending = useRef(null);
			const [hover, setHover] = useState(null);
			const [open, setOpen] = useState(false);
			const [preview, setPreview] = useState(null);
			const live = useRef(null);
			const scroller = () => art.current?.closest('.dr-scroll');
			const unit = (i) => art.current?.querySelector('[data-ww-unit="' + i + '"]');
			const modelFor = () => {
				if (!md || blocked) return null;
				const hit = cache.current;
				if (hit?.segs === segs && hit.value === value && hit.md === md) return hit.model;
				const model = wwMoveModel(value, segs, md);
				cache.current = { segs, value, md, model };
				return model;
			};
			const valid = (h) => h && !blocked && h.value === value && h.segs === segs && h.revision != null && revision(value) === h.revision;
			const siblings = (h) => h.source.siblings || h.model.blocks;
			const clear = () => {
				current.current = null;
				setHover(null);
				setOpen(false);
				setPreview(null);
			};
			const cancel = () => {
				const g = gesture.current;
				gesture.current = null;
				if (g) {
					window.cancelAnimationFrame?.(g.frame);
					if (grip.current?.hasPointerCapture?.(g.id)) grip.current.releasePointerCapture(g.id);
					suppress.current = true;
				}
				clear();
			};
			const label = (h) => t('panel.' + (h.unsafeLine ? 'moveWhole' : { line: 'moveLine', item: 'moveItem', list: 'moveList' }[h.source.kind] || (h.paragraph ? 'movePara' : 'moveBlock')));
			const bounds = (range) => {
				const first = unit(range.first);
				if (!first) return null;
				const last = range.first === range.last ? first : unit(range.last);
				if (!last) return null;
				const a = first.getBoundingClientRect(), b = last.getBoundingClientRect();
				return { top: a.top, bottom: Math.max(a.bottom, b.bottom), left: a.left, right: a.right };
			};
			const show = (i, whole = false) => {
				const model = modelFor();
				const block = model?.byUnit[i];
				const item = model?.items[i];
				const line = model?.lines[i];
				const paragraph = block?.spec.type === 'paragraph_open' && segs[i]?.unit === 'para';
				const unsafeLine = mode.current === 'line' && line?.movable === false;
				const onlyItem = item && item.siblings.length === 1 && block?.first === i;
				const source = whole || onlyItem ? block : item || (mode.current === 'line' && line?.movable ? line : block);
				const node = unit(i);
				if (!source?.movable || !node || !block || (block.kind === 'list' && !item && !whole)) { clear(); return false; }
				const range = bounds(source);
				if (!range) { clear(); return false; }
				const rect = node.getBoundingClientRect();
				const base = layer.current.getBoundingClientRect();
				const sc = scroller().getBoundingClientRect();
				const gutter = art.current.querySelector('[data-ww-gutter]');
				const edge = gutter ? gutter.getBoundingClientRect().left : art.current.getBoundingClientRect().left + (parseFloat(getComputedStyle(art.current).paddingLeft) || 0);
				const x = Math.max(1, edge - base.left - 20);
				const y = Math.max(sc.top, Math.min(sc.bottom - 23, rect.top)) - base.top;
				const h = { value, segs, model, block, item, line, paragraph, source, unsafeLine, onlyItem, i, x, y, revision: revision(value),
					rect: { left: range.left - base.left, top: range.top - base.top, width: range.right - range.left, height: range.bottom - range.top } };
				current.current = h;
				setHover(h);
				return true;
			};
			const pick = (e) => {
				if (blocked || gesture.current || open || e.buttons || layer.current?.contains(e.target)) return;
				const artEl = art.current;
				let el = e.target.closest?.('[data-ww-unit]');
				if (!el && e.target.closest?.('.dr-ww-blank,[data-ww-ph]')) { clear(); return; }
				if (!el && document.elementFromPoint) {
					const r = artEl.getBoundingClientRect();
					el = document.elementFromPoint(r.left + r.width / 2, e.clientY)?.closest?.('[data-ww-unit]');
				}
				if (!el || !artEl.contains(el)) { clear(); return; }
				const i = Number(el.dataset.wwUnit);
				if (current.current?.i !== i || !valid(current.current)) show(i);
			};
			// Only mounted rows are legal drop targets. The pointer is captured
			// by the grip, so event.target cannot tell what is under the cursor.
			const locate = (g) => {
				const sc = scroller().getBoundingClientRect();
				const { x, y, h } = g;
				if (h.unsafeLine) return null;
				if (x < sc.left || x >= sc.right || y < sc.top || y >= sc.bottom) return null;
				const artRect = art.current.getBoundingClientRect();
				const probeX = artRect.left + artRect.width / 2;
				const hit = document.elementFromPoint?.(probeX, y);
				if (hit?.closest('[data-ww-ph]')) return null;
				const ranges = siblings(h);
				let el = hit?.closest('[data-ww-unit]');
				let atGap = false;
				if (!el || !art.current.contains(el)) {
					// Blank rows are gaps, never extra source units. Probe the near
					// edge of a neighbouring row, without crossing a placeholder.
					if (hit && !scroller().contains(hit)) return null;
					const nodes = art.current.querySelectorAll('[data-ww-unit],[data-ww-ph]');
					let distance = Infinity;
					for (const n of nodes) {
						const r = n.getBoundingClientRect();
						const d = Math.max(r.top - y, y - r.bottom, 0);
						if (d < distance) { distance = d; el = n; }
					}
					if (!el || el.hasAttribute('data-ww-ph')) return null;
					atGap = true;
				}
				const i = Number(el.dataset.wwUnit);
				let target = h.source.kind === 'item' ? h.model.items[i] : h.source.kind === 'line' ? h.model.lines[i] : h.model.byUnit[i];
				// A parent <li> includes its children. Its trailing edge belongs to
				// the final child in the DOM. Only that edge can mean "after parent".
				if (h.source.kind === 'item' && target && target.siblings !== ranges) {
					const parent = ranges.find(row => row.first < i && row.last === i);
					const box = parent && bounds(parent);
					if (!box || y < box.bottom - 7 || y > box.bottom + 5) return null;
					target = parent;
				}
				const idx = ranges.indexOf(target);
				if (!target || idx < 0 || target === h.source || target.kind === 'protected') return null;
				const rect = bounds(target);
				if (!rect) return null;
				const after = y >= (rect.top + rect.bottom) / 2;
				if (atGap && (y < rect.top && idx !== 0 || y > rect.bottom && idx !== ranges.length - 1) && Math.min(Math.abs(rect.top - y), Math.abs(rect.bottom - y)) > 42) return null;
				// Do not pretend the middle of a container is an insertion point.
				if ((target.kind === 'list' || segs[target.first].unit === 'plain') && rect.bottom - rect.top > 60 &&
					y > rect.top + 22 && y < rect.bottom - 22) return null;
				const gap = idx + Number(after);
				const from = ranges.indexOf(h.source);
				if (gap === from || gap === from + 1 || !wwMoveGapAllowed(h.model, h.source, gap)) return null;
				const base = layer.current.getBoundingClientRect();
				return { gap, style: { top: (after ? rect.bottom : rect.top) - base.top - 1, left: rect.left - base.left, width: rect.right - rect.left } };
			};
			const frame = () => {
				const g = gesture.current;
				if (!g?.moving) return;
				if (!valid(g.h)) { cancel(); return; }
				const sc = scroller(), r = sc.getBoundingClientRect();
				const edge = Math.min(48, r.height / 4);
				const dy = g.y - r.top < edge ? g.y - r.top - edge : Math.max(0, g.y - r.bottom + edge);
				if (dy && g.y >= r.top && g.y < r.bottom && g.x >= r.left && g.x < r.right) sc.scrollTop += Math.sign(dy) * Math.ceil(Math.abs(dy) * .34);
				const drop = locate(g);
				const base = layer.current.getBoundingClientRect();
				const x = Math.max(0, Math.min(g.x + 14, r.right - 250)) - base.left;
				const y = Math.min(r.bottom - 36, Math.max(r.top, g.y + 18)) - base.top;
				setPreview((prev) => prev && prev.x === x && prev.y === y && prev.drop?.style.top === drop?.style.top && prev.drop?.gap === drop?.gap ? prev : { drop, x, y });
				// Images, zoom and render window changes can move a row even while
				// the pointer rests. Do not reuse a stale measurement on release.
				g.frame = window.requestAnimationFrame?.(frame);
			};
			const apply = (h, gap, keyboard) => {
				if (!valid(h)) { cancel(); onFlash(t('panel.moveStale')); return; }
				const moved = commit(h.model, h.source, gap);
				clear();
				if (moved == null) { onFlash(t('panel.moveBoundary')); return; }
				pending.current = { at: moved, keyboard };
				onFlash(t('panel.moveDone'));
			};
			const start = (e) => {
				if (e.button !== 0 || e.isPrimary === false || gesture.current) return;
				const h = current.current;
				if (!valid(h)) { clear(); return; }
				e.preventDefault();
				suppress.current = false;
				gesture.current = { id: e.pointerId, h, x0: e.clientX, y0: e.clientY, moving: false };
				e.currentTarget.setPointerCapture?.(e.pointerId);
			};
			const move = (e) => {
				const g = gesture.current;
				if (!g || g.id !== e.pointerId) return;
				g.x = e.clientX; g.y = e.clientY;
				if (!g.moving && Math.hypot(g.x - g.x0, g.y - g.y0) >= 5) {
					g.moving = true;
					setOpen(false);
					frame();
				}
			};
			const finish = (e) => {
				const g = gesture.current;
				if (!g || g.id !== e.pointerId) return;
				gesture.current = null;
				if (!g.moving) return;
				window.cancelAnimationFrame?.(g.frame);
				suppress.current = true;
				g.x = e.clientX; g.y = e.clientY;
				if (!valid(g.h)) { clear(); return; }
				const target = locate(g);
				if (target) apply(g.h, target.gap, false);
				else {
					if (g.h.unsafeLine) onFlash(t('panel.moveWhole'));
					clear();
				}
			};
			const navigate = (dir) => {
				const nodes = [...art.current.querySelectorAll('[data-ww-unit]')];
				if (dir < 0) nodes.reverse();
				const from = current.current?.i ?? (dir < 0 ? segs.length : -1);
				for (const node of nodes) {
					const i = Number(node.dataset.wwUnit);
					if ((i - from) * dir <= 0) continue;
					if (show(i)) { node.scrollIntoView?.({ block: 'nearest' }); break; }
				}
			};
			live.current = { pick, cancel, leave: () => { if (!gesture.current && !open && document.activeElement !== grip.current) clear(); },
				escape: (e) => {
					if (e.key === 'Escape' && (gesture.current || open)) {
						e.preventDefault(); e.stopPropagation();
						if (open) { setOpen(false); grip.current?.focus({ preventScroll: true }); }
						else cancel();
					} else if (gesture.current) cancel();
				} };
			useEffect(() => {
				const sc = scroller();
				const onMove = e => live.current.pick(e);
				const leave = () => live.current.leave();
				const blur = () => live.current.cancel();
				const outside = e => { if (!layer.current?.contains(e.target)) blur(); };
				const key = e => live.current.escape(e);
				sc.addEventListener('pointermove', onMove);
				sc.addEventListener('pointerleave', leave);
				sc.addEventListener('scroll', leave);
				window.addEventListener('pointerdown', outside, true);
				window.addEventListener('keydown', key, true);
				window.addEventListener('blur', blur);
				window.addEventListener('resize', blur);
				return () => {
					sc.removeEventListener('pointermove', onMove);
					sc.removeEventListener('pointerleave', leave);
					sc.removeEventListener('scroll', leave);
					window.removeEventListener('pointerdown', outside, true);
					window.removeEventListener('keydown', key, true);
					window.removeEventListener('blur', blur);
					window.removeEventListener('resize', blur);
					window.cancelAnimationFrame?.(gesture.current?.frame);
					gesture.current = null;
				};
			}, []);
			useLayoutEffect(() => {
				if (current.current && !valid(current.current)) cancel();
				const landing = pending.current;
				if (!landing) return;
				pending.current = null;
				const i = segs.findIndex(s => s.start <= landing.at && s.end > landing.at);
				if (i < 0) return;
				const node = unit(i);
				if (landing.keyboard && node) { show(i); grip.current?.focus({ preventScroll: true }); }
				if (node) requestAnimationFrame(() => { if (node.isConnected) node.scrollIntoView?.({ block: 'nearest' }); });
			}, [value, segs, blocked]);
			useLayoutEffect(() => {
				if (open) menu.current?.querySelector('button:not(:disabled)')?.focus({ preventScroll: true });
			}, [open]);
			const h0 = hover;
			const index = h0 ? siblings(h0).indexOf(h0.source) : -1;
			const option = (cmd, name, disabled, pressed) => h('button', {
				key: cmd, type: 'button', 'data-ww-move': cmd, disabled, 'aria-pressed': pressed,
				onClick: () => {
					if (!valid(h0)) { cancel(); return; }
					if (cmd === 'up' || cmd === 'down') { apply(h0, index + (cmd === 'up' ? -1 : 2), true); return; }
					if (cmd === 'line' || cmd === 'block') mode.current = cmd;
					if (cmd === 'line' && h0.line && !h0.line.movable) onFlash(t('panel.moveWhole'));
					show(h0.i, cmd === 'list'); setOpen(false);
					grip.current?.focus({ preventScroll: true });
				},
			}, t('panel.' + name));
			const sc = open && scroller();
			const y = open && h0 ? Math.max(sc.scrollTop, Math.min(h0.y, sc.scrollTop + sc.clientHeight - 164)) : 0;
			return h('div', { className: 'dr-ww-mover', ref: layer },
				h0 && h('div', { className: 'dr-ww-move-range', style: h0.rect }),
				h('button', {
					type: 'button', className: 'dr-ww-grip', ref: grip, disabled: blocked || !value,
					'data-ww-grip': h0?.i, 'data-mode': h0?.source.kind, 'aria-expanded': open,
					title: h0 ? label(h0) + ' · ' + t('panel.moveHint') : t('panel.moveHint'),
					'aria-label': h0 ? label(h0) : t('panel.moveHint'),
					style: h0 ? { left: h0.x, top: h0.y } : { opacity: 0, pointerEvents: 'none', top: 0, left: 0 },
					onPointerDown: start, onPointerMove: move, onPointerUp: finish, onPointerCancel: cancel,
					onLostPointerCapture: () => { if (gesture.current) cancel(); },
					onFocus: () => { if (!current.current && !(active >= 0 && show(active))) navigate(1); },
					onKeyDown: e => {
						if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); navigate(e.key === 'ArrowUp' ? -1 : 1); }
						if (e.key === ' ' || e.key === 'Enter') suppress.current = false;
					},
					onClick: e => { if ((!suppress.current || e.detail === 0) && valid(current.current)) setOpen(v => !v); suppress.current = false; },
				}, h('svg', { width: 12, height: 16, viewBox: '0 0 12 16', fill: 'currentColor', 'aria-hidden': true },
					[3, 8, 13].flatMap(y0 => [3.5, 8.5].map(x => h('circle', { key: x + '-' + y0, cx: x, cy: y0, r: 1.45 }))))),
				open && h0 && h('div', { className: 'dr-ww-move-menu', ref: menu, role: 'group', 'aria-label': label(h0),
					style: { top: y, left: Math.max(0, Math.min(h0.x + 22, sc.clientWidth - 194)), maxHeight: sc.clientHeight },
					onBlur: e => { if (e.relatedTarget && !layer.current.contains(e.relatedTarget)) clear(); },
				},
					h0.paragraph && option('block', 'moveByBlock', false, mode.current === 'block'),
					h0.paragraph && option('line', 'moveByLine', false, mode.current === 'line'),
					!h0.onlyItem && h0.block.kind === 'list' && h0.block.first === h0.i && (h0.source === h0.block ? option('item', 'moveItem') : option('list', 'moveList')),
					option('up', 'moveUp', h0.unsafeLine || index <= 0 || !wwMoveGapAllowed(h0.model, h0.source, index - 1)),
					option('down', 'moveDown', h0.unsafeLine || index + 1 >= siblings(h0).length || !wwMoveGapAllowed(h0.model, h0.source, index + 2))),
				preview && h0 && h(React.Fragment, null,
					preview.drop && h('div', { className: 'dr-ww-move-rule', 'data-ww-drop': preview.drop.gap, style: preview.drop.style }),
					h('div', { className: 'dr-ww-drag-label', 'data-invalid': !preview.drop, style: { left: preview.x, top: preview.y } },
						preview.drop ? label(h0) + ' · ' + value.slice(h0.source.start, h0.source.start + 35).split('\n')[0] : t('panel.moveInvalid'))));
		}


/** v1.0.128 (the owner's request): the WYSIWYG editor's line numbers — one number per unit, at the top of its first line, by the
	 * unit's source line. Measured from the rendered rows (a row's height depends on wrapping, fonts and width) after every render of the
	 * pane (`version` is the rows array, new each render) and again when the article is resized. v1.0.129: a component of its own —
	 * what it measured is its own state, so a row that moved re-renders the layer alone, never the rows. Nothing inside a unit is touched. */
	function WWGutter({ version, lineOf, segsRef }) {
		const [gutter, setGutter] = useState([]);
		const selfRef = useRef(null);
		const measureRef = useRef(null);
		useLayoutEffect(() => { // after the rows are in the DOM (the layer's own node is: its parent is the article — the article's ref is not attached yet at this point on the first mount)
			const art = selfRef.current?.parentElement;
			if (!art) return undefined;
			const measure = () => {
				const base = art.getBoundingClientRect().top;
				const rows = [];
				const seen = new Set();
				for (const el of art.querySelectorAll('[data-ww-unit]')) {
					if (el.tagName === 'TEXTAREA') continue; // the active unit's editor carries the unit's number too; its row is the wrapper
					const i = Number(el.getAttribute('data-ww-unit'));
					const sg = segsRef.current[i];
					if (!Number.isInteger(i) || !sg || seen.has(i)) continue;
					seen.add(i);
					const lineEl = el.querySelector('p,h1,h2,h3,h4,h5,h6,pre,li > .dr-ww-line,.dr-ww-line') ?? el;
					rows.push({ i, top: Math.round((lineEl.getBoundingClientRect().top - base) * 2) / 2, n: lineOf(sg.start) });
				}
				setGutter((prev) => (prev.length === rows.length && prev.every((r, k) => r.i === rows[k].i && r.top === rows[k].top && r.n === rows[k].n) ? prev : rows));
			};
			measureRef.current = measure;
			measure();
		}, [version, lineOf]);
		useEffect(() => { // the article's size watcher lives as long as the layer (one observer per mount, not one per render); it calls the latest measure
			const art = selfRef.current?.parentElement;
			if (!art || typeof ResizeObserver !== 'function') return undefined;
			const ro = new ResizeObserver(() => measureRef.current?.());
			ro.observe(art);
			return () => ro.disconnect();
		}, []);
		return h('div', { ref: selfRef, className: 'dr-ww-gutter', 'data-ww-gutter': '1', 'aria-hidden': true }, gutter.map((r) => h('span', { key: r.i, style: { top: `${r.top}px` } }, r.n)));
	}

		/** v1.0.103: an idle paragraph line that is one embed, shown as the embedded content. A click edits the
			 * embed's own source line (the pane's click handler maps it — the card's text is not the source). */
			function WWEmbedCard({ flat, html, onPick }) {
				return h('div', { className: 'dr-ww-block dr-ww-embed', 'data-ww-unit': flat, 'data-ww-embed': '1', onClick: (e) => onPick(e, flat, e.currentTarget), dangerouslySetInnerHTML: { __html: html } });
			}
			const embedCardFor = (u, embeds, onPick) => {
				const m = DR_EMBED_LINE.exec(String(u.text ?? '').replace(/\n+$/u, ''));
				if (!m) return null;
				const part = embeds[drEmbedKey(m[1], m[2])];
				return part?.html ? h(WWEmbedCard, { key: `e${u.id ?? u.flat}`, flat: u.flat, html: part.html, onPick }) : null;
			};
			function WysiwygPane({ value, moveBlocked, onChange, onSave, busy, label, dir, fontSize, listCfg, apiRef, onFlash, t, baseRef, onOpen, readable, onComposition, getConflict, getDraftRevision, showLines = false }) {
			const BULLET_OK = new Set(['-', '*', '+']);
			const SUFFIX_OK = new Set(['.', ')']);
			WW_CFG.bullets = [0, 1, 2, 3, 4, 5].map((k) => (BULLET_OK.has(listCfg?.bullets?.[k]) ? listCfg.bullets[k] : WW_LIST_BULLETS[k]));
			WW_CFG.ordered = [0, 1, 2, 3, 4, 5].map((k) => (SUFFIX_OK.has(listCfg?.ordered?.[k]) ? listCfg.ordered[k] : '.'));
			// v1.0.47 (audit H3): STABLE UNIT IDS. Keys used the segment INDEX,
			// so one Enter shifted every later row's key onto a DIFFERENT unit —
			// memo misses, innerHTML re-parses for the whole tail (10-45ms).
			// Units now carry an id; re-segmentation realigns ids by content
			// fingerprint, so an untouched row keeps its id, its key, its DOM.
			const unitIdRef = useRef(0);
			// v1.0.91: the document's footnote numbers — idle rows render alone and need them for `[^label]`
			const fnIndex = useMemo(() => wwFnIndex(value), [value]);
			const fnIndexRef = useRef(fnIndex);
			fnIndexRef.current = fnIndex;
			const fnSig = fnIndex.size ? [...fnIndex].map(([l, n]) => `${l}=${n}`).join('|') : '';
			const withStableIds = (prevSegs, prevText, fresh, text) => {
				const pool = new Map();
				for (const sg of prevSegs) {
					if (sg.id === undefined) continue;
					const fp = `${sg.unit}\u0000${prevText.slice(sg.start, sg.end)}`;
					const q = pool.get(fp);
					if (q) q.push(sg.id); else pool.set(fp, [sg.id]);
				}
				for (const sg of fresh) {
					const fp = `${sg.unit}\u0000${text.slice(sg.start, sg.end)}`;
					const q = pool.get(fp);
					sg.id = q && q.length ? q.shift() : (unitIdRef.current += 1);
				}
			};
			const resegment = (text) => {
				const fresh = splitMdUnits(text);
				withStableIds(segsRef.current, valueRef.current, fresh, text);
				return fresh;
			};
			const freshVirtual = (at) => ({ start: at, end: at, unit: 'para', group: -1, line: 0, id: unitIdRef.current += 1 });

			// (stable-id helpers are defined above the first use: the seed itself
			// must carry ids or the first re-segmentation remounts everything)
			const [segs, setSegs] = useState(() => splitMdUnits(value).map((sg) => ({ ...sg, id: unitIdRef.current += 1 })));
			const [active, setActive] = useState(-1);
			const [, force] = useState(0);
			const [caretNonce, setCaretNonce] = useState(0); // v1.0.71: bumped by undo/redo so the SAME editor instance applies the restored caret
			const valueRef = useRef(value);
			valueRef.current = value;
			const segsRef = useRef(segs);
			segsRef.current = segs;
			const activeRef = useRef(active);
			activeRef.current = active;
			const htmlCache = useRef(new Map());
			const mdRef = useRef(mdInstance); // sync seed: first paint renders real html when markdown-it is already loaded
			if (mdRef.current) mdRef.current.options.drFnDoc = fnIndex;
			// v1.0.103: an idle paragraph line that is one `![[embed]]` shows the embedded content. Each embed is
			// fetched once per (target, heading); a miss is remembered too, so a missing note is not asked for on every keystroke.
			const [embeds, setEmbeds] = useState({}); // key -> { html } | null
			const embedBusy = useRef(new Set());
			const mdNow = mdRef.current; // read at render: when markdown-it arrives the effect runs again
			useEffect(() => {
			if (!mdNow) return undefined;
			const controller = new AbortController(); // v1.0.104: leaving the document stops the requests not sent yet
			const todo = [];
			for (const sg of segsRef.current) {
			if (sg.unit !== 'para') continue;
			const m = DR_EMBED_LINE.exec(valueRef.current.slice(sg.start, sg.end).replace(/\n+$/u, ''));
			if (!m) continue;
			const key = drEmbedKey(m[1], m[2]);
			const known = embeds[key];
			if ((known && (known.html || Date.now() - (known.at ?? 0) < 30000)) || embedBusy.current.has(key)) continue; // a miss is asked again after 30 s (v1.0.104: it used to stay a reference for the whole edit session)
			embedBusy.current.add(key);
			todo.push({ key, target: m[1].trim(), heading: (m[2] ?? '').trim() });
			}
			if (todo.length === 0) return () => controller.abort();
			const noteDir = String(label ?? '').slice(0, String(label ?? '').lastIndexOf('/')) || '/';
			const env = { dir: noteDir, outline: [], occurrences: new Map(), doc: true }; // v1.0.104: the embedded note's images resolve against its own folder (the recursive render had no env: they were broken)
			Promise.all(todo.map(async (job) => { // v1.0.104: together, each result stored as it arrives (the requests share DR_EMBED_CONCURRENCY slots)
			const part = await drEmbedPart(mdNow, job.target, job.heading, label, valueRef.current, 0, new Set([label]), env, controller.signal).catch(() => null);
			embedBusy.current.delete(job.key);
			// stored even when this run was superseded: the first result re-renders the pane and ends this
			// effect's life while the other embeds are still in flight — a new run skips them as busy (real-Chromium finding)
			setEmbeds((prev) => (prev[job.key] && prev[job.key].html === (part?.html ?? null) ? prev : { ...prev, [job.key]: { ...(part ?? {}), html: part?.html ?? null, at: Date.now() } }));
			})).catch(() => {});
			return () => controller.abort();
			}, [value, embeds, label, mdNow]);
			const pending = useRef(null); // {rel, len} caret for the unit about to mount
			const pendingBox = useRef(null); // captured geometry of the unit about to mount
			const containerRef = useRef(null); // article element; units live in group children tagged data-ww-unit
			const undoState = useRef(wwFreshUndo());
			const formatRef = useRef(null); // v1.0.90: the active editor's format function (the selection bar calls it)
			/** v1.0.90: the next edit is its own undo step — a command never joins a typing burst. */
			const ownStep = useCallback(() => { undoState.current.at = 0; }, []);
			const saveRef = useRef(onSave);
			saveRef.current = onSave;
			const undoFnRef = useRef(() => {});
			const redoFnRef = useRef(() => {});

			const blockAt = (i) => containerRef.current?.querySelector(`[data-ww-unit="${i}"]`) ?? null;
			/** image paste/drop inside the ACTIVE unit: upload, then splice the
			 *  markdown into that unit's textarea at the captured caret */
			// A keyed editor may survive a move. Its old upload callback still
			// closes over the old unit index even if its textarea looks unchanged.
			const moveEpoch = useRef(0);
			const guardUpload = useCallback((insert) => {
				const before = moveEpoch.current;
				return (markdown) => {
					if (!containerRef.current) return;
					if (moveEpoch.current !== before) { onFlash?.(t('panel.moveUpload')); return; }
					insert(markdown);
				};
			}, [onFlash, t]);
			const paneImageInsert = useCallback((files, insert, separate) => { void insertImageFiles(files, dir, onFlash, t, guardUpload(insert), separate); }, [dir, onFlash, t, guardUpload]);

			/** Capture the rendered unit's geometry before it is replaced: the
			 * wrapper's content height, the first/last inner elements' margins
			 * (the textarea takes them over so margin collapsing with the
			 * neighboring content keeps working), the inner line-height, and
			 * type-aware extras (blockquote bar + color, code mono + box, list
			 * indent) so the active unit keeps its rendered visual identity. */
			const captureBoxOn = (el, i) => {
				if (!el || typeof el.getBoundingClientRect !== 'function') return;
			const first = el.firstElementChild;
			let last = el.lastElementChild;
			let lh = null, mt = 0, mb = 0, extra = null;
				try {
				const cf = getComputedStyle(first ?? el);
				lh = cf.lineHeight;
				mt = parseFloat(cf.marginTop) || 0;
				// v1.0.73: an ITEM's editor replaces only the item's OWN line box — the nested lists
				// below it stay rendered (v1.0.68), so their margins must not be taken over as well.
				// The sub-list's .4em margin-bottom landed on the textarea: the pill of a parent
				// item grew by 6px and everything below moved down by the same (user screenshots).
				if (segsRef.current[i]?.unit === 'item') last = first ?? el;
				mb = parseFloat(getComputedStyle(last ?? el).marginBottom) || 0;
				const tag = (first ?? el).tagName;
					if (cf.paddingLeft && parseFloat(cf.paddingLeft) > 0 || tag === 'BLOCKQUOTE' || tag === 'PRE') {
						if (tag === 'BLOCKQUOTE') {
							extra = {
								color: cf.color,
								borderLeft: `${cf.borderLeftWidth} ${cf.borderLeftStyle} ${cf.borderLeftColor}`,
								paddingLeft: `calc(6px + ${cf.borderLeftWidth} + ${cf.paddingLeft})`,
							};
						} else if (tag === 'PRE') {
							extra = {
								color: cf.color,
								fontFamily: cf.fontFamily,
								fontSize: cf.fontSize,
								background: cf.backgroundColor,
								border: `${cf.borderTopWidth} ${cf.borderTopStyle} ${cf.borderTopColor}`,
								borderRadius: cf.borderRadius,
								paddingTop: cf.paddingTop,
								paddingBottom: cf.paddingBottom,
								paddingLeft: `calc(6px + ${cf.paddingLeft})`,
								paddingRight: cf.paddingRight,
								whiteSpace: 'pre',
								overflowX: 'auto',
							};
						} else if (tag === 'UL' || tag === 'OL') {
							extra = { paddingLeft: `calc(6px + ${cf.paddingLeft})` };
						}
					}
				} catch { /* keep defaults */ }
				const rect = el.getBoundingClientRect();
				const seg = segsRef.current[i];
				const full = seg ? valueRef.current.slice(seg.start, seg.end) : null;
				if (rect.height > 0) pendingBox.current = { h: rect.height, lh, mt, mb, extra, text: seg && seg.unit !== 'plain' && full ? full.replace(/\n+$/, '') : full };
			};
			const captureBox = (i) => captureBoxOn(blockAt(i), i);

			useEffect(() => {
				let alive = true;
				getMarkdownIt().then((md) => { if (alive) { md.options.drFnDoc = fnIndexRef.current; mdRef.current = md; groupElCache.current?.clear?.(); // cached <pre> fallback elements must not survive the vendor load
			force((x) => x + 1); } }).catch(() => {});
				return () => { alive = false; };
			}, []);

			const selectAllFnRef = useRef(() => {}); // defined later in the body; the window listener reads through refs
			const deleteRenderedSelRef = useRef(() => {});
			// v1.0.45 SOFT whole-document select: a DOM Range spanning thousands
			// of rows froze the webview (selection repaint × reflow loop, not
			// reproducible in jsdom). The soft mode tints the rendered rows and
			// routes Delete / Cut / Copy at the document MODEL instead.
			const [softAll, setSoftAll] = useState(false);
			const softAllRef = useRef(false);
			softAllRef.current = softAll;
			const softOffRef = useRef(() => {});
			const softDeleteAllRef = useRef(() => {});
			useEffect(() => {
				const onKey = (e) => {
					if (softAllRef.current) {
						const k = e.key.toLowerCase();
						const mod = e.ctrlKey || e.metaKey;
						if (mod && !e.altKey && k === 'a') { e.preventDefault(); return; } // stay selected
						if (mod && !e.altKey && k === 'c') {
							e.preventDefault();
							try { navigator.clipboard?.writeText?.(valueRef.current)?.catch?.(() => {}); } catch { /* clipboard denied */ }
							return;
						}
							if ((mod && !e.altKey && k === 'x') || (!mod && !e.altKey && (e.key === 'Backspace' || e.key === 'Delete'))) {
							// a unit may have been activated AFTER the soft select-all
							// started (outline/search jump via the mouse never exits it):
							// the keystroke belongs to that textarea, not to the soft mode
							const tag = window.document?.activeElement?.tagName;
							if (tag === 'TEXTAREA' || tag === 'INPUT') { softOffRef.current(); }
							else { e.preventDefault(); softDeleteAllRef.current(mod && k === 'x'); }
							return;
						}
						softOffRef.current(); // any other key leaves the soft selection and proceeds
					}
					if (e.ctrlKey || e.metaKey) {
						if (!e.altKey && e.key.toLowerCase() === 's') {
							e.preventDefault();
							saveRef.current?.();
						} else if (!e.altKey && !e.defaultPrevented && e.key.toLowerCase() === 'z') {
							// undo also works when the focus is outside the textarea;
							// defaultPrevented = already handled by the textarea handler
							// (the event bubbles up after being consumed there)
							e.preventDefault();
							if (e.shiftKey) redoFnRef.current(); else undoFnRef.current();
						} else if (!e.altKey && e.key.toLowerCase() === 'a') {
							// whole-document select-all only when no unit is active and
							// the focus is outside any input (the unit's own ⌘A staging
							// owns the focused case)
							if (activeRef.current !== -1) return;
							const tag = window.document?.activeElement?.tagName;
							if (tag === 'TEXTAREA' || tag === 'INPUT') return;
							e.preventDefault();
							selectAllFnRef.current();
						} else if (!e.altKey && e.key.toLowerCase() === 'x') {
							// cut over the RENDERED selection → clipboard + source splice
							const tag = window.document?.activeElement?.tagName;
							if (tag === 'TEXTAREA' || tag === 'INPUT') return;
							const sel = window.getSelection?.();
							if (!sel || sel.isCollapsed || !containerRef.current?.contains(sel.anchorNode)) return;
							e.preventDefault();
							deleteRenderedSelRef.current(sel, String(sel));
						}
					} else if (!e.altKey && (e.key === 'Backspace' || e.key === 'Delete')) {
						// deleting the rendered selection splices the source range
						const tag = window.document?.activeElement?.tagName;
						if (tag === 'TEXTAREA' || tag === 'INPUT') return;
						const sel = window.getSelection?.();
						if (!sel || sel.isCollapsed || !containerRef.current?.contains(sel.anchorNode)) return;
						e.preventDefault();
						deleteRenderedSelRef.current(sel, null);
					}
				};
				window.addEventListener('keydown', onKey);
				return () => window.removeEventListener('keydown', onKey);
			}, []);

			// a different document was loaded: rebuild segmentation, drop the caret
			useEffect(() => {
				rowHRef.current.clear(); // measured heights are id-keyed now, but they belong to the OLD document
				htmlCache.current.clear();
				groupElCache.current.clear();
				// v1.0.47 (audit S5): a CRLF file corrupts offsets — the textarea
				// API normalizes \r\n to \n, so every unit's span length drifts
				// and the next commit splices at wrong offsets (verified: editing
				// a CRLF line silently mangled the file). Normalize to LF on entry.
				const raw = valueRef.current;
				const norm = raw.includes('\r') ? raw.replace(/\r\n?/g, '\n') : raw;
				if (norm !== raw) onChange(norm);
				// v1.0.88: an EMPTY document opens with the caret on its first line — the same
				// virtual para unit a click on the empty pad creates — so a brand-new note is
				// ready to type in. A document with content keeps its behaviour: nothing is
				// active until the user clicks.
				const blank = norm.length === 0;
				setSegs(blank ? [freshVirtual(0)] : resegment(norm));
				setActive(blank ? 0 : -1);
				setSoftAll(false);
				pending.current = blank ? { rel: 0, len: 0 } : null;
				undoState.current = wwFreshUndo();
				if (blank) focusAfterPaint(0);
			}, [label]);

			const htmlFor = (text, atStart = true, rowKind = '') => { // v1.0.90: `atStart` — is this block the document's start (front matter)? v1.0.94: rowKind 'quote' — the first row of a quote (a callout's title line)
				if (text.length > 65536) return `<pre>${escapeHtmlText(text)}</pre>`; // giant single block: skip md parse on every keystroke
				if (mdRef.current) {
					const cacheKey = `${dir}\u0000${atStart ? '' : '\u0001'}${fnSig}\u0000${rowKind}\u0000${text}`; // the footnote numbers and the row kind are part of the row's html // dir participates in image resolution (v1.0.47); the start flag decides front matter (v1.0.90)
					const cached = htmlCache.current.get(cacheKey);
					if (cached !== undefined) return cached;
					let html = null;
					try { html = mdRef.current.render(text, { dir, outline: [], occurrences: new Map(), docStart: atStart, ww: true, drRow: rowKind, fmLabel: t('panel.frontMatter') }); } catch { html = null; } // v1.0.90: ww = a unit render (no interactive blocks)
					if (html == null) return `<pre>${escapeHtmlText(text)}</pre>`; // render error: uncached
					if (htmlCache.current.size > 2000) { // v1.0.41: 400/50 thrashed on ~1500-block docs
						// evict the 50 OLDEST entries, not everything: a wholesale
						// clear would periodically force a full-document re-render
						// spike in the middle of a long typing session
						let drop = 400;
						for (const key of htmlCache.current.keys()) {
							if (drop-- <= 0) break;
							htmlCache.current.delete(key);
						}
					}
					htmlCache.current.set(cacheKey, html);
					return html;
				}
				return `<pre>${escapeHtmlText(text)}</pre>`; // before vendor loads: uncached fallback
			};

			/** v1.0.75: absolute range `{ start, end, text }` of the ACTIVE editor's own
			 * selection in the draft, or null when it is collapsed or no editor is
			 * active. Coordinates follow caretAbs (degraded whole-block editor,
			 * line-scoped item editor). */
			const selAbs = () => {
				const abs = caretAbs();
				if (abs < 0) return null;
				const el = blockAt(activeRef.current);
				const taEl = el?.tagName === 'TEXTAREA' ? el : el?.querySelector?.('textarea');
				if (!taEl || typeof taEl.selectionEnd !== 'number' || taEl.selectionStart === taEl.selectionEnd) return null;
				return { start: abs, end: abs + (taEl.selectionEnd - taEl.selectionStart), text: taEl.value.slice(taEl.selectionStart, taEl.selectionEnd) };
			};
			/** Absolute caret offset in the draft, or -1 when no editor is active
			 * (v1.0.71). In a DEGRADED list group the textarea holds the whole
			 * block, so its offset counts from the block origin. */
			const caretAbs = () => {
				const i = activeRef.current;
				const s = segsRef.current[i];
				if (!s) return -1;
				const el = blockAt(i);
				const taEl = el?.tagName === 'TEXTAREA' ? el : el?.querySelector?.('textarea');
				if (!taEl || typeof taEl.selectionStart !== 'number') return -1;
				const wholeBase = Number(taEl.closest?.('[data-ww-base]')?.dataset?.wwBase);
				if (Number.isInteger(wholeBase)) return wholeBase + Math.max(0, taEl.selectionStart);
				// v1.0.72: a line-scoped item editor reports on which LINE of the unit its text starts
				const lineBase = Number(taEl.dataset?.wwLineBase);
				const pfx = Number.isFinite(lineBase) ? lineBase : (s.unit === 'item' ? wwMarkerEnd(valueRef.current.slice(s.start, s.end)) : 0);
				return s.start + pfx + Math.max(0, taEl.selectionStart);
			};
			/** v1.0.72: a gesture re-landed on the SAME unit index (React keeps the editor
			 * instance). A multi-line item edits one line at a time and the caret may now belong
			 * to ANOTHER of its lines — nudge the nonce so the instance reads the pane's pending
			 * caret (and switches line) instead of leaving the caret where the browser put it. */
			const landInPlace = useCallback((seg) => {
				force((x) => x + 1);
				if (seg && seg.unit === 'item' && valueRef.current.slice(seg.start, seg.end).replace(/\n+$/, '').includes('\n')) setCaretNonce((x) => x + 1);
			}, []);
		/** Whole-document undo stack. Splices push the pre-edit snapshot
			 * (text + caret), coalescing bursts typed within 800ms into one undo
			 * step. v1.0.71: a snapshot also carries the caret, so undo/redo put it
			 * back where the step was taken — `active` is an index into `segs`, and
			 * after a re-segmentation the old index named another unit or none
			 * (review S6: type on a new last line, ⌘Z → the editor unmounted and
			 * the focus fell to <body>). */
			const selLen = () => { const ta = containerRef.current?.querySelector('.dr-ww-edit'); return ta ? Math.max(0, ta.selectionEnd - ta.selectionStart) : 0; }; // v1.0.90: an undo step brings the selection back too
			const pushUndo = () => {
				const u = undoState.current;
				const now = Date.now();
				// v1.0.71: coalesce only while no undo/redo happened since the last
				// push — an edit made right after an undo IS a new branch (review S7:
				// within 800 ms it joined the undone step, one ⌘Z skipped it, and
				// the stale redo stack then overwrote it)
				if (u.stack.length && u.seq === u.seqAt && now - u.at < 800) { u.at = now; return; }
				u.stack.push({ text: valueRef.current, caret: caretAbs(), len: selLen() });
				let chars = u.stack.reduce((n, st) => n + st.text.length, 0);
				while (u.stack.length > WW_UNDO_MAX_STEPS || (u.stack.length > 1 && chars > WW_UNDO_MAX_CHARS)) {
					chars -= u.stack.shift().text.length;
				}
				u.redo.length = 0;
				u.at = now;
				u.seqAt = u.seq;
			};
			/** Show `st` and put the caret back where it was when the step was taken. */
			const restoreState = (st) => {
				const fresh = resegment(st.text);
				let j = -1;
				let at = -1;
				if (typeof st.caret === 'number' && st.caret >= 0) {
					at = Math.max(0, Math.min(st.text.length, st.caret));
					for (let k = 0; k < fresh.length; k++) { if (fresh[k].start <= at) j = k; else break; }
					// the caret sits on a blank line (a gap, or a loose item's trailing
					// blank): spawn the virtual unit that owns it — the splitUnit rule
					const blankLanding = at > 0 && st.text.charAt(at - 1) === '\n' && (at >= st.text.length || st.text.charAt(at) === '\n');
					const dispLen = j >= 0 ? st.text.slice(fresh[j].start, fresh[j].end).replace(/\n+$/, '').length : 0;
					if (j >= 0 && blankLanding && (at >= fresh[j].end || fresh[j].start === at || at > fresh[j].start + dispLen)) {
						fresh.splice(j + 1, 0, freshVirtual(at));
						j += 1;
					} else if (j < 0) {
						fresh.unshift(freshVirtual(at));
						j = 0;
					}
				}
				if (j >= 0 && fresh[j].start === fresh[j].end) pendingBox.current = null; // a blank row carries no text geometry
				pending.current = j >= 0 ? { rel: at - fresh[j].start, len: Math.max(0, st.len ?? 0) } : null; // v1.0.90: a replaced match is selected
				if (j >= 0) softOffRef.current(); // landing in a unit leaves soft select-all
				onChange(st.text);
				setSegs(fresh);
				if (j < 0) setActive(-1);
				else if (j === activeRef.current) force((x) => x + 1);
				else setActive(j);
				setCaretNonce((x) => x + 1); // the SAME instance must apply the restored caret too
				if (j >= 0) focusAfterPaint(j);
				wwGesture('restore', { at, landed: j, units: fresh.length }); // v1.0.71 gesture trail
			};
			const undo = () => {
				const u = undoState.current;
				if (!u.stack.length) return;
				u.seq += 1;
				u.redo.push({ text: valueRef.current, caret: caretAbs(), len: selLen() });
				restoreState(u.stack.pop());
			};
			const redo = () => {
				const u = undoState.current;
				if (!u.redo.length) return;
				u.seq += 1;
				u.stack.push({ text: valueRef.current, caret: caretAbs(), len: selLen() });
				restoreState(u.redo.pop());
			};
			undoFnRef.current = undo;
			redoFnRef.current = redo;

			/** Replace segment i's text; shift every later segment by the delta.
			 * Other units' offsets stay valid, so nothing else re-renders. The
			 * unit/group/line fields ride along — group rendering depends on them. */
			const splice = (i, next) => {
				const s = segsRef.current[i];
				if (!s) return;
				pushUndo();
				const delta = next.length - (s.end - s.start);
				const text = valueRef.current.slice(0, s.start) + next + valueRef.current.slice(s.end);
				setSegs(segsRef.current.map((sg, k) => {
					if (k < i) return sg;
					if (k === i) return { ...sg, end: sg.end + delta };
					return { ...sg, start: sg.start + delta, end: sg.end + delta };
				}));
				onChange(text);
			};

			/** v1.0.120: the first text typed on a blank line right after a list item. The blank line stays where it is and the
			 * text goes on the line BELOW it, as a paragraph: consuming the blank (the usual rule for a blank row) would glue
			 * the text onto the item above as a lazy continuation, and the row jumped into the item's column on the next blur
			 * (a reader's two reports). The unit becomes that paragraph line; the caret is already after the typed text. */
			const spliceAfterList = (i, next) => {
				const s = segsRef.current[i];
				if (!s) return;
				pushUndo();
				onChange(valueRef.current.slice(0, s.start) + '\n' + next + valueRef.current.slice(s.end));
				setSegs(segsRef.current.map((sg, k) => (k < i ? sg : k === i ? { ...sg, start: sg.start + 1, end: sg.start + 1 + next.length } : { ...sg, start: sg.start + 1 + next.length, end: sg.end + 1 + next.length }))); // the virtual was empty: the paragraph takes its place one line down
			};

			/** Commit an edited unit, re-segment, and keep editing at caretRel —
			 * the Enter gesture: the line just left renders immediately and the
			 * new line's unit activates with the caret in place. Renumbering
			 * runs over the WHOLE document (v1.0.35 fix: computing the plan on
			 * the unit text alone restarted the counters and turned a correct
			 * "3. " continuation back into "2. "). */
			const splitUnit = useCallback((i, next, caretRel, opts) => {
				const s = segsRef.current[i];
				if (!s) return;
				pushUndo();
				let tail = valueRef.current.slice(s.end);
				if (Number.isInteger(opts?.dedentTo) || Number.isInteger(opts?.dedentBy)) { // v1.0.114: the item's children — the indented lines right after it, inside the unit or after it — follow it: `dedentTo` brings the shallowest of them out to that indent (an item stripped to a paragraph), `dedentBy` shifts them all left by that much (a promoted item). Left where they were, they became an indented code block or sank a level too deep (a reader's log)
					const leadOf = (l) => l.length - l.trimStart().length;
					const all = `${next}${tail}`.split('\n');
					const by = Number.isInteger(opts.dedentBy) ? opts.dedentBy : null;
					const to = by === null ? opts.dedentTo : null;
					let least = Infinity;
					let n = 1;
					while (n < all.length) {
						const l = all[n];
						if (l.trim() === '') break;
						const lead = leadOf(l);
						if (to !== null && lead <= to) break;
						if (by !== null && lead === 0) break;
						least = Math.min(least, lead);
						n += 1;
					}
					const shift = n > 1 ? (by !== null ? by : least - to) : 0;
					if (shift > 0) { for (let k = 1; k < n; k += 1) all[k] = all[k].slice(Math.min(shift, leadOf(all[k]))); next = all.join('\n'); tail = ''; } // the lines after the children stay as they are
				}
				let text = valueRef.current.slice(0, s.start) + next + tail;
				let at = s.start + Math.max(0, Math.min(next.length, caretRel));
				const renum = wwRenumberPlan(text);
				if (renum) {
					if (renum.end <= at) at += renum.text.length - (renum.end - renum.start);
					text = text.slice(0, renum.start) + renum.text + text.slice(renum.end);
				}
				const fresh = resegment(text);
				let j = -1;
				for (let k = 0; k < fresh.length; k++) { if (fresh[k].start <= at) j = k; else break; }
				// v1.0.65: the virtual-blank spawn also covers a caret that lands
					// EXACTLY on a blank line where the next unit starts — Enter stacking
					// blanks inside a loose list used to land on the following marker
					// line at rel 0, and the next Enter opened an item above it (the
					// open-above / exit churn loop: three Enters, zero progress)
				// v1.0.69: a loose item's unit range CARRIES its trailing blank line(s)
				// ("1. a" spans "1. a⏎⏎"), so a caret landing on that blank must also
				// spawn the virtual — the old `at >= end` test left it INSIDE the item
				// (the blank-the-line Backspace parked on the previous item instead)
				const blankLanding = at > 0 && text.charAt(at - 1) === '\n' && (at >= text.length || text.charAt(at) === '\n');
				const dispLen = j >= 0 ? text.slice(fresh[j].start, fresh[j].end).replace(/\n+$/, '').length : 0;
				if (j >= 0 && blankLanding && (at >= fresh[j].end || fresh[j].start === at || at > fresh[j].start + dispLen)) {
					// the caret landed in a GAP (a blank line — e.g. Enter at the end
					// of the last image line): gaps host no unit, so spawn a VIRTUAL
					// empty line there (same mechanism as clickEmpty) to edit on.
					// Positions NOT preceded by a newline (e.g. the end of "b. ")
					// belong INSIDE the unit — the caret stays at its display end.
					fresh.splice(j + 1, 0, freshVirtual(at));
					j += 1;
				} else if (j < 0) {
					fresh.unshift(freshVirtual(at)); // v1.0.69: unshift — a caret before every unit belongs at the FRONT, push left the array unsorted
					j = 0;
				}
				pending.current = { rel: at - fresh[j].start, len: 0 };
				// v1.0.47: synchronous again — a transition could land a STALE
				// snapshot over keystrokes typed while the large render was in
				// flight (audit H8); stable unit keys keep the urgent submit cheap
				onChange(text);
				setSegs(fresh);
				if (j === activeRef.current) landInPlace(fresh[j]); // v1.0.72: same index — a multi-line item may switch line
				else setActive(j);
						wwGesture('split', { at, renum: renum !== null, landed: j, virtual: fresh[j]?.start === fresh[j]?.end, rel: at - fresh[j].start }); // v1.0.59 gesture trail
}, []);

			/** Enter on an empty list item / quote row: remove the marker line and
			 * normalize the junction to exactly one blank line, so an exit inside
			 * a loose list never leaves a run of blanks behind. Re-segmentation
			 * runs at once; the caret lands at the start of the next unit. */
			const exitUnit = useCallback((i) => {
				const s = segsRef.current[i];
				if (!s) return;
				const t = valueRef.current;
				const pCore = t.slice(0, s.start).replace(/\n+$/, '');
				const qCore = t.slice(s.end).replace(/^\n+/, '');
				// v1.0.68: a doc-END exit keeps its blank line too — collapsing to ''
				// landed the caret back on the PREVIOUS item's end, and the next Enter
				// recreated the very same empty item: a create/exit loop with zero
				// progress (user log: six item-continue/item-exit pairs in a row,
				// "无法通过连续回车空出空行").
				const next = pCore.length === 0 ? '' : '\n\n';
				const start = pCore.length;
				const end = t.length - qCore.length;
				pushUndo();
				let text = t.slice(0, start) + next + t.slice(end);
				// v1.0.58: renumber after the exit — the tail item sits past a blank
				// INSIDE the same loose list, so its number must shift down (composer
				// parity: exitTailFixPlan; the reader CONTINUES the loose list instead
				// of restarting it — markdown semantics, the blank does not split it)
				let at = start + next.length;
				const renum = wwRenumberPlan(text);
				if (renum) {
					if (renum.end <= at) at += renum.text.length - (renum.end - renum.start);
					text = text.slice(0, renum.start) + renum.text + text.slice(renum.end);
				}
				const fresh = resegment(text);
				let j = -1;
				for (let k = 0; k < fresh.length; k++) { if (fresh[k].start <= at) j = k; else break; }
				// v1.0.68: land ON the blank the exit left (the doc-end case) — the
				// caret parks on a virtual blank line so the NEXT Enter stacks
				// another blank instead of resurrecting the deleted item
				// v1.0.69: same loose-item trailing-blank awareness as splitUnit
				const blankLanding = at > 0 && text.charAt(at - 1) === '\n' && (at >= text.length || text.charAt(at) === '\n');
				const dispLen = j >= 0 ? text.slice(fresh[j].start, fresh[j].end).replace(/\n+$/, '').length : 0;
				if (j >= 0 && blankLanding && (at >= fresh[j].end || fresh[j].start === at || at > fresh[j].start + dispLen)) {
					fresh.splice(j + 1, 0, freshVirtual(at));
					j += 1;
				}
				if (j < 0) j = 0;
				onChange(text);
				setSegs(fresh);
				if (fresh.length > 0) pending.current = { rel: at - fresh[j].start, len: 0 };
				setActive(fresh.length > 0 ? j : -1);
						wwGesture('exit', { at, renum: renum !== null, landed: j }); // v1.0.59 gesture trail
}, []);

			/** Backspace on an empty item (v1.0.58, composer parity): the whole
				* line goes in ONE stroke — the preceding newline plus the marker
				* line, keeping the item's own trailing newline as the new separator;
				* the caret joins the previous line's end and the following items
				* renumber (the old splice left a blank line behind, demanding a
				* second Backspace, and never renumbered the tail). */
			const deleteUnitLine = useCallback((i) => {
				const s = segsRef.current[i];
				if (!s) return;
				const t = valueRef.current;
				let from, to;
				if (s.start === 0) { from = 0; to = s.end; } // first line: drop it with its own newline
				else {
					from = s.start - 1; // the separator before the line
					to = t.charAt(s.end - 1) === '\n' ? s.end - 1 : s.end; // keep the item's own trailing \n as the new separator
				}
				pushUndo();
				let text = t.slice(0, from) + t.slice(to);
				let at = from;
				const renum = wwRenumberPlan(text);
				if (renum) {
					if (renum.end <= at) at += renum.text.length - (renum.end - renum.start);
					text = text.slice(0, renum.start) + renum.text + text.slice(renum.end);
				}
				const fresh = resegment(text);
				let j = -1;
				for (let k = 0; k < fresh.length; k++) { if (fresh[k].start <= at) j = k; else break; }
				if (j >= 0 && at >= fresh[j].end && at > 0 && text.charAt(at - 1) === '\n') {
					fresh.splice(j + 1, 0, freshVirtual(at));
					j += 1;
				} else if (j < 0) {
					// v1.0.71: the caret sits BEFORE every unit (leading blank lines) — the virtual
					// belongs at the FRONT. push() left the array unsorted: rows rendered out
					// of document order (the active first line drawn BELOW the paragraph).
					fresh.unshift(freshVirtual(at));
					j = 0;
				}
				pending.current = { rel: at - fresh[j].start, len: 0 };
				onChange(text);
				setSegs(fresh);
				if (j === activeRef.current) landInPlace(fresh[j]); // v1.0.72: same index — a multi-line item may switch line
				else setActive(j);
						wwGesture('del-line', { from, to, renum: renum !== null, landed: j, rel: at - fresh[j].start }); // v1.0.59 gesture trail
}, []);

		/** v1.0.90: replace the whole draft as ONE undo step and select [at, at + len) —
		 * search & replace, line moves. */
		const applyDoc = useCallback((text, at, len = 0, noFocus = false) => {
			if (typeof text !== 'string') return false;
			undoState.current.at = 0;
			pushUndo();
			restoreState({ text, caret: at === -1 ? -1 : Math.max(0, Math.min(text.length, Number.isFinite(at) ? at : 0)), len: Math.max(0, Number(len) || 0), noFocus }); // -1: no unit becomes active (a checkbox click does not move the caret)
			return true;
		}, []);

		/** v1.0.90: ⌥↑ / ⌥↓ on a single-line unit, or on the marker line of a list item that carries
		 * continuation lines — swap it with the neighboring unit of the same kind (paragraph line,
		 * list item, quote row). Blank lines and other kinds are never crossed. The swap is per
		 * PLACE: each unit keeps its own trailing blank lines and the gap between the two units
		 * stays between them (a paragraph line moved across a blank line must not land in the
		 * neighbour's paragraph). List numbering converges afterwards. Answers whether it moved. */
		const moveUnitLine = useCallback((dir) => {
			const i = activeRef.current;
			const s = segsRef.current[i];
			const o = segsRef.current[i + dir];
			if (!s || !o || s.start === s.end || o.start === o.end || s.unit !== o.unit) return false;
			const t = valueRef.current;
			const disp = (x) => x.replace(/\n+$/, '');
			const aText = t.slice(s.start, s.end);
			const bText = t.slice(o.start, o.end);
			const lower = dir < 0 ? { text: bText, at: o.start, end: o.end } : { text: aText, at: s.start, end: s.end };
			const upper = dir < 0 ? { text: aText, at: s.start, end: s.end } : { text: bText, at: o.start, end: o.end };
			const tail = (x) => x.slice(disp(x).length);
			let text = t.slice(0, lower.at) + disp(upper.text) + tail(lower.text)
				+ t.slice(lower.end, upper.at) // the gap between the two units, untouched
				+ disp(lower.text) + tail(upper.text) + t.slice(upper.end);
			const rel = Math.max(0, Math.min(disp(aText).length, Math.max(0, caretAbs() - s.start)));
			let caret = (dir < 0 ? lower.at : upper.at) + rel; // the active line now starts where the other one did
			const renum = wwRenumberPlan(text);
			if (renum) {
				if (renum.end <= caret) caret += renum.text.length - (renum.end - renum.start);
				text = text.slice(0, renum.start) + renum.text + text.slice(renum.end);
			}
			applyDoc(text, caret);
			wwGesture('cmd', { cmd: dir < 0 ? 'move-up' : 'move-down', via: 'pane', from: s.start, landed: caret });
			return true;
		}, [applyDoc]);

		/** v1.0.90: ⇧⌘D — a copy of the unit's displayed lines right below them (before the unit's own
		 * trailing blank lines, so a loose item's copy stays its neighbour), caret on the copy. Lists renumber. */
		const duplicateUnitLine = useCallback(() => {
			const i = activeRef.current;
			const s = segsRef.current[i];
			if (!s || s.start === s.end) return false;
			const t = valueRef.current;
			const disp = t.slice(s.start, s.end).replace(/\n+$/, '');
			const rel = Math.max(0, Math.min(disp.length, Math.max(0, caretAbs() - s.start)));
			const at = s.start + disp.length; // end of the displayed line
			let caret = at + 1 + rel;
			let text = t.slice(0, at) + '\n' + disp + t.slice(at);
			const renum = wwRenumberPlan(text);
			if (renum) {
				if (renum.end <= caret) caret += renum.text.length - (renum.end - renum.start);
				text = text.slice(0, renum.start) + renum.text + text.slice(renum.end);
			}
			applyDoc(text, caret);
			wwGesture('cmd', { cmd: 'duplicate-line', via: 'pane', at: s.start, landed: caret });
			return true;
		}, [applyDoc]);
		/** v1.0.95 (the insert menu): put `text` at the caret of the active unit. `block`: the caret's line is
			 * broken before and after, so a divider / code block / table / callout stands on its own lines;
			 * `linePrefix`: the text goes to the start of the caret's line instead. The caret ends at
			 * `caret` into the text (default: after it), with `selLen` characters selected. */
			const insertAtCaret = useCallback((text, opts = {}) => {
				const caret0 = caretAbs();
				if (caret0 < 0) return false;
				const t = valueRef.current;
				const lineStart = t.lastIndexOf('\n', caret0 - 1) + 1;
				const nl = t.indexOf('\n', caret0);
				const lineEnd = nl < 0 ? t.length : nl;
				const at = opts.linePrefix ? lineStart : caret0;
				let pre = '';
				let post = '';
				if (opts.block) { // blank lines around: "a\n---" is a setext heading, and structural lines next to paragraph text stay one block
							if (at > lineStart) pre = '\n\n';
							if (at < lineEnd) post = '\n\n';
						}
				const next = t.slice(0, at) + pre + text + post + t.slice(at);
						const caret = opts.linePrefix ? caret0 + text.length : at + pre.length + (Number.isInteger(opts.caret) ? Math.min(opts.caret, text.length) : text.length); // a line prefix carries the caret along
				applyDoc(next, caret, Math.max(0, opts.selLen ?? 0));
				wwGesture('insert', { kind: opts.kind ?? '', at, landed: caret });
				return true;
			}, [applyDoc]);

		/** v1.0.93: ⌘⇧9, the toolbar button or a click on the checkbox — the unit's marker line cycles
			 * a plain item becomes `[ ]`, `[ ]` and `[x]` turn into each other; the caret keeps its column. Answers whether something changed.
			 * v1.0.123 (a reader's report): an EMPTY line — a blank row, the row Enter opens, a new note — is a unit without text and
			 * used to be refused: ⌘⇧9 and the ☑ did nothing there, where the source editor made the line a task. The task is written
			 * on that line now, with the caret after its marker; the editor stays on it. */
				const toggleTaskLine = useCallback((i) => {
					const s = segsRef.current[i];
					if (!s) return false; // v1.0.123: an empty line (start === end) is toggled too — it used to be refused
					const t = valueRef.current;
					const text = t.slice(s.start, s.end);
					const nl = (text.match(/\n+$/) ?? [''])[0];
					const lineEnd = text.indexOf('\n') < 0 ? text.length - nl.length : text.indexOf('\n');
					const line = text.slice(0, lineEnd);
					let next = drTaskLine(line); // '' → '- [ ] ': the empty line becomes the task
					if (s.unit === 'row') next = '> ' + drTaskLine(line.replace(/^ {0,3}> ?/u, '')); // v1.0.129 (the fourth review): a quote row keeps its marker — "- [ ] > quoted" flattened the quote and swallowed the paragraph under it
					const caret0 = caretAbs();
					const delta = next.length - line.length;
					let caret = caret0 >= s.start + lineEnd ? caret0 + delta : Math.max(s.start, Math.min(caret0, s.start + next.length));
					const before = t.slice(0, s.start);
					let taskLine = 0; // v1.0.123: the new task's own line, when the empty line becomes one — see wwTaskGaps for the blank lines kept around it
					if (s.start === s.end) {
					const units = segsRef.current; // the neighbours as the editor holds them: the unit before, and the one that starts right under the empty line
					const more = (sg) => !!sg && t.slice(sg.start, sg.end).replace(/\n+$/u, '').includes('\n'); // a unit that carries more than a text line
					const pSeg = units[i - 1];
					const nSeg = units[i + 1];
					const belowBlock = !!nSeg && nSeg.start === s.start + 1 && !(nSeg.unit === 'item' && !more(nSeg)); // a list item of one line is a plain neighbour; a paragraph line ('para'), a quote row ('row'), a block the editor keeps whole ('plain'), a list item with lines under it is not
					const gaps = wwTaskGaps(before.endsWith('\n') ? before.slice(0, -1).split('\n').pop() ?? '' : '', t.slice(s.start),
						!!pSeg && (more(pSeg) || (pSeg.unit !== 'para' && pSeg.unit !== 'item')), // the same for the unit above: a paragraph line or a list item of one line is plain
						belowBlock,
						belowBlock && !!nSeg && /^ {0,3}(?:[-*+]|\d{1,9}[.)])(?:[ \t]|$)/u.test(t.slice(nSeg.start, nSeg.start + 12)) && t.slice(nSeg.start, nSeg.end).split('\n').slice(1).some((l) => WW_STRUCTURAL_RE.test(l))); // a LIST whose item carries a structural line (a code block, a table…) is shown by the editor as ONE source block, and the task as one of its lines: the paragraph above is not glued to it as well. A list item with plain continuation lines only is a proper unit — the task joins that list
					if (gaps.above) { next = '\n' + next; taskLine += 1; caret += 1; } // the empty line stays above the task; the caret follows the task down
						if (gaps.below) next += '\n'; // … and one stays below it
					} else if (s.unit === 'para' && next !== line && wwTaskGaps('', t.slice(s.start + lineEnd)).below) next += '\n'; // v1.0.129: a paragraph line made a task gets a blank line under it when text follows — the next line was swallowed into the item as its continuation
					const outLines = (before + next + t.slice(s.start + lineEnd)).split('\n'); // the document after the toggle, by line
					drTaskCascade(outLines, before.split('\n').length - 1 + taskLine); // v1.0.108: descendants follow, ancestors become done exactly when all their task children are (same-width markers)
					applyDoc(outLines.join('\n'), activeRef.current >= 0 ? caret : -1); // nothing was active: nothing becomes active
					wwGesture('cmd', { cmd: 'task', unit: s.unit, at: s.start, landed: caret });
					return true;
				}, [applyDoc]);

				/** v1.0.90: ⌘⇧K on a single-line unit — the line goes with its OWN line break. The blank line
		 * after it (a loose list's, a paragraph gap) stays, so the next block never becomes a lazy
		 * continuation of the previous one (deleteUnitLine, built for Backspace on an empty item,
		 * takes that blank line along). Lists renumber. Answers whether a line went. */
		const killUnitLine = useCallback(() => {
			const i = activeRef.current;
			const s = segsRef.current[i];
			if (!s) return false;
			const t = valueRef.current;
			/** remove [from, to) as one undo step; list numbering converges; the caret lands at `from` */
			const killAt = (from, to) => {
				let caret = from;
				let text = t.slice(0, from) + t.slice(to);
				const renum = wwRenumberPlan(text);
				if (renum) {
					if (renum.end <= caret) caret += renum.text.length - (renum.end - renum.start);
					text = text.slice(0, renum.start) + renum.text + text.slice(renum.end);
				}
				applyDoc(text, caret);
				wwGesture('cmd', { cmd: 'delete-line', via: 'kill', from, to, landed: caret });
				return true;
			};
			let from;
			let to;
			if (s.start === s.end) { // a virtual blank line: its line break is the line
				if (s.start === 0) return t.length > 0 && t.charAt(0) === '\n' ? killAt(0, 1) : false;
				return killAt(s.start - 1, s.start);
			}
			const len = t.slice(s.start, s.end).replace(/\n+$/, '').length;
			from = s.start;
			to = s.start + len;
			if (to < t.length && t.charAt(to) === '\n') to += 1; // the line's own line break
			else if (from > 0) from -= 1; // the last line of the document: the break before it
			return killAt(from, to);
		}, [applyDoc]);

			/** Whole-group editing for a degraded list group (its token stream no
			 * longer matches the unit segmentation): old block-level behavior —
			 * one textarea over the group span, re-segmenting per commit. */
			const editWholeGroup = useCallback((items, next) => {
				if (items.length === 0) return;
				const a = items[0], b = items[items.length - 1];
				pushUndo();
				const text = valueRef.current.slice(0, a.start) + next + valueRef.current.slice(b.end);
				const fresh = resegment(text);
				const at = a.start;
				let j = -1;
				for (let k = 0; k < fresh.length; k++) { if (fresh[k].start <= at) j = k; else break; }
				if (j < 0) j = 0;
				onChange(text);
				setSegs(fresh);
				setActive(j);
			}, []);

			/** ⌘A twice = select the WHOLE document: the unit deactivates (its
			 * source lives in a textarea the DOM range cannot span) and a Range
			 * covers every rendered unit — the selection bar then offers
			 * copy/quote/search over the full text. The caret comes back on the
			 * next click. */
			const selectAllDoc = useCallback(() => {
				wwGesture('selall', { stage: 'soft-doc', units: segsRef.current.length }); // v1.0.61 gesture trail
				// v1.0.45: SOFT select-all — tint the rendered rows, deactivate
				// the unit; Delete/Cut/Copy are handled by the window listener
				// against the document model (no giant DOM Range, no freeze)
				setSoftAll(true);
				if (activeRef.current === -1) force((x) => x + 1); // setActive(-1) with the same value would not re-render
				else setActive(-1);
			}, []);
			selectAllFnRef.current = selectAllDoc;
			const softDeleteAll = useCallback((cut) => {
				wwGesture('del-all', { cut: !!cut, len: valueRef.current.length }); // v1.0.59 gesture trail
				const text = valueRef.current;
				if (cut && text) { try { navigator.clipboard?.writeText?.(text)?.catch?.(() => {}); } catch { /* clipboard denied */ } }
				pushUndo();
				onChange('');
				setSoftAll(false);
				pendingBox.current = null; // never inherit the deleted block's height (v1.0.47)
				setSegs([freshVirtual(0)]);
				pending.current = { rel: 0, len: 0 };
				setActive(0);
				focusAfterPaint(0); // the caret sits on the empty first line
			}, []);
			softOffRef.current = () => { wwGesture('selall', { stage: 'exit' }); setSoftAll(false); }; // v1.0.61 gesture trail — any key/click leaving the soft selection logs here
			softDeleteAllRef.current = softDeleteAll;
			/** Delete (or cut) the RENDERED selection: map both boundaries back to
			 * source offsets (unit + glyph offset inside it), splice the draft,
			 * and re-activate the unit at the deletion point so typing resumes
			 * right there. Boundaries on the article itself (whole-document
			 * selection) snap to the first/last unit. Best effort: unmappable
			 * geometry falls back to whole-unit bounds. */
			const deleteRenderedSelection = useCallback((sel, cutText) => {
				const root = containerRef.current;
				const segs = segsRef.current;
				if (!root || segs.length === 0) return;
				if (cutText) { try { navigator.clipboard?.writeText?.(cutText)?.catch?.(() => {}); } catch { /* clipboard denied */ } }
				const unitElOf = (node) => {
					const el = node?.nodeType === 1 ? node : node?.parentElement;
					const hit = el?.closest?.('[data-ww-unit]');
					return hit && root.contains(hit) ? hit : null;
				};
				const display = (sg) => (sg.unit !== 'plain' ? valueRef.current.slice(sg.start, sg.end).replace(/\n+$/, '') : valueRef.current.slice(sg.start, sg.end));
				const range0 = (() => { try { return sel.rangeCount ? sel.getRangeAt(0) : null; } catch { return null; } })(); // the selection, in document order
				// v1.0.72: the units AND the boundaries come from the SAME pair — the Range's
				// document-order start/end. The units used to come from anchor/focus: on a
				// selection dragged right-to-left they were swapped against the boundaries and
				// the exact mapping was skipped (the deletion then ran on the fallback offsets)
				const startEl = unitElOf(range0 ? range0.startContainer : sel.anchorNode);
				const endEl = unitElOf(range0 ? range0.endContainer : sel.focusNode);
				const i0 = startEl ? Number(startEl.dataset?.wwUnit) : 0;
				const i1 = endEl ? Number(endEl.dataset?.wwUnit) : segs.length - 1;
				if (!Number.isInteger(i0) || !Number.isInteger(i1) || !segs[i0] || !segs[i1]) return;
				let rects = [];
				try { rects = [...sel.getRangeAt(0).getClientRects()]; } catch { rects = []; }
				const relAt = (el, i, point, fallback, boundary) => {
				if (!el) return fallback;
				let lh = 0;
				try { lh = parseFloat(getComputedStyle(el).lineHeight) || 0; } catch { lh = 0; }
					const d = display(segs[i]);
					// v1.0.72: the selection's OWN boundary is exact wherever it sits in rendered text — no
					// hit-testing. Inside a multi-line item it maps within its row; a text-node boundary in any
					// unit maps through the same text walk the click uses. (The hit-test used to answer "end of
					// the line" for a boundary sitting exactly at the START of an item's text — the caret
					// position comes back on the <li> there — and the deletion ran on past the selection.)
					if (boundary && boundary.node && el.contains(boundary.node)) {
											const inCard = (boundary.node.nodeType === 1 ? boundary.node : boundary.node.parentElement)?.closest?.('[data-ww-embed]');
											if (inCard && inCard.contains(boundary.node)) return segs[i].start + valueRef.current.slice(segs[i].start, segs[i].end).replace(/\n+$/u, '').length; // v1.0.103: the card shows other text than the source — the embed line is the unit
						const rowB = segs[i].unit === 'item' ? (boundary.node.nodeType === 1 ? boundary.node : boundary.node.parentElement)?.closest?.('[data-ww-line]') : null;
						const linesB = segs[i].unit === 'item' && rowB ? d.split('\n') : null;
						const kB = linesB ? Number(rowB.dataset?.wwLine) : NaN;
						if (linesB && linesB.length > 1 && Number.isInteger(kB) && linesB[kB] !== undefined) {
							const meB = wwLinePrefix(linesB[kB], kB);
							const rB = wwOffsetFromRange(rowB, { startContainer: boundary.node, startOffset: boundary.offset }, linesB[kB].length - meB);
							if (rB !== null && rB !== -1) return wwLineStart(linesB, kB) + meB + wwRenderedToSource(mdRef.current, linesB[kB].slice(meB), rB); // v1.0.90: rendered → source
						} else if (boundary.node.nodeType === 3) {
							let meB = 0;
							if (segs[i].unit === 'item') meB = wwMarkerEnd(d);
							else if (segs[i].unit === 'row') meB = (/^ {0,3}>[ \t]?/.exec(d) ?? [''])[0].length;
							const rB = wwOffsetFromRange(el, { startContainer: boundary.node, startOffset: boundary.offset }, d.length - meB);
							if (rB !== null && rB !== -1) return meB + wwRenderedToSource(mdRef.current, d.slice(meB), rB); // v1.0.90: rendered → source
						}
					}
					if (!point) return fallback;
					// v1.0.72: a multi-line item is one row per source line (idle and active) — a boundary
					// inside one of its rows maps against THAT line (the rows' text concatenated is not
					// the unit text; before, a selection starting on its 2nd line spliced from the item start)
					const row = wwRowAtPoint(el, segs[i], point);
					if (row) {
					const lines = d.split('\n');
					const k = Number(row.dataset?.wwLine);
					if (lines.length > 1 && Number.isInteger(k) && lines[k] !== undefined) {
					const me2 = wwLinePrefix(lines[k], k);
					const r2 = wwCaretOffsetFromClick(row, point.x, point.y, lines[k].slice(me2), lh);
					return r2 === null || r2 === undefined ? fallback : wwLineStart(lines, k) + me2 + r2;
					}
					}
					// v1.0.56 (audit P1-2): item/quote rows render WITHOUT their
					// marker text, so the mapped offset comes back CONTENT-relative —
					// re-add the marker prefix before splicing the source (the
					// same me logic clickUnit has used since v1.0.51)
					let me = 0;
					if (segs[i].unit === 'item') me = wwMarkerEnd(d);
					else if (segs[i].unit === 'row') me = (/^ {0,3}>[ \t]?/.exec(d) ?? [''])[0].length;
					const rel = wwCaretOffsetFromClick(el, point.x, point.y, me > 0 ? d.slice(me) : d, lh);
					return rel === null || rel === undefined ? fallback : me + rel;
				};
				const mid = (r) => ({ x: r.left, y: r.top + r.height / 2 });
				const relStart = relAt(startEl, i0, rects.length ? mid(rects[0]) : null, 0, range0 && { node: range0.startContainer, offset: range0.startOffset });
				const relEnd = relAt(endEl, i1, rects.length ? mid(rects[rects.length - 1]) : null, display(segs[i1]).length, range0 && { node: range0.endContainer, offset: range0.endOffset });
				let from = segs[i0].start + Math.max(0, Math.min(relStart, display(segs[i0]).length));
				let to = segs[i1].start + Math.max(0, Math.min(relEnd, display(segs[i1]).length));
				if (from > to) [from, to] = [to, from];
				pushUndo();
				let text = valueRef.current.slice(0, from) + valueRef.current.slice(to);
				// v1.0.58: a cross-unit deletion renumbers the surviving items
				const renum = wwRenumberPlan(text);
				if (renum) {
					if (renum.end <= from) from += renum.text.length - (renum.end - renum.start);
					text = text.slice(0, renum.start) + renum.text + text.slice(renum.end);
				}
				const fresh = resegment(text);
				let j = -1;
				for (let k = 0; k < fresh.length; k++) { if (fresh[k].start <= from) j = k; else break; }
				onChange(text);
				try { sel.removeAllRanges(); } catch { /* selection API off */ }
				if (j < 0) {
					// everything went: the caret belongs at the START of the
					// (now empty) first line, ready to type (v1.0.43)
					fresh.push({ start: 0, end: 0, unit: 'para', group: -1, line: 0 });
					pendingBox.current = null; // never inherit the deleted block's height (v1.0.47)
					setSegs(fresh);
					pending.current = { rel: 0, len: 0 };
					setActive(0);
					wwGesture('del-sel', { from, to, renum: renum !== null, landed: 0, empty: true }); // v1.0.59 gesture trail
					focusAfterPaint(0);
					return;
				}
				setSegs(fresh);
				pending.current = { rel: from - fresh[j].start, len: 0 };
				setActive(j);
				wwGesture('del-sel', { from, to, renum: renum !== null, landed: j }); // v1.0.59 gesture trail
			}, []);
			deleteRenderedSelRef.current = deleteRenderedSelection;

			/** ArrowUp/ArrowDown at the textarea's first/last line hop to the
			 * neighboring unit (rendered → activated with the same column).
			 * Returns whether the hop happened, so the caller only swallows the
			 * key when it did. */
			const clearSelection = () => {
				try {
					const sel = containerRef.current?.ownerDocument?.defaultView?.getSelection?.();
					if (sel && String(sel)) sel.removeAllRanges();
				} catch { /* selection API off */ }
			};
		/** v1.0.39: after activating a unit whose INDEX repeats the previous
		 * one (hopping between blank rows of an all-blank document — every
		 * virtual unit sits at index 0), React reuses the editor instance and
		 * the mount-only focus effect never runs; the old textarea had just
		 * blurred on mousedown, so the caret was silently lost. Focus the
		 * freshly painted unit explicitly. */
		const focusAfterPaint = (i) => {
			const view = containerRef.current?.ownerDocument?.defaultView;
			const raf = view?.requestAnimationFrame ?? ((cb) => setTimeout(cb, 0));
			raf(() => {
				try {
					const el = blockAt(i);
					const ta = el?.tagName === 'TEXTAREA' ? el : el?.querySelector?.('textarea');
					if (ta && view?.document?.activeElement !== ta) ta.focus({ preventScroll: true });
				} catch { /* focus denied */ }
			});
		};

			/** Click a rendered blank row (a gap newline, v1.0.36): spawn the
			 * virtual empty unit on that exact line and edit there. The
			 * drag-tail check lives at the call site; every reject here logs
			 * its reason (console.debug) so "cannot activate" reports come
			 * with evidence in the console. */
			const activateGap = useCallback((at) => {
				const t = valueRef.current;
				if (!Number.isInteger(at) || at < 0 || at > t.length) { wwGesture('blank', { refused: 'offset-out-of-range', at }); return; }
				if (at > 0 && t.charAt(at - 1) !== '\n') { wwGesture('blank', { refused: 'not-a-line-start', at }); return; }
				if (at < t.length && t.charAt(at) !== '\n') { wwGesture('blank', { refused: 'not-a-blank-line', at }); return; }
				clearSelection();
				const fresh = resegment(t);
				let j = -1;
				for (let k = 0; k < fresh.length; k++) { if (fresh[k].start <= at) j = k; else break; }
				fresh.splice(j + 1, 0, freshVirtual(at));
				pendingBox.current = null; // a blank row carries no text geometry to preserve
				pending.current = { rel: 0, len: 0 };
				setSegs(fresh);
				const idx = j + 1;
				wwGesture('blank', { at, unit: idx });
				if (idx === activeRef.current) force((x) => x + 1);
				else setActive(idx);
				focusAfterPaint(idx);
			}, []);

			/** v1.0.62: ⌘↑ / ⌘↓ at a unit's edge hop to the document's very first /
			 * last line. Plain ↑/↓ move one source line; the ⌘ variants were native
			 * textarea moves — dead keys on single-line units (user log: nav
			 * {to:"doc-end"} ×2 then {to:"doc-start"} ×2, nothing moved). A leading
			 * or trailing blank line IS the document edge and activates as such. */
		const docEdgeFrom = useCallback((dir) => {
			const t = valueRef.current;
			if (!t) return false;
			// v1.0.65: ⌘↑/⌘↓ land on the FIRST/LAST TEXT line — the v1.0.62 blank-edge
			// landing parked the caret on the leading/trailing blank, one line short
			// of the text the user asked for (units never cover blanks, so the
			// first/last unit IS the first/last text line)
			const fresh = resegment(t);
			if (fresh.length === 0) {
				wwGesture('nav', { to: dir < 0 ? 'doc-start' : 'doc-end', jumped: 'blank' }); // v1.0.65 gesture trail
				activateGap(dir < 0 ? 0 : t.length);
				return true;
			}
			const sg = dir < 0 ? fresh[0] : fresh[fresh.length - 1];
			const disp = t.slice(sg.start, sg.end).replace(/\n+$/, '');
			const at = dir < 0 ? sg.start : sg.start + disp.length;
			wwGesture('nav', { to: dir < 0 ? 'doc-start' : 'doc-end', jumped: 'text', at }); // v1.0.65 gesture trail
			apiRef.current?.focusAt(at, 0);
			return true;
		}, [activateGap]);

		const verticalFrom = useCallback((dir, col, caretAbs, origin) => {
				const i = activeRef.current;
				const s = segsRef.current[i];
				const t = valueRef.current;
				if (!s) return false;
				// the caret's SOURCE offset (unit text is a source slice)
				// v1.0.71: `origin` is set when the caret offset counts from a whole-block textarea (a
				// degraded list group) instead of from the active unit's own text
				const at = origin !== undefined ? origin + Math.max(0, caretAbs ?? 0) : Math.max(s.start, Math.min(s.end, s.start + Math.max(0, caretAbs ?? 0)));
				const lineStart = t.lastIndexOf('\n', Math.max(0, at - 1)) + 1;
				let target = -1;
				if (dir < 0) {
					if (lineStart === 0) { wwGesture('hop', { dir, refused: 'doc-edge' }); return false; } // already the first line — v1.0.59 gesture trail
					// v1.0.62: a fromIndex of -1 makes lastIndexOf clamp to 0 and "find" the
				// newline AT index 0 — with a leading blank line the target wrapped onto
				// the caret's OWN line and ↑ looped in place (user log:
				// hop {dir:-1,target:1,col:3,landed:0} three times in a row)
				const prevFrom = lineStart - 2;
				target = (prevFrom < 0 ? -1 : t.lastIndexOf('\n', prevFrom)) + 1;
				} else {
					const nl = t.indexOf('\n', lineStart);
					if (nl < 0) { wwGesture('hop', { dir, refused: 'doc-edge' }); return false; } // already the last line — v1.0.59 gesture trail
					target = nl + 1;
				}
				const nextNl = t.indexOf('\n', target);
				const lineLen = (nextNl < 0 ? t.length : nextNl) - target;
				if (lineLen === 0) {
					wwGesture('hop', { dir, target, blank: true }); // v1.0.59 gesture trail
					activateGap(target);
					return true;
				} // a blank line: edit it as a virtual unit
				const c = Math.max(0, Math.min(col, lineLen));
				const fresh = resegment(t);
				let j = -1;
				for (let k = 0; k < fresh.length; k++) { if (fresh[k].start <= target) j = k; else break; }
				let seg = fresh[j];
				if (!seg || target < seg.start || target >= seg.end) {
					// v1.0.66: the target line is a WHITESPACE-ONLY separator — its
					// lineLen > 0 so the blank branch above did not take it, and no
					// unit owns it (block gaps are the blank/whitespace lines between
					// units). Refusing dead-ended the key: every press recomputed the
					// same unreachable target (user log: hop {dir:1,refused:
					// "not-a-unit",target:65} ×26 in a row). Fall THROUGH the gap to
					// the nearest unit in the move direction: the next unit's FIRST
					// line going down, the previous unit's LAST line going up.
					let k = dir > 0 ? (j + 1 < fresh.length ? j + 1 : -1) : j;
					const alt = k >= 0 ? fresh[k] : null;
					if (!alt) { wwGesture('hop', { dir, refused: 'not-a-unit', target }); return false; } // v1.0.59 gesture trail
					seg = alt;
					const body = t.slice(seg.start, seg.end).replace(/\n+$/, '');
					const ls = dir > 0 ? seg.start : seg.start + body.lastIndexOf('\n') + 1;
					const le = t.indexOf('\n', ls);
					const ll = (le < 0 ? t.length : le) - ls;
					const cc = Math.max(0, Math.min(c, ll));
					const elG = blockAt(k);
					if (elG) captureBoxOn(elG, k);
					else pendingBox.current = null;
					wwGesture('hop', { dir, target, col: cc, gap: true, landed: k }); // v1.0.66 gesture trail
					pending.current = { rel: ls + cc - seg.start, len: 0 };
					setSegs(fresh);
					setActive(k);
					focusAfterPaint(k); // same-index reuse guard (v1.0.39)
					return true;
				}
				const el = blockAt(j);
				if (el) captureBoxOn(el, j);
				else pendingBox.current = null;
				// v1.0.72: the target line is ANOTHER LINE of the ACTIVE multi-line item — its line
				// editor switches to that line (pending + nonce nudge; the unit index does not change)
				if (j === i && origin === undefined && seg.unit === 'item') {
				const own = t.slice(seg.start, seg.end).replace(/\n+$/, '');
				if (own.includes('\n')) {
				wwGesture('hop', { dir, target, col: c, landed: j, line: wwLineAt(own.split('\n'), target + c - seg.start) }); // v1.0.59 gesture trail
				pending.current = { rel: target + c - seg.start, len: 0 };
				setCaretNonce((x) => x + 1);
				return true;
				}
				}
				wwGesture('hop', { dir, target, col: c, landed: j }); // v1.0.59 gesture trail
				pending.current = { rel: target + c - seg.start, len: 0 };
				setSegs(fresh);
				setActive(j);
				focusAfterPaint(j); // same-index reuse guard (v1.0.39)
				return true;
			}, [activateGap]);

			/** Backspace at a para line's first glyph / Delete at its last
			 * (v1.0.36): the newline at that boundary is the character to
			 * remove — join the neighboring line, or eat ONE blank line of a
			 * gap so repeated Backspace unwinds the stack Enter built. Joins
			 * only touch para lines and gaps: with fewer than 2 newlines
			 * between the sides, gluing text onto a structural block
			 * (table/code) or a marker line would corrupt it, so those refuse
			 * (the key falls through to the native no-op). */
			const joinFrom = useCallback((dir) => {
				const i = activeRef.current;
				const s = segsRef.current[i];
				const t = valueRef.current;
				if (!s || s.unit === 'plain') { wwGesture('join', { dir, refused: 'plain-unit' }); return false; } // v1.0.59 gesture trail
				const own = t.slice(s.start, s.end);
				const edge = dir < 0 ? s.start : s.start + own.replace(/\n+$/, '').length;
				// v1.0.60: Backspace on the blank line at the VERY document start deletes
				// it FORWARD — the blank's own '\n' is the deletable character and there is
				// nothing before it. The key used to be a dead end there (user log
				// 2026-11-22: join {dir:-1, refused:"no-boundary-newline", edge:0} ×2 on a
				// note whose draft starts with a blank line — most often an Enter pressed
				// at the very top pushes the note down and leaves exactly this blank).
				const startBlank = dir < 0 && edge === 0 && own.length === 0 && t.charAt(0) === '\n';
				if (!startBlank && t.charAt(edge + (dir < 0 ? -1 : 0)) !== '\n') { wwGesture('join', { dir, refused: 'no-boundary-newline', edge }); return false; }
				const prev = dir < 0 ? segsRef.current[i - 1] : s;
				const next = dir < 0 ? s : segsRef.current[i + 1];
				// newlines separating the two sides: 0 = the boundary \n lives
				// inside a segment's own range (a soft line join); >= 2 = a gap
				// that keeps the blocks separated after one \n goes away
				const gapLen = (next ? next.start : t.length) - (prev ? prev.end : 0);
				// v1.0.57: an EMPTY unit (the virtual blank line a click / ↑↓ /
				// Enter parks the caret on) glues no text anywhere — removing
				// the boundary newline only deletes that blank line, so the
				// structural guard must not apply. Until now a blank whose
				// neighbor was an item/row/plain unit (a blank INSIDE a loose
				// list, after a quote row, around code/table blocks) was an
				// UNDELETABLE line: Backspace fell through to the native no-op
				// of an empty textarea (user report 2026-11-21).
				const emptySide = own.length === 0;
				if (!emptySide && gapLen < 2 && ((prev && prev.unit !== 'para') || (next && next.unit !== 'para'))) { wwGesture('join', { dir, refused: 'structural-neighbor', gapLen }); return false; } // v1.0.59 gesture trail
				// v1.0.67 defense in depth: judge the neighbor LINE'S TEXT, not just its
				// unit kind. A region degraded to whole-block editors presents marker
				// lines as para units, and the kind check above let a forward join
				// glue the marker text onto the line above it (fuzz: join {dir:1}
				// turned "    2. 8⏎4. x" into "    2. 84. x").
				const nbLine = dir > 0
					? t.slice(edge + 1, (() => { const n = t.indexOf('\n', edge + 1); return n < 0 ? t.length : n; })())
					: t.slice(t.lastIndexOf('\n', Math.max(0, edge - 2)) + 1, Math.max(0, edge - 1));
				if (!emptySide && !startBlank && gapLen < 2 && /^[ \t]*(?:[-*+]|\d{1,9}[.)])(?:[ \t]|$)/.test(nbLine)) { wwGesture('join', { dir, refused: 'marker-neighbor', gapLen }); return false; }
				const cut = dir < 0 && !startBlank ? edge - 1 : edge;
				wwGesture('join', { dir, cut, empty: own.length === 0, ...(startBlank ? { docStartFwd: true } : {}) }); // v1.0.59 gesture trail
				pushUndo();
				let text = t.slice(0, cut) + t.slice(cut + 1);
				let at = cut; // the join point in the new text
				// v1.0.58: deleting a line (or a blank) renumbers the items that
				// follow — a join used to leave "3." behind under a list the
				// renderer now numbers 1,2
				const renum = wwRenumberPlan(text);
				if (renum) {
					if (renum.end <= at) at += renum.text.length - (renum.end - renum.start);
					text = text.slice(0, renum.start) + renum.text + text.slice(renum.end);
				}
				const fresh = resegment(text);
				let j = -1;
				for (let k = 0; k < fresh.length; k++) { if (fresh[k].start <= at) j = k; else break; }
				if (j >= 0 && at >= fresh[j].end && at > 0 && text.charAt(at - 1) === '\n') {
					// the join point still sits in a gap (a blank line was
					// eaten but more remain): keep editing on a virtual line
					fresh.splice(j + 1, 0, freshVirtual(at));
					j += 1;
				} else if (j < 0) {
					// v1.0.71: the caret sits BEFORE every unit (leading blank lines) — the virtual
					// belongs at the FRONT. push() left the array unsorted: rows rendered out
					// of document order (the active first line drawn BELOW the paragraph).
					fresh.unshift(freshVirtual(at));
					j = 0;
				}
				pending.current = { rel: at - fresh[j].start, len: 0 };
				onChange(text);
				setSegs(fresh);
				if (j === activeRef.current) landInPlace(fresh[j]); // same index: nudge the re-render (v1.0.72: a multi-line item may switch line)
				else setActive(j);
				return true;
			}, []);

			/** v1.0.72: move the caret to line k of the ACTIVE multi-line item (a click on one
			 * of its rendered rows). The line editor instance stays; `pending` says where the
			 * caret goes and the nonce nudge makes the instance read it and switch line. A click
			 * in the row's blank area lands at the end of THAT line (v1.0.71: at the end of the
			 * item's last line — the user's log, `caret:hit 4` on a click beside "2. 8"). */
			const pickLine = useCallback((e, i, row, k) => {
				const seg = segsRef.current[i];
				if (i !== activeRef.current || !seg || seg.unit !== 'item' || !Number.isInteger(k)) return false;
				const lines = valueRef.current.slice(seg.start, seg.end).replace(/\n+$/, '').split('\n');
				if (lines.length < 2 || lines[k] === undefined) return false;
				const me = wwLinePrefix(lines[k], k);
				let lh = 0;
				try { lh = parseFloat(getComputedStyle(row).lineHeight) || 0; } catch { lh = 0; }
				let basisLeft;
				let basisWidth;
				if (k === 0) { try { const ce = row.querySelector('.dr-ww-run'); if (ce) { const r = ce.getBoundingClientRect(); basisLeft = r.left; basisWidth = r.width; } } catch { basisLeft = undefined; } } // the marker span precedes the content
				const hit = wwCaretOffsetFromClick(row, e.clientX, e.clientY, lines[k].slice(me), lh, basisLeft, basisWidth);
				const rel = wwLineStart(lines, k) + me + (hit === null || hit === undefined ? lines[k].length - me : hit);
				pending.current = { rel, len: 0 };
				setCaretNonce((x) => x + 1);
				wwGesture('activate', { same: true, unit: i, kind: 'item', line: k, caret: rel }); // v1.0.63 gesture trail — a line switch inside the active item
				return true;
			}, []);
		/** Shared gesture filter for caret-taking clicks (v1.0.37): a click
			 * that moved more than ~5px from its mousedown is the tail of a
			 * drag-selection — leave the selection alone. A real click takes
			 * over: any leftover DOM selection is cleared EXPLICITLY instead
			 * of trusting the browser. (A stale selection used to make
			 * blank-row activation a silent no-op "sometimes": the old guard
			 * refused whenever getSelection().toString() was non-empty, and
			 * any residue — a finished drag, a double-clicked word, a
			 * selection inside the focused textarea, which Chromium DOES
			 * expose through getSelection — blocked the click.) */
			const pressPt = useRef(null);
			const wasDragAt = (e) => {
				const p = pressPt.current;
				pressPt.current = null;
				if (!p || !e) return false;
				const dx = e.clientX - p.x, dy = e.clientY - p.y;
				return dx * dx + dy * dy > 25;
			};

			/** Activate a rendered unit. Re-segments first so structural edits
			 * typed inside the previous unit split now (units are frozen while
			 * being edited). The caret maps to the clicked rendered line when the
			 * platform APIs allow, else to the vertical ratio. */
			/** v1.0.90: ⌘/Ctrl-click a link inside a rendered row — the reading view's routing
			 * (external → system browser, `#anchor` → scroll, relative document → open). */
			const openLinkAt = (target) => {
							const byPath = target?.closest?.('[data-dr-open-path]'); // v1.0.103: an embed's title or file link names its document outright
														if (byPath) { onOpen?.(byPath.getAttribute('data-dr-open-path')); return true; }
														const wiki = target?.closest?.('.dr-wiki[data-dr-wiki-target], .dr-wiki[data-dr-wiki-heading]'); // v1.0.94: a wikilink resolves through the Host
							if (wiki) {
								void drOpenWiki(wiki, dir, onOpen, onFlash, t, (id) => containerRef.current?.querySelector(`[id="${drCssEscape(slugify(id, new Map()))}"]`)?.scrollIntoView?.({ behavior: 'smooth', block: 'start' }), () => !!containerRef.current);
								return true;
							}
							const href = target?.closest?.('a[href]')?.getAttribute('href') || '';
				if (!href) return false;
				const kind = docUrlKind(href);
				if (kind === 'external') { try { window.open(href, '_blank', 'noopener,noreferrer'); } catch { /* blocked */ } return true; }
				if (kind === 'anchor') {
					let id = href.slice(1);
					try { id = decodeURIComponent(id); } catch { /* keep raw */ }
					containerRef.current?.querySelector(`[id="${drCssEscape(id)}"], a[name="${drCssEscape(id)}"]`)?.scrollIntoView?.({ behavior: 'smooth', block: 'start' });
					return true;
				}
				const resolved = joinDir(dir, href);
				if (kind === 'relative' && resolved && kindOf(resolved)) { onOpen?.(resolved); return true; }
				return false; // blocked, or not a document this reader opens: the click goes on to place the caret
			};
			const clickUnit = useCallback((e, i, el) => {
				// v1.0.90: ⌘-click follows a link; a plain click on one places the caret like anywhere else
				if (e.target.closest?.('a[href]')) { e.preventDefault(); if ((e.metaKey || e.ctrlKey) && openLinkAt(e.target)) return; }
								// v1.0.93: a click on a task's checkbox toggles that item — the caret does not move
								if (e.target.closest?.('input.dr-task-box')) { e.preventDefault(); toggleTaskLine(i); return; }
												// v1.0.103: a click on an embed card edits the embed's own source line, the caret at its end
												const card = e.target.closest?.('[data-ww-embed]');
												if (card && card.getAttribute('data-ww-unit') === String(i)) {
													e.preventDefault();
													const seg = segsRef.current[i];
													if (seg) apiRef.current?.focusAt(seg.start + valueRef.current.slice(seg.start, seg.end).replace(/\n+$/u, '').length, 0);
													return;
												}
				// a drag-selection (or triple-click) must not activate a unit: the
				// native selection stands so multi-line copy / quote / search works;
				// a plain click (collapsed selection) still places the caret
				try {
					const selTxt = String(el?.ownerDocument?.defaultView?.getSelection?.() ?? '');
					if (selTxt) { wwGesture('click', { refused: 'selection-active', selLen: selTxt.length }); return; } // v1.0.61 gesture trail — drag/triple-click tail: the selection stands
				} catch { /* selection API off */ }
				if (i === activeRef.current) {
					// v1.0.40: clicking the ALREADY-active row somewhere outside
					// its textarea (the pill's padding border) blurs the editor
					// on mousedown — the caret was silently stranded and Enter
					// then "did nothing". Refocus and place the caret at the click.
					const host = blockAt(i);
					const ta = host?.tagName === 'TEXTAREA' ? host : host?.querySelector?.('textarea');
					if (ta) {
						const seg = segsRef.current[i];
						// v1.0.72: the click landed on a RENDERED line of the active multi-line item while the
						// caret sits on another of its lines — move the line editor there
						const row = wwRowAtPoint(host, seg, { x: e.clientX, y: e.clientY }, e.target);
						if (row && !row.contains(ta) && seg?.unit === 'item' && pickLine(e, i, row, Number(row.dataset?.wwLine))) return;
						// v1.0.87: a click ON the editor's own text carries the NATIVE caret — nothing to refocus
						// or map. The mapping used to run for it too: caretRangeFromPoint reports the wrapper
						// (see wwCaretOffsetFromClick) and the walk snapped to the end of the text, so clicking
						// the middle of the active line's text put the caret at its end (user log 2026-11-24:
						// `caret:hit 125` + `activate {"same":true,…,"caret":125}` on every click).
						if (ta.contains(e.target)) { wwGesture('activate', { same: true, unit: i, kind: seg?.unit ?? null, caret: 'native' }); return; }
						try { ta.focus({ preventScroll: true }); } catch { /* focus denied */ }
						const full = seg ? valueRef.current.slice(seg.start, seg.end) : '';
						const text = seg && seg.unit !== 'plain' ? full.replace(/\n+$/, '') : full;
						// v1.0.50: an item's textarea holds the CONTENT only — map the
						// click in content coordinates (basis = the textarea column;
						// the li's first text node is the marker span). v1.0.51: quote
						// rows likewise map on the RENDERED text and re-add "> "
						let me = 0;
						if (seg?.unit === 'item') me = wwMarkerEnd(text);
						else if (seg?.unit === 'row') me = (/^ {0,3}>[ \t]?/.exec(text) ?? [''])[0].length;
						let lh = 0;
						try { lh = parseFloat(getComputedStyle(ta).lineHeight) || 0; } catch { lh = 0; }
						let basisLeft;
						let basisWidth;
						if (me > 0) { try { const tr = ta.getBoundingClientRect(); basisLeft = tr.left; basisWidth = tr.width; } catch { basisLeft = undefined; } }
						const rel = wwCaretOffsetFromClick(el, e.clientX, e.clientY, me > 0 ? text.slice(me) : text, lh, basisLeft, basisWidth);
						if (rel !== null && rel !== undefined) { try { ta.setSelectionRange(me + rel, me + rel); } catch { /* range denied */ } }
						wwGesture('activate', { same: true, unit: i, kind: seg?.unit ?? null, caret: rel === null || rel === undefined ? null : me + rel }); // v1.0.63 gesture trail — the refocus path had no trace
					}
					return;
				}
				captureBoxOn(el, i);
				const at = segsRef.current[i]?.start ?? 0;
				const fresh = resegment(valueRef.current);
				let j = fresh.findIndex((sg) => sg.start <= at && at < sg.end);
				if (j < 0) j = Math.min(Math.max(i, 0), fresh.length - 1);
				const seg = fresh[j];
				const full = seg ? valueRef.current.slice(seg.start, seg.end) : '';
				const text = seg && seg.unit !== 'plain' ? full.replace(/\n+$/, '') : full;
				// v1.0.50: the click mapping walks the CONTENT — the rendered
				// row's first text node starts at the content column, so the old
				// raw basis (marker chars included) skewed the caret LEFT by one
				// marker width; pending.rel stays RAW-relative for the editor.
				// v1.0.51: quote rows map on the rendered text and re-add "> "
				let me = 0;
				if (seg?.unit === 'item') me = wwMarkerEnd(text);
				else if (seg?.unit === 'row') me = (/^ {0,3}>[ \t]?/.exec(text) ?? [''])[0].length;
				// v1.0.53: every activation announces which unit kind took the
				// click and whether markdown-it is up. v1.0.56: always visible — the
				// user-facing diagnostic channel. v1.0.63: the trail also identifies
				// WHICH line took the click (unit index, source offset, text preview)
				// and where the caret landed — "clicked line A, activated line B"
				// reports are decidable from this one line.
				const lh = pendingBox.current?.lh ? parseFloat(pendingBox.current.lh) : 0;
				// v1.0.72: an idle multi-line item is ONE ROW PER SOURCE LINE — map the click on the row
				// under the pointer (a click in the blank area of any of its lines used to snap to the
				// end of the item's LAST line). `base` + the row-relative hit = unit-relative caret.
				const clicked = wwRowAtPoint(el, seg, { x: e.clientX, y: e.clientY }, e.target);
				const uLines = clicked ? text.split('\n') : null;
				const rowK = uLines && uLines.length > 1 ? Number(clicked.dataset?.wwLine) : NaN;
				let mapEl = el;
				let srcText = me > 0 ? text.slice(me) : text;
				let base = me; // srcText[0] as a unit-relative offset (the content starts after the marker)
				if (uLines && Number.isInteger(rowK) && uLines[rowK] !== undefined) {
				base = wwLineStart(uLines, rowK) + wwLinePrefix(uLines[rowK], rowK);
				srcText = uLines[rowK].slice(wwLinePrefix(uLines[rowK], rowK));
				mapEl = clicked;
				}
				const hit = wwCaretOffsetFromClick(mapEl, e.clientX, e.clientY, srcText, lh);
				const rel = hit === null || hit === undefined ? null : base + hit;
				wwGesture('activate', { kind: seg?.unit ?? null, md: !!mdRef.current, pfx: me, unit: j, start: seg?.start ?? null, text: text.slice(0, 24).replace(/\n/g, '⏎'), caret: rel === null ? 'ratio' : rel, ...(Number.isInteger(rowK) ? { line: rowK } : null) });
				if (rel === null) console.log('[doc-reader] caret:ratio (hit-test unavailable)', JSON.stringify({ me, x: e.clientX, y: e.clientY }));
				const rect = el?.getBoundingClientRect?.();
				pending.current = rel === null
					? { rel: Number.isInteger(rowK) ? base : me + Math.round(Math.min(0.999, Math.max(0, rect ? (e.clientY - rect.top) / Math.max(1, rect.height) : 0)) * Math.max(0, text.length - me)), len: 0 }
										: { rel, len: 0 };
				setSegs(fresh);
				setActive(j);
			}, []);
			const onSelectBlock = useCallback((e) => {
				const idx = Number(e.currentTarget?.dataset?.idx);
				if (Number.isInteger(idx)) clickUnit(e, idx, e.currentTarget);
			}, [clickUnit]);

			/** Click inside a rendered group: resolve the clicked unit element;
			 * when the click lands where no unit claims it (fallback whole-block
			 * view, an unaligned <li>), map the click onto the group text by
			 * geometry and activate the unit covering that offset. */
			const onSelectGroup = useCallback((e) => {
				if (e.target.closest?.('a[href]')) { e.preventDefault(); if ((e.metaKey || e.ctrlKey) && openLinkAt(e.target)) return; } // v1.0.90: ⌘-click follows a link
				const el = e.target.closest?.('[data-ww-unit]');
				if (el) {
					const i = Number(el.dataset?.wwUnit);
					if (Number.isInteger(i) && segsRef.current[i]) { clickUnit(e, i, el); return; }
				}
				const gEl = e.currentTarget;
				const gid = Number(gEl?.dataset?.wwGroup);
				if (!gEl || !Number.isInteger(gid)) return;
				const items = [];
				for (const sg of segsRef.current) { if (sg.group === gid) items.push(sg); }
				if (items.length === 0) return;
				const gText = valueRef.current.slice(items[0].start, items[items.length - 1].end);
				let lh = 0;
				try { lh = parseFloat(getComputedStyle(gEl).lineHeight) || 0; } catch { lh = 0; }
				const rel = wwCaretOffsetFromClick(gEl, e.clientX, e.clientY, gText, lh);
				const rect = gEl.getBoundingClientRect();
				const at = items[0].start + (rel ?? Math.round(Math.min(0.999, Math.max(0, (e.clientY - rect.top) / Math.max(1, rect.height))) * gText.length));
				const fresh = resegment(valueRef.current);
				let j = -1;
				for (let k = 0; k < fresh.length; k++) { if (fresh[k].start <= at) j = k; else break; }
				if (j < 0) j = 0;
				pendingBox.current = null; // group-level geometry does not fit one unit: let the textarea auto-size
				pending.current = { rel: at - fresh[j].start, len: 0 };
				wwGesture('activate', { via: 'group-geometry', unit: j, start: fresh[j]?.start ?? null, kind: fresh[j]?.unit ?? null, at }); // v1.0.63 gesture trail — the fallback mapping had no trace
				setSegs(fresh);
				setActive(j);
			}, [clickUnit]);

			/** Activate a virtual empty block at the document end. */
			const clickEmpty = (e) => {
				if (wasDragAt(e)) { wwGesture('click', { refused: 'drag-tail', bg: true }); return; } // drag-selection tail: keep the selection — v1.0.61 gesture trail
				clearSelection(); // a real click takes over (v1.0.37, see wasDragAt)
				if (segsRef.current.length === 0) {
					const at = valueRef.current.length;
					// v1.0.39: a bare {start,end} seg has NO unit kind, fell into
					// the fallback plain editor whose commit glued the structural
					// trailing newlines back onto every edit — deleting blank lines
					// in a brand-new note RESTORED them instead. A virtual blank is
					// a para unit like every other (Enter splits, Backspace joins).
					setSegs([freshVirtual(at)]);
					setActive(0);
					pending.current = { rel: 0, len: 0 };
					wwGesture('activate', { via: 'bg-empty-doc', unit: 0, at }); // v1.0.63 gesture trail — background activation had no trace
					focusAfterPaint(0);
				} else {
					const last = segsRef.current.length - 1;
					pending.current = null;
					setActive(last);
					wwGesture('activate', { via: 'bg-tail', unit: last, kind: segsRef.current[last]?.unit ?? null }); // v1.0.63 gesture trail
					focusAfterPaint(last); // background click: the mousedown blur may have stranded the caret (v1.0.40)
				}
			};

			// imperative surface for search / outline jumps at absolute offsets
			useEffect(() => {
				if (!apiRef) return;
				apiRef.current = {
				// v1.0.90: search & replace — the whole draft as one undo step, the match [at, at + len) selected
				toggleTask: () => toggleTaskLine(activeRef.current), // v1.0.93: the toolbar button
								insert: (text, opts) => insertAtCaret(text, opts), // v1.0.95: the insert menu
								applyDoc: (text, at, len = 0, noFocus = false) => applyDoc(text, at, len, noFocus), // noFocus: search & replace keeps the focus in its own field
					focusAt: (at, len) => {
						const s = segsRef.current;
						let i = s.findIndex((sg) => sg.start <= at && at < sg.end);
						if (i < 0) i = s.length - 1;
						if (i < 0) return;
						const rel = at - s[i].start;
						const sel = Math.max(0, len ?? 0);
						// v1.0.43: a search/outline jump may target a row OUTSIDE
						// the render window — widen the window first and focus
						// after the repaint
						const rowIdx = rowsRef.current.findIndex((r) => r.k === 'g' && r.g.items.some((u) => u.flat === i));
						if (rowIdx >= 0 && winRowsRef.current && (rowIdx < winRowsRef.current[0] || rowIdx > winRowsRef.current[1])) {
							// v1.0.104: the window is PINNED to the jump until the row is in the viewport range. The scroll-derived
							// windowing pulled it straight back in the same commit, so the jump never landed and re-rendered every frame
							// (a real-Chromium finding of the 2026-11-29 review)
							const tries = (winPinRef.current?.row === rowIdx ? winPinRef.current.tries : 0) + 1;
							if (tries <= WIN_PIN_TRIES) {
								winPinRef.current = { row: rowIdx, rows: [Math.max(0, rowIdx - WIN_BUFFER), rowIdx + WIN_BUFFER + WIN_BUFFER], at: Date.now(), tries };
								if (!sameRows(winRowsRef.current, winPinRef.current.rows)) setWinRows(winPinRef.current.rows);
								const view = containerRef.current?.ownerDocument?.defaultView;
								const raf = view?.requestAnimationFrame ?? ((cb) => setTimeout(cb, 0));
								raf(() => apiRef.current?.focusAt(at, len));
								return;
							}
							winPinRef.current = null; // it never came into the window: focus what is rendered rather than loop
						}
						if (i === activeRef.current) {
							// already active: the mount-only caret effect will not run —
							// move the caret inside the live textarea directly (item/row
							// units wrap it inside their <li>/<div>)
							const el = blockAt(i);
							const ta = el?.tagName === 'TEXTAREA' ? el : el?.querySelector?.('textarea');
							if (ta && typeof ta.setSelectionRange === 'function') {
								ta.focus({ preventScroll: true });
								// v1.0.71: a DEGRADED list group's textarea holds the WHOLE block, not the
								// unit — relocate the unit-relative caret to the block origin
								const wholeBase = Number(ta.closest?.('[data-ww-base]')?.dataset?.wwBase);
								const whole = Number.isInteger(wholeBase) ? s[i].start - wholeBase : 0;
								// v1.0.72: an ordinary unit takes the pane's pending caret + a nonce nudge — the same
								// editor instance applies it (a multi-line item switches to the target LINE)
								if (!whole) { pending.current = { rel, len: sel }; setCaretNonce((x) => x + 1); ta.scrollIntoView?.({ block: 'nearest' }); wwGesture('jump', { at, len: sel, landed: i, same: true }); return; }
								const full = valueRef.current.slice(s[i].start, s[i].end);
								const text = s[i].unit !== 'plain' ? full.replace(/\n+$/, '') : full;
								const caret = Math.max(0, Math.min(whole ? ta.value.length : text.length, whole + rel));
								ta.setSelectionRange(caret, caret + sel);
								ta.scrollIntoView?.({ block: 'nearest' });
							}
							return;
						}
						softOffRef.current(); // a jump activates a unit: leave soft select-all (v1.0.47)
						captureBox(i);
						pending.current = { rel, len: sel };
						setActive(i);
						wwGesture('jump', { at, len: sel, landed: i }); // v1.0.59 gesture trail
					},
					// v1.0.75: inline AI edit adapter — the panel reads the active editor's
					// selection and replaces an absolute draft range
					kind: 'wysiwyg',
					// v1.0.90: the selection bar's format buttons run in the active line editor
					format: (kind) => (typeof formatRef.current === 'function' ? formatRef.current(kind) : false),
					getSelection: selAbs,
					before: (start, max) => valueRef.current.slice(Math.max(0, start - max), start),
					getDraftRevision: () => getDraftRevision(valueRef.current),
					replace: (start, end, expect, text) => {
						const cur = valueRef.current;
						if (!(Number.isInteger(start) && Number.isInteger(end) && start >= 0 && end >= start && end <= cur.length)) return false;
						if (cur.slice(start, end) !== expect) return false; // the draft moved under the selection
						undoState.current.at = 0; // an AI edit is its own undo step — never join a typing burst
						pushUndo();
						restoreState({ text: cur.slice(0, start) + text + cur.slice(end), caret: start + text.length });
						return true;
					},
					// v1.0.78: diff / merge dialog surface. setText swaps the whole draft as
					// its own undo step with the caret at the document start; `base` repoints
					// the baseline (the merged draft is based on the disk version, so the
					// next save is no 409)
					getText: () => valueRef.current,
					getBase: () => baseRef?.current ?? '',
					getConflict: () => getConflict?.() === true,
					setText: (text, base) => {
						if (typeof text !== 'string') return false;
						if (typeof base === 'string' && baseRef) baseRef.current = base;
						if (text === valueRef.current) return true;
						undoState.current.at = 0;
						pushUndo();
						restoreState({ text, caret: 0 });
						return true;
					},
					// a reload-from-disk is about to remount the view: mark the draft clean
					// so the editor's unmount cleanup does not stash the discarded text
					discard: () => { if (baseRef) baseRef.current = valueRef.current; },
				// v1.0.90: "keep my draft" — the disk version becomes the baseline; the draft itself is not touched
				rebase: (base) => { if (typeof base === 'string' && baseRef) baseRef.current = base; },
				};
			});
			// v1.0.75: publish the imperative surface to the panel (inline AI edit)
			const aiCtx = useContext(AiEditorCtx);
			const aiOwner = useRef({}); // apiRef.current is rebuilt every render — liveness rides this instead
			useLayoutEffect(() => {
				if (!aiCtx || !apiRef) return undefined;
				aiCtx.current = { ...apiRef.current, owner: aiOwner.current };
				return () => { aiCtx.current = null; };
			});

			// group consecutive units of one block; the group keeps rendering the
			// real <ul>/<blockquote> while only the active line shows source
			const groups = [];
			for (let i = 0; i < segs.length; i++) {
				const s = segs[i];
				let g = groups[groups.length - 1];
				// v1.0.71: the virtual blank (group -1) sitting BETWEEN two items of the
				// same list block joins that block's group instead of splitting it in two
				// (see WWListGroup for what the split broke: duplicate keys, a degraded
				// second half, clicks mapped to the wrong unit, nested items as code)
				const joinsList = !!(g && s.group === -1 && s.unit === 'para' && g.kind === 'item' && segs[i + 1] && segs[i + 1].group === g.group && segs[i + 1].unit === 'item');
			// v1.0.119 joined the blank after a list's last item to the list group (rendered inside the list, at the item's
			// column: typed on, the text would be a lazy continuation of the item). v1.0.120 (a reader's screenshot) reverts
			// that: the EMPTY line is a blank line — a row of its own, no indent. Typed on, the text becomes a paragraph
			// below the blank instead (see `afterList` on the item record and spliceAfterList), so it never jumps into the item.
			const afterList = !!(s.group === -1 && s.unit === 'para' && segs[i - 1] && segs[i - 1].unit === 'item' && segs[i - 1].group !== -1 && segs[i - 1].end === s.start); // v1.0.120: a blank line right after a list item
			if (!g || (g.group !== s.group && !joinsList)) { g = { group: s.group, kind: s.unit, items: [], base: i }; groups.push(g); }
				const text = value.slice(s.start, s.end);
				const line = s.unit !== 'plain';
				const nl = line ? (text.match(/\n+$/) ?? [''])[0] : ''; // whole trailing run: loose items carry their blank line(s)
				g.items.push({
					// v1.0.71: `id` finally reaches the items. Every key / cache lookup reads
					// `u.id ?? u.flat` or `g.items[0].id ?? g.group`; with the id missing here
					// ALL of them silently fell back to the index / block ordinal: duplicate
					// group keys, the whole tail re-keyed and remounted by any block inserted
					// above (measured: 30 of 30 paragraph rows remounted), row heights looked
					// up under a different key than they were measured under.
					// `virt`: a virtual blank (group -1) that joined this list group.
					flat: i, id: s.id, virt: s.group === -1, start: s.start, end: s.end, line: s.line, text,
					display: text.slice(0, text.length - nl.length),
					commit: (next) => (afterList && next !== '' ? spliceAfterList(i, next) : splice(i, next + nl)), // v1.0.120: the first text on a blank line right after a list goes on a NEW line below the blank — a paragraph, not a lazy continuation of the item
					split: (next, caret, opts) => splitUnit(i, next === '' ? nl.slice(0, 1) : next + nl, caret, opts), // v1.0.114: opts.dedentTo — the item's children follow it (see splitUnit). v1.0.115: an item CLEARED to a blank line (Backspace on "- ") keeps ONE newline — a loose item carries its trailing blank line(s) in `nl`, and re-appending them turned "one empty line" into two or three blank lines in the source (a reader's log: the row below grew by a blank row)
					exit: line ? () => exitUnit(i) : undefined,
					del: () => deleteUnitLine(i),
				// v1.0.62: Tab-deepening window, computed ONLY for the active item (one
				// short backward walk per render — a deepening beyond nestMax pushes
				// the line out of unit status into a lazy continuation of its parent)
				...(s.unit === 'item' && i === active ? { tabWin: drLazy(() => wwTabWindow(value, s.start, (wwParseItem(text) ?? { indentLen: 0 }).indentLen, (wwParseItem(text) ?? {}).emptyItem === true)) } : {}), // v1.0.129 (the fourth review): on the Tab key, not on every render — it re-split the whole document each time (512 KB: 6 ms per keystroke in an active item)
				});
			}
			// visible blank lines while EDITING (v1.0.35): every newline in a gap
			// renders as an empty clickable row, so consecutive Enters stack lines
			// the user can see (the collapsed preview semantics are unchanged)
			const blankRows = [];
			{
				// v1.0.41: a virtual unit (start===end) renders as the ACTIVE
				// row and owns that offset — emitting a blank row there too
				// duplicated the line and shifted the stack below it by one
				const takenAt = new Set();
				for (const sg of segs) if (sg.start === sg.end) takenAt.add(sg.start);
				let prevEnd = 0;
				for (let i = 0; i < segs.length; i++) {
					for (let g2 = 0; g2 < segs[i].start - prevEnd; g2++) { const at = prevEnd + g2; if (!takenAt.has(at)) blankRows.push({ at, before: i }); }
					// v1.0.71: a virtual blank that RECEIVED text (group -1, non-empty) does not own
					// the newline that ends its line — the newline still sits right after the unit.
					// Counting it as a gap rendered a PHANTOM blank row under every line typed
					// on a blank (review S4: "⏎⏎para", Backspace, type X → "X", blank, "para").
					const ownNl = segs[i].group === -1 && segs[i].end > segs[i].start && value.charAt(segs[i].end) === '\n' ? 1 : 0;
					prevEnd = Math.max(prevEnd, segs[i].end + ownNl);
				}
				for (let g2 = 0; g2 < value.length - prevEnd; g2++) { const at = prevEnd + g2; if (!takenAt.has(at)) blankRows.push({ at, before: segs.length }); }
			}
			// v1.0.37/38: the blank row repeats the text row's box geometry
			// (padding 0 6px + margin 0 -6px, see .dr-ww-blank) so its hover
			// pill is exactly as wide, WITHOUT the .dr-ww-block class — block
			// queries must not count gap rows; the drag-tail check keeps a
			// selection that ends on the blank line intact
			// v1.0.71: a list group's virtual blank renders through the same row builders
			// as any paragraph — the active para editor, or (soft select-all) a blank row
			const virtRow = (v, key) => v.flat === active
				? h('div', { key, className: 'dr-ww-block dr-ww-para-line dr-ww-para-active', 'data-ww-unit': v.flat, onClick: (e) => clickUnit(e, v.flat, e.currentTarget) },
					h(WWBlockEditor, { text: v.display, unitKind: 'para', ...editorProps, onChange: v.commit, onSplit: v.split, onExit: v.exit, onImageFile: paneImageInsert }))
				: blankRow({ at: v.start }, key);
			const blankRow = (b, key) => h('div', { key: key ?? `gap${b.at}`, className: 'dr-ww-para-line dr-ww-blank', onClick: (e) => { if (wasDragAt(e)) { wwGesture('click', { refused: 'drag-tail', at: b.at }); return; } activateGap(b.at); } });
			const editorProps = { busy, pending, box: pendingBox, label, onComposition, getConflict, onUndo: undo, onRedo: redo, onVertical: verticalFrom, onJoin: joinFrom, onImageFile: paneImageInsert, onAutocomplete: (el, ctx) => drWikiAc.current?.update(el, ctx), onExpandSelection: selectAllDoc, onDocEdge: docEdgeFrom, caretNonce, onMoveLine: moveUnitLine, onDuplicateLine: duplicateUnitLine, onKillLine: killUnitLine, onToggleTask: () => toggleTaskLine(activeRef.current), onDropFiles: (files, insert) => insertDroppedFiles(files, dir, onFlash, t, guardUpload(insert)) /* v1.0.98: dropped documents */, ownStep, snapshot: pushUndo, formatRef };
			// ---- viewport windowing (v1.0.43) ----
			// Large documents render ONLY the rows near the viewport; rows
			// outside collapse into one placeholder div of the estimated
			// height. Heights are measured after each render (unit boxes),
			// so estimates converge after the first full paint. Environments
			// without layout (jsdom, hidden panes) keep full rendering.
			const WIN_MIN_ROWS = 120; // below this a document renders whole
			const WIN_BUFFER = 36; // rows of context kept above/below
			const WIN_SLACK = 6; // v1.0.104: the viewport range may drift this many rows inside the window before the window moves
			const WIN_MAX_CHANGES = 12; // v1.0.104: window moves per 500 ms before the windowing holds still for a moment
			const WIN_FREEZE_MS = 400;
			const WIN_PIN_MS = 3000; // v1.0.104: how long a search / outline jump may hold the window where it needs it
			const WIN_PIN_TRIES = 40;
			const [winRows, setWinRows] = useState(null); // null = render all
			const winRowsRef = useRef(null);
			winRowsRef.current = winRows; // the scroll listener keeps the FIRST closure; read through the ref
			const rowsRef = useRef([]); // this render's flat row list
			const rowHRef = useRef(new Map()); // unit index -> measured px
			const winRafRef = useRef(0);
			const estRowHeight = (r) => {
				if (r.k === 'b') return 26;
				let h = 0;
				for (const u of r.g.items) h += rowHRef.current.get(`u${u.id ?? u.flat}`) ?? 26 * Math.max(1, (u.display.match(/\n/g) ?? []).length + 1);
				return h;
			};
			const winPinRef = useRef(null); // v1.0.104: a search / outline jump in flight — { row, rows, at, tries }
			const winBudgetRef = useRef({ at: 0, n: 0, freezeUntil: 0 }); // v1.0.104: window moves per 500 ms, and a pause until
			const sameRows = (a, b) => !!a && !!b && a[0] === b[0] && a[1] === b[1];
			const updateWindowFromScroll = () => {
				const art = containerRef.current;
				const sc = art?.closest?.('.dr-scroll');
				if (!sc || !(sc.clientHeight > 0)) { winPinRef.current = null; if (winRowsRef.current !== null) setWinRows(null); return; } // no layout: full render
				const rows = rowsRef.current;
				if (rows.length <= WIN_MIN_ROWS) { winPinRef.current = null; if (winRowsRef.current !== null) setWinRows(null); return; }
				const top = sc.scrollTop - WIN_BUFFER * 26;
				const bot = sc.scrollTop + sc.clientHeight + WIN_BUFFER * 26;
				let acc = 0, lo = rows.length, hi = -1;
				for (let idx = 0; idx < rows.length; idx++) {
					const h = estRowHeight(rows[idx]);
					if (acc < bot && acc + h > top) { lo = Math.min(lo, idx); hi = Math.max(hi, idx); }
					acc += h;
				}
				if (hi < lo) { lo = 0; hi = rows.length - 1; }
				const now = Date.now();
				const pin = winPinRef.current;
				if (pin && ((lo <= pin.row && pin.row <= hi) || now - pin.at > WIN_PIN_MS)) winPinRef.current = null; // the jump's row is in the viewport range (or it took too long): the viewport decides again
				const prev = winRowsRef.current;
				if (winPinRef.current) { if (!sameRows(prev, pin.rows)) setWinRows(pin.rows); return; } // a jump in flight: the window stays where the jump needs it
				const budget = winBudgetRef.current;
				if (now - budget.at > 500) { budget.at = now; budget.n = 0; }
				let next = prev;
				if (!(prev && lo >= prev[0] - WIN_SLACK && hi <= prev[1] + WIN_SLACK)) {
					// hysteresis (v1.0.44; slack v1.0.104): scroll anchoring moves scrollTop by a row or two whenever the window's
					// edge rows trade places with their estimates — that drift must not move the window. It used to: the window
					// flip-flopped on every commit until React gave up ("Maximum update depth") and unmounted the WHOLE root.
					budget.n += 1;
					if (now >= budget.freezeUntil && budget.n <= WIN_MAX_CHANGES) next = [lo, hi];
					else if (budget.n === WIN_MAX_CHANGES + 1) budget.freezeUntil = now + WIN_FREEZE_MS; // oscillating: hold still for a moment, then start over
				}
				if (next !== prev) setWinRows(next);
			};
			useLayoutEffect(() => {
				const art = containerRef.current;
				if (!art) return;
				for (const el of art.querySelectorAll('[data-ww-unit]')) {
					const i = Number(el.dataset?.wwUnit);
					if (Number.isInteger(i)) {
						const hgt = el.getBoundingClientRect?.().height ?? 0;
						if (hgt > 0) rowHRef.current.set(`u${segsRef.current[i]?.id ?? i}`, hgt);
					}
				}
				updateWindowFromScroll();
			});
			// v1.0.107: resting on a link in an idle row previews the note it names (the active row is source, it has no links)
			useEffect(() => {
				const root = containerRef.current;
				if (!root || typeof root.addEventListener !== 'function') return undefined;
				const onOver = (event) => { const el = event.target.closest?.(DR_PREVIEW_SEL); if (!el || el.closest('.dr-embed') || el.closest('[data-doc-reader-preview]')) return; const what = drPreviewTarget(el, dir, valueRef.current); if (what) drPreview.current?.show(el, what, valueRef.current); };
				const onOut = (event) => { const el = event.target.closest?.(DR_PREVIEW_SEL); if (el && !el.contains(event.relatedTarget)) drPreview.current?.hideSoon(); };
				root.addEventListener('mouseover', onOver);
				root.addEventListener('mouseout', onOut);
				return () => { root.removeEventListener('mouseover', onOver); root.removeEventListener('mouseout', onOut); };
			}, [dir]);
			// scroll does NOT bubble: listen on the ancestor scroller directly
			useEffect(() => {
				const art = containerRef.current;
				const sc = art?.closest?.('.dr-scroll');
				if (!sc || typeof sc.addEventListener !== 'function') return undefined;
				const onScroll = () => {
					if (winRafRef.current) return;
					const view = art.ownerDocument?.defaultView;
					winRafRef.current = (view?.requestAnimationFrame ?? ((cb) => setTimeout(cb, 0)))(() => { winRafRef.current = 0; updateWindowFromScroll(); });
				};
				sc.addEventListener('scroll', onScroll);
				return () => { sc.removeEventListener('scroll', onScroll); };
			}, []);

			// v1.0.41: per-GROUP element memo. An unchanged group returns the
			// SAME React element reference, so reconciliation skips the entire
			// subtree (Enter used to re-diff every one of thousands of rows).
			// The signature covers the group's source span plus the active
			// unit's span — any edit inside the group moves an end offset, so
			// stale closures (commit/split capture the unit INDEX) are rebuilt
			// exactly when they would go out of date.
			const groupElCache = useRef(new Map());
			const groupSeenRef = useRef(new Set());
			const buildGroupNode = (g) => {
				if (g.kind === 'item') {
					const text = value.slice(g.items[0].start, g.items[g.items.length - 1].end);
					return h(WWListGroup, { key: `g${g.items[0].id ?? g.group}`, gid: g.group, md: mdRef.current, text, dir, items: g.items, active, editorProps, onSelect: onSelectGroup, onWholeEdit: (next) => editWholeGroup(g.items, next), // v1.0.71 (perf review P1 / P2-c): LAZY. Computed eagerly, every rebuild of an
					// active list group ran a second whole-group markdown-it render (the
					// model above already parsed the same text) and cached the entire
					// group text + HTML under a key no later render could hit — 30–100 KB
					// of retained strings per keystroke in a 1,000–3,000-item list. The
					// HTML is only ever shown by the degraded branch.
					fallbackHtml: () => htmlFor(text), renderVirt: virtRow, lineHtml: (body) => wwLineHtml(mdRef.current, body, { dir, ww: true }, escapeHtmlText) }); // v1.0.72: idle html of one source line of an ACTIVE multi-line item (inline only)
				}
				if (g.kind === 'row') {
					return h(WWQuoteGroup, { key: `g${g.items[0].id ?? g.group}`, gid: g.group, items: g.items, active, editorProps, onSelect: onSelectGroup, htmlForRow: (u) => htmlFor(u.text.replace(/^ {0,3}>[ \t]?/, ''), true, u === g.items[0] ? 'quote' : '') }); // v1.0.94: the first row may be a callout's title line
				}
				if (g.kind === 'para') {
					return h(React.Fragment, { key: `g${g.items[0].id ?? g.group}` },
						g.items.map((u) => u.flat === active
							? h('div', { key: `a${u.id ?? u.flat}`, className: 'dr-ww-block dr-ww-para-line dr-ww-para-active', 'data-ww-unit': u.flat, onClick: (e) => clickUnit(e, u.flat, e.currentTarget) },
								h(WWBlockEditor, { text: u.display, unitKind: 'para', ...editorProps, onChange: u.commit, onSplit: u.split, onExit: u.exit, onImageFile: paneImageInsert, onDeleteLine: u.del }))
							: embedCardFor(u, embeds, clickUnit) ?? h(WWParaRowView, { key: `b${u.id ?? u.flat}`, flat: u.flat, html: htmlFor(wwParaLineText(u.text)), onPick: clickUnit })));
				}
				const it = g.items[0];
				return active === g.base
					? h(WWBlockEditor, { key: `a${it.id ?? g.base}`, text: it.text, unitIdx: g.base, onChange: it.commit, ...editorProps, onSplit: it.split, onDeleteLine: it.del })
					: h(WWBlockView, { key: `b${it.id ?? g.base}`, idx: g.base, html: htmlFor(it.text, it.start === 0), onSelect: onSelectBlock });
			};
			const groupNode = (g) => {
				const a = segs[active];
				const inGroup = a && g.items[0].flat <= active && active < g.items[0].flat + g.items.length;
				// content fingerprint: an EQUAL-LENGTH edit inside the group
				// keeps every boundary identical, so spans alone would serve a
				// stale element (the controlled textarea then kept old text)
				let h5 = 5381;
				const gt = value.slice(g.items[0].start, g.items[g.items.length - 1].end);
				for (let i = 0; i < gt.length; i++) h5 = ((h5 << 5) + h5 + gt.charCodeAt(i)) | 0;
				const sig = `${mdRef.current ? 'md' : 'pre'}|${g.items.some((u) => DR_EMBED_LINE.test(String(u.text ?? '').replace(/\n+$/u, ''))) ? `e${Object.values(embeds).filter((p) => p?.html).length}` : ''}|${g.items[0].id ?? g.group}|${g.items[0].flat}|${g.kind}|${g.items[0].start}|${g.items[g.items.length - 1].end}|${h5}|${inGroup ? `${active}:${a.start}:${a.end}:n${caretNonce}` : '-1'}`; // v1.0.72: the nonce rides along — a caret moved inside the active unit WITHOUT a text change (search next, a line switch in a multi-line item) must reach the editor through the cached element // flat rides along: a virtual unit shifting indexes keeps spans+content but NOT positions
				groupSeenRef.current.add(g.group);
				const cacheKey = g.items[0].id ?? g.group; // group ordinals renumber; unit ids do not
				const hit = groupElCache.current.get(cacheKey);
				if (hit && hit.sig === sig) return hit.el;
				const el = buildGroupNode(g);
				groupElCache.current.set(cacheKey, { sig, el });
				return el;
			};
			// flat row list (blank rows + groups) in visual order, then the
			// windowed assembly: rows outside the window collapse into one
			// placeholder; the ACTIVE row always renders (the caret may edit
			// below the fold during searches / jumps)
			const rows = [];
			{
				// v1.0.47 (audit H1): blankRows are keyed by the segment index they
				// precede — bucket them once instead of scanning every blank for
				// every group (O(G*B) froze large documents on each keystroke)
				const byBefore = new Map();
				for (const b of blankRows) {
					const q = byBefore.get(b.before);
					if (q) q.push(b); else byBefore.set(b.before, [b]);
				}
				for (const g of groups) {
					for (const b of byBefore.get(g.items[0].flat) ?? []) rows.push({ k: 'b', b });
					rows.push({ k: 'g', g });
				}
				for (const b of byBefore.get(segs.length) ?? []) rows.push({ k: 'b', b });
			}
			rowsRef.current = rows;
			// drop cache entries of groups that no longer exist (structure
			// changed: merges, splits, deletions renumber the group ids);
			// windowed-out groups still exist, so the seen-set covers ALL rows
			for (const r of rows) if (r.k === 'g') groupSeenRef.current.add(r.g.items[0].id ?? r.g.group);
			for (const k of groupElCache.current.keys()) if (!groupSeenRef.current.has(k)) groupElCache.current.delete(k);
			groupSeenRef.current = new Set();
			// v1.0.128 (the owner's request): line numbers in the WYSIWYG editor too. One number per unit, at the top of its first
			// line — measured from the rendered rows after each render (a row's height depends on wrapping, fonts and width), and
			// again when the article is resized. The numbers are a layer of their own beside the rows: no unit's DOM is touched.
			const gutterOn = showLines === true;
			const lineStarts = useMemo(() => { if (showLines !== true) return [0]; const out = [0]; for (let i = 0; i < value.length; i += 1) if (value.charCodeAt(i) === 10) out.push(i + 1); return out; }, [value, showLines]); // source offsets where a line begins — v1.0.129: built only while the numbers show (it scanned the whole draft on every render, 1.3 ms at 512 KB, with the gutter off by default)
			const lineOf = useCallback((at) => { let lo = 0; let hi = lineStarts.length - 1; while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (lineStarts[mid] <= at) lo = mid; else hi = mid - 1; } return lo + 1; }, [lineStarts]);
			const nodes = [];
			let ph = 0;
			const flushPh = () => { if (ph > 0) { nodes.push(h('div', { key: `ph${nodes.length}`, 'data-ww-ph': '1', style: { height: `${Math.round(ph)}px` } })); ph = 0; } };
			rows.forEach((r, idx) => {
				const activeRow = r.k === 'g' && r.g.items.some((u) => u.flat === active);
				if (winRows && !activeRow && (idx < winRows[0] || idx > winRows[1])) { ph += estRowHeight(r); return; }
				flushPh();
				nodes.push(r.k === 'b' ? blankRow(r.b) : groupNode(r.g));
			});
			flushPh();
			// image paste/drop with NO active unit (v1.0.35): upload to ./assets
			// and append the markdown at the document end
			const appendImages = (files) => {
				paneImageInsert(files, (md) => {
					const base = valueRef.current;
					// blank-line separation so the image is its own block (a single
					// newline would glue it onto the last paragraph as a continuation)
					const pre = !base ? '' : base.endsWith('\n\n') ? '' : base.endsWith('\n') ? '\n' : '\n\n';
					onChange(base + pre + md);
				}, true);
			};
			// v1.0.129 (the fourth review): the layer is a component of its own (WWGutter) and measures after every render of the rows —
			// what it measured is ITS state: a row that moved (its text re-wrapped) re-renders the layer alone. Holding the numbers here
			// re-rendered every row a second time on each such keystroke (512 KB: 13 → 18 ms per key).
			const commitMove = (model, source, gap) => {
				const result = wwMovePlan(model, source, gap, caretAbs(), selLen());
				if (!result || result.text === valueRef.current || result.text.length > WW_MAX_SIZE) return null;
				moveEpoch.current++;
				softOffRef.current();
				applyDoc(result.text, result.caret, result.len);
				ownStep(); // following input cannot coalesce with this move
				return result.movedAt;
			};
			return h(React.Fragment, null, h('article', {
				ref: containerRef, className: `dr-md dr-ww${softAll ? ' dr-ww-selecting' : ''}${gutterOn ? ' dr-ww-lines' : ''}`, style: { fontSize: `${fontSize ?? 15}px`, '--dr-ww-fs': `${fontSize ?? 15}px` },
				'data-dr-readable': readable === false ? undefined : '1', // v1.0.90: readable line length (a CSS rule on this attribute)
				onAuxClick: (e) => { if (e.target.closest?.('a[href]')) e.preventDefault(); }, // v1.0.90: the middle button does not open a link either
				onMouseDown: (e) => { pressPt.current = { x: e.clientX, y: e.clientY }; if (softAllRef.current) setSoftAll(false); }, // gesture anchor: click vs drag-tail (v1.0.37); a click leaves soft select-all

				onClick: (e) => { if (softAllRef.current) setSoftAll(false); if (e.target === e.currentTarget) clickEmpty(e); },
				onPaste: (e) => { if (e.defaultPrevented) return; const files = imageFilesFrom(e.clipboardData); if (files.length) { e.preventDefault(); appendImages(files); } },
				onDragOver: (e) => { if (imageFilesFrom(e.dataTransfer).length) e.preventDefault(); },
				onDrop: (e) => { if (e.defaultPrevented) return; const files = imageFilesFrom(e.dataTransfer); if (files.length) { e.preventDefault(); appendImages(files); } },
			},
				gutterOn ? h(WWGutter, { version: nodes, lineOf, segsRef }) : null, // v1.0.128: the line numbers — a layer of its own beside the rows, nothing inside them
				nodes.length > 0 ? nodes : h('div', { className: 'dr-ww-block dr-ww-empty', onClick: clickEmpty })),
				h(WWMoveLayer, { art: containerRef, value, segs, md: mdRef.current, active, t, onFlash,
					revision: getDraftRevision, commit: commitMove, blocked: !!(moveBlocked || busy || softAll) }));
		}

		/** Shared edit-mode state machine for text/markdown viewers. `readOnly`
		 * (v1.0.80, the right-sidebar tab) never enters edit mode: `enter` is a no-op
		 * and the auto-edit flag is ignored, on top of the callers not drawing the button. */
		/** v1.0.91: line endings. A text area can only hold LF, so the draft is always LF-normalized;
		 * these tell how to write it back and what the disk holds. `drDiskEol` is the one ending a file
		 * uses throughout ('\r\n' or '\n'); a mixed file counts as LF and is written back with LF, as
		 * before. Until now a CRLF file was dirty the moment editing began, and the first save rewrote
		 * every line ending of the document. */
		const drToLf = (text) => (text.includes('\r') ? text.replace(/\r\n?|\n\r/g, '\n') : text); // v1.0.104: "\n\r" is one line break too — it used to become two
		const drToDisk = (text, eol) => (eol === '\r\n' ? text.replace(/\n/g, '\r\n') : text);
		const drDiskEol = (text) => (text.includes('\r\n') && !/(?<!\r)\n/u.test(text) ? '\r\n' : '\n');
		/** v1.0.129 (the fourth review): an unsaved draft is stashed WITH its baseline — the text it was edited from (LF, as the editor's
		 * base) and the time. Restored over a disk that changed meanwhile, it used to be saved with the NEW disk text as its base: the
		 * Host saw no conflict, and the old draft silently covered what had been written to the file in the meantime. A stash of an
		 * older build is a bare string (baseline unknown); one older than 30 days is dropped. */
		const DR_STASH_TTL = 30 * 24 * 60 * 60 * 1000;
		let drStashFailedPending = false;
		const DR_SAVE_TIMEOUT_MS = { value: 20000 }; // v1.0.129: how long a save waits for the Host (an object: the suite shortens it)
		let drRestoreStreak = 0; // v1.0.129: consecutive crash reloads that each restored the same session document // v1.0.129: a stash the unmount could not write — the status line says so once the panel is back
		const drStashText = (v) => (typeof v === 'string' ? v : v && typeof v === 'object' && typeof v.text === 'string' ? v.text : null);
		const drStashBase = (v) => (v && typeof v === 'object' && typeof v.base === 'string' ? v.base : null);
		const drStash = (text, base) => ({ text, base: typeof base === 'string' ? base : null, at: Date.now() });
		function useEditMode({ path, currentText, onSaved, t, onStatus, autoEdit = false, readOnly = false, onConflict, autosave = false }) {
			const [editing, setEditing] = useState(false);
			const [draft, setDraftState] = useState('');
			const draftRef = useRef('');
			const draftRevisionRef = useRef(0);
			const setDraft = useCallback((next) => {
				if (next === draftRef.current) return;
				draftRef.current = next;
				draftRevisionRef.current += 1; // advance before React paints, including edits that undo to earlier text
				setDraftState(next);
			}, []);
			// The adapter may still be showing the previous render when React batches a draft edit.
			const getDraftRevision = useCallback((presented) => presented === draftRef.current ? draftRevisionRef.current : null, []);
			const [busy, setBusy] = useState(false);
			const [conflict, setConflict] = useState(false); // v1.0.96: a refused save — autosave stands back until it is resolved
			const conflictRef = useRef(false);
			conflictRef.current = conflict;
			const [composing, setComposing] = useState(false); // v1.0.104: an IME composition is under way — its half-formed text is not saved
			const [autoPaused, setAutoPaused] = useState(false); // v1.0.104: a failed autosave (not a 409) stands back until the next keystroke
			const aliveRef = useRef(true); // v1.0.104: the answer of a save that comes back after the document was switched, or the panel left, must not land on the next document
			useEffect(() => { aliveRef.current = true; return () => { aliveRef.current = false; }; }, []);
			const livePathRef = useRef(path);
			livePathRef.current = path;
			const stashWarnedRef = useRef(false); // v1.0.104: the stash that cannot be written is said once per edit session
			const baseRef = useRef('');
			// v1.0.91: what the disk holds and how it ends its lines. `baseRef` stays LF-normalized like the
			// draft (the dirty flag compares the two); `rawRef` is the text the Host compares against.
			const rawRef = useRef('');
			const eolRef = useRef('\n');
			const setBase = (raw) => { // a new baseline straight from the disk (enter, merge, keep-my-draft, reload)
							setConflict(false); // v1.0.96: the conflict is resolved — autosave may run again
				rawRef.current = typeof raw === 'string' ? raw : '';
				eolRef.current = drDiskEol(rawRef.current);
				baseRef.current = drToLf(rawRef.current);
			};
			// the adapters assign `baseRef.current = diskText`: through this object every such write re-derives the line endings
			const baseView = { get current() { return baseRef.current; }, set current(raw) { setBase(raw); } };
			const onConflictRef = useRef(onConflict); // v1.0.90: the panel's conflict bar
			onConflictRef.current = onConflict;
			const lastPathRef = useRef(path);
			const dirty = editing && draft !== baseRef.current;
			const enter = useCallback(() => {
				if (readOnly) return;
				setBase(currentText ?? '');
				const diskLf = baseRef.current;
				// restore an unsaved draft stashed when the file was switched away
				const stashed = readJson(LS.draft(path), null);
				const stText = drStashText(stashed);
				const stBase = drStashBase(stashed); // null for a bare string of an older build: unknown
				const stale = !!stashed && typeof stashed === 'object' && typeof stashed.at === 'number' && Date.now() - stashed.at > DR_STASH_TTL;
				if (stale) { removeDraft(path); }
				const restored = !stale && typeof stText === 'string'; // v2.0.2: an EMPTY draft is a draft — `stText !== ''` took a note emptied to its last character for "no stash": the disk text came back, Save was off, the status only said "editing", and the conflict check below was skipped with it (a disk changed meanwhile raised no bar). The write side always stored it: three paths, all on draft !== base
				let changed = false;
				if (restored) {
					setDraft(stText);
					if (stBase === null || stBase !== diskLf) {
						// v1.0.129: the file changed on disk since the stash was written (or the stash predates its baseline). The draft comes
						// back WITH the conflict bar: the base stays the stash's own, so the Host answers 409 to a plain save, and merge /
						// keep mine / reload is the user's decision — never a silent overwrite of what landed on the disk meanwhile
						rawRef.current = stBase === null ? '' : drToDisk(stBase, eolRef.current);
						baseRef.current = stBase ?? diskLf;
						setConflict(true);
						onConflictRef.current?.(path);
						changed = true;
					}
				} else setDraft(diskLf);
				setEditing(true);
				// v1.0.105: a text over two million characters is slow to edit in the browser's own textarea — said once, on entering
				onStatus(changed ? t('panel.draftRestoredChanged') : restored ? t('panel.draftRestored') : baseRef.current.length > 2 * 1024 * 1024 ? t('panel.bigTextEdit') : t('panel.editModeHint'));
			}, [currentText, path, onStatus, t, readOnly]);
			const exit = useCallback(() => {
				if (busy) return;
				if (draft !== baseRef.current && !window.confirm(t('panel.unsavedConfirm'))) return;
				removeDraft(path); // leaving on purpose: drop the stash
				setEditing(false);
				onStatus('');
			}, [busy, draft, path, onStatus, t]);
			const save = useCallback(async (opts) => {
				if (!editing || busy) return;
				if (draft === baseRef.current) { onStatus(t('panel.noChanges')); return; }
				const sent = draft; // what this save writes — the stash is compared against it below (v1.0.104)
				setBusy(true);
				let ctrl = null; // v1.0.129 (the fourth review): a Host that never answers used to leave the editor busy for good — the save gives up after 20 s and says so
				let giveUp = null;
				try {
					ctrl = typeof AbortController === 'function' ? new AbortController() : null; // v1.0.129 (the fourth review): a Host that never answers used to leave the editor busy for good — the save gives up after 20 s and says so
					giveUp = ctrl ? setTimeout(() => ctrl.abort(), DR_SAVE_TIMEOUT_MS.value) : null;
					const res = await fetch(`${ROUTE}/save`, {
						method: 'POST',
						headers: { 'content-type': 'application/json' },
						body: JSON.stringify({ path, baseContent: rawRef.current, content: drToDisk(sent, eolRef.current) }), ...(ctrl ? { signal: ctrl.signal } : {}), // the disk text as it is, the draft in the file's line endings
					});
					const data = await res.json().catch(() => ({}));
					if (giveUp) clearTimeout(giveUp);
					if (!res.ok) throw Object.assign(new Error(data.error || `${res.status}`), { status: res.status });
					rawRef.current = drToDisk(sent, eolRef.current);
					baseRef.current = sent;
					if (drStashText(readJson(LS.draft(path), null)) === sent) removeDraft(path); // v1.0.104: a stash written while this save was in flight (the user left the document meanwhile) holds NEWER text — it stays
					setConflict(false); // v1.0.104: this save went through, so nothing is left to stand back from (the autosave used to stay off for the rest of the edit session)
					setAutoPaused(false);
					onStatus(opts?.auto ? t('panel.autoSaved') : t('panel.saved')); // v1.0.96: autosave says so
					onSaved(rawRef.current); // the view's text keeps the file's line endings
				} catch (e) {
					if (ctrl?.signal.aborted) { onStatus(`${t('panel.saveFailed')}: ${t('panel.saveTimeout')}`); if (opts?.auto) setAutoPaused(true); return; } // v1.0.129: the Host did not answer in time — the draft stays, the editor is free again
					if (e.status === 409) {
						// v1.0.90: the disk version is no longer the baseline and the change event was
						// missed. The baseline used to be swapped in silently, and the next ⌘S wrote the
						// draft over whatever had landed on disk (an AI edit, another editor). It stays
						// put now: the conflict bar takes over — diff, merge, reload or keep editing.
						const fresh = await fetchFile(path, 'text').catch(() => null);
						if (!aliveRef.current || livePathRef.current !== path) return; // v1.0.104: the document was switched (or the panel left) while this was answered — its conflict is not the next document's
						if (fresh !== null && drToLf(fresh) === sent) { // the disk already holds this text, whatever its line endings
							baseRef.current = sent; // the disk already holds this very text: saved
							setConflict(false); // v1.0.104: the disk holds this text — nothing is left to stand back from
							if (drStashText(readJson(LS.draft(path), null)) === sent) removeDraft(path);
							onStatus(opts?.auto ? t('panel.autoSaved') : t('panel.saved'));
							onSaved(sent);
						} else {
							setConflict(true);
							onStatus(t('panel.saveConflict'));
							onConflictRef.current?.(path);
						}
					} else {
						onStatus(`${t('panel.saveFailed')}: ${e.message}`);
						if (opts?.auto) setAutoPaused(true); // v1.0.104: a failed autosave used to be retried every two seconds for as long as the document stayed dirty (a deleted file: a 404 every two seconds); the next keystroke lets it try again
					}
				} finally {
					setBusy(false);
				}
			}, [editing, busy, draft, path, onSaved, onStatus, t]);
						const saveRef = useRef(save);
						saveRef.current = save;
						// v1.0.96: autosave (opt-in) — two seconds after the last keystroke. A save in flight holds the timer
						// back: when it ends and the draft is still dirty the timer starts again, so nothing is dropped. A
						// conflict stands in the way until it is resolved (keep mine / merge / reload): autosave must not
						// run into the same 409 every two seconds.
						useEffect(() => {
							if (!autosave || !editing || !dirty || busy || conflict || composing || autoPaused) return undefined; // v1.0.104: not in the middle of an IME composition, not after a failed attempt
							const id = setTimeout(() => { void saveRef.current?.({ auto: true }); }, 2000);
							return () => clearTimeout(id);
						}, [autosave, editing, dirty, busy, conflict, composing, autoPaused, draft]);
						useEffect(() => { setAutoPaused(false); }, [draft]); // v1.0.104: the next keystroke lets autosave try again
						// switching documents under the editor: stash the unsaved draft keyed
			// by the OLD path (localStorage quota permitting) instead of losing it
			useEffect(() => {
				const prev = lastPathRef.current;
				lastPathRef.current = path;
				if (prev !== path && editing && draft !== baseRef.current) {
					if (!writeJson(LS.draft(prev), drStash(draft, baseRef.current)) && !stashWarnedRef.current) { stashWarnedRef.current = true; onStatus(t('panel.draftStashFailed')); } // v1.0.104: the only crash net when autosave is off — its failure was silent
					}
				setEditing(false);
				setBusy(false);
			}, [path]);
			// panel re-entry (restored session): auto-enter edit mode once the
			// document content arrives; enter() revives a stashed unsaved draft
			const autoEditRef = useRef(!!autoEdit && !readOnly);
			useEffect(() => {
				if (!autoEditRef.current || editing || typeof currentText !== 'string') return;
				autoEditRef.current = false;
				enter();
			}, [currentText, editing, enter]);
			// unmount (plugin/panel exit): keep the unsaved draft for next entry.
			// v1.0.47 (audit H2): depending on [draft] made the cleanup run on
			// every keystroke — a synchronous full-document localStorage write
			// per key. The draft rides a ref now; a debounced idle write covers
			// crashes, unmount/switch still write at once.
			// v1.0.71 (review S8): re-arm on every draft CHANGE. The timer used to be armed
			// once per edit session — 800 ms after ENTERING edit mode it looked at an
			// unchanged draft, wrote nothing, and never ran again, so a crash lost
			// everything typed. Still no synchronous write per keystroke: the write
			// lives in the timer, the per-key cost is clear+set of one timeout.
			useEffect(() => {
				if (!editing) return undefined;
				const timer = setTimeout(() => {
					if (draftRef.current !== baseRef.current && !writeJson(LS.draft(path), drStash(draftRef.current, baseRef.current)) && !stashWarnedRef.current) { stashWarnedRef.current = true; onStatus(t('panel.draftStashFailed')); }
				}, 800);
				return () => clearTimeout(timer);
			}, [editing, path, draft]);
			// v1.0.71 (review S5): UNMOUNT-only. The deps used to be [editing, path], so
			// the cleanup also ran whenever `editing` flipped to false — right after
			// exit() ("discard") or a reload-from-disk had removed the stash — and
			// re-stashed the very draft those paths drop. The next enter() revived it,
			// and after a reload the stale draft then overwrote the newer file on save.
			// A document switch is covered by the [path] effect above.
			const editingRef = useRef(false);
			editingRef.current = editing;
			const pathRef = useRef(path);
			pathRef.current = path;
			useEffect(() => () => {
				if (editingRef.current && draftRef.current !== baseRef.current && !writeJson(LS.draft(pathRef.current), drStash(draftRef.current, baseRef.current))) drStashFailedPending = true; // v1.0.129: said at the next mount — the panel is gone here
			}, []);
			// v1.0.79: tell the Host whether this file has unsaved edits ({ path, dirty } on
			// /active) so a write tool about to touch it can ask the user first. Only the
			// boolean travels, never the content. Reported: entering edit mode, every flip of
			// the dirty flag, leaving edit mode (exit / document switch / reload) and
			// unmount; plain reading reports nothing.
			const reportedRef = useRef(null); // { path, dirty } — what the Host was last told
			const reportDirty = (p, dirty) => {
				void fetch(ACTIVE_URL, {
					method: 'POST', headers: { 'content-type': 'application/json' },
					body: JSON.stringify({ path: p, dirty }),
				}).catch(() => { /* host offline: editing keeps working */ });
			};
			useEffect(() => {
				const prev = reportedRef.current;
				if (prev && prev.path !== path) { reportDirty(prev.path, false); reportedRef.current = null; return; } // the document was switched away under the editor
				if (editing) { reportDirty(path, dirty); reportedRef.current = { path, dirty }; }
				else if (prev) { reportDirty(path, false); reportedRef.current = null; } // left edit mode
			}, [editing, dirty, path]);
			// unmount: clear a reported flag with a bare fetch — nothing of this component
			// may update once it is gone (the draft itself is stashed by the effect above)
			useEffect(() => () => {
				const prev = reportedRef.current;
				if (prev) reportDirty(prev.path, false);
			}, []);
			return { editing, draft, busy, dirty, composing, conflict, enter, exit, save, setDraft, getDraftRevision, baseRef: baseView, eol: eolRef, setComposing, getConflict: () => conflictRef.current }; // baseRef: read by the diff/merge dialog (v1.0.78), written by the adapters through the view (v1.0.91)
		}

		/** v1.0.95: the insert menu of the edit toolbar. Fixed under its button; closes on a pick, on
		 * Escape and on a press outside. Marked as an overlay, so ⌘E / ⌘F of the panel yield while it is open. */
			function InsertMenu({ at, t, onPick, onClose, path = '', onTemplate, onFlash }) {
				const ref = useRef(null);
			const [tpl, setTpl] = useState(null); // v1.0.111: null = the items | 'loading' | 'error' | 'none' | the template files
			const tplFolder = () => { // <notes root>/<template folder>; empty when no library or no folder is set
				const folder = String(getSettings().templateDir ?? '').trim().replace(/^\/+|\/+$/gu, '');
				const rootDir = readJson(LS.notesRoot, null);
				return typeof rootDir === 'string' && rootDir && folder ? joinDir(rootDir, folder) : '';
			};
			const loadTemplates = async () => {
				const dir = tplFolder();
				if (!dir) { setTpl('error'); return; }
				setTpl('loading');
				try {
					const res = await fetch(LIST_URL(dir));
					const data = await res.json().catch(() => ({}));
					if (!res.ok) throw new Error(data.error || `${res.status}`);
					const files = (Array.isArray(data?.entries) ? data.entries : []).filter((e) => e && !e.directory && typeof e.path === 'string' && typeof e.name === 'string' && /\.md$/iu.test(e.name)).map((e) => ({ path: e.path, name: e.name.replace(/\.md$/iu, '') }));
					setTpl(files.length ? files : 'none');
				} catch (e) { setTpl('error'); }
			};
			const applyTemplate = async (file) => {
				onClose();
				try {
					const templateRaw = await fetchFile(file.path, 'text'); // v1.0.129 (the fourth review): decoded like every read (BOM, UTF-16, legacy encodings) and LF — the raw body carried a template's BOM and CRLF into an LF note, and the save wrote "\r\r\n"
					const now = new Date();
					const p2 = (n) => String(n).padStart(2, '0');
					const name = String(path ?? '').slice(String(path ?? '').lastIndexOf('/') + 1).replace(/\.(md|markdown|txt)$/iu, '');
					const text = drToLf(templateRaw) // the daily note's placeholders (v1.0.97), for any note
						.replace(/\{\{date\}\}/gu, `${now.getFullYear()}-${p2(now.getMonth() + 1)}-${p2(now.getDate())}`)
						.replace(/\{\{time\}\}/gu, `${p2(now.getHours())}:${p2(now.getMinutes())}`)
						.replace(/\{\{title\}\}/gu, name);
					onTemplate(text);
				} catch (e) { onFlash?.(`${t('panel.templateMissing')}: ${e.message}`); }
			};
				useEffect(() => {
					const onDown = (e) => { if (ref.current && !ref.current.contains(e.target)) onClose(); };
					const onKey = (e) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); onClose(); } };
					document.addEventListener('mousedown', onDown, true);
					document.addEventListener('keydown', onKey, true);
					return () => { document.removeEventListener('mousedown', onDown, true); document.removeEventListener('keydown', onKey, true); };
				}, [onClose]);
				return h('div', { ref, className: 'dr-insert-menu', 'data-doc-reader-overlay': '1', 'data-doc-reader-insert-menu': '1',
					style: { position: 'fixed', left: Math.max(8, Math.min(at.x, (typeof window !== 'undefined' ? window.innerWidth : 1200) - 180)), top: at.y, zIndex: 60 },
					onMouseDown: (e) => e.preventDefault() }, // the editor keeps its caret
				tpl === null || tpl === 'loading' ? h('div', { className: 'dr-insert-title' }, t('panel.insertMenu')) : null, // v1.0.111: the items, or the template list
				(tpl === null || tpl === 'loading') ? [
					['date', 'time', 'divider', 'code', 'table', 'task', 'quote', 'link', 'callout'].map((id) => h('button', { key: id, type: 'button', className: 'dr-insert-item', 'data-doc-reader-insert-item': id, onClick: () => onPick(id) }, t('panel.insert' + id.charAt(0).toUpperCase() + id.slice(1)))),
					...(tplFolder() ? [h('button', { key: 'template', type: 'button', className: 'dr-insert-item', 'data-doc-reader-insert-item': 'template', 'data-doc-reader-template-folder': tplFolder(), onClick: () => void loadTemplates() }, t('panel.insertTemplate'))] : []), // v1.0.111: only when a template folder is set
				] : null,
				tpl === 'loading' ? h('div', { className: 'dr-insert-note', 'data-doc-reader-template-state': 'loading' }, t('panel.previewLoading')) : null,
				tpl === 'none' || tpl === 'error' ? h('button', { key: 'back2', type: 'button', className: 'dr-insert-item', 'data-doc-reader-template-back': '1', onClick: () => setTpl(null) }, `‹ ${t('panel.templateBack')}`) : null, // the way back from an empty or failed listing too
				tpl === 'none' ? h('div', { className: 'dr-insert-note', 'data-doc-reader-template-state': 'none' }, t('panel.templateNone')) : null,
				tpl === 'error' ? h('div', { className: 'dr-insert-note', 'data-doc-reader-template-state': 'error' }, t('panel.templateNeedFolder')) : null,
				Array.isArray(tpl) ? [ // the second level: the template folder's Markdown files
					h('div', { className: 'dr-insert-title', 'data-doc-reader-template-list': '1' }, h('button', { key: 'back', type: 'button', className: 'dr-insert-back', 'data-doc-reader-template-back': '1', onClick: () => setTpl(null) }, `‹ ${t('panel.templateBack')}`), h('span', null, t('panel.templateListTitle'))),
					...tpl.map((file) => h('button', { key: file.path, type: 'button', className: 'dr-insert-item', 'data-doc-reader-template-item': file.path, onClick: () => void applyTemplate(file) }, file.name)),
				] : null);
			}

			/** v1.0.102: the `[[` popup. Both editors ask it after every keystroke and click at the caret; it offers
				 * the library's notes filtered by what was typed, nearest match first. ↑ ↓ choose, Enter / Tab complete
				 * (`[[name]]`, or `[[folder/name]]` when the name is not unique; `![[` stays an embed), Esc closes. The
				 * completion goes in as a keystroke would — setRangeText and an input event — so each editor commits,
				 * undoes and re-splits it its own way. While it is open the keys are taken before the editors see them. */
				function WikiAutocomplete({ t }) {
					const [st, setSt] = useState(null); // { el, from, caret, typed, query, embed, items, index, point }
					const stRef = useRef(st);
					stRef.current = st;
					const setBoth = (next) => { stRef.current = next; setSt(next); };
					const show = (el, ctx, trig, list) => {
						const q = trig.query.toLowerCase();
						const rank = (n) => (n.name.toLowerCase().startsWith(q) ? 0 : n.name.toLowerCase().includes(q) ? 1 : 2);
						const items = list
							.filter((n) => !/[[\]#|]/u.test(n.name)) // v1.0.104: a name with ] | # [ made a link that does not resolve back
							.filter((n) => !q || n.name.toLowerCase().includes(q) || n.rel.toLowerCase().includes(q))
							.sort((a, b) => rank(a) - rank(b) || a.rel.length - b.rel.length || (a.rel < b.rel ? -1 : 1))
							.slice(0, 8);
						if (items.length === 0) { setBoth(null); return; }
						setBoth({ el, from: trig.from, caret: trig.caret, typed: trig.typed, query: trig.query, embed: trig.embed, items, index: 0, point: drCaretPoint(el), apply: typeof ctx.apply === 'function' ? ctx.apply : null });
					};
					const update = (el, ctx = {}) => {
						if (!el || !el.isConnected || el.disabled) { setBoth(null); return; }
						const caret = el.selectionStart ?? 0;
						const trig = el.selectionEnd === caret ? drWikiTrigger(el.value, caret) : null;
						if (!trig || ctx.code === true) { setBoth(null); return; }
						wikiNotesLoad().then((list) => {
							if (stRef.current?.el === el && stRef.current.typed === trig.typed) return; // already showing this
							if ((el.selectionStart ?? 0) !== caret || el.value.slice(trig.from + 2, trig.caret) !== trig.typed || !el.isConnected) return; // the caret moved on (what was typed sits between the brackets)
							show(el, ctx, trig, list);
						});
					};
					const pick = (i) => {
						const s = stRef.current;
						if (!s || !s.items[i]) return;
						const n = s.items[i];
						const el = s.el;
						if (!el.isConnected || el.value.slice(s.from + 2, s.caret) !== s.typed) { setBoth(null); return; } // the line changed under the popup
						const unique = s.items.length === 1 || !wikiNotes.list?.some((x) => x.path !== n.path && x.name.toLowerCase() === n.name.toLowerCase());
						const text = `${s.embed ? '![[' : '[['}${unique ? n.name : n.rel}]]`;
						setBoth(null);
						el.focus();
						if (s.apply) s.apply(s.from - (s.embed ? 1 : 0), s.caret, text); // an embed's `!` is replaced too // the editor's own commit path: undo, dirty state and re-splitting stay its business
						else { el.setRangeText(text, s.from, s.caret, 'end'); el.dispatchEvent(new Event('input', { bubbles: true })); }
						wwGesture('autocomplete', { wiki: true, embed: s.embed, path: n.path, unique });
					};
					useEffect(() => {
					drWikiAc.current = { update, close: () => setBoth(null) };
					return () => { drWikiAc.current = null; };
				}, []);
					useEffect(() => {
					if (!st) return undefined;
					const onKey = (e) => {
						if (e.nativeEvent?.isComposing || e.isComposing || e.keyCode === 229) return undefined; // IME first
						const s = stRef.current;
						if (!s) return undefined;
						if (e.target !== s.el || !s.el.isConnected) { setBoth(null); return undefined; } // v1.0.104: a key pressed anywhere but the popup's own editor (the DSH composer, another field) is none of its business — and the popup goes with the focus
						if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
							e.preventDefault();
							e.stopPropagation();
							const step = e.key === 'ArrowDown' ? 1 : -1;
							setBoth({ ...s, index: (s.index + step + s.items.length) % s.items.length });
						} else if (e.key === 'Enter' || e.key === 'Tab') {
							e.preventDefault();
							e.stopPropagation();
							pick(s.index);
						} else if (e.key === 'Escape') {
							e.preventDefault();
							e.stopPropagation();
							setBoth(null);
						}
						return undefined;
					};
					document.addEventListener('keydown', onKey, true);
					const el = st.el; // v1.0.104: the focus moved elsewhere (a click into the chat composer): the popup goes with it
					const onBlur = () => setBoth(null);
					el?.addEventListener?.('blur', onBlur);
					return () => { document.removeEventListener('keydown', onKey, true); el?.removeEventListener?.('blur', onBlur); };
				}, [st !== null]);
					if (!st) return null;
					const viewH = typeof window !== 'undefined' ? window.innerHeight : 800;
					const viewW = typeof window !== 'undefined' ? window.innerWidth : 1200;
					const below = viewH - st.point.y;
					const up = below < 150 && st.point.y > below; // not enough room below: open upwards
					return h('div', { className: 'dr-wiki-ac', 'data-doc-reader-overlay': '1', 'data-doc-reader-wiki-ac': st.embed ? 'embed' : 'link', role: 'listbox', 'aria-label': t('panel.wikiAc'),
						style: { position: 'fixed', left: Math.max(8, Math.min(st.point.x, viewW - 320)), ...(up ? { bottom: viewH - st.point.y + 22 } : { top: st.point.y + 6 }), zIndex: 60 },
						onMouseDown: (e) => e.preventDefault() }, // the editor keeps the caret
					st.items.map((n, i) => h('div', { key: n.path, className: `dr-wiki-ac-item${i === st.index ? ' is-active' : ''}`, role: 'option', 'aria-selected': i === st.index, 'data-doc-reader-wiki-ac-item': n.rel,
						onMouseEnter: () => { if (stRef.current?.index !== i) setBoth({ ...stRef.current, index: i }); },
						onMouseDown: (e) => { e.preventDefault(); pick(i); } },
						h('span', { className: 'dr-wiki-ac-name' }, n.name),
						n.rel !== n.name ? h('span', { className: 'dr-wiki-ac-rel' }, n.rel.slice(0, n.rel.length - n.name.length).replace(/\/$/u, '')) : null)));
				}

				function EditControls({ t, editing, dirty, busy, onEnter, onExit, onSave }) {
			return h(React.Fragment, null,
				h(Btn, { title: editing ? t('panel.exitEdit') : t('panel.editDocument'), pressed: editing, onClick: editing ? onExit : onEnter, disabled: busy }, Glyph.pencil(), editing ? t('panel.exitEdit') : t('panel.editDocument')),
				editing && h(Btn, { title: t('panel.save'), onClick: onSave, disabled: busy || !dirty }, t('panel.save')));
		}

		// ---------- settings overlay ----------
		/** Floating selection action bar: quote / copy / search-in-doc / translate,
		 * shown as soon as text is selected (icon buttons + instant tooltips). */
				function SelectionBar({ at, t, onQuote, copyText, onCopy, onSearch, onTranslate, onAi, onFormat }) {
			const { hoverProps, hide: hideTip } = useTip('below'); // tooltip lives at document.body
			const grab = () => {
				const editable = activeEditableSelection();
				if (editable) return editable.text;
				try { return String(window.getSelection()?.toString() ?? ''); } catch { return ''; }
			};
			const btn = (key, glyph, label, run) => h('button', {
				type: 'button', 'aria-label': label, 'data-selbar-action': key,
				onMouseDown: (e) => { e.preventDefault(); }, // keep the selection alive
				onClick: () => { const text = grab(); hideTip(); if (text.trim()) run(text); },
				...hoverProps(label),
			}, glyph(13));
			// v1.0.90: format buttons (plain text — there is no glyph for these). The command runs in
			// the focused editor, which keeps the selection; offered while editing only.
			const fmtBtn = (kind, key, text) => (onFormat ? h('button', {
				type: 'button', 'aria-label': t(key) + (drKeyHint(kind) ? ' — ' + drKeyHint(kind) : ''), 'data-selbar-action': 'fmt-' + kind, className: 'dr-selbar-txt dr-selbar-' + kind,
				onMouseDown: (e) => { e.preventDefault(); }, // keep the selection alive
				onClick: () => { hideTip(); onFormat(kind); },
				...hoverProps(t(key) + (drKeyHint(kind) ? ' — ' + drKeyHint(kind) : '')),
			}, text) : null);
			return h('div', { className: 'dr-selbar', style: { left: at.x, top: at.y }, 'data-doc-reader-selbar': '1' },
				fmtBtn('bold', 'panel.fmtBold', 'B'),
				fmtBtn('italic', 'panel.fmtItalic', 'I'),
				fmtBtn('strike', 'panel.fmtStrike', 'S'),
				fmtBtn('code', 'panel.fmtCode', '</>'),
				fmtBtn('highlight', 'panel.fmtHighlight', '=='),
				fmtBtn('link', 'panel.fmtLink', '🔗'),
				btn('quote', Glyph.quote, t('panel.quoteToChat'), onQuote),
				// v2.0.2: the feedback follows the clipboard — it said "Copied" whatever writeText did
				btn('copy', Glyph.copy, t('panel.menuCopy'), (text) => { void copyText(text).then((ok) => { if (ok !== null) onCopy(ok); }); }), // v2.0.2 (third review): through the panel's token — a stale or late answer reports nothing
				btn('search', Glyph.search, t('panel.menuSearchInDoc'), onSearch),
				btn('translate', Glyph.translateG, t('panel.translate'), onTranslate),
				onAi ? btn('ai', Glyph.ai, t('panel.aiEdit'), onAi) : null);
		}

		/** v2.0.2: the copy button of a dialog. Its name turns "Copied" only once the text is on the clipboard,
		 * and a copy that failed says so instead — each for about 1.6 s, as the success label always did. `idle` is
		 * the button's own name. */
		function useCopyFeedback(t, idle) {
			const [state, setState] = useState(''); // '' | 'copied' | 'failed'
			const timer = useRef(null);
			// review (v2.0.2): only the copy started LAST shows — an earlier one that answers after it is dropped — and nothing
			// is written once the dialog has closed (its copy may still answer late)
			const seq = useRef(0);
			const mounted = useRef(true);
			useEffect(() => { mounted.current = true; return () => { mounted.current = false; clearTimeout(timer.current); }; }, []);
			const copy = (text) => {
				const id = ++seq.current;
				void copyToClipboard(text).then((ok) => {
					if (!mounted.current || id !== seq.current) return; // the dialog is gone, or a later copy has taken over
					clearTimeout(timer.current);
					setState(ok ? 'copied' : 'failed');
					timer.current = setTimeout(() => setState(''), 1600);
				});
			};
			return { label: state === 'copied' ? t('panel.copied') : idle, failure: state === 'failed' ? t('panel.copyFailed') : '', copy };
			}

			/** v2.0.2 (third review): a copy started from the panel itself — the toolbar's copy-path, the selection bar, the
			 * context menus — reports the way a dialog's button does: only the copy started LAST answers (an earlier one that
			 * lands after it is dropped), and nothing answers once the panel is gone. Resolves true / false for the copy that is
			 * still the current one, null for a stale or a late one. */
			function useLatestCopy() {
				const mounted = useRef(true);
				useEffect(() => { mounted.current = true; copyTicket.live += 1; copyTicket.mount += 1; return () => { mounted.current = false; copyTicket.live -= 1; }; }, []);
				return useCallback(async (text) => {
					const id = ++copyTicket.seq;
					const ok = await copyToClipboard(text);
					return mounted.current && id === copyTicket.seq ? ok : null;
				}, []);
			}

		/** Translation result dialog: plain translated text with copy. */
		function TranslateOverlay({ state, onClose, t, engineLabel, onRetry }) {
			const copy = useCopyFeedback(t, t('panel.translateCopy')); // v2.0.2: "Copied" only once the clipboard has the text
			useEffect(() => {
				const onKey = (e) => { if (e.key === 'Escape') onClose(); };
				window.addEventListener('keydown', onKey);
				return () => { window.removeEventListener('keydown', onKey); };
			}, [onClose]);
			return h('div', { 'data-doc-reader-overlay': '1', style: { position: 'fixed', inset: 0, background: 'rgba(0,0,0,.32)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 60 }, onClick: (e) => { if (e.target === e.currentTarget) onClose(); } },
				h('div', { style: { width: 'min(520px, 86vw)', maxHeight: '72vh', boxSizing: 'border-box', background: 'var(--dsw-alias-bg-layer-1)', border: '.5px solid var(--dsw-alias-border-l3)', borderRadius: '10px', padding: '16px', display: 'flex', flexDirection: 'column', gap: '12px', boxShadow: '0 12px 40px rgba(0,0,0,.3)' }, role: 'dialog', 'aria-label': t('panel.translateTitle') },
					h('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', fontSize: '13px', fontWeight: 600 } },
						`${t('panel.translateTitle')}${engineLabel ? ` · ${engineLabel}` : ''}`,
						h(Btn, { title: t('panel.close'), onClick: onClose }, t('panel.close'))),
					state.status === 'loading'
						? h('div', { className: 'dr-load' }, t('panel.translating'))
						: state.status === 'error'
							? h(React.Fragment, null,
								h('div', { className: 'dr-error', 'data-doc-reader-translate-error': '1' }, `${t('panel.translationFailed')}: ${state.error}`),
								h('div', { style: { display: 'flex', justifyContent: 'flex-end' } },
									h(Btn, { title: t('panel.retry'), 'data-doc-reader-translate-retry': '1', onClick: () => { onRetry?.(); } }, t('panel.retry'))))
							: h(React.Fragment, null,
							state.source ? h('div', { 'data-doc-reader-translate-source': '1', style: { flex: '0 0 auto', maxHeight: '34%', minHeight: 0, overflow: 'auto', whiteSpace: 'pre-wrap', fontSize: '12px', lineHeight: 1.6, color: 'var(--dsw-alias-label-secondary)', fontFamily: 'var(--dsw-font-mono, monospace)', borderBottom: '.5px solid var(--dsw-alias-border-l2)', paddingBottom: '8px' } }, state.source) : null,
								h('pre', { 'data-doc-reader-translate': '1', style: { margin: 0, flex: 1, minHeight: 0, overflow: 'auto', whiteSpace: 'pre-wrap', fontSize: '13px', lineHeight: 1.7, color: 'var(--dsw-alias-label-primary)', fontFamily: 'inherit' } }, state.text),
								h('div', { style: { display: 'flex', justifyContent: 'flex-end', alignItems: 'center', gap: '6px' } },
									copy.failure ? h('span', { className: 'dr-error', role: 'alert', 'data-doc-reader-translate-copy-failed': '1' }, copy.failure) : null,
									h(Btn, { title: t('panel.translateCopy'), 'data-doc-reader-translate-copy': '1', onClick: () => copy.copy(state.text ?? '') }, copy.label)))));
		}

		/** Inline AI edit (v1.0.75): instruction presets run by the Host through the
		 * configured DSH model. Preset keys are whitelisted on the Host; labels live
		 * in the panel locale. */
		const AI_MODES = ['rewrite', 'polish', 'expand', 'continue', 'summarize', 'custom'];
		let aiCatalogCache = { at: 0, promise: null }; // one shared /translate-models request at a time, refreshed every 10 minutes (models added in DSH show up without a page reload)
		const aiCatalog = () => {
			if (aiCatalogCache.promise && Date.now() - aiCatalogCache.at < 600_000) return aiCatalogCache.promise;
			const promise = fetch(`${ROUTE}/translate-models`)
				.then((r) => r.json())
				.then((c) => (Array.isArray(c?.providers) ? c.providers.filter((p) => p && typeof p.name === 'string' && Array.isArray(p.models)) : []))
				.catch(() => []);
			aiCatalogCache = { at: Date.now(), promise };
			return promise;
		};
		/** Inline AI edit dialog. A result can only edit the draft revision that
		 * supplied its selection. Expired results are kept for copying. */
		function AiEditOverlay({ job, settings, liveRef, pathRef, onModel, onClose, onApplied, t }) {
			const [mode, setMode] = useState('rewrite');
			const [instruction, setInstruction] = useState('');
			const [state, setState] = useState('idle'); // idle | loading | ready | error
			const [result, setResult] = useState('');
			const [error, setError] = useState('');
			const [stale, setStale] = useState(false);
			const copy = useCopyFeedback(t, t('panel.translateCopy')); // v2.0.2: "Copied" only once the clipboard has the text
			const [catalog, setCatalog] = useState([]);
			const requestRef = useRef(null);
			useEffect(() => () => { requestRef.current?.abort(); }, []);
			useEffect(() => {
				const onKey = (e) => { if (e.key === 'Escape') onClose(); };
				window.addEventListener('keydown', onKey);
				let alive = true;
				aiCatalog().then((list) => { if (alive) setCatalog(list); });
				return () => { alive = false; window.removeEventListener('keydown', onKey); };
			}, [onClose]);
			const currentEditor = () => {
				const editor = liveRef.current;
				if (!editor || editor.owner !== job.owner || pathRef.current !== job.path || editor.getDraftRevision() !== job.revision) return null;
				const { start, end } = job.selection;
				return editor.getText().slice(start, end) === job.text ? editor : null;
			};
			const canApply = !stale && !!currentEditor();
			const run = () => {
				if (requestRef.current) return;
				if (stale || !currentEditor()) { setStale(true); return; }
				const extra = instruction.trim();
				if (mode === 'custom' && !extra) { setState('error'); setError(t('panel.aiEmptyInstruction')); return; }
				const controller = new AbortController();
				requestRef.current = controller;
				setState('loading');
				setError('');
				const picked = typeof settings.aiModel === 'string' ? settings.aiModel.split('::') : [];
				fetch(AI_URL, {
					method: 'POST', headers: { 'content-type': 'application/json' }, signal: controller.signal,
					body: JSON.stringify({
						text: job.text, mode,
						...(extra ? { instruction: extra } : {}),
						...(job.title || job.before ? { context: { ...(job.title ? { title: job.title } : {}), ...(job.before ? { before: job.before } : {}) } } : {}),
						...(picked.length === 2 && picked[0] && picked[1] ? { provider: picked[0], model: picked[1] } : {}),
					}),
				})
					.then(async (res) => { const d = await res.json().catch(() => ({})); if (!res.ok) throw new Error(d.error || `${res.status}`); return d; })
					.then((d) => { if (controller.signal.aborted) return; setResult(String(d.text ?? '')); setState('ready'); })
					.catch((e) => { if (controller.signal.aborted) return; setError(e?.message ?? String(e)); setState('error'); })
					.finally(() => { if (requestRef.current === controller) requestRef.current = null; });
			};
			const apply = (how) => {
				if (state !== 'ready' || !result) return;
				// Recheck the live editor and the original non-empty range inside the click.
				// The insertion itself is zero-width and cannot validate an old selection.
				const editor = currentEditor();
				if (stale || !editor) { setStale(true); return; }
				const { start, end } = job.selection;
				const insert = how === 'insert';
				let text = drToLf(result);
				if (insert) {
					// keep Latin words apart ("word" + "next" would glue without a space)
					if (/[A-Za-z0-9]$/u.test(job.text) && /^[A-Za-z0-9]/u.test(text)) text = ` ${text}`;
				}
				if (!editor.replace(insert ? end : start, end, insert ? '' : job.text, text)) { setStale(true); return; }
				onApplied(how);
			};
			const options = catalog.flatMap((p) => p.models.map((m) => ({ value: `${p.name}::${m}`, label: `${p.name} / ${m}` })));
			const chosen = typeof settings.aiModel === 'string' ? settings.aiModel : '';
			if (chosen && !options.some((o) => o.value === chosen)) options.push({ value: chosen, label: chosen });
			return h('div', { 'data-doc-reader-overlay': '1', style: { position: 'fixed', inset: 0, background: 'rgba(0,0,0,.32)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 60 }, onClick: (e) => { if (e.target === e.currentTarget) onClose(); } },
				h('div', { style: { width: 'min(560px, 88vw)', maxHeight: '80vh', boxSizing: 'border-box', background: 'var(--dsw-alias-bg-layer-1)', border: '.5px solid var(--dsw-alias-border-l3)', borderRadius: '10px', padding: '16px', display: 'flex', flexDirection: 'column', gap: '10px', boxShadow: '0 12px 40px rgba(0,0,0,.3)' }, role: 'dialog', 'aria-label': t('panel.aiTitle'), 'data-doc-reader-ai': '1' },
					h('div', { style: { display: 'flex', alignItems: 'center', gap: '8px', fontSize: '13px', fontWeight: 600 } },
						h('span', { style: { flex: 1, minWidth: 0 } }, t('panel.aiTitle')),
						h('select', { 'data-doc-reader-ai-model': '1', 'aria-label': t('panel.aiModel'), value: chosen, onChange: (e) => onModel(e.target.value), style: { fontSize: '12px', fontWeight: 400, height: '26px', maxWidth: '220px', color: 'var(--dsw-alias-label-primary)', background: 'var(--dsw-alias-bg-layer-1)', border: '.5px solid var(--dsw-alias-border-l2)', borderRadius: '6px' } },
							h('option', { value: '' }, t('panel.aiModelDefault')),
							options.map((o) => h('option', { key: o.value, value: o.value }, o.label))),
						h(Btn, { title: t('panel.close'), onClick: onClose }, t('panel.close'))),
					h('div', { 'data-doc-reader-ai-source': '1', style: { flex: '0 0 auto', maxHeight: '22vh', overflow: 'auto', whiteSpace: 'pre-wrap', fontSize: '12px', lineHeight: 1.6, color: 'var(--dsw-alias-label-secondary)', fontFamily: 'var(--dsw-font-mono, monospace)', borderBottom: '.5px solid var(--dsw-alias-border-l2)', paddingBottom: '8px' } }, job.text),
					h('div', { style: { display: 'flex', flexWrap: 'wrap', gap: '6px' }, role: 'group', 'aria-label': t('panel.aiMode') },
						AI_MODES.map((m) => h(Btn, { key: m, title: t(`panel.aiMode_${m}`), pressed: mode === m, 'data-doc-reader-ai-mode': m, onClick: () => { setMode(m); setState((s) => (s === 'error' ? 'idle' : s)); } }, t(`panel.aiMode_${m}`)))),
					mode === 'custom' ? h('textarea', { 'data-doc-reader-ai-instruction': '1', value: instruction, rows: 2, placeholder: t('panel.aiInstructionPlaceholder'), spellCheck: false,
						onChange: (e) => setInstruction(e.target.value),
						onKeyDown: (e) => { if (e.key === 'Enter' && !e.isComposing && e.keyCode !== 229) { e.preventDefault(); run(); } },
						style: { fontSize: '13px', lineHeight: 1.6, padding: '6px 8px', resize: 'vertical', boxSizing: 'border-box', color: 'var(--dsw-alias-label-primary)', background: 'var(--dsw-alias-bg-layer-1)', border: '.5px solid var(--dsw-alias-border-l2)', borderRadius: '6px', fontFamily: 'inherit' } }) : null,
					h('div', { style: { display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' } },
						h(Btn, { title: t('panel.aiRun'), disabled: state === 'loading' || !canApply, 'data-doc-reader-ai-run': '1', onClick: run }, state === 'loading' ? t('panel.aiRunning') : t('panel.aiRun')),
						state === 'error' ? h('span', { className: 'dr-error', role: 'alert', 'data-doc-reader-ai-error': '1' }, `${t('panel.aiFailed')}: ${error}`) : null,
						!canApply ? h('span', { className: 'dr-error', role: 'alert', 'data-doc-reader-ai-stale': '1' }, t('panel.aiStale')) : null),
					h('pre', { 'data-doc-reader-ai-result': '1', style: { margin: 0, flex: 1, minHeight: 0, overflow: 'auto', whiteSpace: 'pre-wrap', fontSize: '13px', lineHeight: 1.7, color: 'var(--dsw-alias-label-primary)', fontFamily: 'inherit' } }, state === 'loading' ? t('panel.aiRunning') : result),
					state === 'ready' ? h('div', { style: { display: 'flex', justifyContent: 'flex-end', gap: '6px' } },
						canApply ? h(Btn, { title: t('panel.aiReplace'), 'data-doc-reader-ai-replace': '1', onClick: () => apply('replace') }, t('panel.aiReplace')) : null,
						canApply ? h(Btn, { title: t('panel.aiInsert'), 'data-doc-reader-ai-insert': '1', onClick: () => apply('insert') }, t('panel.aiInsert')) : null,
						copy.failure ? h('span', { className: 'dr-error', role: 'alert', 'data-doc-reader-ai-copy-failed': '1' }, copy.failure) : null,
						h(Btn, { title: t('panel.translateCopy'), 'data-doc-reader-ai-copy': '1', onClick: () => copy.copy(result) }, copy.label)) : null));
		}
		/** v1.0.83: the reader's settings controls — ONE form for the panel's ⚙ overlay
		 * and for the standard settings page (ReaderSettingsSection). The form edits
		 * two values it does not own and commits nothing itself: `draft` (the client
		 * settings kept in localStorage) through `setDraft`, and the text of the
		 * notes-folder field through `setDirDraft`. WHEN they take effect is the
		 * owner's decision — the overlay on Save, the settings page as each control
		 * changes (`immediate`: the folder is handed to `onNotesDir(dir)` as soon as
		 * its field is left or a folder is picked, the call the overlay makes on
		 * Save). The two Host switches (may the assistant write notes, how often to
		 * confirm) are read from and posted to /config right here, at once, as
		 * they always were. */
		/** v1.0.109: one rebindable key — a button that shows the binding, listens for the next combination when pressed
		 * (Esc cancels, Backspace restores the default), and refuses what cannot work: a key without ⌘ / ⌃ (it would be
		 * swallowed while typing), DSH's own shortcuts, a key another of the five holds. */
		function EditKeyCapture({ spec, defaultSpec, taken, t, onChange, ...rest }) {
			const [listen, setListen] = useState(false);
			const [err, setErr] = useState('');
			useEffect(() => {
				if (!listen) return undefined;
				const onKey = (e) => {
					e.preventDefault();
					e.stopPropagation();
					if (e.key === 'Escape') { setListen(false); return; }
					if (e.key === 'Backspace' || e.key === 'Delete') { onChange(defaultSpec); setErr(''); setListen(false); return; }
					const got = drKeyFromEvent(e);
					if (!got) { setErr(t('panel.editKeyNeedModifier')); return; }
					if (DR_KEY_RESERVED.includes(got)) { setErr(t('panel.editKeyReserved').replace('{key}', drKeyGlyph(got))); return; }
					if (taken && taken(got)) { setErr(t('panel.editKeyTaken').replace('{key}', drKeyGlyph(got))); return; }
					onChange(got);
					setErr('');
					setListen(false);
				};
				document.addEventListener('keydown', onKey, true);
				return () => document.removeEventListener('keydown', onKey, true);
			}, [listen]);
			const btn = { width: '100%', height: '26px', padding: '0 8px', boxSizing: 'border-box', fontSize: '12px', fontFamily: 'var(--dsw-font-mono, monospace)', color: 'var(--dsw-alias-label-primary)', background: 'var(--dsw-alias-bg-layer-2)', border: '.5px solid var(--dsw-alias-border-l2)', borderRadius: '6px', cursor: 'pointer', fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }; // v1.0.113: the same border, radius, typeface and width as the text fields beside it (a reader's request)
			return h('span', { style: { display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: '2px', minWidth: 0 } },
				h('button', { type: 'button', ...rest, style: btn, 'data-doc-reader-edit-key-listening': listen ? '1' : undefined, title: listen ? t('panel.editKeyListen') : t('panel.editKeyReset'),
					onClick: () => { setErr(''); setListen((v) => !v); }, onBlur: () => setListen(false) },
					listen ? t('panel.editKeyListenShort') : `${drKeyGlyph(spec)}${spec !== defaultSpec ? ' ✱' : ''}`),
				listen ? h('span', { 'data-doc-reader-edit-key-hint': '1', style: { fontSize: '11px', lineHeight: 1.4, color: 'var(--dsw-alias-label-tertiary)', textAlign: 'right', whiteSpace: 'normal', overflowWrap: 'anywhere' } }, t('panel.editKeyListenHint')) : null, // what Esc and Backspace do, under the field
				err ? h('span', { role: 'alert', 'data-doc-reader-edit-key-error': '1', style: { fontSize: '11px', lineHeight: 1.4, color: 'var(--dsw-alias-state-error-primary)', textAlign: 'right', whiteSpace: 'normal', overflowWrap: 'anywhere' } }, err) : null);
		}
		// ---------- the settings form's groups, anchors and number fields (v1.0.121) ----------
		/** The five groups of the settings form, top to bottom — the order a reader asked for. The form and
		 * the anchors bar both read this one list, so they cannot disagree. */
		const SETTINGS_GROUPS = ['notes', 'editing', 'reading', 'ai', 'language'];
		const SETTINGS_GROUP_LABEL = { notes: 'panel.groupNotes', editing: 'panel.groupEditing', reading: 'panel.groupReading', ai: 'panel.groupAi', language: 'panel.groupLanguage' };
		/** A jump lands a group's head this far under the anchors bar; the marker counts a head as reached
		 * from one pixel less (the landing spot itself must read as "reached", not as "not yet"). */
		const ANCHOR_GAP = 12;

		/** v1.0.121: a number field one can TYPE into. The value used to be clamped on every keystroke, and a
		 * controlled input then rewrote what was typed: in the font size (10–28) a "1" turned into "10" at
		 * once and the next digit made "108" → 28 — no two-digit value could be entered from the keyboard.
		 * The field keeps the text as typed. A value inside the range is handed on the moment it is typed
		 * (the reader follows along); anything else is settled when the field is left or Enter is pressed —
		 * clamped into the range, or back to the current value when the text is not a number. */
		function NumberField({ value, min, max, integer = true, onCommit, ...rest }) {
			const [text, setText] = useState(String(value));
			const editingRef = useRef(false); // from the first keystroke until the field is left: the text is the user's, not a formatting of the value
			useEffect(() => { if (!editingRef.current) setText(String(value)); }, [value]);
			const inRange = (raw) => {
				const n = Number(raw);
				return raw.trim() !== '' && Number.isFinite(n) && n >= min && n <= max ? (integer ? Math.round(n) : n) : null;
			};
			const settle = () => {
				const n = Number(text);
				const next = text.trim() !== '' && Number.isFinite(n) ? clamp(integer ? Math.round(n) : n, min, max) : value;
				editingRef.current = false;
				onCommit(next);
				setText(String(next));
			};
			const bad = text.trim() !== '' && inRange(text) === null; // typed, but no value the setting takes: shown in the error color until the field is left
			return h('input', { ...rest, type: 'number', min, max, value: text, 'aria-invalid': bad ? 'true' : undefined,
				style: bad && rest.style ? { ...rest.style, color: 'var(--dsw-alias-state-error-primary)' } : rest.style, // v1.0.121 (review): the field says so at once — the value is settled when the field is left
				onChange: (e) => { editingRef.current = true; setText(e.target.value); const v = inRange(e.target.value); if (v !== null) onCommit(v); },
				onBlur: settle,
				onKeyDown: (e) => { if (e.key === 'Enter' && !e.isComposing && e.keyCode !== 229) { e.preventDefault(); e.currentTarget.blur(); } } }); // Enter settles the field
		}

		/** v1.0.121: the nearest ancestor that scrolls vertically and is longer than its window — the settings
		 * page sits in the settings dialog's content column, the ⚙ overlay's form in its own scroll region.
		 * null when nothing there scrolls. */
		function drScrollParent(el) {
			for (let n = el?.parentElement; n; n = n.parentElement) {
				if (n.scrollHeight <= n.clientHeight + 1) continue;
				const oy = getComputedStyle(n).overflowY;
				if (oy === 'auto' || oy === 'scroll') return n;
			}
			return null;
		}

		/** v1.0.121: where the reader is in the settings form, and how to send them to a group — the state
		 * behind the anchors bar. `rootRef` holds the form's group heads. `sticky` says whether the bar
		 * stays on top while the form scrolls (the settings page) or stands still above the scrolling form
		 * (the ⚙ overlay).
		 *
		 * The marker follows the scroll: the group in view is the last one whose head has passed the bar's
		 * lower edge (the top of the overlay's scroll region). At the very end of the scroll it is the last
		 * group, which may be too short to ever reach that line. A click is different — the marker stays on
		 * the group that was clicked until the jump's smooth scroll has ended AND the reader scrolls again:
		 * the second-to-last group cannot reach the line either (the page runs out), and a marker that
		 * slid on to a neighbouring group right after the click would read as a wrong click. Nor does one wheel
		 * notch right after it: the marker holds while the reader stays within 80 px of where the jump landed. */
		function useGroupAnchors(rootRef, sticky) {
			const barRef = useRef(null);
			const [active, setActive] = useState(SETTINGS_GROUPS[0]);
			const phaseRef = useRef('idle'); // idle | jumping | settled
			const settleRef = useRef(null);
			const holdRef = useRef(null); // { head, top }: where the last jump came to rest — the marker stays there through small scrolls
			/** the jump has come to rest once its scrolling has been quiet for a moment (or at once, when it had nothing to scroll) */
			const arm = useCallback(() => {
				clearTimeout(settleRef.current);
				settleRef.current = setTimeout(() => {
					phaseRef.current = 'settled';
					if (holdRef.current) holdRef.current.top = drScrollParent(holdRef.current.head)?.scrollTop ?? null;
				}, 160);
			}, []);
			const update = useCallback(() => {
				const root = rootRef.current;
				const heads = root ? [...root.querySelectorAll('[data-doc-reader-settings-group]')].filter((el) => !el.hidden) : []; // v1.0.122: a search may leave groups out of the form
				if (!heads.length) return;
				const scroller = drScrollParent(heads[0]); // from a head, not from the root: the ⚙ overlay's scroll region is a child of its card
				const base = sticky ? barRef.current?.getBoundingClientRect().bottom : scroller ? scroller.getBoundingClientRect().top : NaN;
				const line = base + ANCHOR_GAP + 1; // a head above this line of the viewport has been scrolled past
				let at = 0;
				if (Number.isFinite(line)) while (at + 1 < heads.length && heads[at + 1].getBoundingClientRect().top <= line) at += 1;
				if (scroller && scroller.scrollTop > 0 && scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - 2) at = heads.length - 1; // the end of the scroll
				const key = heads[at].getAttribute('data-doc-reader-settings-group');
				setActive((prev) => (prev === key ? prev : key));
			}, [rootRef, sticky]);
			const onScroll = useCallback(() => {
				if (phaseRef.current === 'jumping') { arm(); return; } // still travelling
				if (phaseRef.current === 'settled') phaseRef.current = 'idle'; // this scroll is the reader's own
				if (holdRef.current) { // near the place the jump landed the marker stays: one wheel notch must not undo the click
					const hold = holdRef.current;
					const scroller = drScrollParent(hold.head);
					if (scroller && hold.top !== null && Math.abs(scroller.scrollTop - hold.top) <= 80) return;
					holdRef.current = null;
				}
				update();
			}, [update]);
			useEffect(() => {
				update();
				document.addEventListener('scroll', onScroll, true); // scroll events do not bubble — captured, they arrive from whichever ancestor scrolls
				window.addEventListener('resize', onScroll);
				// the form changes height without any scroll (a field appears, the language changes) and the dialog may still be
				// opening when the page mounts: both move the heads, so the marker is read again
				const later = setTimeout(() => { if (phaseRef.current === 'idle') update(); }, 350); // not over a click that came first
				let observer;
				if (typeof ResizeObserver === 'function' && rootRef.current) {
					observer = new ResizeObserver(() => { if (phaseRef.current === 'idle') update(); });
					observer.observe(rootRef.current);
				}
				return () => { document.removeEventListener('scroll', onScroll, true); window.removeEventListener('resize', onScroll); clearTimeout(settleRef.current); clearTimeout(later); observer?.disconnect(); };
			}, [onScroll, update]);
			const jump = useCallback((key) => {
				const head = rootRef.current?.querySelector(`[data-doc-reader-settings-group="${key}"]`);
				if (!head) return;
				head.style.scrollMarginTop = `${(sticky ? Math.ceil(barRef.current?.getBoundingClientRect().height ?? 0) : 0) + ANCHOR_GAP}px`; // the head lands under the bar
				phaseRef.current = 'jumping';
				holdRef.current = { head, top: null };
				setActive(key);
				let reduced = false;
				try { reduced = !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches; } catch { /* no matchMedia */ }
				head.scrollIntoView({ block: 'start', behavior: reduced ? 'auto' : 'smooth' });
				arm();
			}, [rootRef, sticky, arm]);
			return { barRef, active, jump };
		}

		/** v1.0.121: the group anchors — one button per group of the settings form, the group in view marked. */
		function SettingsAnchors({ barRef, active, jump, sticky, t, groups = SETTINGS_GROUPS }) {
			if (!groups.length) return null; // v1.0.122: nothing to navigate to (a search that matches no setting)
			const marked = groups.includes(active) ? active : groups[0]; // v1.0.122: the group in view, or the first one the search left
			return h('nav', { ref: barRef, className: sticky ? 'dr-anchors dr-anchors-sticky' : 'dr-anchors', 'data-doc-reader-settings-anchors': sticky ? 'sticky' : 'static', 'aria-label': t('panel.settingsGroups') },
				groups.map((key) => {
					const label = t(SETTINGS_GROUP_LABEL[key]);
					return h('button', { key, type: 'button', className: 'dr-anchor', 'data-doc-reader-anchor': key, 'data-label': label, // the label twice: seen, and bold and unseen (the stylesheet's ::after reads it) — so bold costs no width
						'aria-current': marked === key ? 'true' : undefined, onClick: () => jump(key) }, h('span', null, label));
				}));
		}

		/** v1.0.121: the margins a side spacing really gives — the stylesheet's own arithmetic: the spacing never
		 * takes more than leaves a 240 px text column, and with the readable line length on the centered column
		 * leaves at least as much room on either side. `width` is the scroll area's, `column` the readable column's
		 * own width at the document's font size. The mirror of the stylesheet's --dr-gap and the readable column's
		 * width (the rule on .dr-md): the two are changed together. */
		function drSideMargins({ width, readable, column, pad }) {
			const g = Math.max(SIDE_MIN, Math.min(drSidePad(pad), (width - 240) / 2));
			return readable && column > 0 ? Math.max(g, (width - Math.min(column, width - 2 * g)) / 2) : g;
		}

		/** v1.0.121 (review): the hint under the side spacing. The setting is a LEAST — with the readable line length
		 * on, a 998 px panel keeps 174 px on either side whatever value from 20 to 174 is typed — so the field alone
		 * cannot say what the reader gets. While a text view of the reader is in the page (behind the ⚙ overlay or
		 * the settings dialog) the hint names the margins as they would be for the value in the field. */
		function SideSpacingHint({ value, readable, style, t }) {
			const [now, setNow] = useState(null); // px on either side, or null when there is nothing to measure
			useEffect(() => {
				const measure = () => setNow(() => {
					try {
						const main = document.querySelector('.dr-panel:not(.dr-righttab) .dr-stage[style*="--dr-pad"]'); // the reader's own text stage
						for (const stage of [main, document.querySelector('.dr-panel.dr-righttab .dr-stage[style*="--dr-pad"]')]) {
							const scroll = stage?.querySelector('.dr-scroll');
							const art = stage?.querySelector('article.dr-md');
							if (!scroll || !(art || stage.querySelector('.dr-text, .dr-editor'))) continue;
							const width = scroll.clientWidth;
							if (!width) continue;
							const em = art ? parseFloat(getComputedStyle(art).fontSize) || 15 : 15;
							return Math.round(drSideMargins({ width, readable: !!art && readable !== false, column: 46 * em - 40, pad: value }));
						}
					} catch { /* nothing laid out to read: the hint stays general */ }
					return null;
				});
				measure();
				window.addEventListener('resize', measure);
				return () => window.removeEventListener('resize', measure);
			}, [value, readable]);
			return h('div', { style, 'data-doc-reader-hint': '1' }, h('span', { style: { fontSize: '11px', color: 'var(--dsw-alias-label-tertiary)' } },
				t('panel.setSideSpacingHint'), now ? ` ${t('panel.sideSpacingNow').replace('{n}', String(now))}` : ''));
		}

		/** v1.0.121: the status bar's count of the draft — "6 字 · 11 字符", or the words alone when the
		 * setting hides the characters. */
		function drWordCountText(count, settings, t) {
			if (settings?.showChars === false) return t('panel.wordCountWords').replace('{words}', count.words);
			return t('panel.wordCount').replace('{words}', count.words).replace('{chars}', count.chars);
		}

		/** v1.0.122 (a reader's request): the settings page's search. `query` filters the form to the settings whose row — or whose group title — contains every word of it; the other rows are hidden. The rows are read from the form as it stands (their text: label, options, hints), so nothing has to be indexed twice. `onFilter` hears what a query leaves in view: { query, counts: { group: n }, total }, or null for no query. */
		function SettingsForm({ draft, setDraft, dirDraft, setDirDraft, notesDir = '', onNotesDir, immediate = false, hostApi = null, t, query = '', onFilter = null }) {
			const [showPicker, setShowPicker] = useState(false);
			const formRef = useRef(null);
			const filteredRef = useRef(false); // rows are hidden right now
			const [hitName] = useState(() => `dr-settings-hit-${drSettingsHitSeq += 1}`); // v1.0.124: this form's own highlight name
			const hitRegistry = () => { try { return globalThis.CSS?.highlights ?? null; } catch { return null; } }; // globalThis: `CSS` alone is this module's stylesheet string
			useEffect(() => { addSettingsHit(hitName); return () => removeSettingsHit(hitName); }, [hitName]); // mounted: the name is painted; unmounted: its marks and its rule go
			const clearHits = () => { try { hitRegistry()?.delete(hitName); } catch { /* a browser without the API */ } }; // this form's marks go (its name is its own)
			const reportedRef = useRef(''); // the last answer handed to onFilter, as text — the same answer is not handed twice (it would re-render the page, and the form, without end)
			useLayoutEffect(() => {
				const root = formRef.current;
				if (!root) return;
				const terms = [...new Set(String(query ?? '').trim().toLowerCase().split(/\s+/u).filter(Boolean))]; // a word typed twice is one word (one mark, not two)
				if (!terms.length && !filteredRef.current) { clearHits(); return; } // nothing asked and nothing hidden: the form is left alone
				const hit = (text) => terms.every((term) => text.toLowerCase().includes(term));
				// Rows are hidden with the `hidden` attribute (the stylesheet turns it into display: none) — never through style.display,
				// which React owns on these elements: writing '' there used to delete the rows' own display: grid, and the group titles' rule.
				const items = [...root.children].filter((el) => el.getAttribute('role') !== 'dialog' && !el.hasAttribute('data-doc-reader-overlay')); // not a floating layer the form mounts last (the folder picker: its root carries data-doc-reader-overlay, the role sits one level in) — it is no row
				const groupOf = (el) => el.getAttribute('data-doc-reader-settings-group');
				const isHint = (el) => el.hasAttribute('data-doc-reader-hint');
				const keep = []; // a row stays in view…; a hint line carries the word it was kept for
				const owner = []; // a hint line's row
				const counts = {};
				let groupHit = false;
				let lastRow = -1;
				items.forEach((el, i) => {
					if (groupOf(el)) { groupHit = terms.length > 0 && hit(el.textContent); lastRow = -1; return; } // a group's title among the words shows the whole group
					if (isHint(el)) { owner[i] = lastRow; keep[i] = terms.length > 0 && hit(el.textContent); return; } // … and so does a word that is only in a hint line
					lastRow = i;
					keep[i] = terms.length === 0 || groupHit || hit(el.textContent);
				});
				items.forEach((el, i) => { if (isHint(el) && keep[i] && owner[i] >= 0) keep[owner[i]] = true; }); // that hint's row comes with it
				let group = null;
				let total = 0;
				items.forEach((el, i) => { // the rows and their hint lines
					if (groupOf(el)) { group = groupOf(el); counts[group] = 0; return; }
					const show = isHint(el) ? (owner[i] >= 0 ? keep[owner[i]] === true : false) : keep[i] === true;
					el.hidden = !show;
					if (show && !isHint(el)) { total += 1; counts[group] = (counts[group] ?? 0) + 1; }
				});
				let first = true;
				for (const el of items) { // a group with nothing in view keeps no title; the first one in view opens the form, so it gets no rule above it
					const key = groupOf(el);
					if (!key) continue;
					const show = terms.length === 0 || counts[key] > 0;
					el.hidden = !show;
					el.toggleAttribute('data-dr-opens', show && first && key !== SETTINGS_GROUPS[0]);
					if (show) first = false;
				}
				filteredRef.current = terms.length > 0;
				const answer = terms.length ? JSON.stringify({ query: terms.join(' '), counts, total }) : '';
				if (answer !== reportedRef.current) { reportedRef.current = answer; onFilter?.(terms.length ? JSON.parse(answer) : null); }
				// v1.0.124 (a reader's screenshot): the words that kept a row in view are marked where they occur in the rows in view —
				// ranges over their text nodes, drawn by `::highlight(dr-settings-hit-N)` (CSS Custom Highlight API; N is this form's own number). Nothing in the DOM
				// changes: React keeps every node. A browser without the API shows the rows unmarked.
				try { // the marks are a nicety: nothing in here may take the reader down (the error boundary catches a throw in an effect)
					if (terms.length && typeof globalThis.Highlight === 'function' && hitRegistry()) {
						const ranges = [];
						const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
						for (let node = walker.nextNode(); node && ranges.length < 4000; node = walker.nextNode()) {
							const parent = node.parentElement;
							const layer = parent?.closest('[role="dialog"], [data-doc-reader-overlay]'); // a floating layer the form mounts itself (the folder picker) is skipped; the ⚙ card is a marked dialog ABOVE the form — its rows are the ones in view
							if (!parent || parent.closest('[hidden], script, style, option') || (layer && root.contains(layer))) continue; // only the rows in view; a <select>'s option text is the browser's own to draw — a ::highlight does not paint there
							const text = node.nodeValue ?? '';
							for (const term of terms) {
								let m;
								const re = new RegExp(drReEscape(term), 'giu');
								while ((m = re.exec(text)) && ranges.length < 4000) {
									const rg = new Range(); // not the 4-argument constructor: Chromium ignores its arguments (the range stayed collapsed at the document's start)
									rg.setStart(node, m.index); rg.setEnd(node, m.index + m[0].length);
									ranges.push(rg);
								}
							}
						}
						if (ranges.length) hitRegistry().set(hitName, new globalThis.Highlight(...ranges));
					}
				} catch { /* a browser that has the API but refuses the ranges: unmarked rows, nothing else */ }
				return clearHits; // the next pass, or the form's unmount, clears the marks
			});
			const [hostCfg, setHostCfg] = useState(null); // Host-side switches, the same source the plugin-manager row edits
			// v1.0.89: the Google-compatible endpoint is Host config, validated there (https, no IP
			// literal, every resolved address public). A value an older build kept in the client
			// settings is carried over once; a refused one stays in the field for the user to fix.
			const [endpointText, setEndpointText] = useState('');
			const endpointLoadedRef = useRef(false);
			const endpointCommittedRef = useRef(null); // what was last handed to the Host; its normalized answer re-syncs the field
			useEffect(() => {
				let alive = true;
				const boot = async () => {
					// a parked endpoint goes to the Host first (nothing is sent when there is none), so
					// the config read below already shows the outcome
					const outcome = await handOverLegacyEndpoint();
					if (!alive) return;
					if (outcome && outcome.ok === false) {
						endpointLoadedRef.current = true; // what follows must not overwrite the refused value
						setEndpointText(outcome.value);
						setHostError(outcome.reason === 'unreachable' || outcome.reason === 'network' ? t('panel.saveFailed') : `${t('panel.saveFailed')}: ${outcome.reason}`);
					}
					const cfg = await fetch(CONFIG_URL).then((r) => r.json()).catch(() => null);
					if (alive && cfg && typeof cfg === 'object') setHostCfg(cfg);
				};
				void boot();
				return () => { alive = false; };
			}, []);
			useEffect(() => {
				if (!hostCfg) return; // nothing fetched yet: this run must not count as "loaded"
				const stored = hostCfg.translateGoogleEndpoint ?? '';
				if (!endpointLoadedRef.current) { endpointLoadedRef.current = true; setEndpointText(stored); return; }
				// only our own successful save re-syncs the field — a refused one leaves the typed text in place
				if (endpointCommittedRef.current !== null && stored === endpointCommittedRef.current) { endpointCommittedRef.current = null; setEndpointText(stored); }
			}, [hostCfg?.translateGoogleEndpoint]);
			const [hostError, setHostError] = useState('');
			// A switch whose save failed must not stay flipped on screen: the user would
			// believe the assistant may write notes while the tool is not even registered.
			/** POST one Host-side field; resolves the Host's config object when it took the
			 * value (so a normalized one can be shown), else false. A refusal shows the Host's
			 * reason (v1.0.89: for the translation endpoint it names what is wrong with the value), anything else the plain "save failed". */
			const postHost = async (key, value) => {
				setHostError('');
				try {
					const res = await fetch(CONFIG_URL, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ [key]: value }) });
					const next = res.ok ? await res.json().catch(() => null) : null;
					if (next && typeof next === 'object') { setHostCfg(next); return next; }
					const detail = res.ok ? {} : await res.json().catch(() => ({}));
					setHostError(typeof detail?.error === 'string' && detail.error ? `${t('panel.saveFailed')}: ${detail.error}` : t('panel.saveFailed'));
				} catch { /* network: the Host keeps its previous value */ setHostError(t('panel.saveFailed')); }
				void fetch(CONFIG_URL).then((r) => r.json()).then((c) => { if (c && typeof c === 'object') setHostCfg(c); }).catch(() => {});
				return false;
			};
			// In the ⚙ overlay the form is a DRAFT: the two security switches wait for
			// Save like every other control, so Cancel really cancels (review finding).
			// The standard settings page passes immediate=true and posts at once.
			const hostPendingRef = useRef({});
			const saveHost = (key, value) => {
				setHostCfg((c) => ({ ...c, [key]: value })); // optimistic; the Host answer wins when it arrives
				if (immediate) { void postHost(key, value); return; }
				hostPendingRef.current[key] = value;
			};
			// v1.0.89: the translation endpoint is typed and committed when the field is left (or on
			// Enter) — at once on the settings page, with Save in the ⚙ overlay (the same two roads
			// as the security switches)
			const commitEndpoint = (value) => {
				const next = String(value ?? '').trim();
				if (next === (hostCfg?.translateGoogleEndpoint ?? '')) return;
				if (!immediate) { endpointCommittedRef.current = next; saveHost('translateGoogleEndpoint', next); return; } // the ⚙ overlay: posted with Save
				setHostCfg((c) => ({ ...c, translateGoogleEndpoint: next })); // optimistic, like saveHost
				void postHost('translateGoogleEndpoint', next).then((answer) => { if (answer) setEndpointText(String(answer.translateGoogleEndpoint ?? '')); }); // what the Host kept (normalized)
			};
			useEffect(() => {
				if (!hostApi) return undefined;
				hostApi.current = { flush: async () => {
					const pending = hostPendingRef.current;
					hostPendingRef.current = {};
					const failed = []; // { key, value } the Host did not take (v1.0.89: Save then stays open)
					for (const [key, value] of Object.entries(pending)) { if (!(await postHost(key, value))) failed.push({ key, value }); }
					return { failed };
				} };
				return () => { hostApi.current = null; };
			}, [hostApi]);
			const [dshCatalog, setDshCatalog] = useState(null); // { providers: [{ name, models }] }
			useEffect(() => {
				if (draft.translateEngine !== 'dsh' || dshCatalog) return undefined;
				let alive = true;
				fetch(`${ROUTE}/translate-models`).then((r) => r.json()).then((c) => { if (alive && c && Array.isArray(c.providers)) setDshCatalog(c); }).catch(() => {});
				return () => { alive = false; };
			}, [draft.translateEngine, dshCatalog]);
			// v1.0.83: an owner that applies changes at once (the settings page) hands the folder
			// over as soon as its field is left or a folder is picked; the overlay keeps the
			// text in `dirDraft` and makes the same call itself on Save
			const applyDir = (value) => { const next = String(value ?? '').trim(); if (immediate && next !== notesDir) onNotesDir?.(next); }; // '' restores the default
			const pickDir = (dir) => { setDirDraft(dir); applyDir(dir); };
			const formStyle = { display: 'flex', flexDirection: 'column', gap: '14px' };
			const rowStyle = { display: 'grid', gridTemplateColumns: '1fr auto', alignItems: 'center', gap: '10px', fontSize: '12.5px', color: 'var(--dsw-alias-label-primary)' };
			const numStyle = { width: '76px', height: '26px', boxSizing: 'border-box', padding: '0 8px', fontSize: '12px', font: '12px inherit', color: 'var(--dsw-alias-label-primary)', background: 'var(--dsw-alias-bg-layer-2)', border: '.5px solid var(--dsw-alias-border-l2)', borderRadius: '6px', outline: 'none', textAlign: 'right' };
			const checkStyle = { width: '15px', height: '15px', margin: 0, accentColor: 'var(--dsw-alias-label-primary)' };
			// v1.0.121: a group's title row. The first group has no rule above it — the form's top edge is that rule
			const groupHead = (key, first) => h('div', { 'data-doc-reader-settings-group': key, style: first
				? { marginTop: 0, paddingTop: 0, borderTop: 'none', fontSize: '12.5px', fontWeight: 600, color: 'var(--dsw-alias-label-primary)' }
				: { marginTop: '6px', paddingTop: '12px', borderTop: '1px solid var(--dsw-alias-border-l1, #e3e3e3)', fontSize: '12.5px', fontWeight: 600, color: 'var(--dsw-alias-label-primary)' } }, t(SETTINGS_GROUP_LABEL[key]));
			return h('div', { className: 'dr-settings-form', style: formStyle, 'data-doc-reader-settings-form': '1', ref: formRef }, // v1.0.121: the groups in the order of SETTINGS_GROUPS — notes, editing, reading, AI, language & translation (the anchors bar names them in this order)
				groupHead('notes', true),
					h('div', { style: rowStyle }, h('span', null, t('panel.setDailyDir')), // v1.0.96
						h('input', { type: 'text', 'data-doc-reader-daily-dir': '1', value: draft.dailyDir ?? '', placeholder: t('panel.dailyDirPlaceholder'), spellCheck: false,
						onChange: (e) => setDraft({ ...draft, dailyDir: e.target.value }),
						style: { width: '220px', height: '26px', boxSizing: 'border-box', fontSize: '12px', fontFamily: 'var(--dsw-font-mono, monospace)', color: 'var(--dsw-alias-label-primary)', background: 'var(--dsw-alias-bg-layer-2)', border: '.5px solid var(--dsw-alias-border-l2)', borderRadius: '6px', padding: '0 8px' } })),
					...[ // v1.0.97: templates — a folder of the notes library, and the file today's note starts from
						['panel.setTemplateDir', 'templateDir', 'template-dir', 'panel.templateDirPlaceholder'],
						['panel.setDailyTemplate', 'dailyTemplate', 'daily-template', 'panel.dailyTemplatePlaceholder'],
					].map(([label, key, attr, hint]) => h('div', { style: rowStyle }, h('span', null, t(label)),
						h('input', { type: 'text', ['data-doc-reader-' + attr]: '1', value: draft[key] ?? '', placeholder: t(hint), spellCheck: false,
						onChange: (e) => setDraft({ ...draft, [key]: e.target.value }),
						style: { width: '220px', height: '26px', boxSizing: 'border-box', fontSize: '12px', fontFamily: 'var(--dsw-font-mono, monospace)', color: 'var(--dsw-alias-label-primary)', background: 'var(--dsw-alias-bg-layer-2)', border: '.5px solid var(--dsw-alias-border-l2)', borderRadius: '6px', padding: '0 8px' } }))),
					h('div', { style: { ...rowStyle, gridTemplateColumns: '1fr' } },
						h('div', { style: { display: 'flex', flexDirection: 'column', gap: '4px' } },
							h('span', null, t('panel.setNotesDir')),
							h('div', { style: { position: 'relative' } },
								h('input', {
									type: 'text', 'data-doc-reader-notes-dir': '1', value: dirDraft, placeholder: t('panel.notesDirHint'), spellCheck: false,
									onChange: (e) => setDirDraft(e.target.value),
									// v1.0.83: a page that applies at once commits the folder when the field is left (Enter blurs it)
									onBlur: () => applyDir(dirDraft),
									onKeyDown: (e) => { if (immediate && e.key === 'Enter' && !e.isComposing && e.keyCode !== 229) { e.preventDefault(); e.currentTarget.blur(); } },
									style: { width: '100%', height: '26px', boxSizing: 'border-box', fontSize: '12px', fontFamily: 'var(--dsw-font-mono, monospace)', color: 'var(--dsw-alias-label-primary)', background: 'var(--dsw-alias-bg-layer-2)', border: '.5px solid var(--dsw-alias-border-l2)', borderRadius: '6px', padding: '0 32px 0 8px', outline: 'none' },
								}),
								h('button', {
									type: 'button', 'aria-label': t('panel.chooseDirBtn'), title: t('panel.chooseDirBtn'),
									onClick: () => setShowPicker(true),
									style: { position: 'absolute', right: '3px', top: '50%', transform: 'translateY(-50%)', width: '22px', height: '22px', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', background: 'transparent', border: 'none', borderRadius: '5px', color: 'var(--dsw-alias-label-secondary)', cursor: 'pointer', padding: 0 },
									onMouseEnter: (e) => { e.currentTarget.style.color = 'var(--dsw-alias-label-primary)'; },
									onMouseLeave: (e) => { e.currentTarget.style.color = 'var(--dsw-alias-label-secondary)'; },
								}, Glyph.folderLine(13))))),
				groupHead('editing'),
					h('div', { style: rowStyle }, h('span', null, t('panel.setMdWysiwyg')),
						h('input', { type: 'checkbox', checked: draft.mdWysiwyg !== false, style: checkStyle, // v1.0.90: on by default
							onChange: (e) => setDraft({ ...draft, mdWysiwyg: e.target.checked }) })),
					h('div', { style: rowStyle }, h('span', null, t('panel.setLineNumbers')), // v1.0.127 (a reader's request): the source editor's gutter, off by default
						h('input', { type: 'checkbox', checked: draft.showLineNumbers === true, style: checkStyle, 'data-doc-reader-line-numbers': '1',
							onChange: (e) => setDraft({ ...draft, showLineNumbers: e.target.checked }) })),
					h('div', { style: { ...rowStyle, gridTemplateColumns: '1fr' }, 'data-doc-reader-hint': '1' }, h('span', { style: { fontSize: '11px', color: 'var(--dsw-alias-label-tertiary)' } }, t('panel.setLineNumbersHint'))),
						drIsMac() ? h('div', { style: { ...rowStyle, gridTemplateColumns: '1fr minmax(120px, 220px)', gap: '6px 10px' }, 'data-doc-reader-edit-keys': '1' }, // as wide as the text fields beside it (220px) when the label leaves room; narrower when it does not // v1.0.109: the five that collide with DSH
							h('div', { style: { gridColumn: '1 / span 2', color: 'var(--dsw-alias-label-tertiary)', fontSize: '11.5px' } }, t('panel.setEditKeys')),
							...DR_REBINDABLE.map((cmd) => h(React.Fragment, { key: cmd },
								h('span', { style: { alignSelf: 'center', whiteSpace: 'nowrap' } }, t(DR_KEY_LABEL[cmd])), // v1.0.112: the label stays whole; the reason wraps under the key
								h(EditKeyCapture, { spec: drEditKeys(draft)[cmd], defaultSpec: DR_KEY_DEFAULTS[cmd], t, 'data-doc-reader-edit-key': cmd,
									taken: (spec) => DR_REBINDABLE.some((c) => c !== cmd && drEditKeys(draft)[c] === spec),
									onChange: (spec) => setDraft({ ...draft, editKeys: { ...(draft.editKeys ?? {}), [cmd]: spec } }) })))) : null,
						h('div', { style: rowStyle }, h('span', null, t('panel.setMath')), // v1.0.110
							h('input', { type: 'checkbox', checked: draft.math !== false, style: checkStyle, 'data-doc-reader-math': '1',
								onChange: (e) => setDraft({ ...draft, math: e.target.checked }) })),
						h('div', { style: rowStyle }, h('span', null, t('panel.setLinkPreview')), // v1.0.107
							h('input', { type: 'checkbox', checked: draft.linkPreview !== false, style: checkStyle, 'data-doc-reader-link-preview': '1',
								onChange: (e) => setDraft({ ...draft, linkPreview: e.target.checked }) })),
														h('div', { style: rowStyle }, h('span', null, t('panel.setAutosave')), // v1.0.96
															h('input', { type: 'checkbox', checked: draft.autosave === true, style: checkStyle, 'data-doc-reader-autosave': '1',
																onChange: (e) => setDraft({ ...draft, autosave: e.target.checked }) })),
					h('div', { style: rowStyle }, h('span', null, t('panel.setShowChars')), // v1.0.121: "6 字 · 11 字符" or "6 字"
						h('input', { type: 'checkbox', checked: draft.showChars !== false, style: checkStyle, 'data-doc-reader-show-chars': '1',
							onChange: (e) => setDraft({ ...draft, showChars: e.target.checked }) })),
					draft.mdWysiwyg !== false ? h('div', { style: { ...rowStyle, gridTemplateColumns: 'auto 1fr 1fr', gap: '6px 10px' } },
					h('span', { style: { gridColumn: '1 / span 3', color: 'var(--dsw-alias-label-tertiary)' } }, t('panel.setListStyles')),
					h('span', null, t('panel.listLevel')), h('span', null, t('panel.listOrdered')), h('span', null, t('panel.listBullet')),
					...[0, 1, 2, 3, 4, 5].map((lv) => {
						const bullets = Array.isArray(draft.mdListBullets) ? draft.mdListBullets : null;
						const ordered = Array.isArray(draft.mdListOrdered) ? draft.mdListOrdered : null;
						const b = bullets?.[lv] ?? ['-', '*', '+', '-', '*', '+'][lv];
						const o = ordered?.[lv] ?? '.';
						const sel = { height: '24px', boxSizing: 'border-box', fontSize: '12px', fontFamily: 'inherit', color: 'var(--dsw-alias-label-primary)', background: 'var(--dsw-alias-bg-layer-2)', border: '.5px solid var(--dsw-alias-border-l2)', borderRadius: '6px', outline: 'none', textAlign: 'center' };
						return h(React.Fragment, { key: lv },
							h('span', { style: { color: 'var(--dsw-alias-label-tertiary)', fontSize: '11.5px', alignSelf: 'center' } }, `${lv + 1}`),
							h('select', { style: sel, value: o, onChange: (e) => setDraft({ ...draft, mdListOrdered: [0, 1, 2, 3, 4, 5].map((k) => (k === lv ? e.target.value : (ordered?.[k] ?? '.'))) }) },
								h('option', { value: '.' }, '1.'), h('option', { value: ')' }, '1)')),
							h('select', { style: sel, value: b, onChange: (e) => setDraft({ ...draft, mdListBullets: [0, 1, 2, 3, 4, 5].map((k) => (k === lv ? e.target.value : (bullets?.[k] ?? ['-', '*', '+', '-', '*', '+'][k]))) }) },
								h('option', { value: '-' }, '-'), h('option', { value: '*' }, '*'), h('option', { value: '+' }, '+')));
					})) : null,
				groupHead('reading'),
					h('div', { style: rowStyle }, h('span', null, t('panel.setFontSize')),
						h(NumberField, { value: draft.fontSize, min: 10, max: 28, style: numStyle, 'aria-label': t('panel.setFontSize'), // v1.0.121: typed, not only stepped
							onCommit: (v) => setDraft({ ...draft, fontSize: v }) })),
					h('div', { style: rowStyle }, h('span', null, t('panel.setLineHeight')),
						h(NumberField, { value: draft.lineHeight, min: 1.2, max: 2.4, step: 0.1, integer: false, style: numStyle, 'aria-label': t('panel.setLineHeight'),
							onCommit: (v) => setDraft({ ...draft, lineHeight: v }) })),
					h('div', { style: rowStyle }, h('span', null, t('panel.setRecentLimit')),
						h(NumberField, { value: draft.recentLimit, min: 5, max: 200, style: numStyle, 'aria-label': t('panel.setRecentLimit'),
							onCommit: (v) => setDraft({ ...draft, recentLimit: v }) })),
					h('div', { style: rowStyle }, h('span', null, t('panel.setPdfTextLayer')),
						h('input', { type: 'checkbox', checked: draft.pdfTextLayer, style: checkStyle,
							onChange: (e) => setDraft({ ...draft, pdfTextLayer: e.target.checked }) })),
					h('div', { style: rowStyle }, h('span', null, t('panel.setDocxBreakPages')),
						h('input', { type: 'checkbox', checked: draft.docxBreakPages, style: checkStyle,
							onChange: (e) => setDraft({ ...draft, docxBreakPages: e.target.checked }) })),
						h('div', { style: rowStyle }, h('span', null, t('panel.setReadableWidth')),
							h('input', { type: 'checkbox', checked: draft.readableWidth !== false, style: checkStyle, 'data-doc-reader-readable': '1',
								onChange: (e) => setDraft({ ...draft, readableWidth: e.target.checked }) })),
					h('div', { style: rowStyle }, h('span', null, t('panel.setSideSpacing')), // v1.0.121: the text's distance from the panel's left and right edges
						h(NumberField, { value: draft.sideSpacing, min: SIDE_MIN, max: SIDE_MAX, style: numStyle, 'data-doc-reader-side-spacing': '1', 'aria-label': t('panel.setSideSpacing'),
							onCommit: (v) => setDraft({ ...draft, sideSpacing: v }) })),
					h(SideSpacingHint, { value: draft.sideSpacing, readable: draft.readableWidth !== false, style: { ...rowStyle, gridTemplateColumns: '1fr' }, t }),
				groupHead('ai'),
					// v1.0.77: may the assistant write notes (opt-in), and how often to confirm
					hostCfg ? h('div', { style: rowStyle },
						h('span', null, t('panel.cfgNoteTool')),
						h('input', { type: 'checkbox', 'data-doc-reader-note-tool': '1', checked: hostCfg.noteToolEnabled === true, style: checkStyle,
							onChange: (e) => saveHost('noteToolEnabled', e.target.checked) })) : null,
					hostError ? h('div', { role: 'alert', 'data-doc-reader-host-error': '1', style: { fontSize: '11px', color: 'var(--dsw-alias-state-error-primary)' } }, hostError) : null,
					hostCfg && hostCfg.noteToolEnabled === true ? h('div', { style: rowStyle },
						h('span', null, t('panel.cfgNoteConfirm')),
						h('select', { 'data-doc-reader-note-confirm-panel': '1', value: hostCfg.noteWriteConfirm || 'first', style: { height: '26px', fontSize: '12px', fontFamily: 'inherit', color: 'var(--dsw-alias-label-primary)', background: 'var(--dsw-alias-bg-layer-2)', border: '.5px solid var(--dsw-alias-border-l2)', borderRadius: '6px' },
							onChange: (e) => saveHost('noteWriteConfirm', e.target.value) },
							['always', 'first', 'never'].map((v) => h('option', { key: v, value: v }, t(`panel.cfgNoteConfirm_${v}`)))),
						h('div', { style: { ...rowStyle, gridTemplateColumns: '1fr' } }, h('span', { style: { fontSize: '11px', color: 'var(--dsw-alias-label-tertiary)' } }, t('panel.cfgNoteConfirmHint')))) : null, // this hint sits inside its row: it rides along by itself
				groupHead('language'),
					h('div', { style: rowStyle }, h('span', null, t('panel.setLanguage')),
						h('select', {
						value: draft.lang ?? 'auto',
						onChange: (e) => setDraft({ ...draft, lang: e.target.value }),
						style: { gridColumn: 2, width: '150px', height: '26px', boxSizing: 'border-box', fontSize: '12px', fontFamily: 'inherit', color: 'var(--dsw-alias-label-primary)', background: 'var(--dsw-alias-bg-layer-2)', border: '.5px solid var(--dsw-alias-border-l2)', borderRadius: '6px', outline: 'none', textAlign: 'center' },
						},
						h('option', { value: 'auto' }, t('panel.langAuto')),
						h('option', { value: 'zh' }, '简体中文'),
						h('option', { value: 'zh-tw' }, '繁體中文'),
						h('option', { value: 'en' }, 'English'))),
					// v1.0.89: which document links the right-sidebar tab claims
					h('div', { style: rowStyle }, h('span', null, t('panel.setRightTabAll')),
					h('input', { type: 'checkbox', 'data-doc-reader-right-tab-all': '1', checked: draft.rightTabAll === true, style: checkStyle,
					onChange: (e) => setDraft({ ...draft, rightTabAll: e.target.checked }) })),
					h('div', { style: { ...rowStyle, gridTemplateColumns: '1fr' }, 'data-doc-reader-hint': '1' }, h('span', { style: { fontSize: '11px', color: 'var(--dsw-alias-label-tertiary)' } }, t('panel.setRightTabAllHint'))),
					h('div', { style: rowStyle }, h('span', null, t('panel.translateTarget')),
						h('select', {
						value: draft.translateTarget ?? 'zh-Hans',
						onChange: (e) => setDraft({ ...draft, translateTarget: e.target.value }),
						style: { gridColumn: 2, width: '150px', height: '26px', boxSizing: 'border-box', fontSize: '12px', fontFamily: 'inherit', color: 'var(--dsw-alias-label-primary)', background: 'var(--dsw-alias-bg-layer-2)', border: '.5px solid var(--dsw-alias-border-l2)', borderRadius: '6px', outline: 'none', textAlign: 'center' },
						},
						h('option', { value: 'zh-Hans' }, '简体中文'),
						h('option', { value: 'zh-Hant' }, '繁體中文'),
						h('option', { value: 'en' }, 'English'),
						h('option', { value: 'ja' }, '日本語'),
						h('option', { value: 'ko' }, '한국어'),
						h('option', { value: 'fr' }, 'Français'),
						h('option', { value: 'de' }, 'Deutsch'),
						h('option', { value: 'es' }, 'Español'))),
					h('div', { style: rowStyle }, h('span', null, t('panel.translateEngine')),
						h('select', {
						value: draft.translateEngine ?? 'bing',
						onChange: (e) => setDraft({ ...draft, translateEngine: e.target.value }),
						style: { gridColumn: 2, width: '150px', height: '26px', boxSizing: 'border-box', fontSize: '12px', fontFamily: 'inherit', color: 'var(--dsw-alias-label-primary)', background: 'var(--dsw-alias-bg-layer-2)', border: '.5px solid var(--dsw-alias-border-l2)', borderRadius: '6px', outline: 'none', textAlign: 'center' },
						},
						h('option', { value: 'bing' }, t('panel.translateEngineBing')),
						h('option', { value: 'google' }, t('panel.translateEngineGoogle')),
						h('option', { value: 'dsh' }, t('panel.translateEngineDsh')))),
					draft.translateEngine === 'google' ? h('div', { style: { ...rowStyle, gridTemplateColumns: '1fr' } },
						h('div', { style: { display: 'flex', flexDirection: 'column', gap: '4px' } },
							h('span', null, t('panel.translateGoogleEndpointLabel')),
							h('input', {
								type: 'text', 'data-doc-reader-translate-endpoint': '1', value: endpointText, placeholder: t('panel.translateGoogleEndpointHint'), spellCheck: false,
								onChange: (e) => setEndpointText(e.target.value),
								onBlur: () => commitEndpoint(endpointText),
								onKeyDown: (e) => { if (e.key === 'Enter' && !e.isComposing && e.keyCode !== 229) { e.preventDefault(); e.currentTarget.blur(); } },
								style: { width: '100%', height: '26px', boxSizing: 'border-box', fontSize: '12px', fontFamily: 'var(--dsw-font-mono, monospace)', color: 'var(--dsw-alias-label-primary)', background: 'var(--dsw-alias-bg-layer-2)', border: '.5px solid var(--dsw-alias-border-l2)', borderRadius: '6px', padding: '0 8px', outline: 'none' },
							}),
							h('span', { style: { fontSize: '11px', color: 'var(--dsw-alias-label-tertiary)' } }, t('panel.translateGoogleEndpointRule')))) : null,
					draft.translateEngine === 'dsh' ? h('div', { style: rowStyle }, h('span', null, t('panel.translateModelLabel')),
						h('select', {
							value: `${draft.translateProvider || ''}::${draft.translateModel || ''}`,
							onChange: (e) => { const [provider, model] = String(e.target.value).split('::'); setDraft({ ...draft, translateProvider: provider, translateModel: model }); },
							style: { gridColumn: 2, width: '190px', height: '26px', boxSizing: 'border-box', fontSize: '12px', fontFamily: 'inherit', color: 'var(--dsw-alias-label-primary)', background: 'var(--dsw-alias-bg-layer-2)', border: '.5px solid var(--dsw-alias-border-l2)', borderRadius: '6px', outline: 'none', textAlign: 'center' },
						},
						(Array.isArray(dshCatalog?.providers) ? dshCatalog.providers : []).filter((p) => p && typeof p === 'object').flatMap((p) => ((Array.isArray(p.models) && p.models.length) ? p.models.filter((m) => typeof m === 'string') : [null]).map((m) => h('option', { key: `${p.name}::${m ?? ''}`, value: `${p.name}::${m ?? ''}` }, m ? `${p.name} · ${m}` : p.name))))) : null,
					showPicker && h(BrowseOverlay, { t, pickDir: true, initialDir: dirDraft || undefined, onClose: () => setShowPicker(false), onPickDir: pickDir }));
		}

		/** v1.0.124: the marks of the search's words. Each SettingsForm in a document owns a CSS custom highlight NAME (a
	 * HighlightRegistry holds one Highlight per name, and the ⚙ card and the settings page may share a document); the names in
	 * use are painted by one style element this keeps in <head> — `::highlight(name){…}` cannot be written with a wildcard. */
	const DR_SETTINGS_HITS = new Set();
	let drSettingsHitSeq = 0;
	const drSettingsHitStyle = () => {
		try {
			let el = document.getElementById('dr-settings-hit-style');
			if (!el) { el = document.createElement('style'); el.id = 'dr-settings-hit-style'; document.head.appendChild(el); }
			return el;
		} catch { return null; }
	};
	const paintSettingsHits = () => { const el = drSettingsHitStyle(); if (el) el.textContent = DR_SETTINGS_HITS.size ? [...DR_SETTINGS_HITS].map((n) => `::highlight(${n})`).join(',') + '{background-color:#ffe066;color:#1c1c1e}' : ''; };
	const addSettingsHit = (name) => { DR_SETTINGS_HITS.add(name); paintSettingsHits(); };
	const removeSettingsHit = (name) => { DR_SETTINGS_HITS.delete(name); try { globalThis.CSS?.highlights?.delete(name); } catch { /* a browser without the API */ } paintSettingsHits(); };

	/** v1.0.122 (a reader's request), v1.0.123: the state of the search over the settings — the settings page's and the ⚙
		 * card's. `query` is the box's text; `forForm` is what the form is told: the same, except while an input method is
		 * composing a new text over it (its pinyin is no query — the search in force stays). `filter` is what the form answers
		 * ({ query, counts, total }) and `groups` the groups it leaves in view. */
		function useSettingsSearch() {
			const [query, setQuery] = useState('');
			const [composing, setComposing] = useState(false);
			const [filter, setFilter] = useState(null);
			const committedRef = useRef(''); // the search as last handed to the form
			useEffect(() => { if (!composing) committedRef.current = query; }, [query, composing]);
			return { query, setQuery, composing, setComposing, filter, setFilter, forForm: composing ? committedRef.current : query, groups: filter ? SETTINGS_GROUPS.filter((key) => filter.counts[key] > 0) : SETTINGS_GROUPS };
		}

		/** v1.0.122: the search box, at the right of a title row (the stylesheet's .dr-search). Escape empties it — and
		 * stops there: the dialog or the card above stays open; an input method's Escape is left to the input method. */
		function SettingsSearch({ search, t, style }) {
			const { query, setQuery, setComposing } = search;
			const inputRef = useRef(null);
			return h('span', { className: query ? 'dr-search dr-search-on' : 'dr-search', 'data-doc-reader-settings-search-box': '1', style },
				Glyph.search(13),
				h('input', { ref: inputRef, type: 'text', 'data-doc-reader-settings-search': '1', value: query, placeholder: t('panel.settingsSearch'), 'aria-label': t('panel.settingsSearchLabel'), spellCheck: false, autoComplete: 'off',
					onChange: (e) => setQuery(e.target.value),
					onCompositionStart: () => setComposing(true),
					onCompositionEnd: (e) => { setQuery(e.currentTarget.value); setComposing(false); }, // the text is read here too: a browser that ends the composition before its last input event (Safari) still filters by the final words
					onKeyDown: (e) => { if (e.key === 'Escape' && query && !e.nativeEvent?.isComposing && e.keyCode !== 229) { e.preventDefault(); e.stopPropagation(); setQuery(''); } } }),
				query ? h('button', { type: 'button', 'aria-label': t('panel.settingsSearchClear'), title: t('panel.settingsSearchClear'), 'data-doc-reader-settings-search-clear': '1', onClick: () => { setQuery(''); inputRef.current?.focus(); } }, '×') : null); // the keyboard stays in the search
		}

		/** v1.0.122: the line that says a search fits no setting (nothing, until the form answers so). */
		function SettingsNoMatch({ filter, style, t }) {
			return filter && filter.total === 0 ? h('div', { role: 'status', 'data-doc-reader-settings-empty': '1', style }, t('panel.settingsNoMatch').replace('{q}', filter.query)) : null;
		}

		/** v1.0.131: the settings' last line — a GitHub link on the left (the GitHub mark and its name, standing for
		 * the repository address) and a Star prompt on the right, both plain links to the repository page (a new
		 * tab, no referrer). It closes the ⚙ card and the
		 * standard settings page alike, outside the form: no control, nothing posted, out of the search's reach.
		 * One line in both — the GitHub link and the Star prompt take about 180px of the 340px card's 303px;
		 * margin-left: auto keeps the Star prompt at the right. */
		function SettingsFooter({ t }) {
			const link = { href: REPO_URL, target: '_blank', rel: 'noopener noreferrer' };
			return h('div', { className: 'dr-set-foot', 'data-doc-reader-settings-foot': '1' },
				h('a', { ...link, className: 'dr-set-foot-repo', 'data-doc-reader-settings-repo': '1', title: `${t('panel.settingsRepoTip')} · ${REPO_URL}` },
					h('svg', { className: 'dr-set-foot-mark', viewBox: '0 0 16 16', width: 13, height: 13, fill: 'currentColor', 'aria-hidden': true }, h('path', { d: GITHUB_MARK })),
					'GitHub'),
				h('a', { ...link, className: 'dr-set-foot-star', 'data-doc-reader-settings-star': '1', title: t('panel.settingsStar') }, `★ ${t('panel.settingsStar')}`));
		}

		/** The reader's ⚙ overlay: the shared SettingsForm as a DRAFT — nothing takes
		 * effect until Save (v1.0.83: the controls moved to SettingsForm, which the
		 * standard settings page reuses with immediate effect). */
		function SettingsOverlay({ settings, setSettings, onClose, t, notesDir = '', onNotesDir }) {
			const [draft, setDraft] = useState(settings);
			const [dirDraft, setDirDraft] = useState(notesDir);
			const hostApi = useRef(null); // the form's not-yet-posted Host-side fields (security switches, translation endpoint)
			const [saving, setSaving] = useState(false);
			const cardRef = useRef(null); // v1.0.121: the anchors look the group heads up inside the card
			const anchors = useGroupAnchors(cardRef, false); // v1.0.121: the same group anchors as the settings page, standing still above the scrolling form
			const search = useSettingsSearch(); // v1.0.123 (a reader's screenshot): this card is the reader's "settings page" — the search over its settings sits in its title row
			const commit = async () => {
				if (saving) return;
				setSaving(true);
				// v1.0.89 (review finding): the Host gets its say BEFORE anything is saved or the
				// overlay closes. It used to close at once while the POST was still in flight — a
				// value the Host refuses (an endpoint that is not a public https name) then
				// vanished without a word. Cancel still reaches none of this: nothing was posted.
				const outcome = await hostApi.current?.flush?.().catch(() => ({ failed: [{ key: 'unknown' }] }));
				setSaving(false);
				if (outcome && Array.isArray(outcome.failed) && outcome.failed.length > 0) return; // stay open: the form shows the Host's reason, the draft is intact
				setSettings(draft); writeJson(LS.settings, draft); announceSettings(draft); // v1.0.89: the right-tab type re-reads the settings; v1.0.129: the draft rides along
				if (dirDraft.trim() !== notesDir) onNotesDir?.(dirDraft.trim()); // '' restores the default
				onClose();
			};
			// v1.0.89 (user request): the card is as tall as its content needs, up to the
			// window; beyond that the FORM scrolls while the title and the buttons stay
			// in place (the form grew past short windows and its lower half was cut off)
			const overlayStyle = { position: 'fixed', inset: 0, padding: '16px', boxSizing: 'border-box', background: 'rgba(0,0,0,.32)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 60 };
			const cardStyle = { width: '340px', maxWidth: 'calc(100vw - 32px)', maxHeight: 'calc(100vh - 32px)', boxSizing: 'border-box', background: 'var(--dsw-alias-bg-layer-1)', border: '.5px solid var(--dsw-alias-border-l3)', borderRadius: '10px', padding: '18px', display: 'flex', flexDirection: 'column', gap: '14px', boxShadow: '0 12px 40px rgba(0,0,0,.3)' };
			return h('div', { 'data-doc-reader-overlay': '1', style: overlayStyle, onClick: (e) => { if (e.target === e.currentTarget) onClose(); } },
				h('div', { style: cardStyle, role: 'dialog', 'aria-label': t('panel.settings'), ref: cardRef },
					h('div', { style: { flex: 'none', margin: 0, display: 'flex', alignItems: 'center', gap: '40px' } }, // the title row: the name and the version on the left, the search on the right (v1.0.123); 40px between them (v1.0.124, a reader's screenshot)
						h('div', { style: { display: 'flex', alignItems: 'baseline', gap: '8px', fontSize: '14px', fontWeight: 600, whiteSpace: 'nowrap' } },
							t('panel.settings'),
							h('span', { 'data-doc-reader-client-version': '1', style: { fontSize: '11px', fontWeight: 400, color: 'var(--dsw-alias-label-tertiary)' } }, `v${CLIENT_VERSION}`)),
							h(SettingsSearch, { search, t, style: { flex: '0 0 143px' } })), // v1.0.127: the card's search keeps the width it had beside the longer title (a reader's request)
					h(SettingsAnchors, { ...anchors, sticky: false, t, groups: search.groups }), // v1.0.121: one button per group; v1.0.123: only the groups a search leaves in view
					// the one scrollable region: `minHeight: 0` lets a flex child shrink below
					// its content, the negative side margins keep the form's own column aligned
					// with the title while the scrollbar takes the gutter
					h('div', { 'data-doc-reader-settings-scroll': '1', style: { minHeight: 'min(160px, 30vh)', overflowY: 'auto', overscrollBehavior: 'contain', margin: '0 -8px', padding: '0 8px', '--dsh-scrollbar-thumb': 'var(--dsw-alias-scrollbar-bg-l2)' } }, // v1.0.123: no less than this — a search that fits nothing used to fold the card up to its title and buttons
						h(SettingsForm, { draft, setDraft, dirDraft, setDirDraft, hostApi, t, query: search.forForm, onFilter: search.setFilter }),
						h(SettingsNoMatch, { filter: search.filter, style: { fontSize: '11.5px', lineHeight: 1.6, color: 'var(--dsw-alias-label-tertiary)' }, t })), // v1.0.123
					h('div', { style: { flex: 'none', display: 'flex', justifyContent: 'flex-end', gap: '8px' } },
						h(Btn, { title: t('panel.close'), onClick: onClose }, t('panel.cancel')),
						h(Btn, { title: t('panel.save'), onClick: commit, disabled: saving }, t('panel.save'))),
					h(SettingsFooter, { t })));
		}

		/** v1.0.83: the "Notes Reader" page of the standard settings dialog — slot
		 * `settings.section` (a root list the settings shell declares; owner props
		 * `{ close }`, plus `t` for the locale the registration names). The same
		 * SettingsForm as the reader's ⚙ overlay, but every change is final at once:
		 * the client settings go to localStorage as they change (the reader panel
		 * reads them when it next mounts — the hint at the top says so), the notes
		 * folder goes through POST /config when its field is left or a folder is
		 * picked (what the overlay does on Save), and the two Host switches post
		 * right away (the form does that itself). The reader panel — and with it the
		 * stylesheet the form's buttons and folder picker use — may never have been
		 * mounted, so the page brings the stylesheet along. */
		function ReaderSettingsSection({ close, t }) {
			const base = typeof t === 'function' ? t : (key) => key;
			const [draft, setDraftState] = useState(getSettings);
			const sectionRef = useRef(null); // v1.0.121: the anchors look the group heads up inside the page
			const anchors = useGroupAnchors(sectionRef, true); // v1.0.121: the group anchors — a bar that stays on top while the form scrolls
			const search = useSettingsSearch(); // v1.0.122 (a reader's request): the search over the settings
			// every change is final at once — there is no Save step on this page
			const setDraft = (next) => { setDraftState(next); writeJson(LS.settings, next); announceSettings(next); }; // v1.0.129: an open panel follows at once
			// the page follows the reader's own language setting, like the panel does
			const localT = useMemo(() => makePanelT(base, draft.lang), [base, draft.lang]);
			// the notes folder: `notesDir` is the applied value, `dirDraft` the field's text.
			// The last known value comes from localStorage; the Host's config is asked once on mount
			const [notesDir, setNotesDir] = useState(() => { const saved = readJson(LS.notesRoot, null); return typeof saved === 'string' ? saved : ''; });
			const [dirDraft, setDirDraft] = useState(notesDir);
			const dirEditsRef = useRef(0); // bumps on every edit of the field: an answer that is older than the latest edit does not overwrite it
			const dirSeqRef = useRef(0); // a later request supersedes an earlier one
			const [dirStatus, setDirStatus] = useState(null); // null | { state: 'saving' | 'saved' | 'failed', text }
			const editDir = (value) => { dirEditsRef.current += 1; setDirDraft(value); };
			useEffect(() => {
				let alive = true;
				fetch(CONFIG_URL).then((r) => r.json()).then((c) => {
					if (!alive || typeof c?.notesDir !== 'string' || !c.notesDir) return;
					writeJson(LS.notesRoot, c.notesDir); // the reader panel's offline fallback
					setNotesDir(c.notesDir);
					if (dirEditsRef.current === 0) setDirDraft(c.notesDir);
				}).catch(() => { /* host offline: keep the last known value */ });
				return () => { alive = false; };
			}, []);
			const changeNotesDir = async (dir) => {
				const seq = ++dirSeqRef.current;
				const edits = dirEditsRef.current;
				setDirStatus({ state: 'saving', text: localT('panel.saving') });
				try {
					const res = await fetch(CONFIG_URL, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ notesDir: dir }) });
					if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || `${res.status}`);
					// re-GET: the host returns the RESOLVED absolute path (default applied)
					const c = await fetch(CONFIG_URL).then((r) => r.json()).catch(() => null);
					if (seq !== dirSeqRef.current) return;
					const resolved = typeof c?.notesDir === 'string' && c.notesDir ? c.notesDir : dir;
					writeJson(LS.notesRoot, resolved);
					setNotesDir(resolved);
					if (dirEditsRef.current === edits) setDirDraft(resolved); // the field shows what was applied, unless it was edited meanwhile
					setDirStatus({ state: 'saved', text: `${localT('panel.saved')}: ${resolved}` });
				} catch (e) {
					if (seq !== dirSeqRef.current) return;
					setDirStatus({ state: 'failed', text: `${localT('panel.saveFailed')}: ${e.message}` });
				}
			};
			const S = {
				wrap: { display: 'flex', flexDirection: 'column', gap: '14px', maxWidth: '560px', padding: '4px 0 8px', color: 'var(--dsw-alias-label-primary)' },
				head: { display: 'flex', alignItems: 'baseline', gap: '8px', fontSize: '15px', fontWeight: 600 },
				version: { fontSize: '11px', fontWeight: 400, color: 'var(--dsw-alias-label-tertiary)' },
				hint: { fontSize: '11.5px', lineHeight: 1.6, color: 'var(--dsw-alias-label-tertiary)' },
				status: { fontSize: '12px', lineHeight: 1.6, color: 'var(--dsw-alias-label-secondary)', overflowWrap: 'anywhere' },
				failed: { fontSize: '12px', lineHeight: 1.6, color: 'var(--dsw-alias-state-error-primary)', overflowWrap: 'anywhere' },
				foot: { display: 'flex', justifyContent: 'flex-end', gap: '8px' },
			};
			return h('section', { 'data-doc-reader-settings-section': '1', 'aria-label': localT('panel.settings'), style: S.wrap, ref: sectionRef },
				h('style', null, CSS), // the main panel (and with it the stylesheet) may never have been mounted
				h('div', { style: { display: 'flex', alignItems: 'center', gap: '40px', flex: 'none' } }, // the title row: the name and the version on the left, the search on the right; 40px between them (v1.0.124)
					h('div', { style: S.head },
						h('span', null, localT('panel.settings')),
						h('span', { 'data-doc-reader-client-version': '1', style: S.version }, `v${CLIENT_VERSION}`)),
					h(SettingsSearch, { search, t: localT })),
				h(SettingsAnchors, { ...anchors, sticky: true, t: localT, groups: search.groups }), // v1.0.121: one button per group, in the top bar; v1.0.122: only the groups a search leaves in view
				search.filter && search.filter.total === 0 ? null : h('div', { style: S.hint }, localT('panel.settingsInstant')), // with nothing in view, the line below says what matters
				h(SettingsForm, { draft, setDraft, dirDraft, setDirDraft: editDir, notesDir, onNotesDir: changeNotesDir, immediate: true, t: localT, query: search.forForm, onFilter: search.setFilter }), // the form hears the words, not the pinyin they are being composed from
				h(SettingsNoMatch, { filter: search.filter, style: S.hint, t: localT }),
				dirStatus ? h('div', { role: dirStatus.state === 'failed' ? 'alert' : 'status', 'data-doc-reader-settings-notes-dir': dirStatus.state, style: dirStatus.state === 'failed' ? S.failed : S.status }, dirStatus.text) : null,
				h('div', { style: S.foot },
					h(Btn, { title: localT('panel.settingsDone'), 'data-doc-reader-settings-done': '1', onClick: () => { try { close?.(); } catch { /* the shell owns the dialog */ } } }, localT('panel.settingsDone'))),
				h(SettingsFooter, { t: localT }));
		}

		/** Controlled rename input: focuses and selects on mount; Enter commits, Escape cancels. */
		function RenameInput({ value, stem, onChange, onCommit, onCancel }) {
			const ref = useRef(null);
			useEffect(() => {
				const el = ref.current;
				if (!el) return;
				el.focus();
				el.select();
			}, []);
			return h('input', {
				ref,
				className: 'dr-rename-input', value, spellCheck: false,
				onChange: (e) => onChange(e.target.value),
				onBlur: onCommit,
				onKeyDown: (e) => {
					if (e.isComposing || e.keyCode === 229) return; // let IME confirm first
					if (e.key === 'Enter') { e.preventDefault(); e.currentTarget.blur(); }
					if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); onCancel(); } // don't bubble: an enclosing overlay must not close too
				},
			});
		}

		// ---------- line diff + three-way merge (v1.0.78) ----------
		/** Above this many changed lines (added + removed) a diff is no longer merged:
		 * the overlay degrades to the two full texts and hides the merge button. The
		 * same number caps the Myers search below, whose backtracking trace grows
		 * with the edit distance. */
		const DIFF_MERGE_MAX_LINES = 4000;
		/** Split into lines that KEEP their terminator ("a\r\nb\n" → ["a\r\n", "b\n"]; a
		 * final unterminated line is kept as is; "" → []; a lone CR breaks too). The
		 * terminator riding on the line is what lets a CRLF document merge back as CRLF. */
		function splitLines(text) {
			const s = String(text ?? '');
			const out = [];
			let start = 0;
			for (let i = 0; i < s.length; i++) {
				const ch = s[i];
				if (ch === '\n' || (ch === '\r' && s[i + 1] !== '\n')) { out.push(s.slice(start, i + 1)); start = i + 1; }
			}
			if (start < s.length) out.push(s.slice(start));
			return out;
		}
		/** Myers' O(ND) shortest edit script over lines [x0, x1) of A and [y0, y1) of B
		 * (both ranges non-empty; the caller has trimmed their common head and tail).
		 * Returns the middle of a diffLines() list. Lines are interned to ints so the
		 * inner loop compares integers. Beyond DIFF_MERGE_MAX_LINES edits the search
		 * stops and one coarse del-block + add-block is returned (the overlay shows
		 * such a diff without offering a merge anyway). */
		function myersLines(A, B, x0, x1, y0, y1) {
			const n = x1 - x0;
			const m = y1 - y0;
			const ids = new Map();
			const intern = (s) => {
				let id = ids.get(s);
				if (id === undefined) { id = ids.size; ids.set(s, id); }
				return id;
			};
			const X = new Int32Array(n);
			const Y = new Int32Array(m);
			for (let i = 0; i < n; i++) X[i] = intern(A[x0 + i]);
			for (let j = 0; j < m; j++) Y[j] = intern(B[y0 + j]);
			const offset = n + m; // diagonal k is stored at v[k + offset]
			const v = new Int32Array(2 * offset + 1); // furthest x reached on each diagonal
			const trace = []; // trace[d] = diagonals [-d, d] as they were BEFORE step d
			let found = -1;
			outer: for (let d = 0; d <= DIFF_MERGE_MAX_LINES; d++) {
				trace.push(v.slice(offset - d, offset + d + 1));
				for (let k = -d; k <= d; k += 2) {
					// arrive from k+1 (a line of B inserted: "down") or from k-1 (a line of A
					// deleted: "right") — the start that lies further right wins
					const down = k === -d || (k !== d && v[k - 1 + offset] < v[k + 1 + offset]);
					let x = down ? v[k + 1 + offset] : v[k - 1 + offset] + 1;
					let y = x - k;
					while (x < n && y < m && X[x] === Y[y]) { x++; y++; } // follow the diagonal
					v[k + offset] = x;
					if (x >= n && y >= m) { found = d; break outer; }
				}
			}
			if (found < 0) {
				const out = [];
				for (let i = 0; i < n; i++) out.push({ type: 'del', text: A[x0 + i] });
				for (let j = 0; j < m; j++) out.push({ type: 'add', text: B[y0 + j] });
				return out;
			}
			// walk the trace back from (n, m): step d is one edit on diagonal k = x - y,
			// preceded by the common lines ("snake") that followed that edit
			const rev = [];
			let x = n;
			let y = m;
			for (let d = found; d >= 1; d--) {
				const k = x - y;
				const vd = trace[d];
				const down = k === -d || (k !== d && vd[k - 1 + d] < vd[k + 1 + d]);
				const prevK = down ? k + 1 : k - 1;
				const prevX = vd[prevK + d];
				const prevY = prevX - prevK;
				while (x > prevX && y > prevY) { x--; y--; rev.push({ type: 'same', text: A[x0 + x] }); }
				if (down) { y--; rev.push({ type: 'add', text: B[y0 + y] }); }
				else { x--; rev.push({ type: 'del', text: A[x0 + x] }); }
			}
			while (x > 0 && y > 0) { x--; y--; rev.push({ type: 'same', text: A[x0 + x] }); }
			return rev.reverse();
		}
		/** Line-level diff of two texts → [{ type: 'same' | 'add' | 'del', text }] in
		 * document order; `text` carries its line terminator. Concatenating the
		 * `same` + `del` texts gives `a`, `same` + `add` gives `b` (so `add` = the
		 * lines of `b` that `a` lacks, `del` = the lines of `a` that `b` lacks). */
		function diffLines(a, b) {
			const A = splitLines(a);
			const B = splitLines(b);
			let head = 0;
			while (head < A.length && head < B.length && A[head] === B[head]) head++;
			let ea = A.length;
			let eb = B.length;
			while (ea > head && eb > head && A[ea - 1] === B[eb - 1]) { ea--; eb--; }
			const out = [];
			for (let i = 0; i < head; i++) out.push({ type: 'same', text: A[i] });
			const mid = (ea > head && eb > head)
				? myersLines(A, B, head, ea, head, eb)
				: [...A.slice(head, ea).map((text) => ({ type: 'del', text })), ...B.slice(head, eb).map((text) => ({ type: 'add', text }))];
			for (let i = ea; i < A.length; i++) out.push({ type: 'same', text: A[i] });
			return out.concat(mid, out.splice(head));
		}
		/** Collapse a diffLines(base, other) result into hunks in base coordinates:
		 * [{ s, e, lines }] — base lines [s, e) become `lines` (a pure insertion has
		 * s === e, a pure deletion has no lines). */
		function diffEdits(base, other) {
			const edits = [];
			let pos = 0; // index of the next unread base line
			let cur = null;
			for (const d of diffLines(base, other)) {
				if (d.type === 'same') {
					if (cur) { edits.push(cur); cur = null; }
					pos++;
				} else {
					cur ??= { s: pos, e: pos, lines: [] };
					if (d.type === 'del') cur.e = ++pos;
					else cur.lines.push(d.text);
				}
			}
			if (cur) edits.push(cur);
			return edits;
		}
		/** Do two base-coordinate hunks touch the same base lines? An insertion
		 * (s === e) overlaps a replacement only strictly inside it, and another
		 * insertion only at the very same position — so a line added right after a
		 * paragraph the other side rewrote still merges instead of conflicting. */
		const editsOverlap = (p, q) => {
			const pe = p.s === p.e;
			const qe = q.s === q.e;
			if (pe && qe) return p.s === q.s;
			if (pe) return q.s < p.s && p.s < q.e;
			if (qe) return p.s < q.s && q.s < p.e;
			return p.s < q.e && q.s < p.e;
		};
		/** Three-way merge of line-based text. base → disk and base → mine are diffed
		 * separately; hunks that touch different base lines are both kept, a cluster
		 * of hunks from BOTH sides sharing base lines is one conflict and keeps
		 * `mine` (unless both sides changed them identically). Returns { text, conflicts }. */
		function merge3(base, disk, mine) {
			const B = splitLines(base);
			const all = [
				...diffEdits(base, disk).map((e) => ({ ...e, side: 'disk' })),
				...diffEdits(base, mine).map((e) => ({ ...e, side: 'mine' })),
			].sort((p, q) => p.s - q.s || p.e - q.e);
			// group into clusters of mutually overlapping hunks; sorted by start, so
			// each hunk only has to be tested against the cluster still open
			const clusters = [];
			for (const e of all) {
				const open = clusters[clusters.length - 1];
				if (open && open.some((m) => editsOverlap(m, e))) open.push(e);
				else clusters.push([e]);
			}
			let conflicts = 0;
			let pos = 0; // next base line still to be emitted
			let text = '';
			const copyTo = (end) => { text += B.slice(pos, end).join(''); pos = end; };
			for (const c of clusters) {
				copyTo(c[0].s);
				const start = pos;
				const end = c.reduce((e, x) => Math.max(e, x.e), start);
				// one side's version of base lines [start, end)
				const render = (side) => {
					let out = '';
					let at = start;
					for (const e of c) {
						if (e.side !== side) continue;
						out += B.slice(at, e.s).join('') + e.lines.join('');
						at = e.e;
					}
					return out + B.slice(at, end).join('');
				};
				const mineText = render('mine');
				const diskText = render('disk');
				const untouched = B.slice(start, end).join('');
				if (mineText === diskText || diskText === untouched) text += mineText; // the disk left these lines alone, or changed them exactly like me
				else if (mineText === untouched) text += diskText; // only the disk changed them
				else { conflicts += 1; text += mineText; } // both changed them, differently: keep mine and flag the place
				pos = end;
			}
			copyTo(B.length);
			return { text, conflicts };
		}
		/** Render a diffLines() result as unified-diff text: `@@ -a,b +c,d @@` hunks
		 * with `context` unchanged lines around each change. */
		function unifiedDiff(diff, context = 3) {
			const out = [];
			const range = (at, count) => (count === 0 ? `${at},0` : count === 1 ? `${at + 1}` : `${at + 1},${count}`); // GNU form: an empty range names the line before, a single line drops the count
			let a = 0; // 0-based numbers of the next a-line / b-line behind diff[i]
			let b = 0;
			let i = 0;
			while (i < diff.length) {
				if (diff[i].type === 'same') { if (diff[i].type !== 'add') a++; if (diff[i].type !== 'del') b++; i++; continue; }
				const first = Math.max(0, i - context);
				let last = i; // last changed entry of the hunk: absorb later changes that sit within 2 * context unchanged lines
				for (let j = i + 1; j < diff.length; j++) {
					if (diff[j].type === 'same') continue;
					if (j - last - 1 > 2 * context) break;
					last = j;
				}
				const stop = Math.min(diff.length, last + context + 1); // exclusive hunk end
				// the hunk opens `context` unchanged lines before entry i: back the
				// counters up to its head, then walk them through it
				a -= i - first;
				b -= i - first;
				const head = { a, b };
				let aCount = 0;
				let bCount = 0;
				const lines = [];
				for (let k = first; k < stop; k++) {
					const d = diff[k];
					if (d.type !== 'add') { aCount++; a++; }
					if (d.type !== 'del') { bCount++; b++; }
					const nl = d.text.endsWith('\n');
					lines.push(`${d.type === 'add' ? '+' : d.type === 'del' ? '-' : ' '}${d.text}${nl ? '' : '\n'}`);
					if (!nl) lines.push('\\ No newline at end of file\n');
				}
				out.push(`@@ -${range(head.a, aCount)} +${range(head.b, bCount)} @@\n`, ...lines);
				i = stop;
			}
			return out.join('');
		}
		// Test seam: the jsdom regression suite (tools/client-test.mjs) evaluates this
		// file as a black box and cannot reach factory-local functions.
		if (typeof window !== 'undefined') window.__docReaderDiff = { diffLines, merge3, unifiedDiff };

		/** v1.0.78: "the file changed on disk while you were editing" dialog. The body
		 * lists the differences between the DISK version and the editor's draft (the
		 * disk's own edits plus everything the draft changed), long unchanged runs
		 * collapsed. Bottom row: use the disk version / keep my draft / merge both
		 * (the merge re-reads the disk, so it never works from a stale snapshot). Above
		 * DIFF_MERGE_MAX_LINES changed lines it degrades to the two full texts and
		 * offers no merge. After a merge with conflicts it stays open and names the
		 * count until the user closes it. */
		function DiffOverlay({ state, t, onTakeDisk, onKeepMine, onMerge, onClose }) {
			const [openGaps, setOpenGaps] = useState(() => new Set()); // start indexes of the unchanged runs shown in full
			const copy = useCopyFeedback(t, t('panel.diffCopy')); // v2.0.2: "Copied" only once the clipboard has the text
			useEffect(() => {
				const onKey = (e) => { if (e.key === 'Escape') onClose(); };
				window.addEventListener('keydown', onKey);
				return () => { window.removeEventListener('keydown', onKey); };
			}, [onClose]);
			const ready = state.status === 'ready' && typeof state.mine === 'string' && typeof state.disk === 'string';
			const model = useMemo(() => {
				if (!ready) return null;
				const diff = diffLines(state.mine, state.disk);
				let adds = 0;
				let dels = 0;
				for (const d of diff) { if (d.type === 'add') adds++; else if (d.type === 'del') dels++; }
				return { diff, adds, dels, changed: adds + dels, tooLarge: adds + dels > DIFF_MERGE_MAX_LINES };
			}, [ready, state.mine, state.disk]);
			// display rows: the changed lines plus CONTEXT unchanged lines around them; a
			// longer unchanged run collapses into a clickable "N unchanged lines" row
			const rows = [];
			if (model && !model.tooLarge && model.changed > 0 && !state.done) {
				const CONTEXT = 3;
				const { diff } = model;
				for (let i = 0; i < diff.length;) {
					if (diff[i].type !== 'same') { rows.push({ kind: diff[i].type, text: diff[i].text }); i++; continue; }
					let j = i;
					while (j < diff.length && diff[j].type === 'same') j++;
					const head = i === 0 ? 0 : CONTEXT;
					const tail = j === diff.length ? 0 : CONTEXT;
					if (j - i <= head + tail || openGaps.has(i)) {
						for (let k = i; k < j; k++) rows.push({ kind: 'same', text: diff[k].text });
					} else {
						for (let k = i; k < i + head; k++) rows.push({ kind: 'same', text: diff[k].text });
						rows.push({ kind: 'gap', count: j - i - head - tail, at: i });
						for (let k = j - tail; k < j; k++) rows.push({ kind: 'same', text: diff[k].text });
					}
					i = j;
				}
			}
			const mono = { fontFamily: 'var(--dsw-font-mono, monospace)', fontSize: '12px', lineHeight: '18px' };
			const tint = {
				same: { color: 'var(--dsw-alias-label-secondary)' },
				del: { color: 'var(--dsw-alias-state-error-primary)', background: 'var(--dsw-alias-file-diff-deleted-bg)' },
				add: { color: 'var(--dsw-alias-state-success-primary)', background: 'var(--dsw-alias-file-diff-added-bg)' },
			};
			const note = { fontSize: '12.5px', lineHeight: 1.7, padding: '10px 12px', borderRadius: '8px', color: 'var(--dsw-alias-label-secondary)', background: 'var(--dsw-alias-bg-layer-2)' };
			const toggleGap = (at) => setOpenGaps((prev) => {
				const next = new Set(prev);
				if (next.has(at)) next.delete(at); else next.add(at);
				return next;
			});
			const fullText = (label, text, key) => h('div', { key, style: { display: 'flex', flexDirection: 'column', gap: '4px', minHeight: 0 } },
				h('div', { style: { fontSize: '12px', color: 'var(--dsw-alias-label-secondary)' } }, label),
				h('textarea', { readOnly: true, value: text, 'aria-label': label, 'data-doc-reader-diff-text': key, spellCheck: false,
					style: { flex: 1, minHeight: 0, resize: 'none', padding: '6px 8px', boxSizing: 'border-box', whiteSpace: 'pre', overflow: 'auto', outline: 'none', color: 'var(--dsw-alias-label-primary)', background: 'var(--dsw-alias-bg-layer-2)', border: '.5px solid var(--dsw-alias-border-l2)', borderRadius: '6px', ...mono } }));
			let body = null;
			if (state.done) {
				body = h('div', { role: 'alert', 'data-doc-reader-diff-merged': String(state.done.conflicts), style: { ...note, color: 'var(--dsw-alias-state-warn-primary)' } },
					state.done.conflicts > 0 ? t('panel.diffMergedConflicts').replace('{n}', String(state.done.conflicts)) : t('panel.diffMerged'),
					state.done.newer ? h('div', { 'data-doc-reader-diff-newer': '1', style: { marginTop: '6px' } }, t('panel.diffMergedNewer')) : null); // the file changed again while the dialog was open
			} else if (state.status === 'loading') body = h('div', { className: 'dr-load' }, t('panel.loading'));
			else if (!ready) body = h('div', { className: 'dr-error', role: 'alert', 'data-doc-reader-diff-error': '1' }, state.status === 'error' ? `${t('panel.diffLoadFailed')}: ${state.error ?? ''}` : t('panel.diffNoEditor'));
			else if (model.tooLarge) {
				body = h(React.Fragment, null,
					h('div', { role: 'alert', 'data-doc-reader-diff-toolarge': '1', style: { ...note, color: 'var(--dsw-alias-label-primary)', flex: 'none' } }, t('panel.diffTooLarge').replace('{n}', String(DIFF_MERGE_MAX_LINES))),
					h('div', { style: { flex: 1, minHeight: 0, display: 'grid', gridTemplateRows: '1fr 1fr', gap: '8px' } },
						fullText(t('panel.diffMine'), state.mine, 'mine'), fullText(t('panel.diffDisk'), state.disk, 'disk')));
			} else if (model.changed === 0) body = h('div', { 'data-doc-reader-diff-same': '1', style: note }, t('panel.diffNoChange'));
			else {
				body = h('div', { 'data-doc-reader-diff-body': '1', style: { flex: 1, minHeight: 0, overflow: 'auto', border: '.5px solid var(--dsw-alias-border-l2)', borderRadius: '8px', padding: '6px 0' } },
					rows.map((r, i) => (r.kind === 'gap'
						? h('button', { key: i, type: 'button', 'data-doc-reader-diff-gap': String(r.count), onClick: () => toggleGap(r.at),
							style: { display: 'block', width: '100%', border: 'none', padding: '2px 8px', fontSize: '11.5px', lineHeight: '18px', fontFamily: 'inherit', textAlign: 'center', cursor: 'pointer', color: 'var(--dsw-alias-label-tertiary)', background: 'var(--dsw-alias-bg-layer-2)' } },
							t('panel.diffGap').replace('{n}', String(r.count)))
						: h('div', { key: i, 'data-doc-reader-diff-row': r.kind, style: { display: 'flex', alignItems: 'flex-start', minHeight: '18px', padding: '0 8px', whiteSpace: 'pre-wrap', wordBreak: 'break-all', ...mono, ...tint[r.kind] } },
							h('span', { style: { flex: 'none', width: '14px', userSelect: 'none' } }, r.kind === 'del' ? '-' : r.kind === 'add' ? '+' : ''),
							h('span', { style: { flex: 1, minWidth: 0 } }, r.text.replace(/\r?\n$/, ''))))));
			}
			const mergeable = !!model && !model.tooLarge && model.changed > 0;
			return h('div', { 'data-doc-reader-overlay': '1', style: { position: 'fixed', inset: 0, background: 'rgba(0,0,0,.32)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 60 }, onClick: (e) => { if (e.target === e.currentTarget) onClose(); } },
				h('div', { style: { width: 'min(780px, 92vw)', maxHeight: '84vh', boxSizing: 'border-box', background: 'var(--dsw-alias-bg-layer-1)', border: '.5px solid var(--dsw-alias-border-l3)', borderRadius: '10px', padding: '16px', display: 'flex', flexDirection: 'column', gap: '10px', boxShadow: '0 12px 40px rgba(0,0,0,.3)' }, role: 'dialog', 'aria-label': t('panel.diffTitle'), 'data-doc-reader-diff': state.done ? 'done' : state.status },
					h('div', { style: { display: 'flex', alignItems: 'center', gap: '8px', fontSize: '13px', fontWeight: 600, flex: 'none' } },
						h('span', { style: { flex: 1, minWidth: 0 } }, t('panel.diffTitle')),
						!state.done && h(Btn, { title: t('panel.close'), onClick: onClose }, t('panel.close'))),
					!state.done && ready && model && h('div', { style: { fontSize: '12px', lineHeight: 1.6, color: 'var(--dsw-alias-label-secondary)', flex: 'none' } },
						t('panel.diffIntro'),
						model.changed > 0 && h('span', { style: { marginLeft: '12px', whiteSpace: 'nowrap' } },
							h('span', { 'data-doc-reader-diff-count': 'del', style: { color: tint.del.color } }, `- ${model.dels} ${t('panel.diffLegendDel')}`),
							' ',
							h('span', { 'data-doc-reader-diff-count': 'add', style: { color: tint.add.color } }, `+ ${model.adds} ${t('panel.diffLegendAdd')}`))),
					body,
					h('div', { style: { display: 'flex', justifyContent: 'flex-end', alignItems: 'center', gap: '6px', flexWrap: 'wrap', flex: 'none' } },
						state.done
							? h(Btn, { title: t('panel.close'), 'data-doc-reader-diff-done': '1', onClick: onClose }, t('panel.close'))
							: h(React.Fragment, null,
								copy.failure ? h('span', { className: 'dr-error', role: 'alert', 'data-doc-reader-diff-copy-failed': '1' }, copy.failure) : null,
								ready && model && h(Btn, { title: t('panel.diffCopy'), 'data-doc-reader-diff-copy': '1', onClick: () => copy.copy(unifiedDiff(model.diff)) }, copy.label),
								ready && h(Btn, { title: t('panel.diffTakeDisk'), 'data-doc-reader-diff-disk': '1', onClick: onTakeDisk }, t('panel.diffTakeDisk')),
								ready && h(Btn, { title: t('panel.diffKeepMine'), 'data-doc-reader-diff-mine': '1', onClick: onKeepMine }, t('panel.diffKeepMine')),
								mergeable && h(Btn, { title: t('panel.diffMerge'), 'data-doc-reader-diff-merge': '1', onClick: onMerge }, t('panel.diffMerge'))))));
		}

		// ---------- main panel ----------
		/** Panel-local translation: honor the language setting when it is not
		 * "follow DSH" — registered slots (sidebar label etc.) keep following
		 * the global locale since they are snapshotted at registration. */
		function makePanelT(base, lang) {
			if (!lang || lang === 'auto' || !LOCALES[lang]) return base;
			const dict = LOCALES[lang];
			return (key) => dict[key] ?? base(key);
		}

		/** The main panel. `contextMenus` (v1.0.81) is the host's context-menu service or
		 * null: with it, right-clicking the document opens the standard menu (the
		 * contribution is registered in apply()); without it the panel's own menu.
		 * `onOpenSession(sessionId)` (v1.0.82) opens a "related session". */
		/** v1.0.104: an error boundary around the reader panel. React 18 unmounts the WHOLE root when a render throws and
		 * nobody catches — inside DSH that is the entire window, not just the reader. Here the reader alone falls back to
		 * one line with a button that remounts it; a draft in localStorage is untouched. */
		class ReaderBoundary extends React.Component {
			constructor(props) { super(props); this.state = { error: null }; }
			static getDerivedStateFromError(error) { return { error }; }
			componentDidCatch(error, info) { console.error('[doc-reader] the reader panel crashed', error, info?.componentStack); }
			render() {
				const { error } = this.state;
				if (!error) return this.props.children;
				const { t } = this.props;
				return h('div', { className: 'dr-panel dr-panel-crashed', 'data-doc-reader-version': CLIENT_VERSION, 'data-doc-reader-crashed': '1' },
					h('div', { className: 'dr-error', role: 'alert' }, `${t('panel.crashed')} ${String(error?.message ?? error).slice(0, 160)}`),
					h('button', { type: 'button', className: 'dr-btn', onClick: () => this.props.onRetry() }, t('panel.reload')));
			}
		}
		const withReaderBoundary = (Component, t) => function ReaderPanelGuard() {
			const [nonce, setNonce] = useState(0);
			return h(ReaderBoundary, { key: nonce, t, onRetry: () => setNonce((n) => n + 1) }, h(Component, { key: nonce }));
		};
		function makeReaderPanel(t, contextMenus = null, onOpenSession = null) {
			return function ReaderPanel() {
				const [path, setPath] = useState(null);
				const [draft, setDraft] = useState('');
				// restored session (plugin re-entry): sidebar visibility comes back
				// immediately; the document + edit flag are consumed after mount
				const sessionRef = useRef(readJson(LS.session, {}));
				// notes root: resolved by the host config (default ~/Documents/我的笔记);
				// localStorage keeps the last known value as an offline fallback
				const [notesRoot, setNotesRoot] = useState(() => readJson(LS.notesRoot, null));
				useEffect(() => {
					fetch(CONFIG_URL).then((r) => r.json()).then((c) => {
						if (typeof c?.notesDir === 'string' && c.notesDir && c.notesDir !== notesRoot) {
							writeJson(LS.notesRoot, c.notesDir);
							setNotesRoot(c.notesDir);
						}
					}).catch(() => { /* host offline: keep the LS fallback */ });
					// eslint-disable-next-line react-hooks/exhaustive-deps
				}, []);
				const changeNotesDir = async (dir) => {
					try {
						const res = await fetch(CONFIG_URL, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ notesDir: dir }) });
						if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || `${res.status}`);
						// re-GET: the host returns the RESOLVED absolute path (default applied)
						const c = await fetch(CONFIG_URL).then((r) => r.json()).catch(() => null);
						const resolved = typeof c?.notesDir === 'string' && c.notesDir ? c.notesDir : dir;
						writeJson(LS.notesRoot, resolved);
						setNotesRoot(resolved);
						flash(`${localT('panel.saved')}: ${resolved}`);
					} catch (e) {
						flash(`${localT('panel.saveFailed')}: ${e.message}`);
					}
				};
				const sessionEditRef = useRef(sessionRef.current.editing === true);
				const [showSide, setShowSide] = useState(() => sessionRef.current.showSide !== false);
				// stable callbacks for the memoized sidebar (inline arrows would re-render it on every keystroke)
				const openBrowse = useCallback(() => setBrowse({}), []);
				const collapseSide = useCallback(() => setShowSide(false), []);
				const [browse, setBrowse] = useState(null); // null | { dir? } — the file browser overlay
				const [settings, setSettings] = useLiveSettings(); // v1.0.129: follows the standard settings page too
				const localT = useMemo(() => makePanelT(t, settings.lang), [settings.lang]);
				const [showSettings, setShowSettings] = useState(false);
				const [sidebarModel, setSidebarModel] = useState(null);
				const [contentSideVisible, setContentSideVisible] = useState(() => sessionRef.current.contentSideVisible !== false);
				// v1.0.88: the ONE document whose content column starts collapsed although the
				// preference says "visible" — a brand-new note (open(p, { edit: true })). An
				// outline of nothing and the "related sessions" of a file born this second are
				// dead weight beside an empty page. One-shot per document and never persisted:
				// the preference itself is untouched and applies again as soon as another
				// document is opened (spent in the [path] effect below).
				const [sideHiddenFor, setSideHiddenFor] = useState(null);
				const [sidebarVisible, setSidebarVisible] = useState(true);
				const [status, setStatus] = useState('');
				const [wordCount, setWordCount] = useState(null); // v1.0.118: the draft's word count, reported by the text views — shown centered in the status bar
				const [recentVersion, setRecentVersion] = useState(0);
				const [renaming, setRenaming] = useState(null); // { pending }
				const flashTimerRef = useRef(null);
				const flash = useCallback((message) => {
					setStatus(message);
					clearTimeout(flashTimerRef.current);
					if (message && message !== LOCALES.zh['panel.loading']) {
						flashTimerRef.current = setTimeout(() => setStatus(''), 3200);
					}
				}, []);
				useEffect(() => () => clearTimeout(flashTimerRef.current), []);
				const copyText = useLatestCopy(); // v2.0.2 (third review): the copies started from the panel itself (toolbar, selection bar, own menu) report only the last one — and not once the panel is gone
				// v1.0.89: a translation endpoint an older build kept in the client settings is handed
				// to the Host as soon as the panel opens — not only when settings are opened, so
				// translation does not silently fall back to the official endpoint in between.
				useEffect(() => {
					let alive = true;
					void handOverLegacyEndpoint({ keepOnRefusal: true }).then((outcome) => {
						if (!alive || !outcome) return;
						if (outcome.ok) { if (!outcome.already) flash(localT('panel.endpointMigrated')); return; } // a refusal stays parked: the settings form shows it, the next open retries
						const worded = outcome.reason !== 'unreachable' && outcome.reason !== 'network';
						const why = String(outcome.reason).replace(/^自定义翻译端点未被接受:\s*/u, ''); // the flash already says "not taken over"
						flash(`${localT(worded ? 'panel.endpointMigrateRefused' : 'panel.endpointMigratePending')}${worded ? `: ${why}` : ''}`);
					});
					return () => { alive = false; };
				}, []);

				const [trip, setTrip] = useState(null);
				const openSeqRef = useRef(0);
				const pathRef = useRef(null);
				pathRef.current = path;
				const lastOpenPathRef = useRef(null);
				const open = useCallback(async (p, opts) => {
					if (!kindOf(p)) { flash(`${localT('panel.error')}: ${localT('panel.unsupported')}`); return; }
					// verify the file exists before touching the recent list so dead
					// entries (e.g. pre-rename leftovers) cannot resurrect themselves
					const seq = ++openSeqRef.current; // a newer open() must win over a slower older probe
					try {
						const probe = await fetch(FILE_URL(p), { method: 'HEAD' });
						if (seq !== openSeqRef.current) return;
						if (!probe.ok) {
							const detail = await probe.json().catch(() => ({}));
							flash(`${localT('panel.error')}: ${detail.error || localT('panel.notFound')}`);
							sessionEditRef.current = false; // v1.0.129 (the fourth review): the restored session's edit flag must not leak into the NEXT document opened
							return;
						}
					} catch (e) {
						if (seq !== openSeqRef.current) return;
						flash(`${localT('panel.error')}: ${e.message}`);
						sessionEditRef.current = false;
						return;
					}
					if (opts?.restore) { drRestoreStreak += 1; if (drRestoreStreak > 2) { sessionEditRef.current = false; return; } } else drRestoreStreak = 0; // v1.0.129: a document that crashed the panel twice in a row on reload is not reopened a third time
					// Commit navigation only after the winning HEAD succeeds.
					setTrip(opts?.backlink || (opts?.returnTo ? { restore: opts.returnTo } : null));
					if (opts?.returnTo) { setSideHiddenFor(null); setContentSideVisible(true); }
					drPendingAnchor = opts?.anchor ? { path: p, id: String(opts.anchor) } : null; // v1.0.94: `[[Note#Heading]]` — the view scrolls once it has rendered
										pushRecent(p, getSettings().recentLimit);
										setRecentVersion((v) => v + 1);
										lastOpenPathRef.current = p;
										setPath(p);
										setDraft(p);
										setSidebarModel(null);
					// v1.0.88 (rename): the document on screen is about to be replaced by its own
					// new name while it is being EDITED. The stash only updates 800 ms after the
					// last keystroke, so the newest words used to stay behind under the old name
					// (and the reader fell back into reading mode). Carry the draft as it is NOW,
					// mark the old editor clean — its unmount then stashes nothing — and stay in
					// edit mode.
					if (opts?.keepEditing && editingRef.current) {
						const live = aiEditorRef.current?.getText?.();
						if (typeof live === 'string' && live !== aiEditorRef.current?.getBase?.()) writeJson(LS.draft(p), drStash(live, aiEditorRef.current?.getBase?.() ?? null));
						else removeDraft(p);
						aiEditorRef.current?.discard?.();
						sessionEditRef.current = true;
					}
					if (opts?.carryHiddenFrom) setSideHiddenFor((cur) => (cur === opts.carryHiddenFrom ? p : cur)); // a collapse still in force follows the renamed document
					setPath(p);
					setDraft(p);
					if (opts?.edit) {
						sessionEditRef.current = true;
						setSideHiddenFor(p); // brand-new file: start writing at once, the content column out of the way
						// v1.0.88: the same path is open already (a note deleted from the tree and
						// recreated under its old name). Nothing would remount: this note would stay
						// a reader and the armed edit flag would leak into the NEXT document opened.
						// Remount explicitly; the [path, reloadKey] effect below retires the flag.
						if (pathRef.current === p) setReloadKey((k) => k + 1);
					}
				}, [flash]);

				// consume handoff requests from other panels ("open in reader")
				const openRef = useRef(open);
				openRef.current = open;
				// live snapshots for the unmount save below
				const showSideRef = useRef(showSide); showSideRef.current = showSide;
				const contentSideRef = useRef(contentSideVisible); contentSideRef.current = contentSideVisible;
				useEffect(() => {
					let restoring = false;
					notifyReaderOpen = () => {
						const p = pendingReaderOpen;
						pendingReaderOpen = null;
						if (p) void openRef.current(p, restoring ? { restore: true } : undefined);
						restoring = false;
					};
					// restored session: reopen the last document unless another panel
					// already requested a handoff (explicit requests always win)
					if (!pendingReaderOpen) {
						const last = sessionRef.current.path;
						if (typeof last === 'string' && kindOf(last)) { pendingReaderOpen = last; restoring = true; }
					}
					if (drStashFailedPending) { drStashFailedPending = false; setTimeout(() => flash(localT('panel.draftStashFailed')), 500); } // v1.0.129: the stash the last panel could not write
					notifyReaderOpen(); // pick up a request that arrived before mount
					// on unmount (plugin/panel exit): remember the live state so the
					// next entry resumes where the user left off
					return () => {
						notifyReaderOpen = () => {};
						writeJson(LS.session, {
							path: pathRef.current,
							showSide: showSideRef.current,
							contentSideVisible: contentSideRef.current,
							editing: editingRef.current,
						});
					};
				}, []);

				// v1.0.81: consume "browse this folder" requests (official context menu →
				// requestReaderBrowse): the file browser overlay opens at that directory
				useEffect(() => {
					notifyReaderBrowse = () => {
						const dir = pendingReaderBrowse;
						pendingReaderBrowse = null;
						if (typeof dir === 'string' && dir) setBrowse({ dir });
					};
					notifyReaderBrowse(); // pick up a request that arrived before mount
					return () => { notifyReaderBrowse = () => {}; };
				}, []);

				// global shortcut (Cmd/Ctrl+Shift+O): focus + select the path input
				useEffect(() => {
					const focusPath = () => {
						focusPathRequested = false;
						const input = document.querySelector('.dr-panel .dr-path');
						if (input) { try { input.focus(); input.select?.(); } catch { /* detached */ } }
					};
					window.addEventListener('doc-reader:focus-path', focusPath);
					if (focusPathRequested) setTimeout(focusPath, 60); // mounted after the shortcut fired
					return () => { window.removeEventListener('doc-reader:focus-path', focusPath); };
				}, []);

				// ---------- live integration with the host ----------
				// report the opened document (agent chat context + /doc recent list)
				useEffect(() => {
					if (typeof path !== 'string') return undefined;
					void fetch(ACTIVE_URL, {
						method: 'POST', headers: { 'content-type': 'application/json' },
						body: JSON.stringify({ path }),
					}).catch(() => { /* host offline: reader keeps working */ });
					return undefined;
				}, [path]);

				// SSE: external disk changes auto-reload (or show a conflict bar while
				// editing); {type:'open'} broadcasts come from the /doc slash command
				const [reloadKey, setReloadKey] = useState(0);
				const [externalChange, setExternalChange] = useState(null); // { path }
				const editingRef = useRef(false);
				const onEditingChange = useCallback((flag) => { editingRef.current = !!flag; }, []);
				useEffect(() => {
					if (typeof EventSource !== 'function') return undefined; // tests/older hosts
					const es = new EventSource(EVENTS_URL(typeof path === 'string' ? path : null));
					es.onmessage = (event) => {
						let ev;
						try { ev = JSON.parse(event.data); } catch { return; }
						if (!ev || typeof ev.type !== 'string') return;
						if (ev.type === 'open' && typeof ev.path === 'string' && ev.path !== pathRef.current) {
							void openRef.current(ev.path);
						} else if (ev.type === 'change' && ev.path === pathRef.current) {
							if (editingRef.current) setExternalChange({ path: ev.path, at: Date.now() });
							else {
								setExternalChange(null);
								setReloadKey((k) => k + 1);
								flash(localT('panel.reloadedFromDisk'));
							}
						} else if (ev.type === 'change') {
							// v1.0.76: a note the plugin itself wrote (chat "save as note", /note, the
							// `note` tool) — the notes tree must show it
							setRecentVersion((v) => v + 1);
						}
					};
					return () => { es.close(); };
				}, [path, localT, flash]);
				const reloadFromDisk = (ask = true) => {
					// v1.0.90: an unsaved draft is about to be thrown away
					const live = aiEditorRef.current;
					if (ask && editingRef.current && live && typeof live.getText === 'function' && live.getText() !== (typeof live.getBase === 'function' ? live.getBase() : live.getText())
						&& !window.confirm(localT('panel.reloadConfirm'))) return;
					if (typeof path === 'string') removeDraft(path); // reload means: discard my draft
					// v1.0.78: the remount below runs the editor's unmount cleanup, which stashes
					// an unsaved draft — the very draft being discarded here; the next "Edit" then
					// restored what the user had just thrown away. Mark it clean first (the
					// adapter is null while reading; this runs while editing only).
					aiEditorRef.current?.discard?.();
					setExternalChange(null);
					setReloadKey((k) => k + 1);
				};

				// ---------- selection → "quote to chat" floating button ----------
				// Mirrors the transcript quote action: pick text in the rendered
				// document, get one button, click to drop a blockquote into the
				// conversation composer (clipboard fallback when no composer).
				const contentRef = useRef(null);
				const [quoteAt, setQuoteAt] = useState(null); // { x, y }
				useEffect(() => {
					if (typeof document === 'undefined' || typeof document.addEventListener !== 'function') return undefined;
					let timer = null;
					const update = () => {
						if (timer) clearTimeout(timer);
						timer = setTimeout(() => {
							timer = null;
							const content = contentRef.current;
							if (!content) { setQuoteAt(null); return; }
							// edit mode: the selection lives inside a textarea — invisible to
							// window.getSelection, so read the active editable and anchor the bar
							// at the selection end via the offscreen mirror measurement
							if (editingRef.current) {
								const editable = activeEditableSelection();
								const el = editable?.el;
								if (el && content.contains(el) && editable.text.trim() && editable.text.trim().length <= 4000) {
									const box = el.getBoundingClientRect();
									const point = measureTextareaPoint(el, el.value, el.selectionEnd);
									if (box && point) {
										const x = box.left + Math.min(Math.max(point.left, 12), Math.max(box.width - 12, 12));
										setQuoteAt({ x: Math.round(x), y: Math.round(box.top + point.top - (el.scrollTop || 0)) });
										return;
									}
								}
								setQuoteAt(null); return;
							}
							let sel = null;
							try { sel = window.getSelection(); } catch { sel = null; }
							const text = sel ? String(sel.toString() ?? '') : '';
							if (!sel || sel.isCollapsed || !text.trim() || text.trim().length > 4000) { setQuoteAt(null); return; }
							const node = sel.anchorNode;
							const el = node ? (node.nodeType === 1 ? node : node.parentNode) : null;
							if (!el || !content.contains(el)) { setQuoteAt(null); return; }
							// Range.getBoundingClientRect is missing on some hosts (jsdom);
							// fall back to the anchor element's box, then to 0,0
							let rect = null;
							try {
								const range = sel.rangeCount > 0 ? sel.getRangeAt(0) : null;
								if (range && typeof range.getBoundingClientRect === 'function') rect = range.getBoundingClientRect();
								else if (el && typeof el.getBoundingClientRect === 'function') rect = el.getBoundingClientRect();
							} catch { rect = null; }
							if (!rect) { setQuoteAt(null); return; }
							setQuoteAt({ x: Math.round(rect.left + rect.width / 2), y: Math.round(rect.top) });
						}, 120);
					};
					document.addEventListener('selectionchange', update);
					return () => { document.removeEventListener('selectionchange', update); if (timer) clearTimeout(timer); };
				}, []);
				const quoteNow = async () => {
					const editable = activeEditableSelection();
					let sel = null;
					try { sel = window.getSelection(); } catch { sel = null; }
					const text = editable ? editable.text : (sel ? String(sel.toString() ?? '') : '');
					setQuoteAt(null);
					if (editable) { try { editable.el.setSelectionRange(editable.el.selectionEnd, editable.el.selectionEnd); } catch { /* fine */ } }
					if (!text.trim() || typeof path !== 'string') return;
					const outcome = await quoteSelectionToChat(displayName, text);
					try { sel?.removeAllRanges?.(); } catch { /* fine */ }
					flash(outcome === 'chat' ? localT('panel.quotedToChat') : outcome === 'copied' ? localT('panel.quoteCopied') : localT('panel.quoteFailed'));
				};

				// ---------- content context menu ----------
				const [ctxMenu, setCtxMenu] = useState(null); // { x, y, selection }
				const openContextMenu = (e) => {
					if (editingRef.current) { if (e.target.closest?.('a[href]')) e.preventDefault(); return; } // keep the native menu while editing — but not on a link (its "open link" items bypass the whitelist; v1.0.90)
					let sel = null;
					try { sel = window.getSelection(); } catch { sel = null; }
					const selection = (sel ? String(sel.toString() ?? '') : '').trim().slice(0, 2000);
					e.preventDefault();
					// v1.0.81: with the host's context-menu service this is the standard menu (its
					// actions are the contribution registered in apply()). The selection travels in
					// the target value, so nothing depends on what the open menu does to the DOM
					// selection. Without a selection AND without an open document there is nothing
					// to offer: no menu at all
					if (contextMenus) {
						if (!selection && typeof path !== 'string') return;
						let opened = false;
						try { contextMenus.open({ kind: SELECTION_MENU_KIND, value: { text: selection, path: typeof path === 'string' ? path : null, name: displayName } }, { x: e.clientX, y: e.clientY }); opened = true; } catch { opened = false; }
						if (opened) return; // the service failed to open: the reader's own menu
					}
					const x = Math.min(e.clientX, (typeof window !== 'undefined' && window.innerWidth ? window.innerWidth - 190 : e.clientX));
					setCtxMenu({ x, y: e.clientY, selection });
				};
				useEffect(() => {
					if (!ctxMenu) return undefined;
					const onDown = (e) => { if (!e.target?.closest?.('.dr-ctxmenu')) setCtxMenu(null); };
					const close = () => setCtxMenu(null);
					window.addEventListener('mousedown', onDown);
					window.addEventListener('resize', close);
					return () => { window.removeEventListener('mousedown', onDown); window.removeEventListener('resize', close); };
				}, [ctxMenu]);
				// selection translation via the optional Host translator bridge
				const [translateState, setTranslateState] = useState(null); // { status, text?, error? }
				// Capture the editing session and draft revision before this selection leaves the editor.
				const aiEditorRef = useRef(null);
				const aiJobIdRef = useRef(0);
				const [aiJob, setAiJob] = useState(null);
				const startAi = () => {
					const adapter = aiEditorRef.current;
					const picked = adapter?.getSelection?.() ?? null;
					const revision = adapter?.getDraftRevision();
					if (!adapter?.owner || typeof path !== 'string' || !picked?.text.trim() || typeof revision !== 'number') return;
					if (adapter.getText().slice(picked.start, picked.end) !== picked.text) return;
					setQuoteAt(null);
					setAiJob({
						id: ++aiJobIdRef.current, path, owner: adapter.owner, revision,
						text: picked.text, selection: { start: picked.start, end: picked.end },
						before: adapter.before ? String(adapter.before(picked.start, AI_BEFORE_CHARS) ?? '') : '', title: displayName,
					});
				};
				// v1.0.78: "view changes" on the conflict bar — the disk version relative to
				// the draft, then use-disk / keep-mine / merge-both. Baseline and draft come
				// from the live editor adapter (as in startAi), the disk text from the Host.
				const [diffState, setDiffState] = useState(null); // { status: loading|ready|error, path, base, mine, disk?, error?, done? }
				// A dialog about one file must not survive into another one (chat handoffs, /doc
				// and the shortcut can all switch documents underneath it): its buttons would
				// decide — or discard the unsaved draft — of whatever is open now (review finding).
				useEffect(() => { setDiffState(null); setExternalChange(null); }, [path]);
				const diffLiveRef = useRef(null);
				diffLiveRef.current = diffState;
				const openDiff = () => {
					if (typeof path !== 'string') return;
					const adapter = aiEditorRef.current;
					const mine = typeof adapter?.getText === 'function' ? adapter.getText() : null;
					setDiffState({ status: 'loading', path, base: typeof adapter?.getBase === 'function' ? adapter.getBase() : '', mine });
					fetchFile(path, 'text')
						.then((disk) => setDiffState((s) => (s && s.status === 'loading' ? { ...s, status: 'ready', disk: drToLf(disk), diskRaw: disk } : s))) // v1.0.104: the diff compares LF with LF; the raw disk text stays for the merge's new baseline
						.catch((e) => setDiffState((s) => (s && s.status === 'loading' ? { ...s, status: 'error', error: e?.message ?? String(e) } : s)));
				};
				const applyMerge = async () => {
					const adapter = aiEditorRef.current;
					if (!diffState || diffState.path !== path) { if (diffState) setDiffState(null); return; } // another document is open now
					const mine = typeof adapter?.getText === 'function' ? adapter.getText() : diffState?.mine;
					if (typeof diffState.disk !== 'string' || typeof mine !== 'string') return;
					// the file may have been written again while the dialog was open: merge against
					// what is on disk NOW. A failed re-read is an error — never a reason to fall
					// back to the snapshot, which belongs to another moment (review finding).
					const diskRaw = typeof path === 'string' ? await fetchFile(path, 'text').catch(() => null) : null;
					if (diffLiveRef.current !== diffState) return; // closed meanwhile: leave the draft alone
					if (typeof diskRaw !== 'string') { setDiffState((s) => (s ? { ...s, status: 'error', error: localT('panel.diffLoadFailed') } : s)); return; }
					const disk = drToLf(diskRaw); // v1.0.104: the base and the draft are LF — a CRLF disk differed on EVERY line, the merge reported the whole file as one conflict and the other side's changes were lost
					const base = typeof adapter?.getBase === 'function' ? adapter.getBase() : diffState.base;
					const merged = merge3(base, disk, mine);
					const newer = diskRaw !== diffState.diskRaw;
					if (merged.text === disk) { setDiffState(null); reloadFromDisk(); return; } // nothing of the draft differs from the merge: a plain reload
					if (typeof adapter?.setText !== 'function' || !adapter.setText(merged.text, diskRaw)) { // the raw disk text is the new baseline (its line endings are the file's)
						setDiffState(null);
						flash(`${localT('panel.error')}: ${localT('panel.diffNoEditor')}`);
						return;
					}
					setExternalChange(null); // the draft now carries the disk changes, and the disk version is its baseline
					if (merged.conflicts > 0) setDiffState((s) => (s ? { ...s, done: { conflicts: merged.conflicts, newer } } : s)); // keep the notice up until it is acknowledged
					else { setDiffState(null); flash(localT(newer ? 'panel.diffMergedNewer' : 'panel.diffMerged')); }
				};
				const lastTranslateTextRef = useRef('');
				const runTranslate = (text) => {
					lastTranslateTextRef.current = text;
					setTranslateState({ status: 'loading' });
					const s = getSettings();
					fetch(TRANSLATE_URL, {
						method: 'POST', headers: { 'content-type': 'application/json' },
						body: JSON.stringify({
							text, targetLanguage: s.translateTarget || 'zh-Hans',
							...(s.translateEngine === 'dsh' ? { engine: 'dsh', provider: s.translateProvider || undefined, model: s.translateModel || undefined } : {}),
						...(s.translateEngine === 'google' ? { engine: 'google' } : {}), // v1.0.89: the endpoint is Host config, validated there — never sent by the client
						}),
					})
						.then(async (res) => { const d = await res.json().catch(() => ({})); if (!res.ok) throw new Error(d.error || `${res.status}`); return d; })
						.then((d) => setTranslateState({ status: 'ready', text: String(d.text ?? ''), source: text, engineLabel: d.engine === 'dsh' ? (getSettings().translateModel || 'DSH') : d.engine === 'google' ? 'Google' : undefined }))
						.catch((e) => setTranslateState({ status: 'error', error: e.message }));
				};
				const searchInDoc = (term) => {
					const input = contentRef.current?.querySelector('.dr-viewbar input[type="search"], .dr-viewbar input[type="text"]');
					if (!input) { flash(localT('panel.searchUnavailable')); return; }
					try {
						const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
						setter.call(input, term);
						input.dispatchEvent(new window.Event('input', { bubbles: true }));
						input.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
						input.focus?.();
					} catch { flash(localT('panel.searchUnavailable')); }
				};

				// v1.0.81: the standard context menu's "search in document" / "translate" and its
				// status notes are chosen OUTSIDE the panel (the contribution lives in apply()).
				// They park a request (requestPanelAction) and this bridge runs the panel's own
				// function — on mount for a request that arrived earlier, otherwise at once
				const panelActionsRef = useRef(null);
				panelActionsRef.current = { searchInDoc, runTranslate, flash };
				useEffect(() => {
					notifyPanelAction = () => {
						const action = pendingPanelAction;
						pendingPanelAction = null;
						const live = panelActionsRef.current;
						if (!action || !live) return;
						if (action.type === 'search' && typeof action.term === 'string' && action.term) live.searchInDoc(action.term);
						else if (action.type === 'translate' && typeof action.text === 'string' && action.text) live.runTranslate(action.text);
						else if (action.type === 'flash' && typeof action.message === 'string' && action.message) live.flash(action.message);
					};
					notifyPanelAction(); // pick up a request that arrived before mount
					return () => { notifyPanelAction = () => {}; };
				}, []);

				const renameFile = useCallback(async (from, name) => {
					if (!name || !name.trim()) return;
					setRenaming({ pending: true });
					try {
						const res = await fetch(RENAME_URL, {
							method: 'POST',
							headers: { 'content-type': 'application/json' },
							body: JSON.stringify({ path: from, name: name.trim() }),
						});
						const data = await res.json().catch(() => ({}));
						if (!res.ok) throw new Error(data.error || `${res.status}`);
						migratePathKeys(from, data.path); // v1.0.129: the recent list, the position and an unsaved draft
						setRecentVersion((v) => v + 1);
						flash(`${localT('panel.renameDone')}: ${data.path.slice(data.path.lastIndexOf('/') + 1)}` + drWikiFlash(data.wiki, localT)); // v1.0.102
						// never override a newer explicit open. v1.0.88: an edit session and a collapse
						// still in force follow the document to its new name
						if (pathRef.current === from && lastOpenPathRef.current === from) open(data.path, { keepEditing: true, carryHiddenFrom: from });
					} catch (e) {
						flash(`${localT('panel.renameFailed')}: ${e.message}`);
					} finally {
						setRenaming(null);
					}
				}, [flash, open]);

				const kind = typeof path === 'string' ? kindOf(path) : null;
				const displayName = typeof path === 'string' ? path.slice(path.lastIndexOf('/') + 1) : '';
				const stem = displayName.includes('.') ? displayName.slice(0, displayName.lastIndexOf('.')) : displayName;

				// title rename UI
				const [renameDraft, setRenameDraft] = useState('');
				const [renameActive, setRenameActive] = useState(false);
				const renameCancelledRef = useRef(false);
				// toolbar hover explanations are dark side-anchored bubbles (the
				// platform's own sidebar-toggle pattern), vertically centered on
				// the hovered button. The right-side icons share ONE fixed hint
				// slot: every bubble's right border sits EXACTLY on the path
				// input's right border (product requirement — confirmed), so the
				// position never depends on which icon is hovered. The anchor
				// reads the input ref, backed by a live DOM re-query so a
				// mid-remount hover can never degrade to button-hugging. The
				// left-most rename button anchors to its RIGHT, 8px past it.
				const pathInputRef = useRef(null);
				const { hoverProps: sideHover } = useTip('left');
				const { hoverProps: renameHover } = useTip('right');
				const iconHint = (text) => sideHover(text, (el) => pathInputRef.current ?? el?.closest?.('.dr-toolbar')?.querySelector('.dr-path'));

				const startRename = () => {
					if (typeof path !== 'string' || renaming?.pending) return;
					renameCancelledRef.current = false; // stale cancel flag would swallow the next commit
					setRenameDraft(stem);
					setRenameActive(true);
					flash(localT('panel.renamePrompt'));
				};

				// the restored edit flag applies only to the FIRST view mount after
				// re-entry; every later open starts in reading mode as usual
				// (skip the mount run itself: the restored path arrives only
				// AFTER mount, via the async open probe). reloadKey rides along for the
				// same-path reopen in open(): that remount is no path change, but the edit
				// flag it consumed must still be retired (v1.0.88).
				const sessionPathTouchedRef = useRef(false);
				useEffect(() => {
					if (!sessionPathTouchedRef.current) { sessionPathTouchedRef.current = true; return; }
					sessionEditRef.current = false;
					setSideHiddenFor((cur) => (cur === path ? cur : null)); // the collapsed-on-open note was left: its override is spent (v1.0.88)
				}, [path, reloadKey]);
				const expandBtn = (cls) => h('button', {
					className: cls ? `dr-side-toggle ${cls}` : 'dr-side-toggle', 'data-doc-reader-side-expand': '1',
					'aria-label': localT('panel.toggleSide'), // v1.0.125: no native title — the view bar's row shows the instant bubble
					onClick: () => setShowSide(true),
				}, Glyph.sidebar(14));
				// v1.0.82: related sessions — only for a document inside the notes library
				const relatedPath = insideRoot(path, notesRoot) ? path : null;
				// v1.0.88: a brand-new note starts with the column collapsed whatever the preference says;
				// the expand button ends that (and shows the column as usual)
				const sideShown = contentSideVisible && sideHiddenFor !== path;
				const hasColumn = !!(sidebarModel || relatedPath);
				// v1.0.89: collapsed, the column leaves an expand toggle in the VIEWBAR (ViewBar
				// renders it after the notes-sidebar toggle) — no floating button over the text
				const tocToggle = hasColumn && !sideShown
					? h('button', { className: 'dr-side-toggle dr-toc-expand', 'aria-label': localT('panel.outline'), onClick: () => { setSideHiddenFor(null); setContentSideVisible(true); } }, Glyph.chevron(12)) // v1.0.124: the glyph is an SVG, centered by the flex box
					: null;
				const viewProps = {
					path, settings, t: localT, onStatus: flash, onSidebar: setSidebarModel, onOpen: open, onWordCount: setWordCount,
					externalConflict: externalChange?.path === path,
					mention: trip?.to === path ? trip.mention : null,
					returnScroll: trip?.restore?.from === path ? trip.restore.scrollTop : undefined,
					// v1.0.90: a save that found the disk changed raises the conflict bar (diff / merge / reload / keep editing)
					onConflict: (p) => { if (typeof p === 'string') setExternalChange({ path: p, at: Date.now() }); },
					autoEdit: sessionEditRef.current,
					// the content column: the view's outline / page list, plus the related
					// sessions of a library note — which alone justify the column when the
					// view reports no outline
					sidebar: hasColumn && sideShown
						? h(ContentSidebar, { model: sidebarModel, t, onCollapse: () => setContentSideVisible(false), relatedPath, onOpenSession, onOpenFile: open,
							restore: trip?.restore?.from === path ? trip.restore : null, onRestored: () => setTrip(null) })
						: null,
				};
				return h(AiEditorCtx.Provider, { value: aiEditorRef },
				h('div', { className: 'dr-panel', 'data-doc-reader-version': CLIENT_VERSION },
					h('style', null, CSS),
					h('div', { className: 'dr-toolbar' },
						h('span', { className: 'dr-logo' }, Glyph.logo(16), localT('panel.title')),
						trip && trip.to === path && h('button', { type: 'button', className: 'dr-btn', 'data-bl-return': '1',
							onClick: () => open(trip.from, { returnTo: trip }) }, '← ' + localT('panel.blReturn')),
						typeof path === 'string' && h('span', { className: 'dr-rename' },
							renameActive
								? h(RenameInput, {
									value: renameDraft, stem,
									onChange: (v) => setRenameDraft(v),
									onCommit: () => {
										setRenameActive(false);
										if (renameCancelledRef.current) { renameCancelledRef.current = false; return; }
										if (renameDraft.trim() && renameDraft.trim() !== stem) void renameFile(path, renameDraft);
									},
									onCancel: () => { renameCancelledRef.current = true; setRenameActive(false); },
								})
									: h('button', {
										className: 'dr-rename-btn', 'aria-label': localT('panel.renameFile'),
										onClick: startRename,
										onDoubleClick: startRename,
										...renameHover(localT('panel.renameFile')),
									}, h('span', { className: 'dr-rename-name' }, displayName), Glyph.pencil())),
						h('input', {
							className: 'dr-path', ref: pathInputRef, value: draft, placeholder: localT('panel.placeholder'), spellCheck: false,
							onChange: (e) => setDraft(e.target.value),
							onKeyDown: (e) => { if (e.key === 'Enter' && !e.isComposing && e.keyCode !== 229) open(draft.trim()); },
						}),
						h(Btn, {
							title: localT('panel.copyPath'), icon: true, instantTip: true,
							'data-doc-reader-copy-path': '1', disabled: typeof path !== 'string',
							onClick: () => {
								if (typeof path !== 'string') return;
								// copy the OPEN file's path, not the (possibly edited) input draft
								void copyText(path).then((ok) => { if (ok !== null) flash(localT(ok ? 'panel.copied' : 'panel.copyFailed')); }); // v2.0.2: "Copied" only once the clipboard has the path
							},
							...iconHint(localT('panel.copyPath')),
						}, Glyph.copy(14)),
						h(Btn, { title: localT('panel.toggleSide'), icon: true, instantTip: true, onClick: () => setShowSide((v) => !v), pressed: showSide, ...iconHint(localT('panel.toggleSide')) }, Glyph.sidebar(14)),
						h(Btn, { title: localT('panel.settings'), icon: true, instantTip: true, onClick: () => setShowSettings(true), ...iconHint(localT('panel.settings')) }, Glyph.sliders(14))),
					externalChange && h('div', { className: 'dr-external', role: 'alert' },
						h('span', { className: 'dr-external-msg' }, localT('panel.externalChanged')),
						h('button', { className: 'dr-btn', title: localT('panel.viewDiff'), 'data-doc-reader-diff-open': '1', onClick: openDiff }, localT('panel.viewDiff')), // v1.0.78: see the changes, then take disk / keep mine / merge
						h('button', { className: 'dr-btn', onClick: reloadFromDisk }, localT('panel.reloadNow')),
						h('button', { className: 'dr-btn', onClick: () => { setExternalChange(null); if (settings?.autosave === true && aiEditorRef.current?.getConflict?.()) flash(localT('panel.autosavePaused')); } }, localT('panel.keepEditing'))), // v1.0.104: the conflict is still there — autosave stands back until it is resolved; it used to go silent for the rest of the session
					h('div', { className: 'dr-body' },
						h('div', { className: showSide ? 'dr-side' : 'dr-side-hidden' },
							h(NotesSidebar, { key: notesRoot ?? 'notes', t: localT, onOpen: open, onFlash: flash, version: recentVersion, settings, onBrowse: openBrowse, root: notesRoot, onCollapse: collapseSide })),
					h('div', { className: 'dr-content', ref: contentRef, onContextMenu: openContextMenu },
						h(SideExpandCtx.Provider, { value: !showSide ? expandBtn('') : null },
						path === null
							? h(React.Fragment, null,
								!showSide && expandBtn('dr-side-float'), // no viewbar in the empty state: float top-left
								h('div', { className: 'dr-empty' }, Glyph.logo(44), h('span', null, localT('panel.dropHint'))))
							: h(TocExpandCtx.Provider, { value: tocToggle }, h(View, { ...viewProps, onEditingChange, key: `${path}#${reloadKey}` }))))),
					quoteAt && typeof path === 'string' && h(SelectionBar, {
						at: quoteAt, t: localT,
						...(editingRef.current ? { onAi: () => { startAi(); } } : {}), // v1.0.75: inline AI edit needs an editor selection
...(editingRef.current && typeof aiEditorRef.current?.format === 'function' ? { onFormat: (kind) => { aiEditorRef.current.format(kind); } } : {}), // v1.0.90: the format buttons run in the focused editor
						onQuote: () => { void quoteNow(); },
						copyText, // v2.0.2 (third review): the bar's copy goes through the panel's token
						onCopy: (ok) => { flash(localT(ok ? 'panel.copied' : 'panel.copyFailed')); }, // v2.0.2: the bar's copy reports whether the clipboard took it
						onSearch: (text) => { searchInDoc(text); },
						onTranslate: (text) => { runTranslate(text); },
					}),
					ctxMenu && h('div', { className: 'dr-ctxmenu', style: { left: ctxMenu.x, top: ctxMenu.y }, 'data-doc-reader-menu': '1' },
						ctxMenu.selection ? h('button', {
							onClick: () => { const s = ctxMenu.selection; setCtxMenu(null); void quoteSelectionToChat(displayName, s).then((r) => { flash(r === 'chat' ? localT('panel.quotedToChat') : r === 'copied' ? localT('panel.quoteCopied') : localT('panel.quoteFailed')); }); },
						}, localT('panel.quoteToChat')) : null,
						ctxMenu.selection ? h('button', {
							onClick: () => { const s = ctxMenu.selection; setCtxMenu(null); void copyText(s).then((ok) => { if (ok !== null) flash(localT(ok ? 'panel.copied' : 'panel.copyFailed')); }); },
						}, localT('panel.menuCopy')) : null,
						ctxMenu.selection ? h('button', {
							onClick: () => { const s = ctxMenu.selection; setCtxMenu(null); searchInDoc(s); },
						}, localT('panel.menuSearchInDoc')) : null,
						ctxMenu.selection ? h('button', {
							onClick: () => { const s = ctxMenu.selection; setCtxMenu(null); runTranslate(s); },
						}, localT('panel.translate')) : null,
						typeof path === 'string' ? h('button', {
							onClick: () => { setCtxMenu(null); void fetch(REVEAL_URL(path)).catch(() => {}); },
						}, localT('panel.revealInFinder')) : null),
					typeof path === 'string' && h('div', { className: 'dr-status' },
						h('span', { className: 'dr-status-msg', 'aria-live': 'polite' }, status), // v1.0.118: the live region is the message alone — the count changes on every typing pause and must not be announced each time
						// v1.0.118 (a reader's request): the word count moved here from the toolbar — centered on the version's line
						wordCount ? h('span', { className: 'dr-status-words', 'data-doc-reader-words': '1', title: localT('panel.wordCountTitle') }, drWordCountText(wordCount, settings, localT)) : null, // v1.0.121: with or without the characters, as set
						// v1.0.51: the build version is ALWAYS visible (bottom-right)
						// — the webview has a history of serving a stale client.js
						// across refreshes; one glance answers "old code or real bug"
						h('span', { className: 'dr-status-ver', style: { opacity: 0.75 } }, `v${CLIENT_VERSION}`)),
					translateState && h(TranslateOverlay, { state: translateState, onClose: () => setTranslateState(null), t: localT, engineLabel: translateState.engineLabel, onRetry: () => { if (lastTranslateTextRef.current) runTranslate(lastTranslateTextRef.current); } }),
				aiJob && h(AiEditOverlay, { key: aiJob.id, job: aiJob, settings, liveRef: aiEditorRef, pathRef, t: localT, onClose: () => setAiJob(null),
					onModel: (value) => { const next = { ...settings, aiModel: value }; setSettings(next); writeJson(LS.settings, next); },
					onApplied: () => { setAiJob(null); flash(localT('panel.aiApplied')); } }),
				diffState && h(DiffOverlay, { state: diffState, t: localT,
					onTakeDisk: () => { const same = diffState?.path === path; setDiffState(null); if (same) reloadFromDisk(false); }, // never reload (and discard a draft of) another document
					onKeepMine: () => {
					// v1.0.90: keeping the draft means it WINS. The disk version becomes the baseline, so the next
					// save writes the draft over it — the button used to only close the dialog, and the next save
					// hit the very same 409 again (only "merge both" ever let the user save).
					const adapter = aiEditorRef.current;
					if (diffState && diffState.path === path && typeof diffState.disk === 'string' && adapter) {
						if (typeof adapter.rebase === 'function') adapter.rebase(diffState.diskRaw); // v1.0.129: the raw disk text — the LF copy made every later save of a CRLF file a 409
						else adapter.setText?.(typeof adapter.getText === 'function' ? adapter.getText() : '', diffState.disk);
						flash(localT('panel.keptMineUnsaved'));
					}
					setDiffState(null);
					setExternalChange(null);
				},
					onMerge: applyMerge, onClose: () => setDiffState(null) }),
				showSettings && h(SettingsOverlay, { settings, setSettings, onClose: () => setShowSettings(false), t: localT, notesDir: notesRoot ?? '', onNotesDir: (d) => { void changeNotesDir(d); } }),
					browse && h(BrowseOverlay, {
						t, version: recentVersion,
						initialDir: browse.dir,
						onOpen: (p, opts) => { setBrowse(null); void open(p, opts); },
						onClose: () => setBrowse(null),
					})));
			};
		}

		/** Office deck/spreadsheet: Host converts to PDF via the official
		 * libreoffice-kit, then rendering reuses the battle-tested PdfView. */
		function OfficeView(props) {
			const { path, t } = props;
			const [state, setState] = useState({ status: 'loading' });
			useEffect(() => {
				let alive = true;
				const controller = new AbortController();
				setState({ status: 'loading' });
				fetch(`${ROUTE}/convert?path=${encodeURIComponent(path)}`, { signal: controller.signal })
					.then(async (res) => {
						const data = await res.json().catch(() => ({}));
						if (!res.ok) throw new Error(data.error || `${res.status}`);
						return data;
					})
					.then((data) => { if (alive && typeof data.pdfPath === 'string') setState({ status: 'ready', pdfPath: data.pdfPath }); })
					.catch((e) => { if (alive && e?.name !== 'AbortError') setState({ status: 'error', message: e.message }); });
				return () => { alive = false; controller.abort(); };
			}, [path]);
			if (state.status === 'error') return h('div', { className: 'dr-error' }, `${t('panel.error')}: ${state.message}`);
			if (state.status !== 'ready') return h('div', { className: 'dr-load' }, t('panel.converting'));
			return h(PdfView, { ...props, path: state.pdfPath });
		}

		// Dispatch by file kind; every prop is forwarded, so a view opts into what it
		// uses. `readOnly` (v1.0.80, the right-sidebar tab) is read by the two text
		// views: no edit button, and edit mode is never entered automatically.
		function View(props) {
			const kind = kindOf(props.path);
			if (kind === 'office') return h(OfficeView, props);
			if (kind === 'markdown') return h(MarkdownView, props);
			if (kind === 'text') return h(TextView, props);
			if (kind === 'image') return h(ImageView, props);
			if (kind === 'pdf') return h(PdfView, props);
			if (kind === 'docx') return h(DocxView, props);
		if (kind === 'epub') return h(EpubView, props);
		if (kind === 'html') return h(HtmlView, props);
			return h('div', { className: 'dr-error' }, props.t('panel.unsupported'));
		}

		function PanelIcon({ size }) {
			return Glyph.logo(size ?? 18);
		}

		// ---------- embedded dictionaries ----------
		const STRINGS = {
			en: {
				meta: { title: 'Notes Reader', description: 'Read local documents and manage Markdown notes in a dedicated panel.' },
				panel: {
					title: 'Notes Reader', toggleSide: 'Toggle notes sidebar', placeholder: 'Type an absolute local file path and press Enter…',
					open: 'Open', browse: 'Open file', newTitle: 'New file / folder', notes: 'My notes', newNote: 'New note', notesNewFolder: 'New folder in notes', setNotesDir: 'Notes folder', notesDirHint: 'empty = default ~/Documents/我的笔记', chooseDirBtn: 'Choose…', pickThisDir: 'Choose this folder', deleteNote: 'Delete', deleteConfirm: 'Delete this note? This cannot be undone.', imgUnsupported: 'Unsupported image type (png/jpg/jpeg/gif/webp/bmp only)', imgTooLarge: 'Image exceeds the 10MB limit', imgFailed: 'Image insert failed', imgCleaned: 'cleaned {n} unreferenced image(s)', deleteFolder: 'Delete folder', deleteFolderConfirm: 'Delete folder "{name}" and everything in it ({files} files, {dirs} subfolders)? This cannot be undone.', deleted: 'Deleted', renamed: 'Renamed', moved: 'Moved', moveDuplicate: 'A note or folder named "{name}" already exists there — nothing was moved', opFailed: 'Operation failed', notesLevelCap: 'Folders support at most 3 levels', notesEmpty: 'No notes yet', notesEmptyHint: 'Create a folder or a note to get started:', notesFolderEmpty: '(empty)', createMd: 'New Markdown', createTxt: 'New text file', createDir: 'New folder', created: 'Created', createFailed: 'Create failed', recent: 'Recent files', recentEmpty: 'No files opened yet',
					clearRecent: 'Clear recent files', removeRecent: 'Remove from recent', revealInFinder: 'Reveal in file manager',
					error: 'Cannot open', unsupported: 'Unsupported file type', notFound: 'File not found',
					loading: 'Loading…', loadingPdf: 'Loading PDF…', emptyDir: 'No readable files in this folder',
					outline: 'Outline', pages: 'Pages', page: 'Page',
					search: 'Search', searchPrev: 'Previous match', searchNext: 'Next match', searching: 'Searching…', noMatches: 'No matches',
					searchTruncated: 'Too many matches — highlighting the first 5000 only',
					retryHint: 'close and reopen the file to retry',
					searchPrevShort: 'Prev', fontSmaller: 'Smaller font', fontBigger: 'Larger font', fontReset: 'Reset font size',
					prevPage: 'Previous page', nextPage: 'Next page',
					zoomIn: 'Zoom in', zoomOut: 'Zoom out', zoomReset: 'Reset zoom (100%)',
					rotateLeft: 'Rotate left 90°', rotateRight: 'Rotate right 90°', fitWindow: 'Fit window', fitWidth: 'Fit width',
					pdfRenderFailed: 'Page failed to render', pdfSearchDisabled: 'PDF text search is off (Settings)',
					docxTooLarge: 'DOCX too large to render (>100MB)', docxRendered: 'DOCX rendered', dropHint: 'Paste a supported file path above to open it',
					renameFile: 'Rename file', renamePrompt: 'Type a new name, then press Enter', renameDone: 'Renamed', renameFailed: 'Rename failed',
					editDocument: 'Edit', exitEdit: 'Exit edit', saved: 'Saved', saveFailed: 'Save failed', bigTextEdit: 'Over 2M characters — editing may feel sluggish', setLanguage: 'Language', setRightTabAll: 'Take over every document format in the right sidebar', setRightTabAllHint: 'On: links to documents (PDF, Markdown, Word, HTML, EPUB, text, Office) open in the reader tab beside the conversation; pictures keep the built-in preview. Off: only EPUB does, everything else uses the built-in preview.', langAuto: 'Follow DSH', noChanges: 'No changes to save', unsavedConfirm: 'Discard unsaved changes?', draftRestored: 'Unsaved draft restored', draftRestoredChanged: 'Unsaved draft restored — the file changed on disk meanwhile; review the changes before saving', saveTimeout: 'Saving timed out — the Host did not answer; try again',  saveConflictRebased: 'File changed on disk — rebased. Save again to overwrite, or exit to discard.', resizeSidebar: 'Drag to resize sidebar', openInReader: 'Open in reader', commandSearch: 'Search', commandRecent: 'Recent docs', listTruncated: 'List truncated at 2000 entries', mdPlainMode: 'Large document — plain text mode', editModeHint: 'Editing — Ctrl/Cmd+S to save', collapseSidebar: 'Collapse sidebar', settings: 'Settings', setFontSize: 'Base font size (10–28)', setLineHeight: 'Line height (1.2–2.4)', setMdWysiwyg: 'WYSIWYG Markdown editing', setListStyles: 'List level markers', listLevel: 'Level', listOrdered: 'Ordered', listBullet: 'Bullet',
					setRecentLimit: 'Recent files limit (5–200)', setPdfTextLayer: 'PDF text-layer search',
					setDocxBreakPages: 'DOCX page breaks', save: 'Save', cancel: 'Cancel', close: 'Close',
					searchMatchCase: 'Match case', searchReplace: 'Replace', replaceWith: 'Replace with', replaceOne: 'Replace', replaceAll: 'Replace all',
					wordCount: '{words} words · {chars} chars', wordCountTitle: 'Word count', frontMatter: 'Properties', setReadableWidth: 'Readable line length', setSideSpacing: 'Minimum side spacing of the text (20–300 px)', setSideSpacingHint: 'With "Readable line length" on, the text is centered and the margins may be wider; switch it off to get exactly this value (a very narrow panel gives less, to keep 240 px of text).', sideSpacingNow: 'In the panel as it is now: {n} px on either side.', setShowChars: 'Show the character count in the word count',
					setLineNumbers: 'Show line numbers', setLineNumbersHint: 'Line numbers at the left of the source editor and of the WYSIWYG editor, as in a code editor', wordCountWords: '{words} words', settingsGroups: 'Settings groups', settingsSearch: 'Search', settingsSearchLabel: 'Search settings', settingsSearchClear: 'Clear the search', settingsNoMatch: 'No setting matches "{q}".', editKeyListenShort: 'Press keys…', deleteManyConfirm: 'Delete the {n} selected items? Folders go with their contents.', deletedMany: 'Deleted {n} items', deleteManyTrashNote: 'Images and other non-note files among them go to the Trash on macOS and are deleted outright on other systems.', deleteImageConfirm: 'Delete this image? It goes to the Trash on macOS and is deleted outright on other systems.', deleteFileConfirm: 'Delete this file? It goes to the Trash on macOS and is deleted outright on other systems.', deletedTrashed: 'Deleted · moved to the Trash', trashedMany: '{n} of them moved to the Trash', errDeleteFailed: '{name} could not be deleted ({code}) and was left untouched — delete it in your file manager', editKeyListenHint: 'Esc cancels · Backspace restores the default', groupReading: 'Reading', groupEditing: 'Editing', groupNotes: 'Notes', groupLanguage: 'Language & translation', groupAi: 'AI writing notes', errUnsupportedType: 'The extension is not a readable type (keep .md / .txt …)', setMath: 'Formulas ($…$ and $$…$$, rendered by KaTeX)', setEditKeys: 'Editing shortcuts — these five collide with DSH on macOS, so they can be rebound', editKeyListen: 'Press the new keys… (Esc cancels, Backspace: default)', editKeyReset: 'Click to rebind; Backspace restores the default', editKeyNeedModifier: 'Use ⌘ or ⌃ in the combination — a bare key would be swallowed while typing', editKeyReserved: '{key} is DSH\'s own shortcut — choose another', editKeyTaken: '{key} already belongs to another command here', editKeyDuplicateLine: 'Duplicate line', editKeyQuote: 'Blockquote', setLinkPreview: 'Hover preview of linked notes', previewLoading: 'Loading…', previewTruncated: '… only the first 64K characters are shown — click the title to open the whole note', previewMissing: 'Nothing to preview here',
					saveConflict: 'The file changed on disk — review the changes before saving over them',
					fmtBold: 'Bold', fmtItalic: 'Italic', fmtStrike: 'Strikethrough', fmtCode: 'Inline code', fmtHighlight: 'Highlight', fmtLink: 'Link', wikiNotFound: '"{name}" — no note of that name in the notes library', insertMenu: 'Insert', insertDate: 'Date', insertTime: 'Time', insertDivider: 'Divider', insertCode: 'Code block', insertTable: 'Table (2 × 2)', insertTask: 'Task', insertQuote: 'Blockquote', insertLink: 'Link', insertCallout: 'Callout', insertLinkText: 'text', insertTemplate: 'Apply a template', templateListTitle: 'Templates', templateNone: 'The template folder holds no Markdown template', templateBack: 'Back', templateNeedFolder: 'Set the template folder (inside the notes library) in ⚙ first', insertCalloutTitle: 'Title', insertCol: 'Column', insertNoCaret: 'Put the caret where it should go first', setAutosave: 'Autosave (2 seconds after you stop typing)', setDailyDir: 'Folder for today\'s note', dailyDirPlaceholder: 'empty = the notes library itself', dailyNote: 'Today\'s note', autoSaved: 'Saved automatically', setTemplateDir: 'Template folder (in the notes library)', templateDirPlaceholder: 'e.g. templates', setDailyTemplate: 'Template for today\'s note (file name)', dailyTemplatePlaceholder: 'empty = an empty note', templateMissing: 'Template not found', dropTooLarge: 'The dropped file is over 10 MB', dropExists: 'A file of that name is already in assets/ — the link points at it', dropFailed: 'Could not add the dropped file', taskToggle: 'Task — Ctrl/Cmd+Shift+9', wwTooLarge: 'Over {limit}K characters — source editor', wwTooLargeTitle: 'The document is longer than the WYSIWYG limit (524,288 characters, by string length), so it opens in the source editor. The editing commands work there too.', keptMineUnsaved: 'Your draft is kept. Press Ctrl/Cmd+S to write it over the disk version.', reloadConfirm: 'Discard your unsaved changes and reload the file from disk?',
					reloadedFromDisk: 'Reloaded — file changed on disk', externalChanged: 'This file changed on disk while you are editing it', reloadNow: 'Reload from disk', keepEditing: 'Keep editing',
					viewDiff: 'View changes', diffTitle: 'The file changed on disk', diffIntro: 'Changes in the disk version, relative to your draft:', diffLegendDel: 'lines removed from the draft', diffLegendAdd: 'lines added by the disk version', diffGap: '⋯ {n} unchanged lines — click to show', diffTakeDisk: 'Use disk version', diffKeepMine: 'Keep my draft', diffMerge: 'Merge both', diffCopy: 'Copy diff', diffMine: 'My draft', diffDisk: 'Disk version', diffTooLarge: 'More than {n} changed lines — merging is off. Compare the two versions below, then use the disk version or keep your draft.', diffLoadFailed: 'Could not read the disk version', diffNoEditor: 'The editor is not available — use the disk version or keep editing', diffNoChange: 'No differences: the disk version matches your draft.', diffMerged: 'Merged the disk changes into the draft — not saved yet. Press Ctrl/Cmd+S to save.', diffMergedConflicts: '{n} conflict(s) — your version was kept there. Check these places, then save.', diffMergedNewer: 'The file changed again while the dialog was open — merged against the newest disk version.',
					rowConfig: 'Settings', cfgCtxInject: 'Inject active document outline into chat context', cfgCtxInjectHint: 'Lets the assistant see which document you are reading', cfgAutoReload: 'Auto-reload on external changes', cfgAutoReloadHint: 'Reload the reader when the file changes on disk', cfgTool: 'doc_reader agent tool', cfgToolHint: 'Let the assistant read local documents in chat', cfgCommand: '/doc slash command', cfgCommandHint: 'Open recent documents from the chat box', cfgOutlineCount: 'Outline entries injected', cfgNoteTool: 'Let the assistant write notes', cfgNoteToolHint: 'Lets the assistant create, append to and replace notes in your notes library (the note tool)', cfgNoteConfirm: 'Confirm before the assistant writes', cfgNoteConfirm_always: 'Every time', cfgNoteConfirm_first: 'First time per session', cfgNoteConfirm_never: 'Never', cfgNoteConfirmHint: 'Writes stay inside the notes library; an edited note is backed up first (kept 30 days)', translate: 'Translate', translating: 'Translating…', translationFailed: 'Translation failed', translateTitle: 'Translation', translateTarget: 'Translate into', retry: 'Retry', copied: 'Copied ✓', translateEngine: 'Translation engine', translateEngineBing: 'Bing (free, anonymous)', translateEngineGoogle: 'Google (free, anonymous)', translateEngineDsh: 'DSH model (configured provider)', translateModelLabel: 'Model', translateGoogleEndpointLabel: 'Google-compatible endpoint', translateGoogleEndpointHint: 'empty = translate.googleapis.com — any public https reverse proxy works', translateGoogleEndpointRule: 'Public https domain names only — IP addresses and names resolving to private or reserved addresses are refused, and nothing is stored. Checked again on every use; redirects are not followed.', endpointMigrated: 'The translation endpoint saved by an older version was moved into Settings (the Host stores and checks it now)', endpointMigrateRefused: 'The translation endpoint saved by an older version was not taken over — open ⚙ settings to fix it', endpointMigratePending: 'The translation endpoint saved by an older version could not be handed over yet — it is retried on the next open, or open ⚙ settings', translateCopy: 'Copy', aiEdit: 'AI edit', aiTitle: 'AI edit', aiModel: 'Model', aiModelDefault: 'DSH default model', aiMode: 'Instruction', aiMode_rewrite: 'Rewrite', aiMode_polish: 'Polish', aiMode_expand: 'Expand', aiMode_continue: 'Continue', aiMode_summarize: 'Summarize', aiMode_custom: 'Custom', aiInstructionPlaceholder: 'Describe what to do with this text', aiRun: 'Generate', aiRunning: 'Generating…', aiFailed: 'AI failed', aiReplace: 'Replace selection', aiInsert: 'Insert after selection', aiStale: 'The document or draft changed. You can copy any result or close this dialog and select the text again.', aiApplied: 'Applied the AI edit (Ctrl/Cmd+Z to undo)', aiEmptyInstruction: 'Describe what to do with the text first', saveAsNote: 'Save as note', noteSaving: 'Saving…', noteSavedOpen: 'Saved as note — click to open', noteSaveFailed: 'Could not save the note',
					openInMainPanel: 'Open in the reader panel', openInOfficialPreview: 'Open with the built-in preview', readInRightbar: 'Read in the right sidebar', quoteNoSelection: 'Select some text in the document first', pathUnresolved: 'Cannot determine the file location: the address carries no absolute path. Open it in the reader panel instead.', rightTabEmpty: 'Open a document to read it here', quoteToChat: 'Quote to chat', quotedToChat: 'Quoted into the chat input', quoteCopied: 'Quote copied — paste it into the chat', quoteFailed: 'Could not quote — copy manually', menuCopy: 'Copy', menuSearchInDoc: 'Search in document', copied: 'Copied', copyFailed: 'Copy failed — copy manually', copyPath: 'Copy file path', searchUnavailable: 'Search is not available in this view', atDocs: 'Recent documents', searchJumped: 'Searched in chapter', shortcutOpen: 'Open the doc reader and focus its path box', converting: 'Converting document…',
					menuBrowseFolder: 'Browse this folder in the reader', menuOpenFailed: 'Could not open it in the reader',
					blRefresh: 'Refresh',
					blPrevious: 'Showing previous results',
					blChanged: 'This entry has changed or moved. Showing the start of the list.',
					blPartial: 'Partial search',
					blEmptyPartial: 'No references found in the notes searched',
					blShown: 'Showing',
					blMore: 'Show next',
					blOverflow: 'Over 200 results. Only the first 200 are listed. Select a smaller notes folder to narrow the search.',
					blLegacy: 'First 200 results. The host did not report whether more exist.',
					bl_notIndexed: 'This note is not in the index. Check the folder, file access and scan limits.',
					bl_notNote: 'Backlinks are available for Markdown notes only.',
					bl_outside: 'Outside the notes folder',
					bl_noteLimit: '2,000-note limit',
					bl_entryLimit: 'Folder entry limit reached',
					bl_depthLimit: 'Folders beyond level 6 skipped',
					bl_unreadableDirs: 'Some folders were unreadable',
					bl_unreadableFiles: 'Some notes were unreadable',
					bl_tooLarge: 'Skipped notes over 2 MiB',
					bl_plainTooLong: 'Skipped notes over 65,536 UTF-16 units',
					bl_shortName: 'Note name too short for plain-text search',
					bl_truncated: 'Only part of the library was indexed',
					blReturn: 'Back to backlinks',
					blLost: 'Could not locate this mention. Search this note instead.',
					moveBlock: 'Move block',
					moveLine: 'Move line',
					movePara: 'Move paragraph',
					moveItem: 'Move item and children',
					moveList: 'Move entire list',
					moveByBlock: 'Drag by block',
					moveByLine: 'Drag by line',
					moveUp: 'Move up',
					moveDown: 'Move down',
					moveInvalid: 'Cannot move here',
					moveBoundary: 'This would change the Markdown structure',
					moveWhole: 'This line depends on another line. Move the paragraph instead.',
					moveStale: 'The note changed. Drag again.',
					moveUpload: 'The attachment was uploaded, but the note moved. Insert the link again.',
					moveDone: 'Moved. Undo to restore.',
					moveHint: 'Drag to move or click for options',
					relatedSessions: 'Related sessions', backlinks: 'Backlinks', wikiAc: 'Link a note', wikiLinksUpdated: '{n} links updated', wikiLinksMissed: '{n} links could not be updated', autosavePaused: 'Autosave is paused until this conflict is resolved (keep my changes / merge / reload)', draftStashFailed: 'The unsaved-changes stash could not be written (browser storage is full) — save your document', backlinksLoading: 'Looking for links to this note…', crashed: 'The reader ran into an error', reload: 'Reload the reader', backlinksEmpty: 'No note links to this one', backlinksUnavailable: 'Backlinks are unavailable right now', unlinkedMentions: 'Unlinked mentions', relatedLoading: 'Looking up related sessions…', relatedEmpty: 'No session mentions this note', relatedUnavailable: 'Related sessions are unavailable right now', untitledSession: 'Untitled session', relJustNow: 'Just now', relMinutesAgo: '{n} min ago', relHoursAgo: '{n} h ago', relDaysAgo: '{n} d ago', relHits: '{n} hits', settingsRepoTip: 'Project home on GitHub (opens in your browser)', settingsStar: 'Find it useful? Leave a star', settingsDone: 'Done', settingsInstant: 'Changes are saved immediately; the reader panel picks them up the next time it opens.', saving: 'Saving…', cardInvalid: 'The card content is invalid, so it cannot be saved as a note.', cardShowMore: 'Show more', cardShowLess: 'Show less', cardNoReply: 'No answer from the app — check the notes library before retrying.', cardContent: 'Note content', cardDismiss: 'Not now',
				},
			},
			zh: {
				meta: { title: '笔记阅读器', description: '在独立面板阅读本地文档,并管理「我的笔记」Markdown 笔记。' },
				panel: {
					title: '笔记阅读器', toggleSide: '展开/收起笔记侧栏', placeholder: '输入本地文件绝对路径后回车…',
					open: '打开', browse: '打开文件', newTitle: '新建文件/文件夹', notes: '我的笔记', newNote: '新建笔记', notesNewFolder: '新建文件夹', setNotesDir: '笔记存放路径', notesDirHint: '留空使用默认 ~/Documents/我的笔记', chooseDirBtn: '选择…', pickThisDir: '选择此目录', deleteNote: '删除', deleteConfirm: '删除该笔记?删除后不可恢复。', imgUnsupported: '不支持的图片格式(仅 png/jpg/jpeg/gif/webp/bmp)', imgTooLarge: '图片超过 10MB 上限', imgFailed: '图片插入失败', imgCleaned: '已清理 {n} 张未引用图片', deleteFolder: '删除文件夹', deleteFolderConfirm: '将删除文件夹「{name}」及其中 {files} 个文件、{dirs} 个子文件夹。删除后不可恢复,确定删除吗?', deleted: '已删除', renamed: '已重命名', moved: '已移动', moveDuplicate: '目标文件夹里已有同名的「{name}」,未移动', opFailed: '操作失败', notesLevelCap: '文件夹最多 3 级', notesEmpty: '还没有笔记', notesEmptyHint: '新建文件夹或笔记开始整理:', notesFolderEmpty: '(空)', createMd: '新建 Markdown', createTxt: '新建文本', createDir: '新建文件夹', created: '已创建', createFailed: '创建失败', recent: '最近文件', recentEmpty: '还没有打开过文件', openInReader: '在阅读器打开', commandSearch: '搜索', commandRecent: '最近文档',
					clearRecent: '清空最近文件', removeRecent: '从最近文件删除', revealInFinder: '在文件管理器中显示',
					error: '无法打开', unsupported: '不支持的文件类型', notFound: '文件不存在',
					loading: '加载中…', loadingPdf: '正在加载 PDF…', emptyDir: '此目录下没有可读文件',
					outline: '大纲', pages: '页面', page: '页',
					search: '搜索', searchPrev: '上一个', searchNext: '下一个', searching: '搜索中…', noMatches: '未找到匹配项',
					searchTruncated: '匹配过多，仅高亮前 5000 处',
					retryHint: '关闭后重新打开该文件即可重试',
					searchPrevShort: '上一个', fontSmaller: '缩小字号', fontBigger: '放大字号', fontReset: '重置字号',
					prevPage: '上一页', nextPage: '下一页',
					zoomIn: '放大', zoomOut: '缩小', zoomReset: '恢复 100%',
					rotateLeft: '左转 90°', rotateRight: '右转 90°', fitWindow: '适应窗口', fitWidth: '适应宽度',
					pdfRenderFailed: '页面渲染失败', pdfSearchDisabled: 'PDF 文本搜索已关闭(见设置)',
					docxTooLarge: 'DOCX 过大(>100MB)，无法渲染', docxRendered: 'DOCX 渲染完成', dropHint: '把支持的文件路径粘贴到上方打开',
					renameFile: '重命名文件', renamePrompt: '输入新名称后回车确认', renameDone: '已重命名', renameFailed: '重命名失败',
					editDocument: '编辑', exitEdit: '退出编辑', saved: '已保存', saveFailed: '保存失败', bigTextEdit: '超过 2M 字符，编辑可能会有点卡', setLanguage: '语言', setRightTabAll: '右栏接管全部格式', setRightTabAllHint: '开:对话里的文档链接(PDF、Markdown、Word、HTML、EPUB、文本、Office)都在右栏用阅读器打开,图片仍用官方预览;关:只有 EPUB 这样,其余用官方预览。', langAuto: '跟随 DSH', noChanges: '没有可保存的更改', unsavedConfirm: '放弃未保存的更改?', draftRestored: '已恢复上次未保存的草稿', draftRestoredChanged: '已恢复上次未保存的草稿；文件在此期间已被修改，保存前请先处理冲突', saveTimeout: '保存超时：Host 没有响应，请重试',  saveConflictRebased: '文件在磁盘上已变化，已用磁盘版本作为基线；再次保存将覆盖，退出编辑则放弃', resizeSidebar: '拖动调整侧栏宽度', openInReader: '用阅读器打开', listTruncated: '条目过多，仅显示前 2000 项', mdPlainMode: '大文档——纯文本模式', editModeHint: '编辑中 — Ctrl/Cmd+S 保存', collapseSidebar: '收起侧栏', settings: '设置', setFontSize: '基准字号(10–28)', setLineHeight: '行高(1.2–2.4)', setMdWysiwyg: 'Markdown 所见即所得编辑', setListStyles: '列表层级标记', listLevel: '层级', listOrdered: '有序', listBullet: '无序',
					setRecentLimit: '最近文件上限(5–200)', setPdfTextLayer: 'PDF 文本层搜索',
					setDocxBreakPages: 'DOCX 分页渲染', save: '保存', cancel: '取消', close: '关闭',
					searchMatchCase: '区分大小写', searchReplace: '替换', replaceWith: '替换为', replaceOne: '替换', replaceAll: '全部替换',
					wordCount: '{words} 字 · {chars} 字符', wordCountTitle: '字数统计', frontMatter: '属性', setReadableWidth: '可读行宽', setSideSpacing: '正文左右最小间距(20–300 像素)', setSideSpacingHint: '开着「可读行宽」时正文居中、留白可能更大;关掉可读行宽后就是所填的值(面板很窄时会自动收小)。', sideSpacingNow: '当前面板:两侧各留白 {n} 像素。', setShowChars: '字数统计显示字符数',
					setLineNumbers: '显示行号', setLineNumbersHint: '源码编辑器与所见即所得编辑器左侧显示行号(像代码编辑器)', wordCountWords: '{words} 字', settingsGroups: '设置分组', settingsSearch: '搜索设置项', settingsSearchLabel: '搜索设置项', settingsSearchClear: '清除搜索', settingsNoMatch: '没有与「{q}」相符的设置项', editKeyListenShort: '按下组合键…', deleteManyConfirm: '删除所选的 {n} 项？文件夹会连同里面的内容一起删除。', deletedMany: '已删除 {n} 项', deleteManyTrashNote: '其中的图片等非笔记文件:macOS 上移入废纸篓,其他系统直接删除。', deleteImageConfirm: '删除该图片?macOS 上移入废纸篓,其他系统直接删除。', deleteFileConfirm: '删除该文件?macOS 上移入废纸篓,其他系统直接删除。', deletedTrashed: '已删除 · 已移入废纸篓', trashedMany: '其中 {n} 项已移入废纸篓', errDeleteFailed: '无法删除「{name}」({code}),文件未动——请到文件管理器里删除', editKeyListenHint: 'Esc 取消 · 退格恢复默认', groupReading: '阅读', groupEditing: '编辑', groupNotes: '笔记', groupLanguage: '语言与翻译', groupAi: 'AI 写入笔记', errUnsupportedType: '扩展名不是可读类型（保留 .md / .txt 等）', setMath: '公式（$…$ 与 $$…$$，KaTeX 渲染）', setEditKeys: '编辑快捷键——这五条在 macOS 上和 DSH 自己的键冲突，可以改绑', editKeyListen: '按下新的组合键…（Esc 取消，退格恢复默认）', editKeyReset: '点击改绑；退格恢复默认', editKeyNeedModifier: '组合键里要有 ⌘ 或 ⌃——单独一个键会在打字时被吃掉', editKeyReserved: '{key} 是 DSH 自己的快捷键，换一个', editKeyTaken: '{key} 已经是这里另一条命令的键', editKeyDuplicateLine: '复制当前行', editKeyQuote: '引用', setLinkPreview: '悬停预览链接的笔记', previewLoading: '加载中…', previewTruncated: '…只显示前 64K 字符，点标题打开完整笔记', previewMissing: '这里没有可预览的内容',
					saveConflict: '磁盘上的文件有改动，请先查看差异或重载，再决定是否保存',
					fmtBold: '粗体', fmtItalic: '斜体', fmtStrike: '删除线', fmtCode: '行内代码', fmtHighlight: '高亮', fmtLink: '链接', wikiNotFound: '笔记库里没有找到「{name}」', insertMenu: '插入', insertDate: '日期', insertTime: '时间', insertDivider: '分隔线', insertCode: '代码块', insertTable: '表格(2 × 2)', insertTask: '任务', insertQuote: '引用', insertLink: '链接', insertCallout: '标注块', insertLinkText: '文字', insertTemplate: '套用模板', templateListTitle: '模板', templateNone: '模板文件夹里没有 Markdown 模板', templateBack: '返回', templateNeedFolder: '请先在 ⚙ 里设置模板文件夹（笔记库内）', insertCalloutTitle: '标题', insertCol: '列', insertNoCaret: '先把光标放到要插入的位置', setAutosave: '自动保存(停止输入 2 秒后)', setDailyDir: '今日笔记所在文件夹', dailyDirPlaceholder: '留空 = 笔记库根目录', dailyNote: '今日笔记', autoSaved: '已自动保存', setTemplateDir: '模板文件夹(笔记库内)', templateDirPlaceholder: '例如 模板', setDailyTemplate: '今日笔记的模板(文件名)', dailyTemplatePlaceholder: '留空 = 空笔记', templateMissing: '没有找到模板', dropTooLarge: '拖入的文件超过 10 MB', dropExists: 'assets/ 里已有同名文件，链接指向它', dropFailed: '拖入文件失败', taskToggle: '任务 — Ctrl/Cmd+Shift+9', wwTooLarge: '超过 {limit}K 字符 — 源码编辑器', wwTooLargeTitle: '文档超过了所见即所得的上限(按字符数计 524,288),改用源码编辑器;编辑命令在这里同样可用。', keptMineUnsaved: '已保留你的草稿。按 Ctrl/Cmd+S 保存就会覆盖磁盘上的版本。', reloadConfirm: '放弃未保存的改动，重新加载磁盘上的文件？',
					reloadedFromDisk: '文件在磁盘上已变更，已自动重载', externalChanged: '编辑中的文件已在磁盘上被修改', reloadNow: '重载磁盘版本', keepEditing: '继续编辑',
					viewDiff: '查看差异', diffTitle: '磁盘上的文件有改动', diffIntro: '磁盘上的新版本相对于你的草稿的改动:', diffLegendDel: '行将从草稿移除', diffLegendAdd: '行由磁盘版本新增', diffGap: '⋯ {n} 行未改动,点击展开', diffTakeDisk: '采用磁盘版', diffKeepMine: '保留我的草稿', diffMerge: '合并两者', diffCopy: '复制差异', diffMine: '我的草稿', diffDisk: '磁盘版本', diffTooLarge: '改动超过 {n} 行,不做合并。请在下方对照两个版本,再选择采用磁盘版或保留草稿。', diffLoadFailed: '读取磁盘版本失败', diffNoEditor: '编辑器不可用,可重载磁盘版或继续编辑', diffNoChange: '没有差异,磁盘版本与你的草稿一致。', diffMerged: '已把磁盘上的改动合并进草稿(尚未保存),按 Ctrl/Cmd+S 保存。', diffMergedConflicts: '{n} 处冲突,已保留你的版本。请检查这些位置后再保存。', diffMergedNewer: '查看期间磁盘文件又有变化,已按磁盘上的最新版本合并。',
					rowConfig: '设置', cfgCtxInject: '把当前文档大纲注入对话上下文', cfgCtxInjectHint: '让助手知道你正在阅读的文档', cfgAutoReload: '外部修改自动刷新', cfgAutoReloadHint: '文件在磁盘上变化时自动重载阅读器', cfgTool: 'doc_reader 对话工具', cfgToolHint: '让助手在对话中读取本地文档', cfgCommand: '/doc 斜杠命令', cfgCommandHint: '在输入框快速打开最近文档', cfgOutlineCount: '注入的大纲条数', cfgNoteTool: '允许 AI 写入笔记库', cfgNoteToolHint: '开启后对话中的助手可以新建、追加、替换笔记库里的笔记(工具名 note)', cfgNoteConfirm: 'AI 写入笔记前的确认', cfgNoteConfirm_always: '每次', cfgNoteConfirm_first: '每个会话首次', cfgNoteConfirm_never: '从不', cfgNoteConfirmHint: '写入范围仅限笔记库;改动已有笔记前会自动备份(保留 30 天)', translate: '翻译', translating: '翻译中…', translationFailed: '翻译失败', translateTitle: '翻译结果', translateTarget: '翻译目标语言', retry: '重试', copied: '已复制 ✓', translateEngine: '翻译引擎', translateEngineBing: '必应(免费匿名)', translateEngineGoogle: 'Google(免费匿名)', translateEngineDsh: 'DSH 模型(已配置的服务商)', translateModelLabel: '模型', translateGoogleEndpointLabel: 'Google 兼容端点', translateGoogleEndpointHint: '留空用 translate.googleapis.com,可填公网 https 反代', translateGoogleEndpointRule: '只接受公网 https 域名:IP 地址、解析到内网或保留地址的域名都会被拒绝,不会保存。每次使用时再校验一次,不跟随重定向。', endpointMigrated: '旧版本保存的翻译端点已迁到设置(现在由 Host 保存并校验)', endpointMigrateRefused: '旧版本保存的翻译端点未迁移——打开 ⚙ 设置修改', endpointMigratePending: '旧版本保存的翻译端点暂时无法迁移——下次打开时重试,或打开 ⚙ 设置', translateCopy: '复制', aiEdit: 'AI 编辑', aiTitle: 'AI 编辑', aiModel: '模型', aiModelDefault: '跟随 DSH 默认模型', aiMode: '指令', aiMode_rewrite: '改写', aiMode_polish: '润色', aiMode_expand: '扩写', aiMode_continue: '续写', aiMode_summarize: '总结要点', aiMode_custom: '自定义', aiInstructionPlaceholder: '描述你想怎么处理这段文字', aiRun: '生成', aiRunning: '生成中…', aiFailed: 'AI 处理失败', aiReplace: '替换选区', aiInsert: '插入选区之后', aiStale: '文档或草稿已变化。可以复制结果，或关闭对话框后重新选段。', aiApplied: '已应用 AI 修改(Ctrl/Cmd+Z 可撤销)', aiEmptyInstruction: '请先填写自定义指令', saveAsNote: '存为笔记', noteSaving: '保存中…', noteSavedOpen: '已存为笔记 — 点击打开', noteSaveFailed: '存为笔记失败',
					openInMainPanel: '在主面板打开', openInOfficialPreview: '用官方预览打开', readInRightbar: '在右栏阅读', quoteNoSelection: '请先在文档中选中要引用的文字', pathUnresolved: '无法确定文件位置：该地址不是绝对路径，请改用主面板打开', rightTabEmpty: '在对话里打开一个文档，即可在这里阅读', quoteToChat: '引用到对话', quotedToChat: '已引用到对话输入框', quoteCopied: '引用已复制，粘贴到对话输入框即可', quoteFailed: '引用失败，请手动复制', menuCopy: '复制', menuSearchInDoc: '在文档中搜索', copied: '已复制', copyFailed: '复制失败，请手动复制', copyPath: '复制文件路径', searchUnavailable: '当前视图不支持搜索', atDocs: '最近文档', searchJumped: '已跳转搜索', shortcutOpen: '打开文档阅读器并聚焦路径输入', converting: '正在转换文档…',
					menuBrowseFolder: '在阅读器中浏览此文件夹', menuOpenFailed: '无法在阅读器中打开',
					blRefresh: '刷新',
					blPrevious: '当前显示上次结果',
					blChanged: '原条目已变动，已回到列表顶部。',
					blPartial: '检索范围受限',
					blEmptyPartial: '已检索范围内未找到引用',
					blShown: '已显示',
					blMore: '再显示',
					blOverflow: '超过 200 条，仅列前 200 条。可在设置中选择更小的笔记目录缩小范围。',
					blLegacy: '已返回 200 条，宿主未说明是否还有更多。',
					bl_notIndexed: '笔记未收录，请检查目录、文件权限和检索范围。',
					bl_notNote: '仅 Markdown 笔记支持反向链接。',
					bl_outside: '不在笔记库内',
					bl_noteLimit: '最多检索 2,000 篇笔记',
					bl_entryLimit: '目录项达到上限',
					bl_depthLimit: '跳过超过 6 层的目录',
					bl_unreadableDirs: '部分目录无法读取',
					bl_unreadableFiles: '部分笔记无法读取',
					bl_tooLarge: '跳过大于 2 MiB 的笔记',
					bl_plainTooLong: '跳过超过 65,536 个 UTF-16 单元的笔记',
					bl_shortName: '笔记名过短，未检索普通提及',
					bl_truncated: '仅检索了部分笔记库',
					blReturn: '返回反向链接',
					blLost: '无法确认原提及位置，可在文内搜索。',
					moveBlock: '移动整块',
					moveLine: '移动本行',
					movePara: '移动整段',
					moveItem: '移动本项及子项',
					moveList: '移动整个列表',
					moveByBlock: '按块拖动',
					moveByLine: '按行拖动',
					moveUp: '上移',
					moveDown: '下移',
					moveInvalid: '此处不能放置',
					moveBoundary: '会改变原文结构，已取消移动',
					moveWhole: '存在跨行格式，请移动整段',
					moveStale: '笔记已变化，请重新拖动',
					moveUpload: '附件已上传，笔记顺序已改变，请重新插入链接',
					moveDone: '已移动，可撤销',
					moveHint: '拖动调整位置，点击打开菜单',
					relatedSessions: '相关会话', backlinks: '反向链接', wikiAc: '链接到笔记', wikiLinksUpdated: '已更新 {n} 处双链', wikiLinksMissed: '另有 {n} 处链接没能自动更新', autosavePaused: '自动保存已暂停，处理这次冲突后恢复（保留我的修改 / 合并 / 重载）', draftStashFailed: '未保存改动的暂存写不进去（浏览器存储已满），请及时保存', backlinksLoading: '正在查找链接到这里的笔记…', crashed: '阅读器出了错', reload: '重新加载阅读器', backlinksEmpty: '没有笔记链接到这里', backlinksUnavailable: '暂时无法查询反向链接', unlinkedMentions: '未链接的提及', relatedLoading: '正在查找相关会话…', relatedEmpty: '没有提到这篇笔记的会话', relatedUnavailable: '暂时无法查询相关会话', untitledSession: '未命名会话', relJustNow: '刚刚', relMinutesAgo: '{n} 分钟前', relHoursAgo: '{n} 小时前', relDaysAgo: '{n} 天前', relHits: '{n} 处命中', settingsRepoTip: '项目主页（GitHub，在浏览器中打开）', settingsStar: '觉得好用？点个 Star', settingsDone: '完成', settingsInstant: '改动立即保存，阅读器面板重新打开后生效。', saving: '保存中…', cardInvalid: '卡片内容无效，无法存为笔记。', cardShowMore: '展开', cardShowLess: '收起', cardNoReply: '没有收到应用的应答，重试前请先查看笔记库。', cardContent: '笔记内容', cardDismiss: '暂不',
				},
			},
			'zh-tw': {
				meta: { title: '筆記閱讀器', description: '在獨立面板閱讀本地文件,並管理「我的筆記」Markdown 筆記。' },
				panel: {
					title: '筆記閱讀器', toggleSide: '展開/收合筆記側欄', placeholder: '輸入本地文件絕對路徑後按 Enter…',
					open: '開啟', browse: '開啟文件', newTitle: '新增文件/資料夾', notes: '我的筆記', newNote: '新增筆記', notesNewFolder: '新增資料夾', setNotesDir: '筆記存放路徑', notesDirHint: '留空使用預設 ~/Documents/我的筆記', chooseDirBtn: '選擇…', pickThisDir: '選擇此目錄', deleteNote: '刪除', deleteConfirm: '刪除該筆記?刪除後無法復原。', imgUnsupported: '不支援的圖片格式(僅 png/jpg/jpeg/gif/webp/bmp)', imgTooLarge: '圖片超過 10MB 上限', imgFailed: '圖片插入失敗', imgCleaned: '已清理 {n} 張未引用圖片', deleteFolder: '刪除資料夾', deleteFolderConfirm: '將刪除資料夾「{name}」及其中的 {files} 個檔案、{dirs} 個子資料夾。刪除後無法復原,確定刪除嗎?', deleted: '已刪除', renamed: '已重新命名', moved: '已移動', moveDuplicate: '目標資料夾裡已有同名的「{name}」,未移動', opFailed: '操作失敗', notesLevelCap: '資料夾最多 3 層', notesEmpty: '還沒有筆記', notesEmptyHint: '新增資料夾或筆記開始整理:', notesFolderEmpty: '(空)', createMd: '新增 Markdown', createTxt: '新增文字檔', createDir: '新增資料夾', created: '已建立', createFailed: '建立失敗', recent: '最近文件', recentEmpty: '尚未開啟過文件', openInReader: '在閱讀器開啟', commandSearch: '搜尋', commandRecent: '最近文件',
					clearRecent: '清空最近文件', removeRecent: '從最近文件刪除', revealInFinder: '在檔案管理器中顯示',
					error: '無法開啟', unsupported: '不支援的文件類型', notFound: '文件不存在',
					loading: '載入中…', loadingPdf: '正在載入 PDF…', emptyDir: '此目錄下沒有可讀文件',
					outline: '大綱', pages: '頁面', page: '頁',
					search: '搜尋', searchPrev: '上一個', searchNext: '下一個', searching: '搜尋中…', noMatches: '未找到符合項',
					searchTruncated: '匹配過多，僅高亮前 5000 處',
					retryHint: '關閉後重新開啟該檔案即可重試',
					searchPrevShort: '上一個', fontSmaller: '縮小字號', fontBigger: '放大字號', fontReset: '重設字號',
					prevPage: '上一頁', nextPage: '下一頁',
					zoomIn: '放大', zoomOut: '縮小', zoomReset: '恢復 100%',
					rotateLeft: '左轉 90°', rotateRight: '右轉 90°', fitWindow: '適應視窗', fitWidth: '適應寬度',
					pdfRenderFailed: '頁面渲染失敗', pdfSearchDisabled: 'PDF 文字搜尋已關閉(見設定)',
					docxTooLarge: 'DOCX 過大(>100MB)，無法渲染', docxRendered: 'DOCX 渲染完成', dropHint: '把支援的文件路徑貼到上方開啟',
					renameFile: '重新命名文件', renamePrompt: '輸入新名稱後按 Enter 確認', renameDone: '已重新命名', renameFailed: '重新命名失敗',
					editDocument: '編輯', exitEdit: '退出編輯', saved: '已儲存', saveFailed: '儲存失敗', bigTextEdit: '超過 2M 字元，編輯可能會有點卡', setLanguage: '語言', setRightTabAll: '右欄接管全部格式', setRightTabAllHint: '開:對話裡的文件連結(PDF、Markdown、Word、HTML、EPUB、文字、Office)都在右欄用閱讀器開啟,圖片仍用內建預覽;關:只有 EPUB 這樣,其餘用內建預覽。', langAuto: '跟隨 DSH', noChanges: '沒有可儲存的變更', unsavedConfirm: '放棄未儲存的變更?', draftRestored: '已恢復上次未儲存的草稿', draftRestoredChanged: '已恢復上次未儲存的草稿；檔案在此期間已被修改，儲存前請先處理衝突', saveTimeout: '儲存逾時：Host 沒有回應，請重試',  saveConflictRebased: '檔案在磁碟上已變化，已用磁碟版本作為基線；再次儲存將覆蓋，退出編輯則放棄', resizeSidebar: '拖動調整側欄寬度', openInReader: '用閱讀器開啟', listTruncated: '條目過多，僅顯示前 2000 項', mdPlainMode: '大文件——純文字模式', editModeHint: '編輯中 — Ctrl/Cmd+S 儲存', collapseSidebar: '收起側欄', settings: '設定', setFontSize: '基準字號(10–28)', setLineHeight: '行高(1.2–2.4)', setMdWysiwyg: 'Markdown 所見即所得編輯', setListStyles: '列表層級標記', listLevel: '層級', listOrdered: '有序', listBullet: '無序',
					setRecentLimit: '最近文件上限(5–200)', setPdfTextLayer: 'PDF 文字層搜尋',
					setDocxBreakPages: 'DOCX 分頁渲染', save: '儲存', cancel: '取消', close: '關閉',
					searchMatchCase: '區分大小寫', searchReplace: '取代', replaceWith: '取代為', replaceOne: '取代', replaceAll: '全部取代',
					wordCount: '{words} 字 · {chars} 字元', wordCountTitle: '字數統計', frontMatter: '屬性', setReadableWidth: '可讀行寬', setSideSpacing: '內文左右最小間距(20–300 像素)', setSideSpacingHint: '開著「可讀行寬」時內文置中、留白可能更大;關掉可讀行寬後就是所填的值(面板很窄時會自動收小)。', sideSpacingNow: '目前面板:兩側各留白 {n} 像素。', setShowChars: '字數統計顯示字元數',
					setLineNumbers: '顯示行號', setLineNumbersHint: '原始碼編輯器與所見即所得編輯器左側顯示行號(像程式碼編輯器)', wordCountWords: '{words} 字', settingsGroups: '設定分組', settingsSearch: '搜尋設定項', settingsSearchLabel: '搜尋設定項', settingsSearchClear: '清除搜尋', settingsNoMatch: '沒有與「{q}」相符的設定項', editKeyListenShort: '按下組合鍵…', deleteManyConfirm: '刪除所選的 {n} 項？資料夾會連同裡面的內容一起刪除。', deletedMany: '已刪除 {n} 項', deleteManyTrashNote: '其中的圖片等非筆記檔案:macOS 上移入廢紙簍,其他系統直接刪除。', deleteImageConfirm: '刪除該圖片?macOS 上移入廢紙簍,其他系統直接刪除。', deleteFileConfirm: '刪除該檔案?macOS 上移入廢紙簍,其他系統直接刪除。', deletedTrashed: '已刪除 · 已移入廢紙簍', trashedMany: '其中 {n} 項已移入廢紙簍', errDeleteFailed: '無法刪除「{name}」({code}),檔案未動——請到檔案管理員裡刪除', editKeyListenHint: 'Esc 取消 · 退格恢復預設', groupReading: '閱讀', groupEditing: '編輯', groupNotes: '筆記', groupLanguage: '語言與翻譯', groupAi: 'AI 寫入筆記', errUnsupportedType: '副檔名不是可讀類型（保留 .md / .txt 等）', setMath: '公式（$…$ 與 $$…$$，KaTeX 渲染）', setEditKeys: '編輯快速鍵——這五條在 macOS 上和 DSH 自己的鍵衝突，可以改綁', editKeyListen: '按下新的組合鍵…（Esc 取消，退格恢復預設）', editKeyReset: '點擊改綁；退格恢復預設', editKeyNeedModifier: '組合鍵裡要有 ⌘ 或 ⌃——單獨一個鍵會在打字時被吃掉', editKeyReserved: '{key} 是 DSH 自己的快速鍵，換一個', editKeyTaken: '{key} 已經是這裡另一條命令的鍵', editKeyDuplicateLine: '複製目前行', editKeyQuote: '引用', setLinkPreview: '懸停預覽連結的筆記', previewLoading: '載入中…', previewTruncated: '…只顯示前 64K 字元，點標題開啟完整筆記', previewMissing: '這裡沒有可預覽的內容',
					saveConflict: '磁碟上的檔案有變動，請先查看差異或重新載入，再決定是否儲存',
					fmtBold: '粗體', fmtItalic: '斜體', fmtStrike: '刪除線', fmtCode: '行內程式碼', fmtHighlight: '醒目提示', fmtLink: '連結', wikiNotFound: '筆記庫裡沒有找到「{name}」', insertMenu: '插入', insertDate: '日期', insertTime: '時間', insertDivider: '分隔線', insertCode: '程式碼區塊', insertTable: '表格(2 × 2)', insertTask: '待辦事項', insertQuote: '引用', insertLink: '連結', insertCallout: '標註區塊', insertLinkText: '文字', insertTemplate: '套用範本', templateListTitle: '範本', templateNone: '範本資料夾裡沒有 Markdown 範本', templateBack: '返回', templateNeedFolder: '請先在 ⚙ 裡設定範本資料夾（筆記庫內）', insertCalloutTitle: '標題', insertCol: '欄', insertNoCaret: '先把游標放到要插入的位置', setAutosave: '自動儲存(停止輸入 2 秒後)', setDailyDir: '今日筆記所在資料夾', dailyDirPlaceholder: '留空 = 筆記庫根目錄', dailyNote: '今日筆記', autoSaved: '已自動儲存', setTemplateDir: '模板資料夾(筆記庫內)', templateDirPlaceholder: '例如 範本', setDailyTemplate: '今日筆記的範本(檔名)', dailyTemplatePlaceholder: '留空 = 空筆記', templateMissing: '沒有找到範本', dropTooLarge: '拖入的檔案超過 10 MB', dropExists: 'assets/ 裡已有同名檔案，連結指向它', dropFailed: '拖入檔案失敗', taskToggle: '待辦事項 — Ctrl/Cmd+Shift+9', wwTooLarge: '超過 {limit}K 字元 — 原始碼編輯器', wwTooLargeTitle: '文件超過了所見即所得的上限(按字元數計 524,288),改用原始碼編輯器;編輯命令在這裡同樣可用。', keptMineUnsaved: '已保留你的草稿。按 Ctrl/Cmd+S 儲存就會覆寫磁碟上的版本。', reloadConfirm: '放棄未儲存的變更，重新載入磁碟上的檔案？',
					reloadedFromDisk: '檔案在磁碟上已變更，已自動重新載入', externalChanged: '編輯中的檔案已在磁碟上被修改', reloadNow: '重新載入磁碟版本', keepEditing: '繼續編輯',
					viewDiff: '查看差異', diffTitle: '磁碟上的檔案有變更', diffIntro: '磁碟上的新版本相對於你的草稿的變更:', diffLegendDel: '行將從草稿移除', diffLegendAdd: '行由磁碟版本新增', diffGap: '⋯ {n} 行未變更,點擊展開', diffTakeDisk: '採用磁碟版', diffKeepMine: '保留我的草稿', diffMerge: '合併兩者', diffCopy: '複製差異', diffMine: '我的草稿', diffDisk: '磁碟版本', diffTooLarge: '變更超過 {n} 行,不做合併。請在下方對照兩個版本,再選擇採用磁碟版或保留草稿。', diffLoadFailed: '讀取磁碟版本失敗', diffNoEditor: '編輯器不可用,可重新載入磁碟版或繼續編輯', diffNoChange: '沒有差異,磁碟版本與你的草稿一致。', diffMerged: '已把磁碟上的變更合併進草稿(尚未儲存),按 Ctrl/Cmd+S 儲存。', diffMergedConflicts: '{n} 處衝突,已保留你的版本。請檢查這些位置後再儲存。', diffMergedNewer: '檢視期間磁碟檔案又有變化,已按磁碟上的最新版本合併。',
					rowConfig: '設定', cfgCtxInject: '把目前文件大綱注入對話上下文', cfgCtxInjectHint: '讓助手知道你正在閱讀的文件', cfgAutoReload: '外部修改自動重新載入', cfgAutoReloadHint: '檔案在磁碟上變化時自動重新載入閱讀器', cfgTool: 'doc_reader 對話工具', cfgToolHint: '讓助手在對話中讀取本機文件', cfgCommand: '/doc 斜線命令', cfgCommandHint: '在輸入框快速開啟最近文件', cfgOutlineCount: '注入的大綱條數', cfgNoteTool: '允許 AI 寫入筆記庫', cfgNoteToolHint: '開啟後對話中的助手可以新建、追加、替換筆記庫裡的筆記(工具名 note)', cfgNoteConfirm: 'AI 寫入筆記前的確認', cfgNoteConfirm_always: '每次', cfgNoteConfirm_first: '每個會話首次', cfgNoteConfirm_never: '從不', cfgNoteConfirmHint: '寫入範圍僅限筆記庫;改動已有筆記前會自動備份(保留 30 天)', translate: '翻譯', translating: '翻譯中…', translationFailed: '翻譯失敗', translateTitle: '翻譯結果', translateTarget: '翻譯目標語言', retry: '重試', copied: '已複製 ✓', translateEngine: '翻譯引擎', translateEngineBing: '必應(免費匿名)', translateEngineGoogle: 'Google(免費匿名)', translateEngineDsh: 'DSH 模型(已設定的服務商)', translateModelLabel: '模型', translateGoogleEndpointLabel: 'Google 相容端點', translateGoogleEndpointHint: '留空用 translate.googleapis.com,可填公網 https 反向代理', translateGoogleEndpointRule: '只接受公網 https 網域名稱:IP 位址、解析到內網或保留位址的網域名稱都會被拒絕,不會儲存。每次使用時再校驗一次,不跟隨重新導向。', endpointMigrated: '舊版本儲存的翻譯端點已遷到設定(現在由 Host 儲存並校驗)', endpointMigrateRefused: '舊版本儲存的翻譯端點未遷移——開啟 ⚙ 設定修改', endpointMigratePending: '舊版本儲存的翻譯端點暫時無法遷移——下次開啟時重試,或開啟 ⚙ 設定', translateCopy: '複製', aiEdit: 'AI 編輯', aiTitle: 'AI 編輯', aiModel: '模型', aiModelDefault: '跟隨 DSH 預設模型', aiMode: '指令', aiMode_rewrite: '改寫', aiMode_polish: '潤飾', aiMode_expand: '擴寫', aiMode_continue: '續寫', aiMode_summarize: '總結要點', aiMode_custom: '自訂', aiInstructionPlaceholder: '描述你想怎麼處理這段文字', aiRun: '產生', aiRunning: '產生中…', aiFailed: 'AI 處理失敗', aiReplace: '取代選取範圍', aiInsert: '插入至選取範圍之後', aiStale: '文件或草稿已變更。可以複製結果，或關閉對話框後重新選取文字。', aiApplied: '已套用 AI 修改(Ctrl/Cmd+Z 可復原)', aiEmptyInstruction: '請先填寫自訂指令', saveAsNote: '存成筆記', noteSaving: '儲存中…', noteSavedOpen: '已存成筆記 — 點擊開啟', noteSaveFailed: '存成筆記失敗',
					openInMainPanel: '在主面板開啟', openInOfficialPreview: '用內建預覽開啟', readInRightbar: '在右欄閱讀', quoteNoSelection: '請先在文件中選取要引用的文字', pathUnresolved: '無法確定文件位置：該位址不是絕對路徑，請改用主面板開啟', rightTabEmpty: '在對話裡開啟一個文件，即可在這裡閱讀', quoteToChat: '引用到對話', quotedToChat: '已引用到對話輸入框', quoteCopied: '引用已複製，貼到對話輸入框即可', quoteFailed: '引用失敗，請手動複製', menuCopy: '複製', menuSearchInDoc: '在文件中搜尋', copied: '已複製', copyFailed: '複製失敗，請手動複製', copyPath: '複製文件路徑', searchUnavailable: '目前檢視不支援搜尋', atDocs: '最近文件', searchJumped: '已跳轉搜尋', shortcutOpen: '開啟文件閱讀器並聚焦路徑輸入', converting: '正在轉換文件…',
					menuBrowseFolder: '在閱讀器中瀏覽此資料夾', menuOpenFailed: '無法在閱讀器中開啟',
					blRefresh: '重新整理',
					blPrevious: '目前顯示上次結果',
					blChanged: '原條目已變動，已回到清單頂端。',
					blPartial: '檢索範圍受限',
					blEmptyPartial: '已檢索範圍內未找到引用',
					blShown: '已顯示',
					blMore: '再顯示',
					blOverflow: '超過 200 條，僅列前 200 條。可在設定中選擇較小的筆記目錄縮小範圍。',
					blLegacy: '已傳回 200 條，主程式未說明是否還有更多。',
					bl_notIndexed: '筆記未收錄，請檢查目錄、檔案權限與檢索範圍。',
					bl_notNote: '僅 Markdown 筆記支援反向連結。',
					bl_outside: '不在筆記庫內',
					bl_noteLimit: '最多檢索 2,000 篇筆記',
					bl_entryLimit: '目錄項達到上限',
					bl_depthLimit: '略過超過 6 層的目錄',
					bl_unreadableDirs: '部分目錄無法讀取',
					bl_unreadableFiles: '部分筆記無法讀取',
					bl_tooLarge: '略過大於 2 MiB 的筆記',
					bl_plainTooLong: '略過超過 65,536 個 UTF-16 單元的筆記',
					bl_shortName: '筆記名過短，未檢索一般提及',
					bl_truncated: '僅檢索了部分筆記庫',
					blReturn: '返回反向連結',
					blLost: '無法確認原提及位置，可在文內搜尋。',
					moveBlock: '移動整塊',
					moveLine: '移動本行',
					movePara: '移動整段',
					moveItem: '移動本項及子項',
					moveList: '移動整個清單',
					moveByBlock: '按塊拖動',
					moveByLine: '按行拖動',
					moveUp: '上移',
					moveDown: '下移',
					moveInvalid: '此處不能放置',
					moveBoundary: '會改變原文結構，已取消移動',
					moveWhole: '有跨行格式，請移動整段',
					moveStale: '筆記已變更，請重新拖動',
					moveUpload: '附件已上傳，筆記順序已變更，請重新插入連結',
					moveDone: '已移動，可復原',
					moveHint: '拖動調整位置，點擊開啟選單',
					relatedSessions: '相關會話', backlinks: '反向連結', wikiAc: '連結到筆記', wikiLinksUpdated: '已更新 {n} 處雙鏈', wikiLinksMissed: '另有 {n} 處連結沒能自動更新', autosavePaused: '自動儲存已暫停，處理這次衝突後恢復（保留我的修改 / 合併 / 重新載入）', draftStashFailed: '未儲存變更的暫存寫不進去（瀏覽器儲存已滿），請及時儲存', backlinksLoading: '正在尋找連結到這裡的筆記…', crashed: '閱讀器出了錯', reload: '重新載入閱讀器', backlinksEmpty: '沒有筆記連結到這裡', backlinksUnavailable: '暫時無法查詢反向連結', unlinkedMentions: '未連結的提及', relatedLoading: '正在尋找相關會話…', relatedEmpty: '沒有提到這篇筆記的會話', relatedUnavailable: '暫時無法查詢相關會話', untitledSession: '未命名會話', relJustNow: '剛剛', relMinutesAgo: '{n} 分鐘前', relHoursAgo: '{n} 小時前', relDaysAgo: '{n} 天前', relHits: '{n} 處命中', settingsRepoTip: '專案首頁（GitHub，在瀏覽器中開啟）', settingsStar: '覺得好用？點個 Star', settingsDone: '完成', settingsInstant: '改動立即儲存，閱讀器面板重新開啟後生效。', saving: '儲存中…', cardInvalid: '卡片內容無效，無法存成筆記。', cardShowMore: '展開', cardShowLess: '收合', cardNoReply: '沒有收到應用的回應，重試前請先查看筆記庫。', cardContent: '筆記內容', cardDismiss: '暫不',
				},
			},
		};
		// locale dictionaries are FLAT dot-path maps (official client plugins use
		// `{"browser.home": "…"}`, not nested objects) — flatten ours at build time.
		function flattenDict(prefix, obj, out) {
			for (const [key, value] of Object.entries(obj)) {
				if (value && typeof value === 'object') flattenDict(`${prefix}${key}.`, value, out);
				else out[`${prefix}${key}`] = String(value);
			}
			return out;
		}
		const LOCALES = Object.fromEntries(['de', 'en', 'es', 'fr', 'ja', 'pt', 'ru', 'zh', 'zh-tw'].map(
			(id) => [id, flattenDict('', STRINGS[id] ?? STRINGS.en, {})],
		));

		// ---------- cross-slot handoff: "open in reader" from other panels ----------
		// The reader panel owns its open state; handoff buttons elsewhere (document
		// preview, unpreviewable files) park the requested path here. The panel
		// consumes it on mount or via the listener when already mounted.
		let pendingReaderOpen = null;
		let notifyReaderOpen = () => {};
		const requestReaderOpen = (path) => {
			pendingReaderOpen = path;
			notifyReaderOpen();
		};
		// v1.0.81: two more requests of the same shape. Both are raised by the official
		// context menu, whose actions live in apply() — outside the panel that owns the UI:
		// "browse this folder" — the panel opens its file browser AT the directory
		let pendingReaderBrowse = null;
		let notifyReaderBrowse = () => {};
		const requestReaderBrowse = (dir) => {
			pendingReaderBrowse = dir;
			notifyReaderBrowse();
		};
		// a function of the panel the menu cannot call: { type: 'search', term } fills the
		// view's search box, { type: 'translate', text } opens the translation overlay,
		// { type: 'flash', message } shows a line in the status bar
		let pendingPanelAction = null;
		let notifyPanelAction = () => {};
		const requestPanelAction = (action) => {
			pendingPanelAction = action;
			notifyPanelAction();
		};
		// the target kind of the reader's own selection menu (contribution registered in apply())
		const SELECTION_MENU_KIND = 'doc-reader.selection';
		// v1.0.80: with `openInRightbar(sessionId, path)` — handed in only while the host
		// has a right sidebar — the action grows a second button that reads the file
		// over there, beside the conversation, instead of taking over the main area.
		function makeReaderHandoff(t, activatePanel, openInRightbar = null) {
			const iconButton = (label, onClick, glyph) => h('button', {
				type: 'button',
				title: label,
				'aria-label': label,
				onClick,
				style: {
					width: '28px', height: '28px', flex: 'none', display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
					background: 'transparent', border: 'none', borderRadius: 'var(--dsw-radius-sm)',
					color: 'var(--dsw-alias-label-secondary)', cursor: 'pointer', padding: 0,
				},
				onMouseEnter: (e) => { e.currentTarget.style.background = 'var(--dsw-alias-interactive-bg-hover)'; e.currentTarget.style.color = 'var(--dsw-alias-label-primary)'; },
				onMouseLeave: (e) => { e.currentTarget.style.background = 'transparent'; e.currentTarget.style.color = 'var(--dsw-alias-label-secondary)'; },
			}, glyph);
			function ReaderHandoffAction(props) {
				const path = props.absolutePath;
				if (typeof path !== 'string' || !kindOf(path)) return null;
				return h('span', { 'data-doc-reader-handoff': '1', style: { display: 'inline-flex', alignItems: 'center', gap: '2px' } },
					h(ReaderHandoffButton, props),
					iconButton(t('panel.readInRightbar'), () => {
						// `sessionId` is the standard prop of a session-scoped slot and names
						// the session the right sidebar belongs to; a host that cannot open
						// the file there still gets it — in the main panel
						if (openInRightbar(props.sessionId, path)) return;
						activatePanel();
						requestReaderOpen(path);
					}, Glyph.rightbar(15)));
			}
			return openInRightbar ? ReaderHandoffAction : ReaderHandoffButton;
			function ReaderHandoffButton(props) {
				const path = props.absolutePath;
				if (typeof path !== 'string' || !kindOf(path)) return null;
				return iconButton(t('panel.openInReader'), () => { activatePanel(); requestReaderOpen(path); }, Glyph.logo(15));
			}
		}

		// ---------- right-sidebar tab (v1.0.80) ----------
		// A lightweight READ-ONLY view of the reader in DSH's right sidebar, beside the
		// conversation; editing stays in the main panel. Two optional host services
		// drive it — `sidebarRightTabs` (the tab type) and `sidebarRight` (navigation)
		// — both taken with ctx.get() inside apply(): a name listed under `inject`
		// that the host does not provide would keep the whole plugin pending.
		const RIGHT_TAB_ID = 'dsh-document-reader'; // the tab type's id, and its body's slot key
		const RIGHT_TAB_KIND = 'doc-reader';
		const RESOURCE_FILE_SESSION = 'dsh-resource://file/session/';
		// v1.0.89 (user decision 2026-11-27): which document links the tab CLAIMS. Without
		// the "take over every format" switch only .epub — the one format the built-in
		// preview cannot render (the `extension` band is the default, so it takes .epub
		// over the plain-text view). With it, every format the reader can show except
		// images: a picture keeps the built-in preview, which is the quicker look, and
		// still reaches the tab through the preview panel's button. Patterns are fixed
		// per registration (the registry compiles them once), so the type is registered
		// afresh whenever the setting is saved.
		const RIGHT_TAB_ADDRESS_BASE = 'dsh-resource://file/session/**/*.';
		const RIGHT_TAB_EPUB_PATTERNS = [`${RIGHT_TAB_ADDRESS_BASE}epub`];
		const RIGHT_TAB_ALL_EXTENSIONS = [...new Set([...MD_EXT, ...TXT_EXT, 'pdf', 'docx', 'epub', 'html', 'htm', ...OFFICE_EXT])];
		const rightTabPatterns = () => (getSettings().rightTabAll === true ? RIGHT_TAB_ALL_EXTENSIONS.map((ext) => `${RIGHT_TAB_ADDRESS_BASE}${ext}`) : RIGHT_TAB_EPUB_PATTERNS);
		// announced on window whenever the client settings are saved; what lives outside
		// React (the tab type registration in apply()) re-reads them on this event
		const SETTINGS_EVENT = 'dsh-doc-reader:settings';
		// v1.0.129 (regression): the saved draft rides along — a panel that is mounted reads it at once (a storage that refused the write does not pull it back to old values)
		const announceSettings = (next = null) => { try { window.dispatchEvent(typeof window.CustomEvent === 'function' ? new window.CustomEvent(SETTINGS_EVENT, { detail: next }) : new window.Event(SETTINGS_EVENT)); } catch { /* no window */ } };
		/** v1.0.129 (regression): the panel's settings — read once, then following every save of them (the ⚙ card's and the standard settings
		 * page's). A change made on the page used to reach an open panel only after it was mounted again: a panel that stayed open behind the
		 * settings dialog kept its old font size, line numbers and editor mode until it was reopened. */
		function useLiveSettings() {
			const [settings, setSettings] = useState(getSettings);
			useEffect(() => {
				const same = (a, b) => { const ka = Object.keys(a); return ka.length === Object.keys(b).length && ka.every((k) => a[k] === b[k] || (a[k] && b[k] && typeof a[k] === 'object' && typeof b[k] === 'object' && JSON.stringify(a[k]) === JSON.stringify(b[k]))); };
				const onSettings = (ev) => { const next = ev?.detail && typeof ev.detail === 'object' ? ev.detail : getSettings(); setSettings((cur) => (same(cur, next) ? cur : next)); };
				window.addEventListener(SETTINGS_EVENT, onSettings);
				return () => window.removeEventListener(SETTINGS_EVENT, onSettings);
			}, []);
			return [settings, setSettings];
		}
		// One id or path segment of a resource address: component-encoded, `:` kept
		// literal (drive letters) — the grammar of the official sessionFileAddress.
		const encodeAddressSegment = (segment) => encodeURIComponent(segment).replace(/%3A/gi, ':');
		// `dsh-resource://file/session/<sessionId>/<path>`, the address the right sidebar
		// opens files under (sessionFileAddress is not in the require table, so its
		// grammar lives here): backslashes become `/`, a leading `./` is dropped, and
		// an absolute path keeps its leading slash — hence the `//` after the session id.
		const fileAddressFor = (sessionId, path) => `${RESOURCE_FILE_SESSION}${encodeAddressSegment(String(sessionId))}/${String(path).replace(/\\/g, '/').replace(/^(?:\.\/)+/, '').split('/').map(encodeAddressSegment).join('/')}`;
		// The inverse of fileAddressFor: `{ sessionId, path }` of a session file
		// address — the path is absolute when the address carries `//` after the
		// session id, workspace-relative otherwise — or null for any other address
		// (or a segment that does not decode).
		function parseSessionFileAddress(address) {
			if (typeof address !== 'string' || !address.startsWith(RESOURCE_FILE_SESSION)) return null;
			const rest = address.slice(RESOURCE_FILE_SESSION.length).replace(/[?#].*$/, '');
			const slash = rest.indexOf('/');
			if (slash <= 0) return null;
			try {
				const path = rest.slice(slash + 1).split('/').map(decodeURIComponent).join('/');
				return path ? { sessionId: decodeURIComponent(rest.slice(0, slash)), path } : null;
			} catch {
				return null;
			}
		}
		const isAbsolutePath = (p) => typeof p === 'string' && (p.startsWith('/') || /^[A-Za-z]:[\\/]/.test(p));
		// The tab chip's text: the file name the address ends with, decoded.
		function rightTabTitle(address) {
			const last = String(address ?? '').replace(/[?#].*$/, '').split('/').filter(Boolean).pop() ?? '';
			try { return decodeURIComponent(last) || RIGHT_TAB_KIND; } catch { return last || RIGHT_TAB_KIND; }
		}
		// test seam (tools/client-test.mjs): the pure address helpers, and View for its readOnly behaviour
		try { window.__docReaderRightTab = { RIGHT_TAB_ID, RIGHT_TAB_KIND, fileAddressFor, parseSessionFileAddress, rightTabTitle, View }; } catch { /* no window */ }
		try { window.__drPure = { wwMoveModel, wwMovePlan, wwMoveGapAllowed, DR_SAVE_TIMEOUT_MS, migratePathKeys, splitMdUnits, splitMdBlocks, wwRenumberPlan, wwListPlan, wwRenumberLines, drMaskFenced, drTaskPlan, drTaskLine, drCountWords, drHeadingPlan, drLinkPlan, drInFence }; } catch { /* no window */ } // v1.0.129: the suite's seam to the pure text helpers (read-only)

		// Body of the reader's right-sidebar tab, registered under RIGHT_TAB_ID.
		// Host props: the injected `useTabInfo()` hook (→ { sidebar, panel, tab:
		// { contentId (the resource address), title, navigation, actions } }), the
		// standard `useResource(contentId)` hook when the resource model is there
		// (→ { status, value: { absolutePath } }), and `t`. The tab is unmounted
		// whenever it is hidden or the session switches (keepMounted is off), so
		// nothing here needs to outlive the component. `openInRightbar(sessionId, path,
		// options)` and `openOfficialPreview(sessionId, contentId, paneId)` come from
		// apply(): both are the navigation controller (see the notes at their uses).
		function makeReaderRightTab(t, activateReader, openInRightbar = null, openOfficialPreview = null) {
			return function ReaderRightTab(props) {
				const p = props ?? {};
				let info = null;
				try { info = typeof p.useTabInfo === 'function' ? p.useTabInfo() : null; } catch { /* tab not committed yet: nothing to show */ }
				const tab = info?.tab ?? null;
				const contentId = typeof tab?.contentId === 'string' ? tab.contentId
					: typeof tab?.navigation?.address === 'string' ? tab.navigation.address
						: (typeof p.contentId === 'string' ? p.contentId : '');
				// the standard resource hook runs whenever the host provides it — never
				// depending on data, so the hook order stays stable across renders
				const useResource = typeof p.useResource === 'function' ? p.useResource : null;
				const resource = useResource ? useResource(contentId) : null;
				const [settings] = useLiveSettings(); // v1.0.129: follows the standard settings page too
				const localT = useMemo(() => makePanelT(t, settings.lang), [t, settings.lang]);
				const { hoverProps } = useTip('above');
				const contentRef = useRef(null);
				const [status, setStatus] = useState('');
				const [wordCount, setWordCount] = useState(null); // v1.0.118: the draft's word count, reported by the text views — shown centered in the status bar
				const flashTimerRef = useRef(null);
				const flash = useCallback((message) => {
					setStatus(message);
					clearTimeout(flashTimerRef.current);
					if (message && message !== LOCALES.zh['panel.loading']) flashTimerRef.current = setTimeout(() => setStatus(''), 3200);
				}, []);
				useEffect(() => () => clearTimeout(flashTimerRef.current), []);
				const noSidebar = useCallback(() => {}, []); // no outline column in a narrow tab

				// which file: the resource model's Host path first, the address second —
				// a workspace-relative address the model cannot resolve stays unknown
				const fileAddress = parseSessionFileAddress(contentId); // null unless the address names a session file
				const addressed = fileAddress?.path ?? null;
				const resourcePath = typeof resource?.value?.absolutePath === 'string' ? resource.value.absolutePath : null;
				const absolutePath = resourcePath || (isAbsolutePath(addressed) ? addressed : null);
				// still resolving: the resource model is loading what a relative address names
				const waiting = !absolutePath && !!useResource && resource?.status === 'loading';
				// nothing to read: no address, or one that names no file at all
				const nothing = !contentId || (!fileAddress && !resourcePath && !waiting);
				const displayName = (absolutePath ?? addressed ?? '').split('/').pop() || rightTabTitle(contentId);
				const focusSearch = () => {
					const input = contentRef.current?.querySelector('.dr-viewbar input[type="search"], .dr-viewbar input[type="text"]');
					if (!input) { flash(localT('panel.searchUnavailable')); return; }
					try { input.focus?.(); input.select?.(); } catch { flash(localT('panel.searchUnavailable')); }
				};
				const quote = async () => {
					let sel = null;
					let text = '';
					try { sel = window.getSelection(); text = String(sel?.toString() ?? ''); } catch { text = ''; }
					if (!text.trim()) { flash(localT('panel.quoteNoSelection')); return; }
					const outcome = await quoteSelectionToChat(displayName, text);
					try { sel?.removeAllRanges?.(); } catch { /* fine */ }
					flash(outcome === 'chat' ? localT('panel.quotedToChat') : outcome === 'copied' ? localT('panel.quoteCopied') : localT('panel.quoteFailed'));
				};
				const openInPanel = () => { activateReader(); requestReaderOpen(absolutePath); };
				// a link to another document stays in the right sidebar, replacing this tab
				// (the sidebar owns the navigation); without the service it opens in the main
				// panel like every other handoff
				const openLinked = (target) => {
					if (fileAddress?.sessionId && openInRightbar?.(fileAddress.sessionId, target, { replaceTab: tab?.id })) return;
					activateReader(); requestReaderOpen(target);
				};
				// the exit to the built-in preview goes through the navigation controller with an
				// explicit kind: the tab's own `actions.openResource` cannot carry one, and without
				// it the registry would hand an .epub straight back to this reader tab
				const canOfficial = !!openOfficialPreview && !!fileAddress?.sessionId;
				const openOfficial = () => { openOfficialPreview?.(fileAddress.sessionId, contentId, info?.panel?.isFloating ? undefined : info?.panel?.id); };
				const toolBtn = (key, label, onClick, glyph, disabled) => h(Btn, {
					title: label, icon: true, instantTip: true, disabled: !!disabled, onClick,
					'data-doc-reader-righttab-action': key, ...hoverProps(label),
				}, glyph);
				return h('div', { className: 'dr-panel dr-righttab', 'data-doc-reader-righttab': '1', 'data-doc-reader-version': CLIENT_VERSION, style: { height: '100%' } },
					h('style', null, CSS), // the main panel (and with it the stylesheet) may never have been mounted
					h('div', { className: 'dr-toolbar', style: { padding: '5px 8px', gap: '4px' } },
						h('span', { title: absolutePath ?? contentId, 'data-doc-reader-righttab-file': '1', style: { display: 'inline-flex', alignItems: 'center', gap: '6px', flex: '1 1 auto', minWidth: 0, fontSize: '12.5px', fontWeight: 600, color: 'var(--dsw-alias-label-primary)' } },
							kindGlyph(kindOf(absolutePath ?? '') ?? 'file', 14),
							h('span', { style: { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, displayName)),
						toolBtn('search', localT('panel.search'), focusSearch, Glyph.search(14), !absolutePath),
						toolBtn('quote', localT('panel.quoteToChat'), () => { void quote(); }, Glyph.quote(14), !absolutePath),
						toolBtn('main', localT('panel.openInMainPanel'), openInPanel, Glyph.logo(14), !absolutePath),
						canOfficial && toolBtn('official', localT('panel.openInOfficialPreview'), openOfficial, Glyph.file(14))),
					h('div', { className: 'dr-body' },
						h('div', { className: 'dr-content', ref: contentRef },
							nothing
								? h('div', { className: 'dr-empty', 'data-doc-reader-righttab-state': 'empty' }, Glyph.logo(36), h('span', null, localT('panel.rightTabEmpty')))
								: !absolutePath
									? (waiting
										? h('div', { className: 'dr-load', 'data-doc-reader-righttab-state': 'loading' }, localT('panel.loading'))
										: h('div', { className: 'dr-error', role: 'status', 'data-doc-reader-righttab-state': 'unresolved' }, localT('panel.pathUnresolved')))
									: h(View, { key: absolutePath, path: absolutePath, settings, t: localT, onStatus: flash, onSidebar: noSidebar, onOpen: openLinked, readOnly: true, onWordCount: setWordCount }))),
					h('div', { className: 'dr-status', 'data-doc-reader-righttab-status': '1' },
						h('span', { className: 'dr-status-msg', 'aria-live': 'polite' }, status),
						wordCount ? h('span', { className: 'dr-status-words', 'data-doc-reader-words': '1', title: localT('panel.wordCountTitle') }, drWordCountText(wordCount, settings, localT)) : null,
						h('span', { className: 'dr-status-ver', style: { opacity: 0.75 } }, `v${CLIENT_VERSION}`)));
			};
		}

		// ---------- global shortcut focus request ----------
		// The Cmd/Ctrl+Shift+O shortcut activates the panel and asks it to focus
		// the path input. A flag survives the case where the panel mounts only
		// after selectPanel (the event would fire before any listener exists).
		let focusPathRequested = false;

		// ---------- tool.call.toolview: doc_reader tool result card ----------
		// Renders inside the chat flow, OUTSIDE the reader panel: the panel
		// stylesheet does not reach it, so every style is inline and the card
		// reads only theme tokens (weread-plugin pattern, defensively propped).
		function makeToolCard(t, activatePanel) {
			const S = {
				wrapper: { border: '.5px solid var(--dsw-alias-border-l1)', borderRadius: 8, padding: '8px 10px', fontSize: 12, maxWidth: 460, margin: '4px 0', background: 'var(--dsw-alias-bg-layer-2)' },
				head: { display: 'flex', alignItems: 'center', gap: 6, fontWeight: 600, minWidth: 0 },
				file: { fontWeight: 400, color: 'var(--dsw-alias-label-tertiary)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', flex: 1, minWidth: 0 },
				pre: { margin: '6px 0 0', whiteSpace: 'pre-wrap', maxHeight: 180, overflow: 'auto', color: 'var(--dsw-alias-label-secondary)', fontSize: 11, lineHeight: 1.5 },
				btn: { marginTop: 8, height: 24, padding: '0 10px', fontSize: 11, color: 'var(--dsw-alias-label-secondary)', background: 'transparent', border: '.5px solid var(--dsw-alias-border-l2)', borderRadius: 6, cursor: 'pointer' },
			};
			return function DocReaderToolView(props) {
				try {
					const p = props ?? {};
					const call = p.call ?? p.toolCall ?? p.entry?.call ?? p.node?.call ?? p;
					const name = call?.name ?? p.name ?? '';
					if (name && name !== 'doc_reader') return null;
					const args = call?.arguments ?? call?.args ?? call?.input ?? p.args ?? {};
					const rawResult = call?.result ?? p.result ?? p.output ?? null;
					const text = typeof rawResult === 'string' ? rawResult
						: rawResult?.text ?? rawResult?.content ?? rawResult?.value ?? (rawResult ? JSON.stringify(rawResult) : '');
					const action = String(args?.action ?? '');
					const path = typeof args?.path === 'string' ? args.path : '';
					const file = path ? path.slice(path.lastIndexOf('/') + 1) : '';
					if (!action && !text) return null;
					return h('div', { style: S.wrapper, 'data-doc-reader-tool': action || 'result' },
						h('div', { style: S.head },
							Glyph.logo(12), ` ${t('panel.title')} · ${action || 'result'}`,
							file && h('span', { title: path, style: S.file }, file)),
						text ? h('pre', { style: S.pre }, String(text).slice(0, 1200)) : null,
						path && kindOf(path) ? h('button', {
							type: 'button', style: S.btn,
							onClick: () => { activatePanel(); requestReaderOpen(path); },
						}, t('panel.openInReader')) : null);
				} catch { return null; }
			};
		}

		// ---------- conversation.chat.commandview: /doc slash-command card ----------
		// v0.6.0：与微读插件同款醒目卡片（左侧强调边 + 底色）；结果文本里的绝对
		// 路径渲染为可点击——点击即激活阅读器面板并打开该文档。
	/** Chat row action "save as note" (v1.0.76). One icon button in the
	 * assistant-actions strip of a finalized answer. The answer text is read
	 * from the committed session log ON THE HOST (the client may not have it
	 * loaded), so the component needs only `sessionId` + `messageId`. Styles
	 * are self-contained: the reader panel — and with it the panel stylesheet —
	 * may never have mounted in this page. */
	const NOTE_ACTION_CSS = '.dr-note-action{display:inline-flex;align-items:center;justify-content:center;box-sizing:border-box;width:calc(28px + var(--dsh-content-font-delta,0px));height:calc(28px + var(--dsh-content-font-delta,0px));padding:6px;border:none;border-radius:var(--dsw-radius-sm,6px);background:transparent;color:var(--dsw-alias-label-tertiary);cursor:pointer;font-family:inherit}.dr-note-action svg{width:calc(15px + var(--dsh-content-font-delta,0px));height:calc(15px + var(--dsh-content-font-delta,0px))}@media (hover:hover){.dr-note-action:hover{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-secondary)}}.dr-note-action:disabled{cursor:default;opacity:.4}.dr-note-action[data-saved="1"]{color:var(--dsw-alias-label-primary)}';
	function makeSaveNoteAction(t, activatePanel) {
		return function SaveNoteAction({ messageId, sessionId }) {
			const [state, setState] = useState('idle'); // idle | saving | saved | failed
			const detailRef = useRef(''); // failure text shown while `failed`
			const savedPathRef = useRef('');
			const timerRef = useRef(null);
			const { hoverProps } = useTip('below'); // the tooltip lives at document.body
			useEffect(() => () => clearTimeout(timerRef.current), []);
			const run = async () => {
				if (state === 'saved') {
					// second click: open the note that was just written
					if (savedPathRef.current) { activatePanel(); requestReaderOpen(savedPathRef.current); }
					return;
				}
				if (state === 'saving') return;
				setState('saving');
				try {
					const res = await fetch(NOTES_SAVE_URL, {
						method: 'POST', headers: { 'content-type': 'application/json' },
						body: JSON.stringify({ kind: 'answer', sessionId, messageId }),
					});
					const data = await res.json().catch(() => ({}));
					if (!res.ok) throw new Error(data.error || `${res.status}`);
					savedPathRef.current = String(data.path ?? '');
					setState('saved');
					timerRef.current = setTimeout(() => setState('idle'), 8000);
				} catch (error) {
					detailRef.current = error?.message ?? String(error);
					setState('failed');
					timerRef.current = setTimeout(() => setState('idle'), 3000);
				}
			};
			const label = state === 'saved' ? t('panel.noteSavedOpen')
				: state === 'failed' ? `${t('panel.noteSaveFailed')}: ${detailRef.current}`
					: state === 'saving' ? t('panel.noteSaving') : t('panel.saveAsNote');
			return h(React.Fragment, null,
				h('style', null, NOTE_ACTION_CSS),
				h('button', {
					type: 'button', className: 'dr-note-action', 'data-doc-reader-note-action': state,
					'data-saved': state === 'saved' ? '1' : undefined, 'aria-label': label, disabled: state === 'saving',
					onClick: () => { void run(); }, ...hoverProps(label),
				}, Glyph.note()));
		};
	}
	// ---------- action card body: "save as note" (v1.0.84) ----------
	// Browser half of the `save_as_note` card kind the Host registers while the
	// optional `actionCards` service is there (index.js, saveNoteCardKind); the
	// registration in apply() feature-detects the service the same way. The card
	// frame (dsh-client-ui-action-cards) draws the card around this body and hands
	// it the proposal, the recorded decision, its own title + folded brief
	// (`summary`), an `act(verb)` bound to this card and `t`; a registered body
	// owns the rest of the layout, its footer included — the frame renders "Not
	// now" only for a kind that has no body here. This body deliberately renders
	// no dismiss control: its card closes by saving it (or by a newer card of
	// the turn). Everything is inline-styled on theme tokens: the body renders
	// in the chat flow, outside the reader panel.
	/** Lines of note content shown before the fold. */
	const SAVE_NOTE_PREVIEW_LINES = 6;
	/** Latin-letter widths that still fit in those lines at card width — a CJK
	 * grapheme counts double, as in the frame's own fold. Past it the preview
	 * gets the expand toggle. */
	const SAVE_NOTE_PREVIEW_WIDTH = 480;
	const WIDE_CHAR = /[\u1100-\u115F\u2E80-\uA4CF\uAC00-\uD7A3\uF900-\uFAFF\uFE30-\uFE4F\uFF00-\uFF60\uFFE0-\uFFE6]/u;
	/** Whether the line clamp cuts the content preview (so it needs the expand
	 * toggle). Layout is never measured: more explicit lines than the clamp
	 * shows, or a width estimate past them. */
	function notePreviewFolds(content) {
		if (content.split('\n').length > SAVE_NOTE_PREVIEW_LINES) return true;
		let width = 0;
		for (const ch of content) {
			width += WIDE_CHAR.test(ch) ? 2 : 1;
			if (width > SAVE_NOTE_PREVIEW_WIDTH) return true;
		}
		return false;
	}
	/** `details` of a save_as_note card is `{ title, content }` on the Host,
	 * validated when the card is proposed. Duck-typed here all the same:
	 * anything but an object with a non-blank string `content` is a card this
	 * body cannot offer to save. The note's own title falls back to the card
	 * title, as it does on the Host. */
	function saveNoteDetailsOf(proposal) {
		const details = proposal?.details;
		if (!details || typeof details !== 'object' || Array.isArray(details)) return null;
		if (typeof details.content !== 'string' || !details.content.trim()) return null;
		return { title: typeof details.title === 'string' && details.title.trim() ? details.title : String(proposal?.title ?? ''), content: details.content };
	}
	/** The body of a `save_as_note` card. `activateReader()` (from apply()) brings
	 * the reader panel forward; the saved note reaches it through the same queue
	 * every "open in reader" uses. Props are the frame's: { proposal, decision,
	 * summary, act, t } — sessionId and Folded are not needed. */
	function makeSaveNoteCardBody(activateReader) {
		const S = {
			body: { padding: '12px 20px 20px' },
			title: { display: 'block', fontSize: '16px', fontWeight: 500, lineHeight: 1.5, overflowWrap: 'anywhere' },
			text: { margin: '8px 0 0', fontSize: '13px', lineHeight: 1.7, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', color: 'var(--dsw-alias-label-secondary)' },
			preview: { margin: '10px 0 0', padding: '8px 10px', fontSize: '12.5px', lineHeight: 1.6, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', wordBreak: 'break-word', color: 'var(--dsw-alias-label-primary)', background: 'var(--dsw-alias-bg-layer-2)', border: '.5px solid var(--dsw-alias-border-l1)', borderRadius: 8, fontFamily: 'inherit' },
			clamp: { display: '-webkit-box', WebkitBoxOrient: 'vertical', WebkitLineClamp: String(SAVE_NOTE_PREVIEW_LINES), overflow: 'hidden' },
			toggle: { margin: '4px 0 0', padding: 0, height: 'auto', minHeight: '24px', border: 'none', background: 'transparent', color: 'var(--dsw-alias-label-secondary)', fontSize: '12px', fontFamily: 'inherit', cursor: 'pointer' },
			status: { margin: '12px 0 0', fontSize: '12px', lineHeight: 1.6, color: 'var(--dsw-alias-label-secondary)', overflowWrap: 'anywhere' },
			problem: { margin: '12px 0 0', fontSize: '12px', lineHeight: 1.6, color: 'var(--dsw-alias-state-error-primary)', overflowWrap: 'anywhere' },
			footer: { display: 'flex', alignItems: 'center', justifyContent: 'flex-end', gap: '12px', marginTop: '12px' },
			primary: { height: '28px', padding: '0 14px', fontSize: '12.5px', fontWeight: 500, fontFamily: 'inherit', color: 'var(--dsw-alias-label-on-color)', background: 'var(--dsw-alias-button-primary-fill)', border: 'none', borderRadius: 6, cursor: 'pointer' },
			secondary: { height: '28px', padding: '0 12px', fontSize: '12.5px', fontFamily: 'inherit', color: 'var(--dsw-alias-label-primary)', background: 'transparent', border: '.5px solid var(--dsw-alias-border-l2)', borderRadius: 6, cursor: 'pointer' },
			busy: { opacity: 0.5, cursor: 'default' },
		};
		// hover feedback without a stylesheet: swap the background, restore it after
		const hoverable = (props, hoverBackground) => ({
			...props,
			onMouseEnter: (e) => { if (!e.currentTarget.disabled) e.currentTarget.style.background = hoverBackground; },
			onMouseLeave: (e) => { e.currentTarget.style.background = props.style.background; },
		});
		return function SaveAsNoteCardBody({ proposal, decision, summary, act, t }) {
			const tt = typeof t === 'function' ? t : (key) => key;
			const details = saveNoteDetailsOf(proposal);
			const [expanded, setExpanded] = useState(false);
			const [pending, setPending] = useState(false);
			const [problem, setProblem] = useState(''); // a refusal reason or a lost reply, shown while the note is not saved
			const [reported, setReported] = useState(null); // the decision a settled answer carried, ahead of the projection
			// the frame reuses one instance for whichever card a turn shows: a new card starts clean
			const callId = String(proposal?.callId ?? '');
			const [seen, setSeen] = useState(callId);
			if (seen !== callId) { setSeen(callId); setReported(null); setProblem(''); setPending(false); setExpanded(false); }
			const callIdRef = useRef(callId);
			callIdRef.current = callId;
			// this kind records one decision (`saved`); `dismissed` and `replaced` are final too — any recorded decision closes the card
			const current = decision ?? reported;
			const done = !!current;
			const path = current?.phase === 'saved' && typeof current.data?.path === 'string' && current.data.path.trim() ? current.data.path : '';
			const save = async () => {
				if (pending || !details || done || typeof act !== 'function') return;
				const cardId = callIdRef.current;
				setPending(true);
				setProblem('');
				try {
					const result = await act('save');
					if (callIdRef.current !== cardId) return; // the turn shows another card now: this answer belongs to the old one
					if (result === undefined) setProblem(tt('panel.cardNoReply')); // the reply was lost: the note may or may not exist — look before retrying
					else if (result.status === 'refused' || result.status === 'unconfirmed') setProblem(String(result.reason ?? '') || tt('panel.cardNoReply'));
					else if (result.status === 'settled' && result.decision) setReported(result.decision);
				} catch {
					if (callIdRef.current === cardId) setProblem(tt('panel.cardNoReply')); // the Host may have committed before the connection dropped
				} finally {
					if (callIdRef.current === cardId) setPending(false);
				}
			};
			// "Not now" is owned by the body: the card frame draws it only for kinds WITHOUT a
			// body (installed Card.tsx), so without this button the card could never be dismissed
			const dismiss = async () => {
				if (pending || done || typeof act !== 'function') return;
				const cardId = callIdRef.current;
				setPending(true);
				setProblem('');
				try {
					const result = await act('dismiss');
					if (callIdRef.current !== cardId) return; // the turn shows another card now
					// a dismissal that did not happen must not look like it did: the card stays offered
					if (result?.status === 'settled' && result.decision) setReported(result.decision);
				} catch {
					/* stays offered */
				} finally {
					if (callIdRef.current === cardId) setPending(false);
				}
			};
			const state = !details ? 'invalid' : path ? 'saved' : done ? 'closed' : pending ? 'saving' : 'offered';
			return h('div', { style: S.body, 'data-doc-reader-card': state, 'aria-busy': pending || undefined },
				h('div', null, summary ?? h(React.Fragment, null,
					proposal?.title ? h('strong', { 'data-doc-reader-card-title': '1', style: S.title }, String(proposal.title)) : null,
					proposal?.brief ? h('p', { style: S.text }, String(proposal.brief)) : null)),
				details ? h(React.Fragment, null,
					h('pre', { 'data-doc-reader-card-content': '1', 'aria-label': tt('panel.cardContent'), style: { ...S.preview, ...(expanded ? null : S.clamp) } }, details.content),
					notePreviewFolds(details.content) ? h('button', { type: 'button', 'data-doc-reader-card-toggle': '1', 'aria-expanded': expanded, style: S.toggle, onClick: () => setExpanded((v) => !v) },
						expanded ? tt('panel.cardShowLess') : tt('panel.cardShowMore')) : null) : null,
				!details ? h('p', { role: 'status', 'data-doc-reader-card-invalid': '1', style: S.status }, tt('panel.cardInvalid')) : null,
				path ? h('p', { role: 'status', 'data-doc-reader-card-saved': '1', style: S.status }, `${tt('panel.saved')}: `, h('span', { 'data-doc-reader-card-path': '1', title: path }, path)) : null,
				problem && !done ? h('p', { role: 'alert', 'data-doc-reader-card-problem': '1', style: S.problem }, problem) : null,
				// no usable details = no button at all (a recorded path included); a closed card offers none either
				path && details
					? h('div', { style: S.footer }, h('button', hoverable({ type: 'button', 'data-doc-reader-card-open': '1', style: S.secondary, onClick: () => { activateReader(); requestReaderOpen(path); } }, 'var(--dsw-alias-interactive-bg-hover)'), tt('panel.openInReader')))
					: details && !done
						? h('div', { style: S.footer },
							h('button', hoverable({ type: 'button', 'data-doc-reader-card-dismiss': '1', disabled: pending, style: pending ? { ...S.secondary, ...S.busy } : S.secondary, onClick: () => { void dismiss(); } }, 'var(--dsw-alias-interactive-bg-hover)'), tt('panel.cardDismiss')),
							h('button', hoverable({ type: 'button', 'data-doc-reader-card-save': '1', disabled: pending, style: pending ? { ...S.primary, ...S.busy } : S.primary, onClick: () => { void save(); } }, 'var(--dsw-alias-button-primary-hover)'),
								pending ? tt('panel.saving') : tt('panel.saveAsNote')))
						: null);
		};
	}

		function makeCommandCard(t, activatePanel, commandName = 'doc') {
			const S = {
				card: {
					margin: '6px 0', padding: '10px 12px', borderRadius: 10,
					border: '1px solid rgba(120,150,235,.35)',
					borderLeft: '3px solid rgba(90,130,230,.85)',
					background: 'rgba(120,150,235,.07)',
				},
				cardError: {
					margin: '6px 0', padding: '10px 12px', borderRadius: 10,
					border: '1px solid rgba(220,60,60,.45)',
					borderLeft: '3px solid rgba(220,60,60,.8)',
					background: 'rgba(220,60,60,.06)',
				},
				head: { fontWeight: 600, fontSize: '12.5px', display: 'flex', alignItems: 'center', gap: 6 },
				pre: {
					margin: '6px 0 0', padding: 0, fontFamily: 'inherit', fontSize: '12.5px', lineHeight: 1.65,
					whiteSpace: 'pre-wrap', wordBreak: 'break-word', color: 'inherit',
				},
				link: {
					color: 'var(--dsw-alias-accent, #4c7cf5)', textDecoration: 'underline',
					textDecorationStyle: 'dotted', cursor: 'pointer', wordBreak: 'break-all',
				},
			};
			const PATH_RE = /(\/(?:Users|private|tmp|var|opt|home)\/[^\s，。;；)）」』"'`《》]+)/g;
			const openInReader = (file) => { activatePanel(); requestReaderOpen(file); };
			const renderTextWithPaths = (text) => {
				const parts = String(text).split(PATH_RE);
				return parts.map((seg, i) => (i % 2 === 1
					? h('span', { key: i, style: S.link, title: t('panel.openInReader') + ': ' + seg, onClick: () => openInReader(seg) }, seg)
					: seg));
			};
			return function DocCommandView(props) {
				try {
					const p = props ?? {};
					let cmd = p.command ?? p.entry?.command;
					if (!cmd && p.node && typeof p.node === 'object') cmd = p.node.command ?? (p.node.kind === 'command' ? p.node : undefined);
					if (!cmd) cmd = p;
					const name = String(cmd?.name ?? p.name ?? '');
					if (name !== commandName) return null; // one factory per command: /doc and /note each own their card
					const args = String(cmd?.args ?? cmd?.rawInput ?? p.args ?? '').trim();
					const outcome = cmd?.outcome ?? null;
					const text = String(outcome?.text ?? cmd?.text ?? cmd?.result ?? p.text ?? '');
					const failed = outcome?.kind === 'error';
					return h('div', { style: failed ? S.cardError : S.card },
						h('div', { style: S.head },
							Glyph.logo(12), ` ${t('panel.title')} · ${args ? `${t('panel.commandSearch') ?? '搜索'}「${args}」` : (t('panel.commandRecent') ?? '最近文档')}`,
							failed ? h('span', { style: { color: 'rgba(220,60,60,.9)', fontWeight: 600 } }, ' · 失败') : null),
						text ? h('pre', { style: S.pre }, renderTextWithPaths(text.slice(0, 1200))) : null);
				} catch { return null; }
			};
		}

		// ---------- plugins.row.config: standard settings row ----------
		// Reads/writes the plugin-owned config endpoint; switches apply instantly
		// (no plugin restart). Also outside the panel: inline styles + tokens only.
		function makeRowConfig(t) {
			const S = {
				wrap: { display: 'flex', flexDirection: 'column', gap: 12, padding: '2px 0', fontSize: 12, color: 'var(--dsw-alias-label-primary)' },
				block: { display: 'flex', flexDirection: 'column', gap: 4 },
				row: { display: 'flex', alignItems: 'center', gap: 10 },
				label: { flex: 1, minWidth: 0 },
				hint: { color: 'var(--dsw-alias-label-tertiary)', fontSize: 11 },
				muted: { color: 'var(--dsw-alias-label-tertiary)', fontSize: 12, padding: '2px 0' },
				switchBase: { width: 34, height: 20, borderRadius: 10, border: 'none', cursor: 'pointer', position: 'relative', flex: 'none', padding: 0, transition: 'background .15s' },
				knob: { position: 'absolute', top: 2, width: 16, height: 16, borderRadius: '50%', background: '#fff', transition: 'left .15s', boxShadow: '0 1px 2px rgba(0,0,0,.25)' },
				input: { width: 64, height: 24, fontSize: 12, color: 'var(--dsw-alias-label-primary)', background: 'var(--dsw-alias-bg-layer-2)', border: '.5px solid var(--dsw-alias-border-l2)', borderRadius: 6, padding: '0 6px', outline: 'none' },
			};
			const TOGGLES = [
				['ctxInjectEnabled', 'cfgCtxInject', 'cfgCtxInjectHint'],
				['autoReloadEnabled', 'cfgAutoReload', 'cfgAutoReloadHint'],
				['toolEnabled', 'cfgTool', 'cfgToolHint'],
				['commandEnabled', 'cfgCommand', 'cfgCommandHint'],
				['noteToolEnabled', 'cfgNoteTool', 'cfgNoteToolHint'], // v1.0.77: opt-in write tool; v1.0.128 (the owner's request): on by default, confirming once per session
			];
			return function DocReaderRowConfig() {
				const [cfg, setCfg] = useState(null);
				const [failed, setFailed] = useState(false);
				useEffect(() => {
					let alive = true;
					fetch(CONFIG_URL)
						.then((r) => r.json())
						.then((c) => { if (alive && c && typeof c === 'object') setCfg(c); else if (alive) setFailed(true); })
						.catch(() => { if (alive) setFailed(true); });
					return () => { alive = false; };
				}, []);
				const save = (key, value) => {
					fetch(CONFIG_URL, {
						method: 'POST', headers: { 'content-type': 'application/json' },
						body: JSON.stringify({ [key]: value }),
					}).then((r) => (r.ok ? r.json() : null)).then((next) => { if (next && typeof next === 'object') setCfg(next); }).catch(() => { /* keep previous */ });
				};
				if (failed) return h('div', { style: S.muted }, `${t('panel.title')}: unavailable`);
				if (!cfg) return h('div', { style: S.muted }, t('panel.loading'));
				return h('div', { style: S.wrap, 'data-doc-reader-config': '1' },
					TOGGLES.map(([key, labelKey, hintKey]) => h('div', { key, style: S.block },
						h('div', { style: S.row },
							h('span', { style: S.label }, t(`panel.${labelKey}`)),
							h('button', {
								type: 'button', role: 'switch', 'aria-checked': String(cfg[key] === true),
								style: { ...S.switchBase, background: cfg[key] ? 'var(--dsw-alias-brand-primary)' : 'var(--dsw-alias-border-l2)' },
								onClick: () => save(key, !(cfg[key] === true)),
							}, h('span', { style: { ...S.knob, left: cfg[key] ? 16 : 2 } }))),
						h('div', { style: S.hint }, t(`panel.${hintKey}`)))),
	h('div', { style: S.block, 'data-doc-reader-note-confirm': '1' },
		h('div', { style: S.row },
			h('span', { style: S.label }, t('panel.cfgNoteConfirm')),
			h('select', {
				value: cfg.noteWriteConfirm || 'first', style: { ...S.input, width: 'auto', minWidth: 96, padding: '0 4px' },
				'aria-label': t('panel.cfgNoteConfirm'),
				onChange: (e) => save('noteWriteConfirm', e.target.value),
			}, ['always', 'first', 'never'].map((v) => h('option', { key: v, value: v }, t(`panel.cfgNoteConfirm_${v}`))))),
		h('div', { style: S.hint }, t('panel.cfgNoteConfirmHint'))),
					h('div', { style: S.row },
						h('span', { style: S.label }, t('panel.cfgOutlineCount')),
						h('input', {
							type: 'number', min: 1, max: 100, defaultValue: cfg.ctxOutlineCount, style: S.input, 'aria-label': t('panel.cfgOutlineCount'),
							onBlur: (e) => {
								const v = Math.max(1, Math.min(100, Math.round(Number(e.target.value)) || 30));
								e.target.value = String(v);
								if (v !== cfg.ctxOutlineCount) save('ctxOutlineCount', v);
							},
						})));
			};
		}

		// ---------- quote bridge: reader selection → conversation composer ----------
		// `inputActions.insertQuote` is a Session-scoped standard prop; the reader
		// panel is global. A null-rendering bridge component parked in the
		// composer dock captures the actions object for the panel to call.
		const quoteBridge = { actions: null };
		function findInputActions(props) {
			if (!props || typeof props !== 'object') return null;
			for (const value of Object.values(props)) {
				if (value && typeof value === 'object' && typeof value.insertQuote === 'function') return value;
			}
			for (const value of Object.values(props)) {
				if (value && typeof value === 'object') {
					for (const inner of Object.values(value)) {
						if (inner && typeof inner === 'object' && typeof inner.insertQuote === 'function') return inner;
					}
				}
			}
			return null;
		}
		function makeQuoteBridge() {
			return function DocReaderQuoteBridge(props) {
				const found = findInputActions(props);
				useEffect(() => {
					quoteBridge.actions = found;
					return () => { if (quoteBridge.actions === found) quoteBridge.actions = null; };
				}, [found]);
				return null;
			};
		}
		/** v2.0.2 (third review): ONE "last copy only" ticket for every copy that reports in the status line — the toolbar's
		 * copy-path, the selection bar, the reader's own menu and the standard menu (each used to count on its own, so a late
		 * failure of one could turn another's success into a failure). `live` counts the panels mounted: a copy that answers
		 * after its panel closed says nothing — its request used to wait for the panel's next mount and pop up there. And a
		 * panel that was closed and opened again is ANOTHER panel: the request remembers the generation it started in (fourth
		 * review — a count of mounted panels, 1 → 0 → 1, let it through). */
		const copyTicket = { seq: 0, live: 0, mount: 0 }; // `mount`: the generation of the panel — one more for every mount

		/** v2.0.2: text to the clipboard — and whether it got there. The seven "copy" entries used to light their "Copied"
		 * at the click: before navigator.clipboard.writeText had answered, without it, and against its refusal (a
		 * document that is not focused, a permission denied). True only once the write resolved — no Clipboard API,
		 * a synchronous throw and a rejected promise are all false, and the entries then say the copy failed. */
		async function copyToClipboard(text) {
			try { await navigator.clipboard.writeText(text); return true; } catch { return false; }
		}

		/** Quote a selection into the chat composer; returns 'chat' | 'copied' | null. */
		async function quoteSelectionToChat(displayName, text) {
			const trimmed = String(text ?? '').trim();
			if (!trimmed) return null;
			const quoted = trimmed.split('\n').map((line) => `> ${line}`).join('\n');
			const withSource = `> 《${displayName}》\n${quoted}`.slice(0, 8000);
			const actions = quoteBridge.actions;
			if (actions) {
				try {
					if (actions.insertQuote(withSource)) return 'chat';
				} catch { /* fall back to the clipboard */ }
			}
			return (await copyToClipboard(withSource)) ? 'copied' : null; // v2.0.2: one function decides what a failed copy is
		}

		// ---------- input-trigger source: "@doc" recent-documents references ----------
		// Same registration contract the official ui-reference source uses
		// (ctx.get('inputTriggers').registerSource). Candidates come straight from
		// the reader's recent list in localStorage — no Host round-trip.
		function makeDocSource(t, activatePanel) {
			return {
				trigger: '@',
				name: 'doc-reader',
				async candidates(_session, req) {
					const query = String(req?.query ?? '').toLowerCase();
					const recent = readRecentSafe();
					return recent.slice(0, 12)
						.filter((e) => !query || e.path.toLowerCase().includes(query))
						.map((e) => {
							const name = e.path.slice(e.path.lastIndexOf('/') + 1);
							const slash = e.path.lastIndexOf('/');
							const parent = slash > 0 ? e.path.slice(0, slash) : '';
							return {
								name,
								description: parent || undefined,
								icon: 'file',
								section: t('panel.atDocs'),
								value: JSON.stringify({ path: e.path }),
							};
						});
				},
				onPick({ candidate }) {
					try {
						const value = JSON.parse(candidate?.value);
						if (value && typeof value.path === 'string' && value.path.startsWith('/')) {
							const base = value.path.slice(value.path.lastIndexOf('/') + 1);
							return {
								insert: {
									source: 'doc-reader',
									ref: value.path,
									label: base,
									appearance: 'file',
									clipboardText: value.path,
								},
							};
						}
					} catch { /* malformed value should not happen; ignore */ }
					return undefined;
				},
				openReference(_session, { ref }) {
					if (typeof ref === 'string' && ref.startsWith('/') && kindOf(ref)) {
						activatePanel();
						requestReaderOpen(ref);
						return true;
					}
					return false;
				},
				codec: { clipboardText: (ref) => ref, serialize: async (ref) => ref },
			};
		}

		return {
			inject: ['slots', 'locale', 'layout'],
			apply(ctx) {
				ctx.effect(() => {
					const disposers = Object.entries(LOCALES)
						.map(([locale, dict]) => ctx.locale.register('doc-reader', locale, dict));
					return () => { for (const dispose of disposers.reverse()) dispose(); };
				}, 'dsh-doc-reader: locale');
				const t = ctx.locale.bind('doc-reader');
				// v1.0.80: optional host services are taken with ctx.get() only — an `inject`
				// entry the host cannot satisfy keeps the whole plugin pending
				const optionalService = (name) => { try { return ctx.get?.(name) ?? null; } catch { return null; } };
				const warn = (what, error) => ctx.logger?.warn?.(`doc-reader ${what}: ${error?.message ?? error}`);
				// v1.0.81: the host's context-menu service, or null. It carries the actions this
				// plugin adds to the official menus (registered below) AND the reader's own
				// selection menu, which becomes a standard menu while the service is here
				const contextMenus = optionalService('contextMenus');
				const menus = typeof contextMenus?.register === 'function' && typeof contextMenus?.open === 'function' ? contextMenus : null;
				// v1.0.82: a click on a "related session" (content sidebar) jumps back into it
				const openSession = (sessionId) => { try { ctx.get('uiWorkspace')?.openSession?.(sessionId); } catch { /* service absent */ } };
				ctx.effect(() => ctx.slots.inject('main', () => ctx.slots.register(
					{ name: 'main', key: 'doc-reader' },
					withReaderBoundary(makeReaderPanel(t, menus, openSession), t),
				)), 'dsh-doc-reader: main panel');
				ctx.effect(() => ctx.slots.inject('sidebar.panellist', () => ctx.slots.register(
					{ name: 'sidebar.panellist', id: 'doc-reader', order: 60, label: t('panel.title') },
					PanelIcon,
				)), 'dsh-doc-reader: sidebar entry');
				// "open in reader" from the document-preview panel and from
				// files the built-in preview cannot render (both pass {absolutePath})
				const activateReader = () => { try { ctx.layout?.selectPanel('doc-reader'); } catch { /* panel already active or layout absent */ } };
				const sidebarRight = optionalService('sidebarRight');
				// the navigation controller, aimed at one session. The preview panel's handoff
				// opens a new reader tab in that panel's session (the standard `sessionId`
				// prop); a document link inside a reader tab passes `replaceTab` so the linked
				// file takes the tab's place. false = the caller falls back to the main panel.
				const openInRightbar = sidebarRight
					? (sessionId, path, options = {}) => {
						if (typeof sessionId !== 'string' || !sessionId) return false;
						try { sidebarRight.openResourceIn(sessionId, fileAddressFor(sessionId, path), { kind: RIGHT_TAB_KIND, ...options }); return true; } catch (error) { warn('rightbar open failed', error); return false; }
					}
					: null;
				// the right tab's exit to the built-in preview: the controller with an explicit
				// kind — the tab's own `actions.openResource` drops `kind`, and without it the
				// registry would hand an .epub straight back to the reader tab
				const openOfficialPreview = sidebarRight
					? (sessionId, contentId, paneId) => {
						if (typeof sessionId !== 'string' || !sessionId) return false;
						try { sidebarRight.openResourceIn(sessionId, contentId, { kind: 'text', ...(paneId ? { paneId } : {}) }); return true; } catch (error) { warn('rightbar open failed', error); return false; }
					}
					: null;
				const handoff = makeReaderHandoff(t, activateReader, openInRightbar);
				ctx.effect(() => ctx.slots.inject('sidebar.right.tab.document.actions', () => ctx.slots.register(
					{ name: 'sidebar.right.tab.document.actions', id: 'dsh-doc-reader', locale: 'doc-reader' },
					handoff,
				)), 'dsh-doc-reader: document preview handoff');
				ctx.effect(() => ctx.slots.inject('sidebar.right.tab.document.unpreviewable', () => ctx.slots.register(
					{ name: 'sidebar.right.tab.document.unpreviewable', id: 'dsh-doc-reader', locale: 'doc-reader' },
					handoff,
				)), 'dsh-doc-reader: unpreviewable handoff');
				// v1.0.80: the reader as a right-sidebar tab type + its body. Both exist only
				// while the host has the right sidebar — the package that also declares the slot.
				try {
					const sidebarRightTabs = optionalService('sidebarRightTabs');
					if (typeof sidebarRightTabs?.register !== 'function') throw new Error('service unavailable');
					// v1.0.89: the claimed formats follow the "take over every format" switch, so the
					// type is registered again whenever the setting is saved (the registry keeps
					// the patterns of one registration fixed and refuses a second id, hence
					// unregister → register)
					let unregisterTabType = null;
					let tabTypeInForce = null; // the patterns of the registration that is live
					const registerTabType = () => {
						const next = rightTabPatterns();
						if (typeof unregisterTabType === 'function') { try { unregisterTabType(); } catch { /* already withdrawn */ } }
						unregisterTabType = null;
						const attempt = (patterns) => {
							try {
								unregisterTabType = sidebarRightTabs.register({ id: RIGHT_TAB_ID, kind: RIGHT_TAB_KIND, patterns, title: rightTabTitle });
								tabTypeInForce = patterns;
								return true;
							} catch (error) { warn('right tab type registration failed', error); unregisterTabType = null; return false; }
						};
						if (attempt(next)) return;
						// the new declaration was refused (the host threw): put the previous one
						// back, so the tab does not vanish over a failed switch
						if (tabTypeInForce && tabTypeInForce !== next) attempt(tabTypeInForce);
					};
					ctx.effect(() => {
						registerTabType();
						window.addEventListener(SETTINGS_EVENT, registerTabType);
						return () => {
							window.removeEventListener(SETTINGS_EVENT, registerTabType);
							if (typeof unregisterTabType === 'function') unregisterTabType();
							unregisterTabType = null;
						};
					}, 'dsh-doc-reader: right tab type');
					ctx.effect(() => ctx.slots.inject('sidebar.right.pane.tab', () => ctx.slots.register(
						{ name: 'sidebar.right.pane.tab', key: RIGHT_TAB_ID },
						makeReaderRightTab(t, activateReader, openInRightbar, openOfficialPreview),
					)), 'dsh-doc-reader: right tab body');
				} catch (error) {
					warn('sidebarRightTabs unavailable', error);
				}
				// v1.0.81: official right-click menus. The contributions live here, in apply(),
				// because their actions are defined OUTSIDE the reader panel — they reach it
				// through the same handoffs as the tool and command cards. Each registration
				// sits in its own ctx.effect, so unloading this plugin withdraws its actions.
				if (menus) {
					const registerMenu = (name, contribution) => {
						try { ctx.effect(() => menus.register(contribution), `dsh-doc-reader: ${name} menu`); }
						catch (error) { warn(`${name} menu unavailable`, error); }
					};
					const openFailed = () => t('panel.menuOpenFailed');
					// the clicked file. The official target does not promise an absolute path,
					// and the reader opens absolute paths of the types it renders — anything
					// else stays visible but disabled
					registerMenu('file', {
						id: 'dsh-doc-reader.file',
						target: 'file',
						order: 50, // ahead of the built-in file actions (100 and 200)
						resolve(value) {
							const path = typeof value?.path === 'string' ? value.path : '';
							const disabled = !(isAbsolutePath(path) && kindOf(path));
							const actions = [{
								id: 'open-in-reader', label: t('panel.openInReader'), disabled, failureLabel: openFailed(),
								run: () => { activateReader(); requestReaderOpen(path); },
							}];
							// beside the conversation — only while the host has the right sidebar.
							// A file it cannot place there still opens in the main panel
							if (openInRightbar) actions.push({
								id: 'read-in-rightbar', label: t('panel.readInRightbar'), disabled, failureLabel: openFailed(),
								run: () => { if (!openInRightbar(value?.sessionId, path)) { activateReader(); requestReaderOpen(path); } },
							});
							return actions;
						},
					});
					// a local picture only: a remote image carries a url, not a file
					registerMenu('image', {
						id: 'dsh-doc-reader.image',
						target: 'image',
						order: 50,
						resolve(value) {
							const path = typeof value?.path === 'string' ? value.path : '';
							if (!(isAbsolutePath(path) && kindOf(path) === 'image')) return [];
							return [{ id: 'open-in-reader', label: t('panel.openInReader'), failureLabel: openFailed(), run: () => { activateReader(); requestReaderOpen(path); } }];
						},
					});
					// a folder: the reader's own file browser, opened AT that folder
					registerMenu('directory', {
						id: 'dsh-doc-reader.directory',
						target: 'directory',
						order: 50,
						resolve(value) {
							const dir = typeof value?.path === 'string' ? value.path : '';
							return [{
								id: 'browse-in-reader', label: t('panel.menuBrowseFolder'), disabled: !isAbsolutePath(dir), failureLabel: openFailed(),
								run: () => { activateReader(); requestReaderBrowse(dir); },
							}];
						},
					});
					// the reader's own selection menu. The panel opens it with this plugin's
					// target kind (the runtime does not validate custom kinds); the actions are
					// the ones the panel's built-in menu has, in its order
					registerMenu('selection', {
						id: 'dsh-doc-reader.selection',
						target: SELECTION_MENU_KIND,
						order: 100,
						resolve(value) {
							const text = typeof value?.text === 'string' ? value.text : '';
							const path = typeof value?.path === 'string' ? value.path : '';
							const name = typeof value?.name === 'string' && value.name ? value.name : path.slice(path.lastIndexOf('/') + 1);
							// it replaces a menu INSIDE the panel: it follows the panel's language setting
							const label = makePanelT(t, getSettings().lang);
							const actions = [];
							if (text) {
								actions.push(
									{ id: 'quote', label: label('panel.quoteToChat'), run: async () => {
										const outcome = await quoteSelectionToChat(name, text);
										requestPanelAction({ type: 'flash', message: label(outcome === 'chat' ? 'panel.quotedToChat' : outcome === 'copied' ? 'panel.quoteCopied' : 'panel.quoteFailed') });
									} },
									{ id: 'copy', label: label('panel.menuCopy'), run: async () => { // v2.0.2: the note in the panel follows the clipboard — it said "Copied" whatever writeText did
										const id = ++copyTicket.seq;
										const mount = copyTicket.mount; // the generation of the panel it was started in
										const ok = await copyToClipboard(text);
										if (id !== copyTicket.seq || copyTicket.live === 0 || copyTicket.mount !== mount) return; // a later copy has taken over, or the panel it was started from is gone — closed, or closed and opened again: its request must not wait for a later panel — NO panel mounted now, or another one in its place
										requestPanelAction({ type: 'flash', message: label(ok ? 'panel.copied' : 'panel.copyFailed') });
									} },
									{ id: 'search', label: label('panel.menuSearchInDoc'), run: () => { activateReader(); requestPanelAction({ type: 'search', term: text }); } },
									{ id: 'translate', label: label('panel.translate'), run: () => { activateReader(); requestPanelAction({ type: 'translate', text }); } },
								);
							}
							if (path && isAbsolutePath(path) && kindOf(path)) actions.push({ id: 'reveal', label: label('panel.revealInFinder'), run: () => { void fetch(REVEAL_URL(path)).catch(() => { /* host offline */ }); } });
							return actions;
						},
					});
				}
				// agent tool result card in the chat flow ("open in reader" bridge)
				ctx.effect(() => ctx.slots.inject('tool.call.toolview', () => ctx.slots.register(
					{ name: 'tool.call.toolview', key: 'doc_reader' },
					makeToolCard(t, activateReader),
				)), 'dsh-doc-reader: tool result card');
				// v0.6.0：/doc 斜杠命令反馈卡片（与微读插件同款样式，路径可点击）
				ctx.effect(() => ctx.slots.inject('conversation.chat.commandview', () => ctx.slots.register(
					{ name: 'conversation.chat.commandview', key: 'doc' },
					makeCommandCard(t, activateReader),
				)), 'dsh-doc-reader: /doc command card');
			// v1.0.76: /note command card (same card — the saved note's path is clickable)
			ctx.effect(() => ctx.slots.inject('conversation.chat.commandview', () => ctx.slots.register(
				{ name: 'conversation.chat.commandview', key: 'note' },
				makeCommandCard(t, activateReader, 'note'),
			)), 'dsh-doc-reader: /note command card');
			// v1.0.76: "save as note" in the assistant-actions strip of a finalized answer
			ctx.effect(() => ctx.slots.inject('conversation.chat.assistant-actions', () => ctx.slots.register(
				{ name: 'conversation.chat.assistant-actions', id: 'dsh-doc-reader', order: 12, locale: 'doc-reader' },
				makeSaveNoteAction(t, activateReader),
			)), 'dsh-doc-reader: save-as-note action');
			// v1.0.84: the card form of "save as note" — the body of the `save_as_note` kind
			// the Host registers (index.js) while the optional actionCards service is there.
			// That service is an experimental package the desktop profile does not assemble:
			// take it through ctx.get, never name it in inject. Its absence is the normal
			// case and passes in silence; a registry that is there but rejects the body is
			// reported once.
			const actionCards = optionalService('actionCards');
			if (typeof actionCards?.register === 'function') {
				try {
					ctx.effect(() => actionCards.register({ action: 'save_as_note', locale: 'doc-reader', Body: makeSaveNoteCardBody(activateReader) }), 'dsh-doc-reader: save-as-note card body');
				} catch (error) {
					warn('save-as-note card body unavailable', error);
				}
			}
				// v0.6.0：跨插件打开桥——其他插件（如微读命令卡片）派发 cancelable 的
				// dsh:open-in-reader 事件；本插件在时 preventDefault 接管并在面板打开，
				// 不在时事件无人处理，派发方自行回退（如系统默认应用打开）。
				ctx.effect(() => {
					const onOpenInReader = (ev) => {
						const target = typeof ev?.detail?.path === 'string' ? ev.detail.path.trim() : '';
						if (!target) return;
						ev.preventDefault();
						activateReader();
						requestReaderOpen(target);
					};
					window.addEventListener('dsh:open-in-reader', onOpenInReader);
					return () => { window.removeEventListener('dsh:open-in-reader', onOpenInReader); };
				}, 'dsh-doc-reader: open-in-reader bridge');
				// standard settings row on the plugin manager row
				ctx.effect(() => ctx.slots.inject('plugins.row.config', () => ctx.slots.register(
					{ name: 'plugins.row.config', key: 'dsh-document-reader#dsh-doc-reader', label: () => t('panel.rowConfig') },
					makeRowConfig(t),
				)), 'dsh-doc-reader: row config');
			// v1.0.83: the "Notes Reader" page of the standard settings dialog. `settings.section`
			// is declared by the settings shell (ui-settings-general — package.json lists it in
			// dsh.client.inject so it loads first); slots.inject waits for that declaration and
			// runs the callback once per declaration lifetime, so a host without the shell never
			// registers the page. Owner props: { close } and, for the declared locale, t.
			try {
				ctx.effect(() => ctx.slots.inject('settings.section', () => ctx.slots.register(
					{ name: 'settings.section', id: 'dsh-doc-reader', order: 30, label: () => t('panel.title'), locale: 'doc-reader' }, // after the official agent-presets page (20)
					ReaderSettingsSection,
				)), 'dsh-doc-reader: settings section');
			} catch (error) {
				warn('settings section unavailable', error);
			}
			// global shortcut: activate the reader and focus its path input
			try {
				ctx.effect(() => ctx.shortcuts.register({
					id: 'doc-reader.open',
					label: () => t('panel.shortcutOpen'),
					aliases: ['doc reader', 'open in reader'],
					defaults: {
						'desktop:macos': { code: 'KeyO', modifiers: ['primary', 'shift'] },
						'desktop:windows': { code: 'KeyO', modifiers: ['primary', 'shift'] },
						'desktop:linux': { code: 'KeyO', modifiers: ['primary', 'shift'] },
						'web:macos': { code: 'KeyO', modifiers: ['primary', 'shift'] },
						'web:windows': { code: 'KeyO', modifiers: ['primary', 'shift'] },
						'web:linux': { code: 'KeyO', modifiers: ['primary', 'shift'] },
					},
					resolve: () => ({
						status: 'handled',
						run: () => {
							focusPathRequested = true;
							try { ctx.layout?.selectPanel('doc-reader'); } catch { /* already active */ }
							try { window.dispatchEvent(new (window.CustomEvent ?? window.Event)('doc-reader:focus-path')); } catch { /* no window */ }
						},
					}),
				}), 'dsh-doc-reader: open shortcut');
			} catch (error) {
				ctx.logger?.warn?.(`doc-reader shortcut registration failed: ${error?.message ?? error}`);
			}
			// quote bridge: capture Session inputActions from the composer dock so the
			// global reader panel can insert a blockquote into the chat draft
			ctx.effect(() => ctx.slots.inject('conversation.composer.dock', () => ctx.slots.register(
				{ name: 'conversation.composer.dock', id: 'doc-reader-bridge', order: 99 },
				makeQuoteBridge(),
			)), 'dsh-doc-reader: quote bridge');
			// "@doc" reference source in the composer trigger menu (recent documents)
			try {
				const inputTriggers = ctx.get('inputTriggers');
				ctx.effect(() => inputTriggers.registerSource(makeDocSource(t, activateReader)), 'dsh-doc-reader: @doc source');
			} catch (error) {
				ctx.logger?.warn?.(`doc-reader inputTriggers unavailable: ${error?.message ?? error}`);
			}
			},
		};
	},
});
