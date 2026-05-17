const fs = require("fs");
const path = require("path");

const root = path.resolve(__dirname, "..");

const paths = {
  catalog: path.join(root, "catalog"),
  raw: path.join(root, "sources/raw"),
  coversEn: path.join(root, "covers/english_sss_original"),
  coversZh: path.join(root, "covers/chinese_classics_original"),
  audioEn: path.join(root, "audio/english_sss"),
  audioZh: path.join(root, "audio/chinese_classics"),
};

const urls = {
  sssList: "https://supersimple.com/super-simple-songs/",
  sssAjax: "https://supersimple.com/wp-content/themes/supersimple-wp-theme-main/library/ajax/all-posts-filter.php",
  tang300: "https://raw.githubusercontent.com/chinese-poetry/chinese-poetry/master/全唐诗/唐诗三百首.json",
  songci300: "https://raw.githubusercontent.com/chinese-poetry/chinese-poetry/master/宋词/宋词三百首.json",
  sanzijing: "https://raw.githubusercontent.com/chinese-poetry/chinese-poetry/master/蒙学/sanzijing-new.json",
  dizigui: "https://raw.githubusercontent.com/chinese-poetry/chinese-poetry/master/蒙学/dizigui.json",
  qianziwen: "https://raw.githubusercontent.com/chinese-poetry/chinese-poetry/master/蒙学/qianziwen.json",
  chinesePoetryRepo: "https://github.com/chinese-poetry/chinese-poetry",
  tangWikisource: "https://zh.wikisource.org/zh-hans/唐詩三百首",
  songciWikisource: "https://zh.wikisource.org/zh-hans/宋詞三百首",
  sssApple: "https://music.apple.com/us/artist/super-simple-songs/1220065281",
  sssAmazon: "https://music.amazon.com/artists/B06XWJ2YYZ/super-simple-songs",
  sssSpotify: "https://open.spotify.com/artist/7CdGfkCRgPhElnqy3HPJ4a",
  sssDeezer: "https://www.deezer.com/us/artist/12206372",
  sssApp: "https://supersimple.com/app/",
  tangAudioApp: "https://apps.apple.com/us/app/唐诗三百首完整典藏注音解析版hd/id702178897",
  songciApplePodcast:
    "https://podcasts.apple.com/cn/podcast/宋词三百首原文朗读-人大国学教授译文赏析/id1829909228?l=en-GB",
  songciHimalaya: "https://www.himalaya.com/courses/3589196",
  mengxueSoundBook:
    "https://hantastickids.com/products/chinese-classic-principles-for-children-sound-book",
  mengxuePlayLexue:
    "https://playlexue.com/product/san-zi-jing-di-zi-gui-sound-book-%E4%B8%89%E5%AD%97%E7%BB%8F-%E5%BC%9F%E5%AD%90%E8%A7%84-%E6%9C%89%E5%A3%B0%E4%B9%A6",
};

function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true });
}

function cleanDir(dir) {
  fs.rmSync(dir, { recursive: true, force: true });
  ensureDir(dir);
}

function decodeHtml(value) {
  return String(value ?? "")
    .replace(/&#8217;/g, "’")
    .replace(/&#8211;/g, "–")
    .replace(/&#038;/g, "&")
    .replace(/&amp;/g, "&")
    .replace(/&#039;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&nbsp;/g, " ")
    .replace(/<[^>]+>/g, "")
    .trim();
}

function escapeHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function csvEscape(value) {
  const text = String(value ?? "");
  return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

function youtubeQuery(row) {
  if (row.lang === "en") return `Super Simple Songs ${row.title}`;
  const suffix = row.collection === "宋词三百首精选" ? "宋词 朗读" : "朗读 儿童";
  return `${row.title} ${suffix}`;
}

function youtubeSearchUrl(row) {
  return `https://www.youtube.com/results?search_query=${encodeURIComponent(youtubeQuery(row))}`;
}

function slugify(input) {
  return (
    String(input)
      .normalize("NFKD")
      .replace(/[\u0300-\u036f]/g, "")
      .replace(/[^a-zA-Z0-9\u4e00-\u9fff]+/g, "_")
      .replace(/^_+|_+$/g, "")
      .slice(0, 72) || "item"
  );
}

async function fetchText(url, options = {}) {
  const response = await fetch(url, {
    ...options,
    headers: {
      "user-agent": "baby-song-resource-index/1.0",
      ...(options.headers || {}),
    },
  });
  if (!response.ok) {
    throw new Error(`HTTP ${response.status} for ${url}`);
  }
  return response.text();
}

async function fetchJson(url) {
  return JSON.parse(await fetchText(url));
}

async function collectSss() {
  const pages = [];
  const first = await fetchText(urls.sssList);
  pages.push(first);
  fs.writeFileSync(path.join(paths.raw, "sss_page_01.html"), first);

  let maxPosts = 520;
  for (let page = 2; page <= Math.ceil(maxPosts / 40) + 1; page += 1) {
    const body = new URLSearchParams({
      titleSearch: "",
      sort: "newold",
      topicId: "all",
      playlistId: "all",
      pageNum: String(page),
    });
    const html = await fetchText(urls.sssAjax, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded; charset=UTF-8" },
      body,
    });
    fs.writeFileSync(path.join(paths.raw, `sss_page_${String(page).padStart(2, "0")}.html`), html);
    pages.push(html);
    const meta = html.match(/!RESULTMETA:(.*?)!ENDRESULTMETA/);
    if (meta) {
      try {
        maxPosts = JSON.parse(meta[1]).maxposts || maxPosts;
      } catch {}
    }
    if (parseSssPages(pages).length >= maxPosts) break;
  }

  return parseSssPages(pages).map((item, index) => {
    const id = `EN${String(index + 1).padStart(3, "0")}`;
    const localAudio = `audio/english_sss/${id}__${slugify(item.title)}.mp3`;
    const localCover = `covers/english_sss_original/${id}__${slugify(item.title)}.svg`;
    const localAudioPath = path.join(root, localAudio);
    const row = {
      id,
      lang: "en",
      collection: "Super Simple Songs",
      title: item.title,
      author: "Super Simple Songs",
      content: englishContent(item.title, item.categories),
      categories: item.categories,
      source_url: item.official_song_page,
      image_url: item.official_cover_url,
      local_cover_file: localCover,
      local_audio_file: localAudio,
      local_audio_exists: fs.existsSync(localAudioPath),
      audio_status: fs.existsSync(localAudioPath) ? "local" : "needs_purchase_or_own_file",
      audio_resource_url: urls.sssApple,
      audio_resource_label: "Apple Music / Amazon Music / Spotify / Super Simple App",
      extra_links: [urls.sssApple, urls.sssAmazon, urls.sssSpotify, urls.sssDeezer, urls.sssApp].join(" | "),
      copyright_note: "SSS 音频和官方封面受版权保护；本地未下载。请使用官方流媒体、购买或自有音源。",
    };
    row.youtube_query = youtubeQuery(row);
    row.youtube_search_url = youtubeSearchUrl(row);
    return row;
  });
}

function parseSssPages(pages) {
  const rows = [];
  const seen = new Set();
  const itemRe =
    /<li class="([^"]*)">\s*<a href="([^"]+)" class="thumbLinkAllsongs">[\s\S]*?<img[^>]+src="([^"]+)"[\s\S]*?<span class="episodeTitle">([\s\S]*?)<\/span>/g;
  for (const html of pages) {
    let match;
    while ((match = itemRe.exec(html))) {
      const title = decodeHtml(match[4]);
      const official_song_page = match[2];
      const key = `${title}|${official_song_page}`;
      if (seen.has(key)) continue;
      seen.add(key);
      rows.push({
        title,
        official_song_page,
        official_cover_url: match[3],
        categories: match[1].trim().replace(/\s+/g, ";"),
      });
    }
  }
  return rows;
}

function englishContent(title, categories) {
  const text = `${title} ${categories}`.toLowerCase();
  const tags = [];
  if (text.includes("abc") || text.includes("alphabet") || text.includes("phonics")) tags.push("letters");
  if (text.includes("count") || /\b(one|two|three|five|ten|twenty|20)\b/.test(text)) tags.push("numbers");
  if (text.includes("animal") || /cat|dog|duck|fish|shark|cow|farm|bird/.test(text)) tags.push("animals");
  if (text.includes("weather") || /rain|sunny|snow/.test(text)) tags.push("weather");
  if (/dance|move|stomp|clap|jump/.test(text)) tags.push("movement");
  if (/family|love|heart/.test(text)) tags.push("family/emotions");
  if (/christmas|halloween|valentine/.test(text)) tags.push("holiday");
  return `Official SSS resource for toddler English exposure${tags.length ? `: ${tags.join(", ")}` : ""}.`;
}

async function collectChinese() {
  const [tang300, songci300, sanzijing, dizigui, qianziwen] = await Promise.all([
    fetchJson(urls.tang300),
    fetchJson(urls.songci300),
    fetchJson(urls.sanzijing),
    fetchJson(urls.dizigui),
    fetchJson(urls.qianziwen),
  ]);
  fs.writeFileSync(path.join(paths.raw, "tang300.json"), JSON.stringify(tang300, null, 2));
  fs.writeFileSync(path.join(paths.raw, "songci300.json"), JSON.stringify(songci300, null, 2));
  fs.writeFileSync(path.join(paths.raw, "sanzijing.json"), JSON.stringify(sanzijing, null, 2));
  fs.writeFileSync(path.join(paths.raw, "dizigui.json"), JSON.stringify(dizigui, null, 2));
  fs.writeFileSync(path.join(paths.raw, "qianziwen.json"), JSON.stringify(qianziwen, null, 2));

  const rows = [];
  const mengxue = [
    ...splitMengxue(sanzijing, "三字经", urls.mengxueSoundBook, 12),
    ...splitMengxue(dizigui, "弟子规", urls.mengxueSoundBook, 12),
    ...splitMengxue(qianziwen, "千字文", urls.mengxuePlayLexue, 10),
  ];
  for (const item of mengxue) rows.push(item);
  for (const item of tang300) {
    rows.push({
      collection: "唐诗三百首",
      title: item.title,
      author: item.author || "",
      content: (item.paragraphs || []).join(""),
      categories: ["唐诗三百首", ...(item.tags || [])].join(";"),
      source_url: urls.tangWikisource,
      audio_resource_url: urls.tangAudioApp,
      audio_resource_label: "App Store 唐诗三百首名家有声朗读",
      extra_links: `${urls.chinesePoetryRepo} | ${urls.tangAudioApp}`,
    });
  }
  for (const item of songci300.slice(0, 100)) {
    rows.push({
      collection: "宋词三百首精选",
      title: item.rhythmic || item.title || "宋词",
      author: item.author || "",
      content: (item.paragraphs || []).join(""),
      categories: ["宋词三百首", ...(item.tags || [])].join(";"),
      source_url: urls.songciWikisource,
      audio_resource_url: urls.songciApplePodcast,
      audio_resource_label: "Apple Podcasts / Himalaya 宋词三百首有声资源",
      extra_links: `${urls.chinesePoetryRepo} | ${urls.songciApplePodcast} | ${urls.songciHimalaya}`,
    });
  }

  return rows.slice(0, 500).map((item, index) => {
    const id = `ZH${String(index + 1).padStart(3, "0")}`;
    const localAudio = `audio/chinese_classics/${id}__${slugify(item.title)}.mp3`;
    const localCover = `covers/chinese_classics_original/${id}__${slugify(item.title)}.svg`;
    const localAudioPath = path.join(root, localAudio);
    const row = {
      id,
      lang: "zh",
      collection: item.collection,
      title: item.title,
      author: item.author || "",
      content: item.content,
      categories: item.categories || item.collection,
      source_url: item.source_url,
      image_url: localCover,
      local_cover_file: localCover,
      local_audio_file: localAudio,
      local_audio_exists: fs.existsSync(localAudioPath),
      audio_status: fs.existsSync(localAudioPath) ? "local" : "needs_purchase_or_own_file",
      audio_resource_url: item.audio_resource_url,
      audio_resource_label: item.audio_resource_label,
      extra_links: item.extra_links,
      copyright_note: "文本来自公版/开源经典库；本地未生成系统语音。精品朗读请通过官方有声资源获取。",
    };
    row.youtube_query = youtubeQuery(row);
    row.youtube_search_url = youtubeSearchUrl(row);
    return row;
  });
}

function splitMengxue(book, name, audioUrl, count) {
  let paragraphs = Array.isArray(book.paragraphs) ? book.paragraphs : [];
  if (!paragraphs.length && Array.isArray(book.content)) {
    paragraphs = book.content.flatMap((chapter) =>
      Array.isArray(chapter.paragraphs) ? chapter.paragraphs : [],
    );
  }
  return paragraphs.slice(0, count).map((paragraph, index) => ({
    collection: "蒙学经典",
    title: `${name}·${String(index + 1).padStart(2, "0")}`,
    author: book.author || "",
    content: paragraph,
    categories: `${name};蒙学;启蒙`,
    source_url: urls.chinesePoetryRepo,
    audio_resource_url: audioUrl,
    audio_resource_label: `${name}有声书/点读书官方购买入口`,
    extra_links: `${urls.chinesePoetryRepo} | ${audioUrl}`,
  }));
}

function palette(index) {
  const colors = [
    ["#f8c65c", "#244b5a", "#fff9ed"],
    ["#88c7b6", "#50394c", "#fbfff7"],
    ["#f29f8f", "#2f4f4f", "#fff8f4"],
    ["#a8c7e6", "#593f62", "#f8fbff"],
    ["#d8c77b", "#394867", "#fffdf2"],
    ["#c6a4d4", "#345c5a", "#fff8ff"],
  ];
  return colors[index % colors.length];
}

function wrapText(text, maxChars, maxLines) {
  const clean = String(text ?? "").replace(/\s+/g, " ").trim();
  const lines = [];
  let line = "";
  for (const char of clean) {
    if (line.length >= maxChars && /[，。！？；、,.!?;\s]/.test(char)) {
      lines.push(line.trim());
      line = "";
    } else if (line.length >= maxChars) {
      lines.push(line.trim());
      line = "";
    }
    line += char;
    if (lines.length >= maxLines) break;
  }
  if (line && lines.length < maxLines) lines.push(line.trim());
  return lines;
}

function makeCover(row, index) {
  const [accent, dark, paper] = palette(index);
  const isZh = row.lang === "zh";
  const mark = isZh ? row.title.slice(0, 2) : iconFor(row.title, row.categories);
  const titleLines = wrapText(row.title, isZh ? 10 : 16, 2);
  const bodyLines = wrapText(row.content, isZh ? 18 : 22, 4);
  const font = isZh ? "PingFang SC, STSong, Songti SC, serif" : "Avenir Next, Arial, sans-serif";
  const titleSvg = titleLines
    .map((line, i) => `<text x="600" y="${590 + i * 78}" text-anchor="middle" class="title">${escapeHtml(line)}</text>`)
    .join("\n");
  const bodySvg = bodyLines
    .map((line, i) => `<text x="600" y="${780 + i * 48}" text-anchor="middle" class="body">${escapeHtml(line)}</text>`)
    .join("\n");
  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="1200" viewBox="0 0 1200 1200">
  <style>
    .id { font: 750 34px Avenir Next, Arial, sans-serif; fill: ${paper}; letter-spacing: 0; }
    .mark { font: 850 ${isZh ? 210 : 170}px ${font}; fill: ${dark}; }
    .title { font: 760 ${isZh ? 70 : 60}px ${font}; fill: ${dark}; }
    .meta { font: 500 34px ${font}; fill: ${dark}; opacity: .74; }
    .body { font: 420 32px ${font}; fill: ${dark}; opacity: .86; }
  </style>
  <rect width="1200" height="1200" rx="72" fill="${paper}"/>
  <rect x="62" y="62" width="1076" height="1076" rx="48" fill="none" stroke="${accent}" stroke-width="30"/>
  <circle cx="600" cy="315" r="190" fill="${accent}"/>
  <text x="600" y="${isZh ? 382 : 370}" text-anchor="middle" class="mark">${escapeHtml(mark)}</text>
  ${titleSvg}
  <text x="600" y="725" text-anchor="middle" class="meta">${escapeHtml(row.author || row.collection)}</text>
  ${bodySvg}
  <rect x="82" y="82" width="168" height="64" rx="22" fill="${dark}"/>
  <text x="166" y="126" text-anchor="middle" class="id">${escapeHtml(row.id)}</text>
</svg>
`;
}

function iconFor(title, categories) {
  const text = `${title} ${categories}`.toLowerCase();
  if (/abc|alphabet|phonics/.test(text)) return "ABC";
  if (/duck|cat|dog|fish|shark|cow|farm|bird|animal/.test(text)) return "PET";
  if (/car|truck|train|bus/.test(text)) return "GO";
  if (/rain|weather|sunny|snow/.test(text)) return "SKY";
  if (/dance|move|stomp|clap|jump/.test(text)) return "MOVE";
  if (/love|family|heart/.test(text)) return "LOVE";
  if (/christmas|halloween|valentine/.test(text)) return "JOY";
  return "SONG";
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
  const lines = [fields.join(",")];
  for (const row of rows) {
    lines.push(fields.map((field) => csvEscape(row[field])).join(","));
  }
  fs.writeFileSync(path.join(paths.catalog, file), `${lines.join("\n")}\n`, "utf8");
}

function writeReadmes() {
  fs.writeFileSync(
    path.join(paths.audioEn, "README.md"),
    `# English SSS audio\n\n本目录用于放置你已合法购买、授权或自行拥有的 SSS 音频。\n\n索引页会按 \`catalog/english_sss_full.csv\` 里的 \`local_audio_file\` 查找本地文件；文件存在时会直接显示播放器。\n`,
    "utf8",
  );
}

function makeIndex(resources) {
  const data = JSON.stringify(resources);
  const html = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Super Simple Songs Resource Index</title>
<style>
  :root { --ink:#263238; --muted:#607d8b; --line:#d8dee3; --paper:#fffdf7; --panel:#f6f8fb; --accent:#2f6f73; }
  * { box-sizing: border-box; }
  body { margin:0; font-family:-apple-system,BlinkMacSystemFont,"PingFang SC","Segoe UI",Arial,sans-serif; color:var(--ink); background:var(--paper); }
  header { position: sticky; top: 0; z-index: 2; background: rgba(255,253,247,.96); border-bottom:1px solid var(--line); padding:16px 20px 14px; }
  h1 { margin:0 0 10px; font-size:22px; }
  .summary { display:flex; flex-wrap:wrap; gap:8px; margin-bottom:12px; }
  .pill { border:1px solid var(--line); border-radius:999px; padding:6px 10px; background:white; font-size:13px; }
  .controls { display:grid; grid-template-columns: minmax(220px, 1fr) 170px 140px; gap:10px; }
  input, select { height:38px; border:1px solid var(--line); border-radius:8px; padding:0 10px; font:inherit; background:white; color:var(--ink); }
  button { height:34px; border:1px solid var(--line); border-radius:8px; padding:0 10px; font:inherit; background:white; color:var(--ink); cursor:pointer; }
  button:disabled { opacity:.45; cursor:default; }
  main { padding:20px; }
  .listPane { min-width:0; }
  .previewOverlay { position:fixed; inset:0; z-index:10; display:grid; pointer-events:none; visibility:hidden; }
  .previewOverlay.open { pointer-events:auto; visibility:visible; }
  .previewScrim { position:absolute; inset:0; width:100%; height:100%; border:0; border-radius:0; background:rgba(16,27,31,.42); opacity:0; transition:opacity .22s ease; cursor:pointer; }
  .previewOverlay.open .previewScrim { opacity:1; }
  .previewDrawer { position:relative; justify-self:end; width:min(1180px, 94vw); height:calc(100vh - 28px); margin:14px; display:grid; grid-template-rows:auto 1fr; border:1px solid rgba(255,255,255,.72); border-radius:12px; overflow:hidden; background:white; box-shadow:0 22px 80px rgba(16,27,31,.34); transform:translateX(calc(100% + 24px)); transition:transform .26s cubic-bezier(.2,.8,.2,1); }
  .previewOverlay.open .previewDrawer { transform:translateX(0); }
  .previewHead { display:grid; gap:10px; padding:12px 14px; border-bottom:1px solid var(--line); background:rgba(255,255,255,.96); }
  .previewTitle { display:flex; align-items:flex-start; justify-content:space-between; gap:12px; }
  .previewTitle strong { font-size:16px; line-height:1.25; }
  .previewTitle span { flex:0 0 auto; color:var(--muted); font-size:12px; font-weight:700; }
  .previewTabs { display:flex; flex-wrap:wrap; gap:8px; align-items:center; }
  .closePreview { margin-left:auto; border-color:#263238; background:#263238; color:#fffdf7; }
  .previewFrame { width:100%; height:100%; border:0; background:#f4efe0; }
  .pager { display:flex; align-items:center; justify-content:space-between; gap:10px; margin-top:12px; flex-wrap:wrap; }
  .pager.bottom { margin:18px 0 0; }
  .pageInfo { color:var(--muted); font-size:13px; }
  .pageControls { display:flex; align-items:center; gap:6px; flex-wrap:wrap; }
  .grid { display:grid; grid-template-columns: repeat(auto-fill, minmax(250px, 1fr)); gap:14px; }
  article { background:white; border:1px solid var(--line); border-radius:8px; overflow:hidden; display:flex; flex-direction:column; min-height:100%; }
  article.active { outline:3px solid rgba(47,111,115,.22); border-color:rgba(47,111,115,.5); }
  .cover { width:100%; aspect-ratio:1/1; background:#eef3f5; object-fit:cover; border-bottom:1px solid var(--line); }
  .body { padding:12px; display:flex; flex-direction:column; gap:8px; flex:1; }
  h2 { margin:0; font-size:18px; line-height:1.25; }
  .meta { color:var(--muted); font-size:12px; line-height:1.4; }
  .content { font-size:13px; line-height:1.5; max-height:5.9em; overflow:auto; padding-right:3px; }
  audio { width:100%; height:34px; }
  .actions { display:flex; flex-wrap:wrap; gap:8px; margin-top:auto; }
  a.button, button.button, .status { display:inline-flex; align-items:center; min-height:32px; height:auto; border-radius:8px; padding:6px 9px; text-decoration:none; font-size:12px; border:1px solid var(--line); background:var(--panel); color:var(--ink); }
  a.button.primary, button.button.primary { background:var(--accent); color:white; border-color:var(--accent); }
  button.button.active { background:rgba(47,111,115,.12); border-color:rgba(47,111,115,.45); color:var(--accent); font-weight:760; }
  .status { color:var(--muted); }
  .empty { padding:40px; text-align:center; color:var(--muted); }
  @media (max-width: 1040px) { .previewDrawer { width:calc(100vw - 16px); height:calc(100vh - 16px); margin:8px; } }
  @media (max-width: 720px) { .controls { grid-template-columns: 1fr; } main { padding:12px; } .pager { align-items:flex-start; } }
  @media print {
    header { position: static; }
    .controls, .actions, audio, .pager, .previewOverlay { display:none; }
    main { display:block; padding:0; }
    .grid { grid-template-columns: repeat(3, 1fr); }
    article { break-inside: avoid; }
  }
</style>
</head>
<body>
<header>
  <h1>Super Simple Songs Resource Index</h1>
  <div class="summary" id="summary"></div>
  <div class="controls">
    <input id="q" type="search" placeholder="搜索标题、作者、内容、分类">
    <select id="audio">
      <option value="all">全部音频状态</option>
      <option value="local">本地可播放</option>
      <option value="missing">需下载/购买</option>
    </select>
    <select id="pageSize">
      <option value="24" selected>每页 24</option>
      <option value="48">每页 48</option>
      <option value="96">每页 96</option>
      <option value="200">每页 200</option>
    </select>
  </div>
  <div class="pager" data-pager></div>
</header>
<main>
  <section class="listPane" aria-label="资源列表">
    <section class="grid" id="grid"></section>
    <div class="pager bottom" data-pager></div>
  </section>
  <div class="previewOverlay" id="previewOverlay" aria-hidden="true">
    <button class="previewScrim" type="button" id="previewScrim" aria-label="关闭预览"></button>
    <aside class="previewDrawer" role="dialog" aria-modal="true" aria-labelledby="previewTitle" aria-label="整页资料预览">
    <div class="previewHead">
      <div class="previewTitle">
        <strong id="previewTitle">选择一首歌曲预览</strong>
        <span id="previewMeta"></span>
      </div>
      <div class="previewTabs">
        <button class="button active" type="button" id="previewHtml" disabled>整页预览</button>
        <button class="button" type="button" id="previewPdf" disabled>PDF 预览</button>
        <button class="button closePreview" type="button" id="previewClose">关闭</button>
      </div>
    </div>
    <iframe class="previewFrame" id="previewFrame" title="整页资料预览" src="about:blank"></iframe>
    </aside>
  </div>
</main>
<script>
const resources = ${data};
const q = document.getElementById("q");
const audio = document.getElementById("audio");
const pageSize = document.getElementById("pageSize");
const grid = document.getElementById("grid");
const summary = document.getElementById("summary");
const pagers = Array.from(document.querySelectorAll("[data-pager]"));
const previewFrame = document.getElementById("previewFrame");
const previewTitle = document.getElementById("previewTitle");
const previewMeta = document.getElementById("previewMeta");
const previewHtml = document.getElementById("previewHtml");
const previewPdf = document.getElementById("previewPdf");
const previewOverlay = document.getElementById("previewOverlay");
const previewClose = document.getElementById("previewClose");
const previewScrim = document.getElementById("previewScrim");
let currentPage = 1;
let currentPreview = { id: "", mode: "page" };

function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, ch => ({ "&":"&amp;", "<":"&lt;", ">":"&gt;", '"':"&quot;", "'":"&#39;" }[ch]));
}

function slugify(value) {
  return String(value ?? "")
    .normalize("NFKD")
    .replace(/[\\u0300-\\u036f]/g, "")
    .replace(/[^a-zA-Z0-9\\u4e00-\\u9fff]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 72) || "item";
}

function getFilteredRows() {
  const term = q.value.trim().toLowerCase();
  return resources.filter(row => {
    if (audio.value === "local" && !row.local_audio_exists) return false;
    if (audio.value === "missing" && row.local_audio_exists) return false;
    if (!term) return true;
    return [row.id,row.title,row.author,row.collection,row.content,row.categories].join(" ").toLowerCase().includes(term);
  });
}

function getPageSize() {
  return Number(pageSize.value) || 24;
}

function getTotalPages(rows) {
  return Math.max(1, Math.ceil(rows.length / getPageSize()));
}

function songLinks(row) {
  const songPageBase = row && row.lang === "en" ? row.id + "__" + slugify(row.title) : "";
  return {
    page: songPageBase ? "song_pages/pages/" + songPageBase + ".html" : "",
    pdf: songPageBase ? "song_pages/pdfs/" + songPageBase + ".pdf" : "",
  };
}

function clearPreview(message) {
  currentPreview = { id: "", mode: "page" };
  previewTitle.textContent = message || "选择一首歌曲预览";
  previewMeta.textContent = "";
  previewFrame.src = "about:blank";
  previewHtml.disabled = true;
  previewPdf.disabled = true;
  previewOverlay.classList.remove("open");
  previewOverlay.setAttribute("aria-hidden", "true");
  previewHtml.classList.add("active");
  previewPdf.classList.remove("active");
  document.querySelectorAll("article[data-id]").forEach(card => card.classList.remove("active"));
}

function closePreview() {
  currentPreview = { id: "", mode: "page" };
  previewTitle.textContent = "选择一首歌曲预览";
  previewMeta.textContent = "";
  previewOverlay.classList.remove("open");
  previewOverlay.setAttribute("aria-hidden", "true");
  previewFrame.src = "about:blank";
  previewHtml.disabled = true;
  previewPdf.disabled = true;
  previewHtml.classList.add("active");
  previewPdf.classList.remove("active");
  document.querySelectorAll("article[data-id]").forEach(card => card.classList.remove("active"));
}

function syncPreviewChrome() {
  previewHtml.classList.toggle("active", currentPreview.mode === "page");
  previewPdf.classList.toggle("active", currentPreview.mode === "pdf");
  document.querySelectorAll("article[data-id]").forEach(card => {
    card.classList.toggle("active", card.dataset.id === currentPreview.id);
  });
}

function setPreview(row, mode = "page") {
  const links = songLinks(row);
  if (!row || !links.page) {
    clearPreview("当前资源没有整页预览");
    return;
  }
  const nextMode = mode === "pdf" && links.pdf ? "pdf" : "page";
  currentPreview = { id: row.id, mode: nextMode };
  previewTitle.textContent = row.id + " · " + row.title;
  previewMeta.textContent = (row.point_code || "") + (row.point_sticker_number ? " / 贴纸 " + row.point_sticker_number : "");
  previewFrame.src = nextMode === "pdf" ? links.pdf : links.page;
  previewHtml.disabled = false;
  previewPdf.disabled = !links.pdf;
  previewOverlay.classList.add("open");
  previewOverlay.setAttribute("aria-hidden", "false");
  syncPreviewChrome();
}

function renderSummary(rows, pageRows) {
  const local = resources.filter(r => r.local_audio_exists).length;
  const point = resources.filter(r => r.point_code && r.point_audio_file).length;
  summary.innerHTML = [
    ["SSS 资源", resources.length],
    ["本地可播放", local],
    ["点读映射", point],
    ["当前匹配", rows.length],
    ["本页显示", pageRows.length],
  ].map(([k,v]) => '<span class="pill">' + k + ': <strong>' + v + '</strong></span>').join("");
}

function renderPager(rows) {
  const totalPages = getTotalPages(rows);
  const size = getPageSize();
  const start = rows.length ? (currentPage - 1) * size + 1 : 0;
  const end = Math.min(currentPage * size, rows.length);
  const html = '<div class="pageInfo">第 <strong>' + currentPage + '</strong> / ' + totalPages + ' 页，显示 ' + start + '-' + end + ' / ' + rows.length + '</div>' +
    '<div class="pageControls">' +
    '<button data-action="first" ' + (currentPage <= 1 ? 'disabled' : '') + '>首页</button>' +
    '<button data-action="prev" ' + (currentPage <= 1 ? 'disabled' : '') + '>上一页</button>' +
    '<button data-action="next" ' + (currentPage >= totalPages ? 'disabled' : '') + '>下一页</button>' +
    '<button data-action="last" ' + (currentPage >= totalPages ? 'disabled' : '') + '>末页</button>' +
    '</div>';
  pagers.forEach(pager => { pager.innerHTML = html; });
}

function render() {
  const rows = getFilteredRows();
  const totalPages = getTotalPages(rows);
  if (currentPage > totalPages) currentPage = totalPages;
  const size = getPageSize();
  const pageRows = rows.slice((currentPage - 1) * size, currentPage * size);
  renderSummary(rows, pageRows);
  renderPager(rows);
  if (!rows.length) {
    grid.innerHTML = '<div class="empty">没有匹配资源</div>';
    clearPreview("没有匹配资源");
    return;
  }
  grid.innerHTML = pageRows.map(row => {
    const fallback = row.local_cover_file || "";
    const image = row.point_print_cover_file || row.point_cover_file || row.image_url || fallback;
    const playableAudio = row.point_audio_file || row.local_audio_file;
    const links = songLinks(row);
    const player = row.local_audio_exists
      ? '<audio controls preload="none" src="' + escapeHtml(playableAudio) + '"></audio>'
      : '<span class="status">未放入本地音频</span>';
    const pointInfo = row.point_code
      ? '<span class="status">点读贴 ' + escapeHtml(row.point_code) + ' / 贴纸 ' + escapeHtml(row.point_sticker_number || '') + '</span>'
      : '';
    return '<article data-id="' + escapeHtml(row.id) + '">' +
      '<img class="cover" src="' + escapeHtml(image) + '" onerror="this.onerror=null;this.src=\\'' + escapeHtml(fallback) + '\\';" alt="' + escapeHtml(row.title) + '">' +
      '<div class="body">' +
      '<h2>' + escapeHtml(row.id) + ' · ' + escapeHtml(row.title) + '</h2>' +
      '<div class="meta">' + escapeHtml(row.collection) + (row.author ? ' · ' + escapeHtml(row.author) : '') + '<br>' + escapeHtml(row.categories) + '</div>' +
      '<div class="content">' + escapeHtml(row.content) + '</div>' +
      pointInfo +
      player +
      '<div class="actions">' +
      (row.point_audio_file ? '<a class="button" target="_blank" href="' + escapeHtml(row.point_audio_file) + '">点读音频</a>' : '') +
      (links.page ? '<button class="button" type="button" data-preview-id="' + escapeHtml(row.id) + '" data-preview-mode="page">整页预览</button>' : '') +
      (links.pdf ? '<button class="button" type="button" data-preview-id="' + escapeHtml(row.id) + '" data-preview-mode="pdf">整页 PDF</button>' : '') +
      '<a class="button primary" target="_blank" href="' + escapeHtml(row.audio_resource_url) + '">获取/购买音源</a>' +
      (row.youtube_video_url
        ? '<a class="button" target="_blank" href="' + escapeHtml(row.youtube_video_url) + '">YouTube 视频</a>'
        : '<a class="button" target="_blank" href="' + escapeHtml(row.youtube_search_url) + '">YouTube 搜索</a>') +
      '<a class="button" target="_blank" href="' + escapeHtml(row.source_url) + '">文本/官方页</a>' +
      (row.extra_links ? '<a class="button" target="_blank" href="' + escapeHtml(row.extra_links.split(" | ")[0]) + '">更多来源</a>' : '') +
      '</div>' +
      '</div>' +
      '</article>';
  }).join("");
  syncPreviewChrome();
}

function resetAndRender() {
  currentPage = 1;
  render();
}

document.addEventListener("click", event => {
  const previewButton = event.target.closest("[data-preview-id]");
  if (previewButton) {
    const row = resources.find(item => item.id === previewButton.dataset.previewId);
    setPreview(row, previewButton.dataset.previewMode);
    return;
  }

  const button = event.target.closest("[data-action]");
  if (!button || button.disabled) return;
  const totalPages = getTotalPages(getFilteredRows());
  if (button.dataset.action === "first") currentPage = 1;
  if (button.dataset.action === "prev") currentPage = Math.max(1, currentPage - 1);
  if (button.dataset.action === "next") currentPage = Math.min(totalPages, currentPage + 1);
  if (button.dataset.action === "last") currentPage = totalPages;
  render();
  window.scrollTo({ top: 0, behavior: "smooth" });
});

q.addEventListener("input", resetAndRender);
audio.addEventListener("change", resetAndRender);
pageSize.addEventListener("change", resetAndRender);
previewHtml.addEventListener("click", () => {
  const row = resources.find(item => item.id === currentPreview.id);
  setPreview(row, "page");
});
previewPdf.addEventListener("click", () => {
  const row = resources.find(item => item.id === currentPreview.id);
  setPreview(row, "pdf");
});
previewClose.addEventListener("click", closePreview);
previewScrim.addEventListener("click", closePreview);
document.addEventListener("keydown", event => {
  if (event.key === "Escape" && previewOverlay.classList.contains("open")) closePreview();
});
render();
</script>
</body>
</html>
`;
  fs.writeFileSync(path.join(root, "index.html"), html, "utf8");
}

async function main() {
  if (process.argv.includes("--index-only")) {
    const resources = JSON.parse(fs.readFileSync(path.join(paths.catalog, "resources_full.json"), "utf8"));
    makeIndex(resources);
    console.log(`index resources: ${resources.length}`);
    return;
  }

  for (const dir of Object.values(paths)) ensureDir(dir);
  cleanDir(paths.coversEn);
  cleanDir(paths.coversZh);
  ensureDir(paths.audioEn);
  ensureDir(paths.audioZh);

  const english = await collectSss();
  const resources = [...english];

  for (const [index, row] of resources.entries()) {
    const file = path.join(root, row.local_cover_file);
    ensureDir(path.dirname(file));
    fs.writeFileSync(file, makeCover(row, index), "utf8");
  }

  writeCsv("english_sss_full.csv", english);
  writeCsv("resources_full.csv", resources);
  fs.writeFileSync(path.join(paths.catalog, "resources_full.json"), `${JSON.stringify(resources, null, 2)}\n`, "utf8");
  writeReadmes();
  makeIndex(resources);

  console.log(`english: ${english.length}`);
  console.log(`total: ${resources.length}`);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
