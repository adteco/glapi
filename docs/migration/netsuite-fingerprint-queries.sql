-- ============================================================================
-- GLAPI NetSuite Instance Fingerprinting Query Pack (READ-ONLY SuiteQL)
-- ============================================================================
-- Purpose:
--   Collect ground-truth metadata and transaction volume from a live NetSuite
--   account without modifying any records. Run each numbered query against
--   SuiteQL (/services/rest/query/v1/suiteql or a SuiteQL query runner) using
--   a read-only integration role, and record outputs in the companion JSON
--   template: docs/migration/netsuite-fingerprint-template.json.
--
-- Notes:
--   - Some SuiteQL tables require specific NetSuite features enabled (e.g.,
--     OneWorld for Subsidiary, ARM for RevenueArrangement, Lot/Serial for
--     InventoryNumber, Manufacturing for WorkOrder/BOM). If a vertical probe
--     returns "Invalid search type" or "Record not found", that feature is
--     not enabled in that account — record `"enabled": false` in the template.
--   - Replace date literals if you want a custom 12-month or 24-month window.
-- ============================================================================


-- ============================================================================
-- SECTION 1: CORE ORG & LEDGER STRUCTURE (Run for ALL 4 companies)
-- ============================================================================

-- 1.1 Subsidiaries & OneWorld Hierarchy
SELECT
  id,
  name,
  fullname,
  parent,
  currency,
  country,
  iselimination,
  isinactive,
  fiscalcalendar
FROM Subsidiary
ORDER BY id;

-- 1.2 Currencies & Base Exchange Rates
SELECT
  id,
  name,
  symbol,
  isbasecurrency,
  exchangerate,
  isinactive
FROM Currency
ORDER BY id;

-- 1.3 Accounting Books (Multi-Book Accounting, if enabled)
SELECT
  id,
  name,
  isprimary,
  basebook,
  status
FROM AccountingBook
ORDER BY id;

-- 1.4 Accounting Periods (last 24 months + open/closed lock status)
SELECT
  id,
  periodname,
  startdate,
  enddate,
  isquarter,
  isyear,
  isadjust,
  closed,
  aplocked,
  arlocked,
  alllocked
FROM AccountingPeriod
WHERE startdate >= ADD_MONTHS(CURRENT_DATE, -24)
ORDER BY startdate;

-- 1.5 Chart of Accounts Summary (by account type and active status)
SELECT
  accttype,
  isinactive,
  COUNT(*) AS account_count
FROM Account
GROUP BY accttype, isinactive
ORDER BY accttype, isinactive;

-- 1.6 Active Segments: Departments, Classes, Locations
SELECT 'Department' AS segment_type, isinactive, COUNT(*) AS record_count
FROM Department
GROUP BY isinactive
UNION ALL
SELECT 'Classification' AS segment_type, isinactive, COUNT(*) AS record_count
FROM Classification
GROUP BY isinactive
UNION ALL
SELECT 'Location' AS segment_type, isinactive, COUNT(*) AS record_count
FROM Location
GROUP BY isinactive;


-- ============================================================================
-- SECTION 2: TRANSACTION & GL IMPACT FOOTPRINT (Last 12 Months - ALL 4)
-- ============================================================================

-- 2.1 Distinct Transaction Types & Monthly Volume (Last 12 Months)
SELECT
  t.type AS transaction_type,
  BUILTIN.DF(t.type) AS transaction_type_label,
  TO_CHAR(t.trandate, 'YYYY-MM') AS tx_month,
  COUNT(DISTINCT t.id) AS header_count,
  COUNT(tl.id) AS line_count
FROM Transaction t
LEFT JOIN TransactionLine tl ON tl.transaction = t.id
WHERE t.trandate >= ADD_MONTHS(CURRENT_DATE, -12)
GROUP BY t.type, BUILTIN.DF(t.type), TO_CHAR(t.trandate, 'YYYY-MM')
ORDER BY header_count DESC, tx_month DESC;

-- 2.2 GL Posting Volume by Transaction Type & Subsidiary (Last 12 Months)
SELECT
  t.type AS transaction_type,
  tl.subsidiary,
  BUILTIN.DF(tl.subsidiary) AS subsidiary_name,
  COUNT(DISTINCT t.id) AS posted_tx_count,
  COUNT(*) AS gl_impact_lines
FROM Transaction t
JOIN TransactionLine tl ON tl.transaction = t.id
JOIN TransactionAccountingLine tal ON tal.transaction = t.id AND tal.transactionline = tl.id
WHERE t.trandate >= ADD_MONTHS(CURRENT_DATE, -12)
  AND tal.posting = 'T'
GROUP BY t.type, tl.subsidiary, BUILTIN.DF(tl.subsidiary)
ORDER BY gl_impact_lines DESC;

-- 2.3 Entity & Item Footprint Counts
SELECT 'Customer' AS entity_type, isinactive, COUNT(*) AS total FROM Customer GROUP BY isinactive
UNION ALL
SELECT 'Vendor' AS entity_type, isinactive, COUNT(*) AS total FROM Vendor GROUP BY isinactive
UNION ALL
SELECT 'Employee' AS entity_type, isinactive, COUNT(*) AS total FROM Employee GROUP BY isinactive;

SELECT
  itemtype,
  isinactive,
  COUNT(*) AS item_count
FROM Item
GROUP BY itemtype, isinactive
ORDER BY item_count DESC;


-- ============================================================================
-- SECTION 3: CUSTOMIZATIONS & CLOSE DEPENDENCIES (ALL 4)
-- ============================================================================

-- 3.1 Custom Record Types
SELECT
  id,
  scriptid,
  name,
  isinactive,
  accesstype
FROM CustomRecordType
ORDER BY name;

-- 3.2 Active Script Deployments on Financial / Operational Records
SELECT
  sd.id,
  sd.scriptid,
  sd.recordtype,
  sd.status,
  sd.isdeployed,
  s.scripttype,
  s.name AS script_name
FROM ScriptDeployment sd
JOIN Script s ON s.id = sd.script
WHERE sd.isdeployed = 'T'
ORDER BY sd.recordtype, s.scripttype;

-- 3.3 Custom Fields Inventory (Body, Line, Entity, Item, Column)
SELECT
  fieldtype,
  recordtype,
  COUNT(*) AS custom_field_count
FROM CustomField
GROUP BY fieldtype, recordtype
ORDER BY custom_field_count DESC;

-- 3.4 Saved Searches (Public / Scheduled / Accounting)
SELECT
  id,
  title,
  recordtype,
  ispublic,
  owner
FROM SavedSearch
WHERE ispublic = 'T'
ORDER BY recordtype, title;


-- ============================================================================
-- SECTION 4: VERTICAL PROBE — CARROT SYSTEMS (SaaS & ASC 606 / ARM)
-- ============================================================================

-- 4.1 Revenue Arrangements & Elements (Advanced Revenue Management)
SELECT
  t.status,
  COUNT(DISTINCT t.id) AS arrangement_count,
  COUNT(re.id) AS revenue_element_count
FROM Transaction t
LEFT JOIN RevenueElement re ON re.revenuearrangement = t.id
WHERE t.type = 'RevArrng'
  AND t.trandate >= ADD_MONTHS(CURRENT_DATE, -12)
GROUP BY t.status;

-- 4.2 Revenue Plans (Actual vs Forecast, Recognition Method Distribution)
SELECT
  rp.revenueplantype,
  rp.status,
  BUILTIN.DF(rp.revenuerecognitionrule) AS rev_rec_rule,
  COUNT(*) AS plan_count
FROM RevenuePlan rp
GROUP BY rp.revenueplantype, rp.status, BUILTIN.DF(rp.revenuerecognitionrule)
ORDER BY plan_count DESC;

-- 4.3 Billing Schedules & Subscriptions (if SuiteBilling / Billing Schedules active)
SELECT
  bs.frequency,
  bs.scheduletype,
  COUNT(*) AS schedule_count
FROM BillingSchedule bs
GROUP BY bs.frequency, bs.scheduletype;

-- 4.4 Deferred Revenue & Unbilled Receivable Account Activity (Last 12 Months)
SELECT
  a.acctnumber,
  a.acctname,
  a.accttype,
  COUNT(*) AS posting_lines,
  SUM(COALESCE(tal.amount, 0)) AS net_amount
FROM TransactionAccountingLine tal
JOIN Account a ON a.id = tal.account
JOIN Transaction t ON t.id = tal.transaction
WHERE t.trandate >= ADD_MONTHS(CURRENT_DATE, -12)
  AND tal.posting = 'T'
  AND a.accttype IN ('DeferRevenue', 'UnbilledRec')
GROUP BY a.acctnumber, a.acctname, a.accttype
ORDER BY posting_lines DESC;


-- ============================================================================
-- SECTION 5: VERTICAL PROBE — NOBLE CONSTRUCTION (Commercial GC / CM)
-- ============================================================================

-- 5.1 Active Projects / Jobs
SELECT
  BUILTIN.DF(entitystatus) AS job_status,
  COUNT(*) AS job_count
FROM Job
GROUP BY BUILTIN.DF(entitystatus)
ORDER BY job_count DESC;

-- 5.2 Job-Tagged Purchasing, Subcontract Bills, Invoices & Time (Last 12 Months)
SELECT
  t.type AS transaction_type,
  COUNT(DISTINCT t.id) AS tx_count,
  COUNT(DISTINCT tl.entity) AS distinct_jobs_or_entities
FROM Transaction t
JOIN TransactionLine tl ON tl.transaction = t.id
WHERE t.trandate >= ADD_MONTHS(CURRENT_DATE, -12)
  AND t.type IN ('PurchOrd', 'VendBill', 'VendCred', 'CustInvc', 'SalesOrd', 'Journal')
  AND tl.entity IS NOT NULL
GROUP BY t.type
ORDER BY tx_count DESC;

-- 5.3 Time & Expense Entries Tagged to Jobs (Last 12 Months)
SELECT
  isbillable,
  COUNT(*) AS time_entry_count,
  SUM(hours) AS total_hours
FROM TimeBill
WHERE trandate >= ADD_MONTHS(CURRENT_DATE, -12)
GROUP BY isbillable;


-- ============================================================================
-- SECTION 6: VERTICAL PROBE — BELIT INC. (Design + Offsite Mfg + Construction)
-- ============================================================================

-- 6.1 Assembly / Kit Items & BOM Revisions
SELECT
  itemtype,
  COUNT(*) AS item_count
FROM Item
WHERE itemtype IN ('Assembly', 'Kit', 'Group')
GROUP BY itemtype;

SELECT
  COUNT(*) AS bom_count
FROM Bom;

-- 6.2 Work Orders & Assembly Builds (Last 12 Months)
SELECT
  t.type AS transaction_type,
  t.status,
  COUNT(*) AS tx_count
FROM Transaction t
WHERE t.trandate >= ADD_MONTHS(CURRENT_DATE, -12)
  AND t.type IN ('WorkOrd', 'Build', 'Unbuild')
GROUP BY t.type, t.status
ORDER BY t.type, tx_count DESC;

-- 6.3 Intercompany Transactions & Eliminations (Last 12 Months)
SELECT
  t.type AS transaction_type,
  t.intercoadj,
  COUNT(*) AS tx_count
FROM Transaction t
WHERE t.trandate >= ADD_MONTHS(CURRENT_DATE, -12)
  AND (t.intercoadj = 'T' OR t.type IN ('TrnfrOrd', 'IcPurchOrd', 'IcSalesOrd'))
GROUP BY t.type, t.intercoadj
ORDER BY tx_count DESC;


-- ============================================================================
-- SECTION 7: VERTICAL PROBE — PURCELL INTERNATIONAL (Food Import & Distribution)
-- ============================================================================

-- 7.1 Inventory Items by Costing Method & Lot/Serial Flags
SELECT
  itemtype,
  costingmethod,
  islotitem,
  isserialitem,
  COUNT(*) AS item_count
FROM Item
WHERE itemtype IN ('InvtPart', 'Assembly')
GROUP BY itemtype, costingmethod, islotitem, isserialitem
ORDER BY item_count DESC;

-- 7.2 Lot / Serial Numbers & Expiration Tracking
SELECT
  COUNT(*) AS total_inventory_numbers,
  SUM(CASE WHEN expirationdate IS NOT NULL THEN 1 ELSE 0 END) AS with_expiration_date
FROM InventoryNumber;

-- 7.3 Fulfillment, Receipt, Inbound Shipment & Landed Cost Activity (Last 12 Months)
SELECT
  t.type AS transaction_type,
  COUNT(DISTINCT t.id) AS tx_count,
  COUNT(tl.id) AS line_count
FROM Transaction t
LEFT JOIN TransactionLine tl ON tl.transaction = t.id
WHERE t.trandate >= ADD_MONTHS(CURRENT_DATE, -12)
  AND t.type IN ('ItemRcpt', 'ItemShip', 'InbShip', 'TrnfrOrd', 'InvAdjst', 'InvTrnfr')
GROUP BY t.type
ORDER BY tx_count DESC;

-- 7.4 Landed Cost Categories
SELECT
  id,
  name,
  allocationmethod,
  isinactive
FROM CostCategory
WHERE itemcosttype = 'LANDEDCOST'
ORDER BY name;

-- 7.5 Multi-Currency Transactions & FX Revaluations (Last 12 Months)
SELECT
  c.symbol AS currency,
  t.type AS transaction_type,
  COUNT(DISTINCT t.id) AS tx_count
FROM Transaction t
JOIN Currency c ON c.id = t.currency
WHERE t.trandate >= ADD_MONTHS(CURRENT_DATE, -12)
GROUP BY c.symbol, t.type
ORDER BY tx_count DESC;
