import type { Context, Config } from "@netlify/edge-functions";

const SITE_NAME = "WTFun";
const SITE_URL = "https://whatthefun.wtf";
const DEFAULT_IMAGE =
  "https://res.cloudinary.com/daedqizre/image/upload/c_fill,g_auto,w_1200,h_630,f_jpg,q_auto/ww71meppejsewxsxr4x7.jpg";
const DEFAULT_DESCRIPTION =
  "Discover and plan amazing events and activities with WTFun.";

type PreviewItem = {
  id: string;
  name: string;
  description: string;
  price: number;
  imageUrl: string | null;
  imageType: string;
  categories: string[];
  status: string;
  itemType: string;
  startDate: string | null;
};

function escapeHtml(value: unknown): string {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#039;");
}

function validItemId(value: unknown): value is string {
  return typeof value === "string" && /^[A-Za-z0-9._:-]{3,200}$/.test(value);
}

function extractItemId(url: URL): string | null {
  const explicit = url.searchParams.get("openItem");
  if (validItemId(explicit)) return explicit;

  const slug = url.pathname.replace(/^\/item\//, "");
  const recordMatch = slug.match(/rec[A-Za-z0-9]{14}$/);
  if (recordMatch) return recordMatch[0];
  const publicMatch = slug.match(/public-\d+$/);
  if (publicMatch) return publicMatch[0];
  const generatedMatch = slug.match(
    /(?:ai-(?:child|search|presentation)-[A-Za-z0-9._:-]+|manual-(?:add|presentation)-[A-Za-z0-9._:-]+|solution-[A-Za-z0-9._:-]+)$/,
  );
  return generatedMatch?.[0] || null;
}

// null means the item does not exist; "unavailable" means it could not be checked.
async function fetchPreviewItem(origin: string, itemId: string): Promise<PreviewItem | null | "unavailable"> {
  try {
    const endpoint = new URL("/api/item-preview", origin);
    endpoint.searchParams.set("itemId", itemId);
    const response = await fetch(endpoint, {
      headers: { accept: "application/json" },
    });
    if (response.status === 404) return null;
    if (!response.ok) return "unavailable";
    const data = await response.json() as { item?: PreviewItem };
    return data.item || null;
  } catch (error) {
    console.error("[SEO Prerender] Preview API error:", error);
    return "unavailable";
  }
}

function canonicalUrlFor(requestUrl: URL, itemId: string): string {
  // The same page also answers on the netlify.app address; only one should be indexed.
  const canonical = new URL(requestUrl.pathname, SITE_URL);
  if (!/^rec[A-Za-z0-9]{14}$/.test(itemId)) {
    canonical.searchParams.set("openItem", itemId);
  }
  return canonical.toString();
}

function generateStructuredData(item: PreviewItem, canonicalUrl: string, image: string): string {
  const common = {
    "@context": "https://schema.org",
    name: item.name,
    description: item.description.slice(0, 500),
    image: [image],
    url: canonicalUrl,
  };
  if (item.itemType.toLowerCase() === "event" && item.startDate) {
    return JSON.stringify({
      ...common,
      "@type": "Event",
      startDate: item.startDate,
      eventStatus: "https://schema.org/EventScheduled",
      organizer: { "@type": "Organization", name: SITE_NAME },
    }).replace(/</g, "\\u003c");
  }
  return JSON.stringify({
    ...common,
    "@type": "Product",
    brand: { "@type": "Organization", name: SITE_NAME },
    category: item.categories.join(" > ") || undefined,
    offers: {
      "@type": "Offer",
      price: item.price,
      priceCurrency: "USD",
      availability: item.status === "Available" || item.status === "Featured"
        ? "https://schema.org/InStock"
        : "https://schema.org/OutOfStock",
    },
  }).replace(/</g, "\\u003c");
}

function buildDynamicSocialCardUrl(
  rawImageUrl: string | null,
  itemName: string,
  price: number,
  categories: string[] = [],
): string {
  const baseImage = rawImageUrl || DEFAULT_IMAGE;
  if (!baseImage.includes("res.cloudinary.com") || !baseImage.includes("/upload/")) {
    return baseImage;
  }

  const [prefix, suffix] = baseImage.split("/upload/", 2);
  if (!prefix || !suffix) return baseImage;

  const parts = suffix.split("/");
  while (
    parts.length > 1 &&
    /^(?:[a-z]{1,3}_[^/]+)(?:,[a-z]{1,3}_[^/]+)*$/i.test(parts[0])
  ) {
    parts.shift();
  }
  const publicPath = parts.join("/");

  // Clean title for Cloudinary text overlay (no commas, slashes, or special delimiter chars)
  const cleanTitle = encodeURIComponent(
    itemName
      .replace(/[^a-zA-Z0-9\s!?-]/g, " ")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 36)
  );

  const priceTag = price > 0 ? `$${Math.round(price)}` : "Free Experience";
  const catTag = categories && categories[0] ? `${categories[0].replace(/[^a-zA-Z0-9\s-]/g, "")} - ` : "";
  const subtitle = encodeURIComponent(
    `${catTag}${priceTag} - Community Ideas Variations and Voting`.replace(/[^a-zA-Z0-9\s!?-]/g, "").slice(0, 48)
  );

  const transforms = [
    "c_fill,g_auto,w_1200,h_630,f_jpg,q_auto",
    "e_gradient_fade,y_-0.45,b_rgb:0e1117",
    `l_text:Arial_48_bold:${cleanTitle},co_rgb:ffffff,g_south_west,x_60,y_92`,
    `l_text:Arial_24:${subtitle},co_rgb:ffd166,g_south_west,x_60,y_46`,
  ].join("/");

  return `${prefix}/upload/${transforms}/${publicPath}`;
}

// Events saved before anyone named them have nothing to show in search results.
function isPlaceholder(item: PreviewItem): boolean {
  return /^untitled\b/i.test(item.name.trim());
}

// The item in plain HTML, for crawlers that do not run the app's JavaScript.
function generateSummary(item: PreviewItem): string {
  return `<noscript id="page-summary">
        <h1>${escapeHtml(item.name)}</h1>
        ${item.imageUrl ? `<img src="${escapeHtml(item.imageUrl)}" alt="${escapeHtml(item.name)}" width="600">` : ""}
        <p style="white-space:pre-line">${escapeHtml(item.description)}</p>
        ${item.startDate ? `<p>Date: ${escapeHtml(item.startDate)}</p>` : ""}
        ${item.price > 0 ? `<p>Price: from $${escapeHtml(item.price)}</p>` : ""}
        ${item.categories.length ? `<p>Categories: ${escapeHtml(item.categories.join(", "))}</p>` : ""}
        <p><a href="/site-index">See every shop and offering</a> · <a href="/shops/">Explore local businesses</a> · <a href="/">WTFun home</a></p>
    </noscript>`;
}

function generateMetaTags(item: PreviewItem, canonicalUrl: string): string {
  const title = `${item.name} | ${SITE_NAME} Community Experience`;
  const cleanDesc = (item.description || DEFAULT_DESCRIPTION).replace(/\s+/g, " ").slice(0, 130);
  const socialDescription = `${cleanDesc}... · Explore community ideas, suggest variations, add photos, and vote with democratic emoji reactions on ${SITE_NAME}.`;
  const dynamicImage = buildDynamicSocialCardUrl(item.imageUrl, item.name, item.price, item.categories);
  const imageAlt = `${item.name} on ${SITE_NAME} - Community Ideas & Collaborative Planning`;
  const ogType = item.itemType.toLowerCase() === "event" ? "event" : "product";

  return `
    <title>${escapeHtml(title)}</title>
    <meta name="title" content="${escapeHtml(title)}">
    <meta name="description" content="${escapeHtml(socialDescription)}">
    <link rel="canonical" href="${escapeHtml(canonicalUrl)}">

    <meta property="og:type" content="${ogType}">
    <meta property="og:url" content="${escapeHtml(canonicalUrl)}">
    <meta property="og:title" content="${escapeHtml(title)}">
    <meta property="og:description" content="${escapeHtml(socialDescription)}">
    <meta property="og:image" content="${escapeHtml(dynamicImage)}">
    <meta property="og:image:secure_url" content="${escapeHtml(dynamicImage)}">
    <meta property="og:image:type" content="image/jpeg">
    <meta property="og:image:width" content="1200">
    <meta property="og:image:height" content="630">
    <meta property="og:image:alt" content="${escapeHtml(imageAlt)}">
    <meta property="og:site_name" content="${SITE_NAME}">

    <meta name="twitter:card" content="summary_large_image">
    <meta name="twitter:url" content="${escapeHtml(canonicalUrl)}">
    <meta name="twitter:title" content="${escapeHtml(title)}">
    <meta name="twitter:description" content="${escapeHtml(socialDescription)}">
    <meta name="twitter:image" content="${escapeHtml(dynamicImage)}">
    <meta name="twitter:image:alt" content="${escapeHtml(imageAlt)}">

    <meta name="robots" content="${isPlaceholder(item) ? "noindex" : "index"}, follow">
    ${item.categories.length ? `<meta name="keywords" content="${escapeHtml(item.categories.join(", "))}">` : ""}
    <script type="application/ld+json">${generateStructuredData(item, canonicalUrl, dynamicImage)}</script>
  `;
}

function generatePlanMetaTags(sessionId: string, canonicalUrl: string): string {
  const title = `Collaborative Event Plan | ${SITE_NAME}`;
  const description =
    `Join this interactive group plan on ${SITE_NAME}. React with democratic emojis, suggest variations, discuss activities, and build group packages together.`;
  const ogImage =
    "https://res.cloudinary.com/daedqizre/image/upload/c_fill,g_auto,w_1200,h_630,f_jpg,q_auto/e_gradient_fade,y_-0.45,b_rgb:0e1117/l_text:Arial_48_bold:Collaborative%20Event%20Plan,co_rgb:ffffff,g_south_west,x_60,y_92/l_text:Arial_24:Vote%20-%20Discuss%20-%20Suggest%20Variations%20and%20Book,co_rgb:ffd166,g_south_west,x_60,y_46/ww71meppejsewxsxr4x7.jpg";

  return `
    <title>${escapeHtml(title)}</title>
    <meta name="title" content="${escapeHtml(title)}">
    <meta name="description" content="${escapeHtml(description)}">
    <link rel="canonical" href="${escapeHtml(canonicalUrl)}">

    <meta property="og:type" content="website">
    <meta property="og:url" content="${escapeHtml(canonicalUrl)}">
    <meta property="og:title" content="${escapeHtml(title)}">
    <meta property="og:description" content="${escapeHtml(description)}">
    <meta property="og:image" content="${escapeHtml(ogImage)}">
    <meta property="og:image:secure_url" content="${escapeHtml(ogImage)}">
    <meta property="og:image:type" content="image/jpeg">
    <meta property="og:image:width" content="1200">
    <meta property="og:image:height" content="630">
    <meta property="og:image:alt" content="Collaborative Event Plan on WTFun">
    <meta property="og:site_name" content="${SITE_NAME}">

    <meta name="twitter:card" content="summary_large_image">
    <meta name="twitter:url" content="${escapeHtml(canonicalUrl)}">
    <meta name="twitter:title" content="${escapeHtml(title)}">
    <meta name="twitter:description" content="${escapeHtml(description)}">
    <meta name="twitter:image" content="${escapeHtml(ogImage)}">
    <meta name="robots" content="noindex, follow">
  `;
}

function removeConflictingMetadata(html: string): string {
  return html
    .replace(/<title[^>]*>.*?<\/title>/gis, "")
    .replace(/<link[^>]+rel=["']canonical["'][^>]*>/gi, "")
    .replace(/<meta[^>]+(?:name|property)=["'](?:title|description|keywords|robots|og:[^"']+|twitter:[^"']+)["'][^>]*>/gi, "")
    .replace(/<script[^>]+type=["']application\/ld\+json["'][^>]*>.*?<\/script>/gis, "");
}

function isCrawler(userAgent: string): boolean {
  const crawlerPatterns = [
    "googlebot", "bingbot", "facebookexternalhit", "twitterbot", "linkedinbot",
    "whatsapp", "telegram", "discordbot", "slackbot", "skypeuripreview",
    "pinterest", "redditbot", "applebot", "embedly",
    "gptbot", "oai-searchbot", "chatgpt-user", "claudebot", "claude-user", "claude-searchbot",
    "perplexitybot", "perplexity-user", "duckduckbot", "ccbot", "amazonbot", "google-inspectiontool",
  ];
  const normalized = userAgent.toLowerCase();
  return crawlerPatterns.some((pattern) => normalized.includes(pattern));
}

export default async function handler(req: Request, context: Context): Promise<Response> {
  const requestUrl = new URL(req.url);
  if (!requestUrl.pathname.startsWith("/item/")) return context.next();
  const itemId = extractItemId(requestUrl);
  if (!itemId) return context.next();

  const [response, item] = await Promise.all([
    context.next(),
    fetchPreviewItem(requestUrl.origin, itemId),
  ]);
  const contentType = response.headers.get("content-type") || "";
  if (!contentType.includes("text/html")) return response;
  if (item === "unavailable") {
    return isCrawler(req.headers.get("user-agent") || "")
      ? new Response("Temporarily unavailable", {
        status: 503,
        headers: { "retry-after": "300", "cache-control": "no-store" },
      })
      : response;
  }
  if (!item) {
    return isCrawler(req.headers.get("user-agent") || "")
      ? new Response("Not Found", { status: 404 })
      : response;
  }

  const canonicalUrl = canonicalUrlFor(requestUrl, itemId);
  const html = removeConflictingMetadata(await response.text());
  const modifiedHtml = html.replace(
    /<head([^>]*)>/i,
    (_match, attributes) => `<head${attributes}>\n${generateMetaTags(item, canonicalUrl)}`,
  ).replace(
    /<noscript id="page-summary">.*?<\/noscript>/s,
    () => generateSummary(item),
  ).replace(
    // The full directory belongs to the homepage; item pages keep the link to it.
    /<!-- home-directory:start -->.*?<!-- home-directory:end -->/s,
    "",
  );
  const headers = new Headers(response.headers);
  headers.set("content-type", "text/html; charset=utf-8");
  headers.set(
    "cache-control",
    isCrawler(req.headers.get("user-agent") || "")
      ? "public, max-age=3600, stale-while-revalidate=86400"
      : "private, no-cache",
  );
  return new Response(modifiedHtml, { status: response.status, headers });
}

export const config: Config = {
  path: "/item/*",
};
