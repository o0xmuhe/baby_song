const fs = require("fs");
const path = require("path");

const root = path.resolve(__dirname, "..");
const catalogDir = path.join(root, "catalog");
const resourcesPath = path.join(catalogDir, "resources_full.json");

function csvEscape(value) {
  const text = String(value ?? "");
  return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

function youtubeQuery(row) {
  if (row.lang === "en") return `Super Simple Songs ${row.title}`;
  const content = String(row.content || "")
    .replace(/[，。！？；、,.!?;\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 26);
  if (row.collection === "蒙学经典") {
    return `${row.title.replace(/·\d+$/, "")} ${content} 儿童朗读`;
  }
  const suffix = row.collection === "宋词三百首精选" ? "宋词朗读" : "古诗朗读";
  return `${row.title} ${row.author || ""} ${content} ${suffix}`.replace(/\s+/g, " ").trim();
}

function youtubeSearchUrl(row) {
  return `https://www.youtube.com/results?search_query=${encodeURIComponent(youtubeQuery(row))}`;
}

function writeCsv(file, rows, fields) {
  const lines = [fields.join(",")];
  for (const row of rows) lines.push(fields.map((field) => csvEscape(row[field])).join(","));
  fs.writeFileSync(path.join(catalogDir, file), `${lines.join("\n")}\n`, "utf8");
}

const resources = JSON.parse(fs.readFileSync(resourcesPath, "utf8"))
  .filter((row) => row.lang === "en")
  .map((row) => {
  const next = { ...row };
  next.youtube_query = next.youtube_query || youtubeQuery(next);
  next.youtube_search_url = next.youtube_search_url || youtubeSearchUrl(next);
  return next;
});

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
  youtube_url: "",
  license_ok: "",
  local_audio_file: row.local_audio_file,
  notes: "Only fill youtube_url and set license_ok=yes when you own rights or have permission.",
}));

fs.writeFileSync(resourcesPath, `${JSON.stringify(resources, null, 2)}\n`, "utf8");
writeCsv("resources_full.csv", resources, resourceFields);
writeCsv("english_sss_full.csv", resources, resourceFields);
writeCsv("youtube_authorized_downloads.csv", downloadRows, downloadFields);

console.log(`resources enriched: ${resources.length}`);
console.log("wrote catalog/youtube_authorized_downloads.csv");
