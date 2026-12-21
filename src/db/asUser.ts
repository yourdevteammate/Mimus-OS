import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { createHmac } from 'node:crypto';

const TOKEN_LIFETIME_S = 10 * 60;

const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');

// A client that acts as one user with no live session, for scheduled AI
// runs: RLS applies exactly as if they had signed in. Never use the service
// client for AI content reads (see PLAN.md "The AI permission boundary").
export function createClientAsUser(userId: string): SupabaseClient {
  const secret = process.env.SUPABASE_JWT_SECRET;
  if (!secret) throw new Error('SUPABASE_JWT_SECRET is not configured');
  const now = Math.floor(Date.now() / 1000);
  const unsigned = `${encode({ alg: 'HS256', typ: 'JWT' })}.${encode({
    sub: userId,
    role: 'authenticated',
    aud: 'authenticated',
    iat: now,
    exp: now + TOKEN_LIFETIME_S,
  })}`;
  const token = `${unsigned}.${createHmac('sha256', secret).update(unsigned).digest('base64url')}`;
  return createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY!,
    { accessToken: async () => token },
  );
}
