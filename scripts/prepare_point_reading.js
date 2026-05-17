const fs = require("fs");
const path = require("path");
const { spawnSync } = require("child_process");

const root = path.resolve(__dirname, "..");
const resourcesPath = path.join(root, "catalog/resources_full.json");
const pointRoot = path.join(root, "point_reading");
const diyAudioDir = path.join(pointRoot, "DIYAUDIO");
const coverDir = path.join(pointRoot, "covers/original");
const printCoverDir = path.join(pointRoot, "covers/print_jpg");
const printDir = path.join(pointRoot, "print");
const mappingDir = path.join(pointRoot, "mapping");

const A4 = { width: 595.28, height: 841.89 };
const PT_PER_CM = 72 / 2.54;
const START_STICKER_NUMBER = 1201;

function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true });
}

function cleanDir(dir) {
  fs.rmSync(dir, { recursive: true, force: true });
  ensureDir(dir);
}

function slugify(input) {
  return (
    String(input)
      .normalize("NFKD")
      .replace(/[\u0300-\u036f]/g, "")
      .replace(/[^a-zA-Z0-9]+/g, "_")
      .replace(/^_+|_+$/g, "")
      .slice(0, 72) || "item"
  );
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

function copyOrLink(source, target) {
  fs.rmSync(target, { force: true });
  try {
    fs.linkSync(source, target);
  } catch {
    fs.copyFileSync(source, target);
  }
}

function pointCode(index) {
  return `REC${String(START_STICKER_NUMBER + index).padStart(4, "0")}`;
}

function stickerNumber(index) {
  return String(START_STICKER_NUMBER + index).padStart(4, "0");
}

function findReusableCover(row, target) {
  if (!fs.existsSync(coverDir)) return null;
  const marker = `__${row.id}__`;
  for (const file of fs.readdirSync(coverDir)) {
    if (!file.includes(marker)) continue;
    const candidate = path.join(coverDir, file);
    if (candidate === target) continue;
    try {
      if (fs.statSync(candidate).isFile() && fs.statSync(candidate).size > 1024) return candidate;
    } catch {}
  }
  return null;
}

function removeStaleFiles(dir, expectedFiles) {
  const expected = new Set(expectedFiles.map((file) => path.basename(file)));
  if (!fs.existsSync(dir)) return 0;
  let removed = 0;
  for (const file of fs.readdirSync(dir)) {
    const filePath = path.join(dir, file);
    if (!expected.has(file) && fs.statSync(filePath).isFile()) {
      fs.rmSync(filePath);
      removed += 1;
    }
  }
  return removed;
}

async function downloadOneCover(row) {
  const target = path.join(root, row.point_cover_file);
  if (fs.existsSync(target) && fs.statSync(target).size > 1024) return { ok: true, skipped: true };
  const reusable = findReusableCover(row, target);
  if (reusable) {
    copyOrLink(reusable, target);
    return { ok: true, reused: path.basename(reusable) };
  }
  if (!row.image_url) return { ok: false, reason: "missing_image_url" };

  for (let attempt = 1; attempt <= 4; attempt += 1) {
    try {
      const response = await fetch(row.image_url, {
        headers: { "user-agent": "baby-song-point-reading/1.0" },
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const buffer = Buffer.from(await response.arrayBuffer());
      if (buffer.length <= 1024) throw new Error("image too small");
      fs.writeFileSync(target, buffer);
      return { ok: true };
    } catch (error) {
      if (attempt === 4) return { ok: false, reason: error.message };
      await new Promise((resolve) => setTimeout(resolve, attempt * 600));
    }
  }
  return { ok: false, reason: "unknown" };
}

async function downloadCovers(rows) {
  const failures = [];
  let cursor = 0;
  const workers = Array.from({ length: 10 }, async () => {
    while (cursor < rows.length) {
      const row = rows[cursor];
      cursor += 1;
      const result = await downloadOneCover(row);
      if (!result.ok) failures.push({ id: row.id, title: row.title, image_url: row.image_url, reason: result.reason });
    }
  });
  await Promise.all(workers);
  return failures;
}

function normalizeCovers(rows) {
  cleanDir(printCoverDir);
  const failures = [];

  for (const row of rows) {
    const source = path.join(root, row.point_cover_file || "");
    const target = path.join(root, row.point_print_cover_file || "");
    ensureDir(path.dirname(target));

    if (!row.point_cover_file || !fs.existsSync(source)) {
      failures.push({ id: row.id, title: row.title, source: row.point_cover_file || "", reason: "missing_source_cover" });
      continue;
    }

    const result = spawnSync(
      "sips",
      ["-s", "format", "jpeg", "-s", "formatOptions", "95", source, "--out", target],
      { encoding: "utf8" },
    );
    if (result.status !== 0) {
      failures.push({
        id: row.id,
        title: row.title,
        source: row.point_cover_file,
        target: row.point_print_cover_file,
        reason: (result.stderr || result.stdout || `sips exited ${result.status}`).trim(),
      });
      continue;
    }
    if (!fs.existsSync(target) || fs.statSync(target).size <= 1024) {
      failures.push({
        id: row.id,
        title: row.title,
        source: row.point_cover_file,
        target: row.point_print_cover_file,
        reason: "normalized_cover_missing_or_too_small",
      });
    }
  }

  return failures;
}

function jpegInfo(buffer) {
  if (buffer[0] !== 0xff || buffer[1] !== 0xd8) throw new Error("not a jpeg");
  let offset = 2;
  while (offset < buffer.length) {
    if (buffer[offset] !== 0xff) {
      offset += 1;
      continue;
    }
    const marker = buffer[offset + 1];
    const length = buffer.readUInt16BE(offset + 2);
    if ([0xc0, 0xc1, 0xc2, 0xc3].includes(marker)) {
      return {
        height: buffer.readUInt16BE(offset + 5),
        width: buffer.readUInt16BE(offset + 7),
        components: buffer[offset + 9],
      };
    }
    offset += 2 + length;
  }
  throw new Error("missing jpeg dimensions");
}

function pdfString(value) {
  return String(value).replace(/\\/g, "\\\\").replace(/\(/g, "\\(").replace(/\)/g, "\\)");
}

function streamObject(dictionary, stream) {
  return Buffer.concat([
    Buffer.from(`${dictionary} /Length ${stream.length} >>\nstream\n`, "binary"),
    stream,
    Buffer.from("\nendstream", "binary"),
  ]);
}

function colorSpaceFor(components) {
  if (components === 1) return "/DeviceGray";
  if (components === 4) return "/DeviceCMYK /Decode [1 0 1 0 1 0 1 0]";
  return "/DeviceRGB";
}

function makePdf(rows, sizeCm, outputPath) {
  const objects = [null];
  const setObject = (id, content) => {
    objects[id] = Buffer.isBuffer(content) ? content : Buffer.from(content, "binary");
  };
  const alloc = () => {
    objects.push(null);
    return objects.length - 1;
  };

  setObject(1, "<< /Type /Catalog /Pages 2 0 R >>");
  setObject(3, "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>");

  const imageObjects = new Map();
  const imageFailures = [];
  for (const row of rows) {
    const coverFile = row.point_print_cover_file || row.point_cover_file || "";
    const coverPath = path.join(root, coverFile);
    if (!coverFile || !fs.existsSync(coverPath)) {
      imageFailures.push({ id: row.id, title: row.title, cover_file: coverFile, reason: "missing_cover_file" });
      continue;
    }
    try {
      const bytes = fs.readFileSync(coverPath);
      const info = jpegInfo(bytes);
      const imageId = alloc();
      const dict = `<< /Type /XObject /Subtype /Image /Width ${info.width} /Height ${info.height} /ColorSpace ${colorSpaceFor(info.components)} /BitsPerComponent 8 /Filter /DCTDecode`;
      setObject(imageId, streamObject(dict, bytes));
      imageObjects.set(row.id, imageId);
    } catch (error) {
      imageFailures.push({ id: row.id, title: row.title, cover_file: coverFile, reason: error.message });
    }
  }
  if (imageFailures.length > 0 || imageObjects.size !== rows.length) {
    const failedIds = new Set(imageFailures.map((failure) => failure.id));
    for (const row of rows) {
      if (!imageObjects.has(row.id) && !failedIds.has(row.id)) {
        imageFailures.push({ id: row.id, title: row.title, cover_file: row.point_print_cover_file || row.point_cover_file || "", reason: "not_embedded" });
      }
    }
    const preview = imageFailures
      .slice(0, 20)
      .map((failure) => `${failure.id}:${failure.reason}`)
      .join(", ");
    throw new Error(`Cannot build ${path.basename(outputPath)}: ${imageFailures.length} cover image(s) failed. ${preview}`);
  }

  const size = sizeCm * PT_PER_CM;
  const margin = 0.9 * PT_PER_CM;
  const gap = 0.22 * PT_PER_CM;
  const cols = Math.max(1, Math.floor((A4.width - margin * 2 + gap) / (size + gap)));
  const rowsPerPage = Math.max(1, Math.floor((A4.height - margin * 2 + gap) / (size + gap)));
  const perPage = cols * rowsPerPage;
  const pageIds = [];
  const labelHeight = sizeCm === 4 ? 11 : 12;
  const fontSize = sizeCm === 4 ? 6.6 : 7.4;

  for (let pageIndex = 0; pageIndex * perPage < rows.length; pageIndex += 1) {
    const pageRows = rows.slice(pageIndex * perPage, (pageIndex + 1) * perPage);
    const content = [];
    const xObjects = [];

    for (const [index, row] of pageRows.entries()) {
      const col = index % cols;
      const line = Math.floor(index / cols);
      const x = margin + col * (size + gap);
      const y = A4.height - margin - size - line * (size + gap);
      const imageId = imageObjects.get(row.id);
      const imageName = `Im${pageIndex}_${index}`;

      if (imageId) {
        xObjects.push(`/${imageName} ${imageId} 0 R`);
        content.push(`q ${size.toFixed(3)} 0 0 ${size.toFixed(3)} ${x.toFixed(3)} ${y.toFixed(3)} cm /${imageName} Do Q`);
      }

      content.push(`q 1 1 1 rg ${x.toFixed(3)} ${y.toFixed(3)} ${size.toFixed(3)} ${labelHeight.toFixed(3)} re f Q`);
      content.push(`q 0 0 0 RG ${x.toFixed(3)} ${y.toFixed(3)} ${size.toFixed(3)} ${size.toFixed(3)} re S Q`);
      content.push(
        `BT /F1 ${fontSize.toFixed(1)} Tf 0 0 0 rg ${(x + 3).toFixed(3)} ${(y + 3.2).toFixed(3)} Td (${pdfString(
          `${row.point_code} / ${row.id}`,
        )}) Tj ET`,
      );
    }

    const contentStream = Buffer.from(`${content.join("\n")}\n`, "binary");
    const contentId = alloc();
    setObject(contentId, streamObject("<<", contentStream));

    const pageId = alloc();
    pageIds.push(pageId);
    setObject(
      pageId,
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${A4.width} ${A4.height}] /Resources << /ProcSet [/PDF /Text /ImageC] /Font << /F1 3 0 R >> /XObject << ${xObjects.join(
        " ",
      )} >> >> /Contents ${contentId} 0 R >>`,
    );
  }

  setObject(2, `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(" ")}] /Count ${pageIds.length} >>`);

  const parts = [Buffer.from("%PDF-1.4\n%\xE2\xE3\xCF\xD3\n", "binary")];
  const offsets = [0];
  for (let id = 1; id < objects.length; id += 1) {
    offsets[id] = Buffer.concat(parts).length;
    parts.push(Buffer.from(`${id} 0 obj\n`, "binary"));
    parts.push(objects[id]);
    parts.push(Buffer.from("\nendobj\n", "binary"));
  }
  const xrefOffset = Buffer.concat(parts).length;
  parts.push(Buffer.from(`xref\n0 ${objects.length}\n0000000000 65535 f \n`, "binary"));
  for (let id = 1; id < objects.length; id += 1) {
    parts.push(Buffer.from(`${String(offsets[id]).padStart(10, "0")} 00000 n \n`, "binary"));
  }
  parts.push(Buffer.from(`trailer\n<< /Size ${objects.length} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`, "binary"));

  fs.writeFileSync(outputPath, Buffer.concat(parts));
  return { pages: pageIds.length, perPage, cols, rowsPerPage };
}

async function main() {
  cleanDir(diyAudioDir);
  ensureDir(coverDir);
  cleanDir(printDir);
  cleanDir(mappingDir);

  const resources = JSON.parse(fs.readFileSync(resourcesPath, "utf8")).sort((a, b) => a.id.localeCompare(b.id));
  const mappingRows = [];

  for (const [index, row] of resources.entries()) {
    const code = pointCode(index);
    const sourceAudio = path.join(root, row.local_audio_file);
    if (!fs.existsSync(sourceAudio)) throw new Error(`Missing source audio: ${row.local_audio_file}`);

    const targetAudio = path.join(diyAudioDir, `${code}.mp3`);
    copyOrLink(sourceAudio, targetAudio);

    row.point_index = index + 1;
    row.point_code = code;
    row.point_sticker_number = stickerNumber(index);
    row.point_audio_file = `point_reading/DIYAUDIO/${code}.mp3`;
    row.point_cover_file = `point_reading/covers/original/${code}__${row.id}__${slugify(row.title)}.jpg`;
    row.point_print_cover_file = `point_reading/covers/print_jpg/${code}__${row.id}__${slugify(row.title)}.jpg`;

    mappingRows.push({
      point_code: row.point_code,
      sticker_number: row.point_sticker_number,
      id: row.id,
      title: row.title,
      point_audio_file: row.point_audio_file,
      source_audio_file: row.local_audio_file,
      point_cover_file: row.point_cover_file,
      point_print_cover_file: row.point_print_cover_file,
      youtube_video_url: row.youtube_video_url || "",
      source_url: row.source_url || "",
    });
  }

  const coverFailures = await downloadCovers(resources);
  const staleOriginalCovers =
    coverFailures.length === 0 ? removeStaleFiles(coverDir, resources.map((row) => row.point_cover_file)) : 0;
  const normalizeFailures = normalizeCovers(resources);
  fs.writeFileSync(path.join(pointRoot, "cover_normalize_failures.json"), `${JSON.stringify(normalizeFailures, null, 2)}\n`, "utf8");
  if (normalizeFailures.length > 0) {
    throw new Error(`Failed to normalize ${normalizeFailures.length} cover image(s). See point_reading/cover_normalize_failures.json`);
  }

  const pdf4 = makePdf(resources, 4, path.join(printDir, "sss_covers_4cm_a4.pdf"));
  const pdf5 = makePdf(resources, 5, path.join(printDir, "sss_covers_5cm_a4.pdf"));

  const mappingFields = [
    "point_code",
    "sticker_number",
    "id",
    "title",
    "point_audio_file",
    "source_audio_file",
    "point_cover_file",
    "point_print_cover_file",
    "youtube_video_url",
    "source_url",
  ];

  fs.writeFileSync(resourcesPath, `${JSON.stringify(resources, null, 2)}\n`, "utf8");
  fs.writeFileSync(path.join(mappingDir, "point_reading_mapping.json"), `${JSON.stringify(mappingRows, null, 2)}\n`, "utf8");
  writeCsv(path.join(mappingDir, "point_reading_mapping.csv"), mappingRows, mappingFields);
  fs.writeFileSync(path.join(pointRoot, "cover_download_failures.json"), `${JSON.stringify(coverFailures, null, 2)}\n`, "utf8");
  fs.writeFileSync(
    path.join(pointRoot, "README.md"),
    [
      "# Point Reading Package",
      "",
      "小彼恩 DIY 音频贴规则：把 MP3 放到点读笔的 DIYAUDIO 文件夹，文件名使用 REC + 贴纸编号。",
      "",
      "- 点读笔音频目录：DIYAUDIO",
      "- 文件命名：REC1201.mp3 到 REC1718.mp3",
      "- 映射表：mapping/point_reading_mapping.csv",
      "- 打印文件：print/sss_covers_4cm_a4.pdf 和 print/sss_covers_5cm_a4.pdf",
      "",
    ].join("\n"),
    "utf8",
  );

  console.log(
    JSON.stringify(
      {
        resources: resources.length,
        first_point_code: resources[0]?.point_code || "",
        last_point_code: resources[resources.length - 1]?.point_code || "",
        diy_audio_files: fs.readdirSync(diyAudioDir).filter((file) => file.endsWith(".mp3")).length,
        cover_failures: coverFailures.length,
        stale_original_covers_removed: staleOriginalCovers,
        normalize_failures: normalizeFailures.length,
        printable_covers: fs.readdirSync(printCoverDir).filter((file) => file.endsWith(".jpg")).length,
        pdf_4cm: pdf4,
        pdf_5cm: pdf5,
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
