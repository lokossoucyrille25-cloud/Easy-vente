import React, { createContext, useContext, useEffect, useRef, useState } from 'react'
import type { User } from '@supabase/supabase-js'
import { supabase, isSupabaseConfigured, formatSupabaseAuthError } from '../lib/supabase'
import type { Profile, Shop } from '../types/database'

interface SignInOptions {
  role?: 'owner' | 'seller'
  shopName?: string
}

interface AuthContextType {
  user: User | null
  profile: Profile | null
  shop: Shop | null
  loading: boolean
  signIn: (email: string, password: string, options?: SignInOptions) => Promise<{ error: Error | null }>
  signUp: (email: string, password: string, fullName: string, shopName: string, logoUrl?: string) => Promise<{ error: Error | null }>
  resetPassword: (email: string) => Promise<{ error: Error | null }>
  signOut: () => Promise<void>
  refreshProfile: () => Promise<void>
}

const AuthContext = createContext<AuthContextType | undefined>(undefined)

const normalizeString = (str: string) =>
  str
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')

function unwrapSingle<T>(value: T | T[] | null | undefined): T | null {
  if (Array.isArray(value)) return value[0] ?? null
  return value ?? null
}

export const AuthProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [user, setUser] = useState<User | null>(null)
  const [profile, setProfile] = useState<Profile | null>(null)
  const [shop, setShop] = useState<Shop | null>(null)
  const [loading, setLoading] = useState(true)
  const loadedUserIdRef = useRef<string | null>(null)
  const inFlightLoadRef = useRef<{ userId: string; promise: Promise<void> } | null>(null)

  const loadUserData = async (currentUser: User | null, options?: { force?: boolean }) => {
    if (!currentUser) {
      loadedUserIdRef.current = null
      inFlightLoadRef.current = null
      setUser(null)
      setProfile(null)
      setShop(null)
      setLoading(false)
      return
    }

    setUser(currentUser)

    const force = options?.force ?? false
    if (!force && loadedUserIdRef.current === currentUser.id) {
      setLoading(false)
      return
    }

    if (!force && inFlightLoadRef.current?.userId === currentUser.id) {
      return inFlightLoadRef.current.promise
    }

    const loadPromise = (async () => {
      try {
        // 1. Récupérer le profil existant et sa boutique rattachée en une seule requête
        const { data: profileData, error: profileError } = await supabase
          .from('profiles')
          .select('*, shop:shops(*)')
          .eq('id', currentUser.id)
          .maybeSingle()

        if (profileError && profileError.code !== 'PGRST116') {
          console.error('Erreur chargement profil:', profileError)
        }

        // Détecter si les métadonnées auth indiquent un vendeur
        const isSellerMeta =
          currentUser.user_metadata?.role === 'seller' ||
          (profileData && profileData.role === 'seller')

        const metaShopId = currentUser.user_metadata?.shop_id

        if (profileData) {
          const rawWithShop = profileData as Profile & { shop?: Shop | Shop[] | null }
          const joinedShop = unwrapSingle(rawWithShop.shop)
          const { shop: _ignoredShop, ...baseProfile } = rawWithShop

          // Si le profil était marqué owner par erreur alors que c'est un vendeur
          let effectiveProfile: Profile = baseProfile
          let needsShopRefetch = false
          if (currentUser.user_metadata?.role === 'seller' && baseProfile.role === 'owner') {
            console.warn('Correction du rôle vendeur pour le profil:', currentUser.id)
            const targetShopId = metaShopId || baseProfile.shop_id
            const { data: corrected } = await supabase
              .from('profiles')
              .update({ role: 'seller', shop_id: targetShopId })
              .eq('id', currentUser.id)
              .select()
              .single()
            if (corrected) {
              effectiveProfile = corrected as Profile
              needsShopRefetch = Boolean(targetShopId && targetShopId !== joinedShop?.id)
            }
          }

          setProfile(effectiveProfile)

          // 2. Utiliser la boutique déjà jointe ou la récupérer en secours si nécessaire
          if (joinedShop && !needsShopRefetch) {
            setShop(joinedShop)
          } else if (effectiveProfile.shop_id) {
            const { data: shopData } = await supabase
              .from('shops')
              .select('*')
              .eq('id', effectiveProfile.shop_id)
              .maybeSingle()

            if (shopData) {
              setShop(shopData as Shop)
            }
          }
          loadedUserIdRef.current = currentUser.id
        } else {
          // Aucun profil trouvé en base
          if (isSellerMeta && metaShopId) {
            // Rattachement du vendeur à la boutique de son propriétaire
            const fullName =
              (currentUser.user_metadata?.full_name as string) ||
              currentUser.email?.split('@')[0] ||
              'Vendeur'

            const [{ data: newProfile }, { data: shopData }] = await Promise.all([
              supabase
                .from('profiles')
                .upsert({
                  id: currentUser.id,
                  shop_id: metaShopId,
                  full_name: fullName,
                  role: 'seller',
                  is_active: true,
                })
                .select()
                .single(),
              supabase
                .from('shops')
                .select('*')
                .eq('id', metaShopId)
                .maybeSingle(),
            ])

            if (newProfile) {
              setProfile(newProfile as Profile)
              loadedUserIdRef.current = currentUser.id
            }
            if (shopData) setShop(shopData as Shop)
          } else {
            // Initialisation standard Propriétaire uniquement si ce n'est PAS un vendeur
            let { data: existingShop } = await supabase
              .from('shops')
              .select('*')
              .eq('owner_id', currentUser.id)
              .order('created_at', { ascending: false })
              .limit(1)
              .maybeSingle()

            if (!existingShop) {
              const shopName = (currentUser.user_metadata?.shop_name as string) || 'Ma Boutique'
              const { data: createdShop } = await supabase
                .from('shops')
                .insert({
                  name: shopName,
                  owner_id: currentUser.id,
                  currency: 'XOF',
                })
                .select()
                .single()
              existingShop = createdShop
            }

            if (existingShop) {
              setShop(existingShop as Shop)
              const fullName =
                (currentUser.user_metadata?.full_name as string) ||
                currentUser.email?.split('@')[0] ||
                'Propriétaire'

              const { data: newProfile } = await supabase
                .from('profiles')
                .upsert({
                  id: currentUser.id,
                  shop_id: existingShop.id,
                  full_name: fullName,
                  role: 'owner',
                  is_active: true,
                })
                .select()
                .single()

              if (newProfile) {
                setProfile(newProfile as Profile)
                loadedUserIdRef.current = currentUser.id
              }
            }
          }
        }
      } catch (err) {
        console.error('Erreur globale auth context:', err)
      } finally {
        if (inFlightLoadRef.current?.userId === currentUser.id) {
          inFlightLoadRef.current = null
        }
        setLoading(false)
      }
    })()

    inFlightLoadRef.current = { userId: currentUser.id, promise: loadPromise }
    return loadPromise
  }

  useEffect(() => {
    if (!isSupabaseConfigured) {
      setLoading(false)
      return
    }

    let mounted = true

    supabase.auth
      .getSession()
      .then(({ data: { session } }) => {
        if (mounted) {
          loadUserData(session?.user ?? null)
        }
      })
      .catch((err) => {
        console.error('Erreur récupération session:', err)
        if (mounted) {
          setLoading(false)
        }
      })

    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange((event, session) => {
      if (!mounted) return
      if (event === 'TOKEN_REFRESHED' && session?.user && loadedUserIdRef.current === session.user.id) {
        setUser(session.user)
        return
      }
      loadUserData(session?.user ?? null)
    })

    return () => {
      mounted = false
      subscription.unsubscribe()
    }
  }, [])

  const signIn = async (
    email: string,
    password: string,
    options?: SignInOptions
  ): Promise<{ error: Error | null }> => {
    if (!isSupabaseConfigured) {
      return { error: formatSupabaseAuthError(null) }
    }

    let authData: { user: User | null } = { user: null }
    try {
      // 1. Authentification Supabase
      const { data, error: authError } = await supabase.auth.signInWithPassword({
        email,
        password,
      })

      if (authError) {
        return { error: formatSupabaseAuthError(authError) }
      }
      authData = { user: data.user }
    } catch (err: unknown) {
      return { error: formatSupabaseAuthError(err) }
    }

    if (!authData.user) {
      return { error: new Error('Utilisateur non identifié') }
    }

    const currentUserId = authData.user.id

    // 2. Contrôle de sécurité selon le rôle sélectionné
    try {
      // Récupérer le profil et le nom de la boutique en une seule requête
      const { data: rawProfileWithShop } = await supabase
        .from('profiles')
        .select('*, shop:shops(id, name)')
        .eq('id', currentUserId)
        .maybeSingle()

      const joinedShopInfo = rawProfileWithShop
        ? unwrapSingle((rawProfileWithShop as { shop?: { id: string; name: string } | { id: string; name: string }[] | null }).shop)
        : null

      let userProfile = rawProfileWithShop as (Profile & { shop?: unknown }) | null

      // Si le compte a été créé avec metadata role: 'seller'
      const isSellerMetadata = authData.user.user_metadata?.role === 'seller'
      const metaShopId = authData.user.user_metadata?.shop_id

      if (isSellerMetadata && userProfile?.role === 'owner') {
        // Corriger immédiatement le profil
        const targetShopId = metaShopId || userProfile.shop_id
        const { data: fixed } = await supabase
          .from('profiles')
          .update({ role: 'seller', shop_id: targetShopId })
          .eq('id', currentUserId)
          .select()
          .single()
        if (fixed) userProfile = fixed
      }

      if (!userProfile && isSellerMetadata && metaShopId) {
        // Profil pas encore inséré
        const { data: inserted } = await supabase
          .from('profiles')
          .insert({
            id: currentUserId,
            shop_id: metaShopId,
            full_name: authData.user.user_metadata?.full_name || 'Vendeur',
            role: 'seller',
            is_active: true,
          })
          .select()
          .single()
        if (inserted) userProfile = inserted
      }

      // Si l'utilisateur a choisi l'onglet "Vendeur"
      if (options?.role === 'seller') {
        if (!options.shopName || !options.shopName.trim()) {
          await supabase.auth.signOut().catch(() => {})
          return { error: new Error('Veuillez renseigner le nom de la boutique du propriétaire.') }
        }

        // Vérifier que ce compte n'est pas un propriétaire
        if (userProfile?.role === 'owner') {
          await supabase.auth.signOut().catch(() => {})
          return {
            error: new Error(
              "Ce compte est un compte Propriétaire. Veuillez vous connecter via l'onglet « Propriétaire »."
            ),
          }
        }

        // Vérifier si le compte est actif
        if (userProfile && !userProfile.is_active) {
          await supabase.auth.signOut().catch(() => {})
          return {
            error: new Error('Ce compte vendeur a été suspendu par le propriétaire de la boutique.'),
          }
        }

        // Vérifier la boutique rattachée
        const targetShopId = userProfile?.shop_id || metaShopId
        if (!targetShopId) {
          await supabase.auth.signOut().catch(() => {})
          return {
            error: new Error("Ce compte vendeur n'est rattaché à aucune boutique. Contactez votre propriétaire."),
          }
        }

        let shopData: { id: string; name: string } | null =
          joinedShopInfo && joinedShopInfo.id === targetShopId ? joinedShopInfo : null

        if (!shopData) {
          const { data: fetchedShop, error: shopErr } = await supabase
            .from('shops')
            .select('id, name')
            .eq('id', targetShopId)
            .maybeSingle()

          if (shopErr) {
            await supabase.auth.signOut().catch(() => {})
            return { error: formatSupabaseAuthError(shopErr) }
          }
          shopData = fetchedShop
        }

        if (!shopData) {
          await supabase.auth.signOut().catch(() => {})
          return {
            error: new Error('La boutique rattachée est introuvable.'),
          }
        }

        // Vérification de concordance du nom de la boutique
        const normalizedEntered = normalizeString(options.shopName)
        const normalizedDb = normalizeString(shopData.name)

        if (normalizedEntered !== normalizedDb && !normalizedDb.includes(normalizedEntered)) {
          await supabase.auth.signOut().catch(() => {})
          return {
            error: new Error(
              `Le nom de la boutique ne correspond pas. Ce compte vendeur est rattaché à une autre boutique ou le nom est incorrect.`
            ),
          }
        }
      }

      // Si l'utilisateur a choisi l'onglet "Propriétaire"
      if (options?.role === 'owner') {
        if (userProfile?.role === 'seller') {
          await supabase.auth.signOut().catch(() => {})
          return {
            error: new Error(
              "Ce compte est un compte Vendeur. Veuillez vous connecter via l'onglet « Vendeur » en renseignant le nom de la boutique."
            ),
          }
        }
      }
    } catch (err: unknown) {
      console.error('Erreur vérification rôle et boutique:', err)
      if (options?.role === 'seller') {
        await supabase.auth.signOut().catch(() => {})
        return { error: formatSupabaseAuthError(err) }
      }
    }

    return { error: null }
  }

  const signUp = async (
    email: string,
    password: string,
    fullName: string,
    shopName: string,
    logoUrl?: string
  ) => {
    if (!isSupabaseConfigured) {
      return { error: formatSupabaseAuthError(null) }
    }

    let signUpUser: User | null = null
    try {
      const { data, error } = await supabase.auth.signUp({
        email,
        password,
        options: {
          data: {
            full_name: fullName,
            shop_name: shopName,
            role: 'owner',
            logo_url: logoUrl || null,
          },
        },
      })

      if (error) return { error: formatSupabaseAuthError(error) }
      signUpUser = data.user
    } catch (err: unknown) {
      return { error: formatSupabaseAuthError(err) }
    }

    if (signUpUser) {
      try {
        const { data: userShop } = await supabase
          .from('shops')
          .select('id')
          .eq('owner_id', signUpUser.id)
          .maybeSingle()

        if (userShop && logoUrl) {
          await supabase
            .from('shops')
            .update({ logo_url: logoUrl })
            .eq('id', userShop.id)
        } else if (!userShop) {
          const { data: newShop, error: shopErr } = await supabase
            .from('shops')
            .insert({
              name: shopName,
              owner_id: signUpUser.id,
              currency: 'XOF',
              logo_url: logoUrl || null,
            })
            .select()
            .single()

          if (!shopErr && newShop) {
            await supabase.from('profiles').upsert({
              id: signUpUser.id,
              shop_id: newShop.id,
              full_name: fullName,
              role: 'owner',
            })
          }
        }
      } catch (err) {
        console.warn('Création boutique gérée ou en attente de validation:', err)
      }
    }

    return { error: null }
  }

  const resetPassword = async (email: string) => {
    if (!isSupabaseConfigured) {
      return { error: formatSupabaseAuthError(null) }
    }

    try {
      const { error } = await supabase.auth.resetPasswordForEmail(email)
      return { error: error ? formatSupabaseAuthError(error) : null }
    } catch (err: unknown) {
      return { error: formatSupabaseAuthError(err) }
    }
  }

  const signOut = async () => {
    await supabase.auth.signOut()
    loadedUserIdRef.current = null
    inFlightLoadRef.current = null
    setUser(null)
    setProfile(null)
    setShop(null)
  }

  const refreshProfile = async () => {
    const {
      data: { user: currentUser },
    } = await supabase.auth.getUser()
    await loadUserData(currentUser, { force: true })
  }

  return (
    <AuthContext.Provider
      value={{
        user,
        profile,
        shop,
        loading,
        signIn,
        signUp,
        resetPassword,
        signOut,
        refreshProfile,
      }}
    >
      {children}
    </AuthContext.Provider>
  )
}

export const useAuth = () => {
  const context = useContext(AuthContext)
  if (!context) {
    throw new Error('useAuth doit être utilisé à l’intérieur d’un AuthProvider')
  }
  return context
}

