const queries = require('./queries');
const { money, percent } = require('./format');

const PRODUCTS = 6;
const HIDDEN_POINTS = 5;

const sum = (list, key) => list.reduce((total, row) => total + row[key], 0);

/** The same names in two periods: amount before, now, and the difference. The biggest change first. */
function sideBySide(now, before, kind, key) {
  const amounts = new Map();
  before.forEach((row) => amounts.set(row.label, { avant: row[key], maintenant: 0 }));
  now.forEach((row) => amounts.set(row.label, { avant: 0, ...amounts.get(row.label), maintenant: row[key] }));
  return [...amounts]
    .map(([label, a]) => ({ [kind]: label, avant: money(a.avant), maintenant: money(a.maintenant), difference: money(a.maintenant - a.avant) }))
    .sort((a, b) => Math.abs(b.difference) - Math.abs(a.difference));
}

/**
 * Where a change in net profit comes from. result: the figures of the Bénéfices page for `now` and `before`, each with its dates.
 * The causes add up to the difference, and the effects of the products to the one of the margin.
 */
async function explainChange(now, before) {
  if (!before.chiffre_affaires) return undefined;
  const read = (group) => Promise.all([now, before].map((p) => queries.findSales({ from: p.du, to: p.au, group })));
  const [users, products, people, expenses] = await Promise.all([
    queries.findUsers(),
    read('produit'), read('commercial'), Promise.all([now, before].map((p) => queries.findExpenseTotals({ from: p.du, to: p.au, group: 'categorie' }))),
  ]);
  const gone = new Set(users.filter((u) => !u.is_active).map((u) => u.name));
  const usualMargin = before.benefice_brut / before.chiffre_affaires;
  const fromSales = (now.chiffre_affaires - before.chiffre_affaires) * usualMargin;
  const aboveUsual = (list, label) => list.filter((p) => p.label === label).reduce((total, p) => total + p.margin - p.revenue * usualMargin, 0);
  const all = sideBySide(...products, 'produit', 'revenue').map((p) => ({
    ...p,
    marge_pct: percent(sum(products.flat().filter((x) => x.label === p.produit), 'margin'), p.avant + p.maintenant),
    effet_sur_la_marge: Math.round(aboveUsual(products[0], p.produit) - aboveUsual(products[1], p.produit)),
  }));
  const others = all.slice(PRODUCTS);
  const change = percent(now.chiffre_affaires - before.chiffre_affaires, before.chiffre_affaires);
  // One product that takes off can hide the fall of all the others
  const best = all.reduce((a, b) => (b.difference > a.difference ? b : a));
  const rest = { avant: money(before.chiffre_affaires - best.avant), maintenant: money(now.chiffre_affaires - best.maintenant) };
  const restChange = rest.avant > 0 ? percent(rest.maintenant - rest.avant, rest.avant) : change;
  const causes = {
    plus_ou_moins_de_ventes: money(fromSales),
    marge_plus_ou_moins_forte: money(now.benefice_brut - before.benefice_brut - fromSales),
    commissions: money(before.commissions - now.commissions), depenses: money(before.prelevements - now.prelevements), ecarts: money(before.ecarts - now.ecarts),
  };
  const direction = Math.sign(now.benefice_net - before.benefice_net);
  const main = Object.keys(causes).reduce((a, b) => (causes[b] * direction > causes[a] * direction ? b : a));
  return {
    ventes_variation_pct: change,
    tendance_cachee: change - restChange >= HIDDEN_POINTS ? { produit_qui_a_decolle: best.produit, ventes_de_tout_le_reste: { ...rest, variation_pct: restChange } } : undefined,
    difference_de_benefice_net: money(now.benefice_net - before.benefice_net),
    cause_principale: direction ? main : undefined,
    causes,
    ventes_par_commercial: sideBySide(...people, 'commercial', 'revenue').map((p) => (gone.has(p.commercial) ? { ...p, compte: 'désactivé' } : p)),
    ventes_par_produit: [...all.slice(0, PRODUCTS), ...(others.length ? [{
      produit: `Les ${others.length} autres`, avant: money(sum(others, 'avant')), maintenant: money(sum(others, 'maintenant')),
      difference: money(sum(others, 'difference')), effet_sur_la_marge: sum(others, 'effet_sur_la_marge'),
    }] : [])],
    depenses_par_categorie: sideBySide(...expenses, 'categorie', 'amount').filter((e) => e.difference),
    a_savoir: 'causes : effet de chaque poste sur le bénéfice net, en plus ou en moins ; leur somme est la différence. effet_sur_la_marge : ce que le produit change au bénéfice parce que sa marge est plus forte ou plus faible que d\'habitude. Un poste absent n\'a pas changé.',
  };
}

module.exports = { explainChange };
