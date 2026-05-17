const fs = require("fs");
const path = require("path");

const root = path.resolve(__dirname, "..");
const resourcesPath = path.join(root, "catalog/resources_full.json");
const authorizedDownloadsPath = path.join(root, "catalog/youtube_authorized_downloads.csv");
const lyricsPath = path.join(root, "sources/lyrics/authorized_lyrics.csv");
const lyricsExamplePath = path.join(root, "sources/lyrics/authorized_lyrics.example.csv");
const songPagesRoot = path.join(root, "song_pages");
const assetsRoot = path.join(songPagesRoot, "assets");
const pagesRoot = path.join(songPagesRoot, "pages");
const reportsRoot = path.join(songPagesRoot, "reports");

const downloadAssets = !process.argv.includes("--skip-assets");
const indexOnly = process.argv.includes("--index-only");
const onlyArgIndex = process.argv.indexOf("--only");
const onlyId = onlyArgIndex >= 0 ? process.argv[onlyArgIndex + 1] : "";

function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true });
}

function parseCsv(text) {
  const rows = [];
  let row = [];
  let field = "";
  let quoted = false;
  for (let i = 0; i < text.length; i += 1) {
    const char = text[i];
    const next = text[i + 1];
    if (quoted) {
      if (char === '"' && next === '"') {
        field += '"';
        i += 1;
      } else if (char === '"') {
        quoted = false;
      } else {
        field += char;
      }
    } else if (char === '"') {
      quoted = true;
    } else if (char === ",") {
      row.push(field);
      field = "";
    } else if (char === "\n") {
      row.push(field);
      if (row.some((cell) => cell.length)) rows.push(row);
      row = [];
      field = "";
    } else if (char !== "\r") {
      field += char;
    }
  }
  if (field || row.length) {
    row.push(field);
    rows.push(row);
  }
  const [headers, ...body] = rows;
  if (!headers) return [];
  return body.map((cells) => Object.fromEntries(headers.map((header, index) => [header, cells[index] ?? ""])));
}

function csvEscape(value) {
  const text = String(value ?? "");
  return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

function writeCsv(filePath, rows, fields) {
  const lines = [fields.join(",")];
  for (const row of rows) lines.push(fields.map((field) => csvEscape(row[field])).join(","));
  fs.writeFileSync(filePath, `${lines.join("\n")}\n`, "utf8");
}

function writeIfChanged(filePath, content) {
  if (fs.existsSync(filePath) && fs.readFileSync(filePath, "utf8") === content) return false;
  fs.writeFileSync(filePath, content, "utf8");
  return true;
}

function slugify(input) {
  return (
    String(input)
      .normalize("NFKD")
      .replace(/[\u0300-\u036f]/g, "")
      .replace(/[^a-zA-Z0-9]+/g, "_")
      .replace(/^_+|_+$/g, "")
      .slice(0, 72) || "song"
  );
}

function escapeHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function videoId(row) {
  if (row.youtube_video_id) return row.youtube_video_id;
  const match = String(row.youtube_video_url || "").match(/[?&]v=([^&]+)/) || String(row.youtube_video_url || "").match(/youtu\.be\/([^?]+)/);
  return match ? match[1] : "";
}

function loadAuthorizedDownloads() {
  if (!fs.existsSync(authorizedDownloadsPath)) return new Map();
  return new Map(
    parseCsv(fs.readFileSync(authorizedDownloadsPath, "utf8")).map((row) => [
      row.id,
      /^(yes|true|1)$/i.test(String(row.license_ok || "").trim()),
    ]),
  );
}

function normalizeLyrics(text) {
  return String(text || "")
    .replace(/\\n/g, "\n")
    .replace(/\r\n/g, "\n")
    .replace(/\r/g, "\n")
    .trim();
}

function loadLyrics() {
  ensureDir(path.dirname(lyricsExamplePath));
  if (!fs.existsSync(lyricsExamplePath)) {
    writeCsv(
      lyricsExamplePath,
      [
        {
          id: "EN001",
          title: "The Family Tree",
          license_ok: "yes",
          lyrics: "Paste authorized lyrics here. Use blank lines between sections.",
        },
      ],
      ["id", "title", "license_ok", "lyrics"],
    );
  }
  if (!fs.existsSync(lyricsPath)) return new Map();
  const rows = parseCsv(fs.readFileSync(lyricsPath, "utf8"));
  return new Map(
    rows
      .filter((row) => /^(yes|true|1)$/i.test(String(row.license_ok || "").trim()) && normalizeLyrics(row.lyrics))
      .map((row) => [row.id, normalizeLyrics(row.lyrics)]),
  );
}

function copyCover(row) {
  const id = row.id;
  const targetDir = path.join(assetsRoot, id);
  ensureDir(targetDir);
  const target = path.join(targetDir, "cover.jpg");
  const source = path.join(root, row.point_print_cover_file || row.point_cover_file || "");
  if (fs.existsSync(source)) fs.copyFileSync(source, target);
  return fs.existsSync(target);
}

async function downloadOne(url, target) {
  if (fs.existsSync(target) && fs.statSync(target).size > 900) return { ok: true, skipped: true };
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    try {
      const response = await fetch(url, { headers: { "user-agent": "baby-song-pages/1.0" } });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const buffer = Buffer.from(await response.arrayBuffer());
      if (buffer.length <= 900) throw new Error("image too small");
      fs.writeFileSync(target, buffer);
      return { ok: true };
    } catch (error) {
      if (attempt === 3) return { ok: false, reason: error.message };
      await new Promise((resolve) => setTimeout(resolve, 250 * attempt));
    }
  }
  return { ok: false, reason: "unknown" };
}

async function prepareAssets(rows) {
  const failures = [];
  const tasks = [];
  for (const row of rows) {
    const id = row.id;
    const targetDir = path.join(assetsRoot, id);
    ensureDir(targetDir);
    if (!copyCover(row)) failures.push({ id, title: row.title, asset: "cover", reason: "missing_cover" });
    const yt = videoId(row);
    if (!yt) {
      failures.push({ id, title: row.title, asset: "video", reason: "missing_youtube_id" });
      continue;
    }
    const specs = [
      ["video-thumb-hq.jpg", `https://i.ytimg.com/vi/${yt}/hqdefault.jpg`],
      ["video-frame-1.jpg", `https://i.ytimg.com/vi/${yt}/1.jpg`],
      ["video-frame-2.jpg", `https://i.ytimg.com/vi/${yt}/2.jpg`],
      ["video-frame-3.jpg", `https://i.ytimg.com/vi/${yt}/3.jpg`],
    ];
    for (const [file, url] of specs) {
      tasks.push({ id, title: row.title, file, url, target: path.join(targetDir, file) });
    }
  }

  let cursor = 0;
  async function worker() {
    while (cursor < tasks.length) {
      const task = tasks[cursor];
      cursor += 1;
      const result = await downloadOne(task.url, task.target);
      if (!result.ok) failures.push({ id: task.id, title: task.title, asset: task.file, url: task.url, reason: result.reason });
    }
  }
  await Promise.all(Array.from({ length: 18 }, worker));
  return failures;
}

function titleSize(title) {
  const length = String(title || "").length;
  if (length > 58) return "20pt";
  if (length > 44) return "23pt";
  if (length > 32) return "27pt";
  return "34pt";
}

function lyricBlocks(text) {
  const normalized = normalizeLyrics(text);
  if (!normalized) return [];
  return normalized
    .split(/\n{2,}/)
    .map((block) => block.split("\n").map((line) => line.trim()).filter(Boolean))
    .filter((block) => block.length);
}

function estimateLyricWeight(blocks, charsPerLine) {
  return blocks.reduce(
    (total, block) =>
      total +
      1.35 +
      block.reduce((sum, line) => sum + Math.max(1, Math.ceil(String(line).length / charsPerLine)), 0),
    0,
  );
}

function lyricLayout(title, blocks) {
  const lines = blocks.flat();
  const longest = lines.reduce((max, line) => Math.max(max, String(line).length), 0);
  const count = lines.length;
  const titleLength = String(title || "").length;
  const candidates = [
    {
      className: "layout-dense",
      columns: 2,
      charsPerLine: 25,
      maxColumnWeight: 24,
      maxRawLinesPerColumn: 24,
      maxTitleLength: 26,
      fontPt: 11.7,
      lineMm: 0,
      sectionPt: 8.5,
      titleCapPt: 31,
      rowGapMm: 0.45,
      padYMm: 0.75,
      padXMm: 1.7,
      lineRadiusMm: 3.4,
      lineHeight: 1.12,
      pack: "space-between",
    },
    {
      className: "layout-tight",
      columns: 2,
      charsPerLine: 36,
      maxColumnWeight: 32,
      maxRawLinesPerColumn: 29,
      fontPt: 9.6,
      lineMm: 0,
      sectionPt: 7.6,
      titleCapPt: 28,
      rowGapMm: 0.35,
      padYMm: 0.55,
      padXMm: 1.4,
      lineRadiusMm: 3.1,
      lineHeight: 1.08,
      pack: "space-between",
    },
    {
      className: "layout-ultra",
      columns: 2,
      charsPerLine: 44,
      maxColumnWeight: 45,
      maxRawLinesPerColumn: 40,
      fontPt: 7.8,
      lineMm: 0,
      sectionPt: 6.6,
      titleCapPt: 24,
      rowGapMm: 0.25,
      padYMm: 0.38,
      padXMm: 1.1,
      lineRadiusMm: 2.7,
      lineHeight: 1.04,
      pack: "flex-start",
    },
    {
      className: "layout-ultra",
      columns: 2,
      charsPerLine: 56,
      maxColumnWeight: 80,
      maxRawLinesPerColumn: 58,
      fontPt: 6.3,
      lineMm: 0,
      sectionPt: 5.8,
      titleCapPt: 21,
      rowGapMm: 0.18,
      padYMm: 0.24,
      padXMm: 0.9,
      lineRadiusMm: 2.2,
      lineHeight: 1.01,
      pack: "flex-start",
    },
    {
      className: "layout-ultra",
      columns: 2,
      charsPerLine: 72,
      maxColumnWeight: 125,
      maxRawLinesPerColumn: 90,
      fontPt: 5.2,
      lineMm: 0,
      sectionPt: 5.1,
      titleCapPt: 18,
      rowGapMm: 0.08,
      padYMm: 0.12,
      padXMm: 0.65,
      lineRadiusMm: 1.8,
      lineHeight: 0.98,
      pack: "flex-start",
    },
  ];

  const chosen =
    candidates.find((candidate) => {
      const weight = estimateLyricWeight(blocks, candidate.charsPerLine);
      return (
        weight / candidate.columns <= candidate.maxColumnWeight &&
        count / candidate.columns <= candidate.maxRawLinesPerColumn &&
        (!candidate.maxTitleLength || titleLength <= candidate.maxTitleLength) &&
        longest <= candidate.charsPerLine * 1.75
      );
    }) || candidates[candidates.length - 1];

  const titlePt = Math.min(parseFloat(titleSize(title)), chosen.titleCapPt);
  const compactTitle = chosen.className.includes("layout-ultra");
  const titleSizePt = Math.max(compactTitle ? 15 : 17, titleLength > 64 ? titlePt - 2 : titlePt);
  const weight = estimateLyricWeight(blocks, chosen.charsPerLine);

  return {
    ...chosen,
    lineCount: count,
    longestLine: longest,
    weight,
    titleSize: `${titleSizePt}pt`,
    style: [
      `--title-size: ${titleSizePt}pt`,
      `--lyrics-columns: ${chosen.columns}`,
      `--lyrics-font: ${chosen.fontPt}pt`,
      `--lyrics-line-min: ${chosen.lineMm}mm`,
      `--section-font: ${chosen.sectionPt}pt`,
      `--lyrics-row-gap: ${chosen.rowGapMm}mm`,
      `--lyrics-line-pad-y: ${chosen.padYMm}mm`,
      `--lyrics-line-pad-x: ${chosen.padXMm}mm`,
      `--lyrics-line-radius: ${chosen.lineRadiusMm}mm`,
      `--lyrics-line-height: ${chosen.lineHeight}`,
      `--lyrics-pack: ${chosen.pack}`,
    ].join("; "),
  };
}

function notes(row) {
  return String(row.categories || "")
    .split(";")
    .filter(Boolean)
    .slice(0, 3)
    .map((item) =>
      item
        .split("-")
        .filter(Boolean)
        .map((part) => part[0]?.toUpperCase() + part.slice(1))
        .join(" "),
    )
    .join(" / ");
}

function columnizeLyrics(blocks, layout) {
  const units = [];
  let lineNumber = 1;
  for (const block of blocks) {
    for (const line of block) {
      units.push({
        type: "line",
        line,
        number: lineNumber,
        weight: Math.max(1, Math.ceil(String(line).length / layout.charsPerLine)),
      });
      lineNumber += 1;
    }
  }

  const columns = Array.from({ length: layout.columns }, () => []);
  const totalWeight = units.reduce((sum, unit) => sum + unit.weight, 0);
  const targetWeight = Math.ceil(totalWeight / layout.columns);
  let columnIndex = 0;
  let currentWeight = 0;

  for (const unit of units) {
    const hasContent = columns[columnIndex].some((item) => item.type === "line");
    const shouldBreak =
      columnIndex < layout.columns - 1 &&
      hasContent &&
      currentWeight + unit.weight > targetWeight &&
      (unit.type === "section" || currentWeight >= targetWeight * 0.72);

    if (shouldBreak) {
      columnIndex += 1;
      currentWeight = 0;
    }

    columns[columnIndex].push(unit);
    currentWeight += unit.weight;
  }

  return columns;
}

function renderLyrics(row, lyricsText, layout) {
  const blocks = lyricBlocks(lyricsText);
  if (!blocks.length) {
    return `
          <div class="lyrics-missing">
            <strong>Authorized lyrics pending</strong>
            <p>Add this song to <code>sources/lyrics/authorized_lyrics.csv</code> with <code>license_ok=yes</code>, then run <code>node scripts/build_song_pages.js --skip-assets</code>.</p>
          </div>`;
  }

  const columns = columnizeLyrics(blocks, layout);
  const html = [`<div class="lyrics-flow" style="${escapeHtml(layout.style)}">`];
  for (const column of columns) {
    html.push('<div class="lyrics-column">');
    let openList = false;
    for (const unit of column) {
      if (unit.type === "section") {
        if (openList) {
          html.push("</ol>");
          openList = false;
        }
        html.push(`<div class="section">${escapeHtml(unit.label)}</div>`);
      } else {
        if (!openList) {
          html.push('<ol class="stave">');
          openList = true;
        }
        html.push(
          `<li><span class="line-number">${String(unit.number).padStart(2, "0")}</span><span class="lyric-line">${escapeHtml(unit.line)}</span></li>`,
        );
      }
    }
    if (openList) html.push("</ol>");
    html.push("</div>");
  }
  html.push("</div>");
  return html.join("\n");
}

function renderPage(row, lyricsText) {
  const id = row.id;
  const blocks = lyricBlocks(lyricsText);
  const layout = lyricLayout(row.title, blocks);
  const title = escapeHtml(row.title);
  const noteText = notes(row) || "Super Simple Songs";
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>${title} - Printable Song Page</title>
    <link rel="stylesheet" href="../song-page.css" />
  </head>
  <body>
    <main class="sheet ${layout.className} sample-kid-lyrics" aria-label="${title} printable song page" data-lines="${layout.lineCount}" data-weight="${Math.round(layout.weight)}">
      <section class="page">
        <div class="corner-code">
          <strong>${escapeHtml(row.point_code)}</strong>
          <span>sticker ${escapeHtml(row.point_sticker_number)}</span>
        </div>

        <article class="lyrics">
          <div class="eyebrow">Super Simple Songs</div>
          <h1 style="--title-size: ${layout.titleSize}">${title}</h1>
          <div class="meta">
            <span class="pill">${escapeHtml(row.point_code)}</span>
            <span class="pill">Sticker ${escapeHtml(row.point_sticker_number)}</span>
            <span class="pill">${escapeHtml(id)}</span>
          </div>
${renderLyrics(row, lyricsText, layout)}
          <div class="notes">
            <span class="dot" aria-hidden="true"></span>
            <span>${escapeHtml(noteText)}</span>
          </div>
        </article>

        <aside class="art" aria-label="Cover and video still collage">
          <div class="collage">
            <figure class="image hero">
              <img src="../assets/${id}/cover.jpg" alt="${title} cover" />
            </figure>
            <figure class="image small-a">
              <img src="../assets/${id}/video-frame-1.jpg" alt="${title} video still 1" />
            </figure>
            <figure class="image wide">
              <img src="../assets/${id}/video-thumb-hq.jpg" alt="${title} video still 2" />
            </figure>
            <figure class="image small-b">
              <img src="../assets/${id}/video-frame-3.jpg" alt="${title} video still 3" />
            </figure>
            <div class="tap-card">
              <strong>${escapeHtml(row.point_code)}</strong>
              <span>tap sticker</span>
            </div>
            <div class="sunburst" aria-hidden="true"></div>
            <div class="leaf one" aria-hidden="true"></div>
            <div class="leaf two" aria-hidden="true"></div>
          </div>
        </aside>
      </section>
    </main>
  </body>
</html>
`;
}

function pageFileName(row) {
  return `pages/${row.id}__${slugify(row.title)}.html`;
}

function pdfFileName(row) {
  return `pdfs/${row.id}__${slugify(row.title)}.pdf`;
}

function renderIndex(rows, lyrics) {
  const items = rows.map((row) => {
    const page = pageFileName(row);
    const pdf = pdfFileName(row);
    const pdfExists = fs.existsSync(path.join(songPagesRoot, pdf));
    return {
      id: row.id,
      title: row.title,
      point_code: row.point_code,
      sticker_number: row.point_sticker_number,
      cover: `assets/${row.id}/cover.jpg`,
      page,
      pdf,
      pdf_exists: pdfExists,
      has_lyrics: lyrics.has(row.id),
    };
  });
  const pdfReady = items.filter((item) => item.pdf_exists).length;
  const data = JSON.stringify(items);
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>Printable Song Pages</title>
    <style>
      :root { --ink: #243239; --muted: #687974; --line: rgba(36,50,57,.16); --paper: #fff8e8; --cream: #fffdf5; --leaf: #2f6f73; --coral: #ef735b; --sky: #79cdd3; }
      * { box-sizing: border-box; }
      body { margin: 0; background: linear-gradient(135deg, #f4efe0, #ecf4ed); color: var(--ink); font-family: "Avenir Next", "Trebuchet MS", sans-serif; }
      header { padding: 24px 28px 18px; border-bottom: 1px solid var(--line); background: rgba(255,253,245,.94); }
      h1 { margin: 0 0 10px; font-family: Georgia, "Times New Roman", serif; font-size: 42px; letter-spacing: 0; }
      p { margin: 0; color: var(--muted); font-weight: 650; }
      .summary { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 14px; }
      .pill { display: inline-flex; align-items: center; gap: 4px; min-height: 32px; padding: 6px 10px; border: 1px solid var(--line); border-radius: 999px; background: #fff; color: var(--ink); font-size: 13px; font-weight: 760; }
      main { padding: 22px 28px 32px; }
      .grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(210px, 1fr)); gap: 14px; align-content: start; }
      .card { position: relative; display: grid; gap: 9px; min-height: 334px; padding: 12px; border: 1px solid var(--line); border-radius: 8px; background: var(--cream); color: inherit; box-shadow: 0 10px 24px rgba(36,50,57,.08); }
      .card.active { outline: 3px solid rgba(47,111,115,.24); border-color: rgba(47,111,115,.46); }
      .card img { width: 100%; aspect-ratio: 1; object-fit: cover; border-radius: 7px; }
      .card strong { font-size: 16px; line-height: 1.18; }
      .card small { color: var(--muted); font-weight: 700; }
      .code { position: absolute; top: 18px; right: 18px; padding: 6px 9px; border-radius: 999px; background: var(--ink); color: #fffaf0; font-weight: 900; font-size: 12px; }
      .actions { display: flex; flex-wrap: wrap; gap: 7px; margin-top: auto; }
      a.button, button.button { display: inline-flex; align-items: center; justify-content: center; min-height: 32px; border: 1px solid var(--line); border-radius: 8px; padding: 0 9px; background: #fff; color: var(--ink); text-decoration: none; font: inherit; font-size: 12px; font-weight: 760; cursor: pointer; }
      a.button.primary, button.button.primary { border-color: var(--leaf); background: var(--leaf); color: #fff; }
      button.button.active { border-color: rgba(47,111,115,.5); background: rgba(47,111,115,.12); color: var(--leaf); }
      .button:disabled { opacity: .48; cursor: default; }
      .preview-overlay { position: fixed; inset: 0; z-index: 20; display: grid; pointer-events: none; visibility: hidden; }
      .preview-overlay.open { pointer-events: auto; visibility: visible; }
      .preview-scrim { position: absolute; inset: 0; width: 100%; height: 100%; border: 0; border-radius: 0; background: rgba(26,37,40,.46); opacity: 0; transition: opacity .24s ease; cursor: pointer; }
      .preview-overlay.open .preview-scrim { opacity: 1; }
      .preview-drawer { position: relative; justify-self: end; width: min(1180px, 94vw); height: calc(100vh - 28px); margin: 14px; display: grid; grid-template-rows: auto 1fr; border: 1px solid rgba(255,255,255,.76); border-radius: 12px; overflow: hidden; background: #fffdf7; box-shadow: 0 26px 78px rgba(26,37,40,.34); transform: translateX(calc(100% + 24px)); transition: transform .28s cubic-bezier(.2,.8,.2,1); }
      .preview-overlay.open .preview-drawer { transform: translateX(0); }
      .preview-head { display: grid; gap: 10px; padding: 14px 16px; border-bottom: 1px solid var(--line); background: #fff; }
      .preview-title { display: flex; align-items: center; justify-content: space-between; gap: 12px; }
      .preview-title strong { font-size: 18px; line-height: 1.2; }
      .preview-title span { padding: 5px 8px; border-radius: 999px; background: rgba(239,115,91,.12); color: #9d3d2d; font-size: 12px; font-weight: 850; white-space: nowrap; }
      .preview-links { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; }
      .close-preview { margin-left: auto; border-color: var(--ink); background: var(--ink); color: #fffaf0; }
      .preview-frame { width: 100%; height: 100%; border: 0; background: #f4efe0; }
      @media (max-width: 980px) { .preview-drawer { width: calc(100vw - 16px); height: calc(100vh - 16px); margin: 8px; } }
      @media (max-width: 560px) { header, main { padding-left: 14px; padding-right: 14px; } h1 { font-size: 32px; } .grid { grid-template-columns: repeat(auto-fill, minmax(170px, 1fr)); } .card { min-height: 304px; } }
      @media print { .preview-overlay { display: none; } }
    </style>
  </head>
  <body>
    <header>
      <h1>Printable Song Pages</h1>
      <p>One printable A4 landscape page per song, with local cover art, video stills, and point-reading code.</p>
      <div class="summary">
        <span class="pill">${rows.length} HTML pages</span>
        <span class="pill">${pdfReady} PDFs ready</span>
        <span class="pill">${lyrics.size} with local authorized lyrics</span>
        <span class="pill">${rows.length - lyrics.size} pending lyrics import</span>
      </div>
    </header>
    <main>
      <section class="grid" id="grid" aria-label="Printable song pages"></section>
    </main>
    <div class="preview-overlay" id="previewOverlay" aria-hidden="true">
      <button class="preview-scrim" type="button" id="previewScrim" aria-label="Close preview"></button>
      <aside class="preview-drawer" role="dialog" aria-modal="true" aria-labelledby="previewTitle" aria-label="Printable page preview">
        <div class="preview-head">
          <div class="preview-title">
            <strong id="previewTitle">Choose a song to preview</strong>
            <span id="previewCode"></span>
          </div>
          <div class="preview-links">
            <button class="button active" id="openHtml" type="button" disabled>HTML page</button>
            <button class="button primary" id="openPdf" type="button" disabled>PDF file</button>
            <button class="button close-preview" id="closePreview" type="button">关闭</button>
          </div>
        </div>
        <iframe class="preview-frame" id="previewFrame" title="Printable page preview" src="about:blank"></iframe>
      </aside>
    </div>
    <script>
      const items = ${data};
      const grid = document.getElementById("grid");
      const frame = document.getElementById("previewFrame");
      const previewTitle = document.getElementById("previewTitle");
      const previewCode = document.getElementById("previewCode");
      const openHtml = document.getElementById("openHtml");
      const openPdf = document.getElementById("openPdf");
      const previewOverlay = document.getElementById("previewOverlay");
      const closePreview = document.getElementById("closePreview");
      const previewScrim = document.getElementById("previewScrim");
      let currentPreview = { id: "", mode: "page" };

      function escapeHtml(value) {
        return String(value ?? "").replace(/[&<>"']/g, ch => ({ "&":"&amp;", "<":"&lt;", ">":"&gt;", '"':"&quot;", "'":"&#39;" }[ch]));
      }

      function selectItem(id, mode = "page") {
        const item = items.find(row => row.id === id);
        if (!item) return;
        const nextMode = mode === "pdf" && item.pdf_exists ? "pdf" : "page";
        currentPreview = { id: item.id, mode: nextMode };
        previewTitle.textContent = item.title;
        previewCode.textContent = item.point_code;
        frame.src = nextMode === "pdf" ? item.pdf : item.page;
        openHtml.disabled = false;
        openPdf.disabled = !item.pdf_exists;
        openHtml.classList.toggle("active", nextMode === "page");
        openPdf.classList.toggle("active", nextMode === "pdf");
        previewOverlay.classList.add("open");
        previewOverlay.setAttribute("aria-hidden", "false");
        document.querySelectorAll(".card").forEach(card => card.classList.toggle("active", card.dataset.id === id));
      }

      function closePreviewOverlay() {
        currentPreview = { id: "", mode: "page" };
        previewTitle.textContent = "Choose a song to preview";
        previewCode.textContent = "";
        previewOverlay.classList.remove("open");
        previewOverlay.setAttribute("aria-hidden", "true");
        frame.src = "about:blank";
        openHtml.disabled = true;
        openPdf.disabled = true;
        openHtml.classList.add("active");
        openPdf.classList.remove("active");
        document.querySelectorAll(".card").forEach(card => card.classList.remove("active"));
      }

      grid.innerHTML = items.map(item => {
        const status = (item.pdf_exists ? "PDF ready" : "PDF pending") + " · " + (item.has_lyrics ? "lyrics ready" : "lyrics pending");
        return '<article class="card" data-id="' + escapeHtml(item.id) + '">' +
          '<img src="' + escapeHtml(item.cover) + '" alt="' + escapeHtml(item.title) + ' cover" />' +
          '<span class="code">' + escapeHtml(item.point_code) + '</span>' +
          '<strong>' + escapeHtml(item.title) + '</strong>' +
          '<small>' + escapeHtml(status) + ' · ' + escapeHtml(item.id) + '</small>' +
          '<div class="actions">' +
          '<button class="button primary" type="button" data-preview="' + escapeHtml(item.id) + '" data-mode="page">预览整页</button>' +
          '<button class="button" type="button" data-preview="' + escapeHtml(item.id) + '" data-mode="pdf">PDF</button>' +
          '</div>' +
          '</article>';
      }).join("");

      grid.addEventListener("click", event => {
        const button = event.target.closest("[data-preview]");
        if (!button) return;
        selectItem(button.dataset.preview, button.dataset.mode);
      });

      openHtml.addEventListener("click", () => {
        if (currentPreview.id) selectItem(currentPreview.id, "page");
      });
      openPdf.addEventListener("click", () => {
        if (currentPreview.id) selectItem(currentPreview.id, "pdf");
      });
      closePreview.addEventListener("click", closePreviewOverlay);
      previewScrim.addEventListener("click", closePreviewOverlay);
      document.addEventListener("keydown", event => {
        if (event.key === "Escape" && previewOverlay.classList.contains("open")) closePreviewOverlay();
      });
    </script>
  </body>
</html>
`;
}

async function main() {
  ensureDir(songPagesRoot);
  ensureDir(assetsRoot);
  ensureDir(pagesRoot);
  ensureDir(reportsRoot);

  const allRows = JSON.parse(fs.readFileSync(resourcesPath, "utf8"));
  const authorized = loadAuthorizedDownloads();
  const rows = allRows
    .filter((row) => row.lang === "en" && authorized.get(row.id))
    .filter((row) => !onlyId || row.id === onlyId)
    .sort((a, b) => a.id.localeCompare(b.id));
  const lyrics = loadLyrics();

  if (indexOnly) {
    writeIfChanged(path.join(songPagesRoot, "index.html"), renderIndex(rows, lyrics));
    console.log(
      JSON.stringify(
        {
          pages: rows.length,
          lyrics_ready: rows.filter((row) => lyrics.has(row.id)).length,
          index: "song_pages/index.html",
          index_only: true,
        },
        null,
        2,
      ),
    );
    return;
  }

  const assetFailures = downloadAssets ? await prepareAssets(rows) : [];
  if (assetFailures.length) {
    fs.writeFileSync(path.join(reportsRoot, "asset_failures.json"), `${JSON.stringify(assetFailures, null, 2)}\n`, "utf8");
  } else {
    fs.writeFileSync(path.join(reportsRoot, "asset_failures.json"), "[]\n", "utf8");
  }

  const manifest = [];
  const missingLyrics = [];
  for (const row of rows) {
    const pageFile = pageFileName(row);
    const pdfFile = pdfFileName(row);
    const lyricsText = lyrics.get(row.id) || "";
    if (!lyricsText) missingLyrics.push({ id: row.id, title: row.title, point_code: row.point_code });
    writeIfChanged(path.join(songPagesRoot, pageFile), renderPage(row, lyricsText));
    manifest.push({
      id: row.id,
      title: row.title,
      point_code: row.point_code,
      sticker_number: row.point_sticker_number,
      page_file: `song_pages/${pageFile}`,
      pdf_file: `song_pages/${pdfFile}`,
      pdf_exists: fs.existsSync(path.join(songPagesRoot, pdfFile)),
      cover_file: `song_pages/assets/${row.id}/cover.jpg`,
      has_lyrics: Boolean(lyricsText),
    });
  }

  writeIfChanged(path.join(songPagesRoot, "index.html"), renderIndex(rows, lyrics));
  fs.writeFileSync(path.join(reportsRoot, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
  writeCsv(path.join(reportsRoot, "missing_lyrics.csv"), missingLyrics, ["id", "title", "point_code"]);

  console.log(
    JSON.stringify(
      {
        pages: rows.length,
        lyrics_ready: rows.filter((row) => lyrics.has(row.id)).length,
        lyrics_missing: missingLyrics.length,
        asset_failures: assetFailures.length,
        index: "song_pages/index.html",
      },
      null,
      2,
    ),
  );
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
