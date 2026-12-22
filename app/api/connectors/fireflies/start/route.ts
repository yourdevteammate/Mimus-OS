import { startMeetingNotesOAuth } from '@/src/server/connectors/meetingNotesOAuthRoutes';

// Kept thin and untested by vitest -- see Google's start route's comment.
export async function GET() {
  return startMeetingNotesOAuth('fireflies');
}
