const fs = require("fs");
const path = require("path");

const root = path.resolve(__dirname, "..");
const catalogDir = path.join(root, "catalog");
const resourcesPath = path.join(catalogDir, "resources_full.json");

const videoFields = [
  "youtube_video_id",
  "youtube_video_url",
  "youtube_video_title",
  "youtube_channel",
  "youtube_channel_url",
  "youtube_duration",
  "youtube_view_count",
  "youtube_match_status",
  "youtube_checked_at",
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

const resources = JSON.parse(fs.readFileSync(resourcesPath, "utf8")).filter((row) => row.lang === "en");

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

const sssFields = [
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

const downloadFields = [
  "id",
  "lang",
  "collection",
  "title",
  "youtube_query",
  "youtube_search_url",
  "youtube_url",
  "license_ok",
  "local_audio_file",
  "notes",
];

const downloadRows = resources.map((row) => ({
  id: row.id,
  lang: row.lang,
  collection: row.collection,
  title: row.title,
  youtube_query: row.youtube_query,
  youtube_search_url: row.youtube_search_url,
  youtube_url: row.youtube_video_url || "",
  license_ok: "",
  local_audio_file: row.local_audio_file,
  notes: "Only set license_ok=yes when you own rights or have permission.",
}));

const removableFiles = [
  path.join(catalogDir, "chinese_classics_500.csv"),
  path.join(root, "sources/raw/tang300.json"),
  path.join(root, "sources/raw/songci300.json"),
  path.join(root, "sources/raw/sanzijing.json"),
  path.join(root, "sources/raw/dizigui.json"),
  path.join(root, "sources/raw/qianziwen.json"),
];

for (const file of removableFiles) fs.rmSync(file, { force: true });
fs.rmSync(path.join(root, "covers/chinese_classics_original"), { recursive: true, force: true });
fs.rmSync(path.join(root, "audio/chinese_classics"), { recursive: true, force: true });

const cacheDir = path.join(root, "sources/youtube_search_cache");
if (fs.existsSync(cacheDir)) {
  for (const file of fs.readdirSync(cacheDir)) {
    if (file.startsWith("ZH")) fs.rmSync(path.join(cacheDir, file), { force: true });
  }
}

fs.writeFileSync(resourcesPath, `${JSON.stringify(resources, null, 2)}\n`, "utf8");
writeCsv("resources_full.csv", resources, resourceFields);
writeCsv("english_sss_full.csv", resources, resourceFields);
writeCsv("english_sss_youtube_links.csv", resources, sssFields);
writeCsv("youtube_authorized_downloads.csv", downloadRows, downloadFields);

console.log(`sss resources: ${resources.length}`);
console.log(`sss videos: ${resources.filter((row) => row.youtube_video_url).length}`);
