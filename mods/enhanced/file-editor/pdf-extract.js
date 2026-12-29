// Runtime extraction of PDF Table of Contents (outlines) and per-page text bounding boxes.
// Runs against the locally staged PDF copy (`media.source`), never remote directly.
import { exec, window as app } from "herdr";
import { parseBboxLayout, buildCharStream, normalizeOutline, parseMutoolOutline } from "./pdf-meta.js";

const PDFKIT_OUTLINE_JXA = `
ObjC.import("Foundation");
ObjC.import("PDFKit");
function run(argv) {
  const doc = $.PDFDocument.alloc.initWithURL($.NSURL.fileURLWithPath(argv[0]));
  if (!doc || doc.isNil()) return "[]";
  const items = [];
  function walk(node, depth) {
    if (!node || node.isNil() || items.length >= 2000) return;
    const count = Number(node.numberOfChildren);
    for (let i = 0; i < count && items.length < 2000; i++) {
      const child = node.childAtIndex(i);
      const label = child.label && !child.label.isNil() ? ObjC.unwrap(child.label) : "";
      let page = null;
      const dest = child.destination;
      if (dest && !dest.isNil() && dest.page && !dest.page.isNil()) {
        page = Number(doc.indexForPage(dest.page)) + 1;
      } else if (child.action && !child.action.isNil() && child.action.respondsToSelector("destination")) {
        const d2 = child.action.destination;
        if (d2 && !d2.isNil() && d2.page && !d2.page.isNil()) page = Number(doc.indexForPage(d2.page)) + 1;
      }
      const nChild = Number(child.numberOfChildren);
      items.push({ title: String(label || "").trim(), page, depth });
      if (nChild > 0 && depth < 8) walk(child, depth + 1);
    }
  }
  walk(doc.outlineRoot, 0);
  return JSON.stringify(items);
}
`;

export async function extractOutline(source) {
  if (!source) return [];
  if (app()?.platform === "macos") {
    try {
      const r = await exec("osascript", ["-l", "JavaScript", "-e", PDFKIT_OUTLINE_JXA, source], { timeout: 10000 });
      if (r.code === 0 && r.stdout.trim()) return normalizeOutline(JSON.parse(r.stdout.trim()));
    } catch { /* fall through */ }
  }
  try {
    const r = await exec("mutool", ["show", source, "outline"], { timeout: 8000 });
    if (r.code === 0 && r.stdout.trim()) return parseMutoolOutline(r.stdout);
  } catch { /* mutool unavailable or PDF has no outline */ }
  return [];
}

export async function extractPageText(source, page) {
  if (!source || !(page > 0)) return buildCharStream(null);
  const n = String(page);
  try {
    const r = await exec("pdftotext", ["-f", n, "-l", n, "-bbox-layout", "-cropbox", source, "-"], { timeout: 10000 });
    if (r.code === 0 && r.stdout) return buildCharStream(parseBboxLayout(r.stdout));
  } catch { /* try without -cropbox */ }
  try {
    const r = await exec("pdftotext", ["-f", n, "-l", n, "-bbox-layout", source, "-"], { timeout: 10000 });
    if (r.code === 0 && r.stdout) return buildCharStream(parseBboxLayout(r.stdout));
  } catch { /* no selectable text or pdftotext unavailable */ }
  return buildCharStream(null);
}
