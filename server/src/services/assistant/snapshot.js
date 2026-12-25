const tools = require('./tools');
const { recentSignals } = require('./signals');
const { day, moment } = require('./format');

// The figures of the moment, sent along with each question so that the usual ones are answered at once.
const FRESH_MS = 60_000;
const USABLE_MS = 3 * 60_000; // still sent, while a newer one is being prepared

const names = (list, count) => list.slice(0, count).map((p) => p.produit);

async function build() {
  const today = day();
  const [month, recent, declared, closed, team, open, late, out, low, asleep, pending, vehicles] = await Promise.all([
    tools.read('bilan', { du: `${today.slice(0, 8)}01` }), tools.read('bilan'), tools.read('ventes', { par: 'commercial', base: 'declaration', du: today }),
    tools.read('ventes', { par: 'total', du: today }), tools.read('commerciaux'), tools.read('livraisons'), tools.read('livraisons', { en_retard: true }),
    tools.read('stock', { filtre: 'rupture' }), tools.read('stock', { filtre: 'faible', tri: 'jours_restants' }), tools.read('stock', { filtre: 'dormant', tri: 'valeur' }),
    tools.read('a_traiter'), tools.read('vehicules_en_direct'),
  ]);
  return {
    releve_le: moment(new Date()),
    mois_en_cours: month.periode, meme_duree_avant: month.periode_precedente,
    derniers_30_jours: recent.periode, les_30_jours_d_avant: recent.periode_precedente, stock_au_prix_de_vente: month.stock_aujourdhui_au_prix_de_vente,
    aujourdhui: {
      ventes_declarees: declared.total, par_commercial: declared.liste.map((c) => ({ nom: c.commercial, vendues: c.vendues, ca: c.chiffre_affaires })),
      ca_cloture: closed.total.chiffre_affaires,
    },
    commerciaux_30_jours: team.liste.map((c) => ({
      nom: c.commercial, compte: c.compte === 'actif' ? undefined : c.compte, ca: c.chiffre_affaires, livraisons: c.livraisons_cloturees, taux_vendu_pct: c.taux_vendu_pct, ouvertes: c.livraisons_ouvertes, ecarts_non_payes: c.ecarts_non_payes || undefined,
    })),
    livraisons_ouvertes: open.par_statut,
    livraisons_qui_trainent: late.liste.slice(0, 8).map((l) => ({ ref: l.reference, lien: l.lien, commercial: l.commercial, statut: l.statut, jours: l.jours_dans_ce_statut, marchandise: l.marchandise })),
    stock: {
      en_rupture: names(out.liste.filter((p) => p.vendues_30_jours > 0), 10),
      bientot_epuise: low.liste.slice(0, 10).map((p) => `${p.produit} (${p.au_depot} au dépôt, ${p.jours_restants} j)`),
      dort_depuis_45_jours: names(asleep.liste, 6), valeur_qui_dort: asleep.valeur_au_depot.prix_achat,
    },
    demandes_en_attente: Object.fromEntries(Object.entries(pending).map(([kind, list]) => [kind, list.length]).filter(([, count]) => count)),
    vehicules: vehicles.liste.map((v) => ({ nom: v.vehicule, conducteur: v.conducteur, etat: v.etat, endroit: v.endroit, magasin: v.magasin })),
  };
}

let current = null; // { at, text: promise }
let signals = null; // the last ones known: never waited for

function refresh() {
  recentSignals().then((found) => {
    const isFirst = !signals;
    signals = found;
    if (isFirst) return refresh().text;
  }).catch(() => {});
  const text = build().then((figures) => JSON.stringify({ ...figures, a_surveiller: signals?.map((s) => `${s.title} : ${s.message}`) }));
  const next = { at: Date.now(), text };
  text.then(() => { current = next; }, () => { if (current === next) current = null; });
  return next;
}

/** Gets everything ready behind the scenes, when the page opens. */
function prepare() {
  get().catch(() => {});
}

/** The figures as text, at most a few minutes old. */
function get() {
  const age = current ? Date.now() - current.at : Infinity;
  if (age < FRESH_MS) return current.text;
  if (age < USABLE_MS) { refresh().text.catch(() => {}); return current.text; }
  current = refresh();
  return current.text;
}

module.exports = { get, prepare };
