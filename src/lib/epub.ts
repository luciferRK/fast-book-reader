import JSZip from "jszip";

/**
 * Minimal EPUB parsing utilities (browser-friendly) using JSZip.
 *
 * Goal:
 * - accept an .epub File/ArrayBuffer
 * - parse container.xml -> OPF
 * - read metadata
 * - compute reading order (spine) + titles (NCX/nav.xhtml if available)
 * - extract each spine item's content as plain text
 *
 * Notes / limitations (by design):
 * - This is not a full EPUB renderer.
 * - Plain text extraction is "best effort" and may lose styling, footnotes, etc.
 * - For huge books, storing all chapter text in localStorage can exceed quota.
 */

export type ParsedEpubChapter = {
  id: string;
  title: string;
  text: string;
  href?: string;
  index: number;
};

export type ParsedEpubBook = {
  filename: string;
  title?: string;
  author?: string;
  loadedAt: number;
  chapters: ParsedEpubChapter[];
};

export type ParseEpubOptions = {
  /**
   * If true, chapters with no extracted text will be dropped.
   * Default: true
   */
  dropEmptyChapters?: boolean;
  /**
   * If provided, limits how many spine items are processed (debug / perf).
   */
  maxChapters?: number;
  /**
   * If true, attempts to create "nicer" chapter titles from headings inside content.
   * Default: true
   */
  deriveTitlesFromContentHeadings?: boolean;
};

type Container = { opfPath: string };

type Opf = {
  basePath: string;
  title?: string;
  author?: string;
  manifestById: Map<string, ManifestItem>;
  manifestByHref: Map<string, ManifestItem>;
  spine: SpineItemRef[];
  tocId?: string;
  navHref?: string;
};

type ManifestItem = {
  id: string;
  href: string;
  mediaType?: string;
  properties?: string;
};

type SpineItemRef = {
  idref: string;
  linear?: string;
};

type TocEntry = {
  href: string;
  title: string;
};

export async function parseEpubFileToPlainTextBook(
  file: File,
  options: ParseEpubOptions = {},
): Promise<ParsedEpubBook> {
  const buf = await file.arrayBuffer();
  return parseEpubArrayBufferToPlainTextBook(buf, file.name, options);
}

export async function parseEpubArrayBufferToPlainTextBook(
  epubArrayBuffer: ArrayBuffer,
  filename: string,
  options: ParseEpubOptions = {},
): Promise<ParsedEpubBook> {
  const zip = await JSZip.loadAsync(epubArrayBuffer);

  const container = await parseContainer(zip);
  const opf = await parseOpf(zip, container.opfPath);

  const tocEntries = await parseTocBestEffort(zip, opf).catch(() => []);

  const dropEmptyChapters = options.dropEmptyChapters ?? true;
  const deriveTitles = options.deriveTitlesFromContentHeadings ?? true;

  const chapters: ParsedEpubChapter[] = [];

  const spineItemRefs = opf.spine.filter((s) => (s.linear ?? "yes") !== "no");
  const limitedSpine =
    typeof options.maxChapters === "number"
      ? spineItemRefs.slice(0, Math.max(0, options.maxChapters))
      : spineItemRefs;

  for (let index = 0; index < limitedSpine.length; index++) {
    const ref = limitedSpine[index];
    const manifestItem = opf.manifestById.get(ref.idref);
    if (!manifestItem) continue;

    const href = manifestItem.href;
    const fullPath = joinPath(opf.basePath, href);

    const fileEntry = zip.file(fullPath);
    if (!fileEntry) continue;

    const xhtml = await fileEntry.async("text");
    const text = xhtmlToPlainText(xhtml);

    if (dropEmptyChapters && !text.trim()) {
      continue;
    }

    let title = titleFromTocEntriesBestEffort(tocEntries, href) ?? `Chapter ${index + 1}`;

    if (deriveTitles) {
      const derived = deriveTitleFromXhtml(xhtml);
      if (derived) title = derived;
    }

    // Create a stable-ish id suitable for routing.
    // Use index + href to avoid collisions.
    const id = makeChapterId(index, href);

    chapters.push({
      id,
      title,
      text: normalizeWhitespace(text),
      href,
      index,
    });
  }

  return {
    filename,
    title: opf.title,
    author: opf.author,
    loadedAt: Date.now(),
    chapters,
  };
}

/** ----------------------------- Parsing steps ----------------------------- */

async function parseContainer(zip: JSZip): Promise<Container> {
  const containerPath = "META-INF/container.xml";
  const entry = zip.file(containerPath);
  if (!entry) {
    throw new Error(`Invalid EPUB: missing ${containerPath}`);
  }

  const xml = await entry.async("text");
  const doc = parseXml(xml);

  // <rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>
  const rootfile = doc.querySelector("container > rootfiles > rootfile");
  const opfPath = rootfile?.getAttribute("full-path") ?? "";
  if (!opfPath) {
    throw new Error("Invalid EPUB: container.xml missing rootfile full-path");
  }

  return { opfPath };
}

async function parseOpf(zip: JSZip, opfPath: string): Promise<Opf> {
  const entry = zip.file(opfPath);
  if (!entry) {
    throw new Error(`Invalid EPUB: missing OPF at ${opfPath}`);
  }

  const xml = await entry.async("text");
  const doc = parseXml(xml);

  const basePath = dirname(opfPath);

  // Metadata (namespace-agnostic queries by localName)
  const title =
    queryFirstTextByLocalName(doc, "title") ??
    queryFirstTextByLocalName(doc, "dc:title") ??
    undefined;

  const author =
    queryFirstTextByLocalName(doc, "creator") ??
    queryFirstTextByLocalName(doc, "dc:creator") ??
    undefined;

  const manifestById = new Map<string, ManifestItem>();
  const manifestByHref = new Map<string, ManifestItem>();

  const manifestItems = Array.from(doc.querySelectorAll("package > manifest > item"));
  for (const item of manifestItems) {
    const id = item.getAttribute("id") ?? "";
    const href = item.getAttribute("href") ?? "";
    if (!id || !href) continue;

    const mi: ManifestItem = {
      id,
      href,
      mediaType: item.getAttribute("media-type") ?? undefined,
      properties: item.getAttribute("properties") ?? undefined,
    };

    manifestById.set(id, mi);
    manifestByHref.set(href, mi);
  }

  const spine: SpineItemRef[] = [];
  const spineItems = Array.from(doc.querySelectorAll("package > spine > itemref"));
  for (const ref of spineItems) {
    const idref = ref.getAttribute("idref") ?? "";
    if (!idref) continue;
    spine.push({
      idref,
      linear: ref.getAttribute("linear") ?? undefined,
    });
  }

  // EPUB2: <spine toc="ncxId">
  const tocId = doc.querySelector("package > spine")?.getAttribute("toc") ?? undefined;

  // EPUB3: nav document is manifest item with properties="nav"
  let navHref: string | undefined;
  for (const mi of manifestById.values()) {
    const props = mi.properties ?? "";
    if (props.split(/\s+/).includes("nav")) {
      navHref = mi.href;
      break;
    }
  }

  return {
    basePath,
    title: title?.trim() || undefined,
    author: author?.trim() || undefined,
    manifestById,
    manifestByHref,
    spine,
    tocId,
    navHref,
  };
}

async function parseTocBestEffort(zip: JSZip, opf: Opf): Promise<TocEntry[]> {
  // Prefer EPUB3 nav
  if (opf.navHref) {
    const navFullPath = joinPath(opf.basePath, opf.navHref);
    const entry = zip.file(navFullPath);
    if (entry) {
      const xhtml = await entry.async("text");
      const doc = parseHtml(xhtml);

      // Find <nav epub:type="toc"> or first <nav>
      const nav =
        doc.querySelector('nav[epub\\:type="toc"]') ??
        doc.querySelector('nav[type="toc"]') ??
        doc.querySelector("nav");

      if (nav) {
        const links = Array.from(nav.querySelectorAll("a[href]"));
        const out: TocEntry[] = [];
        for (const a of links) {
          const href = a.getAttribute("href") ?? "";
          const title = (a.textContent ?? "").trim();
          if (!href || !title) continue;
          out.push({ href: stripFragment(href), title });
        }
        if (out.length) return out;
      }
    }
  }

  // Fallback to EPUB2 NCX
  if (opf.tocId) {
    const ncxItem = opf.manifestById.get(opf.tocId);
    if (ncxItem) {
      const ncxFullPath = joinPath(opf.basePath, ncxItem.href);
      const entry = zip.file(ncxFullPath);
      if (entry) {
        const xml = await entry.async("text");
        const doc = parseXml(xml);

        // <navPoint><navLabel><text>Title</text></navLabel><content src="Text/Chapter1.xhtml#..."/>
        const navPoints = Array.from(doc.querySelectorAll("navMap navPoint"));
        const out: TocEntry[] = [];
        for (const np of navPoints) {
          const title = (np.querySelector("navLabel > text")?.textContent ?? "").trim();
          const src = (np.querySelector("content")?.getAttribute("src") ?? "").trim();
          if (!title || !src) continue;
          out.push({ href: stripFragment(src), title });
        }
        if (out.length) return out;
      }
    }
  }

  return [];
}

/** ----------------------------- Title helpers ----------------------------- */

function titleFromTocEntriesBestEffort(toc: TocEntry[], spineHref: string): string | null {
  if (!toc.length) return null;

  const normalizedSpine = normalizeHref(spineHref);

  // Match by exact href (without fragment)
  for (const t of toc) {
    const normalizedToc = normalizeHref(t.href);
    if (normalizedToc === normalizedSpine) return t.title;
  }

  // Some nav entries may contain relative paths differing in normalization;
  // try suffix match as a best-effort fallback.
  for (const t of toc) {
    const normalizedToc = normalizeHref(t.href);
    if (
      normalizedToc.endsWith("/" + normalizedSpine) ||
      normalizedSpine.endsWith("/" + normalizedToc) ||
      normalizedToc.endsWith(normalizedSpine)
    ) {
      return t.title;
    }
  }

  return null;
}

function deriveTitleFromXhtml(xhtml: string): string | null {
  const doc = parseHtml(xhtml);

  // Common patterns: <h1>, <h2>, <title>
  const h1 = (doc.querySelector("h1")?.textContent ?? "").trim();
  if (h1) return h1;

  const h2 = (doc.querySelector("h2")?.textContent ?? "").trim();
  if (h2) return h2;

  const title = (doc.querySelector("title")?.textContent ?? "").trim();
  if (title) return title;

  return null;
}

/** ----------------------------- Text extraction ----------------------------- */

export function xhtmlToPlainText(xhtml: string): string {
  // Parse as HTML (XHTML should still parse fine).
  const doc = parseHtml(xhtml);

  // Remove non-content elements.
  // (We keep <img> alt text by converting <img> to its alt later.)
  for (const selector of ["script", "style", "noscript", "svg"]) {
    doc.querySelectorAll(selector).forEach((n) => n.remove());
  }

  // Convert <br> to newline
  doc.querySelectorAll("br").forEach((br) => {
    br.replaceWith(doc.createTextNode("\n"));
  });

  // Convert <img alt="..."> into its alt text (if present)
  doc.querySelectorAll("img").forEach((img) => {
    const alt = (img.getAttribute("alt") ?? "").trim();
    if (alt) img.replaceWith(doc.createTextNode(alt));
    else img.remove();
  });

  // Add newlines around block-ish elements to preserve paragraph structure.
  const blockSelectors = [
    "p",
    "div",
    "section",
    "article",
    "header",
    "footer",
    "aside",
    "nav",
    "main",
    "h1",
    "h2",
    "h3",
    "h4",
    "h5",
    "h6",
    "li",
    "ul",
    "ol",
    "blockquote",
    "pre",
    "hr",
    "table",
    "tr",
    "thead",
    "tbody",
    "tfoot",
    "figcaption",
  ].join(",");

  doc.querySelectorAll(blockSelectors).forEach((el) => {
    // Surround with newlines by inserting text nodes before/after if needed.
    // We keep it lightweight; normalizeWhitespace will clean it up later.
    el.prepend(doc.createTextNode("\n"));
    el.append(doc.createTextNode("\n"));
  });

  const text = doc.body?.textContent ?? doc.documentElement.textContent ?? "";
  return text;
}

function normalizeWhitespace(text: string): string {
  // Normalize line endings, collapse excessive blank lines, trim.
  const normalized = text.replace(/\r\n/g, "\n");

  // Convert non-breaking spaces to spaces
  const noNbsp = normalized.replace(/\u00A0/g, " ");

  // Collapse spaces around newlines
  const cleaned = noNbsp
    .split("\n")
    .map((line) => line.trimEnd())
    .join("\n");

  // Collapse 3+ newlines to at most 2
  const collapsed = cleaned.replace(/\n{3,}/g, "\n\n");

  return collapsed.trim();
}

/** ----------------------------- DOM parsing helpers ----------------------------- */

function parseXml(xml: string): Document {
  const parser = new DOMParser();
  const doc = parser.parseFromString(xml, "application/xml");
  const parseError = doc.querySelector("parsererror");
  if (parseError) {
    throw new Error("Failed to parse XML in EPUB");
  }
  return doc;
}

function parseHtml(html: string): Document {
  const parser = new DOMParser();
  // "text/html" works in browsers and is more forgiving than XML.
  return parser.parseFromString(html, "text/html");
}

function queryFirstTextByLocalName(doc: Document, localName: string): string | null {
  // Tries both namespace-aware-ish and direct tag name queries.
  // For example: dc:title might show up as <dc:title> or <title> depending on parser behavior.
  const direct = doc.querySelector(localName);
  if (direct?.textContent) return direct.textContent;

  // Fallback: scan all elements and match by localName.
  const all = Array.from(doc.getElementsByTagName("*"));
  for (const el of all) {
    // `localName` drops prefix, `tagName` may include it.
    if (el.localName === localName.replace(/^.*:/, "")) {
      const t = el.textContent ?? "";
      if (t.trim()) return t;
    }
  }
  return null;
}

/** ----------------------------- Path helpers ----------------------------- */

function dirname(path: string): string {
  const normalized = path.replace(/\\/g, "/");
  const idx = normalized.lastIndexOf("/");
  if (idx === -1) return "";
  return normalized.slice(0, idx + 1); // keep trailing slash for joining
}

function joinPath(basePath: string, href: string): string {
  // basePath may be "" or "OEBPS/".
  const base = (basePath ?? "").replace(/\\/g, "/");
  const rel = (href ?? "").replace(/\\/g, "/");
  if (!base) return normalizePath(rel);
  return normalizePath(base + rel);
}

function normalizePath(path: string): string {
  // Remove "./" segments and collapse ".." where possible.
  const parts = path.split("/").filter((p) => p.length > 0);
  const out: string[] = [];
  for (const p of parts) {
    if (p === ".") continue;
    if (p === "..") {
      out.pop();
      continue;
    }
    out.push(p);
  }
  return out.join("/");
}

function stripFragment(href: string): string {
  const idx = href.indexOf("#");
  return idx >= 0 ? href.slice(0, idx) : href;
}

function normalizeHref(href: string): string {
  // Normalize path separators + remove leading "./"
  return normalizePath(stripFragment(href).replace(/\\/g, "/")).toLowerCase();
}

function makeChapterId(index: number, href: string): string {
  // URL-safe, deterministic.
  const safeHref = normalizeHref(href).replace(/[^a-z0-9/_-]+/g, "-");
  return `${index}-${safeHref}`;
}
