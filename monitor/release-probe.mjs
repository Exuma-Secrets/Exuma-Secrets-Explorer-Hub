const releaseURL = "https://exumasecretsapp.com/static/website-release.json";
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const buildTime = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

export async function fetchWebsiteRelease(fetcher = fetch) {
  const url = new URL(releaseURL);
  url.searchParams.set("poll", String(Date.now()));
  const response = await fetcher(url, {
    cache: "no-store",
    redirect: "error",
    headers: { Accept: "application/json", "Cache-Control": "no-cache" },
    signal: AbortSignal.timeout(8_000),
  });
  if (response.status === 404 || (response.ok && !/^application\/json\b/i.test(response.headers.get("content-type") || ""))) {
    return null;
  }
  if (!response.ok) throw new Error("The release marker did not return HTTP 200.");
  const { id, builtAt } = await response.json();
  if (typeof id !== "string" || !uuid.test(id) || typeof builtAt !== "string" || !buildTime.test(builtAt) || Number.isNaN(Date.parse(builtAt))) {
    throw new Error("The release marker is invalid.");
  }
  return { id, builtAt };
}
