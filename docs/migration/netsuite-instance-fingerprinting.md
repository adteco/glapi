# NetSuite Instance Fingerprinting Runbook

Before writing vertical parity code or configuring a live **Sidecar / Mirror** connection, capture an **Instance Fingerprint** for each target NetSuite account:

1. **Carrot Systems** (SaaS + ASC 606)
2. **Noble Construction** (Commercial GC / CM)
3. **BeLit Inc.** (Multi-Brand A&E / BIM + Offsite Manufacturing + Onsite Construction)
4. **Purcell International** (Global Food Importer & Wholesale Distributor)

Fingerprinting takes ~30 minutes per account and eliminates speculative scope by proving exactly which NetSuite modules, segments, bundles, custom records, and transaction types are actually active in production.

---

## Step 1: Run the Read-Only SuiteQL Query Pack

All queries in [`docs/migration/netsuite-fingerprint-queries.sql`](./netsuite-fingerprint-queries.sql) are strictly `SELECT` statements.

### Option A (Recommended): Automated Read-Only Fingerprinter CLI

Run [`scripts/netsuite-fingerprint.ts`](../../scripts/netsuite-fingerprint.ts) directly with Node 22+/24+ (`--experimental-strip-types`, zero extra npm dependencies):

```bash
node --experimental-strip-types scripts/netsuite-fingerprint.ts \
  --company carrot-systems \
  --name "Carrot Systems" \
  --archetype saas_asc606 \
  --out ./tmp/fingerprints
```

The CLI:
- Parses Core Sections **1–3** plus the vertical probe matching `--archetype` (or all vertical probes 4–7 with `--all-probes`), splitting multi-statement queries (`2.3.1`/`2.3.2` and `6.1.1`/`6.1.2`) and rejecting any non-`SELECT`/`WITH` SQL.
- Executes paginated SuiteQL queries (`hasMore` / `offset` / `limit`) against `POST https://<account>.suitetalk.api.netsuite.com/services/rest/query/v1/suiteql` with `Prefer: transient`.
- Automatically normalizes sandbox account IDs (e.g. `1234567_SB1` uses `1234567-sb1` in the hostname and `1234567_SB1` as the OAuth 1.0 `realm`).
- Gracefully catches NetSuite feature-disabled / missing-record errors (`INVALID_SEARCH_TYPE`, `Record ... was not found`) on optional probes, recording `"enabled": false` and an `errorNote` instead of crashing.
- Writes both `<company>.fingerprint.json` (matching [`docs/migration/netsuite-fingerprint-template.json`](./netsuite-fingerprint-template.json)) and `<company>.fingerprint.md` (executive summary of subsidiaries, transaction volumes, customizations, and vertical readiness).

#### CLI Flags

| Flag | Description |
| --- | --- |
| `--company <slug>` | Company slug used for output filenames (`<company>.fingerprint.{json,md}`). Required unless `--dry-run`. |
| `--name <displayName>` | Human-readable company name (defaults to title-cased `--company`). |
| `--archetype <type>` | Target archetype: `saas_asc606`, `commercial_gc`, `mfg_aec_construction`, or `food_import_distribution`. |
| `--out <dir>` | Output directory for generated `.fingerprint.json` and `.fingerprint.md` files (default: `.`). |
| `--dry-run` | Print parsed read-only SuiteQL queries grouped by section with zero network calls or credentials. |
| `--fixture <path>` | Run offline against a mocked SuiteQL JSON fixture file (for CI, demos, and local testing). |
| `--all-probes` | Run all 4 vertical probe sections (4–7) in addition to Core 1–3 (useful for hybrid companies like BeLit Inc.). |
| `--queries <path>` | Override path to `netsuite-fingerprint-queries.sql`. |
| `--limit <1..1000>` | SuiteQL REST page size (default: `1000`). |

#### Environment Variables (Live Mode)

Always use a **read-only** NetSuite integration role. Do not commit credentials or exported production fingerprints to git.

**OAuth 1.0 Token-Based Auth (HMAC-SHA256 via `node:crypto`):**

```bash
export NS_ACCOUNT_ID="1234567_SB1"        # or production account ID "1234567"
export NS_CONSUMER_KEY="<consumer-key>"
export NS_CONSUMER_SECRET="<consumer-secret>"
export NS_TOKEN_ID="<token-id>"
export NS_TOKEN_SECRET="<token-secret>"
```

**Or OAuth 2.0 M2M Bearer Token (used when `NS_ACCESS_TOKEN` is set):**

```bash
export NS_ACCOUNT_ID="1234567_SB1"
export NS_ACCESS_TOKEN="<oauth2-bearer-token>"
```

#### Dry-Run Example (No Credentials / No Network Calls)

Inspect the exact SuiteQL statements parsed for an archetype (or omit `--archetype` to inspect all 7 sections):

```bash
node --experimental-strip-types scripts/netsuite-fingerprint.ts \
  --dry-run \
  --archetype saas_asc606
```

#### Offline Fixture Example (`--fixture`)

Test report generation offline using a JSON fixture mapping query IDs (`"1.1"`, `"2.1"`, `"2.3.1"`, `"2.3.2"`, `"4.1"`, `"6.1.1"`, `"6.1.2"`, etc.) to row arrays, paginated responses (`{ "pages": [...] }`), or simulated feature-disabled errors (`{ "error": { "status": 400, "errorCode": "INVALID_SEARCH_TYPE", "detail": "..." } }`):

```json
{
  "accountId": "7010001_SB1",
  "responses": {
    "1.1": [
      { "id": "1", "name": "Carrot Systems Inc.", "parent": null, "currency": "1", "iselimination": "F", "isinactive": "F" }
    ],
    "1.2": [
      { "id": "1", "name": "US Dollar", "symbol": "USD", "isbasecurrency": "T", "isinactive": "F" }
    ],
    "4.1": [
      { "status": "RevArrng:B", "arrangement_count": 310, "revenue_element_count": 740 }
    ],
    "4.3": {
      "error": {
        "status": 400,
        "errorCode": "INVALID_SEARCH_TYPE",
        "detail": "Record 'BillingSchedule' was not found."
      }
    }
  }
}
```

Run against the fixture:

```bash
node --experimental-strip-types scripts/netsuite-fingerprint.ts \
  --company carrot-systems \
  --name "Carrot Systems" \
  --archetype saas_asc606 \
  --fixture ./tmp/carrot.fixture.json \
  --out ./tmp/fingerprints
```

#### Company Archetype Commands

```bash
# 1. Carrot Systems (SaaS + ASC 606 / ARM)
node --experimental-strip-types scripts/netsuite-fingerprint.ts \
  --company carrot-systems --name "Carrot Systems" --archetype saas_asc606 --out ./tmp/fingerprints

# 2. Noble Construction (Commercial GC / CM)
node --experimental-strip-types scripts/netsuite-fingerprint.ts \
  --company noble-construction --name "Noble Construction" --archetype commercial_gc --out ./tmp/fingerprints

# 3. BeLit Inc. (Multi-Brand A&E + Offsite Mfg + Onsite Construction; --all-probes captures both Sections 5 & 6)
node --experimental-strip-types scripts/netsuite-fingerprint.ts \
  --company belit --name "BeLit Inc." --archetype mfg_aec_construction --all-probes --out ./tmp/fingerprints

# 4. Purcell International (Global Food Import & Wholesale Distribution)
node --experimental-strip-types scripts/netsuite-fingerprint.ts \
  --company purcell-international --name "Purcell International" --archetype food_import_distribution --out ./tmp/fingerprints
```

Verify the CLI locally with its built-in unit test suite:

```bash
node --experimental-strip-types --test scripts/__tests__/netsuite-fingerprint.test.ts
```

### Option B: Manual NetSuite REST SuiteQL Endpoint

Use a read-only integration role (Token-Based Auth or OAuth 2.0 M2M) against:

```text
POST https://<ACCOUNT_ID>.suitetalk.api.netsuite.com/services/rest/query/v1/suiteql
Headers:
  Prefer: transient
  Content-Type: application/json
Body:
  { "q": "<single SQL statement from netsuite-fingerprint-queries.sql>" }
```

### Option C: Inside NetSuite UI

If your account has a SuiteQL query runner bundle installed (or a read-only SuiteAnalytics / SuiteScript console), run Sections **1–3** for every company, then run the matching vertical probe:

- **Section 4**: Carrot Systems
- **Section 5**: Noble Construction
- **Section 6**: BeLit Inc.
- **Section 7**: Purcell International

*(Note: If a vertical probe references a feature table not enabled in that NetSuite account—for example `RevenueArrangement` or `WorkOrd`—SuiteQL returns a table/record-not-found error. Record `"enabled": false` for that capability in the JSON output.)*

---

## Step 2: Export Installed Bundles, SuiteApps, and Close Checklist

SuiteQL does not expose all installed bundle metadata or external middleware configuration. Capture these manually from the NetSuite UI:

1. **Installed Bundles & SuiteApps**: `Customization > SuiteBundler > Search & Install Bundles > List` (record bundle name, ID, and purpose — e.g., ARM, Procore, BlueCollar, Avalara, SPS Commerce, RF-SMART, Celigo).
2. **External Systems Alongside NetSuite**: List every operational system already feeding NetSuite (Stripe, Salesforce, HubSpot, Procore, 3PL WMS, EDI VAN, Payroll, Bank Feeds, Tax Engine).
3. **Month-End Close Saved Searches**: List the 5–10 saved searches the controller relies on at close (e.g., Deferred Revenue Waterfall, WIP Schedule, Open AP/AR Aging, Inventory Valuation Summary, Intercompany Reconciliation).

---

## Step 3: Review & Enrich One Fingerprint Pair per Company

Option A (the Fingerprinter CLI) automatically generates `<company>.fingerprint.json` (conforming to [`docs/migration/netsuite-fingerprint-template.json`](./netsuite-fingerprint-template.json)) and `<company>.fingerprint.md` for each instance. If running manually, copy the template and fill in the outputs. Store sanitized exports outside git if they contain sensitive IDs, or in a private ops directory:

- `carrot-systems.fingerprint.json` / `carrot-systems.fingerprint.md`
- `noble-construction.fingerprint.json` / `noble-construction.fingerprint.md`
- `belit.fingerprint.json` / `belit.fingerprint.md`
- `purcell-international.fingerprint.json` / `purcell-international.fingerprint.md`

Enrich `installedBundlesAndSuiteApps` and `externalSystemsAlongsideNetSuite` in each JSON file with the manual Step 2 exports.

---

## Step 4: Map Fingerprint Results to Mirror & Parity Scope

Use the completed JSON fingerprints to lock three decisions per company:

1. **Boundary Split (`ERP Alongside` vs `GLAPI`)**: Which systems remain operational alongside GLAPI (e.g., Procore, BIM/MES, 3PL WMS, EDI) vs. which financial subledgers GLAPI must own.
2. **Minimum Viable Subledger Parity**: Any transaction type in `monthlyTransactionFootprint` with `postsToGl: true` must have a deterministic GL posting rule and tie-out test in GLAPI before `PARALLEL_VERIFY`.
3. **First External AI Workflows**: Pick 2–3 high-value external AI agent tasks (e.g., close variance tie-out, vendor bill coding, contract review) to run immediately against the `MIRROR_READ_ONLY` deployment.
