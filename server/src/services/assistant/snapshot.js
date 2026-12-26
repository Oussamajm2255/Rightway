const queries = require('./queries');
const tools = require('./tools');
const { recentSignals } = require('./signals');
const { day, moment, money, TIME_ZONE } = require('./format');

// The figures of the moment, sent along with each question so that the usual ones are answered at once.
const FRESH_MS = 60_000;
const USABLE_MS = 3 * 60_000; // still sent, while a newer one is being prepared

const names = (list, count) => list.slice(0, count).map((p) => p.produit);

async function build() {
  const today = day();
  const [month, recent, expenses, declared, closed, team, teamBefore, open, late, out, low, asleep, pending, vehicles, monthEnd, nextMonth, teamMonth, toBuy, fixed, fuel, basics, removed, cancelled, products] = await Promise.all([
    tools.read('bilan', { du: `${today.slice(0, 8)}01` }), tools.read('bilan'), tools.read('prelevements', { par: 'categorie' }), tools.read('ventes', { par: 'commercial', base: 'declaration', du: today }),
    tools.read('ventes', { par: 'total', du: today }), tools.read('commerciaux'),
    tools.read('commerciaux', { du: day(new Date(), 59), au: day(new Date(), 30) }), tools.read('livraisons'), tools.read('livraisons', { en_retard: true }),
    tools.read('stock', { filtre: 'rupture' }), tools.read('stock', { filtre: 'faible', tri: 'jours_restants' }), tools.read('stock', { filtre: 'dormant', tri: 'valeur' }),
    tools.read('a_traiter'), tools.read('vehicules_en_direct'), tools.read('fin_de_mois'), tools.read('simulation'), tools.read('commerciaux', { du: `${today.slice(0, 8)}01` }), tools.read('stock', { filtre: 'a_commander' }), tools.read('prelevements', { par: 'charges_fixes' }), queries.findFuel({ from: day(new Date(), 29), to: today }), queries.findBasics(),
    queries.findStockMovements({ from: day(new Date(), 29), to: today, type: 'AJUSTEMENT' }), tools.read('livraisons', { statut: 'ANNULE', du: day(new Date(), 29) }), queries.findStock(),
  ]);
  const revenueBefore = new Map(teamBefore.liste.map((c) => [c.commercial, c.chiffre_affaires]));
  const everyone = [...team.liste, ...teamBefore.liste.filter((c) => !team.liste.some((t) => t.commercial === c.commercial)).map((c) => ({ ...c, chiffre_affaires: 0, livraisons_cloturees: 0, taux_vendu_pct: null }))];
  const priceOf = new Map(products.map((p) => [p.name, p.purchase_price]));
  const taken = removed.filter((m) => m.quantity < 0).map((m) => ({ produit: m.product, quantite: m.quantity, valeur: money(-m.quantity * (priceOf.get(m.product) || 0)), raison: m.reason, par: m.by, le: m.day }));
  const missing = out.liste.filter((p) => p.vendues_30_jours >= queries.STILL_SELLS);
  return {
    maintenant: new Date().toLocaleString('fr-FR', { timeZone: TIME_ZONE, weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit' }),
    premieres_donnees_le: basics.first_day, magasins_enregistres: basics.stores,
    mois_en_cours: month.periode, memes_dates_le_mois_d_avant: month.periode_precedente, pourquoi_ce_mois_est_different: month.pourquoi_ca_change, fin_de_mois: monthEnd,
    mois_prochain: { mois: nextMonth.mois, benefice_net_sans_rien_changer: nextMonth.sans_rien_changer.benefice_net, pour_ne_pas_perdre_d_argent: nextMonth.pour_ne_pas_perdre_d_argent },
    derniers_30_jours: recent.periode, les_30_jours_d_avant: recent.periode_precedente,
    depenses_30_jours: expenses.liste.slice(0, 6),
    voitures_30_jours: {
      location: team.location_des_voitures?.deja_paye_sur_la_periode || 0, gazoil: money(fuel.reduce((sum, f) => sum + f.amount, 0)),
      a_savoir: 'Totaux de lignes écrites différemment, déjà dans depenses_30_jours. Pour classer les dépenses, prends ces deux postes à la place de la catégorie transport.',
    }, stock_au_prix_de_vente: month.stock_aujourdhui_au_prix_de_vente,
    aujourdhui: {
      ventes_declarees: declared.total, par_commercial: declared.liste.map((c) => ({ nom: c.commercial, vendues: c.vendues, ca: c.chiffre_affaires })),
      ca_cloture: closed.total.chiffre_affaires,
    },
    // Already in order, so that nobody has to be compared
    commerciaux_ce_mois_du_moins_au_plus_rentable: teamMonth.liste.filter((c) => c.reste_apres_salaire_et_frais !== undefined)
      .sort((a, b) => a.reste_apres_salaire_et_frais - b.reste_apres_salaire_et_frais)
      .map((c) => ({
        nom: c.commercial, arrive_le: c.compte_cree_le, ca: c.chiffre_affaires, livraisons: c.livraisons_cloturees, reste_apres_salaire_et_frais: c.reste_apres_salaire_et_frais, reste_apres_part_de_location: c.reste_apres_location,
      })),
    effectif: { commerciaux_actifs: teamMonth.liste.filter((c) => c.reste_apres_salaire_et_frais !== undefined).length, vehicules: vehicles.liste.length },
    charges_fixes_par_mois: fixed.liste.map((c) => `${c.description || c.categorie} : ${c.total_par_mois} DT`),
    location_des_voitures_ce_mois: teamMonth.location_des_voitures,
    commerciaux_30_jours: everyone.map((c) => ({
      nom: c.commercial, compte: c.compte === 'actif' ? undefined : c.compte, arrive_le: c.compte_cree_le, derniere_tournee_le: c.derniere_tournee_le?.slice(0, 10), plaque: c.plaque_du_vehicule, ca_30_derniers_jours: c.chiffre_affaires, ca_30_jours_d_avant: revenueBefore.get(c.commercial) || 0, livraisons: c.livraisons_cloturees, taux_vendu_pct: c.taux_vendu_pct, ouvertes: c.livraisons_ouvertes, ecarts_non_payes: c.ecarts_non_payes || undefined,
    })),
    controles_30_jours: {
      ecarts_de_caisse: recent.periode.ecarts,
      sorties_de_stock_a_la_main: { nombre: taken.length, valeur_achat: money(taken.reduce((sum, m) => sum + m.valeur, 0)), principales: taken.sort((a, b) => b.valeur - a.valeur).slice(0, 5) },
      livraisons_annulees: cancelled.liste.slice(0, 8).map((l) => `${l.reference} (${l.commercial})`),
    },
    livraisons_ouvertes: open.par_statut,
    livraisons_qui_trainent: late.liste.slice(0, 8).map((l) => ({ ref: l.reference, lien: l.lien, commercial: l.commercial, statut: l.statut, jours: l.jours_dans_ce_statut, marchandise: l.marchandise })),
    stock: {
      en_rupture_alors_qu_ils_se_vendent: { nombre: missing.length, principaux: names(missing, 10) },
      a_racheter_pour_15_jours: {
        cout_achat: toBuy.commande_totale.cout_achat, unites: toBuy.commande_totale.unites,
        principaux: [...toBuy.liste].sort((a, b) => b.cout_de_la_commande - a.cout_de_la_commande).slice(0, 5).map((p) => `${p.produit} (${p.categorie}) : ${p.a_commander} pour ${Math.round(p.cout_de_la_commande)} DT`),
      },
      bientot_epuise: low.liste.slice(0, 10).map((p) => `${p.produit} (${p.au_depot} au dépôt, ${p.jours_restants} j)`),
      dort_depuis_45_jours: names(asleep.liste, 6), valeur_qui_dort: asleep.valeur_au_depot.prix_achat,
    },
    demandes_en_attente: Object.fromEntries(Object.entries(pending).map(([kind, list]) => [kind, list.length]).filter(([, count]) => count)),
    demandes_a_savoir: 'Une avance ou un prélèvement en attente ne bloque ni tournée ni vente. Un retour en attente empêche seulement de clôturer cette livraison.',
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
