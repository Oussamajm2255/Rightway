import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { fileToPhoto, toPhoto } from '../lib/photo';
import haptics from '../lib/haptics';
import './PhotoCamera.css';

const CAMERA = {
  audio: false,
  video: { facingMode: { ideal: 'environment' }, width: { ideal: 1600 }, height: { ideal: 1200 } },
};

/**
 * Full-screen camera: take a photo, check it, keep it. It stays inside the app
 * because opening the phone's camera app can make Android close this one, and
 * the form with it. Without camera access, a photo can be picked from the phone.
 */
function PhotoCamera({ title, hint, onPhoto, onClose }) {
  const videoRef = useRef(null);
  const [ready, setReady] = useState(false);
  const [blocked, setBlocked] = useState(false);
  const [photo, setPhoto] = useState(null);
  const [error, setError] = useState('');

  useEffect(() => {
    let closed = false;
    let stream = null;
    const stopCamera = () => stream?.getTracks().forEach((track) => track.stop());

    async function start() {
      stream = await navigator.mediaDevices.getUserMedia(CAMERA);
      if (closed) { // closed while the permission prompt was open
        stopCamera();
        return;
      }
      videoRef.current.srcObject = stream;
      await videoRef.current.play();
    }

    start().catch((err) => {
      console.warn('[photo]', err?.name, err?.message);
      stopCamera();
      if (!closed) setBlocked(true);
    });

    return () => {
      closed = true;
      stopCamera();
    };
  }, []);

  function takePhoto() {
    const video = videoRef.current;
    haptics.success();
    setPhoto(toPhoto(video, video.videoWidth, video.videoHeight));
  }

  async function pickFile(e) {
    const file = e.target.files[0];
    e.target.value = '';
    if (!file) return;
    setError('');
    try {
      setPhoto(await fileToPhoto(file));
    } catch {
      setError('Ce fichier n\'est pas une photo lisible. Choisissez-en une autre.');
    }
  }

  // Outside the page content: a downward swipe there would reload the app
  return createPortal(
    <div className="modal-overlay photo-overlay" onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="photo-camera" role="dialog" aria-modal="true" aria-label={title}>
        <div className="photo-camera-top">
          <h2>{title}</h2>
          <p>{photo ? 'La photo est-elle nette ?' : hint}</p>
        </div>

        <div className="photo-camera-view">
          {!blocked && <video ref={videoRef} muted playsInline onLoadedData={() => setReady(true)} />}
          {blocked && !photo && (
            <div className="photo-camera-blocked">
              <p role="alert">{error || 'La caméra n\'est pas accessible. Autorisez-la dans les réglages du téléphone, ou choisissez une photo du magasin.'}</p>
              <label className="btn btn-primary btn-lg">
                Choisir une photo
                <input type="file" accept="image/*" onChange={pickFile} />
              </label>
            </div>
          )}
          {photo && <img src={photo} alt={title} />}
        </div>

        {photo ? (
          <div key="choice" className="photo-camera-actions is-choice">
            <button type="button" className="btn btn-lg photo-camera-plain" onClick={() => setPhoto(null)}>Reprendre</button>
            <button type="button" className="btn btn-primary btn-lg" onClick={() => onPhoto(photo)}>Garder la photo</button>
          </div>
        ) : (
          <div key="shoot" className="photo-camera-actions">
            <button type="button" className="btn btn-lg photo-camera-plain" onClick={onClose}>Annuler</button>
            {!blocked && (
              <button type="button" className="photo-shutter" onClick={takePhoto} disabled={!ready} aria-label="Prendre la photo" />
            )}
          </div>
        )}
      </div>
    </div>,
    document.body
  );
}

export default PhotoCamera;
