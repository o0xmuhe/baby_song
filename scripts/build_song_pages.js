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

function lyricClass(lineCount) {
  if (lineCount > 24) return "micro";
  if (lineCount > 16) return "compact";
  return "";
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

function renderLyrics(row, lyricsText) {
  const blocks = lyricBlocks(lyricsText);
  if (!blocks.length) {
    return `
          <div class="lyrics-missing">
            <strong>Authorized lyrics pending</strong>
            <p>Add this song to <code>sources/lyrics/authorized_lyrics.csv</code> with <code>license_ok=yes</code>, then run <code>node scripts/build_song_pages.js --skip-assets</code>.</p>
          </div>`;
  }

  const html = [];
  let counter = 1;
  for (const [index, block] of blocks.entries()) {
    html.push(`<div class="section">${index === 0 ? "Lyrics" : `Part ${index + 1}`}</div>`);
    html.push(`<ol class="stave" start="${counter}">`);
    for (const line of block) html.push(`<li>${escapeHtml(line)}</li>`);
    html.push("</ol>");
    counter += block.length;
  }
  return html.join("\n");
}

function renderPage(row, lyricsText) {
  const id = row.id;
  const allLines = lyricBlocks(lyricsText).flat();
  const densityClass = lyricClass(allLines.length);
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
    <main class="sheet ${densityClass}" aria-label="${title} printable song page">
      <section class="page">
        <div class="corner-code">
          <strong>${escapeHtml(row.point_code)}</strong>
          <span>sticker ${escapeHtml(row.point_sticker_number)}</span>
        </div>

        <article class="lyrics">
          <div class="eyebrow">Super Simple Songs</div>
          <h1 style="--title-size: ${titleSize(row.title)}">${title}</h1>
          <div class="meta">
            <span class="pill">${escapeHtml(row.point_code)}</span>
            <span class="pill">Sticker ${escapeHtml(row.point_sticker_number)}</span>
            <span class="pill">${escapeHtml(id)}</span>
          </div>
${renderLyrics(row, lyricsText)}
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

function renderIndex(rows, lyrics) {
  const items = rows
    .map((row) => {
      const page = `pages/${row.id}__${slugify(row.title)}.html`;
      const hasLyrics = lyrics.has(row.id);
      return `<a class="card" href="${page}">
        <img src="assets/${row.id}/cover.jpg" alt="${escapeHtml(row.title)} cover" />
        <span class="code">${escapeHtml(row.point_code)}</span>
        <strong>${escapeHtml(row.title)}</strong>
        <small>${hasLyrics ? "lyrics ready" : "lyrics pending"} · ${escapeHtml(row.id)}</small>
      </a>`;
    })
    .join("\n");
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>Printable Song Pages</title>
    <style>
      body { margin: 0; background: #f4efe0; color: #243239; font-family: "Avenir Next", "Trebuchet MS", sans-serif; }
      main { max-width: 1240px; margin: 0 auto; padding: 28px; }
      h1 { margin: 0 0 8px; font-family: Georgia, "Times New Roman", serif; font-size: 42px; letter-spacing: 0; }
      p { margin: 0 0 24px; color: #687974; font-weight: 650; }
      .grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(190px, 1fr)); gap: 16px; }
      .card { position: relative; display: grid; gap: 9px; min-height: 292px; padding: 12px; border: 1px solid rgba(36,50,57,.14); border-radius: 10px; background: #fffdf5; color: inherit; text-decoration: none; box-shadow: 0 10px 24px rgba(36,50,57,.08); }
      .card img { width: 100%; aspect-ratio: 1; object-fit: cover; border-radius: 8px; }
      .card strong { font-size: 16px; line-height: 1.18; }
      .card small { color: #687974; font-weight: 700; }
      .code { position: absolute; top: 18px; right: 18px; padding: 6px 9px; border-radius: 999px; background: #243239; color: #fffaf0; font-weight: 900; font-size: 12px; }
    </style>
  </head>
  <body>
    <main>
      <h1>Printable Song Pages</h1>
      <p>${rows.length} pages · ${lyrics.size} with local authorized lyrics · ${rows.length - lyrics.size} pending lyrics import</p>
      <section class="grid">${items}</section>
    </main>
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

  const assetFailures = downloadAssets ? await prepareAssets(rows) : [];
  if (assetFailures.length) {
    fs.writeFileSync(path.join(reportsRoot, "asset_failures.json"), `${JSON.stringify(assetFailures, null, 2)}\n`, "utf8");
  } else {
    fs.writeFileSync(path.join(reportsRoot, "asset_failures.json"), "[]\n", "utf8");
  }

  const manifest = [];
  const missingLyrics = [];
  for (const row of rows) {
    const pageFile = `pages/${row.id}__${slugify(row.title)}.html`;
    const lyricsText = lyrics.get(row.id) || "";
    if (!lyricsText) missingLyrics.push({ id: row.id, title: row.title, point_code: row.point_code });
    fs.writeFileSync(path.join(songPagesRoot, pageFile), renderPage(row, lyricsText), "utf8");
    manifest.push({
      id: row.id,
      title: row.title,
      point_code: row.point_code,
      sticker_number: row.point_sticker_number,
      page_file: `song_pages/${pageFile}`,
      cover_file: `song_pages/assets/${row.id}/cover.jpg`,
      has_lyrics: Boolean(lyricsText),
    });
  }

  fs.writeFileSync(path.join(songPagesRoot, "index.html"), renderIndex(rows, lyrics), "utf8");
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
