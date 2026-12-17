import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import { isValidSupabaseConfig, formatSupabaseAuthError, supabase } from '../lib/supabase'
import { AuthProvider } from '../context/AuthContext'
import { Page01Login } from '../pages/Page01Login'

describe('Validation Supabase et gestion des erreurs réseau (Failed to fetch)', () => {
  beforeEach(() => {
    vi.restoreAllMocks()
  })

  it('rejette les URL ou clés factices ou vides', () => {
    expect(isValidSupabaseConfig('', '')).toBe(false)
    expect(isValidSupabaseConfig('https://placeholder.supabase.co', 'placeholder-anon-key')).toBe(false)
    expect(isValidSupabaseConfig('https://your-project.supabase.co', 'your-anon-key-here')).toBe(false)
    expect(isValidSupabaseConfig('not-a-url', 'valid-key')).toBe(false)
    expect(isValidSupabaseConfig('https://exemple.supabase.co/', 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9')).toBe(true)
  })

  it('signale clairement une configuration Supabase manquante', () => {
    const err = formatSupabaseAuthError(new Error('Failed to fetch'), { configured: false })
    expect(err.message).toContain('Configuration Supabase manquante')
  })

  it('traduit Failed to fetch lorsque le navigateur est hors-ligne', () => {
    const err = formatSupabaseAuthError(new TypeError('Failed to fetch'), {
      configured: true,
      online: false,
    })
    expect(err.message).toContain('Aucune connexion Internet')
  })

  it('traduit Failed to fetch / AuthRetryableFetchError en diagnostic serveur Supabase en ligne', () => {
    const fetchErr = formatSupabaseAuthError(
      { name: 'AuthRetryableFetchError', message: 'Failed to fetch', status: 0 },
      { configured: true, online: true, url: 'https://vbcegbhwctzfzdyhyqky.supabase.co' }
    )
    expect(fetchErr.message).toContain('Impossible de joindre le serveur Supabase')
    expect(fetchErr.message).toContain('vbcegbhwctzfzdyhyqky.supabase.co')
    expect(fetchErr.message).toContain('en pause')

    const firefoxErr = formatSupabaseAuthError(
      new TypeError('NetworkError when attempting to fetch resource.'),
      { configured: true, online: true, url: 'https://exemple.supabase.co' }
    )
    expect(firefoxErr.message).toContain('exemple.supabase.co')
  })

  it('traduit les erreurs standards Supabase Auth', () => {
    expect(formatSupabaseAuthError(new Error('Invalid login credentials'), { configured: true }).message).toBe(
      'E-mail ou mot de passe incorrect.'
    )
    expect(formatSupabaseAuthError(new Error('Email not confirmed'), { configured: true }).message).toContain(
      "n'a pas encore été confirmée"
    )
  })

  it('affiche un message explicite sur Page01Login quand signInWithPassword échoue avec Failed to fetch', async () => {
    vi.spyOn(supabase.auth, 'getSession').mockResolvedValue({
      data: { session: null },
      error: null,
    } as any)
    vi.spyOn(supabase.auth, 'onAuthStateChange').mockReturnValue({
      data: { subscription: { unsubscribe: vi.fn() } },
    } as any)
    vi.spyOn(supabase.auth, 'signInWithPassword').mockResolvedValue({
      data: { user: null, session: null },
      error: { name: 'AuthRetryableFetchError', message: 'Failed to fetch', status: 0 },
    } as any)

    render(
      <AuthProvider>
        <Page01Login onNavigate={vi.fn()} initialTab="owner" />
      </AuthProvider>
    )

    fireEvent.change(screen.getByPlaceholderText('proprietaire@boutique.com'), {
      target: { value: 'owner@example.com' },
    })
    fireEvent.change(screen.getByPlaceholderText('••••••••'), {
      target: { value: 'secret123' },
    })
    fireEvent.click(screen.getByRole('button', { name: /Se connecter/i }))

    await waitFor(() => {
      expect(screen.getByText(/Impossible de joindre le serveur Supabase/i)).toBeTruthy()
    })
  })
})
