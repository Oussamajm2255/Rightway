import { useState, lazy, Suspense } from 'react';

const BarcodeScanner = lazy(() => import('./BarcodeScanner'));

/** Scan button and code input. autoScan opens the camera straight away. */
function TicketCodeField({ code, ticket, onChange, autoScan = false }) {
  const [scanning, setScanning] = useState(autoScan);

  return (
    <div className="form-group">
      <label className="form-label" htmlFor="client-code">Code-barres du ticket</label>
      <button type="button" className="btn btn-secondary btn-lg btn-full" onClick={() => setScanning(true)}>
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true">
          <path d="M3 8V5a2 2 0 0 1 2-2h3M16 3h3a2 2 0 0 1 2 2v3M21 16v3a2 2 0 0 1-2 2h-3M8 21H5a2 2 0 0 1-2-2v-3M8 8v8M12 8v8M16 8v8" />
        </svg>
        Scanner le ticket
      </button>
      <input
        id="client-code"
        className="form-input client-code-input"
        value={code}
        onChange={(e) => onChange(e.target.value)}
        placeholder="ou tapez le code : EL010001"
        autoCapitalize="characters"
        autoComplete="off"
        autoCorrect="off"
        spellCheck={false}
        aria-describedby="client-code-status"
      />
      <p id="client-code-status" className={`field-status is-${ticket.status}`} role="status">{ticket.message}</p>

      {scanning && (
        <Suspense fallback={null}>
          <BarcodeScanner
            onScan={(scanned) => { setScanning(false); onChange(scanned); }}
            onClose={() => setScanning(false)}
          />
        </Suspense>
      )}
    </div>
  );
}

export default TicketCodeField;
