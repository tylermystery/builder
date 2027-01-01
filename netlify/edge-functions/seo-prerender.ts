import type { Context, Config } from "@netlify/edge-functions";
import { WTFUN, brandDescription, shareBrand, shareCardUrl } from "../../utils/shareBrand.mjs";
import { hideAlcohol, isAlcoholItem } from "../../utils/ageGate.mjs";
import { richTextToPlain } from "../../utils/richText.mjs";

const SITE_NAME = "WTFun";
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
  storeIds: string[];
  pricingType: string;
};

type Brand = ReturnType<typeof shareBrand>;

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

function canonicalUrlFor(requestUrl: URL, itemId: string, brand: Brand): string {
  // The same page answers on every address of this project; only the brand's own should be indexed.
  const canonical = new URL(requestUrl.pathname, brand.siteUrl);
  if (!/^rec[A-Za-z0-9]{14}$/.test(itemId)) {
    canonical.searchParams.set("openItem", itemId);
  }
  return canonical.toString();
}

function generateStructuredData(item: PreviewItem, canonicalUrl: string, image: string, brand: Brand): string {
  const common = {
    "@context": "https://schema.org",
    name: item.name,
    description: richTextToPlain(item.description).slice(0, 500),
    image: [image],
    url: canonicalUrl,
  };
  if (item.itemType.toLowerCase() === "event" && item.startDate) {
    return JSON.stringify({
      ...common,
      "@type": "Event",
      startDate: item.startDate,
      eventStatus: "https://schema.org/EventScheduled",
      organizer: { "@type": "Organization", name: brand.name },
    }).replace(/</g, "\\u003c");
  }
  return JSON.stringify({
    ...common,
    "@type": "Product",
    brand: { "@type": "Organization", name: brand.name },
    category: item.categories.join(" > ") || undefined,
    // An item without a price is not free: leave the offer out.
    offers: item.price > 0
      ? {
        "@type": "Offer",
        price: item.price,
        priceCurrency: "USD",
        availability: item.status === "Available" || item.status === "Featured"
          ? "https://schema.org/InStock"
          : "https://schema.org/OutOfStock",
      }
      : undefined,
  }).replace(/</g, "\\u003c");
}

// Events saved before anyone named them have nothing to show in search results.
function isPlaceholder(item: PreviewItem & { ageGated?: boolean }): boolean {
  return Boolean(item.ageGated) || /^untitled\b/i.test(item.name.trim());
}

// The item in plain HTML, for crawlers that do not run the app's JavaScript.
function generateSummary(item: PreviewItem, brand: Brand): string {
  const links = brand === WTFUN
    ? `<a href="/site-index">See every shop and offering</a> · <a href="/shops/">Explore local businesses</a> · <a href="/">WTFun home</a>`
    : `<a href="${brand.siteUrl}/contact">Plan an event with ${escapeHtml(brand.name)}</a> · <a href="${brand.siteUrl}${brand.appPath}">See every activity</a> · <a href="${brand.siteUrl}/">${escapeHtml(brand.name)} home</a>`;
  return `<noscript id="page-summary">
        <h1>${escapeHtml(item.name)}</h1>
        ${item.imageUrl ? `<img src="${escapeHtml(item.imageUrl)}" alt="${escapeHtml(item.name)}" width="600">` : ""}
        <p style="white-space:pre-line">${escapeHtml(richTextToPlain(item.description))}</p>
        ${item.startDate ? `<p>Date: ${escapeHtml(item.startDate)}</p>` : ""}
        ${item.price > 0 ? `<p>Price: from $${escapeHtml(item.price)}</p>` : ""}
        ${item.categories.length ? `<p>Categories: ${escapeHtml(item.categories.join(", "))}</p>` : ""}
        <p>${links}</p>
    </noscript>`;
}

// A 21+ listing says nothing about itself until the app has asked for a date of birth.
function withAgeGate(item: PreviewItem): PreviewItem & { ageGated?: boolean } {
  const fields = { Name: item.name, Description: item.description, "Item Type": item.itemType };
  if (!isAlcoholItem({ fields })) return { ...item, description: hideAlcohol(item.description) as string };
  return { ...item, ageGated: true, name: "21+ listing", description: "This listing is for guests 21 and over. Enter your date of birth to see it.",
    price: 0, imageUrl: null, categories: [], startDate: null, itemType: "Product" };
}

function generateMetaTags(item: PreviewItem, canonicalUrl: string, brand: Brand): string {
  const isWtfun = brand === WTFUN;
  const title = isWtfun ? `${item.name} | ${SITE_NAME} Community Experience` : `${item.name} | ${brand.name}`;
  const cleanDesc = richTextToPlain(item.description || DEFAULT_DESCRIPTION).replace(/\s+/g, " ").slice(0, 130);
  const socialDescription = isWtfun
    ? `${cleanDesc}... · Explore community ideas, suggest variations, add photos, and vote with democratic emoji reactions on ${SITE_NAME}.`
    : brandDescription(brand, { ...item, description: item.description === DEFAULT_DESCRIPTION ? "" : item.description });
  const dynamicImage = shareCardUrl(item.imageUrl || DEFAULT_IMAGE, item, brand);
  const imageAlt = isWtfun
    ? `${item.name} on ${SITE_NAME} - Community Ideas & Collaborative Planning`
    : `${item.name} with ${brand.name}`;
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
    <meta property="og:site_name" content="${escapeHtml(brand.name)}">

    <meta name="twitter:card" content="summary_large_image">
    <meta name="twitter:url" content="${escapeHtml(canonicalUrl)}">
    <meta name="twitter:title" content="${escapeHtml(title)}">
    <meta name="twitter:description" content="${escapeHtml(socialDescription)}">
    <meta name="twitter:image" content="${escapeHtml(dynamicImage)}">
    <meta name="twitter:image:alt" content="${escapeHtml(imageAlt)}">

    <meta name="robots" content="${isPlaceholder(item) ? "noindex" : "index"}, follow">
    ${item.categories.length ? `<meta name="keywords" content="${escapeHtml(item.categories.join(", "))}">` : ""}
    <script type="application/ld+json">${generateStructuredData(item, canonicalUrl, dynamicImage, brand)}</script>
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

  const brand = shareBrand(item.storeIds, item.categories);
  const shown = withAgeGate(item);
  const canonicalUrl = canonicalUrlFor(requestUrl, itemId, brand);
  const html = removeConflictingMetadata(await response.text());
  const modifiedHtml = html.replace(
    /<head([^>]*)>/i,
    (_match, attributes) => `<head${attributes}>\n${generateMetaTags(shown, canonicalUrl, brand)}`,
  ).replace(
    /<noscript id="page-summary">.*?<\/noscript>/s,
    () => generateSummary(shown, brand),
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
