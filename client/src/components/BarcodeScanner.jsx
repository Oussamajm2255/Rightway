import { useEffect, useRef, useState } from 'react';
import { BrowserMultiFormatOneDReader } from '@zxing/browser';
import { BarcodeFormat, ChecksumException, DecodeHintType, FormatException, NotFoundException } from '@zxing/library';
import { isTicketCode } from '../lib/ticketCode';
import haptics from '../lib/haptics';
import './BarcodeScanner.css';

const HINTS = new Map([
  [DecodeHintType.POSSIBLE_FORMATS, [BarcodeFormat.CODE_128]],
  [DecodeHintType.TRY_HARDER, true], // reads more of the small and tilted tickets
]);
// No readable barcode in this frame: the reader keeps trying. Any other error stops it.
const KEEPS_TRYING = [NotFoundException, ChecksumException, FormatException];
const CAMERA = {
  audio: false,
  video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 } },
};

class TicketReader extends BrowserMultiFormatOneDReader {
  // TRY_HARDER also retries the frame rotated, which crashes in @zxing/browser 0.2.1 and stops the scan
  decodeBitmap(bitmap) {
    bitmap.isRotateSupported = () => false;
    return super.decodeBitmap(bitmap);
  }
}

function BarcodeScanner({ onScan, onClose }) {
  const videoRef = useRef(null);
  const onScanRef = useRef(onScan);
  onScanRef.current = onScan;
  const [error, setError] = useState('');

  useEffect(() => {
    let closed = false;
    let controls = null;
    let stream = null;

    function stopCamera() {
      controls?.stop();
      stream?.getTracks().forEach((track) => track.stop());
    }

    function fail(err) {
      console.warn('[scan]', err?.name, err?.message);
      stopCamera();
      if (!closed) setError('La caméra n\'est pas accessible. Tapez le code imprimé sous le code-barres.');
    }

    async function start() {
      stream = await navigator.mediaDevices.getUserMedia(CAMERA);
      if (closed) { // closed while the permission prompt was open
        stopCamera();
        return;
      }
      const reader = new TicketReader(HINTS, { delayBetweenScanAttempts: 120 });
      controls = await reader.decodeFromStream(stream, videoRef.current, (result, err) => {
        if (err && !KEEPS_TRYING.some((E) => err instanceof E)) { fail(err); return; }
        const code = result?.getText().trim();
        if (closed || !code || !isTicketCode(code)) return; // another barcode in view: keep looking
        closed = true;
        haptics.success();
        onScanRef.current(code);
      });
      if (closed) stopCamera();
    }

    start().catch(fail);

    return () => {
      closed = true;
      stopCamera();
    };
  }, []);

  return (
    <div className="modal-overlay" onClick={onClose}>
      <div className="modal-card scanner-card" role="dialog" aria-modal="true" aria-label="Scanner le ticket" onClick={(e) => e.stopPropagation()}>
        <h2 className="modal-title">Scanner le ticket</h2>
        {error ? (
          <div className="modal-warning" role="alert">{error}</div>
        ) : (
          <>
            <div className="scanner-view">
              <video ref={videoRef} muted playsInline />
              <span className="scanner-frame" aria-hidden="true" />
            </div>
            <p className="scanner-hint">Placez le code-barres dans le cadre</p>
          </>
        )}
        <div className="modal-actions">
          <button type="button" className="btn btn-secondary btn-lg btn-full" onClick={onClose}>
            {error ? 'Saisir le code' : 'Annuler'}
          </button>
        </div>
      </div>
    </div>
  );
}

export default BarcodeScanner;
