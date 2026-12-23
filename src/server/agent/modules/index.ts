import type { AgentModule } from '@/src/server/agent/modules/types';

export type { AgentModule } from '@/src/server/agent/modules/types';

export const AGENT_MODULES: AgentModule[] = [
  {
    name: 'lookup',
    nature: 'lookup',
    description:
      'Find a specific fact in email, calendar, Slack, meeting notes, QuickBooks or Go High Level (who, when, what was said, cash, invoices, a lead’s pipeline stage).',
    defaultTier: 'fast',
    defaultPriority: 'interactive',
    needs: { sources: ['email', 'calendar', 'slack', 'accounting', 'meetings'] },
    permissions: {},
    tools: [
      'semanticSearch',
      'searchMessages',
      'searchEvents',
      'slackSearch',
      'searchMeetingNotes',
      'searchFinance',
      'searchPipeline',
    ],
    instructions:
      'Use semanticSearch to find things by topic or meaning; use searchMessages or searchEvents for exact words, a sender or a date range; use searchMeetingNotes for what was said or agreed in a meeting; use searchFinance for money: cash, revenue, invoices, bills, who owes what; use searchPipeline for leads and clients in Go High Level: their pipeline stage, deals won, lost or stalled. Answer the question directly in one to three sentences.',
  },
  {
    name: 'briefing',
    nature: 'summary',
    description:
      'Summarize or prioritize across sources: what needs attention, catch-ups, status of a topic.',
    defaultTier: 'standard',
    defaultPriority: 'interactive',
    needs: { sources: ['email', 'calendar', 'slack', 'accounting', 'meetings'], crossSource: true },
    permissions: {},
    tools: [
      'semanticSearch',
      'searchMessages',
      'searchEvents',
      'slackSearch',
      'searchMeetingNotes',
      'searchFinance',
      'searchPipeline',
    ],
    instructions:
      'Use semanticSearch for a topic across email, Slack and calendar, searchMessages, searchEvents or slackSearch for exact words or a time window, searchMeetingNotes for what was said or agreed in a meeting, searchFinance for money, and searchPipeline for Go High Level leads, pipeline stages and stalled deals. Then give a short prioritized summary as bullet points.',
  },
  {
    name: 'draft',
    nature: 'draft',
    description: 'Write or reply to an email on the founder’s behalf (draft only).',
    defaultTier: 'standard',
    defaultPriority: 'interactive',
    needs: { sources: ['email'] },
    permissions: { requiresApproval: true },
    tools: ['searchMessages', 'draftEmail'],
    instructions:
      'Find the message being replied to if there is one, then call draftEmail. Say the draft is ready for review -- it is never sent automatically.',
  },
  {
    name: 'schedule',
    nature: 'scheduling',
    description:
      'Find meeting times, check availability, or reply to someone asking to meet (offer times or a Calendly link).',
    defaultTier: 'standard',
    defaultPriority: 'interactive',
    needs: { sources: ['calendar', 'email'] },
    permissions: { requiresApproval: true },
    tools: ['searchEvents', 'searchMessages', 'proposeMeetingTimes', 'createSchedulingProposal'],
    instructions:
      'To reply to someone who asked to meet, find their email with searchMessages, then call createSchedulingProposal with its id, and say where it stands: waiting in Approvals, sent, booked, or a draft to send yourself. To just check availability, use proposeMeetingTimes and present two or three options. Never claim something was sent or booked unless the tool result says so.',
  },
];
