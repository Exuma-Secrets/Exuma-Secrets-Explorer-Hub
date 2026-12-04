import assert from "node:assert/strict";
import { passportDirectory } from "./passport-directory-check.mjs";

const origin = "https://exumasecretsapp.com";
const mapHost = "[data-passport-map]";
const coastPath = mapHost + " .leaflet-overlay-pane svg path";
const defaultTimeout = 12_000;

async function passportMap(page) {
  const map = page.locator(mapHost);
  await map.waitFor({ state: "visible" });
  await map.scrollIntoViewIfNeeded();
  await page.waitForFunction(
    (selector) => (document.querySelector(selector)?.getAttribute("d")?.length ?? 0) > 30,
    coastPath,
    { timeout: defaultTimeout },
  );
  const pinCount = await map.locator(".passport-map-pin").count();
  const coordinateGroups = await page.locator("[data-passport-place]").evaluateAll(rows =>
    new Set(rows.filter(row => ["exact", "area"].includes(row.dataset.pinStatus))
      .map(row => row.dataset.latitude + "," + row.dataset.longitude)).size);
  assert.ok(coordinateGroups > 0 && pinCount === coordinateGroups,
    "Expected a marker for each distinct Passport map point.");
  assert.equal(await map.locator(".leaflet-tile").count(), 0, "Raster tile images reappeared on the Passport map.");

  const initialCoast = await page.locator(coastPath).getAttribute("d");
  await map.getByRole("button", { name: "Zoom in", exact: true }).click();
  await page.waitForFunction(
    ({ selector, original }) => {
      const path = document.querySelector(selector)?.getAttribute("d");
      return Boolean(path && path !== original);
    },
    { selector: coastPath, original: initialCoast },
    { timeout: defaultTimeout },
  );

  for (const [title, status] of [["Tropic of Cancer Beach", "exact"], ["Elizabeth Harbour", "area"]]) {
    await page.getByRole("searchbox", { name: "Find a place" }).fill(title);
    const row = page.locator(`[data-passport-place][data-pin-status="${status}"]`)
      .filter({ has: page.getByRole("heading", { name: title, exact: true }) });
    const primary = await row.locator("[data-place-primary]").getAttribute("href");
    assert.match(primary ?? "", /^\/place\/[1-9]\d*$/);
    await row.getByRole("button", { name: "Show on map", exact: true }).click();
    const popup = map.locator(".leaflet-popup-content");
    await popup.getByText(title, { exact: true }).waitFor();
    await popup.locator(`a[href="${primary}"]`).waitFor();
  }
}

async function groceryFilter(page) {
  const area = "Hoopers Bay";
  const pickArea = page.getByRole("combobox", { name: "Area" });
  await pickArea.selectOption({ label: area });
  await Promise.all([
    page.waitForURL((url) => url.origin === origin &&
      url.pathname === "/groceries-in-exuma" && url.searchParams.get("area") === area),
    page.getByRole("button", { name: "Show branches" }).click(),
  ]);
  const results = page.getByRole("region", { name: "Branches in Hoopers Bay" });
  await results.getByRole("article", { name: /Smitty/i }).waitFor();
  await results.getByRole("article", { name: "Exuma Markets Hoopers Bay" }).waitFor();
  const branchCount = await results.getByRole("article").count();
  assert.ok(branchCount >= 2, "Expected the Hoopers Bay grocery branch listings.");
  return "Selected Hoopers Bay in the area filter and confirmed " + branchCount +
    " branch results, including Smittys Convenience and Exuma Markets Hoopers Bay.";
}

async function readPublicReviewJson(page, path, { status = 200, noStore = false } = {}) {
  const response = await page.request.get(origin + path, {
    maxRedirects: 0, timeout: defaultTimeout, headers: { Accept: "application/json" },
  });
  try {
    assert.equal(response.status(), status, "Unexpected public review response status for " + path);
    if (status !== 200) return null;
    const headers = response.headers();
    assert.match(headers["content-type"] ?? "", /^application\/json\b/i);
    if (noStore) assert.match(headers["cache-control"] ?? "", /\bno-store\b/i);
    return await response.json();
  } finally {
    await response.dispose();
  }
}

export async function publicReviewRatings(page) {
  const placeId = 52;
  const missingPlaceId = 2147483647;
  const [summary, reviews, legacy] = await Promise.all([
    readPublicReviewJson(page, "/api/reviews/public-summary/" + placeId),
    readPublicReviewJson(page, "/api/reviews/poi/" + placeId),
    readPublicReviewJson(page, "/api/reviews/rating/" + placeId),
    readPublicReviewJson(page, "/api/reviews/public-summary/" + missingPlaceId, { status: 404 }),
  ]);
  assert.ok(summary && typeof summary === "object" && !Array.isArray(summary),
    "Expected a public review summary object.");
  assert.deepEqual(Object.keys(summary).sort(), [
    "audience", "available", "average", "complete", "contract", "poiId", "ratingCount", "reviewCount", "textOnlyCount",
  ], "Unexpected fields in the public review summary.");
  assert.equal(summary.contract, "anonymous-public-reviews-v1");
  assert.equal(summary.poiId, placeId);
  assert.equal(summary.audience, "anonymous");
  assert.equal(summary.complete, true);
  assert.equal(summary.available, true);

  assert.ok(Array.isArray(reviews), "Expected the legacy public review list.");
  const ids = new Set();
  const scores = [];
  let textOnlyCount = 0;
  for (const review of reviews) {
    const id = String(review?.id);
    assert.ok(/^[1-9]\d*$/.test(id) && !ids.has(id) && review.poiId === placeId,
      "The public review list contains an invalid or duplicate review.");
    ids.add(id);
    assert.ok(review.moderationStatus === "approved" && !review.flagged,
      "The public review list contains a review that is not approved.");
    if (review.rating == null && typeof review.comment === "string" && review.comment.trim()) {
      textOnlyCount += 1;
      continue;
    }
    const score = Number(review.rating);
    assert.ok((typeof review.rating === "number" || typeof review.rating === "string") &&
      Number.isInteger(score) && score >= 1 && score <= 5, "The public review list contains an invalid rating.");
    scores.push(score);
  }

  const sum = scores.reduce((total, score) => total + score, 0);
  const average = digits => {
    const scale = 10 ** digits;
    return scores.length ? Math.round(sum * scale / scores.length) / scale : null;
  };
  assert.equal(summary.average, average(1), "The compact rating does not agree with approved reviews.");
  assert.equal(summary.ratingCount, scores.length);
  assert.equal(summary.textOnlyCount, textOnlyCount);
  assert.equal(summary.reviewCount, reviews.length);

  assert.ok(legacy && typeof legacy === "object" && !Array.isArray(legacy),
    "Expected the legacy rating response.");
  assert.deepEqual(Object.keys(legacy).sort(), ["avgRating", "reviewCount"], "Unexpected legacy rating fields.");
  assert.equal(legacy.reviewCount, reviews.length);
  const legacyAverage = legacy.avgRating;
  assert.ok(legacyAverage === null || typeof legacyAverage === "number" ||
    typeof legacyAverage === "string" && /^[1-5](?:\.\d{1,2})?$/.test(legacyAverage),
    "Expected the legacy average rating as a number, decimal string, or null.");
  assert.equal(legacyAverage === null ? null : Number(legacyAverage), average(2),
    "The legacy rating does not agree with approved reviews.");
}

export async function publicReviewSearch(page) {
  const placeId = 52;
  const search = async query => {
    const path = "/api/search/reviews?" + new URLSearchParams({ q: query });
    const result = await readPublicReviewJson(page, path, { noStore: true });
    assert.ok(Array.isArray(result?.items) && result.items.length <= 20 && result.indexing === false,
      "Expected a completed, bounded public review search.");
    return result.items;
  };
  const [original, lowercase, literal, short, reviews] = await Promise.all([
    search("Haulover Bay"),
    search("  haulover bay  "),
    search("%%"),
    search("%"),
    readPublicReviewJson(page, "/api/reviews/poi/" + placeId, { noStore: true }),
  ]);
  assert.ok(Array.isArray(reviews), "Expected the approved public review list.");
  const approvedIds = new Set(reviews.filter(review =>
    review?.moderationStatus === "approved" && !review.flagged && review.poiId === placeId).map(review => review.id));

  const keys = items => items.map(item => {
    assert.ok((item?.type === "poi" || item?.type === "product") && Number.isSafeInteger(item.id) &&
      item.id > 0 && Number.isSafeInteger(item.targetId) && item.targetId > 0, "Invalid public search result.");
    if (item.type === "poi" && item.targetId === placeId) {
      assert.ok(approvedIds.has(item.id), "Search returned a review outside the approved place list.");
    }
    return item.type + ":" + item.targetId + ":" + item.id;
  }).sort();
  const originalKeys = keys(original);
  const lowercaseKeys = keys(lowercase);
  assert.ok(new Set(originalKeys).size === originalKeys.length &&
    originalKeys.join(",") === lowercaseKeys.join(","), "Review search changed with case or surrounding spaces.");
  keys(literal);
  assert.ok(literal.every(item => [item.targetName, item.text, item.userName].some(value =>
    typeof value === "string" && value.includes("%%"))), "Review search treated a percent sign as a wildcard.");
  assert.equal(short.length, 0, "A one-character review search should return no results.");
}

const episodes = [
  { id: "8cb49ca4426338160baf", title: "Little Exuma: One Beach, One Good Lunch" },
  { id: "b322fc57227908e5abc0", title: "The Swirly Sea of Exuma" },
];

async function podcastPlayback(page) {
  const played = [];
  for (const { id, title } of episodes) {
    const selector = "audio[src='/podcast/audio/" + id + "']";
    const player = page.locator(selector);
    await player.waitFor({ state: "visible" });
    await player.scrollIntoViewIfNeeded();
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        const startedAt = await player.evaluate(async (audio) => {
          audio.muted = true;
          if (audio.error) audio.load();
          let timer;
          try {
            const started = await Promise.race([
              audio.play().then(() => true, () => false),
              new Promise(resolve => { timer = setTimeout(() => resolve(false), 20_000); }),
            ]);
            return started ? audio.currentTime : null;
          } finally {
            clearTimeout(timer);
          }
        });
        assert.notEqual(startedAt, null, title + " could not start decoding.");
        const result = await page.waitForFunction(({ selector, start }) => {
          const audio = document.querySelector(selector);
          if (!audio) return false;
          if (audio.error) return { failed: true };
          if (!audio.paused && audio.readyState >= 2 && audio.currentTime >= start + 0.25) {
            return { played: true };
          }
          return false;
        }, { selector, start: startedAt }, { timeout: 8_000 });
        assert.equal((await result.jsonValue()).played, true, title + " failed during playback.");
        played.push(title);
        break;
      } catch (error) {
        if (attempt === 1) throw error;
        await player.evaluate(audio => { audio.pause(); audio.load(); });
      } finally {
        await player.evaluate(audio => audio.pause()).catch(() => {});
      }
    }
  }
  return "Both podcast players loaded media and advanced playback time. " + played.join(" and ") + ".";
}

async function publisherPodcastFeed(page) {
  const url = origin + "/podcast/feed.xml";
  await page.getByText("Follow in a podcast app", { exact: true }).click();
  assert.equal(await page.getByLabel("Podcast feed link", { exact: true }).inputValue(), url);
  const response = await page.request.get(url, { maxRedirects: 0, timeout: defaultTimeout });
  try {
    assert.equal(response.status(), 200);
    assert.match(response.headers()["content-type"] ?? "", /^application\/rss\+xml\b/i);
    const feed = await page.evaluate((xml) => {
      const doc = new DOMParser().parseFromString(xml, "application/xml");
      const entries = [...doc.querySelectorAll("rss > channel > item")];
      return {
        self: doc.getElementsByTagNameNS("http://www.w3.org/2005/Atom", "link")[0]?.getAttribute("href") ?? null,
        keys: entries.map(item => item.querySelector("guid")?.textContent ?? ""),
        mediaValid: entries.every(item => {
          const media = item.querySelector("enclosure");
          return media && /^https:\/\/muse\.ai\/podcasts\//.test(media.getAttribute("url") ?? "") &&
            media.getAttribute("type") === "audio/mpeg" && /^[1-9]\d*$/.test(media.getAttribute("length") ?? "");
        }),
      };
    }, await response.text());
    assert.equal(feed.self, url);
    assert.ok(feed.mediaValid && feed.keys.length >= 2 && feed.keys.every(Boolean) &&
      new Set(feed.keys).size === feed.keys.length, "Expected the existing episodes and their distinct stable GUIDs.");
  } finally {
    await response.dispose();
  }
}

async function checkoutGate(page) {
  const productPath = "/shop/travel-guide";
  const checkoutPath = "/api/travel-guide/checkout";
  const buy = page.getByRole("button", { name: "Buy & download" });
  await buy.waitFor({ state: "visible" });
  assert.ok(await buy.isEnabled(), "The guide purchase button is disabled.");
  const form = await buy.evaluate((button) => ({
    action: button.formAction && button.hasAttribute("formaction") ? button.formAction : button.form?.action,
    method: button.formMethod && button.hasAttribute("formmethod") ? button.formMethod : button.form?.method,
  }));
  assert.equal(form.action, origin + checkoutPath, "The guide purchase form action changed.");
  assert.equal(form.method, "post", "The guide purchase form method changed.");

  // Check only the anonymous gate. Never submit identity or payment information or follow a payment redirect.
  const gate = await page.request.post(origin + checkoutPath, {
    headers: { Origin: origin },
    maxRedirects: 0,
    timeout: defaultTimeout,
  });
  try {
    assert.equal(gate.status(), 303, "Anonymous guide checkout did not return a 303 sign-in redirect.");
    const location = gate.headers().location;
    assert.ok(location, "Anonymous checkout sent no redirect URL.");
    const destination = new URL(location, origin);
    assert.equal(destination.origin + destination.pathname, origin + "/sign-in", "Unexpected checkout redirect.");
    assert.equal(destination.searchParams.get("redirect_url"), productPath, "Sign-in does not return to the guide.");
  } finally {
    await gate.dispose();
  }

  return "The visible Buy & download form uses the guide checkout endpoint. Anonymous checkout redirected to sign-in with a return link to the guide.";
}

async function tripDraftSignIn(page) {
  const planner = page.getByRole("region", { name: "Build a trip with AI" });
  await planner.getByRole("button", { name: "Build my draft" }).waitFor();
  assert.equal(await planner.getByRole("button", { name: "Save this trip" }).isVisible(), false,
    "The save action was visible before a draft was created.");
  const gate = await page.request.post(origin + "/api/ai-trip-planner/draft", {
    data: {},
    headers: { Origin: origin },
    maxRedirects: 0,
    timeout: defaultTimeout,
  });
  try {
    assert.equal(gate.status(), 401, "Anonymous draft generation did not require sign-in.");
    assert.equal((await gate.json()).code, "AUTH_REQUIRED", "The planner returned an unexpected sign-in response.");
  } finally {
    await gate.dispose();
  }
  return "The interactive planner loaded. Draft generation requires an account and saving is available after review.";
}

async function newsletterSignup(page) {
  const signup = page.getByRole("region", { name: "Join the newsletter" });
  await signup.getByRole("checkbox", { name: /email me exuma insider/i }).waitFor();
  const issue = page.getByRole("link", { name: "An Exuma trip with room for the weather" });
  const response = await page.request.get(origin + await issue.getAttribute("href"), { timeout: defaultTimeout });
  try {
    assert.equal(response.status(), 200, "The first newsletter issue failed to load.");
    assert.match(await response.text(), /An Exuma trip with room for the weather/);
  } finally {
    await response.dispose();
  }
  return "The opt-in form was ready and the public first issue loaded.";
}

export async function passportMediaAvailability(page) {
  const response = await page.request.get(origin + "/account/passport/catalog.json", {
    maxRedirects: 0, timeout: defaultTimeout,
  });
  let stamps;
  try {
    assert.equal(response.status(), 200, "The browser Passport catalog did not load.");
    stamps = await response.json();
  } finally {
    await response.dispose();
  }

  assert.ok(Array.isArray(stamps) && stamps.length >= 67, "The Passport catalog lost published stamps.");
  const ids = new Set();
  for (const stamp of stamps) {
    assert.match(stamp.id ?? "", /^[a-z0-9]+(?:-[a-z0-9]+)*$/);
    assert.ok(!ids.has(stamp.id), "The film catalog lists a stamp twice.");
    assert.equal(stamp.hasFilm, true, "A published stamp film is missing from private storage.");
    ids.add(stamp.id);
  }

  const samples = ["allens-cay", "george-town-straw-market", "da-sand-bar"];
  assert.ok(samples.every(id => ids.has(id)), "A monitored Passport film disappeared.");
  const routes = samples.flatMap(id => [
    "/passport-preview/media/" + id + ".webp",
    "/passport-preview/media/" + id + ".mp4",
    "/api/passport/media/v2/artwork/" + id,
    "/api/passport/media/v2/films/" + id,
  ]);
  for (const route of routes) {
    const media = await page.request.head(origin + route, { maxRedirects: 0, timeout: defaultTimeout });
    try {
      const headers = media.headers();
      assert.equal(media.status(), 404, "A signed-out request reached a protected Passport asset.");
      assert.match(headers["cache-control"] ?? "", /\bprivate\b/i);
      assert.match(headers["cache-control"] ?? "", /\bno-store\b/i);
      assert.equal(headers.location, undefined, "A protected Passport asset redirected while signed out.");
    } finally {
      await media.dispose();
    }
  }
}

export async function passportAdminReadinessGate(page) {
  const url = origin + "/api/admin/passport/readiness";
  const checks = [
    { status: 401, error: "Sign in to view Passport readiness.", headers: { Accept: "application/json" } },
    {
      status: 403, error: "Open Passport administration directly from Exuma Secrets.",
      headers: { Accept: "application/json", Origin: "https://example.invalid" },
    },
  ];
  for (const check of checks) {
    const response = await page.request.get(url, {
      headers: check.headers, maxRedirects: 0, timeout: defaultTimeout,
    });
    try {
      // Ignore unexpected response bodies and keep private values out of diagnostics.
      assert.ok(response.status() === check.status, "Passport readiness did not return the expected anonymous status.");
      const headers = response.headers();
      const cache = (headers["cache-control"] ?? "").toLowerCase().split(",").map(value => value.trim());
      const robots = (headers["x-robots-tag"] ?? "").toLowerCase().split(",").map(value => value.trim());
      assert.ok(cache.includes("private") && cache.includes("no-store") && !cache.includes("public"),
        "Passport readiness errors must be private and no-store.");
      assert.ok(robots.includes("noindex"), "Passport readiness errors must be noindex.");
      const mediaType = (headers["content-type"] ?? "").split(";", 1)[0].trim().toLowerCase();
      assert.ok(!headers.location && mediaType === "application/json",
        "Passport readiness must return a JSON error without redirecting.");
      const body = await response.json();
      assert.ok(body && typeof body === "object" && !Array.isArray(body) &&
        Object.keys(body).length === 1 && Object.hasOwn(body, "error") && body.error === check.error,
        "Passport readiness returned an unexpected error envelope.");
    } finally {
      await response.dispose();
    }
  }
}

const suite = [
  { name: "Passport map and place search", path: "/map?collection=passport", test: passportMap },
  { name: "Passport map, directory and saved-stop listings", path: "/map?collection=passport", test: passportDirectory },
  { name: "Passport film availability and signed-out access", path: "/passport-preview", test: passportMediaAvailability },
  { name: "Passport readiness sign-in gate", test: passportAdminReadinessGate },
  { name: "Grocery branch filter", path: "/groceries-in-exuma", test: groceryFilter },
  { name: "Public place review ratings", path: "/place/52", test: publicReviewRatings },
  { name: "Public review search", path: "/place/52", test: publicReviewSearch },
  { name: "Both podcast players", path: "/podcast", test: podcastPlayback },
  { name: "Publisher podcast feed and Follow link", path: "/podcast", test: publisherPodcastFeed },
  { name: "Travel-guide checkout sign-in", path: "/shop/travel-guide", test: checkoutGate },
  { name: "AI trip planner and sign-in", path: "/exuma-trip-planner", test: tripDraftSignIn },
  { name: "Exuma Insider signup and first issue", path: "/newsletter", test: newsletterSignup },
];

async function runCheck(browser, entry) {
  let context;
  try {
    context = await browser.newContext({ viewport: { width: 1280, height: 950 }, reducedMotion: "reduce" });
    const page = await context.newPage();
    page.setDefaultTimeout(defaultTimeout);
    if (entry.path) {
      const response = await page.goto(origin + entry.path, { waitUntil: "domcontentloaded", timeout: 18_000 });
      assert.equal(response?.status(), 200, "Public page did not return HTTP 200.");
      assert.equal(new URL(page.url()).origin, origin, "Public page redirected away from Exuma Secrets.");
    }
    await entry.test(page);
    return { name: entry.name, status: "pass" };
  } catch {
    return { name: entry.name, status: "fail" };
  } finally {
    await context?.close().catch(() => {});
  }
}

export async function runMonitor() {
  const checkedAt = new Date().toISOString();
  let browser;
  try {
    const { chromium } = await import("playwright");
    browser = await chromium.launch({
      channel: "msedge",
      headless: true,
      timeout: 12_000,
      env: { ...process.env, RELEASE_HISTORY_TOKEN: "" },
      args: ["--autoplay-policy=no-user-gesture-required"],
    });
  } catch {
    return { checkedAt, checks: suite.map(({ name }) => ({ name, status: "skipped" })) };
  }

  try {
    // Test actual audio decoding before starting concurrent directory requests.
    const playback = await runCheck(browser, suite.find(entry => entry.test === podcastPlayback));
    const checked = await Promise.all(suite.filter(entry => entry.test !== podcastPlayback).map(entry => runCheck(browser, entry)));
    const results = new Map([playback, ...checked].map(entry => [entry.name, entry]));
    const checks = suite.map(entry => results.get(entry.name));
    return { checkedAt, checks };
  } finally {
    await browser.close().catch(() => {});
  }
}
