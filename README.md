# n8n Automation Portfolio

Three automation projects built with self-hosted n8n: lead qualification, invoice processing, and a customer support and booking agent. They are demos that use free tiers and sample data, not production systems. Each folder has its own README with a diagram, setup steps and limitations.

## Projects

| # | Project | What it does | Flow | Built with |
|---|---|---|---|---|
| 1 | [AI lead qualification](project-1-lead-qualification/README.md) | Scores an inbound lead, drafts a follow-up email and sends it only after a person approves it | Webhook → AI score → CRM → Slack approval → Email | Gemini, Airtable, Slack, Gmail |
| 2 | [Invoice ingestion](project-2-invoice-ingestion/README.md) | Reads invoices from PDFs and images, checks the arithmetic in code and flags bad ones | Gmail or Drive → AI extraction → Validation → Database or exception alert | Gemini, Postgres, Google Drive, Gmail, Slack |
| 3 | [Support and booking agent](project-3-support-agent/README.md) | Answers questions from a knowledge base, books appointments and raises support tickets for a fictional dental clinic | Chat → AI agent → Knowledge search, booking or ticket | Gemini, Qdrant, Google Calendar, Airtable, Slack |

## What they show

- **People stay in control.** Project 1 waits for approval before emailing. Project 3 books only after the customer confirms.
- **Checks in code, not only in prompts.** Invoice totals, booking confirmation and ticket contact details are verified by the workflow itself.
- **Failure handling.** External calls retry, and failed runs can raise a Slack alert. Project 3 reuses the error handler from project 2.
- **Reusable parts.** The support agent's actions are separate sub-workflows.

## Testing

Offline tests cover the code steps. Live test results, including what failed, are listed in each project's README.

| Project | Offline tests | Main open items |
|---|---|---|
| 1 | 5 of 5 pass | Lead enrichment is disabled, so scoring uses form data only |
| 2 | 12 of 12 pass | One live re-test of the retry chain is pending |
| 3 | 13 of 13 pass | An emergency alert can be delayed because it depends on the AI model; new contact details are not saved to an existing ticket |

To run the tests, from a project folder:

```
node --test tests/*.test.js
```

## How they run

All three run in one n8n instance in Docker, defined in [project 1's Compose file](project-1-lead-qualification/docker-compose.yml), with an optional ngrok tunnel for a public address. Projects 2 and 3 add only their own database containers (Postgres and Qdrant) on the same network.

No credentials are stored in this repository. Add your own in n8n and copy each `.env.example` to `.env`.
