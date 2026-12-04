import { appendFile, writeFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { setTimeout as wait } from "node:timers/promises";
import { fetchWebsiteRelease } from "./release-probe.mjs";
import { runMonitor } from "./website-monitor.mjs";

const project = "Exuma-Secrets/Exuma-Secrets-Explorer-Hub";
const prefix = "exuma-website-release-";

export async function reportExists(id, token, fetcher = fetch) {
  const name = prefix + id;
  const url = new URL("https://api.github.com/repos/" + project + "/actions/artifacts");
  url.searchParams.set("name", name);
  const response = await fetcher(url, {
    redirect: "error",
    signal: AbortSignal.timeout(8_000),
    headers: {
      Accept: "application/vnd.github+json",
      Authorization: "Bearer " + token,
      "X-GitHub-Api-Version": "2026-03-10",
    },
  });
  if (!response.ok) throw new Error("GitHub could not verify previous release reports.");
  const { artifacts } = await response.json();
  return artifacts.some(artifact => artifact.name === name && artifact.expired === false);
}

export async function findUncheckedRelease({ probe = fetchWebsiteRelease, pause = wait, hasReport, force = false }) {
  const first = await probe();
  if (!first || (!force && await hasReport(first.id))) return null;
  await pause(4_000);
  const current = await probe();
  return current?.id === first.id ? current : null;
}

export async function checkRelease(expected, {
  probe = fetchWebsiteRelease,
  monitor = runMonitor,
  pause = wait,
} = {}) {
  const release = await probe();
  if (release?.id !== expected) return null;
  const attempts = [];
  for (let index = 0; index < 2; index += 1) {
    const result = await monitor();
    if ((await probe())?.id !== expected) return null;

    // The repository is public. Persist the result labels and status only.
    const checks = result.checks.map(({ name, status }) => ({ name, status }));
    attempts.push({ checkedAt: result.checkedAt, checks });
    if (checks.length && checks.every(check => check.status === "pass")) {
      return { release, passed: true, attempts };
    }
    if (index === 0) {
      await pause(15_000);
      if ((await probe())?.id !== expected) return null;
    }
  }
  return { release, passed: false, attempts };
}

async function main() {
  const mode = process.argv[2];
  const output = process.env.GITHUB_OUTPUT;
  if (!output) throw new Error("Run this command in the Exuma Secrets GitHub workflow.");

  if (mode === "find") {
    const token = process.env.RELEASE_HISTORY_TOKEN;
    if (!token) throw new Error("The workflow's read-only Actions token is unavailable.");
    const force = ["push", "workflow_dispatch"].includes(process.env.GITHUB_EVENT_NAME);
    const release = await findUncheckedRelease({ force, hasReport: id => reportExists(id, token) });
    if (!release) {
      console.log("No unchecked stable website release was found.");
      return;
    }
    await appendFile(output, "id=" + release.id + "\n");
    return;
  }

  if (mode !== "run" || !process.env.EXPECTED_RELEASE) throw new Error("The expected release is missing.");
  const report = await checkRelease(process.env.EXPECTED_RELEASE);
  if (!report) {
    console.log("The public website changed during this run. The next job will check the new release.");
    return;
  }
  await writeFile("website-release-report.json", JSON.stringify(report, null, 2) + "\n", { flag: "wx" });
  const final = report.attempts.at(-1).checks;
  for (const check of final) console.log(check.status + " " + check.name);
  await appendFile(output, "saved=true\nneeds_review=" + String(!report.passed) + "\n");
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    await main();
  } catch {
    console.error("The release monitor could not complete this run. Review the published release marker and the workflow configuration.");
    process.exitCode = 1;
  }
}
