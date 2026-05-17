const fs = require("fs");
const path = require("path");

const root = path.resolve(__dirname, "..");
const catalogDir = path.join(root, "catalog");
const resourcesPath = path.join(catalogDir, "resources_full.json");
const failuresPath = path.join(root, "sources/youtube_download_failures.json");

const resourceFields = [
  "id",
  "lang",
  "collection",
  "title",
  "author",
  "content",
  "categories",
  "source_url",
  "image_url",
  "local_cover_file",
  "local_audio_file",
  "local_audio_exists",
  "audio_status",
  "point_index",
  "point_code",
  "point_sticker_number",
  "point_audio_file",
  "point_cover_file",
  "point_print_cover_file",
  "audio_resource_url",
  "audio_resource_label",
  "extra_links",
  "youtube_query",
  "youtube_search_url",
  "youtube_video_url",
  "youtube_video_title",
  "youtube_channel",
  "youtube_channel_url",
  "youtube_duration",
  "youtube_match_status",
  "youtube_checked_at",
  "copyright_note",
];

const youtubeFields = [
  "id",
  "title",
  "source_url",
  "youtube_video_url",
  "youtube_video_title",
  "youtube_channel",
  "youtube_channel_url",
  "youtube_duration",
  "youtube_match_status",
  "local_audio_file",
  "audio_status",
];

function csvEscape(value) {
  const text = String(value ?? "");
  return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

function writeCsv(file, rows, fields) {
  const lines = [fields.join(",")];
  for (const row of rows) lines.push(fields.map((field) => csvEscape(row[field])).join(","));
  fs.writeFileSync(path.join(catalogDir, file), `${lines.join("\n")}\n`, "utf8");
}

const resources = JSON.parse(fs.readFileSync(resourcesPath, "utf8"));

for (const row of resources) {
  const exists = Boolean(row.local_audio_file && fs.existsSync(path.join(root, row.local_audio_file)));
  row.local_audio_exists = exists;
  row.audio_status = exists ? "local" : "needs_purchase_or_own_file";
}

fs.writeFileSync(resourcesPath, `${JSON.stringify(resources, null, 2)}\n`, "utf8");
writeCsv("resources_full.csv", resources, resourceFields);
writeCsv("english_sss_full.csv", resources.filter((row) => row.lang === "en"), resourceFields);
writeCsv("english_sss_youtube_links.csv", resources.filter((row) => row.lang === "en"), youtubeFields);

const missing = resources.filter((row) => !row.local_audio_exists);
fs.writeFileSync(failuresPath, `${JSON.stringify(missing, null, 2)}\n`, "utf8");

console.log(`resources: ${resources.length}`);
console.log(`local audio: ${resources.filter((row) => row.local_audio_exists).length}`);
console.log(`missing audio: ${missing.length}`);
