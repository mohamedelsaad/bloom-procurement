// =====================================================================
// Bloom — SofTech file reader (shared by upload.html and sales-upload.html)
// ---------------------------------------------------------------------
// Turns a SofTech export (HTML .htm/.html/.xls or a real .xlsx) into rows
// plus exact totals. No database code. Exposes window.SofTech.
// Zero rounding: values stay as exact text; totals use exact decimals.
// =====================================================================
(function (root) {
  "use strict";

  // ---------- 1. Exact decimal maths (zero-rounding rule) ----------
  // A number is kept as { v: BigInt of all its digits, s: digits after the point }.
  // 1185.80 -> { v: 118580n, s: 2 }. Adding and multiplying this way never rounds.
  const ZERO = { v: 0n, s: 0 };
  const pow10 = (n) => 10n ** BigInt(n);
  function dec(str) {
    let neg = false;
    if (str[0] === "-") { neg = true; str = str.slice(1); }
    let [ip, fp = ""] = str.split(".");
    if (ip === "") ip = "0";
    const v = BigInt(ip + fp);
    return { v: neg ? -v : v, s: fp.length };
  }
  function align(a, b) {
    const s = Math.max(a.s, b.s);
    return [a.v * pow10(s - a.s), b.v * pow10(s - b.s), s];
  }
  const add = (a, b) => { const [x, y, s] = align(a, b); return { v: x + y, s }; };
  const sub = (a, b) => { const [x, y, s] = align(a, b); return { v: x - y, s }; };
  const mul = (a, b) => ({ v: a.v * b.v, s: a.s + b.s });
  const abs = (a) => ({ v: a.v < 0n ? -a.v : a.v, s: a.s });
  const cmp = (a, b) => { const [x, y] = align(a, b); return x < y ? -1 : x > y ? 1 : 0; };
  function toPlain(a) {
    const neg = a.v < 0n;
    let digits = (neg ? -a.v : a.v).toString();
    if (a.s > 0) {
      digits = digits.padStart(a.s + 1, "0");
      const ip = digits.slice(0, -a.s);
      const fp = digits.slice(-a.s).replace(/0+$/, "");
      digits = fp ? ip + "." + fp : ip;
    }
    return (neg && digits !== "0" ? "-" : "") + digits;
  }
  function toGrouped(a) {
    const p = toPlain(a);
    const neg = p.startsWith("-");
    const [ip, fp] = p.replace("-", "").split(".");
    return (neg ? "-" : "") + ip.replace(/\B(?=(\d{3})+(?!\d))/g, ",") + (fp ? "." + fp : "");
  }
  const toNumber = (a) => Number(toPlain(a));

  // ---------- 2. Text helpers ----------
  const ENTITIES = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };
  function decodeEntities(s) {
    return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) => {
      if (e[0] === "#") {
        const code = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
        return Number.isFinite(code) ? String.fromCodePoint(code) : m;
      }
      const k = e.toLowerCase();
      return k in ENTITIES ? ENTITIES[k] : m;
    });
  }
  // Plain text of an HTML cell (or of a spreadsheet value)
  function cellText(x) {
    if (x === null || x === undefined) return "";
    if (typeof x === "number") return numToStr(x);
    return decodeEntities(String(x).replace(/<[^>]*>/g, " ")).replace(/\s+/g, " ").trim();
  }
  function numToStr(n) {
    let s = String(n);
    if (/e/i.test(s)) s = n.toFixed(20).replace(/\.?0+$/, "");
    return s;
  }
  // Exact numeric string from a cell ("1,185.80" -> "1185.80"), or null if not a number
  function cleanNumber(raw) {
    let s = cellText(raw)
      .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x660))   // Arabic-Indic digits
      .replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x6F0))   // Persian digits
      .replace(/٫/g, ".")                                              // Arabic decimal point
      .replace(/[,٬\s]/g, "");                                         // thousands separators
    if (/^\(.*\)$/.test(s)) s = "-" + s.slice(1, -1);                       // (123) = -123
    if (!/^[-+]?(\d+(\.\d*)?|\.\d+)$/.test(s)) return null;
    s = s.replace(/^\+/, "").replace(/\.$/, "");
    return s;
  }
  // Header text without spaces, tatweel (ـ) or alef variants, for reliable matching
  function normHeader(s) {
    return cellText(s)
      .replace(/[ـً-ٰٟ]/g, "")
      .replace(/[آأإ]/g, "ا")
      .replace(/\s+/g, "");
  }
  const FEE_RE = /online\s*delivery|instashop|delivery\s*fee|رسوم|توصيل/i;
  const DATE_RE = /\d{4}\/\d{1,2}\/\d{1,2}/g;
  const tick = () => new Promise((r) => setTimeout(r, 0));

  // ---------- 3. Recognise the report from its headers ----------
  function detectType(normalizedHeaderText) {
    const h = normalizedHeaderText;
    if (h.includes("سعرالشراء") && h.includes("المخزن") && h.includes("الكود") && h.includes("الرصيد")) return "STOCK";
    if (h.includes("سجلالحركةالتفصيلي") || (h.includes("المسددحاليا") && h.includes("رقمالمستند") && h.includes("البائع"))) return "DAILY";
    if (h.includes("متوسطتكلفةالوحدة") && h.includes("اجماليكمية") && h.includes("المورد")) return "PURCHASE";
    if (h.includes("مبلغالربح") && h.includes("المبلغ") && h.includes("كود")) return "SALES_AMOUNT";
    if (h.includes("الصنف") && h.includes("كود") && h.includes("الكمية")) return "SALES_OTHER";
    return "UNKNOWN";
  }

  function newResult(type, source, headerText) {
    const dates = (headerText.match(DATE_RE) || [])
      .map((d) => { const [y, m, dd] = d.split("/").map(Number); return { d, k: y * 10000 + m * 100 + dd }; })
      .sort((a, b) => a.k - b.k);
    return {
      type, source,
      period: dates.length ? { from: dates[0].d, to: dates[dates.length - 1].d } : null,
      allBranches: /all\s*branches/i.test(headerText),
      rows: [], items: new Set(), stores: new Set(),
      total: ZERO, total2: ZERO,
      stats: { badRows: 0, feeLines: 0, fractional: 0, missingCost: 0 },
    };
  }

  // One sales row (AMOUNT report). Values stay as exact strings.
  function addSales(res, raw) {
    const code = cellText(raw.code);
    if (!code) return;
    const amount = cleanNumber(raw.amount);
    if (amount === null) { res.stats.badRows++; return; }
    const qty = cleanNumber(raw.qty);
    const profit = cleanNumber(raw.profit);
    const item = cellText(raw.item) || code;
    const isFee = FEE_RE.test(item);
    res.rows.push({ code, item, supplier: cellText(raw.supplier), qty: qty ?? "0", amount, profit: profit ?? "0", isFee });
    res.items.add(code);
    res.total = add(res.total, dec(amount));
    if (profit !== null) res.total2 = add(res.total2, dec(profit));
    if (isFee) res.stats.feeLines++;
  }

  // One stock row. Quantity = balance (الرصيد). Values stay as exact strings.
  function addStock(res, raw) {
    const code = cellText(raw.code);
    if (!code) return;
    const balance = cleanNumber(raw.balance);
    if (balance === null) { res.stats.badRows++; return; }
    const cost = cleanNumber(raw.cost);
    const price = cleanNumber(raw.price);
    const store = cellText(raw.store) || "UNKNOWN";
    const exp = cellText(raw.expiry);
    res.rows.push({
      code, item: cellText(raw.item) || code, store, balance, cost, price,
      hasExpiry: exp !== "" && exp !== "0",
      barcode: cellText(raw.barcode), supplier: cellText(raw.supplier),
    });
    res.items.add(code);
    res.stores.add(store);
    const qty = dec(balance);
    if (cost !== null) res.total = add(res.total, mul(qty, dec(cost))); else res.stats.missingCost++;
    if (price !== null) res.total2 = add(res.total2, mul(qty, dec(price)));
    if (qty.v % pow10(qty.s) !== 0n) res.stats.fractional++;
  }

  // One purchase row. The TOTAL (الإجمالي) is authoritative and exact; the printed
  // unit cost (متوسط تكلفة الوحدة) is a ROUNDED average, so we keep total + qty exact
  // and derive the true unit cost (total/qty) downstream. Values stay as exact strings.
  function addPurchase(res, raw) {
    const code = cellText(raw.code);
    if (!code) return;
    const total = cleanNumber(raw.total);
    if (total === null) { res.stats.badRows++; return; }
    const qty = cleanNumber(raw.qty);
    const unit = cleanNumber(raw.unit);
    res.rows.push({
      code, item: cellText(raw.item) || code, supplier: cellText(raw.supplier),
      qty: qty ?? "0", total, unit: unit ?? "",
      bonus: total === "0" && qty !== null && Number(qty) > 0,   // free/bonus goods: zero cost, positive qty
    });
    res.items.add(code);
    res.total = add(res.total, dec(total));                       // reconcile on the exact total
    if (qty !== null) res.total2 = add(res.total2, dec(qty));     // total units bought
  }

  // ---------- 4. SofTech HTML export (.htm / .html / .xls saved as HTML) ----------
  // The branch a sales report covers: SofTech prints it just before the label
  // "فرع" in the report header ("All Branches" for a chain-wide report).
  function branchFromCells(cells) {
    const i = cells.findIndex((t) => ["فرع", "الفرع"].includes(normHeader(t)));
    if (i > 0) for (let j = i - 1; j >= 0; j--) if (cellText(cells[j])) return cellText(cells[j]);
    return null;
  }
  function branchFromHtmlHead(head) {
    for (const tr of head.split(/<TR\b/i)) {
      const name = branchFromCells([...tr.matchAll(/<TH\b[^>]*>([\s\S]*?)<\/TH>/gi)].map((m) => m[1]));
      if (name) return name;
    }
    return null;
  }

  async function parseHtmlText(text, onProgress) {
    const head = text.slice(0, 300000);
    const headerText = [...head.matchAll(/<TH\b[^>]*>([\s\S]*?)<\/TH>/gi)].map((m) => cellText(m[1])).join(" | ");
    const res = newResult(detectType(normHeader(headerText)), "SofTech HTML export", headerText);
    const firstRow = text.search(/visibility\s*:\s*hidden/i);
    res.branchName = branchFromHtmlHead(firstRow > 0 ? text.slice(0, firstRow) : head);
    if (res.type === "DAILY") return parseDailyRows(res, text, onProgress);
    if (res.type !== "SALES_AMOUNT" && res.type !== "STOCK" && res.type !== "PURCHASE") return res;

    const chunks = text.split(/<TR\b/i);
    chunks.shift();                                   // text before the first row
    for (let i = 0; i < chunks.length; i++) {
      if (i % 4000 === 0) { if (onProgress) onProgress(i / chunks.length); await tick(); }
      const tr = chunks[i];
      if (res.type === "SALES_AMOUNT") {
        // data rows start with a hidden serial-number cell
        if (!/visibility\s*:\s*hidden/i.test(tr)) continue;
        const c = [...tr.matchAll(/<TD\b[^>]*>([\s\S]*?)<\/TD>/gi)].map((m) => m[1]);
        if (c.length < 7) continue;
        addSales(res, { profit: c[1], amount: c[2], qty: c[3], supplier: c[4], item: c[5], code: c[6] });
      } else if (res.type === "PURCHASE") {
        // data rows start with a hidden serial cell; 8 cells:
        // [supplier, total, avg-unit-cost, (blank), qty, item, code, code2]
        if (!/visibility\s*:\s*hidden/i.test(tr)) continue;
        const c = [...tr.matchAll(/<TD\b[^>]*>([\s\S]*?)<\/TD>/gi)].map((m) => m[1]);
        if (c.length !== 8) continue;
        addPurchase(res, { supplier: c[0], total: c[1], unit: c[2], qty: c[4], item: c[5], code: c[6] });
      } else {
        // each item-in-a-store = one 14-cell row (+ a 1-cell spacer row we skip)
        const c = [...tr.matchAll(/<TD\b[^>]*>([\s\S]*?)<\/TD>/gi)].map((m) => m[1]);
        if (c.length < 14) continue;
        addStock(res, { barcode: c[0], expiry: c[1], cost: c[3], price: c[4], supplier: c[5],
                        balance: c[10], store: c[11], item: c[12], code: c[13] });
      }
    }
    if (onProgress) onProgress(1);
    return res;
  }

  // ---------- 4b. SofTech DAILY transaction log (سجل الحركة التفصيلي) ----------
  // Master-detail: an invoice header row (its date cell carries a time) then its
  // item lines. Each invoice keeps its lines; the reconciliation total is
  // Σ after-discount of SALE invoices minus RETURN invoices (nets returns).
  const TIME_RE = /\d{1,2}:\d{2}:\d{2}\s*(AM|PM|ص|م)/i;
  const FEE_DAILY_RE = /online\s*delivery|instashop|del\.?\s*zone|delivery\s*fee|رسوم|توصيل|زون/i;
  async function parseDailyRows(res, text, onProgress) {
    res.invoices = [];
    let cur = null;
    const chunks = text.split(/<TR\b/i); chunks.shift();
    for (let i = 0; i < chunks.length; i++) {
      if (i % 4000 === 0) { if (onProgress) onProgress(i / chunks.length); await tick(); }
      const c = [...chunks[i].matchAll(/<TD\b[^>]*>([\s\S]*?)<\/TD>/gi)].map((m) => cellText(m[1]));
      if (c.length < 5) continue;
      if (TIME_RE.test(c[8] || "")) {
        // invoice header: [txn_type, before, after, paid_now, cust_type, customer, invoice_no, seller, datetime]
        const after = cleanNumber(c[2]);
        if (after === null) { res.stats.badRows++; cur = null; continue; }
        const isReturn = /مرتجع|مردود|return/i.test(c[0] || "");
        cur = { txn_type: c[0] || "", is_return: isReturn, before: cleanNumber(c[1]) ?? "0", after,
          paid: cleanNumber(c[3]) ?? "0", customer_type: c[4] || "", customer: c[5] || "",
          invoice_no: c[6] || "", seller: c[7] || "", datetime: c[8] || "", lines: [] };
        res.invoices.push(cur);
        res.total = isReturn ? sub(res.total, dec(after)) : add(res.total, dec(after));
      } else if (cur && c[4] && cleanNumber(c[0]) !== null && cleanNumber(c[2]) !== null) {
        // item line: [line_total, unit_price, qty, item_name, item_code]
        cur.lines.push({ code: c[4], item: c[3] || c[4], qty: cleanNumber(c[2]) ?? "0",
          unit: cleanNumber(c[1]) ?? "", total: cleanNumber(c[0]), fee: FEE_DAILY_RE.test(c[3] || "") });
        res.items.add(c[4]);
      }
    }
    if (onProgress) onProgress(1);
    return res;
  }

  // ---------- 5. Real Excel file (.xlsx), read by SheetJS into a grid ----------
  const SHEET_COLUMNS = {
    STOCK: { key: "الكود", cols: { code: "الكود", item: "اسمالصنف", store: "المخزن", balance: "الرصيد",
             cost: "سعرالشراء", price: "سعرالبيع", expiry: "ذاتاريخصلاحية", barcode: "باركوددولي", supplier: "المورد" },
             required: ["code", "balance", "cost", "store"] },
    SALES_AMOUNT: { key: "مبلغالربح", cols: { profit: "مبلغالربح", amount: "المبلغ", qty: "الكمية",
             supplier: "الموردالرئيسي", item: "الصنف", code: "كود" },
             required: ["code", "amount"] },
    PURCHASE: { key: "متوسطتكلفةالوحدة", cols: { supplier: "المورد", total: "الاجمالي",
             unit: "متوسطتكلفةالوحدة", qty: "اجماليكمية", item: "اسمالصنف", code: "كود" },
             required: ["code", "total", "qty"] },
  };
  async function parseSheetRows(grid, onProgress) {
    const top = grid.slice(0, 40);
    const headerText = top.map((r) => r.map(cellText).join(" | ")).join(" | ");
    const res = newResult(detectType(normHeader(headerText)), "Excel workbook (.xlsx)", headerText);
    res.branchName = null;
    for (const r of top) { const b = branchFromCells(r); if (b) { res.branchName = b; break; } }
    const spec = SHEET_COLUMNS[res.type];
    if (!spec) return res;

    const hRow = top.findIndex((r) => r.some((v) => normHeader(v) === spec.key));
    const header = grid[hRow].map(normHeader);
    const idx = {};
    for (const [field, label] of Object.entries(spec.cols)) idx[field] = header.indexOf(label);
    const missing = spec.required.filter((f) => idx[f] < 0);
    if (missing.length) { res.missingColumns = missing; return res; }

    const headerLabels = new Set(Object.values(spec.cols));
    for (let r = hRow + 1; r < grid.length; r++) {
      if (r % 4000 === 0) { if (onProgress) onProgress(r / grid.length); await tick(); }
      const row = grid[r];
      const raw = {};
      for (const [field, i] of Object.entries(idx)) raw[field] = i >= 0 ? row[i] : "";
      if (headerLabels.has(normHeader(raw.code))) continue;      // repeated header on a new page
      if (res.type === "STOCK") addStock(res, raw);
      else if (res.type === "PURCHASE") addPurchase(res, raw);
      else addSales(res, raw);
    }
    if (onProgress) onProgress(1);
    return res;
  }

  // ---------- 6. Entry point: any picked file (as an ArrayBuffer) ----------
  function sniff(buf) {
    const b = new Uint8Array(buf.slice(0, 4));
    if (b[0] === 0x50 && b[1] === 0x4b) return "zip-excel";                       // .xlsx
    if (b[0] === 0xd0 && b[1] === 0xcf && b[2] === 0x11 && b[3] === 0xe0) return "old-excel"; // real .xls
    return "text";                                                                // SofTech HTML
  }
  function decodeText(buf) {
    let t = new TextDecoder("utf-8").decode(buf);
    if ((t.match(/�/g) || []).length > 20) {
      try { t = new TextDecoder("windows-1256").decode(buf); } catch (e) { /* keep utf-8 */ }
    }
    return t.replace(/^﻿/, "");
  }
  async function readBuffer(buf, opts) {
    const { XLSX = null, onProgress = null } = opts || {};
    if (sniff(buf) === "text") return parseHtmlText(decodeText(buf), onProgress);
    if (!XLSX) throw new Error("This is a real Excel file, but the SheetJS library did not load. Check your internet connection and reload the page.");
    const wb = XLSX.read(buf, { type: "array" });
    const ws = wb.Sheets[wb.SheetNames[0]];
    const grid = XLSX.utils.sheet_to_json(ws, { header: 1, raw: true, defval: "" });
    return parseSheetRows(grid, onProgress);
  }

  // ---------- 7. Rows in the exact shape the upload functions expect ----------
  // Numbers stay as text (zero rounding); the database turns them into exact numeric.
  function toUploadRows(res) {
    if (res.type === "STOCK") {
      return res.rows.map((r) => ({ code: r.code, item: r.item, store: r.store,
        balance: r.balance, cost: r.cost, price: r.price, exp: r.hasExpiry,
        supplier: r.supplier }));
    }
    if (res.type === "PURCHASE") {
      return res.rows.map((r) => ({ code: r.code, item: r.item, supplier: r.supplier,
        qty: r.qty, total: r.total, unit: r.unit, bonus: r.bonus }));
    }
    if (res.type === "DAILY") return res.invoices;   // already shaped (invoice header + its lines[])
    return res.rows.map((r) => ({ code: r.code, item: r.item, qty: r.qty,
      amount: r.amount, profit: r.profit, fee: r.isFee, supplier: r.supplier }));
  }

  root.SofTech = { readBuffer, parseHtmlText, parseSheetRows, cleanNumber, toUploadRows,
                   dec, add, sub, mul, abs, cmp, toPlain, toGrouped, toNumber, ZERO };
})(typeof window !== "undefined" ? window : globalThis);
