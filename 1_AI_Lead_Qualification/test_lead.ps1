# Sends a sample lead. The workflow must be active. A real run calls Apollo and Gemini, writes to Airtable and posts to Slack.
# Pass -Url if the tunnel domain has changed.
param([string]$Url = "https://YOUR-NAME.ngrok-free.dev/webhook/lead-intake")

if (-not $env:LEAD_WEBHOOK_SECRET) { throw 'Set $env:LEAD_WEBHOOK_SECRET to the value of the Lead Webhook Auth credential.' }

$body = @'
{
  "full_name": "Jordan Reyes",
  "email": "jordan.reyes@example.com",
  "company_domain": "example.com",
  "message": "We run a 40-person logistics company and our reps take over a day to answer inbound quote requests. We want to automate lead follow-up this quarter and have budget approved. Can we book a demo next week?"
}
'@

# The body is piped to curl.exe because Windows PowerShell 5.1 strips quotes from JSON arguments.
$body | curl.exe -sS -i -X POST $Url -H "Content-Type: application/json" -H "x-lead-secret: $env:LEAD_WEBHOOK_SECRET" --data-binary "@-"
