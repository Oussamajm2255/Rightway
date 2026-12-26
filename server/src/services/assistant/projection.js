const benefitModel = require('../../models/benefit');
const queries = require('./queries');
const { day, money } = require('./format');

const DAY_MS = 86_400_000;
const TOO_EARLY_DAYS = 5; // before that, a few sales say nothing about the month

const noon = (date) => new Date(`${date}T12:00:00Z`);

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
function breakEven({ expected, team, first, last, daysInMonth, elapsed }) {
  const kept = (expected.benefice_brut - expected.commissions) / expected.chiffre_affaires; // what one dinar of sales leaves
  if (!(kept > 0)) return undefined;
  const sellingDays = (from) => {
    let count = 0;
    for (let t = noon(from).getTime(); t <= noon(last).getTime(); t += DAY_MS) if (new Date(t).getUTCDay() !== 0) count += 1;
    return count;
  };
  const days = sellingDays(first);
  const needed = (expected.charges_programmees + expected.salaires + expected.autres_depenses + expected.ecarts) / kept;
  // At today's pace, over a full month: whoever arrived during the month has had fewer days to sell
  const active = team.filter((c) => c.is_active && c.role === 'COMMERCIAL');
  const sellers = active.filter((c) => c.revenue > 0).map((c) => {
    const missed = c.since > first ? (Date.parse(c.since) - Date.parse(first)) / DAY_MS : 0;
    return { name: c.name, perDay: (c.revenue / Math.max(1, elapsed - missed)) * daysInMonth / days };
  });
  const teamPerDay = sellers.reduce((total, c) => total + c.perDay, 0);
  return {
    jours_de_vente_du_mois: `${days} (du lundi au samedi)`,
    ventes_necessaires: { mois: Math.round(needed), par_jour: Math.round(needed / days) },
    ventes_prevues_au_rythme_actuel: { mois: Math.round(expected.chiffre_affaires), par_jour: Math.round(expected.chiffre_affaires / days) },
    reste_par_100_DT_vendus: Math.round(kept * 1000) / 10,
    ventes_en_moins_a_faire_pour_1000_DT_de_depenses_evitees: Math.round(1000 / kept),
    objectif_par_commercial_et_par_jour: sellers.map((c) => ({ commercial: c.name, vend_aujourdhui: Math.round(c.perDay), objectif: Math.round(needed / days * (c.perDay / teamPerDay)) })),
    sans_vente_cloturee_ce_mois: active.filter((c) => !(c.revenue > 0)).map((c) => c.name),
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
  const daysInMonth = new Date(Date.UTC(Number(today.slice(0, 4)), Number(today.slice(5, 7)), 0)).getUTCDate();
  const last = `${today.slice(0, 8)}${daysInMonth}`;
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
    equilibre: elapsed < TOO_EARLY_DAYS ? undefined : breakEven({ expected, team, first, last, daysInMonth, elapsed }),
    a_savoir: 'Le bénéfice affiché en cours de mois est trop beau : les salaires ne s\'enregistrent qu\'au début du mois suivant, datés du dernier jour du mois travaillé. Ventes et autres dépenses sont estimées au même rythme.',
  };
}

module.exports = { projectMonth, fallsOn };
