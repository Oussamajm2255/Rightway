const MAX_EDGE = 1280;
const QUALITY = 0.72;

/** The two photos required to register a store. */
export const STORE_PHOTOS = [
  { kind: 'outside', label: 'Extérieur', hint: 'La façade et l\'enseigne', title: 'Photo de l\'extérieur', missing: 'la photo extérieure' },
  { kind: 'inside', label: 'Intérieur', hint: 'Les rayons ou le comptoir', title: 'Photo de l\'intérieur', missing: 'la photo intérieure' },
];

/** Shrink a video frame or an image to a JPEG data URL, light enough for a slow network. */
export function toPhoto(source, width, height) {
  const scale = Math.min(1, MAX_EDGE / Math.max(width, height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(width * scale);
  canvas.height = Math.round(height * scale);
  const context = canvas.getContext('2d');
  context.imageSmoothingQuality = 'high';
  context.drawImage(source, 0, 0, canvas.width, canvas.height);
  return canvas.toDataURL('image/jpeg', QUALITY);
}

export async function fileToPhoto(file) {
  const url = URL.createObjectURL(file);
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    return toPhoto(image, image.naturalWidth, image.naturalHeight);
  } finally {
    URL.revokeObjectURL(url);
  }
}
