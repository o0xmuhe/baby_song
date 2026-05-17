# Baby Song Point Reading Kit

给宝宝制作 Super Simple Songs 点读材料的本地项目。当前版本聚焦英文 SSS 资源，包含资源索引、点读贴编号映射、封面打印 PDF、HTML 浏览页和整理脚本。

## 当前内容

- 资源数量：518 首 Super Simple Songs
- 点读贴编号：`REC1201` 到 `REC1718`
- 点读映射：`point_reading/mapping/point_reading_mapping.csv`
- 打印 PDF：
  - `point_reading/print/sss_covers_4cm_a4.pdf`
  - `point_reading/print/sss_covers_5cm_a4.pdf`
- HTML 索引：`index.html`
- 整页资料索引：`song_pages/index.html`
- 整页资料 HTML：`song_pages/pages/*.html`
- 逐首整页 PDF：`song_pages/pdfs/*.pdf`（本地生成，Git 忽略）
- 打印封面：`point_reading/covers/print_jpg/`
- 原始封面：`point_reading/covers/original/`

## 不提交到 Git 的内容

本地音源文件不会同步到 Git：

- `audio/`
- `point_reading/DIYAUDIO/`
- 所有常见音频后缀：`*.mp3`、`*.m4a`、`*.wav`、`*.aac`、`*.flac`、`*.ogg`

这些文件用于本地点读笔制作，但不适合放进代码仓库。克隆仓库后如需完整本地体验，需要把自有音频放回 `audio/english_sss/`，再重新生成点读包。

## 本地查看

启动静态服务：

```bash
node scripts/serve_static.js 8787
```

打开：

```text
http://127.0.0.1:8787/index.html
```

HTML 页面可以分页查看资源、封面、点读贴编号和本地音频状态。点击卡片里的“整页预览”或“整页 PDF”时，会滑出一个带 iframe 的预览层，完整展示页面；手动关闭后回到歌曲列表，不会新开 tab。只有本机存在音频文件时，页面里的播放器才能直接播放。

整页资料预览：

```text
http://127.0.0.1:8787/song_pages/index.html
```

这个页面按歌曲预览 A4 横版整页材料，并嵌入本地生成的逐首 PDF。歌曲列表全宽展示；点击歌曲后滑出同页 iframe 预览层，关闭后回到列表。主资源索引里的每张卡片也有同样的“整页预览”和“整页 PDF”入口。

整页材料采用 A4 横版：左侧是两栏大字歌词，阅读顺序为左栏从上到下、再读右栏；中间用彩色藤蔓分割线提示两栏关系。右侧组合封面和视频截图。生成器会按歌词长度自动调整字号、行距和留白，避免长歌词溢出页面。

## 歌词和音频审计

已授权歌词 CSV：

```text
sources/lyrics/authorized_lyrics.csv
```

抓取歌词脚本已收进 `scripts/fetch_lyrics.py`。如需重新抓取：

```bash
python3 scripts/fetch_lyrics.py --overwrite
node scripts/build_song_pages.js --skip-assets
node scripts/audit_song_page_layout.js
node scripts/build_song_page_pdfs.js --force
node scripts/build_song_pages.js --index-only
```

最近一次全量校验：518 个整页 HTML 全部通过布局审计，518 个逐首 PDF 全部刷新成功。

抽样音频转写比对：

```bash
node scripts/audit_audio_lyrics.js --sample-rate 20 --duration-ms 0
```

审计结果输出到 `quality/audio_lyric_audit/`。本地 Whisper 模型放在 `models/`，转写文本放在 `quality/audio_lyric_audit/transcripts/`，这两类本地大文件/派生文本不会提交到 Git。

启动效果：

资源索引：

![Super Simple Songs Resource Index](docs/images/service-preview.jpg)

整页预览弹层：

![Song Page Overlay Preview](docs/images/song-page-overlay-preview.jpg)

## 重新生成点读包

在本地音频已经存在的前提下运行：

```bash
node scripts/prepare_point_reading.js
node scripts/sync_local_audio_status.js
node scripts/build_resource_index.js --index-only
node scripts/build_song_pages.js --skip-assets
node scripts/audit_song_page_layout.js
node scripts/build_song_page_pdfs.js --force
node scripts/build_song_pages.js --index-only
node scripts/build_resource_index.js --index-only
```

生成结果包括：

- `point_reading/DIYAUDIO/REC1201.mp3` 到 `REC1718.mp3`
- `point_reading/covers/original/REC1201...REC1718.jpg`
- `point_reading/covers/print_jpg/REC1201...REC1718.jpg`
- `point_reading/print/*.pdf`
- `point_reading/mapping/*`
- `song_pages/pages/*.html`
- `song_pages/pdfs/*.pdf`
- `song_pages/reports/layout_audit.*`
- `song_pages/reports/pdf_manifest.json`
- 更新后的 `catalog/resources_full.json` 和 `index.html`

## 版权说明

Super Simple Songs 的音频、视频、官方封面和相关素材归其权利方所有。本项目用于个人整理和点读材料制作；音频文件不进入 Git。仓库中保留的封面和索引用于本地打印/管理，公开分发前请自行确认授权边界。
