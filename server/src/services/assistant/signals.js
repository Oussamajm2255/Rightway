const queries = require('./queries');
const { findDays, findUsualStops, namePlaces, isOvernight, hourOf } = require('./vehicles');
const vehicleModel = require('../../models/vehicle');
const { day, moment, duration, money, percent, dinars } = require('./format');

// What deserves the Super Admin's attention, found with plain calculations: facts, never accusations.
// The model then chooses among them and words them; it cannot make one up.

const STATUS = {
  EN_ATTENTE_COMMERCIAL: 'en attente du commercial', CONFIRME: 'confirmée', EN_COURS: 'en cours', EN_RETOUR: 'en retour',
};
const TOPICS = {
  STOCK_OUT: 'Ruptures de stock', STOCK_LOW: 'Stock bientôt épuisé', STOCK_ASLEEP: 'Stock qui dort', STOCK_LOSS: 'Sorties de stock manuelles',
  LIVRAISON_LATE: 'Livraisons qui traînent', PENDING: 'Demandes en attente', ECART: 'Écarts non payés',
  SALES_DROP: 'Baisse de ventes', SALES_RECORD: 'Bonnes nouvelles', RETURNS: 'Retours élevés', EXPENSES: 'Dépenses inhabituelles',
  VEHICLE_NIGHT: 'Véhicules la nuit', VEHICLE_SPEED: 'Vitesse', VEHICLE_SAME_PLACE: 'Arrêts répétés', VEHICLE_SILENT: 'GPS muets',
};

const names = (list, max = 3) => {
  const shown = list.slice(0, max).join(', ');
  return list.length > max ? `${shown} et ${list.length - max} autre${list.length - max > 1 ? 's' : ''}` : shown;
};
const plural = (count, one, many) => `${count} ${count > 1 ? many : one}`;

async function stock() {
  const products = await queries.findStock();
  const signals = [];
  const out = products.filter((p) => p.depot === 0 && p.sold_30d >= queries.STILL_SELLS).sort((a, b) => b.sold_30d * b.selling_price - a.sold_30d * a.selling_price);
  if (out.length) {
    const lost = out.reduce((sum, p) => sum + (p.sold_30d / 30) * 7 * p.selling_price, 0);
    signals.push({
      topic: 'STOCK_OUT', subject: out.map((p) => p.id).sort().join(','), level: 'WARNING',
      title: plural(out.length, 'produit en rupture', 'produits en rupture'),
      message: `${names(out.map((p) => p.name))} : plus rien au dépôt alors qu'ils se vendent. Environ ${dinars(lost)} de ventes à risque par semaine tant que le dépôt est vide.`,
      question: 'Quels produits sont en rupture au dépôt, et lesquels commander en priorité ?', link_url: '/stock',
      facts: out.slice(0, 8).map((p) => ({ produit: p.name, vendus_30_jours: p.sold_30d, encore_en_tournee: p.on_the_road })),
    });
  }
  const low = products.filter((p) => p.depot > 0 && p.sold_30d >= queries.STILL_SELLS && p.days_left <= 7).sort((a, b) => a.days_left - b.days_left);
  if (low.length) {
    signals.push({
      topic: 'STOCK_LOW', subject: low.map((p) => p.id).sort().join(','), level: 'INSIGHT',
      title: plural(low.length, 'produit bientôt épuisé', 'produits bientôt épuisés'),
      message: `Au rythme actuel : ${names(low.map((p) => `${p.name} (${p.days_left} j)`))}.`,
      question: 'Quels produits vont manquer cette semaine, et combien en commander ?', link_url: '/stock',
      facts: low.slice(0, 8).map((p) => ({ produit: p.name, au_depot: p.depot, vendus_30_jours: p.sold_30d, jours_restants: p.days_left })),
    });
  }
  const limit = Date.now() - 45 * 86_400_000;
  const asleep = products
    .filter((p) => p.depot > 0 && new Date(p.last_sale_at || p.created_at) < limit && p.depot * p.purchase_price >= 200)
    .sort((a, b) => b.depot * b.purchase_price - a.depot * a.purchase_price);
  if (asleep.length) {
    const value = asleep.reduce((sum, p) => sum + p.depot * p.purchase_price, 0);
    signals.push({
      topic: 'STOCK_ASLEEP', subject: asleep.map((p) => p.id).sort().join(','), level: 'INSIGHT',
      title: `${dinars(value)} de stock qui dort`,
      message: `${names(asleep.map((p) => p.name))} : aucune vente depuis plus de 45 jours.`,
      question: 'Quel stock ne se vend plus, et comment l\'écouler ?', link_url: '/stock',
      facts: asleep.slice(0, 8).map((p) => ({ produit: p.name, au_depot: p.depot, valeur_achat: money(p.depot * p.purchase_price), derniere_vente: moment(p.last_sale_at) })),
    });
  }
  return signals;
}

async function stockLoss() {
  const moves = await queries.findStockMovements({ from: day(new Date(), 7), to: day(), type: 'AJUSTEMENT' });
  const products = new Map((await queries.findStock()).map((p) => [p.name, p]));
  const removed = moves.filter((m) => m.quantity < 0).map((m) => ({ ...m, value: -m.quantity * (products.get(m.product)?.purchase_price || 0) }));
  const value = removed.reduce((sum, m) => sum + m.value, 0);
  if (value < 150) return [];
  return [{
    topic: 'STOCK_LOSS', subject: removed.map((m) => moment(m.created_at)).sort().at(-1), level: 'WARNING',
    title: `${dinars(value)} sortis du stock à la main`,
    message: `${plural(removed.length, 'ajustement négatif', 'ajustements négatifs')} en 7 jours : ${names([...new Set(removed.map((m) => m.product))])}.`,
    question: 'Montre-moi les ajustements négatifs de stock des 7 derniers jours : qui, quoi, et pour quelle raison ?', link_url: '/stock',
    facts: removed.slice(0, 8).map((m) => ({ produit: m.product, quantite: m.quantity, raison: m.reason, par: m.by, le: m.day })),
  }];
}

async function livraisons() {
  const late = await queries.findLateLivraisons();
  if (!late.length) return [];
  const [first] = late;
  return [{
    topic: 'LIVRAISON_LATE', subject: late.map((l) => l.reference).sort().join(',').slice(0, 200), level: 'WARNING',
    title: late.length === 1 ? 'Une livraison traîne' : `${late.length} livraisons traînent`,
    message: late.length === 1
      ? `${first.reference} (${first.commercial}) est ${STATUS[first.status]} depuis ${first.days} jours.`
      : `La plus ancienne : ${first.reference} (${first.commercial}), ${STATUS[first.status]} depuis ${first.days} jours.`,
    question: 'Quelles livraisons traînent, chez qui, et que faire pour chacune ?',
    link_url: late.length === 1 ? `/livraisons/${first.id}` : '/livraisons',
    facts: late.slice(0, 10).map((l) => ({ reference: l.reference, commercial: l.commercial, statut: STATUS[l.status], jours: l.days, valeur_chargee: money(l.load_value), marchandise: l.status === 'EN_ATTENTE_COMMERCIAL' ? 'encore au dépôt, rien n\'est sorti du stock' : 'sortie du dépôt' })),
  }];
}

const PENDING_LABELS = {
  annulations: ['annulation à confirmer', 'annulations à confirmer'], ecarts: ['écart à traiter', 'écarts à traiter'],
  avances: ['avance à valider', 'avances à valider'], prelevements: ['prélèvement à approuver', 'prélèvements à approuver'],
  ajouts: ['ajout de produits à approuver', 'ajouts de produits à approuver'], retours: ['retour à confirmer', 'retours à confirmer'],
};

async function pending() {
  const limit = Date.now() - 24 * 3_600_000;
  const waiting = Object.entries(await queries.findPending())
    .map(([kind, list]) => [kind, list.filter((item) => new Date(item.since) < limit)])
    .filter(([, list]) => list.length);
  if (!waiting.length) return [];
  const count = waiting.reduce((sum, [, list]) => sum + list.length, 0);
  return [{
    topic: 'PENDING', subject: waiting.map(([kind, list]) => `${kind}:${list.length}`).join(','), level: 'WARNING',
    title: plural(count, 'demande vous attend', 'demandes vous attendent'),
    message: `Depuis plus d'un jour : ${names(waiting.map(([kind, list]) => plural(list.length, ...PENDING_LABELS[kind])), 4)}.`,
    question: 'Qu\'est-ce qui attend ma décision, du plus urgent au moins urgent ?', link_url: '/livraisons',
    facts: waiting.flatMap(([kind, list]) => list.slice(0, 4).map((i) => ({ type: PENDING_LABELS[kind][0], reference: i.reference, commercial: i.commercial, montant: i.amount, depuis: moment(i.since) }))),
  }];
}

const plate = (c) => (c.plate || '').replace(/\W/g, '').toUpperCase();

async function commercials() {
  const today = new Date();
  const signals = [];
  const [recent, before, month] = await Promise.all([
    queries.findPerformance({ from: day(today, 13), to: day(today) }),
    queries.findPerformance({ from: day(today, 69), to: day(today, 14) }),
    queries.findPerformance({ from: day(today, 29), to: day(today) }),
  ]);
  for (const c of recent.filter((r) => r.is_active && r.role === 'COMMERCIAL')) {
    const usual = (before.find((b) => b.id === c.id)?.revenue || 0) / 4; // 8 weeks, per 2 weeks
    if (usual < 500 || c.revenue > usual * 0.5) continue;
    // Another one may have taken over the vehicle, and the stores with it: then nothing is lost
    const ofVehicle = (list) => list.filter((r) => r.id === c.id || (plate(c) && plate(r) === plate(c))).reduce((sum, r) => sum + r.revenue, 0);
    if (ofVehicle(recent) >= (ofVehicle(before) / 4) * 0.8) continue;
    signals.push({
      topic: 'SALES_DROP', subject: c.id, level: 'WARNING',
      title: `Les ventes de ${c.name} baissent`,
      message: `${dinars(c.revenue)} clôturés en 14 jours, contre ${dinars(usual)} d'habitude.`,
      question: `Pourquoi les ventes de ${c.name} baissent-elles ? Compare avec ses semaines précédentes.`, link_url: '/commercials',
      facts: { commercial: c.name, ca_14_jours: money(c.revenue), ca_habituel_14_jours: money(usual), livraisons_en_route: c.open_now },
    });
  }
  const team = { sold: month.reduce((s, c) => s + c.sold, 0), loaded: month.reduce((s, c) => s + c.loaded, 0) };
  const average = percent(team.sold, team.loaded);
  for (const c of month) {
    const rate = percent(c.sold, c.loaded);
    if (c.livraisons < 3 || rate === null || rate > average - 20) continue;
    signals.push({
      topic: 'RETURNS', subject: c.id, level: 'INSIGHT',
      title: `${c.name} rapporte beaucoup d'invendus`,
      message: `${Math.round(rate)} % du chargement vendu en 30 jours, contre ${Math.round(average)} % pour l'équipe.`,
      question: `Quels produits ${c.name} rapporte-t-il le plus, et comment ajuster ses chargements ?`, link_url: '/commercials',
      facts: { commercial: c.name, taux_vendu: rate, taux_equipe: average, livraisons: c.livraisons },
    });
  }
  const owing = month.filter((c) => c.ecarts_unpaid >= 50).sort((a, b) => b.ecarts_unpaid - a.ecarts_unpaid);
  if (owing.length) {
    signals.push({
      topic: 'ECART', subject: owing.map((c) => `${c.id}:${c.ecarts_unpaid}`).join(',').slice(0, 200), level: 'WARNING',
      title: `${dinars(owing.reduce((s, c) => s + c.ecarts_unpaid, 0))} d'écarts non payés`,
      message: `${names(owing.map((c) => `${c.name} (${dinars(c.ecarts_unpaid)})`))}.`,
      question: 'Quels écarts ne sont pas encore payés, et depuis quand ?', link_url: '/commercials',
      facts: owing.map((c) => ({ commercial: c.name, ecarts_non_payes: money(c.ecarts_unpaid) })),
    });
  }
  return signals;
}

async function record() {
  const today = new Date();
  const weeks = await queries.findSales({ from: day(today, 70), to: day(today), group: 'semaine' });
  const current = weeks.at(-1);
  const others = weeks.slice(1, -1); // the first week is cut by the start of the period
  if (others.length < 4 || day(new Date(`${current.label}T12:00:00Z`), -6) < day(today)) return [];
  const best = Math.max(...others.map((w) => w.revenue));
  if (current.revenue <= best) return [];
  return [{
    topic: 'SALES_RECORD', subject: current.label, level: 'INSIGHT',
    title: 'Meilleure semaine depuis deux mois',
    message: `${dinars(current.revenue)} déjà clôturés cette semaine : le précédent record était de ${dinars(best)}.`,
    question: 'Pourquoi cette semaine est-elle si bonne ? Qui et quels produits ont fait la différence ?', link_url: '/benefits',
    facts: { ca_semaine: money(current.revenue), record_precedent: money(best) },
  }];
}

async function expenses() {
  const today = new Date();
  const [recent, before] = await Promise.all([
    queries.findExpenseTotals({ from: day(today, 29), to: day(today), group: 'categorie' }),
    queries.findExpenseTotals({ from: day(today, 119), to: day(today, 30), group: 'categorie' }),
  ]);
  return recent
    .map((c) => ({ ...c, usual: (before.find((b) => b.label === c.label)?.amount || 0) / 3 }))
    .filter((c) => c.usual > 0 && c.amount >= c.usual * 1.6 && c.amount - c.usual >= 300)
    .sort((a, b) => b.amount - b.usual - (a.amount - a.usual))
    .slice(0, 2)
    .map((c) => ({
      topic: 'EXPENSES', subject: `${c.label}:${day(today).slice(0, 7)}`, level: 'INSIGHT',
      title: `${c.label} : dépenses en hausse`.slice(0, 120),
      message: `${dinars(c.amount)} en 30 jours, contre ${dinars(c.usual)} par mois d'habitude.`,
      question: `Qu'est-ce qui explique la hausse des prélèvements « ${c.label} » ?`, link_url: '/prelevements',
      facts: { categorie: c.label, montant_30_jours: money(c.amount), moyenne_mensuelle: money(c.usual), operations: c.count },
    }));
}

const WORK_FROM = 8;
const WORK_UNTIL = 18;

async function vehicles() {
  const today = new Date();
  const signals = [];
  const [days, cars, { stores }] = await Promise.all([findDays({ from: day(today, 13), to: day(today) }), vehicleModel.findAll(), queries.findBasics()]);
  const label = (v) => (v.driver_name ? `${v.name} (${v.driver_name})` : v.name);
  const yesterday = days.filter((d) => d.date >= day(today, 1));

  const fastest = yesterday
    .flatMap(({ date, vehicle, day: report }) => report.speeding.map((e) => ({ ...e, date, vehicle })))
    .filter((e) => e.speed >= 130).sort((a, b) => b.speed - a.speed);
  if (fastest.length) {
    const [top] = fastest;
    signals.push({
      topic: 'VEHICLE_SPEED', subject: `${top.vehicle.id}:${top.date}`, level: 'WARNING',
      title: `${label(top.vehicle)} : ${top.speed} km/h`,
      message: `Pointe relevée le ${moment(top.from)}. La limite la plus haute est de 110 km/h.`,
      question: `Quels excès de vitesse a faits ${top.vehicle.name} ces 7 derniers jours ?`, link_url: '/vehicules',
      facts: fastest.slice(0, 5).map((e) => ({ vehicule: label(e.vehicle), vitesse: e.speed, quand: moment(e.from) })),
    });
  }
  const nights = yesterday.filter((d) => d.day.night).sort((a, b) => b.day.night.until - b.day.night.from - (a.day.night.until - a.day.night.from));
  if (nights.length) {
    const [{ date, vehicle, day: { night } }] = nights;
    signals.push({
      topic: 'VEHICLE_NIGHT', subject: `${vehicle.id}:${date}`, level: 'WARNING',
      title: `${label(vehicle)} a roulé la nuit`,
      message: `En mouvement entre ${moment(night.from).slice(11)} et ${moment(night.until).slice(11)} le ${date}.`,
      question: `Où est allé ${vehicle.name} dans la nuit du ${date} ?`, link_url: '/vehicules',
      facts: nights.slice(0, 5).map((n) => ({ vehicule: label(n.vehicle), de: moment(n.day.night.from), a: moment(n.day.night.until) })),
    });
  }

  // Long stops in working hours, day after day, at a place that is no store, no depot and not where the car sleeps.
  // Until stores are registered, any of them may be a customer: nothing to say.
  const working = days.map((d) => ({
    ...d,
    day: { ...d.day, stops: d.day.stops.filter((s) => isOvernight(s) || (hourOf(s.from) >= WORK_FROM && hourOf(s.from) < WORK_UNTIL)) },
  }));
  const [place] = findUsualStops(working, 45).filter((p) => p.days >= 5 && !p.overnight && !p.shared && !p.store);
  if (place && stores) {
    const endroit = (await namePlaces([place]))(place);
    signals.push({
      topic: 'VEHICLE_SAME_PLACE', subject: `${place.vehicle.id}:${place.latitude.toFixed(2)},${place.longitude.toFixed(2)}`, level: 'INSIGHT',
      title: `${place.vehicle.name} s'arrête souvent au même endroit`,
      message: `${place.days} jours sur 14, environ ${duration(place.total_ms / place.stops.length)} à chaque fois, hors magasins enregistrés.`,
      question: `Où ${place.vehicle.name} s'arrête-t-il souvent et longtemps, et à quelles heures ?`, link_url: '/vehicules',
      facts: { vehicule: place.vehicle.name, conducteur_actuel: place.vehicle.driver_name, endroit, jours: place.days, duree_moyenne: duration(place.total_ms / place.stops.length), exemples: place.stops.slice(-3).map((s) => moment(s.from)) },
    });
  }

  const silent = cars.filter((v) => v.contact_at && today - v.contact_at > 24 * 3_600_000);
  if (silent.length) {
    signals.push({
      topic: 'VEHICLE_SILENT', subject: silent.map((v) => v.id).sort().join(','), level: 'WARNING',
      title: silent.length === 1 ? `Le GPS de ${silent[0].name} est muet` : `${silent.length} GPS muets`,
      message: `Aucune nouvelle depuis plus de 24 h : ${names(silent.map(label))}.`,
      question: 'Quels GPS ne répondent plus, depuis quand, et où étaient les véhicules ?', link_url: '/vehicules',
      facts: silent.map((v) => ({ vehicule: label(v), dernier_contact: moment(v.contact_at) })),
    });
  }
  return signals;
}

const LEVELS = ['URGENT', 'WARNING', 'INSIGHT'];
const RECENT_MS = 10 * 60_000;

/** Everything worth a look right now, the most serious first. One check that fails does not hide the others. */
async function findSignals() {
  const checks = [stock, stockLoss, livraisons, pending, commercials, record, expenses, vehicles];
  const results = await Promise.all(checks.map((check) => check().catch((err) => {
    console.error(`[assistant] check ${check.name} failed:`, err.message);
    return [];
  })));
  return results.flat().sort((a, b) => LEVELS.indexOf(a.level) - LEVELS.indexOf(b.level));
}

let recent = null; // { at, signals: promise }

/** The same, from memory when it was looked at lately: going over two weeks of GPS takes a moment. */
function recentSignals() {
  if (!recent || Date.now() - recent.at > RECENT_MS) {
    const signals = findSignals();
    recent = { at: Date.now(), signals };
    signals.catch(() => { recent = null; });
  }
  return recent.signals;
}

module.exports = { findSignals, recentSignals, TOPICS };
