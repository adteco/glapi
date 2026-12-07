# AI-Native General Ledger Architecture & 4-Company NetSuite Parity Roadmap

**Status:** Active Program Architecture  
**Scope:** GLAPI Financial Core, Sidecar / Mirror → Strangler Cutover, External AI Execution Model, and Parity Sequencing for **Carrot Systems**, **Noble Construction**, **BeLit Inc.**, and **Purcell International**.

---

## 1. The Architectural Thesis: AI Outside the GL, ERP Alongside the GL

Traditional ERPs such as Oracle NetSuite force **probabilistic business operations** (warehouse scanning, shop-floor scheduling, field construction, CRM, EDI translation) and **deterministic financial truth** (double-entry general ledger, period close, GAAP revenue recognition, audit trails) into a single monolithic database.

GLAPI intentionally breaks that monolith:

1. **AI operates *outside* the General Ledger.**  
   External AI agents perform document extraction, transaction coding, contract interpretation, bank/EDI exception triage, and close variance explanation. They never mutate ledger balances directly; they submit typed, idempotent **simulations** and **staged proposals** through documented APIs and MCP tools.
2. **Operational ERPs sit *alongside* the General Ledger.**  
   Operational systems (NetSuite during Sidecar/Mirror, Procore, BIM/MES, 3PL WMS, EDI VANs, Stripe, CRM) own operational workflows. **GLAPI owns the Financial Core and Financial Subledgers** so controllers retain full penny-level drill-down, period lock integrity, and GAAP auditability without rebuilding an entire operational ERP inside the ledger.

```mermaid
flowchart LR
  subgraph Edge["External Probabilistic Edge & Operational Systems"]
    AI["External AI Agents (Close, AP Coding, Contract Review)"]
    OPS["Operational ERPs Alongside GLAPI (NetSuite Mirror, Procore, MES, 3PL WMS, EDI, Stripe)"]
  end

  subgraph Gateway["GLAPI AI-Friendly Contract Layer"]
    API["Fastify REST (/v1/*) & tRPC (/trpc)"]
    ONT["Ontology, Saved Searches & Custom Records"]
    DRY["Dry-Run Simulation & Staged Proposals"]
    MCP["MCP & OpenAPI Discovery"]
  end

  subgraph Core["Deterministic Financial Core & Subledgers"]
    GL["Double-Entry GL, Period Locks & Event Store"]
    SUB["Financial Subledgers (AR, AP, Cash, ASC 606, WIP, Cost Layers, Landed Cost, Consolidation)"]
  end

  AI -->|"Reads ontology / proposes JEs & bills"| Gateway
  OPS -->|"Emits operational & financial events"| Gateway
  Gateway -->|"Idempotent, policy-gated writes"| Core
```

### Hard Boundary: What GLAPI Owns vs. What Stays Alongside

| Layer | Owned by GLAPI (Deterministic Financial Core) | Kept Alongside GLAPI (Operational Systems) |
| :--- | :--- | :--- |
| **General Ledger** | Chart of Accounts, segments (`subsidiary`, `department`, `class`, `location`, `project`), journal entries, period locks, immutable event store & outbox | — |
| **Receivables & Revenue** | Customer master, invoices, credit memos, cash application, ASC 606 contracts/SSP/revenue plans/modifications, deferred revenue & contract assets | CRM/CPQ (Salesforce, HubSpot), payment checkout/gateways (Stripe), usage metering |
| **Payables & Spend** | Vendor master, PO/receipt/bill 3-way financial match, AP retainage & compliance holds, bill payments, ACH/NACHA batches, 1099 tracking | Procurement intake, field PO approvals, expense card feeds |
| **Projects & Construction** | Projects, cost codes, budget versions, Schedule of Values (SOV), AIA-style pay apps & retainage, WIP (CIE/BIE) & % complete | Field PM, RFIs, submittals, daily logs, drawings (e.g. Procore) |
| **Inventory & Manufacturing** | Perpetual inventory valuation & cost layers (FIFO / Weighted Avg / Lot-specific), COGS posting, Work Order financial WIP & variances, landed cost capitalization | 3PL / cold-storage WMS scanning, pick/pack/ship, shop-floor MES, BIM/CAD |
| **Multi-Entity & Tax** | Intercompany due-to/due-from, consolidation eliminations, FX rates & realized/unrealized revaluation, tax lines & exemption certificates | EDI VANs (SPS/TrueCommerce), tax rate calculation engines (Avalara/TaxJar), payroll processing (Gusto/ADP) |

---

## 2. The 4 AI-Friendly Ledger Guarantees

To deploy AI safely *outside* the ledger, GLAPI must enforce four contract-level guarantees across every financial domain:

1. **Dry-Run / Simulation API (`dryRun: true` / `/preview`)**  
   External agents must be able to preview exact GL debits/credits, period validity, tax impact, and accounting rule checks before committing a mutation (already established on `/v1/project-billing/preview`; must generalize to JEs, bills, invoices, and inventory postings).
2. **Staged Proposals + Confidence & Evidence Gates**  
   Generalize `pending_documents` (`packages/database/src/db/schema/pending-documents.ts`) into a unified proposal queue where external AI agents submit proposed bills, JEs, revenue adjustments, or bank matches with source document links, line-level rationale, and confidence scores. Deterministic approval rules auto-post low-risk items or route exceptions to controllers.
3. **Live, Queryable Read Model (Ontology + Durable Saved Searches)**  
   Agents should not stitch together 20 REST calls to answer a close question. Completing the Ontology platform epic (`glapi-5q5`):
   - Persist Saved Searches durably (`glapi-9xy`) and execute them against Postgres (`glapi-pp0`).
   - Persist Custom Field Definitions (`glapi-csj`) and Custom Records (`glapi-tue`), and enforce custom field validation on standard writes (`glapi-oqd`).
   Currently these Fastify stores are in-memory (`apps/api-fastify/src/custom-field-store.ts`, `saved-search-routes.ts`), which is the top platform priority before production mirror deployments.
4. **Universal Idempotency + Actor Lineage**  
   Enforce `Idempotency-Key` on all financial mutations (`glapi-yhi`), record immutable `event_store` entries (`packages/database/src/db/schema/event-store.ts`), preserve upstream provenance (`externalSource` + NetSuite `internalId`), and attribute every action distinctly (`createdByAgent` vs. `approvedByHuman`). Corrections always reverse and repost rather than mutating posted GL lines.

---

## 3. Sidecar / Mirror → Strangler Cutover Lifecycle

Replacing NetSuite happens in three controlled phases per tenant and per financial domain—never an unverified big-bang cutover:

| Stage | Write Authority | What Runs | Exit Gate |
| :--- | :--- | :--- | :--- |
| **1. `MIRROR_READ_ONLY`** | NetSuite owns all writes; GLAPI ingests incremental updates | SuiteQL/REST incremental sync (`Subsidiary`, `Account`, `AccountingPeriod`, segments, `Entity`, `Item`, `Transaction` + `TransactionAccountingLine`); external AI agents run read-only close analysis and variance detection | 100% Trial Balance, Income Statement, and Balance Sheet tie-out at penny level across 2+ closed periods |
| **2. `PARALLEL_VERIFY`** | NetSuite writes; GLAPI recomputes subledger logic independently | GLAPI runs native subledger engines (e.g., ASC 606 revenue plans, WIP schedules, inventory valuation) on mirrored inputs and compares subledger schedules against NetSuite | Zero unexplained subledger variance (Deferred Rev, Open AR/AP, WIP, Inventory Valuation) |
| **3. `SYSTEM_OF_RECORD`** | Cut over one subledger at a time to GLAPI; sync summary or retire NetSuite | Operational apps post directly to GLAPI `/v1/*`; NetSuite deprecated per domain until decommissioned | Controller sign-off + SOX/audit evidence bundle export |

### Shared NetSuite Mirror Spine
All four target companies share one reusable ingestion and reconciliation backbone:
- **Instance Fingerprinting Kit**: [`docs/migration/netsuite-instance-fingerprinting.md`](../migration/netsuite-instance-fingerprinting.md) + [`netsuite-fingerprint-queries.sql`](../migration/netsuite-fingerprint-queries.sql).
- **Idempotent Ingestion**: Mapped through `import_staging` (`packages/database/src/db/schema/import-staging.ts`) and `external_event_receipts` keyed by `(organizationId, sourceSystem, netsuiteInternalId)`.
- **Automated Tie-Out Engine**: Period-end comparison reports checking NetSuite vs. GLAPI balances by `(subsidiary, period, account, department, class, location, project)`.

---

## 4. Sequenced 4-Company Parity Roadmap (Grounded in Current Codebase)

Working backwards from the four real NetSuite instances, readiness and scope fall into four clear tiers:

### Tier 1 — Carrot Systems (SaaS + ASC 606)
- **Current Readiness:** **Highest (~70–80%)**
- **What Already Exists:** `subscriptions`, `subscription_items`, `subscription_versions`, `performance_obligations`, `contract_ssp_allocations`, `revenue_schedules`, `contract_modifications`, `catch_up_adjustments`, `billing_schedules`, `SubscriptionService`, and `RevenueService` (`packages/api-service/src/services/revenue-service.ts`).
- **Remaining Parity Gaps:**
  - Finish porting remaining Next.js `apps/api` routes onto `apps/api-fastify` (`glapi-085`, `glapi-c0d`) and align OpenAPI + ontology coverage for subscriptions/ASC 606.
  - Validate ARM parity against Carrot's fingerprint: prospective vs. retrospective contract modifications, multi-element SSP reallocation, unbilled AR vs. deferred revenue netting, usage/overage billing, and ASC 340-40 capitalized commissions (if used).
  - Build automated ARM-to-GLAPI Deferred Revenue Waterfall tie-out report.

### Tier 2 — Noble Construction (Commercial GC / Construction Management)
- **Current Readiness:** **High (~60–70%)**
- **What Already Exists:** `projects`, `project_cost_codes`, `project_budget_versions`, `project_schedule_of_values`, `pay_applications` (AIA G702-style with AR retainage), `project_contracts`, ASC 606 project billing/revenue on Fastify (`apps/api-fastify/src/project-accounting-routes.ts`), and `WipReportingService`.
- **Remaining Parity Gaps:**
  - **AP Subcontracts & Commitments:** Add subcontract commitment SOVs, subcontractor change orders, **AP retainage payable** on `vendor_bills` / `bill_payments`, and backcharge workflows.
  - **Subcontractor Compliance Holds:** Replace boolean lien-waiver flags with a compliance tracker (COI expiration, W-9, conditional/unconditional lien waivers) that enforces AP payment release holds.
  - **Automated Monthly WIP JEs:** Generate Cost-in-Excess-of-Billings (CIE) and Billings-in-Excess-of-Cost (BIE) period-end journal entries automatically.
  - **Document Output & Field Bridge:** Branded AIA G702/G703 PDF generation and bi-directional financial sync with field PM tools (e.g., Procore).

### Tier 3 — BeLit Inc. (Multi-Brand A&E/BIM + Offsite Manufacturing + Construction)
- **Current Readiness:** **Moderate (~40%)**
- **What Already Exists:** Construction/project stack above, `consolidation` schema (`consolidation_groups`, `elimination_rules`, `consolidation_runs`), and static `assembly_components` / `kit_components` BOM definitions (`packages/database/src/db/schema/assemblies-kits.ts`).
- **Remaining Parity Gaps:**
  - **Live Multi-Entity Consolidation Engine:** Replace the commented-out GL intercompany balance and FX translation placeholders in `packages/api-service/src/services/consolidation-engine.ts` with real GL queries and automated elimination/CTA postings.
  - **Intercompany Transaction Subledger:** Support paired Intercompany PO/SO, Intercompany Transfer Orders, arm's-length transfer pricing, and elimination of unrealized profit in inventory/WIP across BeLit's brands.
  - **Manufacturing Costing Subledger (Financial Side of MES):** Add Work Orders, Assembly Builds/Unbuilds, BOM revisions, component issue/backflush, manufacturing WIP valuation, labor/overhead absorption, and production/scrap variances — while keeping shop-floor scheduling and BIM/CAD outside GLAPI.

### Tier 4 — Purcell International (Global Food Importer & Wholesale Distributor)
- **Current Readiness:** **Lowest (~25–30%)** — benefits most from keeping 3PL WMS and EDI translation *alongside* GLAPI rather than inside it.
- **What Already Exists:** `items`, `warehouses`, `price_lists`, `vendor_items`, `purchase_orders`, `sales_orders`, and basic `lot_numbers` / `serial_numbers` tables (`packages/database/src/db/schema/inventory-tracking.ts`).
- **Remaining Parity Gaps:**
  - **Perpetual Inventory Valuation & Cost Layers:** Real-time warehouse/location/bin balances (`on_hand`, `committed`, `available`, `in_transit`) and true **FIFO / Lot-Specific / Weighted Average** cost layers driving deterministic Inventory Asset and COGS GL entries on every receipt, fulfillment, transfer, and adjustment.
  - **Landed Cost Subledger & Inbound Containers:** Track ocean/air inbound shipments (ownership/in-transit cutoff) and allocate freight, duties, tariffs, customs brokerage, and cold storage across receipt lines by weight, value, volume, or quantity.
  - **Lot-by-Location, Expiration, FEFO & Catch-Weight:** Extend `lot_numbers` with `warehouseId`/`locationId`, quarantine/QA hold status, FEFO allocation, net-weight catch-weight pricing/costing, and full forward/backward recall traceability.
  - **Operational Multi-Currency FX:** Daily/spot exchange rate table + automated feed, realized FX gain/loss on AP/AR settlement, and period-end unrealized FX revaluation.
  - **Trade Spend, Deductions, Rebates & Broker Commissions:** Off-invoice allowances, promotional billbacks, short-pay customer deduction resolution, and broker commission accruals.

---

## 5. Cross-Cutting NetSuite Replacement Prerequisites

Required across all four instances before flipping `SYSTEM_OF_RECORD`:

1. **Durable Ontology Platform (`glapi-5q5`):** Persist Saved Searches, Custom Field Definitions, and Custom Records in Postgres, execute Saved Searches live, and validate custom fields on writes.
2. **Unified Fastify API Surface (`glapi-085`, `glapi-c0d`):** Complete migration off legacy Next.js `apps/api` routes and replace mock data in `apps/web` transaction/admin pages with live tRPC/Fastify bindings.
3. **Money Movement & Tax Compliance:** NACHA/ACH payment batches, check printing/positive pay, vendor 1099 tracking & filing export, lockbox/bank-feed auto-cash-application, customer credit holds, and automated sales/use tax integration (Avalara/TaxJar + exemption certificates).
4. **Controls & Document Generation:** Enforced RBAC/SoD policy engine, multi-step approval routing on all financial documents, and PDF/email rendering for invoices, statements, POs, remittances, and AIA pay apps.
