const benefitModel = require('../../models/benefit');
const { loadVehicles } = require('../vehicleReport');
const queries = require('./queries');
const { recentSignals } = require('./signals');
const { explainChange } = require('./changes');
const { COMMISSION_RATE } = require('../../models/livraison');
const { projectMonth, simulateNextMonth } = require('./projection');
const { findDays, findUsualStops, namePlaces } = require('./vehicles');
const { day, moment, time, duration, money, percent, placeName } = require('./format');

// Everything the assistant can do: read. Nothing here writes, and no email, phone, password or photo is returned.

const MAX_ROWS = 60;
const MAX_VEHICLE_DAYS = 31;
const NAMED_PLACES = 6;
const DAY_MS = 86_400_000;

const STATUSES = {
  EN_ATTENTE_COMMERCIAL: 'En attente du commercial', CONFIRME: 'Confirmée', EN_COURS: 'En cours', EN_RETOUR: 'En retour',
  EN_ATTENTE_ANNULATION: 'Annulation demandée', ANNULE: 'Annulée', CLOTURE: 'Clôturée',
};
const ECARTS = { PENDING: 'à confirmer', CONFIRMED: 'confirmé, non payé', PAYMENT_REQUESTED: 'paiement à confirmer', PAID: 'payé' };

/** A mistake in the request, told to the model so that it can correct itself. */
const mistake = (message) => Object.assign(new Error(message), { isMistake: true });

const date = (description) => ({ type: 'string', description: `${description} (AAAA-MM-JJ)` });
const PERIOD = { du: date('Premier jour ; par défaut il y a 30 jours'), au: date('Dernier jour ; par défaut aujourd\'hui') };
const COMMERCIAL = { type: 'string', description: 'Nom du commercial, même incomplet' };
const choice = (values, description) => ({ type: 'string', enum: values, description });

function isDate(value) {
  return /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(value)) && new Date(value).toISOString().startsWith(value);
}

function readPeriod(args, { days = 30, max = null } = {}) {
  const to = args.au || day();
  const from = args.du || day(new Date(`${to}T12:00:00Z`), days - 1);
  if (from > to) throw mistake('« du » doit être avant « au ».');
  if (max && (Date.parse(to) - Date.parse(from)) / DAY_MS >= max) throw mistake(`Période trop longue : ${max} jours au maximum.`);
  return { from, to };
}

/** What to compare with: the same dates of the month before when it starts on the 1st, else as many days just before. */
function previousPeriod({ from, to }) {
  const start = new Date(`${from}T12:00:00Z`);
  const before = day(start, 1);
  if (from.endsWith('-01') && from.slice(0, 7) === to.slice(0, 7)) {
    const isWholeMonth = day(new Date(`${to}T12:00:00Z`), -1).endsWith('-01');
    const sameDate = `${before.slice(0, 8)}${to.slice(8)}`;
    return { from: `${before.slice(0, 8)}01`, to: isWholeMonth || sameDate > before ? before : sameDate };
  }
  return { from: day(start, Math.round((Date.parse(to) - Date.parse(from)) / DAY_MS) + 1), to: before };
}

/** How many days of the period have passed, today included. */
const daysSoFar = (from, to) => Math.max(0, Math.round((Date.parse(to > day() ? day() : to) - Date.parse(from)) / DAY_MS) + 1);

/** What a commercial costs (pay over the days they were there, tour expenses, share of the car rental) and leaves. Unknown for someone who left. */
function costsAndRest(c, { from, to }, rentalPerDay) {
  if (!c.is_active || c.role !== 'COMMERCIAL') return {};
  const days = daysSoFar(c.since > from ? c.since : from, to);
  const pay = c.remuneration_type === 'SALAIRE' ? (c.salary * 12 * days) / 365 : c.revenue * COMMISSION_RATE;
  const rest = c.margin - pay - c.costs;
  return {
    salaire_et_frais: Math.round(pay + c.costs), reste_apres_salaire_et_frais: Math.round(rest),
    ...(rentalPerDay && { part_de_location: Math.round(rentalPerDay * days), reste_apres_location: Math.round(rest - rentalPerDay * days) }),
  };
}

const CAR_RENTAL = 'Location des voitures';

/** What the money really went to: rental and fuel are written in many ways, under several categories. */
function expenseKind({ category, description }) {
  const text = simplified(`${category} ${description}`);
  if (text.includes('location') && /voiture|vehicule/.test(text)) return CAR_RENTAL;
  return /ga[sz].{0,2}il|carburant|essence|mazout/.test(text) ? 'Gazoil' : category;
}

/** The kinds of expenses, the biggest first, each with its main lines. */
function rankExpenses(expenses) {
  const kinds = new Map();
  for (const e of expenses) {
    const kind = kinds.get(expenseKind(e)) || { montant: 0, operations: 0, lines: new Map() };
    const line = (e.description || '').replace(/\s+-\s+.*\d{4}\s*$/, '').trim() || 'Sans description';
    kind.montant += e.amount;
    kind.operations += 1;
    kind.lines.set(line, (kind.lines.get(line) || 0) + e.amount);
    kinds.set(expenseKind(e), kind);
  }
  return [...kinds].sort(([, a], [, b]) => b.montant - a.montant).map(([poste, { montant, operations, lines }], index) => ({
    rang: index + 1, poste, montant: money(montant), operations,
    principales: [...lines].sort(([, a], [, b]) => b - a).slice(0, 4).map(([line, amount]) => `${line} : ${money(amount)} DT`),
  }));
}

/** The rental paid for everyone: what is recorded for one commercial is already in their tour expenses. */
const isSharedCarRental = (expense) => expense.commercial === 'Entreprise' && expenseKind(expense) === CAR_RENTAL;

const COVER_DAYS = 15;

/** Enough for 15 days at the pace of the last 30, once what is left is sold. */
const toOrder = (p) => Math.max(0, Math.ceil((p.sold_30d / 30) * COVER_DAYS) - p.depot - p.on_the_road);

/** What to buy with a budget: always one more of the product that would run out first, so that they all last as long. */
function basket(products, budget) {
  const lines = products.map((p) => ({ ...p, buy: 0 }));
  const lasts = (p) => (p.depot + p.on_the_road + p.buy) / (p.sold_30d / 30);
  let left = budget;
  for (;;) {
    const next = lines.filter((p) => p.purchase_price <= left && p.buy < toOrder(p)).sort((a, b) => lasts(a) - lasts(b))[0];
    if (!next) break;
    next.buy += 1;
    left -= next.purchase_price;
  }
  const bought = lines.filter((p) => p.buy);
  const total = (value) => money(bought.reduce((sum, p) => sum + p.buy * value(p), 0));
  return {
    budget, cout_total: total((p) => p.purchase_price), reste_du_budget: money(left), benefice_brut_attendu: total((p) => p.selling_price - p.purchase_price),
    tient_environ_jours: lines.length ? Math.floor(Math.min(...lines.map(lasts)) + 0.001) : null,
    cout_pour_tenir_15_jours: money(products.reduce((sum, p) => sum + toOrder(p) * p.purchase_price, 0)),
    a_savoir: 'Le meilleur achat pour ce budget : les produits qui manqueraient en premier passent d\'abord, et tous tiennent aussi longtemps. Donne cette liste entière et ces totaux tels quels, sans en composer une autre. Un reste important veut dire que 15 jours de ventes sont déjà couverts : acheter plus ferait dormir l\'argent.',
    liste: bought.sort((a, b) => b.buy * b.purchase_price - a.buy * a.purchase_price).map((p) => ({
      produit: p.name, categorie: p.category, reference: p.id, a_acheter: p.buy, cout: money(p.buy * p.purchase_price),
      benefice_brut_attendu: money(p.buy * (p.selling_price - p.purchase_price)), au_depot: p.depot, en_tournee: p.on_the_road, vendues_30_jours: p.sold_30d,
    })),
  };
}

const simplified = (text) => text.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase();

/** The one whose name holds every word that was given. */
function pick(list, name, kind) {
  const words = simplified(name).split(/\s+/).filter(Boolean);
  const found = list.filter((item) => words.every((word) => simplified(item.name).includes(word)));
  if (found.length === 1) return found[0];
  const exact = found.find((item) => simplified(item.name) === simplified(name));
  if (exact) return exact;
  throw mistake(`${found.length ? 'Plusieurs correspondent' : 'Aucun ne correspond'} à « ${name} ». ${kind} : ${(found.length ? found : list).map((i) => i.name).join(', ')}.`);
}

async function commercialId(name) {
  if (!name) return null;
  const commercials = await queries.findCommercials();
  return pick(commercials.map((c) => ({ id: c.id, name: c.full_name })), name, 'Commerciaux').id;
}

/** A list the model can read in one go; says so when it was cut. */
function rows(list, limit = MAX_ROWS) {
  const max = Math.min(limit || MAX_ROWS, MAX_ROWS);
  return list.length > max ? { nombre: list.length, affiches: max, liste: list.slice(0, max) } : { nombre: list.length, liste: list };
}

const periodLabel = ({ from, to }) => {
  const short = (d) => new Date(`${d}T12:00:00Z`).toLocaleDateString('fr-FR', { day: 'numeric', month: 'short', timeZone: 'UTC' });
  return from === to ? short(from) : `${short(from)} → ${short(to)}`;
};
const label = (text, args, options) => `${text} · ${periodLabel(readPeriod(args, options))}`;

function describeResult(b) {
  return {
    chiffre_affaires: money(b.ca_total), benefice_brut: money(b.benefit_gross), marge_moyenne_pct: Number(b.margin_avg),
    commissions: money(b.commission_total), prelevements: money(b.prelevement_total), ecarts: money(b.ecart_total),
    benefice_net: money(b.benefit_net), achats_de_stock: money(b.stock_purchase_total),
  };
}

const describeLivraison = (l) => ({
  reference: l.reference, lien: `/livraisons/${l.id}`, commercial: l.commercial, statut: STATUSES[l.status],
  creee_le: moment(l.created_at), cloturee_le: moment(l.closed_at) || undefined,
  chargees: l.loaded, vendues: l.sold, taux_vendu_pct: percent(l.sold, l.loaded),
  chiffre_affaires: money(l.revenue), valeur_chargee: money(l.load_value), ecarts: l.ecarts ? money(l.ecarts) : undefined,
  // The stock is only taken out when the commercial confirms
  marchandise: l.status === 'EN_ATTENTE_COMMERCIAL' ? 'encore au dépôt : jamais confirmée, rien n\'est sorti du stock' : undefined,
});

const GROUP_LABELS = {
  produit: 'par produit', categorie: 'par catégorie', commercial: 'par commercial', jour: 'par jour', semaine: 'par semaine',
  mois: 'par mois', jour_semaine: 'par jour de la semaine', heure: 'par heure', total: 'au total',
};

const TOOLS = [
  {
    name: 'bilan',
    description: 'Chiffre d\'affaires, bénéfice brut et net, commissions, prélèvements, écarts et achats de stock d\'une période, comparés à la période d\'avant (mêmes dates du mois précédent si la période commence le 1er). Mêmes chiffres que la page Bénéfices. Dit aussi pourquoi le bénéfice et les ventes ont changé : effet exact de chaque cause, ventes par commercial et par produit aux deux périodes. À utiliser pour tout « pourquoi » et toute comparaison de deux mois. Donne aussi la valeur du stock aujourd\'hui.',
    parameters: PERIOD,
    label: (args) => label('Bilan', args),
    async run(args) {
      const { from, to } = readPeriod(args);
      const previousDates = previousPeriod({ from, to });
      const previous = { date_from: previousDates.from, date_to: previousDates.to };
      const [now, before, stock] = await Promise.all([
        benefitModel.getGlobalBenefits({ date_from: from, date_to: to }), benefitModel.getGlobalBenefits(previous), benefitModel.getStockValuation(),
      ]);
      const periode = { du: from, au: to, ...describeResult(now) };
      const periode_precedente = { du: previous.date_from, au: previous.date_to, ...describeResult(before) };
      return {
        periode, periode_precedente, pourquoi_ca_change: await explainChange(periode, periode_precedente),
        stock_aujourdhui_au_prix_de_vente: { depot: money(stock.depot_ca), en_tournee: money(stock.charge_ca) },
        definition: 'benefice_net = benefice_brut - commissions - prelevements - ecarts. Les achats de stock n\'y entrent pas : ils n\'expliquent jamais une baisse du bénéfice. Seules les livraisons clôturées comptent, à leur date de clôture. Les salaires d\'un mois sont datés de son dernier jour et enregistrés début du mois suivant : une période sans fin de mois paraît plus rentable qu\'elle ne l\'est.',
      };
    },
  },
  {
    name: 'fin_de_mois',
    description: 'Où va le mois en cours : bénéfice net estimé au dernier jour, charges programmées et salaires pas encore enregistrés, ventes nécessaires pour ne pas perdre d\'argent et objectif de chaque commercial. À utiliser pour « combien vais-je gagner ce mois-ci ? » et « combien faut-il vendre ? ».',
    parameters: {},
    label: () => 'Estimation de fin de mois',
    run: () => projectMonth(),
  },
  {
    name: 'simulation',
    description: 'Résultat du mois prochain avec l\'équipe et les charges d\'aujourd\'hui, puis avec un changement : ventes en plus ou en moins, dépenses évitées ou ajoutées (salaire, location, embauche…). À utiliser pour « et le mois prochain ? », « si je rends une voiture », « si je recrute », « si je vends 10 % de plus ». Plusieurs appels en parallèle pour comparer plusieurs cas.',
    parameters: {
      ventes_pour_cent: { type: 'number', minimum: -100, maximum: 500, description: 'Variation des ventes en %, par exemple 10 ou -15' },
      depenses_en_moins: { type: 'number', minimum: 0, maximum: 1_000_000, description: 'Dépenses évitées dans le mois, en DT' },
      depenses_en_plus: { type: 'number', minimum: 0, maximum: 1_000_000, description: 'Dépenses ajoutées dans le mois, en DT ; pour une embauche, son salaire' },
      nouveau_vendeur_comme: { type: 'string', description: 'Pour une embauche : nom du commercial actuel dont le nouveau aurait les ventes' },
    },
    label: (args) => (Object.values(args).some(Boolean) ? 'Simulation du mois prochain' : 'Estimation du mois prochain'),
    run: async ({ nouveau_vendeur_comme, ...changes }) => simulateNextMonth({ ...changes, sells_like: await commercialId(nouveau_vendeur_comme) }),
  },
  {
    name: 'ventes',
    description: 'Ventes d\'une période (quantités, chiffre d\'affaires, bénéfice brut), regroupées par produit, catégorie, commercial, jour, semaine, mois, jour de la semaine ou heure. base "cloture" : livraisons clôturées, comme la page Bénéfices. base "declaration" : au moment où le commercial déclare, y compris les livraisons encore en cours ; à utiliser pour « aujourd\'hui » et pour les heures.',
    parameters: {
      ...PERIOD, par: choice(Object.keys(queries.SALES_GROUPS), 'Regroupement'), base: choice(['cloture', 'declaration'], 'Date retenue ; par défaut cloture'),
      commercial: COMMERCIAL, produit: { type: 'string', description: 'Nom ou référence du produit' }, categorie: { type: 'string', description: 'Catégorie' },
      limite: { type: 'integer', description: 'Nombre de lignes' },
    },
    required: ['par'],
    label: (args) => label(`Ventes ${GROUP_LABELS[args.par]}`, args),
    async run(args) {
      const { from, to } = readPeriod(args);
      const basis = args.par === 'heure' ? 'declaration' : args.base || 'cloture';
      const sales = await queries.findSales({
        from, to, group: args.par, basis, commercial_id: await commercialId(args.commercial), product: args.produit, category: args.categorie,
      });
      const sum = (key) => sales.reduce((total, s) => total + (s[key] || 0), 0);
      return {
        du: from, au: to, base: basis,
        total: { vendues: sum('sold'), chiffre_affaires: money(sum('revenue')), benefice_brut: money(sum('margin')) },
        ...rows(sales.map((s) => ({
          [args.par]: args.par === 'jour_semaine' ? s.label.slice(2) : s.label, vendues: s.sold, chiffre_affaires: money(s.revenue), benefice_brut: money(s.margin),
          taux_vendu_pct: s.loaded ? percent(s.sold, s.loaded) : undefined, livraisons: s.livraisons,
        })), args.limite),
      };
    },
  },
  {
    name: 'stock',
    description: 'Produits du catalogue : prix d\'achat et de vente, quantité au dépôt, encore en tournée, vendue sur 30 jours, jours de stock restants, dernière vente, quantité à commander pour 15 jours et son coût d\'achat, et combien de soirs sur 30 le dépôt était vide.',
    parameters: {
      filtre: choice(['tous', 'rupture', 'faible', 'dormant', 'a_commander'], 'a_commander : ce qu\'il faut racheter pour tenir 15 jours, à utiliser pour toute question de commande ; rupture : rien au dépôt ; faible : 14 jours de stock ou moins ; dormant : aucune vente depuis 45 jours'),
      recherche: { type: 'string', description: 'Nom, référence ou catégorie' },
      tri: choice(['ventes', 'jours_restants', 'valeur', 'marge'], 'Par défaut ventes'),
      budget: { type: 'number', minimum: 1, maximum: 1_000_000, description: 'Somme à dépenser en DT : donne la liste d\'achat exacte pour cette somme. À utiliser dès qu\'un budget est cité ; seul, sans autre argument' },
      limite: { type: 'integer', description: 'Nombre de lignes' },
    },
    label: (args) => (args.budget ? `Achat pour ${args.budget.toLocaleString('fr-FR')} DT` : ({ rupture: 'Produits en rupture', faible: 'Stock faible', dormant: 'Stock qui dort', a_commander: 'Produits à commander' })[args.filtre] || 'Stock et catalogue'),
    async run(args) {
      if (args.budget) return basket((await queries.findStock()).filter((p) => p.sold_30d >= queries.STILL_SELLS), args.budget);
      const asleep = Date.now() - 45 * DAY_MS;
      const keep = {
        rupture: (p) => p.depot === 0,
        faible: (p) => p.depot > 0 && p.days_left !== null && p.days_left <= 14,
        dormant: (p) => p.depot > 0 && new Date(p.last_sale_at || p.created_at) < asleep,
        a_commander: (p) => p.sold_30d >= queries.STILL_SELLS && toOrder(p) > 0,
      }[args.filtre] || (() => true);
      const margin = (p) => percent(p.selling_price - p.purchase_price, p.selling_price) || 0;
      const order = {
        ventes: (a, b) => b.sold_30d - a.sold_30d,
        jours_restants: (a, b) => (a.days_left ?? Infinity) - (b.days_left ?? Infinity),
        valeur: (a, b) => b.depot * b.purchase_price - a.depot * a.purchase_price,
        marge: (a, b) => margin(b) - margin(a),
      }[args.tri || 'ventes'];
      const search = args.recherche && simplified(args.recherche);
      const found = (await queries.findStock())
        .filter((p) => keep(p) && (!search || simplified(`${p.id} ${p.name} ${p.category}`).includes(search))).sort(order);
      return {
        a_savoir: args.filtre === 'rupture'
          ? 'vendues_30_jours : ventes déjà faites, avant la rupture. Ce n\'est pas une perte passée, mais ce qui ne se vendra plus si le dépôt reste vide.'
          : args.filtre === 'a_commander' ? 'Quantités pour 15 jours, au rythme des 30 derniers jours, après déduction du dépôt et de ce qui est en tournée. C\'est un minimum pour les produits qui ont manqué plusieurs soirs : ils se seraient vendus davantage.' : undefined,
        commande_totale: args.filtre === 'a_commander' ? { unites: found.reduce((s, p) => s + toOrder(p), 0), cout_achat: money(found.reduce((s, p) => s + toOrder(p) * p.purchase_price, 0)) } : undefined,
        valeur_au_depot: {
          prix_achat: money(found.reduce((s, p) => s + p.depot * p.purchase_price, 0)), prix_vente: money(found.reduce((s, p) => s + p.depot * p.selling_price, 0)),
        },
        ...rows(found.map((p) => ({
          produit: p.name, reference: p.id, categorie: p.category, prix_achat: p.purchase_price, prix_vente: p.selling_price, marge_pct: margin(p),
          au_depot: p.depot, en_tournee: p.on_the_road, vendues_30_jours: p.sold_30d, jours_restants: p.days_left, derniere_vente: moment(p.last_sale_at),
          soirs_sans_stock_sur_30: p.empty_days, vide_depuis: p.empty_since || undefined,
          a_commander: toOrder(p) || undefined, cout_de_la_commande: toOrder(p) ? money(toOrder(p) * p.purchase_price) : undefined,
        })), args.limite),
      };
    },
  },
  {
    name: 'mouvements_stock',
    description: 'Entrées, sorties, retours et ajustements de stock d\'une période : quantité, raison, fournisseur, facture, et qui les a faits. AJUSTEMENT positif : achat ou correction ; négatif : perte ou correction.',
    parameters: { ...PERIOD, type: choice(['SORTIE', 'RETOUR', 'AJUSTEMENT'], 'Type de mouvement'), produit: { type: 'string', description: 'Nom ou référence' }, limite: { type: 'integer', description: 'Nombre de lignes' } },
    label: (args) => label('Mouvements de stock', args),
    async run(args) {
      const moves = await queries.findStockMovements({ ...readPeriod(args), type: args.type, product: args.produit });
      const totals = {};
      for (const m of moves) {
        const key = m.type === 'AJUSTEMENT' ? (m.quantity < 0 ? 'AJUSTEMENT négatif' : 'AJUSTEMENT positif') : m.type;
        totals[key] = (totals[key] || 0) + m.quantity;
      }
      return {
        quantites_par_type: totals,
        ...rows(moves.map((m) => ({
          jour: m.day, type: m.type, produit: m.product, quantite: m.quantity, prix_unitaire: m.unit_price ?? undefined, raison: m.reason || undefined,
          fournisseur: m.company_name || undefined, facture: m.invoice_number || undefined, livraison: m.livraison || undefined, par: m.by || undefined,
        })), args.limite),
      };
    },
  },
  {
    name: 'livraisons',
    description: 'Livraisons créées dans une période, avec leur statut, ce qui est chargé et vendu, et les écarts. Sans période : toutes celles qui ne sont ni clôturées ni annulées.',
    parameters: { ...PERIOD, statut: choice(Object.keys(STATUSES), 'Statut'), commercial: COMMERCIAL, en_retard: { type: 'boolean', description: 'Seulement celles ouvertes depuis trop longtemps' }, limite: { type: 'integer', description: 'Nombre de lignes' } },
    label: (args) => (args.en_retard ? 'Livraisons qui traînent' : args.du ? label('Livraisons', args) : 'Livraisons ouvertes'),
    async run(args) {
      const commercial_id = await commercialId(args.commercial);
      if (args.en_retard) {
        const late = (await queries.findLateLivraisons()).filter((l) => !commercial_id || l.commercial_id === commercial_id);
        return rows(late.map((l) => ({ ...describeLivraison(l), jours_dans_ce_statut: l.days })), args.limite);
      }
      const period = args.du || args.au ? readPeriod(args) : {};
      const all = await queries.findLivraisons({ ...period, status: args.statut, commercial_id });
      const found = args.du || args.au || args.statut ? all : all.filter((l) => !['CLOTURE', 'ANNULE'].includes(l.status));
      const byStatus = {};
      found.forEach((l) => { byStatus[STATUSES[l.status]] = (byStatus[STATUSES[l.status]] || 0) + 1; });
      return { par_statut: byStatus, ...rows(found.map(describeLivraison), args.limite) };
    },
  },
  {
    name: 'livraison_detail',
    description: 'Tout sur une livraison : produits chargés et vendus, heures des déclarations de ventes, écarts, avances et ajouts.',
    parameters: { reference: { type: 'string', description: 'Par exemple LIV-20261223-001' } },
    required: ['reference'],
    label: (args) => `Détail de ${args.reference}`,
    async run(args) {
      const l = await queries.findLivraison(args.reference);
      if (!l) throw mistake(`Aucune livraison « ${args.reference} ».`);
      return {
        ...describeLivraison(l), confirmee_par_le_commercial_le: moment(l.confirmed_by_commercial_at), fin_declaree_le: moment(l.end_declared_at),
        produits: l.items.map((i) => ({ produit: i.name, chargees: i.loaded, vendues: i.sold, prix: i.price })),
        declarations_de_ventes: l.sales.map((s) => ({ heure: moment(s.hour), declarations: s.declarations, vendues: s.sold })),
        ecarts: l.ecarts_list.map((e) => ({ montant: e.amount, statut: ECARTS[e.status], justification: e.justification, le: moment(e.declared_at) })),
        avances: l.avances.map((a) => ({ montant: a.amount, moyen: a.payment_method, statut: a.status, le: moment(a.created_at) })),
        ajouts: l.ajouts.map((a) => ({ produits: a.products, statut: a.status, raison: a.reason, le: moment(a.requested_at) })),
      };
    },
  },
  {
    name: 'commerciaux',
    description: 'Résultats de chaque commercial sur une période : chiffre d\'affaires, bénéfice brut, part du chargement vendue (le reste revient au dépôt), durée des livraisons, annulations, écarts, avances, visites de magasins, rémunération, frais payés par l\'entreprise pour ses tournées (gazoil, réparations : jamais à rembourser), ce qu\'il laisse une fois payé, puis avec sa part de la location des voitures, date d\'arrivée, dernière tournée, plaque du véhicule (la même plaque chez deux personnes : l\'une a pu remplacer l\'autre).',
    parameters: { ...PERIOD, commercial: COMMERCIAL },
    label: (args) => label(args.commercial ? `Résultats de ${args.commercial}` : 'Résultats des commerciaux', args),
    async run(args) {
      const period = readPeriod(args);
      const id = await commercialId(args.commercial);
      const [everyone, expenses] = await Promise.all([queries.findPerformance(period), queries.findExpenses(period)]);
      const list = everyone.filter((c) => !id || c.id === id);
      const rental = expenses.filter(isSharedCarRental).reduce((sum, e) => sum + e.amount, 0);
      const cars = new Set(everyone.map((c) => c.plate?.replace(/\s/g, '').toUpperCase()).filter(Boolean)).size;
      const rentalPerDay = rental && cars ? rental / cars / daysSoFar(period.from, period.to) : 0;
      return {
        du: period.from, au: period.to,
        location_des_voitures: rentalPerDay ? {
          deja_paye_sur_la_periode: money(rental), voitures: cars,
          a_savoir: 'L\'application ne dit pas quelles voitures sont louées. part_de_location suppose un partage égal entre les voitures, selon les jours de présence : dis-le en une phrase.',
        } : undefined,
        ...rows(list.map((c) => ({
          commercial: c.name, compte: c.is_active ? 'actif' : 'désactivé', compte_cree_le: c.since, derniere_tournee_le: moment(c.last_tour_at), plaque_du_vehicule: c.plate || undefined, livraisons_cloturees: c.livraisons, chiffre_affaires: money(c.revenue), benefice_brut: money(c.margin),
          vendues: c.sold, taux_vendu_pct: percent(c.sold, c.loaded), ca_par_livraison: c.livraisons ? money(c.revenue / c.livraisons) : null,
          duree_moyenne_jours: c.average_days === null ? null : Math.round(c.average_days * 10) / 10, derniere_cloture: moment(c.last_closed_at),
          livraisons_ouvertes: c.open_now, annulees: c.cancelled, ecarts: money(c.ecarts), ecarts_non_payes: money(c.ecarts_unpaid), avances: money(c.avances),
          frais_de_tournee: money(c.costs), ...costsAndRest(c, period, rentalPerDay), visites_scannees: c.visits,
          remuneration: c.remuneration_type === 'SALAIRE' ? `salaire ${money(c.salary)} DT` : 'commission 10 %',
        }))),
      };
    },
  },
  {
    name: 'prelevements',
    description: 'Dépenses de l\'entreprise (prélèvements) d\'une période, par catégorie, par mois, par commercial ou en liste. par "poste" : les plus grosses dépenses déjà classées, avec tout le gazoil et toutes les locations de voitures regroupés, à utiliser pour « où part l\'argent ? » ; "categorie" suit les catégories de l\'application ; "charges_fixes" : les dépenses programmées et ce qu\'elles coûtent par mois.',
    parameters: { ...PERIOD, par: choice(['poste', 'categorie', 'mois', 'commercial', 'liste', 'charges_fixes'], 'Regroupement'), statut: choice(['VALIDE', 'EN_ATTENTE', 'REJETE'], 'Par défaut VALIDE'), recherche: { type: 'string', description: 'Dans la catégorie ou la description' }, limite: { type: 'integer', description: 'Nombre de lignes' } },
    required: ['par'],
    label: (args) => (args.par === 'charges_fixes' ? 'Charges fixes' : label('Prélèvements', args)),
    async run(args) {
      if (args.par === 'charges_fixes') {
        const cycle = { WEEKLY: 'chaque semaine', MONTHLY: 'chaque mois', QUARTERLY: 'chaque trimestre', YEARLY: 'chaque année' };
        const timesAMonth = { WEEKLY: 52 / 12, MONTHLY: 1, QUARTERLY: 1 / 3, YEARLY: 1 / 12 };
        return rows((await queries.findFixedCharges()).map((c) => {
          const severalDays = c.frequency === 'MONTHLY' && c.days?.length > 1;
          return {
            categorie: c.category, description: c.description, montant: c.amount,
            rythme: severalDays ? `${c.days.length} fois par mois : les ${c.days.join(', ')}` : cycle[c.frequency],
            total_par_mois: money(c.amount * (severalDays ? c.days.length : timesAMonth[c.frequency])),
          };
        }));
      }
      const filters = { ...readPeriod(args), status: args.statut || 'VALIDE', search: args.recherche };
      if (args.par === 'poste') {
        const list = rankExpenses(await queries.findExpenses(filters));
        return { du: filters.from, au: filters.to, total: money(list.reduce((s, e) => s + e.montant, 0)), ...rows(list, args.limite) };
      }
      const list = args.par === 'liste'
        ? (await queries.findExpenses(filters)).map((e) => ({ jour: e.day, montant: e.amount, categorie: e.category, description: e.description, pour: e.commercial }))
        : (await queries.findExpenseTotals({ ...filters, group: args.par })).map((e) => ({ [args.par]: e.label, montant: money(e.amount), operations: e.count }));
      if (args.par === 'categorie') {
        const items = await queries.findExpenseItems(filters);
        for (const category of list) {
          category.principales = items.filter((i) => i.category === category.categorie).slice(0, 4)
            .map((i) => ({ libelle: i.label, montant: money(i.amount), operations: i.count }));
          const rest = category.montant - category.principales.reduce((sum, i) => sum + i.montant, 0);
          if (rest >= 0.001) category.principales.push({ libelle: 'Le reste', montant: money(rest) });
        }
      }
      return { du: filters.from, au: filters.to, total: money(list.reduce((s, e) => s + e.montant, 0)), ...rows(list, args.limite) };
    },
  },
  {
    name: 'a_traiter',
    description: 'Ce qui attend une décision du Super Admin : annulations, écarts, avances, prélèvements, ajouts de produits, retours à confirmer.',
    parameters: {},
    label: () => 'Demandes en attente',
    async run() {
      const pending = await queries.findPending();
      return Object.fromEntries(Object.entries(pending).map(([kind, list]) => [kind, list.map((i) => ({
        reference: i.reference, lien: i.id ? `/livraisons/${i.id}` : '/prelevements', commercial: i.commercial, montant: i.amount,
        statut: ECARTS[i.status], detail: i.justification || i.description || i.reason || i.payment_method, categorie: i.category, depuis: moment(i.since),
      }))]));
    },
  },
  {
    name: 'clients',
    description: 'Magasins enregistrés, leur commercial, le nombre de visites scannées et la dernière. Les plus oubliés d\'abord.',
    parameters: { commercial: COMMERCIAL, recherche: { type: 'string', description: 'Nom ou adresse' }, sans_visite_depuis_jours: { type: 'integer', description: 'Seulement ceux non visités depuis ce nombre de jours' }, limite: { type: 'integer', description: 'Nombre de lignes' } },
    label: () => 'Magasins et visites',
    async run(args) {
      const limit = args.sans_visite_depuis_jours ? Date.now() - args.sans_visite_depuis_jours * DAY_MS : Infinity;
      const clients = (await queries.findClients({ commercial_id: await commercialId(args.commercial), search: args.recherche }))
        .filter((c) => new Date(c.last_visit_at || c.created_at) < limit);
      return rows(clients.map((c) => ({
        magasin: c.name, adresse: c.address, commercial: c.commercial, enregistre_le: moment(c.created_at), visites: c.visits, derniere_visite: moment(c.last_visit_at),
      })), args.limite);
    },
  },
  {
    name: 'vehicules_en_direct',
    description: 'Où sont les véhicules en ce moment : en route ou à l\'arrêt, depuis quand, à quel endroit, conducteur actuel, dernier contact du GPS.',
    parameters: {},
    label: () => 'Position des véhicules',
    async run() {
      return rows((await loadVehicles()).map((v) => ({
        vehicule: v.name, conducteur: v.driver_name || 'non renseigné', etat: v.still_since ? `à l'arrêt depuis ${moment(v.still_since)}` : `en route, ${v.speed} km/h`,
        endroit: placeName(v.place), magasin: v.store || undefined, moteur: v.ignition === null ? undefined : v.ignition ? 'allumé' : 'éteint', dernier_contact: moment(v.contact_at),
      })));
    },
  },
  {
    name: 'trajets_vehicules',
    description: `Journées des véhicules d'après le GPS : kilomètres, temps de conduite et d'arrêt, moteur allumé à l'arrêt, vitesse maximale, premier départ, excès de vitesse. Pour un seul jour, donne aussi la liste des arrêts. Le conducteur est celui d'aujourd'hui, pas forcément celui de ce jour-là. ${MAX_VEHICLE_DAYS} jours au maximum, historique depuis début décembre 2026.`,
    parameters: { ...PERIOD, du: date('Premier jour ; par défaut il y a 7 jours'), vehicule: { type: 'string', description: 'Nom du véhicule ou du conducteur' } },
    label: (args) => label(args.vehicule ? `Trajets de ${args.vehicule}` : 'Trajets des véhicules', args, { days: 7 }),
    async run(args) {
      const period = readPeriod(args, { days: 7, max: MAX_VEHICLE_DAYS });
      const days = await findDays({ ...period, vehicle_id: await vehicleId(args.vehicule) });
      const single = period.from === period.to;
      const longest = single ? days.flatMap((d) => d.day.stops).sort((a, b) => b.until - b.from - (a.until - a.from)).slice(0, NAMED_PLACES) : [];
      const nameOf = await namePlaces(longest);
      const byVehicle = new Map();
      for (const { vehicle, day: { totals } } of days) {
        const sum = byVehicle.get(vehicle.id) || { vehicule: vehicle.name, jours_roules: 0, metres: 0, conduite_ms: 0 };
        if (totals.distance_m > 1000) sum.jours_roules += 1;
        sum.metres += totals.distance_m;
        sum.conduite_ms += totals.driving_ms;
        byVehicle.set(vehicle.id, sum);
      }
      const total_par_vehicule = single ? undefined : [...byVehicle.values()].map(({ metres, conduite_ms, ...v }) => ({ ...v, km: Math.round(metres / 1000), heures_de_conduite: Math.round(conduite_ms / 3_600_000) }));
      const list = rows(days.map(({ date: on, vehicle, day: report }) => {
        const { totals, stops, speeding, silences, left_at } = report;
        return {
          jour: on, vehicule: vehicle.name, conducteur: vehicle.driver_name || undefined, km: Math.round(totals.distance_m / 10) / 100,
          conduite: duration(totals.driving_ms), arret: duration(totals.stopped_ms), moteur_allume_a_l_arret: duration(totals.idling_ms),
          vitesse_max: totals.max_speed, arrets: totals.stops, premier_depart: left_at && time(left_at),
          exces_de_vitesse: speeding.length || undefined, coupures_gps: silences.length || undefined,
          liste_des_arrets: single ? stops.map((s) => ({
            de: time(s.from), a: s.ongoing ? 'maintenant' : time(s.until), duree: duration(s.until - s.from),
            endroit: longest.includes(s) ? nameOf(s) : undefined, scans: s.visits.map((v) => v.client_name).join(', ') || undefined, magasin_non_scanne: s.unscanned_store || undefined,
          })).slice(0, MAX_ROWS) : undefined,
        };
      }), 200);
      return { total_par_vehicule, ...list };
    },
  },
  {
    name: 'carburant',
    description: `Gazoil payé sur une période, rapproché des kilomètres du GPS : montant, km et coût aux 100 km de chaque véhicule. À utiliser pour toute question de gazoil ou de consommation. ${MAX_VEHICLE_DAYS} jours au plus.`,
    parameters: PERIOD,
    label: (args) => label('Gazoil et kilomètres', args),
    async run(args) {
      const period = readPeriod(args, { max: MAX_VEHICLE_DAYS });
      const [fuel, days] = await Promise.all([queries.findFuel(period), findDays(period)]);
      const cars = new Map();
      for (const { vehicle, day: { totals } } of days) {
        const car = cars.get(vehicle.id) || { ...vehicle, metres: 0, plate: vehicle.name.replace(/\s/g, '').toUpperCase().match(/\d+TU\d+/)?.[0] };
        cars.set(vehicle.id, { ...car, metres: car.metres + totals.distance_m });
      }
      // The driver chosen on the Véhicules page comes first; the plate of the account is for those who drove before
      const list = [...cars.values()];
      const carOf = (f) => (f.user_id && list.find((c) => c.driver_id === f.user_id)) || (f.plate && list.find((c) => c.plate === f.plate));
      const vehicules = list.map((car) => {
        const paid = fuel.filter((f) => carOf(f) === car);
        const amount = paid.reduce((sum, f) => sum + f.amount, 0);
        const km = Math.round(car.metres / 1000);
        return {
          vehicule: car.name, conducteur: car.driver_name || undefined, km, gazoil: money(amount), DT_aux_100_km: amount && km ? Math.round((amount / km) * 1000) / 10 : undefined,
          paye_pour: paid.map((f) => ({ personne: f.name, gazoil: money(f.amount), exemples: f.examples })),
        };
      }).sort((a, b) => (b.DT_aux_100_km || 0) - (a.DT_aux_100_km || 0));
      const usual = vehicules.map((v) => v.DT_aux_100_km).filter(Boolean);
      const median = usual[Math.floor(usual.length / 2)];
      return {
        du: period.from, au: period.to, gazoil_total: money(fuel.reduce((sum, f) => sum + f.amount, 0)),
        vehicules: vehicules.map((v) => ({ ...v, a_verifier: v.DT_aux_100_km > 2 * median ? 'trop élevé pour une vraie consommation : des pleins ont sans doute servi à une autre voiture. Compare les trajets écrits dans les exemples avec le GPS ; n\'accuse personne' : undefined })),
        voiture_inconnue: fuel.filter((f) => !carOf(f)).map((f) => ({ personne: f.name, gazoil: money(f.amount), operations: f.count, exemples: f.examples })),
        a_savoir: 'L\'application n\'enregistre ni la voiture ni les litres de chaque plein : le gazoil est rattaché à la voiture dont la personne est le conducteur, sinon à la plaque de son compte. C\'est une indication, pas une preuve. Dis ce qui est dans voiture_inconnue sans l\'attribuer à un véhicule. Pour une vraie consommation : écrire la plaque et le kilométrage dans la description de chaque plein.',
      };
    },
  },
  {
    name: 'arrets_frequents',
    description: 'Les endroits où un véhicule s\'arrête souvent et longtemps : nombre de jours, durée, heures habituelles, nom du lieu. Signale le stationnement de nuit, les endroits communs à plusieurs véhicules (souvent le dépôt) et les magasins enregistrés. Le conducteur est celui d\'aujourd\'hui, pas forcément celui de l\'époque.',
    parameters: { ...PERIOD, du: date('Premier jour ; par défaut il y a 14 jours'), vehicule: { type: 'string', description: 'Nom du véhicule ou du conducteur' }, minutes_minimum: { type: 'integer', description: 'Durée minimale d\'un arrêt ; par défaut 30' } },
    label: (args) => label('Arrêts répétés des véhicules', args, { days: 14 }),
    async run(args) {
      const period = readPeriod(args, { days: 14, max: MAX_VEHICLE_DAYS });
      const days = await findDays({ ...period, vehicle_id: await vehicleId(args.vehicule) });
      const places = findUsualStops(days, args.minutes_minimum || 30).filter((p) => p.days >= 2).slice(0, 20);
      const [nameOf, { stores }] = await Promise.all([namePlaces(places.slice(0, NAMED_PLACES)), queries.findBasics()]);
      return {
        du: period.from, au: period.to,
        a_savoir: stores ? undefined : 'Aucun magasin n\'est encore enregistré dans l\'application : un arrêt long peut très bien être un client.',
        ...rows(places.map((p) => ({
          vehicule: p.vehicle.name, conducteur: p.vehicle.driver_name || undefined, endroit: nameOf(p), jours: p.days, arrets: p.stops.length,
          duree_moyenne: duration(p.total_ms / p.stops.length), duree_totale: duration(p.total_ms),
          derniers: p.stops.slice(-4).map((s) => `${s.date} ${time(s.from)}-${time(s.until)}`),
          stationnement_de_nuit: p.overnight || undefined, commun_a_plusieurs_vehicules: p.shared || undefined, magasin: p.store || undefined,
        }))),
      };
    },
  },
  {
    name: 'utilisateurs',
    description: 'Comptes de l\'application : nom, rôle, actif ou non, rémunération, dernière connexion.',
    parameters: {},
    label: () => 'Comptes utilisateurs',
    async run() {
      return rows((await queries.findUsers()).map((u) => ({
        nom: u.name, role: u.role, actif: u.is_active, remuneration: u.remuneration_type, salaire: u.salary, derniere_connexion: moment(u.last_login_at), cree_le: moment(u.created_at),
      })));
    },
  },
  {
    name: 'historique_evenements',
    description: 'Le fil des événements reçus par le Super Admin (confirmations, demandes, clôtures, annulations…), du plus récent au plus ancien.',
    parameters: { ...PERIOD, du: date('Premier jour ; par défaut il y a 7 jours'), recherche: { type: 'string', description: 'Mot, nom ou référence' }, limite: { type: 'integer', description: 'Nombre de lignes' } },
    label: (args) => label('Événements', args, { days: 7 }),
    async run(args, { user_id }) {
      const events = await queries.findEvents({ ...readPeriod(args, { days: 7 }), user_id, search: args.recherche });
      return rows(events.map((e) => ({ le: moment(e.created_at), message: e.message, lien: e.livraison_id ? `/livraisons/${e.livraison_id}` : undefined })), args.limite);
    },
  },
  {
    name: 'signaux',
    description: 'Contrôle général : ruptures, stock qui dort, livraisons qui traînent, baisses de ventes, invendus, écarts, dépenses inhabituelles, véhicules la nuit, vitesse, arrêts répétés, GPS muets. À appeler en premier pour « que faut-il surveiller ? », « qu\'est-ce qui ne va pas ? » ou une recherche de fraude.',
    parameters: {},
    label: () => 'Contrôle général de l\'activité',
    async run() {
      return rows((await recentSignals()).map((s) => ({ niveau: s.level, constat: s.title, detail: s.message, faits: s.facts, lien: s.link_url })));
    },
  },
];

async function vehicleId(name) {
  if (!name) return null;
  const vehicles = await loadVehicles();
  return pick(vehicles.map((v) => ({ id: v.id, name: [v.name, v.driver_name].filter(Boolean).join(' - ') })), name, 'Véhicules').id;
}

const byName = new Map(TOOLS.map((tool) => [tool.name, tool]));

/** The model may invent or misspell an argument: only the declared ones, of the right type, are used. */
function readArguments(tool, text) {
  let given;
  try {
    given = JSON.parse(text || '{}');
  } catch {
    throw mistake('Arguments illisibles : JSON attendu.');
  }
  if (typeof given !== 'object' || given === null || Array.isArray(given)) throw mistake('Arguments illisibles : objet JSON attendu.');
  const args = {};
  for (const [key, rule] of Object.entries(tool.parameters)) {
    const value = given[key];
    if (value === undefined || value === null || value === '') continue;
    if (rule.type === 'integer' && !(Number.isInteger(value) && value > 0 && value <= 1000)) throw mistake(`« ${key} » : entier entre 1 et 1000 attendu.`);
    if (rule.type === 'number' && !(Number.isFinite(value) && value >= rule.minimum && value <= rule.maximum)) throw mistake(`« ${key} » : nombre entre ${rule.minimum} et ${rule.maximum} attendu.`);
    if (rule.type === 'boolean' && typeof value !== 'boolean') throw mistake(`« ${key} » : true ou false attendu.`);
    if (rule.type === 'string' && (typeof value !== 'string' || value.length > 200)) throw mistake(`« ${key} » : texte attendu.`);
    if (rule.enum && !rule.enum.includes(value)) throw mistake(`« ${key} » : une valeur parmi ${rule.enum.join(', ')}.`);
    if ((key === 'du' || key === 'au') && !isDate(value)) throw mistake(`« ${key} » : date AAAA-MM-JJ attendue.`);
    args[key] = value;
  }
  const missing = (tool.required || []).filter((key) => args[key] === undefined);
  if (missing.length) throw mistake(`Il manque : ${missing.join(', ')}.`);
  return args;
}

/** Runs what the model asked for: { label, result }. Mistakes come back as a result it can learn from. */
async function runTool({ name, arguments: text }, context) {
  const tool = byName.get(name);
  if (!tool) return { label: 'Outil inconnu', result: { erreur: `Outils disponibles : ${[...byName.keys()].join(', ')}.` } };
  let label = tool.name;
  try {
    const args = readArguments(tool, text);
    label = tool.label(args);
    return { label, result: await tool.run(args, context) };
  } catch (err) {
    if (!err.isMistake) console.error(`[assistant] tool ${name} failed:`, err);
    return { label, result: { erreur: err.isMistake ? err.message : 'Lecture impossible pour le moment.' }, failed: true };
  }
}

/** A step shown while its data is being read. */
function labelOf({ name, arguments: text }) {
  try {
    const tool = byName.get(name);
    return tool.label(readArguments(tool, text));
  } catch {
    return 'Vérification';
  }
}

/** One tool, with arguments we know to be right. */
const read = (name, args = {}) => byName.get(name).run(args, {});

const definitions = TOOLS.map(({ name, description, parameters, required = [] }) => ({
  type: 'function', function: { name, description, parameters: { type: 'object', properties: parameters, required } },
}));

module.exports = { definitions, runTool, labelOf, read };
