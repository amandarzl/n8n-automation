# AI Lead Qualification & Speed-to-Lead Engine

An n8n workflow that takes an inbound B2B lead, scores it with an LLM, drafts a follow-up email, saves everything to Airtable, and sends the email only after a person approves it in Slack.

Built with self-hosted n8n (Docker), an ngrok tunnel, Google Gemini, Airtable, Slack and Gmail, using free tiers.

## How it works

```mermaid
flowchart LR
  A[Webhook<br/>POST /lead-intake] --> B[Sanitize &<br/>Extract Domain]
  B --> C[Apollo Enrichment<br/>disabled]
  C --> D[Qualify Lead<br/>Gemini]
  D --> E[Airtable<br/>Upsert Lead]
  E --> F{Route by Tier}
  F -- disqualified --> X[Airtable:<br/>Disqualified]
  F -- hot / warm --> G[Slack<br/>Send and Wait]
  G --> H{Approved?}
  H -- yes --> I[Gmail Send] --> J[Airtable:<br/>Contacted]
  H -- no --> K[Airtable:<br/>Rejected]
```

1. **Intake.** The webhook receives `full_name`, `email`, `company_domain` and `message`. A Code node trims the fields, validates the email and derives the company domain from it if none is given.
2. **Qualification.** Gemini (`gemini-3.5-flash-lite`) returns structured JSON: `lead_score` (0–100), `tier`, `company_summary`, `identified_pain_point`, `draft_email_subject` and `draft_email_body`.
3. **CRM.** The lead is upserted into Airtable, matched on email, with status `Pending Approval`.
4. **Human approval.** Hot and warm leads are posted to `#lead-approvals`. Approving sends the email and marks the lead `Contacted`. Declining marks it `Rejected`.

### Scoring

| Criterion | Points |
|---|---|
| Need: a concrete business problem | 0–40 |
| Fit: business domain, relevant role and company | 0–30 |
| Urgency and intent: timeline, budget, demo request | 0–30 |

`hot` is 70 or higher, `warm` is 40–69, and `disqualified` is below 40 or spam, job applications, vendor pitches and test messages.

## Design decisions

- **Human in the loop.** No email leaves without approval.
- **Untrusted input.** The prompt tells the model to treat lead data as data and ignore any instructions inside it.
- **Static rules first.** Instructions and rubric sit in the system message; lead data goes last.
- **Structured output.** A JSON schema restricts the tier to three values and requires every field.
- **Authenticated intake.** The webhook requires a secret header.
- **Secrets stay in n8n.** API keys live in n8n credentials, not in the workflow file.

## Status

| Item | State |
|---|---|
| Hot lead, approved: Gemini, Airtable, Slack, Gmail, status update | Tested successfully |
| Hot lead, declined: no email sent, status set to Rejected | Tested successfully |
| Webhook authentication: missing or wrong secret rejected, correct secret accepted | Tested successfully |
| Disqualified lead (job application): saved, no approval message | Tested successfully |
| Disqualified status update | Tested successfully |
| Invalid email: run fails and Slack error alert is posted | Tested successfully |
| Apollo enrichment | Disabled: the `people/match` endpoint was not selectable on the free plan, so leads are scored from form data only |

## Setup

### Requirements

- Docker with Docker Compose
- Accounts for Google AI Studio (Gemini), Airtable, Slack and Google Cloud (Gmail OAuth)

### 1. Start n8n and the tunnel

In the ngrok dashboard, copy your authtoken and your free domain. Copy `.env.example` to `.env`, set `NGROK_AUTHTOKEN`, and put the domain (without `https://`) in both `NGROK_DOMAIN` and `TUNNEL_HOST`. Then run:

```bash
docker network create n8n_net
docker volume create n8n_portfolio_data
docker compose --profile tunnel up -d
curl http://localhost:5678/healthz
```

Create your n8n owner account immediately: the instance is reachable from the internet.

### 2. Create the Airtable table

Import `airtable_leads_template.csv` as a table named `Leads`, set `Lead Score` to the Number type, and delete the sample row. The workflow does not fill `Job Title` or `Company Name` while Apollo is disabled.

### 3. Import the workflow

In n8n, import `project1_lead_qualification_workflow.json`. In the four Airtable nodes, set your own base ID and table ID.

### 4. Add credentials

| Node | n8n credential | Notes |
|---|---|---|
| Webhook | Header Auth | Header name `x-lead-secret`, value a long random string |
| Google Gemini Chat Model | Google Gemini(PaLM) Api | Key from Google AI Studio |
| Airtable nodes | Airtable Personal Access Token | Scopes `data.records:read`, `data.records:write`, `schema.bases:read` |
| Send and Wait for Approval | Slack API (bot token) | Bot scopes `chat:write`, `channels:read`; invite the bot to `#lead-approvals` |
| Send Lead Email | Gmail OAuth2 | Redirect URI: `https://<your-name>.ngrok-free.dev/rest/oauth2-credential/callback` |

### 5. Add the error alert

Import `error_alert_workflow.json`, select your Slack API credential and activate it. Then open the main workflow's **Settings** and choose it under **Error Workflow**. Failed runs are posted to `#lead-approvals`.

### 6. Activate and test

Activate the workflow, set the `LEAD_WEBHOOK_SECRET` environment variable to your header value, then send a sample lead:

```bash
export LEAD_WEBHOOK_SECRET='<your secret>'
./test_lead.sh https://<your-name>.ngrok-free.dev/webhook/lead-intake
```

```powershell
$env:LEAD_WEBHOOK_SECRET = '<your secret>'
.\test_lead.ps1 -Url "https://<your-name>.ngrok-free.dev/webhook/lead-intake"
```

Change the sample email to an address you control before approving.

## Limitations

- **The error alert uses Slack too.** If Slack itself is down, the alert cannot be delivered.
- **Shared-secret authentication only.** The webhook requires a secret header, so call it from a server or form service, never from browser code. There is no rate limiting or spam filtering.
- **Public access depends on the tunnel.** Webhooks from the internet arrive only while the ngrok container and this computer are running. The free ngrok plan has usage limits.
- **Invalid emails fail silently to the sender.** The webhook responds before validation runs.
- **Free-tier privacy.** Google may use Gemini free-tier data to improve its products, so use sample data only.
- **Gmail tokens.** While the Google OAuth app is in Testing status, the connection expires after 7 days.

## Files

| File | Purpose |
|---|---|
| `docker-compose.yml` | n8n service on the shared Docker network |
| `.env.example` | Template for the ngrok domain and token (`.env` is git-ignored) |
| `project1_lead_qualification_workflow.json` | Importable workflow |
| `airtable_leads_template.csv` | Airtable column template |
| `test_lead.sh`, `test_lead.ps1` | Send a sample lead |
| `test_scenarios.ps1` | Send a disqualified lead and an invalid one |
| `error_alert_workflow.json` | Posts failed runs to Slack |
