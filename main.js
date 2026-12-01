// main.js — home page logic (balance-driven account purchases)

document.addEventListener('DOMContentLoaded', async () => {
  await initSupabase();
  // Privacy modal
  const modal = document.getElementById('privacyModal');
  const agreeBtn = document.getElementById('agreeBtn');
  const agreeCheck = document.getElementById('agreeCheck');

  if (!sessionStorage.getItem('sv_agreed')) {
    modal?.classList.remove('hidden');
  } else {
    modal?.classList.add('hidden');
  }

  agreeCheck?.addEventListener('change', () => {
    if (agreeBtn) agreeBtn.disabled = !agreeCheck.checked;
  });

  agreeBtn?.addEventListener('click', () => {
    sessionStorage.setItem('sv_agreed', '1');
    modal?.classList.add('hidden');
  });

  renderAuthArea();
  await loadAccounts();
});

let allAccounts = [];

async function loadAccounts() {
  const hideLoader = typeof pageLoad === 'function' ? pageLoad('Please wait....') : null;
  const { data, error } = await window.sb
    .from('accounts')
    .select('*')
    .eq('active', true)
    .order('created_at', { ascending: false });

  if (hideLoader) hideLoader();

  if (error || !data) {
    if (typeof showToast === 'function') showToast('Could not load accounts.', 'error');
    return;
  }

  allAccounts = data;

  // Populate filters cleanly without duplicating options on reload
  const platforms = [...new Set(data.map(a => a.platform).filter(Boolean))];
  const countries = [...new Set(data.map(a => a.country).filter(Boolean))];
  const pf = document.getElementById('platformFilter');
  const cf = document.getElementById('countryFilter');

  if (pf) {
    pf.innerHTML = '<option value="">All Platforms</option>' +
      platforms.map(p => `<option value="${p}">${p}</option>`).join('');
  }
  if (cf) {
    cf.innerHTML = '<option value="">All Countries</option>' +
      countries.map(c => `<option value="${c}">${c}</option>`).join('');
  }

  renderAccounts(data);

  document.getElementById('searchInput')?.addEventListener('input', applyFilters);
  pf?.addEventListener('change', applyFilters);
  cf?.addEventListener('change', applyFilters);
}

function applyFilters() {
  const q = (document.getElementById('searchInput')?.value || '').toLowerCase();
  const pf = document.getElementById('platformFilter')?.value || '';
  const cf = document.getElementById('countryFilter')?.value || '';
  const filtered = allAccounts.filter(a =>
    (!q || (a.platform || '').toLowerCase().includes(q) || (a.country || '').toLowerCase().includes(q)) &&
    (!pf || a.platform === pf) &&
    (!cf || a.country === cf)
  );
  renderAccounts(filtered);
}

const PLATFORM_ICONS = {
  Facebook: '📘', Instagram: '📸', TikTok: '🎵', 'Twitter/X': '🐦',
  YouTube: '▶️', Snapchat: '👻', LinkedIn: '💼', Pinterest: '📌'
};

function renderAccounts(accounts) {
  const grid = document.getElementById('accountsGrid');
  if (!grid) return;

  if (!accounts.length) {
    grid.innerHTML = '<p style="color:var(--gray-500);grid-column:1/-1">No accounts match your filter.</p>';
    return;
  }

  grid.innerHTML = accounts.map(a => {
    const icon = PLATFORM_ICONS[a.platform] || '🌐';
    const qtyAvail = Number(a.quantity_available || 0);
    const stock = qtyAvail > 0
      ? `<span class="meta-tag green">${qtyAvail} in stock</span>`
      : `<span class="meta-tag orange">Out of stock</span>`;

    return `
    <div class="account-card">
      <div class="card-header">
        <div class="card-platform">${icon} ${a.platform}</div>
        <div class="card-country">🌍 ${a.country}</div>
      </div>
      <div class="card-body">
        <div class="card-meta">
          <span class="meta-tag">👥 ${Number(a.followers || 0).toLocaleString()} followers</span>
          ${stock}
        </div>
        <p class="card-desc">${a.description || ''}</p>
        <div class="qty-row">
          <button class="qty-btn" onclick="changeQty('${a.id}',-1,${qtyAvail})">−</button>
          <span class="qty-display" id="qty_${a.id}">1</span>
          <button class="qty-btn" onclick="changeQty('${a.id}',1,${qtyAvail})">+</button>
        </div>
      </div>
      <div class="card-footer">
        <div class="card-price">₦${parseFloat(a.price_ngn).toLocaleString()} <span>/ acc</span></div>
        <button class="btn-primary" style="padding:9px 18px;font-size:0.85rem"
          onclick="buyAccountWithBalance('${a.id}', this)"
          ${qtyAvail < 1 ? 'disabled' : ''}>
          💳 Buy with Balance
        </button>
      </div>
    </div>`;
  }).join('');
}

function changeQty(id, delta, max = 99) {
  const el = document.getElementById('qty_' + id);
  if (!el) return;
  const upper = Math.max(1, Number(max) || 99);
  let v = parseInt(el.textContent, 10) || 1;
  v = Math.max(1, Math.min(v + delta, upper));
  el.textContent = v;
}

let pendingPurchase = null;

function openConfirmBuyModal(accountId, triggerBtn) {
  const account = allAccounts.find(a => String(a.id) === String(accountId));
  if (!account) return;

  const qtyEl = document.getElementById('qty_' + accountId);
  const quantity = Math.max(1, parseInt(qtyEl?.textContent || '1', 10));
  const estTotal = Number(account.price_ngn || 0) * quantity;

  pendingPurchase = { accountId, quantity, triggerBtn };

  const modal = document.getElementById('confirmBuyModal');
  if (!modal) {
    // Fallback if modal HTML wasn't added yet
    if (confirm(`Buy ${quantity}x ${account.platform} (${account.country}) for ₦${estTotal.toLocaleString()}?`)) {
      executeBalancePurchase(accountId, quantity, triggerBtn);
    }
    return;
  }

  document.getElementById('cbPlatform').textContent = account.platform || '—';
  document.getElementById('cbCountry').textContent = account.country || '—';
  document.getElementById('cbQty').textContent = `${quantity}`;
  document.getElementById('cbTotal').textContent = `₦${estTotal.toLocaleString()}`;

  const proceedBtn = document.getElementById('confirmBuyProceedBtn');
  proceedBtn.disabled = false;
  proceedBtn.textContent = '✓ Confirm & Pay';
  proceedBtn.onclick = async () => {
    proceedBtn.disabled = true;
    proceedBtn.textContent = 'Processing...';
    await executeBalancePurchase(pendingPurchase.accountId, pendingPurchase.quantity, pendingPurchase.triggerBtn);
    closeConfirmBuyModal();
  };

  modal.classList.remove('hidden');
  modal.style.display = 'flex';
}

function closeConfirmBuyModal() {
  const modal = document.getElementById('confirmBuyModal');
  if (modal) {
    modal.classList.add('hidden');
    modal.style.display = 'none';
  }
  pendingPurchase = null;
}

// Button onclick handler in renderAccounts()
function buyAccountWithBalance(accountId, btnEl) {
  openConfirmBuyModal(accountId, btnEl);
}
function formatPurchaseError(err) {
  const raw = typeof err === 'string' ? err : (err?.message || '');

  // Extract JSON payload if appended to an error string like "Purchase insert failed: {...}"
  const jsonMatch = raw.match(/\{[\s\S]*\}$/);
  let parsedMessage = raw;

  if (jsonMatch) {
    try {
      const parsed = JSON.parse(jsonMatch[0]);
      if (parsed?.message) parsedMessage = parsed.message;
    } catch {
      // Keep raw string if not valid JSON
    }
  }

  const normalized = String(parsedMessage).toLowerCase();

  if (normalized.includes('no unsold credentials available')) {
    return 'This account is currently out of stock. Please try another listing.';
  }
  if (normalized.includes('insufficient') || normalized.includes('balance')) {
    return 'Insufficient wallet balance. Please top up and try again.';
  }

  // Strip noisy prefixes if still present
  return String(parsedMessage)
    .replace(/^executeBalancePurchase error:\s*/i, '')
    .replace(/^Purchase insert failed:\s*/i, '')
    .trim() || 'Could not complete your purchase. Please try again.';
}
async function executeBalancePurchase(accountId, quantity, btnEl) {
  const { data: { session } } = await window.sb.auth.getSession();
  const user = session?.user;
  if (!user) {
    if (typeof showToast === 'function') showToast('Please sign in first to buy with your balance.', 'error');
    else alert('Please sign in first to buy with your balance.');
    return;
  }

  if (btnEl) {
    btnEl.disabled = true;
    btnEl.dataset.orig = btnEl.innerHTML;
    btnEl.textContent = 'Processing...';
  }

  try {
    const res = await fetch('/api/buy-account', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${session.access_token}`
      },
      body: JSON.stringify({ account_id: accountId, quantity })
    });

    const data = await res.json();
    if (!res.ok || !data.success) {
      throw new Error(data.error || 'Could not complete purchase.');
    }

    if (typeof showToast === 'function') {
      showToast(`Purchased ${quantity}x ${data.platform || 'account'} for ₦${Number(data.total_paid).toLocaleString()}!`, 'success');
    }
    await loadAccounts();
    window.location.href = '/dashboard';
  } catch (err) {
    console.error('executeBalancePurchase error:', err);
    const msg = formatPurchaseError(err);
    if (typeof showToast === 'function') showToast(msg, 'error');
    else alert(msg);
    if (btnEl) {
      btnEl.disabled = false;
      btnEl.innerHTML = btnEl.dataset.orig || '💳 Buy with Balance';
    }
  }
}