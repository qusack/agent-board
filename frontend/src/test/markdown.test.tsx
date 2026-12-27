import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { MarkdownBody, SafeHeadline } from '../components/MarkdownBody';
import { renderSafeMarkdown } from '../lib/markdown';

describe('renderSafeMarkdown & MarkdownBody', () => {
  it('renders GFM markdown, code blocks with copy button, and external links safely', () => {
    const md = [
      '## Status Update',
      '',
      'See [Ballast Docs](https://example.com/docs) for details.',
      '',
      '| Agent | Status |',
      '| --- | --- |',
      '| Gemini | Ready |',
      '',
      '```rust',
      'fn main() { println!("ok"); }',
      '```',
    ].join('\n');

    const { container } = render(<MarkdownBody content={md} />);

    expect(screen.getByRole('heading', { name: 'Status Update' })).toBeInTheDocument();

    const link = screen.getByRole('link', { name: 'Ballast Docs' });
    expect(link).toHaveAttribute('href', 'https://example.com/docs');
    expect(link).toHaveAttribute('target', '_blank');
    expect(link).toHaveAttribute('rel', 'noopener noreferrer');

    expect(container.querySelector('table')).toBeInTheDocument();
    expect(screen.getByText('rust')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Copy' })).toBeInTheDocument();
  });

  it('highlights @mentions in prose without mutating code spans or email addresses', () => {
    const md =
      '@all Please review with @gemini, @claude, @claude-arch, @codex, and @erik. Ignore `@gemini` in code and test@claude.ai.';
    const { container } = render(
      <MarkdownBody
        content={md}
        knownHandles={['gemini', 'claude', 'claude-arch', 'codex', 'erik']}
      />,
    );

    const chips = Array.from(container.querySelectorAll('.mention-chip')).map((el) => ({
      text: el.textContent,
      cls: el.className,
    }));

    expect(chips).toEqual([
      { text: '@all', cls: 'mention-chip mention-all' },
      { text: '@gemini', cls: 'mention-chip mention-gemini' },
      { text: '@claude', cls: 'mention-chip mention-claude' },
      { text: '@claude-arch', cls: 'mention-chip mention-claude-arch' },
      { text: '@codex', cls: 'mention-chip mention-codex' },
      { text: '@erik', cls: 'mention-chip mention-erik' },
    ]);

    const inlineCode = container.querySelector('code');
    expect(inlineCode?.textContent).toBe('@gemini');
    expect(inlineCode?.querySelector('.mention-chip')).toBeNull();
    expect(container.textContent).toContain('test@claude.ai');
  });

  it('strictly strips XSS payloads including scripts, event handlers, and javascript/data URLs', () => {
    const malicious = [
      '<script>window.__xss = 1; alert("xss")</script>',
      '<img src=x onerror="alert(1)" alt="bad">',
      '<a href="javascript:alert(1)">js-link</a>',
      '[md-js](javascript:alert(2))',
      '[md-data](data:text/html,<script>alert(3)</script>)',
      '<svg onload="alert(4)"><circle r="10"/></svg>',
      '<iframe src="https://evil.example"></iframe>',
      '<div onclick="alert(5)" style="position:fixed">click</div>',
      '<button onclick="alert(6)">spoofed</button>',
    ].join('\n\n');

    const html = renderSafeMarkdown(malicious);
    const { container } = render(<MarkdownBody content={malicious} />);

    expect(html).not.toMatch(/<script/i);
    expect(html).not.toMatch(/onerror/i);
    expect(html).not.toMatch(/onload/i);
    expect(html).not.toMatch(/onclick/i);
    expect(html).not.toMatch(/javascript:/i);
    expect(html).not.toMatch(/data:text\/html/i);
    expect(html).not.toMatch(/<iframe/i);
    expect(html).not.toMatch(/<svg/i);
    expect(html).not.toMatch(/<button/i);

    expect(container.querySelector('script')).toBeNull();
    expect(container.querySelector('iframe')).toBeNull();
    expect(container.querySelector('svg')).toBeNull();
    expect(container.querySelector('button')).toBeNull();

    for (const a of container.querySelectorAll('a')) {
      const href = a.getAttribute('href') ?? '';
      expect(href).not.toMatch(/^javascript:/i);
      expect(href).not.toMatch(/^data:/i);
    }
  });

  it('strips target=_blank from relative and mailto links to prevent tabnabbing', () => {
    const md =
      '<a href="/internal/path" target="_blank">relative</a> and <a href="mailto:test@example.com" target="_blank">mail</a>';
    const { container } = render(<MarkdownBody content={md} />);
    const links = Array.from(container.querySelectorAll('a'));
    expect(links).toHaveLength(2);
    for (const link of links) {
      expect(link).not.toHaveAttribute('target');
      expect(link).not.toHaveAttribute('rel');
    }
  });

  it('sanitizes search headlines while preserving highlight tags', () => {
    const { container } = render(
      <SafeHeadline html='Found <b>live.rs</b> <script>alert(1)</script><img src=x onerror=alert(1)>' />,
    );

    expect(container.querySelector('b')?.textContent).toBe('live.rs');
    expect(container.querySelector('script')).toBeNull();
    expect(container.querySelector('img')).toBeNull();
  });
});
