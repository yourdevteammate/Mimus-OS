import { finishMeetingNotesOAuth } from '@/src/server/connectors/meetingNotesOAuthRoutes';
import { type NextRequest } from 'next/server';

// The first import runs in after(), inside this function's time limit (the
// Vercel Hobby maximum). An import cut off here resumes in resume-backfills.
export const maxDuration = 300;

// Kept thin and untested by vitest -- see the start route's comment.
export async function GET(request: NextRequest) {
  return finishMeetingNotesOAuth('fireflies', request);
}
