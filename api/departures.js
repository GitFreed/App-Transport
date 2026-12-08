// Fonction serverless Vercel : proxy PRIM (IDFM) -> JSON compact pour la page.
// - La clé API reste côté serveur (PRIM_API_KEY), jamais dans le navigateur.
// - Les trajets sont définis dans TRIPS_CONFIG (variable d'env) : aucune gare
//   personnelle n'est écrite dans le dépôt.
// - Aucun paramètre utilisateur n'est relayé vers PRIM : pas d'open proxy, pas de SSRF.

const PRIM = "https://prim.iledefrance-mobilites.fr/marketplace";
const MAX_DEPARTURES = 5;
const MAX_TRIP_MIN = 120; // durée max plausible d'un trajet, pour l'appariement des arrivées

/* Format attendu de TRIPS_CONFIG (JSON) — voir README :
{
  "lines": { "RER A": "C01742" },
  "trips": [
    { "label": "Domicile → Travail", "stop": "STIF:StopArea:SP:12345:",
      "to": ["STIF:StopArea:SP:67890:"],
      "lines": ["RER A"], "exclude": ["Gare terminus"] },
    { "label": "Travail → Domicile", "stop": "STIF:StopArea:SP:67890:",
      "lines": ["RER A"], "include": ["Ma gare"] }
  ]
}
*/

function loadConfig() {
  const cfg = JSON.parse(process.env.TRIPS_CONFIG ?? "null");
  if (!cfg?.lines || !Array.isArray(cfg.trips)) throw new Error("TRIPS_CONFIG invalide");
  const list = (x) => (x == null ? [] : [].concat(x)).map((s) => String(s).toLowerCase());
  return {
    lines: cfg.lines,
    trips: cfg.trips.map((t) => ({
      label: String(t.label),
      stop: String(t.stop),
      to: (t.to == null ? [] : [].concat(t.to)).map(String), // gare(s) d'arrivée, optionnel
      lineIds: list(t.lines).length
        ? [].concat(t.lines).map((name) => cfg.lines[name]).filter(Boolean)
        : Object.values(cfg.lines),
      include: list(t.include), // garder si la destination contient l'un de ces mots
      exclude: list(t.exclude), // écarter si la destination contient l'un de ces mots
    })),
  };
}

async function prim(path) {
  const r = await fetch(`${PRIM}${path}`, {
    headers: { apikey: process.env.PRIM_API_KEY, Accept: "application/json" },
    signal: AbortSignal.timeout(8000),
  });
  if (!r.ok) throw new Error(`PRIM HTTP ${r.status}`);
  return r.json();
}

// SIRI Lite encapsule les valeurs dans {value} ou [{value}]
const val = (x) => (Array.isArray(x) ? x[0]?.value : x?.value) ?? "";
const diffMin = (a, b) => Math.round((new Date(a) - new Date(b)) / 60000);

// Une requête PRIM par gare et par appel API, même si la gare sert à plusieurs trajets
function stopFetcher() {
  const cache = new Map();
  return (stop) => {
    if (!cache.has(stop)) {
      cache.set(
        stop,
        prim(`/stop-monitoring?MonitoringRef=${encodeURIComponent(stop)}`).then(
          (data) => data?.Siri?.ServiceDelivery?.StopMonitoringDelivery?.[0]?.MonitoredStopVisit ?? []
        )
      );
    }
    return cache.get(stop);
  };
}

function parseVisit({ MonitoredVehicleJourney: j = {} }) {
  const c = j.MonitoredCall ?? {};
  const f = j.FramedVehicleJourneyRef?.DatedVehicleJourneyRef;
  return {
    j, c,
    ref: typeof f === "string" ? f : val(f),
    line: val(j.LineRef),
    dest: val(j.DestinationName) || val(c.DestinationDisplay),
    mission: val(j.JourneyNote),
  };
}

// Heure d'arrivée : même course (ref) si les sources concordent ; sinon même mission + même
// destination, première arrivée après le départ (les données SNCF et RATP n'ont pas toujours
// les mêmes identifiants de course).
// `claimed` : identifiants des courses déjà au départ, pour qu'un train n'emprunte pas
// l'heure d'arrivée d'un autre via l'appariement par mission.
function findArrival(d, arrivals, claimed) {
  if (d.status === "cancelled") return null;
  const dep = new Date(d.time);
  const byRef = d.ref && arrivals.find((a) => a.ref === d.ref);
  if (byRef) return byRef.time;
  const cand = arrivals
    .filter(
      (a) =>
        !claimed.has(a.ref) &&
        d.mission && a.mission === d.mission && a.dest === d.dest &&
        new Date(a.time) > dep && diffMin(a.time, dep) <= MAX_TRIP_MIN
    )
    .sort((a, b) => new Date(a.time) - new Date(b.time));
  return cand[0]?.time ?? null;
}

async function departures(trip, getStop) {
  const visits = await getStop(trip.stop);
  const now = Date.now();

  const list = visits
    .map((v) => {
      const { c, ref, line, dest, mission } = parseVisit(v);
      const expected = c.ExpectedDepartureTime ?? c.ExpectedArrivalTime;
      const aimed = c.AimedDepartureTime ?? c.AimedArrivalTime;
      return {
        ref, line, dest, mission,
        time: expected ?? aimed,
        delay: expected && aimed ? diffMin(expected, aimed) : 0,
        status: c.DepartureStatus ?? c.ArrivalStatus ?? "",
        platform: (val(c.ArrivalPlatformName) || val(c.DeparturePlatformName)).replace(/^unknown$/i, ""),
      };
    })
    .filter((d) => {
      const dest = d.dest.toLowerCase();
      return (
        d.time &&
        new Date(d.time) >= now - 60_000 &&
        trip.lineIds.some((id) => d.line.includes(id)) &&
        (!trip.include.length || trip.include.some((w) => dest.includes(w))) &&
        !trip.exclude.some((w) => dest.includes(w))
      );
    })
    .sort((a, b) => new Date(a.time) - new Date(b.time));

  // Arrivées : une gare d'arrivée HS ne bloque pas les départs (arrivée = null)
  const arrivals = (
    await Promise.all(trip.to.map((s) => getStop(s).catch(() => [])))
  ).flat().map((v) => {
    const { c, ref, dest, mission } = parseVisit(v);
    return { ref, dest, mission, time: c.ExpectedArrivalTime ?? c.AimedArrivalTime };
  }).filter((a) => a.time);

  const claimed = new Set(list.map((d) => d.ref).filter(Boolean));
  const withArrival = list.map((d) => ({
    ...d,
    arrival: arrivals.length ? findArrival(d, arrivals, claimed) : null,
  }));

  // Trains sans arrêt à la gare d'arrivée (ex. branche qui contourne la gare d'arrivée) :
  // un train sans arrivée est masqué si un train PLUS TARDIF de la même ligne en a une.
  // Ça prouve que la gare d'arrivée annonce déjà cette période, donc ce train n'y passe pas.
  // Les derniers trains de la liste (hors horizon de la gare d'arrivée) restent affichés avec
  // "—", et les trains supprimés restent toujours visibles.
  const kept = withArrival.filter(
    (d, i) =>
      d.arrival ||
      d.status === "cancelled" ||
      !withArrival.some((o, j) => j > i && o.line === d.line && o.arrival)
  );

  return kept.slice(0, MAX_DEPARTURES).map(({ line, ref, ...d }) => d);
}

// --- Info trafic : API « Calculateur IDFM – Messages Info Trafic (v2) » (Navitia) ---------
// Plus complète que les messages des écrans (incidents, travaux, médias) et recommandée par IDFM.
const TRAFFIC_TTL = 180_000; // 3 min : l'info trafic bouge moins vite que les horaires
const trafficCache = new Map(); // cache best-effort tant que l'instance Vercel reste chaude
const EFFECT_LEVEL = {
  NO_SERVICE: "blocking",
  SIGNIFICANT_DELAYS: "disrupted", REDUCED_SERVICE: "disrupted", DETOUR: "disrupted",
  MODIFIED_SERVICE: "disrupted", STOP_MOVED: "disrupted",
};
const LEVEL_RANK = { blocking: 0, disrupted: 1, info: 2 };

// Date du jour à Paris (Vercel tourne en UTC), au format Navitia AAAAMMJJ
const parisDay = () =>
  new Intl.DateTimeFormat("fr-CA", { timeZone: "Europe/Paris", year: "numeric", month: "2-digit", day: "2-digit" })
    .format(new Date()).replaceAll("-", "");

const ENTITIES = {
  nbsp: " ", eacute: "é", egrave: "è", ecirc: "ê", euml: "ë", agrave: "à", acirc: "â", ccedil: "ç",
  icirc: "î", iuml: "ï", ocirc: "ô", ugrave: "ù", ucirc: "û", Eacute: "É", Egrave: "È", Agrave: "À",
  rsquo: "’", lsquo: "‘", laquo: "«", raquo: "»", hellip: "…", ndash: "–", mdash: "—", deg: "°",
};
// Les messages Navitia contiennent du HTML : texte brut uniquement (affiché via textContent)
const stripHtml = (s) =>
  s.replace(/<br\s*\/?>|<\/p>/gi, "\n").replace(/<[^>]+>/g, "")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(+n))
    .replace(/&(\w+);/g, (m, e) => ENTITIES[e] ?? m)
    .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'")
    .replace(/&amp;/g, "&").replace(/[ \t]+/g, " ").replace(/\n\s*\n+/g, "\n").trim();

async function traffic(name, id) {
  const base = `/v2/navitia/line_reports/lines/${encodeURIComponent(`line:IDFM:${id}`)}/line_reports?disable_geojson=true&count=50`;
  const day = parisDay();
  let data;
  try {
    data = await prim(`${base}&since=${day}T000000&until=${day}T235959`);
  } catch (e) {
    if (!/HTTP 400/.test(e.message)) throw e;
    data = await prim(base); // filtre de date refusé : on prend tout, les "past" sont écartés ensuite
  }
  return (data?.disruptions ?? [])
    .filter((x) => x.status !== "past")
    .map((x) => {
      let title = "", body = "";
      for (const m of x.messages ?? []) {
        const t = stripHtml(m.text ?? "");
        if (!t) continue;
        if ((m.channel?.types ?? []).includes("title")) title ||= t;
        else if (t.length > body.length) body = t; // garde le message le plus détaillé
      }
      title ||= body.slice(0, 140);
      return {
        line: name,
        title,
        body: body && body !== title ? body.slice(0, 800) : "",
        level: EFFECT_LEVEL[x.severity?.effect] ?? "info",
        future: x.status === "future",
      };
    })
    .filter((a) => a.title && !/ascenseur|escalier|escalator/i.test(a.title)); // pannes d'ascenseur masquées
}

async function trafficCached(name, id) {
  const c = trafficCache.get(id);
  if (c && Date.now() - c.at < TRAFFIC_TTL) return c.value;
  const value = await traffic(name, id);
  trafficCache.set(id, { at: Date.now(), value });
  return value;
}

export default async function handler(req, res) {
  let cfg;
  try {
    if (!process.env.PRIM_API_KEY) throw new Error("PRIM_API_KEY manquante");
    cfg = loadConfig();
  } catch (e) {
    res.setHeader("Cache-Control", "no-store");
    return res.status(500).json({ error: e.message });
  }

  // Chaque bloc échoue indépendamment : une gare HS n'empêche pas d'afficher le reste
  const getStop = stopFetcher();
  const errMsg = (e) => (e.name === "TimeoutError" ? "PRIM ne répond pas" : e.message);
  const [trips, traffics] = await Promise.all([
    Promise.all(
      cfg.trips.map(async (t) => {
        try {
          return { label: t.label, departures: await departures(t, getStop) };
        } catch (e) {
          // Cause visible dans la page et dans les logs Vercel (jamais la clé : seulement le code HTTP)
          console.error(`[${t.label}]`, e);
          return { label: t.label, departures: null, error: errMsg(e) };
        }
      })
    ),
    // allSettled : une ligne en erreur n'efface pas les alertes des autres lignes
    Promise.allSettled(Object.entries(cfg.lines).map(([n, id]) => trafficCached(n, id))),
  ]);

  const lineNames = Object.keys(cfg.lines);
  const failed = traffics
    .map((r, i) => (r.status === "rejected" ? `${lineNames[i]} : ${errMsg(r.reason)}` : null))
    .filter(Boolean);
  if (failed.length) console.error("[info trafic]", failed.join(" | "));
  const ok = traffics.filter((r) => r.status === "fulfilled");
  const seen = new Set();
  const alerts = ok.length
    ? ok.flatMap((r) => r.value)
        .filter((a) => !seen.has(a.title) && seen.add(a.title))
        .sort((a, b) => a.future - b.future || LEVEL_RANK[a.level] - LEVEL_RANK[b.level])
    : null;
  const alertsError = failed.length ? failed.join(" · ") : undefined;

  // Cache CDN 60 s : protège le quota PRIM même si l'URL est appelée en boucle
  res.setHeader("Cache-Control", "public, s-maxage=60, stale-while-revalidate=60");
  res.status(200).json({ updated: new Date().toISOString(), trips, alerts, alertsError });
}
