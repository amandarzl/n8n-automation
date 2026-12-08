#!/usr/bin/env bash
# Sends a sample lead. The workflow must be active. A real run calls Apollo and Gemini, writes to Airtable and posts to Slack.
# Pass a different URL as the first argument if the tunnel domain has changed.
URL="${1:-https://YOUR-NAME.ngrok-free.dev/webhook/lead-intake}"
: "${LEAD_WEBHOOK_SECRET:?Set LEAD_WEBHOOK_SECRET to the value of the Lead Webhook Auth credential}"

curl -sS -i -X POST "$URL" \
  -H "Content-Type: application/json" \
  -H "x-lead-secret: $LEAD_WEBHOOK_SECRET" \
  --data-binary @- <<'JSON'
{
  "full_name": "Jordan Reyes",
  "email": "jordan.reyes@example.com",
  "company_domain": "example.com",
  "message": "We run a 40-person logistics company and our reps take over a day to answer inbound quote requests. We want to automate lead follow-up this quarter and have budget approved. Can we book a demo next week?"
}
JSON
echo
