const fs = require("fs");
const path = require("path");
const { execFile } = require("child_process");

const root = path.resolve(__dirname, "..");
const resourcesPath = path.join(root, "catalog/resources_full.json");
const cacheDir = path.join(root, "sources/youtube_search_cache");
const ytDlp = path.join(root, ".venv/bin/yt-dlp");

const OFFICIAL_SSS_CHANNEL_ID = "UCLsooMJoIpl_7ux2jvdPB-Q";

function argValue(name, fallback) {
  const index = process.argv.indexOf(name);
  return index >= 0 ? process.argv[index + 1] : fallback;
}

const limit = Number(argValue("--limit", "0"));
const offset = Number(argValue("--offset", "0"));
const concurrency = Math.max(1, Number(argValue("--concurrency", "3")));
const force = process.argv.includes("--force");
const onlyMissing = process.argv.includes("--only-missing");

function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true });
}

function csvEscape(value) {
  const text = String(value ?? "");
  return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

function stripForSearch(value) {
  return String(value || "")
    .replace(/[，。！？；、,.!?;:："'“”‘’（）()[\]【】《》<>]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function youtubeQuery(row) {
  if (row.lang === "en") return `Super Simple Songs ${row.title}`;
  const content = stripForSearch(row.content).slice(0, 26);
  if (row.collection === "蒙学经典") {
    return `${row.title.replace(/·\d+$/, "")} ${content} 儿童朗读`;
  }
  const suffix = row.collection === "宋词三百首精选" ? "宋词朗读" : "古诗朗读";
  return stripForSearch(`${row.title} ${row.author || ""} ${content} ${suffix}`);
}

function youtubeSearchUrl(row) {
  return `https://www.youtube.com/results?search_query=${encodeURIComponent(youtubeQuery(row))}`;
}

function normalize(value) {
  return String(value || "")
    .toLowerCase()
    .replace(/&/g, "and")
    .replace(/[\u2018\u2019']/g, "")
    .replace(/[^a-z0-9\u4e00-\u9fff]+/g, "");
}

function firstContentPhrase(row) {
  return normalize(String(row.content || "").slice(0, 18));
}

function videoUrlFromId(id) {
  return id ? `https://www.youtube.com/watch?v=${id}` : "";
}

async function fetchOfficialSssVideo(row) {
  if (row.lang !== "en" || !row.source_url) return null;
  const cachePath = path.join(cacheDir, `${row.id}_official_page.json`);
  if (!force && fs.existsSync(cachePath)) return JSON.parse(fs.readFileSync(cachePath, "utf8"));
  const response = await fetch(row.source_url, { headers: { "user-agent": "baby-song-youtube-resolver/1.0" } });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const html = await response.text();
  const embed = html.match(/youtube\.com\/embed\/([A-Za-z0-9_-]{8,})/);
  const watch = html.match(/youtube\.com\/watch\?v=([A-Za-z0-9_-]{8,})/);
  const id = embed?.[1] || watch?.[1] || "";
  const result = id
    ? {
        id,
        url: videoUrlFromId(id),
        title: row.title,
        channel: "Super Simple Songs - Kids Songs",
        channel_id: OFFICIAL_SSS_CHANNEL_ID,
        channel_url: `https://www.youtube.com/channel/${OFFICIAL_SSS_CHANNEL_ID}`,
        duration: "",
        view_count: "",
        match_status: "official_page_embed",
        entries: [],
      }
    : { id: "", entries: [], match_status: "not_found_on_official_page" };
  fs.writeFileSync(cachePath, `${JSON.stringify(result, null, 2)}\n`, "utf8");
  return result;
}

function runYtDlpSearch(query) {
  return new Promise((resolve, reject) => {
    execFile(
      ytDlp,
      ["--flat-playlist", "--dump-single-json", `ytsearch5:${query}`],
      { encoding: "utf8", maxBuffer: 20 * 1024 * 1024, timeout: 90_000 },
      (error, stdout, stderr) => {
        if (error) {
          error.message = `${error.message}\n${stderr || ""}`.trim();
          reject(error);
          return;
        }
        resolve(JSON.parse(stdout));
      },
    );
  });
}

async function searchYoutube(row) {
  const cachePath = path.join(cacheDir, `${row.id}.json`);
  if (!force && fs.existsSync(cachePath)) return JSON.parse(fs.readFileSync(cachePath, "utf8"));
  const payload = await runYtDlpSearch(youtubeQuery(row));
  fs.writeFileSync(cachePath, `${JSON.stringify(payload, null, 2)}\n`, "utf8");
  return payload;
}

function scoreCandidate(row, entry) {
  const title = normalize(entry.title);
  const channel = normalize(`${entry.channel || ""} ${entry.uploader || ""} ${entry.uploader_id || ""}`);
  const rowTitle = normalize(row.title.replace(/·\d+$/, ""));
  const content = firstContentPhrase(row);
  let score = 0;
  if (row.lang === "en") {
    if (entry.channel_id === OFFICIAL_SSS_CHANNEL_ID || /@supersimplesongs/i.test(entry.uploader_id || "")) score += 120;
    if (channel.includes("supersimplesongs")) score += 60;
    if (title.includes(rowTitle)) score += 50;
    if (title.includes("supersimplesongs")) score += 10;
    if (entry.duration && entry.duration <= 900) score += 5;
  } else {
    if (rowTitle && title.includes(rowTitle)) score += 40;
    if (row.author && title.includes(normalize(row.author))) score += 12;
    if (content && normalize(`${entry.title || ""} ${entry.description || ""}`).includes(content.slice(0, 8))) {
      score += 25;
    }
    if (/朗读|朗讀|兒童|儿童|古诗|古詩|宋词|宋詞|唐诗|唐詩/.test(entry.title || "")) score += 10;
    if (entry.duration && entry.duration <= 3600) score += 4;
  }
  score += Math.min(10, Math.log10((entry.view_count || 0) + 1));
  return score;
}

function chooseCandidate(row, entries) {
  const candidates = (entries || []).filter((entry) => entry?.url || entry?.id);
  if (!candidates.length) return null;
  return candidates
    .map((entry) => ({ entry, score: scoreCandidate(row, entry) }))
    .sort((a, b) => b.score - a.score)[0].entry;
}

function applySelected(row, selected, status) {
  row.youtube_video_id = selected.id || "";
  row.youtube_video_url = selected.url || videoUrlFromId(selected.id);
  row.youtube_video_title = selected.title || "";
  row.youtube_channel = selected.channel || selected.uploader || "";
  row.youtube_channel_url = selected.channel_url || selected.uploader_url || "";
  row.youtube_duration = selected.duration || "";
  row.youtube_view_count = selected.view_count || "";
  row.youtube_match_status = status;
  row.youtube_checked_at = new Date().toISOString();
}

function writeCsv(file, rows) {
  const fields = [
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
  const lines = [fields.join(",")];
  for (const row of rows) lines.push(fields.map((field) => csvEscape(row[field])).join(","));
  fs.writeFileSync(path.join(root, "catalog", file), `${lines.join("\n")}\n`, "utf8");
}

function save(resources) {
  fs.writeFileSync(resourcesPath, `${JSON.stringify(resources, null, 2)}\n`, "utf8");
  writeCsv("resources_full.csv", resources);
  writeCsv("english_sss_full.csv", resources.filter((row) => row.lang === "en"));
  writeCsv("chinese_classics_500.csv", resources.filter((row) => row.lang === "zh"));
}

async function resolveOne(row) {
  row.youtube_query = youtubeQuery(row);
  row.youtube_search_url = youtubeSearchUrl(row);
  if (!force && onlyMissing && row.youtube_video_url) return "skipped";

  if (row.lang === "en") {
    try {
      const official = await fetchOfficialSssVideo(row);
      if (official?.id) {
        applySelected(row, official, official.match_status || "official_page_embed");
        return "official";
      }
    } catch (error) {
      row.youtube_match_status = `official_page_error: ${String(error.message).slice(0, 120)}`;
    }
  }

  const search = await searchYoutube(row);
  const selected = chooseCandidate(row, search.entries || []);
  if (!selected) {
    row.youtube_match_status = "not_found";
    row.youtube_checked_at = new Date().toISOString();
    return "not_found";
  }
  const official = row.lang === "en" && selected.channel_id === OFFICIAL_SSS_CHANNEL_ID;
  applySelected(row, selected, official ? "official_youtube_search" : "candidate_unverified");
  return "search";
}

async function main() {
  ensureDir(cacheDir);
  if (!fs.existsSync(ytDlp)) {
    throw new Error(`yt-dlp not found at ${ytDlp}. Install with .venv/bin/python -m pip install -U yt-dlp`);
  }
  const resources = JSON.parse(fs.readFileSync(resourcesPath, "utf8"));
  const sliceEnd = limit > 0 ? offset + limit : resources.length;
  const targets = resources.slice(offset, sliceEnd);
  let index = 0;
  let done = 0;
  let failures = 0;

  async function worker() {
    while (index < targets.length) {
      const row = targets[index];
      index += 1;
      try {
        const result = await resolveOne(row);
        done += 1;
        console.log(`${done}/${targets.length} ${row.id} ${result} ${row.youtube_video_url || ""}`);
      } catch (error) {
        failures += 1;
        row.youtube_match_status = `error: ${String(error.message).slice(0, 160)}`;
        row.youtube_checked_at = new Date().toISOString();
        console.error(`${done + failures}/${targets.length} ${row.id} ERROR ${error.message}`);
      }
      if ((done + failures) % 10 === 0) save(resources);
    }
  }

  await Promise.all(Array.from({ length: concurrency }, worker));
  save(resources);
  console.log(`resolved: ${done}`);
  console.log(`failures: ${failures}`);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
