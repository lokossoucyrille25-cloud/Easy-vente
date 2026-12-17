import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, waitFor, screen, act } from '@testing-library/react'
import { AuthProvider, useAuth } from '../context/AuthContext'
import { supabase } from '../lib/supabase'
import { readAndCompressLogoFile } from '../lib/imageUtils'

function AuthProbe() {
  const { user, profile, shop, loading } = useAuth()
  if (loading) return <span>loading</span>
  return (
    <div>
      <span>{user?.id ?? 'none'}</span>
      <span>{profile?.full_name ?? 'no-profile'}</span>
      <span>{shop?.name ?? 'no-shop'}</span>
    </div>
  )
}

describe('Optimisations de performance (Auth & Logo)', () => {
  beforeEach(() => {
    vi.restoreAllMocks()
  })

  it("déduplique getSession + INITIAL_SESSION et ignore TOKEN_REFRESHED pour l'utilisateur déjà chargé", async () => {
    const mockUser = { id: 'user-1', email: 'owner@test.com', user_metadata: { role: 'owner' } }
    let authCallback: ((event: string, session: { user: typeof mockUser } | null) => void) | undefined

    vi.spyOn(supabase.auth, 'getSession').mockResolvedValue({
      data: { session: { user: mockUser } },
      error: null,
    } as any)

    vi.spyOn(supabase.auth, 'onAuthStateChange').mockImplementation((cb: any) => {
      authCallback = cb
      cb('INITIAL_SESSION', { user: mockUser })
      return { data: { subscription: { unsubscribe: vi.fn() } } } as any
    })

    const maybeSingleMock = vi.fn().mockResolvedValue({
      data: {
        id: 'user-1',
        shop_id: 'shop-1',
        full_name: 'Cyrille',
        role: 'owner',
        is_active: true,
        shop: { id: 'shop-1', name: 'Boutique Test', currency: 'XOF' },
      },
      error: null,
    })

    const fromSpy = vi.spyOn(supabase, 'from').mockReturnValue({
      select: vi.fn().mockReturnValue({
        eq: vi.fn().mockReturnValue({
          maybeSingle: maybeSingleMock,
        }),
      }),
    } as any)

    render(
      <AuthProvider>
        <AuthProbe />
      </AuthProvider>
    )

    await waitFor(() => {
      expect(screen.getByText('Cyrille')).toBeTruthy()
      expect(screen.getByText('Boutique Test')).toBeTruthy()
    })

    // 1 seule requête jointe profiles+shops malgré getSession + INITIAL_SESSION
    expect(fromSpy).toHaveBeenCalledTimes(1)

    // Un TOKEN_REFRESHED ne doit pas relancer de requête
    await act(async () => {
      authCallback?.('TOKEN_REFRESHED', { user: mockUser })
    })
    expect(fromSpy).toHaveBeenCalledTimes(1)
  })

  it('rejette les fichiers non-image ou trop volumineux lors de la compression logo', async () => {
    const textFile = new File(['hello'], 'doc.txt', { type: 'text/plain' })
    await expect(readAndCompressLogoFile(textFile)).rejects.toThrow(/image valide/i)

    const bigFile = new File([new Uint8Array(2 * 1024 * 1024 + 10)], 'big.png', { type: 'image/png' })
    await expect(readAndCompressLogoFile(bigFile)).rejects.toThrow(/2 Mo/i)
  })
})
