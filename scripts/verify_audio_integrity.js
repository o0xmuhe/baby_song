const fs = require("fs");
const path = require("path");
const { spawnSync } = require("child_process");

const root = path.resolve(__dirname, "..");
const resourcesPath = path.join(root, "catalog/resources_full.json");
const reportPath = path.join(root, "sources/audio_integrity_report.json");
const homebrewFfprobe = "/opt/homebrew/bin/ffprobe";
const ffprobeCommand = fs.existsSync(homebrewFfprobe) ? homebrewFfprobe : "ffprobe";

function probe(filePath) {
  const result = spawnSync(
    ffprobeCommand,
    [
      "-v",
      "error",
      "-select_streams",
      "a:0",
      "-show_entries",
      "format=duration:stream=codec_type,codec_name",
      "-of",
      "json",
      filePath,
    ],
    { encoding: "utf8" },
  );

  if (result.status !== 0) {
    return {
      ok: false,
      reason: "ffprobe_failed",
      stderr: String(result.stderr || "").trim(),
    };
  }

  let parsed;
  try {
    parsed = JSON.parse(result.stdout);
  } catch (error) {
    return {
      ok: false,
      reason: "invalid_ffprobe_json",
      stderr: error.message,
    };
  }

  const hasAudio = Array.isArray(parsed.streams) && parsed.streams.some((stream) => stream.codec_type === "audio");
  const duration = Number(parsed.format && parsed.format.duration);
  if (!hasAudio) return { ok: false, reason: "no_audio_stream" };
  if (!Number.isFinite(duration) || duration <= 0) return { ok: false, reason: "invalid_duration" };

  return { ok: true, duration };
}

const resources = JSON.parse(fs.readFileSync(resourcesPath, "utf8"));
const failures = [];
let totalBytes = 0;

for (const row of resources) {
  const filePath = path.join(root, row.local_audio_file || "");
  if (!row.local_audio_file || !fs.existsSync(filePath)) {
    failures.push({ id: row.id, title: row.title, local_audio_file: row.local_audio_file, reason: "missing" });
    continue;
  }

  const size = fs.statSync(filePath).size;
  totalBytes += size;
  if (size < 65536) {
    failures.push({ id: row.id, title: row.title, local_audio_file: row.local_audio_file, reason: "too_small", size });
    continue;
  }

  const result = probe(filePath);
  if (!result.ok) {
    failures.push({ id: row.id, title: row.title, local_audio_file: row.local_audio_file, size, ...result });
  }
}

const report = {
  checked_at: new Date().toISOString(),
  resources: resources.length,
  ok: resources.length - failures.length,
  failures: failures.length,
  total_bytes: totalBytes,
  failure_items: failures,
};

fs.writeFileSync(reportPath, `${JSON.stringify(report, null, 2)}\n`, "utf8");
console.log(JSON.stringify(report, null, 2));
process.exitCode = failures.length ? 1 : 0;
