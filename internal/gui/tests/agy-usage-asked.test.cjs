// Run with Node's test runner and Playwright on the module path; see README.md.
// agy-cli's usage is read only when the user refreshes an account on demand
// (provider.UsageReadWhenAsked). In its editor every non-lapsed account row
// has its own manual refresh button and says it is read when refreshed.
// Opening the editor reads nothing: login/usage answers what was kept.
// Clicking one account's refresh asks usage/quotas/refresh for that account
// alone, and the reading kept after it shows with its time. That reading is
// the one the refresh made (readWhenAsked): it says when, and not that it
// wasn't refreshed this time (Zhenbao TONG on Discord: 「截至 …，本次未主动刷新」
// right after a refresh). In every language, at a narrow width too, in
// Chromium and WebKit.
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const { test } = require("node:test");
const { chromium, webkit } = require("playwright");
const { recordNavigationErrors } = require("./reader.cjs");

const assets = path.resolve(process.env.MAGPIE_ASSETS || path.join(__dirname, "../assets"));
const ON = "primary@example.test", OTHER = "secondary@example.test";
const K = {
  asked: "Not read yet — magpie reads allowances only when you ask; refresh this card to read it",
  notOn: "Read only for the account agy is on",
};
const notAsked = "not read yet: magpie reads allowances only when you ask (for agy-cli, refresh the account)";

const row = {
  id: "agy-cli", name: "Antigravity (local agy CLI)", icon: "generic", chat: "plugin://agy-cli/v1", responses: "", anthropic: "", catalog: "", routing: "smart",
  models: [{ id: "m", name: "M", on: true }], agents: [], fallback: [], headers: {}, keyList: [], key: {},
  account: { agent: "agy-cli", agentName: "Antigravity (local agy CLI)", user: ON, builtin: "agy-cli", agyOn: ON,
    logins: [{ user: ON, active: true, on: true }, { user: OTHER }] },
};
const plugins = [{ id: "agy-cli", pid: "agy-cli", name: "Antigravity (local agy CLI)", icon: "generic", spec: "@magpie-community/opencode-agy-cli-auth", signedIn: true, models: 1, methods: [{ type: "oauth", label: "Sign in" }] }];

function server(lang, seen) {
  return async (route) => {
    const url = new URL(route.request().url());
    const json = (data) => route.fulfill({ json: data });
    if (url.pathname === "/boot.js") return route.fulfill({ contentType: "text/javascript", body: `window.bootPrefs = {lang:"${lang}",theme:"light",web:true};` });
    if (url.pathname === "/wails/runtime.js") return route.fulfill({ contentType: "text/javascript", body: "export const Window = {};" });
    if (url.pathname === "/api/state") return json({ agents: [], profiles: [], settings: { lang, theme: "light" } });
    if (url.pathname === "/api/usage/quotas") return json([]);
    if (url.pathname === "/api/groups") return json({ groups: [], pools: [] });
    if (url.pathname === "/api/plugins") return json({ plugins: [] });
    if (url.pathname === "/api/providers") return json({ providers: [row], presets: [], excluded: [], gateway: { running: true, window: true }, plugins });
    if (url.pathname === "/api/usage/quotas/refresh") {
      seen.refreshes.push(url.searchParams.get("provider") + "|" + url.searchParams.get("user"));
      return json([]);
    }
    if (url.pathname === "/api/login/usage") {
      seen.usage.push(url.searchParams.get("agent"));
      const resetsAt = new Date(Date.now() + 72 * 3600e3).toISOString();
      // what provider.keptAgyUsage answers once the refresh's reading is kept
      const card = (user, used) => {
        const reads = seen.refreshes.filter((key) => key === `agy-cli|${user}`).length;
        const error = seen.failures?.[user]?.[reads];
        if (error) return { error };
        return reads
          ? { plan: "Antigravity Pro", asOf: seen.readAt, readDeferred: true, readWhenAsked: true, windows: [{ name: "7 days", used, resetsAt }] }
          : { error: notAsked };
      };
      return json({ [ON]: card(ON, 40), [OTHER]: card(OTHER, 25) });
    }
    if (url.pathname.startsWith("/api/")) return json({});
    const file = path.join(assets, url.pathname === "/" ? "index.html" : url.pathname);
    const contentType = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".png": "image/png" }[path.extname(file)];
    try { await route.fulfill({ body: await fs.readFile(file), contentType }); } catch { await route.fulfill({ status: 404, body: "" }); }
  };
}

for (const engine of (process.env.BROWSER ? [process.env.BROWSER] : ["chromium", "webkit"])) {
  for (const lang of ["en", "zh", "zh-TW", "ja", "de"]) {
    for (const width of [1100, 420]) {
      test(`${engine} ${lang} ${width}px: agy-cli's usage is read when each account is refreshed on demand`, async (t) => {
        const browser = await (engine === "webkit" ? webkit.launch() : chromium.launch({ channel: "chromium" }));
        t.after(() => browser.close());
        const page = await (await browser.newContext({ viewport: { width, height: 800 }, reducedMotion: "reduce" })).newPage();
        page.setDefaultTimeout(15000);
        page.setDefaultNavigationTimeout(60000);
        const errors = [], seen = { usage: [], refreshes: [], readAt: new Date(Date.now() - 60e3).toISOString() };
        recordNavigationErrors(page, engine, errors);
        await page.route("**/*", server(lang, seen));
        await page.goto("http://magpie.test/?view=providers");
        await page.waitForFunction(() => typeof t === "function");
        const tr = (s) => page.evaluate((s) => t(s), s);
        const want = { asked: await tr(K.asked), notOn: await tr(K.notOn) };
        if (lang !== "en") for (const k of Object.keys(K)) assert.notEqual(want[k], K[k], `${lang} has its own words for ${K[k]}`);

        await page.locator(".row.provider", { hasText: "Antigravity (local agy CLI)" }).first().click();
        const on = page.locator(`.accts .acc[data-account-id="${ON}"]`), other = page.locator(`.accts .acc[data-account-id="${OTHER}"]`);
        await on.locator(".aq-none", { hasText: want.asked }).waitFor();
        assert.equal((await other.locator(".aq .aq-none").textContent()).trim(), want.asked);
        assert.equal(await on.locator(".quota-refresh").count(), 1, "the account agy is on has a refresh");
        assert.equal(await other.locator(".quota-refresh").count(), 1, "another account also has its own manual refresh");
        assert.ok(seen.usage.length > 0 && seen.usage.every((a) => a === "agy-cli"), `login/usage: ${seen.usage}`);
        assert.deepEqual(seen.refreshes, [], "opening the editor read agy's usage");
        for (const r of [on, other]) {
          const box = await r.locator(".aq").boundingBox();
          assert.ok(box.x >= 0 && box.x + box.width <= width, `the line fits across ${width}`);
        }

        // clicking the non-active account reads only that account
        await other.locator(".quota-refresh").click();
        await other.locator(".aq .aq-w .aq-track").first().waitFor();
        assert.deepEqual(seen.refreshes, [`agy-cli|${OTHER}`]);
        assert.equal((await on.locator(".aq .aq-none").textContent()).trim(), want.asked);

        // clicking the active account reads that account once; its reading shows with its time
        await on.locator(".quota-refresh").click();
        await on.locator(".aq .aq-w .aq-track").first().waitFor();
        assert.deepEqual(seen.refreshes, [`agy-cli|${OTHER}`, `agy-cli|${ON}`]);
        const asOf = (await on.locator(".aq.stale .aq-asof").textContent()).trim();
        const when = await page.evaluate((at) => t("As of {when}", { when: new Date(at).toLocaleString(intlLang()) }), seen.readAt);
        assert.equal(asOf, when, "the reading says when the refresh made it, and nothing else");
        // a refresh since that read nothing keeps the reading and says why
        const why = "agy-cli's plugin is older than 0.1.186, which reads agy's usage with agy -p /usage alone: update it under Plugins";
        assert.equal(await page.evaluate(([at, why]) => asOfText({ asOf: at, readDeferred: true, readWhenAsked: true, readError: why }), [seen.readAt, why]), when + " · " + why);
        assert.equal(await on.locator(".aq-none", { hasText: want.asked }).count(), 0);
        assert.equal(await other.locator(".aq-none", { hasText: want.asked }).count(), 0);
        assert.deepEqual(errors, []);
      });
    }
  }
  for (const lang of ["en", "zh", "zh-TW", "ja", "de", "ko"]) {
    test(`${engine} ${lang}: account allowance errors can be opened without hovering`, async (t) => {
      const browser = await (engine === "webkit" ? webkit.launch() : chromium.launch({ channel: "chromium" }));
      t.after(() => browser.close());
      const page = await browser.newPage({ viewport: { width: 420, height: 800 }, reducedMotion: "reduce" });
      page.setDefaultTimeout(5000);
      page.setDefaultNavigationTimeout(60000);
      const why = "agy-cli's plugin doesn't tell its usage";
      const renewal = "agy's sign-in is due to be renewed. Refresh this account's usage in magpie to have agy renew it and read the quota.";
      const seen = { usage: [], refreshes: [], readAt: new Date().toISOString(), failures: { [ON]: [why, renewal] } };
      const errors = [];
      recordNavigationErrors(page, engine, errors);
      await page.route("**/*", server(lang, seen));
      await page.goto("http://magpie.test/?view=providers");
      await page.locator(".row.provider", { hasText: "Antigravity (local agy CLI)" }).first().click();
      const words = await page.evaluate(() => ["Details", "Allowance unavailable", "Refresh to have agy renew its sign-in and read this allowance"].map((key) => t(key)));
      const row = page.locator(`.accts .acc[data-account-id="${ON}"]`);
      const quota = row.locator(".aq"), summary = quota.locator(".aq-none");
      const details = quota.getByRole("button", { name: words[0], exact: true });
      const raw = quota.getByText(why, { exact: true });
      await summary.waitFor();
      assert.equal(await details.count(), 1, "the error reason has a visible, keyboard-operable control");
      const other = page.locator(`.accts .acc[data-account-id="${OTHER}"] .aq`);
      assert.equal(await other.getByRole("button", { name: words[0], exact: true }).count(), 0, "an account waiting for its first read has no error details");
      assert.equal(await summary.textContent(), words[1]);
      if (lang !== "en") assert.notEqual(words[1], "Allowance unavailable");
      assert.equal(await raw.isVisible(), false);
      const scroll = () => row.evaluate((n) => n.closest(".ebody").scrollTop);
      const top = await scroll();
      await details.click();
      await raw.waitFor();
      assert.equal(await details.getAttribute("aria-expanded"), "true");
      assert.equal(await scroll(), top, "showing the reason keeps the editor in place");
      await details.focus();
      await page.keyboard.press("Space");
      assert.equal(await details.getAttribute("aria-expanded"), "false");
      assert.equal(await raw.isVisible(), false);
      assert.deepEqual(seen.refreshes, [], "looking at the reason does not refresh the account");

      const refresh = row.locator(".quota-refresh");
      await refresh.click();
      await summary.filter({ hasText: words[2] }).waitFor();
      await details.focus();
      await page.keyboard.press("Enter");
      await quota.getByText(renewal, { exact: true }).waitFor();
      assert.equal(await raw.isVisible(), false);
      await refresh.click();
      await quota.locator(".aq-w").first().waitFor();
      assert.equal(await details.count(), 0, "a successful refresh clears the error and its control");
      assert.deepEqual(seen.refreshes, [`agy-cli|${ON}`, `agy-cli|${ON}`]);
      assert.deepEqual(errors, []);
    });
  }
}
