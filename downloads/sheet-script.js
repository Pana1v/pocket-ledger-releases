/*
  Pocket ledger: the script that lives inside your Google Sheet.

  In a new Google Sheet open Extensions > Apps Script, paste this whole file, and run setup() once.
  Then Deploy > New deployment > Web app, "Execute as: Me", "Who has access: Anyone".
  The phone sends its changes to the address you get, together with the phone key (Pocket ledger menu).
  Anyone who has both can read and change this sheet, so treat the key like a password.

  The sheet is the backend. Edit any cell, sort, filter, add your own columns:
  columns are found by their heading and rows by their ID, never by position.
*/

const TABS = {
  Entries: ['Date', 'Amount', 'From', 'To', 'Note', 'Message', 'ID'],
  Accounts: ['Name', 'Kind', 'Rate %', 'Interest', 'Monthly', 'Due', 'Match', 'Balance today', 'Calculated', 'ID'],
  Categories: ['Name', 'Type', 'Budget', 'Words', 'ID'],
  Settings: ['Name', 'Value', 'ID'],
};
const DATA = Object.keys(TABS);
const LOG = ['When', 'Device', 'Tab', 'Row', 'Field', 'Was', 'Now', 'Result'];
const KINDS = ['Cash', 'Bank', 'Savings', 'Deposit', 'Investment', 'Lent', 'Loan', 'Card'];
const INTEREST = ['None', 'Simple', 'Monthly', 'Quarterly', 'Half-yearly', 'Yearly', 'Year-end', 'Market'];
const TYPES = ['Spending', 'Income', 'Other'];
const NUMBERS = ['Amount', 'Rate %', 'Monthly', 'Budget', 'Balance today', 'Calculated'];
const DATES = ['Date', 'Due'];
const WORKED_OUT = ['Balance today', 'Calculated'];
const STARTER = [
  ['Travel', 'Spending', '', 'taxi, metro, fuel, petrol, parking, cabs, uber, ola, rapido, irctc, redbus, indigo'],
  ['Food', 'Spending', '', 'cafe, coffee, restaurant, pizza, bakery, swiggy, zomato, dominos, starbucks'],
  ['Family', 'Spending', '', ''],
  ['Bills', 'Spending', '', 'power, electric, water, broadband, mobile, jio, airtel, act fibernet, bescom'],
  ['Rent', 'Spending', '', 'rent'],
  ['Groceries', 'Spending', '', 'grocer, supermarket, mart, blinkit, zepto, bigbasket, dmart, instamart'],
  ['Shopping', 'Spending', '', 'store, amazon, myntra, flipkart, ajio, nykaa'],
  ['Health', 'Spending', '', 'pharmacy, clinic, hospital, apollo, pharmeasy, 1mg'],
  ['Entertainment', 'Spending', '', 'cinema, tickets, books, netflix, spotify, hotstar, bookmyshow'],
  ['Others', 'Spending', '', ''],
  ['Salary', 'Income', '', 'salary, payroll'],
  ['Other income', 'Income', '', 'refund, cashback'],
  ['Interest', 'Other', '', ''],
  ['Market change', 'Other', '', ''],
  ['Opening balance', 'Other', '', ''],
  ['Correction', 'Other', '', ''],
].map(row => [...row, 'cat-' + row[0].toLowerCase().replace(/ /g, '-')]); // the same IDs on every phone and sheet
const SETTINGS = [['Year starts in', 'April', 'set-year'], ['Projection years', '5', 'set-years'], ['Year shown', 'Current', 'set-shown']];
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

/* ------------------------------------------------------------------ cells */

function cleanCell(field, value) {
  if (value === null || value === undefined || value === '') return '';
  if (NUMBERS.includes(field)) {
    if (typeof value === 'number') return Math.round(value * 1e4) / 1e4;
    const digits = String(value).replace(/,/g, '').match(/-?\d+(\.\d+)?/);
    return digits ? Number(digits[0]) : String(value).trim();
  }
  if (DATES.includes(field)) {
    const part = String(value).trim().match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
    return part ? [part[1], part[2].padStart(2, '0'), part[3].padStart(2, '0')].join('-') : String(value).trim();
  }
  return String(value).trim().replace(/^'(?=[=+\-@'])/, '');
}

function columnOf(headings, tab, field) {
  const at = headings.findIndex(h => String(h).trim().toLowerCase() === field.toLowerCase());
  if (at < 0) throw new Error(`The ${tab} tab has no "${field}" column. Put that heading back, then sync again.`);
  return at;
}

/* the rows of a tab in our own column order, without blank ones */
function rowsOf(tables, tab) {
  const order = TABS[tab].map(field => columnOf(tables[tab][0], tab, field));
  return tables[tab].slice(1)
    .map(row => TABS[tab].map((field, i) => cleanCell(field, row[order[i]])))
    .filter(row => row.some((cell, i) => cell !== '' && !['ID', 'Calculated'].includes(TABS[tab][i])));
}

/* a short fingerprint of everything a person can change; the order of rows does not matter */
function stampOf(tables) {
  let a = 0xdeadbeef, b = 0x41c6ce57;
  const text = DATA.map(tab => rowsOf(tables, tab)
    .map(row => JSON.stringify(row.filter((cell, i) => !WORKED_OUT.includes(TABS[tab][i])))).sort().join()).join('|');
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    a = Math.imul(a ^ c, 2654435761);
    b = Math.imul(b ^ c, 1597334677);
  }
  return (a >>> 0).toString(36) + (b >>> 0).toString(36);
}

/* -------------------------------------------------------------- the merge */

/*
  One sync, on plain arrays. `tables` is {Entries: [[headings], [row], ...], ...} and is changed in place.
  `ask` is what a phone sends: {batch, seen, today, changes: [{tab, id, op, set: {field: [was, now]}}]}.
  Every change says what the cell WAS and what it is NOW. If the cell still holds the old value it is updated.
  If someone changed it in the sheet meanwhile, the sheet's value stays and the phone is told.
*/
function mergeChanges(tables, ask, tools) {
  const done = { ids: [], cells: [], added: [], removed: [], conflicts: [], log: [] };
  const before = stampOf(tables);
  const at = {};
  DATA.forEach(tab => {
    at[tab] = {};
    TABS[tab].forEach(field => { at[tab][field] = columnOf(tables[tab][0], tab, field); });
  });
  const read = (tab, row, field) => cleanCell(field, row[at[tab][field]]);
  const write = (tab, row, field, value) => {
    if (read(tab, row, field) === value) return;
    done.cells.push({ tab, id: read(tab, row, 'ID'), field, value });
    row[at[tab][field]] = value;
  };
  const add = (tab, item) => {
    const row = tables[tab][0].map(() => '');
    TABS[tab].forEach(field => { row[at[tab][field]] = item[field] === undefined ? '' : item[field]; });
    tables[tab].push(row);
    done.added.push({ tab, id: item.ID, row });
    return row;
  };
  // a device that was away may still use the old name of an account or category
  const coming = new Set((ask.changes || []).filter(c => c.set.Name).map(c => c.set.Name[1])); // names this very request brings
  const isName = name => coming.has(name) || ['Accounts', 'Categories'].some(tab => Object.values(found[tab]).some(row => read(tab, row, 'Name') === name));
  const nowCalled = (field, value) => (['From', 'To'].includes(field) && value && tools.names && tools.names[value] && !isName(value) ? tools.names[value] : value);
  const isBlank = (tab, row) => TABS[tab].every(field => ['ID', 'Calculated'].includes(field) || read(tab, row, field) === '');

  // 1. Rows typed or copied by hand get an ID of their own.
  const found = {};
  DATA.forEach(tab => {
    found[tab] = {};
    tables[tab].forEach((row, i) => {
      if (!i || isBlank(tab, row)) return;
      const was = read(tab, row, 'ID');
      const id = was && !found[tab][was] ? was : tools.makeId();
      if (id !== was) {
        done.ids.push({ tab, at: i, was, id });
        row[at[tab].ID] = id;
      }
      found[tab][id] = row;
    });
  });

  // 2. A balance typed over the calculated one becomes an entry for the difference.
  let typed = false;
  Object.keys(found.Accounts).forEach(id => {
    const row = found.Accounts[id], get = field => read('Accounts', row, field);
    const shown = get('Balance today'), was = get('Calculated'), name = get('Name');
    if (typeof shown !== 'number' || shown === was || !name) return;
    const real = ['Loan', 'Card'].includes(get('Kind')) ? -Math.abs(shown) : shown;
    const moves = itemsOf(tables, 'Entries').filter(e => typeof e.Amount === 'number' && isDay(e.Date) && e.From !== e.To && (e.From === name || e.To === name)).sort((a, b) => (a.Date < b.Date ? -1 : 1)).map(e => ({ date: e.Date, amount: e.To === name ? e.Amount : -e.Amount, other: e.To === name ? e.From : e.To }));
    const account = { Name: name, yearBegins: settingsOf(itemsOf(tables, 'Settings')).yearBegins }; ['Kind', 'Rate %', 'Interest', 'Monthly', 'Due'].forEach(field => { account[field] = get(field); });
    const gap = Math.round((real - (moves.length ? valuesOn(account, moves, [tools.day])[0] : 0)) * 100) / 100;
    const used = tables.Entries.some((entry, i) => i && [read('Entries', entry, 'From'), read('Entries', entry, 'To')].includes(name));
    const other = !used ? 'Opening balance' : get('Interest') === 'Market' ? 'Market change' : 'Correction';
    if (gap) {
      const item = { ID: tools.makeId(), Date: tools.day, Amount: Math.abs(gap), From: gap > 0 ? other : name, To: gap > 0 ? name : other, Note: 'Balance typed in the sheet' };
      found.Entries[item.ID] = add('Entries', item);
      done.log.push(['Accounts', id, 'Balance today', was, real, 'entry added']);
    }
    write('Accounts', row, 'Balance today', real);
    write('Accounts', row, 'Calculated', real);
    typed = true;
  });

  const twice = new Set((ask.changes || []).filter(c => c.tab === 'Accounts' && c.op === 'add' && c.set.Name && !found.Accounts[c.id] && Object.values(found.Accounts).some(row => read('Accounts', row, 'Name') === c.set.Name[1])).map(c => c.set.Name[1]));
  // 3. The phone's changes. A request that is repeated because its answer got lost is not applied twice.
  const repeat = ask.batch && tools.last && tools.last.batch === ask.batch;
  if (repeat) done.conflicts = tools.last.conflicts;
  else (ask.changes || []).filter(c => !(c.tab === 'Entries' && c.op === 'add' && c.set.From && c.set.To && ((c.set.From[1] === 'Opening balance' && twice.has(c.set.To[1])) || (c.set.To[1] === 'Opening balance' && twice.has(c.set.From[1]))))).forEach(change => {
    const { tab, id, op, set } = change;
    const row = found[tab][id], fields = Object.keys(set);
    const line = (field, was, now, result) => done.log.push([tab, id, field, was, now, result]);
    if (op === 'add') {
      if (row) return;
      const item = { ID: id };
      fields.forEach(field => { item[field] = nowCalled(field, set[field][1]); });
      const same = item.Name && Object.values(found[tab]).find(x => read(tab, x, 'Name') === item.Name);
      if (same) { // two devices added the same one: keep the digits both know
        if (tab === 'Accounts' && item.Match) { const have = read(tab, same, 'Match'), all = [...new Set([have, item.Match].join(',').split(',').map(w => w.trim()).filter(Boolean))].join(', '); write(tab, same, 'Match', all); }
        line('new row', '', item.Name, 'already there'); return;
      }
      found[tab][id] = add(tab, item);
      line('new row', '', item.Name || `${item.Amount} ${item.From || '?'} > ${item.To || '?'}`, 'added');
    } else if (op === 'remove') {
      if (!row) return;
      const clash = fields.find(field => !WORKED_OUT.includes(field) && read(tab, row, field) !== set[field][0]);
      if (clash) {
        done.conflicts.push({ tab, id, op, field: clash, sheet: read(tab, row, clash), phone: '' });
        line(clash, set[clash][0], read(tab, row, clash), 'kept: edited in the sheet');
      } else {
        tables[tab].splice(tables[tab].indexOf(row), 1);
        delete found[tab][id];
        done.removed.push({ tab, id, row: [...row] });
        line('row', read(tab, row, 'Name') || read(tab, row, 'Amount'), '', 'removed');
      }
    } else if (!row) {
      done.conflicts.push({ tab, id, op: 'gone', field: fields[0], sheet: '', phone: set[fields[0]][1] });
      line(fields[0], set[fields[0]][0], set[fields[0]][1], 'not used: row deleted in the sheet');
    } else {
      fields.forEach(field => {
        const [was, sent] = set[field], now = nowCalled(field, sent), cell = read(tab, row, field);
        if (cell === now) return;
        if (cell !== was) {
          done.conflicts.push({ tab, id, op, field, sheet: cell, phone: now });
          line(field, was, now, `not used: the sheet says ${cell === '' ? 'blank' : cell}`);
          return;
        }
        write(tab, row, field, now);
        if (field === 'Name' && was && tools.names) { Object.keys(tools.names).forEach(old => { if (tools.names[old] === was) tools.names[old] = now; }); tools.names[was] = now; delete tools.names[now]; }
        line(field, was, now, 'changed');
      });
    }
  });

  // 4. Balances the phone worked out, but only if it worked from exactly this sheet.
  if (ask.today && ask.seen === before && !typed && !repeat && !done.conflicts.length) {
    Object.keys(found.Accounts).forEach(id => {
      if (typeof ask.today[id] !== 'number') return;
      write('Accounts', found.Accounts[id], 'Balance today', ask.today[id]);
      write('Accounts', found.Accounts[id], 'Calculated', ask.today[id]);
    });
  }
  done.stamp = stampOf(tables);
  done.same = !(ask.changes || []).length && done.stamp === ask.seen;
  return done;
}

/* ---------------------------------------------------- reading a bank text */

function plainNumber(text) {
  const dot = text.lastIndexOf('.'), comma = text.lastIndexOf(',');
  const last = Math.max(dot, comma), tail = text.length - last - 1;
  const decimal = last >= 0 && tail <= 2 && text.indexOf(text[last]) === last;
  const digits = text.replace(/[.,]/g, '');
  return decimal && tail ? Number(digits) / Math.pow(10, tail) : Number(digits);
}

/* what a bank message says: {amount, incoming, digits, merchant, cash, interest}, or null if no money moved */
function readMessage(message) {
  const raw = String(message).trim(), whole = raw.replace(/\s+/g, ' ');
  // what follows "Not you?" is the bank's small print, full of numbers and names that mean nothing
  const cut = whole.search(/\b(not you\b|if not (you|u|done)|not (done|initiated) by|to block\b|sms block|call \d|dial \d|for dispute|https?:\/\/|(never|do not|don.t) share|(view|see|download) (your |the )?statement|if (the |this |your )?(transaction|txn|payment) (has )?fail)/i), text = cut > 20 ? whole.slice(0, cut).trim() : whole;
  const ignored = [
    /\botp\b|one.?time (password|pin|code)|verification code/i, /\b(declined|failed|unsuccessful|not successful|could not be (processed|completed)|pending (your )?approval|debit request|collect request)\b/i,
    /\b(is|amount|payment) due\b|\bdue (on|by|date)\b|\btotal due\b|\bmin(imum)? due\b|\bstatement\b/i,
    /\b(will|to) (get|be) (debited|charged|deducted|credited|reversed)\b|\bscheduled\b|\bupcoming\b|\bon approving\b|\b(has requested|requesting)\b/i,
    /\b(is the balance|bal(ance)? in\b.*\bis\b)|\bpassbook\b|\bepfo\b/i,
    /\bapply now\b|\bshop now\b|\bplay now\b|\bt&c\b|\bcongratulations\b|\bpre-?approved\b|\bget (a |personal )?loan\b|\bup ?to (rs|inr|₹)|\bcashback on\b/i,
    /\bmandate\b.*\b(created|registered|revoked)\b|\binitiated\b|\bfastag\b/i,
    /\bi (sent|paid|gave|transferred|owe)\b|from (your |the )?fastag\b|\bunits\b.*\bnav\b|\bnav\b.*\bunits\b/i,
  ];
  // "debited towards EMI due on 5 Dec" did happen, whatever is due
  const happened = /(?:rs|inr|₹)\.?\s*[\d,.]+\s+(?:has been |have been |is |was )?(?:debited|spent|paid|credited|received|withdrawn)\b|\b(?:debited|spent|credited|received)\s+(?:by |for |with |of )?(?:rs|inr|₹)/i.test(text);
  // an advert at the end does not undo a payment that names your account
  const named = happened && /(a\/c|acct|account|card|\bac)\D{0,14}\d{3,}|[x*]{2,}\d{3,}/i.test(text);
  if (ignored.some((test, n) => !((n === 2 || n === 6) && happened) && !(n === 5 && named) && test.test(text))) return null;
  const out = text.search(/\b(debit(?!\s*card)|used your|payment of (?=.*\bsuccessful\b)|debited|spent|paid|sent|charged|purchase|withdrawn|withdrawal|withdrew|deducted|transferred|transaction)\b/i);
  const back = text.search(/\b(added to (?:your )?(?:a\/c|account)|credited|received|deposited|refund|refunded|reversed)\b/i);
  if (out < 0 && back < 0) return null;

  const currency = '(?:rs|inr|usd|eur|gbp|aed|sar|qar|sgd|myr|rm|aud|cad|nzd|hkd|php|idr|rp|thb|vnd|pkr|lkr|bdt|npr|kes|ksh|ngn|zar|ghs|egp|chf|jpy|cny|krw|brl|mxn|[$€£₹¥₦₱฿₫₩])';
  const number = '(\\d[\\d.,]*\\d|\\d)', many = '(?:\\s*(lakhs?|lacs?|crores?|cr)\\b)?';
  const money = new RegExp(`(?:^|[^a-z])${currency}\\.?\\s*${number}${many}|${number}\\s*${currency}(?![a-z])`, 'gi');
  let amount = 0, hit, unit = '';
  while (!amount && (hit = money.exec(text))) {
    const lead = text.slice(Math.max(0, hit.index - 22), hit.index + 1);
    if (!/(bal|balance|limit|lmt|avl|available|outstanding)[^a-z]*(is|of)?[^a-z]*$/i.test(lead)) unit = (hit[0].replace(/lakhs?|lacs?|crores?/i, '').match(/[a-z]{2,3}|[$€£₹¥₦₱฿₫₩]/i) || [''])[0].toUpperCase(), amount = plainNumber(hit[1] || hit[3]) * (/^l/i.test(hit[2]) ? 1e5 : /^c/i.test(hit[2]) ? 1e7 : 1);
  }
  if (!amount && (hit = text.match(/\b(?:debited|credited)\s+(?:by|for|with)\s+(\d[\d.,]*\d|\d)\b/i))) amount = plainNumber(hit[1]); // some banks leave the currency out
  if (!amount) return null;

  const incoming = /\bpaid you\b|\b(has been|is|was) reversed\b/i.test(text) || (back >= 0 && (out < 0 || back < out));
  const loan = text.match(/\bloan\s*(?:a\/c|ac|acct|account|no\.?)?\s*[x*•.]*\s?(\d{3,})\b/i), plain = loan ? text.replace(loan[0], ' ') : text;
  const account = plain.match(/(?:^|[\s(])[x*•.]+\s?-?(\d{3,})\b/i) || plain.match(/(?:a\/c|acct|account|card|ending|\bac|\bbank\s-)\D{0,14}(\d{3,})\b/i);
  const stop = '(?=\\s+(?:on|via|ref|refno|using|from|avl|available|bal|is|was|has|dated|upi|txn|with|for|at|by|to|if|not|credited|debited|received|spent|paid|charged)\\b|\\.(?:\\s|$)|\\s*[,;:()]|\\s+\\d|\\s*$)';
  const lead = incoming ? 'from|by' : 'at|to|towards|with|for';
  const names = new RegExp(`\\b(?:${lead})\\s+(?:vpa\\s+|merchant\\s+|m/s\\.?\\s+|mr\\.?\\s+|mrs\\.?\\s+|ms\\.?\\s+)?([a-z0-9][a-z0-9&.'*@/_ -]{0,39}?)${stop}`, 'gi');
  const first = (...tests) => { for (const test of tests) { const found = text.match(test); if (found) return found[1]; } return ''; };
  let merchant = loan && !incoming ? `Loan ${loan[1].slice(-4)}` : first(
    /\bvpa\s+([\w.-]+)@/i, /;\s*([^;.]{2,40}?)\s+credited\b/i, /\bupi\/p2[am]\/\d+\/([^/]{2,40}?)(?=\s*(?:\/|$))/i, /^(.{2,40}?)\s+paid you\b/i,
    /\bneft\b[^-]*-[a-z0-9]+-([^-]{2,40})-/i, /\bon \d{1,2}-[a-z]{3}-\d{2,4} on ([^.]{2,40}?)\.(?:\s|$)/i, /\btransfer from ([a-z .&'-]{2,40}?)\s+ref\b/i);
  while (!merchant && (hit = names.exec(text))) {
    if (!/^(your|you|a\/c|ac|acct|account|card|the|be|credit card|debit card|dispute|rs|inr|usd|upi|bank|you[a-z]*|hdfc bank|icici bank|axis bank|sbi|neft|imps|rtgs)\b|^\d+[:/.-]|^\d+$/i.test(hit[1])) merchant = hit[1];
  }
  if (!merchant) merchant = (raw.split('\n').map(line => line.trim()).find((line, n) => n && /^[A-Z][A-Z .&'*-]{2,30}$/.test(line) && !/\b(BANK|CARD|IST|UPI|INR)\b/.test(line)) || ''); // a name on a line of its own
  merchant = merchant.replace(/@.*$/, '').replace(/[.](payu|rzp|razorpay|billdesk|cashfree|ccavenue|rides)$/i, '').replace(/[*_]+/g, ' ').trim();
  if (/^(paytmqr|bharatpe|gpay-?\d|q\d{5,}|\d{8,})/i.test(merchant)) merchant = ''; // a shop's QR code, not a name
  if (merchant === merchant.toUpperCase() || merchant === merchant.toLowerCase()) {
    merchant = merchant.toLowerCase().replace(/(^|[\s&-])[a-z]/g, letter => letter.toUpperCase());
  }
  return {
    amount, incoming, merchant, currency: unit,
    digits: account ? account[1].slice(-4) : '',
    cash: /\batm\b|cash withdraw/i.test(text),
    balance: balanceIn(whole),
    bank: (whole.match(/\b(HDFC|ICICI|SBI|Axis|Kotak|IDFC|IndusInd|Canara|Federal|PNB|Union|Yes Bank)\b/i) || [])[0] || '',
    card: /\bcard\b/i.test(text),
    interest: /\binterest\b/i.test(text),
  };
}

/* what the bank says is left in the account; a card's limit is not a balance */
const balanceIn = text => {
  const hit = text.match(/\b(?:avl|avail|available)\.?\s*bal(?:ance)?\.?\s*(?:is\s*)?[:]?\s*(?:rs\.?|inr|₹)?\s*(-)?\s*(?:rs\.?|inr|₹)?\s*(\d[\d,]*(?:\.\d+)?)\s*(lakhs?|lacs?|crores?|cr\b)?\s*(dr\b)?/i);
  if (!hit) return null;
  const x = plainNumber(hit[2]) * (!hit[3] ? 1 : /^l/i.test(hit[3]) ? 1e5 : 1e7);
  return hit[1] || hit[4] ? -x : x;
};
const wordsIn = cell => String(cell || '').toLowerCase().split(',').map(word => word.trim()).filter(Boolean);
const holds = (text, word) => {
  const plain = word.replace(/[^a-z0-9]+/g, ' ').trim();
  return !!plain && ` ${String(text).toLowerCase().replace(/[^a-z0-9]+/g, ' ')} `.includes(` ${plain} `);
};

/* the day the message says it happened, when that is clear and not in the future; otherwise the day it came */
function dayIn(message, day) {
  const text = String(message), months = MONTHS.map(m => m.slice(0, 3).toLowerCase());
  for (const x of text.matchAll(/(?:^|[^\d./-])(\d{4}|\d{1,2})[-/ ]?([a-z]{3}|[-/.]\d{1,2}|\d{1,2}(?=-))[-/ .]?(\d{4}|\d{2})(?![\d,])/gi)) {
    if (/\b(due|by|till|until|before|valid|expir\w*)( on)?\s*$/i.test(text.slice(0, x.index + 1))) continue;
    const word = months.indexOf(x[2].toLowerCase()) + 1, middle = word || Number(x[2].replace(/\D/g, '')), iso = x[1].length === 4;
    const [y, m, d] = iso ? [x[1], middle, x[3]] : [x[3].length === 2 ? `20${x[3]}` : x[3], middle, x[1]];
    if (!word && !iso && Number(d) < 13 && m < 13 && Number(d) !== m && !/\brs\b|\binr\b|₹/i.test(text)) continue; // 03/04 could be either way round
    const read = `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
    if (isDay(read) && read <= day && read > addDays(day, -400)) return read;
  }
  return day;
}

/*
  A bank message as an entry. `accounts` and `categories` are lists of {Name, Kind, Match} and {Name, Words}.
  The side the bank does not tell us stays blank: a blank cell IS the question "what was this for?".
  It is filled in only when you have answered for this exact merchant before.
*/
function entryFromMessage(message, accounts, categories, day) {
  const said = readMessage(message);
  if (!said) return null;
  const own = said.digits && accounts.find(a => wordsIn(a.Match).some(word => /^\d{3,}$/.test(word) && (word.endsWith(said.digits) || said.digits.endsWith(word))));
  const banks = accounts.filter(a => a.Kind === 'Bank');
  const mine = own ? own.Name : said.digits ? `Account ${said.digits}` : banks.length === 1 && !accounts.some(a => a.Kind === 'Card') ? banks[0].Name : 'Unknown account';
  const merchant = said.merchant.toLowerCase();
  const cash = accounts.find(a => a.Kind === 'Cash');
  const known = said.interest ? { Name: 'Interest' } : said.cash && cash ? cash
    : merchant && [...accounts, ...categories].find(x => x !== own && wordsIn(x.Match || x.Words).includes(merchant));
  // "debited from XX1234 and credited to XX7788": the other side is one of your own accounts
  const twin = [...message.matchAll(/(?:a\/c|acct|account|ac|card)\D{0,14}(\d{3,})\b/gi)].map(x => x[1]).map(d => accounts.find(a => a !== own && wordsIn(a.Match).some(word => /^\d{3,}$/.test(word) && word.endsWith(d.slice(-4))))).find(Boolean);
  const other = own && twin ? twin.Name : known ? known.Name : '';
  return {
    Date: dayIn(message, day), Amount: said.amount,
    From: said.incoming ? other : mine, To: said.incoming ? mine : other,
    Note: own && twin && twin.Kind === 'Card' ? `${twin.Name} bill` : said.merchant, Message: String(message).trim(),
  };
}

/* ------------------------------------------------- days, and what accounts are worth */

const PER_YEAR = { Monthly: 12, Quarterly: 4, 'Half-yearly': 2, Yearly: 1 };
const BUILT_IN = ['Interest', 'Market change', 'Opening balance', 'Correction'];
const owes = account => ['Loan', 'Card'].includes(account.Kind);
const cents = value => Math.round(value * 100) / 100;

const two = n => String(n).padStart(2, '0');
const isDay = text => { // a day that exists
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) return false;
  const y = Number(text.slice(0, 4)), m = Number(text.slice(5, 7)), d = Number(text.slice(8));
  return m > 0 && m < 13 && d > 0 && (d < 29 || d <= new Date(Date.UTC(y, m, 0)).getUTCDate());
};
const partsOf = day => day.split('-').map(Number);
const dayFrom = (y, m, d) => { const t = new Date(y, m - 1, d); return `${t.getFullYear()}-${two(t.getMonth() + 1)}-${two(t.getDate())}`; };
const addDays = (day, n) => { const [y, m, d] = partsOf(day); return dayFrom(y, m, d + n); };
const addMonths = (day, n) => {
  const [y, m, d] = partsOf(day), last = new Date(y, m - 1 + n + 1, 0).getDate();
  return dayFrom(y, m + n, Math.min(d, last));
};
const daysBetween = (a, b) => { const [y, m, d] = partsOf(a), [Y, M, D] = partsOf(b); return Math.round((Date.UTC(Y, M - 1, D) - Date.UTC(y, m - 1, d)) / 864e5); };
/* 30-day months, so that a loan paid on the same date each month works out exactly as banks do it */
const day360 = day => { const [y, m, d] = partsOf(day); return y * 360 + m * 30 + Math.min(d, 30); };

/* what an account is worth on each of these days (in order), interest included */
function valuesOn(account, moves, days) {
  const rate = (Number(account['Rate %']) || 0) / 100, times = PER_YEAR[account.Interest], simple = account.Interest === 'Simple', yearEnd = account.Interest === 'Year-end';
  const sign = owes(account) ? -1 : 1;
  let base = 0, grown = 0, at = null, i = 0;
  const runTo = (day, crossing) => {
    // PF style: simple interest through the financial year, added to the balance when the year ends
    if (yearEnd && !crossing && at !== null) {
      const month = account.yearBegins || 4, year = Math.floor((at - 31) / 360) + 1;
      for (let y = year - 1; y * 360 + month * 30 + 1 <= day; y++) {
        const turn = y * 360 + month * 30 + 1;
        if (turn > at) { runTo(turn, true); base += grown; grown = 0; }
      }
    }
    if (at !== null && day > at && (base + grown) * sign > 0) {
      const years = (day - at) / 360;
      if (times) grown = (base + grown) * Math.pow(1 + rate / times, times * years) - base;
      else if (simple || yearEnd) grown += base * rate * years;
    }
    at = day;
  };
  return days.map(day => {
    while (i < moves.length && moves[i].date <= day) {
      const move = moves[i++];
      runTo(day360(move.date));
      base += move.amount;
      if (move.other === 'Interest' && (times || simple || yearEnd)) grown = 0; // the bank's own figure replaces the estimate
    }
    if (at === null) return 0;
    runTo(day360(day));
    return base + grown;
  });
}

/* the next time a monthly date comes round */
const nextOn = (due, today) => {
  const [y, m] = partsOf(today), d = partsOf(due)[2];
  const inMonth = n => { const last = new Date(y, m + n, 0).getDate(); return dayFrom(y, m + n, Math.min(d, last)); };
  return inMonth(0) >= today ? inMonth(0) : inMonth(1);
};

/* an account's moves with its monthly payments carried on until `until` */
function withPlan(account, moves, today, until) {
  const monthly = Number(account.Monthly) || 0;
  if (!monthly) return moves;
  const list = moves.slice(), day = account.Kind === 'Loan' && isDay(account.Due) ? account.Due : (moves.length ? moves[moves.length - 1].date : today);
  const first = nextOn(day, addDays(today, 1));
  for (let n = 0, date = first; date <= until && n < 720; n++, date = addMonths(first, n)) list.push({ date, amount: monthly, other: '' });
  return list;
}

/* everyday money, money put away, or debts and lending */
const groupOf = account => (['Savings', 'Deposit', 'Investment'].includes(account.Kind) ? 'invested' : ['Loan', 'Lent'].includes(account.Kind) ? 'debts' : 'everyday');

function settingsOf(rows) {
  const list = Object.values(rows || {}), value = name => String((list.find(x => x.Name === name) || {}).Value || '');
  const month = MONTHS.findIndex(m => m.toLowerCase().startsWith(value('Year starts in').toLowerCase().slice(0, 3) || '-'));
  return { yearBegins: month < 0 ? 4 : month + 1, years: Math.min(30, Math.max(1, Math.round(Number(value('Projection years'))) || 5)), shown: Number((value('Year shown').match(/\d{4}/) || [0])[0]) };
}

/* the first day of the financial year a day falls in */
const yearStart = (day, begins) => { const [y, m] = partsOf(day); return dayFrom(m >= begins ? y : y - 1, begins, 1); };

/* an account's future values. A Market account grows at the rate you typed for it, if any. Payments stop at `until`, or when a deposit matures. */
function growthOf(account, moves, today, days, until) {
  let rule = account, list = moves.filter(m => m.date <= today);
  if (account.Interest === 'Market') {
    list = [{ date: today, amount: valuesOn(account, moves, [today])[0], other: '' }];
    rule = { ...account, Interest: 'Yearly' };
  }
  const stop = account.Kind === 'Deposit' && isDay(account.Due) && account.Due < until ? account.Due : until;
  const start = moves.length ? moves[moves.length - 1].date : today;
  return valuesOn(rule, withPlan(account, [...list, { date: start < today ? start : today, amount: 0, other: '' }].sort((a, b) => a.date < b.date ? -1 : 1), today, stop), days);
}


/* ------------------------------------------------- the year, as tabs you can read */

const YEAR_DATA = 'Year data';
const letters = n => (n > 26 ? letters(Math.floor((n - 1) / 26)) : '') + String.fromCharCode(65 + (n - 1) % 26);
const itemsOf = (tables, tab) => rowsOf(tables, tab).map(row => { const item = {}; TABS[tab].forEach((field, i) => { item[field] = row[i]; }); return item; });

/*
  Twelve month tabs, Overview and Dashboard, as formulas over the Entries tab. Nothing is typed there twice.
  Interest cannot be worked out by a short formula, so its month-end figures sit on the hidden "Year data" tab.
  Gives {sign, data, tabs: [{name, cells, money, percent, dates}]}; `sign` changes when the tabs must be laid out again.
*/
function yearTabs(tables, today) {
  const label = name => (/^[=+\-@']/.test(name) ? "'" + name : name); // a name must never run as a formula
  const accounts = itemsOf(tables, 'Accounts').filter(a => a.Name), categories = itemsOf(tables, 'Categories').filter(c => c.Name && !BUILT_IN.includes(c.Name));
  const settings = settingsOf(itemsOf(tables, 'Settings'));
  const first = settings.shown ? dayFrom(settings.shown, settings.yearBegins, 1) : yearStart(today, settings.yearBegins);
  const names = test => accounts.filter(test).map(a => a.Name), group = name => names(a => groupOf(a) === name);
  const invested = accounts.filter(a => groupOf(a) === 'invested').map(a => ({ ...a, yearBegins: settings.yearBegins }));
  const lists = {
    Spending: categories.filter(c => c.Type !== 'Income' && c.Type !== 'Other').map(c => c.Name), Income: categories.filter(c => c.Type === 'Income').map(c => c.Name),
    Everyday: group('everyday'), Invested: group('invested'), Debts: group('debts'), Accounts: names(() => true), 'Built in': ['Opening balance', 'Interest', 'Market change', 'Correction'],
    Known: [...new Set([...accounts, ...categories].map(x => x.Name).concat(BUILT_IN))],
  };
  const list = {};
  Object.keys(lists).forEach((name, i) => { if (!lists[name].length) lists[name] = ['(none)']; list[name] = `'${YEAR_DATA}'!$${letters(i + 1)}$2:$${letters(i + 1)}$${lists[name].length + 1}`; });

  // month-end values, interest included
  const entries = itemsOf(tables, 'Entries').filter(e => typeof e.Amount === 'number' && isDay(e.Date) && e.From !== e.To).sort((a, b) => (a.Date < b.Date ? -1 : 1));
  const months = Array.from({ length: 12 }, (_, n) => ({ from: addMonths(first, n), to: addDays(addMonths(first, n + 1), -1) }));
  const ends = [addDays(first, -1), ...months.map(m => m.to)], yearEnd = ends[12];
  const worth = invested.map(a => {
    const moves = entries.filter(e => e.From === a.Name || e.To === a.Name).map(e => ({ date: e.Date, amount: e.To === a.Name ? e.Amount : -e.Amount, other: e.To === a.Name ? e.From : e.To }));
    const past = valuesOn(a, moves, ends.map(day => (day < today ? day : today)));
    return [...ends.map((day, i) => (i && months[i - 1].from > today ? '' : cents(past[i]))), cents(yearEnd > today ? growthOf(a, moves, today, [yearEnd], yearEnd)[0] : past[12])];
  });
  const rates = invested.map(a => { const r = (Number(a['Rate %']) || 0) / 100, times = PER_YEAR[a.Interest]; return a.Interest === 'None' || !a.Interest ? 0 : times ? Math.pow(1 + r / times, times) - 1 : r; });
  const at = Object.keys(lists).length + 2, tall = Math.max(17, ...Object.values(lists).map(l => l.length + 1));
  const data = Array.from({ length: tall }, (_, i) => [
    ...Object.keys(lists).map(name => (i ? label(lists[name][i - 1] || '') : name)), '',
    i === 0 ? 'Month end' : i <= 13 ? ends[i - 1] : i === 14 ? 'Expected at year end' : '',
    ...invested.map((a, k) => (i === 0 ? label(a.Name) : i <= 14 ? worth[k][i - 1] : '')),
  ]);
  const wide = Math.max(1, invested.length), valueRow = row => `'${YEAR_DATA}'!$${letters(at + 1)}$${row}:$${letters(at + wide)}$${row}`;

  // pieces of formula
  const col = field => { const c = letters(columnOf(tables.Entries[0], 'Entries', field) + 1); return `Entries!$${c}:$${c}`; };
  const date = day => { const [y, m, d] = partsOf(day); return `DATE(${y},${m},${d})`; };
  const between = m => `${col('Date')},">="&${date(m.from)},${col('Date')},"<="&${date(m.to)}`, until = day => `${col('Date')},"<="&${date(day)}`;
  const sum = (when, from, to) => `SUMPRODUCT(SUMIFS(${col('Amount')},${when}${from ? `,${col('From')},${from}` : ''}${to ? `,${col('To')},${from ? `TRANSPOSE(${to})` : to}` : ''}))`;
  const part = {
    earned: w => sum(w, list.Income, list.Accounts),
    spent: w => `${sum(w, '', list.Spending)}-${sum(w, list.Spending, '')}+${sum(w, list.Accounts, '')}-${sum(w, list.Accounts, list.Known)}`,
    moved: (w, group) => `${sum(w, '', group)}-${sum(w, group, '')}-${sum(w, list['Built in'], group)}+${sum(w, group, list['Built in'])}`,
    everyday: day => `${sum(until(day), '', list.Everyday)}-${sum(until(day), list.Everyday, '')}`,
  };
  const rounded = f => `=ROUND(${f},2)`, name = m => MONTHS[partsOf(m.from)[1] - 1], tabs = [], span = `${partsOf(first)[0]}${settings.yearBegins > 1 ? `-${String(partsOf(yearEnd)[0]).slice(2)}` : ''}`;

  // Overview
  const o = 6, total = letters(o + wide), growth = letters(o + wide + 1), ever = letters(o + wide + 2), all = letters(o + wide + 3), rate = letters(o + wide + 4), lastAcc = letters(o + wide - 1);
  const only = [2, 3, 4].map(r => `'${YEAR_DATA}'!$${letters(7)}$${r + 1}`), oneAccount = (w, cell) => `${sum(w, '', cell)}-${sum(w, cell, '')}-${only.map(b => `${sum(w, b, cell)}+${sum(w, cell, b)}`).join('-')}`;
  const blank = (m, f) => (m.from > today ? '' : f);
  tabs.push({ name: 'Overview', money: [4, 2, 14, o + wide + 2], percent: [4, o + wide + 4, 14, 1], cells: [
    [`Year ${span}`], [],
    ['Month', 'Income', 'Expenditure', 'Investments', 'Net savings', ...(invested.length ? invested.map(a => label(a.Name)) : ['(none)']), 'Total invested', 'Interest and growth', 'Growth so far', 'Worth with growth', 'Savings rate'],
    ['Brought forward', '', '', '', '', ...Array.from({ length: wide }, (_, k) => rounded(oneAccount(until(ends[0]), `${letters(o + k)}$3`))), `=SUM(F4:${lastAcc}4)`, '', `=${all}4-${total}4`, `=SUM(${valueRow(2)})`, ''],
    ...months.map((m, i) => { const r = i + 5; return [name(m), blank(m, rounded(part.earned(between(m)))), blank(m, rounded(part.spent(between(m)))), blank(m, rounded(part.moved(between(m), list.Invested))), blank(m, `=B${r}-C${r}-D${r}`),
      ...Array.from({ length: wide }, (_, k) => blank(m, rounded(oneAccount(until(m.to), `${letters(o + k)}$3`)))), blank(m, `=SUM(F${r}:${lastAcc}${r})`), blank(m, `=${ever}${r}-${ever}${r - 1}`), blank(m, `=${all}${r}-${total}${r}`), blank(m, `=SUM(${valueRow(i + 3)})`), blank(m, `=IF(B${r}>0,(B${r}-C${r})/B${r},0)`)]; }),
    (() => { const last = months.filter(m => m.from <= today).length + 4, here = c => `=${c}${last}`; return ['Total', '=SUM(B5:B16)', '=SUM(C5:C16)', '=SUM(D5:D16)', '=SUM(E5:E16)', ...Array.from({ length: wide }, (_, k) => here(letters(o + k))), here(total), `=SUM(${growth}5:${growth}16)`, here(ever), here(all), '=IF(B17>0,(B17-C17)/B17,0)']; })(),
  ] });

  // Dashboard
  const year = { from: first, to: yearEnd }, cats = [...lists.Spending, 'Not sorted'], rowsDown = Math.max(cats.length + 1, settings.years + 2), D = [];
  for (let i = 0; i < rowsDown; i++) {
    const r = i + 11, left = i < cats.length - 1 ? [label(cats[i]), rounded(`${sum(between(year), '', `$A${r}`)}-${sum(between(year), `$A${r}`, '')}`)]
      : i === cats.length - 1 ? ['Not sorted', rounded(`${sum(between(year), list.Accounts, '')}-${sum(between(year), list.Accounts, list.Known)}`)] : i === cats.length ? ['Total', `=SUM(B11:B${r - 1})`] : ['', ''];
    const right = i > settings.years + 1 ? [] : i === 0 ? ['Yearly rate', ...(invested.length ? rates : [0]), ''] : [i - 1 ? `Year ${i - 1}` : 'Year end', ...Array.from({ length: wide }, (_, k) => { const c = letters(5 + k); return i === 1 ? `='${YEAR_DATA}'!${letters(at + 1 + k)}15` : `=${c}${r - 1}*(1+${c}$11)`; }), `=SUM(E${r}:${letters(4 + wide)}${r})`];
    D.push([...left, '', ...right]);
  }
  tabs.push({ name: 'Dashboard', money: [4, 1, 1, 5 + wide], percent: [7, 1, 1, 1], more: [{ money: [7, 4, 1, 7] }, { money: [11, 2, rowsDown, 1] }, { money: [12, 5, rowsDown, wide + 1] }, { percent: [11, 5, 1, wide] }], cells: [
    [`Dashboard ${span}`], [], ['Total income', '', '', 'Total expenditure', '', '', 'Net saved (cash)'], ['=Overview!B17', '', '', '=Overview!C17', '', '', '=Overview!E17'], [],
    ['Savings rate', '', '', 'Total invested', '', '', 'Expected at year end', '', '', 'Worth with growth'], [`=Overview!${rate}17`, '', '', `=Overview!${total}17`, '', '', `=SUM(${valueRow(15)})`, '', '', `=Overview!${all}17`], [],
    ['Spending by category', '', '', 'Savings and investments, if you add nothing more'], ['Category', 'Amount', '', 'When', ...(invested.length ? invested.map(a => label(a.Name)) : ['(none)']), 'Total'], ...D,
  ] });

  // the months
  const known = f => `ISNUMBER(MATCH(${f},0))`, F = col('From'), T = col('To'), A = col('Amount'), N = col('Note');
  months.forEach((m, i) => {
    const w = between(m), inside = `(${col('Date')}>=${date(m.from)})*(${col('Date')}<=${date(m.to)})`;
    const came = `${inside}*${known(`${T},${list.Accounts}`)}*${known(`${F},${list.Income}`)}`;
    const went = `${inside}*((${known(`${T},${list.Spending}`)}+${known(`${F},${list.Spending}`)}+${known(`${F},${list.Accounts}`)}*ISNA(MATCH(${T},${list.Known},0)))>0)`;
    const show = (what, test) => `=IFERROR(FILTER(${what},${test}),"")`;
    const types = invested.length ? invested : [{ Name: '(none)' }];
    tabs.push({ name: name(m), money: [4, 1, 1, 8], more: [{ money: [7, 2, 994, 1] }, { money: [7, 5, 994, 1] }, { money: [7, 9, 994, 1] }, { dates: [8, 10, 993, 1] }], cells: [
      [`${name(m)} ${partsOf(m.from)[0]}`], [],
      ['Balance carried over', 'Earned', 'Invested', 'Spent', 'Loans and lending', 'Other', 'Remaining', 'Accumulated investments'],
      [rounded(part.everyday(addDays(m.from, -1))), rounded(part.earned(w)), rounded(part.moved(w, list.Invested)), rounded(part.spent(w)), rounded(part.moved(w, list.Debts)), '=ROUND(G4-(A4+B4-C4-D4-E4),2)', rounded(part.everyday(m.to)), m.from > today ? '' : `=Overview!${total}${i + 5}`], [],
      ['Income source', 'Amount', '', 'Investment type', 'Amount', '', 'Expense item', 'Category', 'Amount', 'Date'],
      ['Total', '=SUM(B8:B1000)', '', 'Total', '=SUM(E8:E1000)', '', 'Total', '', '=SUM(I8:I1000)', ''],
      ...types.map((a, k) => [k ? '' : show(`IF(${N}="",${F},${N})`, came), k ? '' : show(A, came), '', label(a.Name), rounded(part.moved(w, `$D${k + 8}`)), '',
        k ? '' : show(`IF(${N}="",${T},${N})`, went), k ? '' : show(`IF(${T}="","Not sorted",IF(${known(`${F},${list.Spending}`)},${F},${T}))`, went), k ? '' : show(`IF(${known(`${F},${list.Spending}`)},-1,1)*${A}`, went), k ? '' : show(col('Date'), went)]),
    ] });
  });
  const sign = stampOfPlain(JSON.stringify([lists, first, today.slice(0, 7), settings.years, rates, tables.Entries[0]]));
  return { sign, data, tabs, first };
}

const stampOfPlain = text => { let a = 5381; for (let i = 0; i < text.length; i++) a = (Math.imul(a, 33) ^ text.charCodeAt(i)) >>> 0; return 'y' + a.toString(36); };

/* your earlier workbook: month tabs with three lists side by side. Gives the accounts, categories and entries in it, or null */
function readOldMonths(sheets, today, yearBegins) {
  const heading = (rows, text) => { for (let r = 0; r < Math.min(rows.length, 15); r++) { const c = rows[r].findIndex(x => String(x).trim().toLowerCase() === text); if (c >= 0) return [r, c]; } return null; };
  const found = MONTHS.map((name, i) => ({ month: i + 1, rows: sheets[name] })).filter(m => m.rows && heading(m.rows, 'income source') && heading(m.rows, 'investment type') && heading(m.rows, 'expense item'));
  if (!found.length) return null;
  const order = m => (m.month - yearBegins + 12) % 12, amount = x => (typeof x === 'number' ? x : 0);
  const take = (rows, text, wide) => { const [r, c] = heading(rows, text), list = []; for (let i = r + 1; i < rows.length && String(rows[i][c]).trim().toLowerCase() !== 'total'; i++) { const row = rows[i].slice(c, c + wide); if (amount(row[wide - 1])) list.push(row); } return list; };
  const read = found.sort((a, b) => order(a) - order(b)).map(m => ({ ...m, income: take(m.rows, 'income source', 2), invested: take(m.rows, 'investment type', 2), spent: take(m.rows, 'expense item', 3) }));
  // numbers in a month that has not come yet mean the workbook is about last year
  let first = yearStart(today, yearBegins);
  const used = read.filter(m => m.income.length || m.invested.length || m.spent.length);
  if (used.some(m => addMonths(first, order(m)) > today)) first = addMonths(first, -12);
  const text = x => String(x === undefined || x === null ? '' : x).trim(), rates = {}, parameters = sheets.Parameters || [];
  const at = heading(parameters, 'annual rate');
  if (at) parameters.slice(at[0] + 1).some(row => { if (!text(row[0])) return true; const x = amount(row[at[1]]); rates[text(row[0]).toLowerCase()] = Math.round((Math.abs(x) < 1 ? x * 100 : x) * 1e4) / 1e4; return false; });
  const kindOf = type => {
    const rate = rates[type.toLowerCase()] || (rates[type.toLowerCase()] === 0 ? 0 : /\brd\b/i.test(type) ? rates['investment c (rd)'] : rates.other) || '';
    const [Kind, Interest] = /\b(e?pf|ppf|vpf|provident)\b/i.test(type) ? ['Deposit', 'Year-end'] : /\b(rd|fd|recurring|deposit)\b/i.test(type) ? ['Deposit', 'Quarterly'] : /\b(cash|savings?)\b/i.test(type) ? ['Savings', 'Yearly'] : ['Investment', rate ? 'Yearly' : 'Market'];
    return { Name: /^cash$/i.test(type) ? 'Cash savings' : type, Kind, Interest: rate || Interest === 'Market' ? Interest : 'None', 'Rate %': rate };
  };
  const main = 'Everyday account', accounts = new Map([[main, { Name: main, Kind: 'Bank', Interest: 'None' }]]), categories = new Map(), entries = [];
  const invest = type => { const a = kindOf(text(type) || 'Other'); if (!accounts.has(a.Name)) accounts.set(a.Name, a); return a.Name; };
  const put = (Date, x, From, To, Note) => entries.push(x > 0 ? { Date, Amount: x, From, To, Note } : { Date, Amount: -x, From: To, To: From, Note });
  const start = heading(read[0].rows, 'balance carried over'), carried = start && amount((read[0].rows[start[0] + 1] || [])[start[1]]);
  if (carried && used.length) put(addDays(addMonths(first, order(read[0])), -1), carried, 'Opening balance', main, 'Balance carried over');
  read.forEach(m => {
    const day = addMonths(first, order(m));
    m.income.forEach(([source, x]) => { const to = /salary|payroll|wage/i.test(text(source)) ? 'Salary' : 'Other income'; categories.set(to, 'Income'); put(day, x, to, main, text(source)); });
    m.invested.forEach(([type, x]) => put(day, x, main, invest(type), ''));
    m.spent.forEach(([item, category, x]) => { if (text(category)) categories.set(text(category), 'Spending'); put(day, x, main, text(category), text(item)); });
  });
  const listed = heading(parameters, 'expense categories');
  if (listed) parameters.slice(listed[0] + 1).forEach(row => { if (text(row[listed[1]])) categories.set(text(row[listed[1]]), 'Spending'); });
  const types = heading(parameters, 'investment types');
  if (types) parameters.slice(types[0] + 1).some(row => { if (!text(row[types[1]])) return true; invest(row[types[1]]); return false; });
  return { accounts: [...accounts.values()], categories: [...categories].map(([Name, Type]) => ({ Name, Type })), entries, tabs: found.map(m => MONTHS[m.month - 1]) };
}

/* --------------------------------------------- everything below is Google */

/* The page behind the code in "Connect the phone". The code in its address works for ten minutes. */
function doGet(e) {
  const code = e && e.parameter && e.parameter.pair, store = PropertiesService.getScriptProperties();
  const [now, until] = (store.getProperty('pair') || '').split('|');
  if (!code || !now || code !== now || Date.now() > Number(until)) return ContentService.createTextOutput(code ? 'This code is too old. Choose Connect the phone in the sheet again.' : 'Pocket ledger is running. The phone app talks to this address.');
  store.setProperty('pair', ''); // one scan, one device
  const line = `${addressOf()}#${store.getProperty('phoneKey')}`;
  return HtmlService.createHtmlOutput(`<meta name="viewport" content="width=device-width"><style>body{font:18px system-ui;text-align:center;padding:40px 20px;background:#ffe3dc;color:#1a1817}a,button{display:block;width:100%;box-sizing:border-box;padding:18px;margin:14px 0;border-radius:30px;font:600 18px system-ui;border:2px solid #1a1817;background:none;color:#1a1817;text-decoration:none}a{background:#1a1817;color:#fff}input{position:absolute;opacity:0}</style>
<h2>Pocket ledger</h2><a target="_top" href="intent://connect?line=${encodeURIComponent(line)}#Intent;scheme=pocketledger;package=app.pocketledger;end">Open the app</a>
<input id="l" readonly value="${line}"><button onclick="l.select();document.execCommand('copy');this.textContent='Copied. Paste it in the app.'">Copy the line instead</button>`).setTitle('Pocket ledger');
}
/* Google tells a menu only the address of its test copy (/dev), which has another ID than the deployed one, so the
   real address is pasted once from Deploy, Manage deployments and kept here. */
const WEB_APP = /^https:\/\/script\.google\.com\/\S+\/exec$/;
const addressOf = () => PropertiesService.getScriptProperties().getProperty('address') || '';

/* {key, device, batch, seen, today, changes} from the app, or {key, message} from a phone automation */
function doPost(e) {
  const lock = LockService.getScriptLock();
  try {
    const ask = JSON.parse(e.postData.contents);
    const store = PropertiesService.getScriptProperties();
    if (!ask.key || ask.key !== store.getProperty('phoneKey')) throw new Error('That phone key is not right.');
    lock.waitLock(20000);
    return reply(ask.shape ? shapeSheet(ask.shape, store, ask.device || 'assistant') : serve(ask, store));
  } catch (problem) {
    return reply({ error: String(problem.message || problem) });
  } finally {
    lock.releaseLock();
  }
}

/* ------------------------------------------- the sheet's own shape */

/*
  For an assistant working on the sheet itself. `shape` is one of
    {look: true, tab, first, limit}            every tab with its headings, or the rows of one
    {steps: [{do, tab, column, ...}]}          add, rename or remove columns of your own, add a tab
    {cells: [{tab, id | row, column, was, now}]}   fill in columns of your own, or cells of tabs of your own
  The columns the apps need keep their headings, and the tabs the script fills in are left alone.
  Everything is checked before anything is written.
*/
function shapeSheet(shape, store, device) {
  const book = SpreadsheetApp.openById(store.getProperty('sheetId')), zone = book.getSpreadsheetTimeZone();
  const plain = cell => (cell instanceof Date ? Utilities.formatDate(cell, zone, 'yyyy-MM-dd') : cell), same = (a, b) => String(a).trim().toLowerCase() === String(b).trim().toLowerCase();
  const safe = value => (typeof value === 'string' && /^[=+\-@']/.test(value) ? "'" + value : value);
  const filledIn = [...MONTHS, 'Overview', 'Dashboard', 'Lists', 'Log', YEAR_DATA];
  const tabOf = name => { const sheet = book.getSheets().find(x => same(x.getName(), name)); if (!sheet) throw new Error(`There is no "${name}" tab.`); return sheet; };
  const headingsOf = sheet => (sheet.getLastColumn() ? sheet.getRange(1, 1, 1, sheet.getLastColumn()).getValues()[0].map(x => String(plain(x)).trim()) : []);
  const mayWrite = sheet => { if (filledIn.includes(sheet.getName())) throw new Error(`The script fills in the "${sheet.getName()}" tab, so changes there would be lost.`); return sheet; };
  const needed = (sheet, column) => (TABS[sheet.getName()] || []).some(field => same(field, column));
  const find = (heads, column, sheet) => { const at = heads.findIndex(h => same(h, column)); if (at < 0) throw new Error(`"${sheet.getName()}" has no "${column}" column. It has: ${heads.join(', ')}`); return at; };

  if (shape.look) {
    if (!shape.tab) return { tabs: book.getSheets().map(sheet => ({ name: sheet.getName(), rows: Math.max(0, sheet.getLastRow() - 1), headings: headingsOf(sheet), kept_by: TABS[sheet.getName()] ? 'the apps' : filledIn.includes(sheet.getName()) ? 'the script' : 'you' })) };
    const sheet = tabOf(shape.tab), first = Math.max(1, Math.floor(shape.first) || 1), count = Math.min(Math.max(1, Math.floor(shape.limit) || 50), 2000, sheet.getLastRow() - first + 1);
    return { tab: sheet.getName(), last_row: sheet.getLastRow(), first_row: first, rows: count > 0 ? sheet.getRange(first, 1, count, Math.max(1, sheet.getLastColumn())).getValues().map(row => row.map(plain)) : [] };
  }

  const jobs = [], log = [], said = [], plan = {}; // plan: the headings as they will be after the steps so far
  const headsOf = sheet => plan[sheet.getName()] || (plan[sheet.getName()] = headingsOf(sheet));
  const fresh = (sheet, heads, name) => { const text = String(name || '').trim(); if (!text || text.length > 60) throw new Error('A column needs a name of up to 60 letters.'); if (heads.some(h => same(h, text))) throw new Error(`"${sheet.getName()}" already has a "${text}" column.`); return text; };
  (shape.steps || []).forEach(step => {
    if (step.do === 'add_tab') {
      const name = String(step.tab || '').trim(), heads = (step.columns || []).map(x => String(x).trim());
      if (!name || book.getSheets().some(x => same(x.getName(), name)) || plan[name] || filledIn.some(x => same(x, name))) throw new Error(`The tab name "${name}" is empty or taken.`);
      if (!heads.length || heads.some(h => !h) || new Set(heads.map(h => h.toLowerCase())).size !== heads.length) throw new Error('A new tab needs headings, each one different.');
      jobs.push(() => { const sheet = book.insertSheet(name); sheet.getRange(1, 1, 1, heads.length).setValues([heads.map(safe)]).setFontWeight('bold'); sheet.setFrozenRows(1); });
      log.push([name, '', 'tab', '', heads.join(', '), 'added']); said.push(`Tab "${name}" with ${heads.join(', ')}`);
      return;
    }
    const sheet = mayWrite(tabOf(step.tab)), tab = sheet.getName(), heads = headsOf(sheet);
    if (step.do === 'add_column') {
      const name = fresh(sheet, heads, step.column), at = heads.push(name), look = { number: '#,##0.00', date: 'yyyy-mm-dd' }[step.type];
      jobs.push(() => { widen(sheet, at); sheet.getRange(1, at).setValue(safe(name)); sheet.getRange(1, at).setFontWeight('bold'); if (look) sheet.getRange(2, at, sheet.getMaxRows() - 1, 1).setNumberFormat(look); });
      log.push([tab, '', name, '', '', 'column added']); said.push(`New column "${name}" in ${tab}`);
    } else if (step.do === 'rename_column' || step.do === 'remove_column') {
      const at = find(heads, step.column, sheet), old = heads[at];
      if (needed(sheet, old)) throw new Error(`The apps need the "${old}" column in ${tab}, so it cannot be renamed or removed. Add a column of your own instead.`);
      if (step.do === 'rename_column') {
        const name = fresh(sheet, heads.filter((_, i) => i !== at), step.new_name); heads[at] = name;
        jobs.push(() => sheet.getRange(1, at + 1).setValue(safe(name)));
        log.push([tab, '', old, old, name, 'column renamed']); said.push(`"${old}" in ${tab} becomes "${name}"`);
      } else {
        const column = headingsOf(sheet).findIndex(h => same(h, old)), used = column < 0 || sheet.getLastRow() < 2 ? 0 : sheet.getRange(2, column + 1, sheet.getLastRow() - 1, 1).getValues().filter(row => row[0] !== '').length;
        heads.splice(at, 1);
        const copy = `Backup ${tab} ${Utilities.formatDate(new Date(), zone, 'yyyy-MM-dd')} ${makeId().slice(0, 4)}`;
        jobs.push(() => { if (used) { const kept = sheet.copyTo(book); kept.setName(copy); kept.hideSheet(); } sheet.deleteColumn(at + 1); });
        log.push([tab, '', old, `${used} filled cells`, '', 'column removed']); said.push(`Remove "${old}" from ${tab}${used ? `, with ${used} filled cells. A copy of the tab is kept first, hidden, as "${copy}"` : ', which is empty'}`);
      }
    } else throw new Error(`Unknown step "${step.do}".`);
  });

  const seen = {}, undo = [];
  (shape.cells || []).forEach(cell => {
    const sheet = mayWrite(tabOf(cell.tab)), tab = sheet.getName(), data = seen[tab] || (seen[tab] = sheet.getDataRange().getValues()), heads = data[0].map(x => String(plain(x)).trim()), at = find(heads, cell.column, sheet);
    if (needed(sheet, heads[at])) throw new Error(`"${heads[at]}" in ${tab} is one of the apps' own columns: change it as an entry, account or category.`);
    const row = cell.id ? data.findIndex((line, i) => i && String(line[find(heads, 'ID', sheet)]).trim() === cell.id) : Math.floor(cell.row) - 1;
    if (!(row >= 1) || row > data.length) throw new Error(cell.id ? `${tab} has no row with the ID ${cell.id}.` : 'Rows are counted from 2, under the headings, up to the first empty one.');
    const was = plain((data[row] || [])[at] === undefined ? '' : (data[row] || [])[at]), now = cell.now === null || cell.now === undefined ? '' : cell.now;
    if (!['string', 'number', 'boolean'].includes(typeof now)) throw new Error('A cell holds text, a number or true/false.');
    if (cell.was !== undefined && String(cell.was) !== String(was)) throw new Error(`"${heads[at]}" in ${tab}, row ${row + 1}, was changed meanwhile: it now says "${was}".`);
    if (!data[row]) data[row] = heads.map(() => '');
    data[row][at] = now;
    undo.push({ tab, ...(cell.id ? { id: cell.id } : { row: row + 1 }), column: heads[at], was: now, now: was });
    jobs.push(() => makeRoom(sheet, row + 1).getRange(row + 1, at + 1).setValue(safe(now)));
    log.push([tab, cell.id || row + 1, heads[at], was, now, 'changed']);
  });
  if (!jobs.length) throw new Error('Nothing to change.');
  if (shape.dry) return { would: said, cells: undo.map(x => ({ tab: x.tab, id: x.id, row: x.row, column: x.column, was: x.now, now: x.was })) };
  jobs.forEach(job => job());
  const book2 = book.getSheetByName('Log');
  if (book2) makeRoom(book2, book2.getLastRow() + log.length).getRange(book2.getLastRow() + 1, 1, log.length, LOG.length).setValues(log.map(line => [new Date(), device, ...line].map(safe)));
  SpreadsheetApp.flush();
  return { done: said, undo };
}

function reply(answer) {
  return ContentService.createTextOutput(JSON.stringify(answer)).setMimeType(ContentService.MimeType.JSON);
}

function readBook(book) {
  const zone = book.getSpreadsheetTimeZone(), tables = {};
  DATA.forEach(tab => {
    const sheet = book.getSheetByName(tab);
    if (!sheet) throw new Error(`There is no "${tab}" tab. Run setup() again to put it back.`);
    tables[tab] = sheet.getDataRange().getValues()
      .map(row => row.map(cell => cell instanceof Date ? Utilities.formatDate(cell, zone, 'yyyy-MM-dd') : cell));
  });
  return { tables, day: Utilities.formatDate(new Date(), zone, 'yyyy-MM-dd') };
}

function serve(ask, store) {
  // A web app has no "active" spreadsheet, so setup() saved this one's ID.
  const book = SpreadsheetApp.openById(store.getProperty('sheetId'));
  const { tables, day } = readBook(book);

  let entry = null, seenNow = () => {};
  if (ask.message) {
    // Phone automations sometimes send the same text twice within seconds.
    const cache = CacheService.getScriptCache(), mark = 'm' + stampOfText(ask.message);
    if (cache.get(mark)) return { ignored: 'This message arrived a moment ago.' };
    seenNow = () => cache.put(mark, '1', /\d{9,}/.test(ask.message) ? 600 : 15); // a reference number marks one payment; without one, only an instant repeat
    const list = tab => rowsOf(tables, tab).map(row => { const item = {}; TABS[tab].forEach((field, i) => { item[field] = row[i]; }); return item; });
    entry = entryFromMessage(ask.message, list('Accounts'), list('Categories'), day);
    if (!entry) return { ignored: 'No money moved in this message.' };
    const set = {};
    Object.keys(entry).forEach(field => { set[field] = ['', entry[field]]; });
    ask.changes = [{ tab: 'Entries', id: makeId(), op: 'add', set }];
  }

  const memory = 'last ' + (ask.device || 'message'), names = JSON.parse(store.getProperty('names') || '{}'), called = JSON.stringify(names);
  const done = mergeChanges(tables, ask, { makeId, day, names, last: JSON.parse(store.getProperty(memory) || 'null') });
  // your own columns are kept aside when a row goes, and put back if it returns
  const own = (tab, row) => { const out = {}; tables[tab][0].forEach((h, i) => { if (!TABS[tab].some(f => f.toLowerCase() === String(h).trim().toLowerCase()) && row[i] !== '' && row[i] !== undefined) out[h] = row[i] instanceof Date ? row[i].toISOString() : row[i]; }); return out; };
  done.removed.forEach(x => { const extra = JSON.stringify(own(x.tab, x.row)); if (extra !== '{}' && extra.length < 8000) store.setProperty('gone-' + x.id, extra); });
  done.added.forEach(x => { const extra = store.getProperty('gone-' + x.id); if (extra) { const kept = JSON.parse(extra); tables[x.tab][0].forEach((h, i) => { if (kept[h] !== undefined) x.row[i] = kept[h]; }); store.setProperty('gone-' + x.id, ''); } });
  writeBack(book, tables, done, ask.device || 'message');
  seenNow();
  const newly = JSON.stringify(names);
  if (newly !== called && newly.length < 9000) store.setProperty('names', newly);
  if (ask.batch) {
    const text = JSON.stringify({ batch: ask.batch, conflicts: done.conflicts });
    if (text.length < 9000) store.setProperty(memory, text);
  }
  if (done.log.length || done.ids.length || done.cells.length) keepYear(book, tables, day);
  if (entry) return { filed: entry };
  if (done.same) return { same: true, stamp: done.stamp };
  const rows = {};
  DATA.forEach(tab => { rows[tab] = rowsOf(tables, tab); });
  return { stamp: done.stamp, rows, conflicts: done.conflicts };
}

/* the same changes on the real sheet: rows are looked up by ID at the last moment, in case you sorted it just now */
function writeBack(book, tables, done, device) {
  const safe = value => (typeof value !== 'string' ? value : (/^[=+\-@']/.test(value) ? "'" + value : value).slice(0, 49000)); // never a formula, never longer than a cell can hold
  const moved = () => { throw new Error('The sheet was changed while syncing. Nothing was written; try again.'); };
  const jobs = [];
  DATA.forEach(tab => {
    const mine = list => list.filter(x => x.tab === tab), added = mine(done.added);
    if (![done.ids, done.cells, added, done.removed].some(list => mine(list).length)) return;
    const sheet = book.getSheetByName(tab), headings = tables[tab][0];
    const now = sheet.getRange(1, 1, 1, sheet.getLastColumn()).getValues()[0];
    if (now.join('|') !== headings.join('|')) moved();
    const idAt = columnOf(headings, tab, 'ID') + 1;
    const ids = sheet.getRange(1, idAt, sheet.getLastRow(), 1).getValues().map(row => String(row[0]).trim());
    mine(done.ids).forEach(x => {
      if ((ids[x.at] || '') !== x.was) moved();
      ids[x.at] = x.id;
      jobs.push(() => sheet.getRange(x.at + 1, idAt).setValue(x.id));
    });
    mine(done.cells).filter(x => !added.some(y => y.id === x.id)).forEach(x => {
      const at = ids.indexOf(x.id);
      if (at < 1) moved();
      jobs.push(() => sheet.getRange(at + 1, columnOf(headings, tab, x.field) + 1).setValue(safe(x.value)));
    });
    if (added.length) {
      jobs.push(() => makeRoom(sheet, sheet.getLastRow() + added.length).getRange(sheet.getLastRow() + 1, 1, added.length, headings.length).setValues(added.map(x => x.row.map(safe))));
    }
    mine(done.removed).map(x => ids.indexOf(x.id)).filter(at => at > 0).sort((a, b) => b - a)
      .forEach(at => jobs.push(() => sheet.deleteRow(at + 1)));
  });
  jobs.forEach(job => job());
  const log = book.getSheetByName('Log');
  if (log && done.log.length) {
    const now = new Date();
    makeRoom(log, log.getLastRow() + done.log.length).getRange(log.getLastRow() + 1, 1, done.log.length, LOG.length)
      .setValues(done.log.map(line => [now, device, ...line].map(safe)));
  }
  SpreadsheetApp.flush();
}

/* brings the month tabs, Overview and Dashboard up to date; they are laid out again only when the accounts, categories or year changed */
function keepYear(book, tables, day, again) {
  try {
    const year = yearTabs(tables, day), wide = Math.max(...year.data.map(row => row.length));
    let data = book.getSheetByName(YEAR_DATA);
    const spot = Math.max(1, year.data[0].indexOf('Month end')), old = data && !again ? String(data.getRange(1, spot).getValue()) : '';
    year.data[0][spot - 1] = year.sign;
    if (!data) { data = book.insertSheet(YEAR_DATA); data.hideSheet(); }
    data.clearContents();
    widen(data, wide);
    makeRoom(data, year.data.length).getRange(1, 1, year.data.length, wide).setValues(year.data);
    if (old !== year.sign) year.tabs.forEach(tab => layOut(book, tab));
  } catch (problem) {
    PropertiesService.getScriptProperties().setProperty('yearProblem', String(problem.message || problem));
  }
}

/* a tab has a fixed number of rows, 1,000 at first: writing below the last one is an error */
const makeRoom = (sheet, rows) => { if (sheet.getMaxRows() < rows) sheet.insertRowsAfter(sheet.getMaxRows(), rows - sheet.getMaxRows() + 500); return sheet; };
const widen = (sheet, wide) => { if (sheet.getMaxColumns() < wide) sheet.insertColumnsAfter(sheet.getMaxColumns(), wide - sheet.getMaxColumns()); };

/* a tab that was here before the app is moved aside with everything in it, never written over */
const OURS = 'Filled in from the Entries tab';
function setAside(book, sheet) {
  const name = sheet.getName();
  let to = `Old ${name}`;
  for (let n = 2; book.getSheetByName(to); n++) to = `Old ${name} ${n}`;
  sheet.setName(to);
}
function layOut(book, { name, cells, money, percent, more }) {
  const there = book.getSheetByName(name);
  if (there && there.getLastRow() && !there.getProtections(SpreadsheetApp.ProtectionType.SHEET).some(x => x.getDescription() === OURS)) setAside(book, there);
  const sheet = book.getSheetByName(name) || book.insertSheet(name), wide = Math.max(...cells.map(row => row.length));
  sheet.clear();
  widen(sheet, wide);
  const format = (box, look) => { if (box) sheet.getRange(...box).setNumberFormat(look); };
  [{ money, percent }, ...(more || [])].forEach(x => { format(x.money, '#,##0.00'); format(x.percent, '0.0%'); format(x.dates, 'd mmm'); });
  sheet.getRange(1, 1, cells.length, wide).setValues(cells.map(row => [...row, ...Array(wide - row.length).fill('')]));
  sheet.getRange(1, 1).setFontSize(16).setFontWeight('bold');
  const bold = cells.map((row, i) => (row.length > 1 && cells[i + 1] && typeof row[0] === 'string' && row[0] && !row[0].startsWith('=') && row.slice(1).some(c => typeof c === 'string' && c && !c.startsWith('=')) && row.every(c => typeof c !== 'string' || !c.startsWith('=')) ? i + 1 : 0)).filter(Boolean);
  bold.forEach(at => sheet.getRange(at, 1, 1, wide).setFontWeight('bold').setBackground('#f7ebe5'));
  cells.forEach((row, i) => { if (row[0] === 'Total') sheet.getRange(i + 1, 1, 1, wide).setFontWeight('bold'); });
  sheet.setColumnWidths(1, wide, 125);
  if (!sheet.getProtections(SpreadsheetApp.ProtectionType.SHEET).length) sheet.protect().setDescription(OURS).setWarningOnly(true);
}

/* runs by itself when you type in the sheet */
function onEdit(e) {
  const book = SpreadsheetApp.getActive();
  if (!e || !DATA.includes(e.range.getSheet().getName()) || !book.getSheetByName(YEAR_DATA)) return;
  const { tables, day } = readBook(book);
  // an amount typed without a date happened today
  if (e.range.getSheet().getName() === 'Entries') {
    const head = tables.Entries[0], when = columnOf(head, 'Entries', 'Date'), much = columnOf(head, 'Entries', 'Amount');
    for (let r = e.range.getRow(); r < e.range.getRow() + e.range.getNumRows(); r++) {
      const row = tables.Entries[r - 1];
      if (r > 1 && row && row[when] === '' && typeof row[much] === 'number') { e.range.getSheet().getRange(r, when + 1).setValue(day); row[when] = day; }
    }
  }
  keepYear(book, tables, day);
}

/* month tabs from your earlier workbook become entries, once; the old tabs are kept under another name */
function importOldMonths(book, day) {
  if (book.getSheetByName(YEAR_DATA)) return 0;
  const sheets = {};
  [...MONTHS, 'Parameters'].forEach(name => { const sheet = book.getSheetByName(name); if (sheet) sheets[name] = sheet.getDataRange().getValues(); });
  // the workbook's own settings: how far to project, and the month the year starts in
  const said = {};
  (sheets.Parameters || []).forEach(row => row.forEach((cell, i) => {
    const label = String(cell).trim().toLowerCase(), next = row[i + 1];
    if (label.startsWith('projection horizon') && Number(next) >= 1) said['Projection years'] = String(Math.min(30, Math.round(Number(next))));
    if (label.startsWith('financial year starts')) { const month = MONTHS.find(m => m.toLowerCase().slice(0, 3) === String(next).trim().toLowerCase().slice(0, 3)); if (month) said['Year starts in'] = month; }
  }));
  const settings = settingsOf(itemsOf(readBook(book).tables, 'Settings')), old = readOldMonths(sheets, day, said['Year starts in'] ? MONTHS.indexOf(said['Year starts in']) + 1 : settings.yearBegins);
  if (!old) return 0;
  const list = book.getSheetByName('Settings');
  list.getDataRange().getValues().forEach((row, i) => { if (said[row[0]]) list.getRange(i + 1, 2).setValue(said[row[0]]); });
  const add = (tab, items) => {
    const { tables } = readBook(book), known = itemsOf(tables, tab).map(x => x.Name), fresh = items.filter(x => tab === 'Entries' || !known.includes(x.Name));
    if (fresh.length) makeRoom(book.getSheetByName(tab), tables[tab].length + fresh.length).getRange(tables[tab].length + 1, 1, fresh.length, TABS[tab].length).setValues(fresh.map(x => TABS[tab].map(field => (field === 'ID' ? makeId() : x[field] === undefined ? '' : typeof x[field] === 'string' && /^[=+@'-]/.test(x[field]) ? "'" + x[field] : x[field]))));
  };
  add('Accounts', old.accounts); add('Categories', old.categories); add('Entries', old.entries);
  [...old.tabs, 'Overview', 'Dashboard', 'Parameters'].forEach(name => { const sheet = book.getSheetByName(name); if (sheet) sheet.setName(`Old ${name}`); });
  return old.entries.length;
}

function makeId() {
  return Utilities.getUuid().replace(/-/g, '').slice(0, 10);
}

function stampOfText(text) {
  return Utilities.base64Encode(Utilities.computeDigest(Utilities.DigestAlgorithm.MD5, String(text).trim(), Utilities.Charset.UTF_8));
}

function onOpen() {
  SpreadsheetApp.getUi().createMenu('Pocket ledger')
    .addItem('Set up this sheet', 'setup')
    .addItem('Connect the phone', 'showKey')
    .addItem('Refresh the year tabs', 'refreshYear')
    .addItem('Disconnect every device', 'resetKey')
    .addToUi();
}

/* shows a code for the phone's camera */
/* a lost phone: change the key, so nothing connected before can read or write */
function resetKey() {
  const ui = SpreadsheetApp.getUi(), store = PropertiesService.getScriptProperties();
  if (ui.alert('Disconnect every device?', 'Phones, computers and AI assistants lose access to this sheet until you connect them again. Your rows stay.', ui.ButtonSet.OK_CANCEL) !== ui.Button.OK) return;
  store.setProperty('phoneKey', (Utilities.getUuid() + Utilities.getUuid()).replace(/-/g, ''));
  store.setProperty('pair', '');
  ui.alert('Done', 'Now choose "Connect the phone" to connect the ones you still have.', ui.ButtonSet.OK);
}
function showKey() {
  const ui = SpreadsheetApp.getUi(), store = PropertiesService.getScriptProperties(), old = addressOf();
  if (!store.getProperty('phoneKey')) { ui.alert('Connect the phone', 'Run "Set up this sheet" first.', ui.ButtonSet.OK); return; }
  const asked = ui.prompt('Connect the phone', old ? `Leave this empty to use the same address as before (it ends in ${old.slice(-14)}), or paste a new Web app URL.` : 'Paste your Web app URL. It is in Extensions, Apps Script, Deploy, Manage deployments, and ends in /exec.', ui.ButtonSet.OK_CANCEL);
  if (asked.getSelectedButton() !== ui.Button.OK) return;
  const address = asked.getResponseText().trim().split(/[?#]/)[0] || old;
  if (!WEB_APP.test(address)) { ui.alert('That is not a Web app URL', 'It starts with https://script.google.com/ and ends in /exec. Copy it from Deploy, Manage deployments.', ui.ButtonSet.OK); return; }
  store.setProperty('address', address);
  const code = Utilities.getUuid().replace(/-/g, '');
  store.setProperty('pair', `${code}|${Date.now() + 6e5}`);
  ui.showModalDialog(HtmlService.createHtmlOutput(connectPage(`${address}?pair=${code}`, `${address}#${store.getProperty('phoneKey')}`)).setWidth(360).setHeight(430), 'Scan with your phone');
}
/* the code is drawn on your PC; nothing is sent anywhere */
function qrSvg(text) { const q = qrcode(0, 'M'); q.addData(text); q.make(); return q.createSvgTag(5, 4); }
const connectPage = (link, line) => `<style>body{font:15px system-ui;text-align:center}#q{display:grid;place-items:center;margin:10px 0 14px}button{padding:10px 18px;border-radius:20px;border:1px solid #333;background:none;font:inherit}</style>
${qrSvg(link)}<p>Works for ten minutes. Show it to nobody else.</p><textarea id="l" style="position:absolute;opacity:0">${line}</textarea><button onclick="l.select();document.execCommand('copy');this.textContent='Copied'">Copy the line instead</button>
`;

function refreshYear() {
  const book = SpreadsheetApp.getActive(), { tables, day } = readBook(book);
  keepYear(book, tables, day, true);
}

/* safe to run again: it only adds what is missing */
function setup() {
  const book = SpreadsheetApp.getActive();
  if (!book) throw new Error('This script is not attached to a sheet. Open your sheet, choose Extensions, Apps Script, and paste it there.');
  const store = PropertiesService.getScriptProperties();
  store.setProperty('sheetId', book.getId());
  if (!store.getProperty('phoneKey')) store.setProperty('phoneKey', (Utilities.getUuid() + Utilities.getUuid()).replace(/-/g, ''));

  const open = (tab, headings) => {
    const there = book.getSheetByName(tab);
    if (there && there.getLastRow()) { // someone's own tab that happens to share the name
      const top = there.getRange(1, 1, 1, Math.max(1, there.getLastColumn())).getValues()[0].map(x => String(x).trim().toLowerCase());
      if (!headings.slice(0, 2).every(h => top.includes(h.toLowerCase()))) setAside(book, there);
    }
    const sheet = book.getSheetByName(tab) || book.insertSheet(tab);
    if (!sheet.getLastRow()) {
      sheet.getRange(1, 1, 1, headings.length).setValues([headings]).setFontWeight('bold');
      headings.forEach((heading, i) => sheet.getRange(2, i + 1, sheet.getMaxRows() - 1, 1)
        .setNumberFormat(DATES.includes(heading) ? 'yyyy-mm-dd' : NUMBERS.includes(heading) ? '#,##0.00' : heading === 'When' ? 'yyyy-mm-dd hh:mm' : '@'));
      sheet.setFrozenRows(1);
      ['ID', 'Calculated'].filter(field => headings.includes(field)).forEach(field => sheet.hideColumns(headings.indexOf(field) + 1));
    }
    return sheet;
  };
  const entries = open('Entries', TABS.Entries);
  const accounts = open('Accounts', TABS.Accounts);
  const categories = open('Categories', TABS.Categories);
  const settings = open('Settings', TABS.Settings);
  if (settings.getLastRow() < 2) settings.getRange(2, 1, SETTINGS.length, 3).setValues(SETTINGS);
  open('Log', LOG);
  if (categories.getLastRow() < 2) {
    categories.getRange(2, 1, STARTER.length, TABS.Categories.length).setValues(STARTER);
  }

  importOldMonths(book, readBook(book).day);

  // Dropdowns. From and To accept any account or category, listed on a hidden tab.
  const mine = book.getSheetByName('Lists');
  if (mine && mine.getLastRow() && !String(mine.getRange(1, 1).getFormula()).includes('Accounts!A2:A')) setAside(book, mine);
  const lists = book.getSheetByName('Lists') || book.insertSheet('Lists');
  lists.getRange(1, 1).setFormula('=FILTER({Accounts!A2:A;Categories!A2:A},{Accounts!A2:A;Categories!A2:A}<>"")');
  lists.hideSheet();
  const names = SpreadsheetApp.newDataValidation().requireValueInRange(lists.getRange('A:A'), true).setAllowInvalid(true).build();
  const oneOf = list => SpreadsheetApp.newDataValidation().requireValueInList(list, true).setAllowInvalid(true).build();
  const column = (sheet, tab, field) => sheet.getRange(2, TABS[tab].indexOf(field) + 1, sheet.getMaxRows() - 1, 1);
  column(entries, 'Entries', 'From').setDataValidation(names);
  column(entries, 'Entries', 'To').setDataValidation(names);
  column(accounts, 'Accounts', 'Kind').setDataValidation(oneOf(KINDS));
  column(accounts, 'Accounts', 'Interest').setDataValidation(oneOf(INTEREST));
  column(categories, 'Categories', 'Type').setDataValidation(oneOf(TYPES));
  const oneSetting = settings.getRange(2, 2);
  oneSetting.setDataValidation(oneOf(MONTHS));
  const now = readBook(book);
  keepYear(book, now.tables, now.day, true);
}

/* QR Code generator, Copyright (c) 2009 Kazuhiko Arase, MIT licence (qrcode-generator 1.4.4, minified) */
var qrcode=function(){var t=function(t,r){var e=t,n=g[r],o=null,i=0,a=null,u=[],f={},c=function(t,r){o=function(t){for(var r=new Array(t),e=0;e<t;e+=1){r[e]=new Array(t);for(var n=0;n<t;n+=1)r[e][n]=null}return r}(i=4*e+17),l(0,0),l(i-7,0),l(0,i-7),s(),h(),d(t,r),e>=7&&v(t),null==a&&(a=p(e,n,u)),w(a,r)},l=function(t,r){for(var e=-1;e<=7;e+=1)if(!(t+e<=-1||i<=t+e))for(var n=-1;n<=7;n+=1)r+n<=-1||i<=r+n||(o[t+e][r+n]=0<=e&&e<=6&&(0==n||6==n)||0<=n&&n<=6&&(0==e||6==e)||2<=e&&e<=4&&2<=n&&n<=4)},h=function(){for(var t=8;t<i-8;t+=1)null==o[t][6]&&(o[t][6]=t%2==0);for(var r=8;r<i-8;r+=1)null==o[6][r]&&(o[6][r]=r%2==0)},s=function(){for(var t=B.getPatternPosition(e),r=0;r<t.length;r+=1)for(var n=0;n<t.length;n+=1){var i=t[r],a=t[n];if(null==o[i][a])for(var u=-2;u<=2;u+=1)for(var f=-2;f<=2;f+=1)o[i+u][a+f]=-2==u||2==u||-2==f||2==f||0==u&&0==f}},v=function(t){for(var r=B.getBCHTypeNumber(e),n=0;n<18;n+=1){var a=!t&&1==(r>>n&1);o[Math.floor(n/3)][n%3+i-8-3]=a}for(n=0;n<18;n+=1){a=!t&&1==(r>>n&1);o[n%3+i-8-3][Math.floor(n/3)]=a}},d=function(t,r){for(var e=n<<3|r,a=B.getBCHTypeInfo(e),u=0;u<15;u+=1){var f=!t&&1==(a>>u&1);u<6?o[u][8]=f:u<8?o[u+1][8]=f:o[i-15+u][8]=f}for(u=0;u<15;u+=1){f=!t&&1==(a>>u&1);u<8?o[8][i-u-1]=f:u<9?o[8][15-u-1+1]=f:o[8][15-u-1]=f}o[i-8][8]=!t},w=function(t,r){for(var e=-1,n=i-1,a=7,u=0,f=B.getMaskFunction(r),c=i-1;c>0;c-=2)for(6==c&&(c-=1);;){for(var g=0;g<2;g+=1)if(null==o[n][c-g]){var l=!1;u<t.length&&(l=1==(t[u]>>>a&1)),f(n,c-g)&&(l=!l),o[n][c-g]=l,-1==(a-=1)&&(u+=1,a=7)}if((n+=e)<0||i<=n){n-=e,e=-e;break}}},p=function(t,r,e){for(var n=A.getRSBlocks(t,r),o=b(),i=0;i<e.length;i+=1){var a=e[i];o.put(a.getMode(),4),o.put(a.getLength(),B.getLengthInBits(a.getMode(),t)),a.write(o)}var u=0;for(i=0;i<n.length;i+=1)u+=n[i].dataCount;if(o.getLengthInBits()>8*u)throw"code length overflow. ("+o.getLengthInBits()+">"+8*u+")";for(o.getLengthInBits()+4<=8*u&&o.put(0,4);o.getLengthInBits()%8!=0;)o.putBit(!1);for(;!(o.getLengthInBits()>=8*u||(o.put(236,8),o.getLengthInBits()>=8*u));)o.put(17,8);return function(t,r){for(var e=0,n=0,o=0,i=new Array(r.length),a=new Array(r.length),u=0;u<r.length;u+=1){var f=r[u].dataCount,c=r[u].totalCount-f;n=Math.max(n,f),o=Math.max(o,c),i[u]=new Array(f);for(var g=0;g<i[u].length;g+=1)i[u][g]=255&t.getBuffer()[g+e];e+=f;var l=B.getErrorCorrectPolynomial(c),h=k(i[u],l.getLength()-1).mod(l);for(a[u]=new Array(l.getLength()-1),g=0;g<a[u].length;g+=1){var s=g+h.getLength()-a[u].length;a[u][g]=s>=0?h.getAt(s):0}}var v=0;for(g=0;g<r.length;g+=1)v+=r[g].totalCount;var d=new Array(v),w=0;for(g=0;g<n;g+=1)for(u=0;u<r.length;u+=1)g<i[u].length&&(d[w]=i[u][g],w+=1);for(g=0;g<o;g+=1)for(u=0;u<r.length;u+=1)g<a[u].length&&(d[w]=a[u][g],w+=1);return d}(o,n)};f.addData=function(t,r){var e=null;switch(r=r||"Byte"){case"Numeric":e=M(t);break;case"Alphanumeric":e=x(t);break;case"Byte":e=m(t);break;case"Kanji":e=L(t);break;default:throw"mode:"+r}u.push(e),a=null},f.isDark=function(t,r){if(t<0||i<=t||r<0||i<=r)throw t+","+r;return o[t][r]},f.getModuleCount=function(){return i},f.make=function(){if(e<1){for(var t=1;t<40;t++){for(var r=A.getRSBlocks(t,n),o=b(),i=0;i<u.length;i++){var a=u[i];o.put(a.getMode(),4),o.put(a.getLength(),B.getLengthInBits(a.getMode(),t)),a.write(o)}var g=0;for(i=0;i<r.length;i++)g+=r[i].dataCount;if(o.getLengthInBits()<=8*g)break}e=t}c(!1,function(){for(var t=0,r=0,e=0;e<8;e+=1){c(!0,e);var n=B.getLostPoint(f);(0==e||t>n)&&(t=n,r=e)}return r}())},f.createTableTag=function(t,r){t=t||2;var e="";e+='<table style="',e+=" border-width: 0px; border-style: none;",e+=" border-collapse: collapse;",e+=" padding: 0px; margin: "+(r=void 0===r?4*t:r)+"px;",e+='">',e+="<tbody>";for(var n=0;n<f.getModuleCount();n+=1){e+="<tr>";for(var o=0;o<f.getModuleCount();o+=1)e+='<td style="',e+=" border-width: 0px; border-style: none;",e+=" border-collapse: collapse;",e+=" padding: 0px; margin: 0px;",e+=" width: "+t+"px;",e+=" height: "+t+"px;",e+=" background-color: ",e+=f.isDark(n,o)?"#000000":"#ffffff",e+=";",e+='"/>';e+="</tr>"}return e+="</tbody>",e+="</table>"},f.createSvgTag=function(t,r,e,n){var o={};"object"==typeof arguments[0]&&(t=(o=arguments[0]).cellSize,r=o.margin,e=o.alt,n=o.title),t=t||2,r=void 0===r?4*t:r,(e="string"==typeof e?{text:e}:e||{}).text=e.text||null,e.id=e.text?e.id||"qrcode-description":null,(n="string"==typeof n?{text:n}:n||{}).text=n.text||null,n.id=n.text?n.id||"qrcode-title":null;var i,a,u,c,g=f.getModuleCount()*t+2*r,l="";for(c="l"+t+",0 0,"+t+" -"+t+",0 0,-"+t+"z ",l+='<svg version="1.1" xmlns="http://www.w3.org/2000/svg"',l+=o.scalable?"":' width="'+g+'px" height="'+g+'px"',l+=' viewBox="0 0 '+g+" "+g+'" ',l+=' preserveAspectRatio="xMinYMin meet"',l+=n.text||e.text?' role="img" aria-labelledby="'+y([n.id,e.id].join(" ").trim())+'"':"",l+=">",l+=n.text?'<title id="'+y(n.id)+'">'+y(n.text)+"</title>":"",l+=e.text?'<description id="'+y(e.id)+'">'+y(e.text)+"</description>":"",l+='<rect width="100%" height="100%" fill="white" cx="0" cy="0"/>',l+='<path d="',a=0;a<f.getModuleCount();a+=1)for(u=a*t+r,i=0;i<f.getModuleCount();i+=1)f.isDark(a,i)&&(l+="M"+(i*t+r)+","+u+c);return l+='" stroke="transparent" fill="black"/>',l+="</svg>"},f.createDataURL=function(t,r){t=t||2,r=void 0===r?4*t:r;var e=f.getModuleCount()*t+2*r,n=r,o=e-r;return I(e,e,function(r,e){if(n<=r&&r<o&&n<=e&&e<o){var i=Math.floor((r-n)/t),a=Math.floor((e-n)/t);return f.isDark(a,i)?0:1}return 1})},f.createImgTag=function(t,r,e){t=t||2,r=void 0===r?4*t:r;var n=f.getModuleCount()*t+2*r,o="";return o+="<img",o+=' src="',o+=f.createDataURL(t,r),o+='"',o+=' width="',o+=n,o+='"',o+=' height="',o+=n,o+='"',e&&(o+=' alt="',o+=y(e),o+='"'),o+="/>"};var y=function(t){for(var r="",e=0;e<t.length;e+=1){var n=t.charAt(e);switch(n){case"<":r+="&lt;";break;case">":r+="&gt;";break;case"&":r+="&amp;";break;case'"':r+="&quot;";break;default:r+=n}}return r};return f.createASCII=function(t,r){if((t=t||1)<2)return function(t){t=void 0===t?2:t;var r,e,n,o,i,a=1*f.getModuleCount()+2*t,u=t,c=a-t,g={"██":"█","█ ":"▀"," █":"▄","  ":" "},l={"██":"▀","█ ":"▀"," █":" ","  ":" "},h="";for(r=0;r<a;r+=2){for(n=Math.floor((r-u)/1),o=Math.floor((r+1-u)/1),e=0;e<a;e+=1)i="█",u<=e&&e<c&&u<=r&&r<c&&f.isDark(n,Math.floor((e-u)/1))&&(i=" "),u<=e&&e<c&&u<=r+1&&r+1<c&&f.isDark(o,Math.floor((e-u)/1))?i+=" ":i+="█",h+=t<1&&r+1>=c?l[i]:g[i];h+="\n"}return a%2&&t>0?h.substring(0,h.length-a-1)+Array(a+1).join("▀"):h.substring(0,h.length-1)}(r);t-=1,r=void 0===r?2*t:r;var e,n,o,i,a=f.getModuleCount()*t+2*r,u=r,c=a-r,g=Array(t+1).join("██"),l=Array(t+1).join("  "),h="",s="";for(e=0;e<a;e+=1){for(o=Math.floor((e-u)/t),s="",n=0;n<a;n+=1)i=1,u<=n&&n<c&&u<=e&&e<c&&f.isDark(o,Math.floor((n-u)/t))&&(i=0),s+=i?g:l;for(o=0;o<t;o+=1)h+=s+"\n"}return h.substring(0,h.length-1)},f.renderTo2dContext=function(t,r){r=r||2;for(var e=f.getModuleCount(),n=0;n<e;n++)for(var o=0;o<e;o++)t.fillStyle=f.isDark(n,o)?"black":"white",t.fillRect(n*r,o*r,r,r)},f};t.stringToBytes=(t.stringToBytesFuncs={default:function(t){for(var r=[],e=0;e<t.length;e+=1){var n=t.charCodeAt(e);r.push(255&n)}return r}}).default,t.createStringToBytes=function(t,r){var e=function(){for(var e=S(t),n=function(){var t=e.read();if(-1==t)throw"eof";return t},o=0,i={};;){var a=e.read();if(-1==a)break;var u=n(),f=n()<<8|n();i[String.fromCharCode(a<<8|u)]=f,o+=1}if(o!=r)throw o+" != "+r;return i}(),n="?".charCodeAt(0);return function(t){for(var r=[],o=0;o<t.length;o+=1){var i=t.charCodeAt(o);if(i<128)r.push(i);else{var a=e[t.charAt(o)];"number"==typeof a?(255&a)==a?r.push(a):(r.push(a>>>8),r.push(255&a)):r.push(n)}}return r}};var r,e,n,o,i,a=1,u=2,f=4,c=8,g={L:1,M:0,Q:3,H:2},l=0,h=1,s=2,v=3,d=4,w=5,p=6,y=7,B=(r=[[],[6,18],[6,22],[6,26],[6,30],[6,34],[6,22,38],[6,24,42],[6,26,46],[6,28,50],[6,30,54],[6,32,58],[6,34,62],[6,26,46,66],[6,26,48,70],[6,26,50,74],[6,30,54,78],[6,30,56,82],[6,30,58,86],[6,34,62,90],[6,28,50,72,94],[6,26,50,74,98],[6,30,54,78,102],[6,28,54,80,106],[6,32,58,84,110],[6,30,58,86,114],[6,34,62,90,118],[6,26,50,74,98,122],[6,30,54,78,102,126],[6,26,52,78,104,130],[6,30,56,82,108,134],[6,34,60,86,112,138],[6,30,58,86,114,142],[6,34,62,90,118,146],[6,30,54,78,102,126,150],[6,24,50,76,102,128,154],[6,28,54,80,106,132,158],[6,32,58,84,110,136,162],[6,26,54,82,110,138,166],[6,30,58,86,114,142,170]],e=1335,n=7973,i=function(t){for(var r=0;0!=t;)r+=1,t>>>=1;return r},(o={}).getBCHTypeInfo=function(t){for(var r=t<<10;i(r)-i(e)>=0;)r^=e<<i(r)-i(e);return 21522^(t<<10|r)},o.getBCHTypeNumber=function(t){for(var r=t<<12;i(r)-i(n)>=0;)r^=n<<i(r)-i(n);return t<<12|r},o.getPatternPosition=function(t){return r[t-1]},o.getMaskFunction=function(t){switch(t){case l:return function(t,r){return(t+r)%2==0};case h:return function(t,r){return t%2==0};case s:return function(t,r){return r%3==0};case v:return function(t,r){return(t+r)%3==0};case d:return function(t,r){return(Math.floor(t/2)+Math.floor(r/3))%2==0};case w:return function(t,r){return t*r%2+t*r%3==0};case p:return function(t,r){return(t*r%2+t*r%3)%2==0};case y:return function(t,r){return(t*r%3+(t+r)%2)%2==0};default:throw"bad maskPattern:"+t}},o.getErrorCorrectPolynomial=function(t){for(var r=k([1],0),e=0;e<t;e+=1)r=r.multiply(k([1,C.gexp(e)],0));return r},o.getLengthInBits=function(t,r){if(1<=r&&r<10)switch(t){case a:return 10;case u:return 9;case f:case c:return 8;default:throw"mode:"+t}else if(r<27)switch(t){case a:return 12;case u:return 11;case f:return 16;case c:return 10;default:throw"mode:"+t}else{if(!(r<41))throw"type:"+r;switch(t){case a:return 14;case u:return 13;case f:return 16;case c:return 12;default:throw"mode:"+t}}},o.getLostPoint=function(t){for(var r=t.getModuleCount(),e=0,n=0;n<r;n+=1)for(var o=0;o<r;o+=1){for(var i=0,a=t.isDark(n,o),u=-1;u<=1;u+=1)if(!(n+u<0||r<=n+u))for(var f=-1;f<=1;f+=1)o+f<0||r<=o+f||0==u&&0==f||a==t.isDark(n+u,o+f)&&(i+=1);i>5&&(e+=3+i-5)}for(n=0;n<r-1;n+=1)for(o=0;o<r-1;o+=1){var c=0;t.isDark(n,o)&&(c+=1),t.isDark(n+1,o)&&(c+=1),t.isDark(n,o+1)&&(c+=1),t.isDark(n+1,o+1)&&(c+=1),0!=c&&4!=c||(e+=3)}for(n=0;n<r;n+=1)for(o=0;o<r-6;o+=1)t.isDark(n,o)&&!t.isDark(n,o+1)&&t.isDark(n,o+2)&&t.isDark(n,o+3)&&t.isDark(n,o+4)&&!t.isDark(n,o+5)&&t.isDark(n,o+6)&&(e+=40);for(o=0;o<r;o+=1)for(n=0;n<r-6;n+=1)t.isDark(n,o)&&!t.isDark(n+1,o)&&t.isDark(n+2,o)&&t.isDark(n+3,o)&&t.isDark(n+4,o)&&!t.isDark(n+5,o)&&t.isDark(n+6,o)&&(e+=40);var g=0;for(o=0;o<r;o+=1)for(n=0;n<r;n+=1)t.isDark(n,o)&&(g+=1);return e+=Math.abs(100*g/r/r-50)/5*10},o),C=function(){for(var t=new Array(256),r=new Array(256),e=0;e<8;e+=1)t[e]=1<<e;for(e=8;e<256;e+=1)t[e]=t[e-4]^t[e-5]^t[e-6]^t[e-8];for(e=0;e<255;e+=1)r[t[e]]=e;var n={glog:function(t){if(t<1)throw"glog("+t+")";return r[t]},gexp:function(r){for(;r<0;)r+=255;for(;r>=256;)r-=255;return t[r]}};return n}();function k(t,r){if(void 0===t.length)throw t.length+"/"+r;var e=function(){for(var e=0;e<t.length&&0==t[e];)e+=1;for(var n=new Array(t.length-e+r),o=0;o<t.length-e;o+=1)n[o]=t[o+e];return n}(),n={getAt:function(t){return e[t]},getLength:function(){return e.length},multiply:function(t){for(var r=new Array(n.getLength()+t.getLength()-1),e=0;e<n.getLength();e+=1)for(var o=0;o<t.getLength();o+=1)r[e+o]^=C.gexp(C.glog(n.getAt(e))+C.glog(t.getAt(o)));return k(r,0)},mod:function(t){if(n.getLength()-t.getLength()<0)return n;for(var r=C.glog(n.getAt(0))-C.glog(t.getAt(0)),e=new Array(n.getLength()),o=0;o<n.getLength();o+=1)e[o]=n.getAt(o);for(o=0;o<t.getLength();o+=1)e[o]^=C.gexp(C.glog(t.getAt(o))+r);return k(e,0).mod(t)}};return n}var A=function(){var t=[[1,26,19],[1,26,16],[1,26,13],[1,26,9],[1,44,34],[1,44,28],[1,44,22],[1,44,16],[1,70,55],[1,70,44],[2,35,17],[2,35,13],[1,100,80],[2,50,32],[2,50,24],[4,25,9],[1,134,108],[2,67,43],[2,33,15,2,34,16],[2,33,11,2,34,12],[2,86,68],[4,43,27],[4,43,19],[4,43,15],[2,98,78],[4,49,31],[2,32,14,4,33,15],[4,39,13,1,40,14],[2,121,97],[2,60,38,2,61,39],[4,40,18,2,41,19],[4,40,14,2,41,15],[2,146,116],[3,58,36,2,59,37],[4,36,16,4,37,17],[4,36,12,4,37,13],[2,86,68,2,87,69],[4,69,43,1,70,44],[6,43,19,2,44,20],[6,43,15,2,44,16],[4,101,81],[1,80,50,4,81,51],[4,50,22,4,51,23],[3,36,12,8,37,13],[2,116,92,2,117,93],[6,58,36,2,59,37],[4,46,20,6,47,21],[7,42,14,4,43,15],[4,133,107],[8,59,37,1,60,38],[8,44,20,4,45,21],[12,33,11,4,34,12],[3,145,115,1,146,116],[4,64,40,5,65,41],[11,36,16,5,37,17],[11,36,12,5,37,13],[5,109,87,1,110,88],[5,65,41,5,66,42],[5,54,24,7,55,25],[11,36,12,7,37,13],[5,122,98,1,123,99],[7,73,45,3,74,46],[15,43,19,2,44,20],[3,45,15,13,46,16],[1,135,107,5,136,108],[10,74,46,1,75,47],[1,50,22,15,51,23],[2,42,14,17,43,15],[5,150,120,1,151,121],[9,69,43,4,70,44],[17,50,22,1,51,23],[2,42,14,19,43,15],[3,141,113,4,142,114],[3,70,44,11,71,45],[17,47,21,4,48,22],[9,39,13,16,40,14],[3,135,107,5,136,108],[3,67,41,13,68,42],[15,54,24,5,55,25],[15,43,15,10,44,16],[4,144,116,4,145,117],[17,68,42],[17,50,22,6,51,23],[19,46,16,6,47,17],[2,139,111,7,140,112],[17,74,46],[7,54,24,16,55,25],[34,37,13],[4,151,121,5,152,122],[4,75,47,14,76,48],[11,54,24,14,55,25],[16,45,15,14,46,16],[6,147,117,4,148,118],[6,73,45,14,74,46],[11,54,24,16,55,25],[30,46,16,2,47,17],[8,132,106,4,133,107],[8,75,47,13,76,48],[7,54,24,22,55,25],[22,45,15,13,46,16],[10,142,114,2,143,115],[19,74,46,4,75,47],[28,50,22,6,51,23],[33,46,16,4,47,17],[8,152,122,4,153,123],[22,73,45,3,74,46],[8,53,23,26,54,24],[12,45,15,28,46,16],[3,147,117,10,148,118],[3,73,45,23,74,46],[4,54,24,31,55,25],[11,45,15,31,46,16],[7,146,116,7,147,117],[21,73,45,7,74,46],[1,53,23,37,54,24],[19,45,15,26,46,16],[5,145,115,10,146,116],[19,75,47,10,76,48],[15,54,24,25,55,25],[23,45,15,25,46,16],[13,145,115,3,146,116],[2,74,46,29,75,47],[42,54,24,1,55,25],[23,45,15,28,46,16],[17,145,115],[10,74,46,23,75,47],[10,54,24,35,55,25],[19,45,15,35,46,16],[17,145,115,1,146,116],[14,74,46,21,75,47],[29,54,24,19,55,25],[11,45,15,46,46,16],[13,145,115,6,146,116],[14,74,46,23,75,47],[44,54,24,7,55,25],[59,46,16,1,47,17],[12,151,121,7,152,122],[12,75,47,26,76,48],[39,54,24,14,55,25],[22,45,15,41,46,16],[6,151,121,14,152,122],[6,75,47,34,76,48],[46,54,24,10,55,25],[2,45,15,64,46,16],[17,152,122,4,153,123],[29,74,46,14,75,47],[49,54,24,10,55,25],[24,45,15,46,46,16],[4,152,122,18,153,123],[13,74,46,32,75,47],[48,54,24,14,55,25],[42,45,15,32,46,16],[20,147,117,4,148,118],[40,75,47,7,76,48],[43,54,24,22,55,25],[10,45,15,67,46,16],[19,148,118,6,149,119],[18,75,47,31,76,48],[34,54,24,34,55,25],[20,45,15,61,46,16]],r=function(t,r){var e={};return e.totalCount=t,e.dataCount=r,e},e={};return e.getRSBlocks=function(e,n){var o=function(r,e){switch(e){case g.L:return t[4*(r-1)+0];case g.M:return t[4*(r-1)+1];case g.Q:return t[4*(r-1)+2];case g.H:return t[4*(r-1)+3];default:return}}(e,n);if(void 0===o)throw"bad rs block @ typeNumber:"+e+"/errorCorrectionLevel:"+n;for(var i=o.length/3,a=[],u=0;u<i;u+=1)for(var f=o[3*u+0],c=o[3*u+1],l=o[3*u+2],h=0;h<f;h+=1)a.push(r(c,l));return a},e}(),b=function(){var t=[],r=0,e={getBuffer:function(){return t},getAt:function(r){var e=Math.floor(r/8);return 1==(t[e]>>>7-r%8&1)},put:function(t,r){for(var n=0;n<r;n+=1)e.putBit(1==(t>>>r-n-1&1))},getLengthInBits:function(){return r},putBit:function(e){var n=Math.floor(r/8);t.length<=n&&t.push(0),e&&(t[n]|=128>>>r%8),r+=1}};return e},M=function(t){var r=a,e=t,n={getMode:function(){return r},getLength:function(t){return e.length},write:function(t){for(var r=e,n=0;n+2<r.length;)t.put(o(r.substring(n,n+3)),10),n+=3;n<r.length&&(r.length-n==1?t.put(o(r.substring(n,n+1)),4):r.length-n==2&&t.put(o(r.substring(n,n+2)),7))}},o=function(t){for(var r=0,e=0;e<t.length;e+=1)r=10*r+i(t.charAt(e));return r},i=function(t){if("0"<=t&&t<="9")return t.charCodeAt(0)-"0".charCodeAt(0);throw"illegal char :"+t};return n},x=function(t){var r=u,e=t,n={getMode:function(){return r},getLength:function(t){return e.length},write:function(t){for(var r=e,n=0;n+1<r.length;)t.put(45*o(r.charAt(n))+o(r.charAt(n+1)),11),n+=2;n<r.length&&t.put(o(r.charAt(n)),6)}},o=function(t){if("0"<=t&&t<="9")return t.charCodeAt(0)-"0".charCodeAt(0);if("A"<=t&&t<="Z")return t.charCodeAt(0)-"A".charCodeAt(0)+10;switch(t){case" ":return 36;case"$":return 37;case"%":return 38;case"*":return 39;case"+":return 40;case"-":return 41;case".":return 42;case"/":return 43;case":":return 44;default:throw"illegal char :"+t}};return n},m=function(r){var e=f,n=t.stringToBytes(r),o={getMode:function(){return e},getLength:function(t){return n.length},write:function(t){for(var r=0;r<n.length;r+=1)t.put(n[r],8)}};return o},L=function(r){var e=c,n=t.stringToBytesFuncs.SJIS;if(!n)throw"sjis not supported.";!function(){var t=n("友");if(2!=t.length||38726!=(t[0]<<8|t[1]))throw"sjis not supported."}();var o=n(r),i={getMode:function(){return e},getLength:function(t){return~~(o.length/2)},write:function(t){for(var r=o,e=0;e+1<r.length;){var n=(255&r[e])<<8|255&r[e+1];if(33088<=n&&n<=40956)n-=33088;else{if(!(57408<=n&&n<=60351))throw"illegal char at "+(e+1)+"/"+n;n-=49472}n=192*(n>>>8&255)+(255&n),t.put(n,13),e+=2}if(e<r.length)throw"illegal char at "+(e+1)}};return i},D=function(){var t=[],r={writeByte:function(r){t.push(255&r)},writeShort:function(t){r.writeByte(t),r.writeByte(t>>>8)},writeBytes:function(t,e,n){e=e||0,n=n||t.length;for(var o=0;o<n;o+=1)r.writeByte(t[o+e])},writeString:function(t){for(var e=0;e<t.length;e+=1)r.writeByte(t.charCodeAt(e))},toByteArray:function(){return t},toString:function(){var r="";r+="[";for(var e=0;e<t.length;e+=1)e>0&&(r+=","),r+=t[e];return r+="]"}};return r},S=function(t){var r=t,e=0,n=0,o=0,i={read:function(){for(;o<8;){if(e>=r.length){if(0==o)return-1;throw"unexpected end of file./"+o}var t=r.charAt(e);if(e+=1,"="==t)return o=0,-1;t.match(/^\s$/)||(n=n<<6|a(t.charCodeAt(0)),o+=6)}var i=n>>>o-8&255;return o-=8,i}},a=function(t){if(65<=t&&t<=90)return t-65;if(97<=t&&t<=122)return t-97+26;if(48<=t&&t<=57)return t-48+52;if(43==t)return 62;if(47==t)return 63;throw"c:"+t};return i},I=function(t,r,e){for(var n=function(t,r){var e=t,n=r,o=new Array(t*r),i={setPixel:function(t,r,n){o[r*e+t]=n},write:function(t){t.writeString("GIF87a"),t.writeShort(e),t.writeShort(n),t.writeByte(128),t.writeByte(0),t.writeByte(0),t.writeByte(0),t.writeByte(0),t.writeByte(0),t.writeByte(255),t.writeByte(255),t.writeByte(255),t.writeString(","),t.writeShort(0),t.writeShort(0),t.writeShort(e),t.writeShort(n),t.writeByte(0);var r=a(2);t.writeByte(2);for(var o=0;r.length-o>255;)t.writeByte(255),t.writeBytes(r,o,255),o+=255;t.writeByte(r.length-o),t.writeBytes(r,o,r.length-o),t.writeByte(0),t.writeString(";")}},a=function(t){for(var r=1<<t,e=1+(1<<t),n=t+1,i=u(),a=0;a<r;a+=1)i.add(String.fromCharCode(a));i.add(String.fromCharCode(r)),i.add(String.fromCharCode(e));var f,c,g,l=D(),h=(f=l,c=0,g=0,{write:function(t,r){if(t>>>r!=0)throw"length over";for(;c+r>=8;)f.writeByte(255&(t<<c|g)),r-=8-c,t>>>=8-c,g=0,c=0;g|=t<<c,c+=r},flush:function(){c>0&&f.writeByte(g)}});h.write(r,n);var s=0,v=String.fromCharCode(o[s]);for(s+=1;s<o.length;){var d=String.fromCharCode(o[s]);s+=1,i.contains(v+d)?v+=d:(h.write(i.indexOf(v),n),i.size()<4095&&(i.size()==1<<n&&(n+=1),i.add(v+d)),v=d)}return h.write(i.indexOf(v),n),h.write(e,n),h.flush(),l.toByteArray()},u=function(){var t={},r=0,e={add:function(n){if(e.contains(n))throw"dup key:"+n;t[n]=r,r+=1},size:function(){return r},indexOf:function(r){return t[r]},contains:function(r){return void 0!==t[r]}};return e};return i}(t,r),o=0;o<r;o+=1)for(var i=0;i<t;i+=1)n.setPixel(i,o,e(i,o));var a=D();n.write(a);for(var u=function(){var t=0,r=0,e=0,n="",o={},i=function(t){n+=String.fromCharCode(a(63&t))},a=function(t){if(t<0);else{if(t<26)return 65+t;if(t<52)return t-26+97;if(t<62)return t-52+48;if(62==t)return 43;if(63==t)return 47}throw"n:"+t};return o.writeByte=function(n){for(t=t<<8|255&n,r+=8,e+=1;r>=6;)i(t>>>r-6),r-=6},o.flush=function(){if(r>0&&(i(t<<6-r),t=0,r=0),e%3!=0)for(var o=3-e%3,a=0;a<o;a+=1)n+="="},o.toString=function(){return n},o}(),f=a.toByteArray(),c=0;c<f.length;c+=1)u.writeByte(f[c]);return u.flush(),"data:image/gif;base64,"+u};return t}();qrcode.stringToBytesFuncs["UTF-8"]=function(t){return function(t){for(var r=[],e=0;e<t.length;e++){var n=t.charCodeAt(e);n<128?r.push(n):n<2048?r.push(192|n>>6,128|63&n):n<55296||n>=57344?r.push(224|n>>12,128|n>>6&63,128|63&n):(e++,n=65536+((1023&n)<<10|1023&t.charCodeAt(e)),r.push(240|n>>18,128|n>>12&63,128|n>>6&63,128|63&n))}return r}(t)},function(t){"function"==typeof define&&define.amd?define([],t):"object"==typeof exports&&(module.exports=t())}(function(){return qrcode});
