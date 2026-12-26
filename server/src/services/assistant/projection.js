const benefitModel = require('../../models/benefit');
const { COMMISSION_RATE } = require('../../models/livraison');
const queries = require('./queries');
const { day, money } = require('./format');

const DAY_MS = 86_400_000;
const TOO_EARLY_DAYS = 5; // before that, a few sales say nothing about the month

const noon = (date) => new Date(`${date}T12:00:00Z`);

/** Days from Monday to Saturday, both ends included. */
function sellingDays(from, to) {
  let count = 0;
  for (let t = noon(from).getTime(); t <= noon(to).getTime(); t += DAY_MS) if (new Date(t).getUTCDay() !== 0) count += 1;
  return count;
}

/** What each one should sell a day: their part of the need follows what they already sell. */
const targets = (sellers, neededPerDay) => {
  const total = sellers.reduce((sum, c) => sum + c.perDay, 0);
  return sellers.map((c) => ({ commercial: c.name, moyenne_par_jour: Math.round(c.perDay), objectif: Math.round(neededPerDay * (c.perDay / total)) }));
};

const lastDayOf = (month) => `${month}-${new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0)).getUTCDate()}`;

/** Whether a scheduled expense falls on that day: the same rule as the nightly job that records it. */
function fallsOn(charge, date) {
  const on = noon(date);
  const [month, dayOfMonth] = [on.getUTCMonth() + 1, on.getUTCDate()];
  const isLastDay = new Date(on.getTime() + DAY_MS).getUTCDate() === 1;
  if (charge.frequency === 'WEEKLY') return charge.weekday === (on.getUTCDay() || 7);
  if (charge.frequency === 'YEARLY') return charge.month === month && charge.day === dayOfMonth;
  if (charge.frequency === 'QUARTERLY') return charge.day === dayOfMonth && Boolean(charge.month) && (month - charge.month) % 3 === 0;
  const days = charge.days?.length ? charge.days : [charge.day];
  return days.some((d) => d === dayOfMonth || (isLastDay && d > dayOfMonth));
}

/**
 * The sales that would bring the month to zero, and each commercial's part of them.
 * The part follows what each one already sells: an equal share would ask a newcomer for the same as the best seller.
 */
function breakEven({ expected, team, today, sold, first, last, daysInMonth, elapsed }) {
  const kept = (expected.benefice_brut - expected.commissions) / expected.chiffre_affaires; // what one dinar of sales leaves
  if (!(kept > 0)) return undefined;
  const days = sellingDays(first, last);
  const needed = (expected.charges_programmees + expected.salaires + expected.autres_depenses + expected.ecarts) / kept;
  // At today's pace, over a full month: whoever arrived during the month has had fewer days to sell
  const active = team.filter((c) => c.is_active && c.role === 'COMMERCIAL');
  const sellers = active.filter((c) => c.revenue > 0).map((c) => {
    const missed = c.since > first ? (Date.parse(c.since) - Date.parse(first)) / DAY_MS : 0;
    return { name: c.name, perDay: (c.revenue / Math.max(1, elapsed - missed)) * daysInMonth / days };
  });
  const daysLeft = sellingDays(today, last);
  const missing = Math.max(0, needed - sold);
  const effort = daysLeft ? missing / daysLeft / (expected.chiffre_affaires / days) : Infinity; // 1: today's pace is enough
  const isOutOfReach = effort > 1.4;
  return {
    reste_du_mois: {
      deja_vendu: Math.round(sold), encore_a_vendre: Math.round(missing), jours_de_vente_restants: daysLeft, par_jour_restant: daysLeft ? Math.round(missing / daysLeft) : undefined,
      conclusion: effort <= 1 ? 'atteint au rythme actuel' : !isOutOfReach ? 'possible avec un effort'
        : 'hors d\'atteinte ce mois-ci par les ventes : dis-le, propose de limiter la perte et donne les objectifs du mois prochain',
    },
    jours_de_vente_du_mois: `${days} (du lundi au samedi)`,
    ventes_necessaires: { mois: Math.round(needed), par_jour: Math.round(needed / days) },
    ventes_prevues_au_rythme_actuel: { mois: Math.round(expected.chiffre_affaires), par_jour: Math.round(expected.chiffre_affaires / days) },
    reste_par_100_DT_vendus: Math.round(kept * 1000) / 10,
    ventes_en_moins_a_faire_pour_1000_DT_de_depenses_evitees: Math.round(1000 / kept),
    objectif_par_commercial_et_par_jour_sur_un_mois_entier: isOutOfReach ? undefined : targets(sellers, needed / days),
    actifs_sans_livraison_cloturee_ce_mois: active.filter((c) => !(c.revenue > 0)).map((c) => c.name),
    vendu_ce_mois_par_des_comptes_desactives: Math.round(team.filter((c) => !c.is_active).reduce((total, c) => total + c.revenue, 0)) || undefined,
  };
}

/**
 * Where the current month is heading: sales at the same pace, plus the expenses that are known but not recorded yet.
 * Salaries are recorded early the next month, dated on the last day of the month worked: until then, the month looks better than it is.
 */
async function projectMonth(now = new Date()) {
  const today = day(now);
  const first = `${today.slice(0, 8)}01`;
  const last = lastDayOf(today.slice(0, 7));
  const daysInMonth = Number(last.slice(8));
  const elapsed = Math.max(1, (now - Date.parse(`${first}T00:00:00+01:00`)) / DAY_MS);
  const [soFar, spent, charges, salaries, team] = await Promise.all([
    benefitModel.getGlobalBenefits({ date_from: first, date_to: last }), queries.findExpenseKinds({ from: first, to: last }),
    queries.findFixedCharges(), queries.findUnrecordedSalaries({ from: first, to: last }), queries.findPerformance({ from: first, to: last }),
  ]);

  const toCome = [];
  for (let d = Number(today.slice(8)) + 1; d <= daysInMonth; d += 1) {
    const date = `${today.slice(0, 8)}${String(d).padStart(2, '0')}`;
    for (const c of charges) if (fallsOn(c, date)) toCome.push({ jour: date, description: c.description || c.category, montant: c.amount });
  }
  // Someone who arrived during the month is counted from that day
  const due = salaries.map((s) => {
    const start = s.since > first ? s.since : first;
    const present = Math.round((Date.parse(last) - Date.parse(start)) / DAY_MS) + 1;
    return { nom: s.name, montant: Math.round(s.salary * (present / daysInMonth)), arrive_le: s.since > first ? s.since : undefined };
  });

  const pace = daysInMonth / elapsed;
  const sum = (list) => list.reduce((total, item) => total + item.montant, 0);
  const expected = {
    chiffre_affaires: soFar.ca_total * pace, benefice_brut: soFar.benefit_gross * pace, commissions: soFar.commission_total * pace,
    charges_programmees: spent.scheduled + sum(toCome), salaires: spent.salaries + sum(due), autres_depenses: spent.others * pace, ecarts: Number(soFar.ecart_total),
  };
  const net = expected.benefice_brut - expected.commissions - expected.charges_programmees - expected.salaires - expected.autres_depenses - expected.ecarts;
  return {
    mois: `${first} → ${last}`, benefice_net_affiche_aujourdhui: money(soFar.benefit_net),
    pas_encore_compte: { charges_programmees: toCome, salaires_du_mois: { total: sum(due), detail: due }, en_attente_d_approbation: money(spent.pending) || undefined },
    estimation_fin_de_mois: elapsed < TOO_EARLY_DAYS ? 'Trop tôt dans le mois pour estimer.'
      : { ...Object.fromEntries(Object.entries(expected).map(([key, value]) => [key, Math.round(value)])), benefice_net: Math.round(net) },
    equilibre: elapsed < TOO_EARLY_DAYS ? undefined : breakEven({ expected, team, today, sold: soFar.ca_total, first, last, daysInMonth, elapsed }),
    a_savoir: 'Le bénéfice affiché en cours de mois est trop beau : les salaires ne s\'enregistrent qu\'au début du mois suivant, datés du dernier jour du mois travaillé. Ventes et autres dépenses sont estimées au même rythme.',
  };
}

const NEW_DAYS = 15; // too recent to be judged on what they sold so far

/**
 * Next month, with today's team and scheduled expenses at the pace of the last 30 full days, then with what the director thinks of changing.
 * What people who left used to sell is not counted. A new seller is on a salary (given in the added expenses) and sells like someone of the team.
 */
async function simulateNextMonth({ ventes_pour_cent = 0, depenses_en_moins = 0, depenses_en_plus = 0, sells_like = null } = {}, now = new Date()) {
  const today = day(now);
  const first = day(new Date(`${lastDayOf(today.slice(0, 7))}T12:00:00Z`), -1);
  const last = lastDayOf(first.slice(0, 7));
  const past = { from: day(now, 30), to: day(now, 1) };
  const [soFar, spent, charges, salaries, team] = await Promise.all([
    benefitModel.getGlobalBenefits({ date_from: past.from, date_to: past.to }), queries.findExpenseKinds(past),
    queries.findFixedCharges(), queries.findUnrecordedSalaries({ from: first, to: last }), queries.findPerformance(past),
  ]);
  const days = sellingDays(first, last);
  const monthDays = Number(last.slice(8));
  const active = team.filter((c) => c.is_active && c.role === 'COMMERCIAL');
  const atPace = (c, key) => (c[key] / Math.max(1, sellingDays(c.since > past.from ? c.since : past.from, past.to))) * days;
  const teamAtPace = (key, list = active) => list.reduce((total, c) => total + atPace(c, key), 0);

  const scheduled = charges.map((c) => {
    let times = 0;
    for (let d = 1; d <= monthDays; d += 1) if (fallsOn(c, `${first.slice(0, 8)}${String(d).padStart(2, '0')}`)) times += 1;
    return { description: c.description || c.category, montant: c.amount, fois: times, total: money(c.amount * times) };
  }).filter((c) => c.fois > 0);

  const revenue = teamAtPace('revenue');
  const margin = teamAtPace('margin');
  const commissions = teamAtPace('revenue', active.filter((c) => c.remuneration_type === 'COMMISSION')) * COMMISSION_RATE;
  const model = sells_like && team.find((c) => c.id === sells_like);
  const recruit = model ? { revenue: atPace(model, 'revenue'), margin: atPace(model, 'margin') } : { revenue: 0, margin: 0 };
  const costs = {
    charges_programmees: scheduled.reduce((total, c) => total + c.total, 0), salaires: salaries.reduce((total, s) => total + s.salary, 0),
    autres_depenses: (spent.others / 30) * monthDays, ecarts: (Number(soFar.ecart_total) / 30) * monthDays,
  };
  const fixed = Object.values(costs).reduce((total, cost) => total + cost, 0);
  const result = (factor, change, added) => {
    const lines = { chiffre_affaires: revenue * factor + added.revenue, benefice_brut: margin * factor + added.margin, commissions: commissions * factor, ...costs, ...(change ? { changement_des_depenses: change } : {}) };
    return { ...Object.fromEntries(Object.entries(lines).map(([key, value]) => [key, Math.round(value)])), benefice_net: Math.round(lines.benefice_brut - lines.commissions - fixed - change) };
  };

  const change = depenses_en_plus - depenses_en_moins;
  const isChanged = Boolean(ventes_pour_cent || change || model);
  const before = result(1, 0, { revenue: 0, margin: 0 });
  const after = isChanged ? result(1 + ventes_pour_cent / 100, change, recruit) : undefined;
  const kept = revenue > 0 ? (margin - commissions) / revenue : 0;
  const needed = kept > 0 ? (fixed + change) / kept : null;
  return {
    mois: `${first} → ${last}`, jours_de_vente: `${days} (du lundi au samedi)`,
    nouveau_vendeur: model ? { vend_comme: model.name, ventes_du_mois: Math.round(recruit.revenue), benefice_brut: Math.round(recruit.margin), non_compte: 'sa voiture et son gazoil, sauf s\'ils sont dans les dépenses ajoutées' } : undefined,
    sans_rien_changer: before, avec_les_changements: after, gain_du_changement: after && after.benefice_net - before.benefice_net,
    pour_ne_pas_perdre_d_argent: needed === null ? undefined : {
      ventes_du_mois: Math.round(needed), ventes_par_jour: Math.round(needed / days), ventes_par_jour_au_rythme_actuel: Math.round(revenue / days),
      objectif_par_commercial_et_par_jour: targets(active.filter((c) => c.revenue > 0).map((c) => ({ name: c.name, perDay: atPace(c, 'revenue') / days })), needed / days),
    },
    detail_des_charges_programmees: scheduled, detail_des_salaires: salaries.map((s) => ({ nom: s.name, montant: s.salary })),
    arrives_depuis_peu: active.filter((c) => c.since > day(now, NEW_DAYS)).map((c) => c.name),
    a_savoir: 'Équipe et charges d\'aujourd\'hui, ventes au rythme des 30 derniers jours. Les ventes de ceux qui sont partis ne sont pas comptées ; celles des nouveaux arrivés sont sans doute sous-estimées. Les autres dépenses des 30 derniers jours sont reprises telles quelles, même exceptionnelles. L\'application n\'indique pas à quel véhicule correspond chaque location.',
  };
}

module.exports = { projectMonth, simulateNextMonth, fallsOn };
