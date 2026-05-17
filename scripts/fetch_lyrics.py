import argparse
import csv
import time

import requests
from bs4 import BeautifulSoup


def parse_args():
    parser = argparse.ArgumentParser(
        description="Fetch authorized lyrics pages listed in authorized_lyrics.csv and fill the lyrics column."
    )
    parser.add_argument(
        "--csv",
        default="./sources/lyrics/authorized_lyrics.csv",
        help="CSV file with id,title,license_ok,lyrics,lyrics_url columns.",
    )
    parser.add_argument("--sleep", type=float, default=0.5, help="Delay between page requests in seconds.")
    parser.add_argument("--overwrite", action="store_true", help="Replace lyrics that are already present.")
    return parser.parse_args()


def extract_lyrics(html):
    soup = BeautifulSoup(html, "html.parser")
    lyric_div = soup.find("div", class_=lambda c: c and "lyric-wrapper" in c)
    if not lyric_div:
        return ""
    return lyric_div.get_text(separator="\n", strip=True)


def main():
    args = parse_args()
    session = requests.Session()
    session.headers.update(
        {
            "User-Agent": (
                "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) "
                "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36"
            )
        }
    )

    with open(args.csv, mode="r", encoding="utf-8") as handle:
        reader = csv.DictReader(handle)
        fieldnames = reader.fieldnames
        rows = list(reader)

    print(f"Total songs to process: {len(rows)}")
    updated = 0
    skipped_existing = 0
    missing_wrapper = 0

    for row in rows:
        url = row.get("lyrics_url", "")
        if not url or not url.startswith("http"):
            continue
        if row.get("lyrics", "").strip() and not args.overwrite:
            skipped_existing += 1
            continue

        print(f"Fetching: {url}")
        try:
            response = session.get(url, timeout=10)
            response.raise_for_status()
            lyrics_text = extract_lyrics(response.text)
            if lyrics_text:
                row["lyrics"] = lyrics_text
                updated += 1
                print(f"  -> Successfully extracted {len(lyrics_text)} characters.")
            else:
                missing_wrapper += 1
                print("  -> Warning: No lyric-wrapper found.")
        except Exception as error:
            print(f"  -> Error fetching {url}: {error}")

        time.sleep(args.sleep)

    with open(args.csv, mode="w", encoding="utf-8", newline="") as handle:
        writer = csv.DictWriter(handle, fieldnames=fieldnames)
        writer.writeheader()
        writer.writerows(rows)

    print(
        f"Finished updating the CSV. updated={updated}, "
        f"skipped_existing={skipped_existing}, missing_wrapper={missing_wrapper}"
    )


if __name__ == "__main__":
    main()
