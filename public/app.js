// Page légère : aucun script tiers, aucun tracker. textContent uniquement (pas d'innerHTML).
const REFRESH_MS = 60_000;
const $ = (s) => document.querySelector(s);

function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
}

const hhmm = (iso) =>
  new Date(iso).toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit" });
// "4 min" sous l'heure, "2 h 15" au-delà (évite les "180 min")
function eta(iso) {
  const m = Math.max(0, Math.round((new Date(iso) - Date.now()) / 60000));
  if (m < 60) return `${m} min`;
  const r = m % 60;
  return `${Math.floor(m / 60)} h${r ? " " + String(r).padStart(2, "0") : ""}`;
}

// Dictons : un tiré au hasard à chaque ouverture (traduction au survol / appui long)
const MOTTOS = [
  ["Veni, Vidi, Supprimi", "Je suis venu, j'ai vu, il était supprimé."],
  ["Carpe Trainum", "Saisis le train. Le prochain sera en retard."],
  ["Retardum humanum est, supprimere diabolicum", "Le retard est humain, la suppression est diabolique."],
  ["Ad Terminum per Aspera", "Jusqu'au terminus, à travers les épreuves."],
  ["Ad Domum per Retarda", "Jusqu'à la maison, à travers les retards."],
];
const [latin, fr] = MOTTOS[Math.floor(Math.random() * MOTTOS.length)];
$("#motto").textContent = `« ${latin} »`;
$("#motto").title = fr;

// --- Derniers horaires reçus, gardés dans le téléphone (localStorage) -------------------
// Sert quand PRIM est en panne ou quand le téléphone n'a pas de réseau (quai, tunnel).
// Les horaires sont absolus : le "dans X min" est recalculé, et les trains partis sont retirés.
const CACHE_KEY = "rptt:last";
const MAX_STALE_MS = 3 * 3600_000; // au-delà de 3 h, les données ne servent plus à rien

function loadCache() {
  try {
    return JSON.parse(localStorage.getItem(CACHE_KEY)) ?? {};
  } catch {
    return {}; // stockage indisponible (navigation privée, quota...) : on fait sans
  }
}
function saveCache(c) {
  try {
    localStorage.setItem(CACHE_KEY, JSON.stringify(c));
  } catch {}
}

// Complète les trajets sans données avec la dernière version connue
function withCache(data) {
  const cache = loadCache();
  cache.trips ??= {};
  const now = Date.now();
  const fresh = (at) => at && now - new Date(at) < MAX_STALE_MS;

  const trips = data.trips.map((t) => {
    if (t.departures) {
      cache.trips[t.label] = { at: data.updated, departures: t.departures };
      return t;
    }
    const c = cache.trips[t.label];
    if (!fresh(c?.at)) return t;
    return {
      ...t,
      departures: c.departures.filter((d) => new Date(d.time) >= now - 60_000),
      staleAt: c.at,
    };
  });

  let { alerts } = data;
  let alertsStaleAt = null;
  if (alerts) cache.alerts = { at: data.updated, alerts };
  else if (fresh(cache.alerts?.at)) ({ alerts, at: alertsStaleAt } = cache.alerts);

  cache.order = data.trips.map((t) => t.label);
  saveCache(cache);
  return { ...data, trips, alerts, alertsStaleAt };
}

// Hors ligne : reconstruit la page uniquement depuis le cache
function offlineData() {
  const cache = loadCache();
  if (!cache.order?.length) return null;
  return withCache({
    updated: null,
    trips: cache.order.map((label) => ({ label, departures: null })),
    alerts: null,
  });
}

function row(d) {
  const cancelled = d.status === "cancelled";
  const li = el("li", cancelled ? "cancel" : d.delay > 0 ? "late" : "");

  li.append(el("span", "eta", cancelled ? "—" : eta(d.time)));

  const info = el("span", "info");
  info.append(el("span", "dest", d.dest || "?"));
  if (d.mission) info.append(el("span", "mission", d.mission));
  li.append(info);

  const right = el("span", "right");
  right.append(el("span", "time", hhmm(d.time)));
  if (cancelled) right.append(el("span", "tag", "Supprimé"));
  else if (d.delay > 0) right.append(el("span", "tag", `+${d.delay} min`));
  if (d.platform) right.append(el("span", "platform", `Voie ${d.platform}`));
  li.append(right);

  // Heure d'arrivée ("—" si la gare d'arrivée ne l'annonce pas encore)
  const arr = el("span", "right arr");
  arr.append(el("span", "time", d.arrival && !cancelled ? hhmm(d.arrival) : "—"));
  arr.append(el("span", "platform", "arrivée"));
  li.append(arr);

  return li;
}

function render(data) {
  // Info trafic
  const alerts = $("#alerts");
  alerts.replaceChildren();
  if (data.alerts === null) {
    alerts.append(el("p", "alert warn", `Info trafic indisponible${data.alertsError ? ` (${data.alertsError})` : ""}`));
  } else if (data.alerts.length === 0) {
    alerts.append(el("p", "alert ok", "✓ Pas de perturbation signalée"));
  } else {
    data.alerts.forEach((a) => {
      // Rouge = interrompu, pêche = perturbé, bleu = information. Détail dépliable s'il existe.
      const cls = a.level === "blocking" ? "ko" : a.level === "disrupted" ? "mid" : a.level ? "info" : "ko";
      const head = el("span");
      head.append(el("strong", null, `${a.line} · `), `${a.future ? "À venir · " : ""}${a.title ?? a.text}`);
      if (a.body) {
        const det = el("details", `alert ${cls}`);
        const sum = el("summary");
        sum.append(head);
        det.append(sum, el("p", "alert-body", a.body));
        alerts.append(det);
      } else {
        const p = el("p", `alert ${cls}`);
        p.append(head);
        alerts.append(p);
      }
    });
  }
  // Une partie des lignes en erreur : on le signale sans masquer les alertes reçues
  if (data.alerts && data.alertsError) alerts.append(el("p", "stale", `⚠ Info trafic incomplète (${data.alertsError})`));
  if (data.alertsStaleAt) alerts.append(el("p", "stale", `⏱ Info trafic de ${hhmm(data.alertsStaleAt)}`));

  // Trajets
  const main = $("#trips");
  main.replaceChildren();
  for (const trip of data.trips) {
    const card = el("section", "card");
    card.append(el("h2", null, trip.label));
    if (trip.staleAt) {
      card.classList.add("is-stale");
      card.append(el("p", "stale", `⏱ Données de ${hhmm(trip.staleAt)}${trip.error ? ` · ${trip.error}` : " · PRIM injoignable"}`));
    }
    if (trip.departures === null) {
      card.append(el("p", "muted", `Données indisponibles${trip.error ? ` (${trip.error})` : ""}`));
    } else if (trip.departures.length === 0) {
      card.append(el("p", "muted", trip.staleAt ? "Plus aucun départ dans ces données" : "Aucun départ annoncé"));
    } else {
      const ul = el("ul");
      trip.departures.forEach((d) => ul.append(row(d)));
      card.append(ul);
    }
    main.append(card);
  }

  if (data.updated) $("#updated").textContent = `Mis à jour à ${hhmm(data.updated)}`;
}

async function refresh() {
  const btn = $("#refresh");
  btn.classList.add("spin");
  try {
    const r = await fetch("/api/departures", { cache: "no-store" });
    const data = await r.json();
    if (!r.ok) throw new Error(data.error || r.status);
    render(withCache(data));
  } catch (e) {
    // Pas de réseau ou API en erreur : on réaffiche les derniers horaires connus
    const offline = offlineData();
    if (offline) render(offline);
    $("#updated").textContent = navigator.onLine === false
      ? "Hors ligne · derniers horaires connus"
      : `Erreur : ${e.message}${offline ? " · derniers horaires connus" : ""}`;
  } finally {
    btn.classList.remove("spin");
  }
}

// Rafraîchit seulement quand la page est visible (économie batterie + quota)
let timer;
function schedule() {
  clearInterval(timer);
  if (document.visibilityState === "visible") {
    refresh();
    timer = setInterval(refresh, REFRESH_MS);
  }
}
document.addEventListener("visibilitychange", schedule);
$("#refresh").addEventListener("click", refresh);
schedule();
