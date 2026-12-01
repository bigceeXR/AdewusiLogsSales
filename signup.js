// signup.js

let pendingEmail = '';
let pendingData = {};

function showErr(id, msg) {
  const el = document.getElementById(id);
  if (!el) return;
  el.textContent = msg;
  el.classList.add('show');
}

function clearErr(id) {
  const el = document.getElementById(id);
  if (!el) return;
  el.textContent = '';
  el.classList.remove('show');
}

function isOver18(dob) {
  const d = new Date(dob);
  const now = new Date();
  const age =
    now.getFullYear() -
    d.getFullYear() -
    (now < new Date(now.getFullYear(), d.getMonth(), d.getDate()) ? 1 : 0);
  return age >= 18;
}

async function startSignup() {
  await initSupabase();
  clearErr('errMsg');

  const firstName = document.getElementById('firstName').value.trim();
  const lastName = document.getElementById('lastName').value.trim();
  const email = document.getElementById('email').value.trim();
  const phone = document.getElementById('phone').value.trim();
  const dob = document.getElementById('dob').value;
  const password = document.getElementById('password').value;
  const confirm = document.getElementById('confirmPassword').value;

  if (!firstName || !lastName || !email || !phone || !dob || !password)
    return showErr('errMsg', 'All fields are required.');
  if (!isOver18(dob))
    return showErr('errMsg', 'You must be at least 18 years old to register.');
  if (password.length < 8)
    return showErr('errMsg', 'Password must be at least 8 characters.');
  if (password !== confirm)
    return showErr('errMsg', 'Passwords do not match.');

  const fullName = `${firstName} ${lastName}`.trim();
  pendingData = { full_name: fullName, phone, dob, email };
  pendingEmail = email;

  const { error } = await window.sb.auth.signUp({
    email,
    password,
    options: {
      emailRedirectTo: window.location.origin + '/index.html',
      data: {
        full_name: fullName,
        phone,
        dob
      }
    }
  });

  if (error) return showErr('errMsg', error.message);

  document.getElementById('step1').style.display = 'none';
  document.getElementById('step2').style.display = 'block';
  document.getElementById('otpEmail').textContent = email;
  initOtpInputs();
}

function initOtpInputs() {
  const inputs = document.querySelectorAll('#otpInputs input');
  inputs.forEach((inp, i) => {
    inp.addEventListener('input', () => {
      if (inp.value && i < inputs.length - 1) inputs[i + 1].focus();
    });
    inp.addEventListener('keydown', (e) => {
      if (e.key === 'Backspace' && !inp.value && i > 0) inputs[i - 1].focus();
    });
  });
  inputs[0]?.focus();
}

function getOtpValue() {
  return [...document.querySelectorAll('#otpInputs input')].map((i) => i.value).join('');
}

async function verifyOtp() {
  await initSupabase();
  clearErr('errMsg2');

  const otp = getOtpValue();
  if (otp.length < 8) return showErr('errMsg2', 'Enter the full 8-digit OTP.');

  const { data, error } = await window.sb.auth.verifyOtp({
    email: pendingEmail,
    token: otp,
    type: 'signup'
  });

  if (error) return showErr('errMsg2', error.message);

  const user = data?.user || data?.session?.user;
  if (user) {
    const profilePayload = {
      email: pendingData.email || user.email,
      full_name: pendingData.full_name || '',
      phone: pendingData.phone || '',
      dob: pendingData.dob || null
    };

    const { data: updatedRows, error: updErr } = await window.sb
      .from('profiles')
      .update(profilePayload)
      .eq('id', user.id)
      .select('id');

    if (!updErr && (!updatedRows || updatedRows.length === 0)) {
      await window.sb
        .from('profiles')
        .insert({ id: user.id, ...profilePayload });
    }
  }

  window.location.replace('index.html');
}
function showHelpp() {
  const logs = document.getElementById('helpmeguyy');
  if (logs) logs.style.display = 'flex';
}

function hideHelpp() {
  const logs = document.getElementById('helpmeguyy');
  if (logs) logs.style.display = 'none';
}
async function resendOtp() {
  await initSupabase();
  clearErr('errMsg2');
  const { error } = await window.sb.auth.resend({ type: 'signup', email: pendingEmail });
  if (error) return showErr('errMsg2', error.message);
  alert('OTP resent! Please check your email.');
}