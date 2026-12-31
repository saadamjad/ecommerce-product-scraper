const $ = (id) => document.getElementById(id);
const VIEWS = ["link", "review", "progress", "done", "failed"];
const STEP = { link: 0, review: 1, progress: 2, failed: 2, done: 3 };
const RACK_SIZE = 24;
const TRIAL = 5;
const MESSAGES = {
  "invalid-link": "That doesn't look like a store link. Try something like example-store.com.",
  "blocked": "This store doesn't allow automated access, so its products can't be exported.",
  "no-products": "We couldn't find products here. Check that this is the store's home page.",
  "unreachable": "We couldn't reach this store. Check the link and your connection, then try again.",
  "busy": "Another export is already running. Reload this page to see it.",
  "file-missing": "The ZIP file is no longer in the output folder. Export the store again.",
  "offline": "The app isn't running. Start it again with npm start, then this page will reconnect.",
};
const messageFor = (error) =>
  MESSAGES[error.code] ?? `Something went wrong in the app${error.detail ? `: ${error.detail}` : "."}`;

let view = null;
let preview = null;
let status = { phase: "idle" };

const number = (n) => n.toLocaleString("en-US");
const plural = (n, word) => `${number(n)} ${word}${n === 1 ? "" : "s"}`;

function money(price, currency) {
  if (price === null) return "No price";
  try {
    return new Intl.NumberFormat("en-US", { style: "currency", currency }).format(price);
  } catch {
    return `${number(price)} ${currency ?? ""}`.trim();
  }
}

function duration(seconds) {
  if (seconds < 90) return "about a minute";
  if (seconds < 55 * 60) return `about ${Math.round(seconds / 60)} minutes`;
  const hours = Math.round(seconds / 1800) / 2;
  return hours <= 1 ? "about an hour" : `about ${hours} hours`;
}

function size(bytes) {
  const mb = bytes / 1e6;
  return mb < 1 ? "under 1 MB" : `${number(Math.round(mb))} MB`;
}

async function api(path, body) {
  let res;
  try {
    res = await fetch(`/api/${path}`, body && {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
  } catch {
    throw { code: "offline" };
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw data;
  return data;
}

function show(next) {
  if (view === next) return;
  const first = view === null;
  view = next;
  if (next !== "progress" && $("stop-dialog").open) $("stop-dialog").close();
  for (const id of VIEWS) $(id).hidden = id !== next;
  [...$("steps").children].forEach((li, i) => {
    li.classList.toggle("past", i < STEP[next]);
    if (i === STEP[next]) li.setAttribute("aria-current", "step");
    else li.removeAttribute("aria-current");
  });
  if (next === "link") $("url").focus();
  else if (!first) $(next).querySelector("h1").focus();
  if (!first) scrollTo(0, 0);
}

/** Runs an action with its button disabled, so it can't be pressed twice. */
async function working(button, label, errorBox, action) {
  if (button.disabled) return;
  const text = button.textContent;
  button.disabled = true;
  button.textContent = label;
  errorBox.textContent = "";
  try {
    await action();
  } catch (error) {
    errorBox.textContent = messageFor(error);
  } finally {
    button.disabled = false;
    button.textContent = text;
  }
}

// Step 1: paste link

$("link-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const url = $("url").value.trim();
  $("url").removeAttribute("aria-invalid");
  await working($("check"), "Checking…", $("url-error"), async () => {
    if (!url) throw { code: "invalid-link" };
    $("url").readOnly = true;
    $("checking").hidden = false;
    try {
      preview = await api("check", { url });
    } finally {
      $("url").readOnly = false;
      $("checking").hidden = true;
    }
    showReview();
  });
  if ($("url-error").textContent) {
    $("url").setAttribute("aria-invalid", "true");
    $("url").focus();
  }
});

// Step 2: check products

function showReview() {
  const { name, total, widened, samples, secondsPerProduct } = preview;
  $("review-title").textContent = total === null ? "Products found" : `${plural(total, "product")} found`;
  $("review-store").textContent =
    `At ${name}.` +
    (widened ? " This covers the whole store, not only the page you pasted." : "") +
    (total === null ? " This store doesn't say how many it has in total." : "");
  $("samples").replaceChildren(...samples.map((product) => {
    const item = document.createElement("li");
    const photo = document.createElement(product.image ? "img" : "span");
    photo.className = "photo";
    if (product.image) {
      photo.alt = "";
      photo.referrerPolicy = "no-referrer";
      photo.src = product.image;
    }
    const title = document.createElement("p");
    title.textContent = product.title;
    const price = document.createElement("p");
    price.className = "price";
    price.textContent = money(product.price, product.currency);
    item.append(photo, title, price);
    return item;
  }));
  const small = total !== null && total <= TRIAL;
  $("amount").hidden = small;
  document.querySelector(`[name=amount][value=${small ? "all" : "trial"}]`).checked = true;
  $("all-label").textContent = total === null ? "All products" : `All ${number(total)} products`;
  const time = duration((total ?? 0) * secondsPerProduct);
  $("all-hint").textContent =
    total === null ? "Could take a few hours for a large store." : `Takes ${time}.`;
  $("start-error").textContent = "";
  show("review");
}

$("change").addEventListener("click", () => show("link"));

$("start-form").addEventListener("submit", (event) => {
  event.preventDefault();
  const trial = new FormData(event.target).get("amount") === "trial";
  working($("start"), "Starting…", $("start-error"), () => start(preview.url, trial ? TRIAL : null));
});

async function start(url, limit) {
  render(await api("start", { url, limit }));
}

// Step 3: export

function showProgress() {
  const { name, progress, secondsLeft, stopping } = status;
  const { products = 0, images = 0, failedImages = 0, total = null, current, packing } = progress ?? {};
  $("progress-title").textContent = `Exporting ${name}`;
  $("count").textContent = !progress
    ? "Opening the store…"
    : packing || stopping
      ? "Making your ZIP file…"
      : total === null ? `${plural(products, "product")} so far` : `${number(products)} of ${plural(total, "product")}`;
  if (total && !packing && !stopping) {
    $("bar").max = total;
    $("bar").value = products;
  } else {
    $("bar").removeAttribute("value");
  }
  const parts = [`${plural(images, "photo")} saved`];
  if (failedImages) parts.push(`${number(failedImages)} couldn't be downloaded`);
  $("detail").textContent =
    parts.join(", ") + "." + (secondsLeft !== null && !packing && !stopping ? ` ${left(secondsLeft)}` : "");
  $("current").textContent = current && !stopping ? `Now saving ${current}` : "";
  $("stop").disabled = stopping || Boolean(packing);
  $("stop-text").textContent = products
    ? `You'll get a ZIP with the ${plural(products, "product")} finished so far.`
    : "No products are finished yet, so nothing will be saved.";
  showRack();
  show("progress");
}

const left = (seconds) => {
  const text = seconds < 60 ? "less than a minute" : duration(seconds);
  return `${text[0].toUpperCase()}${text.slice(1)} left.`;
};

/** Hangs each finished product's photo in the next free slot. */
function showRack() {
  const rack = $("rack");
  if (rack.children.length === 0 || status.photos.length === 0) {
    const slots = Math.min(RACK_SIZE, status.progress?.total ?? RACK_SIZE);
    rack.replaceChildren(...Array.from({ length: slots }, () => document.createElement("span")));
  }
  const shown = new Set([...rack.querySelectorAll("img")].map((img) => Number(img.dataset.id)));
  for (const id of status.photos) {
    if (shown.has(id)) continue;
    const img = document.createElement("img");
    img.dataset.id = id;
    img.alt = "";
    img.className = "new";
    img.src = `/api/photos/${id}`;
    const free = rack.querySelector("span");
    if (free) free.replaceWith(img);
    else {
      rack.firstElementChild.remove();
      rack.append(img);
    }
  }
}

$("stop").addEventListener("click", () => {
  $("stop-dialog").returnValue = "";
  $("stop-dialog").showModal();
});
$("stop-dialog").addEventListener("close", async () => {
  if ($("stop-dialog").returnValue !== "stop") return;
  try {
    render(await api("stop", {}));
  } catch (error) {
    if (error.code === "offline") setOffline(true);
  }
});

// Step 4: download

function showDone() {
  const { result, limit } = status;
  const { storeTotal } = status.progress;
  const trial = limit !== null && result.products === limit && result.endedEarly === null;
  $("done-title").textContent = result.endedEarly
    ? "Part of your export is ready"
    : trial ? "Your trial export is ready" : "Your export is ready";
  $("done-reason").hidden = !result.endedEarly;
  $("done-reason").textContent = result.endedEarly === "store"
    ? `The store stopped responding after ${plural(result.products, "product")}. You can download what's finished or try again.`
    : `You stopped the export after ${plural(result.products, "product")}.`;
  $("done-summary").textContent =
    `${plural(result.products, "product")} and ${plural(result.images, "photo")}, ${size(result.bytes)}.`;
  const all = $("export-all");
  all.hidden = !trial || (storeTotal !== null && storeTotal <= limit);
  all.textContent = storeTotal === null ? "Export all products" : `Export all ${number(storeTotal)} products`;
  $("retry-early").hidden = !result.endedEarly;
  $("problems").hidden = result.problems.length === 0;
  $("problems").querySelector("summary").textContent =
    result.problems.length === 1 ? "See 1 problem" : `See ${number(result.problems.length)} problems`;
  $("problems").querySelector("ul").replaceChildren(...result.problems.slice(0, 100).map((problem) => {
    const item = document.createElement("li");
    item.textContent = problem;
    return item;
  }));
  $("currency").textContent = result.currency
    ? `Prices are in ${result.currency}. If your site uses another currency, change them before publishing.`
    : "";
  $("download-error").textContent = "";
  show("done");
}

$("download").addEventListener("click", async (event) => {
  event.preventDefault();
  try {
    // Ask first, so a missing file gives a message instead of an error page.
    const res = await fetch("/api/download", { method: "HEAD" }).catch(() => { throw { code: "offline" }; });
    if (!res.ok) throw { code: "file-missing" };
    $("download-error").textContent = "";
    location.href = "/api/download";
  } catch (error) {
    $("download-error").textContent = messageFor(error);
  }
});
$("export-all").addEventListener("click", (event) =>
  working(event.target, "Starting…", $("download-error"), () => start(status.url, null)));
$("retry-early").addEventListener("click", (event) =>
  working(event.target, "Starting…", $("download-error"), () => start(status.url, status.limit)));
$("retry").addEventListener("click", (event) =>
  working(event.target, "Starting…", $("failed-message"), () => start(status.url, status.limit)));
for (const button of document.querySelectorAll(".again")) {
  button.addEventListener("click", async () => {
    await api("reset", {}).then(render, () => setOffline(true));
  });
}

// Keeping the page in step with the app

function render(next) {
  const before = status.phase;
  status = next;
  if (next.phase === "running") showProgress();
  else if (next.phase === "done") showDone();
  else if (next.phase === "failed") {
    $("failed-message").textContent = messageFor(next.error);
    show("failed");
  } else if (view === null || before !== "idle") show("link");
  if (before === "running" && next.phase === "done") $("announce").textContent = "Export finished.";
  document.title = next.phase === "running" && next.progress?.total
    ? `${Math.floor((next.progress.products / next.progress.total) * 100)}% - Product Exporter`
    : next.phase === "done" ? "Ready - Product Exporter" : "Product Exporter";
}

function setOffline(offline) {
  $("offline").hidden = !offline;
  $("offline").textContent = offline ? MESSAGES.offline : "";
}

async function poll() {
  try {
    const next = await api("status");
    setOffline(false);
    if (next.phase !== status.phase || next.phase === "running" || view === null) render(next);
  } catch {
    setOffline(true);
    if (view === null) show("link");
  }
  setTimeout(poll, 1000);
}
poll();
