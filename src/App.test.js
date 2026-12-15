import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createApp, nextTick } from "vue";

// jsdom has no modal dialog support; emulate the parts the components use.
if (!HTMLDialogElement.prototype.showModal) {
  HTMLDialogElement.prototype.showModal = function showModal() {
    this.setAttribute("open", "");
  };
  HTMLDialogElement.prototype.close = function close() {
    if (!this.hasAttribute("open")) return;
    this.removeAttribute("open");
    this.dispatchEvent(new Event("close"));
  };
}

const NOW = Date.now();
const iso = (offsetMs) => new Date(NOW + offsetMs).toISOString();
const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

function localDate(offsetDays) {
  const date = new Date(NOW + offsetDays * DAY);
  const pad = (value) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

const TOPICS = [
  {
    topic_id: 101,
    title: "Rogers 5G+ plan with $75 bill credit for new activations",
    web_path: "/rogers-101/",
    score: 40,
    total_replies: 120,
    total_views: 5400,
    post_time: iso(-2 * HOUR),
    last_post_time: iso(-HOUR),
    Votes: { total_up: 45, total_down: 5 },
    Offer: { dealer_name: "Rogers", url: "https://rogers.example/offer", expires_at: localDate(2) },
  },
  {
    topic_id: 102,
    title: "Costco Canada weekly flyer",
    web_path: "/costco-102/",
    score: 12,
    total_replies: 30,
    total_views: 900,
    post_time: iso(-3 * DAY),
    last_post_time: iso(-2 * DAY),
    Votes: { total_up: 7, total_down: 6 },
    Offer: { dealer_name: "Costco" },
  },
  {
    topic_id: 103,
    title: "Amazon Echo Dot half price",
    web_path: "/amazon-103/",
    score: 5,
    total_replies: 4,
    total_views: 120,
    post_time: iso(-10 * DAY),
    last_post_time: iso(-9 * DAY),
    Offer: { dealer_name: "Amazon", url: "https://amazon.example/dot", expires_at: localDate(-3) },
  },
];

const ENRICHMENT = {
  vocabulary_version: 20,
  topics: {
    101: { tags: ["telecom"] },
    102: { tags: ["grocery", "other"] },
    103: { tags: ["electronics"] },
  },
};

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

function installFetch(overrides = {}) {
  const fetchMock = vi.fn(async (input, init) => {
    const url = String(input);
    for (const [prefix, handler] of Object.entries(overrides)) {
      if (url.startsWith(prefix)) return handler(url, init);
    }
    if (url.startsWith("/topics.json")) return jsonResponse(TOPICS);
    if (url.startsWith("/enrichment.json")) return jsonResponse(ENRICHMENT);
    if (url.startsWith("/activity.json")) return jsonResponse({ updated_at: null, window_minutes: 0, topics: {} });
    if (url.startsWith("/health.json")) {
      return jsonResponse({ ok: true, refreshed: 3, stored: 3, completed_at: iso(-5 * 60 * 1000) });
    }
    return jsonResponse({ error: "not found" }, 404);
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

function createMemoryStorage() {
  const data = new Map();
  return {
    getItem: (key) => (data.has(key) ? data.get(key) : null),
    setItem: (key, value) => { data.set(key, String(value)); },
    removeItem: (key) => { data.delete(key); },
    clear: () => { data.clear(); },
    key: (index) => [...data.keys()][index] ?? null,
    get length() { return data.size; },
  };
}

let app;
let root;
let localStorage;

async function mountApp() {
  vi.resetModules();
  const { default: App } = await import("./App.vue");
  root = document.createElement("div");
  document.body.appendChild(root);
  app = createApp(App);
  app.mount(root);
  await vi.waitFor(() => expect(root.querySelectorAll("tbody .deal-row").length).toBeGreaterThan(0), { timeout: 3000 });
  await vi.waitFor(() => expect(root.querySelector(".tag-pill")).not.toBeNull());
  return root;
}

async function flush() {
  await nextTick();
  await nextTick();
}

function press(key, target = document.body) {
  target.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
}

function rowById(id) {
  return root.querySelector(`tr.deal-row[data-topic-id="${id}"]`);
}

beforeEach(() => {
  localStorage = createMemoryStorage();
  vi.stubGlobal("localStorage", localStorage);
  window.history.replaceState(null, "", "/");
  vi.stubGlobal("matchMedia", vi.fn(() => ({
    matches: false,
    addEventListener: () => {},
    removeEventListener: () => {},
  })));
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  app?.unmount();
  root?.remove();
  app = null;
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("App desktop table", () => {
  it("renders the 5-slot links grid, expiry, tags, votes, and status", async () => {
    installFetch();
    await mountApp();

    const rows = root.querySelectorAll("tbody .deal-row");
    expect(rows).toHaveLength(3);
    for (const row of rows) {
      expect(row.querySelector(".deal-table__links-grid").children).toHaveLength(5);
    }
    // Costco has no offer URL, so the second slot is a placeholder.
    expect(rowById(102).querySelector(".deal-table__links-grid").children[1].classList.contains("table-icon-slot")).toBe(true);

    expect(rowById(101).querySelector(".deal-table__expires--soon").textContent.trim()).toBe("in 2d");
    expect(rowById(103).querySelector(".deal-table__expires--expired").textContent.trim()).toBe("Expired");
    expect(rowById(102).querySelector(".deal-table__expires").textContent.trim()).toBe("—");

    expect([...rowById(102).querySelectorAll(".deal-table__tags .tag-pill")].map((el) => el.textContent)).toEqual(["grocery"]);
    expect(rowById(101).querySelector(".deal-table__votes").textContent).toBe("↑45 ↓5");
    expect(rowById(102).querySelector(".deal-table__votes--controversial")).not.toBeNull();

    const summary = root.querySelector(".feed-status-bar__summary");
    expect(summary.textContent).toContain("Showing 3 of 3 deals");
    expect(summary.textContent).toContain("Updated 5m ago");
    expect(summary.classList.contains("feed-status--fresh")).toBe(true);
  });

  it("keeps the archive toggle calm: active state without the old red override", async () => {
    installFetch();
    await mountApp();
    const archiveButton = root.querySelector(".archived-dropdown-wrapper .icon-button");
    expect(archiveButton.classList.contains("active")).toBe(true);
    expect(archiveButton.getAttribute("aria-label")).toBe("Archived deals");
    const source = await import("./App.vue?raw").then((mod) => mod.default);
    expect(source).not.toMatch(/\.icon-button\.active\s*\{\s*color:\s*var\(--accent\)/);
  });

  it("filters by tag when a tag pill is clicked, and again to clear it", async () => {
    installFetch();
    await mountApp();

    rowById(103).querySelector(".tag-pill").click();
    await flush();
    expect(root.querySelectorAll("tbody .deal-row")).toHaveLength(1);
    expect(root.querySelector(".filter-tag").textContent).toContain("#electronics");
    expect(window.location.search).toContain("filters=");

    rowById(103).querySelector(".tag-pill.active").click();
    await flush();
    expect(root.querySelectorAll("tbody .deal-row")).toHaveLength(3);
  });

  it("marks the feed stale or failing from /health.json", async () => {
    installFetch({
      "/health.json": () => jsonResponse({ ok: false, completed_at: iso(-2 * HOUR), error: "RFD timeout" }),
    });
    await mountApp();
    await vi.waitFor(() => expect(root.querySelector(".feed-status--error")).not.toBeNull());
    expect(root.querySelector(".feed-status-bar__summary").textContent).toContain("Refresh failing");
  });

  it("still renders when /health.json and /enrichment.json are missing", async () => {
    installFetch({
      "/health.json": () => jsonResponse({}, 404),
      "/enrichment.json": () => jsonResponse({}, 404),
    });
    vi.resetModules();
    const { default: App } = await import("./App.vue");
    root = document.createElement("div");
    document.body.appendChild(root);
    app = createApp(App);
    app.mount(root);
    await vi.waitFor(() => expect(root.querySelectorAll("tbody .deal-row")).toHaveLength(3), { timeout: 3000 });
    expect(root.querySelector(".tag-pill")).toBeNull();
    expect(root.querySelector(".feed-status-bar__summary").textContent).not.toContain("Updated");
  });

  it("changes sort from the status-bar select", async () => {
    installFetch();
    await mountApp();
    const select = root.querySelector("select.feed-status-bar__sort");
    select.value = "title";
    select.dispatchEvent(new Event("change"));
    await flush();
    const titles = [...root.querySelectorAll("tbody .deal-row .deal-title")].map((el) => el.textContent);
    expect(titles[0]).toBe("Amazon Echo Dot half price");
    expect(JSON.parse(localStorage.getItem("rfd-fyi-ui")).sortMethod).toBe("title");
  });
});

describe("App mobile cards", () => {
  it("renders every deal as a card with full title and quick actions", async () => {
    installFetch();
    await mountApp();

    const list = root.querySelector(".list-view .mobile-deals-list");
    expect(list).not.toBeNull();
    const cards = list.querySelectorAll(".deal-card");
    expect(cards).toHaveLength(3);
    const first = list.querySelector('.deal-card[data-topic-id="101"]');
    expect(first.querySelector(".deal-card__title .deal-title").textContent).toBe(TOPICS[0].title);
    expect(first.querySelector(".deal-card__title .hot-deal-icon")).not.toBeNull();
    expect(first.querySelector(".expiry-pill--soon")).not.toBeNull();
    expect(first.querySelector(".freshness-pill")).not.toBeNull();
    expect([...first.querySelectorAll(".deal-card__tags .tag-pill")].map((el) => el.textContent)).toEqual(["telecom"]);
    const labels = [...first.querySelectorAll(".deal-card__actions [aria-label]")].map((el) => el.getAttribute("aria-label"));
    expect(labels).toEqual(["Open offer", "Pin deal", "Log or track deal", "Archive deal"]);
  });

  it("archives from a card", async () => {
    installFetch();
    await mountApp();
    root.querySelector('.deal-card[data-topic-id="102"] [aria-label="Archive deal"]').click();
    await flush();
    expect(root.querySelector('.deal-card[data-topic-id="102"]')).toBeNull();
    expect(JSON.parse(localStorage.getItem("rfd-archived-deals"))).toEqual(["102"]);
  });

  it("hides a merchant from the merchant sheet", async () => {
    installFetch();
    await mountApp();
    root.querySelector(".mobile-menu-wrapper .icon-button").click();
    await flush();
    [...root.querySelectorAll(".mobile-dropdown .dropdown-item")].find((el) => el.textContent.includes("Merchants")).click();
    await flush();

    const costco = [...root.querySelectorAll(".mobile-merchant-option")].find((el) => el.textContent.includes("Costco"));
    costco.click();
    await flush();
    expect(rowById(102)).toBeNull();
    expect(JSON.parse(localStorage.getItem("rfd-fyi-ui")).hiddenMerchants).toEqual(["Costco"]);

    press("Escape");
    await flush();
    expect(root.querySelector(".mobile-merchant-sheet")).toBeNull();
  });
});

describe("App tracker flow", () => {
  it("logs a used deal with spent and saved amounts and auto-archives it from the feed", async () => {
    installFetch();
    await mountApp();

    // Pin 102 first to verify logging + archiving also unpins it
    rowById(102).querySelector('[aria-label="Pin deal"]').click();
    await flush();
    expect(root.querySelector(".pinned-filter-button .badge-pinned").textContent).toBe("1");

    rowById(102).querySelector('[aria-label="Log or track deal"]').click();
    await flush();
    const modal = root.querySelector("dialog.track-modal");
    expect(modal.open).toBe(true);
    expect(modal.querySelector(".deal-preview__title").textContent).toBe(TOPICS[1].title);
    expect(modal.querySelector(".check-row").textContent).toContain("Archive & unpin from feed");

    const [spentInput, savedInput] = modal.querySelectorAll('.field-row input[type="text"]');
    spentInput.value = "120";
    spentInput.dispatchEvent(new Event("input"));
    savedInput.value = "35";
    savedInput.dispatchEvent(new Event("input"));
    await flush();
    modal.querySelector("form").dispatchEvent(new Event("submit", { cancelable: true }));
    await flush();

    expect(modal.open).toBe(false);
    // Archived & unpinned from feed in one shot
    expect(rowById(102)).toBeNull();
    expect(JSON.parse(localStorage.getItem("rfd-archived-deals"))).toEqual(["102"]);
    expect(localStorage.getItem("barfd-pinned-deals-v1")).toBeNull();

    const stored = JSON.parse(localStorage.getItem("barfd-tracked-deals-v1"));
    expect(stored).toHaveLength(1);
    expect(stored[0]).toMatchObject({
      topic_id: "102",
      status: "used",
      spent_amount: 120,
      expected_amount: 35,
    });

    // Open My deals drawer: Saved & Spent totals reflect the logged deal
    root.querySelector(".tracker-button").click();
    await flush();
    const drawer = root.querySelector("dialog.tracker-drawer");
    expect(drawer.open).toBe(true);
    expect(drawer.textContent).toContain("$35.00");
    expect(drawer.textContent).toContain("$120.00");
    expect(drawer.querySelector(".tracker-card__title").textContent).toBe(TOPICS[1].title);
  });

  it("tracks a deal for follow-up from its row and shows it in the drawer with a due badge", async () => {
    installFetch();
    await mountApp();

    rowById(101).querySelector('[aria-label="Log or track deal"]').click();
    await flush();
    const modal = root.querySelector("dialog.track-modal");
    expect(modal.open).toBe(true);

    // Switch to Follow up mode and keep it in the feed (uncheck Archive)
    [...modal.querySelectorAll(".mode-switch__btn")].find((el) => el.textContent.includes("Follow up")).click();
    const archiveCheck = modal.querySelector('.check-row input[type="checkbox"]');
    archiveCheck.checked = false;
    archiveCheck.dispatchEvent(new Event("change"));
    await flush();

    const reward = [...modal.querySelectorAll('input[type="text"]')].find((el) => el.placeholder.includes("$75"));
    reward.value = "$75 bill credit";
    reward.dispatchEvent(new Event("input"));
    const followUp = modal.querySelector('.chip-row input[type="date"]');
    followUp.value = localDate(-1);
    followUp.dispatchEvent(new Event("input"));
    await flush();
    modal.querySelector("form").dispatchEvent(new Event("submit", { cancelable: true }));
    await flush();

    expect(modal.open).toBe(false);
    const stored = JSON.parse(localStorage.getItem("barfd-tracked-deals-v1"));
    expect(stored).toHaveLength(1);
    expect(stored[0]).toMatchObject({
      topic_id: "101",
      dealer: "Rogers",
      expected_amount: 75,
      thread_url: "https://forums.redflagdeals.com/rogers-101/",
      offer_url: "https://rogers.example/offer",
    });
    expect(rowById(101).querySelector(".table-action-button--tracked")).not.toBeNull();
    expect(JSON.parse(localStorage.getItem("rfd-fyi-ui")).archiveOnTrack).toBe(false);

    const badge = root.querySelector(".tracker-button .header-badge.badge-due");
    expect(badge.textContent).toBe("1");

    root.querySelector(".tracker-button").click();
    await flush();
    const drawer = root.querySelector("dialog.tracker-drawer");
    expect(drawer.open).toBe(true);
    expect(drawer.querySelectorAll(".tracker-card")).toHaveLength(1);
    expect(drawer.querySelector(".tracker-card__title").textContent).toBe(TOPICS[0].title);
    expect(drawer.textContent).toContain("Thread active · 120 replies");

    [...drawer.querySelectorAll(".action")].find((el) => el.textContent.includes("Received")).click();
    await flush();
    expect(root.querySelector(".tracker-button .header-badge")).toBeNull();
    expect(JSON.parse(localStorage.getItem("barfd-tracked-deals-v1"))[0].status).toBe("received");
  });

  it("opens the edit form for an already tracked deal", async () => {
    installFetch();
    localStorage.setItem("barfd-tracked-deals-v1", JSON.stringify([{
      id: "existing",
      topic_id: "102",
      title: "Costco membership rebate",
      type: "rebate",
      expected_value: "$20",
      expected_amount: 20,
      signed_up_at: localDate(-5),
      follow_up_at: localDate(20),
      status: "waiting_payout",
      notes: "",
      created_at: iso(-5 * DAY),
      updated_at: iso(-5 * DAY),
    }]));
    await mountApp();

    rowById(102).querySelector('[aria-label="Edit logged deal"]').click();
    await flush();
    const modal = root.querySelector("dialog.track-modal");
    expect(modal.querySelector("#track-modal-title").textContent).toContain("Edit deal");
    expect(modal.querySelector('input[type="text"]').value).toBe("Costco membership rebate");
  });
});

describe("App Hot discussion status & Buzzing sort", () => {
  it("shows Hot status with recent reply delta, filters via Hot now pill, and sorts by Buzzing", async () => {
    installFetch({
      "/activity.json": () => jsonResponse({
        updated_at: iso(-2 * 60 * 1000),
        window_minutes: 60,
        topics: {
          101: { replies_recent: 24, replies_last: 12, replies_per_hour: 24 },
        },
      }),
    });
    await mountApp();
    await vi.waitFor(() => expect(rowById(101).querySelector(".freshness-indicator--hot")).not.toBeNull());

    expect(rowById(101).querySelector(".deal-table__status").textContent).toContain("Hot");
    expect(rowById(101).querySelector(".deal-table__status").textContent).toContain("+24");
    expect(rowById(102).querySelector(".freshness-indicator--hot")).toBeNull();

    const hotPill = root.querySelector(".feed-status-bar__action--hot");
    expect(hotPill.textContent).toContain("Hot now (1)");
    hotPill.click();
    await flush();
    expect([...root.querySelectorAll("tbody .deal-row")].map((row) => row.dataset.topicId)).toEqual(["101"]);

    // Turn off Hot filter and sort by Buzzing
    hotPill.click();
    await flush();
    const select = root.querySelector("select.feed-status-bar__sort");
    select.value = "buzzing";
    select.dispatchEvent(new Event("change"));
    await flush();
    expect([...root.querySelectorAll("tbody .deal-row")].map((row) => row.dataset.topicId)[0]).toBe("101");
  });
});

describe("App settings", () => {
  it("updates layout width, columns, and the sync token", async () => {
    const fetchMock = installFetch({
      "/api/tracker": () => jsonResponse({ items: [], syncAvailable: true }),
      "/api/pins": () => jsonResponse({ items: [], syncAvailable: true }),
    });
    await mountApp();

    root.querySelector('[aria-label="Settings"]').click();
    await flush();
    const dialog = root.querySelector("dialog.settings-dialog");
    expect(dialog.open).toBe(true);
    expect(dialog.textContent).toContain("Manage hidden merchants (0)");

    dialog.querySelector('input[name="layout-width"][value="compact"]').dispatchEvent(new Event("change"));
    await flush();
    expect(root.querySelector(".container").classList.contains("layout-compact")).toBe(true);

    const expires = [...dialog.querySelectorAll(".check")].find((el) => el.textContent.includes("Expires")).querySelector("input");
    expires.checked = false;
    expires.dispatchEvent(new Event("change"));
    await flush();
    expect(root.querySelector(".col-expires")).toBeNull();
    expect(JSON.parse(localStorage.getItem("rfd-fyi-ui")).columns.expires).toBe(false);

    const token = dialog.querySelector('input[autocomplete="off"]');
    token.value = "my-token";
    token.dispatchEvent(new Event("input"));
    token.dispatchEvent(new Event("change"));
    await flush();
    expect(localStorage.getItem("barfd-sync-token")).toBe("my-token");
    expect(localStorage.getItem("rfd-fyi-ui")).not.toContain("my-token");
    await vi.waitFor(() => expect(fetchMock.mock.calls.some(([url]) => String(url) === "/api/tracker")).toBe(true));
    await vi.waitFor(() => expect(fetchMock.mock.calls.some(([url]) => String(url) === "/api/pins")).toBe(true));
  });

  it("opens the merchant sheet from settings", async () => {
    installFetch();
    await mountApp();
    root.querySelector('[aria-label="Settings"]').click();
    await flush();
    [...root.querySelectorAll("dialog.settings-dialog .btn")].find((el) => el.textContent.includes("Manage hidden merchants")).click();
    await flush();
    expect(root.querySelector("dialog.settings-dialog").open).toBe(false);
    expect(root.querySelector(".mobile-merchant-sheet")).not.toBeNull();
  });
});

describe("App keyboard shortcuts", () => {
  it("focuses the filter with / and ignores shortcuts while typing", async () => {
    installFetch();
    await mountApp();
    const input = root.querySelector(".search-input");

    press("/");
    expect(document.activeElement).toBe(input);

    press("j", input);
    await flush();
    expect(root.querySelector(".deal-row--selected")).toBeNull();
    input.blur();
  });

  it("moves the selection with j and k, and archives with a", async () => {
    installFetch();
    await mountApp();

    press("j");
    await flush();
    expect(root.querySelector("tr.deal-row--selected").dataset.topicId).toBe("101");
    press("j");
    await flush();
    expect(root.querySelector("tr.deal-row--selected").dataset.topicId).toBe("102");
    press("k");
    await flush();
    expect(root.querySelector("tr.deal-row--selected").dataset.topicId).toBe("101");
    expect(root.querySelector('.deal-card.deal-row--selected').dataset.topicId).toBe("101");

    press("a");
    await flush();
    expect(rowById(101)).toBeNull();
    expect(JSON.parse(localStorage.getItem("rfd-archived-deals"))).toEqual(["101"]);

    press("Escape");
    await flush();
    expect(root.querySelector(".deal-row--selected")).toBeNull();
  });

  it("opens the selected thread with o", async () => {
    installFetch();
    const open = vi.spyOn(window, "open").mockImplementation(() => null);
    await mountApp();
    press("j");
    press("o");
    expect(open).toHaveBeenCalledWith("https://forums.redflagdeals.com/rogers-101/", "_blank", "noopener");
  });

  it("tracks the selected deal with t and opens the tracker with b", async () => {
    installFetch();
    await mountApp();

    press("j");
    press("t");
    await flush();
    const modal = root.querySelector("dialog.track-modal");
    expect(modal.open).toBe(true);
    // Shortcuts stay off while a dialog is open.
    press("b");
    await flush();
    expect(root.querySelector("dialog.tracker-drawer").open).toBe(false);
    modal.close();
    await flush();

    press("b");
    await flush();
    expect(root.querySelector("dialog.tracker-drawer").open).toBe(true);
  });

  it("toggles the help overlay with ? and closes it with Escape", async () => {
    installFetch();
    await mountApp();
    press("?");
    await flush();
    expect(root.querySelector(".info-overlay")).not.toBeNull();
    press("Escape");
    await flush();
    expect(root.querySelector(".info-overlay")).toBeNull();
  });

  it("documents exactly the shortcuts App handles", async () => {
    const overlay = await import("./components/InfoOverlay.vue?raw").then((mod) => mod.default);
    const documented = new Set([...overlay.matchAll(/<kbd>([^<]+)<\/kbd>/g)].map((match) => match[1]));
    expect(documented).toEqual(new Set(["/", "j", "k", "o", "Enter", "p", "P", "t", "a", "b", "?", "r", "s", "h", "m", "Esc"]));
  });
});

describe("App pinned deals", () => {
  it("pins a deal to the top, shows the header count badge, and survives Hide seen", async () => {
    installFetch();
    await mountApp();

    // Initially sorted by score: 101 (+40), 102 (+12), 103 (+5)
    expect([...root.querySelectorAll("tbody .deal-row")].map((row) => row.dataset.topicId)).toEqual(["101", "102", "103"]);

    // Pin the lowest-scored deal (103)
    rowById(103).querySelector('[aria-label="Pin deal"]').click();
    await flush();

    // Floats to the top with pinned classes and separator before unpinned rows
    expect([...root.querySelectorAll("tbody .deal-row")].map((row) => row.dataset.topicId)).toEqual(["103", "101", "102"]);
    expect(rowById(103).classList.contains("deal-row--pinned")).toBe(true);
    expect(rowById(103).classList.contains("deal-row--pinned-last")).toBe(true);
    expect(root.querySelector(".pinned-filter-button .badge-pinned").textContent).toBe("1");

    const stored = JSON.parse(localStorage.getItem("barfd-pinned-deals-v1"));
    expect(stored).toHaveLength(1);
    expect(stored[0]).toMatchObject({
      topic_id: "103",
      title: "Amazon Echo Dot half price",
      dealer: "Amazon",
      score: 5,
      thread_url: "https://forums.redflagdeals.com/amazon-103/",
      offer_url: "https://amazon.example/dot",
    });

    // Click deal thread to mark seen, then enable Hide seen: pinned deal stays visible
    rowById(103).querySelector(".deal-title").click();
    rowById(101).querySelector(".deal-title").click();
    press("h");
    await flush();
    expect([...root.querySelectorAll("tbody .deal-row")].map((row) => row.dataset.topicId)).toEqual(["103", "102"]);

    // Archiving a pinned deal unpins it
    rowById(103).querySelector('[aria-label="Archive deal"]').click();
    await flush();
    expect(rowById(103)).toBeNull();
    expect(localStorage.getItem("barfd-pinned-deals-v1")).toBeNull();
    expect(root.querySelector(".pinned-filter-button .badge-pinned")).toBeNull();
  });

  it("filters to Pinned only from header or Shift+P, renders off-feed snapshots, and confirms Unpin all", async () => {
    installFetch();
    localStorage.setItem("barfd-pinned-deals-v1", JSON.stringify([{
      topic_id: "999",
      title: "Aged-off GPU deal",
      dealer: "Memory Express",
      thread_url: "https://forums.redflagdeals.com/gpu-999/",
      score: 88,
      pinned_at: iso(-2 * DAY),
      updated_at: iso(-2 * DAY),
    }]));
    await mountApp();

    // Off-feed pinned snapshot appears at the top without Invalid Date or NaN
    expect([...root.querySelectorAll("tbody .deal-row")].map((row) => row.dataset.topicId)).toEqual(["999", "101", "102", "103"]);
    const offFeedRow = rowById(999);
    expect(offFeedRow.classList.contains("deal-row--off-feed")).toBe(true);
    expect(offFeedRow.textContent).toContain("Off feed");
    expect(offFeedRow.textContent).not.toContain("Invalid Date");
    expect(offFeedRow.textContent).not.toContain("NaN");

    // Pin a live deal via keyboard shortcut p
    press("j"); // selects 999
    press("j"); // selects 101
    press("p"); // pins 101
    await flush();
    // Live pinned (101) leads, then off-feed snapshot (999), then unpinned
    expect([...root.querySelectorAll("tbody .deal-row")].map((row) => row.dataset.topicId)).toEqual(["101", "999", "102", "103"]);

    // Toggle Pinned-only view via header button
    root.querySelector(".pinned-filter-button").click();
    await flush();
    expect([...root.querySelectorAll("tbody .deal-row")].map((row) => row.dataset.topicId)).toEqual(["101", "999"]);
    expect(root.querySelector(".feed-status-bar__summary").textContent).toContain("Showing 2 of 2 pinned deals");

    // Two-click Unpin all
    const unpinAll = root.querySelector(".feed-status-bar__action--unpin");
    expect(unpinAll.textContent.trim()).toBe("Unpin all");
    unpinAll.click();
    await flush();
    expect(unpinAll.textContent.trim()).toBe("Confirm unpin all");
    expect(root.querySelectorAll("tbody .deal-row")).toHaveLength(2);

    unpinAll.click();
    await flush();
    expect(root.querySelectorAll("tbody .deal-row")).toHaveLength(0);
    expect(root.querySelector(".empty-state").textContent).toContain("No pinned deals yet");

    // Shift+P returns to all deals
    press("P");
    await flush();
    expect(root.querySelectorAll("tbody .deal-row")).toHaveLength(3);
  });
});

describe("App adjustable columns", () => {
  it("selects/drops columns, reorders via arrows & drag-and-drop, resizes, and resets", async () => {
    installFetch();
    await mountApp();

    // Open Columns popover from the status bar
    root.querySelector(".feed-status-bar__columns-btn").click();
    await flush();
    const popover = root.querySelector(".columns-popover");
    expect(popover).not.toBeNull();

    // Hide the Dealer column
    const dealerItem = [...popover.querySelectorAll(".columns-popover__item")].find((el) => el.textContent.includes("Dealer"));
    const dealerCheckbox = dealerItem.querySelector('input[type="checkbox"]');
    dealerCheckbox.checked = false;
    dealerCheckbox.dispatchEvent(new Event("change"));
    await flush();
    expect(root.querySelector('th[data-col-key="dealer"]')).toBeNull();
    expect(JSON.parse(localStorage.getItem("rfd-fyi-ui")).columns.dealer).toBe(false);

    // Move Deal (title) before Score using the Move left arrow button
    popover.querySelector('[aria-label="Move Deal left"]').click();
    await flush();
    const headersAfterArrow = [...root.querySelectorAll("thead th")].map((th) => th.dataset.colKey);
    expect(headersAfterArrow.slice(0, 2)).toEqual(["title", "score"]);

    // Drag-and-drop table header: move Links before Score
    const linksTh = root.querySelector('th[data-col-key="links"]');
    const scoreTh = root.querySelector('th[data-col-key="score"]');
    linksTh.dispatchEvent(new Event("dragstart", { bubbles: true }));
    scoreTh.dispatchEvent(new Event("dragover", { bubbles: true, cancelable: true }));
    scoreTh.dispatchEvent(new Event("drop", { bubbles: true, cancelable: true }));
    linksTh.dispatchEvent(new Event("dragend", { bubbles: true }));
    await flush();
    const headersAfterDrop = [...root.querySelectorAll("thead th")].map((th) => th.dataset.colKey);
    expect(headersAfterDrop.slice(0, 3)).toEqual(["title", "links", "score"]);

    // Resize the Deal column via pointer events on its resize handle
    const titleTh = root.querySelector('th[data-col-key="title"]');
    titleTh.getBoundingClientRect = () => ({ width: 320, left: 0, right: 320, top: 0, bottom: 28, height: 28 });
    const handle = titleTh.querySelector(".col-resize-handle");
    const makePointer = (type, clientX) => {
      const ev = new MouseEvent(type, { bubbles: true, cancelable: true, clientX, button: 0 });
      Object.defineProperty(ev, "pointerType", { value: "touch" });
      Object.defineProperty(ev, "pointerId", { value: 1 });
      return ev;
    };
    handle.dispatchEvent(makePointer("pointerdown", 320));
    window.dispatchEvent(makePointer("pointermove", 500));
    window.dispatchEvent(makePointer("pointerup", 500));
    await flush();
    expect(JSON.parse(localStorage.getItem("rfd-fyi-ui")).columnWidths.title).toBe(500);
    expect(root.querySelector(".deal-table__col-title").style.width).toBe("500px");

    // Double-click resize handle resets that column width
    handle.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    await flush();
    expect(JSON.parse(localStorage.getItem("rfd-fyi-ui")).columnWidths.title).toBeUndefined();

    // Reset all columns from the popover
    popover.querySelector(".columns-popover__reset").click();
    await flush();
    expect(root.querySelector('th[data-col-key="dealer"]')).not.toBeNull();
    const headersReset = [...root.querySelectorAll("thead th")].map((th) => th.dataset.colKey);
    expect(headersReset.slice(0, 3)).toEqual(["score", "title", "dealer"]);
  });
});

describe("App sync token resilience", () => {
  it("normalizes Bearer/quoted pasted tokens, does not autofill-commit untouched tokens, and allows clearing rejected tokens", async () => {
    installFetch({
      "/api/tracker": (_url, init) => {
        const auth = init?.headers?.Authorization;
        if (auth === "Bearer valid-secret") return jsonResponse({ items: [], syncAvailable: true });
        return jsonResponse({ error: "Unauthorized", syncAvailable: true }, 401);
      },
      "/api/pins": (_url, init) => {
        const auth = init?.headers?.Authorization;
        if (auth === "Bearer valid-secret") return jsonResponse({ items: [], syncAvailable: true });
        return jsonResponse({ error: "Unauthorized", syncAvailable: true }, 401);
      },
      [`${window.location.origin}/mcp`]: (_url, init) => {
        const auth = init?.headers?.Authorization;
        if ((init?.method || "GET") === "GET") {
          return jsonResponse({
            enabled: true,
            authenticated: auth === "Bearer valid-secret",
            personalToolsConfigured: true,
            tools: ["search_deals"],
          });
        }
        return jsonResponse({ jsonrpc: "2.0", id: 1, result: { tools: [{ name: "search_deals" }] } });
      },
    });

    // Seed a rejected token in localStorage
    localStorage.setItem("barfd-sync-token", "wrong-token");
    await mountApp();

    await vi.waitFor(() => {
      expect(root.querySelector(".feed-status-bar__error")?.textContent).toContain("Sync token was rejected");
    });

    // Open Settings and verify the token input is type="text" (masked via CSS) so password managers don't autofill it
    const fixBtn = [...root.querySelectorAll(".feed-status-bar__action")].find((el) => el.textContent.includes("Fix in Settings"));
    fixBtn.click();
    await flush();
    const dialog = root.querySelector("dialog.settings-dialog");
    expect(dialog.open).toBe(true);
    const tokenInput = dialog.querySelector('input[name="barfd-sync-token"]');
    expect(tokenInput.type).toBe("text");
    expect(tokenInput.classList.contains("token-input--masked")).toBe(true);

    // Test endpoint reports rejected token rather than green Connected
    const testBtn = [...dialog.querySelectorAll(".btn")].find((el) => el.textContent.includes("Test endpoint"));
    testBtn.click();
    await vi.waitFor(() => {
      expect(dialog.querySelector(".test-status--warn")?.textContent).toContain("rejected");
    });

    // Pasting "Authorization: Bearer valid-secret" normalizes cleanly and succeeds
    tokenInput.value = ' "Authorization: Bearer valid-secret" ';
    tokenInput.dispatchEvent(new Event("input"));
    tokenInput.dispatchEvent(new Event("change"));
    await flush();
    expect(localStorage.getItem("barfd-sync-token")).toBe("valid-secret");
    await vi.waitFor(() => {
      expect(root.querySelector(".feed-status-bar__error")).toBeNull();
    });

    // Clear token from Settings resets back to local-only
    dialog.querySelector('[aria-label="Clear sync token"]').click();
    await flush();
    expect(localStorage.getItem("barfd-sync-token")).toBeNull();
  });
});
