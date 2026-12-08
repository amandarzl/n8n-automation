# Sends two edge-case leads. The workflow must be active.
#   1. A job application: should be saved to Airtable as disqualified, with no approval message.
#   2. An invalid email: should fail the run and trigger the Slack error alert.
param([string]$Url = "http://localhost:5678/webhook/lead-intake")

if (-not $env:LEAD_WEBHOOK_SECRET) { throw 'Set $env:LEAD_WEBHOOK_SECRET to the value of the Lead Webhook Auth credential.' }

function Send-Lead([string]$Label, [string]$Body) {
  Write-Host "`n== $Label"
  # The body is piped to curl.exe because Windows PowerShell 5.1 strips quotes from JSON arguments.
  $Body | curl.exe -sS -X POST $Url -H "Content-Type: application/json" -H "x-lead-secret: $env:LEAD_WEBHOOK_SECRET" -w "`nHTTP %{http_code}`n" --data-binary "@-"
}

Send-Lead "Disqualified lead (job application)" @'
{
  "full_name": "Sam Cruz",
  "email": "sam.cruz@example.com",
  "company_domain": "example.com",
  "message": "Hello, I am looking for a job and would like to apply as a junior developer. I have attached my resume. Are you hiring?"
}
'@

Send-Lead "Invalid email (should raise an error alert)" @'
{
  "full_name": "Error Test",
  "email": "not-an-email",
  "company_domain": "example.com",
  "message": "This request tests the error alert."
}
'@
