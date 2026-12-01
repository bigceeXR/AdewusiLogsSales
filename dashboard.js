// dashboard.js — Wallet balance, Paystack top-up, separate Numbers & Logs, OTP & Cancel/Refund

let dashUser = null;

const TIMEOUT_NOTE = 'auto cancelled and refunded due to timeout';
const MANUAL_NOTE = 'Cancelled & refunded to wallet balance';

document.addEventListener('DOMContentLoaded', async () => {
  await initSupabase();
  dashUser = await requireAuth();
  if (!dashUser) return;

  initTopupInputWatcher();

  if (new URLSearchParams(window.location.search).get('payment') === 'success') {
    const banner = document.getElementById('successBanner');
    if (banner) {
      banner.style.display = 'block';
      setTimeout(() => {
        banner.style.display = 'none';
      }, 6000);
    }
  }

  await loadProfileForm();
  await loadPurchases();
});

function showTab(name, el) {
  document.querySelectorAll('.dash-sidebar a').forEach(a => a.classList.remove('active'));
  if (el) el.classList.add('active');
  document.getElementById('tab-purchases').style.display = name === 'purchases' ? 'block' : 'none';
  document.getElementById('tab-profile').style.display = name === 'profile' ? 'block' : 'none';
}

const ICONS = {
  Facebook: '📘',
  Instagram: '📸',
  TikTok: '🎵',
  'Twitter/X': '🐦',
  YouTube: '▶️',
  Snapchat: '👻',
  LinkedIn: '💼',
  Pinterest: '📌'
};

function isTimeoutCancelled(order) {
  const meta = order?.metadata && typeof order.metadata === 'object' ? order.metadata : {};
  if (meta.auto_cancelled_timeout === true) return true;

  const reason = String(meta.cancel_reason || '').toLowerCase();
  if (reason.includes('timeout') || reason.includes('expired') || reason.includes('auto cancelled')) {
    return true;
  }

  const fiveSimStatus = String(meta.five_sim_status || '').toUpperCase();
  if (['TIMEOUT', 'EXPIRED', 'CANCELED', 'CANCELLED'].includes(fiveSimStatus)) {
    return true;
  }

  return false;
}

function getCancelNote(order) {
  if (isTimeoutCancelled(order)) {
    return TIMEOUT_NOTE;
  }
  const meta = order?.metadata && typeof order.metadata === 'object' ? order.metadata : {};
  if (meta.cancel_reason) {
    return String(meta.cancel_reason);
  }
  return MANUAL_NOTE;
}

function getTopupBtn() {
  return (
    document.getElementById('topupBtn') ||
    document.querySelector('#tab-purchases button[onclick*="topUpWithPaystack"]')
  );
}

function syncTopupButtonState() {
  const input = document.getElementById('topupAmountInput');
  const btn = getTopupBtn();
  if (!input || !btn) return;

  const amt = Number(input.value);
  const valid = Number.isFinite(amt) && amt > 100;
  btn.disabled = !valid;
  btn.style.opacity = valid ? '1' : '0.5';
  btn.style.cursor = valid ? 'pointer' : 'not-allowed';
}

function initTopupInputWatcher() {
  const input = document.getElementById('topupAmountInput');
  if (!input) return;
  input.addEventListener('input', syncTopupButtonState);
  syncTopupButtonState();
}

function resetTopupButton(btn) {
  const target = btn || getTopupBtn();
  if (!target) return;
  if (target.dataset.origHtml) {
    target.innerHTML = target.dataset.origHtml;
  } else {
    target.textContent = '+ Top Up Balance';
  }
  target.classList.remove('loading', 'is-loading', 'disabled');
  syncTopupButtonState();
}

function notifyTopup(msg, type = 'success') {
  if (typeof showToast === 'function') {
    showToast(msg, type);
  }
  const statusEl = document.getElementById('topupStatusMsg');
  if (statusEl) {
    statusEl.textContent = msg;
    statusEl.style.display = 'block';
    statusEl.style.color = type === 'error' ? '#dc2626' : '#16a34a';
  }
}

async function refreshUserBalance() {
  if (!dashUser?.id) return 0;
  const profile = await getProfile(dashUser.id);
  const bal = Number(profile?.balance_ngn ?? 0);
  const el = document.getElementById('walletBalanceDisplay');
  if (el) {
    el.textContent = `₦${bal.toLocaleString(undefined, {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2
    })}`;
  }
  return bal;
}

function switchOrderView(viewName) {
  const isAccounts = viewName === 'accounts';
  const accountsView = document.getElementById('view-accounts');
  const numbersView = document.getElementById('view-numbers');
  const btnAccounts = document.getElementById('btnViewAccounts');
  const btnNumbers = document.getElementById('btnViewNumbers');

  if (accountsView) accountsView.style.display = isAccounts ? 'block' : 'none';
  if (numbersView) numbersView.style.display = isAccounts ? 'none' : 'block';

  if (btnAccounts) {
    btnAccounts.className = isAccounts ? 'btn-primary' : 'btn-outline';
  }
  if (btnNumbers) {
    btnNumbers.className = isAccounts ? 'btn-outline' : 'btn-primary';
  }
}

async function topUpWithPaystack(btnEl) {
  const btn = btnEl || getTopupBtn();
  if (btn && !btn.dataset.origHtml) {
    btn.dataset.origHtml = btn.innerHTML;
  }

  const input = document.getElementById('topupAmountInput');
  const amt = Number(input?.value || 0);

  if (!Number.isFinite(amt) || amt <= 100) {
    if (typeof resetActiveBtn === 'function') resetActiveBtn();
    resetTopupButton(btn);
    notifyTopup('Top-up amount must be above ₦100.', 'error');
    return;
  }

  try {
    if (typeof PaystackPop === 'undefined') {
      throw new Error('Paystack script (inline.js) is not loaded.');
    }

    const cfgRes = await fetch('/api/config');
    if (!cfgRes.ok) {
      throw new Error(`Config error (${cfgRes.status})`);
    }
    const cfg = await cfgRes.json();

    if (!cfg?.PAYSTACK_KEY) {
      throw new Error('Paystack key is missing.');
    }

    if (!dashUser?.email || !dashUser?.id) {
      throw new Error('User session not ready. Refresh the page.');
    }

    const amountKobo = Math.round(amt * 100);
    const ref = 'TOPUP_' + Date.now() + '_' + Math.random().toString(36).slice(2, 8);

    const onSuccess = function (response) {
      const txRef = response?.reference || ref;
      verifyWalletTopup(txRef, btn);
    };

    const handler = PaystackPop.setup({
      key: cfg.PAYSTACK_KEY,
      email: dashUser.email,
      amount: amountKobo,
      currency: 'NGN',
      ref,
      metadata: {
        userId: dashUser.id,
        purpose: 'wallet_topup'
      },
      onSuccess,
      callback: onSuccess,
      onClose: function () {
        if (typeof resetActiveBtn === 'function') resetActiveBtn();
        resetTopupButton(btn);
        notifyTopup('Payment window closed before completion.', 'error');
      }
    });

    setTimeout(() => {
      if (typeof resetActiveBtn === 'function') resetActiveBtn();
      resetTopupButton(btn);
    }, 400);

    handler.openIframe();
  } catch (err) {
    console.error('topUpWithPaystack error:', err);
    if (typeof resetActiveBtn === 'function') resetActiveBtn();
    resetTopupButton(btn);
    notifyTopup(err?.message || 'Could not start Paystack.', 'error');
  }
}

async function verifyWalletTopup(reference, btn) {
  const hideLoader = typeof pageLoad === 'function' ? pageLoad('Verifying payment & updating balance...') : null;

  try {
    const res = await fetch('/api/topup-balance', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        reference,
        user_id: dashUser.id
      })
    });

    const rawText = await res.text();
    let data = {};
    try {
      data = JSON.parse(rawText);
    } catch {
      throw new Error(`Invalid response from server (${res.status})`);
    }

    if (hideLoader) hideLoader();
    if (typeof resetActiveBtn === 'function') resetActiveBtn();
    resetTopupButton(btn);

    if (!res.ok || !data.success) {
      notifyTopup(data.error || 'Payment verification failed.', 'error');
      return;
    }

    const input = document.getElementById('topupAmountInput');
    if (input) {
      input.value = '';
      syncTopupButtonState();
    }

    await refreshUserBalance();
    const creditedAmt = Number(data.credited || 0).toLocaleString();
    notifyTopup(`✅ Balance topped up by ₦${creditedAmt}!`, 'success');
  } catch (err) {
    console.error('verifyWalletTopup error:', err);
    if (hideLoader) hideLoader();
    if (typeof resetActiveBtn === 'function') resetActiveBtn();
    resetTopupButton(btn);
    notifyTopup(err?.message || 'Error crediting balance.', 'error');
  }
}

async function loadPurchases() {
  const numEl = document.getElementById('numbersOrdersList');
  const logEl = document.getElementById('logsOrdersList');
  const hidePurchasesLoader = typeof pageLoad === 'function' ? pageLoad('Fetching your orders...') : null;

  const { data: purchases, error } = await window.sb
    .from('purchases')
    .select(`*, accounts(platform, country, followers), account_credentials(login_email_or_phone, password, two_factor_code, two_factor_host)`)
    .eq('user_id', dashUser.id)
    .order('purchased_at', { ascending: false });

  if (hidePurchasesLoader) hidePurchasesLoader();

  if (error) {
    if (numEl) numEl.innerHTML = `<p style="color:var(--red)">Could not load number orders.</p>`;
    if (logEl) logEl.innerHTML = `<p style="color:var(--red)">Could not load account orders.</p>`;
    return;
  }

  const all = purchases || [];
  const numberOrders = all.filter(p =>
    p.order_type === 'number' ||
    (!p.account_id && (p.phone_number || p.external_order_id || p.metadata?.phone_number))
  );
  const logOrders = all.filter(p => !numberOrders.includes(p));

  if (numEl) {
    if (!numberOrders.length) {
      numEl.innerHTML = `<p style="color:var(--gray-500)">No virtual number orders yet.</p>`;
    } else {
      numEl.innerHTML = numberOrders.map((p, i) => {
        const meta = p.metadata && typeof p.metadata === 'object' ? p.metadata : {};
        const phone = p.phone_number || meta.phone_number || '—';
        const extId = p.external_order_id || meta.order_id || '';
        const otp = p.otp_code || meta.otp_code || '';
        const status = String(p.status || meta.status || 'waiting_otp').toLowerCase();
        const isCancelled = status === 'cancelled' || status === 'canceled';
        const cancelNote = getCancelNote(p);

        return `
          <div style="background:#fff;border:1.5px solid var(--gray-100);border-radius:14px;padding:18px 20px;margin-bottom:16px;box-shadow:var(--shadow)">
            <div style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:10px;margin-bottom:12px">
              <div style="display:flex;align-items:center;gap:10px">
                <span style="font-size:1.5rem">📱</span>
                <div>
                  <div style="font-weight:800;font-size:0.98rem">${String(meta.service_name || meta.service_id || 'SMS Number').toUpperCase()}</div>
                  <div style="font-size:0.78rem;color:var(--gray-500)">${String(meta.country_name || meta.country_id || '').toUpperCase()}</div>
                </div>
              </div>
              <span class="badge ${isCancelled ? 'pending' : 'complete'}">${status.toUpperCase()}</span>
            </div>

            <div style="display:flex;justify-content:space-between;font-size:0.85rem;color:var(--gray-700);margin-bottom:12px;flex-wrap:wrap;gap:6px">
              <span>💰 ₦${Number(p.total_paid || 0).toLocaleString()}</span>
              <span>📅 ${new Date(p.purchased_at).toLocaleDateString()}</span>
            </div>

            <div style="background:#0f172a;padding:16px;border-radius:10px;color:#fff">
              <div style="font-size:0.75rem;color:#94a3b8;margin-bottom:4px">VIRTUAL NUMBER:</div>
              <div style="font-size:1.3rem;font-weight:800;letter-spacing:0.5px;color:#4ade80;margin-bottom:12px">${phone}</div>

              <div id="otpBox_${i}" style="background:rgba(255,255,255,0.05);padding:12px;border-radius:8px;font-size:0.88rem;margin-bottom:12px">
                ${otp
            ? `<span style="color:#cbd5e1">OTP Code:</span> <strong style="color:#4ade80;font-family:monospace;font-size:1.05rem">${otp}</strong>`
            : isCancelled
              ? `<span style="color:#f87171">${cancelNote}</span>`
              : `<span style="color:#fbbf24">⏳ Waiting for incoming SMS/OTP...</span>`
          }
              </div>

              ${!isCancelled ? `
                <div style="display:flex;gap:8px;flex-wrap:wrap">
                  <button class="btn-primary" style="flex:1;font-size:0.84rem;padding:9px 12px;background:#3b82f6"
                    onclick="checkSmsOtp('${p.id}', '${extId}', 'otpBox_${i}')">
                    🔄 Check OTP
                  </button>
                  <button class="btn-outline" style="flex:1;font-size:0.84rem;padding:9px 12px;color:#f87171;border-color:#f87171"
                    onclick="cancelNumberOrder('${p.id}', '${extId}')">
                    🚫 Cancel & Refund
                  </button>
                </div>
              ` : ''}
            </div>
          </div>
        `;
      }).join('');
    }
  }

  if (logEl) {
    if (!logOrders.length) {
      logEl.innerHTML = `<p style="color:var(--gray-500)">No account log orders yet.</p>`;
    } else {
      logEl.innerHTML = logOrders.map((p, i) => `
        <div style="background:#fff;border:1.5px solid var(--gray-100);border-radius:14px;padding:18px 20px;margin-bottom:16px;box-shadow:var(--shadow)">
          <div style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:10px;margin-bottom:14px">
            <div style="display:flex;align-items:center;gap:10px">
              <span style="font-size:1.5rem">${ICONS[p.accounts?.platform] || '🌐'}</span>
              <div>
                <div style="font-weight:800;font-size:0.98rem">${p.accounts?.platform || '—'}</div>
                <div style="font-size:0.78rem;color:var(--gray-500)">${p.accounts?.country || '—'}</div>
              </div>
            </div>
            <span class="badge ${p.is_completed ? 'complete' : 'pending'}">
              ${p.is_completed ? '✓ Completed' : '⏳ Pending'}
            </span>
          </div>

          <div style="display:flex;justify-content:space-between;font-size:0.85rem;color:var(--gray-700);margin-bottom:14px;flex-wrap:wrap;gap:6px">
            <span>💰 ₦${Number(p.total_paid || 0).toLocaleString()}</span>
            <span>📅 ${new Date(p.purchased_at).toLocaleDateString()}</span>
          </div>

          ${p.is_completed && p.account_credentials ? `
            <button class="reveal-btn" onclick="toggleCred('cred_${i}', this)">
              🔑 View Credentials
            </button>
            <div id="cred_${i}" style="display:none" class="cred-card">
              <div><strong>Login:</strong> ${p.account_credentials.login_email_or_phone}</div>
              <div><strong>Password:</strong> <code style="background:rgba(26,107,255,0.1);padding:2px 6px;border-radius:4px">${p.account_credentials.password}</code></div>
              ${p.account_credentials.two_factor_code
            ? `<div><strong>2FA Code:</strong> ${p.account_credentials.two_factor_code}</div>` : ''}
              ${p.account_credentials.two_factor_host
            ? `<div><strong>2FA Host:</strong> ${p.account_credentials.two_factor_host}</div>` : ''}
            </div>
          ` : p.is_completed ? `
            <p style="font-size:0.82rem;color:var(--gray-500);margin:0">
              Credentials not yet assigned. Contact support.
            </p>
          ` : ''}
        </div>
      `).join('');
    }
  }
}

async function checkSmsOtp(purchaseId, externalOrderId, boxId) {
  const box = document.getElementById(boxId);
  if (box) box.innerHTML = `<span style="color:#94a3b8">Checking for incoming OTP...</span>`;

  try {
    const res = await fetch('/api/check-5sim-otp', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        purchase_id: purchaseId,
        external_order_id: externalOrderId
      })
    });

    const data = await res.json();

    if (res.ok && data.otp) {
      if (box) {
        box.innerHTML = `<span style="color:#cbd5e1">OTP Code:</span> <strong style="color:#4ade80;font-family:monospace;font-size:1.05rem">${data.otp}</strong>`;
      }
      if (typeof showToast === 'function') showToast('OTP received and saved to table!', 'success');
    } else if (res.ok && (data.status === 'cancelled' || data.auto_cancelled)) {
      const note = data.auto_cancelled ? TIMEOUT_NOTE : (data.note || data.message || MANUAL_NOTE);
      if (box) {
        box.innerHTML = `<span style="color:#f87171">${note}</span>`;
      }
      if (typeof showToast === 'function') showToast(note, 'error');
      await refreshUserBalance();
      await loadPurchases();
    } else if (box) {
      box.innerHTML = `<span style="color:#fbbf24">⏳ No OTP yet (${data.status || 'PENDING'}). Request SMS and check again.</span>`;
    }
  } catch (err) {
    if (box) box.innerHTML = `<span style="color:#f87171">Error checking OTP. Try again.</span>`;
  }
}

async function cancelNumberOrder(purchaseId, externalOrderId) {
  if (!confirm('Cancel this number and refund its price to your wallet balance?')) return;

  try {
    const res = await fetch('/api/cancel-5sim-number', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        purchase_id: purchaseId,
        external_order_id: externalOrderId,
        user_id: dashUser.id
      })
    });

    const data = await res.json();

    if (res.ok && data.success) {
      const displayMsg = data.auto_cancelled
        ? `${TIMEOUT_NOTE} (₦${Number(data.refunded || 0).toLocaleString()}).`
        : (data.message || MANUAL_NOTE);
      if (typeof showToast === 'function') showToast(displayMsg, 'success');
      await refreshUserBalance();
      await loadPurchases();
    } else {
      const errMsg = data.auto_cancelled
        ? TIMEOUT_NOTE
        : (data.error || data.note || 'Could not cancel number.');
      if (typeof showToast === 'function') showToast(errMsg, 'error');
      if (data.status === 'cancelled' || data.auto_cancelled) {
        await refreshUserBalance();
        await loadPurchases();
      }
    }
  } catch (err) {
    if (typeof showToast === 'function') showToast('Network error cancelling number.', 'error');
  }
}

function toggleChangePassword() {
  const section = document.getElementById('changePwSection');
  const btn = document.getElementById('togglePwBtn');
  const isHidden = section.style.display === 'none';
  section.style.display = isHidden ? 'block' : 'none';
  btn.textContent = isHidden ? '✕ Cancel' : '🔑 Change Password';
}

function toggleCred(id, btn) {
  const el = document.getElementById(id);
  const isHidden = el.style.display === 'none';
  el.style.display = isHidden ? 'block' : 'none';
  btn.textContent = isHidden ? '🔒 Hide Credentials' : '🔑 View Credentials';
}

async function loadProfileForm() {
  if (!dashUser?.id) return;
  const profile = await getProfile(dashUser.id);
  const balEl = document.getElementById('walletBalanceDisplay');
  if (balEl) {
    balEl.textContent = `₦${Number(profile?.balance_ngn ?? 0).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  }

  const emailEl = document.getElementById('pEmail');
  if (emailEl) emailEl.value = dashUser.email || '';

  const nameEl = document.getElementById('pName');
  if (nameEl) nameEl.value = profile?.full_name || '';

  const phoneEl = document.getElementById('pPhone');
  if (phoneEl) phoneEl.value = profile?.phone || '';

  const dobEl = document.getElementById('pDob');
  if (dobEl) dobEl.value = profile?.dob || '';
}

async function changePassword() {
  const np = document.getElementById('newPw').value;
  const cp = document.getElementById('confirmPw').value;
  const errEl = document.getElementById('errMsgPw');
  const okEl = document.getElementById('successMsgPw');
  errEl.classList.remove('show');
  okEl.style.display = 'none';

  if (np.length < 8) { errEl.textContent = 'Password must be at least 8 characters.'; errEl.classList.add('show'); return; }
  if (np !== cp) { errEl.textContent = 'Passwords do not match.'; errEl.classList.add('show'); return; }

  const { error } = await window.sb.auth.updateUser({ password: np });
  if (error) { errEl.textContent = error.message; errEl.classList.add('show'); return; }

  okEl.textContent = '✓ Password updated successfully!';
  okEl.style.display = 'block';
  document.getElementById('newPw').value = '';
  document.getElementById('confirmPw').value = '';
  setTimeout(() => okEl.style.display = 'none', 3000);
}
function showHelpp() {
  const logs = document.getElementById('helpmeguyy');
  if (logs) logs.style.display = 'flex';
}

function hideHelpp() {
  const logs = document.getElementById('helpmeguyy');
  if (logs) logs.style.display = 'none';
}
async function saveProfile() {
  const name = document.getElementById('pName').value.trim();
  const phone = document.getElementById('pPhone').value.trim();
  const errEl = document.getElementById('errMsgP');
  const okEl = document.getElementById('successMsgP');
  errEl.classList.remove('show');
  okEl.style.display = 'none';

  if (!name) { errEl.textContent = 'Name is required.'; errEl.classList.add('show'); return; }

  const { error } = await window.sb.from('profiles').update({ full_name: name, phone }).eq('id', dashUser.id);
  if (error) { errEl.textContent = error.message; errEl.classList.add('show'); return; }

  okEl.textContent = '✓ Profile updated successfully!';
  okEl.style.display = 'block';
  setTimeout(() => okEl.style.display = 'none', 3000);
}