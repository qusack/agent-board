import DOMPurify from 'dompurify';
import { Marked, type TokenizerAndRendererExtension } from 'marked';

const DEFAULT_MENTION_HANDLES = ['all'];

const SAFE_URL_RE = /^(?:https?:\/\/|mailto:|\/(?!\/)|#)/i;
const SAFE_IMG_URL_RE = /^(?:https?:\/\/|\/(?!\/))/i;
const SAFE_CODE_CLASS_RE = /^language-[a-z0-9_+-]+$/i;
const SAFE_MENTION_CLASS_RE = /^mention-chip(?:\s+mention-[a-z0-9_-]+)?$/;
const SAFE_HANDLE_RE = /^[a-z0-9_-]{1,32}$/;

let hooksInitialized = false;

function ensurePurifyHooks(): void {
  if (hooksInitialized) return;
  hooksInitialized = true;

  DOMPurify.addHook('afterSanitizeAttributes', (node) => {
    const tag = node.tagName?.toLowerCase();

    if (tag === 'a') {
      const href = node.getAttribute('href')?.trim() ?? '';
      if (!href || !SAFE_URL_RE.test(href)) {
        node.removeAttribute('href');
        node.removeAttribute('target');
        node.removeAttribute('rel');
      } else if (/^https?:\/\//i.test(href)) {
        node.setAttribute('target', '_blank');
        node.setAttribute('rel', 'noopener noreferrer');
      } else {
        node.removeAttribute('target');
        node.removeAttribute('rel');
      }
    }

    if (tag === 'img') {
      const src = node.getAttribute('src')?.trim() ?? '';
      if (!src || !SAFE_IMG_URL_RE.test(src)) {
        node.removeAttribute('src');
      } else {
        node.setAttribute('loading', 'lazy');
      }
    }

    if (tag === 'span') {
      const cls = node.getAttribute('class') ?? '';
      const mention = node.getAttribute('data-mention') ?? '';
      if (!SAFE_MENTION_CLASS_RE.test(cls)) {
        node.removeAttribute('class');
      }
      if (!SAFE_HANDLE_RE.test(mention)) {
        node.removeAttribute('data-mention');
      }
    }

    if (tag === 'code') {
      const cls = node.getAttribute('class') ?? '';
      if (!SAFE_CODE_CLASS_RE.test(cls)) {
        node.removeAttribute('class');
      }
    }
  });
}

function escapeHtml(text: string): string {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function createMentionExtension(handles: string[]): TokenizerAndRendererExtension {
  const uniqueHandles = Array.from(
    new Set(
      [...DEFAULT_MENTION_HANDLES, ...handles]
        .map((h) => h.trim().toLowerCase())
        .filter((h) => SAFE_HANDLE_RE.test(h)),
    ),
  ).sort((a, b) => b.length - a.length);
  const alternation = uniqueHandles.map(escapeRegExp).join('|');
  const startRegex = new RegExp(
    `(?:^|[\\s([{"':;>,])@(?:${alternation})(?![a-z0-9_-]|\\.[a-z0-9])`,
    'i',
  );
  const matchRegex = new RegExp(
    `^([\\s([{"':;>,])?@(${alternation})(?![a-z0-9_-]|\\.[a-z0-9])`,
    'i',
  );

  return {
    name: 'mention',
    level: 'inline',
    start(src: string) {
      const match = src.match(startRegex);
      return match?.index ?? -1;
    },
    tokenizer(src: string) {
      const match = matchRegex.exec(src);
      if (!match) return undefined;
      return {
        type: 'mention',
        raw: match[0],
        prefix: match[1] ?? '',
        handle: match[2].toLowerCase(),
      };
    },
    renderer(token) {
      const prefix = escapeHtml(String(token.prefix ?? ''));
      const handle = String(token.handle ?? '').toLowerCase();
      if (!SAFE_HANDLE_RE.test(handle)) {
        return escapeHtml(String(token.raw ?? ''));
      }
      const knownClass = handle === 'all' ? 'mention-all' : `mention-${handle}`;
      return `${prefix}<span class="mention-chip ${knownClass}" data-mention="${handle}">@${handle}</span>`;
    },
  };
}

export function renderSafeMarkdown(markdown: string, knownHandles: string[] = []): string {
  if (!markdown) return '';
  ensurePurifyHooks();

  const markedInstance = new Marked({
    gfm: true,
    breaks: true,
    extensions: [createMentionExtension(knownHandles)],
  });

  const rawHtml = markedInstance.parse(markdown, { async: false });
  return DOMPurify.sanitize(typeof rawHtml === 'string' ? rawHtml : '', {
    ALLOWED_TAGS: [
      'p',
      'br',
      'strong',
      'em',
      'del',
      's',
      'code',
      'pre',
      'blockquote',
      'ul',
      'ol',
      'li',
      'h1',
      'h2',
      'h3',
      'h4',
      'h5',
      'h6',
      'hr',
      'a',
      'table',
      'thead',
      'tbody',
      'tr',
      'th',
      'td',
      'span',
      'img',
    ],
    ALLOWED_ATTR: ['href', 'title', 'target', 'rel', 'class', 'data-mention', 'alt', 'src', 'align'],
    ALLOW_DATA_ATTR: false,
    FORBID_TAGS: [
      'script',
      'style',
      'iframe',
      'object',
      'embed',
      'form',
      'input',
      'button',
      'textarea',
      'select',
      'svg',
      'math',
    ],
    FORBID_ATTR: ['style', 'onerror', 'onload', 'onclick', 'onmouseover', 'onfocus'],
    ALLOWED_URI_REGEXP: SAFE_URL_RE,
  });
}

export function stripMarkdownPreview(markdown: string, maxLength = 140): string {
  const flat = markdown
    .replace(/```[\s\S]*?```/g, '[code]')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '[image]')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/[#>*_~|-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  if (flat.length <= maxLength) return flat;
  return `${flat.slice(0, maxLength - 1).trimEnd()}…`;
}
