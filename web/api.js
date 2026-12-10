// One way to reach the data, whichever way the dashboard is running:
//  * "server":  python server.py on your computer (data in data/tracker.db)
//  * "browser": a static site such as GitHub Pages (data saved in this browser)

let modePromise = null;

export function mode() {
  if (!modePromise) {
    modePromise = fetch("api/mode", { cache: "no-store" })
      .then(r => (r.ok ? r.json() : null))
      .then(j => (j && j.mode === "server" ? "server" : "browser"))
      .catch(() => "browser");
  }
  return modePromise;
}

export async function api(method, path, body) {
  if ((await mode()) === "browser") {
    const local = await import("./local-api.js");
    return local.handle(method, path, body);
  }
  const res = await fetch(`api/${path}`, {
    method,
    headers: body ? { "Content-Type": "application/json" } : {},
    body: body ? JSON.stringify(body) : undefined,
  });
  const out = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(out.error || `failed (${res.status})`);
  return out;
}
