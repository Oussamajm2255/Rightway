import { useState, useEffect, Fragment } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { apiGet, apiPost, apiPut } from '../lib/api';
import { useAuth } from '../context/AuthContext';
import { useCategoryPalette } from '../context/CategoryPaletteContext';
import './CreateLivraisonPage.css';

function IconCarton() {
  return (
    <svg width="16" height="16" viewBox="0 0 20 20" fill="none" xmlns="http://www.w3.org/2000/svg">
      <path d="M2 6l8-4 8 4-8 4-8-4z" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" />
      <path d="M2 6v8l8 4M18 6v8l-8 4" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" />
      <path d="M10 10v8" stroke="currentColor" strokeWidth="1.5" />
      <path d="M6 8l4-2 4 2" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" />
    </svg>
  );
}

function formatDT(value) {
  if (value === null || value === undefined) return '—';
  return Number(value).toFixed(3) + ' DT';
}

/**
 * Creates a livraison, edits its load after a retour à la création, or
 * (isAdd) adds products to one already on the road.
 */
function CreateLivraisonPage({ isAdd = false }) {
  const navigate = useNavigate();
  const { user } = useAuth();
  const { id: livraisonId } = useParams();
  const isEdit = !!livraisonId && !isAdd;
  // The Super Admin's own additions go straight to the commercial
  const needsApproval = isAdd && user?.role !== 'SUPER_ADMIN';
  const { getColor } = useCategoryPalette();
  const [step, setStep] = useState(livraisonId ? 2 : 1);
  const [commercials, setCommercials] = useState([]);
  const [stock, setStock] = useState([]);
  const [selectedCommercial, setSelectedCommercial] = useState(null);
  const [selectedItems, setSelectedItems] = useState({});
  const [soldByProduct, setSoldByProduct] = useState({});
  const [loadedByProduct, setLoadedByProduct] = useState({});
  const [reason, setReason] = useState('');
  const [reference, setReference] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [loadingData, setLoadingData] = useState(true);

  useEffect(() => {
    async function loadEdit() {
      const [{ livraison }, stockData] = await Promise.all([
        apiGet(`/livraisons/${livraisonId}`),
        apiGet('/stock?below_threshold=999999'),
      ]);
      const loaded = Object.fromEntries(livraison.items.map((i) => [i.product_id, i]));
      // Available = the depot plus what this livraison already holds, at its frozen price
      const products = stockData.stock.map((s) => {
        const item = loaded[s.id];
        return item ? { ...s, quantity: s.quantity + item.qte_chargee, selling_price_ttc: item.prix_ttc } : s;
      });
      for (const item of livraison.items) {
        if (!products.some((p) => p.id === item.product_id)) {
          products.push({
            id: item.product_id,
            barcode: item.barcode,
            name: item.product_name,
            category: item.category,
            selling_price_ttc: item.prix_ttc,
            quantity: item.qte_chargee,
          });
        }
      }
      setStock(products.filter((s) => s.quantity > 0));
      setSelectedCommercial({
        full_name: livraison.commercial_name,
        vehicle_name: livraison.vehicle_name,
        vehicle_plate: livraison.vehicle_plate,
      });
      setSelectedItems(Object.fromEntries(livraison.items.map((i) => [i.product_id, i.qte_chargee])));
      setSoldByProduct(Object.fromEntries(livraison.items.map((i) => [i.product_id, i.qte_vendue])));
      setReference(livraison.reference);
    }

    async function loadAdd() {
      const [{ livraison }, stockData] = await Promise.all([
        apiGet(`/livraisons/${livraisonId}`),
        apiGet('/stock?below_threshold=999999'),
      ]);
      if (livraison.status !== 'EN_COURS') {
        throw new Error('Des produits ne peuvent être ajoutés qu\'à une livraison en cours.');
      }
      const loaded = Object.fromEntries(livraison.items.map((i) => [i.product_id, i]));
      // A product already on board keeps the price it was loaded at
      setStock(stockData.stock
        .filter((s) => s.quantity > 0)
        .map((s) => (loaded[s.id] ? { ...s, selling_price_ttc: loaded[s.id].prix_ttc } : s)));
      setSelectedCommercial({
        full_name: livraison.commercial_name,
        vehicle_name: livraison.vehicle_name,
        vehicle_plate: livraison.vehicle_plate,
      });
      setLoadedByProduct(Object.fromEntries(livraison.items.map((i) => [i.product_id, i.qte_chargee])));
      setReference(livraison.reference);
    }

    async function loadData() {
      try {
        if (isAdd) {
          await loadAdd();
          return;
        }
        if (isEdit) {
          await loadEdit();
          return;
        }
        const [comData, stockData] = await Promise.all([
          apiGet('/users/commercials'),
          apiGet('/stock?below_threshold=999999'),
        ]);
        setCommercials(comData.users.filter((u) => u.role === 'COMMERCIAL'));
        setStock(stockData.stock.filter((s) => s.quantity > 0));
      } catch (err) {
        setError(err.message);
      } finally {
        setLoadingData(false);
      }
    }
    loadData();
  }, []);

  // Scroll to top on every step change
  useEffect(() => {
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }, [step]);

  function handleSelectCommercial(com) {
    setSelectedCommercial(com);
    setError('');
    setStep(2);
  }

  function handleQtyChange(productId, qty) {
    const val = parseInt(qty, 10);
    const sold = soldByProduct[productId] || 0;
    if (isNaN(val) || val < 0) {
      const next = { ...selectedItems };
      if (sold > 0) next[productId] = sold;
      else delete next[productId];
      setSelectedItems(next);
      return;
    }
    const stockItem = stock.find((s) => s.id === productId);
    const max = stockItem ? stockItem.quantity : 0;
    const clamped = Math.max(sold, Math.min(val, max));
    setSelectedItems((prev) => ({ ...prev, [productId]: clamped }));
  }

  function groupByCategory(products) {
    const groups = {};
    for (const p of products) {
      const cat = p.category || 'Sans catégorie';
      if (!groups[cat]) groups[cat] = [];
      groups[cat].push(p);
    }
    return Object.entries(groups);
  }

  function getSelectedProducts() {
    return stock.filter((s) => selectedItems[s.id] && selectedItems[s.id] > 0);
  }

  function getTotal() {
    return getSelectedProducts().reduce(
      (sum, p) => sum + selectedItems[p.id] * Number(p.selling_price_ttc), 0
    );
  }

  function handleGoToPreview() {
    const selected = getSelectedProducts();
    if (selected.length === 0) {
      setError('Veuillez sélectionner au moins un produit avec une quantité positive.');
      return;
    }
    setError('');
    setStep(3);
  }

  async function handleConfirm(e) {
    e.preventDefault();
    setError('');
    if (!password) {
      setError('Votre mot de passe est requis pour confirmer.');
      return;
    }
    const items = getSelectedProducts().map((p) => ({
      product_id: p.id,
      qte_chargee: selectedItems[p.id],
    }));
    setSubmitting(true);
    try {
      if (isAdd) {
        await apiPost(`/livraisons/${livraisonId}/ajouts`, {
          items: items.map((i) => ({ product_id: i.product_id, quantity: i.qte_chargee })),
          reason,
          password,
        });
        navigate(`/livraisons/${livraisonId}`);
        return;
      }
      if (isEdit) {
        await apiPut(`/livraisons/${livraisonId}/items`, { items, password });
        navigate(`/livraisons/${livraisonId}`);
        return;
      }
      const data = await apiPost('/livraisons', {
        commercial_id: selectedCommercial.id,
        items,
        password,
      });
      navigate(`/livraisons/${data.livraison.id}`);
    } catch (err) {
      setError(err.message);
    } finally {
      setSubmitting(false);
    }
  }

  function getInitials(name) {
    if (!name) return '?';
    return name.split(' ').map(n => n[0]).join('').slice(0, 2).toUpperCase();
  }

  const STEP_LABELS = ['Commercial', 'Produits', 'Aperçu', 'Confirmation'];
  let pageTitle = 'Nouvelle livraison';
  let pageSubtitle = 'Créez un bon de sortie pour un commercial';
  let confirmIntro = 'Vous allez créer un bon de sortie pour :';
  let confirmNote = "Le stock ne sera déduit qu'après confirmation par le commercial.";
  let submitLabel = 'Confirmer la charge';
  if (isEdit) {
    pageTitle = 'Modifier le chargement';
    pageSubtitle = `Livraison ${reference} — retour à la création`;
    confirmIntro = `Vous allez modifier le chargement ${reference} de :`;
    confirmNote = 'Le stock est ajusté immédiatement selon les différences. Le commercial devra ensuite confirmer pour reprendre la livraison.';
  } else if (isAdd) {
    pageTitle = 'Ajouter des produits';
    pageSubtitle = `Livraison ${reference} — en cours`;
    confirmIntro = `Vous allez ajouter des produits à la livraison ${reference} de :`;
    confirmNote = needsApproval
      ? "Le Super Admin reçoit le détail de votre demande. Après son accord, le commercial confirme la réception et le stock est déduit."
      : "Le commercial est notifié. Le stock ne sera déduit qu'après sa confirmation de réception.";
    submitLabel = needsApproval ? 'Envoyer la demande' : 'Envoyer au commercial';
  }

  if (loadingData) {
    return (
      <div className="create-livraison">
        <div className="brand-masthead">
          <div>
            <h1 className="page-title">{pageTitle}</h1>
            <p className="page-subtitle">{pageSubtitle}</p>
          </div>
        </div>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-4)' }}>
          <div className="skeleton skeleton-card" />
          <div className="skeleton skeleton-card" />
        </div>
      </div>
    );
  }

  return (
    <div className="create-livraison">
      <div className="brand-masthead">
        <div>
          <h1 className="page-title">{pageTitle}</h1>
          <p className="page-subtitle">{pageSubtitle}</p>
        </div>
      </div>

      {/* Wizard Stepper */}
      <div className="wizard-stepper">
        {STEP_LABELS.map((label, idx) => {
          const s = idx + 1;
          const isActive = step === s;
          const isDone = step > s;
          return (
            <span key={s} className={`stepper-step ${isActive ? 'current' : ''} ${isDone ? 'done' : ''}`}>
              <span className={`stepper-circle ${isActive ? 'active' : ''} ${isDone ? 'done' : ''}`}>
                {isDone ? (
                  <svg width="14" height="14" viewBox="0 0 14 14" fill="none" xmlns="http://www.w3.org/2000/svg">
                    <path d="M2.5 7l3 3 6-6" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
                  </svg>
                ) : s}
              </span>
              <span className="stepper-label">{label}</span>
              {s < 4 && <span className={`stepper-line ${isDone ? 'done' : ''}`} />}
            </span>
          );
        })}
      </div>

      {error && <div className="error-banner">{error}</div>}

      {/* STEP 1: Select Commercial */}
      {step === 1 && (
        <div className="step-panel">
          <h2 className="step-title">Sélectionnez le commercial</h2>
          <p className="step-hint">Choisissez le commercial qui effectuera la livraison.</p>
          {commercials.length === 0 ? (
            <div className="empty-state"><p>Aucun commercial actif trouvé.</p></div>
          ) : (
            <div className="commercial-grid">
              {commercials.map((com) => (
                <button
                  key={com.id}
                  className={`commercial-card ${selectedCommercial?.id === com.id ? 'selected' : ''}`}
                  onClick={() => handleSelectCommercial(com)}
                >
                  <div className="com-avatar">{getInitials(com.full_name)}</div>
                  <div className="com-name">{com.full_name}</div>
                  <div className="com-vehicle">
                    {com.vehicle_name && <span>{com.vehicle_name}</span>}
                    {com.vehicle_plate && <span className="com-plate">{com.vehicle_plate}</span>}
                  </div>
                  {com.phone && <div className="com-phone">{com.phone}</div>}
                </button>
              ))}
            </div>
          )}
          <div className="step-actions">
            <button className="btn btn-secondary" onClick={() => navigate('/livraisons')}>Annuler</button>
          </div>
        </div>
      )}

      {/* STEP 2: Select Products */}
      {step === 2 && selectedCommercial && (
        <div className="step-panel">
          <h2 className="step-title">Sélectionnez les produits</h2>
          <p className="step-hint">
            Pour {selectedCommercial.full_name}. Seuls les produits avec stock disponible sont affichés.
            {isEdit && ' La quantité ne peut pas être inférieure à ce qui est déjà vendu.'}
            {isAdd && ' Indiquez uniquement les quantités à ajouter.'}
          </p>

          <div className="products-grid">
            {groupByCategory(stock).map(([category, products]) => (
              <div key={category} className="category-section">
                <div className="category-header">
                  <span className="category-header-icon"><IconCarton /></span>
                  <span className="category-header-name">{category}</span>
                  <span className="category-header-count">{products.length} produit{products.length > 1 ? 's' : ''}</span>
                </div>
                {products.map((product) => (
                  <div key={product.id} className={`product-select-card ${selectedItems[product.id] > 0 ? 'selected' : ''}`}>
                    <div className="ps-info">
                      <div className="ps-name">{product.name}</div>
                      <div className="ps-details">
                        <span className="td-code">{product.id}</span>
                        <span>{formatDT(product.selling_price_ttc)}</span>
                        <span className={`ps-stock ${product.quantity < 21 ? 'low' : ''}`}>
                          Stock: {product.quantity}
                        </span>
                        {soldByProduct[product.id] > 0 && <span>Vendu: {soldByProduct[product.id]}</span>}
                        {loadedByProduct[product.id] > 0 && <span>Déjà chargé: {loadedByProduct[product.id]}</span>}
                      </div>
                    </div>
                    <div className="ps-qty">
                      <button
                        className="qty-btn"
                        onClick={() => handleQtyChange(product.id, (selectedItems[product.id] || 0) - 1)}
                        disabled={!selectedItems[product.id] || selectedItems[product.id] <= (soldByProduct[product.id] || 0)}
                      >−</button>
                      <input
                        type="number"
                        className="qty-input"
                        value={selectedItems[product.id] || ''}
                        onChange={(e) => handleQtyChange(product.id, e.target.value)}
                        placeholder="0"
                        min="0"
                        max={product.quantity}
                      />
                      <button
                        className="qty-btn"
                        onClick={() => handleQtyChange(product.id, (selectedItems[product.id] || 0) + 1)}
                        disabled={(selectedItems[product.id] || 0) >= product.quantity}
                      >+</button>
                    </div>
                    <div className="ps-total">
                      {selectedItems[product.id] > 0 && (
                        <span>{formatDT(selectedItems[product.id] * Number(product.selling_price_ttc))}</span>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            ))}
          </div>

          <div className="preview-total-bar">
            <span>{getSelectedProducts().length} produit(s) sélectionné(s)</span>
            <strong>Total: {formatDT(getTotal())}</strong>
          </div>

          <div className="step-actions">
            <button className="btn btn-secondary" onClick={() => (livraisonId ? navigate(`/livraisons/${livraisonId}`) : setStep(1))}>
              {livraisonId ? 'Annuler' : 'Retour'}
            </button>
            <button className="btn btn-primary" onClick={handleGoToPreview}>
              {isAdd ? "Aperçu de l'ajout" : 'Aperçu du Bon de Sortie'}
            </button>
          </div>
        </div>
      )}

      {/* STEP 3: Preview */}
      {step === 3 && (
        <div className="step-panel">
          <h2 className="step-title">{isAdd ? "Aperçu de l'ajout" : 'Aperçu du Bon de Sortie'}</h2>
          <p className="step-hint">Vérifiez les informations avant de confirmer.</p>

          <div className="preview-card">
            <div className="preview-header">
              <strong>Right Way</strong>
              <span>STE RIGHT WAY FOR TRADING</span>
            </div>
            <div className="preview-meta">
              <div><span>Commercial:</span> {selectedCommercial.full_name}</div>
              <div><span>Véhicule:</span> {selectedCommercial.vehicle_name} — {selectedCommercial.vehicle_plate}</div>
            </div>

            {(() => {
              const groupedItems = Object.entries(
                getSelectedProducts().reduce((acc, p) => {
                  const cat = p.category || 'Sans catégorie';
                  (acc[cat] = acc[cat] || []).push(p);
                  return acc;
                }, {})
              );

              return (
                <>
                  {/* Desktop: full table */}
                  <div className="table-container load-table-view">
                    <table className="preview-table">
                      <thead>
                        <tr>
                          <th>Code-barres</th>
                          <th>Catégorie</th>
                          <th>Produit</th>
                          <th>PU TTC</th>
                          <th>Qté</th>
                          <th>Total</th>
                        </tr>
                      </thead>
                      <tbody>
                        {groupedItems.map(([cat, catItems]) => {
                          const catCol = getColor(cat);
                          return (
                            <Fragment key={cat}>
                              {catItems.map((p) => (
                                <tr key={p.id} style={{ background: catCol.bg, borderLeftColor: catCol.bar }}>
                                  <td className="td-code">{p.barcode || p.id}</td>
                                  <td><span className="cat-pill" style={{ background: catCol.bg, color: catCol.text }}>{cat}</span></td>
                                  <td>{p.name}</td>
                                  <td className="td-price">{formatDT(p.selling_price_ttc)}</td>
                                  <td className="td-qty">{selectedItems[p.id]}</td>
                                  <td className="td-price">{formatDT(selectedItems[p.id] * Number(p.selling_price_ttc))}</td>
                                </tr>
                              ))}
                              <tr className="cat-subtotal" style={{ background: catCol.bg, borderLeftColor: catCol.bar, borderTopColor: catCol.bar }}>
                                <td colSpan="4" style={{ color: catCol.text, textAlign: 'center', fontWeight: 700 }}>
                                  Sous-total {cat}
                                </td>
                                <td className="td-qty">{catItems.reduce((s, p) => s + selectedItems[p.id], 0)}</td>
                                <td className="td-price">{formatDT(catItems.reduce((s, p) => s + (selectedItems[p.id] * Number(p.selling_price_ttc)), 0))}</td>
                              </tr>
                            </Fragment>
                          );
                        })}
                      </tbody>
                      <tfoot>
                        <tr>
                          <td colSpan="5" style={{ textAlign: 'right', fontWeight: '600' }}>Total</td>
                          <td className="td-price" style={{ fontWeight: '700' }}>{formatDT(getTotal())}</td>
                        </tr>
                      </tfoot>
                    </table>
                  </div>

                  {/* Mobile: card list (no horizontal scroll) */}
                  <div className="load-cards-view">
                    {groupedItems.map(([cat, catItems]) => {
                      const catCol = getColor(cat);
                      return (
                        <section className="load-cat-group" key={cat}>
                          <header className="load-cat-head">
                            <span className="cat-pill" style={{ background: catCol.bg, color: catCol.text }}>{cat}</span>
                            <span className="load-cat-count">{catItems.length} produit{catItems.length > 1 ? 's' : ''}</span>
                          </header>

                          {catItems.map((p) => (
                            <article key={p.id} className="load-card" style={{ borderLeftColor: catCol.bar }}>
                              <div className="load-card-top">
                                <span className="load-card-name">{p.name}</span>
                                <span className="load-card-code">{p.barcode || p.id}</span>
                              </div>
                              <div className="load-card-stats">
                                <div>
                                  <span>PU TTC</span>
                                  <b>{formatDT(p.selling_price_ttc)}</b>
                                </div>
                                <div>
                                  <span>Qté</span>
                                  <b>{selectedItems[p.id]}</b>
                                </div>
                                <div>
                                  <span>Total</span>
                                  <b>{formatDT(selectedItems[p.id] * Number(p.selling_price_ttc))}</b>
                                </div>
                              </div>
                            </article>
                          ))}

                          <div className="load-cat-subtotal" style={{ borderLeftColor: catCol.bar, background: catCol.bg }}>
                            <span style={{ color: catCol.text }}>Sous-total</span>
                            Chargé <b>{catItems.reduce((s, p) => s + selectedItems[p.id], 0)}</b>
                            · Montant <b>{formatDT(catItems.reduce((s, p) => s + (selectedItems[p.id] * Number(p.selling_price_ttc)), 0))}</b>
                          </div>
                        </section>
                      );
                    })}

                    {/* Grand total for mobile */}
                    <div className="preview-total-bar" style={{ marginTop: 'var(--space-2)' }}>
                      <span>{getSelectedProducts().length} produit(s)</span>
                      <strong>Total: {formatDT(getTotal())}</strong>
                    </div>
                  </div>
                </>
              );
            })()}
          </div>

          <div className="step-actions">
            <button className="btn btn-secondary" onClick={() => setStep(2)}>Modifier</button>
            <button className="btn btn-primary" onClick={() => setStep(4)}>
              {isAdd ? 'Continuer' : 'Confirmer la charge'}
            </button>
          </div>
        </div>
      )}

      {/* STEP 4: Password Confirmation */}
      {step === 4 && (
        <div className="step-panel step-confirm">
          <h2 className="step-title">{isAdd ? "Confirmer l'ajout" : 'Confirmer la charge'}</h2>
          <p className="step-hint">Saisissez votre mot de passe pour valider.</p>

          <div className="confirm-summary">
            <p>{confirmIntro}</p>
            <p className="summary-highlight">{selectedCommercial.full_name} — {selectedCommercial.vehicle_name} ({selectedCommercial.vehicle_plate})</p>
            <p>{getSelectedProducts().length} produit(s) — Total: <strong>{formatDT(getTotal())}</strong></p>
            <p className="confirm-note">{confirmNote}</p>
          </div>

          <form onSubmit={handleConfirm}>
            {isAdd && (
              <div className="form-group">
                <label className="form-label" htmlFor="ajout-reason">Motif (optionnel)</label>
                <textarea
                  id="ajout-reason"
                  className="form-input"
                  rows={2}
                  maxLength={300}
                  placeholder="Ex: rupture chez le commercial"
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                />
              </div>
            )}
            <div className="form-group">
              <label className="form-label" htmlFor="create-password">Votre mot de passe</label>
              <input
                id="create-password"
                type="password"
                className="form-input"
                placeholder="Mot de passe pour confirmer"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
              />
            </div>

            <div className="step-actions">
              <button type="button" className="btn btn-secondary" onClick={() => setStep(3)}>Retour</button>
              <button type="submit" className="btn btn-primary btn-lg" disabled={submitting}>
                {submitting ? 'Enregistrement...' : submitLabel}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}

export default CreateLivraisonPage;
