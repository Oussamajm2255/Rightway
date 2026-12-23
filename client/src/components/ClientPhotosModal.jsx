import { useEffect, useState } from 'react';
import { apiGetBlob } from '../lib/api';
import { STORE_PHOTOS } from '../lib/photo';

function StorePhoto({ clientId, kind, label }) {
  const [url, setUrl] = useState(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let closed = false;
    let objectUrl = null;
    apiGetBlob(`/clients/${clientId}/photos/${kind}`)
      .then((blob) => {
        if (closed) return;
        objectUrl = URL.createObjectURL(blob);
        setUrl(objectUrl);
      })
      .catch(() => { if (!closed) setFailed(true); });
    return () => {
      closed = true;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [clientId, kind]);

  return (
    <figure className="store-photo">
      {url ? <img src={url} alt={label} /> : (
        <div className="store-photo-empty" role="status">{failed ? 'Photo non chargée. Fermez puis réessayez.' : 'Chargement...'}</div>
      )}
      <figcaption>{label}</figcaption>
    </figure>
  );
}

function ClientPhotosModal({ client, onClose }) {
  return (
    <div className="modal-overlay" onClick={onClose}>
      <div className="modal-card store-photos-card" role="dialog" aria-modal="true" aria-labelledby="store-photos-title" onClick={(e) => e.stopPropagation()}>
        <h2 id="store-photos-title" className="modal-title">{client.name}</h2>
        <div className="store-photos">
          {STORE_PHOTOS.map(({ kind, label }) => <StorePhoto key={kind} clientId={client.id} kind={kind} label={label} />)}
        </div>
        <div className="modal-actions">
          <button type="button" className="btn btn-secondary" onClick={onClose}>Fermer</button>
        </div>
      </div>
    </div>
  );
}

export default ClientPhotosModal;
