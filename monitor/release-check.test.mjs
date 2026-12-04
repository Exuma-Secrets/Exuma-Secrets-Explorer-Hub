import assert from "node:assert/strict";
import test from "node:test";
import { checkRelease, findUncheckedRelease, reportExists } from "./release-check.mjs";
import { passportListingIndex } from "./passport-directory-check.mjs";

const first = { id: "11111111-1234-4123-8123-111111111111", builtAt: "2026-12-03T02:30:00.000Z" };
const second = { ...first, id: "22222222-1234-4123-8123-222222222222" };
const pause = async () => {};
const results = status => ({
  checkedAt: first.builtAt,
  checks: [{ name: "Passport map", status, evidence: "Private debug information" }],
});
const sequence = (...values) => async () => {
  assert.ok(values.length, "Unexpected extra release read.");
  return values.shift();
};

test("the artifact lookup requests the exact release and ignores expired reports", async () => {
  const name = "exuma-website-release-" + first.id;
  const fetchArtifacts = artifacts => async (url, options) => {
    assert.equal(url.origin, "https://api.github.com");
    assert.equal(url.searchParams.get("name"), name);
    assert.equal(options.redirect, "error");
    return new Response(JSON.stringify({ artifacts }));
  };
  assert.equal(await reportExists(first.id, "test", fetchArtifacts([{ name, expired: true }])), false);
  assert.equal(await reportExists(first.id, "test", fetchArtifacts([{ name, expired: false }])), true);
  assert.equal(await reportExists(first.id, "test", fetchArtifacts([{ name: "other", expired: false }])), false);
});

test("the finder confirms stable releases and skips a completed release", async () => {
  const hasReport = async () => false;
  assert.deepEqual(await findUncheckedRelease({ probe: sequence(first, first), hasReport, pause }), first);
  assert.equal(await findUncheckedRelease({ probe: sequence(first, second), hasReport, pause }), null);
  assert.equal(await findUncheckedRelease({ probe: sequence(first), hasReport: async () => true, pause }), null);
  assert.deepEqual(await findUncheckedRelease({ probe: sequence(first, first), force: true,
    hasReport: async () => assert.fail("A new monitor version must check the current website again."), pause }), first);
  assert.equal(await findUncheckedRelease({ probe: sequence(first, second), force: true, pause }), null);
});

test("a Passport catalog omission, duplicate or broken place link fails the check", () => {
  const cards = Array.from({ length: 67 }, (_, index) => ({
    stamp: "stamp-" + index, paths: ["/place/" + (index + 1)], status: index < 50 ? "exact" : "area",
    latitude: "23.5", longitude: "-75.75",
  }));
  assert.equal(passportListingIndex(cards).size, 67);
  assert.throws(() => passportListingIndex(cards.slice(1)), /dropped below/);
  assert.throws(() => passportListingIndex([{ ...cards[0], paths: cards[1].paths }, ...cards.slice(1)]), /shared/);
  assert.throws(() => passportListingIndex([{ ...cards[0], paths: ["/explore"] }, ...cards.slice(1)]), /points outside/);
  assert.throws(() => passportListingIndex([{ ...cards[0], latitude: "" }, ...cards.slice(1)]), /map reference is invalid/);
});

test("failed checks retry once and publish only sanitized results", async () => {
  const report = await checkRelease(first.id, {
    probe: sequence(first, first, first, first),
    monitor: sequence(results("skipped"), results("pass")),
    pause,
  });
  assert.equal(report.passed, true);
  assert.equal(report.attempts.length, 2);
  assert.deepEqual(report.attempts[0].checks, [{ name: "Passport map", status: "skipped" }]);

  const failed = await checkRelease(first.id, {
    probe: sequence(first, first, first, first),
    monitor: sequence(results("fail"), results("fail")),
    pause,
  });
  assert.equal(failed.passed, false);
  assert.equal(failed.attempts.length, 2);
});

test("a superseded website version cannot be marked as checked", async () => {
  assert.equal(await checkRelease(first.id, { probe: sequence(second) }), null);
  const superseded = await checkRelease(first.id, {
    probe: sequence(first, second),
    monitor: sequence(results("pass")),
    pause,
  });
  assert.equal(superseded, null);
});
