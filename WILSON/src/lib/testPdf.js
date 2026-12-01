// =============================================================================
// testPdf.js — PDFs built by hand, for tests only (F14, 2026-11-30).
//
// The repository keeps no PDF, and no file of anyone's is read by a test, so
// each test that needs one builds it from text. Three readers share this
// builder: src/lib/pdfTextBrowser.test.js (the browser's reader and the rate
// card's import through it), src/tools/rabbit_v0.1.0/intake/pipeline.test.js
// (intake) and tests/e2e/pdf-text.spec.ts (the same reader in a real browser).
// It is plain JavaScript with no Node or browser API in it, so Vitest and
// Playwright both import it as it is.
//
// The desktop route's test (components/RateCard/importers/pdfText.test.js,
// F13) holds an older copy of pdfOf of its own; that file is pinned as it is,
// and its copy folds onto this one at its next edit.
//
// What a PDF made here is: a catalog, its pages, one Helvetica font, one text
// stream per page (each line 16 points below the last) and the
// cross-reference table computed from the bytes. The text is Latin-1 only
// (one byte a character, which is what makes a string's length its byte
// length here); anything else throws rather than write a table that lies.
// One more kind since 2026-12-01 (F14-02): a single page whose content the
// caller hands in already packed, for the browser case that stops a read in
// the middle of a very long page.
// =============================================================================

// Latin-1 text to bytes.
function bytesOf(text) {
  const bytes = new Uint8Array(text.length)
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i)
    if (code > 255) throw new Error(`testPdf: only Latin-1 text can be written (got U+${code.toString(16)})`)
    bytes[i] = code
  }
  return bytes
}

// The PDF's source as a Latin-1 string. `pages` is a list of pages, each a
// list of lines; a page with no lines has no words in it, as a scanned page
// has none. `password` adds a Standard security handler whose O and U no
// password makes, so a reader asks for a password before it reads anything.
function sourceOf(pages, { password = false } = {}) {
  const str = (s) => `(${String(s).replace(/[\\()]/g, (c) => `\\${c}`)})`
  const objs = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    `<< /Type /Pages /Kids [${pages.map((_, i) => `${4 + i * 2} 0 R`).join(' ')}] /Count ${pages.length} >>`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ]
  pages.forEach((lines, i) => {
    const ops = ['BT', '/F1 12 Tf', '72 720 Td', ...lines.map((l, j) => `${j ? '0 -16 Td ' : ''}${str(l)} Tj`), 'ET'].join('\n')
    objs.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents ${5 + i * 2} 0 R >>`)
    objs.push(`<< /Length ${ops.length} >>\nstream\n${ops}\nendstream`)
  })
  if (password) objs.push(`<< /Filter /Standard /V 1 /R 2 /Length 40 /O <${'A1'.repeat(32)}> /U <${'B2'.repeat(32)}> /P -44 >>`)
  const locked = password ? ` /Encrypt ${objs.length} 0 R /ID [<${'C3'.repeat(16)}> <${'C3'.repeat(16)}>]` : ''
  return fileOf(objs, locked)
}

// The file around its objects: the header, each object numbered from 1, the cross-reference table and the trailer.
function fileOf(objs, trailerExtra = '') {
  let out = '%PDF-1.4\n'
  const at = objs.map((body, i) => {
    const offset = out.length
    out += `${i + 1} 0 obj\n${body}\nendobj\n`
    return offset
  })
  const xref = out.length
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${at.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}`
  out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R${trailerExtra} >>\nstartxref\n${xref}\n%%EOF\n`
  return out
}

/** A PDF of these pages, as bytes. A fresh array each call: a reader may take the bytes it is given. */
export function pdfOf(pages, options) {
  return bytesOf(sourceOf(pages, options))
}

/** Two pages of a rate card: the rows the import should find, in page order. */
export const TWO_PAGES = [['Producer 1250 5000', 'Director 2000'], ['Editor 900 3600', 'Colorist 1100']]
/** The words of TWO_PAGES as both readers answer them: the pages' own text, a blank line between, no marker line. */
export const TWO_PAGES_TEXT = 'Producer 1250 5000\nDirector 2000\n\nEditor 900 3600\nColorist 1100'

/**
 * A one-page PDF whose page is the content handed in, already packed with Flate (the caller packs it: this file has
 * no Node API in it). For a page far larger than a test could carry unpacked. MANY_TEXT_ITEMS is such a page's
 * content, one of its two lines a time: every one is a text item of its own to a reader, so a page of some tens of
 * megabytes of them takes a reader seconds (MEASURED: 64 MiB, 3.4 to 6.5 s in Chromium 147 on her PC as its load
 * varied) while its packed bytes are some two hundred kilobytes (195,940 for those 64 MiB). The browser case uses it
 * to stop a read in the middle of a page.
 */
export function pdfWithPackedPage(packed) {
  let stream = ''
  for (let i = 0; i < packed.length; i += 1) stream += String.fromCharCode(packed[i])
  return bytesOf(fileOf([
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [4 0 R] /Count 1 >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents 5 0 R >>',
    `<< /Length ${stream.length} /Filter /FlateDecode >>\nstream\n${stream}\nendstream`,
  ]))
}
export const MANY_TEXT_ITEMS = { before: 'BT /F1 12 Tf 72 720 Td\n', line: '1 0 0 1 72 700 Tm (A) Tj 1 0 0 1 72 680 Tm (B) Tj\n', after: 'ET' }

/**
 * TWO_PAGES whose second page names an object that is not there (9 for 6, so
 * every offset stays true). The document opens and its first page reads; the
 * reader then throws on the second, which is not the file's kind of refusal.
 */
export function pdfWithSecondPageMissing() {
  const source = sourceOf(TWO_PAGES)
  if (!source.includes('/Kids [4 0 R 6 0 R]')) throw new Error('testPdf: pdfOf changed its object numbers')
  return bytesOf(source.replace('/Kids [4 0 R 6 0 R]', '/Kids [4 0 R 9 0 R]'))
}
