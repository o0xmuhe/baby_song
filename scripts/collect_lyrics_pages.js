const fs = require("fs");
const path = require("path");

const root = path.resolve(__dirname, "..");
const resourcesPath = path.join(root, "catalog/resources_full.json");
const authorizedDownloadsPath = path.join(root, "catalog/youtube_authorized_downloads.csv");
const outputDir = path.join(root, "sources/lyrics");
const outputCsv = path.join(outputDir, "authorized_lyrics.csv");
const reportPath = path.join(outputDir, "lyrics_page_report.json");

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

function loadAuthorizedMap() {
  if (!fs.existsSync(authorizedDownloadsPath)) return new Map();
  return new Map(
    parseCsv(fs.readFileSync(authorizedDownloadsPath, "utf8")).map((row) => [
      row.id,
      /^(yes|true|1)$/i.test(String(row.license_ok || "").trim()),
    ]),
  );
}

function hasLyricsSection(html) {
  return (
    /<h4[^>]*class=["'][^"']*widgettitle[^"']*["'][^>]*>\s*Song Lyrics\s*<\/h4>/i.test(html) ||
    /<div[^>]*class=["'][^"']*\blyrics\b[^"']*["'][^>]*>/i.test(html) ||
    /data-lyrics=["'][\s\S]*?["']/i.test(html)
  );
}

async function fetchText(url) {
  const response = await fetch(url, {
    headers: {
      "user-agent": "baby-song-lyrics-index/1.0",
      accept: "text/html,application/xhtml+xml",
    },
  });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return response.text();
}

async function main() {
  ensureDir(outputDir);

  const resources = JSON.parse(fs.readFileSync(resourcesPath, "utf8"))
    .filter((row) => row.lang === "en" && row.source_url)
    .sort((a, b) => a.id.localeCompare(b.id));
  const authorized = loadAuthorizedMap();
  const report = [];
  const csvRows = [];
  let cursor = 0;

  async function worker() {
    while (cursor < resources.length) {
      const row = resources[cursor];
      cursor += 1;
      const item = {
        id: row.id,
        title: row.title,
        source_url: row.source_url,
        license_ok: authorized.get(row.id) ? "yes" : "no",
        has_lyrics: false,
        error: "",
      };
      try {
        const html = await fetchText(row.source_url);
        item.has_lyrics = hasLyricsSection(html);
      } catch (error) {
        item.error = error.message;
      }
      report.push(item);
      if (item.has_lyrics) {
        csvRows.push({
          id: row.id,
          title: row.title,
          license_ok: item.license_ok,
          lyrics: "",
          lyrics_url: row.source_url,
        });
      }
    }
  }

  await Promise.all(Array.from({ length: 12 }, worker));
  report.sort((a, b) => a.id.localeCompare(b.id));
  csvRows.sort((a, b) => a.id.localeCompare(b.id));

  writeCsv(outputCsv, csvRows, ["id", "title", "license_ok", "lyrics", "lyrics_url"]);
  fs.writeFileSync(reportPath, `${JSON.stringify(report, null, 2)}\n`, "utf8");

  console.log(
    JSON.stringify(
      {
        checked: report.length,
        pages_with_lyrics: csvRows.length,
        fetch_errors: report.filter((item) => item.error).length,
        output: path.relative(root, outputCsv),
        report: path.relative(root, reportPath),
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
