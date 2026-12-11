import os
import sys
import json
import time
import html
import re
import urllib.request
import urllib.error
import xml.etree.ElementTree as ET
from pathlib import Path


def load_env_file(env_path: Path) -> None:
    if not env_path.exists():
        return
    for line in env_path.read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, value = line.split("=", 1)
        os.environ.setdefault(key.strip(), value.strip().strip('"').strip("'"))


load_env_file(Path(__file__).parent / ".env")

TELEGRAM_BOT_TOKEN = os.getenv("TELEGRAM_BOT_TOKEN", "").strip()
TELEGRAM_CHAT_ID = os.getenv("TELEGRAM_CHAT_ID", "").strip()
POLL_INTERVAL_SECONDS = int(os.getenv("POLL_INTERVAL_SECONDS", "45"))

SUBREDDITS = [
    "forhire",
    "slavelabour",
    "freelance_forhire",
]

# Keywords matched case-insensitively against post title + body
KEYWORDS = [
    "python",
    "script",
    "automation",
    "automate",
    "scrape",
    "scraping",
    "fix",
    "bug",
    "cursor",
    "lovable",
    "bolt",
    "replit",
    "vercel",
    "supabase",
    "nextjs",
    "next.js",
    "react",
    "vue",
    "laravel",
    "php",
    "api",
    "webhook",
    "google sheets",
    "apps script",
    "excel",
    "make.com",
    "video",
    "shorts",
    "reels",
    "subtitles",
    "captions",
    "voiceover",
]

SEEN_FILE = Path(__file__).parent / "seen_posts.json"
HEADERS = {
    "User-Agent": "Mozilla/5.0 (compatible; TieenzJobMonitor/1.0; +https://github.com/thuytien157)"
}
ATOM_NS = {"atom": "http://www.w3.org/2005/Atom"}
# Bypass stale Windows registry/env proxy settings that can cause WinError 10061
DIRECT_OPENER = urllib.request.build_opener(urllib.request.ProxyHandler({}))


def load_seen() -> set:
    if SEEN_FILE.exists():
        try:
            return set(json.loads(SEEN_FILE.read_text(encoding="utf-8")))
        except Exception:
            return set()
    return set()


def save_seen(seen: set) -> None:
    recent = list(seen)[-1000:]
    SEEN_FILE.write_text(json.dumps(recent, indent=2), encoding="utf-8")


def clean_html(raw: str) -> str:
    text = re.sub(r"<[^>]+>", " ", raw or "")
    text = html.unescape(text)
    return re.sub(r"\s+", " ", text).strip()


def send_telegram(message: str) -> bool:
    if not TELEGRAM_BOT_TOKEN or not TELEGRAM_CHAT_ID:
        print("[WARN] Telegram credentials missing; printing alert instead:\n", message)
        return False

    url = f"https://api.telegram.org/bot{TELEGRAM_BOT_TOKEN}/sendMessage"
    payload = json.dumps(
        {
            "chat_id": TELEGRAM_CHAT_ID,
            "text": message,
            "parse_mode": "HTML",
            "disable_web_page_preview": True,
        }
    ).encode("utf-8")
    req = urllib.request.Request(
        url, data=payload, headers={"Content-Type": "application/json"}, method="POST"
    )
    try:
        with DIRECT_OPENER.open(req, timeout=15) as resp:
            return 200 <= resp.status < 300
    except urllib.error.HTTPError as exc:
        print(f"[ERROR] Telegram API {exc.code}: {exc.read().decode('utf-8', 'ignore')}")
        return False
    except Exception as exc:
        print(f"[ERROR] Telegram request failed: {exc}")
        return False


def fetch_subreddit_rss(subreddit: str) -> list[dict]:
    url = f"https://www.reddit.com/r/{subreddit}/new/.rss?limit=25"
    req = urllib.request.Request(url, headers=HEADERS)
    with DIRECT_OPENER.open(req, timeout=15) as resp:
        data = resp.read()

    root = ET.fromstring(data)
    posts = []
    for entry in root.findall("atom:entry", ATOM_NS):
        post_id = entry.findtext("atom:id", default="", namespaces=ATOM_NS)
        title = entry.findtext("atom:title", default="", namespaces=ATOM_NS)
        link_el = entry.find("atom:link", ATOM_NS)
        link = link_el.attrib.get("href", "") if link_el is not None else ""
        content_raw = entry.findtext("atom:content", default="", namespaces=ATOM_NS)
        body = clean_html(content_raw)
        posts.append(
            {
                "id": post_id or link,
                "subreddit": subreddit,
                "title": title.strip(),
                "body": body,
                "link": link,
            }
        )
    return posts


def is_hiring_match(post: dict) -> list[str]:
    title_lower = post["title"].lower()
    if "[for hire]" in title_lower or ("for hire" in title_lower and "[hiring]" not in title_lower):
        return []
    if "[hiring]" not in title_lower and "hiring" not in title_lower:
        return []

    haystack = f"{title_lower} {post['body'].lower()}"
    return [kw for kw in KEYWORDS if kw in haystack]


def format_alert(post: dict, matched: list[str]) -> str:
    title_esc = html.escape(post["title"])
    snippet = html.escape(post["body"][:260]) + ("..." if len(post["body"]) > 260 else "")
    tags = ", ".join(matched[:6])
    return (
        f"🔥 <b>New Job in r/{post['subreddit']}</b>\n"
        f"<b>{title_esc}</b>\n\n"
        f"🏷 <b>Keywords:</b> <code>{html.escape(tags)}</code>\n"
        f"📝 {snippet}\n\n"
        f"👉 <a href=\"{html.escape(post['link'])}\">Open Post &amp; Message Client</a>"
    )


def run_once(seen: set, first_run: bool) -> int:
    new_matches = 0
    for sub in SUBREDDITS:
        try:
            posts = fetch_subreddit_rss(sub)
            for post in reversed(posts):
                if post["id"] in seen:
                    continue
                seen.add(post["id"])
                matched = is_hiring_match(post)
                if matched:
                    if first_run and new_matches >= 3:
                        continue
                    send_telegram(format_alert(post, matched))
                    new_matches += 1
                    time.sleep(0.5)
        except Exception as exc:
            print(f"[WARN] Failed checking r/{sub}: {exc}")
        time.sleep(1.5)

    save_seen(seen)
    return new_matches


def main() -> None:
    once = "--once" in sys.argv
    seen = load_seen()
    first_run = len(seen) == 0
    print(f"Starting Reddit Job Monitor ({len(SUBREDDITS)} subreddits, once={once})...")

    if once:
        sent = run_once(seen, first_run)
        print(f"Done. Alerts sent: {sent}")
        return

    while True:
        run_once(seen, first_run)
        first_run = False
        time.sleep(POLL_INTERVAL_SECONDS)


if __name__ == "__main__":
    main()
