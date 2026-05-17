# Printable Song Pages

This directory contains one printable A4 landscape page per SSS song.

Generated files:

- `index.html`: browse all printable pages.
- `pages/`: one HTML page per song.
- `assets/`: local cover and video still assets for each song.
- `reports/manifest.json`: page-to-song mapping.
- `reports/missing_lyrics.csv`: songs that do not yet have local authorized lyrics text.

Lyrics import:

1. Copy `sources/lyrics/authorized_lyrics.example.csv` to `sources/lyrics/authorized_lyrics.csv`.
2. Add rows with `id`, `title`, `license_ok=yes`, and the authorized `lyrics` text.
3. Rebuild without re-downloading image assets:

```bash
node scripts/build_song_pages.js --skip-assets
```

The page template prints the point-reading code in the page corner and in the visual card, for example `REC1201`.
