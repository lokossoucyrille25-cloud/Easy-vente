import { createClient } from '@supabase/supabase-js'

const PLACEHOLDER_URLS = new Set([
  'https://placeholder.supabase.co',
  'https://your-project.supabase.co',
])

const PLACEHOLDER_KEYS = new Set([
  'placeholder-anon-key',
  'your-anon-key-here',
])

const FETCH_ERROR_PATTERNS = [
  /failed to fetch/i,
  /fetch failed/i,
  /networkerror/i,
  /load failed/i,
  /enotfound/i,
  /err_name_not_resolved/i,
  /econnrefused/i,
  /etimedout/i,
]

const AUTH_ERROR_TRANSLATIONS: ReadonlyArray<{ pattern: RegExp; message: string }> = [
  {
    pattern: /invalid login credentials/i,
    message: 'E-mail ou mot de passe incorrect.',
  },
  {
    pattern: /email not confirmed/i,
    message: "Votre adresse e-mail n'a pas encore été confirmée. Vérifiez votre boîte de réception.",
  },
  {
    pattern: /user already registered/i,
    message: 'Un compte existe déjà avec cette adresse e-mail.',
  },
  {
    pattern: /too many requests|rate limit/i,
    message: 'Trop de tentatives. Veuillez patienter quelques instants avant de réessayer.',
  },
]

function normalizeEnvValue(value: string | undefined): string {
  return (value ?? '').trim()
}

function normalizeUrl(value: string | undefined): string {
  return normalizeEnvValue(value).replace(/\/+$/, '')
}

/** Vérifie que l'URL et la clé publique Supabase sont renseignées et non factices. */
export function isValidSupabaseConfig(url: string, anonKey: string): boolean {
  const cleanUrl = normalizeUrl(url)
  const cleanKey = normalizeEnvValue(anonKey)
  if (!cleanUrl || !cleanKey) return false
  if (PLACEHOLDER_URLS.has(cleanUrl) || PLACEHOLDER_KEYS.has(cleanKey)) return false

  try {
    const parsed = new URL(cleanUrl)
    return parsed.protocol === 'https:' || parsed.protocol === 'http:'
  } catch {
    return false
  }
}

const rawUrl = normalizeUrl(import.meta.env.VITE_SUPABASE_URL)
const rawAnonKey = normalizeEnvValue(import.meta.env.VITE_SUPABASE_ANON_KEY)

export const isSupabaseConfigured = isValidSupabaseConfig(rawUrl, rawAnonKey)
export const supabaseUrl = isSupabaseConfigured ? rawUrl : 'https://placeholder.supabase.co'
export const supabaseAnonKey = isSupabaseConfigured ? rawAnonKey : 'placeholder-anon-key'

export const supabase = createClient(supabaseUrl, supabaseAnonKey)

function extractErrorDetails(err: unknown): { message: string; name: string; status?: number } {
  if (err instanceof Error) {
    const status = 'status' in err ? Number((err as { status?: unknown }).status) : undefined
    return { message: err.message, name: err.name, status }
  }
  if (typeof err === 'object' && err !== null) {
    const obj = err as { message?: unknown; name?: unknown; status?: unknown }
    return {
      message: typeof obj.message === 'string' ? obj.message : '',
      name: typeof obj.name === 'string' ? obj.name : '',
      status: typeof obj.status === 'number' ? obj.status : undefined,
    }
  }
  return { message: typeof err === 'string' ? err : '', name: '' }
}

/** Traduit les erreurs réseau/Supabase brutes (dont "Failed to fetch") en messages explicites. */
export function formatSupabaseAuthError(
  err: unknown,
  options?: { url?: string; configured?: boolean; online?: boolean }
): Error {
  const configured = options?.configured ?? isSupabaseConfigured
  if (!configured) {
    return new Error(
      "Configuration Supabase manquante ou invalide (VITE_SUPABASE_URL / VITE_SUPABASE_ANON_KEY). Vérifiez votre fichier .env ou les variables d'environnement de déploiement."
    )
  }

  const { message, name, status } = extractErrorDetails(err)
  const isFetchFailure =
    FETCH_ERROR_PATTERNS.some((pattern) => pattern.test(message)) ||
    (name === 'AuthRetryableFetchError' && (status === 0 || status === undefined))

  if (isFetchFailure) {
    const isOnline =
      options?.online ?? (typeof navigator !== 'undefined' ? navigator.onLine : true)
    if (!isOnline) {
      return new Error(
        'Aucune connexion Internet détectée. Veuillez vous connecter au réseau pour accéder à votre compte.'
      )
    }

    const targetUrl = options?.url ?? supabaseUrl
    let host = targetUrl
    try {
      host = new URL(targetUrl).host
    } catch {
      // Garde la chaîne brute si l'URL n'est pas analysable
    }

    return new Error(
      `Impossible de joindre le serveur Supabase (${host}). Vérifiez votre connexion Internet ou vérifiez dans le Dashboard Supabase que le projet n'est pas en pause (Resume project) et que VITE_SUPABASE_URL est à jour.`
    )
  }

  const translated = AUTH_ERROR_TRANSLATIONS.find((entry) => entry.pattern.test(message))
  if (translated) {
    return new Error(translated.message)
  }

  if (err instanceof Error) {
    return err
  }

  return new Error(message || 'Une erreur de connexion est survenue.')
}
