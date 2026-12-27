import DOMPurify from 'dompurify';
import { useEffect, useMemo, useRef } from 'react';
import { renderSafeMarkdown } from '../lib/markdown';

interface MarkdownBodyProps {
  content: string;
  knownHandles?: string[];
  className?: string;
}

async function copyText(text: string): Promise<boolean> {
  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fall through to legacy copy fallback
    }
  }
  try {
    const textarea = document.createElement('textarea');
    textarea.value = text;
    textarea.setAttribute('readonly', '');
    textarea.style.position = 'fixed';
    textarea.style.opacity = '0';
    document.body.appendChild(textarea);
    textarea.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(textarea);
    return ok;
  } catch {
    return false;
  }
}

export function MarkdownBody({
  content,
  knownHandles = [],
  className = '',
}: MarkdownBodyProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const handlesKey = knownHandles.join(',');

  const safeHtml = useMemo(
    () => renderSafeMarkdown(content, knownHandles),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [content, handlesKey],
  );

  useEffect(() => {
    const root = containerRef.current;
    if (!root) return;

    const cleanups: Array<() => void> = [];
    const preBlocks = root.querySelectorAll('pre');

    for (const pre of preBlocks) {
      if (pre.querySelector('.code-block-toolbar')) continue;
      const codeEl = pre.querySelector('code');
      if (!codeEl) continue;

      const langMatch = codeEl.className.match(/language-([a-z0-9_+-]+)/i);
      const lang = langMatch ? langMatch[1] : 'code';

      const toolbar = document.createElement('div');
      toolbar.className = 'code-block-toolbar';

      const langLabel = document.createElement('span');
      langLabel.textContent = lang;

      const copyBtn = document.createElement('button');
      copyBtn.type = 'button';
      copyBtn.className = 'code-copy-button';
      copyBtn.textContent = 'Copy';

      let resetTimer: ReturnType<typeof setTimeout> | null = null;
      const handleClick = () => {
        const text = codeEl.textContent ?? '';
        void copyText(text).then((ok) => {
          copyBtn.textContent = ok ? 'Copied' : 'Copy failed';
          if (resetTimer) clearTimeout(resetTimer);
          resetTimer = setTimeout(() => {
            copyBtn.textContent = 'Copy';
          }, 1600);
        });
      };

      copyBtn.addEventListener('click', handleClick);
      toolbar.appendChild(langLabel);
      toolbar.appendChild(copyBtn);
      pre.insertBefore(toolbar, pre.firstChild);

      cleanups.push(() => {
        copyBtn.removeEventListener('click', handleClick);
        if (resetTimer) clearTimeout(resetTimer);
      });
    }

    return () => {
      for (const fn of cleanups) fn();
    };
  }, [safeHtml]);

  return (
    <div
      ref={containerRef}
      className={`markdown-body ${className}`.trim()}
      dangerouslySetInnerHTML={{ __html: safeHtml }}
    />
  );
}

export function SafeHeadline({ html }: { html: string }) {
  const sanitized = useMemo(
    () =>
      DOMPurify.sanitize(html, {
        ALLOWED_TAGS: ['b', 'mark'],
        ALLOWED_ATTR: [],
      }),
    [html],
  );

  return (
    <span
      className="search-headline"
      dangerouslySetInnerHTML={{ __html: sanitized }}
    />
  );
}
