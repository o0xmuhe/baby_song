const fs = require("fs");
const path = require("path");
const { spawnSync } = require("child_process");

const root = path.resolve(__dirname, "..");
const lyricsPath = path.join(root, "sources/lyrics/authorized_lyrics.csv");
const resourcesPath = path.join(root, "catalog/resources_full.json");
const reportDir = path.join(root, "quality/audio_lyric_audit");
const transcriptDir = path.join(reportDir, "transcripts");
const workDir = path.join(root, ".tmp/audio_lyric_audit");

const args = process.argv.slice(2);

function argValue(name, fallback) {
  const index = args.indexOf(name);
  return index >= 0 ? args[index + 1] : fallback;
}

if (args.includes("--help") || args.includes("-h")) {
  console.log(`Usage:
  node scripts/audit_audio_lyrics.js [options]

Options:
  --sample-rate <N>     Pick one song every N catalog rows. Default: 20
  --duration-ms <N>     Audio duration per song. Default: 60000. Use 0 for full song.
  --model <path>        whisper.cpp GGML model. Default: models/whisper/ggml-tiny.en.bin
  --ids <list>          Comma-separated explicit song ids, overriding sample-rate.
  --limit <N>           Limit number of selected rows.
  --force               Re-run transcription even when transcript exists.
`);
  process.exit(0);
}

const sampleRate = Number(argValue("--sample-rate", "20"));
const durationMs = Number(argValue("--duration-ms", "60000"));
const modelPath = path.resolve(root, argValue("--model", "models/whisper/ggml-tiny.en.bin"));
const explicitIds = String(argValue("--ids", "") || "")
  .split(",")
  .map((id) => id.trim())
  .filter(Boolean);
const limit = Number(argValue("--limit", "0"));
const force = args.includes("--force");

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

function normalizeWords(text) {
  return String(text || "")
    .toLowerCase()
    .replace(/[’‘]/g, "'")
    .replace(/&amp;/g, " and ")
    .match(/[a-z0-9]+(?:'[a-z0-9]+)?/g) || [];
}

function tokenBag(tokens) {
  const bag = new Map();
  for (const token of tokens) bag.set(token, (bag.get(token) || 0) + 1);
  return bag;
}

function compare(referenceText, transcriptText) {
  const reference = normalizeWords(referenceText);
  const transcript = normalizeWords(transcriptText).filter((word) => !["music", "playing", "applause"].includes(word));
  const referenceBag = tokenBag(reference);
  let matchedTranscript = 0;
  const unexpected = [];
  for (const token of transcript) {
    const count = referenceBag.get(token) || 0;
    if (count > 0) {
      matchedTranscript += 1;
      referenceBag.set(token, count - 1);
    } else {
      unexpected.push(token);
    }
  }

  const transcriptBag = tokenBag(transcript);
  let matchedReference = 0;
  for (const token of reference) {
    const count = transcriptBag.get(token) || 0;
    if (count > 0) {
      matchedReference += 1;
      transcriptBag.set(token, count - 1);
    }
  }

  return {
    lyrics_tokens: reference.length,
    transcript_tokens: transcript.length,
    transcript_match_rate: transcript.length ? matchedTranscript / transcript.length : 0,
    reference_coverage: reference.length ? matchedReference / reference.length : 0,
    unexpected_terms_count: unexpected.length,
    unexpected_terms_sample: Array.from(new Set(unexpected)).slice(0, 16).join(" "),
  };
}

function run(command, commandArgs, options = {}) {
  const result = spawnSync(command, commandArgs, { encoding: "utf8", ...options });
  if (result.status !== 0) {
    throw new Error(`${command} failed: ${result.stderr || result.stdout || result.status}`);
  }
  return result;
}

function convertAudio(input, output) {
  const ffmpegArgs = ["-y", "-hide_banner", "-loglevel", "error", "-i", input, "-ar", "16000", "-ac", "1", "-c:a", "pcm_s16le"];
  if (durationMs > 0) ffmpegArgs.push("-t", String(durationMs / 1000));
  ffmpegArgs.push(output);
  run("ffmpeg", ffmpegArgs);
}

function transcribeAudio(wavPath, outBase) {
  const txtPath = `${outBase}.txt`;
  if (!force && fs.existsSync(txtPath) && fs.statSync(txtPath).size > 0) return fs.readFileSync(txtPath, "utf8");
  run("whisper-cli", ["-ng", "-m", modelPath, "-f", wavPath, "-l", "en", "-otxt", "-of", outBase, "-np", "-nt"], {
    maxBuffer: 1024 * 1024 * 12,
  });
  return fs.existsSync(txtPath) ? fs.readFileSync(txtPath, "utf8") : "";
}

function pickSamples(rows) {
  if (explicitIds.length) {
    const wanted = new Set(explicitIds);
    return rows.filter((row) => wanted.has(row.id));
  }
  const selected = rows.filter((_, index) => index % sampleRate === 0);
  return limit > 0 ? selected.slice(0, limit) : selected;
}

function main() {
  ensureDir(reportDir);
  ensureDir(transcriptDir);
  ensureDir(workDir);

  if (!fs.existsSync(modelPath)) {
    throw new Error(`Missing Whisper model: ${path.relative(root, modelPath)}`);
  }

  const resources = JSON.parse(fs.readFileSync(resourcesPath, "utf8"));
  const resourceById = new Map(resources.map((row) => [row.id, row]));
  const lyricRows = parseCsv(fs.readFileSync(lyricsPath, "utf8")).sort((a, b) => a.id.localeCompare(b.id));
  const selected = pickSamples(lyricRows);
  const report = [];

  for (const row of selected) {
    const resource = resourceById.get(row.id) || {};
    const audioFile = resource.local_audio_file || resource.point_audio_file || "";
    const audioPath = path.join(root, audioFile);
    const transcriptPath = path.join(transcriptDir, `${row.id}.txt`);
    const wavPath = path.join(workDir, `${row.id}.wav`);
    const transcriptBase = path.join(transcriptDir, row.id);
    const base = {
      id: row.id,
      title: row.title,
      sample_position: lyricRows.findIndex((item) => item.id === row.id) + 1,
      audio_file: audioFile,
      transcript_file: path.relative(root, transcriptPath),
      duration_ms: durationMs,
    };

    try {
      if (!String(row.lyrics || "").trim()) {
        report.push({ ...base, status: "skipped_missing_lyrics" });
        console.log(`skipped_missing_lyrics ${row.id} ${row.title}`);
        continue;
      }
      if (!audioFile || !fs.existsSync(audioPath)) {
        report.push({ ...base, status: "skipped_missing_audio" });
        console.log(`skipped_missing_audio  ${row.id} ${row.title}`);
        continue;
      }
      convertAudio(audioPath, wavPath);
      const transcript = transcribeAudio(wavPath, transcriptBase);
      const metrics = compare(row.lyrics, transcript);
      report.push({
        ...base,
        status: "audited",
        ...metrics,
        transcript_match_rate: Number(metrics.transcript_match_rate.toFixed(4)),
        reference_coverage: Number(metrics.reference_coverage.toFixed(4)),
      });
      console.log(
        `audited              ${row.id} match=${metrics.transcript_match_rate.toFixed(3)} coverage=${metrics.reference_coverage.toFixed(3)} ${row.title}`,
      );
    } catch (error) {
      report.push({ ...base, status: "failed", error: error.message });
      console.log(`failed               ${row.id} ${row.title}`);
    }
  }

  const csvFields = [
    "id",
    "title",
    "sample_position",
    "status",
    "audio_file",
    "duration_ms",
    "lyrics_tokens",
    "transcript_tokens",
    "transcript_match_rate",
    "reference_coverage",
    "unexpected_terms_count",
    "unexpected_terms_sample",
    "transcript_file",
    "error",
  ];
  const csvPath = path.join(reportDir, "audio_lyric_audit.csv");
  const jsonPath = path.join(reportDir, "audio_lyric_audit.json");
  writeCsv(csvPath, report, csvFields);
  fs.writeFileSync(jsonPath, `${JSON.stringify(report, null, 2)}\n`, "utf8");

  const audited = report.filter((row) => row.status === "audited");
  const summary = {
    selected: selected.length,
    audited: audited.length,
    skipped_missing_lyrics: report.filter((row) => row.status === "skipped_missing_lyrics").length,
    skipped_missing_audio: report.filter((row) => row.status === "skipped_missing_audio").length,
    failed: report.filter((row) => row.status === "failed").length,
    average_transcript_match_rate: audited.length
      ? Number((audited.reduce((sum, row) => sum + row.transcript_match_rate, 0) / audited.length).toFixed(4))
      : 0,
    average_reference_coverage: audited.length
      ? Number((audited.reduce((sum, row) => sum + row.reference_coverage, 0) / audited.length).toFixed(4))
      : 0,
    sample_rate: sampleRate,
    duration_ms: durationMs,
    model: path.relative(root, modelPath),
    csv: path.relative(root, csvPath),
    json: path.relative(root, jsonPath),
  };
  fs.writeFileSync(path.join(reportDir, "summary.json"), `${JSON.stringify(summary, null, 2)}\n`, "utf8");
  console.log(JSON.stringify(summary, null, 2));
}

main();
