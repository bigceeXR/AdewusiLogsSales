// numbers.js — Direct Supabase-priced 5SIM purchase via user balance

let ENV = { SUPABASE_URL: '', SUPABASE_ANON_KEY: '', PAYSTACK_KEY: '' };
let groupedServices = {};
let activeServiceGroup = null;

document.addEventListener('DOMContentLoaded', async () => {
  await loadEnvConfig();
  const search = document.getElementById('numberSearchInput');
  if (search) {
    search.addEventListener('input', (e) => {
      const q = e.target.value.toLowerCase().trim();
      const keys = Object.keys(groupedServices).filter(k =>
        groupedServices[k].name.toLowerCase().includes(q) || k.toLowerCase().includes(q)
      );
      renderServiceCards(keys);
    });
  }
});

async function loadEnvConfig() {
  try {
    const res = await fetch('/api/config');
    if (res.ok) ENV = await res.json();
  } catch (err) {
    console.error('Config load error:', err);
  }
}

async function loadNumberServices() {
  const grid = document.getElementById('numbersGrid');
  if (!grid) return;
  if (!ENV.SUPABASE_URL) await loadEnvConfig();

  grid.innerHTML = `<div style="grid-column:1/-1;text-align:center;padding:32px;color:#64748b">Loading numbers from database...</div>`;

  const res = await fetch(
    `${ENV.SUPABASE_URL}/rest/v1/number_country_prices?is_active=eq.true&select=*`,
    {
      headers: {
        apikey: ENV.SUPABASE_ANON_KEY,
        Authorization: `Bearer ${ENV.SUPABASE_ANON_KEY}`
      }
    }
  );

  const rows = await res.json();
  if (!Array.isArray(rows) || !rows.length) {
    grid.innerHTML = `<div style="grid-column:1/-1;text-align:center;padding:32px;color:#64748b">No numbers configured in database.</div>`;
    return;
  }

  groupedServices = {};
  rows.forEach(r => {
    const key = String(r.service_id).toLowerCase();
    if (!groupedServices[key]) {
      groupedServices[key] = {
        service_id: key,
        name: r.service_name || key.toUpperCase(),
        options: []
      };
    }
    groupedServices[key].options.push({
      id: r.id,
      country_id: r.country_id,
      country_name: r.country_name || String(r.country_id).toUpperCase(),
      operator: r.operator || 'any',
      price_ngn: Number(r.price_ngn)
    });
  });

  renderServiceCards(Object.keys(groupedServices));
}
function switchTab(tabName) {
  const accountsView = document.getElementById('accountsView');
  const numbersView = document.getElementById('numbersView');
  const btnAccounts = document.getElementById('btnAccountsTab');
  const btnNumbers = document.getElementById('btnNumbersTab');

  if (tabName === 'accounts') {
    accountsView?.classList.add('active');
    numbersView?.classList.remove('active');
    btnAccounts?.classList.add('active');
    btnNumbers?.classList.remove('active');
  } else if (tabName === 'numbers') {
    numbersView?.classList.add('active');
    accountsView?.classList.remove('active');
    btnNumbers?.classList.add('active');
    btnAccounts?.classList.remove('active');
    loadNumberServices();
  }
}
function renderServiceCards(keys) {
  const grid = document.getElementById('numbersGrid');
  if (!grid) return;

  if (!keys.length) {
    grid.innerHTML = `<div style="grid-column:1/-1;text-align:center;padding:32px;color:#64748b">No matching services.</div>`;
    return;
  }

  grid.innerHTML = keys.map(key => {
    const s = groupedServices[key];
    const minPrice = Math.min(...s.options.map(o => o.price_ngn));
    return `
      <div class="number-card" style="cursor:pointer" onclick="openConfirmNumberPopup('${s.service_id}')">
        <div class="number-card-head">
          <div class="service-icon">📱</div>
          <div class="service-info">
            <h3>${s.name}</h3>
            <span>${s.options.length} Country Option${s.options.length > 1 ? 's' : ''}</span>
          </div>
        </div>
        <div class="number-card-body">
          <span class="stock-tag">● 5SIM Instant</span>
          <div style="font-weight:800;color:#16a34a;margin-top:8px">From ₦${minPrice.toLocaleString()}</div>
        </div>
        <button class="btn-buy-number" style="margin-top:12px">Select & Buy →</button>
      </div>
    `;
  }).join('');
}

async function openConfirmNumberPopup(serviceId) {
  const user = await getUser();
  if (!user) {
    showToast('Please log in first', 'error');
    window.location.href = '/login?redirect=' + encodeURIComponent(window.location.pathname);
    return;
  }

  const profile = await getProfile(user.id);
  const balance = Number(profile?.balance_ngn || 0);
  const group = groupedServices[serviceId];
  if (!group || !group.options.length) return;

  activeServiceGroup = group;
  document.getElementById('confirmNumberModal')?.remove();

  const first = group.options[0];
  const modal = `
    <div id="confirmNumberModal" class="modal-overlay" style="display:flex;position:fixed;inset:0;background:rgba(0,0,0,0.65);z-index:9999;align-items:center;justify-content:center;padding:16px">
      <div class="modal-box" style="background:#fff;border-radius:16px;padding:24px;max-width:420px;width:100%">
        <h3 style="margin-bottom:6px">${group.name} Number</h3>
        <p style="font-size:0.85rem;color:#64748b;margin-bottom:14px">
          Your Balance: <strong style="color:#16a34a">₦${balance.toLocaleString()}</strong>
        </p>

        <label style="display:block;font-size:0.82rem;font-weight:700;margin-bottom:6px">Choose Country</label>
        <select id="numOptionSelect" onchange="refreshPopupPrice()" style="width:100%;padding:10px;border-radius:10px;border:1px solid #cbd5e1;margin-bottom:14px">
          ${group.options.map(o => `
            <option value="${o.id}" data-price="${o.price_ngn}">
              ${o.country_name} (${o.operator}) — ₦${o.price_ngn.toLocaleString()}
            </option>
          `).join('')}
        </select>

        <div style="background:#f8fafc;padding:12px;border-radius:10px;margin-bottom:16px;font-size:0.9rem">
          Total to charge from balance: <strong id="popupPriceText">₦${first.price_ngn.toLocaleString()}</strong>
        </div>

        <div style="display:flex;gap:10px">
          <button class="btn-outline" style="flex:1" onclick="document.getElementById('confirmNumberModal').remove()">Cancel</button>
          <button class="btn-primary" id="confirmBuyBtn" style="flex:2" onclick="confirmBalanceNumberPurchase('${user.id}')">
            Confirm Purchase
          </button>
        </div>
      </div>
    </div>
  `;
  document.body.insertAdjacentHTML('beforeend', modal);
}

function refreshPopupPrice() {
  const sel = document.getElementById('numOptionSelect');
  const txt = document.getElementById('popupPriceText');
  if (!sel || !txt) return;
  const price = Number(sel.options[sel.selectedIndex].getAttribute('data-price') || 0);
  txt.textContent = `₦${price.toLocaleString()}`;
}

async function confirmBalanceNumberPurchase(userId) {
  const sel = document.getElementById('numOptionSelect');
  const btn = document.getElementById('confirmBuyBtn');
  if (!sel) return;

  const priceRowId = sel.value;
  btn.disabled = true;
  btn.textContent = 'Processing...';

  try {
    const res = await fetch('/api/buy-number', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ user_id: userId, price_row_id: priceRowId })
    });
    const data = await res.json();

    if (res.ok && data.success) {
      document.getElementById('confirmNumberModal')?.remove();
      showToast('Number purchased! Redirecting to dashboard...', 'success');
      window.location.href = '/dashboard?payment=success';
    } else {
      document.getElementById('confirmNumberModal')?.remove();
      showToast(data.error || 'Purchase failed', 'error');
    }
  } catch (err) {
    document.getElementById('confirmNumberModal')?.remove();
    showToast('Network error during purchase', 'error');
  }
}