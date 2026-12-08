go# Multi-Format Invoice Ingestion Pipeline

An n8n workflow that takes invoices from Gmail or Google Drive, extracts them with Google Gemini, checks the arithmetic in code, stores good invoices in Postgres and sends bad ones to an exceptions table with a Slack alert.

The earlier lead qualification project is in [`project-1-lead-qualification/`](../project-1-lead-qualification/README.md).

## Architecture

```mermaid
flowchart LR
  subgraph S1[1. Ingestion]
    G[Gmail Trigger<br/>label: invoices] --> N[Normalize File<br/>one item per file]
    D[Drive Trigger<br/>Invoices/Inbox] --> DL[Download File] --> N
  end
  subgraph S2[2. AI Extraction]
    N --> R{MIME type}
    R -- PDF --> P[Extract PDF Text] --> T{Has text layer?}
    R -- image --> V[Gemini Vision<br/>transcribe]
    T -- no, scanned --> V
    T -- yes --> L[LLM chain +<br/>Structured Output Parser]
    V --> L
  end
  subgraph S3[3. Validation]
    L --> C[Validate Invoice<br/>JavaScript]
    R -- unsupported --> C
  end
  subgraph S4[4. Storage and alerts]
    C --> I{is_valid?}
    I -- yes --> U[(invoices)]
    I -- no --> X[(invoice_exceptions)] --> A[Slack alert]
    U --> F{From Drive?}
    A --> F
    F -- yes --> M[Move to Processed<br/>or Needs Review]
    F -- no, Gmail --> UP[Upload attachment to<br/>Processed or Needs Review]
  end
  C -. any failed node .-> E[Error handler<br/>retry with backoff, then Slack]
```

Images and scanned PDFs take two model calls: Gemini vision transcribes the file, then the same chain used for text PDFs structures it. n8n's LLM chain accepts images but not PDF files, so this keeps one prompt and one schema for every format.

## Extraction output

`vendor_name`, `invoice_number`, `invoice_date`, `due_date`, `currency`, `line_items[{description, qty, unit_price, amount}]`, `subtotal`, `tax`, `total`, `confidence` (0 to 1). Unreadable values are `null`. The model is told to copy printed values and never to correct them.

## Validation rules

An invoice is valid only if all of these hold (money comparisons allow a 0.01 difference):

- every line: `amount` = `qty` × `unit_price`
- line amounts add up to `subtotal`
- `subtotal` + `tax` = `total`
- all fields present, with at least one line item
- dates are real `YYYY-MM-DD` dates and the currency is a 3-letter code
- `confidence` is at least 0.8

The result is `is_valid` plus an `errors[]` array.

## Retries and errors

| Layer               | Behaviour                                                                                                                              |
| ------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| Node retry          | Every LLM, Drive, HTTP, database and Slack node: 5 tries, 5 seconds apart. n8n caps both values and only supports a fixed wait.        |
| Exponential backoff | `workflows/error-handler.json` retries a failed invoice execution from the failed node after 1, 2, 4 and 8 minutes, using the n8n API. |
| Final alert         | After the fourth retry, or if the retry request fails, Slack is alerted.                                                               |

Duplicates: `invoices` has a unique key on vendor name + invoice number (case-insensitive) and the insert does nothing on conflict. `invoice_exceptions` keeps one row per received file.

## Setup

### 1. Start Postgres

Requires Docker with Docker Compose and a running n8n container on the Docker network `n8n_net` (this repo's Project 1 stack provides both).

```bash
cp .env.example .env     # then set POSTGRES_PASSWORD
docker compose up -d
```

This starts only Postgres (`invoice-postgres`). The two tables are created on the first start. Your existing n8n reaches it at host `invoice-postgres`, port 5432. No port is opened on your computer. Both triggers poll, so no tunnel is needed for them.

Using Supabase instead: run `sql/schema.sql` in its SQL editor and point the Postgres credential at your project.

To self-host a separate n8n instead, add an `n8n` service to the compose file with `DB_TYPE=postgresdb` pointing at this Postgres.

### 2. Prepare Google Drive and Gmail

- Create the folders `Invoices/Inbox`, `Invoices/Processed` and `Invoices/Needs Review`. Copy each folder ID from its URL.
- Create the Gmail label `invoices`, and a Gmail filter that applies it to incoming invoices.
- In Google Cloud, enable the Gmail and Drive APIs and use an OAuth client whose redirect URI is the one n8n shows in the credential form (`<your n8n URL>/rest/oauth2-credential/callback`). With the Project 1 stack that is the address n8n is configured with: your ngrok domain, or `http://localhost:5678` without the tunnel.

### 3. Create credentials in n8n

| Credential              | Used by                          | Notes                                                                                                               |
| ----------------------- | -------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| Gmail OAuth2            | Gmail Trigger                    |                                                                                                                     |
| Google Drive OAuth2     | Drive trigger and Drive nodes    |                                                                                                                     |
| Google Gemini(PaLM) Api | Vision and chat model nodes      | Key from Google AI Studio                                                                                           |
| Postgres                | Upsert Invoice, Insert Exception | Host `invoice-postgres`, port 5432, database `invoices`, user and password from `.env`, SSL off                     |
| Slack API (bot token)   | Both Slack nodes                 | Scopes `chat:write`, `channels:read`; invite the bot to `#invoice-alerts`                                           |
| Header Auth             | Retry Failed Execution           | Name `X-N8N-API-KEY`, value an API key from **Settings → n8n API**. If keys have scopes, allow retrying executions. |

### 4. Import the workflows

1. Import `workflows/error-handler.json`, select its credentials and **activate** it. The retry counter is only saved for an active workflow's real runs.
2. Import `workflows/invoice-ingestion.json` and select its credentials.
3. Replace the placeholders:

| Placeholder                              | Where                                                            |
| ---------------------------------------- | ---------------------------------------------------------------- |
| `REPLACE_WITH_INBOX_FOLDER_ID`           | Google Drive Trigger                                             |
| `REPLACE_WITH_PROCESSED_FOLDER_ID`       | Move Drive File, Upload Attachment to Drive                      |
| `REPLACE_WITH_NEEDS_REVIEW_FOLDER_ID`    | Move Drive File, Upload Attachment to Drive                      |
| `REPLACE_WITH_ERROR_HANDLER_WORKFLOW_ID` | Workflow **Settings → Error Workflow**: choose the error handler |

4. Activate the pipeline.

Keep "Invoice" at the start of the pipeline's name: the error handler only retries workflows named that way.

### 5. Test with the samples

Drop each file into `Invoices/Inbox`, or email it to yourself with the `invoices` label.

| File                                 | Expected result                                                                                 |
| ------------------------------------ | ----------------------------------------------------------------------------------------------- |
| `samples/invoice-valid.pdf`          | Row in `invoices`, file in Processed. Dropping it again adds no second row.                     |
| `samples/invoice-math-error.pdf`     | Row in `invoice_exceptions` (line 2 and the total are wrong), Slack alert, file in Needs Review |
| `samples/invoice-low-confidence.png` | Blurred and smudged scan: exception, Slack alert, Needs Review                                  |

```bash
docker exec -it invoice-postgres psql -U n8n -d invoices -c "select vendor_name, invoice_number, total from invoices;"
docker exec -it invoice-postgres psql -U n8n -d invoices -c "select filename, errors from invoice_exceptions;"
```

## Verification status

| Check                                                                                       | Result                      |
| ------------------------------------------------------------------------------------------- | --------------------------- |
| Both workflows, n8n-mcp `validate_workflow` (runtime profile)                               | Valid, 0 errors, 0 warnings |
| Validation, normalization and backoff logic (`node --test tests/*.test.js`)                 | 12 of 12 passed             |
| Schema (applied twice), duplicate skip and exception upsert, on in-memory Postgres (PGlite) | Passed                      |
| Text layer readable in the two sample PDFs (pdfjs)                                          | Passed                      |
| Live run in n8n: Drive and Gmail routes, valid, math-error, blurred and duplicate samples, Slack alerts, Postgres | Passed |
| Live retry with the database stopped: the first backoff retry recovered the run              | Passed                      |
| Live retry chain after a fix (a live test showed the attempt counter was lost on the second failure, so the retry request now times out after 8 seconds and the counter is saved) | **Re-test pending** |

The files in `samples/expected/` are hand-written expected extractions used by the tests. They are not model output.

## Limitations

- **Confidence is self-reported by the model.** A blurred scan is likely, but not guaranteed, to score below 0.8. A value the model misreads with high confidence is only caught if it breaks the arithmetic.
- **Discounts, shipping and tax-inclusive prices** that are not line items fail the sum checks and go to review.
- **Duplicates are skipped without comparing amounts.** A corrected invoice that reuses its number is not stored, and its file still goes to Processed.
- **A PDF counts as scanned** when it yields fewer than 50 characters of text.
- **One failing file holds up the others** picked up in the same poll until the retry succeeds. Password-protected or corrupt PDFs fail all retries and need manual removal.
- **Retries can repeat a side effect** such as a Slack alert or an upload whose response was lost.
- **Every attachment on a labelled email is processed**, so logos or other files can create exceptions.
- **Privacy.** Google may use Gemini free-tier data to improve its products. Use sample data only on the free tier.
- **Google OAuth apps in Testing status** need reconnecting after 7 days.

## Files

| Path                                 | Purpose                                                      |
| ------------------------------------ | ------------------------------------------------------------ |
| `workflows/invoice-ingestion.json`   | Main pipeline                                                |
| `workflows/error-handler.json`       | Exponential backoff retry and Slack alert                    |
| `sql/schema.sql`                     | `invoices` and `invoice_exceptions`                          |
| `docker-compose.yml`, `.env.example` | Postgres for the pipeline, on the existing `n8n_net` network |
| `samples/`                           | Three fictitious invoices and expected extractions           |
| `tests/workflow-logic.test.js`       | Offline tests of the Code nodes                              |
