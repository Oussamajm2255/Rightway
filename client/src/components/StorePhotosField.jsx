import { useState } from 'react';
import { STORE_PHOTOS } from '../lib/photo';
import PhotoCamera from './PhotoCamera';

/** The two required photos. photos: { outside, inside } as JPEG data URLs. */
function StorePhotosField({ photos, onChange }) {
  const [shooting, setShooting] = useState(null);

  return (
    <div className="form-group">
      <span className="form-label">Photos du magasin</span>
      <div className="photo-tiles">
        {STORE_PHOTOS.map((item) => (
          <button key={item.kind} type="button" className={`photo-tile${photos[item.kind] ? ' has-photo' : ''}`}
            onClick={() => setShooting(item)}>
            {photos[item.kind] ? (
              <>
                <img src={photos[item.kind]} alt="" />
                <span className="photo-tile-bar"><strong>{item.label}</strong> Reprendre</span>
              </>
            ) : (
              <>
                <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M4 7h3l2-3h6l2 3h3a1 1 0 0 1 1 1v11a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V8a1 1 0 0 1 1-1z" />
                  <circle cx="12" cy="13" r="4" />
                </svg>
                <strong>{item.label}</strong>
                <span className="photo-tile-hint">{item.hint}</span>
              </>
            )}
          </button>
        ))}
      </div>

      {shooting && (
        <PhotoCamera
          title={shooting.title}
          hint={shooting.hint}
          onPhoto={(photo) => { onChange({ ...photos, [shooting.kind]: photo }); setShooting(null); }}
          onClose={() => setShooting(null)}
        />
      )}
    </div>
  );
}

export default StorePhotosField;
