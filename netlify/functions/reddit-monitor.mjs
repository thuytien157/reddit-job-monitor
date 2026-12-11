const SUBREDDITS = ["forhire", "slavelabour", "freelance_forhire"];

const KEYWORDS = [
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
];

function decodeEntities(str = "") {
  return str
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&#x27;/g, "'")
    .replace(/&nbsp;/g, " ");
}

function stripHtml(raw = "") {
  return decodeEntities(raw.replace(/<[^>]+>/g, " "))
    .replace(/\s+/g, " ")
    .trim();
}

function escapeHtml(str = "") {
  return str
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function extractTag(block, tag) {
  const match = block.match(new RegExp(`<${tag}[^>]*>([\\s\\S]*?)<\\/${tag}>`, "i"));
  return match ? match[1].trim() : "";
}

function parseAtomEntries(xmlText, subreddit) {
  const entries = [];
  const entryRegex = /<entry>([\s\S]*?)<\/entry>/gi;
  let match;
  while ((match = entryRegex.exec(xmlText)) !== null) {
    const block = match[1];
    const id = extractTag(block, "id");
    const title = decodeEntities(extractTag(block, "title"));
    const updated = extractTag(block, "updated") || extractTag(block, "published");
    const linkMatch = block.match(/<link[^>]+href="([^"]+)"/i);
    const link = linkMatch ? decodeEntities(linkMatch[1]) : "";
    const contentRaw = extractTag(block, "content");
    const body = stripHtml(decodeEntities(contentRaw));
    entries.push({
      id: id || link,
      subreddit,
      title,
      body,
      link,
      timestamp: updated ? Date.parse(updated) : 0,
    });
  }
  return entries;
}

function matchHiringKeywords(post) {
  const titleLower = post.title.toLowerCase();
  if (
    titleLower.includes("[for hire]") ||
    (titleLower.includes("for hire") && !titleLower.includes("[hiring]"))
  ) {
    return [];
  }
  if (!titleLower.includes("[hiring]") && !titleLower.includes("hiring")) {
    return [];
  }

  const haystack = `${titleLower} ${post.body.toLowerCase()}`;
  return KEYWORDS.filter((kw) => haystack.includes(kw));
}

async function sendTelegram(token, chatId, post, matched) {
  const snippet =
    post.body.length > 260 ? `${post.body.slice(0, 260)}...` : post.body;
  const text =
    `🔥 <b>New Job in r/${escapeHtml(post.subreddit)}</b>\n` +
    `<b>${escapeHtml(post.title)}</b>\n\n` +
    `🏷 <b>Keywords:</b> <code>${escapeHtml(matched.slice(0, 6).join(", "))}</code>\n` +
    `📝 ${escapeHtml(snippet)}\n\n` +
    `👉 <a href="${escapeHtml(post.link)}">Open Post &amp; Message Client</a>`;

  const resp = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      chat_id: chatId,
      text,
      parse_mode: "HTML",
      disable_web_page_preview: true,
    }),
  });

  if (!resp.ok) {
    const errText = await resp.text();
    throw new Error(`Telegram ${resp.status}: ${errText}`);
  }
}

async function getRedditAccessToken(clientId, clientSecret) {
  const creds = Buffer.from(`${clientId}:${clientSecret}`).toString("base64");
  const resp = await fetch("https://www.reddit.com/api/v1/access_token", {
    method: "POST",
    headers: {
      Authorization: `Basic ${creds}`,
      "Content-Type": "application/x-www-form-urlencoded",
      "User-Agent": "node:tieenz-job-monitor:v1.0 (by /u/tieenz)",
    },
    body: "grant_type=client_credentials",
  });
  if (!resp.ok) {
    throw new Error(`Reddit OAuth ${resp.status}`);
  }
  const data = await resp.json();
  return data.access_token;
}

async function fetchSubredditOAuth(sub, accessToken) {
  const resp = await fetch(`https://oauth.reddit.com/r/${sub}/new.json?limit=25`, {
    headers: {
      Authorization: `Bearer ${accessToken}`,
      "User-Agent": "node:tieenz-job-monitor:v1.0 (by /u/tieenz)",
    },
  });
  if (!resp.ok) {
    throw new Error(`HTTP ${resp.status}`);
  }
  const json = await resp.json();
  return (json?.data?.children || []).map(({ data }) => ({
    id: data.id,
    subreddit: sub,
    title: data.title || "",
    body: (data.selftext || "").replace(/\s+/g, " ").trim(),
    link: `https://www.reddit.com${data.permalink || ""}`,
    timestamp: data.created_utc ? data.created_utc * 1000 : 0,
  }));
}

export default async (req) => {
  const url = new URL(req.url);
  const isTest = url.searchParams.get("test") === "1";
  const windowMinutes = Number(url.searchParams.get("window") || "6");
  const cutoffMs = Date.now() - windowMinutes * 60 * 1000;

  const token = process.env.TELEGRAM_BOT_TOKEN?.trim();
  const chatId = process.env.TELEGRAM_CHAT_ID?.trim();
  const isPing = url.searchParams.get("ping") === "1";

  if (!token || !chatId) {
    return Response.json(
      { ok: false, error: "Missing TELEGRAM_BOT_TOKEN or TELEGRAM_CHAT_ID env vars" },
      { status: 500 }
    );
  }

  if (isPing) {
    await sendTelegram(
      token,
      chatId,
      {
        subreddit: "test",
        title: "Telegram Bot Connected!",
        body: "Your Netlify Reddit Job Monitor is connected to Telegram.",
        link: "https://caocao1.netlify.app",
      },
      ["connected"]
    );
    return Response.json({ ok: true, mode: "ping", sent: 1 });
  }

  const results = [];
  const errors = [];
  let sentCount = 0;

  const redditClientId = process.env.REDDIT_CLIENT_ID?.trim();
  const redditClientSecret = process.env.REDDIT_CLIENT_SECRET?.trim();
  let accessToken = null;

  if (redditClientId && redditClientSecret) {
    try {
      accessToken = await getRedditAccessToken(redditClientId, redditClientSecret);
    } catch (err) {
      errors.push(`oauth: ${err.message}`);
    }
  }

  for (const sub of SUBREDDITS) {
    try {
      let posts = [];
      if (accessToken) {
        posts = await fetchSubredditOAuth(sub, accessToken);
      } else {
        const rssUrl = `https://www.reddit.com/r/${sub}/new/.rss?limit=25`;
        const resp = await fetch(rssUrl, {
          headers: {
            "User-Agent": "node:tieenz-job-monitor:v1.0 (by /u/tieenz)",
            Accept: "application/rss+xml, application/atom+xml, application/xml, text/xml",
          },
        });
        if (!resp.ok) {
          errors.push(`r/${sub}: HTTP ${resp.status}`);
          continue;
        }
        const xmlText = await resp.text();
        posts = parseAtomEntries(xmlText, sub);
      }

      for (const post of posts) {
        if (!isTest && post.timestamp && post.timestamp < cutoffMs) {
          continue;
        }
        const matched = matchHiringKeywords(post);
        if (matched.length === 0) continue;

        if (isTest && sentCount >= 2) break;

        await sendTelegram(token, chatId, post, matched);
        sentCount += 1;
        results.push({ subreddit: sub, title: post.title, keywords: matched });
      }
    } catch (err) {
      errors.push(`r/${sub}: ${err.message}`);
    }
  }

  return Response.json({
    ok: true,
    mode: isTest ? "test" : `last_${windowMinutes}_mins`,
    sent: sentCount,
    matches: results,
    errors,
  });
};
