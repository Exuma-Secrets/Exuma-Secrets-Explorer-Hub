import assert from "node:assert/strict";

const origin = "https://exumasecretsapp.com";
const timeout = 12_000;
const minimumPlaces = 67;
const listingPath = /^\/place\/([1-9]\d*)$/;

export function passportListingIndex(cards) {
  assert.ok(cards.length >= minimumPlaces, "Passport catalog dropped below its published place count.");
  const listings = new Map();
  const ids = new Set();
  for (const { stamp, status, paths, latitude, longitude } of cards) {
    assert.match(stamp ?? "", /^[a-z0-9]+(?:-[a-z0-9]+)*$/);
    assert.ok(!listings.has(stamp), "A Passport stamp is listed more than once.");
    assert.ok(["area", "exact"].includes(status), "A Passport place is missing its map reference.");
    assert.ok(latitude && longitude && Number(latitude) >= 22 && Number(latitude) <= 26
      && Number(longitude) >= -80 && Number(longitude) <= -74, "A Passport map reference is invalid.");
    assert.equal(paths.length, 1, "A Passport place must have one primary listing.");
    const match = paths[0]?.match(listingPath);
    assert.ok(match, "A Passport place points outside the standard place directory.");
    const id = Number(match[1]);
    assert.ok(Number.isSafeInteger(id) && !ids.has(id), "A directory ID is invalid or shared by multiple stamps.");
    ids.add(id);
    listings.set(stamp, { id, status, latitude, longitude });
  }
  return listings;
}

const readCards = page => page.locator("[data-passport-place]").evaluateAll(rows => rows.map(row => ({
  stamp: row.dataset.stampId,
  status: row.dataset.pinStatus,
  latitude: row.dataset.latitude,
  longitude: row.dataset.longitude,
  paths: [...row.querySelectorAll("a[data-place-primary]")].map(link => link.getAttribute("href")),
})));

async function read(page, path, format) {
  const response = await page.request.get(origin + path, { maxRedirects: 0, timeout });
  try {
    assert.equal(response.status(), 200, "Expected a reachable public Passport listing resource.");
    return await response[format]();
  } finally {
    await response.dispose();
  }
}

export async function passportDirectory(page) {
  const fromMap = passportListingIndex(await readCards(page));
  const response = await page.goto(origin + "/explore/passport", { waitUntil: "domcontentloaded", timeout });
  assert.equal(response?.status(), 200, "The Passport directory did not load.");
  assert.deepEqual(passportListingIndex(await readCards(page)), fromMap,
    "The map and Passport directory disagree about the listed places.");

  const published = await read(page, "/api/pois", "json");
  assert.ok(Array.isArray(published), "The shared public place catalog is unavailable.");
  const byId = new Map(published.map(place => [place.id, place]));
  const listings = [...fromMap.values()];
  for (const { id } of listings) {
    const place = byId.get(id);
    assert.ok(place?.isVisible === true && typeof place.name === "string" && place.name.trim(),
      "A Passport place is missing from the website and app’s shared catalog.");
  }

  for (let index = 0; index < listings.length; index += 6) {
    await Promise.all(listings.slice(index, index + 6).map(async ({ id }) => {
      const path = "/place/" + id;
      const pageHtml = await read(page, path, "text");
      assert.ok(pageHtml.includes('rel="canonical" href="' + origin + path + '"') &&
        pageHtml.includes('id="save-to-trip"'), "A Passport listing lost its canonical page or save-to-trip action.");
    }));
  }

  for (const status of ["exact", "area"]) {
    const sampled = listings.find(listing => listing.status === status);
    assert.ok(sampled, "A Passport map category disappeared.");
    const place = await read(page, "/api/pois/" + sampled.id, "json");
    assert.equal(place.id, sampled.id);
    assert.equal(place.name, byId.get(sampled.id).name);
    assert.equal(place.isVisible, true);
  }
}
