import { createServiceClient } from '@/src/db/service';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';

// A client signed in as one user, for scheduled AI runs with nobody at the
// browser: RLS applies exactly as if they had signed in. Never use the
// service client for AI content reads (see PLAN.md "The AI permission
// boundary"). The caller ends the session with signOut({ scope: 'local' }).
//
// The service client issues the user's one-time sign-in code (nothing is
// emailed) and it is redeemed here at once.
// shortcut: a user has one code at a time, so two sign-ins in the same
// instant can fail one of them; claim_due_briefs hands that run out again.
export async function createClientAsUser(userId: string): Promise<SupabaseClient> {
  const admin = createServiceClient().auth.admin;
  const { data: found, error: userError } = await admin.getUserById(userId);
  if (userError) throw userError;
  if (!found.user.email) throw new Error(`User ${userId} has no email address`);
  const { data: link, error: linkError } = await admin.generateLink({
    type: 'magiclink',
    email: found.user.email,
  });
  if (linkError) throw linkError;

  const client = createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY!,
    { auth: { autoRefreshToken: false, persistSession: false } },
  );
  const { data: session, error } = await client.auth.verifyOtp({
    token_hash: link.properties.hashed_token,
    type: 'magiclink',
  });
  if (error) throw error;
  if (session.user?.id !== userId) throw new Error('Signed in as the wrong user');
  return client;
}
