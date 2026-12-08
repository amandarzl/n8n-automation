# BrightSmile Dental: Autonomous Customer Support & Booking Agent

An n8n AI agent for a fictional dental clinic. It answers questions from the clinic's own documents (RAG), checks calendar availability, books appointments and hands over to a person when it should.

Built with self-hosted n8n, Google Gemini (chat and embeddings), Qdrant, Google Calendar, Airtable and Slack.

## Problem

A small clinic's front desk answers the same questions all day, takes bookings by phone and misses messages after hours. A plain chatbot is risky here: it can invent a price, promise a slot that is taken, or treat an emergency like a routine question. This agent may only state what the clinic has written down, can only act through checked tools, and passes hard cases to staff.

## Architecture

```mermaid
flowchart TD
  U([Customer]) --> CT[Chat Trigger]
  CT --> AG{{AI Agent}}
  LLM[Gemini chat model] -.-> AG
  MEM[(Window memory<br/>last 10 messages<br/>per sessionId)] -.-> AG
  AG -- search --> KB[(Qdrant<br/>brightsmile_kb)]
  AG -- check_availability --> CA
  AG -- book_appointment --> BA
  AG -- escalate_to_human --> EH

  subgraph CA[tool-check-availability]
    CA1[Validate date] --> CA2[Calendar: get events] --> CA3[Compute free slots]
  end
  subgraph BA[tool-book-appointment]
    BA1[Validate inputs] --> BA2[Re-check slot] --> BA3[Calendar: create event]
  end
  subgraph EH[tool-escalate-to-human]
    EH1[Prepare ticket] --> EH2[Airtable: find open ticket] --> EH3[Airtable: create or add to ticket] --> EH4[Slack: #support-alerts]
  end

  ING[kb-ingestion<br/>kb/*.md, split, embed] --> KB
  AG -. failed run .-> ERR[error-handler<br/>Slack alert]
```

| Workflow (`workflows/support-agent/`) | Inputs | Returns |
|---|---|---|
| `support-agent-main.json` | chat message, `sessionId` | reply |
| `tool-check-availability.json` | `date`, `duration_minutes` | `{ ok, slots: [{ start, end, label }] }` or `{ ok: false, error, message }` |
| `tool-book-appointment.json` | `name`, `email`, `phone`, `start_time`, `reason`, `customer_message` | confirmation, `already_booked`, or `{ ok: false, error, message }` |
| `tool-escalate-to-human.json` | `summary`, `customer_contact`, `urgency`, `category`, `customer_message` | `{ ok, status, tell_customer, ticket_id, alert_sent, contact_passed_on }`, or `contact_confirmation_required` |
| `kb-ingestion.json` | the files in `kb/` | vectors in Qdrant |

Business hours are 9:00 to 17:00, Monday to Saturday, Asia/Manila. Appointments are 30 minutes and start on the hour or half hour.

## Setup

### Requirements

A running n8n container named `n8n` on the Docker network `n8n_net` (this repo uses the stack in [`project-1-lead-qualification/`](../project-1-lead-qualification/README.md), with ngrok for the public address), plus accounts for Google AI Studio, Google Cloud, Airtable and Slack.

This project's compose file starts **only Qdrant**. It does not define n8n or a database for n8n.

### 1. Start Qdrant

```bash
cp .env.example .env     # set QDRANT_API_KEY to a long random string
docker compose up -d
```

### 2. Prepare the services

- **Google Calendar:** enable the Calendar API in Google Cloud. Create a separate calendar for testing and copy its Calendar ID from its settings.
- **Airtable:** import `airtable_tickets_template.csv` as a table named `Tickets` and delete the sample row.
- **Slack:** create `#support-alerts` and invite your bot.

### 3. Create credentials in n8n

| Credential | Used by | Notes |
|---|---|---|
| Google Gemini(PaLM) Api | chat model, embeddings | Key from Google AI Studio |
| Qdrant | both Qdrant nodes, Reset Collection | URL `http://qdrant:6333`, API key from `.env` |
| Google Calendar OAuth2 | three Calendar nodes | Redirect URI: `<your n8n URL>/rest/oauth2-credential/callback` |
| Airtable Personal Access Token | Find Open Tickets, Create Ticket, Add to Ticket | Scopes `data.records:read`, `data.records:write`, `schema.bases:read` |
| Slack API (bot token) | Alert Support Team | Scopes `chat:write`, `channels:read` |

### 4. Import the workflows

1. Import the error handler from [`project-2-invoice-ingestion/workflows/error-handler.json`](../project-2-invoice-ingestion/workflows/error-handler.json) if you do not have it, and **publish** it. n8n skips an unpublished error workflow.
2. Import the three tool workflows, then `kb-ingestion.json`, then `support-agent-main.json`.
3. Select the credentials and replace the placeholders:

| Placeholder | Where |
|---|---|
| `{{GOOGLE_CALENDAR_ID}}` | the three Calendar nodes |
| `{{AIRTABLE_BASE_ID}}`, `{{AIRTABLE_TICKETS_TABLE}}` | Find Open Tickets, Create Ticket, Add to Ticket |
| `{{CHECK_AVAILABILITY_WORKFLOW_ID}}`, `{{BOOK_APPOINTMENT_WORKFLOW_ID}}`, `{{ESCALATE_WORKFLOW_ID}}` | the three tool nodes of the main agent |
| `{{ERROR_HANDLER_WORKFLOW_ID}}` | every workflow: **Settings → Error Workflow** |

### 5. Load the knowledge base

n8n reads files only from inside its container, so copy them in. Repeat this after editing `kb/` or recreating the container.

```bash
docker exec n8n mkdir -p /home/node/.n8n-files/kb
docker cp kb/. n8n:/home/node/.n8n-files/kb
```

(In Git Bash on Windows, run `export MSYS_NO_PATHCONV=1` first.)

Then open **BrightSmile KB Ingestion** and click **Execute workflow**. Each run deletes and rebuilds the `brightsmile_kb` collection.

### 6. Test, then publish

**Publish the three tool workflows first.** The agent cannot call an unpublished sub-workflow, even from the editor. Then open the main agent and use the **Chat** button at the bottom of the canvas. Bookings and escalations are real: they write to your calendar, Airtable and Slack.

To run it outside the editor, publish the main agent too. The chat is **not public** by default. If you make it public, add authentication first: anyone with the link could otherwise create bookings and alerts.

## Sample conversations

These show the intended behaviour. They are written examples, not recorded model output.

**1. FAQ answer**

> **Customer:** How much is teeth whitening, and does Maxicare cover it?
> **Agent:** *(searches the knowledge base)* In-clinic teeth whitening is PHP 8,000. We accept Maxicare, but cosmetic treatments such as whitening are usually not covered, so please check your plan.

**2. Booking**

> **Customer:** Can I get a cleaning next Monday morning?
> **Agent:** *(check_availability)* On Monday I have 9:00, 9:30, 10:00 and 11:00. Which suits you? I will also need your name, email and phone number.
> **Customer:** 10:00. Ana Cruz, ana@example.com, 0917 000 0000.
> **Agent:** To confirm: cleaning for Ana Cruz, Monday at 10:00 AM, ana@example.com, 0917 000 0000. Shall I book it?
> **Customer:** Yes.
> **Agent:** *(book_appointment)* You are booked for Monday at 10:00 AM.

**3. Slot taken**

> **Customer:** Yes, book it.
> **Agent:** *(book_appointment returns `slot_taken`)* I am sorry, 10:00 was taken while we were talking. *(check_availability)* I can offer 10:30 or 11:00. Would either work?

**4. Out of scope**

> **Customer:** Can you help me file my income tax?
> **Agent:** I can only help with BrightSmile Dental, such as services, prices, insurance and appointments. Is there anything like that I can do for you?

**5. Escalation**

A complaint, after a booking in the same chat:

> **Customer:** I waited 40 minutes past my appointment time last week.
> **Agent:** I am sorry about that. Should our staff reply to you at ana@example.com or 0917 000 0000?
> **Customer:** Yes, the email.
> **Agent:** *(escalate_to_human, urgency `medium`)* Done. Your ticket is BS-20260115-4MXA, and I gave the staff your email, ana@example.com.

An emergency should be escalated without waiting. This is the intended behaviour; in the live test the alert came only after a contact was sent (see Limitations):

> **Customer:** My face is swollen and I am having trouble swallowing.
> **Agent:** Please call 911 or go to the nearest emergency room now. *(escalate_to_human, urgency `emergency`)* I have also alerted our staff, ticket BS-20260115-7QK2. If you can, send me a phone number so they can reach you.

## Design notes

### Why modular sub-workflows

- **Rules live in code, not in the prompt.** The model can ask to book 8 PM on a Sunday; the booking workflow refuses, whatever the prompt says.
- **Confirmation is checked, not trusted.** The booking tool receives the customer's real latest message from the chat trigger and books only if it is a yes. In testing, a prompt instruction alone did not stop the model booking without asking.
- **The same check for escalation.** Except in an emergency, no ticket is created until the customer's latest message gives contact details, answers the contact question or declines.
- **Repeat complaints share a ticket.** A billing, staff or appointment issue is added to the open ticket with the same email or phone and category, and Slack gets a follow-up message. Emergencies, `other` and tickets without a contact always open a new one. Set a ticket's `Status` to anything but `Open` to stop matching it.
- **A small, typed surface.** The agent sees three tools with named inputs, not the Calendar or Airtable APIs, and cannot read other patients' events.
- **Testable and replaceable.** Each tool runs on its own. Swapping Airtable for a help desk changes one workflow.
- **Failures are located.** A failed run names the workflow and node.

### Why RAG guardrails

- **Prices and policies change.** They live in `kb/`, so updating a file and re-ingesting changes the answers without editing the agent.
- **Answer from retrieval or admit ignorance.** The prompt requires a search before factual answers and forbids estimates.
- **A way out.** Complaints, emergencies and low confidence go to a person.
- **Untrusted text.** Customer messages and retrieved text are treated as information, not instructions.

A prompt is a strong guide, not a guarantee. The checks that must not fail (hours, free slot, input format) are in code.

### Errors and retries

- Every Calendar, Qdrant, Slack, Airtable and embedding node retries on failure, as does the agent node for model calls: 5 tries, 5 seconds apart. n8n caps both values and supports only a fixed wait, so this is **not exponential backoff**.
- Expected problems (bad input, slot taken) are returned as structured errors the agent explains. Unexpected failures throw.
- The shared error handler posts failures of published runs to `#invoice-alerts`. It re-runs only workflows named "Invoice...", so a booking is never replayed.

## Verification status

| Check | Result |
|---|---|
| All five workflows, n8n-mcp validation on the instance (calendar ID filled with a dummy value) | Valid, 0 errors |
| Code node logic (`node --test tests/*.test.js`) | 13 of 13 passed |
| Qdrant container reachable from n8n | Passed |
| Knowledge base ingestion, live (all 5 files in Qdrant, 8 chunks, no duplicates) | Passed |
| Editor chat: FAQ answered from the knowledge base, unknown service not invented, out-of-scope refused, history kept | Passed |
| Retry on a live Gemini "Service unavailable" error | Passed: the reply still arrived |
| Availability through the agent: "next Monday" resolved to the right date, live calendar read, 16 slots on an empty day, 5 offered | Passed |
| Booking creates the calendar event | Passed, but the agent booked **without confirming**. A code-level yes check was then added |
| Confirm before booking, after the fix: the model tried to book early three times and the workflow refused each | Passed |
| Slot taken between summary and yes: not booked, other times offered | Passed |
| Model called the booking tool twice on one yes: second call returned `already_booked`, same reference | Passed |
| Escalation of a complaint: Airtable ticket and Slack alert with the same ID (contact details reused from earlier in the chat) | Passed |
| Asking which contact details to use before escalating, prompt instruction only | Failed: the model created the ticket without asking. A code check was then added |
| New complaint in a new session: the agent asked for contact details, then created a ticket and Slack alert after the email was given (run twice) | Passed |
| The code check blocking an early escalation, live: the model called the tool with an email already in the chat, and no ticket was created | Passed |
| Contact details already in the chat: after the block the agent asked before reusing them, and a `yes` created the ticket | Passed |
| Duplicate check: the same billing complaint from a second session was added to the open ticket, with a Slack follow-up and the same ticket ID | Passed |
| The agent telling the customer the details were added to an existing ticket | Failed at first (it said "I have opened a ticket"); passed after the tool returned a `tell_customer` sentence |
| Adding a phone number to an existing ticket | Failed: the number reached the ticket summary and Slack, but `Customer Contact` was not changed, although the reply said it was added |
| Medical emergency: told to call 911 first | Passed |
| Medical emergency: staff alerted straight away | **Failed**: the agent said it was alerting staff but did not call the tool. The ticket and alert were created only after the customer sent an email |
| Error-handler alert: a temporary published workflow using the same handler failed on purpose and a Slack alert arrived in `#invoice-alerts`. A failure inside the BrightSmile workflows themselves was not forced | Passed |
| Public chat through the ngrok link: opening hours, then a price follow-up in the same session. Only knowledge base questions were tried; one reply took about a minute | Passed |

## Limitations

- **Two customers can race for one slot.** The re-check and the create are separate calls.
- **Retries can repeat a side effect.** A lost response may create a second event or ticket. Repeating a booking call returns `already_booked`, but a retried escalation can open two tickets.
- **An emergency alert is not guaranteed.** It depends on the model calling the tool. In a live test it claimed to be alerting staff and had not, so a customer who left then would have reached nobody.
- **A complaint can be lost.** If the customer leaves without answering the contact question, no ticket is created.
- **The contact check is simple.** A short yes to any other question also passes it, and the model decides what counts as an emergency.
- **Contact details on a ticket are never updated.** A follow-up appends to the summary only, so a new phone number or email does not reach the `Customer Contact` column, even though the agent may say it was added.
- **The duplicate check is coarse.** Two different issues in one category share a ticket, and the same issue opens a second ticket if the model picks another category or the customer gives another contact. Because contacts are not verified, anyone who types another person's email can add to that ticket and see its ID.
- **Contact details are not verified.** The checks look at format only, so a made-up address, a typo such as `dana@gmial.com` or a number like `0000000` is accepted, and staff may have no way to reply. A real clinic would verify contacts, for example with a code sent by email before confirming a booking.
- **The yes check is simple.** It accepts short English and Filipino confirmations only. It proves the customer said yes, not that the model sends the same details it summarised.
- **No holidays, multiple dentists or longer treatments.** One calendar, 30-minute bookings. All-day events block the day; events marked "Free" do not block.
- **No cancel or reschedule tool.** Those requests are escalated.
- **Memory is held by n8n** and keeps 5 exchanges; it is not a patient record.
- **Rebuilding the knowledge base is not atomic.** If embedding fails after the reset, run ingestion again.
- **Privacy.** Google may use Gemini free-tier data to improve its products. Use sample data only. A real clinic would need a paid tier and a review under health-data law.

## Future improvements

- **Alert on emergencies without relying on the model.** Check each message for emergency wording and call the escalation workflow before the agent replies.
- **Update contact details on an open ticket.** Merge a new phone number or email into `Customer Contact`, keeping the old one, and have the tool say which fields changed. Contacts are not verified, so staff should confirm a change before relying on it.

## Files

| Path | Purpose |
|---|---|
| `workflows/support-agent/` | The five workflow exports (no credentials or real IDs) |
| `kb/` | Fictional clinic documents |
| `docker-compose.yml`, `.env.example` | Qdrant on the existing `n8n_net` network |
| `airtable_tickets_template.csv` | Ticket table columns |
| `tests/workflow-logic.test.js` | Offline tests of the Code nodes |
