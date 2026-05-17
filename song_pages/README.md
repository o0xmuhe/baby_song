# Printable Song Pages

This directory contains one printable A4 landscape page per SSS song.

Current template:

- Left side: large two-column lyrics for child-friendly reading.
- Center lyric divider: a colorful vine-style rule that makes the two-column reading path clear.
- Right side: a collage built from the cover and local video stills.
- Page corner: the matching point-reading code, such as `REC1201`.
- Typography: font size, row spacing, padding, and line height adapt to lyric length so long songs stay inside the A4 sheet.

Generated files:

- `index.html`: browse all printable pages with a full-width song list and slide-out iframe preview.
- `pages/`: one HTML page per song.
- `pdfs/`: one generated PDF per song. This directory is local/generated and ignored by Git.
- `assets/`: local cover and video still assets for each song.
- `reports/manifest.json`: page-to-song mapping.
- `reports/layout_audit.json` and `reports/layout_audit.csv`: Chrome-rendered overflow audit for all printable pages.
- `reports/pdf_manifest.json`: PDF generation report.
- `reports/missing_lyrics.csv`: songs that do not yet have local authorized lyrics text.

Lyrics import:

`sources/lyrics/authorized_lyrics.csv` is the page builder input. Keep one row per song with `license_ok=yes` only when you have the right to use the lyric text locally.

Supported local import sources:

- CSV: copy `sources/lyrics/authorized_lyrics_input.example.csv` to `sources/lyrics/authorized_lyrics_input.csv`, then fill `id` and `lyrics`.
- TXT: place files such as `sources/lyrics/text/EN001.txt`.
- HTML: place locally saved authorized pages such as `sources/lyrics/html/EN001.html`; the importer extracts `div.lyric-wrapper.shortened` or `div.lyric-wrapper`.

Run the importer:

```bash
node scripts/import_authorized_lyrics.js
```

It writes a per-row import report to `sources/lyrics/import_report.json`. Use `--report <path>` to place the report elsewhere during tests.

Preview first without writing:

```bash
node scripts/import_authorized_lyrics.js --dry-run
```

Rebuild without re-downloading image assets:

```bash
node scripts/build_song_pages.js --skip-assets
```

Check printable page layout in local Chrome:

```bash
node scripts/audit_song_page_layout.js
```

The layout audit renders every song page at A4 landscape print size and fails if a lyric column, lyric line, or visible page element overflows the sheet.

Generate or refresh per-song PDFs after the audit passes:

```bash
node scripts/build_song_page_pdfs.js --force
node scripts/build_song_pages.js --index-only
```

The PDF builder uses local Chrome through DevTools. It skips PDFs that are already newer than their matching HTML page; use `--only EN001` for a single song or `--force` to rebuild.

Current full-run expectation: `node scripts/audit_song_page_layout.js` should report 518 pages passing with 0 failures, and `song_pages/reports/pdf_manifest.json` should report 518 PDFs built with 0 failures.
