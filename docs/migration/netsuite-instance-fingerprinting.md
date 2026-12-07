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

### Option A: Via NetSuite REST SuiteQL Endpoint

Use a read-only integration role (Token-Based Auth or OAuth 2.0 M2M) against:

```text
POST https://<ACCOUNT_ID>.suitetalk.api.netsuite.com/services/rest/query/v1/suiteql
Headers:
  Prefer: transient
  Content-Type: application/json
Body:
  { "q": "<single SQL statement from netsuite-fingerprint-queries.sql>" }
```

### Option B: Inside NetSuite UI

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

## Step 3: Populate One JSON File per Company

Copy [`docs/migration/netsuite-fingerprint-template.json`](./netsuite-fingerprint-template.json) for each instance (storing sanitized exports outside git if they contain sensitive IDs, or in a private ops directory):

- `carrot-systems.json`
- `noble-construction.json`
- `belit.json`
- `purcell-international.json`

---

## Step 4: Map Fingerprint Results to Mirror & Parity Scope

Use the completed JSON fingerprints to lock three decisions per company:

1. **Boundary Split (`ERP Alongside` vs `GLAPI`)**: Which systems remain operational alongside GLAPI (e.g., Procore, BIM/MES, 3PL WMS, EDI) vs. which financial subledgers GLAPI must own.
2. **Minimum Viable Subledger Parity**: Any transaction type in `monthlyTransactionFootprint` with `postsToGl: true` must have a deterministic GL posting rule and tie-out test in GLAPI before `PARALLEL_VERIFY`.
3. **First External AI Workflows**: Pick 2–3 high-value external AI agent tasks (e.g., close variance tie-out, vendor bill coding, contract review) to run immediately against the `MIRROR_READ_ONLY` deployment.
