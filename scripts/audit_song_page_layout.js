const fs = require("fs");
const os = require("os");
const path = require("path");
const net = require("net");
const crypto = require("crypto");
const { EventEmitter } = require("events");
const { spawn } = require("child_process");

const root = path.resolve(__dirname, "..");
const reportsRoot = path.join(root, "song_pages", "reports");
const manifestPath = path.join(reportsRoot, "manifest.json");
const jsonReportPath = path.join(reportsRoot, "layout_audit.json");
const csvReportPath = path.join(reportsRoot, "layout_audit.csv");

const args = process.argv.slice(2);
const onlyArgIndex = args.indexOf("--only");
const onlyId = onlyArgIndex >= 0 ? args[onlyArgIndex + 1] : "";
const limitArgIndex = args.indexOf("--limit");
const limit = limitArgIndex >= 0 ? Number(args[limitArgIndex + 1]) : 0;

function argValue(name, fallback) {
  const index = args.indexOf(name);
  return index >= 0 ? args[index + 1] : fallback;
}

if (args.includes("--help") || args.includes("-h")) {
  console.log(`Usage:
  node scripts/audit_song_page_layout.js [options]

Options:
  --only <ID>       Audit a single song page, for example EN001.
  --limit <N>       Audit at most N pages.
  --chrome <path>   Chrome or Chromium executable path.
`);
  process.exit(0);
}

function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true });
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function fileUrl(filePath) {
  return `file://${filePath.split(path.sep).map(encodeURIComponent).join("/")}`;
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

function chromeCandidates() {
  return [
    argValue("--chrome", ""),
    process.env.CHROME_PATH || "",
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/Applications/Google Chrome Beta.app/Contents/MacOS/Google Chrome Beta",
    "/Applications/Chromium.app/Contents/MacOS/Chromium",
    "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
    "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser",
    "/usr/bin/google-chrome",
    "/usr/bin/google-chrome-stable",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
  ].filter(Boolean);
}

function findChrome() {
  const found = chromeCandidates().find((candidate) => fs.existsSync(candidate));
  if (!found) throw new Error("Chrome executable not found. Pass --chrome <path> or set CHROME_PATH.");
  return found;
}

function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

async function readJson(url, options = {}) {
  const response = await fetch(url, options);
  if (!response.ok) throw new Error(`HTTP ${response.status} for ${url}`);
  return response.json();
}

async function startChrome(chromePath, profileDir) {
  const port = await freePort();
  const stderr = [];
  const child = spawn(
    chromePath,
    [
      "--headless=new",
      "--disable-gpu",
      "--disable-extensions",
      "--disable-background-networking",
      "--no-first-run",
      "--no-default-browser-check",
      "--allow-file-access-from-files",
      "--window-size=1200,900",
      `--user-data-dir=${profileDir}`,
      `--remote-debugging-port=${port}`,
      "about:blank",
    ],
    { stdio: ["ignore", "ignore", "pipe"] },
  );
  child.stderr.on("data", (chunk) => stderr.push(String(chunk)));

  for (let attempt = 0; attempt < 80; attempt += 1) {
    if (child.exitCode !== null) throw new Error(`Chrome exited early: ${stderr.join("").trim()}`);
    try {
      await readJson(`http://127.0.0.1:${port}/json/version`);
      return { child, port, stderr };
    } catch {
      await delay(125);
    }
  }
  child.kill("SIGTERM");
  throw new Error(`Chrome did not expose DevTools in time: ${stderr.join("").trim()}`);
}

async function createPage(port) {
  const url = `http://127.0.0.1:${port}/json/new?${encodeURIComponent("about:blank")}`;
  return readJson(url, { method: "PUT" });
}

class CdpSocket extends EventEmitter {
  constructor(wsUrl) {
    super();
    this.wsUrl = new URL(wsUrl);
    this.socket = null;
    this.buffer = Buffer.alloc(0);
    this.pending = new Map();
    this.nextId = 1;
  }

  connect() {
    return new Promise((resolve, reject) => {
      const key = crypto.randomBytes(16).toString("base64");
      const socket = net.createConnection(Number(this.wsUrl.port), this.wsUrl.hostname);
      this.socket = socket;
      let handshake = Buffer.alloc(0);
      let connected = false;

      socket.once("error", reject);
      socket.on("connect", () => {
        socket.write(
          [
            `GET ${this.wsUrl.pathname}${this.wsUrl.search} HTTP/1.1`,
            `Host: ${this.wsUrl.host}`,
            "Upgrade: websocket",
            "Connection: Upgrade",
            `Sec-WebSocket-Key: ${key}`,
            "Sec-WebSocket-Version: 13",
            "",
            "",
          ].join("\r\n"),
        );
      });

      socket.on("data", (chunk) => {
        if (!connected) {
          handshake = Buffer.concat([handshake, chunk]);
          const headerEnd = handshake.indexOf("\r\n\r\n");
          if (headerEnd === -1) return;
          const header = handshake.slice(0, headerEnd).toString("utf8");
          if (!/^HTTP\/1\.1 101/i.test(header)) {
            reject(new Error(`WebSocket handshake failed: ${header}`));
            socket.destroy();
            return;
          }
          connected = true;
          socket.removeAllListeners("error");
          socket.on("error", (error) => this.emit("error", error));
          const rest = handshake.slice(headerEnd + 4);
          if (rest.length) this.readFrames(rest);
          resolve();
          return;
        }
        this.readFrames(chunk);
      });

      socket.on("close", () => this.emit("close"));
    });
  }

  readFrames(chunk) {
    this.buffer = Buffer.concat([this.buffer, chunk]);
    while (this.buffer.length >= 2) {
      const b0 = this.buffer[0];
      const b1 = this.buffer[1];
      const opcode = b0 & 0x0f;
      const masked = Boolean(b1 & 0x80);
      let length = b1 & 0x7f;
      let offset = 2;
      if (length === 126) {
        if (this.buffer.length < offset + 2) return;
        length = this.buffer.readUInt16BE(offset);
        offset += 2;
      } else if (length === 127) {
        if (this.buffer.length < offset + 8) return;
        length = Number(this.buffer.readBigUInt64BE(offset));
        offset += 8;
      }
      let mask;
      if (masked) {
        if (this.buffer.length < offset + 4) return;
        mask = this.buffer.slice(offset, offset + 4);
        offset += 4;
      }
      if (this.buffer.length < offset + length) return;
      let payload = this.buffer.slice(offset, offset + length);
      this.buffer = this.buffer.slice(offset + length);
      if (masked) payload = payload.map((byte, index) => byte ^ mask[index % 4]);

      if (opcode === 1) this.handleMessage(payload.toString("utf8"));
      if (opcode === 8) this.socket.end();
      if (opcode === 9) this.writeFrame(payload, 10);
    }
  }

  handleMessage(text) {
    let message;
    try {
      message = JSON.parse(text);
    } catch {
      return;
    }
    if (message.id && this.pending.has(message.id)) {
      const pending = this.pending.get(message.id);
      clearTimeout(pending.timer);
      this.pending.delete(message.id);
      if (message.error) pending.reject(new Error(JSON.stringify(message.error)));
      else pending.resolve(message.result || {});
      return;
    }
    if (message.method) this.emit(message.method, message.params || {});
  }

  writeFrame(payload, opcode = 1) {
    const data = Buffer.isBuffer(payload) ? payload : Buffer.from(String(payload));
    const mask = crypto.randomBytes(4);
    let header;
    if (data.length < 126) {
      header = Buffer.alloc(2);
      header[1] = 0x80 | data.length;
    } else if (data.length < 65536) {
      header = Buffer.alloc(4);
      header[1] = 0x80 | 126;
      header.writeUInt16BE(data.length, 2);
    } else {
      header = Buffer.alloc(10);
      header[1] = 0x80 | 127;
      header.writeBigUInt64BE(BigInt(data.length), 2);
    }
    header[0] = 0x80 | opcode;
    const masked = Buffer.alloc(data.length);
    for (let i = 0; i < data.length; i += 1) masked[i] = data[i] ^ mask[i % 4];
    this.socket.write(Buffer.concat([header, mask, masked]));
  }

  send(method, params = {}, timeoutMs = 30000) {
    const id = this.nextId;
    this.nextId += 1;
    const payload = JSON.stringify({ id, method, params });
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`CDP timeout for ${method}`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      this.writeFrame(payload);
    });
  }

  close() {
    if (this.socket && !this.socket.destroyed) this.socket.end();
  }
}

function waitForEvent(socket, eventName, timeoutMs) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      socket.off(eventName, onEvent);
      reject(new Error(`Timed out waiting for ${eventName}`));
    }, timeoutMs);
    function onEvent(params) {
      clearTimeout(timer);
      resolve(params);
    }
    socket.once(eventName, onEvent);
  });
}

async function waitForAssets(socket) {
  await socket.send(
    "Runtime.evaluate",
    {
      awaitPromise: true,
      returnByValue: true,
      expression: `
        Promise.all(Array.from(document.images).map(img => {
          if (img.complete) return true;
          return new Promise(resolve => {
            img.onload = resolve;
            img.onerror = resolve;
          });
        })).then(() => document.fonts ? document.fonts.ready : true).then(() => true)
      `,
    },
    15000,
  );
}

async function stopChrome(child) {
  if (!child || child.exitCode !== null) return;
  child.kill("SIGTERM");
  await new Promise((resolve) => {
    const timer = setTimeout(() => {
      if (child.exitCode === null) child.kill("SIGKILL");
      resolve();
    }, 1500);
    child.once("exit", () => {
      clearTimeout(timer);
      resolve();
    });
  });
}

async function auditOne(socket, item) {
  const pageFile = path.join(root, item.page_file);
  if (!fs.existsSync(pageFile)) {
    return { id: item.id, title: item.title, status: "missing_html", issues: ["missing_html"] };
  }

  const load = waitForEvent(socket, "Page.loadEventFired", 15000).catch(() => null);
  await socket.send("Page.navigate", { url: fileUrl(pageFile) }, 15000);
  await load;
  await waitForAssets(socket);
  await delay(80);

  const result = await socket.send(
    "Runtime.evaluate",
    {
      awaitPromise: true,
      returnByValue: true,
      expression: `
        (() => {
          const round = value => Math.round(value * 100) / 100;
          const rect = value => ({
            left: round(value.left),
            top: round(value.top),
            right: round(value.right),
            bottom: round(value.bottom),
            width: round(value.width),
            height: round(value.height)
          });
          const sheet = document.querySelector(".sheet");
          const lyrics = document.querySelector(".lyrics");
          const flow = document.querySelector(".lyrics-flow");
          const columns = Array.from(document.querySelectorAll(".lyrics-column"));
          if (!sheet || !lyrics || !flow) {
            return { ok: false, missing: true, issues: ["missing_layout_nodes"] };
          }

          const tolerance = 1.5;
          const sheetRect = sheet.getBoundingClientRect();
          const allOutside = [];
          for (const el of document.querySelectorAll(".sheet *")) {
            const style = getComputedStyle(el);
            if (style.display === "none" || style.visibility === "hidden") continue;
            const r = el.getBoundingClientRect();
            if (r.width < 0.5 && r.height < 0.5) continue;
            const outsideX = r.left < sheetRect.left - tolerance || r.right > sheetRect.right + tolerance;
            const outsideY = r.top < sheetRect.top - tolerance || r.bottom > sheetRect.bottom + tolerance;
            if (outsideX || outsideY) {
              allOutside.push({
                tag: el.tagName.toLowerCase(),
                className: typeof el.className === "string" ? el.className : "",
                outsideX,
                outsideY,
                leftDelta: round(r.left - sheetRect.left),
                rightDelta: round(r.right - sheetRect.right),
                topDelta: round(r.top - sheetRect.top),
                bottomDelta: round(r.bottom - sheetRect.bottom)
              });
            }
          }

          const columnOverflows = columns.map((column, index) => ({
            index: index + 1,
            overflowX: Math.max(0, Math.ceil(column.scrollWidth - column.clientWidth)),
            overflowY: Math.max(0, Math.ceil(column.scrollHeight - column.clientHeight)),
            rect: rect(column.getBoundingClientRect())
          }));

          const lyricLineOverflows = Array.from(document.querySelectorAll(".lyric-line"))
            .map((line, index) => ({
              index: index + 1,
              overflowX: Math.max(0, Math.ceil(line.scrollWidth - line.clientWidth))
            }))
            .filter(row => row.overflowX > 1)
            .slice(0, 8);

          return {
            ok: true,
            issues: [],
            viewport: { width: innerWidth, height: innerHeight },
            sheetClass: sheet.className,
            lineCount: Number(sheet.dataset.lines || 0),
            weight: Number(sheet.dataset.weight || 0),
            sheet: rect(sheetRect),
            lyrics: rect(lyrics.getBoundingClientRect()),
            flow: rect(flow.getBoundingClientRect()),
            flowOverflowX: Math.max(0, Math.ceil(flow.scrollWidth - flow.clientWidth)),
            flowOverflowY: Math.max(0, Math.ceil(flow.scrollHeight - flow.clientHeight)),
            documentOverflowX: Math.max(0, Math.ceil(document.documentElement.scrollWidth - innerWidth)),
            documentOverflowY: Math.max(0, Math.ceil(document.documentElement.scrollHeight - innerHeight)),
            columnOverflows,
            lyricLineOverflows,
            outsideCount: allOutside.length,
            outside: allOutside.slice(0, 10)
          };
        })()
      `,
    },
    15000,
  );

  const data = result.result.value;
  const issues = [];
  if (!data.ok) issues.push(...(data.issues || ["audit_failed"]));
  if (data.flowOverflowX > 1) issues.push(`flow_overflow_x:${data.flowOverflowX}`);
  if (data.flowOverflowY > 1) issues.push(`flow_overflow_y:${data.flowOverflowY}`);
  for (const column of data.columnOverflows || []) {
    if (column.overflowX > 1) issues.push(`column_${column.index}_overflow_x:${column.overflowX}`);
    if (column.overflowY > 1) issues.push(`column_${column.index}_overflow_y:${column.overflowY}`);
  }
  if ((data.lyricLineOverflows || []).length) issues.push(`line_overflow_x:${data.lyricLineOverflows.length}`);
  if (data.outsideCount > 0) issues.push(`outside_sheet:${data.outsideCount}`);

  return {
    id: item.id,
    title: item.title,
    status: issues.length ? "layout_issue" : "ok",
    issues,
    page_file: item.page_file,
    layout: data.sheetClass || "",
    line_count: data.lineCount || 0,
    weight: data.weight || 0,
    flow_overflow_x: data.flowOverflowX || 0,
    flow_overflow_y: data.flowOverflowY || 0,
    max_column_overflow_x: Math.max(0, ...(data.columnOverflows || []).map((row) => row.overflowX)),
    max_column_overflow_y: Math.max(0, ...(data.columnOverflows || []).map((row) => row.overflowY)),
    outside_count: data.outsideCount || 0,
    details: data,
  };
}

async function main() {
  ensureDir(reportsRoot);
  if (!fs.existsSync(manifestPath)) {
    throw new Error("Missing song_pages/reports/manifest.json. Run node scripts/build_song_pages.js --skip-assets first.");
  }

  const chromePath = findChrome();
  const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
  let items = manifest.filter((item) => !onlyId || item.id === onlyId);
  if (limit > 0) items = items.slice(0, limit);

  const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), "baby-song-layout-chrome-"));
  let chrome;
  let socket;
  const report = [];
  try {
    chrome = await startChrome(chromePath, profileDir);
    const target = await createPage(chrome.port);
    socket = new CdpSocket(target.webSocketDebuggerUrl);
    await socket.connect();
    await socket.send("Page.enable");
    await socket.send("Runtime.enable");
    await socket.send("Emulation.setEmulatedMedia", { media: "print" });
    await socket.send("Emulation.setDeviceMetricsOverride", {
      width: 1123,
      height: 794,
      deviceScaleFactor: 1,
      mobile: false,
    });

    for (const item of items) {
      try {
        const row = await auditOne(socket, item);
        report.push(row);
        console.log(`${row.status.padEnd(14)} ${item.id} ${item.title}`);
      } catch (error) {
        const row = {
          id: item.id,
          title: item.title,
          status: "failed",
          issues: [error.message],
          page_file: item.page_file,
        };
        report.push(row);
        console.log(`${row.status.padEnd(14)} ${item.id} ${item.title}`);
      }
    }
  } finally {
    if (socket) socket.close();
    if (chrome?.child) await stopChrome(chrome.child);
    try {
      fs.rmSync(profileDir, { recursive: true, force: true });
    } catch {}
  }

  fs.writeFileSync(jsonReportPath, `${JSON.stringify(report, null, 2)}\n`, "utf8");
  writeCsv(csvReportPath, report, [
    "id",
    "title",
    "status",
    "issues",
    "layout",
    "line_count",
    "weight",
    "flow_overflow_x",
    "flow_overflow_y",
    "max_column_overflow_x",
    "max_column_overflow_y",
    "outside_count",
    "page_file",
  ]);

  const ok = report.filter((row) => row.status === "ok").length;
  const failed = report.length - ok;
  console.log(
    JSON.stringify(
      {
        chrome: chromePath,
        audited: report.length,
        ok,
        failed,
        report: path.relative(root, jsonReportPath),
        csv: path.relative(root, csvReportPath),
      },
      null,
      2,
    ),
  );

  if (failed) process.exitCode = 1;
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
