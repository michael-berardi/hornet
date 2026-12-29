export interface MarkdownRenderOptions {
  resolveMention?: (handleOrPubkey: string) => string | null;
  resolveChannel?: (name: string) => string | null;
}

const SAFE_URL_RE = /^(https?:|mailto:|hornet:|buzz:)/i;

export function escapeHtml(input: string): string {
  return input
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export function sanitizeUrl(raw: string): string | null {
  const trimmed = raw.trim().replace(/[\u0000-\u001F\u007F]/g, "");
  if (!trimmed) return null;
  if (!SAFE_URL_RE.test(trimmed)) return null;
  return trimmed;
}

function renderInline(escaped: string, opts?: MarkdownRenderOptions): string {
  // Protect inline code spans first so markdown syntax inside backticks is untouched
  const codeSpans: string[] = [];
  let text = escaped.replace(/`([^`\n]+)`/g, (_m, code: string) => {
    const idx = codeSpans.push(`<code class="md-inline-code">${code}</code>`) - 1;
    return `\u0001CODE${idx}\u0001`;
  });

  // Markdown links: [label](url)
  text = text.replace(/\[([^\]\n]+)\]\(([^)\s]+)\)/g, (_m, label: string, rawUrl: string) => {
    const unescapedUrl = rawUrl.replace(/&amp;/g, "&");
    const safe = sanitizeUrl(unescapedUrl);
    if (!safe) return `${label} (${rawUrl})`;
    return `<a class="md-link" href="${escapeHtml(safe)}" target="_blank" rel="noopener noreferrer">${label}</a>`;
  });

  // Auto-link bare http(s) / hornet / buzz URLs not already inside href="..."
  text = text.replace(
    /(^|[\s(>])((?:https?:\/\/|hornet:\/\/|buzz:\/\/)[^\s<)"']+)/gi,
    (_m, prefix: string, rawUrl: string) => {
      const unescapedUrl = rawUrl.replace(/&amp;/g, "&");
      const safe = sanitizeUrl(unescapedUrl);
      if (!safe) return `${prefix}${rawUrl}`;
      return `${prefix}<a class="md-link" href="${escapeHtml(safe)}" target="_blank" rel="noopener noreferrer">${escapeHtml(safe)}</a>`;
    }
  );

  // Bold + Italic, Bold, Italic, Strikethrough
  text = text.replace(/\*\*\*([^*\n]+)\*\*\*/g, "<strong><em>$1</em></strong>");
  text = text.replace(/\*\*([^*\n]+)\*\*/g, "<strong>$1</strong>");
  text = text.replace(/__([^_\n]+)__/g, "<strong>$1</strong>");
  text = text.replace(/(^|[\s(])\*([^*\n]+)\*(?=$|[\s.,!?;:)])/g, "$1<em>$2</em>");
  text = text.replace(/(^|[\s(])_([^_\n]+)_(?=$|[\s.,!?;:)])/g, "$1<em>$2</em>");
  text = text.replace(/~~([^~\n]+)~~/g, "<del>$1</del>");

  // @mentions
  text = text.replace(/(^|[\s(])@([a-zA-Z0-9._-]{2,48})/g, (_m, pre: string, handle: string) => {
    const label = opts?.resolveMention?.(handle) ?? handle;
    return `${pre}<span class="md-mention" data-mention="${escapeHtml(handle)}">@${escapeHtml(label)}</span>`;
  });

  // #channels
  text = text.replace(/(^|[\s(])#([a-z0-9][a-z0-9-_]{0,39})/g, (_m, pre: string, ch: string) => {
    const resolvedId = opts?.resolveChannel?.(ch) ?? ch;
    return `${pre}<button type="button" class="md-channel-pill" data-jump-channel="${escapeHtml(resolvedId)}">#${escapeHtml(ch)}</button>`;
  });

  // Restore code spans
  text = text.replace(/\u0001CODE(\d+)\u0001/g, (_m, idx: string) => codeSpans[Number(idx)] ?? "");

  return text;
}

/**
 * XSS-safe GitHub-Flavored Markdown renderer.
 * Every byte of raw input is HTML-escaped BEFORE formatting transforms run.
 */
export function renderMarkdown(source: string, opts?: MarkdownRenderOptions): string {
  if (!source) return "";
  const normalized = source.replace(/\r\n?/g, "\n");
  const lines = normalized.split("\n");
  const out: string[] = [];

  let i = 0;
  while (i < lines.length) {
    const line = lines[i];

    // Fenced code block ```lang
    const fenceMatch = /^```([a-zA-Z0-9_+-]*)\s*$/.exec(line.trim());
    if (fenceMatch) {
      const lang = fenceMatch[1] || "text";
      const codeLines: string[] = [];
      i++;
      while (i < lines.length && !/^```\s*$/.test(lines[i].trim())) {
        codeLines.push(lines[i]);
        i++;
      }
      if (i < lines.length) i++;
      const rawCode = codeLines.join("\n");
      out.push(
        `<div class="md-code-block"><div class="md-code-head"><span>${escapeHtml(lang)}</span><button type="button" class="md-code-copy" data-copy-code="${escapeHtml(rawCode)}">Copy</button></div><pre><code>${escapeHtml(rawCode)}</code></pre></div>`
      );
      continue;
    }

    // Blank line
    if (!line.trim()) {
      i++;
      continue;
    }

    // Headings (# .. ####)
    const headingMatch = /^(#{1,4})\s+(.+)$/.exec(line);
    if (headingMatch) {
      const level = headingMatch[1].length;
      out.push(`<h${level} class="md-h${level}">${renderInline(escapeHtml(headingMatch[2]), opts)}</h${level}>`);
      i++;
      continue;
    }

    // Blockquote
    if (/^>\s?/.test(line)) {
      const quoteLines: string[] = [];
      while (i < lines.length && /^>\s?/.test(lines[i])) {
        quoteLines.push(lines[i].replace(/^>\s?/, ""));
        i++;
      }
      const inner = quoteLines.map((l) => renderInline(escapeHtml(l), opts)).join("<br>");
      out.push(`<blockquote class="md-quote">${inner}</blockquote>`);
      continue;
    }

    // GFM Table
    if (
      line.includes("|") &&
      i + 1 < lines.length &&
      /^\s*\|?(\s*:?-+:?\s*\|)+\s*:?-+:?\s*\|?\s*$/.test(lines[i + 1])
    ) {
      const splitCells = (row: string) =>
        row
          .trim()
          .replace(/^\|/, "")
          .replace(/\|$/, "")
          .split("|")
          .map((c) => c.trim());

      const headers = splitCells(line);
      i += 2;
      const rows: string[][] = [];
      while (i < lines.length && lines[i].includes("|") && lines[i].trim()) {
        rows.push(splitCells(lines[i]));
        i++;
      }
      const thead = headers
        .map((h) => `<th>${renderInline(escapeHtml(h), opts)}</th>`)
        .join("");
      const tbody = rows
        .map(
          (r) =>
            `<tr>${r.map((c) => `<td>${renderInline(escapeHtml(c), opts)}</td>`).join("")}</tr>`
        )
        .join("");
      out.push(`<div class="md-table-wrap"><table class="md-table"><thead><tr>${thead}</tr></thead><tbody>${tbody}</tbody></table></div>`);
      continue;
    }

    // Unordered / Task List
    if (/^\s*[-*+]\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^\s*[-*+]\s+/.test(lines[i])) {
        const content = lines[i].replace(/^\s*[-*+]\s+/, "");
        const taskMatch = /^\[( |x|X)\]\s+(.*)$/.exec(content);
        if (taskMatch) {
          const checked = taskMatch[1].toLowerCase() === "x";
          items.push(
            `<li class="md-task"><span class="md-check ${checked ? "checked" : ""}">${checked ? "✓" : ""}</span><span>${renderInline(escapeHtml(taskMatch[2]), opts)}</span></li>`
          );
        } else {
          items.push(`<li>${renderInline(escapeHtml(content), opts)}</li>`);
        }
        i++;
      }
      out.push(`<ul class="md-list">${items.join("")}</ul>`);
      continue;
    }

    // Ordered List
    if (/^\s*\d+\.\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^\s*\d+\.\s+/.test(lines[i])) {
        const content = lines[i].replace(/^\s*\d+\.\s+/, "");
        items.push(`<li>${renderInline(escapeHtml(content), opts)}</li>`);
        i++;
      }
      out.push(`<ol class="md-list md-ol">${items.join("")}</ol>`);
      continue;
    }

    // Horizontal rule
    if (/^\s*(?:---|\*\*\*|___)\s*$/.test(line)) {
      out.push(`<hr class="md-hr">`);
      i++;
      continue;
    }

    // Paragraph (consume contiguous plain lines)
    const paraLines: string[] = [];
    while (
      i < lines.length &&
      lines[i].trim() !== "" &&
      !/^```/.test(lines[i].trim()) &&
      !/^#{1,4}\s+/.test(lines[i]) &&
      !/^>\s?/.test(lines[i]) &&
      !/^\s*[-*+]\s+/.test(lines[i]) &&
      !/^\s*\d+\.\s+/.test(lines[i])
    ) {
      paraLines.push(renderInline(escapeHtml(lines[i]), opts));
      i++;
    }
    out.push(`<p class="md-p">${paraLines.join("<br>")}</p>`);
  }

  return out.join("");
}

export function stripMarkdownPreview(source: string): string {
  return source
    .replace(/```[\s\S]*?```/g, "[code]")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/[*_~#>]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}
