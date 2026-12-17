/**
 * Lit et compresse un fichier image (logo boutique) pour limiter le poids stocké en base.
 */
export function readAndCompressLogoFile(
  file: File,
  options?: { maxDimension?: number; maxSizeBytes?: number }
): Promise<string> {
  const maxDimension = options?.maxDimension ?? 320
  const maxSizeBytes = options?.maxSizeBytes ?? 2 * 1024 * 1024

  if (!file.type.startsWith('image/')) {
    return Promise.reject(new Error('Veuillez sélectionner un fichier image valide (PNG, JPG, WebP, SVG).'))
  }

  if (file.size > maxSizeBytes) {
    return Promise.reject(new Error("L'image sélectionnée dépasse la taille maximale de 2 Mo."))
  }

  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onerror = () => reject(new Error('Erreur lors de la lecture du fichier image.'))
    reader.onload = () => {
      const dataUrl = typeof reader.result === 'string' ? reader.result : ''
      if (!dataUrl) {
        reject(new Error('Impossible de lire le fichier image.'))
        return
      }

      // Les SVG sont déjà vectoriels et compacts
      if (file.type === 'image/svg+xml' || typeof Image === 'undefined') {
        resolve(dataUrl)
        return
      }

      const img = new Image()
      img.onerror = () => resolve(dataUrl)
      img.onload = () => {
        const largestSide = Math.max(img.width, img.height)
        if (!largestSide || largestSide <= maxDimension) {
          resolve(dataUrl)
          return
        }

        const scale = maxDimension / largestSide
        const targetWidth = Math.max(1, Math.round(img.width * scale))
        const targetHeight = Math.max(1, Math.round(img.height * scale))

        try {
          const canvas = document.createElement('canvas')
          canvas.width = targetWidth
          canvas.height = targetHeight
          const ctx = canvas.getContext('2d')
          if (!ctx) {
            resolve(dataUrl)
            return
          }
          ctx.drawImage(img, 0, 0, targetWidth, targetHeight)
          const outputType = file.type === 'image/jpeg' ? 'image/jpeg' : 'image/webp'
          const compressed = canvas.toDataURL(outputType, 0.85)
          resolve(compressed.length < dataUrl.length ? compressed : dataUrl)
        } catch {
          resolve(dataUrl)
        }
      }
      img.src = dataUrl
    }
    reader.readAsDataURL(file)
  })
}
