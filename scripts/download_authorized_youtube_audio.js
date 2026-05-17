const fs = require("fs");
const path = require("path");
const { spawn, spawnSync } = require("child_process");

const root = path.resolve(__dirname, "..");
const manifestPath = path.join(root, "catalog/youtube_authorized_downloads.csv");
const archivePath = path.join(root, "sources/youtube_download_archive.txt");
const localYtDlp = path.join(root, ".venv/bin/yt-dlp");
const ytDlpCommand = fs.existsSync(localYtDlp) ? localYtDlp : "yt-dlp";
const homebrewFfmpeg = "/opt/homebrew/bin/ffmpeg";
const ffmpegCommand = fs.existsSync(homebrewFfmpeg) ? homebrewFfmpeg : "ffmpeg";
const nvmNode = "/Users/muhe/.nvm/versions/node/v20.19.4/bin/node";
const jsRuntimeArgs = fs.existsSync(nvmNode)
  ? ["--js-runtimes", `node:${nvmNode}`, "--remote-components", "ejs:github"]
  : [];
const allAuthorized = process.argv.includes("--all-authorized");
const concurrencyArgIndex = process.argv.indexOf("--concurrency");
const concurrency = Math.max(
  1,
  Number(concurrencyArgIndex >= 0 ? process.argv[concurrencyArgIndex + 1] : "3") || 3,
);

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
      if (row.some(Boolean)) rows.push(row);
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
  return body.map((cells) => Object.fromEntries(headers.map((header, index) => [header, cells[index] ?? ""])));
}

function hasCommand(command) {
  return spawnSync(command, ["--version"], { encoding: "utf8" }).status === 0;
}

function hasFfmpeg(command) {
  return spawnSync(command, ["-version"], { encoding: "utf8" }).status === 0;
}

function isAllowedUrl(url) {
  return /^https:\/\/(www\.)?(youtube\.com|youtu\.be)\//i.test(url);
}

function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true });
}

if (!fs.existsSync(manifestPath)) {
  console.error(`Missing manifest: ${manifestPath}`);
  process.exit(1);
}

if (!hasCommand(ytDlpCommand)) {
  console.error("yt-dlp is not installed. Install it first: .venv/bin/python -m pip install -U yt-dlp");
  process.exit(1);
}

if (!hasFfmpeg(ffmpegCommand)) {
  console.error("ffmpeg is not installed. Install it first: brew install ffmpeg");
  process.exit(1);
}

const rows = parseCsv(fs.readFileSync(manifestPath, "utf8"));
const approved = rows.filter((row) => {
  const licenseOk = allAuthorized || /^(yes|true|1)$/i.test(row.license_ok.trim());
  return licenseOk && isAllowedUrl(row.youtube_url.trim());
});

if (!approved.length) {
  console.log("No approved rows. Fill youtube_url and set license_ok=yes for authorized resources.");
  process.exit(0);
}

function buildArgs(row) {
  const outputFile = path.join(root, row.local_audio_file);
  ensureDir(path.dirname(outputFile));
  const outputBase = outputFile.replace(/\.mp3$/i, "");
  return [
    "--no-playlist",
    "--no-overwrites",
    "--extractor-retries",
    "5",
    "--fragment-retries",
    "5",
    "--download-archive",
    archivePath,
    "--ffmpeg-location",
    path.dirname(ffmpegCommand),
    ...jsRuntimeArgs,
    "-f",
    "bestaudio/best",
    "-x",
    "--audio-format",
    "mp3",
    "--audio-quality",
    "0",
    "-o",
    `${outputBase}.%(ext)s`,
    row.youtube_url.trim(),
  ];
}

function outputExists(row) {
  return fs.existsSync(path.join(root, row.local_audio_file));
}

function downloadOne(row) {
  return new Promise((resolve) => {
    if (outputExists(row)) {
      console.log(`Skipping ${row.id} ${row.title} (mp3 exists)`);
      resolve({ ok: true, skipped: true });
      return;
    }
    console.log(`Downloading ${row.id} ${row.title}`);
    const child = spawn(ytDlpCommand, buildArgs(row), { stdio: "inherit" });
    child.on("close", (status) => resolve({ ok: status === 0, status }));
  });
}

async function main() {
  const failures = [];
  let cursor = 0;
  let completed = 0;

  async function worker() {
    while (cursor < approved.length) {
      const row = approved[cursor];
      cursor += 1;
      const result = await downloadOne(row);
      completed += 1;
      if (!result.ok) {
        failures.push({ id: row.id, title: row.title, url: row.youtube_url, status: result.status });
      }
      console.log(`Progress ${completed}/${approved.length}`);
    }
  }

  await Promise.all(Array.from({ length: Math.min(concurrency, approved.length) }, worker));

  if (failures.length) {
    const failurePath = path.join(root, "sources/youtube_download_failures.json");
    fs.writeFileSync(failurePath, `${JSON.stringify(failures, null, 2)}\n`, "utf8");
    console.error(`Failed downloads: ${failures.length}. See ${failurePath}`);
    process.exitCode = 1;
  } else {
    console.log(`Downloaded or skipped existing: ${approved.length}`);
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
