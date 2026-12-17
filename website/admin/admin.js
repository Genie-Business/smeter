// smeter admin dashboard: vanilla JS, hash-routed, talks to /v1/staff/*.
const API = (window.SMETER_API || '').replace(/\/$/, '');
// On admin.smeter.app the website is www.smeter.app; elsewhere the dashboard
// lives at <site>/admin/, so the website is one level up.
const SITE = location.hostname.startsWith('admin.')
  ? `${location.protocol}//${location.hostname.replace(/^admin\./, 'www.')}`
  : new URL('..', location.href).href.replace(/\/$/, '');
const app = document.getElementById('app');
const TOKEN_KEY = 'smeter.staff.token';

// Safe templating
class Raw { constructor(s) { this.s = s; } }
const raw = (s) => new Raw(s);
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
function html(strings, ...vals) {
  let out = '';
  strings.forEach((s, i) => {
    out += s;
    if (i < vals.length) {
      const v = vals[i];
      if (v instanceof Raw) out += v.s;
      else if (Array.isArray(v)) out += v.map((x) => (x instanceof Raw ? x.s : esc(x))).join('');
      else out += esc(v);
    }
  });
  return raw(out);
}
const render = (el, tpl) => (el.innerHTML = tpl.s);

// Formatting
const naira = (n) => (n == null ? '-' : '₦' + Number(n).toLocaleString('en-NG', { minimumFractionDigits: 2, maximumFractionDigits: 2 }));
const nairaWhole = (n) => (n == null ? '-' : '₦' + Math.round(Number(n)).toLocaleString('en-NG'));
const num = (n) => (n == null ? '-' : Number(n).toLocaleString('en-NG'));
const date = (s) => (s ? new Date(s).toLocaleDateString('en-NG', { day: 'numeric', month: 'short', year: 'numeric' }) : '-');
const dateTime = (s) => (s ? new Date(s).toLocaleString('en-NG', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }) : '-');
const humanize = (k) => String(k).replace(/([a-z])([A-Z])/g, '$1 $2').replace(/[_-]/g, ' ').replace(/^./, (c) => c.toUpperCase());

const STATUS_TONE = { vended: 'ok', pending: 'warn', paid: 'info', vending: 'info', failed: 'bad', abandoned: '', active: 'ok', invited: 'warn', new: 'brand', contacted: 'info', surveyed: 'info', onboarded: 'ok', closed: '' };
const statusPill = (s) => html`<span class="pill ${STATUS_TONE[s] ?? ''}">${humanize(s)}</span>`;
const PAYOUT_LABEL = { daily: 'Daily (every working day)', weekly: 'Weekly', monthly: 'Monthly' };
const sourcesPill = (m) => (m.dualSource ? html`<span class="pill ok" title="${m.sources.map((s) => `${s.label}${s.prepaid ? ' (prepaid)' : ''}`).join(' + ')}">2 sources</span>` : '');
const modePill = (m) => (m === 'manual' ? html`<span class="pill warn">Manual token</span>` : html`<span class="pill info">GPRS</span>`);

// API
let token = localStorage.getItem(TOKEN_KEY);
let me = null;

async function api(path, { method = 'GET', body, raw: rawBody, headers } = {}) {
  const res = await fetch(`${API}/v1/staff${path}`, {
    method,
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...headers,
    },
    body: rawBody ?? (body !== undefined ? JSON.stringify(body) : undefined),
  });
  const json = await res.json().catch(() => ({}));
  if (res.status === 401 && path !== '/login') {
    signOut();
    throw new Error('Your session expired. Sign in again.');
  }
  if (!res.ok) {
    const e = new Error(json?.error?.message || `Request failed (${res.status})`);
    e.status = res.status;
    throw e;
  }
  return json;
}

function toast(msg, bad = false) {
  const t = document.getElementById('toast');
  t.textContent = msg;
  t.className = `show${bad ? ' bad' : ''}`;
  clearTimeout(toast.t);
  toast.t = setTimeout(() => (t.className = ''), 2800);
}

function signOut() {
  token = null;
  me = null;
  localStorage.removeItem(TOKEN_KEY);
  location.hash = '#/login';
}

// Icons
const I = {
  home: '<path d="M3 10.5 12 4l9 6.5V20a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z"/>',
  owners: '<path d="M4 21V8l8-5 8 5v13M9 21v-6h6v6"/>',
  meters: '<rect x="5" y="3" width="14" height="18" rx="2"/><path d="M8 7h8v4H8zM9 15h.01M12 15h.01M15 15h.01"/>',
  purchases: '<path d="M4 7h16M4 12h16M4 17h10"/>',
  leads: '<path d="M4 4h16v12H5l-1 4z"/>',
  signups: '<path d="M12 3v12m0 0-4-4m4 4 4-4M5 21h14"/>',
  site: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M3 9h18"/>',
  phone: '<rect x="7" y="2" width="10" height="20" rx="2"/><path d="M11 18h2"/>',
  team: '<circle cx="9" cy="8" r="3"/><path d="M3 20c0-3.3 2.7-6 6-6s6 2.7 6 6M16 11a3 3 0 1 0 0-6M21 20c0-2.6-1.7-4.8-4-5.6"/>',
  menu: '<path d="M4 7h16M4 12h16M4 17h16"/>',
  tag: '<path d="M20.6 13.4 13.4 20.6a2 2 0 0 1-2.8 0L3 13V3h10l7.6 7.6a2 2 0 0 1 0 2.8z"/><circle cx="7.5" cy="7.5" r="1.5"/>',
  shield: '<path d="M12 3 4 6v6c0 4.5 3.4 8.3 8 9 4.6-.7 8-4.5 8-9V6z"/><path d="m9 12 2 2 4-4"/>',
  card: '<rect x="3" y="5" width="18" height="14" rx="2"/><path d="M3 10h18M7 15h3"/>',
  property: '<path d="M3 21V10l6-4 6 4v11M15 21V12l6 3v6M7 13h4M7 17h4"/>',
  fm: '<circle cx="12" cy="8" r="3.5"/><path d="M5 21c0-3.9 3.1-7 7-7s7 3.1 7 7M8.5 6.5h7"/>',
};
const icon = (name) => raw(`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${I[name]}</svg>`);
const brandMark = raw('<span class="mark"><svg viewBox="0 0 24 24"><path d="M13.5 3 6 13.5h4.8L9.5 21 18 10h-5.2z" fill="#fcdd71"/></svg></span>');

// Router
const routes = [
  [/^#\/?$/, overview],
  [/^#\/owners$/, ownersList],
  [/^#\/owners\/(\d+)$/, ownerDetail],
  [/^#\/properties$/, propertiesList],
  [/^#\/properties\/(\d+)$/, propertyDetail],
  [/^#\/facility-managers$/, fmList],
  [/^#\/facility-managers\/(\d+)$/, fmDetail],
  [/^#\/meters$/, metersList],
  [/^#\/meters\/([\w-]+)$/, meterDetail],
  [/^#\/purchases$/, purchasesList],
  [/^#\/(?:service|tamper)-tokens(?:\?meter=(\d+)(?:&kind=(\w+))?)?$/, serviceTokens],
  [/^#\/leads$/, leadsList],
  [/^#\/signups$/, signupsList],
  [/^#\/content\/(site|app)$/, contentEditor],
  [/^#\/team$/, team],
  [/^#\/settings\/payments$/, paymentSettings],
  [/^#\/settings\/pricing$/, tariffSettings],
  [/^#\/settings\/head-end$/, geniSettings],
];

let leaveGuard = null; // returns true if navigation should be blocked

async function route() {
  const hash = location.hash || '#/';
  if (!token) return loginView();
  if (hash === '#/login') return (location.hash = '#/');
  if (!me) {
    try {
      me = (await api('/me')).staff;
    } catch {
      return loginView();
    }
  }
  const match = routes.find(([re]) => re.test(hash));
  shell(hash);
  const main = document.getElementById('main');
  render(main, html`<div class="empty">Loading...</div>`);
  try {
    if (!match) return render(main, html`<div class="empty">Page not found.</div>`);
    await match[1](main, ...hash.match(match[0]).slice(1));
  } catch (e) {
    render(main, html`<div class="err-box">${e.message}</div>`);
  }
}

let lastHash = location.hash;
addEventListener('hashchange', () => {
  if (leaveGuard && leaveGuard() && !confirm('You have unsaved changes. Leave without saving?')) {
    history.replaceState(null, '', lastHash);
    return;
  }
  leaveGuard = null;
  lastHash = location.hash;
  route();
});
addEventListener('beforeunload', (e) => {
  if (leaveGuard && leaveGuard()) e.preventDefault();
});

let attention = null;

function shell(hash) {
  if (document.getElementById('main')) {
    document.querySelectorAll('.side a[href^="#"]').forEach((a) => {
      const h = a.getAttribute('href');
      a.classList.toggle('on', h === '#/' ? hash === '#/' || hash === '#' : hash.startsWith(h));
    });
    document.querySelector('.shell')?.classList.remove('nav-open');
    return;
  }
  const link = (href, ic, label, count) =>
    html`<a href="${href}">${icon(ic)}<span>${label}</span>${count ? html`<span class="count">${count}</span>` : ''}</a>`;
  render(app, html`
    <div class="shell">
      <aside class="side">
        <div class="brand">${brandMark}<span>smeter<small>Admin</small></span></div>
        <nav aria-label="Admin">
          ${link('#/', 'home', 'Overview')}
          <div class="group">Operations</div>
          ${link('#/owners', 'owners', 'Property owners')}
          ${link('#/properties', 'property', 'Properties')}
          ${link('#/facility-managers', 'fm', 'Facility managers')}
          ${link('#/meters', 'meters', 'Meters')}
          ${link('#/purchases', 'purchases', 'Purchases')}
          ${link('#/service-tokens', 'shield', 'Service tokens')}
          <div class="group">Growth</div>
          ${link('#/leads', 'leads', 'Owner leads', attention?.newLeads)}
          ${link('#/signups', 'signups', 'App sign-ups')}
          <div class="group">Content</div>
          ${link('#/content/site', 'site', 'Website')}
          ${link('#/content/app', 'phone', 'Mobile app')}
          <div class="group">Settings</div>
          ${link('#/settings/payments', 'card', 'Payments')}
          ${link('#/settings/pricing', 'tag', 'Pricing')}
          ${me.role === 'owner' ? link('#/settings/head-end', 'meters', 'Meter head-end') : ''}
          ${link('#/team', 'team', 'Team')}
        </nav>
        <div class="me"><b>${me.name}</b>${me.email}<br><span class="pill brand" style="margin-top:6px">${humanize(me.role)}</span><br><button type="button" id="signout">Sign out</button></div>
      </aside>
      <div>
        <div class="topbar"><button type="button" id="navbtn" aria-label="Open menu">${icon('menu')}</button><div class="brand" style="color:#fff">${brandMark}smeter</div><span></span></div>
        <main class="main" id="main"></main>
      </div>
    </div>`);
  document.getElementById('signout').onclick = signOut;
  document.getElementById('navbtn').onclick = (e) => {
    e.stopPropagation();
    document.querySelector('.shell').classList.toggle('nav-open');
  };
  document.querySelector('.shell').addEventListener('click', (e) => {
    if (!e.target.closest('.side') && !e.target.closest('#navbtn')) document.querySelector('.shell').classList.remove('nav-open');
  });
  shell(hash);
}

// Login
function loginView() {
  render(app, html`
    <div class="login">
      <form class="card" id="login" novalidate>
        <div class="brand" style="margin-bottom:22px">${brandMark}<span>smeter<small>Admin dashboard</small></span></div>
        <h1 style="font-size:22px;margin-bottom:4px">Sign in</h1>
        <p class="muted" style="margin:0 0 18px">For the smeter team. Property owners use the app.</p>
        <div id="login-err"></div>
        <div class="field"><label for="email">Email</label><input class="input" id="email" type="email" autocomplete="username" required></div>
        <div class="field"><label for="password">Password</label><input class="input" id="password" type="password" autocomplete="current-password" required></div>
        <button class="btn primary" style="width:100%;margin-top:6px" type="submit">Sign in</button>
      </form>
    </div>`);
  document.getElementById('email').focus();
  document.getElementById('login').onsubmit = async (e) => {
    e.preventDefault();
    const btn = e.target.querySelector('button');
    btn.disabled = true;
    try {
      const r = await api('/login', { method: 'POST', body: { email: e.target.email.value, password: e.target.password.value } });
      token = r.token;
      me = r.staff;
      localStorage.setItem(TOKEN_KEY, token);
      location.hash = '#/';
      route();
    } catch (err) {
      render(document.getElementById('login-err'), html`<div class="err-box">${err.message}</div>`);
      btn.disabled = false;
    }
  };
}

// Shared bits
function pager(main, { page, pageSize, total }, onPage) {
  const pages = Math.max(1, Math.ceil(total / pageSize));
  const el = document.createElement('div');
  el.className = 'pager';
  render(el, html`<span>${num(total)} total · page ${page} of ${pages}</span><span style="display:flex;gap:6px">
    <button class="btn sm" ${page <= 1 ? raw('disabled') : ''} data-p="${page - 1}">Previous</button>
    <button class="btn sm" ${page >= pages ? raw('disabled') : ''} data-p="${page + 1}">Next</button></span>`);
  el.querySelectorAll('[data-p]').forEach((b) => (b.onclick = () => onPage(Number(b.dataset.p))));
  main.appendChild(el);
}

function purchaseRows(list, { showMeter = true } = {}) {
  if (!list.length) return html`<tr><td colspan="7" class="empty">No purchases yet.</td></tr>`;
  return list.map((p) => html`<tr>
    <td>${dateTime(p.vendedAt || p.createdAt)}</td>
    ${showMeter ? html`<td><a href="#/meters/${p.meterId}">${p.meterId}</a></td>` : ''}
    <td class="r num">${naira(p.total)}</td>
    <td class="r num">${p.units == null ? '-' : p.units.toFixed(2)}</td>
    <td class="r num">${naira(p.landlordNet)}</td>
    <td>${statusPill(p.status)} ${p.delivery === 'manual' ? html`<span class="pill">Token</span>` : ''}</td>
    <td class="mono">${p.reference}</td>
  </tr>`);
}
const purchaseHead = (showMeter = true) =>
  html`<tr><th>When</th>${showMeter ? html`<th>Meter</th>` : ''}<th class="r">Total</th><th class="r">kWh</th><th class="r">Owner gets</th><th>Status</th><th>Reference</th></tr>`;

// Overview
// Payout accounts Paystack hasn't verified: it holds their payouts until someone verifies them.
async function payoutWarning(main) {
  const box = main.querySelector('#payout-warn');
  if (!box) return;
  try {
    const r = await api('/payout-accounts/unverified');
    if (!r.accounts.length) return render(box, '');
    const why = { unverified: 'Not verified on Paystack', inactive: 'Inactive on Paystack', unchecked: 'Couldn’t check with Paystack' };
    const who = { owner: 'Owner', facility_manager: 'Facility manager', property: 'Property payout account' };
    render(box, html`<div class="card" style="margin-bottom:14px;border-color:var(--warn,#d97706)">
      <h2 style="margin:0 0 6px">Payouts on hold: ${r.accounts.length} payout account${r.accounts.length === 1 ? '' : 's'} not verified</h2>
      <p class="muted" style="margin:0 0 10px">Paystack holds payouts to these accounts, so the people below aren’t paid until they’re fixed. In the Paystack dashboard, open Subaccounts and use “Verify subaccounts” (check the account name matches the bank’s records).</p>
      <div class="table-wrap"><table><thead><tr><th>Name</th><th>Type</th><th>Payout account</th><th>Bank details</th><th>Problem</th></tr></thead><tbody>
        ${r.accounts.map((a) => html`<tr>
          <td>${a.type === 'owner' ? html`<a href="#/owners/${a.id}">${a.name}</a>` : a.name}${a.phone ? html`<div class="muted">${a.phone}</div>` : ''}</td>
          <td>${who[a.type] ?? a.type}</td>
          <td class="mono">${a.ref}</td>
          <td>${a.bank || '—'}</td>
          <td><span class="pill warn">${why[a.problem] ?? a.problem}</span>${a.detail ? html`<div class="muted">${a.detail}</div>` : ''}</td>
        </tr>`)}
      </tbody></table></div>
    </div>`);
  } catch {
    /* Paystack unreachable: leave the overview as it is */
  }
}

async function overview(main) {
  const o = await api('/overview');
  attention = o.attention;
  const max = Math.max(1, ...o.series.map((s) => s.gross));
  render(main, html`
    <div class="page-head"><div><h1>Overview</h1><p>Last 30 days across every meter on smeter.</p></div>
      <a class="btn" href="${SITE}/" target="_blank" rel="noopener">View website ↗</a></div>
    <div id="payout-warn"></div>
    <div class="grid g4">
      <div class="card kpi"><div class="label">Collected (30 days)</div><div class="value">${nairaWhole(o.last30.gross)}</div><div class="sub">${num(o.last30.purchases)} purchases · ${num(o.last30.units)} kWh</div></div>
      <div class="card kpi"><div class="label">Paid to owners</div><div class="value">${nairaWhole(o.last30.toOwners)}</div><div class="sub">Fees ${nairaWhole(o.last30.fees)}</div></div>
      <div class="card kpi"><div class="label">Today</div><div class="value">${nairaWhole(o.today.gross)}</div><div class="sub">${num(o.today.purchases)} purchases</div></div>
      <div class="card kpi"><div class="label">Meters</div><div class="value">${num(o.meters.total)}</div><div class="sub">${num(o.meters.active ?? 0)} active · ${num(o.meters.invited ?? 0)} invited · ${num(o.meters.manual ?? 0)} manual</div></div>
    </div>
    <div class="grid g-wide" style="margin-top:14px">
      <div class="card"><h2>Daily sales</h2>
        ${o.series.length ? html`<div class="bars">${o.series.map((s) => html`<div style="height:${Math.max(2, (s.gross / max) * 100)}%" data-tip="${date(s.day)}: ${nairaWhole(s.gross)} · ${s.purchases}"></div>`)}</div>` : html`<div class="empty">No sales in the last 30 days.</div>`}
      </div>
      <div class="card"><h2>Needs attention</h2>
        <dl class="kv">
          <dt>Owners</dt><dd><a href="#/owners">${num(o.landlords)}</a></dd>
          <dt>Waiting for token</dt><dd>${o.attention.awaitingToken ? html`<span class="pill warn">${o.attention.awaitingToken}</span>` : '0'}</dd>
          <dt>Open support tickets</dt><dd>${num(o.attention.openTickets)}</dd>
          <dt>New owner leads</dt><dd><a href="#/leads">${num(o.attention.newLeads)}</a></dd>
          <dt>App sign-ups</dt><dd><a href="#/signups">${num(o.attention.notifySignups)}</a></dd>
          <dt>Supply off</dt><dd>${num(o.meters.off ?? 0)}</dd>
        </dl>
      </div>
    </div>
    <div class="card" style="margin-top:14px;padding:0"><h2 style="padding:16px 18px 0">Latest purchases</h2>
      <div class="table-wrap" style="border:0;border-top:1px solid var(--line);border-radius:0 0 var(--r) var(--r);margin-top:12px"><table><thead>${purchaseHead()}</thead><tbody>${purchaseRows(o.recent)}</tbody></table></div>
    </div>`);
  const count = document.querySelector('.side a[href="#/leads"] .count');
  if (!count && attention.newLeads) document.querySelector('.side a[href="#/leads"]').insertAdjacentHTML('beforeend', `<span class="count">${attention.newLeads}</span>`);
  payoutWarning(main);
}

// Owners
async function ownersList(main, _x, state = { page: 1, search: '' }) {
  const r = await api(`/landlords?page=${state.page}&search=${encodeURIComponent(state.search)}`);
  render(main, html`
    <div class="page-head"><div><h1>Property owners</h1><p>Everyone who manages meters on smeter.</p></div></div>
    <div class="toolbar"><input class="input" id="q" type="search" placeholder="Search name, email or phone" value="${state.search}"></div>
    <div class="table-wrap"><table>
      <thead><tr><th>Owner</th><th>Phone</th><th class="r">Meters</th><th class="r">Collected</th><th class="r">Earned</th><th>Payouts</th><th>Joined</th></tr></thead>
      <tbody>${r.data.length ? r.data.map((l) => html`<tr class="link" data-href="#/owners/${l.id}">
        <td><b>${l.fullName}</b>${l.deletedAt ? html` <span class="pill">Deleted</span>` : ''}<div class="muted">${l.email}</div></td><td>${l.phone}</td>
        <td class="r num">${l.meterCount}</td><td class="r num">${nairaWhole(l.collected)}</td><td class="r num">${nairaWhole(l.earned)}</td>
        <td>${l.bank ? (l.bank.settlementActive ? html`<span class="pill ok">Automatic</span>` : html`<span class="pill warn">Unverified</span>`) : html`<span class="pill">Not set</span>`}</td>
        <td>${date(l.createdAt)}</td></tr>`) : html`<tr><td colspan="7" class="empty">No property owners match.</td></tr>`}</tbody>
    </table></div>`);
  pager(main, r, (page) => ownersList(main, null, { ...state, page }));
  wireRows(main);
  wireSearch(main, state.search, (search) => ownersList(main, null, { page: 1, search }));
}

async function ownerDetail(main, id) {
  const r = await api(`/landlords/${id}`);
  const l = r.landlord;
  render(main, html`
    <a class="crumb" href="#/owners">← Property owners</a>
    <div class="page-head"><div><h1>${l.fullName}</h1><p>${l.email} · ${l.phone} · joined ${date(l.createdAt)}${l.deletedAt ? ` · deleted their account ${date(l.deletedAt)}` : ''}</p></div>${l.deletedAt ? html`<span class="pill">Account deleted</span>` : ''}</div>
    <div class="grid g4">
      <div class="card kpi"><div class="label">Meters</div><div class="value">${r.meters.length}</div></div>
      <div class="card kpi"><div class="label">Collected</div><div class="value">${nairaWhole(r.totals.collected)}</div><div class="sub">${num(r.totals.purchases)} purchases</div></div>
      <div class="card kpi"><div class="label">Earned</div><div class="value">${nairaWhole(r.totals.earned)}</div></div>
      <div class="card kpi"><div class="label">Units sold</div><div class="value">${num(r.totals.units)}</div><div class="sub">kWh</div></div>
    </div>
    <div class="grid g2" style="margin-top:14px">
      <div class="card"><h2>Pricing</h2><dl class="kv">
        <dt>Main supply (PO 1)</dt><dd>${l.unitPrice ? `${naira(l.unitPrice)} per kWh` : 'Not set'}</dd>
        <dt>Second source (PO 2)</dt><dd>${l.unitPriceB ? `${naira(l.unitPriceB)} per kWh` : 'Not set'}</dd>
        <dt>Service fee paid by</dt><dd>${humanize(l.feeBearer)}</dd>
        <dt>Property address</dt><dd>${l.address || '-'}</dd></dl>
        ${me.role === 'owner' && !l.deletedAt ? html`<div id="price-err" style="margin-top:12px"></div>
        <form id="price" novalidate class="grid g2" style="align-items:end;margin-top:4px">
          <div class="field" style="margin:0"><label for="price-a">PO 1 price per kWh (₦)</label><input class="input mono" id="price-a" inputmode="decimal" value="${l.unitPrice || ''}"></div>
          <div class="field" style="margin:0"><label for="price-b">PO 2 price per kWh (₦)</label><input class="input mono" id="price-b" inputmode="decimal" value="${l.unitPriceB || ''}" placeholder="Only for meters with two sources"></div>
          <div style="grid-column:1/-1;display:flex;gap:10px;align-items:center"><button class="btn primary" type="submit">Save prices</button>
          <span class="muted">The owner and their tenants are told. Tenants’ next purchases use the new price.</span></div>
        </form>` : ''}</div>
      <div class="card"><h2>Payout account</h2>${l.bank ? html`<dl class="kv">
        <dt>Bank</dt><dd>${l.bank.bankName}</dd><dt>Account</dt><dd class="mono">${l.bank.accountNumber}</dd>
        <dt>Name</dt><dd>${l.bank.accountName}</dd><dt>Paid out</dt><dd>${PAYOUT_LABEL[l.payoutSchedule] || 'Daily'}</dd><dt>Status</dt><dd>${l.bank.settlementActive ? html`<span class="pill ok">Automatic payouts</span>` : html`<span class="pill warn">Unverified</span>`}</dd></dl>` : html`<p class="muted">No payout account yet.</p>`}</div>
    </div>
    <h2 style="margin:22px 0 10px;font-size:17px">Facility managers</h2>
    <div class="table-wrap"><table>
      <thead><tr><th>Name</th><th>Phone</th><th class="r">Common meters</th><th>Payout account</th><th>Status</th></tr></thead>
      <tbody>${r.facilityManagers?.length ? r.facilityManagers.map((f) => html`<tr class="link" data-href="#/facility-managers/${f.id}">
        <td><b>${f.fullName}</b><div class="muted">${f.email}</div></td><td>${f.phone}</td><td class="r num">${f.commonMeters}</td>
        <td>${f.payoutAccount ? `${f.payoutAccount.bankName} ••••${f.payoutAccount.accountEnding}` : html`<span class="pill">Not set</span>`}</td>
        <td>${fmStatusPill(f.status)}</td></tr>`) : html`<tr><td colspan="5" class="empty">No facility managers.</td></tr>`}</tbody>
    </table></div>
    <h2 style="margin:22px 0 10px;font-size:17px">Meters</h2>
    <div class="table-wrap"><table>
      <thead><tr><th>Meter</th><th>Tenant</th><th>Address</th><th>Mode</th><th>Status</th><th>Power sources</th><th class="r">Debt</th></tr></thead>
      <tbody>${r.meters.length ? r.meters.map((m) => html`<tr class="link" data-href="#/meters/${m.meterId}">
        <td class="mono">${m.meterId}</td><td>${tenantCell(m)}</td>
        <td>${m.address}${m.apartment ? `, Apt ${m.apartment}` : ''}</td><td>${modePill(m.deliveryMode)}</td><td>${statusPill(m.status)}</td>
        <td>${m.dualSource
          ? html`<span class="pill brand">${m.sources[0].label} + ${m.sources[1].label}</span><div class="muted">${m.sources[1].label} ${m.sources[1].prepaid ? 'sold prepaid' : 'metered only'}</div>`
          : html`<span class="pill">One source</span>`}
          ${me.role === 'owner' && m.kind !== 'common' ? html`<div style="margin-top:6px"><button class="btn" type="button" data-dual="${m.meterId}" data-on="${m.dualSource ? '0' : '1'}">${m.dualSource ? 'Remove PO 2' : 'Add PO 2'}</button></div>` : ''}</td>
        <td class="r num">${m.debt ? naira(m.debt) : '-'}</td></tr>`) : html`<tr><td colspan="7" class="empty">No meters yet.</td></tr>`}</tbody>
    </table></div>
    <h2 style="margin:22px 0 10px;font-size:17px">Recent purchases</h2>
    <div class="table-wrap"><table><thead>${purchaseHead()}</thead><tbody>${purchaseRows(r.purchases)}</tbody></table></div>`);
  wireRows(main);
  const priceForm = main.querySelector('#price');
  if (priceForm) {
    priceForm.onsubmit = async (e) => {
      e.preventDefault();
      const err = main.querySelector('#price-err');
      const read = (id) => String(main.querySelector(id).value).trim().replace(/[₦,\s]/g, '');
      const a = read('#price-a');
      const b = read('#price-b');
      const body = {};
      if (a && Number(a) !== l.unitPrice) body.unitPrice = Number(a);
      if (b && Number(b) !== l.unitPriceB) body.unitPriceB = Number(b);
      if ([body.unitPrice, body.unitPriceB].some((v) => v !== undefined && !(v > 0))) return render(err, html`<div class="err-box">Enter prices as numbers, e.g. 230</div>`);
      if (!Object.keys(body).length) return render(err, html`<div class="err-box">Change a price first.</div>`);
      const btn = priceForm.querySelector('button[type=submit]');
      btn.disabled = true;
      try {
        await api(`/landlords/${id}/tariff`, { method: 'PUT', body });
        toast('Prices saved');
        await ownerDetail(main, id);
      } catch (ex) {
        render(err, html`<div class="err-box">${ex.message}</div>`);
        btn.disabled = false;
      }
    };
  }
  main.querySelectorAll('[data-dual]').forEach((btn) => {
    btn.onkeydown = (e) => e.stopPropagation();
    btn.onclick = async (e) => {
      e.stopPropagation(); // the row itself opens the meter
      const on = btn.dataset.on === '1';
      if (!confirm(on
        ? `Add a second power source (PO 2) to meter ${btn.dataset.dual}? The meter's accessory must be fitted. PO 2 starts as metered only; open the meter to sell it prepaid.`
        : `Remove the second power source (PO 2) from meter ${btn.dataset.dual}?`)) return;
      btn.disabled = true;
      try {
        await api(`/meters/${encodeURIComponent(btn.dataset.dual)}`, { method: 'PATCH', body: { dualSource: on } });
        toast(on ? 'PO 2 added' : 'PO 2 removed');
        await ownerDetail(main, id);
      } catch (ex) {
        toast(ex.message, true);
        btn.disabled = false;
      }
    };
  });
}

// Facility managers
const fmStatusPill = (s) => (s === 'active' ? html`<span class="pill ok">Active</span>` : html`<span class="pill warn">Invite sent</span>`);
const tenantCell = (m) => (m.kind === 'common'
  ? html`<span class="pill brand">Common meter</span><div class="muted">${m.commonLabel || 'Common areas'}</div>`
  : html`${[m.tenant.firstName, m.tenant.lastName].filter(Boolean).join(' ') || '-'}<div class="muted">${m.tenant.phone}</div>`);
const PAID_BY = { 'tenants (levy)': 'Tenants (per-kWh levy)', owner: 'Owner', 'facility manager': 'Facility manager service charge', 'not set': 'Not set yet' };
const planText = (p) => {
  if (!p) return 'No plan yet';
  if (p.type === 'levy') return `${p.label}: ${naira(p.levyPerKwh)} per kWh`;
  if (p.type === 'fm_charge') return `${p.label}: ${naira(p.fmMonthlyCharge)} a month per occupied flat`;
  if (p.type === 'mixed') return `${p.label}: owner pays below ${p.thresholdPercent}% occupancy, ${naira(p.levyPerKwh)} per kWh at or above`;
  return p.label;
};
const commonCard = (c) => html`<div class="card"><h2>${c.label}</h2><dl class="kv">
  ${c.property ? html`<dt>Owned by</dt><dd>All owners of <a href="#/properties/${c.property.id}">${c.property.name}</a></dd>` : ''}
  ${c.payee ? html`<dt>Money goes to</dt><dd>${c.payee.label}</dd>` : ''}
  <dt>Flats served</dt><dd>${c.servedMeters.length ? c.servedMeters.map((s, i) => html`${i ? ', ' : ''}<a href="#/meters/${s.meterId}">${s.apartment ? `Apt ${s.apartment}` : s.meterId}</a>${s.occupied ? '' : ' (empty)'}`) : '-'}</dd>
  <dt>Occupancy</dt><dd>${c.occupancy.occupied} of ${c.occupancy.served} (${Math.round(c.occupancy.percent)}%)</dd>
  <dt>Facility manager</dt><dd>${c.facilityManager ? html`<a href="#/facility-managers/${c.facilityManager.id}">${c.facilityManager.fullName}</a>` : 'Not assigned'}</dd>
  <dt>Plan</dt><dd>${planText(c.plan)}</dd>
  ${c.proposedPlan ? html`<dt>Proposed</dt><dd><span class="pill warn">Waiting for owner</span> ${planText(c.proposedPlan)}</dd>` : ''}
  <dt>Paid by now</dt><dd>${PAID_BY[c.paidBy] || humanize(c.paidBy)}</dd>
  <dt>Levy top-ups (30 days)</dt><dd>${c.last30Days.levyTopUps ? `${num(c.last30Days.levyTopUps)} · ${naira(c.last30Days.amount)} · ${num(c.last30Days.units)} kWh` : 'None'}</dd></dl></div>`;

// Properties (several owners)
const CHANGE_PILL = { pending: html`<span class="pill warn">Waiting</span>`, approved: html`<span class="pill ok">Approved</span>`, rejected: html`<span class="pill">Not approved</span>`, failed: html`<span class="pill bad">Failed</span>` };

async function propertiesList(main, _x, state = { page: 1, search: '' }) {
  const r = await api(`/properties?page=${state.page}&search=${encodeURIComponent(state.search)}`);
  render(main, html`
    <div class="page-head"><div><h1>Properties</h1><p>Buildings whose flats belong to several owners. The common meters belong to all of them; the main owner proposes changes (owners of more than half the flats approve) and decides where common-meter money goes. A facility manager is hired staff, not an owner.</p></div></div>
    <div class="toolbar"><input class="input" id="q" type="search" placeholder="Search name, address or manager" value="${state.search}"></div>
    <div class="table-wrap"><table>
      <thead><tr><th>Property</th><th>Main owner</th><th class="r">Owners</th><th class="r">Flats</th><th class="r">Common meters</th><th>Votes open</th><th>Created</th></tr></thead>
      <tbody>${r.data.length ? r.data.map((p) => html`<tr class="link" data-href="#/properties/${p.id}">
        <td><b>${p.name}</b><div class="muted">${p.address}</div></td><td><a href="#/owners/${p.managerId}">${p.managerName}</a></td>
        <td class="r num">${p.owners}</td><td class="r num">${p.flats}</td><td class="r num">${p.commonMeters}</td>
        <td>${p.pendingChanges ? html`<span class="pill warn">${p.pendingChanges}</span>` : '-'}</td><td>${date(p.createdAt)}</td></tr>`) : html`<tr><td colspan="7" class="empty">No properties yet.</td></tr>`}</tbody>
    </table></div>`);
  pager(main, r, (page) => propertiesList(main, null, { ...state, page }));
  wireRows(main);
  wireSearch(main, state.search, (search) => propertiesList(main, null, { page: 1, search }));
}

async function propertyDetail(main, id) {
  const r = await api(`/properties/${id}`);
  const p = r.property;
  render(main, html`
    <a class="crumb" href="#/properties">← Properties</a>
    <div class="page-head"><div><h1>${p.name}</h1><p>${p.address} · main owner ${p.manager ? html`<a href="#/owners/${p.manager.id}">${p.manager.fullName}</a>` : '-'} · created ${date(p.createdAt)}</p></div></div>
    <div class="grid g4">
      <div class="card kpi"><div class="label">Owners</div><div class="value">${p.owners.filter((o) => o.status === 'active').length}</div><div class="sub">${p.owners.filter((o) => o.status === 'invited').length} invited</div></div>
      <div class="card kpi"><div class="label">Flats</div><div class="value">${p.flats}</div><div class="sub">Majority: ${Math.floor(p.flats / 2) + 1}</div></div>
      <div class="card kpi"><div class="label">Common meters</div><div class="value">${r.commonMeters.length}</div></div>
      <div class="card kpi"><div class="label">Votes open</div><div class="value">${r.changes.filter((c) => c.status === 'pending').length}</div></div>
    </div>
    ${p.payee ? html`<div class="card" style="margin-top:16px"><h2>Common-meter money</h2><dl class="kv">
      <dt>Paid to</dt><dd>${p.payee.label}${p.payee.ready ? '' : html` <span class="pill bad">Account not set up</span>`}</dd>
      <dt>Tenants’ levy</dt><dd>${p.payee.levyTo === 'payee' ? 'Goes to the same account' : 'Stays with each flat’s owner'}</dd></dl></div>` : ''}
    <h2 style="margin:22px 0 10px;font-size:17px">Owners</h2>
    <div class="table-wrap"><table>
      <thead><tr><th>Owner</th><th>Email</th><th class="r">Flats</th><th>Status</th></tr></thead>
      <tbody>${p.owners.map((o) => html`<tr ${o.landlordId ? raw(`class="link" data-href="#/owners/${o.landlordId}"`) : ''}>
        <td><b>${o.name || '-'}</b>${o.isManager ? html` <span class="pill brand">Main owner</span>` : ''}</td><td>${o.email}</td>
        <td class="r num">${o.flats}</td><td>${o.status === 'active' ? html`<span class="pill ok">Joined</span>` : html`<span class="pill warn">Invited</span>`}</td></tr>`)}</tbody>
    </table></div>
    <h2 style="margin:22px 0 10px;font-size:17px">Common meters</h2>
    ${r.commonMeters.length ? html`<div class="grid g2">${r.commonMeters.map((m) => html`<div>
      <p class="muted" style="margin:0 0 6px"><a class="mono" href="#/meters/${m.meterId}">${m.meterId}</a></p>${commonCard(m.common)}
      ${m.common.ownerShares?.length ? html`<div class="card" style="margin-top:8px"><h2>Owners’ monthly shares</h2><dl class="kv">${m.common.ownerShares.map((x) => html`<dt>${x.owner} (${x.flats} flat${x.flats === 1 ? '' : 's'})</dt><dd>${naira(x.monthly)}${x.due ? html` · <span class="pill warn">owes ${naira(x.due)}</span>` : ''}</dd>`)}</dl></div>` : ''}</div>`)}</div>`
      : html`<p class="muted">No common meters yet.</p>`}
    <h2 style="margin:22px 0 10px;font-size:17px">Facility managers</h2>
    ${r.facilityManagers.length ? html`<div class="table-wrap"><table><thead><tr><th>Name</th><th>Email</th><th>Status</th></tr></thead><tbody>${r.facilityManagers.map((f) => html`<tr class="link" data-href="#/facility-managers/${f.id}"><td><b>${f.fullName}</b></td><td>${f.email}</td><td>${fmStatusPill(f.status)}</td></tr>`)}</tbody></table></div>` : html`<p class="muted">None.</p>`}
    <h2 style="margin:22px 0 10px;font-size:17px">Changes and votes</h2>
    <div class="table-wrap"><table>
      <thead><tr><th>Proposed</th><th>Change</th><th>By</th><th>Flats for / against</th><th>Status</th></tr></thead>
      <tbody>${r.changes.length ? r.changes.map((c) => html`<tr>
        <td>${dateTime(c.createdAt)}</td><td>${c.summary}${c.failureReason ? html`<div class="muted">${c.failureReason}</div>` : ''}</td><td>${c.proposedBy || '-'}</td>
        <td class="num">${c.flats.approve} / ${c.flats.reject} of ${c.flats.total}${c.votes.length ? html`<div class="muted" style="font-family:var(--font)">${c.votes.map((v) => `${v.owner}: ${v.approve ? 'yes' : 'no'}`).join(' · ')}</div>` : ''}</td>
        <td>${CHANGE_PILL[c.status] ?? c.status}</td></tr>`) : html`<tr><td colspan="5" class="empty">No changes yet.</td></tr>`}</tbody>
    </table></div>
    <h2 style="margin:22px 0 10px;font-size:17px">Flats</h2>
    <div class="table-wrap"><table>
      <thead><tr><th>Meter</th><th>Owner</th><th>Tenant</th><th>Status</th></tr></thead>
      <tbody>${r.flats.length ? r.flats.map((m) => html`<tr class="link" data-href="#/meters/${m.meterId}">
        <td class="mono">${m.meterId}<div class="muted" style="font-family:var(--font)">${m.apartment ? `Apt ${m.apartment}` : ''}</div></td>
        <td>${m.landlordName}</td><td>${tenantCell(m)}</td><td>${statusPill(m.status)}</td></tr>`) : html`<tr><td colspan="4" class="empty">No flats linked yet.</td></tr>`}</tbody>
    </table></div>`);
  wireRows(main);
}

async function fmList(main, _x, state = { page: 1, search: '' }) {
  const r = await api(`/facility-managers?page=${state.page}&search=${encodeURIComponent(state.search)}`);
  render(main, html`
    <div class="page-head"><div><h1>Facility managers</h1><p>Added by property owners. They get tamper codes and look after common meters (pool, security lights, lifts).</p></div></div>
    <div class="toolbar"><input class="input" id="q" type="search" placeholder="Search name, email, phone or owner" value="${state.search}"></div>
    <div class="table-wrap"><table>
      <thead><tr><th>Facility manager</th><th>Owner</th><th class="r">Common meters</th><th class="r">Tamper codes</th><th>Last code</th><th>Payout account</th><th>Status</th></tr></thead>
      <tbody>${r.data.length ? r.data.map((f) => html`<tr class="link" data-href="#/facility-managers/${f.id}">
        <td><b>${f.fullName}</b><div class="muted">${f.email} · ${f.phone}</div></td>
        <td><a href="#/owners/${f.landlordId}">${f.landlordName}</a></td>
        <td class="r num">${f.commonMeters}</td><td class="r num">${f.tamperCodes}</td><td>${dateTime(f.lastTamperCode)}</td>
        <td>${f.payoutAccount ? `${f.payoutAccount.bankName} ••••${f.payoutAccount.accountEnding}` : html`<span class="pill">Not set</span>`}</td>
        <td>${fmStatusPill(f.status)}</td></tr>`) : html`<tr><td colspan="7" class="empty">No facility managers yet.</td></tr>`}</tbody>
    </table></div>`);
  pager(main, r, (page) => fmList(main, null, { ...state, page }));
  wireRows(main);
  wireSearch(main, state.search, (search) => fmList(main, null, { page: 1, search }));
}

async function fmDetail(main, id) {
  const r = await api(`/facility-managers/${id}`);
  const f = r.facilityManager;
  render(main, html`
    <a class="crumb" href="#/facility-managers">← Facility managers</a>
    <div class="page-head"><div><h1>${f.fullName}</h1><p>${f.email} · ${f.phone} · added ${date(f.createdAt)}</p></div>
      <div style="display:flex;gap:6px;align-items:center">${fmStatusPill(f.status)}
        <button class="btn" type="button" id="fm-resend">${f.status === 'active' ? 'Email a new sign-in code' : 'Resend invite'}</button>
        ${me.role === 'owner' ? html`<button class="btn" type="button" id="fm-remove">Remove</button>` : ''}</div></div>
    <div class="grid g2">
      <div class="card"><h2>Property owner</h2>${r.landlord ? html`<dl class="kv"><dt>Name</dt><dd><a href="#/owners/${r.landlord.id}">${r.landlord.fullName}</a></dd><dt>Phone</dt><dd>${r.landlord.phone}</dd><dt>Email</dt><dd>${r.landlord.email}</dd></dl>` : html`<p class="muted">-</p>`}</div>
      <div class="card"><h2>Payout account</h2>${f.payoutAccount ? html`<dl class="kv">
        <dt>Bank</dt><dd>${f.payoutAccount.bankName}</dd><dt>Account</dt><dd class="mono">••••${f.payoutAccount.accountEnding}</dd>
        <dt>Paid out</dt><dd>${PAYOUT_LABEL[f.payoutSchedule] || 'Daily'}</dd><dt>Verified</dt><dd>${date(f.bankVerifiedAt)}</dd></dl>`
        : html`<p class="muted">Not set. Tenants can't pay a facility service charge until it is.</p>`}</div>
    </div>
    <h2 style="margin:22px 0 10px;font-size:17px">Common meters</h2>
    ${r.commonMeters.length ? html`<div class="grid g2">${r.commonMeters.map((m) => html`<div>
      <p class="muted" style="margin:0 0 6px"><a class="mono" href="#/meters/${m.meterId}">${m.meterId}</a> · ${m.address}</p>${commonCard(m.common)}</div>`)}</div>`
      : html`<p class="muted">No common meters assigned.</p>`}
    <h2 style="margin:22px 0 10px;font-size:17px">Tamper codes issued</h2>
    <div class="table-wrap"><table>
      <thead><tr><th>When</th><th>Meter</th><th>Token</th><th>Reason</th><th>Delivery</th></tr></thead>
      <tbody>${r.tamperTokens.length ? r.tamperTokens.map((t) => html`<tr>
        <td>${dateTime(t.createdAt)}</td><td><a class="mono" href="#/meters/${t.meterId}">${t.meterId}</a></td><td class="mono">${fmtToken(t.token)}</td>
        <td>${t.reason}</td><td>${humanize(t.delivery)}</td></tr>`) : html`<tr><td colspan="5" class="empty">None yet.</td></tr>`}</tbody>
    </table></div>
    <h2 style="margin:22px 0 10px;font-size:17px">Payments (common-meter power and facility charges)</h2>
    <div class="table-wrap"><table><thead>${purchaseHead()}</thead><tbody>${purchaseRows(r.purchases)}</tbody></table></div>`);
  main.querySelector('#fm-resend').onclick = async (e) => {
    e.target.disabled = true;
    try {
      await api(`/facility-managers/${f.id}/resend`, { method: 'POST' });
      toast(`New code emailed to ${f.email}`);
    } catch (err) {
      toast(err.message, true);
    } finally {
      e.target.disabled = false;
    }
  };
  const remove = main.querySelector('#fm-remove');
  if (remove) remove.onclick = async () => {
    if (!confirm(`Remove ${f.fullName} as facility manager? They are signed out and their common meters become unassigned. The owner is notified.`)) return;
    try {
      await api(`/facility-managers/${f.id}`, { method: 'DELETE' });
      toast('Facility manager removed');
      location.hash = '#/facility-managers';
    } catch (err) {
      toast(err.message, true);
    }
  };
}

// Meters
async function metersList(main, _x, state = { page: 1, search: '', mode: '', status: '' }) {
  const q = new URLSearchParams({ page: state.page, search: state.search, mode: state.mode, status: state.status });
  const r = await api(`/meters?${q}`);
  const opt = (v, label, cur) => html`<option value="${v}" ${v === cur ? raw('selected') : ''}>${label}</option>`;
  render(main, html`
    <div class="page-head"><div><h1>Meters</h1><p>Every meter, its tenant and owner.</p></div></div>
    <div class="toolbar">
      <input class="input" id="q" type="search" placeholder="Search meter, address, tenant or owner" value="${state.search}">
      <select class="input" id="mode" style="width:auto">${opt('', 'All modes', state.mode)}${opt('ota', 'GPRS', state.mode)}${opt('manual', 'Manual token', state.mode)}</select>
      <select class="input" id="status" style="width:auto">${opt('', 'Any status', state.status)}${opt('active', 'Active', state.status)}${opt('invited', 'Invited', state.status)}</select>
    </div>
    <div class="table-wrap"><table>
      <thead><tr><th>Meter</th><th>Owner</th><th>Tenant</th><th>Mode</th><th>Status</th><th class="r">Spent</th><th>Last purchase</th></tr></thead>
      <tbody>${r.data.length ? r.data.map((m) => html`<tr class="link" data-href="#/meters/${m.meterId}">
        <td class="mono">${m.meterId}<div class="muted" style="font-family:var(--font)">${m.address}${m.apartment ? `, Apt ${m.apartment}` : ''}</div></td>
        <td>${m.landlordName}</td><td>${tenantCell(m)}</td>
        <td>${modePill(m.deliveryMode)} ${sourcesPill(m)}</td><td>${statusPill(m.status)} ${m.relayState.startsWith('disconnect') ? html`<span class="pill bad">Off</span>` : ''}</td>
        <td class="r num">${nairaWhole(m.spent)}</td><td>${date(m.lastPurchase)}</td></tr>`) : html`<tr><td colspan="7" class="empty">No meters match.</td></tr>`}</tbody>
    </table></div>`);
  pager(main, r, (page) => metersList(main, null, { ...state, page }));
  wireRows(main);
  wireSearch(main, state.search, (search) => metersList(main, null, { ...state, page: 1, search }));
  main.querySelector('#mode').onchange = (e) => metersList(main, null, { ...state, page: 1, mode: e.target.value });
  main.querySelector('#status').onchange = (e) => metersList(main, null, { ...state, page: 1, status: e.target.value });
}

async function meterDetail(main, meterId) {
  const [r, t] = await Promise.all([
    api(`/meters/${encodeURIComponent(meterId)}`),
    api(`/service-tokens?meterId=${encodeURIComponent(meterId)}`),
  ]);
  const m = r.meter;
  const live = r.live;
  const tamper = t.data;
  render(main, html`
    <a class="crumb" href="#/meters">← Meters</a>
    <div class="page-head"><div><h1 class="mono" style="font-size:24px">${m.meterId}</h1><p>${m.address}${m.apartment ? `, Apt ${m.apartment}` : ''}</p></div>
      <div style="display:flex;gap:6px">${modePill(m.deliveryMode)} ${sourcesPill(m)} ${statusPill(m.status)}</div></div>
    <div class="grid g3">
      ${r.common ? commonCard(r.common) : html`<div class="card"><h2>Tenant</h2><dl class="kv">
        <dt>Name</dt><dd>${[m.tenant.firstName, m.tenant.lastName].filter(Boolean).join(' ') || '-'}</dd>
        <dt>Phone</dt><dd>${m.tenant.phone}</dd><dt>Email</dt><dd>${m.tenant.email || '-'}</dd>
        <dt>Connected</dt><dd>${m.acceptedAt ? date(m.acceptedAt) : 'Not yet'}</dd>
        <dt>Debt</dt><dd>${m.debt ? `${naira(m.debt)} · ${m.debtRecoveryPercent}% per purchase` : 'None'}</dd>
        ${r.servedBy ? html`<dt>Common meter</dt><dd><a href="#/meters/${r.servedBy.meterId}">${r.servedBy.label}</a></dd>` : ''}</dl></div>`}
      <div class="card"><h2>Owner</h2>${r.landlord ? html`<dl class="kv"><dt>Name</dt><dd><a href="#/owners/${r.landlord.id}">${r.landlord.fullName}</a></dd><dt>Phone</dt><dd>${r.landlord.phone}</dd><dt>Email</dt><dd>${r.landlord.email}</dd></dl>` : html`<p class="muted">-</p>`}</div>
      <div class="card"><h2>Meter link</h2>${m.deliveryMode === 'manual' ? html`<p class="muted">Manual-token meter. It has no GPRS link, so there are no live readings.</p>` : live ? html`<dl class="kv">
        <dt>Connection</dt><dd>${live.online ? html`<span class="pill ok">Online</span>` : html`<span class="pill warn">Offline</span>`}</dd>
        <dt>Last seen</dt><dd>${dateTime(live.lastSeen)}</dd><dt>Voltage</dt><dd>${live.volts == null ? '-' : live.volts.toFixed(0) + ' V'}</dd>
        <dt>Current</dt><dd>${live.amps == null ? '-' : live.amps.toFixed(1) + ' A'}</dd><dt>Load</dt><dd>${live.kw == null ? '-' : live.kw.toFixed(2) + ' kW'}</dd>
        <dt>Supply</dt><dd>${humanize(m.relayState)}</dd>
        <dt>Meter reports</dt><dd>${live.alarms?.length ? live.alarms.join(' · ') : '-'}</dd></dl>` : html`<p class="muted">Couldn’t reach the meter head-end.</p>`}</div>
    </div>
    <div class="card" style="margin-top:14px"><div style="display:flex;gap:12px;align-items:center;flex-wrap:wrap">
      <div style="flex:1;min-width:220px"><h2 style="margin:0">Service tokens</h2><p class="muted" style="margin:4px 0 0">${tamper.length ? html`Last: ${tamper[0].kindLabel}${tamper[0].maximumPower ? ` (${num(tamper[0].maximumPower)} W)` : ''}, <span class="mono">${fmtToken(tamper[0].token)}</span>, ${dateTime(tamper[0].createdAt)} by ${tamper[0].by || 'unknown'}` : 'No service tokens issued for this meter yet.'}</p></div>
      ${me.role === 'owner' ? html`<a class="btn" href="#/service-tokens?meter=${m.meterId}">${icon('shield')} Issue a token</a>` : ''}
      <button class="btn" type="button" id="he-load">Head-end token records</button>
    </div><div id="he-out"></div></div>
    ${r.balance ? html`<div class="card" style="margin-top:14px"><h2 style="margin:0 0 6px">Units left</h2>
      <p style="margin:0 0 6px"><b style="font-size:20px">${r.balance.kwh == null ? '—' : `${r.balance.kwh} kWh`}</b>
        <span class="muted">${r.balance.anchorAt ? `counted from ${r.balance.anchorKwh} kWh on the meter at ${dateTime(r.balance.anchorAt)}` : 'estimated from purchases and usage'}</span></p>
      <p class="muted" style="margin:0 0 10px">If this doesn’t match the meter, enter the units shown on the meter’s display now. smeter then counts forward from it: plus tokens bought, less what the meter uses. The tenant’s app updates too.</p>
      <div id="bal-err"></div>
      ${me.role === 'owner' && m.status !== 'removed' ? html`<form id="bal" novalidate style="display:flex;gap:10px;align-items:end;flex-wrap:wrap">
        <div class="field" style="margin:0"><label for="bal-kwh">Units on the meter display (kWh)</label><input class="input mono" id="bal-kwh" inputmode="decimal" required style="width:160px"></div>
        <button class="btn primary" type="submit">Set units left</button>
        ${r.balance.anchorAt ? html`<button class="btn" type="button" id="bal-clear">Go back to the estimate</button>` : ''}</form>` : ''}
    </div>` : ''}
    <div class="card" style="margin-top:14px"><h2 style="margin:0 0 6px">Meter settings</h2>
      <p class="muted" style="margin:0 0 10px">Write one setting on the meter over GPRS, by the head-end’s protocol id for that setting (from the Geni console’s setting list). For advanced use.</p>
      <div id="st-err"></div>
      ${me.role === 'owner' && m.status !== 'removed' ? html`<form id="st" novalidate class="grid g3" style="align-items:end">
        <div class="field" style="margin:0"><label for="st-pid">Protocol id</label><input class="input mono" id="st-pid" inputmode="numeric" required></div>
        <div class="field" style="margin:0"><label for="st-data">Value</label><input class="input mono" id="st-data" maxlength="500"></div>
        <div class="field" style="margin:0"><label for="st-reason">Reason</label><input class="input" id="st-reason" maxlength="200" required></div>
        <button class="btn primary" type="submit">Send setting</button></form>` : ''}
      <div id="st-list" style="margin-top:10px"><p class="muted">Loading settings sent to this meter…</p></div>
    </div>
    <div class="card" style="margin-top:14px"><h2 style="margin:0 0 6px">Power sources</h2>
      <div id="src-err"></div>
      ${me.role === 'owner' && m.status !== 'removed' ? html`<form id="src" novalidate>
        <label class="check"><input type="checkbox" id="src-dual" ${m.dualSource ? raw('checked') : ''}> Two power sources (meter accessory fitted)</label>
        <div id="src-more" ${m.dualSource ? '' : raw('hidden')}>
          <div class="grid g2"><div class="field"><label for="src-a">Main supply name</label><input class="input" id="src-a" maxlength="24" value="${m.sources[0].label}"></div>
          <div class="field"><label for="src-b">Second source name</label><input class="input" id="src-b" maxlength="24" value="${m.dualSource ? m.sources[1].label : 'PO 2'}"></div></div>
          <label class="check"><input type="checkbox" id="src-prepaid" ${m.dualSource && m.sources[1].prepaid ? raw('checked') : ''}> Sell the second source as prepaid units (needs a second price set by the owner)</label>
        </div>
        <button class="btn primary" type="submit" style="margin-top:10px">Save power sources</button></form>`
        : html`<p class="muted" style="margin:4px 0 0">${m.dualSource ? m.sources.map((s) => `${s.label}${s.prepaid ? ' (prepaid)' : ' (metered only)'}`).join(' + ') : 'One power source.'}${me.role === 'owner' ? '' : ' Only account owners can change this.'}</p>`}
    </div>
    <h2 style="margin:22px 0 10px;font-size:17px">Purchases</h2>
    <div class="table-wrap"><table><thead>${purchaseHead(false)}</thead><tbody>${purchaseRows(r.purchases, { showMeter: false })}</tbody></table></div>`);
  // Head-end token records (loaded on demand: several head-end calls).
  const heLoad = main.querySelector('#he-load');
  if (heLoad) heLoad.onclick = async () => {
    heLoad.disabled = true;
    render(main.querySelector('#he-out'), html`<p class="muted" style="margin:10px 0 0">Loading from the head-end…</p>`);
    try {
      const { records } = await api(`/meters/${encodeURIComponent(m.meterId)}/head-end-tokens`);
      const KINDS = [['credit', 'Credit (PO 1)'], ['credit_s2', 'Credit (PO 2)'], ['clear_credit', 'Clear credit'], ['clear_tamper', 'Clear tamper'], ['power_limit', 'Power limit']];
      const rows = KINDS.flatMap(([k, label]) => (Array.isArray(records[k]) ? records[k] : []).map((x) => ({ ...x, label })))
        .sort((a, b) => String(b.at).localeCompare(String(a.at)));
      const failed = KINDS.filter(([k]) => records[k] && !Array.isArray(records[k])).map(([, label]) => label);
      render(main.querySelector('#he-out'), html`<div class="table-wrap" style="margin-top:12px"><table><thead><tr><th>Type</th><th>Receipt</th><th>Token</th><th class="r">Units / limit</th><th>Issued</th></tr></thead>
        <tbody>${rows.length ? rows.map((x) => html`<tr><td>${x.label}</td><td class="mono">${x.receiptId ?? '-'}</td><td class="mono">${x.token ? fmtToken(x.token) : '-'}</td><td class="r num">${x.maximumPower != null ? `${num(x.maximumPower)} W` : x.units != null ? `${x.units} kWh` : '-'}</td><td>${x.at ?? '-'}${x.by ? ` · ${x.by}` : ''}</td></tr>`)
          : html`<tr><td colspan="5" class="muted">The head-end has no tokens on record for this meter.</td></tr>`}</tbody></table></div>
        ${failed.length ? html`<p class="muted" style="margin:6px 0 0">Couldn’t read: ${failed.join(', ')}.</p>` : ''}
        <p class="muted" style="margin:6px 0 0">Head-end times are West Africa Time.</p>`);
    } catch (err) {
      render(main.querySelector('#he-out'), html`<div class="err-box" style="margin-top:10px">${err.message}</div>`);
    }
    heLoad.disabled = false;
  };
  // Meter setting tasks.
  const stStatus = (st) => ({ pending: html`<span class="pill warn">Waiting for meter</span>`, success: html`<span class="pill ok">Applied</span>`, failed: html`<span class="pill bad">Failed</span>` })[st] ?? st;
  const loadSettings = async () => {
    try {
      const { data } = await api(`/meters/${encodeURIComponent(m.meterId)}/setting-tasks`);
      render(main.querySelector('#st-list'), data.length ? html`<div class="table-wrap"><table><thead><tr><th>Protocol id</th><th>Value</th><th>Reason</th><th>Status</th><th>By</th><th>When</th></tr></thead>
        <tbody>${data.map((t) => html`<tr><td class="mono">${t.protocolId}</td><td class="mono">${t.data || '-'}</td><td>${t.reason}</td><td>${stStatus(t.status)}</td><td>${t.by || '-'}</td><td>${dateTime(t.createdAt)}</td></tr>`)}</tbody></table></div>`
        : html`<p class="muted">No settings sent to this meter from smeter yet.</p>`);
    } catch (err) {
      render(main.querySelector('#st-list'), html`<div class="err-box">${err.message}</div>`);
    }
  };
  loadSettings();
  const st = main.querySelector('#st');
  if (st) st.onsubmit = async (e) => {
    e.preventDefault();
    const protocolId = st.querySelector('#st-pid').value.trim();
    const data = st.querySelector('#st-data').value.trim();
    const reason = st.querySelector('#st-reason').value.trim();
    render(main.querySelector('#st-err'), html``);
    if (!confirm(`Send setting ${protocolId}${data ? ` = ${data}` : ''} to meter ${m.meterId}? It changes the meter's configuration.`)) return;
    const btn = st.querySelector('button[type=submit]');
    btn.disabled = true;
    try {
      await api(`/meters/${encodeURIComponent(m.meterId)}/setting-tasks`, { method: 'POST', body: { protocolId, data, reason } });
      toast('Setting sent to the meter');
      st.reset();
      await loadSettings();
    } catch (err) {
      render(main.querySelector('#st-err'), html`<div class="err-box">${err.message}</div>`);
    }
    btn.disabled = false;
  };
  const balSave = async (kwh) => {
    try {
      await api(`/meters/${encodeURIComponent(m.meterId)}/balance`, { method: 'PUT', body: { kwh } });
      toast(kwh == null ? 'Back to the estimate' : 'Units left updated');
      await meterDetail(main, m.meterId);
    } catch (err) {
      render(main.querySelector('#bal-err'), html`<div class="err-box">${err.message}</div>`);
    }
  };
  const bal = main.querySelector('#bal');
  if (bal) {
    bal.onsubmit = (e) => {
      e.preventDefault();
      const v = Number(String(main.querySelector('#bal-kwh').value).replace(',', '.'));
      if (!Number.isFinite(v) || v < 0) return render(main.querySelector('#bal-err'), html`<div class="err-box">Enter the units shown on the meter, e.g. 12.5</div>`);
      balSave(v);
    };
  }
  const balClear = main.querySelector('#bal-clear');
  if (balClear) balClear.onclick = () => balSave(null);
  const src = main.querySelector('#src');
  if (src) {
    const dual = src.querySelector('#src-dual');
    dual.onchange = () => { src.querySelector('#src-more').hidden = !dual.checked; };
    src.onsubmit = async (e) => {
      e.preventDefault();
      const btn = src.querySelector('button[type=submit]');
      btn.disabled = true;
      render(main.querySelector('#src-err'), html``);
      const body = { dualSource: dual.checked };
      if (dual.checked) {
        body.sourceALabel = src.querySelector('#src-a').value.trim() || 'PO 1';
        body.sourceBLabel = src.querySelector('#src-b').value.trim() || 'PO 2';
      }
      body.sourceBPrepaid = dual.checked && src.querySelector('#src-prepaid').checked;
      try {
        await api(`/meters/${encodeURIComponent(m.meterId)}`, { method: 'PATCH', body });
        await meterDetail(main, m.meterId);
      } catch (err) {
        render(main.querySelector('#src-err'), html`<div class="err-box">${err.message}</div>`);
        btn.disabled = false;
      }
    };
  }
}

// Clear-tamper tokens
const fmtToken = (t) => String(t ?? '').replace(/(\d{4})(?=\d)/g, '$1 ');

const SERVICE_KIND_OPTIONS = [
  ['clear_tamper', 'Clear tamper', 'Switches off the meter’s tamper alarm (for example after its cover was opened).'],
  ['clear_credit', 'Clear credit (PO 1)', 'Wipes all credit left on the meter’s main register. The tenant loses those units.'],
  ['clear_credit_s2', 'Clear credit (PO 2)', 'Wipes all credit left on the PO 2 register of a two-option meter.'],
  ['power_limit', 'Power limit', 'Caps the load the meter allows. Above it the meter cuts supply.'],
];
const deliveryLabel = (d) => ({ manual: 'Key in on meter', ota_queued: html`<span class="pill warn">Sending</span>`, ota_delivered: html`<span class="pill ok">Loaded</span>`, ota_failed: html`<span class="pill bad">Not loaded</span>` })[d] ?? d;

async function serviceTokens(main, prefill = '', prefillKind = '') {
  const startKind = prefillKind || (location.hash.startsWith('#/tamper-tokens') ? 'clear_tamper' : 'clear_tamper');
  const r = await api('/service-tokens');
  const canMake = me.role === 'owner';
  render(main, html`
    <div class="page-head"><div><h1>Service tokens</h1><p>Tokens the smeter team issues to fix a meter: clear a tamper alarm, clear the credit on PO 1 or PO 2, or set a power limit. Each one is keyed in on the meter, or sent to it over GPRS.</p></div></div>
    <div class="grid g2" style="align-items:start">
      ${canMake ? html`<form class="card" id="tt" novalidate><h2>Issue a token</h2>
        <div id="tt-err"></div>
        <div class="field"><label for="tt-kind">Token</label><select class="input" id="tt-kind">${SERVICE_KIND_OPTIONS.map(([k, label]) => html`<option value="${k}" ${k === startKind ? raw('selected') : ''}>${label}</option>`)}</select><div class="hint" id="tt-kind-hint" style="margin:4px 0 0"></div></div>
        <div class="field"><label for="tt-meter">Meter number</label><input class="input mono" id="tt-meter" inputmode="numeric" autocomplete="off" required value="${prefill || ''}"><div class="hint" style="margin:4px 0 0">Any meter on the metering platform, whether or not it's been added to smeter.</div></div>
        <div class="field" id="tt-power-field" hidden><label for="tt-power">Power limit (watts)</label><input class="input" id="tt-power" type="number" min="100" max="200000" step="100" placeholder="e.g. 5000 for 5 kW"><div class="hint" style="margin:4px 0 0">The meter reports its own limit in watts (23000 = 23 kW).</div></div>
        <div class="field"><label for="tt-reason">Reason</label><input class="input" id="tt-reason" maxlength="200" required placeholder="e.g. Cover opened during installation"></div>
        <label class="check"><input type="checkbox" id="tt-send"> Also send it to the meter over GPRS</label>
        <button class="btn primary" type="submit" style="margin-top:10px">${icon('shield')} Issue token</button>
        <div id="tt-out"></div></form>`
        : html`<div class="card"><p class="muted">Only account owners can issue service tokens.</p></div>`}
      <div class="table-wrap"><table><thead><tr><th>Meter</th><th>Token</th><th>Type</th><th>Reason</th><th>Delivery</th><th>By</th><th>When</th></tr></thead>
        <tbody>${r.data.length ? r.data.map((t) => html`<tr><td class="mono"><a href="#/meters/${t.meterId}">${t.meterId}</a></td><td class="mono">${fmtToken(t.token)}</td><td>${t.kindLabel}${t.maximumPower ? ` · ${num(t.maximumPower)} W` : ''}</td><td>${t.reason}</td><td>${deliveryLabel(t.delivery)}</td><td>${t.by || '-'}</td><td>${dateTime(t.createdAt)}</td></tr>`)
          : html`<tr><td colspan="7" class="muted">No service tokens yet.</td></tr>`}</tbody></table></div>
    </div>`);
  const form = main.querySelector('#tt');
  if (!form) return;
  const kindSel = form.querySelector('#tt-kind');
  const syncKind = () => {
    const opt = SERVICE_KIND_OPTIONS.find(([k]) => k === kindSel.value);
    render(form.querySelector('#tt-kind-hint'), html`${opt[2]}`);
    form.querySelector('#tt-power-field').hidden = kindSel.value !== 'power_limit';
  };
  kindSel.onchange = syncKind;
  syncKind();
  form.onsubmit = async (e) => {
    e.preventDefault();
    const kind = kindSel.value;
    const label = SERVICE_KIND_OPTIONS.find(([k]) => k === kind)[1];
    const meterId = form.querySelector('#tt-meter').value.trim();
    const reason = form.querySelector('#tt-reason').value.trim();
    const maximumPower = kind === 'power_limit' ? Number(form.querySelector('#tt-power').value) : undefined;
    const sendToMeter = form.querySelector('#tt-send').checked;
    render(main.querySelector('#tt-err'), html``);
    const warn = kind.startsWith('clear_credit') ? '\n\nThis wipes the credit on the meter once applied. The tenant loses those units.' : '';
    if (!confirm(`Issue a ${label} token for meter ${meterId}${sendToMeter ? ' and send it to the meter' : ''}?${warn}`)) return;
    const btn = form.querySelector('button[type=submit]');
    btn.disabled = true;
    try {
      const { serviceToken: t } = await api('/service-tokens', { method: 'POST', body: { kind, meterId, reason, maximumPower, sendToMeter } });
      await serviceTokens(main, '', kind);
      render(main.querySelector('#tt-out') ?? main, html`<div class="card" style="margin-top:14px;background:var(--brand-soft, #eef4ff)">
        <div class="muted">${t.kindLabel} token for meter <b class="mono">${t.meterId}</b>${t.maximumPower ? ` (${num(t.maximumPower)} W)` : ''}</div>
        <div class="mono" style="font-size:24px;letter-spacing:1px;margin:8px 0">${fmtToken(t.token)}</div>
        <button class="btn" type="button" id="tt-copy">Copy token</button>
        <p class="muted" style="margin:8px 0 0">${t.delivery === 'ota_queued' ? 'It is being sent to the meter; the Delivery column shows when the meter loads it. It can also be keyed in.' : 'Key it in on the meter (or its remote) to apply it.'}</p></div>`);
      const copy = main.querySelector('#tt-copy');
      if (copy) copy.onclick = async () => { await navigator.clipboard.writeText(t.token); toast('Token copied'); };
      toast(`${t.kindLabel} token issued`);
    } catch (err) {
      btn.disabled = false;
      render(main.querySelector('#tt-err'), html`<div class="err-box">${err.message}</div>`);
    }
  };
}

// Purchases
async function purchasesList(main, _x, state = { page: 1, status: '' }) {
  const r = await api(`/purchases?page=${state.page}&status=${state.status}`);
  const statuses = ['', 'vended', 'pending', 'paid', 'failed', 'abandoned'];
  render(main, html`
    <div class="page-head"><div><h1>Purchases</h1><p>Every power purchase, newest first.</p></div></div>
    <div class="toolbar"><select class="input" id="status" style="width:auto">${statuses.map((s) => html`<option value="${s}" ${s === state.status ? raw('selected') : ''}>${s ? humanize(s) : 'All statuses'}</option>`)}</select></div>
    <div class="table-wrap"><table><thead>${purchaseHead()}</thead><tbody>${purchaseRows(r.data)}</tbody></table></div>`);
  pager(main, r, (page) => purchasesList(main, null, { ...state, page }));
  main.querySelector('#status').onchange = (e) => purchasesList(main, null, { page: 1, status: e.target.value });
}

// Leads & sign-ups
async function leadsList(main, _x, state = { page: 1 }) {
  const r = await api(`/leads?page=${state.page}`);
  const statuses = ['new', 'contacted', 'surveyed', 'onboarded', 'closed'];
  render(main, html`
    <div class="page-head"><div><h1>Owner leads</h1><p>Site-survey requests from the property-owner page.</p></div>
      <a class="btn" href="${SITE}/owners#survey" target="_blank" rel="noopener">View form ↗</a></div>
    <div class="table-wrap"><table>
      <thead><tr><th>Received</th><th>Contact</th><th>Property</th><th>Message</th><th>Status</th><th>Note</th></tr></thead>
      <tbody>${r.data.length ? r.data.map((l) => html`<tr data-id="${l.id}">
        <td>${dateTime(l.createdAt)}</td>
        <td><b>${l.fullName}</b><div><a href="tel:${l.phone}">${l.phone}</a></div>${l.email ? html`<div><a href="mailto:${l.email}">${l.email}</a></div>` : ''}</td>
        <td>${l.city || '-'}<div class="muted">${l.propertyType ? humanize(l.propertyType) : ''}${l.units ? ` · ${l.units} units` : ''}</div></td>
        <td style="max-width:260px">${l.message || '-'}</td>
        <td><select class="input lead-status" style="width:auto">${statuses.map((s) => html`<option value="${s}" ${s === l.status ? raw('selected') : ''}>${humanize(s)}</option>`)}</select></td>
        <td><textarea class="input lead-note" rows="2" placeholder="Add a note">${l.note || ''}</textarea></td></tr>`) : html`<tr><td colspan="6" class="empty">No leads yet. They’ll appear here when owners book a survey on the website.</td></tr>`}</tbody>
    </table></div>`);
  pager(main, r, (page) => leadsList(main, null, { page }));
  main.querySelectorAll('tr[data-id]').forEach((tr) => {
    const id = tr.dataset.id;
    const save = async (body) => {
      try {
        await api(`/leads/${id}`, { method: 'PATCH', body });
        toast('Lead updated');
      } catch (e) {
        toast(e.message, true);
      }
    };
    tr.querySelector('.lead-status').onchange = (e) => save({ status: e.target.value });
    tr.querySelector('.lead-note').onchange = (e) => save({ note: e.target.value });
  });
}

async function signupsList(main) {
  const r = await api('/notify-requests');
  render(main, html`
    <div class="page-head"><div><h1>App sign-ups</h1><p>People who asked to be told when the app is in the stores.</p></div>
      <button class="btn" id="csv" ${r.data.length ? '' : raw('disabled')}>Export CSV</button></div>
    <div class="table-wrap"><table><thead><tr><th>Contact</th><th>Phone type</th><th>Signed up</th></tr></thead>
      <tbody>${r.data.length ? r.data.map((s) => html`<tr><td>${s.contact}</td><td>${humanize(s.platform)}</td><td>${dateTime(s.createdAt)}</td></tr>`) : html`<tr><td colspan="3" class="empty">No sign-ups yet.</td></tr>`}</tbody></table></div>`);
  main.querySelector('#csv').onclick = () => {
    const rows = [['contact', 'platform', 'signed_up'], ...r.data.map((s) => [s.contact, s.platform, s.createdAt])];
    const csv = rows.map((row) => row.map((c) => `"${String(c).replace(/"/g, '""')}"`).join(',')).join('\n');
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv' }));
    a.download = 'smeter-app-signups.csv';
    a.click();
    URL.revokeObjectURL(a.href);
  };
}

// Content editor
const LONG_KEYS = /^(body|intro|mission|caption|a|comingSoonBody|formBody|formSuccess|note|message|label)$/;
const SELECTS = {
  'announcement.tone': ['info', 'success', 'warn', 'danger'],
  'announcement.audience': ['all', 'tenants', 'owners'],
};
const HINTS = {
  'home.body': 'Wrap words in **double asterisks** to make them bold.',
  'home.headline': 'Four short lines (about 10 characters each). Longer lines make the whole headline shrink.',
  'product.headline': 'Keep each line short. Every item is one line of the big headline.',
  'company.headline': 'Keep each line short. Every item is one line of the big headline.',
  'owners.headline': 'Keep each line short. Every item is one line of the big headline.',
  'download.androidUrl': 'Google Play listing URL. Leave empty to show “coming soon” and collect sign-ups.',
  'download.iosUrl': 'App Store listing URL. Leave empty to show “coming soon”.',
  'announcement.enabled': 'Shows a banner on the app’s home screen.',
  'buy.presets': 'Quick-pick amounts (₦) on the Buy power screen.',
};

function contentEditor(main, key) {
  const label = key === 'site' ? 'Website' : 'Mobile app';
  let doc;
  let version;
  let saved;
  let history = [];

  const imgUrl = (u) => (!u ? '' : u.startsWith('/uploads/') ? API + u : u.startsWith('assets/') ? `${SITE}/${u}` : u);
  const get = (path) => path.reduce((o, k) => o?.[k], doc);
  const set = (path, value) => {
    const parent = get(path.slice(0, -1));
    parent[path[path.length - 1]] = value;
    updateBar();
  };
  const dirty = () => JSON.stringify(doc) !== saved;
  const pathStr = (path) => path.filter((p) => typeof p === 'string').join('.');

  function field(path, value, { isImage = false } = {}) {
    const k = path[path.length - 1];
    const id = `f-${path.join('-')}`;
    const name = typeof k === 'number' ? `Item ${k + 1}` : humanize(k);
    const hint = HINTS[pathStr(path)] ? html`<div class="hint">${HINTS[pathStr(path)]}</div>` : '';
    const p = esc(JSON.stringify(path));
    if (typeof value === 'boolean') {
      return html`<div class="field"><label style="display:flex;gap:8px;align-items:center;font-size:14px"><input type="checkbox" id="${id}" data-path="${raw(p)}" data-kind="bool" ${value ? raw('checked') : ''}> ${name}</label></div>${hint}`;
    }
    if (typeof value === 'number') {
      return html`<div class="field"><label for="${id}">${name}</label><input class="input" type="number" id="${id}" data-path="${raw(p)}" data-kind="num" value="${value}"></div>${hint}`;
    }
    if (isImage) {
      return html`<div class="img-field"><div class="thumb" style="background-image:url('${imgUrl(value)}')"></div><div>
        <label for="${id}" style="font-size:12.5px;font-weight:600;color:var(--ink-soft)">${name}</label>
        <div class="row"><input class="input" id="${id}" data-path="${raw(p)}" data-kind="img" value="${value}"><button class="btn sm" type="button" data-upload="${raw(p)}">Upload</button></div></div></div>`;
    }
    const sel = SELECTS[pathStr(path)];
    if (sel) {
      return html`<div class="field"><label for="${id}">${name}</label><select class="input" id="${id}" data-path="${raw(p)}">${sel.map((o) => html`<option ${o === value ? raw('selected') : ''}>${o}</option>`)}</select></div>${hint}`;
    }
    const long = LONG_KEYS.test(String(k)) || String(value).length > 70;
    return long
      ? html`<div class="field"><label for="${id}">${name}</label><textarea class="input" id="${id}" data-path="${raw(p)}" rows="${Math.min(6, Math.ceil(String(value).length / 70) + 1)}">${value}</textarea></div>${hint}`
      : html`<div class="field"><label for="${id}">${name}</label><input class="input" id="${id}" data-path="${raw(p)}" value="${value}"></div>${hint}`;
  }

  function node(path, value, ctx = {}) {
    const k = path[path.length - 1];
    if (Array.isArray(value)) {
      const p = esc(JSON.stringify(path));
      const title = html`<div class="obj-title">${humanize(k)}</div>${HINTS[pathStr(path)] ? html`<div class="hint" style="margin:0 0 8px">${HINTS[pathStr(path)]}</div>` : ''}`;
      if (value.every((v) => typeof v !== 'object')) {
        return html`${title}<div class="str-list">${value.map((v, i) => html`<div class="row">${typeof v === 'number'
          ? html`<input class="input" type="number" data-path="${raw(esc(JSON.stringify([...path, i])))}" data-kind="num" value="${v}">`
          : html`<input class="input" data-path="${raw(esc(JSON.stringify([...path, i])))}" value="${v}">`}
          <button class="btn sm" type="button" data-del="${raw(esc(JSON.stringify([...path, i])))}" aria-label="Remove">✕</button></div>`)}
          <div><button class="btn sm" type="button" data-add="${raw(p)}">+ Add</button></div></div>`;
      }
      return html`${title}${value.map((item, i) => html`<div class="arr-item"><div class="arr-num">#${i + 1}</div>
        <div class="arr-tools">
          <button type="button" data-move="${raw(esc(JSON.stringify([...path, i])))}" data-dir="-1" aria-label="Move up" ${i === 0 ? raw('disabled') : ''}>↑</button>
          <button type="button" data-move="${raw(esc(JSON.stringify([...path, i])))}" data-dir="1" aria-label="Move down" ${i === value.length - 1 ? raw('disabled') : ''}>↓</button>
          <button type="button" data-del="${raw(esc(JSON.stringify([...path, i])))}" aria-label="Remove">✕</button></div>
        ${Object.entries(item).map(([kk, vv]) => node([...path, i, kk], vv, ctx))}</div>`)}
        <button class="btn sm" type="button" data-add="${raw(p)}" style="margin-bottom:14px">+ Add ${humanize(k).replace(/s$/, '').toLowerCase()}</button>`;
    }
    if (value && typeof value === 'object') {
      const isImages = k === 'images' || ctx.isImage;
      return html`${path.length > 1 ? html`<div class="obj-title">${humanize(k)}</div>` : ''}<div class="${path.length > 1 ? 'obj' : ''}">${Object.entries(value).map(([kk, vv]) => node([...path, kk], vv, { ...ctx, isImage: isImages }))}</div>`;
    }
    return field(path, value, { isImage: ctx.isImage });
  }

  function updateBar() {
    const bar = main.querySelector('.savebar .grow');
    if (!bar) return;
    bar.textContent = dirty() ? 'Unsaved changes' : `Saved · version ${version}`;
    main.querySelector('#save').disabled = !dirty();
    main.querySelector('#discard').disabled = !dirty();
  }

  function draw() {
    const sections = Object.keys(doc);
    const scroll = scrollY;
    render(main, html`
      <div class="page-head"><div><h1>${label} content</h1><p>${key === 'site' ? 'Copy, images, contact details and store links for the website.' : 'Onboarding text, home-screen announcement, support contacts and buy presets in the app.'}</p></div>
        ${key === 'site' ? html`<a class="btn" href="${SITE}/" target="_blank" rel="noopener">Open website ↗</a>` : ''}</div>
      <div class="editor">
        <nav class="toc" aria-label="Sections">${sections.map((s) => html`<a href="#sec-${s}" data-jump="${s}">${humanize(s)}</a>`)}
          <div class="card" style="margin-top:14px;padding:12px"><h2 style="font-size:13px;margin-bottom:8px">History</h2>
            <div class="history">${history.length ? history.slice(0, 8).map((h) => html`<div class="row"><span>v${h.version} · ${date(h.savedAt)}<br><span class="muted">${h.by || '-'}</span></span>${h.version !== version ? html`<button class="btn sm" type="button" data-restore="${h.version}">Restore</button>` : html`<span class="pill ok">Live</span>`}</div>`) : html`<span class="muted">Using defaults. Nothing saved yet.</span>`}</div>
            <button class="btn sm danger" type="button" id="reset" style="margin-top:10px;width:100%">Reset to defaults</button></div>
        </nav>
        <div>${sections.map((s) => html`<section class="card section" id="sec-${s}"><h2>${humanize(s)}</h2>${node([s], doc[s])}</section>`)}
          <div class="savebar"><span class="grow"></span><button class="btn" id="discard" type="button">Discard</button><button class="btn primary" id="save" type="button">Save &amp; publish</button></div>
        </div>
      </div>`);
    scrollTo(0, scroll);
    updateBar();
    wire();
  }

  function wire() {
    main.querySelectorAll('[data-path]').forEach((el) => {
      const path = JSON.parse(el.dataset.path);
      const evt = el.type === 'checkbox' || el.tagName === 'SELECT' ? 'change' : 'input';
      el.addEventListener(evt, () => {
        let v = el.type === 'checkbox' ? el.checked : el.value;
        if (el.dataset.kind === 'num') v = el.value === '' ? 0 : Number(el.value);
        set(path, v);
        if (el.dataset.kind === 'img') el.closest('.img-field').querySelector('.thumb').style.backgroundImage = `url('${imgUrl(v)}')`;
      });
    });
    main.querySelectorAll('[data-add]').forEach((b) => (b.onclick = () => {
      const path = JSON.parse(b.dataset.add);
      const arr = get(path);
      const blank = (v) => (Array.isArray(v) ? [] : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, blank(x)])) : typeof v === 'number' ? 0 : typeof v === 'boolean' ? false : '');
      arr.push(arr.length ? blank(arr[0]) : '');
      updateBar();
      draw();
    }));
    main.querySelectorAll('[data-del]').forEach((b) => (b.onclick = () => {
      const path = JSON.parse(b.dataset.del);
      get(path.slice(0, -1)).splice(path[path.length - 1], 1);
      updateBar();
      draw();
    }));
    main.querySelectorAll('[data-move]').forEach((b) => (b.onclick = () => {
      const path = JSON.parse(b.dataset.move);
      const arr = get(path.slice(0, -1));
      const i = path[path.length - 1];
      const j = i + Number(b.dataset.dir);
      [arr[i], arr[j]] = [arr[j], arr[i]];
      updateBar();
      draw();
    }));
    main.querySelectorAll('[data-upload]').forEach((b) => (b.onclick = () => upload(JSON.parse(b.dataset.upload))));
    main.querySelectorAll('[data-jump]').forEach((a) => (a.onclick = (e) => {
      e.preventDefault();
      document.getElementById(`sec-${a.dataset.jump}`).scrollIntoView({ behavior: 'smooth', block: 'start' });
    }));
    main.querySelectorAll('[data-restore]').forEach((b) => (b.onclick = async () => {
      if (dirty() && !confirm('Discard your unsaved changes and restore this version?')) return;
      try {
        load(await api(`/content/${key}/restore`, { method: 'POST', body: { version: Number(b.dataset.restore) } }));
        toast(`Restored version ${b.dataset.restore}. It’s live now`);
      } catch (e) {
        toast(e.message, true);
      }
    }));
    main.querySelector('#reset').onclick = async () => {
      if (!confirm(`Reset all ${label.toLowerCase()} content to the built-in defaults? You can restore the current version from History.`)) return;
      try {
        load(await api(`/content/${key}/reset`, { method: 'POST' }));
        toast('Reset to defaults');
      } catch (e) {
        toast(e.message, true);
      }
    };
    main.querySelector('#discard').onclick = () => {
      doc = JSON.parse(saved);
      draw();
    };
    main.querySelector('#save').onclick = async (e) => {
      e.target.disabled = true;
      try {
        load(await api(`/content/${key}`, { method: 'PUT', body: { data: doc, version } }));
        toast(`${label} content published`);
      } catch (err) {
        toast(err.message, true);
        updateBar();
      }
    };
  }

  function upload(path) {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = 'image/png,image/jpeg,image/webp';
    input.onchange = async () => {
      const file = input.files[0];
      if (!file) return;
      if (file.size > 6 * 1024 * 1024) return toast('Images must be under 6 MB', true);
      try {
        const r = await api('/uploads', { method: 'POST', raw: file, headers: { 'Content-Type': file.type || 'application/octet-stream' } });
        set(path, r.url);
        draw();
        toast('Image uploaded. Save to publish it');
      } catch (e) {
        toast(e.message, true);
      }
    };
    input.click();
  }

  function load(r) {
    doc = r.data;
    version = r.version;
    history = r.history || [];
    saved = JSON.stringify(doc);
    draw();
  }

  leaveGuard = () => doc && dirty();
  return api(`/content/${key}`).then(load);
}

// Team
async function team(main) {
  const r = await api('/users');
  render(main, html`
    <div class="page-head"><div><h1>Team</h1><p>People who can sign in to this dashboard.</p></div></div>
    <div class="grid g2" style="align-items:start">
      <div class="table-wrap"><table><thead><tr><th>Name</th><th>Role</th><th>Last sign-in</th></tr></thead>
        <tbody>${r.data.map((s) => html`<tr><td><b>${s.name}</b><div class="muted">${s.email}</div></td><td><span class="pill ${s.role === 'owner' ? 'brand' : ''}">${humanize(s.role)}</span></td><td>${dateTime(s.lastLoginAt)}</td></tr>`)}</tbody></table></div>
      ${me.role === 'owner' ? html`<form class="card" id="add" novalidate><h2>Add a team member</h2>
        <div id="add-err"></div>
        <div class="field"><label for="n">Name</label><input class="input" id="n" required></div>
        <div class="field"><label for="e">Email</label><input class="input" id="e" type="email" required></div>
        <div class="field"><label for="pw">Temporary password</label><input class="input" id="pw" type="text" minlength="10" required autocomplete="new-password"><div class="hint" style="margin:4px 0 0">At least 10 characters. Share it privately.</div></div>
        <div class="field"><label for="role">Role</label><select class="input" id="role"><option value="editor">Editor: content and data</option><option value="owner">Owner: can also manage the team</option></select></div>
        <button class="btn primary" type="submit">Add member</button></form>`
        : html`<div class="card"><p class="muted">Only account owners can add team members.</p></div>`}
    </div>`);
  const form = main.querySelector('#add');
  if (form) {
    form.onsubmit = async (e) => {
      e.preventDefault();
      try {
        await api('/users', { method: 'POST', body: { name: form.n.value, email: form.e.value, password: form.pw.value, role: form.role.value } });
        toast('Team member added');
        team(main);
      } catch (err) {
        render(main.querySelector('#add-err'), html`<div class="err-box">${err.message}</div>`);
      }
    };
  }
}

// Payment settings
// Same maths as the API's pricing service, for the live example.
function gatewayFeeKobo(kobo, s) {
  return Math.min(Math.round(s.feeCapNaira * 100), Math.round((kobo * s.feePercent) / 100));
}
function grossUpKobo(amount, s) {
  let total = amount;
  for (let i = 0; i < 8; i++) {
    const next = amount + gatewayFeeKobo(total, s);
    if (next === total) break;
    total = next;
  }
  while (total - gatewayFeeKobo(total, s) < amount) total += 1;
  return total;
}

// Payment settings fields by key (not position, so removing one can't shift the others).
const payFields = (...keys) => keys.map((k) => PAY_FIELDS.find(([key]) => key === k)).filter(Boolean);
const PAY_FIELDS = [
  ['feePercent', 'Percentage fee', '%', 'Charged on every payment.', '0.1'],
  ['feeCapNaira', 'Fee cap', '₦', 'The fee never goes above this.', '1'],
  ['minPurchaseNaira', 'Minimum purchase', '₦', 'Smallest amount a tenant or owner can buy.', '1'],
  ['maxPurchaseNaira', 'Maximum purchase', '₦', 'Largest amount in one payment.', '1'],
  ['auditAfterMinutes', 'Check unconfirmed payments after', 'min', 'If Paystack hasn’t confirmed a payment by then, the server asks Paystack directly.', '1'],
];

async function paymentSettings(main) {
  const r = await api('/settings/payments');
  const canEdit = me.role === 'owner';
  let saved = r.settings;
  let s = structuredClone(saved);
  const options = r.channelOptions;
  const labelOf = (id) => options.find((o) => o.id === id)?.label ?? id;
  const dirty = () => JSON.stringify(pick(s)) !== JSON.stringify(pick(saved));
  const pick = (x) => Object.fromEntries([...PAY_FIELDS.map(([k]) => [k, Number(x[k])]), ['channels', [...x.channels].sort()]]);
  leaveGuard = dirty;

  const field = ([key, label, unit, hint, step]) => html`
    <div class="field">
      <label for="f-${key}">${label}</label>
      <div class="affix ${unit === '₦' ? 'pre' : 'post'}">
        ${unit === '₦' ? html`<span>₦</span>` : ''}
        <input class="input" id="f-${key}" data-key="${key}" type="number" inputmode="decimal" min="0" step="${step}" value="${s[key]}" ${canEdit ? '' : raw('disabled')}>
        ${unit !== '₦' ? html`<span>${unit}</span>` : ''}
      </div>
      <div class="hint">${hint} <span class="muted">Default: ${unit === '₦' ? '₦' : ''}${num(r.defaults[key])}${unit !== '₦' ? ` ${unit}` : ''}</span></div>
    </div>`;

  render(main, html`
    <div class="page-head"><div><h1>Payments</h1><p>How tenants and owners pay for power. Changes apply to new payments within a few seconds.</p></div></div>
    ${canEdit ? '' : html`<div class="card" style="margin-bottom:14px"><p class="muted" style="margin:0">Only account owners can change payment settings.</p></div>`}
    <div id="pay-err"></div>
    <div class="grid g2" style="align-items:start">
      <div class="card">
        <h2>Payment channels</h2>
        <div class="field">
          <label id="ch-label">Channels offered at checkout</label>
          <div class="ms" id="channels">
            <button type="button" class="input ms-btn" aria-haspopup="listbox" aria-expanded="false" aria-labelledby="ch-label" ${canEdit ? '' : raw('disabled')}>
              <span class="ms-val"></span><svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>
            </button>
            <div class="ms-pop" role="listbox" aria-multiselectable="true" aria-labelledby="ch-label" hidden>
              ${options.map((o) => html`<label class="ms-opt"><input type="checkbox" value="${o.id}"> <span>${o.label}</span></label>`)}
            </div>
          </div>
          <div class="hint">The app only shows these, and the server refuses the others. Default: ${r.defaults.channels.map(labelOf).join(', ')}</div>
        </div>
        <h2 style="margin-top:22px">Purchase limits</h2>
        ${payFields('minPurchaseNaira', 'maxPurchaseNaira').map(field)}
        <h2 style="margin-top:22px">Unconfirmed payments</h2>
        ${payFields('auditAfterMinutes').map(field)}
      </div>
      <div class="card">
        <h2>Service fee</h2>
        ${payFields('feePercent', 'feeCapNaira').map(field)}
        <div class="example" id="example"></div>
      </div>
    </div>
    <div class="savebar">
      <span class="grow muted" id="pay-meta"></span>
      ${canEdit ? html`<button class="btn" type="button" id="pay-reset">Reset to defaults</button><button class="btn primary" type="button" id="pay-save">Save changes</button>` : ''}
    </div>`);

  const ms = main.querySelector('#channels');
  const btn = ms.querySelector('.ms-btn');
  const pop = ms.querySelector('.ms-pop');
  const boxes = [...pop.querySelectorAll('input')];

  function paint() {
    boxes.forEach((b) => (b.checked = s.channels.includes(b.value)));
    render(ms.querySelector('.ms-val'), s.channels.length
      ? html`${options.filter((o) => s.channels.includes(o.id)).map((o) => html`<span class="chip">${o.label}</span>`)}`
      : html`<span class="muted">Choose channels</span>`);
    const ex = (buys) => {
      const amount = buys * 100;
      const total = grossUpKobo(amount, s);
      return html`<tr><td>₦${num(buys)}</td><td class="r num">${naira((total - amount) / 100)}</td><td class="r num">${naira(total / 100)}</td></tr>`;
    };
    const valid = PAY_FIELDS.every(([k]) => Number.isFinite(Number(s[k])));
    render(main.querySelector('#example'), valid
      ? html`<div class="hint" style="margin:14px 0 8px">What the tenant pays when they cover the fee</div>
          <div class="table-wrap"><table><thead><tr><th>Buys</th><th class="r">Fee</th><th class="r">Pays</th></tr></thead>
          <tbody>${[1000, 5000, 20000, 100000].map(ex)}</tbody></table></div>`
      : '');
    render(main.querySelector('#pay-meta'), html`${saved.updatedAt ? html`Last changed ${dateTime(saved.updatedAt)}${saved.updatedBy ? ` by ${saved.updatedBy}` : ''}` : 'Using the defaults.'}${dirty() ? html` <span class="pill warn">Unsaved changes</span>` : ''}`);
  }

  const open = (on) => {
    pop.hidden = !on;
    btn.setAttribute('aria-expanded', String(on));
    if (on) boxes[0]?.focus();
  };
  btn.onclick = (e) => {
    e.stopPropagation();
    open(pop.hidden);
  };
  pop.onclick = (e) => e.stopPropagation();
  pop.onkeydown = (e) => {
    if (e.key === 'Escape') {
      open(false);
      btn.focus();
    }
  };
  main.onclick = () => open(false); // click outside the dropdown closes it
  boxes.forEach((b) => (b.onchange = () => {
    s.channels = options.map((o) => o.id).filter((id) => (id === b.value ? b.checked : s.channels.includes(id)));
    paint();
  }));
  main.querySelectorAll('input[data-key]').forEach((inp) => (inp.oninput = () => {
    s[inp.dataset.key] = inp.value === '' ? NaN : Number(inp.value);
    paint();
  }));

  const showErr = (err) => render(main.querySelector('#pay-err'), err ? html`<div class="err-box">${err}</div>` : '');
  const apply = (res, msg) => {
    saved = res.settings;
    s = structuredClone(saved);
    main.querySelectorAll('input[data-key]').forEach((inp) => (inp.value = s[inp.dataset.key]));
    showErr(null);
    paint();
    toast(msg);
  };
  main.querySelector('#pay-save')?.addEventListener('click', async (e) => {
    const b = e.currentTarget;
    b.disabled = true;
    try {
      apply(await api('/settings/payments', { method: 'PUT', body: pick(s) }), 'Payment settings saved');
    } catch (err) {
      showErr(err.message);
    } finally {
      b.disabled = false;
    }
  });
  main.querySelector('#pay-reset')?.addEventListener('click', async () => {
    if (!confirm('Reset all payment settings to the defaults?')) return;
    try {
      apply(await api('/settings/payments/reset', { method: 'POST' }), 'Payment settings reset to defaults');
    } catch (err) {
      showErr(err.message);
    }
  });
  paint();
}

// Unit price limits
const TARIFF_FIELDS = [
  ['maxUnitPriceNaira', 'Maximum price per kWh (PO 1)', 'The highest price an owner can charge for the main supply (the regulated cap).'],
  ['maxUnitPriceBNaira', 'Maximum price per kWh (PO 2)', 'The highest price an owner can charge for the second power source, e.g. a generator. There is no floor for PO 2.'],
  ['baseUnitCostNaira', 'Utility cost per kWh', 'What an owner pays the utility for each kWh. Owners can’t price below it; the difference is their margin. All power money settles to the owner.'],
];
// GPRS service charge: keeps automatic-delivery meters online. The owner picks
// who pays it (owner, tenant monthly, or per purchase) for each meter.
const SERVICE_FIELDS = [
  ['gprsFeeSinglePhaseNaira', 'Single-phase meter, per month', 'Monthly service charge for a single-phase GPRS meter.', '₦'],
  ['gprsFeeThreePhaseNaira', 'Three-phase meter, per month', 'Monthly service charge for a three-phase GPRS meter.', '₦'],
  ['typicalDailyKwh', 'Typical daily use', 'When tenants pay per purchase, each purchase pays for the days its units should last, from the meter’s own usage. A new meter with no history uses this.', 'kWh'],
];
const priceField = (s, defaults, canEdit, [key, label, hint, unit = '₦']) => html`
  <div class="field">
    <label for="t-${key}">${label}</label>
    <div class="affix ${unit === '₦' ? 'pre' : 'post'}">${unit === '₦' ? html`<span>₦</span>` : ''}<input class="input" id="t-${key}" data-key="${key}" type="number" inputmode="decimal" min="0" step="0.5" value="${s[key]}" ${canEdit ? '' : raw('disabled')}>${unit === '₦' ? '' : html`<span>${unit}</span>`}</div>
    <div class="hint">${hint} <span class="muted">Default: ${unit === '₦' ? `₦${num(defaults[key])}` : `${num(defaults[key])} ${unit}`}</span></div>
  </div>`;

async function tariffSettings(main) {
  const r = await api('/settings/tariff');
  const canEdit = me.role === 'owner';
  let saved = r.settings;
  let s = structuredClone(saved);
  let impact = r.impact;
  const pick = (x) => Object.fromEntries([...TARIFF_FIELDS, ...SERVICE_FIELDS].map(([k]) => [k, Number(x[k])]));
  const dirty = () => JSON.stringify(pick(s)) !== JSON.stringify(pick(saved));
  leaveGuard = dirty;

  render(main, html`
    <div class="page-head"><div><h1>Pricing</h1><p>Property owners set their own price per kWh between these limits. The GPRS service charge applies to meters on automatic delivery. Changes apply within a few seconds.</p></div></div>
    ${canEdit ? '' : html`<div class="card" style="margin-bottom:14px"><p class="muted" style="margin:0">Only account owners can change pricing limits.</p></div>`}
    <div id="tar-err"></div>
    <div class="grid g2" style="align-items:start">
      <div class="card">
        <h2>Unit price limits</h2>
        ${TARIFF_FIELDS.map((f) => priceField(s, r.defaults, canEdit, f))}
      </div>
      <div class="card">
        <h2>What owners can charge</h2>
        <div id="tar-summary"></div>
        <div id="tar-impact" style="margin-top:14px"></div>
      </div>
      <div class="card">
        <h2>GPRS service charge</h2>
        <p class="muted" style="margin-top:0">Keeps meters on automatic delivery online. For each meter, the owner chooses who pays: the owner (taken from tenant payments), the tenant every month (unpaid months are added to their next purchase), or the tenant at every purchase.</p>
        ${SERVICE_FIELDS.map((f) => priceField(s, r.defaults, canEdit, f))}
      </div>
    </div>
    <div class="savebar">
      <span class="grow muted" id="tar-meta"></span>
      ${canEdit ? html`<button class="btn" type="button" id="tar-reset">Reset to defaults</button><button class="btn primary" type="button" id="tar-save">Save changes</button>` : ''}
    </div>`);

  function paint() {
    const ok = Number.isFinite(Number(s.maxUnitPriceNaira)) && Number.isFinite(Number(s.baseUnitCostNaira));
    render(main.querySelector('#tar-summary'), ok
      ? html`<dl class="kv">
          <dt>Price range</dt><dd>${naira(s.baseUnitCostNaira)} to ${naira(s.maxUnitPriceNaira)} per kWh</dd>
          <dt>Most an owner earns</dt><dd>${naira(s.maxUnitPriceNaira - s.baseUnitCostNaira)} per kWh</dd>
          <dt>PO 2 price range</dt><dd>Up to ${naira(s.maxUnitPriceBNaira)} per kWh</dd>
        </dl>`
      : '');
    const lines = [];
    if (impact?.belowCost) lines.push(html`<div class="err-box">${num(impact.belowCost)} owner${impact.belowCost === 1 ? ' is' : 's are'} priced below this utility cost. Their tenants can’t buy power until they raise their price.</div>`);
    if (impact?.aboveMax) lines.push(html`<div class="err-box" style="background:var(--warn-soft);color:var(--warn)">${num(impact.aboveMax)} owner${impact.aboveMax === 1 ? ' is' : 's are'} priced above this maximum. Their current price stays until they change it.</div>`);
    if (impact?.aboveMaxB) lines.push(html`<div class="err-box" style="background:var(--warn-soft);color:var(--warn)">${num(impact.aboveMaxB)} owner${impact.aboveMaxB === 1 ? ' has a PO 2 price' : 's have PO 2 prices'} above the PO 2 maximum. Their current price stays until they change it.</div>`);
    if (!lines.length && impact) {
      lines.push(html`<p class="muted" style="margin:0">${impact.priced
        ? `All ${num(impact.priced)} owner${impact.priced === 1 ? '' : 's'} with a price ${impact.priced === 1 ? 'is' : 'are'} within these limits.`
        : 'No owners have set a price yet.'}</p>`);
    }
    render(main.querySelector('#tar-impact'), html`${lines}`);
    render(main.querySelector('#tar-meta'), html`${saved.updatedAt ? html`Last changed ${dateTime(saved.updatedAt)}${saved.updatedBy ? ` by ${saved.updatedBy}` : ''}` : 'Using the defaults.'}${dirty() ? html` <span class="pill warn">Unsaved changes</span>` : ''}`);
  }

  let t;
  const preview = () => {
    clearTimeout(t);
    t = setTimeout(async () => {
      try {
        impact = (await api('/settings/tariff/preview', { method: 'POST', body: pick(s) })).impact;
        showErr(null);
      } catch (err) {
        impact = null;
        showErr(err.message);
      }
      paint();
    }, 350);
  };
  main.querySelectorAll('input[data-key]').forEach((inp) => (inp.oninput = () => {
    s[inp.dataset.key] = inp.value === '' ? NaN : Number(inp.value);
    paint();
    preview();
  }));

  const showErr = (err) => render(main.querySelector('#tar-err'), err ? html`<div class="err-box">${err}</div>` : '');
  const apply = (res, msg) => {
    saved = res.settings;
    s = structuredClone(saved);
    impact = res.impact;
    main.querySelectorAll('input[data-key]').forEach((inp) => (inp.value = s[inp.dataset.key]));
    showErr(null);
    paint();
    toast(msg);
  };
  main.querySelector('#tar-save')?.addEventListener('click', async (e) => {
    const b = e.currentTarget;
    if (impact?.belowCost && !confirm(`${impact.belowCost} owner(s) will be priced below the utility cost, so their tenants can’t buy power until they raise their price. Save anyway?`)) return;
    b.disabled = true;
    try {
      apply(await api('/settings/tariff', { method: 'PUT', body: pick(s) }), 'Pricing saved');
    } catch (err) {
      showErr(err.message);
    } finally {
      b.disabled = false;
    }
  });
  main.querySelector('#tar-reset')?.addEventListener('click', async () => {
    if (!confirm('Reset the pricing limits and service charge to the defaults?')) return;
    try {
      apply(await api('/settings/tariff/reset', { method: 'POST' }), 'Pricing reset to defaults');
    } catch (err) {
      showErr(err.message);
    }
  });
  paint();
}

// Meter head-end connection (owners only)
async function geniSettings(main) {
  if (me.role !== 'owner') {
    render(main, html`<div class="page-head"><div><h1>Meter head-end</h1></div></div><div class="card"><p class="muted" style="margin:0">Only account owners can view or change the head-end connection.</p></div>`);
    return;
  }
  const r = await api('/settings/geni');
  let saved = r.settings;
  render(main, html`
    <div class="page-head"><div><h1>Meter head-end</h1><p>The Geni / Calin system that registers meters and generates tokens. Changes apply within a few seconds.</p></div></div>
    <div id="geni-err"></div>
    <div class="grid g2" style="align-items:start">
      <form class="card" id="geni" novalidate autocomplete="off">
        <h2>Connection</h2>
        <div class="field">
          <label for="g-mode">Head-end in use</label>
          <select class="input" id="g-mode">
            <option value="live">Real head-end (real meters and tokens)</option>
            <option value="mock">Simulated (for testing; no real tokens)</option>
          </select>
        </div>
        <div class="field"><label for="g-url">API address</label><input class="input" id="g-url" placeholder="http://8.208.24.83:9200"><div class="hint">The API port, not the website (usually :9200).</div></div>
        <div class="field"><label for="g-company">Company</label><input class="input" id="g-company"></div>
        <div class="field"><label for="g-prefix">Tariff id prefix</label><input class="input" id="g-prefix" maxlength="8" placeholder="SML"><div class="hint">Owner tariffs on the head-end are named prefix + owner number. Give each environment sharing this head-end its own prefix (e.g. SML, STG, DEV). Owners that already have a tariff keep theirs.</div></div>
        <div class="field"><label for="g-user">Username</label><input class="input" id="g-user" autocomplete="off"></div>
        <div class="field"><label for="g-pass">Password</label><input class="input" id="g-pass" type="password" autocomplete="new-password"><div class="hint" id="g-pass-hint"></div></div>
        <div class="field"><label for="g-auth">Authorization password</label><input class="input" id="g-auth" type="password" autocomplete="new-password"><div class="hint" id="g-auth-hint"></div></div>
      </form>
      <div class="card">
        <h2>Test the connection</h2>
        <p class="muted" style="margin-top:0">Signs in with the details on the left (saved or not) and can look up a meter. Nothing is changed on the head-end.</p>
        <div class="field"><label for="g-meter">Meter number (optional)</label><input class="input" id="g-meter" inputmode="numeric" placeholder="e.g. 47300622942"></div>
        <button class="btn" type="button" id="g-test">Test connection</button>
        <div id="g-result" style="margin-top:14px"></div>
      </div>
    </div>
    <div class="savebar">
      <span class="grow muted" id="geni-meta"></span>
      <button class="btn" type="button" id="geni-reset">Reset to defaults</button><button class="btn primary" type="button" id="geni-save">Save changes</button>
    </div>`);
  const $ = (id) => main.querySelector(id);
  const fill = () => {
    $('#g-mode').value = saved.mode;
    $('#g-url').value = saved.baseUrl;
    $('#g-company').value = saved.company;
    $('#g-prefix').value = saved.tariffPrefix;
    $('#g-user').value = saved.userId;
    $('#g-pass').value = '';
    $('#g-auth').value = '';
    $('#g-pass-hint').textContent = saved.passwordSet ? 'Saved. Leave blank to keep it, or type a new one.' : 'Not set.';
    $('#g-auth-hint').textContent = saved.authorizationPasswordSet
      ? 'Saved. Leave blank to keep it. Needed to generate tokens.'
      : 'Not set. Needed to generate tokens.';
    render($('#geni-meta'), html`${saved.updatedAt ? `Last changed ${dateTime(saved.updatedAt)}${saved.updatedBy ? ` by ${saved.updatedBy}` : ''}` : 'Using the server defaults.'} · <span class="pill ${saved.mode === 'live' ? 'ok' : 'warn'}">${saved.mode === 'live' ? 'Real head-end' : 'Simulated'}</span>`);
  };
  const body = () => {
    const b = { mode: $('#g-mode').value, baseUrl: $('#g-url').value, company: $('#g-company').value, tariffPrefix: $('#g-prefix').value, userId: $('#g-user').value };
    if ($('#g-pass').value) b.password = $('#g-pass').value;
    if ($('#g-auth').value) b.authorizationPassword = $('#g-auth').value;
    return b;
  };
  const showErr = (err) => render($('#geni-err'), err ? html`<div class="err-box">${err}</div>` : '');
  leaveGuard = () => {
    const b = body();
    return b.mode !== saved.mode || b.baseUrl.replace(/\/+$/, '') !== saved.baseUrl || b.company !== saved.company || b.tariffPrefix.trim().toUpperCase() !== saved.tariffPrefix || b.userId !== saved.userId || 'password' in b || 'authorizationPassword' in b;
  };
  $('#g-test').onclick = async (e) => {
    const btn = e.currentTarget;
    btn.disabled = true;
    render($('#g-result'), html`<span class="muted">Testing...</span>`);
    try {
      const t = await api('/settings/geni/test', { method: 'POST', body: { ...body(), meterId: $('#g-meter').value.trim() || undefined } });
      const m = t.meter;
      render($('#g-result'), html`<div class="${t.ok ? '' : 'err-box'}">${t.ok ? html`<span class="pill ok">Connected</span> ` : ''}${t.message}</div>
        ${m ? html`<p style="margin:10px 0 0">${m.found ? `Meter ${m.meterId} found (${m.threePhase ? 'three-phase' : 'single-phase'}).` : m.error ? `Meter lookup failed: ${m.error}` : 'That meter isn’t on the head-end.'}</p>` : ''}`);
    } catch (err) {
      render($('#g-result'), html`<div class="err-box">${err.message}</div>`);
    } finally {
      btn.disabled = false;
    }
  };
  $('#geni-save').onclick = async (e) => {
    const btn = e.currentTarget;
    const b = body();
    if (b.mode === 'live' && saved.mode !== 'live' && !confirm('Switch to the real head-end? New meters will be registered on it and purchases will generate real tokens.')) return;
    btn.disabled = true;
    try {
      saved = (await api('/settings/geni', { method: 'PUT', body: b })).settings;
      fill();
      showErr(null);
      toast('Head-end settings saved');
    } catch (err) {
      showErr(err.message);
    } finally {
      btn.disabled = false;
    }
  };
  $('#geni-reset').onclick = async () => {
    if (!confirm('Reset the head-end connection to the server defaults?')) return;
    try {
      saved = (await api('/settings/geni/reset', { method: 'POST' })).settings;
      fill();
      showErr(null);
      toast('Head-end settings reset to defaults');
    } catch (err) {
      showErr(err.message);
    }
  };
  fill();
}

// Helpers
function wireRows(main) {
  main.querySelectorAll('tr.link').forEach((tr) => {
    tr.tabIndex = 0;
    tr.onclick = (e) => {
      if (!e.target.closest('a')) location.hash = tr.dataset.href;
    };
    tr.onkeydown = (e) => e.key === 'Enter' && (location.hash = tr.dataset.href);
  });
}

function wireSearch(main, current, onSearch) {
  const q = main.querySelector('#q');
  if (!q) return;
  let t;
  q.oninput = () => {
    clearTimeout(t);
    t = setTimeout(() => onSearch(q.value.trim()), 300);
  };
  if (current) {
    q.focus();
    q.setSelectionRange(q.value.length, q.value.length);
  }
}

route();
