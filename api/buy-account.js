export const config = { runtime: 'nodejs' };

export default async function handler(req, res) {
    if (req.method !== 'POST') {
        return res.status(405).json({ success: false, error: 'Method not allowed' });
    }

    const SUPABASE_URL = process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL;
    const SERVICE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;

    if (!SUPABASE_URL || !SERVICE_KEY) {
        return res.status(500).json({
            success: false,
            error: 'Missing SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY on server'
        });
    }

    const authHeader = req.headers.authorization || '';
    const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7) : null;
    if (!token) {
        return res.status(401).json({ success: false, error: 'Unauthorized' });
    }

    const sbHeaders = {
        apikey: SERVICE_KEY,
        Authorization: `Bearer ${SERVICE_KEY}`,
        'Content-Type': 'application/json'
    };

    let debitedUserId = null;
    let debitedAmount = 0;
    let previousBalance = null;

    try {
        // 1. Verify authenticated user
        const userRes = await fetch(`${SUPABASE_URL}/auth/v1/user`, {
            headers: {
                apikey: SERVICE_KEY,
                Authorization: `Bearer ${token}`
            }
        });
        if (!userRes.ok) {
            return res.status(401).json({ success: false, error: 'Invalid or expired session' });
        }
        const authUser = await userRes.json();

        // 2. Validate input
        const body = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : (req.body || {});
        const { account_id, quantity = 1 } = body;
        const qty = Math.max(1, Math.min(parseInt(quantity, 10) || 1, 50));

        if (!account_id) {
            return res.status(400).json({ success: false, error: 'Missing account_id' });
        }

        // 3. Fetch authoritative price & stock from Supabase `accounts`
        const accRes = await fetch(
            `${SUPABASE_URL}/rest/v1/accounts?id=eq.${encodeURIComponent(account_id)}&active=eq.true&select=id,platform,price_ngn,quantity_available`,
            { headers: sbHeaders }
        );
        if (!accRes.ok) {
            throw new Error(`Failed reading account: ${await accRes.text()}`);
        }

        const accounts = await accRes.json();
        const account = accounts?.[0];
        if (!account) {
            return res.status(404).json({ success: false, error: 'Account not found or inactive' });
        }

        const available = Number(account.quantity_available ?? 0);
        if (!Number.isFinite(available) || available < qty) {
            return res.status(400).json({ success: false, error: `Only ${available} in stock` });
        }

        const unitPrice = Number(account.price_ngn);
        if (!Number.isFinite(unitPrice) || unitPrice <= 0) {
            return res.status(400).json({ success: false, error: 'Invalid account price in database' });
        }

        const totalCost = Number((unitPrice * qty).toFixed(2));

        // 4. Read user profile balance & debit atomically via RPC or profile check
        const profRes = await fetch(
            `${SUPABASE_URL}/rest/v1/profiles?id=eq.${encodeURIComponent(authUser.id)}&select=id,balance_ngn`,
            { headers: sbHeaders }
        );
        if (!profRes.ok) {
            throw new Error(`Failed reading profile: ${await profRes.text()}`);
        }

        const profiles = await profRes.json();
        const profile = profiles?.[0];
        if (!profile) {
            return res.status(404).json({ success: false, error: 'User profile not found' });
        }

        previousBalance = Number(profile.balance_ngn ?? 0);
        if (!Number.isFinite(previousBalance) || previousBalance < totalCost) {
            return res.status(400).json({ success: false, error: 'Insufficient wallet balance' });
        }

        const nextBalance = Number((previousBalance - totalCost).toFixed(2));
        const balPatchRes = await fetch(
            `${SUPABASE_URL}/rest/v1/profiles?id=eq.${encodeURIComponent(authUser.id)}&balance_ngn=gte.${totalCost}`,
            {
                method: 'PATCH',
                headers: { ...sbHeaders, Prefer: 'return=representation' },
                body: JSON.stringify({ balance_ngn: nextBalance })
            }
        );
        if (!balPatchRes.ok) {
            throw new Error(`Failed debiting balance: ${await balPatchRes.text()}`);
        }
        const updatedProfiles = await balPatchRes.json();
        if (!updatedProfiles?.length) {
            return res.status(400).json({ success: false, error: 'Insufficient wallet balance' });
        }

        debitedUserId = authUser.id;
        debitedAmount = totalCost;

        // 5. Insert purchase record (let DB trigger assign credential & decrement stock if configured)
        const purchaseRes = await fetch(`${SUPABASE_URL}/rest/v1/purchases`, {
            method: 'POST',
            headers: { ...sbHeaders, Prefer: 'return=representation' },
            body: JSON.stringify({
                user_id: authUser.id,
                account_id: account.id,
                total_paid: totalCost,
                is_completed: true,
                purchased_at: new Date().toISOString()
            })
        });

        if (!purchaseRes.ok) {
            const dbErr = await purchaseRes.text();
            // Restore previous balance if purchase insert fails
            await fetch(`${SUPABASE_URL}/rest/v1/profiles?id=eq.${encodeURIComponent(debitedUserId)}`, {
                method: 'PATCH',
                headers: sbHeaders,
                body: JSON.stringify({ balance_ngn: previousBalance })
            });
            return res.status(400).json({
                success: false,
                error: `Purchase insert failed: ${dbErr}`
            });
        }

        return res.status(200).json({
            success: true,
            platform: account.platform,
            quantity: qty,
            total_paid: totalCost
        });
    } catch (err) {
        console.error('buy-account error:', err);

        // Best-effort balance restore if an error happened after debiting
        if (debitedUserId && previousBalance !== null && debitedAmount > 0) {
            try {
                await fetch(`${SUPABASE_URL}/rest/v1/profiles?id=eq.${encodeURIComponent(debitedUserId)}`, {
                    method: 'PATCH',
                    headers: sbHeaders,
                    body: JSON.stringify({ balance_ngn: previousBalance })
                });
            } catch (restoreErr) {
                console.error('Failed restoring balance:', restoreErr);
            }
        }

        return res.status(500).json({
            success: false,
            error: err?.message || 'Server error processing purchase'
        });
    }
}