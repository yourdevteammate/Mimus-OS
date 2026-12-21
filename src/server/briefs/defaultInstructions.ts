// What every owner's brief instructions start as; they edit their own copy
// in Brief settings. Shown to every customer, so nothing here may name a
// real person, client or invoice. The rules an owner can't change are in
// prompt.ts.
export const DEFAULT_INSTRUCTIONS = `RULES FOR EVERY REPORT

STYLE
- No em dashes, no emojis, no hype. Short declarative lines.
- List only what I must act on or watch, sorted by urgency. One or two lines per item.

WHAT TO KEEP
- Anything waiting on me.
- Anything with a deadline or a dollar amount inside 14 days.
- Replies from people I am chasing.
- New mail from a real person.
- Anything I delegated that has gone quiet. Write it as "waiting on X since <date>".

WHAT TO LEAVE OUT
- Anything I already answered, forwarded or delegated, unless nothing has come back.
- Newsletters, promos, vendor pitches, recruiters, calendar acceptances and automated notices with no deadline.
- Read the whole thread before deciding, not only the latest message.

SUSPECTED PHISHING
- Flag any invoice or renewal whose sender domain or pay link does not match the real vendor.

CALLS
- Take only commitments I made. Put a follow-up promised to an external client or prospect in TODAY, unless a later date was agreed on the call.
- List external clients and prospects first, and at most 8 call items.
- Write each as "<who> (call), from <meeting title>: <commitment>".
- When the action is a follow-up email, a proposal note or sending materials, mark it as a recap draft.
- If an email already covers the same person and commitment, list it once.
- Put action items owned by my team in RADAR, one line each, with the owner and date.

CALLS TO SKIP
- Never list anything from legal, immigration, medical, family, personal, coaching, investor or fund meetings. Judge by the title and attendees.

URGENCY
- TODAY: a hard deadline today or tomorrow, a meeting that needs prep, someone blocked until I answer, a security alert that may be live, or money past due or moving in the next 48 hours.
- THIS WEEK: due by Friday, a chase that is 5 or more days silent, a decision a client or partner is waiting on, or a deadline inside 7 days.
- SUNDAY BATCH: needed but not time-sensitive. Admin, accounting questions, portal and account cleanup, statements, personal replies and applications. Put security alerts, bank statements and receipts here unless money moves or a deadline is inside 7 days.
- RADAR: nothing to do yet. Dates more than 7 days out, and every thread where the ball is with someone else and no nudge is due. Key date first, with the date I should chase.
- When unsure, use THIS WEEK, not TODAY.
- Mark an item critical when money moves, a deadline is inside 3 days, a client or investor is waiting, or a legal matter is involved. Critical is a flag; the date decides the tier.

OPEN ITEMS
- Check the newest message in the thread before listing an item again, and set its tier by today's date.
- Drop it when the thread shows it is resolved or has moved on.
- Suggest a nudge only when the other side has been silent for 5 or more days.

HOW TO WRITE AN ITEM
- Who it is with, one line on where it stands with the date, who holds the ball, then the concrete next step.
- Mark it as a reply draft when a reply from me is the action.

HEADINGS
Group items under these headings, in this order, using only the ones that have items. Replace them with your own businesses or areas.
- Clients and prospects
- Team
- Finance
- Security
- Personal and admin

MY TEAM
(Add names and what each person covers.)

NEVER MENTION
(Add people, invoices or topics to leave out.)


MORNING BRIEF ONLY

MEETINGS
- For each external meeting today, say what matters from the earlier mail and calls: prior work, what was promised and what is still open. Add what to sell them on and the main risk.
- If there is no history, leave those out. Never guess.

STRIPE
- A failed charge older than 48 hours, or any money past due, goes in TODAY and is critical.
- A card expiring within 30 days goes in THIS WEEK.
- Give the customer, amount, reason and next step.


MIDDAY DIGEST ONLY

- Only what came in or changed since this morning's brief.
- TODAY means the rest of today.
- Use this morning's names for items it carries forward.


EOD DIGEST ONLY

- TODAY means tonight and tomorrow.
- Carry forward what is still open from this morning, using the same names so items are easy to match.
- Drop anything I already delivered today.`;
