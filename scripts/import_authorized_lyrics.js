const fs = require("fs");
const path = require("path");

const root = path.resolve(__dirname, "..");
const defaultTarget = path.join(root, "sources/lyrics/authorized_lyrics.csv");
const defaultSourceCsv = path.join(root, "sources/lyrics/authorized_lyrics_input.csv");
const defaultTextDir = path.join(root, "sources/lyrics/text");
const defaultHtmlDir = path.join(root, "sources/lyrics/html");
const defaultReportPath = path.join(root, "sources/lyrics/import_report.json");

const args = process.argv.slice(2);

if (args.includes("--help") || args.includes("-h")) {
  console.log(`Usage:
  node scripts/import_authorized_lyrics.js [options]

Options:
  --target <path>       CSV to update. Default: sources/lyrics/authorized_lyrics.csv
  --source-csv <path>   Local authorized lyrics CSV with id,lyrics columns.
                        Default: sources/lyrics/authorized_lyrics_input.csv
  --text-dir <path>     Directory of local authorized <ID>.txt lyric files.
                        Default: sources/lyrics/text
  --html-dir <path>     Directory of local saved <ID>.html pages. The script extracts
                        div.lyric-wrapper.shortened or div.lyric-wrapper content.
                        Default: sources/lyrics/html
  --report <path>       Import report path. Default: sources/lyrics/import_report.json
  --overwrite           Replace lyrics that are already present in the target CSV.
  --dry-run             Report what would change without writing files.
`);
  process.exit(0);
}

function argValue(name, fallback) {
  const index = args.indexOf(name);
  return index >= 0 ? args[index + 1] : fallback;
}

const targetPath = path.resolve(root, argValue("--target", defaultTarget));
const sourceCsvPath = path.resolve(root, argValue("--source-csv", defaultSourceCsv));
const textDir = path.resolve(root, argValue("--text-dir", defaultTextDir));
const htmlDir = path.resolve(root, argValue("--html-dir", defaultHtmlDir));
const reportPath = path.resolve(root, argValue("--report", defaultReportPath));
const dryRun = args.includes("--dry-run");
const overwrite = args.includes("--overwrite");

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

function decodeHtml(value) {
  return String(value || "")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&#039;/g, "'")
    .replace(/&#8217;/g, "\u2019")
    .replace(/&#8216;/g, "\u2018")
    .replace(/&#8220;/g, "\u201c")
    .replace(/&#8221;/g, "\u201d")
    .replace(/&#8211;/g, "\u2013")
    .replace(/&#8212;/g, "\u2014")
    .replace(/&#(\d+);/g, (_, code) => String.fromCodePoint(Number(code)))
    .replace(/&#x([0-9a-f]+);/gi, (_, code) => String.fromCodePoint(parseInt(code, 16)));
}

function normalizeLyrics(value) {
  return String(value || "")
    .replace(/\\n/g, "\n")
    .replace(/\r\n/g, "\n")
    .replace(/\r/g, "\n")
    .split("\n")
    .map((line) => line.trim())
    .join("\n")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function findDivInnerHtml(html, classPattern) {
  const openTagPattern = /<div\b[^>]*>/gi;
  let match;
  while ((match = openTagPattern.exec(html))) {
    const openTag = match[0];
    const classMatch = openTag.match(/\bclass=(["'])([\s\S]*?)\1/i);
    const classes = classMatch ? ` ${classMatch[2].replace(/\s+/g, " ")} ` : "";
    if (!classPattern.test(classes)) continue;

    let depth = 1;
    const contentStart = openTagPattern.lastIndex;
    const tagPattern = /<\/?div\b[^>]*>/gi;
    tagPattern.lastIndex = contentStart;
    let tagMatch;
    while ((tagMatch = tagPattern.exec(html))) {
      if (/^<div\b/i.test(tagMatch[0])) {
        depth += 1;
      } else {
        depth -= 1;
      }
      if (depth === 0) return html.slice(contentStart, tagMatch.index);
    }
  }
  return "";
}

function textFromHtml(html) {
  const wrapper =
    findDivInnerHtml(html, / lyric-wrapper .* shortened /i) ||
    findDivInnerHtml(html, / lyric-wrapper /i);
  const dataLyrics = html.match(/data-lyrics=(["'])([\s\S]*?)\1/i);
  const raw = wrapper || (dataLyrics ? dataLyrics[2] : "");
  return normalizeLyrics(
    decodeHtml(raw)
      .replace(/<br\s*\/?>/gi, "\n")
      .replace(/<\/p>\s*<p[^>]*>/gi, "\n\n")
      .replace(/<\/?p[^>]*>/gi, "\n")
      .replace(/<[^>]+>/g, ""),
  );
}

function loadCsvLyrics(filePath) {
  const map = new Map();
  if (!fs.existsSync(filePath)) return map;
  const rows = parseCsv(fs.readFileSync(filePath, "utf8"));
  for (const row of rows) {
    const id = String(row.id || "").trim();
    const lyrics = normalizeLyrics(row.lyrics);
    const allowed = !row.license_ok || /^(yes|true|1)$/i.test(String(row.license_ok).trim());
    if (id && lyrics && allowed) map.set(id, { lyrics, source: path.relative(root, filePath) });
  }
  return map;
}

function loadTextLyrics(dir) {
  const map = new Map();
  if (!fs.existsSync(dir)) return map;
  for (const file of fs.readdirSync(dir)) {
    if (!/\.txt$/i.test(file)) continue;
    const id = path.basename(file, path.extname(file));
    const lyrics = normalizeLyrics(fs.readFileSync(path.join(dir, file), "utf8"));
    if (id && lyrics) map.set(id, { lyrics, source: path.relative(root, path.join(dir, file)) });
  }
  return map;
}

function loadHtmlLyrics(dir) {
  const map = new Map();
  if (!fs.existsSync(dir)) return map;
  for (const file of fs.readdirSync(dir)) {
    if (!/\.html?$/i.test(file)) continue;
    const id = path.basename(file, path.extname(file));
    const lyrics = textFromHtml(fs.readFileSync(path.join(dir, file), "utf8"));
    if (id && lyrics) map.set(id, { lyrics, source: path.relative(root, path.join(dir, file)) });
  }
  return map;
}

function mergeSources(...sources) {
  const merged = new Map();
  for (const source of sources) {
    for (const [id, value] of source.entries()) {
      if (!merged.has(id)) merged.set(id, value);
    }
  }
  return merged;
}

function main() {
  ensureDir(path.dirname(defaultSourceCsv));
  ensureDir(textDir);
  ensureDir(htmlDir);

  if (!fs.existsSync(targetPath)) {
    throw new Error(`Missing target CSV: ${targetPath}`);
  }

  const rows = parseCsv(fs.readFileSync(targetPath, "utf8"));
  const fields = ["id", "title", "license_ok", "lyrics", "lyrics_url"];
  const incoming = mergeSources(loadCsvLyrics(sourceCsvPath), loadTextLyrics(textDir), loadHtmlLyrics(htmlDir));
  const report = [];
  let updated = 0;
  let skippedExisting = 0;
  let skippedUnlicensed = 0;

  for (const row of rows) {
    const id = String(row.id || "").trim();
    const current = normalizeLyrics(row.lyrics);
    const candidate = incoming.get(id);
    if (!candidate) continue;
    if (!/^(yes|true|1)$/i.test(String(row.license_ok || "").trim())) {
      skippedUnlicensed += 1;
      report.push({ id, title: row.title, status: "skipped_unlicensed", source: candidate.source });
      continue;
    }
    if (current && !overwrite) {
      skippedExisting += 1;
      report.push({ id, title: row.title, status: "skipped_existing", source: candidate.source });
      continue;
    }
    row.lyrics = candidate.lyrics;
    updated += 1;
    report.push({ id, title: row.title, status: current ? "overwritten" : "updated", source: candidate.source });
  }

  if (!dryRun) {
    ensureDir(path.dirname(reportPath));
    writeCsv(targetPath, rows, fields);
    fs.writeFileSync(reportPath, `${JSON.stringify(report, null, 2)}\n`, "utf8");
  }

  console.log(
    JSON.stringify(
      {
        target: path.relative(root, targetPath),
        incoming: incoming.size,
        updated,
        skipped_existing: skippedExisting,
        skipped_unlicensed: skippedUnlicensed,
        dry_run: dryRun,
        report: path.relative(root, reportPath),
      },
      null,
      2,
    ),
  );
}

main();
